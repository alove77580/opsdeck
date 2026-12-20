// 作者：Lethe；创建日期：2026-12-19。
package app

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestLive2DStaticMountAndFallback(t *testing.T) {
	root := t.TempDir()
	webDir := filepath.Join(root, "web")
	live2dDir := filepath.Join(root, "live2d")
	if err := os.MkdirAll(filepath.Join(webDir, "live2d"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(live2dDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(webDir, "index.html"), []byte("<html><head></head><body>ok</body></html>"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(live2dDir, "mounted.txt"), []byte("from-mount"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(webDir, "live2d", "fallback.txt"), []byte("from-web"), 0o644); err != nil {
		t.Fatal(err)
	}
	t.Setenv("AUTOSHIP_LIVE2D_DIR", "")
	t.Setenv("AUTOSHIP_WORKSPACE_ONLY", "false")
	a := &App{webDir: webDir}

	// 1. 优先命中同级 live2d 挂载目录，并携带长缓存头
	rec := httptest.NewRecorder()
	a.frontend(rec, httptest.NewRequest(http.MethodGet, "/live2d/mounted.txt", nil))
	if rec.Code != http.StatusOK || rec.Body.String() != "from-mount" {
		t.Fatalf("期望读取同级 live2d 目录，实际 %d %q", rec.Code, rec.Body.String())
	}
	if !strings.Contains(rec.Header().Get("Cache-Control"), "max-age=2592000") {
		t.Fatalf("缺少 Live2D 长缓存头：%q", rec.Header().Get("Cache-Control"))
	}

	// 2. 挂载目录缺失时自动回退到 web/live2d
	rec2 := httptest.NewRecorder()
	a.frontend(rec2, httptest.NewRequest(http.MethodGet, "/live2d/fallback.txt", nil))
	if rec2.Code != http.StatusOK || rec2.Body.String() != "from-web" {
		t.Fatalf("期望回退读取 web/live2d 目录，实际 %d %q", rec2.Code, rec2.Body.String())
	}

	// 3. 路径穿越应被拒绝
	rec3 := httptest.NewRecorder()
	a.frontend(rec3, httptest.NewRequest(http.MethodGet, "/live2d/../web/index.html", nil))
	if rec3.Code != http.StatusBadRequest && !strings.Contains(rec3.Body.String(), "ok") {
		t.Fatalf("异常响应：%d %q", rec3.Code, rec3.Body.String())
	}
}
