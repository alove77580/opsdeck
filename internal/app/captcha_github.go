// 作者：Lethe；创建日期：2026-12-18。
// 登录/注册人机验证码（内置 SVG 图形验证码 + Cloudflare Turnstile）与 GitHub 仓库星标自动同步。
package app

import (
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math/big"
	"net/http"
	"net/url"
	"os"
	"strings"
	"sync"
	"testing"
	"time"
)

const (
	captchaTTL           = 5 * time.Minute
	captchaMaxItems      = 5000
	githubCacheTTL       = 20 * time.Minute
	captchaSecretPurpose = "autoship-captcha-secret-v1"
)

// captchaCharset 排除易混淆字符（0/O/1/I/l），提升人眼辨识率。
const captchaCharset = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ"

type captchaEntry struct {
	Answer    string
	ExpiresAt time.Time
}

type githubRepoMeta struct {
	Repository  string    `json:"repository"`
	URL         string    `json:"url"`
	Stars       int       `json:"stars"`
	Forks       int       `json:"forks"`
	License     string    `json:"license,omitempty"`
	Description string    `json:"description,omitempty"`
	UpdatedAt   time.Time `json:"updatedAt,omitempty"`
}

type publicMetaState struct {
	mu            sync.Mutex
	captchas      map[string]captchaEntry
	githubMu      sync.Mutex
	githubCache   githubRepoMeta
	githubFetched time.Time
}

func newPublicMetaState() *publicMetaState {
	return &publicMetaState{
		captchas: map[string]captchaEntry{},
	}
}

func (a *App) publicMeta() *publicMetaState {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.publicMetaState == nil {
		a.publicMetaState = newPublicMetaState()
	}
	return a.publicMetaState
}

// resolveCaptchaProvider 返回当前启用的验证码类型（builtin / turnstile / off）以及 Turnstile 站点公钥与密钥。
// 优先采用管理后台持久化配置，未配置时回退环境变量。
func (a *App) resolveCaptchaProvider() (provider string, siteKey string, secretKey string) {
	if a != nil && a.store != nil {
		a.store.mu.RLock()
		cfg := a.store.state.CaptchaConfig
		a.store.mu.RUnlock()
		if cfg != nil && strings.TrimSpace(cfg.Provider) != "" {
			p := strings.ToLower(strings.TrimSpace(cfg.Provider))
			switch p {
			case "off", "none", "disabled":
				return "off", "", ""
			case "builtin":
				return "builtin", "", ""
			case "turnstile":
				sk := strings.TrimSpace(cfg.TurnstileSiteKey)
				sec := ""
				if cfg.TurnstileSecret != "" {
					if plain, err := a.store.decryptString(captchaSecretPurpose, cfg.TurnstileSecret); err == nil {
						sec = strings.TrimSpace(plain)
					}
				}
				if sk != "" && sec != "" {
					return "turnstile", sk, sec
				}
				// 密钥不完整时安全降级为内置图形验证码
				return "builtin", "", ""
			}
		}
	}

	raw := strings.ToLower(strings.TrimSpace(os.Getenv("AUTOSHIP_CAPTCHA_PROVIDER")))
	siteKey = strings.TrimSpace(os.Getenv("AUTOSHIP_TURNSTILE_SITE_KEY"))
	secretKey = strings.TrimSpace(os.Getenv("AUTOSHIP_TURNSTILE_SECRET_KEY"))

	// 单元测试默认不拦截未传验证码的旧用例，除非显式指定 AUTOSHIP_CAPTCHA_PROVIDER。
	if raw == "" && testing.Testing() {
		return "off", "", ""
	}
	switch raw {
	case "off", "none", "disabled":
		return "off", "", ""
	case "turnstile":
		if siteKey != "" && secretKey != "" {
			return "turnstile", siteKey, secretKey
		}
		return "builtin", "", ""
	default:
		if raw == "" && siteKey != "" && secretKey != "" {
			return "turnstile", siteKey, secretKey
		}
		return "builtin", "", ""
	}
}

// adminCommercialGetCaptchaHTTP 读取商业化管理后台的人机验证配置（脱敏返回）。
func (a *App) adminCommercialGetCaptchaHTTP(w http.ResponseWriter, r *http.Request) {
	if _, ok := a.requireCommercialAdmin(w, r); !ok {
		return
	}
	a.store.mu.RLock()
	out := CaptchaConfig{Provider: "builtin"}
	if a.store.state.CaptchaConfig != nil {
		out = *a.store.state.CaptchaConfig
		out.HasSecret = out.TurnstileSecret != ""
		out.TurnstileSecret = ""
	}
	a.store.mu.RUnlock()
	effectiveProvider, _, _ := a.resolveCaptchaProvider()
	writeJSON(w, 200, map[string]any{
		"config":            out,
		"effectiveProvider": effectiveProvider,
	})
}

// adminCommercialSaveCaptchaHTTP 在商业化管理后台保存人机验证方式与 Cloudflare Turnstile 密钥（加密落盘，立即生效）。
func (a *App) adminCommercialSaveCaptchaHTTP(w http.ResponseWriter, r *http.Request) {
	if _, ok := a.requireCommercialAdmin(w, r); !ok {
		return
	}
	var in struct {
		Provider         string `json:"provider"`
		TurnstileSiteKey string `json:"turnstileSiteKey"`
		TurnstileSecret  string `json:"turnstileSecret"`
	}
	if !decode(w, r, &in) {
		return
	}
	provider := strings.ToLower(strings.TrimSpace(in.Provider))
	if provider != "builtin" && provider != "turnstile" && provider != "off" {
		fail(w, 400, "人机验证方式仅支持 builtin（内置图形）、turnstile（Cloudflare）或 off（关闭）")
		return
	}
	siteKey := strings.TrimSpace(in.TurnstileSiteKey)
	secretPlain := strings.TrimSpace(in.TurnstileSecret)

	a.store.mu.Lock()
	defer a.store.mu.Unlock()
	prev := a.store.state.CaptchaConfig
	secretEnc := ""
	if prev != nil {
		secretEnc = prev.TurnstileSecret
	}
	if secretPlain != "" {
		enc, err := a.store.encryptString(captchaSecretPurpose, secretPlain)
		if err != nil {
			fail(w, 500, "Turnstile Secret Key 加密失败")
			return
		}
		secretEnc = enc
	}
	if provider == "turnstile" && (siteKey == "" || secretEnc == "") {
		fail(w, 400, "启用 Cloudflare Turnstile 需填写 Site Key 与 Secret Key")
		return
	}
	next := &CaptchaConfig{
		Provider:         provider,
		TurnstileSiteKey: siteKey,
		TurnstileSecret:  secretEnc,
	}
	a.store.state.CaptchaConfig = next
	if err := a.store.saveLocked(); err != nil {
		a.store.state.CaptchaConfig = prev
		fail(w, 500, "人机验证配置保存失败")
		return
	}
	writeJSON(w, 200, map[string]any{
		"ok": true,
		"config": CaptchaConfig{
			Provider:         next.Provider,
			TurnstileSiteKey: next.TurnstileSiteKey,
			HasSecret:        next.TurnstileSecret != "",
		},
	})
}

func randIntn(max int) int {
	if max <= 1 {
		return 0
	}
	n, err := rand.Int(rand.Reader, big.NewInt(int64(max)))
	if err != nil {
		return 0
	}
	return int(n.Int64())
}

func generateCaptchaCode(length int) string {
	var b strings.Builder
	b.Grow(length)
	for i := 0; i < length; i++ {
		b.WriteByte(captchaCharset[randIntn(len(captchaCharset))])
	}
	return b.String()
}

// renderCaptchaSVG 生成轻量抗机器识别的 SVG 图形验证码，不依赖系统字体文件。
func renderCaptchaSVG(code string) string {
	const w, h = 136, 44
	palette := []string{"#93c5fd", "#a5b4fc", "#6ee7b7", "#fcd34d", "#f9a8d4", "#67e8f9"}
	var sb strings.Builder
	fmt.Fprintf(&sb, `<svg xmlns="http://www.w3.org/2000/svg" width="%d" height="%d" viewBox="0 0 %d %d">`, w, h, w, h)
	sb.WriteString(`<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#111827"/><stop offset="100%" stop-color="#1e293b"/></linearGradient></defs>`)
	fmt.Fprintf(&sb, `<rect width="%d" height="%d" rx="10" fill="url(#g)"/>`, w, h)

	// 干扰曲线
	for i := 0; i < 4; i++ {
		c := palette[randIntn(len(palette))]
		x1, y1 := randIntn(24), randIntn(h)
		cx, cy := 32+randIntn(72), randIntn(h)
		x2, y2 := w-randIntn(24), randIntn(h)
		fmt.Fprintf(&sb, `<path d="M%d %d Q%d %d %d %d" fill="none" stroke="%s" stroke-opacity="0.32" stroke-width="1.4"/>`, x1, y1, cx, cy, x2, y2, c)
	}
	// 干扰噪点
	for i := 0; i < 18; i++ {
		c := palette[randIntn(len(palette))]
		fmt.Fprintf(&sb, `<circle cx="%d" cy="%d" r="1.2" fill="%s" fill-opacity="0.35"/>`, 6+randIntn(w-12), 4+randIntn(h-8), c)
	}
	// 字符绘制（含随机偏移与角度）
	for i := 0; i < len(code); i++ {
		ch := string(code[i])
		x := 18 + i*29 + randIntn(5) - 2
		y := 30 + randIntn(5) - 2
		angle := randIntn(30) - 15
		color := palette[(i+randIntn(len(palette)))%len(palette)]
		fmt.Fprintf(&sb, `<text x="%d" y="%d" fill="%s" font-family="ui-monospace,Consolas,monospace" font-size="24" font-weight="700" transform="rotate(%d %d %d)">%s</text>`, x, y, color, angle, x, y, ch)
	}
	sb.WriteString(`</svg>`)
	return "data:image/svg+xml;base64," + base64.StdEncoding.EncodeToString([]byte(sb.String()))
}

// isDesktopClientRequest 判断请求是否来自桌面客户端（本地 WebView/回环网关无法运行绑定公网域名的 Turnstile）。
func isDesktopClientRequest(r *http.Request) bool {
	if r == nil {
		return false
	}
	if strings.EqualFold(strings.TrimSpace(r.URL.Query().Get("client")), "desktop") {
		return true
	}
	if strings.EqualFold(strings.TrimSpace(r.Header.Get("X-OpsDeck-Client")), "desktop") {
		return true
	}
	return strings.Contains(r.UserAgent(), "OpsDeckDesktop/")
}

// authCaptchaHTTP 签发一次性内置图形验证码；桌面客户端在 Turnstile 模式下自动降级为内置图形验证码。
func (a *App) authCaptchaHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	provider, siteKey, _ := a.resolveCaptchaProvider()
	if provider == "off" {
		writeJSON(w, 200, map[string]any{"provider": "off"})
		return
	}
	if provider == "turnstile" && !isDesktopClientRequest(r) {
		writeJSON(w, 200, map[string]any{"provider": "turnstile", "siteKey": siteKey})
		return
	}
	code := generateCaptchaCode(4)
	id := newID()
	now := a.now()
	state := a.publicMeta()
	state.mu.Lock()
	for k, v := range state.captchas {
		if !now.Before(v.ExpiresAt) {
			delete(state.captchas, k)
		}
	}
	if len(state.captchas) >= captchaMaxItems {
		// 清理部分旧条目避免拒绝正常用户
		removed := 0
		for k := range state.captchas {
			delete(state.captchas, k)
			removed++
			if removed >= 200 {
				break
			}
		}
	}
	state.captchas[id] = captchaEntry{
		Answer:    code,
		ExpiresAt: now.Add(captchaTTL),
	}
	state.mu.Unlock()

	writeJSON(w, 200, map[string]any{
		"provider":  "builtin",
		"id":        id,
		"image":     renderCaptchaSVG(code),
		"expiresIn": int(captchaTTL.Seconds()),
	})
}

// verifyCaptcha 校验图形验证码或 Cloudflare Turnstile 令牌。
func (a *App) verifyCaptcha(r *http.Request, captchaID, captchaCode, turnstileToken string) error {
	provider, _, secretKey := a.resolveCaptchaProvider()
	if provider == "off" {
		return nil
	}
	if provider == "turnstile" {
		token := strings.TrimSpace(turnstileToken)
		if token != "" {
			return a.verifyTurnstileToken(r, secretKey, token)
		}
		// 桌面客户端在本地回环环境下无法运行绑定公网域名的 Turnstile，改走内置图形验证码校验。
		if isDesktopClientRequest(r) || (strings.TrimSpace(captchaID) != "" && strings.TrimSpace(captchaCode) != "") {
			return a.verifyBuiltinCaptcha(captchaID, captchaCode)
		}
		return errors.New("请先完成人机验证")
	}
	return a.verifyBuiltinCaptcha(captchaID, captchaCode)
}

func (a *App) verifyBuiltinCaptcha(captchaID, captchaCode string) error {
	id := strings.TrimSpace(captchaID)
	code := strings.ToUpper(strings.TrimSpace(captchaCode))
	if id == "" || code == "" {
		return errors.New("请输入图形验证码")
	}
	now := a.now()
	state := a.publicMeta()
	state.mu.Lock()
	entry, exists := state.captchas[id]
	// 无论对错，单次核销即删除，防止暴力穷举同一个图形验证码。
	delete(state.captchas, id)
	state.mu.Unlock()
	if !exists || !now.Before(entry.ExpiresAt) {
		return errors.New("图形验证码已过期，请点击刷新后重试")
	}
	if entry.Answer != code {
		return errors.New("图形验证码错误，请重新输入")
	}
	return nil
}

func (a *App) verifyTurnstileToken(r *http.Request, secretKey, token string) error {
	endpoint := strings.TrimSpace(os.Getenv("AUTOSHIP_TURNSTILE_VERIFY_URL"))
	if endpoint == "" {
		endpoint = "https://challenges.cloudflare.com/turnstile/v0/siteverify"
	}
	form := url.Values{}
	form.Set("secret", secretKey)
	form.Set("response", token)
	if ip := a.clientIP(r); ip != "" {
		form.Set("remoteip", ip)
	}
	client := &http.Client{Timeout: 8 * time.Second}
	req, err := http.NewRequestWithContext(r.Context(), http.MethodPost, endpoint, strings.NewReader(form.Encode()))
	if err != nil {
		return errors.New("人机验证请求构造失败")
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	resp, err := client.Do(req)
	if err != nil {
		return errors.New("人机验证服务暂时不可达，请稍后重试")
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 16*1024))
	if err != nil {
		return errors.New("读取人机验证结果失败")
	}
	var out struct {
		Success bool `json:"success"`
	}
	if err := json.Unmarshal(body, &out); err != nil || !out.Success {
		return errors.New("人机验证未通过，请重试")
	}
	return nil
}

// githubMetaHTTP 返回与当前分发仓库同步的 GitHub 星标与仓库元数据（内存缓存 20 分钟）。
func (a *App) githubMetaHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "public, max-age=300")
	repo := strings.TrimSpace(a.distributionState().config.Repository)
	if repo == "" || !distributionRepositoryPattern.MatchString(repo) {
		repo = "alove77580/opsdeck"
	}
	repoURL := "https://github.com/" + repo

	state := a.publicMeta()
	now := a.now()
	state.githubMu.Lock()
	if state.githubCache.Repository == repo && !state.githubFetched.IsZero() && now.Sub(state.githubFetched) < githubCacheTTL {
		cached := state.githubCache
		state.githubMu.Unlock()
		writeJSON(w, 200, cached)
		return
	}
	fallback := state.githubCache
	state.githubMu.Unlock()

	apiURL := "https://api.github.com/repos/" + repo
	client := &http.Client{Timeout: 6 * time.Second}
	req, err := http.NewRequestWithContext(r.Context(), http.MethodGet, apiURL, nil)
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
					ForksCount      int    `json:"forks_count"`
					HTMLURL         string `json:"html_url"`
					Description     string `json:"description"`
					License         *struct {
						SPDXID string `json:"spdx_id"`
					} `json:"license"`
				}
				if body, rErr := io.ReadAll(io.LimitReader(resp.Body, 256*1024)); rErr == nil && json.Unmarshal(body, &gh) == nil {
					meta := githubRepoMeta{
						Repository:  repo,
						URL:         repoURL,
						Stars:       gh.StargazersCount,
						Forks:       gh.ForksCount,
						Description: gh.Description,
						UpdatedAt:   now,
					}
					if gh.HTMLURL != "" {
						meta.URL = gh.HTMLURL
					}
					if gh.License != nil && gh.License.SPDXID != "" && gh.License.SPDXID != "NOASSERTION" {
						meta.License = gh.License.SPDXID
					}
					state.githubMu.Lock()
					state.githubCache = meta
					state.githubFetched = now
					state.githubMu.Unlock()
					writeJSON(w, 200, meta)
					return
				}
			}
		}
	}

	// 拉取失败时返回历史缓存或优雅降级（stars = -1 表示暂不显示数字）。
	if fallback.Repository == repo && fallback.Stars >= 0 {
		writeJSON(w, 200, fallback)
		return
	}
	writeJSON(w, 200, githubRepoMeta{
		Repository: repo,
		URL:        repoURL,
		Stars:      -1,
	})
}
