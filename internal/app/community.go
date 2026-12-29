// 作者：Lethe；创建日期：2026-12-21。
// 社区讨论与目标 Star 解锁微信群配置：支持后管设置目标 Star 与群二维码，未达标前不向前端下发群图片。
package app

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

const (
	defaultCommunityTargetStars = 100
	maxCommunityTargetStars     = 1000000
	maxCommunityImageLength     = 2 * 1024 * 1024
	communityGithubCacheTTL     = 20 * time.Minute
)

type communityConfig struct {
	TargetStars      int       `json:"targetStars"`
	WechatGroupImage string    `json:"wechatGroupImage"`
	WechatGroupHint  string    `json:"wechatGroupHint"`
	UpdatedAt        time.Time `json:"updatedAt,omitempty"`
}

var communityStarsCache struct {
	mu      sync.Mutex
	repo    string
	repoURL string
	stars   int
	fetched time.Time
}

func (a *App) communityConfigPath() string {
	if a.store == nil || a.store.dir == "" {
		return ""
	}
	return filepath.Join(a.store.dir, "community.json")
}

func (a *App) loadCommunityConfig() communityConfig {
	cfg := communityConfig{TargetStars: defaultCommunityTargetStars}
	path := a.communityConfigPath()
	if path == "" {
		return cfg
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		return cfg
	}
	var saved communityConfig
	if json.Unmarshal(raw, &saved) != nil {
		return cfg
	}
	if saved.TargetStars > 0 && saved.TargetStars <= maxCommunityTargetStars {
		cfg.TargetStars = saved.TargetStars
	}
	if validCommunityImage(saved.WechatGroupImage) {
		cfg.WechatGroupImage = strings.TrimSpace(saved.WechatGroupImage)
	}
	cfg.WechatGroupHint = strings.TrimSpace(saved.WechatGroupHint)
	cfg.UpdatedAt = saved.UpdatedAt
	return cfg
}

func (a *App) saveCommunityConfig(cfg communityConfig) error {
	path := a.communityConfigPath()
	if path == "" {
		return errors.New("存储目录未初始化")
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	raw, err := json.MarshalIndent(cfg, "", "  ")
	if err != nil {
		return err
	}
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, append(raw, '\n'), 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}

// validCommunityImage 仅允许空值、HTTPS 图片地址或常见位图 Data URL，拒绝 SVG 和不安全协议。
func validCommunityImage(value string) bool {
	trimmed := strings.TrimSpace(value)
	if trimmed == "" {
		return true
	}
	if len(trimmed) > maxCommunityImageLength {
		return false
	}
	lower := strings.ToLower(trimmed)
	if strings.HasPrefix(lower, "data:image/png;base64,") ||
		strings.HasPrefix(lower, "data:image/jpeg;base64,") ||
		strings.HasPrefix(lower, "data:image/jpg;base64,") ||
		strings.HasPrefix(lower, "data:image/webp;base64,") ||
		strings.HasPrefix(lower, "data:image/gif;base64,") {
		return true
	}
	u, err := url.Parse(trimmed)
	return err == nil && u.Scheme == "https" && u.Host != "" && u.User == nil
}

func (a *App) currentGithubStars(ctx context.Context) (string, string, int) {
	repo := strings.TrimSpace(a.distributionState().config.Repository)
	if repo == "" || !distributionRepositoryPattern.MatchString(repo) {
		repo = "alove77580/opsdeck"
	}
	repoURL := "https://github.com/" + repo
	now := time.Now()
	if a.now != nil {
		now = a.now()
	}
	communityStarsCache.mu.Lock()
	if communityStarsCache.repo == repo && !communityStarsCache.fetched.IsZero() && now.Sub(communityStarsCache.fetched) < communityGithubCacheTTL {
		stars := communityStarsCache.stars
		cachedURL := communityStarsCache.repoURL
		communityStarsCache.mu.Unlock()
		if cachedURL != "" {
			repoURL = cachedURL
		}
		return repo, repoURL, stars
	}
	fallbackStars := communityStarsCache.stars
	fallbackRepo := communityStarsCache.repo
	fallbackURL := communityStarsCache.repoURL
	communityStarsCache.mu.Unlock()

	apiURL := "https://api.github.com/repos/" + repo
	client := &http.Client{Timeout: 6 * time.Second}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, apiURL, nil)
	if err == nil {
		req.Header.Set("Accept", "application/vnd.github+json")
		req.Header.Set("User-Agent", "OpsDeck-Web/1.0")
		if tok := strings.TrimSpace(os.Getenv("GITHUB_TOKEN")); tok != "" {
			req.Header.Set("Authorization", "Bearer "+tok)
		}
		resp, doErr := client.Do(req)
		if doErr == nil {
			defer resp.Body.Close()
			if resp.StatusCode == http.StatusOK {
				var gh struct {
					StargazersCount int    `json:"stargazers_count"`
					HTMLURL         string `json:"html_url"`
				}
				if body, rErr := io.ReadAll(io.LimitReader(resp.Body, 256*1024)); rErr == nil && json.Unmarshal(body, &gh) == nil {
					if gh.HTMLURL != "" {
						repoURL = gh.HTMLURL
					}
					communityStarsCache.mu.Lock()
					communityStarsCache.repo = repo
					communityStarsCache.repoURL = repoURL
					communityStarsCache.stars = gh.StargazersCount
					communityStarsCache.fetched = now
					communityStarsCache.mu.Unlock()
					return repo, repoURL, gh.StargazersCount
				}
			}
		}
	}
	if fallbackRepo == repo && fallbackStars >= 0 {
		if fallbackURL != "" {
			repoURL = fallbackURL
		}
		return repo, repoURL, fallbackStars
	}
	return repo, repoURL, -1
}

// publicCommunityHTTP 公开返回目标 Star 进度；仅在达到目标且后台已配置时才下发微信群图片。
func (a *App) publicCommunityHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	cfg := a.loadCommunityConfig()
	repo, repoURL, stars := a.currentGithubStars(r.Context())
	unlocked := stars >= 0 && stars >= cfg.TargetStars
	hasImage := cfg.WechatGroupImage != ""
	payload := map[string]any{
		"repository":    repo,
		"repoUrl":       repoURL,
		"targetStars":   cfg.TargetStars,
		"currentStars":  stars,
		"unlocked":      unlocked,
		"hasGroupImage": hasImage,
	}
	if unlocked && hasImage {
		payload["wechatGroupImage"] = cfg.WechatGroupImage
		payload["wechatGroupHint"] = cfg.WechatGroupHint
	}
	writeJSON(w, http.StatusOK, payload)
}

func (a *App) adminCommunityGetHTTP(w http.ResponseWriter, r *http.Request) {
	if _, ok := a.requireCommercialAdmin(w, r); !ok {
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	cfg := a.loadCommunityConfig()
	repo, repoURL, stars := a.currentGithubStars(r.Context())
	writeJSON(w, http.StatusOK, map[string]any{
		"config":       cfg,
		"repository":   repo,
		"repoUrl":      repoURL,
		"currentStars": stars,
		"unlocked":     stars >= 0 && stars >= cfg.TargetStars,
	})
}

func (a *App) adminCommunitySaveHTTP(w http.ResponseWriter, r *http.Request) {
	if _, ok := a.requireCommercialAdmin(w, r); !ok {
		return
	}
	var body struct {
		TargetStars      int    `json:"targetStars"`
		WechatGroupImage string `json:"wechatGroupImage"`
		WechatGroupHint  string `json:"wechatGroupHint"`
	}
	r.Body = http.MaxBytesReader(w, r.Body, maxCommunityImageLength+64*1024)
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "请求参数无效或图片过大"})
		return
	}
	if body.TargetStars < 1 || body.TargetStars > maxCommunityTargetStars {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "目标 Star 数量必须在 1 到 1000000 之间"})
		return
	}
	image := strings.TrimSpace(body.WechatGroupImage)
	if !validCommunityImage(image) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "微信群图片仅支持 HTTPS 链接或 PNG/JPG/WebP/GIF 图片"})
		return
	}
	hint := strings.TrimSpace(body.WechatGroupHint)
	if len([]rune(hint)) > 200 {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "群提示说明不能超过 200 字"})
		return
	}
	updatedAt := time.Now().UTC()
	if a.now != nil {
		updatedAt = a.now().UTC()
	}
	cfg := communityConfig{
		TargetStars:      body.TargetStars,
		WechatGroupImage: image,
		WechatGroupHint:  hint,
		UpdatedAt:        updatedAt,
	}
	if err := a.saveCommunityConfig(cfg); err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "保存社区设置失败：" + err.Error()})
		return
	}
	repo, repoURL, stars := a.currentGithubStars(r.Context())
	writeJSON(w, http.StatusOK, map[string]any{
		"config":       cfg,
		"repository":   repo,
		"repoUrl":      repoURL,
		"currentStars": stars,
		"unlocked":     stars >= 0 && stars >= cfg.TargetStars,
	})
}
