package controller

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"strings"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"
	"github.com/gin-gonic/gin"
)

const (
	galleryOAuthPurpose         = "gallery_login"
	gallerySessionCookieName    = "moyan_gallery_session"
	galleryOAuthNonceCookieName = "gal_oauth_nonce"
	gallerySessionTTLSec        = int64(30 * 24 * 60 * 60)
	galleryOAuthNonceTTLSec     = 600
	galleryUserIDContextKey     = "gallery_user_id"
	galleryDiscordIDContextKey  = "gallery_discord_id"
	galleryIsAdminContextKey    = "gallery_is_admin"
	galleryUserContextKey       = "gallery_user"
)

type GallerySessionDTO struct {
	Id          int    `json:"id"`
	DiscordId   string `json:"discord_id"`
	Username    string `json:"username"`
	DisplayName string `json:"display_name"`
	AvatarURL   string `json:"avatar_url"`
	IsAdmin     bool   `json:"is_admin"`
}

func sha256Hex(raw string) string {
	sum := sha256.Sum256([]byte(raw))
	return hex.EncodeToString(sum[:])
}

func randomHexToken(byteLen int) (string, bool) {
	buf := make([]byte, byteLen)
	if _, err := rand.Read(buf); err != nil {
		return "", false
	}
	return hex.EncodeToString(buf), true
}

func galleryOAuthNoncePath(c *gin.Context) string {
	parsed, err := url.Parse(poolRedirectURI(c))
	if err == nil && parsed.Path != "" {
		return parsed.Path
	}
	return "/api/public_key/discord/callback"
}

func setGalleryCookie(c *gin.Context, name, value, path string, maxAge int) {
	http.SetCookie(c.Writer, &http.Cookie{
		Name:     name,
		Value:    value,
		Path:     path,
		MaxAge:   maxAge,
		HttpOnly: true,
		Secure:   common.SessionCookieSecure,
		SameSite: http.SameSiteLaxMode,
	})
}

func clearGalleryOAuthNonceCookie(c *gin.Context) {
	setGalleryCookie(c, galleryOAuthNonceCookieName, "", galleryOAuthNoncePath(c), -1)
}

func clearGallerySessionCookie(c *gin.Context) {
	setGalleryCookie(c, gallerySessionCookieName, "", "/api", -1)
}

func isGalleryDiscordAdmin(discordID string) bool {
	if discordID == "" {
		return false
	}
	raw := strings.TrimSpace(os.Getenv("GALLERY_ADMIN_DISCORD_IDS"))
	if raw == "" {
		return false
	}
	for part := range strings.SplitSeq(raw, ",") {
		if strings.TrimSpace(part) == discordID {
			return true
		}
	}
	return false
}

func toGallerySessionDTO(user *model.GalleryUser) *GallerySessionDTO {
	if user == nil {
		return nil
	}
	display := strings.TrimSpace(user.DisplayName)
	if display == "" {
		display = user.Username
	}
	return &GallerySessionDTO{
		Id:          user.Id,
		DiscordId:   user.DiscordId,
		Username:    user.Username,
		DisplayName: display,
		AvatarURL:   DiscordAvatarURL(user.DiscordId, user.AvatarHash),
		IsAdmin:     isGalleryDiscordAdmin(user.DiscordId),
	}
}

func normalizeGalleryReturnTo(raw string) string {
	switch strings.TrimSpace(raw) {
	case "/novelai":
		return "/novelai"
	case "/balance/llm":
		return "/balance/llm"
	default:
		return "/novelai/gallery"
	}
}

func ResolveGallerySession(c *gin.Context) (*model.GalleryUser, bool) {
	rawToken, err := c.Cookie(gallerySessionCookieName)
	if err != nil || strings.TrimSpace(rawToken) == "" {
		return nil, false
	}
	_, user, err := model.GetActiveGallerySessionWithUser(model.DB, sha256Hex(rawToken), common.GetTimestamp())
	if err != nil || user == nil {
		return nil, false
	}
	return user, true
}

// TryGalleryUserAuth authenticates solely via the Discord gallery session cookie,
// intentionally ignoring New API user accounts and bearer tokens.
func TryGalleryUserAuth() gin.HandlerFunc {
	return func(c *gin.Context) {
		if user, ok := ResolveGallerySession(c); ok {
			c.Set(galleryUserIDContextKey, user.Id)
			c.Set(galleryDiscordIDContextKey, user.DiscordId)
			c.Set(galleryIsAdminContextKey, isGalleryDiscordAdmin(user.DiscordId))
			c.Set(galleryUserContextKey, user)
		}
		c.Next()
	}
}

// GalleryUserAuth requires an active Discord community gallery session cookie.
func GalleryUserAuth() gin.HandlerFunc {
	return func(c *gin.Context) {
		user, ok := ResolveGallerySession(c)
		if !ok {
			common.ApiErrorStatus(c, http.StatusUnauthorized, common.NewMessage("Please sign in with Discord first."))
			c.Abort()
			return
		}
		c.Set(galleryUserIDContextKey, user.Id)
		c.Set(galleryDiscordIDContextKey, user.DiscordId)
		c.Set(galleryIsAdminContextKey, isGalleryDiscordAdmin(user.DiscordId))
		c.Set(galleryUserContextKey, user)
		c.Next()
	}
}

func GetGalleryAuthMe(c *gin.Context) {
	id, secret := poolDiscordClient()
	var userDTO *GallerySessionDTO
	if raw, exists := c.Get(galleryUserContextKey); exists {
		if u, ok := raw.(*model.GalleryUser); ok {
			userDTO = toGallerySessionDTO(u)
		}
	}
	common.ApiSuccess(c, gin.H{
		"user":               userDTO,
		"discord_available":  id != "" && secret != "",
		"turnstile_enabled":  common.TurnstileCheckEnabled,
		"turnstile_site_key": common.TurnstileSiteKey,
	})
}

func GalleryDiscordStart(c *gin.Context) {
	ip := publicKeyClientIP(c)
	if !publicKeyLimiter.Request("gal-auth-start:"+ip, 15, 600) {
		publicKeyFail(c, pkErrRateLimited)
		return
	}
	clientID, secret := poolDiscordClient()
	if clientID == "" || secret == "" {
		publicKeyFail(c, pkErrDisabled)
		return
	}
	nonce, ok := randomHexToken(32)
	if !ok {
		publicKeyFail(c, pkErrInternal)
		return
	}
	state, ok := publicKeyStates.put(publicKeyState{
		ip:        ip,
		purpose:   galleryOAuthPurpose,
		nonceHash: sha256Hex(nonce),
		returnTo:  normalizeGalleryReturnTo(c.Query("return_to")),
	})
	if !ok {
		publicKeyFail(c, pkErrBusy)
		return
	}
	setGalleryCookie(c, galleryOAuthNonceCookieName, nonce, galleryOAuthNoncePath(c), galleryOAuthNonceTTLSec)
	q := url.Values{}
	q.Set("client_id", clientID)
	q.Set("redirect_uri", poolRedirectURI(c))
	q.Set("response_type", "code")
	q.Set("scope", "identify guilds.members.read")
	q.Set("state", state)
	q.Set("prompt", "consent")
	c.JSON(http.StatusOK, gin.H{
		"success": true,
		"data":    gin.H{"url": discordAuthorizeURL + "?" + q.Encode()},
	})
}

func finishGalleryDiscordCallback(c *gin.Context, state publicKeyState, ip string) {
	clearGalleryOAuthNonceCookie(c)
	target := normalizeGalleryReturnTo(state.returnTo)

	nonceCookie, err := c.Cookie(galleryOAuthNonceCookieName)
	if err != nil || nonceCookie == "" || state.nonceHash == "" ||
		subtle.ConstantTimeCompare([]byte(sha256Hex(nonceCookie)), []byte(state.nonceHash)) != 1 {
		common.SysLog(fmt.Sprintf("gallery auth: rejected callback with invalid nonce (ip %s)", ip))
		c.Redirect(http.StatusFound, target+"#auth_error="+pkErrStateInvalid)
		return
	}

	ctx, cancel := context.WithTimeout(c.Request.Context(), 20*time.Second)
	defer cancel()
	identity, errCode := verifyDiscordCommunityMember(ctx, c.Query("code"), poolRedirectURI(c))
	if errCode != "" {
		common.SysLog(fmt.Sprintf("gallery auth: discord verification failed (%s, ip %s)", errCode, ip))
		c.Redirect(http.StatusFound, target+"#auth_error="+errCode)
		return
	}

	username := strings.TrimSpace(identity.Username)
	if username == "" {
		username = identity.displayName()
	}
	user, err := model.UpsertGalleryDiscordUser(model.DB, identity.ID, username, identity.displayName(), identity.safeAvatarHash())
	if err != nil {
		code := pkErrInternal
		if errors.Is(err, model.ErrGalleryUserBanned) {
			code = pkErrBanned
		} else {
			common.SysError("gallery auth: failed to upsert discord user: " + err.Error())
		}
		common.SysLog(fmt.Sprintf("gallery auth: sign-in denied for discord %s (%s, ip %s)", identity.ID, code, ip))
		c.Redirect(http.StatusFound, target+"#auth_error="+code)
		return
	}

	// Rotate any previous gallery session token to prevent session fixation.
	if oldRaw, cookieErr := c.Cookie(gallerySessionCookieName); cookieErr == nil && oldRaw != "" {
		_ = model.RevokeGallerySession(model.DB, sha256Hex(oldRaw), common.GetTimestamp())
	}
	sessionToken, ok := randomHexToken(32)
	if !ok {
		c.Redirect(http.StatusFound, target+"#auth_error="+pkErrInternal)
		return
	}
	if _, err := model.CreateGallerySession(model.DB, user.Id, sha256Hex(sessionToken), gallerySessionTTLSec); err != nil {
		common.SysError("gallery auth: failed to create session: " + err.Error())
		c.Redirect(http.StatusFound, target+"#auth_error="+pkErrInternal)
		return
	}

	setGalleryCookie(c, gallerySessionCookieName, sessionToken, "/api", int(gallerySessionTTLSec))
	common.SysLog(fmt.Sprintf("gallery auth: discord %s signed in (gallery_user %d, ip %s)", identity.ID, user.Id, ip))
	c.Redirect(http.StatusFound, target)
}

func GalleryLogout(c *gin.Context) {
	if rawToken, err := c.Cookie(gallerySessionCookieName); err == nil && rawToken != "" {
		if err := model.RevokeGallerySession(model.DB, sha256Hex(rawToken), common.GetTimestamp()); err != nil {
			common.SysError("gallery auth: failed to revoke session: " + err.Error())
		}
	}
	clearGallerySessionCookie(c)
	ip := publicKeyClientIP(c)
	if discordID := c.GetString(galleryDiscordIDContextKey); discordID != "" {
		common.SysLog(fmt.Sprintf("gallery auth: discord %s signed out (ip %s)", discordID, ip))
	}
	common.ApiSuccess(c, gin.H{"ok": true})
}
