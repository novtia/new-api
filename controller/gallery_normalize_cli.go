package controller

import (
	"bytes"
	"context"
	"flag"
	"fmt"
	"image/png"
	"io"
	"os"
	"sync"
	"sync/atomic"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/service/gallery"
	"github.com/joho/godotenv"
)

// RunGalleryNormalizePNGCLI converts existing gallery originals (WebP/JPEG and
// non-standard PNGs) to PNG with canonical official NovelAI metadata chunks.
// Original Sha256 and SourcePath are preserved for deduplication.
func RunGalleryNormalizePNGCLI(args []string) int {
	fs := flag.NewFlagSet("gallery-normalize-png", flag.ContinueOnError)
	dryRun := fs.Bool("dry-run", false, "Report candidates without writing storage or database")
	workers := fs.Int("workers", 3, "Concurrent worker count (1-8)")
	onlyID := fs.Int("id", 0, "Only process a single artwork ID")
	limit := fs.Int("limit", 0, "Maximum number of artworks to inspect")
	if err := fs.Parse(args); err != nil {
		return 2
	}
	w := max(1, min(8, *workers))

	_ = godotenv.Load(".env")
	common.InitEnv()
	if err := model.OpenMainDBNoMigrate(); err != nil {
		fmt.Fprintf(os.Stderr, "open db failed: %v\n", err)
		return 1
	}
	defer func() {
		if sqlDB, dbErr := model.DB.DB(); dbErr == nil {
			_ = sqlDB.Close()
		}
	}()
	model.InitOptionMap()

	store, err := GetGalleryStorage()
	if err != nil {
		fmt.Fprintf(os.Stderr, "init gallery storage failed: %v\n", err)
		return 1
	}

	q := model.DB.Model(&model.GalleryArtwork{}).Order("id asc")
	if *onlyID > 0 {
		q = q.Where("id = ?", *onlyID)
	}
	var ids []int
	if err := q.Pluck("id", &ids).Error; err != nil {
		fmt.Fprintf(os.Stderr, "list artwork ids failed: %v\n", err)
		return 1
	}
	if *limit > 0 && len(ids) > *limit {
		ids = ids[:*limit]
	}

	started := time.Now()
	fmt.Printf("gallery-normalize-png: total=%d workers=%d dry_run=%v\n", len(ids), w, *dryRun)

	var (
		processed       atomic.Int64
		convertedCount  atomic.Int64
		skippedOfficial atomic.Int64
		skippedGIF      atomic.Int64
		failedCount     atomic.Int64
		oldBytesTotal   atomic.Int64
		newBytesTotal   atomic.Int64
	)

	jobs := make(chan int, len(ids))
	for _, id := range ids {
		jobs <- id
	}
	close(jobs)

	var wg sync.WaitGroup
	for range w {
		wg.Go(func() {
			for id := range jobs {
				status, oldB, newB, err := normalizeOneGalleryArtwork(context.Background(), store, id, *dryRun)
				n := processed.Add(1)
				switch status {
				case "converted":
					convertedCount.Add(1)
					oldBytesTotal.Add(oldB)
					newBytesTotal.Add(newB)
				case "skipped_official":
					skippedOfficial.Add(1)
				case "skipped_gif":
					skippedGIF.Add(1)
				default:
					failedCount.Add(1)
					fmt.Fprintf(os.Stderr, "artwork %d failed: %v\n", id, err)
				}
				if n%50 == 0 || n == int64(len(ids)) {
					fmt.Printf("progress: %d/%d converted=%d skipped_official=%d skipped_gif=%d failed=%d old=%.1fMB new=%.1fMB elapsed=%s\n",
						n, len(ids), convertedCount.Load(), skippedOfficial.Load(), skippedGIF.Load(), failedCount.Load(),
						float64(oldBytesTotal.Load())/(1024*1024), float64(newBytesTotal.Load())/(1024*1024),
						time.Since(started).Round(time.Second))
				}
			}
		})
	}
	wg.Wait()

	fmt.Printf("done: total=%d converted=%d skipped_official=%d skipped_gif=%d failed=%d old=%.2fMB new=%.2fMB elapsed=%s\n",
		len(ids), convertedCount.Load(), skippedOfficial.Load(), skippedGIF.Load(), failedCount.Load(),
		float64(oldBytesTotal.Load())/(1024*1024), float64(newBytesTotal.Load())/(1024*1024),
		time.Since(started).Round(time.Second))
	if failedCount.Load() > 0 {
		return 1
	}
	return 0
}

func normalizeOneGalleryArtwork(ctx context.Context, store gallery.GalleryStorage, id int, dryRun bool) (string, int64, int64, error) {
	art, err := model.GetGalleryArtworkByID(model.DB, id)
	if err != nil {
		return "error", 0, 0, err
	}
	if art.MimeType == "image/gif" {
		return "skipped_gif", 0, 0, nil
	}
	if art.MimeType != "image/webp" && art.MimeType != "image/png" {
		return "skipped_official", 0, 0, nil
	}

	rc, _, _, err := store.OpenOriginal(ctx, art.StorageKey)
	if err != nil {
		return "error", 0, 0, fmt.Errorf("open original %s: %w", art.StorageKey, err)
	}
	raw, readErr := io.ReadAll(io.LimitReader(rc, (30<<20)+1))
	_ = rc.Close()
	if readErr != nil {
		return "error", 0, 0, fmt.Errorf("read original: %w", readErr)
	}
	if len(raw) > 30<<20 {
		return "error", 0, 0, fmt.Errorf("original exceeds 30MB")
	}

	if art.MimeType == "image/png" && (!art.HasMetadata || gallery.HasStandardNovelAIPNGChunks(raw)) {
		return "skipped_official", int64(len(raw)), int64(len(raw)), nil
	}
	if art.MimeType == "image/webp" && (!art.HasMetadata || gallery.HasStandardNovelAIWebPExif(raw)) {
		return "skipped_official", int64(len(raw)), int64(len(raw)), nil
	}

	meta := gallery.ParsedMetadata{}
	if art.HasMetadata {
		meta = gallery.ParsedMetadata{
			Model:         art.Model,
			Steps:         art.Steps,
			Scale:         art.Scale,
			CfgRescale:    art.CfgRescale,
			Sampler:       art.Sampler,
			NoiseSchedule: art.NoiseSchedule,
			Seed:          art.Seed,
			Prompt:        art.Prompt,
			Undesired:     art.Undesired,
			Characters:    art.GetCharacters(),
			HasMetadata:   true,
		}
	} else {
		meta = gallery.ParseImageMetadata(raw, art.OriginalFilename)
	}
	if !meta.HasMetadata {
		return "skipped_official", int64(len(raw)), int64(len(raw)), nil
	}

	var (
		washed    []byte
		targetExt string
		targetMim string
	)
	if art.MimeType == "image/webp" {
		washed, err = gallery.InjectOfficialNovelAIWebPExif(raw, art.Width, art.Height, meta)
		if err != nil {
			return "error", 0, 0, fmt.Errorf("wash webp exif: %w", err)
		}
		if !gallery.HasStandardNovelAIWebPExif(washed) {
			return "error", 0, 0, fmt.Errorf("verify official NovelAI WebP EXIF failed")
		}
		targetExt = "webp"
		targetMim = "image/webp"
	} else {
		washed, err = gallery.EncodeOfficialNovelAIPNG(raw, art.Width, art.Height, meta)
		if err != nil {
			return "error", 0, 0, fmt.Errorf("wash png chunks: %w", err)
		}
		if _, err := png.DecodeConfig(bytes.NewReader(washed)); err != nil {
			return "error", 0, 0, fmt.Errorf("verify png config: %w", err)
		}
		if !gallery.HasStandardNovelAIPNGChunks(washed) {
			return "error", 0, 0, fmt.Errorf("verify official NovelAI PNG chunks failed")
		}
		targetExt = "png"
		targetMim = "image/png"
	}

	if dryRun {
		return "converted", int64(len(raw)), int64(len(washed)), nil
	}

	newKey, err := store.PutOriginal(targetExt, washed)
	if err != nil {
		return "error", 0, 0, fmt.Errorf("put %s: %w", targetExt, err)
	}

	oldKey := art.StorageKey
	now := common.GetTimestamp()
	res := model.DB.Model(&model.GalleryArtwork{}).
		Where("id = ? AND storage_key = ?", art.Id, oldKey).
		Updates(map[string]any{
			"storage_key":  newKey,
			"mime_type":    targetMim,
			"size_bytes":   int64(len(washed)),
			"has_metadata": true,
			"updated_at":   now,
		})
	if res.Error != nil {
		_ = store.DeleteOriginal(newKey)
		return "error", 0, 0, fmt.Errorf("db update: %w", res.Error)
	}
	if res.RowsAffected == 0 {
		_ = store.DeleteOriginal(newKey)
		return "skipped_official", 0, 0, nil
	}

	if oldKey != newKey {
		if delErr := store.DeleteOriginal(oldKey); delErr != nil {
			common.SysError(fmt.Sprintf("gallery-normalize-png: delete old key %s for artwork %d failed: %v", oldKey, art.Id, delErr))
		}
	}
	return "converted", int64(len(raw)), int64(len(washed)), nil
}
