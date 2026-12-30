package controller

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/service/gallery"
	"github.com/gin-gonic/gin"
)

type dbDiscordStateStore struct{}

func (dbDiscordStateStore) Load(_ context.Context, streamID string) (gallery.DiscordStreamState, error) {
	row, err := model.GetGalleryDiscordSyncState(model.DB, streamID)
	if err != nil {
		return gallery.DiscordStreamState{}, err
	}
	return gallery.DiscordStreamState{
		BackfillDone:     row.BackfillDone,
		BackfillBeforeID: row.BackfillBeforeId,
		PendingNewestID:  row.PendingNewestId,
		LastMessageID:    row.LastMessageId,
	}, nil
}

func (dbDiscordStateStore) Save(_ context.Context, streamID string, st gallery.DiscordStreamState) error {
	return model.SaveGalleryDiscordSyncState(model.DB, &model.GalleryDiscordSyncState{
		StreamId:         streamID,
		BackfillDone:     st.BackfillDone,
		BackfillBeforeId: st.BackfillBeforeID,
		PendingNewestId:  st.PendingNewestID,
		LastMessageId:    st.LastMessageID,
	})
}

type dbDiscordIngestSink struct {
	cfg   gallery.Config
	store gallery.GalleryStorage
}

func (s dbDiscordIngestSink) ExistingSources(_ context.Context, paths []string) (map[string]bool, error) {
	rows, err := model.ExistingGallerySourcePaths(model.DB, paths)
	if err != nil {
		return nil, err
	}
	out := make(map[string]bool, len(rows))
	for _, p := range rows {
		out[p] = true
	}
	return out, nil
}

func (s dbDiscordIngestSink) Ingest(_ context.Context, meta gallery.DiscordIngestMeta, fileBytes []byte) (string, error) {
	res, err := ingestGalleryBotPayload(s.cfg, s.store, meta, nil, fileBytes)
	if err != nil {
		if errors.Is(err, model.ErrGalleryUserBanned) {
			return "banned_author", nil
		}
		return "", err
	}
	return res.Status, nil
}

type GalleryDiscordSyncStatus struct {
	Running       bool                     `json:"running"`
	LastRunAt     int64                    `json:"last_run_at"`
	LastSuccessAt int64                    `json:"last_success_at"`
	LastError     string                   `json:"last_error"`
	LastStats     gallery.DiscordSyncStats `json:"last_stats"`
}

var (
	discordSyncConfigMu sync.Mutex
	discordSyncStartMu  sync.Mutex
	discordSyncCancel   context.CancelFunc
	discordSyncWakeup   = make(chan struct{}, 1)
	discordSyncStatusMu sync.RWMutex
	discordSyncStatus   GalleryDiscordSyncStatus
)

func notifyGalleryDiscordSync() {
	select {
	case discordSyncWakeup <- struct{}{}:
	default:
	}
}

func getGalleryDiscordSyncStatus() GalleryDiscordSyncStatus {
	discordSyncStatusMu.RLock()
	defer discordSyncStatusMu.RUnlock()
	return discordSyncStatus
}

func runGalleryDiscordSyncOnce(ctx context.Context) {
	cfg := gallery.LoadDiscordSyncConfig()
	token := gallery.LoadDiscordBotToken()
	if !cfg.Enabled || token == "" || len(cfg.Channels) == 0 {
		return
	}

	discordSyncStatusMu.Lock()
	if discordSyncStatus.Running {
		discordSyncStatusMu.Unlock()
		return
	}
	discordSyncStatus.Running = true
	discordSyncStatus.LastRunAt = common.GetTimestamp()
	discordSyncStatusMu.Unlock()

	var stats gallery.DiscordSyncStats
	var runErr error
	defer func() {
		discordSyncStatusMu.Lock()
		discordSyncStatus.Running = false
		discordSyncStatus.LastStats = stats
		if runErr != nil {
			discordSyncStatus.LastError = runErr.Error()
		} else {
			discordSyncStatus.LastError = ""
			discordSyncStatus.LastSuccessAt = common.GetTimestamp()
		}
		discordSyncStatusMu.Unlock()
	}()

	galCfg := gallery.LoadConfig()
	store, err := GetGalleryStorage()
	if err != nil {
		runErr = err
		return
	}
	if galCfg.ActiveMount == nil {
		runErr = gallery.ErrNoActiveStore
		return
	}
	syncer, err := gallery.NewDiscordSyncer(
		cfg,
		token,
		galCfg,
		dbDiscordStateStore{},
		dbDiscordIngestSink{cfg: galCfg, store: store},
		common.SysLog,
	)
	if err != nil {
		runErr = err
		return
	}
	stats, runErr = syncer.SyncOnce(ctx)
}

func StartGalleryDiscordSync() {
	if !common.IsMasterNode {
		return
	}
	discordSyncStartMu.Lock()
	defer discordSyncStartMu.Unlock()
	if discordSyncCancel != nil {
		return
	}
	ctx, cancel := context.WithCancel(context.Background())
	discordSyncCancel = cancel
	go func() {
		for {
			runGalleryDiscordSyncOnce(ctx)
			cfg := gallery.LoadDiscordSyncConfig()
			wait := time.Duration(cfg.PollIntervalSeconds) * time.Second
			if wait < 15*time.Second {
				wait = 60 * time.Second
			}
			timer := time.NewTimer(wait)
			select {
			case <-ctx.Done():
				timer.Stop()
				return
			case <-discordSyncWakeup:
				timer.Stop()
			case <-timer.C:
			}
		}
	}()
}

func StopGalleryDiscordSync() {
	discordSyncStartMu.Lock()
	cancel := discordSyncCancel
	discordSyncCancel = nil
	discordSyncStartMu.Unlock()
	if cancel != nil {
		cancel()
	}
}

func respondGalleryDiscordConfig(c *gin.Context, extra gin.H) {
	body := gin.H{
		"config":                       gallery.LoadDiscordSyncConfig(),
		"discord_bot_token_configured": gallery.LoadDiscordBotToken() != "",
		"bot_token_configured":         gallery.LoadGalleryBotTokenHash() != "",
		"status":                       getGalleryDiscordSyncStatus(),
	}
	for k, v := range extra {
		body[k] = v
	}
	common.ApiSuccess(c, body)
}

func GetGalleryDiscordSyncConfig(c *gin.Context) {
	respondGalleryDiscordConfig(c, nil)
}

func UpdateGalleryDiscordSyncConfig(c *gin.Context) {
	var req struct {
		Enabled                  *bool                              `json:"enabled"`
		GuildID                  *string                            `json:"guild_id"`
		PollIntervalSeconds      *int                               `json:"poll_interval_seconds"`
		CollectionOwnerDiscordID *string                            `json:"collection_owner_discord_id"`
		Channels                 []gallery.DiscordSyncChannelConfig `json:"channels"`
		ChannelsPresent          bool                               `json:"-"`
		DiscordBotToken          *string                            `json:"discord_bot_token"`
		ClearDiscordBotToken     bool                               `json:"clear_discord_bot_token"`
	}
	var raw map[string]any
	if err := common.DecodeJson(c.Request.Body, &raw); err != nil {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Invalid parameters"))
		return
	}
	encodedReq, err := common.Marshal(raw)
	if err != nil {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Invalid parameters"))
		return
	}
	if err := common.Unmarshal(encodedReq, &req); err != nil {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Invalid parameters"))
		return
	}
	_, req.ChannelsPresent = raw["channels"]

	discordSyncConfigMu.Lock()
	defer discordSyncConfigMu.Unlock()

	next := gallery.LoadDiscordSyncConfig()
	if req.Enabled != nil {
		next.Enabled = *req.Enabled
	}
	if req.GuildID != nil {
		next.GuildID = *req.GuildID
	}
	if req.PollIntervalSeconds != nil {
		next.PollIntervalSeconds = *req.PollIntervalSeconds
	}
	if req.CollectionOwnerDiscordID != nil {
		next.CollectionOwnerDiscordID = *req.CollectionOwnerDiscordID
	}
	if req.ChannelsPresent {
		next.Channels = req.Channels
	}
	next = gallery.NormalizeDiscordSyncConfig(next)
	if err := gallery.ValidateDiscordSyncConfig(next); err != nil {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage(err.Error()))
		return
	}

	nextToken := gallery.LoadDiscordBotToken()
	tokenChanged := false
	if req.ClearDiscordBotToken {
		if nextToken != "" {
			nextToken = ""
			tokenChanged = true
		}
	} else if req.DiscordBotToken != nil {
		trimmed := strings.TrimSpace(*req.DiscordBotToken)
		if trimmed != "" {
			nextToken = trimmed
			tokenChanged = true
		}
	}

	if next.Enabled {
		if nextToken == "" {
			common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Configure the Discord bot token before enabling sync"))
			return
		}
		if len(next.Channels) == 0 {
			common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Add at least one Discord channel before enabling sync"))
			return
		}
	}

	encodedCfg, err := gallery.MarshalDiscordSyncConfig(next)
	if err != nil {
		common.ApiError(c, err)
		return
	}
	updates := map[string]string{
		gallery.OptionDiscordSyncConfig: encodedCfg,
	}
	if tokenChanged {
		updates[gallery.OptionDiscordBotToken] = nextToken
	}
	if err := model.UpdateOptionsBulk(updates); err != nil {
		common.ApiError(c, err)
		return
	}
	recordManageAudit(c, "gallery_discord.update", map[string]any{
		"enabled":       next.Enabled,
		"guild_id":      next.GuildID,
		"channel_count": len(next.Channels),
		"token_updated": tokenChanged,
		"token_cleared": req.ClearDiscordBotToken,
	})
	if next.Enabled {
		notifyGalleryDiscordSync()
	}
	respondGalleryDiscordConfig(c, nil)
}

func TriggerGalleryDiscordSync(c *gin.Context) {
	cfg := gallery.LoadDiscordSyncConfig()
	if !cfg.Enabled {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Enable Discord sync before running manually"))
		return
	}
	if gallery.LoadDiscordBotToken() == "" {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Configure the Discord bot token before enabling sync"))
		return
	}
	if len(cfg.Channels) == 0 {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Add at least one Discord channel before enabling sync"))
		return
	}
	notifyGalleryDiscordSync()
	recordManageAudit(c, "gallery_discord.sync_trigger", map[string]any{
		"channel_count": len(cfg.Channels),
	})
	respondGalleryDiscordConfig(c, gin.H{"triggered": true})
}

func RotateGalleryBotToken(c *gin.Context) {
	var raw [32]byte
	if _, err := rand.Read(raw[:]); err != nil {
		common.ApiError(c, err)
		return
	}
	token := hex.EncodeToString(raw[:])
	sum := sha256.Sum256([]byte(token))
	hashHex := hex.EncodeToString(sum[:])

	if err := model.UpdateOption(gallery.OptionGalleryBotTokenHash, hashHex); err != nil {
		common.ApiError(c, err)
		return
	}
	recordManageAudit(c, "gallery_discord.bot_token_rotate", map[string]any{})
	respondGalleryDiscordConfig(c, gin.H{"token": token})
}

func RevokeGalleryBotToken(c *gin.Context) {
	if err := model.UpdateOption(gallery.OptionGalleryBotTokenHash, ""); err != nil {
		common.ApiError(c, err)
		return
	}
	recordManageAudit(c, "gallery_discord.bot_token_revoke", map[string]any{})
	respondGalleryDiscordConfig(c, nil)
}
