// 作者：Lethe；创建日期：2026-12-18。
// 发布目录只缓存签名元数据；安装包和插件包由客户端直接从 GitHub 或加速线路下载。
package app

import (
	"autoship/scripts"
	"context"
	"crypto/ed25519"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"
)

// 默认加速线路由发布目录和私有部署更新共同使用，最后由 distributionURLs 补上直连。
var defaultDistributionMirrors = []string{"https://gh-proxy.org/", "https://v4.gh-proxy.org/", "https://v6.gh-proxy.org/", "https://cdn.gh-proxy.org/"}

var distributionUpdateKey = signingkeys.UpdatePublicKeyPEM
var distributionPluginKey = signingkeys.PluginPublicKeyPEM

type distributionConfig struct {
	Enabled    bool     `json:"enabled"`    // 是否启用 GitHub 分发目录
	Repository string   `json:"repository"` // 唯一可信发布仓库
	Mirrors    []string `json:"mirrors"`    // 按优先级排列的 HTTPS 加速前缀
}
type distributionAsset struct {
	Name string `json:"name"`                 // GitHub 附件名称
	URL  string `json:"browser_download_url"` // GitHub 原始下载地址
	Size int64  `json:"size"`                 // 附件字节数
}
type distributionRelease struct {
	Tag         string              `json:"tag_name"`     // 不可变发布标签
	Draft       bool                `json:"draft"`        // 未发布草稿不会被采用
	Prerelease  bool                `json:"prerelease"`   // 是否属于抢先通道
	PublishedAt string              `json:"published_at"` // GitHub 发布时间
	Assets      []distributionAsset `json:"assets"`       // 完整发布附件
}
type distributionEntry struct {
	Body json.RawMessage `json:"body,omitempty"` // 已验签的原始元数据
	URL  string          `json:"url"`            // 不经过官方服务器中转的附件地址
	Size int64           `json:"size"`           // 附件大小
}
type distributionSnapshot struct {
	Repository string                       `json:"repository"` // 缓存对应的发布仓库
	UpdatedAt  time.Time                    `json:"updatedAt"`  // 最近成功同步时间
	Entries    map[string]distributionEntry `json:"entries"`    // 旧协议路径到 GitHub 附件的映射
}
type distributionState struct {
	publicConfig       *distributionConfig // 可选远端公共线路缓存，不覆盖本机设置
	publicConfigURL    string              // 缓存来源
	publicConfigLoaded bool                // 是否已读取磁盘缓存
	mu                 sync.Mutex
	refreshMu          sync.Mutex
	config             distributionConfig
	snapshot           distributionSnapshot
	lastAttempt        time.Time
	lastError          string
}

var distributionRepositoryPattern = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9-]*/[A-Za-z0-9][A-Za-z0-9_.-]*$`)
var distributionSHA256Pattern = regexp.MustCompile(`^[a-f0-9]{64}$`)

func netPrivateDistributionHost(host string) bool {
	ip := net.ParseIP(host)
	return ip != nil && (ip.IsPrivate() || ip.IsLoopback() || ip.IsUnspecified() || ip.IsLinkLocalUnicast() || ip.IsMulticast())
}

func validateDistributionConfig(c distributionConfig) error {
	if !distributionRepositoryPattern.MatchString(c.Repository) || len(c.Repository) > 180 || len(c.Mirrors) > 8 {
		return errors.New("发布仓库或镜像数量无效")
	}
	for _, prefix := range c.Mirrors {
		u, err := url.Parse(prefix)
		if err != nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" || u.Port() != "" || u.Path != "/" {
			return errors.New("加速前缀必须为 HTTPS 根地址并以 / 结尾")
		}
		if validatePublicDistributionURL(prefix) != nil {
			return errors.New("加速线路不能指向本机或内网")
		}
	}
	return nil
}

func (a *App) distributionState() *distributionState {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.distribution != nil {
		return a.distribution
	}
	c := distributionConfig{Enabled: isCloudMode() || os.Getenv("AUTOSHIP_DISTRIBUTION_ENABLED") == "true", Repository: "alove77580/opsdeck", Mirrors: append([]string(nil), defaultDistributionMirrors...)}
	if value := os.Getenv("GITHUB_RELEASE_REPO"); value != "" {
		c.Repository = value
	}
	value := os.Getenv("AUTOSHIP_DISTRIBUTION_MIRRORS")
	if value == "" {
		value = os.Getenv("GITHUB_PROXY_MIRRORS")
	}
	if value != "" {
		c.Mirrors = strings.FieldsFunc(value, func(r rune) bool { return r == ',' || r == '\n' || r == '\r' })
		for i := range c.Mirrors {
			c.Mirrors[i] = strings.TrimSpace(c.Mirrors[i])
		}
	}
	state := &distributionState{config: c}
	if a.store != nil {
		if raw, err := os.ReadFile(filepath.Join(a.store.dir, "distribution-settings.json")); err == nil {
			_ = json.Unmarshal(raw, &state.config)
		}
		if raw, err := os.ReadFile(filepath.Join(a.store.dir, "distribution-cache.json")); err == nil && len(raw) <= 20<<20 {
			_ = json.Unmarshal(raw, &state.snapshot)
		}
	}
	if err := validateDistributionConfig(state.config); err != nil {
		state.config = c
		state.config.Enabled = false
		state.lastError = err.Error()
	}
	if state.snapshot.Repository != state.config.Repository {
		state.snapshot = distributionSnapshot{}
	}
	a.distribution = state
	return state
}
func distributionURLs(raw string, mirrors []string) []string {
	result := make([]string, 0, len(mirrors)+1)
	seen := map[string]bool{}
	for _, prefix := range mirrors {
		address := prefix + raw
		if address != raw && !seen[address] {
			result = append(result, address)
			seen[address] = true
		}
	}
	return append(result, raw)
}
func validDistributionAsset(repository string, asset distributionAsset) bool {
	prefix := "https://github.com/" + repository + "/releases/download/"
	u, err := url.Parse(asset.URL)
	return err == nil && strings.HasPrefix(asset.URL, prefix) && u.RawQuery == "" && u.Fragment == "" && u.User == nil && !strings.ContainsAny(asset.Name, "/\\\r\n") && asset.Name != "" && asset.Size > 0 && filepath.Base(u.Path) == asset.Name
}
func verifyDistributionEnvelope(raw []byte, key string, output any) error {
	var env struct {
		Payload   string `json:"payload"`
		Signature string `json:"signature"`
	}
	if json.Unmarshal(raw, &env) != nil {
		return errors.New("发布签名格式无效")
	}
	data, e1 := base64.StdEncoding.DecodeString(env.Payload)
	sig, e2 := base64.StdEncoding.DecodeString(env.Signature)
	block, _ := pem.Decode([]byte(key))
	if block == nil {
		return errors.New("发布公钥格式无效")
	}
	public, err := x509.ParsePKIXPublicKey(block.Bytes)
	if err != nil || e1 != nil || e2 != nil || len(data) > 4<<20 {
		return errors.New("发布签名载荷无效")
	}
	pub, ok := public.(ed25519.PublicKey)
	if !ok || !ed25519.Verify(pub, data, sig) {
		return errors.New("发布签名验证失败")
	}
	return json.Unmarshal(data, output)
}

// fetchDistributionJSON 不携带业务 Cookie 或 GitHub 凭据，限制响应大小并自动切换线路。
func fetchDistributionJSON(ctx context.Context, urls []string, limit int64) ([]byte, error) {
	var failure error
	for _, address := range urls {
		raw, err := func() ([]byte, error) {
			requestCtx, cancel := context.WithTimeout(ctx, 12*time.Second)
			defer cancel()
			req, err := http.NewRequestWithContext(requestCtx, "GET", address, nil)
			if err != nil {
				return nil, err
			}
			req.Header.Set("Accept", "application/json")
			req.Header.Set("User-Agent", "OpsDeck-Distribution")
			response, err := distributionHTTPClient.Do(req)
			if err != nil {
				return nil, err
			}
			defer response.Body.Close()
			if response.StatusCode != 200 {
				return nil, fmt.Errorf("发布源返回 HTTP %d", response.StatusCode)
			}
			raw, err := io.ReadAll(io.LimitReader(response.Body, limit+1))
			if err != nil || int64(len(raw)) > limit || !json.Valid(raw) {
				return nil, errors.New("发布目录过大或内容无效")
			}
			return raw, nil
		}()
		if err == nil {
			return raw, nil
		}
		failure = err
	}
	return nil, failure
}

// collectDistributionRelease 先验证全部元数据及附件，再一次性切换同一通道，避免半成品上线。
func collectDistributionRelease(ctx context.Context, c distributionConfig, release distributionRelease) (map[string]distributionEntry, error) {
	assets := map[string]distributionAsset{}
	for _, asset := range release.Assets {
		if validDistributionAsset(c.Repository, asset) {
			assets[asset.Name] = asset
		}
	}
	entries := map[string]distributionEntry{}
	channel, pointer, catalog, themeCatalog := "stable", "release.json", "catalog-v2.json", "themes-catalog.json"
	if release.Prerelease {
		channel, pointer, catalog, themeCatalog = "beta", "release-beta.json", "catalog-v2-beta.json", "themes-catalog-beta.json"
	}
	fetch := func(name, key string, target any) ([]byte, error) {
		asset, ok := assets[name]
		if !ok {
			return nil, fmt.Errorf("发布缺少附件 %s", name)
		}
		var failure error
		for _, address := range distributionURLs(asset.URL, c.Mirrors) {
			raw, err := fetchDistributionJSON(ctx, []string{address}, 4<<20)
			if err == nil {
				err = verifyDistributionEnvelope(raw, key, target)
			}
			if err == nil {
				return raw, nil
			}
			failure = err
		}
		return nil, failure
	}
	if strings.HasPrefix(release.Tag, "desktop-v") {
		for _, platform := range []string{"windows", "mac"} {
			var payload struct {
				SchemaVersion int    `json:"schemaVersion"`
				Platform      string `json:"platform"`
				Arch          string `json:"arch"`
				Channel       string `json:"channel"`
				Version       string `json:"version"`
				Files         []struct {
					URL    string `json:"url"`
					Size   int64  `json:"size"`
					SHA512 string `json:"sha512"`
				} `json:"files"`
				Downloads []struct {
					URL    string `json:"url"`
					Size   int64  `json:"size"`
					SHA512 string `json:"sha512"`
				} `json:"downloads"`
			}
			name := "desktop-" + platform + ".json"
			raw, err := fetch(name, distributionUpdateKey, &payload)
			if err != nil {
				return nil, err
			}
			arch := "x64"
			if platform == "mac" {
				arch = "universal"
			}
			if payload.SchemaVersion != 1 || payload.Channel != channel || payload.Platform != platform || payload.Arch != arch || !releaseVersionPattern.MatchString(payload.Version) || len(payload.Files) != 1 || release.Tag != "desktop-v"+payload.Version+map[bool]string{true: "-beta", false: ""}[release.Prerelease] {
				return nil, errors.New("桌面发布平台、标签或通道不匹配")
			}
			base := "/desktop-updates/" + platform + "/" + arch + "/"
			entries[base+pointer] = distributionEntry{Body: raw, URL: assets[name].URL, Size: int64(len(raw))}
			for _, file := range append(payload.Files, payload.Downloads...) {
				asset, ok := assets[file.URL]
				digest, err := base64.StdEncoding.DecodeString(file.SHA512)
				if !ok || asset.Size != file.Size || err != nil || len(digest) != 64 || !strings.Contains(file.URL, payload.Version) {
					return nil, errors.New("桌面发布附件不完整")
				}
				entries[base+"versions/"+payload.Version+"/"+file.URL] = distributionEntry{URL: asset.URL, Size: asset.Size}
			}
		}
	} else if strings.HasPrefix(release.Tag, "plugins-v") {
		var payload struct {
			SchemaVersion int    `json:"schemaVersion"`
			Channel       string `json:"channel"`
			Revision      int64  `json:"revision"`
			Plugins       []struct {
				Manifest struct {
					ID      string `json:"id"`
					Version string `json:"version"`
				} `json:"manifest"`
				URL     string `json:"url"`
				SHA256  string `json:"sha256"`
				Size    int64  `json:"size"`
				Revoked bool   `json:"revoked"`
			} `json:"plugins"`
		}
		raw, err := fetch(catalog, distributionPluginKey, &payload)
		if err != nil {
			return nil, err
		}
		if payload.SchemaVersion != 1 || payload.Channel != channel || payload.Revision <= 0 {
			return nil, errors.New("插件发布通道无效")
		}
		entries["/plugin-market/"+catalog] = distributionEntry{Body: raw, URL: assets[catalog].URL, Size: int64(len(raw))}
		for _, plugin := range payload.Plugins {
			if plugin.Revoked {
				continue
			}
			if !pluginMarketPathPattern.MatchString(plugin.URL) || plugin.URL != "plugins/"+plugin.Manifest.ID+"/versions/"+plugin.Manifest.Version+"/package.opsp" || !regexp.MustCompile(`^[a-f0-9]{64}$`).MatchString(plugin.SHA256) {
				return nil, errors.New("插件发布路径无效")
			}
			assetName := plugin.Manifest.ID + "-" + plugin.Manifest.Version
			asset, ok := assets[assetName+".opsp"]
			if !ok || asset.Size != plugin.Size {
				return nil, errors.New("插件发布包不完整")
			}
			entries["/plugin-market/"+plugin.URL] = distributionEntry{URL: asset.URL, Size: asset.Size}
			releaseName := assetName + ".release.json"
			var signed map[string]any
			signedRaw, err := fetch(releaseName, distributionPluginKey, &signed)
			if err != nil {
				return nil, err
			}
			if signed["url"] != plugin.URL || signed["sha256"] != plugin.SHA256 {
				return nil, errors.New("插件签名与目录不一致")
			}
			entries["/plugin-market/"+strings.TrimSuffix(plugin.URL, "package.opsp")+"release.json"] = distributionEntry{Body: signedRaw, URL: assets[releaseName].URL, Size: int64(len(signedRaw))}
		}
	} else if strings.HasPrefix(release.Tag, "themes-v") {
		var payload struct {
			SchemaVersion int    `json:"schemaVersion"`
			Kind          string `json:"kind"`
			Channel       string `json:"channel"`
			Revision      int64  `json:"revision"`
			Themes        []struct {
				Manifest struct {
					ID      string `json:"id"`
					Version string `json:"version"`
					Preview string `json:"preview"`
				} `json:"manifest"`
				URL          string `json:"url"`
				Asset        string `json:"asset"`
				PreviewAsset string `json:"previewAsset"`
				SHA256       string `json:"sha256"`
				Size         int64  `json:"size"`
				Revoked      bool   `json:"revoked"`
			} `json:"themes"`
		}
		raw, err := fetch(themeCatalog, distributionPluginKey, &payload)
		if err != nil {
			return nil, err
		}
		if payload.SchemaVersion != 1 || (payload.Kind != "" && payload.Kind != "theme-catalog") || payload.Channel != channel || payload.Revision <= 0 || len(payload.Themes) > 128 {
			return nil, errors.New("主题发布通道无效")
		}
		entries["/theme-market/"+themeCatalog] = distributionEntry{Body: raw, URL: assets[themeCatalog].URL, Size: int64(len(raw))}
		seenIDs := map[string]bool{}
		for _, theme := range payload.Themes {
			if theme.Manifest.ID == "" || seenIDs[theme.Manifest.ID] {
				return nil, errors.New("主题发布条目重复或无效")
			}
			seenIDs[theme.Manifest.ID] = true
			if theme.Revoked {
				continue
			}
			assetBase := theme.Manifest.ID + "-" + theme.Manifest.Version
			expectedURL := "themes/" + theme.Manifest.ID + "/versions/" + theme.Manifest.Version + "/package.ostp"
			expectedAsset := assetBase + ".ostp"
			if !themeMarketPathPattern.MatchString(theme.URL) || theme.URL != expectedURL || (theme.Asset != "" && theme.Asset != expectedAsset) || theme.Size < 22 || theme.Size > 16<<20 || !distributionSHA256Pattern.MatchString(theme.SHA256) {
				return nil, errors.New("主题发布路径或摘要无效")
			}
			asset, ok := assets[expectedAsset]
			if !ok || asset.Size != theme.Size {
				return nil, errors.New("主题发布包不完整")
			}
			entries["/theme-market/"+theme.URL] = distributionEntry{URL: asset.URL, Size: asset.Size}
			releaseName := assetBase + ".release.json"
			var signed map[string]any
			signedRaw, err := fetch(releaseName, distributionPluginKey, &signed)
			if err != nil {
				return nil, err
			}
			signedSize, _ := signed["size"].(float64)
			signedPreview, _ := signed["previewAsset"].(string)
			if signed["schemaVersion"] != float64(1) || signed["kind"] != "theme-release" || signed["url"] != theme.URL || signed["sha256"] != theme.SHA256 || int64(signedSize) != theme.Size || signed["revoked"] == true || (signed["asset"] != nil && signed["asset"] != expectedAsset) || signedPreview != theme.PreviewAsset {
				return nil, errors.New("主题签名与目录不一致")
			}
			entries["/theme-market/"+strings.TrimSuffix(theme.URL, "package.ostp")+"release.json"] = distributionEntry{Body: signedRaw, URL: assets[releaseName].URL, Size: int64(len(signedRaw))}
			if theme.PreviewAsset != "" {
				expectedPrefix := assetBase + "-preview."
				if theme.Manifest.Preview != "" {
					ext := strings.ToLower(path.Ext(theme.Manifest.Preview))
					if theme.PreviewAsset != assetBase+"-preview"+ext {
						return nil, errors.New("主题预览图名称与清单不符")
					}
				}
				previewRel := strings.TrimSuffix(theme.URL, "package.ostp") + theme.PreviewAsset
				if !strings.HasPrefix(theme.PreviewAsset, expectedPrefix) || !themeMarketPathPattern.MatchString(previewRel) {
					return nil, errors.New("主题预览图路径无效")
				}
				previewAsset, ok := assets[theme.PreviewAsset]
				if !ok || previewAsset.Size <= 0 || previewAsset.Size > 1<<20 {
					return nil, errors.New("主题预览图附件无效")
				}
				// 预览图仅缓存跳转 URL 与大小，避免二进制图片混入 JSON 缓存体。
				entries["/theme-market/"+previewRel] = distributionEntry{URL: previewAsset.URL, Size: previewAsset.Size}
			}
		}
	}
	return entries, nil
}

func (a *App) refreshDistribution(ctx context.Context) error {
	s := a.distributionState()
	s.refreshMu.Lock()
	defer s.refreshMu.Unlock()
	s.mu.Lock()
	c := s.config
	s.lastAttempt = time.Now()
	s.mu.Unlock()
	if !c.Enabled {
		return nil
	}
	entries := map[string]distributionEntry{}
	failure := func(err error) error { s.mu.Lock(); s.lastError = err.Error(); s.mu.Unlock(); return err }
	var releases []distributionRelease
	// 分页读取，插件频繁发版也不会挤掉桌面端目录；设置页数上限防止失控拉取。
	for page := 1; page <= 10; page++ {
		address := fmt.Sprintf("https://api.github.com/repos/%s/releases?per_page=100&page=%d", c.Repository, page)
		raw, err := fetchDistributionJSON(ctx, distributionURLs(address, c.Mirrors), 8<<20)
		if err != nil {
			return failure(err)
		}
		var batch []distributionRelease
		if err = json.Unmarshal(raw, &batch); err != nil {
			return failure(err)
		}
		releases = append(releases, batch...)
		if len(batch) < 100 {
			break
		}
	}
	sort.SliceStable(releases, func(i, j int) bool { return releases[i].PublishedAt > releases[j].PublishedAt })
	selected := map[string]bool{}
	fnosSelected := false
	for _, release := range releases {
		if release.Draft {
			continue
		}
		// 从最新稳定版服务端 Release 提取可选的飞牛 fnOS 原生 .fpk 安装包，不影响旧版无 fpk 的发布。
		if strings.HasPrefix(release.Tag, "server-v") && !release.Prerelease && !fnosSelected {
			version := strings.TrimPrefix(release.Tag, "server-v")
			if releaseVersionPattern.MatchString(version) {
				foundAny := false
				for _, arch := range []string{"x86", "arm"} {
					name := "OpsDeck-fnos-" + version + "-" + arch + ".fpk"
					for _, asset := range release.Assets {
						if asset.Name == name && validDistributionAsset(c.Repository, asset) && asset.Size > 0 {
							meta, _ := json.Marshal(map[string]string{"version": version, "arch": arch, "name": name})
							entries["/fnos-downloads/"+arch] = distributionEntry{Body: meta, URL: asset.URL, Size: asset.Size}
							foundAny = true
							break
						}
					}
				}
				if foundAny {
					fnosSelected = true
				}
			}
			continue
		}
		kind := ""
		if strings.HasPrefix(release.Tag, "desktop-v") {
			kind = "desktop"
		}
		if strings.HasPrefix(release.Tag, "plugins-v") {
			kind = "plugins"
		}
		if strings.HasPrefix(release.Tag, "themes-v") {
			kind = "themes"
		}
		if kind == "" {
			continue
		}
		key := fmt.Sprintf("%s-%t", kind, release.Prerelease)
		if selected[key] {
			continue
		}
		group, err := collectDistributionRelease(ctx, c, release)
		if err != nil {
			return failure(err)
		}
		for name, entry := range group {
			entries[name] = entry
		}
		selected[key] = true
	}
	snapshot := distributionSnapshot{Repository: c.Repository, UpdatedAt: time.Now().UTC(), Entries: entries}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.config.Repository != c.Repository || !s.config.Enabled {
		return errors.New("发布源已切换，取消旧目录同步")
	}
	if len(entries) == 0 && len(s.snapshot.Entries) > 0 {
		s.lastError = "发布源未返回可用版本，保留最后成功目录"
		return errors.New(s.lastError)
	}
	// 保留已下发旧清单引用的不可变附件，更新期间仍能完成正在进行的下载。
	for name, entry := range s.snapshot.Entries {
		if _, exists := entries[name]; !exists && strings.Contains(name, "/versions/") && len(entries) < 4096 {
			entries[name] = entry
		}
	}
	if a.store != nil {
		if err := writeDistributionJSON(filepath.Join(a.store.dir, "distribution-cache.json"), snapshot); err != nil {
			return err
		}
	}
	s.snapshot = snapshot
	s.lastError = ""
	return nil
}

func writeDistributionJSON(filename string, value any) error {
	raw, err := json.MarshalIndent(value, "", "  ")
	if err != nil {
		return err
	}
	temp, err := os.CreateTemp(filepath.Dir(filename), ".distribution-*.tmp")
	if err != nil {
		return err
	}
	name := temp.Name()
	defer os.Remove(name)
	if _, err = temp.Write(raw); err != nil {
		temp.Close()
		return err
	}
	if err = temp.Sync(); err != nil {
		temp.Close()
		return err
	}
	if err = temp.Close(); err != nil {
		return err
	}
	return os.Rename(name, filename)
}

func (a *App) RunDistributionScheduler(ctx context.Context) {
	ticker := time.NewTicker(5 * time.Minute)
	defer ticker.Stop()
	for {
		if ctx.Err() != nil {
			return
		}
		_ = a.refreshDistribution(ctx)
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}
func (a *App) distributionEntry(path string) (distributionEntry, []string, bool) {
	s := a.distributionState()
	s.mu.Lock()
	defer s.mu.Unlock()
	if !s.config.Enabled {
		return distributionEntry{}, nil, false
	}
	entry, ok := s.snapshot.Entries[path]
	if !ok {
		return distributionEntry{}, nil, false
	}
	return entry, distributionURLs(entry.URL, s.config.Mirrors), true
}
func (a *App) serveDistribution(w http.ResponseWriter, r *http.Request) bool {
	entry, urls, ok := a.distributionEntry(r.URL.Path)
	if !ok {
		return false
	}
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	if len(entry.Body) > 0 {
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		_, _ = w.Write(entry.Body)
	} else {
		http.Redirect(w, r, urls[0], http.StatusFound)
	}
	return true
}

func (a *App) distributionResolveHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	_, urls, ok := a.distributionEntry(r.URL.Query().Get("path"))
	if !ok {
		http.NotFound(w, r)
		return
	}
	writeJSON(w, 200, map[string]any{"downloadUrls": urls})
}
func (a *App) adminDistributionHTTP(w http.ResponseWriter, r *http.Request) {
	if _, ok := a.requireCommercialAdmin(w, r); !ok {
		return
	}
	s := a.distributionState()
	if r.Method == "POST" {
		var c distributionConfig
		if !decode(w, r, &c) {
			return
		}
		if c.Mirrors == nil {
			c.Mirrors = []string{}
		}
		if err := validateDistributionConfig(c); err != nil {
			fail(w, 400, err.Error())
			return
		}
		s.mu.Lock()
		if err := writeDistributionJSON(filepath.Join(a.store.dir, "distribution-settings.json"), c); err != nil {
			s.mu.Unlock()
			fail(w, 500, "保存发布源失败")
			return
		}
		if c.Repository != s.config.Repository {
			s.snapshot = distributionSnapshot{}
		}
		s.config = c
		s.mu.Unlock()
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	writeJSON(w, 200, map[string]any{"config": s.config, "updatedAt": s.snapshot.UpdatedAt, "lastError": s.lastError, "entries": len(s.snapshot.Entries)})
}
func (a *App) adminDistributionRefreshHTTP(w http.ResponseWriter, r *http.Request) {
	if _, ok := a.requireCommercialAdmin(w, r); !ok {
		return
	}
	if err := a.refreshDistribution(r.Context()); err != nil {
		fail(w, 503, "同步失败，保留上次可用目录："+err.Error())
		return
	}
	writeJSON(w, 200, map[string]bool{"ok": true})
}
