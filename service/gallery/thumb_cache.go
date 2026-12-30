package gallery

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"image"
	"io"
	"os"
	"path/filepath"
	"time"
)

// GridThumbMaxEdge is the reduced edge served to masonry grid cards. The stored
// 720px thumbnail stays available for high-density screens and wide bento cards.
const GridThumbMaxEdge = 360

// ErrThumbCacheUnavailable means no local storage root exists to hold cached
// thumbnails, so callers must stream directly from the configured store.
var ErrThumbCacheUnavailable = errors.New("gallery thumbnail cache unavailable")

type thumbCacheReader struct {
	*bytes.Reader
}

func (thumbCacheReader) Close() error { return nil }

func thumbCachePath(root, key string, maxEdge int) string {
	name := key
	if maxEdge > 0 {
		name = fmt.Sprintf("w%d-%s", maxEdge, key)
	}
	return filepath.Join(root, "thumb-cache", name)
}

// OpenCachedThumb serves an immutable thumbnail from the VPS-local cache so grid
// scrolling never waits on a remote object-store round trip. Cache misses are
// filled from the store; maxEdge > 0 additionally downsizes the cached copy.
func OpenCachedThumb(ctx context.Context, store GalleryStorage, key string, maxEdge int) (io.ReadSeekCloser, time.Time, error) {
	if !validObjectKey.MatchString(key) {
		return nil, time.Time{}, errors.New("invalid gallery object key")
	}
	root := store.RootDir()
	if root == "" {
		return nil, time.Time{}, ErrThumbCacheUnavailable
	}
	full := thumbCachePath(root, key, maxEdge)
	if f, err := os.Open(full); err == nil {
		var modTime time.Time
		if fi, statErr := f.Stat(); statErr == nil {
			modTime = fi.ModTime()
		}
		return f, modTime, nil
	}

	var data []byte
	if maxEdge > 0 {
		base, _, err := OpenCachedThumb(ctx, store, key, 0)
		if err != nil {
			return nil, time.Time{}, err
		}
		data, err = io.ReadAll(io.LimitReader(base, 16<<20))
		_ = base.Close()
		if err != nil {
			return nil, time.Time{}, err
		}
		cfg, _, err := image.DecodeConfig(bytes.NewReader(data))
		if err != nil {
			return nil, time.Time{}, ErrUnsupportedMedia
		}
		if max(cfg.Width, cfg.Height) > maxEdge {
			data, err = generateThumbnailJPEG(data, cfg.Width, cfg.Height, maxEdge)
			if err != nil {
				return nil, time.Time{}, err
			}
		}
	} else {
		rc, _, _, err := store.OpenThumb(ctx, key)
		if err != nil {
			return nil, time.Time{}, err
		}
		data, err = io.ReadAll(io.LimitReader(rc, 16<<20))
		_ = rc.Close()
		if err != nil {
			return nil, time.Time{}, err
		}
	}

	now := time.Now()
	dir := filepath.Dir(full)
	if err := os.MkdirAll(dir, 0o750); err != nil {
		return thumbCacheReader{bytes.NewReader(data)}, now, nil
	}
	tmp, err := os.CreateTemp(dir, ".fill-*")
	if err != nil {
		return thumbCacheReader{bytes.NewReader(data)}, now, nil
	}
	tmpName := tmp.Name()
	_, writeErr := tmp.Write(data)
	closeErr := tmp.Close()
	if writeErr != nil || closeErr != nil || os.Rename(tmpName, full) != nil {
		_ = os.Remove(tmpName)
	}
	return thumbCacheReader{bytes.NewReader(data)}, now, nil
}

// RemoveCachedThumbs drops every cached size of a deleted thumbnail.
func RemoveCachedThumbs(root, key string) {
	if root == "" || !validObjectKey.MatchString(key) {
		return
	}
	_ = os.Remove(thumbCachePath(root, key, 0))
	_ = os.Remove(thumbCachePath(root, key, GridThumbMaxEdge))
}
