package router

import (
	"fmt"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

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
		if isPrivate {
			if !gallery.VerifyMediaSignature(art.Id, variant, c.Query("exp"), c.Query("sig")) {
				c.Status(http.StatusNotFound)
				return
			}
			c.Header("Cache-Control", "private, max-age=300")
			c.Header("Referrer-Policy", "no-referrer")
		} else {
			c.Header("Cache-Control", "public, max-age=86400, immutable")
		}
		c.Header("X-Content-Type-Options", "nosniff")

		store, err := controller.GetGalleryStorage()
		if err != nil {
			c.Status(http.StatusInternalServerError)
			return
		}

		if variant == "thumb" && art.ThumbKey != "" {
			f, err := store.OpenThumb(art.ThumbKey)
			if err != nil {
				c.Status(http.StatusNotFound)
				return
			}
			defer f.Close()
			var modTime time.Time
			if fi, err := f.Stat(); err == nil {
				modTime = fi.ModTime()
			}
			c.Header("Content-Type", "image/jpeg")
			c.Header("Content-Disposition", "inline")
			http.ServeContent(c.Writer, c.Request, art.ThumbKey, modTime, f)
			return
		}

		f, err := store.OpenOriginal(art.StorageKey)
		if err != nil {
			c.Status(http.StatusNotFound)
			return
		}
		defer f.Close()
		var modTime time.Time
		if fi, err := f.Stat(); err == nil {
			modTime = fi.ModTime()
		}
		c.Header("Content-Type", art.MimeType)
		if c.Query("download") == "1" {
			safeName := sanitizeDownloadFilename(art.OriginalFilename)
			c.Header("Content-Disposition", fmt.Sprintf("attachment; filename*=UTF-8''%s", url.PathEscape(safeName)))
		} else {
			c.Header("Content-Disposition", "inline")
		}
		http.ServeContent(c.Writer, c.Request, art.StorageKey, modTime, f)
	}
}
