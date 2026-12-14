// 作者：Lethe；创建日期：2026-11-10。
package app

import (
	"encoding/base64"
	"encoding/json"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestReleaseVersionAndDesktopDownloads(t *testing.T) {
	root := t.TempDir()
	a := &App{webDir: filepath.Join(root, "web")}
	if err := os.WriteFile(filepath.Join(root, "release-version.json"), []byte(`{"version":"0.2.3","componentVersions":{"backend":"0.2.3","frontend":"0.2.2"}}`), 0600); err != nil {
		t.Fatal(err)
	}
	w := httptest.NewRecorder()
	a.releaseVersionHTTP(w, httptest.NewRequest("GET", "/api/version", nil))
	if w.Code != 200 || !strings.Contains(w.Body.String(), `"version":"0.2.3"`) || w.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("版本读取失败：%d %s", w.Code, w.Body.String())
	}
	directory := filepath.Join(root, "desktop-updates", "windows", "x64")
	if err := os.MkdirAll(directory, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(directory, "package.exe"), []byte("0123456789"), 0600); err != nil {
		t.Fatal(err)
	}
	r := httptest.NewRequest("GET", "/desktop-updates/windows/x64/package.exe", nil)
	r.Header.Set("Range", "bytes=2-4")
	w = httptest.NewRecorder()
	a.desktopUpdatesHTTP(w, r)
	if w.Code != 206 || w.Body.String() != "234" {
		t.Fatalf("范围下载失败：%d %s", w.Code, w.Body.String())
	}
	for _, route := range []string{"/desktop-updates/windows/x64/missing.exe", "/desktop-updates/windows/../release-version.json", "/desktop-updates/windows/x64/"} {
		w = httptest.NewRecorder()
		a.desktopUpdatesHTTP(w, httptest.NewRequest("GET", route, nil))
		if w.Code != 404 {
			t.Fatalf("缺失或越界下载必须返回 404：%s %d", route, w.Code)
		}
	}
}

func TestDesktopDownloadCatalogueOnlyShowsPublishedArtifacts(t *testing.T) {
	root := t.TempDir()
	a := &App{webDir: filepath.Join(root, "web")}
	writeRelease := func(platform, arch, version, suffix string) {
		t.Helper()
		directory := filepath.Join(root, "desktop-updates", platform, arch)
		versionDir := filepath.Join(directory, "versions", version)
		if err := os.MkdirAll(versionDir, 0700); err != nil {
			t.Fatal(err)
		}
		name := "OpsDeck-" + version + suffix
		if err := os.WriteFile(filepath.Join(versionDir, name), []byte("mock-install"), 0600); err != nil {
			t.Fatal(err)
		}
		field := "files"
		if platform == "mac" {
			field = "downloads"
		}
		payload, _ := json.Marshal(map[string]any{"platform": platform, "arch": arch, "version": version, field: []map[string]any{{"url": name, "size": 12}}})
		envelope, _ := json.Marshal(map[string]string{"payload": base64.StdEncoding.EncodeToString(payload)})
		if err := os.WriteFile(filepath.Join(directory, "release.json"), envelope, 0600); err != nil {
			t.Fatal(err)
		}
	}
	readCatalogue := func() []desktopDownload {
		t.Helper()
		w := httptest.NewRecorder()
		a.desktopDownloadsHTTP(w, httptest.NewRequest("GET", "/api/desktop-downloads", nil))
		var response struct {
			Platforms []desktopDownload `json:"platforms"`
		}
		if err := json.Unmarshal(w.Body.Bytes(), &response); err != nil {
			t.Fatal(err)
		}
		if w.Header().Get("Cache-Control") != "no-store" {
			t.Fatal("下载目录不能缓存")
		}
		return response.Platforms
	}
	initial := readCatalogue()
	if initial[0].Available || initial[1].Available {
		t.Fatal("尚未发布不能生成下载链接")
	}
	writeRelease("windows", "x64", "0.1.3", "-win-x64.exe")
	windows := readCatalogue()
	if !windows[0].Available || windows[1].Available || !strings.HasSuffix(windows[0].URL, ".exe") {
		t.Fatalf("平台识别错误：%+v", windows)
	}
	writeRelease("mac", "universal", "0.1.3", "-mac-universal.dmg")
	mac := readCatalogue()
	if !mac[1].Available || !strings.HasSuffix(mac[1].URL, ".dmg") {
		t.Fatalf("Mac 下载目录错误：%+v", mac)
	}
	w := httptest.NewRecorder()
	a.desktopUpdatesHTTP(w, httptest.NewRequest("GET", mac[1].URL, nil))
	if w.Code != 200 || !strings.HasPrefix(w.Header().Get("Content-Disposition"), "attachment;") {
		t.Fatal("安装包应以附件下载")
	}
	if err := os.Remove(filepath.Join(root, "desktop-updates/mac/universal/versions/0.1.3/OpsDeck-0.1.3-mac-universal.dmg")); err != nil {
		t.Fatal(err)
	}
	if readCatalogue()[1].Available {
		t.Fatal("已删除或损坏的安装包不能继续提供下载链接")
	}
}
