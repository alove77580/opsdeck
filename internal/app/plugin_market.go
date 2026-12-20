// 作者：Lethe；创建日期：2026-12-01。
package app

import (
	"encoding/base64"
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
)

// pluginMarketHTTP 只公开目录清单和不可变发布文件，不公开暂存、私钥或目录列表。
var pluginMarketPathPattern = regexp.MustCompile(`^plugins/[a-z][a-z0-9]*(?:[.-][a-z0-9]+)+/versions/[0-9]+\.[0-9]+\.[0-9]+/(?:package\.opsp|release\.json)$`)

func (a *App) pluginMarketHTTP(w http.ResponseWriter, r *http.Request) {
	if a.serveDistribution(w, r) {
		return
	}
	relative := strings.TrimPrefix(r.URL.Path, "/plugin-market/")
	allowed := relative == "catalog.json" || relative == "catalog-beta.json" || relative == "catalog-v2.json" || relative == "catalog-v2-beta.json" || pluginMarketPathPattern.MatchString(relative)
	root := filepath.Join(filepath.Dir(a.webDir), "plugin-market")
	if !allowed || !regularDownloadPath(root, filepath.Join(root, filepath.FromSlash(relative))) {
		http.NotFound(w, r)
		return
	}
	if info, err := os.Lstat(root); err != nil || !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("X-Content-Type-Options", "nosniff")
	if strings.HasPrefix(relative, "catalog") {
		w.Header().Set("Cache-Control", "no-store")
	} else {
		w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
	}
	if strings.HasSuffix(relative, ".opsp") {
		w.Header().Set("Content-Type", "application/octet-stream")
	}
	http.ServeFile(w, r, filepath.Join(root, filepath.FromSlash(relative)))
}

// pluginMarketInfoHTTP 用于区分支持市场但尚未发布与旧服务的网页回退。
func (a *App) pluginMarketInfoHTTP(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"apiVersion": 1, "apiVersions": []int{1, 2}})
}

type publicPluginItem struct {
	ID           string   `json:"id"`
	Name         string   `json:"name"`
	Version      string   `json:"version"`
	Author       string   `json:"author"`
	Description  string   `json:"description"`
	Permissions  []string `json:"permissions"`
	ReleaseNotes string   `json:"releaseNotes,omitempty"`
	Size         int64    `json:"size"`
	PublishedAt  string   `json:"publishedAt,omitempty"`
	Revoked      bool     `json:"revoked,omitempty"`
	DownloadURL  string   `json:"downloadUrl,omitempty"`
	DownloadURLs []string `json:"downloadUrls,omitempty"` // 可用下载线路
}

// pluginMarketCatalogHTTP 为官网提供实时插件市场目录（包含实时推送的版本号、大小与详情）。
func (a *App) pluginMarketCatalogHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	channel := r.URL.Query().Get("channel")
	candidates := []string{"catalog-v2.json", "catalog.json"}
	if channel == "beta" {
		candidates = []string{"catalog-v2-beta.json", "catalog-beta.json"}
	} else {
		channel = "stable"
	}
	root := filepath.Join(filepath.Dir(a.webDir), "plugin-market")
	var raw []byte
	for _, name := range candidates {
		if entry, _, ok := a.distributionEntry("/plugin-market/" + name); ok {
			raw = entry.Body
			break
		}
	}
	for _, name := range candidates {
		if len(raw) > 0 {
			break
		}
		file := filepath.Join(root, name)
		if !regularDownloadPath(root, file) {
			continue
		}
		if data, err := os.ReadFile(file); err == nil && len(data) <= 4<<20 {
			raw = data
			break
		}
	}
	if len(raw) == 0 {
		writeJSON(w, http.StatusOK, map[string]any{"channel": channel, "plugins": []publicPluginItem{}})
		return
	}
	var envelope struct {
		Payload string `json:"payload"`
	}
	if json.Unmarshal(raw, &envelope) != nil || envelope.Payload == "" {
		writeJSON(w, http.StatusOK, map[string]any{"channel": channel, "plugins": []publicPluginItem{}})
		return
	}
	payload, err := base64.StdEncoding.DecodeString(envelope.Payload)
	if err != nil {
		writeJSON(w, http.StatusOK, map[string]any{"channel": channel, "plugins": []publicPluginItem{}})
		return
	}
	var catalog struct {
		UpdatedAt   string `json:"updatedAt"`
		PublishedAt string `json:"publishedAt"`
		Plugins     []struct {
			Revoked     bool   `json:"revoked"`
			PublishedAt string `json:"publishedAt"`
			URL         string `json:"url"`
			Size        int64  `json:"size"`
			Package     struct {
				URL  string `json:"url"`
				Size int64  `json:"size"`
			} `json:"package"`
			Manifest struct {
				ID           string   `json:"id"`
				Name         string   `json:"name"`
				Version      string   `json:"version"`
				Author       string   `json:"author"`
				Description  string   `json:"description"`
				Permissions  []string `json:"permissions"`
				ReleaseNotes string   `json:"releaseNotes"`
			} `json:"manifest"`
		} `json:"plugins"`
	}
	if json.Unmarshal(payload, &catalog) != nil {
		writeJSON(w, http.StatusOK, map[string]any{"channel": channel, "plugins": []publicPluginItem{}})
		return
	}
	items := make([]publicPluginItem, 0, len(catalog.Plugins))
	for _, entry := range catalog.Plugins {
		if entry.Manifest.ID == "" || entry.Revoked {
			continue
		}
		size := entry.Size
		if size <= 0 {
			size = entry.Package.Size
		}
		rawURL := entry.URL
		if rawURL == "" {
			rawURL = entry.Package.URL
		}
		dlURL := ""
		var downloadURLs []string
		pkgRel := strings.TrimPrefix(rawURL, "/plugin-market/")
		pkgRel = strings.TrimPrefix(pkgRel, "/")
		if pluginMarketPathPattern.MatchString(pkgRel) {
			if _, urls, ok := a.distributionEntry("/plugin-market/" + pkgRel); ok {
				dlURL = urls[0]
				downloadURLs = urls
			}
			pkgFile := filepath.Join(root, filepath.FromSlash(pkgRel))
			if dlURL == "" && regularDownloadPath(root, pkgFile) {
				if stat, statErr := os.Stat(pkgFile); statErr == nil && stat.Size() > 0 {
					size = stat.Size()
				}
				dlURL = "/plugin-market/" + pkgRel
			}
		}
		author := entry.Manifest.Author
		if author == "" || author == "官方" {
			author = "云舵官方"
		}
		perms := entry.Manifest.Permissions
		if perms == nil {
			perms = []string{}
		}
		items = append(items, publicPluginItem{
			ID:           entry.Manifest.ID,
			Name:         entry.Manifest.Name,
			Version:      entry.Manifest.Version,
			Author:       author,
			Description:  entry.Manifest.Description,
			Permissions:  perms,
			ReleaseNotes: entry.Manifest.ReleaseNotes,
			Size:         size,
			PublishedAt:  entry.PublishedAt,
			Revoked:      entry.Revoked,
			DownloadURL:  dlURL,
			DownloadURLs: downloadURLs,
		})
	}
	updatedAt := catalog.UpdatedAt
	if updatedAt == "" {
		updatedAt = catalog.PublishedAt
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"channel":   channel,
		"updatedAt": updatedAt,
		"plugins":   items,
	})
}
