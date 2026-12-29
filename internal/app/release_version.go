// 作者：Lethe；创建日期：2026-11-10。
package app

import (
	"encoding/base64"
	"encoding/json"
	"mime"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
)

type desktopDownload struct {
	Platform     string   `json:"platform"`               // 桌面系统：windows 或 mac
	Arch         string   `json:"arch"`                   // 安装包架构：x64 或 universal
	Label        string   `json:"label"`                  // 页面展示的平台名称
	Available    bool     `json:"available"`              // 是否存在已正式发布且可读取的安装包
	Version      string   `json:"version,omitempty"`      // 已发布桌面安装包版本
	URL          string   `json:"url,omitempty"`          // 同源、带版本号的安装包下载路径
	Size         int64    `json:"size,omitempty"`         // 安装包字节数
	ReleaseNotes string   `json:"releaseNotes,omitempty"` // 版本更新说明
	DownloadURLs []string `json:"downloadUrls,omitempty"` // 加速线路及 GitHub 直连
}

type fnosDownload struct {
	Arch         string   `json:"arch"`                   // 飞牛硬件架构：x86 或 arm
	Label        string   `json:"label"`                  // 页面展示名称
	Available    bool     `json:"available"`              // 是否已从 GitHub Release 同步到可用安装包
	Version      string   `json:"version,omitempty"`      // 对应服务端版本号
	URL          string   `json:"url,omitempty"`          // 默认下载链接（优先加速线路）
	Size         int64    `json:"size,omitempty"`         // 安装包字节数
	DownloadURLs []string `json:"downloadUrls,omitempty"` // 加速线路及 GitHub 直连
}

// desktopDownloadsHTTP 只从已发布指针生成下载目录，不能把构建暂存包展示为可下载版本。
var releaseVersionPattern = regexp.MustCompile(`^[0-9]+\.[0-9]+\.[0-9]+$`)

func (a *App) desktopDownloadsHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	items := []desktopDownload{{Platform: "windows", Arch: "x64", Label: "Windows 64 位"}, {Platform: "mac", Arch: "universal", Label: "macOS · Intel / Apple 芯片"}}
	for index := range items {
		item := &items[index]
		if entry, _, ok := a.distributionEntry("/desktop-updates/" + item.Platform + "/" + item.Arch + "/release.json"); ok {
			var release struct {
				Version      string `json:"version"`
				ReleaseNotes string `json:"releaseNotes"`
				Files        []struct {
					URL  string `json:"url"`
					Size int64  `json:"size"`
				} `json:"files"`
				Downloads []struct {
					URL  string `json:"url"`
					Size int64  `json:"size"`
				} `json:"downloads"`
			}
			if verifyDistributionEnvelope(entry.Body, distributionUpdateKey, &release) == nil {
				for _, file := range append(release.Downloads, release.Files...) {
					if _, urls, found := a.distributionEntry("/desktop-updates/" + item.Platform + "/" + item.Arch + "/versions/" + release.Version + "/" + file.URL); found && (strings.HasSuffix(file.URL, ".exe") || strings.HasSuffix(file.URL, ".dmg")) {
						item.Available = true
						item.Version = release.Version
						item.ReleaseNotes = release.ReleaseNotes
						item.Size = file.Size
						item.URL = urls[0]
						item.DownloadURLs = urls
						break
					}
				}
			}
			continue
		}
		root := filepath.Join(filepath.Dir(a.webDir), "desktop-updates", item.Platform, item.Arch)
		pointer := filepath.Join(root, "release.json")
		if !regularDownloadPath(filepath.Dir(a.webDir), pointer) {
			continue
		}
		info, err := os.Stat(pointer)
		if err != nil || info.Size() > 100000 {
			continue
		}
		var envelope struct {
			Payload string `json:"payload"`
		}
		raw, err := os.ReadFile(pointer)
		if err != nil || json.Unmarshal(raw, &envelope) != nil {
			continue
		}
		payload, err := base64.StdEncoding.DecodeString(envelope.Payload)
		if err != nil {
			continue
		}
		var release struct {
			Version      string `json:"version"`
			Platform     string `json:"platform"`
			Arch         string `json:"arch"`
			ReleaseNotes string `json:"releaseNotes"`
			Files        []struct {
				URL  string `json:"url"`
				Size int64  `json:"size"`
			} `json:"files"`
			Downloads []struct {
				URL  string `json:"url"`
				Size int64  `json:"size"`
			} `json:"downloads"`
		}
		if json.Unmarshal(payload, &release) != nil || !releaseVersionPattern.MatchString(release.Version) || release.Platform != item.Platform || release.Arch != item.Arch {
			continue
		}
		ext := ".exe"
		if item.Platform == "mac" {
			ext = ".dmg"
		}
		var name string
		var size int64
		candidates := append(append([]struct {
			URL  string `json:"url"`
			Size int64  `json:"size"`
		}{}, release.Files...), release.Downloads...)
		for _, file := range candidates {
			base := filepath.Base(file.URL)
			if base == file.URL && strings.HasSuffix(strings.ToLower(base), ext) && strings.Contains(base, release.Version) && file.Size > 0 {
				name = base
				size = file.Size
				break
			}
		}
		if name == "" || size <= 0 {
			continue
		}
		filename := filepath.Join(root, "versions", release.Version, name)
		if !regularDownloadPath(filepath.Dir(a.webDir), filename) {
			continue
		}
		info, err = os.Stat(filename)
		if err != nil || info.Size() != size {
			continue
		}
		item.Available, item.Version, item.Size, item.ReleaseNotes = true, release.Version, size, release.ReleaseNotes
		item.URL = "/desktop-updates/" + item.Platform + "/" + item.Arch + "/versions/" + release.Version + "/" + name
	}
	fnosItems := []fnosDownload{
		{Arch: "x86", Label: "x86 (amd64)"},
		{Arch: "arm", Label: "ARM (arm64)"},
	}
	for index := range fnosItems {
		item := &fnosItems[index]
		if entry, urls, ok := a.distributionEntry("/fnos-downloads/" + item.Arch); ok && len(urls) > 0 && entry.Size > 0 {
			var meta struct {
				Version string `json:"version"`
			}
			if json.Unmarshal(entry.Body, &meta) == nil && releaseVersionPattern.MatchString(meta.Version) {
				item.Available = true
				item.Version = meta.Version
				item.Size = entry.Size
				item.URL = urls[0]
				item.DownloadURLs = urls
			}
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"platforms": items, "fnos": fnosItems})
}

func regularDownloadPath(root, filename string) bool {
	relative, err := filepath.Rel(root, filename)
	if err != nil || strings.HasPrefix(relative, "..") {
		return false
	}
	current := root
	for _, component := range strings.Split(relative, string(filepath.Separator)) {
		current = filepath.Join(current, component)
		info, err := os.Lstat(current)
		if err != nil || info.Mode()&os.ModeSymlink != 0 {
			return false
		}
	}
	info, err := os.Lstat(filename)
	return err == nil && info.Mode().IsRegular()
}

// releaseVersionHTTP 只公开软件版本，不包含账号、提交路径或服务器配置。
func (a *App) releaseVersionHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	filename := filepath.Join(filepath.Dir(a.webDir), "release-version.json")
	info, err := os.Lstat(filename)
	if err != nil || !info.Mode().IsRegular() || info.Size() > 64<<10 {
		writeJSON(w, http.StatusOK, map[string]any{"version": "", "published": false})
		return
	}
	var value map[string]any
	raw, err := os.ReadFile(filename)
	if err != nil || json.Unmarshal(raw, &value) != nil {
		fail(w, http.StatusServiceUnavailable, "发布版本记录暂不可用")
		return
	}
	value["published"] = true
	writeJSON(w, http.StatusOK, value)
}

// desktopUpdatesHTTP 与单页应用回退分离；缺失更新文件必须返回真实的 404。
func (a *App) desktopUpdatesHTTP(w http.ResponseWriter, r *http.Request) {
	if a.serveDistribution(w, r) {
		return
	}
	relative := strings.TrimPrefix(r.URL.Path, "/desktop-updates/")
	if relative == "" || strings.ContainsAny(relative, "\\\x00") {
		http.NotFound(w, r)
		return
	}
	root := filepath.Join(filepath.Dir(a.webDir), "desktop-updates")
	if info, err := os.Lstat(root); err != nil || !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
		http.NotFound(w, r)
		return
	}
	target := root
	for _, part := range strings.Split(relative, "/") {
		if part == "" || part == "." || part == ".." {
			http.NotFound(w, r)
			return
		}
		target = filepath.Join(target, part)
		info, err := os.Lstat(target)
		if err != nil || info.Mode()&os.ModeSymlink != 0 {
			http.NotFound(w, r)
			return
		}
	}
	info, err := os.Lstat(target)
	if err != nil || !info.Mode().IsRegular() {
		http.NotFound(w, r)
		return
	}
	if strings.HasSuffix(relative, ".json") || strings.HasSuffix(relative, ".yml") {
		w.Header().Set("Cache-Control", "no-store")
	} else {
		w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
	}
	w.Header().Set("X-Content-Type-Options", "nosniff")
	if extension := strings.ToLower(filepath.Ext(target)); extension == ".exe" || extension == ".dmg" || extension == ".zip" {
		w.Header().Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": filepath.Base(target)}))
	}
	http.ServeFile(w, r, target)
}
