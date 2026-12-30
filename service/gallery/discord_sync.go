package gallery

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"path"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/QuantumNous/new-api/common"
)

const (
	OptionDiscordSyncConfig   = "GalleryDiscordSyncConfig"
	OptionDiscordBotToken     = "GalleryDiscordBotToken"
	OptionGalleryBotTokenHash = "GalleryBotTokenHash"

	defaultDiscordAPIBase     = "https://discord.com/api/v10"
	defaultDiscordSyncPollSec = 60
	minDiscordSyncPollSec     = 15
	maxDiscordSyncPollSec     = 86400
	discordSyncCheckBatchSize = 200
	maxDiscordSyncChannels    = 50
)

type DiscordSyncConfig struct {
	Enabled                  bool                       `json:"enabled"`
	GuildID                  string                     `json:"guild_id"`
	PollIntervalSeconds      int                        `json:"poll_interval_seconds"`
	CollectionOwnerDiscordID string                     `json:"collection_owner_discord_id"`
	Channels                 []DiscordSyncChannelConfig `json:"channels"`
}

type DiscordSyncChannelConfig struct {
	ChannelID          string `json:"channel_id"`
	CollectionName     string `json:"collection_name"`
	ThreadAsCollection bool   `json:"thread_as_collection"`
	ScanThreads        *bool  `json:"scan_threads"`
	RequireMetadata    *bool  `json:"require_metadata"`
	Visibility         string `json:"visibility"`
	IsR18              *bool  `json:"is_r18"`
	DedupScope         string `json:"dedup_scope"`
}

func (c DiscordSyncChannelConfig) shouldScanThreads() bool {
	if c.ScanThreads == nil {
		return true
	}
	return *c.ScanThreads
}

func (c DiscordSyncChannelConfig) shouldRequireMetadata() bool {
	if c.RequireMetadata == nil {
		return true
	}
	return *c.RequireMetadata
}

type DiscordStreamState struct {
	BackfillDone     bool   `json:"backfill_done"`
	BackfillBeforeID string `json:"backfill_before_id,omitempty"`
	PendingNewestID  string `json:"pending_newest_id,omitempty"`
	LastMessageID    string `json:"last_message_id,omitempty"`
}

type DiscordSyncStateStore interface {
	Load(ctx context.Context, streamID string) (DiscordStreamState, error)
	Save(ctx context.Context, streamID string, state DiscordStreamState) error
}

type DiscordIngestMeta struct {
	SourcePath               string
	Filename                 string
	DiscordUserID            string
	Username                 string
	DisplayName              string
	AvatarHash               string
	CollectionOwnerDiscordID string
	GalleryName              string
	Visibility               string
	IsR18                    bool
	DedupScope               string
	RequireMetadata          bool
	PostedAtUnix             int64
}

type DiscordIngestSink interface {
	ExistingSources(ctx context.Context, paths []string) (map[string]bool, error)
	Ingest(ctx context.Context, meta DiscordIngestMeta, fileBytes []byte) (string, error)
}

type DiscordSyncStats struct {
	Created         int `json:"created"`
	Dup             int `json:"dup"`
	Skipped         int `json:"skipped"`
	Errors          int `json:"errors"`
	RetryableErrors int `json:"retryable_errors"`
}

func IsValidDiscordSnowflake(s string) bool {
	s = strings.TrimSpace(s)
	if len(s) < 15 || len(s) > 22 {
		return false
	}
	for i := range len(s) {
		if s[i] < '0' || s[i] > '9' {
			return false
		}
	}
	return true
}

func DefaultDiscordSyncConfig() DiscordSyncConfig {
	return DiscordSyncConfig{
		Enabled:             false,
		PollIntervalSeconds: defaultDiscordSyncPollSec,
		Channels:            []DiscordSyncChannelConfig{},
	}
}

func NormalizeDiscordSyncConfig(cfg DiscordSyncConfig) DiscordSyncConfig {
	cfg.GuildID = strings.TrimSpace(cfg.GuildID)
	cfg.CollectionOwnerDiscordID = strings.TrimSpace(cfg.CollectionOwnerDiscordID)
	if cfg.PollIntervalSeconds <= 0 {
		cfg.PollIntervalSeconds = defaultDiscordSyncPollSec
	} else {
		cfg.PollIntervalSeconds = min(max(cfg.PollIntervalSeconds, minDiscordSyncPollSec), maxDiscordSyncPollSec)
	}
	channels := make([]DiscordSyncChannelConfig, 0, len(cfg.Channels))
	for _, ch := range cfg.Channels {
		scanThreads := true
		if ch.ScanThreads != nil {
			scanThreads = *ch.ScanThreads
		}
		requireMetadata := true
		if ch.RequireMetadata != nil {
			requireMetadata = *ch.RequireMetadata
		}
		vis := strings.ToLower(strings.TrimSpace(ch.Visibility))
		if vis != "private" {
			vis = "public"
		}
		dedup := strings.ToLower(strings.TrimSpace(ch.DedupScope))
		switch dedup {
		case "owner", "none":
		default:
			dedup = "public"
		}
		var isR18 *bool
		if ch.IsR18 != nil {
			v := *ch.IsR18
			isR18 = &v
		}
		channels = append(channels, DiscordSyncChannelConfig{
			ChannelID:          strings.TrimSpace(ch.ChannelID),
			CollectionName:     trimRunes(ch.CollectionName, 40),
			ThreadAsCollection: ch.ThreadAsCollection,
			ScanThreads:        &scanThreads,
			RequireMetadata:    &requireMetadata,
			Visibility:         vis,
			IsR18:              isR18,
			DedupScope:         dedup,
		})
	}
	cfg.Channels = channels
	return cfg
}

func ValidateDiscordSyncConfig(cfg DiscordSyncConfig) error {
	if cfg.GuildID != "" && !IsValidDiscordSnowflake(cfg.GuildID) {
		return errors.New("Invalid Discord guild ID")
	}
	if cfg.CollectionOwnerDiscordID != "" && !IsValidDiscordSnowflake(cfg.CollectionOwnerDiscordID) {
		return errors.New("Invalid collection owner Discord ID")
	}
	if len(cfg.Channels) > maxDiscordSyncChannels {
		return fmt.Errorf("Too many channels configured (max %d)", maxDiscordSyncChannels)
	}
	seen := make(map[string]struct{}, len(cfg.Channels))
	for _, ch := range cfg.Channels {
		if !IsValidDiscordSnowflake(ch.ChannelID) {
			return errors.New("Invalid Discord channel ID")
		}
		if _, exists := seen[ch.ChannelID]; exists {
			return errors.New("Duplicate Discord channel ID")
		}
		seen[ch.ChannelID] = struct{}{}
		if ch.Visibility != "public" && ch.Visibility != "private" {
			return errors.New("Invalid channel visibility")
		}
		if ch.DedupScope != "public" && ch.DedupScope != "owner" && ch.DedupScope != "none" {
			return errors.New("Invalid channel dedup scope")
		}
	}
	return nil
}

func LoadDiscordSyncConfig() DiscordSyncConfig {
	common.OptionMapRWMutex.RLock()
	raw := strings.TrimSpace(common.OptionMap[OptionDiscordSyncConfig])
	common.OptionMapRWMutex.RUnlock()
	if raw == "" {
		return DefaultDiscordSyncConfig()
	}
	var cfg DiscordSyncConfig
	if err := common.UnmarshalJsonStr(raw, &cfg); err != nil {
		return DefaultDiscordSyncConfig()
	}
	return NormalizeDiscordSyncConfig(cfg)
}

func LoadDiscordBotToken() string {
	common.OptionMapRWMutex.RLock()
	token := strings.TrimSpace(common.OptionMap[OptionDiscordBotToken])
	common.OptionMapRWMutex.RUnlock()
	return token
}

func LoadGalleryBotTokenHash() string {
	common.OptionMapRWMutex.RLock()
	hash := strings.TrimSpace(common.OptionMap[OptionGalleryBotTokenHash])
	common.OptionMapRWMutex.RUnlock()
	return hash
}

func MarshalDiscordSyncConfig(cfg DiscordSyncConfig) (string, error) {
	b, err := common.Marshal(NormalizeDiscordSyncConfig(cfg))
	if err != nil {
		return "", err
	}
	return string(b), nil
}

type discordChannelInfo struct {
	ID             string `json:"id"`
	GuildID        string `json:"guild_id"`
	ParentID       string `json:"parent_id"`
	Name           string `json:"name"`
	Type           int    `json:"type"`
	NSFW           bool   `json:"nsfw"`
	LastMessageID  string `json:"last_message_id"`
	ThreadMetadata *struct {
		Archived         bool   `json:"archived"`
		ArchiveTimestamp string `json:"archive_timestamp"`
	} `json:"thread_metadata"`
}

type discordMessage struct {
	ID        string `json:"id"`
	ChannelID string `json:"channel_id"`
	Timestamp string `json:"timestamp"`
	Author    struct {
		ID         string `json:"id"`
		Username   string `json:"username"`
		GlobalName string `json:"global_name"`
		Avatar     string `json:"avatar"`
		Bot        bool   `json:"bot"`
	} `json:"author"`
	Member *struct {
		Nick string `json:"nick"`
	} `json:"member"`
	Attachments []discordAttachment `json:"attachments"`
}

type discordAttachment struct {
	ID          string `json:"id"`
	Filename    string `json:"filename"`
	ContentType string `json:"content_type"`
	URL         string `json:"url"`
	Size        int64  `json:"size"`
}

func isDiscordForumChannel(channelType int) bool {
	return channelType == 15 || channelType == 16
}

func isSupportedDiscordImage(att discordAttachment) bool {
	ct := strings.ToLower(strings.TrimSpace(att.ContentType))
	if ct == "image/png" || ct == "image/jpeg" || ct == "image/webp" || ct == "image/gif" {
		return true
	}
	ext := strings.ToLower(path.Ext(strings.TrimSpace(att.Filename)))
	return ext == ".png" || ext == ".jpg" || ext == ".jpeg" || ext == ".webp" || ext == ".gif"
}

func discordArchiveFilename(att discordAttachment) (string, bool) {
	name := strings.TrimSpace(att.Filename)
	lower := strings.ToLower(name)
	for _, ext := range []string{".zip", ".tar.gz", ".tgz", ".tar"} {
		if strings.HasSuffix(lower, ext) {
			return name, true
		}
	}
	ct := strings.ToLower(strings.TrimSpace(att.ContentType))
	switch ct {
	case "application/zip", "application/x-zip-compressed":
		if name == "" {
			return "archive.zip", true
		}
		return name + ".zip", true
	case "application/x-tar":
		if name == "" {
			return "archive.tar", true
		}
		return name + ".tar", true
	default:
		return "", false
	}
}
func isAllowedDiscordMediaURL(raw string) bool {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || !strings.EqualFold(u.Scheme, "https") {
		return false
	}
	host := strings.ToLower(u.Hostname())
	return host == "cdn.discordapp.com" || host == "media.discordapp.net"
}

func parseSnowflake(s string) uint64 {
	v, _ := strconv.ParseUint(strings.TrimSpace(s), 10, 64)
	return v
}

func maxSnowflake(a, b string) string {
	if parseSnowflake(b) > parseSnowflake(a) {
		return b
	}
	return a
}

func minSnowflake(a, b string) string {
	if a == "" {
		return b
	}
	if b == "" {
		return a
	}
	if parseSnowflake(b) < parseSnowflake(a) {
		return b
	}
	return a
}

func trimRunes(s string, maxLen int) string {
	s = strings.TrimSpace(s)
	if utf8.RuneCountInString(s) <= maxLen {
		return s
	}
	return strings.TrimSpace(string([]rune(s)[:maxLen]))
}

type DiscordSyncer struct {
	cfg             DiscordSyncConfig
	discordAPIBase  string
	discordBotToken string
	archiveCfg      Config
	discordClient   *http.Client
	mediaClient     *http.Client
	stateStore      DiscordSyncStateStore
	sink            DiscordIngestSink
	logFn           func(string)
}

func NewDiscordSyncer(
	cfg DiscordSyncConfig,
	discordBotToken string,
	galCfg Config,
	stateStore DiscordSyncStateStore,
	sink DiscordIngestSink,
	logFn func(string),
) (*DiscordSyncer, error) {
	cfg = NormalizeDiscordSyncConfig(cfg)
	if err := ValidateDiscordSyncConfig(cfg); err != nil {
		return nil, err
	}
	if len(cfg.Channels) == 0 {
		return nil, errors.New("at least one channel must be configured")
	}
	token := strings.TrimSpace(discordBotToken)
	if token == "" {
		return nil, errors.New("Discord bot token is required")
	}
	if stateStore == nil {
		return nil, errors.New("state store is required")
	}
	if sink == nil {
		return nil, errors.New("ingest sink is required")
	}
	if galCfg.MaxFileBytes <= 0 {
		galCfg.MaxFileBytes = DefaultMaxFileBytes
	}
	if galCfg.MaxArchiveBytes <= 0 {
		galCfg.MaxArchiveBytes = DefaultMaxArchiveBytes
	}
	if galCfg.MaxArchiveEntries <= 0 {
		galCfg.MaxArchiveEntries = DefaultMaxArchiveEntries
	}
	if galCfg.MaxExtractedBytes <= 0 {
		galCfg.MaxExtractedBytes = DefaultMaxExtractedBytes
	}
	mediaClient := &http.Client{
		Timeout: 120 * time.Second,
		CheckRedirect: func(req *http.Request, via []*http.Request) error {
			if len(via) >= 5 {
				return errors.New("too many redirects")
			}
			if !isAllowedDiscordMediaURL(req.URL.String()) {
				return errors.New("redirect to disallowed host blocked")
			}
			return nil
		},
	}
	return &DiscordSyncer{
		cfg:             cfg,
		discordAPIBase:  defaultDiscordAPIBase,
		discordBotToken: token,
		archiveCfg:      galCfg,
		discordClient:   &http.Client{Timeout: 30 * time.Second},
		mediaClient:     mediaClient,
		stateStore:      stateStore,
		sink:            sink,
		logFn:           logFn,
	}, nil
}

func (s *DiscordSyncer) logf(format string, args ...any) {
	if s.logFn == nil {
		return
	}
	s.logFn(fmt.Sprintf(format, args...))
}

func (s *DiscordSyncer) discordGET(ctx context.Context, apiPath string, out any) error {
	endpoint := s.discordAPIBase + apiPath
	for attempt := range 4 {
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
		if err != nil {
			return err
		}
		req.Header.Set("Authorization", "Bot "+s.discordBotToken)
		req.Header.Set("User-Agent", "moyan-gallery-sync/1.0")
		resp, err := s.discordClient.Do(req)
		if err != nil {
			if attempt == 3 || ctx.Err() != nil {
				return err
			}
			select {
			case <-ctx.Done():
				return ctx.Err()
			case <-time.After(time.Duration(attempt+1) * 2 * time.Second):
			}
			continue
		}
		body, readErr := io.ReadAll(io.LimitReader(resp.Body, 16<<20))
		_ = resp.Body.Close()
		if readErr != nil {
			return readErr
		}
		if resp.StatusCode == http.StatusTooManyRequests {
			wait := parseRetryAfter(resp.Header.Get("Retry-After"), body)
			s.logf("gallery discord sync: rate limited on %s, waiting %s", apiPath, wait)
			select {
			case <-ctx.Done():
				return ctx.Err()
			case <-time.After(wait):
			}
			continue
		}
		if resp.StatusCode >= 300 {
			return fmt.Errorf("discord GET %s returned HTTP %d", apiPath, resp.StatusCode)
		}
		if err := common.Unmarshal(body, out); err != nil {
			return fmt.Errorf("decode discord GET %s: %w", apiPath, err)
		}
		if resp.Header.Get("X-RateLimit-Remaining") == "0" {
			if secs, convErr := strconv.ParseFloat(resp.Header.Get("X-RateLimit-Reset-After"), 64); convErr == nil && secs > 0 {
				wait := min(time.Duration(secs*float64(time.Second))+100*time.Millisecond, 30*time.Second)
				select {
				case <-ctx.Done():
					return ctx.Err()
				case <-time.After(wait):
				}
			}
		}
		return nil
	}
	return fmt.Errorf("discord GET %s exhausted retries", apiPath)
}

func parseRetryAfter(headerVal string, body []byte) time.Duration {
	if secs, err := strconv.ParseFloat(strings.TrimSpace(headerVal), 64); err == nil && secs > 0 {
		return min(time.Duration(secs*float64(time.Second))+200*time.Millisecond, 60*time.Second)
	}
	var payload struct {
		RetryAfter float64 `json:"retry_after"`
	}
	if err := common.Unmarshal(body, &payload); err == nil && payload.RetryAfter > 0 {
		return min(time.Duration(payload.RetryAfter*float64(time.Second))+200*time.Millisecond, 60*time.Second)
	}
	return 2 * time.Second
}

func (s *DiscordSyncer) existingSources(ctx context.Context, paths []string) (map[string]bool, error) {
	existing := make(map[string]bool)
	for start := 0; start < len(paths); start += discordSyncCheckBatchSize {
		end := min(start+discordSyncCheckBatchSize, len(paths))
		found, err := s.sink.ExistingSources(ctx, paths[start:end])
		if err != nil {
			return nil, err
		}
		for p, ok := range found {
			if ok {
				existing[p] = true
			}
		}
	}
	return existing, nil
}

var errPermanentMediaSkip = errors.New("permanent media skip")

func (s *DiscordSyncer) downloadDiscordAttachment(ctx context.Context, rawURL string, maxBytes int64) ([]byte, error) {
	if !isAllowedDiscordMediaURL(rawURL) {
		return nil, fmt.Errorf("%w: attachment URL host not allowed", errPermanentMediaSkip)
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, rawURL, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", "moyan-gallery-sync/1.0")
	resp, err := s.mediaClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusNotFound || resp.StatusCode == http.StatusGone {
		return nil, fmt.Errorf("%w: attachment returned HTTP %d", errPermanentMediaSkip, resp.StatusCode)
	}
	if resp.StatusCode >= 300 {
		return nil, fmt.Errorf("attachment download returned HTTP %d", resp.StatusCode)
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, maxBytes+1))
	if err != nil {
		return nil, err
	}
	if int64(len(data)) > maxBytes {
		return nil, fmt.Errorf("%w: %v", errPermanentMediaSkip, ErrFileTooLarge)
	}
	return data, nil
}

func (s *DiscordSyncer) ingestBytes(
	ctx context.Context,
	sourcePath, filename, discordUserID, username, displayName, avatarHash, galleryName string,
	chCfg DiscordSyncChannelConfig,
	isR18 bool,
	postedAt int64,
	imgBytes []byte,
	stats *DiscordSyncStats,
) int {
	if chCfg.shouldRequireMetadata() && !ParseImageMetadata(imgBytes, filename).HasMetadata {
		stats.Skipped++
		return 0
	}
	status, upErr := s.sink.Ingest(ctx, DiscordIngestMeta{
		SourcePath:               sourcePath,
		Filename:                 filename,
		DiscordUserID:            discordUserID,
		Username:                 username,
		DisplayName:              displayName,
		AvatarHash:               avatarHash,
		CollectionOwnerDiscordID: s.cfg.CollectionOwnerDiscordID,
		GalleryName:              galleryName,
		Visibility:               chCfg.Visibility,
		IsR18:                    isR18,
		DedupScope:               chCfg.DedupScope,
		RequireMetadata:          chCfg.shouldRequireMetadata(),
		PostedAtUnix:             postedAt,
	}, imgBytes)
	if upErr != nil {
		s.logf("gallery discord sync: ingest failed %s: %v", sourcePath, upErr)
		stats.Errors++
		stats.RetryableErrors++
		return 1
	}
	switch status {
	case "created":
		stats.Created++
	case "dup":
		stats.Dup++
	case "banned_author", "invalid_file", "skipped":
		stats.Skipped++
	default:
		s.logf("gallery discord sync: ingest returned %s for %s", status, sourcePath)
		stats.Errors++
		stats.RetryableErrors++
		return 1
	}
	return 0
}

func (s *DiscordSyncer) syncMessagesPage(
	ctx context.Context,
	guildID, streamID, galleryName string,
	chCfg DiscordSyncChannelConfig,
	isR18 bool,
	msgs []discordMessage,
	stats *DiscordSyncStats,
) (int, error) {
	type pendingItem struct {
		msg         discordMessage
		att         discordAttachment
		sourcePath  string
		displayName string
		postedAt    int64
		archiveName string
		isArchive   bool
	}
	var candidates []pendingItem
	var sourcePaths []string
	for _, msg := range msgs {
		if msg.Author.Bot || msg.Author.ID == "" {
			continue
		}
		var postedAt int64
		if ts, err := time.Parse(time.RFC3339Nano, msg.Timestamp); err == nil {
			postedAt = ts.Unix()
		}
		displayName := msg.Author.GlobalName
		if msg.Member != nil && strings.TrimSpace(msg.Member.Nick) != "" {
			displayName = msg.Member.Nick
		}
		if strings.TrimSpace(displayName) == "" {
			displayName = msg.Author.Username
		}
		for _, att := range msg.Attachments {
			if arcName, ok := discordArchiveFilename(att); ok {
				if att.Size > s.archiveCfg.MaxArchiveBytes {
					stats.Skipped++
					continue
				}
				srcPath := fmt.Sprintf("discord:%s/%s/%s/%s", guildID, streamID, msg.ID, att.ID)
				candidates = append(candidates, pendingItem{
					msg:         msg,
					att:         att,
					sourcePath:  srcPath,
					displayName: displayName,
					postedAt:    postedAt,
					archiveName: arcName,
					isArchive:   true,
				})
				continue
			}
			if !isSupportedDiscordImage(att) {
				continue
			}
			if att.Size > s.archiveCfg.MaxFileBytes {
				stats.Skipped++
				continue
			}
			srcPath := fmt.Sprintf("discord:%s/%s/%s/%s", guildID, streamID, msg.ID, att.ID)
			candidates = append(candidates, pendingItem{
				msg:         msg,
				att:         att,
				sourcePath:  srcPath,
				displayName: displayName,
				postedAt:    postedAt,
			})
			sourcePaths = append(sourcePaths, srcPath)
		}
	}
	if len(candidates) == 0 {
		return 0, nil
	}
	existing := map[string]bool{}
	if len(sourcePaths) > 0 {
		var err error
		existing, err = s.existingSources(ctx, sourcePaths)
		if err != nil {
			return 0, err
		}
	}
	retryable := 0
	for _, item := range candidates {
		if ctx.Err() != nil {
			return retryable + 1, ctx.Err()
		}
		if !item.isArchive {
			if existing[item.sourcePath] {
				stats.Dup++
				continue
			}
			imgBytes, dlErr := s.downloadDiscordAttachment(ctx, item.att.URL, s.archiveCfg.MaxFileBytes)
			if dlErr != nil {
				if errors.Is(dlErr, errPermanentMediaSkip) {
					s.logf("gallery discord sync: permanently skipped %s: %v", item.sourcePath, dlErr)
					stats.Skipped++
				} else {
					s.logf("gallery discord sync: download failed %s: %v", item.sourcePath, dlErr)
					stats.Errors++
					stats.RetryableErrors++
					retryable++
				}
				continue
			}
			retryable += s.ingestBytes(
				ctx,
				item.sourcePath,
				item.att.Filename,
				item.msg.Author.ID,
				item.msg.Author.Username,
				item.displayName,
				item.msg.Author.Avatar,
				galleryName,
				chCfg,
				isR18,
				item.postedAt,
				imgBytes,
				stats,
			)
			continue
		}

		archiveBytes, dlErr := s.downloadDiscordAttachment(ctx, item.att.URL, s.archiveCfg.MaxArchiveBytes)
		if dlErr != nil {
			if errors.Is(dlErr, errPermanentMediaSkip) {
				s.logf("gallery discord sync: permanently skipped archive %s: %v", item.sourcePath, dlErr)
				stats.Skipped++
			} else {
				s.logf("gallery discord sync: archive download failed %s: %v", item.sourcePath, dlErr)
				stats.Errors++
				stats.RetryableErrors++
				retryable++
			}
			continue
		}
		archiveSum := sha256.Sum256(archiveBytes)
		archiveSha := hex.EncodeToString(archiveSum[:])
		entries, extErr := ExtractArchiveImages(s.archiveCfg, item.archiveName, archiveBytes)
		archiveBytes = nil
		if extErr != nil {
			s.logf("gallery discord sync: archive extract skipped %s (%s sha256=%s): %v", item.sourcePath, item.archiveName, archiveSha[:12], extErr)
			stats.Skipped++
			continue
		}
		s.logf("gallery discord sync: extracted archive %s (%s sha256=%s entries=%d)", item.sourcePath, item.archiveName, archiveSha[:12], len(entries))
		if len(entries) == 0 {
			continue
		}
		entryPaths := make([]string, len(entries))
		for i, entry := range entries {
			sum := sha256.Sum256(entry.Data)
			entryPaths[i] = item.sourcePath + "/" + hex.EncodeToString(sum[:])
		}
		existingEntries, checkErr := s.existingSources(ctx, entryPaths)
		if checkErr != nil {
			return retryable + 1, checkErr
		}
		for i, entry := range entries {
			if ctx.Err() != nil {
				return retryable + 1, ctx.Err()
			}
			if existingEntries[entryPaths[i]] {
				stats.Dup++
				continue
			}
			r := s.ingestBytes(
				ctx,
				entryPaths[i],
				entry.Filename,
				item.msg.Author.ID,
				item.msg.Author.Username,
				item.displayName,
				item.msg.Author.Avatar,
				galleryName,
				chCfg,
				isR18,
				item.postedAt,
				entry.Data,
				stats,
			)
			if r == 0 {
				existingEntries[entryPaths[i]] = true
			}
			retryable += r
		}
	}
	return retryable, nil
}

func (s *DiscordSyncer) syncStream(
	ctx context.Context,
	guildID, streamID, galleryName string,
	chCfg DiscordSyncChannelConfig,
	isR18 bool,
	stats *DiscordSyncStats,
) error {
	st, err := s.stateStore.Load(ctx, streamID)
	if err != nil {
		return err
	}
	if !st.BackfillDone {
		for {
			if ctx.Err() != nil {
				return ctx.Err()
			}
			apiPath := fmt.Sprintf("/channels/%s/messages?limit=100", url.PathEscape(streamID))
			if st.BackfillBeforeID != "" {
				apiPath += "&before=" + url.QueryEscape(st.BackfillBeforeID)
			}
			var msgs []discordMessage
			if err := s.discordGET(ctx, apiPath, &msgs); err != nil {
				return err
			}
			if len(msgs) == 0 {
				st.BackfillDone = true
				st.LastMessageID = maxSnowflake(st.LastMessageID, st.PendingNewestID)
				st.BackfillBeforeID = ""
				st.PendingNewestID = ""
				return s.stateStore.Save(ctx, streamID, st)
			}
			var minID string
			for _, m := range msgs {
				st.PendingNewestID = maxSnowflake(st.PendingNewestID, m.ID)
				minID = minSnowflake(minID, m.ID)
			}
			retryable, err := s.syncMessagesPage(ctx, guildID, streamID, galleryName, chCfg, isR18, msgs, stats)
			if err != nil {
				return err
			}
			if retryable > 0 {
				return s.stateStore.Save(ctx, streamID, st)
			}
			if len(msgs) < 100 {
				st.BackfillDone = true
				st.LastMessageID = maxSnowflake(st.LastMessageID, st.PendingNewestID)
				st.BackfillBeforeID = ""
				st.PendingNewestID = ""
				return s.stateStore.Save(ctx, streamID, st)
			}
			st.BackfillBeforeID = minID
			if err := s.stateStore.Save(ctx, streamID, st); err != nil {
				return err
			}
		}
	}

	for {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		apiPath := fmt.Sprintf("/channels/%s/messages?limit=100", url.PathEscape(streamID))
		if st.LastMessageID != "" {
			apiPath += "&after=" + url.QueryEscape(st.LastMessageID)
		}
		var msgs []discordMessage
		if err := s.discordGET(ctx, apiPath, &msgs); err != nil {
			return err
		}
		if len(msgs) == 0 {
			return nil
		}
		maxID := st.LastMessageID
		for _, m := range msgs {
			maxID = maxSnowflake(maxID, m.ID)
		}
		retryable, err := s.syncMessagesPage(ctx, guildID, streamID, galleryName, chCfg, isR18, msgs, stats)
		if err != nil {
			return err
		}
		if retryable > 0 {
			return nil
		}
		st.LastMessageID = maxID
		if err := s.stateStore.Save(ctx, streamID, st); err != nil {
			return err
		}
		if len(msgs) < 100 {
			return nil
		}
	}
}

func (s *DiscordSyncer) listArchivedThreads(ctx context.Context, parentID string) ([]discordChannelInfo, error) {
	var all []discordChannelInfo
	before := ""
	for {
		apiPath := fmt.Sprintf("/channels/%s/threads/archived/public?limit=100", url.PathEscape(parentID))
		if before != "" {
			apiPath += "&before=" + url.QueryEscape(before)
		}
		var page struct {
			Threads []discordChannelInfo `json:"threads"`
			HasMore bool                 `json:"has_more"`
		}
		if err := s.discordGET(ctx, apiPath, &page); err != nil {
			return all, err
		}
		all = append(all, page.Threads...)
		if !page.HasMore || len(page.Threads) == 0 {
			return all, nil
		}
		last := page.Threads[len(page.Threads)-1]
		if last.ThreadMetadata == nil || last.ThreadMetadata.ArchiveTimestamp == "" || last.ThreadMetadata.ArchiveTimestamp == before {
			return all, nil
		}
		before = last.ThreadMetadata.ArchiveTimestamp
	}
}

func (s *DiscordSyncer) SyncOnce(ctx context.Context) (DiscordSyncStats, error) {
	var stats DiscordSyncStats
	var firstErr error
	recordErr := func(err error) {
		if err != nil && firstErr == nil {
			firstErr = err
		}
	}

	activeByParent := make(map[string][]discordChannelInfo)
	if s.cfg.GuildID != "" {
		var activeResp struct {
			Threads []discordChannelInfo `json:"threads"`
		}
		if err := s.discordGET(ctx, fmt.Sprintf("/guilds/%s/threads/active", url.PathEscape(s.cfg.GuildID)), &activeResp); err != nil {
			s.logf("gallery discord sync: warning listing active threads failed: %v", err)
		} else {
			for _, th := range activeResp.Threads {
				activeByParent[th.ParentID] = append(activeByParent[th.ParentID], th)
			}
		}
	}

	for _, chCfg := range s.cfg.Channels {
		if ctx.Err() != nil {
			recordErr(ctx.Err())
			break
		}
		var ch discordChannelInfo
		if err := s.discordGET(ctx, fmt.Sprintf("/channels/%s", url.PathEscape(chCfg.ChannelID)), &ch); err != nil {
			s.logf("gallery discord sync: failed to load channel %s: %v", chCfg.ChannelID, err)
			stats.Errors++
			recordErr(err)
			continue
		}
		guildID := ch.GuildID
		if guildID == "" {
			guildID = s.cfg.GuildID
		}
		isR18 := ch.NSFW
		if chCfg.IsR18 != nil {
			isR18 = *chCfg.IsR18
		}
		baseCollection := trimRunes(chCfg.CollectionName, 40)
		if baseCollection == "" {
			baseCollection = trimRunes(ch.Name, 40)
		}
		if !isDiscordForumChannel(ch.Type) {
			if err := s.syncStream(ctx, guildID, ch.ID, baseCollection, chCfg, isR18, &stats); err != nil {
				s.logf("gallery discord sync: channel %s failed: %v", ch.ID, err)
				stats.Errors++
				recordErr(err)
			}
		}
		if chCfg.shouldScanThreads() || isDiscordForumChannel(ch.Type) {
			seen := make(map[string]discordChannelInfo)
			for _, th := range activeByParent[ch.ID] {
				seen[th.ID] = th
			}
			archived, err := s.listArchivedThreads(ctx, ch.ID)
			if err != nil {
				s.logf("gallery discord sync: warning listing archived threads for %s failed: %v", ch.ID, err)
			}
			for _, th := range archived {
				seen[th.ID] = th
			}
			for _, th := range seen {
				if ctx.Err() != nil {
					recordErr(ctx.Err())
					break
				}
				thState, loadErr := s.stateStore.Load(ctx, th.ID)
				if loadErr == nil && thState.BackfillDone && th.ThreadMetadata != nil && th.ThreadMetadata.Archived &&
					th.LastMessageID != "" && parseSnowflake(thState.LastMessageID) >= parseSnowflake(th.LastMessageID) {
					continue
				}
				colName := baseCollection
				if chCfg.ThreadAsCollection {
					if title := trimRunes(th.Name, 40); title != "" {
						colName = title
					}
				}
				threadR18 := isR18 || th.NSFW
				if chCfg.IsR18 != nil {
					threadR18 = *chCfg.IsR18
				}
				if err := s.syncStream(ctx, guildID, th.ID, colName, chCfg, threadR18, &stats); err != nil {
					s.logf("gallery discord sync: thread %s failed: %v", th.ID, err)
					stats.Errors++
					recordErr(err)
				}
			}
		}
	}
	s.logf("gallery discord sync: pass done created=%d dup=%d skipped=%d errors=%d", stats.Created, stats.Dup, stats.Skipped, stats.Errors)
	return stats, firstErr
}
