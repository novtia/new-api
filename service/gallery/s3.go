package gallery

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"sort"
	"strings"
	"time"

	"github.com/google/uuid"
)

const emptyPayloadSHA256 = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"

type S3Config struct {
	Endpoint        string
	Region          string
	Bucket          string
	Prefix          string
	AccessKeyID     string
	SecretAccessKey string
}

type S3Storage struct {
	cfg           S3Config
	baseURL       *url.URL
	client        *http.Client
	localFallback *LocalDiskStorage
}

func NewS3Storage(cfg S3Config, fallback *LocalDiskStorage) (*S3Storage, error) {
	endpoint := strings.TrimSpace(cfg.Endpoint)
	if endpoint == "" {
		return nil, errors.New("gallery s3 endpoint is required")
	}
	if !strings.HasPrefix(endpoint, "http://") && !strings.HasPrefix(endpoint, "https://") {
		endpoint = "https://" + endpoint
	}
	u, err := url.Parse(strings.TrimRight(endpoint, "/"))
	if err != nil || u.Host == "" {
		return nil, errors.New("invalid gallery s3 endpoint")
	}
	bucket := strings.Trim(strings.TrimSpace(cfg.Bucket), "/")
	if bucket == "" {
		return nil, errors.New("gallery s3 bucket is required")
	}
	if strings.TrimSpace(cfg.AccessKeyID) == "" || strings.TrimSpace(cfg.SecretAccessKey) == "" {
		return nil, errors.New("gallery s3 credentials are required")
	}
	region := strings.TrimSpace(cfg.Region)
	if region == "" {
		region = "us-east-1"
	}
	cfg.Bucket = bucket
	cfg.Region = region
	cfg.Prefix = strings.Trim(strings.TrimSpace(cfg.Prefix), "/")
	return &S3Storage{
		cfg:     cfg,
		baseURL: u,
		client: &http.Client{
			Timeout: 60 * time.Second,
		},
		localFallback: fallback,
	}, nil
}

func (s *S3Storage) RootDir() string {
	if s.localFallback != nil {
		return s.localFallback.RootDir()
	}
	return ""
}

func (s *S3Storage) rawObjectPath(subdir, key string) string {
	parts := make([]string, 0, 5)
	parts = append(parts, s.cfg.Bucket)
	if s.cfg.Prefix != "" {
		parts = append(parts, strings.Split(s.cfg.Prefix, "/")...)
	}
	parts = append(parts, subdir, key)
	return "/" + strings.Join(parts, "/")
}

func (s *S3Storage) objectPath(subdir, key string) (string, error) {
	if !validObjectKey.MatchString(key) {
		return "", errors.New("invalid gallery object key")
	}
	return s.rawObjectPath(subdir, key), nil
}

func awsURIEncodePath(p string) string {
	var buf strings.Builder
	for i := range len(p) {
		b := p[i]
		isUnreserved := (b >= 'A' && b <= 'Z') ||
			(b >= 'a' && b <= 'z') ||
			(b >= '0' && b <= '9') ||
			b == '-' || b == '_' || b == '.' || b == '~' || b == '/'
		if isUnreserved {
			buf.WriteByte(b)
		} else {
			fmt.Fprintf(&buf, "%%%02X", b)
		}
	}
	return buf.String()
}

func hmacSHA256(key []byte, msg string) []byte {
	mac := hmac.New(sha256.New, key)
	_, _ = mac.Write([]byte(msg))
	return mac.Sum(nil)
}

func signS3Request(req *http.Request, payloadHash, accessKey, secretKey, region string, now time.Time) {
	amzDate := now.UTC().Format("20060102T150405Z")
	dateStamp := now.UTC().Format("20060102")
	req.Header.Set("x-amz-date", amzDate)
	req.Header.Set("x-amz-content-sha256", payloadHash)

	canonicalHeadersMap := map[string]string{
		"host":                 req.URL.Host,
		"x-amz-content-sha256": payloadHash,
		"x-amz-date":           amzDate,
	}
	if ct := strings.TrimSpace(req.Header.Get("Content-Type")); ct != "" {
		canonicalHeadersMap["content-type"] = ct
	}
	headerKeys := make([]string, 0, len(canonicalHeadersMap))
	for k := range canonicalHeadersMap {
		headerKeys = append(headerKeys, k)
	}
	sort.Strings(headerKeys)

	var canonHeaders strings.Builder
	for _, k := range headerKeys {
		canonHeaders.WriteString(k)
		canonHeaders.WriteByte(':')
		canonHeaders.WriteString(canonicalHeadersMap[k])
		canonHeaders.WriteByte('\n')
	}
	signedHeaders := strings.Join(headerKeys, ";")

	canonicalReq := strings.Join([]string{
		req.Method,
		awsURIEncodePath(req.URL.Path),
		"",
		canonHeaders.String(),
		signedHeaders,
		payloadHash,
	}, "\n")

	reqSum := sha256.Sum256([]byte(canonicalReq))
	scope := strings.Join([]string{dateStamp, region, "s3", "aws4_request"}, "/")
	stringToSign := strings.Join([]string{
		"AWS4-HMAC-SHA256",
		amzDate,
		scope,
		hex.EncodeToString(reqSum[:]),
	}, "\n")

	kDate := hmacSHA256([]byte("AWS4"+secretKey), dateStamp)
	kRegion := hmacSHA256(kDate, region)
	kService := hmacSHA256(kRegion, "s3")
	kSigning := hmacSHA256(kService, "aws4_request")
	signature := hex.EncodeToString(hmacSHA256(kSigning, stringToSign))

	auth := fmt.Sprintf(
		"AWS4-HMAC-SHA256 Credential=%s/%s, SignedHeaders=%s, Signature=%s",
		accessKey, scope, signedHeaders, signature,
	)
	req.Header.Set("Authorization", auth)
}

func extToMime(ext string) string {
	switch strings.ToLower(strings.TrimPrefix(ext, ".")) {
	case "png":
		return "image/png"
	case "jpg", "jpeg":
		return "image/jpeg"
	case "webp":
		return "image/webp"
	case "gif":
		return "image/gif"
	default:
		return "application/octet-stream"
	}
}

func (s *S3Storage) objectURL(objPath string) string {
	u := *s.baseURL
	u.Path = objPath
	u.RawQuery = ""
	return u.String()
}

func (s *S3Storage) putRaw(ctx context.Context, objPath, contentType string, data []byte) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodPut, s.objectURL(objPath), bytes.NewReader(data))
	if err != nil {
		return err
	}
	req.ContentLength = int64(len(data))
	req.Header.Set("Content-Type", contentType)
	sum := sha256.Sum256(data)
	signS3Request(req, hex.EncodeToString(sum[:]), s.cfg.AccessKeyID, s.cfg.SecretAccessKey, s.cfg.Region, time.Now())

	resp, err := s.client.Do(req)
	if err != nil {
		return fmt.Errorf("gallery s3 put failed: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		body, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
		return fmt.Errorf("gallery s3 put status %d: %s", resp.StatusCode, strings.TrimSpace(string(body)))
	}
	return nil
}

func (s *S3Storage) deleteRaw(ctx context.Context, objPath string) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodDelete, s.objectURL(objPath), nil)
	if err != nil {
		return err
	}
	signS3Request(req, emptyPayloadSHA256, s.cfg.AccessKeyID, s.cfg.SecretAccessKey, s.cfg.Region, time.Now())

	resp, err := s.client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusNotFound && (resp.StatusCode < 200 || resp.StatusCode >= 300) {
		body, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
		return fmt.Errorf("gallery s3 delete status %d: %s", resp.StatusCode, strings.TrimSpace(string(body)))
	}
	return nil
}

// TestConnection verifies bucket write, read, and delete access using a tiny probe object.
func (s *S3Storage) TestConnection(ctx context.Context) error {
	probePath := s.rawObjectPath("_healthcheck", uuid.NewString()+".txt")
	probeBody := []byte("ok")
	if err := s.putRaw(ctx, probePath, "text/plain", probeBody); err != nil {
		return err
	}
	defer func() {
		_ = s.deleteRaw(context.Background(), probePath)
	}()

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, s.objectURL(probePath), nil)
	if err != nil {
		return err
	}
	signS3Request(req, emptyPayloadSHA256, s.cfg.AccessKeyID, s.cfg.SecretAccessKey, s.cfg.Region, time.Now())
	resp, err := s.client.Do(req)
	if err != nil {
		return fmt.Errorf("gallery s3 get failed: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		body, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
		return fmt.Errorf("gallery s3 get status %d: %s", resp.StatusCode, strings.TrimSpace(string(body)))
	}
	got, err := io.ReadAll(io.LimitReader(resp.Body, 16))
	if err != nil || !bytes.Equal(got, probeBody) {
		return errors.New("gallery s3 probe verification mismatch")
	}
	return nil
}

func (s *S3Storage) putObject(subdir, ext string, data []byte) (string, error) {
	key := uuid.NewString() + "." + ext
	objPath, err := s.objectPath(subdir, key)
	if err != nil {
		return "", err
	}
	if err := s.putRaw(context.Background(), objPath, extToMime(ext), data); err != nil {
		return "", err
	}
	return key, nil
}

func (s *S3Storage) PutOriginal(ext string, data []byte) (string, error) {
	return s.putObject("orig", ext, data)
}

func (s *S3Storage) PutThumb(data []byte) (string, error) {
	return s.putObject("thumb", "jpg", data)
}

func (s *S3Storage) openObject(ctx context.Context, subdir, key string) (io.ReadCloser, int64, time.Time, error) {
	objPath, err := s.objectPath(subdir, key)
	if err != nil {
		return nil, 0, time.Time{}, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, s.objectURL(objPath), nil)
	if err != nil {
		return nil, 0, time.Time{}, err
	}
	signS3Request(req, emptyPayloadSHA256, s.cfg.AccessKeyID, s.cfg.SecretAccessKey, s.cfg.Region, time.Now())

	resp, err := s.client.Do(req)
	if err != nil {
		return nil, 0, time.Time{}, err
	}
	if resp.StatusCode == http.StatusNotFound {
		_ = resp.Body.Close()
		if s.localFallback != nil {
			if subdir == "orig" {
				return s.localFallback.OpenOriginal(ctx, key)
			}
			return s.localFallback.OpenThumb(ctx, key)
		}
		return nil, 0, time.Time{}, ErrObjectNotFound
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		body, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
		_ = resp.Body.Close()
		return nil, 0, time.Time{}, fmt.Errorf("gallery s3 get status %d: %s", resp.StatusCode, strings.TrimSpace(string(body)))
	}
	var modTime time.Time
	if lm := resp.Header.Get("Last-Modified"); lm != "" {
		if parsed, err := http.ParseTime(lm); err == nil {
			modTime = parsed
		}
	}
	return resp.Body, resp.ContentLength, modTime, nil
}

func (s *S3Storage) OpenOriginal(ctx context.Context, key string) (io.ReadCloser, int64, time.Time, error) {
	return s.openObject(ctx, "orig", key)
}

func (s *S3Storage) OpenThumb(ctx context.Context, key string) (io.ReadCloser, int64, time.Time, error) {
	return s.openObject(ctx, "thumb", key)
}

func (s *S3Storage) deleteObject(subdir, key string) error {
	if key == "" {
		return nil
	}
	objPath, err := s.objectPath(subdir, key)
	if err != nil {
		return err
	}
	if err := s.deleteRaw(context.Background(), objPath); err != nil {
		return err
	}
	if s.localFallback != nil {
		if subdir == "orig" {
			_ = s.localFallback.DeleteOriginal(key)
		} else {
			_ = s.localFallback.DeleteThumb(key)
		}
	}
	return nil
}

func (s *S3Storage) DeleteOriginal(key string) error {
	return s.deleteObject("orig", key)
}

func (s *S3Storage) DeleteThumb(key string) error {
	return s.deleteObject("thumb", key)
}
