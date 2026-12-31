package novelai

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"io"
	"mime"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"net/textproto"
	"strings"
	"testing"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	relaycommon "github.com/QuantumNous/new-api/relay/common"
	"github.com/QuantumNous/new-api/relay/helper"
	"github.com/QuantumNous/new-api/relaykit/dto"

	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func newContext(t *testing.T, path, body string) *gin.Context {
	t.Helper()
	gin.SetMode(gin.TestMode)
	c, _ := gin.CreateTestContext(httptest.NewRecorder())
	c.Request = httptest.NewRequest(http.MethodPost, path, strings.NewReader(body))
	c.Request.Header.Set("Content-Type", "application/json")
	return c
}

func zipWith(t *testing.T, names ...string) []byte {
	t.Helper()
	var buffer bytes.Buffer
	writer := zip.NewWriter(&buffer)
	for _, name := range names {
		file, err := writer.Create(name)
		require.NoError(t, err)
		_, err = file.Write([]byte("data"))
		require.NoError(t, err)
	}
	require.NoError(t, writer.Close())
	return buffer.Bytes()
}

func TestNovelAIRequestValidation(t *testing.T) {
	cases := []struct {
		name         string
		path         string
		parameters   string
		extra        string
		env          map[string]string
		isPublicPool bool
		wantCount    int
		wantErr      string
	}{
		{name: "free-tier request passes", path: "/ai/generate-image", parameters: `{"width":832,"height":1216,"steps":28,"n_samples":1}`, wantCount: 1},
		{name: "points-mode 29 steps passes", path: "/ai/generate-image", parameters: `{"width":832,"height":1216,"steps":29,"n_samples":1}`, wantCount: 1},
		{name: "large canvas up to 2048x2048 passes", path: "/ai/generate-image", parameters: `{"width":2048,"height":2048,"steps":50,"n_samples":4}`, wantCount: 4},
		{name: "variation 3 samples passes", path: "/ai/generate-image-stream", extra: `"action":"img2img",`, parameters: `{"width":832,"height":1216,"steps":28,"n_samples":3}`, wantCount: 3},
		{name: "enhance 1.5x canvas passes", path: "/ai/generate-image-stream", extra: `"action":"img2img",`, parameters: `{"width":1280,"height":1856,"steps":28,"n_samples":1}`, wantCount: 1},
		{name: "enhance max with upscaled_enhance passes", path: "/ai/generate-image-stream", extra: `"action":"img2img",`, parameters: `{"width":832,"height":1216,"steps":28,"n_samples":1,"upscaled_enhance":true}`, wantCount: 1},
		{name: "oversized area beyond 2048x2048 is rejected", path: "/ai/generate-image", parameters: `{"width":2112,"height":2048}`, wantErr: "pixels"},
		{name: "overflowing dimensions are rejected", path: "/ai/generate-image", parameters: `{"width":4294967296,"height":4294967296}`, wantErr: "pixels"},
		{name: "missing size is rejected", path: "/ai/generate-image", parameters: `{"steps":28}`, wantErr: "width"},
		{name: "steps above 50 are rejected", path: "/ai/generate-image", parameters: `{"width":512,"height":512,"steps":51}`, wantErr: "steps"},
		{name: "samples above 4 are rejected", path: "/ai/generate-image", parameters: `{"width":512,"height":512,"n_samples":5}`, wantErr: "n_samples"},
		{name: "zero samples are rejected", path: "/ai/generate-image", parameters: `{"width":512,"height":512,"n_samples":0}`, wantErr: "n_samples"},
		{name: "fractional samples are rejected", path: "/ai/generate-image", parameters: `{"width":512,"height":512,"n_samples":1.5}`, wantErr: "n_samples"},
		{name: "unlisted action is rejected", path: "/ai/generate-image", parameters: `{"width":512,"height":512}`, extra: `"action":"upscale",`, wantErr: "action"},
		{name: "stream endpoint is a stream", path: "/ai/generate-image-stream", parameters: `{"width":512,"height":512}`, wantCount: 1},
		{
			name:       "env vars can tighten limits to free tier",
			path:       "/ai/generate-image",
			parameters: `{"width":1472,"height":1472}`,
			env:        map[string]string{"NOVELAI_MAX_PIXELS": "1048576"},
			wantErr:    "pixels",
		},
		{
			name:       "env vars can tighten max steps",
			path:       "/ai/generate-image",
			parameters: `{"width":512,"height":512,"steps":29}`,
			env:        map[string]string{"NOVELAI_MAX_STEPS": "28"},
			wantErr:    "steps",
		},
		{
			name:       "env vars can tighten max samples",
			path:       "/ai/generate-image",
			parameters: `{"width":512,"height":512,"n_samples":2}`,
			env:        map[string]string{"NOVELAI_MAX_SAMPLES": "1"},
			wantErr:    "n_samples",
		},
		{
			name:         "public key allows 832x1216",
			path:         "/ai/generate-image",
			parameters:   `{"width":832,"height":1216,"steps":28,"n_samples":1}`,
			isPublicPool: true,
			wantCount:    1,
		},
		{
			name:         "public key allows landscape 1216x832",
			path:         "/ai/generate-image",
			parameters:   `{"width":1216,"height":832,"steps":28,"n_samples":1}`,
			isPublicPool: true,
			wantCount:    1,
		},
		{
			name:         "public key rejects 1024x1024 above 832x1216 area",
			path:         "/ai/generate-image",
			parameters:   `{"width":1024,"height":1024,"steps":28,"n_samples":1}`,
			isPublicPool: true,
			wantErr:      "832x1216",
		},
		{
			name:         "public key rejects large 1280x1856 canvas",
			path:         "/ai/generate-image",
			parameters:   `{"width":1280,"height":1856,"steps":28,"n_samples":1}`,
			isPublicPool: true,
			wantErr:      "832x1216",
		},
		{
			name:         "public key respects env override",
			path:         "/ai/generate-image",
			parameters:   `{"width":1024,"height":1024}`,
			isPublicPool: true,
			env:          map[string]string{"NOVELAI_PUBLIC_POOL_MAX_PIXELS": "1048576"},
			wantCount:    1,
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			for k, v := range tc.env {
				t.Setenv(k, v)
			}
			body := `{"input":"1girl","model":"nai-diffusion-4-5-full",` + tc.extra + `"parameters":` + tc.parameters + `}`
			ctx := newContext(t, tc.path, body)
			if tc.isPublicPool {
				common.SetContextKey(ctx, constant.ContextKeyTokenIsPublicPool, true)
			}
			request, err := helper.GetAndValidateNovelAIRequest(ctx)
			if tc.wantErr != "" {
				require.ErrorContains(t, err, tc.wantErr)
				return
			}
			require.NoError(t, err)
			assert.Equal(t, "nai-diffusion-4-5-full", request.Model)
			assert.Equal(t, "1girl", request.Prompt)
			assert.Equal(t, strings.HasSuffix(tc.path, "-stream"), request.Stream != nil && *request.Stream)
			count, err := request.ImageCount(false)
			require.NoError(t, err)
			assert.Equal(t, tc.wantCount, count)
		})
	}
}

func TestNovelAIUpstreamBodyKeepsClientFieldsAndMappedModel(t *testing.T) {
	body := `{"input":"1girl","model":"alias","n":99,"action":"generate","parameters":{"width":512,"height":512,"seed":7}}`
	c := newContext(t, "/ai/generate-image", body)

	converted, err := (&Adaptor{}).ConvertImageRequest(c, &relaycommon.RelayInfo{}, dto.ImageRequest{Model: "nai-diffusion-4-5-full"})
	require.NoError(t, err)

	assert.JSONEq(t,
		`{"input":"1girl","model":"nai-diffusion-4-5-full","action":"generate","parameters":{"width":512,"height":512,"seed":7}}`,
		string(converted.(json.RawMessage)),
		"model is remapped, the stray top-level n is dropped, everything else is untouched")
}

func TestNovelAIEncodeVibeValidationAndHeaders(t *testing.T) {
	cases := []struct {
		name    string
		body    string
		env     map[string]string
		wantErr string
	}{
		{name: "valid vibe encode passes", body: `{"model":"nai-diffusion-5-full","image":"aGVsbG8=","information_extracted":0.7}`},
		{name: "missing image rejected", body: `{"model":"nai-diffusion-5-full"}`, wantErr: "image"},
		{name: "invalid information_extracted rejected", body: `{"model":"nai-diffusion-5-full","image":"aGVsbG8=","information_extracted":1.5}`, wantErr: "information_extracted"},
		{name: "disabled by env rejected", body: `{"model":"nai-diffusion-5-full","image":"aGVsbG8="}`, env: map[string]string{"NOVELAI_ALLOW_ENCODE_VIBE": "false"}, wantErr: "not allowed"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			for k, v := range tc.env {
				t.Setenv(k, v)
			}
			req, err := helper.GetAndValidateNovelAIRequest(newContext(t, "/ai/encode-vibe", tc.body))
			if tc.wantErr != "" {
				require.ErrorContains(t, err, tc.wantErr)
				return
			}
			require.NoError(t, err)
			assert.Equal(t, "nai-diffusion-5-full", req.Model)
			assert.Equal(t, "encode-vibe", req.Size)
		})
	}

	headers := make(http.Header)
	err := (&Adaptor{}).SetupRequestHeader(newContext(t, "/ai/encode-vibe", `{}`), &headers, &relaycommon.RelayInfo{
		ChannelMeta:    &relaycommon.ChannelMeta{ApiKey: "pst-test"},
		RequestURLPath: "/ai/encode-vibe",
	})
	require.NoError(t, err)
	assert.Equal(t, "application/octet-stream", headers.Get("Accept"))
}

func TestNovelAIBilledImageCountFollowsTheZipNotTheArchiveSize(t *testing.T) {
	assert.Equal(t, 2, countPNGs(zipWith(t, "image_0.png", "image_1.PNG", "readme.txt")))
	assert.Equal(t, 0, countPNGs(zipWith(t, "notes.txt")))
	assert.Equal(t, 0, countPNGs([]byte(`{"statusCode":500,"message":"not a zip"}`)))
	assert.Equal(t, 1, countPNGs(append(append([]byte{}, pngSignature...), []byte("ihdr")...)))
}

func TestNovelAIUpscaleValidationAndHeaders(t *testing.T) {
	cases := []struct {
		name    string
		allow   string
		body    string
		wantErr string
	}{
		{
			name: "valid upscale request passes with N=1",
			body: `{"image":"aGVsbG8=","model":"nai-diffusion-5-curated"}`,
		},
		{
			name:    "missing image is rejected",
			body:    `{"model":"nai-diffusion-5-curated"}`,
			wantErr: "image",
		},
		{
			name:    "blank image is rejected",
			body:    `{"image":"   ","model":"nai-diffusion-5-curated"}`,
			wantErr: "image",
		},
		{
			name:    "missing model is rejected",
			body:    `{"image":"aGVsbG8="}`,
			wantErr: "model",
		},
		{
			name:    "upscale disabled by env is rejected",
			allow:   "false",
			body:    `{"image":"aGVsbG8=","model":"nai-diffusion-5-curated"}`,
			wantErr: "upscale",
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if tc.allow != "" {
				t.Setenv("NOVELAI_ALLOW_UPSCALE", tc.allow)
			}
			req, err := helper.GetAndValidateNovelAIRequest(newContext(t, "/ai/upscale", tc.body))
			if tc.wantErr != "" {
				require.ErrorContains(t, err, tc.wantErr)
				return
			}
			require.NoError(t, err)
			assert.Equal(t, "nai-diffusion-5-curated", req.Model)
			assert.Equal(t, "upscale", req.Size)
			count, err := req.ImageCount(false)
			require.NoError(t, err)
			assert.Equal(t, 1, count)
		})
	}

	adaptor := &Adaptor{}
	c := newContext(t, "/ai/upscale", `{}`)
	hdr := make(http.Header)
	require.NoError(t, adaptor.SetupRequestHeader(c, &hdr, &relaycommon.RelayInfo{
		ChannelMeta: &relaycommon.ChannelMeta{
			ApiKey: "pst-test",
		},
		RequestURLPath: "/ai/upscale",
	}))
	assert.Equal(t, "*/*", hdr.Get("Accept"))
	assert.Equal(t, "Bearer pst-test", hdr.Get("Authorization"))

	assert.Contains(t, adaptor.GetModelList(), "nai-diffusion-5-full")
	assert.Contains(t, adaptor.GetModelList(), "nai-diffusion-5-full-medium")
	assert.Contains(t, adaptor.GetModelList(), "nai-diffusion-5-curated")
	assert.Contains(t, adaptor.GetModelList(), "nai-diffusion-5-full-inpainting")
	assert.Contains(t, adaptor.GetModelList(), "nai-diffusion-5-curated-inpainting")
}

func buildNovelAIMultipartBody(t *testing.T, boundary string, parts []struct {
	name        string
	filename    string
	contentType string
	data        []byte
}) []byte {
	t.Helper()
	var buf bytes.Buffer
	mw := multipart.NewWriter(&buf)
	require.NoError(t, mw.SetBoundary(boundary))
	for _, p := range parts {
		h := make(textproto.MIMEHeader)
		disp := `form-data; name="` + p.name + `"`
		if p.filename != "" {
			disp += `; filename="` + p.filename + `"`
		}
		h.Set("Content-Disposition", disp)
		if p.contentType != "" {
			h.Set("Content-Type", p.contentType)
		}
		w, err := mw.CreatePart(h)
		require.NoError(t, err)
		_, err = w.Write(p.data)
		require.NoError(t, err)
	}
	require.NoError(t, mw.Close())
	return buf.Bytes()
}

func newMultipartContext(t *testing.T, path, boundary string, body []byte) *gin.Context {
	t.Helper()
	gin.SetMode(gin.TestMode)
	c, _ := gin.CreateTestContext(httptest.NewRecorder())
	c.Request = httptest.NewRequest(http.MethodPost, path, bytes.NewReader(body))
	c.Request.Header.Set("Content-Type", "multipart/form-data; boundary="+boundary)
	return c
}

func TestNovelAIMultipartValidationAndForwarding(t *testing.T) {
	const boundary = "----WebKitFormBoundaryTest123456"
	rawPNG := append(append([]byte{}, pngSignature...), []byte("fake-png-bytes")...)

	genBody := buildNovelAIMultipartBody(t, boundary, []struct {
		name, filename, contentType string
		data                        []byte
	}{
		{name: "image", filename: "blob", contentType: "image/png", data: rawPNG},
		{name: "request", filename: "blob", contentType: "application/json", data: []byte(`{"input":"1girl","model":"alias","n":99,"action":"img2img","parameters":{"width":832,"height":1216,"steps":28,"n_samples":2,"image":"image"}}`)},
	})
	c := newMultipartContext(t, "/ai/generate-image-stream", boundary, genBody)
	req, err := helper.GetAndValidateNovelAIRequest(c)
	require.NoError(t, err)
	assert.Equal(t, "alias", req.Model)
	assert.Equal(t, "832x1216", req.Size)
	require.NotNil(t, req.Stream)
	assert.True(t, *req.Stream)
	count, err := req.ImageCount(false)
	require.NoError(t, err)
	assert.Equal(t, 2, count)

	adaptor := &Adaptor{}
	converted, err := adaptor.ConvertImageRequest(c, &relaycommon.RelayInfo{RequestURLPath: "/ai/generate-image-stream"}, dto.ImageRequest{Model: "nai-diffusion-5-full"})
	require.NoError(t, err)
	outBuf, ok := converted.(*bytes.Buffer)
	require.True(t, ok, "multipart rewrite must return *bytes.Buffer to skip JSON re-marshaling")

	hdr := make(http.Header)
	require.NoError(t, adaptor.SetupRequestHeader(c, &hdr, &relaycommon.RelayInfo{
		ChannelMeta:    &relaycommon.ChannelMeta{ApiKey: "pst-test"},
		RequestURLPath: "/ai/generate-image-stream",
		IsStream:       true,
	}))
	assert.Equal(t, "multipart/form-data; boundary="+boundary, hdr.Get("Content-Type"))
	assert.Equal(t, "text/event-stream", hdr.Get("Accept"))
	assert.Equal(t, "Bearer pst-test", hdr.Get("Authorization"))

	_, params, err := mime.ParseMediaType(hdr.Get("Content-Type"))
	require.NoError(t, err)
	mr := multipart.NewReader(bytes.NewReader(outBuf.Bytes()), params["boundary"])
	gotParts := map[string][]byte{}
	gotMeta := map[string]textproto.MIMEHeader{}
	for {
		part, nextErr := mr.NextPart()
		if nextErr == io.EOF {
			break
		}
		require.NoError(t, nextErr)
		data, readErr := io.ReadAll(part)
		require.NoError(t, readErr)
		gotParts[part.FormName()] = data
		gotMeta[part.FormName()] = part.Header
	}
	assert.Equal(t, rawPNG, gotParts["image"])
	assert.Equal(t, "image/png", gotMeta["image"].Get("Content-Type"))
	assert.Contains(t, gotMeta["image"].Get("Content-Disposition"), `filename="blob"`)
	assert.JSONEq(t,
		`{"input":"1girl","model":"nai-diffusion-5-full","action":"img2img","parameters":{"width":832,"height":1216,"steps":28,"n_samples":2,"image":"image"}}`,
		string(gotParts["request"]),
	)

	// Passthrough header check preserves incoming multipart Content-Type without ConvertImageRequest.
	passHdr := make(http.Header)
	require.NoError(t, (&Adaptor{}).SetupRequestHeader(c, &passHdr, &relaycommon.RelayInfo{
		ChannelMeta:    &relaycommon.ChannelMeta{ApiKey: "pst-test"},
		RequestURLPath: "/ai/generate-image-stream",
	}))
	assert.Equal(t, "multipart/form-data; boundary="+boundary, passHdr.Get("Content-Type"))

	// Upscale and encode-vibe multipart validation.
	upscaleBody := buildNovelAIMultipartBody(t, boundary, []struct {
		name, filename, contentType string
		data                        []byte
	}{
		{name: "image", filename: "blob", contentType: "image/png", data: rawPNG},
		{name: "request", filename: "blob", contentType: "application/json", data: []byte(`{"image":"image","model":"nai-diffusion-5-curated","declared_blur_sigma":0}`)},
	})
	upReq, err := helper.GetAndValidateNovelAIRequest(newMultipartContext(t, "/ai/upscale", boundary, upscaleBody))
	require.NoError(t, err)
	assert.Equal(t, "nai-diffusion-5-curated", upReq.Model)
	assert.Equal(t, "upscale", upReq.Size)

	vibeBody := buildNovelAIMultipartBody(t, boundary, []struct {
		name, filename, contentType string
		data                        []byte
	}{
		{name: "image", filename: "blob", contentType: "image/png", data: rawPNG},
		{name: "request", filename: "blob", contentType: "application/json", data: []byte(`{"image":"image","information_extracted":0.7,"model":"nai-diffusion-5-full"}`)},
	})
	vibeReq, err := helper.GetAndValidateNovelAIRequest(newMultipartContext(t, "/ai/encode-vibe", boundary, vibeBody))
	require.NoError(t, err)
	assert.Equal(t, "encode-vibe", vibeReq.Size)

	// Missing/empty image part, duplicate request part, missing request part, and public-pool top-level n.
	errCases := []struct {
		name  string
		path  string
		parts []struct {
			name, filename, contentType string
			data                        []byte
		}
		isPublicPool bool
		wantErr      string
	}{
		{
			name: "upscale missing image part",
			path: "/ai/upscale",
			parts: []struct {
				name, filename, contentType string
				data                        []byte
			}{
				{name: "request", contentType: "application/json", data: []byte(`{"image":"image","model":"nai-diffusion-5-curated"}`)},
			},
			wantErr: "image part",
		},
		{
			name: "encode-vibe empty image part",
			path: "/ai/encode-vibe",
			parts: []struct {
				name, filename, contentType string
				data                        []byte
			}{
				{name: "image", contentType: "image/png", data: nil},
				{name: "request", contentType: "application/json", data: []byte(`{"image":"image","model":"nai-diffusion-5-full"}`)},
			},
			wantErr: "image part",
		},
		{
			name: "duplicate request part rejected",
			path: "/ai/generate-image-stream",
			parts: []struct {
				name, filename, contentType string
				data                        []byte
			}{
				{name: "request", contentType: "application/json", data: []byte(`{"model":"nai-diffusion-5-full","parameters":{"width":512,"height":512}}`)},
				{name: "request", contentType: "application/json", data: []byte(`{"model":"other","parameters":{"width":512,"height":512}}`)},
			},
			wantErr: "duplicate request part",
		},
		{
			name: "missing request part rejected",
			path: "/ai/generate-image-stream",
			parts: []struct {
				name, filename, contentType string
				data                        []byte
			}{
				{name: "image", contentType: "image/png", data: rawPNG},
			},
			wantErr: "missing request part",
		},
		{
			name: "public pool multipart rejects top-level n",
			path: "/ai/generate-image-stream",
			parts: []struct {
				name, filename, contentType string
				data                        []byte
			}{
				{name: "request", contentType: "application/json", data: []byte(`{"model":"nai-diffusion-5-full","n":2,"parameters":{"width":512,"height":512}}`)},
			},
			isPublicPool: true,
			wantErr:      "top-level n",
		},
	}
	for _, tc := range errCases {
		t.Run(tc.name, func(t *testing.T) {
			ctx := newMultipartContext(t, tc.path, boundary, buildNovelAIMultipartBody(t, boundary, tc.parts))
			if tc.isPublicPool {
				common.SetContextKey(ctx, constant.ContextKeyTokenIsPublicPool, true)
			}
			_, err := helper.GetAndValidateNovelAIRequest(ctx)
			require.ErrorContains(t, err, tc.wantErr)
		})
	}
}
