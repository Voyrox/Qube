package uploads

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func newTestStore(t *testing.T) *Store {
	t.Helper()
	return NewStore(filepath.Join(t.TempDir(), ".uploads"), 100, 10)
}

func mustCreate(t *testing.T, s *Store, owner string, size int64) *Upload {
	t.Helper()
	u, err := s.Create(owner, "image.tar.gz", size)
	if err != nil {
		t.Fatal(err)
	}
	return u
}

func wantErr(t *testing.T, got, want error) {
	t.Helper()
	if !errors.Is(got, want) {
		t.Fatalf("got error %v, want %v", got, want)
	}
}

func TestChunksOutOfOrderRebuildFile(t *testing.T) {
	s := newTestStore(t)
	data := []byte("0123456789abcdefghijXYZ")
	u := mustCreate(t, s, "a", int64(len(data)))
	if u.Chunks() != 3 {
		t.Fatalf("got %d chunks, want 3", u.Chunks())
	}
	dst := filepath.Join(filepath.Dir(s.root), "out")
	for _, i := range []int{2, 0, 1} {
		wantErr(t, s.MoveTo(u.ID, "a", dst), ErrIncomplete)
		part := data[i*10 : min((i+1)*10, len(data))]
		sum := sha256.Sum256(part)
		if err := s.WriteChunk(u.ID, "a", i, hex.EncodeToString(sum[:]), bytes.NewReader(part)); err != nil {
			t.Fatal(err)
		}
	}
	// A retry of a stored chunk must not change it.
	if err := s.WriteChunk(u.ID, "a", 0, "", bytes.NewReader([]byte("##########"))); err != nil {
		t.Fatal(err)
	}
	if err := s.MoveTo(u.ID, "a", dst); err != nil {
		t.Fatal(err)
	}
	if got, _ := os.ReadFile(dst); !bytes.Equal(got, data) {
		t.Fatalf("got %q, want %q", got, data)
	}
	_, err := s.Get(u.ID, "a")
	wantErr(t, err, ErrNotFound)
}

func TestRejectedChunkCanBeRetried(t *testing.T) {
	s := newTestStore(t)
	u := mustCreate(t, s, "a", 10)
	write := func(index int, sum, body string) error {
		return s.WriteChunk(u.ID, "a", index, sum, bytes.NewReader([]byte(body)))
	}
	wantErr(t, write(0, "", "short"), ErrBadChunk)
	wantErr(t, write(0, "", "much too long"), ErrBadChunk)
	wantErr(t, write(-1, "", "0123456789"), ErrBadChunk)
	wantErr(t, write(1, "", "0123456789"), ErrBadChunk)
	wantErr(t, write(0, "00", "0123456789"), ErrChecksum)
	_, err := s.Complete(u.ID, "a")
	wantErr(t, err, ErrIncomplete)
	if err := write(0, "", "0123456789"); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Complete(u.ID, "a"); err != nil {
		t.Fatal(err)
	}
}

func TestOtherOwnersAndBadIDsAreNotFound(t *testing.T) {
	s := newTestStore(t)
	u := mustCreate(t, s, "a", 5)
	wantErr(t, s.WriteChunk(u.ID, "b", 0, "", bytes.NewReader([]byte("12345"))), ErrNotFound)
	wantErr(t, s.Cancel(u.ID, "b"), ErrNotFound)
	wantErr(t, s.Cancel("../"+u.ID, "a"), ErrNotFound)
	if err := s.Cancel(u.ID, "a"); err != nil {
		t.Fatal(err)
	}
}

func TestChunkInProgressBlocksFinishing(t *testing.T) {
	s := newTestStore(t)
	u := mustCreate(t, s, "a", 5)
	pr, pw := io.Pipe()
	done := make(chan error, 1)
	go func() { done <- s.WriteChunk(u.ID, "a", 0, "", pr) }()
	if _, err := pw.Write([]byte("123")); err != nil {
		t.Fatal(err)
	}
	wantErr(t, s.WriteChunk(u.ID, "a", 0, "", bytes.NewReader([]byte("12345"))), ErrBusy)
	_, err := s.Complete(u.ID, "a")
	wantErr(t, err, ErrBusy)
	wantErr(t, s.Cancel(u.ID, "a"), ErrBusy)
	_, _ = pw.Write([]byte("45"))
	_ = pw.Close()
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	if _, err := s.Complete(u.ID, "a"); err != nil {
		t.Fatal(err)
	}
}

func TestLimitsAndCleanup(t *testing.T) {
	s := newTestStore(t)
	_, err := s.Create("a", "f", 101)
	wantErr(t, err, ErrTooLarge)
	_, err = s.Create("a", "f", 0)
	wantErr(t, err, ErrEmpty)

	first := mustCreate(t, s, "a", 5)
	mustCreate(t, s, "a", 5)
	mustCreate(t, s, "a", 5)
	_, err = s.Create("a", "f", 5)
	wantErr(t, err, ErrTooMany)
	other := mustCreate(t, s, "b", 5)

	age := func(u *Upload, d time.Duration) {
		old := time.Now().Add(-d)
		if err := os.Chtimes(s.dir(u.ID), old, old); err != nil {
			t.Fatal(err)
		}
	}
	age(first, replaceableIdle+time.Minute)
	age(other, replaceableIdle+time.Minute)
	mustCreate(t, s, "a", 5)
	_, err = s.Get(first.ID, "a")
	wantErr(t, err, ErrNotFound)
	if _, err := s.Get(other.ID, "b"); err != nil {
		t.Fatal("another owner's upload was removed")
	}
	age(other, maxIdle+time.Minute)
	s.Sweep()
	_, err = s.Get(other.ID, "b")
	wantErr(t, err, ErrNotFound)
}
