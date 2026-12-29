package gallery

import (
	"archive/tar"
	"archive/zip"
	"bytes"
	"compress/gzip"
	"errors"
	"io"
	"path"
	"strings"
)

var (
	ErrUnsupportedArchive = errors.New("unsupported archive format; use ZIP, TAR, or TAR.GZ")
	ErrArchiveTooLarge    = errors.New("archive exceeds safety limits")
	ErrUnsafeArchivePath  = errors.New("archive contains unsafe entry path")
)

type ArchiveImageEntry struct {
	Filename         string
	SourcePath       string
	SuggestedGallery string
	Data             []byte
}

func isImageFilename(name string) bool {
	lower := strings.ToLower(name)
	return strings.HasSuffix(lower, ".png") ||
		strings.HasSuffix(lower, ".jpg") ||
		strings.HasSuffix(lower, ".jpeg") ||
		strings.HasSuffix(lower, ".webp") ||
		strings.HasSuffix(lower, ".gif")
}

func cleanArchiveEntryPath(raw string) (string, bool) {
	normalized := strings.ReplaceAll(raw, "\\", "/")
	if strings.HasPrefix(normalized, "/") || strings.Contains(normalized, "\x00") {
		return "", false
	}
	cleaned := path.Clean(normalized)
	if cleaned == "." || cleaned == ".." || strings.HasPrefix(cleaned, "../") || strings.Contains(cleaned, "/../") {
		return "", false
	}
	if strings.HasPrefix(cleaned, "__MACOSX/") || path.Base(cleaned) == ".DS_Store" {
		return "", false
	}
	return cleaned, true
}

func readBounded(r io.Reader, limit int64) ([]byte, error) {
	data, err := io.ReadAll(io.LimitReader(r, limit+1))
	if err != nil {
		return nil, err
	}
	if int64(len(data)) > limit {
		return nil, ErrArchiveTooLarge
	}
	return data, nil
}

func suggestedGalleryName(archiveBase, cleanedEntry string) string {
	dir, _, hasDir := strings.Cut(cleanedEntry, "/")
	if hasDir && dir != "" && dir != "." {
		return dir
	}
	return archiveBase
}

func stripArchiveExt(name string) string {
	lower := strings.ToLower(name)
	for _, ext := range []string{".tar.gz", ".tgz", ".tar", ".zip"} {
		if strings.HasSuffix(lower, ext) {
			return name[:len(name)-len(ext)]
		}
	}
	return name
}

func ExtractArchiveImages(cfg Config, archiveName string, archiveBytes []byte) ([]ArchiveImageEntry, error) {
	if int64(len(archiveBytes)) > cfg.MaxArchiveBytes {
		return nil, ErrArchiveTooLarge
	}
	lower := strings.ToLower(archiveName)
	base := stripArchiveExt(path.Base(strings.ReplaceAll(archiveName, "\\", "/")))
	switch {
	case strings.HasSuffix(lower, ".zip"):
		return extractZipImages(cfg, base, archiveBytes)
	case strings.HasSuffix(lower, ".tar.gz"), strings.HasSuffix(lower, ".tgz"):
		return extractTarGzImages(cfg, base, archiveBytes)
	case strings.HasSuffix(lower, ".tar"):
		return extractTarImages(cfg, base, bytes.NewReader(archiveBytes))
	default:
		return nil, ErrUnsupportedArchive
	}
}

func extractZipImages(cfg Config, archiveBase string, data []byte) ([]ArchiveImageEntry, error) {
	zr, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
	if err != nil {
		return nil, ErrUnsupportedArchive
	}
	if len(zr.File) > cfg.MaxArchiveEntries*2 {
		return nil, ErrArchiveTooLarge
	}
	var out []ArchiveImageEntry
	var totalExtracted int64
	for _, f := range zr.File {
		if f.FileInfo().IsDir() || (f.Mode()&0o170000) == 0o120000 {
			continue
		}
		cleaned, ok := cleanArchiveEntryPath(f.Name)
		if !ok {
			if strings.Contains(f.Name, "..") || strings.HasPrefix(f.Name, "/") {
				return nil, ErrUnsafeArchivePath
			}
			continue
		}
		if !isImageFilename(cleaned) {
			continue
		}
		if len(out) >= cfg.MaxArchiveEntries {
			return nil, ErrArchiveTooLarge
		}
		if int64(f.UncompressedSize64) > cfg.MaxFileBytes {
			return nil, ErrFileTooLarge
		}
		if f.CompressedSize64 > 0 && f.UncompressedSize64/f.CompressedSize64 > MaxCompressionRatio {
			return nil, ErrArchiveTooLarge
		}
		rc, err := f.Open()
		if err != nil {
			return nil, err
		}
		entryData, err := readBounded(rc, min(cfg.MaxFileBytes, cfg.MaxExtractedBytes-totalExtracted))
		_ = rc.Close()
		if err != nil {
			return nil, err
		}
		totalExtracted += int64(len(entryData))
		out = append(out, ArchiveImageEntry{
			Filename:         path.Base(cleaned),
			SourcePath:       archiveBase + " / " + cleaned,
			SuggestedGallery: suggestedGalleryName(archiveBase, cleaned),
			Data:             entryData,
		})
	}
	return out, nil
}

func extractTarGzImages(cfg Config, archiveBase string, data []byte) ([]ArchiveImageEntry, error) {
	gr, err := gzip.NewReader(bytes.NewReader(data))
	if err != nil {
		return nil, ErrUnsupportedArchive
	}
	defer gr.Close()
	return extractTarImages(cfg, archiveBase, io.LimitReader(gr, cfg.MaxExtractedBytes+1))
}

func extractTarImages(cfg Config, archiveBase string, r io.Reader) ([]ArchiveImageEntry, error) {
	tr := tar.NewReader(r)
	var out []ArchiveImageEntry
	var totalExtracted int64
	for {
		hdr, err := tr.Next()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return nil, ErrArchiveTooLarge
		}
		if hdr.Typeflag == tar.TypeSymlink || hdr.Typeflag == tar.TypeLink {
			return nil, ErrUnsafeArchivePath
		}
		if hdr.Typeflag != tar.TypeReg {
			continue
		}
		cleaned, ok := cleanArchiveEntryPath(hdr.Name)
		if !ok {
			if strings.Contains(hdr.Name, "..") || strings.HasPrefix(hdr.Name, "/") {
				return nil, ErrUnsafeArchivePath
			}
			continue
		}
		if !isImageFilename(cleaned) {
			continue
		}
		if len(out) >= cfg.MaxArchiveEntries {
			return nil, ErrArchiveTooLarge
		}
		if hdr.Size < 0 || hdr.Size > cfg.MaxFileBytes {
			return nil, ErrFileTooLarge
		}
		remaining := cfg.MaxExtractedBytes - totalExtracted
		if remaining < 0 {
			return nil, ErrArchiveTooLarge
		}
		entryData, err := readBounded(tr, min(cfg.MaxFileBytes, remaining))
		if err != nil {
			return nil, err
		}
		totalExtracted += int64(len(entryData))
		out = append(out, ArchiveImageEntry{
			Filename:         path.Base(cleaned),
			SourcePath:       archiveBase + " / " + cleaned,
			SuggestedGallery: suggestedGalleryName(archiveBase, cleaned),
			Data:             entryData,
		})
	}
	return out, nil
}
