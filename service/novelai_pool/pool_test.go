package novelaipool

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"

	"github.com/QuantumNous/new-api/model"
	"github.com/glebarez/sqlite"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
)

func randomHexKey(t *testing.T) string {
	t.Helper()
	buf := make([]byte, 32)
	_, err := rand.Read(buf)
	require.NoError(t, err)
	return hex.EncodeToString(buf)
}

func setupPoolTestDB(t *testing.T) {
	t.Helper()
	prevDB := model.DB
	dbPath := filepath.Join(t.TempDir(), "pool.db")
	db, err := gorm.Open(sqlite.Open(dbPath), &gorm.Config{})
	require.NoError(t, err)
	require.NoError(t, db.AutoMigrate(&model.NovelAIContributedKey{}, &model.GalleryUser{}))
	model.DB = db
	t.Cleanup(func() {
		model.DB = prevDB
		ResetKeyRingCache()
		if sqlDB, err := db.DB(); err == nil {
			_ = sqlDB.Close()
		}
	})
}

func intPtr(v int) *int           { return &v }
func boolPtr(v bool) *bool        { return &v }
func floatPtr(v float64) *float64 { return &v }

func TestCryptoKeyRingRotationAndValidation(t *testing.T) {
	ResetKeyRingCache()
	t.Setenv(EnvMasterKey, "")
	t.Setenv(EnvMasterKeys, "")
	assert.False(t, IsMasterKeyConfigured())
	_, _, err := EncryptAPIKey("pst-validtoken1234", "1001")
	require.ErrorIs(t, err, ErrMasterKeyMissing)

	v1 := randomHexKey(t)
	v2 := randomHexKey(t)
	t.Setenv(EnvMasterKeys, "v1:"+v1)
	ResetKeyRingCache()
	require.True(t, IsMasterKeyConfigured())

	fp1, err := ComputeKeyFingerprint("pst-validtoken1234")
	require.NoError(t, err)
	ct1, ver1, err := EncryptAPIKey("pst-validtoken1234", "1001")
	require.NoError(t, err)
	assert.Equal(t, 1, ver1)

	// Rotate to v2 while retaining v1 for decryption & fingerprint stability.
	t.Setenv(EnvMasterKeys, "v1:"+v1+",v2:"+v2)
	ResetKeyRingCache()

	fp2, err := ComputeKeyFingerprint("pst-validtoken1234")
	require.NoError(t, err)
	assert.Equal(t, fp1, fp2)

	plain1, err := DecryptAPIKey(ct1, "1001", 1)
	require.NoError(t, err)
	assert.Equal(t, "pst-validtoken1234", plain1)

	// Cross-user AAD tampering must fail.
	_, err = DecryptAPIKey(ct1, "9999", 1)
	require.ErrorIs(t, err, ErrDecryptFailed)

	ct2, ver2, err := EncryptAPIKey("pst-validtoken5678", "1001")
	require.NoError(t, err)
	assert.Equal(t, 2, ver2)
	plain2, err := DecryptAPIKey(ct2, "1001", 2)
	require.NoError(t, err)
	assert.Equal(t, "pst-validtoken5678", plain2)

	// Prefix validation rejects passwords and short-lived JWTs.
	_, err = ValidateNovelAIKeyFormat("eyJhbGciOiJIUzI1NiJ9.payload")
	require.ErrorIs(t, err, ErrKeyFormatInvalid)
	_, err = ValidateNovelAIKeyFormat("pst-has space123")
	require.ErrorIs(t, err, ErrKeyFormatInvalid)
	valid, err := ValidateNovelAIKeyFormat("  pst-goodtoken9876  ")
	require.NoError(t, err)
	assert.Equal(t, "pst-goodtoken9876", valid)
	assert.Equal(t, "pst-••••9876", MaskNovelAIKeyHint(valid))
}

func TestClassifyRequestAndPolicySafety(t *testing.T) {
	cases := []struct {
		name        string
		path        string
		body        string
		wantErr     string
		wantAnlas   bool
		wantV5      bool
		wantSamples int
	}{
		{
			name:        "free v4.5 opus generation",
			path:        "/ai/generate-image",
			body:        `{"model":"nai-diffusion-4-5-full","parameters":{"width":832,"height":1216,"steps":28,"n_samples":1}}`,
			wantAnlas:   false,
			wantSamples: 1,
		},
		{
			name:    "duplicate key in parameters rejected",
			path:    "/ai/generate-image",
			body:    `{"model":"nai-diffusion-4-5-full","parameters":{"width":832,"height":1216,"steps":28,"steps":50}}`,
			wantErr: "duplicate JSON keys",
		},
		{
			name:    "top-level n rejected",
			path:    "/ai/generate-image",
			body:    `{"model":"nai-diffusion-4-5-full","n":4,"parameters":{"width":832,"height":1216}}`,
			wantErr: "top-level n",
		},
		{
			name:    "fractional steps rejected",
			path:    "/ai/generate-image",
			body:    `{"model":"nai-diffusion-4-5-full","parameters":{"width":832,"height":1216,"steps":28.5}}`,
			wantErr: "steps",
		},
		{
			name:        "v5 generation flagged",
			path:        "/ai/generate-image",
			body:        `{"model":"nai-diffusion-5-full","parameters":{"width":832,"height":1216,"steps":28,"n_samples":1}}`,
			wantAnlas:   true,
			wantV5:      true,
			wantSamples: 1,
		},
		{
			name:        "unknown future model treated conservatively as Anlas",
			path:        "/ai/generate-image",
			body:        `{"model":"nai-diffusion-6-ultra","parameters":{"width":832,"height":1216,"steps":28,"n_samples":1}}`,
			wantAnlas:   true,
			wantSamples: 1,
		},
		{
			name:      "encode vibe requires Anlas",
			path:      "/ai/encode-vibe",
			body:      `{"model":"nai-diffusion-5-full","image":"aGVsbG8="}`,
			wantAnlas: true,
			wantV5:    true,
		},
		{
			name:        "reference image requires Anlas",
			path:        "/ai/generate-image",
			body:        `{"model":"nai-diffusion-4-5-full","parameters":{"width":832,"height":1216,"steps":28,"reference_image_multiple":["abc"]}}`,
			wantAnlas:   true,
			wantSamples: 1,
		},
		{
			name:        "cached img2img key requires Anlas",
			path:        "/ai/generate-image-stream",
			body:        `{"model":"nai-diffusion-4-5-full","parameters":{"width":832,"height":1216,"steps":28,"image_cache_secret_key":"k1"}}`,
			wantAnlas:   true,
			wantSamples: 1,
		},
		{
			name:        "cached mask key requires Anlas",
			path:        "/ai/generate-image-stream",
			body:        `{"model":"nai-diffusion-4-5-full","parameters":{"width":832,"height":1216,"steps":28,"mask_cache_secret_key":"m1"}}`,
			wantAnlas:   true,
			wantSamples: 1,
		},
		{
			name:        "cached reference list requires Anlas",
			path:        "/ai/generate-image-stream",
			body:        `{"model":"nai-diffusion-4-5-full","parameters":{"width":832,"height":1216,"steps":28,"reference_image_multiple_cached":[{"cache_secret_key":"r1"}]}}`,
			wantAnlas:   true,
			wantSamples: 1,
		},
		{
			name:        "cached director reference list requires Anlas",
			path:        "/ai/generate-image-stream",
			body:        `{"model":"nai-diffusion-4-5-full","parameters":{"width":832,"height":1216,"steps":28,"director_reference_images_cached":[{"cache_secret_key":"d1"},{"cache_secret_key":"d2"}]}}`,
			wantAnlas:   true,
			wantSamples: 1,
		},
		{
			name:        "cached single reference key requires Anlas",
			path:        "/ai/generate-image-stream",
			body:        `{"model":"nai-diffusion-4-5-full","parameters":{"width":832,"height":1216,"steps":28,"reference_image_cache_secret_key":"ref1"}}`,
			wantAnlas:   true,
			wantSamples: 1,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			class, err := ClassifyRequest(tc.path, []byte(tc.body))
			if tc.wantErr != "" {
				require.ErrorContains(t, err, tc.wantErr)
				return
			}
			require.NoError(t, err)
			assert.Equal(t, tc.wantAnlas, class.RequiresAnlas)
			assert.Equal(t, tc.wantV5, class.IsV5)
			if tc.wantSamples > 0 {
				assert.Equal(t, tc.wantSamples, class.Samples)
			}
		})
	}

	now := time.Now()
	baseKey := DefaultNovelAIContributedPolicy()
	baseKey.UpstreamTier = intPtr(3)
	baseKey.UpstreamActive = boolPtr(true)
	baseKey.UpstreamUsagePercent = floatPtr(80)
	baseKey.UpstreamFixedAnlas = intPtr(105)
	baseKey.UpstreamPurchasedAnlas = intPtr(500)
	baseKey.UpstreamIsNegative = boolPtr(false)
	baseKey.AllowAnlas = true
	baseKey.AllowPurchasedAnlas = false
	baseKey.ReserveAnlas = 100
	baseKey.MaxPixels = 2048 * 2048
	baseKey.MaxSteps = 50
	baseKey.MaxSamples = 4

	// Single large request costs far more than 5 Anlas buffer above reserve=100.
	bigReq, err := ClassifyRequest("/ai/generate-image", []byte(`{"model":"nai-diffusion-4-5-full","parameters":{"width":2048,"height":2048,"steps":50,"n_samples":4}}`))
	require.NoError(t, err)
	assert.Greater(t, bigReq.EstimatedMaxAnlas, 5)
	ok, reason := MatchesPolicy(&baseKey, bigReq, now)
	assert.False(t, ok)
	assert.Equal(t, "reserve_fixed_anlas", reason)

	// Non-Opus account cannot serve "free" V4.5 when AllowAnlas is false.
	nonOpus := DefaultNovelAIContributedPolicy()
	nonOpus.UpstreamTier = intPtr(1)
	nonOpus.UpstreamActive = boolPtr(true)
	freeReq, err := ClassifyRequest("/ai/generate-image", []byte(`{"model":"nai-diffusion-4-5-full","parameters":{"width":832,"height":1216,"steps":28,"n_samples":1}}`))
	require.NoError(t, err)
	ok, reason = MatchesPolicy(&nonOpus, freeReq, now)
	assert.False(t, ok)
	assert.Equal(t, "anlas_disabled", reason)

	// V5 fails closed when usage.percent snapshot is missing.
	missingUsage := DefaultNovelAIContributedPolicy()
	missingUsage.UpstreamTier = intPtr(3)
	missingUsage.UpstreamActive = boolPtr(true)
	v5Req, err := ClassifyRequest("/ai/generate-image", []byte(`{"model":"nai-diffusion-5-full","parameters":{"width":832,"height":1216,"steps":28,"n_samples":1}}`))
	require.NoError(t, err)
	ok, reason = MatchesPolicy(&missingUsage, v5Req, now)
	assert.False(t, ok)
	assert.Equal(t, "usage_snapshot_missing", reason)
}

func TestSchedulerPendingReconcileRevokeAndAnonymousBucket(t *testing.T) {
	setupPoolTestDB(t)
	t.Setenv(EnvMasterKey, randomHexKey(t))
	ResetKeyRingCache()

	var anlasRemaining atomic.Int64
	anlasRemaining.Store(200)
	var failProbe atomic.Bool
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if failProbe.Load() {
			w.WriteHeader(http.StatusInternalServerError)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"tier":3,"active":true,"trainingStepsLeft":{"fixedTrainingStepsLeft":` +
			strconvItoa(int(anlasRemaining.Load())) +
			`,"purchasedTrainingSteps":0},"usage":{"percent":75,"purchasedPercent":0,"isNegative":false}}`))
	}))
	defer srv.Close()
	t.Setenv(EnvAPIBaseURL, srv.URL)

	rawKey := "pst-schedulertest1234"
	ct, ver, err := EncryptAPIKey(rawKey, "discord-1")
	require.NoError(t, err)
	fp, err := ComputeKeyFingerprint(rawKey)
	require.NoError(t, err)

	author := model.GalleryUser{DiscordId: "discord-1", Username: "alice", DisplayName: "Alice"}
	require.NoError(t, model.DB.Create(&author).Error)

	entry := DefaultNovelAIContributedPolicy()
	entry.GalleryUserId = author.Id
	entry.DiscordId = "discord-1"
	entry.ActiveFingerprint = fp
	entry.KeyHint = MaskNovelAIKeyHint(rawKey)
	entry.KeyCiphertext = ct
	entry.KeyVersion = ver
	entry.ShowInList = false
	entry.Note = "secret-personal-note"
	entry.AllowAnlas = true
	entry.AllocatedAnlas = 100
	entry.UpstreamTier = intPtr(3)
	entry.UpstreamActive = boolPtr(true)
	entry.UpstreamFixedAnlas = intPtr(200)
	entry.UpstreamPurchasedAnlas = intPtr(0)
	entry.UpstreamUsagePercent = floatPtr(75)
	entry.LastSyncedAt = time.Now().Unix()
	require.NoError(t, model.CreateNovelAIContributedKey(&entry))

	// Anonymous entry must be aggregated without leaking note or live status.
	summary, err := BuildSummary("")
	require.NoError(t, err)
	assert.Empty(t, summary.Contributors)
	require.NotNil(t, summary.AnonymousBucket)
	assert.Equal(t, 1, summary.AnonymousBucket.KeyCount)

	agg, err := BuildSubscriptionAggregate()
	require.NoError(t, err)
	assert.Equal(t, true, agg["shared_pool"])
	assert.Equal(t, 3, agg["tier"])
	assert.Contains(t, agg, "trainingStepsLeft")
	assert.Contains(t, agg, "usage")

	// Simulate successful request where after-snapshot fails -> pending_reconcile.
	req, err := ClassifyRequest("/ai/generate-image", []byte(`{"model":"nai-diffusion-4-5-full","parameters":{"width":832,"height":1216,"steps":28,"n_samples":1}}`))
	require.NoError(t, err)
	lease := AcquireLease(context.Background(), req, nil)
	require.NotNil(t, lease)
	anlasRemaining.Store(190)
	failProbe.Store(true)
	lease.Release(ReleaseOutcome{StatusCode: 200, Completed: true, ImagesServed: 1})

	afterPending, err := model.GetNovelAIContributedKeyByID(entry.Id)
	require.NoError(t, err)
	assert.True(t, afterPending.PendingReconcile)
	assert.Equal(t, "pending_reconcile", DisplayStatus(afterPending, time.Now()))

	// Next lease reconciles the 10 Anlas delta before proceeding.
	failProbe.Store(false)
	lease2 := AcquireLease(context.Background(), req, nil)
	require.NotNil(t, lease2)
	lease2.Release(ReleaseOutcome{StatusCode: 400})

	reconciled, err := model.GetNovelAIContributedKeyByID(entry.Id)
	require.NoError(t, err)
	assert.False(t, reconciled.PendingReconcile)
	assert.Equal(t, 10, reconciled.UsedAnlas)

	// Revoke releases active_fingerprint so the same pst- token can be re-added.
	require.NoError(t, model.RevokeNovelAIContributedKey(entry.Id, "discord-1"))
	revoked, err := model.GetNovelAIContributedKeyByID(entry.Id)
	require.NoError(t, err)
	assert.Equal(t, "", revoked.KeyCiphertext)
	assert.Equal(t, model.NovelAIContributionStatusRevoked, revoked.Status)

	entry2 := DefaultNovelAIContributedPolicy()
	entry2.GalleryUserId = author.Id
	entry2.DiscordId = "discord-1"
	entry2.ActiveFingerprint = fp
	entry2.KeyHint = MaskNovelAIKeyHint(rawKey)
	entry2.KeyCiphertext = ct
	entry2.KeyVersion = ver
	require.NoError(t, model.CreateNovelAIContributedKey(&entry2))
}

func strconvItoa(v int) string {
	return string(appendInt(nil, v))
}

func appendInt(dst []byte, v int) []byte {
	if v == 0 {
		return append(dst, '0')
	}
	var buf [20]byte
	i := len(buf)
	for v > 0 {
		i--
		buf[i] = byte('0' + v%10)
		v /= 10
	}
	return append(dst, buf[i:]...)
}
