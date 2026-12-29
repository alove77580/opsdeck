// 作者：Lethe；创建日期：2026-12-21。
// 官网免登录更新日志接口：直接读取 GitHub Releases，统一归档桌面端、服务端、飞牛 fpk 与中继节点发版记录。
package app

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"
)

const publicChangelogCacheTTL = 10 * time.Minute

type publicChangelogItem struct {
	Category    string `json:"category"`    // feature / fix / performance / upgrade / breaking
	Title       string `json:"title"`       // 条目标题
	Description string `json:"description"` // 条目详细说明
}

type publicChangelogRelease struct {
	ID         string                `json:"id"`                   // 稳定唯一标识
	Platform   string                `json:"platform"`             // desktop / server / fnos / relay
	Tag        string                `json:"tag"`                  // GitHub Release 原始标签
	Version    string                `json:"version"`              // 展示版本号
	Date       string                `json:"date"`                 // 发布日期 YYYY-MM-DD
	Title      string                `json:"title,omitempty"`      // Release 标题
	Summary    []string              `json:"summary"`              // 摘要段落
	Items      []publicChangelogItem `json:"items"`                // 结构化变更条目
	ReleaseURL string                `json:"releaseUrl"`           // GitHub Release 链接
	Assets     []string              `json:"assets,omitempty"`     // 附件名称列表（用于展示可用包）
	Prerelease bool                  `json:"prerelease,omitempty"` // 是否为抢先版
}

type githubPublicRelease struct {
	Tag         string              `json:"tag_name"`
	Name        string              `json:"name"`
	Body        string              `json:"body"`
	Draft       bool                `json:"draft"`
	Prerelease  bool                `json:"prerelease"`
	PublishedAt string              `json:"published_at"`
	HTMLURL     string              `json:"html_url"`
	Assets      []distributionAsset `json:"assets"`
}

type publicChangelogCache struct {
	mu          sync.Mutex
	repository  string
	releases    []publicChangelogRelease
	updatedAt   time.Time
	lastAttempt time.Time
	lastError   string
}

var globalPublicChangelogCache = &publicChangelogCache{}

var (
	changelogHeadingPattern = regexp.MustCompile(`^#{1,4}\s+(.+?)\s*$`)
	changelogVersionLine    = regexp.MustCompile(`^v?\d+\.\d+\.\d+`)
	changelogBulletBold     = regexp.MustCompile(`^[-*]\s+\*\*([^*]+)\*\*\s*[:：\-]?\s*(.*)$`)
	changelogBulletPlain    = regexp.MustCompile(`^[-*]\s+(.+)$`)
	changelogMarkdownEscape = regexp.MustCompile(`\\([\\` + "`" + `*{}\[\]()<>#+!|_])`)
)

const desktopPlatformFooterLine = "Rust 桌面客户端，包含 Windows x64 和 macOS Intel / Apple 芯片通用包。Mac 使用手动安装。"

func unescapeChangelogMarkdown(text string) string {
	return changelogMarkdownEscape.ReplaceAllString(text, "$1")
}

func (a *App) publicChangelogRepoAndMirrors() (string, []string) {
	s := a.distributionState()
	s.mu.Lock()
	defer s.mu.Unlock()
	repo := strings.TrimSpace(s.config.Repository)
	if repo == "" || !distributionRepositoryPattern.MatchString(repo) {
		repo = "alove77580/opsdeck"
	}
	mirrors := append([]string(nil), s.config.Mirrors...)
	if len(mirrors) == 0 {
		mirrors = append([]string(nil), defaultDistributionMirrors...)
	}
	return repo, mirrors
}

func mapChangelogCategory(raw string) string {
	lower := strings.ToLower(strings.TrimSpace(raw))
	switch {
	case strings.Contains(lower, "破坏") || strings.Contains(lower, "breaking") || strings.Contains(lower, "不兼容"):
		return "breaking"
	case strings.Contains(lower, "修复") || strings.Contains(lower, "fix") || strings.Contains(lower, "bug"):
		return "fix"
	case strings.Contains(lower, "性能") || strings.Contains(lower, "perf") || strings.Contains(lower, "优化"):
		return "performance"
	case strings.Contains(lower, "升级") || strings.Contains(lower, "upgrade") || strings.Contains(lower, "迁移") || strings.Contains(lower, "notice") || strings.Contains(lower, "提示"):
		return "upgrade"
	default:
		return "feature"
	}
}

func mapChangelogSectionHeading(heading string) (section string, category string) {
	lower := strings.ToLower(strings.TrimSpace(heading))
	if strings.Contains(lower, "飞牛") || strings.Contains(lower, "fnos") {
		return "fnos", "feature"
	}
	return "server", mapChangelogCategory(heading)
}

func parseScopedReleaseBody(body string) (summary []string, serverItems []publicChangelogItem, fnosItems []publicChangelogItem) {
	currentSection := "server"
	currentCategory := "upgrade"
	for _, rawLine := range strings.Split(strings.ReplaceAll(body, "\r\n", "\n"), "\n") {
		line := strings.TrimSpace(rawLine)
		if line == "" {
			continue
		}
		if m := changelogHeadingPattern.FindStringSubmatch(line); m != nil {
			heading := strings.TrimSpace(m[1])
			// 跳过与左侧版本栏重复的 "## v0.2.38 · 2026-12-21" 标题行。
			if changelogVersionLine.MatchString(heading) {
				continue
			}
			currentSection, currentCategory = mapChangelogSectionHeading(heading)
			continue
		}
		var item *publicChangelogItem
		if m := changelogBulletBold.FindStringSubmatch(line); m != nil {
			title := unescapeChangelogMarkdown(strings.TrimSpace(m[1]))
			desc := unescapeChangelogMarkdown(strings.TrimSpace(m[2]))
			cat := currentCategory
			if currentSection == "fnos" {
				if parts := strings.SplitN(title, "·", 2); len(parts) == 2 {
					cat = mapChangelogCategory(parts[0])
					title = strings.TrimSpace(parts[1])
				}
			}
			item = &publicChangelogItem{Category: cat, Title: title, Description: desc}
		} else if m := changelogBulletPlain.FindStringSubmatch(line); m != nil {
			text := unescapeChangelogMarkdown(strings.TrimSpace(m[1]))
			if text != "" {
				item = &publicChangelogItem{Category: currentCategory, Title: text, Description: ""}
			}
		}
		if item != nil {
			if currentSection == "fnos" {
				fnosItems = append(fnosItems, *item)
			} else {
				serverItems = append(serverItems, *item)
			}
			continue
		}
		// 跳过桌面端固定包说明页脚，避免被误提取为卡片顶部摘要。
		if line == desktopPlatformFooterLine {
			continue
		}
		summary = append(summary, unescapeChangelogMarkdown(line))
	}
	return summary, serverItems, fnosItems
}

// parseReleaseBodyMarkdown 将 GitHub Release 的 Markdown 正文拆解为摘要段落和结构化变更条目。
func parseReleaseBodyMarkdown(body string) ([]string, []publicChangelogItem) {
	summary, serverItems, fnosItems := parseScopedReleaseBody(body)
	return summary, append(serverItems, fnosItems...)
}

func normalizePublicReleases(repo string, raw []githubPublicRelease) []publicChangelogRelease {
	var out []publicChangelogRelease
	repoURL := "https://github.com/" + repo
	for _, rel := range raw {
		if rel.Draft {
			continue
		}
		tag := strings.TrimSpace(rel.Tag)
		if tag == "" {
			continue
		}
		date := ""
		if len(rel.PublishedAt) >= 10 {
			date = rel.PublishedAt[:10]
		}
		releaseURL := strings.TrimSpace(rel.HTMLURL)
		if releaseURL == "" || !strings.HasPrefix(releaseURL, repoURL+"/") {
			releaseURL = repoURL + "/releases/tag/" + tag
		}
		var allAssets []string
		var fpkAssets []string
		for _, asset := range rel.Assets {
			name := strings.TrimSpace(asset.Name)
			if name == "" {
				continue
			}
			allAssets = append(allAssets, name)
			if strings.HasSuffix(strings.ToLower(name), ".fpk") {
				fpkAssets = append(fpkAssets, name)
			}
		}
		summary, items := parseReleaseBodyMarkdown(rel.Body)

		switch {
		case strings.HasPrefix(tag, "desktop-v"):
			version := strings.TrimPrefix(tag, "desktop-v")
			out = append(out, publicChangelogRelease{
				ID:         "desktop-" + version,
				Platform:   "desktop",
				Tag:        tag,
				Version:    version,
				Date:       date,
				Title:      rel.Name,
				Summary:    summary,
				Items:      items,
				ReleaseURL: releaseURL,
				Assets:     allAssets,
				Prerelease: rel.Prerelease,
			})
		case strings.HasPrefix(tag, "server-v"):
			version := strings.TrimPrefix(tag, "server-v")
			scopedSummary, serverItems, parsedFnosItems := parseScopedReleaseBody(rel.Body)
			out = append(out, publicChangelogRelease{
				ID:         "server-" + version,
				Platform:   "server",
				Tag:        tag,
				Version:    version,
				Date:       date,
				Title:      rel.Name,
				Summary:    scopedSummary,
				Items:      serverItems,
				ReleaseURL: releaseURL,
				Assets:     allAssets,
				Prerelease: rel.Prerelease,
			})
			// 当服务端发布同时附带飞牛原生 .fpk 安装包时，优先使用正文中的「飞牛 fnOS」真实分段；旧版无分段时再回退附件说明。
			if len(fpkAssets) > 0 || len(parsedFnosItems) > 0 {
				fnosItems := parsedFnosItems
				if len(fnosItems) == 0 {
					fnosItems = []publicChangelogItem{
						{
							Category:    "feature",
							Title:       fmt.Sprintf("提供飞牛 fnOS 原生 .fpk 安装包（%s）", strings.Join(fpkAssets, "、")),
							Description: fmt.Sprintf("随服务端 v%s 同步发布，可在飞牛应用中心手动上传安装。", version),
						},
					}
				}
				var fnosSummary []string
				if len(parsedFnosItems) == 0 {
					fnosSummary = scopedSummary
				}
				out = append(out, publicChangelogRelease{
					ID:         "fnos-" + version,
					Platform:   "fnos",
					Tag:        tag,
					Version:    version,
					Date:       date,
					Title:      "飞牛 fnOS " + version,
					Summary:    fnosSummary,
					Items:      fnosItems,
					ReleaseURL: releaseURL,
					Assets:     fpkAssets,
					Prerelease: rel.Prerelease,
				})
			}
		case strings.HasPrefix(tag, "fnos-v"):
			version := strings.TrimPrefix(tag, "fnos-v")
			out = append(out, publicChangelogRelease{
				ID:         "fnos-" + version,
				Platform:   "fnos",
				Tag:        tag,
				Version:    version,
				Date:       date,
				Title:      rel.Name,
				Summary:    summary,
				Items:      items,
				ReleaseURL: releaseURL,
				Assets:     allAssets,
				Prerelease: rel.Prerelease,
			})
		case tag == "relay-latest" || strings.HasPrefix(tag, "relay-"):
			version := strings.TrimPrefix(strings.TrimPrefix(tag, "relay-"), "v")
			if version == "" {
				version = tag
			}
			relayItems := items
			if len(relayItems) == 0 && len(allAssets) > 0 {
				relayItems = []publicChangelogItem{
					{
						Category:    "feature",
						Title:       "中继节点预编译二进制",
						Description: strings.Join(allAssets, "、"),
					},
				}
			}
			out = append(out, publicChangelogRelease{
				ID:         "relay-" + tag,
				Platform:   "relay",
				Tag:        tag,
				Version:    version,
				Date:       date,
				Title:      rel.Name,
				Summary:    summary,
				Items:      relayItems,
				ReleaseURL: releaseURL,
				Assets:     allAssets,
				Prerelease: rel.Prerelease,
			})
		}
	}

	sort.SliceStable(out, func(i, j int) bool {
		if out[i].Date != out[j].Date {
			return out[i].Date > out[j].Date
		}
		if out[i].Platform != out[j].Platform {
			return out[i].Platform < out[j].Platform
		}
		return out[i].Version > out[j].Version
	})
	return out
}

func (a *App) loadPublicChangelog(ctx context.Context) ([]publicChangelogRelease, time.Time, string) {
	repo, mirrors := a.publicChangelogRepoAndMirrors()
	now := time.Now().UTC()
	if a.now != nil {
		now = a.now().UTC()
	}

	globalPublicChangelogCache.mu.Lock()
	if globalPublicChangelogCache.repository == repo && len(globalPublicChangelogCache.releases) > 0 && now.Sub(globalPublicChangelogCache.updatedAt) < publicChangelogCacheTTL {
		cached := append([]publicChangelogRelease(nil), globalPublicChangelogCache.releases...)
		updated := globalPublicChangelogCache.updatedAt
		globalPublicChangelogCache.mu.Unlock()
		return cached, updated, ""
	}
	if globalPublicChangelogCache.repository == repo && !globalPublicChangelogCache.lastAttempt.IsZero() && now.Sub(globalPublicChangelogCache.lastAttempt) < 30*time.Second && len(globalPublicChangelogCache.releases) > 0 {
		cached := append([]publicChangelogRelease(nil), globalPublicChangelogCache.releases...)
		updated := globalPublicChangelogCache.updatedAt
		lastErr := globalPublicChangelogCache.lastError
		globalPublicChangelogCache.mu.Unlock()
		return cached, updated, lastErr
	}
	globalPublicChangelogCache.lastAttempt = now
	globalPublicChangelogCache.mu.Unlock()

	address := fmt.Sprintf("https://api.github.com/repos/%s/releases?per_page=100", repo)
	raw, err := fetchDistributionJSON(ctx, distributionURLs(address, mirrors), 8<<20)
	if err != nil {
		globalPublicChangelogCache.mu.Lock()
		defer globalPublicChangelogCache.mu.Unlock()
		globalPublicChangelogCache.lastError = err.Error()
		if globalPublicChangelogCache.repository == repo && len(globalPublicChangelogCache.releases) > 0 {
			return append([]publicChangelogRelease(nil), globalPublicChangelogCache.releases...), globalPublicChangelogCache.updatedAt, err.Error()
		}
		return []publicChangelogRelease{}, time.Time{}, err.Error()
	}

	var ghReleases []githubPublicRelease
	if err := json.Unmarshal(raw, &ghReleases); err != nil {
		globalPublicChangelogCache.mu.Lock()
		defer globalPublicChangelogCache.mu.Unlock()
		globalPublicChangelogCache.lastError = err.Error()
		if globalPublicChangelogCache.repository == repo && len(globalPublicChangelogCache.releases) > 0 {
			return append([]publicChangelogRelease(nil), globalPublicChangelogCache.releases...), globalPublicChangelogCache.updatedAt, err.Error()
		}
		return []publicChangelogRelease{}, time.Time{}, err.Error()
	}

	normalized := normalizePublicReleases(repo, ghReleases)
	globalPublicChangelogCache.mu.Lock()
	globalPublicChangelogCache.repository = repo
	globalPublicChangelogCache.releases = normalized
	globalPublicChangelogCache.updatedAt = now
	globalPublicChangelogCache.lastError = ""
	globalPublicChangelogCache.mu.Unlock()
	return normalized, now, ""
}

func (a *App) publicChangelogHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	releases, updatedAt, errMsg := a.loadPublicChangelog(r.Context())
	resp := map[string]any{
		"releases": releases,
	}
	if !updatedAt.IsZero() {
		resp["updatedAt"] = updatedAt.Format(time.RFC3339)
	}
	if errMsg != "" {
		resp["warning"] = "暂无法从 GitHub 同步最新发版记录，已保留可用内容"
	}
	writeJSON(w, http.StatusOK, resp)
}
