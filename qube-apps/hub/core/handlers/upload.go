package handlers

import (
	"errors"
	"log"
	"net/http"
	"strconv"
	"strings"

	"github.com/Voyrox/Qube/hub/core/middleware"
	"github.com/Voyrox/Qube/hub/core/uploads"
	"github.com/gin-gonic/gin"
	"github.com/gocql/gocql"
)

// UploadHandler serves the chunked upload API. A finished upload is used by
// passing its upload_id to the image endpoints in place of a file.
type UploadHandler struct {
	store *uploads.Store
}

func NewUploadHandler(store *uploads.Store) *UploadHandler {
	return &UploadHandler{store: store}
}

func (h *UploadHandler) Create(c *gin.Context) {
	userID, exists := middleware.GetUserID(c)
	if !exists {
		c.JSON(http.StatusUnauthorized, gin.H{"error": "Unauthorized"})
		return
	}

	var req struct {
		Filename string `json:"filename" binding:"required,max=255"`
		Size     int64  `json:"size" binding:"required"`
	}
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 4<<10)
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "filename and size are required"})
		return
	}

	u, err := h.store.Create(userID.String(), req.Filename, req.Size)
	if err != nil {
		uploadError(c, err)
		return
	}
	c.JSON(http.StatusCreated, gin.H{"upload_id": u.ID, "chunk_size": u.ChunkSize, "total_chunks": u.Chunks()})
}

func (h *UploadHandler) PutChunk(c *gin.Context) {
	userID, exists := middleware.GetUserID(c)
	if !exists {
		c.JSON(http.StatusUnauthorized, gin.H{"error": "Unauthorized"})
		return
	}

	index, err := strconv.Atoi(c.Param("index"))
	if err != nil {
		uploadError(c, uploads.ErrBadChunk)
		return
	}
	if err := h.store.WriteChunk(c.Param("id"), userID.String(), index, c.GetHeader("X-Chunk-SHA256"), c.Request.Body); err != nil {
		uploadError(c, err)
		return
	}
	c.Status(http.StatusNoContent)
}

func (h *UploadHandler) Cancel(c *gin.Context) {
	userID, exists := middleware.GetUserID(c)
	if !exists {
		c.JSON(http.StatusUnauthorized, gin.H{"error": "Unauthorized"})
		return
	}
	if err := h.store.Cancel(c.Param("id"), userID.String()); err != nil {
		uploadError(c, err)
		return
	}
	c.Status(http.StatusNoContent)
}

func uploadError(c *gin.Context, err error) {
	status := http.StatusInternalServerError
	switch {
	case errors.Is(err, uploads.ErrNotFound):
		status = http.StatusNotFound
	case errors.Is(err, uploads.ErrTooLarge):
		status = http.StatusRequestEntityTooLarge
	case errors.Is(err, uploads.ErrTooMany):
		status = http.StatusTooManyRequests
	case errors.Is(err, uploads.ErrBusy):
		status = http.StatusConflict
	case errors.Is(err, uploads.ErrChecksum):
		status = http.StatusUnprocessableEntity
	case errors.Is(err, uploads.ErrEmpty), errors.Is(err, uploads.ErrBadChunk), errors.Is(err, uploads.ErrIncomplete):
		status = http.StatusBadRequest
	}
	if status == http.StatusInternalServerError {
		log.Printf("Upload failed: %v", err)
		c.JSON(status, gin.H{"error": "Failed to store upload"})
		return
	}
	msg := err.Error()
	c.JSON(status, gin.H{"error": strings.ToUpper(msg[:1]) + msg[1:]})
}

// imageFile is an image archive sent either in the request or beforehand as a
// chunked upload.
type imageFile struct {
	name string
	size int64
	save func(dst string) error
}

// requestImageFile finds the request's image archive. If there is none or it
// is unusable, it writes the error response and returns nil.
func (h *ImageHandler) requestImageFile(c *gin.Context, userID gocql.UUID, missing string) *imageFile {
	if id := c.PostForm("upload_id"); id != "" {
		owner := userID.String()
		u, err := h.uploads.Complete(id, owner)
		if err != nil {
			uploadError(c, err)
			return nil
		}
		return &imageFile{name: u.Filename, size: u.Size, save: func(dst string) error {
			return h.uploads.MoveTo(id, owner, dst)
		}}
	}

	file, err := c.FormFile("file")
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": missing})
		return nil
	}
	return &imageFile{name: file.Filename, size: file.Size, save: func(dst string) error {
		return c.SaveUploadedFile(file, dst)
	}}
}

// safeInFilename reports whether s can go in a storage filename without
// pointing at another directory.
func safeInFilename(s string) bool {
	return !strings.ContainsAny(s, "/\\\x00")
}
