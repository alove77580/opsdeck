// 作者：Lethe；创建日期：2027-01-02。
package app

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"encoding/pem"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestThemeMarketPathBoundaries(t *testing.T) {
	a := &App{
		distribution: &distributionState{
			config: distributionConfig{Enabled: true, Repository: "alove77580/opsdeck", Mirrors: []string{"https://gh-proxy.org/"}},
			snapshot: distributionSnapshot{
				Repository: "alove77580/opsdeck",
				Entries: map[string]distributionEntry{
					"/theme-market/themes-catalog.json":                                                       {Body: []byte(`{"ok":true}`), URL: "https://github.com/alove77580/opsdeck/releases/download/themes-v1/themes-catalog.json", Size: 11},
					"/theme-market/themes-catalog-beta.json":                                                  {Body: []byte(`{"ok":true}`), URL: "https://github.com/alove77580/opsdeck/releases/download/themes-v1-beta/themes-catalog-beta.json", Size: 11},
					"/theme-market/themes/marry-liquid-glass/versions/1.0.0/package.ostp":                     {URL: "https://github.com/alove77580/opsdeck/releases/download/themes-v1/marry-liquid-glass-1.0.0.ostp", Size: 128},
					"/theme-market/themes/marry-liquid-glass/versions/1.0.0/release.json":                     {Body: []byte(`{"ok":true}`), URL: "https://github.com/alove77580/opsdeck/releases/download/themes-v1/marry-liquid-glass-1.0.0.release.json", Size: 11},
					"/theme-market/themes/marry-liquid-glass/versions/1.0.0/marry-liquid-glass-1.0.0-preview.svg": {URL: "https://github.com/alove77580/opsdeck/releases/download/themes-v1/marry-liquid-glass-1.0.0-preview.svg", Size: 512},
					// 即使异常情况下 Entries 中存在非法路径，themeMarketHTTP 也必须拒绝。
					"/theme-market/private.pem": {Body: []byte(`secret`), URL: "https://github.com/alove77580/opsdeck/releases/download/themes-v1/private.pem", Size: 6},
				},
			},
		},
	}
	cases := []struct {
		path   string
		status int
	}{
		{"themes-catalog.json", 200},
		{"themes-catalog-beta.json", 200},
		{"themes/marry-liquid-glass/versions/1.0.0/package.ostp", 302},
		{"themes/marry-liquid-glass/versions/1.0.0/release.json", 200},
		{"themes/marry-liquid-glass/versions/1.0.0/marry-liquid-glass-1.0.0-preview.svg", 302},
		{"themes/marry-liquid-glass/versions/9.9.9/package.ostp", 404},
		{"private.pem", 404},
		{"../private.pem", 404},
		{"%2e%2e/private.pem", 404},
		{"themes/marry-liquid-glass/versions/1.0.0/evil.js", 404},
		{"themes/marry-liquid-glass/versions/1.0.0/index.html", 404},
		{"themes/Marry-Glass/versions/1.0.0/package.ostp", 404},
		{"themes/single/versions/1.0.0/package.ostp", 404},
		{"themes/marry-liquid-glass/versions/1.0/package.ostp", 404},
		{"themes/marry-liquid-glass/versions/1.0.0/other.svg", 404},
		{"themes-catalog.json.bak", 404},
	}
	for _, tc := range cases {
		t.Run(tc.path, func(t *testing.T) {
			w := httptest.NewRecorder()
			r := httptest.NewRequest("GET", "http://example.test/theme-market/"+tc.path, nil)
			a.themeMarketHTTP(w, r)
			if w.Code != tc.status {
				t.Fatalf("状态 %d，期望 %d：%s", w.Code, tc.status, w.Body.String())
			}
			if tc.status == 200 && w.Header().Get("X-Content-Type-Options") != "nosniff" {
				t.Fatal("缺少 nosniff 安全响应头")
			}
			if tc.status == 302 {
				loc := w.Header().Get("Location")
				if !strings.HasPrefix(loc, "https://gh-proxy.org/https://github.com/alove77580/opsdeck/releases/download/themes-v1/") {
					t.Fatalf("跳转地址未使用首选镜像：%s", loc)
				}
			}
		})
	}
}

func TestCollectDistributionThemeRelease(t *testing.T) {
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	spki, err := x509.MarshalPKIXPublicKey(pub)
	if err != nil {
		t.Fatal(err)
	}
	pubPEM := string(pem.EncodeToMemory(&pem.Block{Type: "PUBLIC KEY", Bytes: spki}))
	prevKey := distributionPluginKey
	prevClient := distributionHTTPClient
	distributionPluginKey = pubPEM
	defer func() {
		distributionPluginKey = prevKey
		distributionHTTPClient = prevClient
	}()

	signEnv := func(v any) []byte {
		data, err := json.Marshal(v)
		if err != nil {
			t.Fatal(err)
		}
		raw, err := json.Marshal(map[string]string{
			"payload":   base64.StdEncoding.EncodeToString(data),
			"signature": base64.StdEncoding.EncodeToString(ed25519.Sign(priv, data)),
		})
		if err != nil {
			t.Fatal(err)
		}
		return raw
	}

	sum := sha256.Sum256([]byte("dummy-ostp-archive-bytes-0123456789"))
	sha := hex.EncodeToString(sum[:])
	pkgURL := "themes/marry-liquid-glass/versions/1.0.0/package.ostp"
	assetName := "marry-liquid-glass-1.0.0.ostp"
	releaseName := "marry-liquid-glass-1.0.0.release.json"
	previewName := "marry-liquid-glass-1.0.0-preview.svg"
	const pkgSize int64 = 1234
	const previewSize int64 = 456

	catalogBytes := signEnv(map[string]any{
		"schemaVersion": 1,
		"kind":          "theme-catalog",
		"channel":       "stable",
		"revision":      1,
		"themes": []map[string]any{
			{
				"manifest":     map[string]any{"id": "marry-liquid-glass", "version": "1.0.0", "preview": "preview.svg"},
				"url":          pkgURL,
				"asset":        assetName,
				"previewAsset": previewName,
				"sha256":       sha,
				"size":         pkgSize,
				"revoked":      false,
			},
			{
				"manifest": map[string]any{"id": "old-revoked", "version": "0.1.0"},
				"url":      "themes/old-revoked/versions/0.1.0/package.ostp",
				"asset":    "old-revoked-0.1.0.ostp",
				"sha256":   sha,
				"size":     pkgSize,
				"revoked":  true,
			},
		},
	})
	releaseBytes := signEnv(map[string]any{
		"schemaVersion": 1,
		"kind":          "theme-release",
		"manifest":      map[string]any{"id": "marry-liquid-glass", "version": "1.0.0", "preview": "preview.svg"},
		"url":           pkgURL,
		"asset":         assetName,
		"previewAsset":  previewName,
		"sha256":        sha,
		"size":          pkgSize,
		"revoked":       false,
	})

	base := "https://github.com/alove77580/opsdeck/releases/download/themes-v1/"
	responses := map[string][]byte{
		base + "themes-catalog.json": catalogBytes,
		base + releaseName:           releaseBytes,
	}
	distributionHTTPClient = &http.Client{
		Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
			if body, ok := responses[req.URL.String()]; ok {
				w := httptest.NewRecorder()
				w.WriteHeader(200)
				_, _ = w.Write(body)
				return w.Result(), nil
			}
			w := httptest.NewRecorder()
			w.WriteHeader(404)
			return w.Result(), nil
		}),
	}

	cfg := distributionConfig{Enabled: true, Repository: "alove77580/opsdeck", Mirrors: []string{}}
	rel := distributionRelease{
		Tag:        "themes-v1",
		Prerelease: false,
		Assets: []distributionAsset{
			{Name: "themes-catalog.json", URL: base + "themes-catalog.json", Size: int64(len(catalogBytes))},
			{Name: assetName, URL: base + assetName, Size: pkgSize},
			{Name: releaseName, URL: base + releaseName, Size: int64(len(releaseBytes))},
			{Name: previewName, URL: base + previewName, Size: previewSize},
		},
	}

	entries, err := collectDistributionRelease(context.Background(), cfg, rel)
	if err != nil {
		t.Fatalf("collectDistributionRelease 失败：%v", err)
	}
	if len(entries["/theme-market/themes-catalog.json"].Body) == 0 {
		t.Fatal("未缓存签名主题目录 Body")
	}
	if len(entries["/theme-market/"+pkgURL].Body) != 0 || entries["/theme-market/"+pkgURL].Size != pkgSize {
		t.Fatal("主题包应仅缓存 URL 与大小")
	}
	if len(entries["/theme-market/themes/marry-liquid-glass/versions/1.0.0/release.json"].Body) == 0 {
		t.Fatal("未缓存主题 release.json Body")
	}
	previewKey := "/theme-market/themes/marry-liquid-glass/versions/1.0.0/" + previewName
	if len(entries[previewKey].Body) != 0 || entries[previewKey].Size != previewSize {
		t.Fatal("主题预览图应仅缓存 URL 与大小")
	}
	if _, exists := entries["/theme-market/themes/old-revoked/versions/0.1.0/package.ostp"]; exists {
		t.Fatal("已撤回主题不应写入下载缓存")
	}

	// 预览图超过 1 MB 上限应被拒绝。
	relBad := rel
	relBad.Assets = append([]distributionAsset(nil), rel.Assets...)
	relBad.Assets[3].Size = (1 << 20) + 1
	if _, err := collectDistributionRelease(context.Background(), cfg, relBad); err == nil {
		t.Fatal("超大预览图应被拒绝")
	}
	// 签名篡改应被拒绝。
	responses[base+releaseName] = []byte(`{"payload":"e30=","signature":"AAAA"}`)
	if _, err := collectDistributionRelease(context.Background(), cfg, rel); err == nil {
		t.Fatal("签名篡改的主题 release.json 应被拒绝")
	}
}

type roundTripFunc func(*http.Request) (*http.Response, error)

func (f roundTripFunc) RoundTrip(req *http.Request) (*http.Response, error) { return f(req) }
