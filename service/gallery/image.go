package gallery

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"image"
	_ "image/gif"
	"image/jpeg"
	_ "image/png"
	"net/http"

	"golang.org/x/image/draw"
	_ "golang.org/x/image/webp"
)

var (
	ErrUnsupportedMedia = errors.New("unsupported image format; only PNG, JPEG, WebP, and GIF are allowed")
	ErrImageTooLarge    = errors.New("image dimensions exceed allowed limit")
	ErrFileTooLarge     = errors.New("file size exceeds allowed limit")
)

type ValidatedImage struct {
	Width     int
	Height    int
	MimeType  string
	Ext       string
	Sha256    string
	ThumbData []byte
}

func mimeToExt(mime string) (string, bool) {
	switch mime {
	case "image/png":
		return "png", true
	case "image/jpeg":
		return "jpg", true
	case "image/webp":
		return "webp", true
	case "image/gif":
		return "gif", true
	default:
		return "", false
	}
}

func ValidateAndBuildThumb(cfg Config, data []byte) (*ValidatedImage, error) {
	if int64(len(data)) > cfg.MaxFileBytes {
		return nil, ErrFileTooLarge
	}
	if len(data) < 12 {
		return nil, ErrUnsupportedMedia
	}
	mime := http.DetectContentType(data)
	ext, ok := mimeToExt(mime)
	if !ok {
		return nil, ErrUnsupportedMedia
	}

	imgCfg, _, err := image.DecodeConfig(bytes.NewReader(data))
	if err != nil {
		return nil, ErrUnsupportedMedia
	}
	if imgCfg.Width <= 0 || imgCfg.Height <= 0 {
		return nil, ErrUnsupportedMedia
	}
	if imgCfg.Width > cfg.MaxImageEdge || imgCfg.Height > cfg.MaxImageEdge ||
		int64(imgCfg.Width)*int64(imgCfg.Height) > int64(cfg.MaxImagePixels) {
		return nil, ErrImageTooLarge
	}

	sum := sha256.Sum256(data)
	shaHex := hex.EncodeToString(sum[:])

	thumbBytes, err := generateThumbnailJPEG(data, imgCfg.Width, imgCfg.Height, DefaultThumbMaxEdge)
	if err != nil {
		return nil, err
	}

	return &ValidatedImage{
		Width:     imgCfg.Width,
		Height:    imgCfg.Height,
		MimeType:  mime,
		Ext:       ext,
		Sha256:    shaHex,
		ThumbData: thumbBytes,
	}, nil
}

func generateThumbnailJPEG(data []byte, srcW, srcH, maxEdge int) ([]byte, error) {
	src, _, err := image.Decode(bytes.NewReader(data))
	if err != nil {
		return nil, ErrUnsupportedMedia
	}
	dstW, dstH := srcW, srcH
	if max(srcW, srcH) > maxEdge {
		if srcW >= srcH {
			dstW = maxEdge
			dstH = max(1, srcH*maxEdge/srcW)
		} else {
			dstH = maxEdge
			dstW = max(1, srcW*maxEdge/srcH)
		}
	}
	dst := image.NewRGBA(image.Rect(0, 0, dstW, dstH))
	draw.ApproxBiLinear.Scale(dst, dst.Bounds(), src, src.Bounds(), draw.Over, nil)

	var buf bytes.Buffer
	if err := jpeg.Encode(&buf, dst, &jpeg.Options{Quality: 84}); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}
