package common

import (
	"bytes"
	"errors"
	"fmt"
	"io"
	"maps"
	"mime"
	"mime/multipart"
	"net/textproto"
	"strings"

	"github.com/gin-gonic/gin"
)

const (
	novelAIRequestPartName    = "request"
	maxNovelAIMultipartParts  = 128
	maxNovelAIRequestJSONSize = 16 << 20
)

// IsMultipartFormData reports whether contentType has media type
// multipart/form-data, ignoring case and parameters such as boundary.
func IsMultipartFormData(contentType string) bool {
	if contentType == "" {
		return false
	}
	mediaType, _, err := mime.ParseMediaType(contentType)
	if err != nil {
		return false
	}
	return strings.EqualFold(mediaType, gin.MIMEMultipartPOSTForm)
}

// ReadNovelAIRequestJSON returns the JSON payload of a NovelAI native /ai/*
// request, extracting the "request" part when the client sends
// multipart/form-data. For multipart requests, partSizes maps each non-request
// form part name to its byte length.
func ReadNovelAIRequestJSON(c *gin.Context) (requestJSON []byte, partSizes map[string]int64, isMultipart bool, err error) {
	storage, err := GetBodyStorage(c)
	if err != nil {
		return nil, nil, false, err
	}
	contentType := c.Request.Header.Get("Content-Type")
	if !IsMultipartFormData(contentType) {
		body, readErr := storage.Bytes()
		if readErr != nil {
			return nil, nil, false, readErr
		}
		return body, nil, false, nil
	}

	boundary, err := parseBoundary(contentType)
	if err != nil {
		return nil, nil, true, fmt.Errorf("invalid multipart content type: %w", err)
	}
	reader, err := storage.NewReader()
	if err != nil {
		return nil, nil, true, err
	}
	defer reader.Close()

	mr := multipart.NewReader(reader, boundary)
	partSizes = make(map[string]int64)
	sawRequest := false
	partCount := 0
	for {
		part, nextErr := mr.NextPart()
		if errors.Is(nextErr, io.EOF) {
			break
		}
		if nextErr != nil {
			return nil, nil, true, fmt.Errorf("invalid multipart body: %w", nextErr)
		}
		partCount++
		if partCount > maxNovelAIMultipartParts {
			_ = part.Close()
			return nil, nil, true, fmt.Errorf("multipart request exceeds %d parts", maxNovelAIMultipartParts)
		}
		name := part.FormName()
		if name == novelAIRequestPartName {
			if sawRequest {
				_ = part.Close()
				return nil, nil, true, errors.New("duplicate request part in multipart body")
			}
			data, readErr := io.ReadAll(io.LimitReader(part, maxNovelAIRequestJSONSize+1))
			_ = part.Close()
			if readErr != nil {
				return nil, nil, true, fmt.Errorf("failed to read request part: %w", readErr)
			}
			if len(data) > maxNovelAIRequestJSONSize {
				return nil, nil, true, fmt.Errorf("request part exceeds %d bytes", maxNovelAIRequestJSONSize)
			}
			if len(bytes.TrimSpace(data)) == 0 {
				return nil, nil, true, errors.New("request part is empty in multipart body")
			}
			requestJSON = data
			sawRequest = true
			continue
		}
		n, copyErr := io.Copy(io.Discard, part)
		_ = part.Close()
		if copyErr != nil {
			return nil, nil, true, fmt.Errorf("failed to read multipart part %q: %w", name, copyErr)
		}
		if name != "" {
			if _, dup := partSizes[name]; dup {
				return nil, nil, true, fmt.Errorf("duplicate part %q in multipart body", name)
			}
			partSizes[name] = n
		}
	}
	if !sawRequest {
		return nil, nil, true, errors.New("missing request part in multipart body")
	}
	return requestJSON, partSizes, true, nil
}

// RewriteNovelAIMultipart rewrites only the "request" JSON part in a NovelAI
// multipart/form-data body while preserving every other part's headers and raw
// bytes verbatim. The incoming boundary is reused when accepted by
// mime/multipart so the wire format matches the client's layout.
func RewriteNovelAIMultipart(r io.Reader, contentType string, transform func([]byte) ([]byte, error)) (*bytes.Buffer, string, error) {
	boundary, err := parseBoundary(contentType)
	if err != nil {
		return nil, "", fmt.Errorf("invalid multipart content type: %w", err)
	}
	mr := multipart.NewReader(r, boundary)
	var out bytes.Buffer
	mw := multipart.NewWriter(&out)
	_ = mw.SetBoundary(boundary)

	seenNames := make(map[string]struct{})
	sawRequest := false
	partCount := 0
	for {
		part, nextErr := mr.NextPart()
		if errors.Is(nextErr, io.EOF) {
			break
		}
		if nextErr != nil {
			return nil, "", fmt.Errorf("invalid multipart body: %w", nextErr)
		}
		partCount++
		if partCount > maxNovelAIMultipartParts {
			_ = part.Close()
			return nil, "", fmt.Errorf("multipart request exceeds %d parts", maxNovelAIMultipartParts)
		}
		name := part.FormName()
		if name != "" {
			if _, dup := seenNames[name]; dup {
				_ = part.Close()
				return nil, "", fmt.Errorf("duplicate part %q in multipart body", name)
			}
			seenNames[name] = struct{}{}
		}
		header := make(textproto.MIMEHeader, len(part.Header))
		maps.Copy(header, part.Header)

		if name == novelAIRequestPartName {
			raw, readErr := io.ReadAll(io.LimitReader(part, maxNovelAIRequestJSONSize+1))
			_ = part.Close()
			if readErr != nil {
				return nil, "", fmt.Errorf("failed to read request part: %w", readErr)
			}
			if len(raw) > maxNovelAIRequestJSONSize {
				return nil, "", fmt.Errorf("request part exceeds %d bytes", maxNovelAIRequestJSONSize)
			}
			if len(bytes.TrimSpace(raw)) == 0 {
				return nil, "", errors.New("request part is empty in multipart body")
			}
			updated, transformErr := transform(raw)
			if transformErr != nil {
				return nil, "", transformErr
			}
			header.Del("Content-Length")
			dst, createErr := mw.CreatePart(header)
			if createErr != nil {
				return nil, "", createErr
			}
			if _, writeErr := dst.Write(updated); writeErr != nil {
				return nil, "", writeErr
			}
			sawRequest = true
			continue
		}

		dst, createErr := mw.CreatePart(header)
		if createErr != nil {
			_ = part.Close()
			return nil, "", createErr
		}
		_, copyErr := io.Copy(dst, part)
		_ = part.Close()
		if copyErr != nil {
			return nil, "", fmt.Errorf("failed to copy multipart part %q: %w", name, copyErr)
		}
	}
	if !sawRequest {
		return nil, "", errors.New("missing request part in multipart body")
	}
	if closeErr := mw.Close(); closeErr != nil {
		return nil, "", closeErr
	}
	return &out, mw.FormDataContentType(), nil
}
