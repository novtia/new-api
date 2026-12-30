package router

import (
	"bytes"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"path/filepath"
	"strconv"
	"strings"

	"github.com/QuantumNous/new-api/controller"
	"github.com/QuantumNous/new-api/middleware"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/service/gallery"
	"github.com/gin-gonic/gin"
)

const maxOnTheFlyConvertBytes = 25 << 20

// SetGalleryMediaRouter mounts raw image/thumbnail delivery outside the API
// gzip middleware so binary images keep exact Content-Length and avoid double compression.
func SetGalleryMediaRouter(router *gin.Engine) {
	media := router.Group("/api/gallery-media")
	media.GET("/:id/thumb", serveGalleryMedia("thumb"))
	media.GET("/:id/file", serveGalleryMedia("file"))
	media.HEAD("/:id/file", serveGalleryMedia("file"))
	media.OPTIONS("/:id/file", handleGalleryMediaDragPreflight)

	// Extension package downloads sit outside the API gzip group so zip/xpi
	// binaries keep exact Content-Length and avoid double compression.
	router.GET("/api/gallery/extension/download", controller.GalleryUserAuth(), middleware.DisableCache(), controller.DownloadGalleryExtension)
}

func setDragCORSHeaders(c *gin.Context) {
	c.Header("Access-Control-Allow-Origin", "*")
	c.Header("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS")
	c.Header("Access-Control-Allow-Headers", "Range, Content-Type, Accept")
	c.Header("Access-Control-Expose-Headers", "Content-Length, Content-Type, Content-Disposition, Accept-Ranges")
	c.Header("Cross-Origin-Resource-Policy", "cross-origin")
}

func handleGalleryMediaDragPreflight(c *gin.Context) {
	setDragCORSHeaders(c)
	c.Header("Access-Control-Max-Age", "300")
	c.Status(http.StatusNoContent)
}

func sanitizeDownloadFilename(name, mimeType string) string {
	clean := strings.NewReplacer("\r", "", "\n", "", `"`, "", `\`, "_", "/", "_").Replace(strings.TrimSpace(name))
	wantExt := ""
	switch strings.ToLower(strings.TrimSpace(mimeType)) {
	case "image/png":
		wantExt = ".png"
	case "image/webp":
		wantExt = ".webp"
	case "image/jpeg":
		wantExt = ".jpg"
	case "image/gif":
		wantExt = ".gif"
	}
	if clean == "" {
		if wantExt == "" {
			return "artwork.png"
		}
		return "artwork" + wantExt
	}
	if wantExt != "" {
		ext := strings.ToLower(filepath.Ext(clean))
		isJPEG := wantExt == ".jpg" && (ext == ".jpg" || ext == ".jpeg")
		if ext == "" {
			clean += wantExt
		} else if !isJPEG && ext != wantExt {
			clean = strings.TrimSuffix(clean, filepath.Ext(clean)) + wantExt
		}
	}
	return clean
}

func serveGalleryMedia(variant string) gin.HandlerFunc {
	return func(c *gin.Context) {
		id, err := strconv.Atoi(c.Param("id"))
		if err != nil || id <= 0 {
			c.Status(http.StatusNotFound)
			return
		}
		art, err := model.GetGalleryArtworkByID(model.DB, id)
		if err != nil {
			c.Status(http.StatusNotFound)
			return
		}
		isPrivate := art.EffectiveVisibility == model.GalleryVisibilityPrivate
		isShowcase := variant == "thumb" &&
			c.Query("mode") == "showcase" &&
			!isPrivate &&
			!art.IsR18 &&
			gallery.VerifyShowcaseSignature(art.Id, c.Query("exp"), c.Query("sig"))
		isDrag := variant == "file" &&
			c.Query("mode") == "drag" &&
			gallery.VerifyDragFileSignature(art.Id, art.OwnerId, art.EffectiveVisibility, c.Query("exp"), c.Query("sig"))
		if isShowcase {
			c.Header("Cache-Control", "public, max-age=600")
		} else if isDrag {
			setDragCORSHeaders(c)
			c.Header("Cache-Control", "private, max-age=300")
			c.Header("Referrer-Policy", "no-referrer")
		} else {
			user, ok := controller.ResolveGallerySession(c)
			if !ok {
				if isPrivate {
					c.Status(http.StatusNotFound)
				} else {
					c.Status(http.StatusUnauthorized)
				}
				return
			}
			if isPrivate {
				if user.Id != art.OwnerId || !gallery.VerifyMediaSignature(art.Id, variant, c.Query("exp"), c.Query("sig")) {
					c.Status(http.StatusNotFound)
					return
				}
				c.Header("Cache-Control", "private, max-age=300")
				c.Header("Referrer-Policy", "no-referrer")
			} else {
				c.Header("Cache-Control", "private, max-age=2592000")
			}
		}
		c.Header("X-Content-Type-Options", "nosniff")

		store, err := controller.GetGalleryStorage()
		if err != nil {
			c.Status(http.StatusInternalServerError)
			return
		}

		if variant == "thumb" && art.ThumbKey != "" {
			maxEdge := 0
			if c.Query("s") == "grid" {
				maxEdge = gallery.GridThumbMaxEdge
			}
			cached, cachedMod, err := gallery.OpenCachedThumb(c.Request.Context(), store, art.ThumbKey, maxEdge)
			if err == nil {
				defer cached.Close()
				c.Header("Content-Type", "image/jpeg")
				c.Header("Content-Disposition", "inline")
				http.ServeContent(c.Writer, c.Request, art.ThumbKey, cachedMod, cached)
				return
			}
			if !errors.Is(err, gallery.ErrThumbCacheUnavailable) {
				c.Status(http.StatusNotFound)
				return
			}
			rc, size, modTime, err := store.OpenThumb(c.Request.Context(), art.ThumbKey)
			if err != nil {
				c.Status(http.StatusNotFound)
				return
			}
			defer rc.Close()
			c.Header("Content-Type", "image/jpeg")
			c.Header("Content-Disposition", "inline")
			if rs, ok := rc.(io.ReadSeeker); ok {
				http.ServeContent(c.Writer, c.Request, art.ThumbKey, modTime, rs)
				return
			}
			if !modTime.IsZero() {
				c.Header("Last-Modified", modTime.UTC().Format(http.TimeFormat))
			}
			if size >= 0 {
				c.Header("Content-Length", strconv.FormatInt(size, 10))
			}
			c.Status(http.StatusOK)
			_, _ = io.Copy(c.Writer, rc)
			return
		}

		rc, size, modTime, err := store.OpenOriginal(c.Request.Context(), art.StorageKey)
		if err != nil {
			c.Status(http.StatusNotFound)
			return
		}
		defer rc.Close()

		serveMime := art.MimeType
		serveName := sanitizeDownloadFilename(art.OriginalFilename, serveMime)
		setOriginalHeaders := func(mime, filename string) {
			c.Header("Content-Type", mime)
			disposition := "inline"
			if c.Query("download") == "1" {
				disposition = "attachment"
			}
			c.Header("Content-Disposition", fmt.Sprintf("%s; filename*=UTF-8''%s", disposition, url.PathEscape(filename)))
		}

		if art.HasMetadata && (art.MimeType == "image/webp" || art.MimeType == "image/png") && size > 0 && size <= maxOnTheFlyConvertBytes {
			raw, readErr := io.ReadAll(io.LimitReader(rc, maxOnTheFlyConvertBytes+1))
			if readErr != nil {
				c.Status(http.StatusInternalServerError)
				return
			}
			outBytes := raw
			if len(raw) <= maxOnTheFlyConvertBytes {
				buildMeta := func() gallery.ParsedMetadata {
					return gallery.ParsedMetadata{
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
				}
				switch art.MimeType {
				case "image/webp":
					if !gallery.HasStandardNovelAIWebPExif(raw) {
						if washed, washErr := gallery.InjectOfficialNovelAIWebPExif(raw, art.Width, art.Height, buildMeta()); washErr == nil {
							outBytes = washed
						}
					}
				case "image/png":
					if !gallery.HasStandardNovelAIPNGChunks(raw) {
						if washed, washErr := gallery.EncodeOfficialNovelAIPNG(raw, art.Width, art.Height, buildMeta()); washErr == nil {
							outBytes = washed
						}
					}
				}
			}
			setOriginalHeaders(serveMime, serveName)
			http.ServeContent(c.Writer, c.Request, art.StorageKey, modTime, bytes.NewReader(outBytes))
			return
		}

		setOriginalHeaders(serveMime, serveName)
		if rs, ok := rc.(io.ReadSeeker); ok {
			http.ServeContent(c.Writer, c.Request, art.StorageKey, modTime, rs)
			return
		}
		if !modTime.IsZero() {
			c.Header("Last-Modified", modTime.UTC().Format(http.TimeFormat))
		}
		if size >= 0 {
			c.Header("Content-Length", strconv.FormatInt(size, 10))
		}
		c.Status(http.StatusOK)
		_, _ = io.Copy(c.Writer, rc)
	}
}
