package gallery

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"time"

	"github.com/google/uuid"
)

var (
	validObjectKey    = regexp.MustCompile(`^[a-zA-Z0-9_-]+\.(png|jpg|jpeg|webp|gif)$`)
	ErrObjectNotFound = errors.New("gallery object not found")
	ErrNoActiveStore  = errors.New("no active gallery storage mount is enabled")
)

type GalleryStorage interface {
	PutOriginal(ext string, data []byte) (key string, err error)
	PutThumb(data []byte) (key string, err error)
	OpenOriginal(ctx context.Context, key string) (io.ReadCloser, int64, time.Time, error)
	OpenThumb(ctx context.Context, key string) (io.ReadCloser, int64, time.Time, error)
	DeleteOriginal(key string) error
	DeleteThumb(key string) error
	RootDir() string
}

type LocalDiskStorage struct {
	root string
}

func NewLocalDiskStorage(root string) (*LocalDiskStorage, error) {
	abs, err := filepath.Abs(root)
	if err != nil {
		return nil, err
	}
	if err := os.MkdirAll(filepath.Join(abs, "orig"), 0o750); err != nil {
		return nil, err
	}
	if err := os.MkdirAll(filepath.Join(abs, "thumb"), 0o750); err != nil {
		return nil, err
	}
	return &LocalDiskStorage{root: abs}, nil
}

func (s *LocalDiskStorage) RootDir() string {
	return s.root
}

func (s *LocalDiskStorage) safePath(subdir, key string) (string, error) {
	if !validObjectKey.MatchString(key) {
		return "", errors.New("invalid gallery object key")
	}
	full := filepath.Join(s.root, subdir, key)
	rel, err := filepath.Rel(filepath.Join(s.root, subdir), full)
	if err != nil || rel == "." || filepath.Dir(rel) != "." {
		return "", errors.New("gallery path escape rejected")
	}
	return full, nil
}

func (s *LocalDiskStorage) writeAtomic(subdir, ext string, data []byte) (string, error) {
	key := uuid.NewString() + "." + ext
	dest, err := s.safePath(subdir, key)
	if err != nil {
		return "", err
	}
	tmp, err := os.CreateTemp(filepath.Join(s.root, subdir), ".upload-*")
	if err != nil {
		return "", err
	}
	tmpName := tmp.Name()
	if _, err := tmp.Write(data); err != nil {
		_ = tmp.Close()
		_ = os.Remove(tmpName)
		return "", err
	}
	if err := tmp.Chmod(0o640); err != nil {
		_ = tmp.Close()
		_ = os.Remove(tmpName)
		return "", err
	}
	if err := tmp.Close(); err != nil {
		_ = os.Remove(tmpName)
		return "", err
	}
	if err := os.Rename(tmpName, dest); err != nil {
		_ = os.Remove(tmpName)
		return "", fmt.Errorf("commit gallery file: %w", err)
	}
	return key, nil
}

func (s *LocalDiskStorage) PutOriginal(ext string, data []byte) (string, error) {
	return s.writeAtomic("orig", ext, data)
}

func (s *LocalDiskStorage) PutThumb(data []byte) (string, error) {
	return s.writeAtomic("thumb", "jpg", data)
}

func (s *LocalDiskStorage) OpenOriginal(_ context.Context, key string) (io.ReadCloser, int64, time.Time, error) {
	p, err := s.safePath("orig", key)
	if err != nil {
		return nil, 0, time.Time{}, err
	}
	f, err := os.Open(p)
	if err != nil {
		return nil, 0, time.Time{}, err
	}
	var size int64 = -1
	var modTime time.Time
	if fi, err := f.Stat(); err == nil {
		size = fi.Size()
		modTime = fi.ModTime()
	}
	return f, size, modTime, nil
}

func (s *LocalDiskStorage) OpenThumb(_ context.Context, key string) (io.ReadCloser, int64, time.Time, error) {
	p, err := s.safePath("thumb", key)
	if err != nil {
		return nil, 0, time.Time{}, err
	}
	f, err := os.Open(p)
	if err != nil {
		return nil, 0, time.Time{}, err
	}
	var size int64 = -1
	var modTime time.Time
	if fi, err := f.Stat(); err == nil {
		size = fi.Size()
		modTime = fi.ModTime()
	}
	return f, size, modTime, nil
}

func (s *LocalDiskStorage) DeleteOriginal(key string) error {
	if key == "" {
		return nil
	}
	p, err := s.safePath("orig", key)
	if err != nil {
		return err
	}
	if err := os.Remove(p); err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	return nil
}

func (s *LocalDiskStorage) DeleteThumb(key string) error {
	if key == "" {
		return nil
	}
	p, err := s.safePath("thumb", key)
	if err != nil {
		return err
	}
	if err := os.Remove(p); err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	return nil
}
