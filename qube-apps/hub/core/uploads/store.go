// Package uploads receives large files in small pieces, so no single request
// has to fit through a proxy's body limit or timeout.
//
// Each upload is a directory under root holding meta.json, the data file, and
// one "<index>.done" marker per received chunk. Chunks are written straight to
// their final offset, which makes finishing an upload a rename, not a copy.
package uploads

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"
)

const (
	// DefaultChunkSize stays well under Cloudflare's 100 MB body limit and is
	// small enough to arrive within Traefik's 60s read timeout on slow links.
	DefaultChunkSize = 10 << 20

	maxActivePerOwner = 3
	maxIdle           = 6 * time.Hour
	// An owner at their limit can replace uploads that have been idle this long.
	replaceableIdle = 10 * time.Minute

	dataFile = "data"
	metaFile = "meta.json"
)

var (
	ErrNotFound   = errors.New("upload not found or expired")
	ErrTooLarge   = errors.New("file too large")
	ErrEmpty      = errors.New("file is empty")
	ErrTooMany    = errors.New("too many uploads in progress")
	ErrBadChunk   = errors.New("chunk has the wrong index or size")
	ErrChecksum   = errors.New("chunk checksum does not match")
	ErrBusy       = errors.New("chunk is still being received")
	ErrIncomplete = errors.New("upload is missing chunks")

	validID = regexp.MustCompile(`^[0-9a-f]{32}$`)
)

type Upload struct {
	ID        string `json:"id"`
	Owner     string `json:"owner"`
	Filename  string `json:"filename"`
	Size      int64  `json:"size"`
	ChunkSize int64  `json:"chunk_size"`
}

func (u *Upload) Chunks() int {
	return int((u.Size + u.ChunkSize - 1) / u.ChunkSize)
}

func (u *Upload) chunkLen(index int) int64 {
	if index == u.Chunks()-1 {
		return u.Size - int64(index)*u.ChunkSize
	}
	return u.ChunkSize
}

type Store struct {
	root      string
	maxSize   int64
	chunkSize int64

	mu   sync.Mutex
	busy map[string]map[int]bool // upload ID -> chunks being written
}

func NewStore(root string, maxSize, chunkSize int64) *Store {
	return &Store{root: root, maxSize: maxSize, chunkSize: chunkSize, busy: map[string]map[int]bool{}}
}

func (s *Store) dir(id string) string { return filepath.Join(s.root, id) }

// Create starts an upload, clearing out abandoned ones first.
func (s *Store) Create(owner, filename string, size int64) (*Upload, error) {
	if size <= 0 {
		return nil, ErrEmpty
	}
	if size > s.maxSize {
		return nil, ErrTooLarge
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	if s.sweep(owner, maxIdle) >= maxActivePerOwner && s.sweep(owner, replaceableIdle) >= maxActivePerOwner {
		return nil, ErrTooMany
	}

	raw := make([]byte, 16)
	if _, err := rand.Read(raw); err != nil {
		return nil, err
	}
	u := &Upload{ID: hex.EncodeToString(raw), Owner: owner, Filename: filename, Size: size, ChunkSize: s.chunkSize}
	meta, err := json.Marshal(u)
	if err != nil {
		return nil, err
	}

	dir := s.dir(u.ID)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, err
	}
	err = os.WriteFile(filepath.Join(dir, dataFile), nil, 0o644)
	if err == nil {
		err = os.WriteFile(filepath.Join(dir, metaFile), meta, 0o600)
	}
	if err != nil {
		_ = os.RemoveAll(dir)
		return nil, err
	}
	return u, nil
}

// Sweep removes abandoned uploads, including those left by a restart.
func (s *Store) Sweep() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.sweep("", maxIdle)
}

// sweep deletes uploads idle for longer than maxIdle, plus the owner's uploads
// idle for longer than ownerIdle. It returns how many the owner has left.
func (s *Store) sweep(owner string, ownerIdle time.Duration) int {
	entries, err := os.ReadDir(s.root)
	if err != nil {
		return 0
	}
	active := 0
	for _, e := range entries {
		if !validID.MatchString(e.Name()) {
			continue
		}
		info, err := e.Info()
		if err != nil {
			continue
		}
		u, err := s.load(e.Name())
		mine := err == nil && u.Owner == owner
		idle := time.Since(info.ModTime())
		expired := idle > maxIdle || (mine && idle > ownerIdle)
		if expired && len(s.busy[e.Name()]) == 0 {
			_ = os.RemoveAll(s.dir(e.Name()))
			continue
		}
		if mine {
			active++
		}
	}
	return active
}

func (s *Store) load(id string) (*Upload, error) {
	if !validID.MatchString(id) {
		return nil, ErrNotFound
	}
	raw, err := os.ReadFile(filepath.Join(s.dir(id), metaFile))
	if err != nil {
		return nil, ErrNotFound
	}
	var u Upload
	if err := json.Unmarshal(raw, &u); err != nil {
		return nil, ErrNotFound
	}
	return &u, nil
}

// Get returns an upload if it exists and belongs to owner.
func (s *Store) Get(id, owner string) (*Upload, error) {
	u, err := s.load(id)
	if err != nil {
		return nil, err
	}
	if u.Owner != owner {
		return nil, ErrNotFound
	}
	return u, nil
}

func (s *Store) marker(id string, index int) string {
	return filepath.Join(s.dir(id), fmt.Sprintf("%d.done", index))
}

// WriteChunk stores one chunk. Sending a chunk that already arrived succeeds
// without changing anything, so clients can safely retry. sum is an optional
// hex SHA-256 of the chunk.
func (s *Store) WriteChunk(id, owner string, index int, sum string, body io.Reader) error {
	u, done, err := s.beginChunk(id, owner, index)
	if err != nil || done {
		return err
	}
	defer s.endChunk(id, index)

	f, err := os.OpenFile(filepath.Join(s.dir(id), dataFile), os.O_WRONLY, 0)
	if err != nil {
		return err
	}
	want := u.chunkLen(index)
	hash := sha256.New()
	dst := io.NewOffsetWriter(f, int64(index)*u.ChunkSize)
	n, err := io.Copy(io.MultiWriter(dst, hash), io.LimitReader(body, want))
	if closeErr := f.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return err
	}
	if n != want {
		return ErrBadChunk
	}
	if extra, _ := io.ReadFull(body, make([]byte, 1)); extra != 0 {
		return ErrBadChunk
	}
	if sum != "" && !strings.EqualFold(sum, hex.EncodeToString(hash.Sum(nil))) {
		return ErrChecksum
	}
	return os.WriteFile(s.marker(id, index), nil, 0o600)
}

func (s *Store) beginChunk(id, owner string, index int) (u *Upload, done bool, err error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	u, err = s.Get(id, owner)
	if err != nil {
		return nil, false, err
	}
	if index < 0 || index >= u.Chunks() {
		return nil, false, ErrBadChunk
	}
	if s.busy[id][index] {
		return nil, false, ErrBusy
	}
	if _, err := os.Stat(s.marker(id, index)); err == nil {
		return u, true, nil
	}
	if s.busy[id] == nil {
		s.busy[id] = map[int]bool{}
	}
	s.busy[id][index] = true
	return u, false, nil
}

func (s *Store) endChunk(id string, index int) {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.busy[id], index)
	if len(s.busy[id]) == 0 {
		delete(s.busy, id)
	}
}

// Complete returns the upload once every chunk has arrived.
func (s *Store) Complete(id, owner string) (*Upload, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.complete(id, owner)
}

func (s *Store) complete(id, owner string) (*Upload, error) {
	u, err := s.Get(id, owner)
	if err != nil {
		return nil, err
	}
	if len(s.busy[id]) > 0 {
		return nil, ErrBusy
	}
	for i := 0; i < u.Chunks(); i++ {
		if _, err := os.Stat(s.marker(id, i)); err != nil {
			return nil, ErrIncomplete
		}
	}
	return u, nil
}

// MoveTo moves a complete upload's file to dst and ends the upload. dst must
// be on the same filesystem as the store.
func (s *Store) MoveTo(id, owner, dst string) error {
	s.mu.Lock()
	defer s.mu.Unlock()

	if _, err := s.complete(id, owner); err != nil {
		return err
	}
	if err := os.Rename(filepath.Join(s.dir(id), dataFile), dst); err != nil {
		return err
	}
	_ = os.RemoveAll(s.dir(id))
	return nil
}

// Cancel discards an upload.
func (s *Store) Cancel(id, owner string) error {
	s.mu.Lock()
	defer s.mu.Unlock()

	if _, err := s.Get(id, owner); err != nil {
		return err
	}
	if len(s.busy[id]) > 0 {
		return ErrBusy
	}
	return os.RemoveAll(s.dir(id))
}
