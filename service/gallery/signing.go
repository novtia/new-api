package gallery

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/QuantumNous/new-api/common"
)

func signingKey() []byte {
	secret := strings.TrimSpace(os.Getenv("GALLERY_SIGNING_SECRET"))
	if secret == "" {
		secret = common.SessionSecret
	}
	sum := sha256.Sum256([]byte("new-api:gallery-media-v1:" + secret))
	return sum[:]
}

func computeMediaMAC(artworkID int, variant string, expUnix int64) []byte {
	mac := hmac.New(sha256.New, signingKey())
	_, _ = fmt.Fprintf(mac, "%d:%s:%d", artworkID, variant, expUnix)
	return mac.Sum(nil)
}

func SignMediaURL(artworkID int, variant string, isPrivate bool) string {
	base := fmt.Sprintf("/api/gallery-media/%d/%s", artworkID, variant)
	if !isPrivate {
		return base
	}
	exp := time.Now().Unix() + DefaultSignedURLTTLSec
	sig := hex.EncodeToString(computeMediaMAC(artworkID, variant, exp))
	return fmt.Sprintf("%s?exp=%d&sig=%s", base, exp, sig)
}

func computeShowcaseMAC(artworkID int, expUnix int64) []byte {
	mac := hmac.New(sha256.New, signingKey())
	_, _ = fmt.Fprintf(mac, "showcase-thumb:%d:%d", artworkID, expUnix)
	return mac.Sum(nil)
}

func SignShowcaseThumbURL(artworkID int) string {
	exp := time.Now().Unix() + DefaultSignedURLTTLSec
	sig := hex.EncodeToString(computeShowcaseMAC(artworkID, exp))
	return fmt.Sprintf("/api/gallery-media/%d/thumb?exp=%d&sig=%s&mode=showcase", artworkID, exp, sig)
}

func VerifyShowcaseSignature(artworkID int, expRaw, sigRaw string) bool {
	if artworkID <= 0 || expRaw == "" || sigRaw == "" {
		return false
	}
	exp, err := strconv.ParseInt(expRaw, 10, 64)
	if err != nil || exp < time.Now().Unix() {
		return false
	}
	got, err := hex.DecodeString(sigRaw)
	if err != nil || len(got) != sha256.Size {
		return false
	}
	expected := computeShowcaseMAC(artworkID, exp)
	return hmac.Equal(got, expected)
}

func computeDragFileMAC(artworkID, ownerID int, effectiveVisibility string, expUnix int64) []byte {
	mac := hmac.New(sha256.New, signingKey())
	_, _ = fmt.Fprintf(mac, "drag-file:%d:%d:%s:%d", artworkID, ownerID, effectiveVisibility, expUnix)
	return mac.Sum(nil)
}

func SignDragFileURL(artworkID, ownerID int, effectiveVisibility string) string {
	exp := time.Now().Unix() + DefaultDragURLTTLSec
	sig := hex.EncodeToString(computeDragFileMAC(artworkID, ownerID, effectiveVisibility, exp))
	return fmt.Sprintf("/api/gallery-media/%d/file?exp=%d&sig=%s&mode=drag", artworkID, exp, sig)
}

func VerifyDragFileSignature(artworkID, ownerID int, effectiveVisibility, expRaw, sigRaw string) bool {
	if artworkID <= 0 || expRaw == "" || sigRaw == "" {
		return false
	}
	exp, err := strconv.ParseInt(expRaw, 10, 64)
	if err != nil || exp < time.Now().Unix() {
		return false
	}
	got, err := hex.DecodeString(sigRaw)
	if err != nil || len(got) != sha256.Size {
		return false
	}
	expected := computeDragFileMAC(artworkID, ownerID, effectiveVisibility, exp)
	return hmac.Equal(got, expected)
}

func VerifyMediaSignature(artworkID int, variant, expRaw, sigRaw string) bool {
	if artworkID <= 0 || expRaw == "" || sigRaw == "" {
		return false
	}
	exp, err := strconv.ParseInt(expRaw, 10, 64)
	if err != nil || exp < time.Now().Unix() {
		return false
	}
	got, err := hex.DecodeString(sigRaw)
	if err != nil || len(got) != sha256.Size {
		return false
	}
	expected := computeMediaMAC(artworkID, variant, exp)
	return hmac.Equal(got, expected)
}
