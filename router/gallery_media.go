package router

import (
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"

	"github.com/QuantumNous/new-api/controller"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/service/gallery"
	"github.com/gin-gonic/gin"
)

// SetGalleryMediaRouter mounts raw image/thumbnail delivery outside the API
// gzip middleware so binary images keep exact Content-Length and avoid double compression.
func SetGalleryMediaRouter(router *gin.Engine) {
	media := router.Group("/api/gallery-media")
	media.GET("/:id/thumb", serveGalleryMedia("thumb"))
	media.GET("/:id/file", serveGalleryMedia("file"))
}

func sanitizeDownloadFilename(name string) string {
	clean := strings.NewReplacer("\r", "", "\n", "", `"`, "", `\`, "_", "/", "_").Replace(strings.TrimSpace(name))
	if clean == "" {
		return "artwork.png"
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
		if isShowcase {
			c.Header("Cache-Control", "public, max-age=600")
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
		c.Header("Content-Type", art.MimeType)
		if c.Query("download") == "1" {
			safeName := sanitizeDownloadFilename(art.OriginalFilename)
			c.Header("Content-Disposition", fmt.Sprintf("attachment; filename*=UTF-8''%s", url.PathEscape(safeName)))
		} else {
			c.Header("Content-Disposition", "inline")
		}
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
