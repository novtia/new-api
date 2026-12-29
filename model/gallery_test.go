package model

import (
	"testing"

	"github.com/glebarez/sqlite"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
)

func setupGalleryTestDB(t *testing.T) *gorm.DB {
	t.Helper()
	db, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{})
	require.NoError(t, err)
	require.NoError(t, db.AutoMigrate(&User{}, &PublicKeyClaim{}, &GalleryUser{}, &GallerySession{}, &GalleryCollection{}, &GalleryArtwork{}, &GalleryFavorite{}, &GalleryQuotaLock{}))
	require.NoError(t, EnsureGalleryQuotaLockRow(db))
	// Re-run migration to prove idempotency.
	require.NoError(t, db.AutoMigrate(&GalleryUser{}, &GallerySession{}, &GalleryCollection{}, &GalleryArtwork{}, &GalleryFavorite{}, &GalleryQuotaLock{}))
	require.NoError(t, EnsureGalleryQuotaLockRow(db))
	return db
}

func TestGalleryDiscordUserAndSessionLifecycle(t *testing.T) {
	db := setupGalleryTestDB(t)
	// Seed an unrelated New API user with the same numeric ID to prove author lookup ignores users table.
	require.NoError(t, db.Create(&User{Id: 1, Username: "newapi-root", DisplayName: "Root"}).Error)

	gu, err := UpsertGalleryDiscordUser(db, "123456789012345678", "alice_dc", "Alice", "a_deadbeef01")
	require.NoError(t, err)
	assert.Equal(t, "Alice", gu.DisplayName)

	authors, err := GalleryAuthorsByIDs(db, []int{gu.Id})
	require.NoError(t, err)
	assert.Equal(t, "Alice", authors[gu.Id].DisplayName)
	assert.Equal(t, "123456789012345678", authors[gu.Id].DiscordId)
	assert.Equal(t, "a_deadbeef01", authors[gu.Id].AvatarHash)

	sess, err := CreateGallerySession(db, gu.Id, "hash-active", 3600)
	require.NoError(t, err)
	now := sess.CreatedAt + 10
	gotSess, gotUser, err := GetActiveGallerySessionWithUser(db, "hash-active", now)
	require.NoError(t, err)
	assert.Equal(t, sess.Id, gotSess.Id)
	assert.Equal(t, gu.Id, gotUser.Id)

	// Expired session rejected.
	_, _, err = GetActiveGallerySessionWithUser(db, "hash-active", sess.ExpiresAt+1)
	assert.Error(t, err)

	// Revoked session rejected.
	require.NoError(t, RevokeGallerySession(db, "hash-active", now))
	_, _, err = GetActiveGallerySessionWithUser(db, "hash-active", now)
	assert.Error(t, err)

	// Banning via public_key_claims blocks both session lookup and re-login.
	sess2, err := CreateGallerySession(db, gu.Id, "hash-ban", 3600)
	require.NoError(t, err)
	require.NoError(t, db.Create(&PublicKeyClaim{DiscordId: gu.DiscordId, PoolType: PublicPoolTypeLLM, Banned: true}).Error)
	_, _, err = GetActiveGallerySessionWithUser(db, "hash-ban", sess2.CreatedAt+5)
	assert.ErrorIs(t, err, ErrGalleryUserBanned)
	_, err = UpsertGalleryDiscordUser(db, gu.DiscordId, "alice_dc", "Alice", "a_deadbeef01")
	assert.ErrorIs(t, err, ErrGalleryUserBanned)
}

func TestGalleryQuotaIsolationAndVisibility(t *testing.T) {
	db := setupGalleryTestDB(t)
	origDB := DB
	DB = db
	t.Cleanup(func() { DB = origDB })

	privArt := &GalleryArtwork{
		OwnerId:             1,
		Title:               "Private Work",
		OriginalFilename:    "priv.png",
		Visibility:          GalleryVisibilityPrivate,
		EffectiveVisibility: GalleryVisibilityPrivate,
		Width:               832,
		Height:              1216,
		MimeType:            "image/png",
		SizeBytes:           1024,
		ThumbBytes:          256,
		StorageKey:          "priv-1.png",
		ThumbKey:            "priv-1.jpg",
		Sha256:              "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
		CreatedAt:           100,
		UpdatedAt:           100,
	}
	pubArt := &GalleryArtwork{
		OwnerId:             2,
		Title:               "Public Work",
		OriginalFilename:    "pub.png",
		Visibility:          GalleryVisibilityPublic,
		EffectiveVisibility: GalleryVisibilityPublic,
		Width:               1216,
		Height:              832,
		MimeType:            "image/png",
		SizeBytes:           2048,
		ThumbBytes:          512,
		StorageKey:          "pub-2.png",
		ThumbKey:            "pub-2.jpg",
		Sha256:              "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
		CreatedAt:           100,
		UpdatedAt:           100,
	}
	require.NoError(t, db.Create(privArt).Error)
	require.NoError(t, db.Create(pubArt).Error)

	// Private artwork is invisible to anonymous & other users.
	assert.True(t, CanViewGalleryArtwork(privArt, 1))
	assert.False(t, CanViewGalleryArtwork(privArt, 2))
	assert.False(t, CanViewGalleryArtwork(privArt, 0))
	assert.True(t, CanViewGalleryArtwork(pubArt, 0))

	// SHA-256 duplicate lookup is strictly scoped to owner.
	dupSelf, err := HasUserGalleryArtworkSha256(db, 1, privArt.Sha256)
	require.NoError(t, err)
	assert.True(t, dupSelf)
	dupOther, err := HasUserGalleryArtworkSha256(db, 2, privArt.Sha256)
	require.NoError(t, err)
	assert.False(t, dupOther)

	// Quota usage separates per-user private usage from shared public usage.
	u1, err := GetGalleryQuotaUsage(db, 1)
	require.NoError(t, err)
	assert.Equal(t, int64(1280), u1.PrivateUsedUser)
	assert.Equal(t, int64(1280), u1.TotalPrivateUsed)
	assert.Equal(t, int64(2560), u1.TotalPublicUsed)

	u2, err := GetGalleryQuotaUsage(db, 2)
	require.NoError(t, err)
	assert.Equal(t, int64(0), u2.PrivateUsedUser)
	assert.Equal(t, int64(1280), u2.TotalPrivateUsed)
	assert.Equal(t, int64(2560), u2.TotalPublicUsed)

	// Toggle favorite rejects non-owner on private artwork.
	_, _, err = ToggleGalleryFavorite(2, privArt.Id)
	assert.ErrorIs(t, err, ErrGalleryArtworkNotFound)

	liked, cnt, err := ToggleGalleryFavorite(2, pubArt.Id)
	require.NoError(t, err)
	assert.True(t, liked)
	assert.Equal(t, 1, cnt)
}
