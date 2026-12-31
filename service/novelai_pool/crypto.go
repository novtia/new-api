package novelaipool

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/hkdf"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"slices"
	"strconv"
	"strings"
	"sync"
)

const (
	EnvMasterKey  = "NOVELAI_POOL_MASTER_KEY"
	EnvMasterKeys = "NOVELAI_POOL_MASTER_KEYS"

	minNovelAIKeyLen = 12
	maxNovelAIKeyLen = 512
)

var (
	ErrMasterKeyMissing = errors.New("novelai pool master key is not configured")
	ErrKeyFormatInvalid = errors.New("novelai key must be a valid persistent API token starting with pst-")
	ErrDecryptFailed    = errors.New("failed to decrypt contributed novelai key")
)

type keyRing struct {
	keys          map[int][]byte
	activeVersion int
	fpVersion     int
}

var (
	keyRingMu    sync.RWMutex
	cachedRing   *keyRing
	cachedEnvSig string
)

func decodeMasterKeyMaterial(raw string) ([]byte, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return nil, errors.New("empty master key")
	}
	if len(raw) == 64 {
		decoded, err := hex.DecodeString(raw)
		if err == nil && len(decoded) == 32 {
			return decoded, nil
		}
	}
	decoded, err := base64.StdEncoding.DecodeString(raw)
	if err == nil && len(decoded) == 32 {
		return decoded, nil
	}
	decoded, err = base64.RawStdEncoding.DecodeString(raw)
	if err == nil && len(decoded) == 32 {
		return decoded, nil
	}
	return nil, errors.New("master key must decode to exactly 32 bytes (64 hex chars or base64)")
}

func loadKeyRing() (*keyRing, error) {
	multiRaw := strings.TrimSpace(os.Getenv(EnvMasterKeys))
	singleRaw := strings.TrimSpace(os.Getenv(EnvMasterKey))
	sig := multiRaw + "|" + singleRaw

	keyRingMu.RLock()
	if cachedRing != nil && cachedEnvSig == sig {
		ring := cachedRing
		keyRingMu.RUnlock()
		return ring, nil
	}
	keyRingMu.RUnlock()

	if multiRaw == "" && singleRaw == "" {
		return nil, ErrMasterKeyMissing
	}

	keys := make(map[int][]byte)
	if multiRaw != "" {
		for entry := range strings.SplitSeq(multiRaw, ",") {
			entry = strings.TrimSpace(entry)
			if entry == "" {
				continue
			}
			verPart, matPart, ok := strings.Cut(entry, ":")
			if !ok {
				return nil, fmt.Errorf("invalid %s entry format; expected v<n>:<key>", EnvMasterKeys)
			}
			verStr, hasV := strings.CutPrefix(strings.ToLower(strings.TrimSpace(verPart)), "v")
			if !hasV {
				return nil, fmt.Errorf("invalid %s version prefix; expected v<n>", EnvMasterKeys)
			}
			ver, err := strconv.Atoi(verStr)
			if err != nil || ver <= 0 {
				return nil, fmt.Errorf("invalid %s version number", EnvMasterKeys)
			}
			mat, err := decodeMasterKeyMaterial(matPart)
			if err != nil {
				return nil, fmt.Errorf("invalid %s v%d key: %w", EnvMasterKeys, ver, err)
			}
			keys[ver] = mat
		}
	} else {
		mat, err := decodeMasterKeyMaterial(singleRaw)
		if err != nil {
			return nil, fmt.Errorf("invalid %s: %w", EnvMasterKey, err)
		}
		keys[1] = mat
	}

	if len(keys) == 0 {
		return nil, ErrMasterKeyMissing
	}
	versions := make([]int, 0, len(keys))
	for v := range keys {
		versions = append(versions, v)
	}
	slices.Sort(versions)

	ring := &keyRing{
		keys:          keys,
		activeVersion: versions[len(versions)-1],
		fpVersion:     versions[0],
	}
	keyRingMu.Lock()
	cachedRing = ring
	cachedEnvSig = sig
	keyRingMu.Unlock()
	return ring, nil
}

// IsMasterKeyConfigured reports whether a valid 32-byte master key ring is loaded.
func IsMasterKeyConfigured() bool {
	_, err := loadKeyRing()
	return err == nil
}

// ResetKeyRingCache clears the cached key ring (for tests).
func ResetKeyRingCache() {
	keyRingMu.Lock()
	cachedRing = nil
	cachedEnvSig = ""
	keyRingMu.Unlock()
}

func deriveSubkey(master []byte, info string) ([]byte, error) {
	return hkdf.Key(sha256.New, master, nil, info, 32)
}

func ValidateNovelAIKeyFormat(raw string) (string, error) {
	trimmed := strings.TrimSpace(raw)
	if len(trimmed) < minNovelAIKeyLen || len(trimmed) > maxNovelAIKeyLen {
		return "", ErrKeyFormatInvalid
	}
	if !strings.HasPrefix(trimmed, "pst-") {
		return "", ErrKeyFormatInvalid
	}
	for _, r := range trimmed {
		if r <= 0x20 || r >= 0x7f {
			return "", ErrKeyFormatInvalid
		}
	}
	return trimmed, nil
}

func MaskNovelAIKeyHint(raw string) string {
	trimmed := strings.TrimSpace(raw)
	if len(trimmed) <= 8 {
		return "••••"
	}
	suffix := trimmed[len(trimmed)-4:]
	if strings.HasPrefix(trimmed, "pst-") {
		return "pst-••••" + suffix
	}
	return "••••" + suffix
}

func ComputeKeyFingerprint(rawKey string) (string, error) {
	ring, err := loadKeyRing()
	if err != nil {
		return "", err
	}
	fpKey, err := deriveSubkey(ring.keys[ring.fpVersion], "novelai-pool-fingerprint-v1")
	if err != nil {
		return "", err
	}
	mac := hmac.New(sha256.New, fpKey)
	mac.Write([]byte(strings.TrimSpace(rawKey)))
	return hex.EncodeToString(mac.Sum(nil)), nil
}

func EncryptAPIKey(plaintext, discordID string) (ciphertext string, version int, err error) {
	ring, err := loadKeyRing()
	if err != nil {
		return "", 0, err
	}
	version = ring.activeVersion
	encKey, err := deriveSubkey(ring.keys[version], fmt.Sprintf("novelai-pool-enc-v%d", version))
	if err != nil {
		return "", 0, err
	}
	block, err := aes.NewCipher(encKey)
	if err != nil {
		return "", 0, err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return "", 0, err
	}
	nonce := make([]byte, gcm.NonceSize())
	if _, err := io.ReadFull(rand.Reader, nonce); err != nil {
		return "", 0, err
	}
	aad := []byte(fmt.Sprintf("novelai-pool-v%d:%s", version, discordID))
	sealed := gcm.Seal(nonce, nonce, []byte(plaintext), aad)
	return fmt.Sprintf("v%d:%s", version, base64.StdEncoding.EncodeToString(sealed)), version, nil
}

func DecryptAPIKey(encoded, discordID string, storedVersion int) (string, error) {
	ring, err := loadKeyRing()
	if err != nil {
		return "", err
	}
	prefix, payloadB64, ok := strings.Cut(encoded, ":")
	if !ok {
		return "", ErrDecryptFailed
	}
	verStr, hasV := strings.CutPrefix(prefix, "v")
	if !hasV {
		return "", ErrDecryptFailed
	}
	version, err := strconv.Atoi(verStr)
	if err != nil || version <= 0 || (storedVersion > 0 && version != storedVersion) {
		return "", ErrDecryptFailed
	}
	master, exists := ring.keys[version]
	if !exists {
		return "", ErrDecryptFailed
	}
	encKey, err := deriveSubkey(master, fmt.Sprintf("novelai-pool-enc-v%d", version))
	if err != nil {
		return "", ErrDecryptFailed
	}
	raw, err := base64.StdEncoding.DecodeString(payloadB64)
	if err != nil {
		return "", ErrDecryptFailed
	}
	block, err := aes.NewCipher(encKey)
	if err != nil {
		return "", ErrDecryptFailed
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return "", ErrDecryptFailed
	}
	nonceSize := gcm.NonceSize()
	if len(raw) < nonceSize+gcm.Overhead() {
		return "", ErrDecryptFailed
	}
	nonce, ct := raw[:nonceSize], raw[nonceSize:]
	aad := []byte(fmt.Sprintf("novelai-pool-v%d:%s", version, discordID))
	plain, err := gcm.Open(nil, nonce, ct, aad)
	if err != nil {
		return "", ErrDecryptFailed
	}
	return string(plain), nil
}
