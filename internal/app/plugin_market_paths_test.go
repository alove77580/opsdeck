// 作者：Lethe；创建日期：2026-12-12。
package app

import (
	"encoding/base64"
	"encoding/json"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
)

func TestPluginMarketPathBoundaries(t *testing.T) {
	root := t.TempDir()
	a := &App{webDir: filepath.Join(root, "web")}
	for _, name := range []string{"catalog.json", "catalog-v2-beta.json", "plugins/com.opsdeck.ai-usage/versions/1.2.3/package.opsp", "plugins/com.opsdeck.ai-usage/versions/1.2.3/release.json", "private.pem", "plugins/com.opsdeck.ai-usage/versions/1.2.3/secret.txt"} {
		file := filepath.Join(root, "plugin-market", filepath.FromSlash(name))
		if err := os.MkdirAll(filepath.Dir(file), 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(file, []byte(`{}`), 0600); err != nil {
			t.Fatal(err)
		}
	}
	for _, tc := range []struct {
		path   string
		status int
	}{
		{"catalog.json", 200}, {"catalog-v2-beta.json", 200}, {"plugins/com.opsdeck.ai-usage/versions/1.2.3/package.opsp", 200}, {"plugins/com.opsdeck.ai-usage/versions/1.2.3/release.json", 200},
		{"../private.pem", 404}, {"%2e%2e/private.pem", 404}, {"catalog.json/../private.pem", 404}, {"private.pem", 404}, {"plugins/com.opsdeck.ai-usage/versions/1.2.3/secret.txt", 404}, {"plugins/com.opsdeck.ai-usage/versions/1.2.3/", 404}, {"plugins/com.opsdeck.ai-usage/versions/1.2/package.opsp", 404}, {"plugins/com.opsdeck.ai-usage/versions/1.2.3-beta/package.opsp", 404}, {"plugins/Com.opsdeck/versions/1.2.3/package.opsp", 404}, {"plugins/../versions/1.2.3/package.opsp", 404}, {"catalog.json%00", 404}, {"catalog.json%5c..%5cprivate.pem", 404}, {"catalog.json.bak", 404}, {"catalog.json/", 404},
	} {
		t.Run(tc.path, func(t *testing.T) {
			w := httptest.NewRecorder()
			r := httptest.NewRequest("GET", "http://example.test/plugin-market/"+tc.path, nil)
			a.pluginMarketHTTP(w, r)
			if w.Code != tc.status {
				t.Fatalf("状态 %d：%s", w.Code, w.Body.String())
			}
			if tc.status == 200 && w.Header().Get("X-Content-Type-Options") != "nosniff" {
				t.Fatal("缺少下载安全响应头")
			}
		})
	}
	// 不存在的合法文件名也不得回退为目录或网页内容。
	w := httptest.NewRecorder()
	a.pluginMarketHTTP(w, httptest.NewRequest("GET", "http://example.test/plugin-market/catalog-beta.json", nil))
	if w.Code != 404 {
		t.Fatal("缺失文件被放行")
	}
}

func TestPluginMarketCatalogHTTP(t *testing.T) {
	root := t.TempDir()
	a := &App{webDir: filepath.Join(root, "web")}
	pkgPath := filepath.Join(root, "plugin-market", "plugins", "com.opsdeck.ai-usage", "versions", "2.1.3", "package.opsp")
	if err := os.MkdirAll(filepath.Dir(pkgPath), 0700); err != nil {
		t.Fatal(err)
	}
	pkgContent := []byte("real-opsp-binary-content-1234567890")
	if err := os.WriteFile(pkgPath, pkgContent, 0600); err != nil {
		t.Fatal(err)
	}
	payloadRaw, _ := json.Marshal(map[string]any{
		"updatedAt": "2026-12-12T15:00:00Z",
		"plugins": []map[string]any{
			{
				"revoked": false,
				"package": map[string]any{
					"url":  "/plugin-market/plugins/com.opsdeck.ai-usage/versions/2.1.3/package.opsp",
					"size": 10,
				},
				"manifest": map[string]any{
					"id":          "com.opsdeck.ai-usage",
					"name":        "AI 用量",
					"version":     "2.1.3",
					"author":      "官方",
					"description": "实时查看 AI 额度与消耗",
					"permissions": []string{"tray", "background"},
				},
			},
			{
				"revoked": true,
				"manifest": map[string]any{
					"id":      "com.opsdeck.revoked",
					"name":    "已撤回插件",
					"version": "1.0.0",
				},
			},
		},
	})
	envRaw, _ := json.Marshal(map[string]any{
		"payload": base64.StdEncoding.EncodeToString(payloadRaw),
	})
	if err := os.WriteFile(filepath.Join(root, "plugin-market", "catalog-v2.json"), envRaw, 0600); err != nil {
		t.Fatal(err)
	}

	w := httptest.NewRecorder()
	a.pluginMarketCatalogHTTP(w, httptest.NewRequest("GET", "/api/plugin-market/catalog", nil))
	if w.Code != 200 {
		t.Fatalf("状态 %d: %s", w.Code, w.Body.String())
	}
	var out struct {
		Channel string             `json:"channel"`
		Plugins []publicPluginItem `json:"plugins"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil {
		t.Fatal(err)
	}
	if out.Channel != "stable" || len(out.Plugins) != 1 {
		t.Fatalf("期望 1 个有效插件，实际：%#v", out)
	}
	if out.Plugins[0].Version != "2.1.3" || out.Plugins[0].Size != int64(len(pkgContent)) || out.Plugins[0].Author != "云舵官方" {
		t.Fatalf("插件元数据不符合预期：%#v", out.Plugins[0])
	}
}
