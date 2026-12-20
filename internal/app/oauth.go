// 作者：Lethe；创建日期：2026-12-19。
package app

import (
	"context"
	"crypto"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"crypto/subtle"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math/big"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"
)

// OAuthConfig 的密钥字段在持久化与缓存中始终为密文。
type OAuthConfig struct {
	PublicBaseURL string                         `json:"publicBaseUrl"` // 站点公网根地址，留空从当前可信请求推断
	Providers     map[string]OAuthProviderConfig `json:"providers"`     // 按平台标识保存的第三方配置
}

type OAuthProviderConfig struct {
	Enabled      bool   `json:"enabled"`      // 是否开放该平台登录及绑定
	ClientID     string `json:"clientId"`     // 第三方应用客户端编号
	ClientSecret string `json:"clientSecret"` // 请求中接收明文，缓存及落盘保存加密密文，响应始终置空
	HasSecret    bool   `json:"hasSecret"`    // 脱敏响应中标识是否已有密钥
	Issuer       string `json:"issuer"`       // 身份颁发者，参与身份令牌校验及唯一键生成
	Scope        string `json:"scope"`        // 以空格分隔的授权范围
	DiscoveryURL string `json:"discoveryUrl"` // 平台发现文档地址，供管理后台对接指引展示
	AuthorizeURL string `json:"authorizeUrl"` // 浏览器授权端点覆盖值
	TokenURL     string `json:"tokenUrl"`     // 服务端授权码交换端点覆盖值
	UserinfoURL  string `json:"userinfoUrl"`  // 账户资料端点覆盖值
	JWKSURL      string `json:"jwksUrl"`      // 身份签名公钥集地址覆盖值
	LogoutURL    string `json:"logoutUrl"`    // 平台登出端点，供管理后台对接指引展示
}

type oauthBinding struct {
	Provider      string    `json:"provider"`             // 绑定的平台标识
	Key           string    `json:"key"`                  // 颁发者与主体编号组成的稳定唯一键
	UserID        string    `json:"userId"`               // 所属本地账户编号
	Nickname      string    `json:"nickname"`             // 第三方显示昵称
	Avatar        string    `json:"avatar"`               // 第三方头像地址
	Email         string    `json:"email,omitempty"`      // 第三方提供的邮箱快照，不用于自动合并账户
	EmailVerified bool      `json:"emailVerified"`        // 第三方是否明确核验该邮箱
	TrustLevel    int       `json:"trustLevel,omitempty"` // NodeLoc 信任等级
	TierName      string    `json:"tierName"`             // NodeLoc 段位名称
	BoundAt       time.Time `json:"boundAt"`              // 首次绑定时间
}

type oauthPending struct {
	Provider, Intent, Next, Nonce, Verifier, Cookie, UserID, Redirect string
	Config                                                            OAuthProviderConfig
	Expires                                                           time.Time
}
type oauthKeyCache struct {
	Keys    map[string]*rsa.PublicKey
	Expires time.Time
}
type oauthRuntime struct {
	mu       sync.Mutex
	Config   OAuthConfig
	Bindings map[string]oauthBinding
	Pending  map[string]oauthPending
	JWKS     map[string]oauthKeyCache
	Sent     map[string]time.Time
	LoadErr  error
}

var oauthInstances = struct {
	sync.Mutex
	items map[*App]*oauthRuntime
}{items: map[*App]*oauthRuntime{}}
var oauthProviderNames = []string{"github", "google", "nodeloc"}

func oauthDefaults(provider string) OAuthProviderConfig {
	switch provider {
	case "github":
		return OAuthProviderConfig{Issuer: "https://github.com", Scope: "read:user user:email", AuthorizeURL: "https://github.com/login/oauth/authorize", TokenURL: "https://github.com/login/oauth/access_token", UserinfoURL: "https://api.github.com/user"}
	case "google":
		return OAuthProviderConfig{Issuer: "https://accounts.google.com", Scope: "openid email profile", DiscoveryURL: "https://accounts.google.com/.well-known/openid-configuration", AuthorizeURL: "https://accounts.google.com/o/oauth2/v2/auth", TokenURL: "https://oauth2.googleapis.com/token", UserinfoURL: "https://openidconnect.googleapis.com/v1/userinfo", JWKSURL: "https://www.googleapis.com/oauth2/v3/certs"}
	case "nodeloc":
		return OAuthProviderConfig{Issuer: "https://www.nodeloc.com", Scope: "openid profile email nodeloc.tier", DiscoveryURL: "https://www.nodeloc.com/.well-known/openid-configuration", AuthorizeURL: "https://www.nodeloc.com/oauth-provider/authorize", TokenURL: "https://www.nodeloc.com/oauth-provider/token", UserinfoURL: "https://www.nodeloc.com/oauth-provider/userinfo", JWKSURL: "https://www.nodeloc.com/.well-known/jwks.json", LogoutURL: "https://www.nodeloc.com/oauth-provider/logout"}
	}
	return OAuthProviderConfig{}
}
func oauthResolved(name string, p OAuthProviderConfig) OAuthProviderConfig {
	d := oauthDefaults(name)
	for _, pair := range [][2]*string{{&p.Issuer, &d.Issuer}, {&p.Scope, &d.Scope}, {&p.DiscoveryURL, &d.DiscoveryURL}, {&p.AuthorizeURL, &d.AuthorizeURL}, {&p.TokenURL, &d.TokenURL}, {&p.UserinfoURL, &d.UserinfoURL}, {&p.JWKSURL, &d.JWKSURL}, {&p.LogoutURL, &d.LogoutURL}} {
		if *pair[0] == "" {
			*pair[0] = *pair[1]
		}
	}
	return p
}
func oauthKnown(name string) bool { return name == "github" || name == "google" || name == "nodeloc" }
func oauthLabel(name string) string {
	switch name {
	case "github":
		return "GitHub"
	case "google":
		return "Google"
	default:
		return "NodeLoc"
	}
}
func (a *App) oauthState() *oauthRuntime {
	oauthInstances.Lock()
	defer oauthInstances.Unlock()
	if s := oauthInstances.items[a]; s != nil {
		return s
	}
	s := &oauthRuntime{Config: OAuthConfig{Providers: map[string]OAuthProviderConfig{}}, Bindings: map[string]oauthBinding{}, Pending: map[string]oauthPending{}, JWKS: map[string]oauthKeyCache{}, Sent: map[string]time.Time{}}
	for _, file := range []struct {
		name   string
		target any
	}{{"oauth-config.json", &s.Config}, {"oauth-bindings.json", &s.Bindings}} {
		raw, err := os.ReadFile(filepath.Join(a.store.dir, file.name))
		if os.IsNotExist(err) {
			continue
		}
		if err != nil || len(raw) > 8<<20 {
			s.LoadErr = errors.New("第三方登录配置读取失败")
			continue
		}
		if json.Unmarshal(raw, file.target) != nil {
			s.LoadErr = errors.New("第三方登录配置格式无效")
		}
	}
	if s.Config.Providers == nil {
		s.Config.Providers = map[string]OAuthProviderConfig{}
	}
	if s.Bindings == nil {
		s.Bindings = map[string]oauthBinding{}
	}
	oauthInstances.items[a] = s
	return s
}

func (a *App) registerOAuthAndProfile(m *http.ServeMux) {
	m.HandleFunc("GET /api/admin/commercial/registration", a.adminRegistrationHTTP)
	m.HandleFunc("POST /api/admin/commercial/registration", a.adminRegistrationHTTP)
	m.HandleFunc("GET /api/admin/commercial/oauth", a.adminOAuthHTTP)
	m.HandleFunc("POST /api/admin/commercial/oauth", a.adminOAuthHTTP)
	m.HandleFunc("GET /api/auth/oauth/providers", a.oauthProvidersHTTP)
	m.HandleFunc("GET /api/auth/oauth/{provider}/start", a.oauthStartHTTP)
	m.HandleFunc("GET /api/auth/oauth/{provider}/callback", a.oauthCallbackHTTP)
	m.HandleFunc("GET /api/account/oauth/bindings", a.oauthBindingsHTTP)
	m.HandleFunc("DELETE /api/account/oauth/{provider}", a.oauthUnbindHTTP)
	m.HandleFunc("GET /api/account/profile", a.profileHTTP)
	m.HandleFunc("POST /api/account/profile", a.profileHTTP)
	m.HandleFunc("POST /api/account/password", a.profilePasswordHTTP)
	m.HandleFunc("POST /api/account/email/send-code", a.profileSendCodeHTTP)
	m.HandleFunc("POST /api/account/email/bind", a.profileEmailHTTP)
	m.HandleFunc("POST /api/account/email/change", a.profileEmailHTTP)
}

// oauthURL 限制端点为 HTTPS，仅允许回环地址使用 HTTP 以支持本机调试。
func oauthURL(raw string) bool {
	u, e := url.Parse(raw)
	return e == nil && u.Host != "" && u.User == nil && u.Fragment == "" && (u.Scheme == "https" || (u.Scheme == "http" && (u.Hostname() == "localhost" || u.Hostname() == "127.0.0.1" || u.Hostname() == "::1")))
}
func (a *App) oauthBase(r *http.Request, c OAuthConfig) string {
	if c.PublicBaseURL != "" {
		return strings.TrimRight(c.PublicBaseURL, "/")
	}
	scheme := "http"
	if r.TLS != nil || a.secure {
		scheme = "https"
	}
	// 仅信任已配置反向代理的转发协议，避免任意来访者污染回调地址。
	host, _, _ := net.SplitHostPort(r.RemoteAddr)
	if a.trustedProxy(net.ParseIP(host)) && r.Header.Get("X-Forwarded-Proto") == "https" {
		scheme = "https"
	}
	return scheme + "://" + r.Host
}
func (a *App) oauthAdminView(r *http.Request, c OAuthConfig) map[string]any {
	providers := map[string]any{}
	guides := map[string]any{}
	base := a.oauthBase(r, c)
	for _, name := range oauthProviderNames {
		p := oauthResolved(name, c.Providers[name])
		p.HasSecret = p.ClientSecret != ""
		p.ClientSecret = ""
		apply := "https://github.com/settings/developers"
		if name == "google" {
			apply = "https://console.cloud.google.com/apis/credentials"
		}
		if name == "nodeloc" {
			apply = "https://www.nodeloc.com"
		}
		guide := map[string]any{"callbackUrl": base + "/api/auth/oauth/" + name + "/callback", "homepageUrl": base, "javascriptOrigin": base, "discoveryUrl": p.DiscoveryURL, "authorizeUrl": p.AuthorizeURL, "tokenUrl": p.TokenURL, "userinfoUrl": p.UserinfoURL, "jwksUrl": p.JWKSURL, "logoutUrl": p.LogoutURL, "defaultScope": oauthDefaults(name).Scope, "applyUrl": apply, "notes": []string{"请在第三方应用后台精确登记回调地址", "客户端密钥仅在服务端加密保存；留空保留原密钥", "公网部署请配置固定 HTTPS 站点地址"}}
		providers[name] = struct {
			OAuthProviderConfig
			Guide any `json:"guide"`
		}{p, guide}
		guides[name] = guide
	}
	return map[string]any{"publicBaseUrl": c.PublicBaseURL, "providers": providers, "guide": guides}
}
func (a *App) adminOAuthHTTP(w http.ResponseWriter, r *http.Request) {
	if _, ok := a.requireCommercialAdmin(w, r); !ok {
		return
	}
	s := a.oauthState()
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.LoadErr != nil {
		fail(w, 500, s.LoadErr.Error())
		return
	}
	if r.Method == "POST" {
		var in OAuthConfig
		if !decode(w, r, &in) {
			return
		}
		in.PublicBaseURL = strings.TrimRight(strings.TrimSpace(in.PublicBaseURL), "/")
		if in.PublicBaseURL != "" {
			u, _ := url.Parse(in.PublicBaseURL)
			if !oauthURL(in.PublicBaseURL) || u.Path != "" || u.RawQuery != "" {
				fail(w, 400, "公网根地址必须是有效的站点地址")
				return
			}
		}
		next := OAuthConfig{PublicBaseURL: in.PublicBaseURL, Providers: map[string]OAuthProviderConfig{}}
		for name, p := range s.Config.Providers {
			next.Providers[name] = p
		}
		for name, p := range in.Providers {
			if !oauthKnown(name) {
				fail(w, 400, "不支持的第三方平台")
				return
			}
			p.ClientID = strings.TrimSpace(p.ClientID)
			if p.ClientSecret == "" {
				p.ClientSecret = s.Config.Providers[name].ClientSecret
			} else {
				secret, err := a.store.encryptString("oauth-"+name, p.ClientSecret)
				if err != nil {
					fail(w, 500, "密钥加密失败")
					return
				}
				p.ClientSecret = secret
			}
			if p.Enabled && (p.ClientID == "" || p.ClientSecret == "") {
				fail(w, 400, "启用平台必须填写客户端编号和密钥")
				return
			}
			for _, endpoint := range []string{p.Issuer, p.DiscoveryURL, p.AuthorizeURL, p.TokenURL, p.UserinfoURL, p.JWKSURL, p.LogoutURL} {
				if endpoint != "" && !oauthURL(endpoint) {
					fail(w, 400, "第三方端点必须为有效的 HTTPS 地址")
					return
				}
			}
			p.HasSecret = false
			next.Providers[name] = p
		}
		if writeDistributionJSON(filepath.Join(a.store.dir, "oauth-config.json"), next) != nil {
			fail(w, 500, "第三方配置保存失败")
			return
		}
		s.Config = next
		s.Pending = map[string]oauthPending{}
		s.JWKS = map[string]oauthKeyCache{}
	}
	writeJSON(w, 200, a.oauthAdminView(r, s.Config))
}
func (a *App) oauthProvidersHTTP(w http.ResponseWriter, r *http.Request) {
	s := a.oauthState()
	s.mu.Lock()
	defer s.mu.Unlock()
	items := []map[string]any{}
	if s.LoadErr != nil {
		fail(w, 503, "第三方登录暂不可用")
		return
	}
	for _, name := range oauthProviderNames {
		if s.Config.Providers[name].Enabled {
			items = append(items, map[string]any{"provider": name, "label": oauthLabel(name), "enabled": true})
		}
	}
	writeJSON(w, 200, map[string]any{"providers": items})
}
func oauthNext(raw string) string {
	if !strings.HasPrefix(raw, "/") || strings.HasPrefix(raw, "//") || strings.ContainsAny(raw, "\\\r\n\x00") {
		return "/console"
	}
	u, e := url.Parse(raw)
	if e != nil || u.IsAbs() || u.Host != "" {
		return "/console"
	}
	decoded, e := url.PathUnescape(u.Path)
	if e != nil || strings.HasPrefix(decoded, "//") || strings.ContainsAny(decoded, "\\\r\n\x00") {
		return "/console"
	}
	return raw
}
func oauthRandom() (string, error) {
	b := make([]byte, 32)
	_, e := rand.Read(b)
	return base64.RawURLEncoding.EncodeToString(b), e
}
func oauthStateCookie(state string) string {
	h := sha256.Sum256([]byte(state))
	return "opsdeck_oauth_" + base64.RawURLEncoding.EncodeToString(h[:12])
}
func (a *App) oauthStartHTTP(w http.ResponseWriter, r *http.Request) {
	name := r.PathValue("provider")
	if !oauthKnown(name) {
		fail(w, 404, "第三方平台不存在")
		return
	}
	intent := r.URL.Query().Get("intent")
	if intent == "" {
		intent = "login"
	}
	if intent != "login" && intent != "bind" {
		fail(w, 400, "授权用途无效")
		return
	}
	uid := ""
	if intent == "bind" {
		u, ok := a.require(w, r, "")
		if !ok {
			return
		}
		uid = u.ID
	}
	s := a.oauthState()
	s.mu.Lock()
	defer s.mu.Unlock()
	p := oauthResolved(name, s.Config.Providers[name])
	if s.LoadErr != nil || !p.Enabled {
		fail(w, 400, "该第三方登录尚未启用")
		return
	}
	state, e1 := oauthRandom()
	nonce, e2 := oauthRandom()
	verifier, e3 := oauthRandom()
	cookie, e4 := oauthRandom()
	if e1 != nil || e2 != nil || e3 != nil || e4 != nil {
		fail(w, 500, "授权状态生成失败")
		return
	}
	now := a.sessionNow()
	for k, v := range s.Pending {
		if !now.Before(v.Expires) {
			delete(s.Pending, k)
		}
	}
	if len(s.Pending) >= 4096 {
		fail(w, 429, "授权请求过于频繁，请稍后再试")
		return
	}
	redirect := a.oauthBase(r, s.Config) + "/api/auth/oauth/" + name + "/callback"
	s.Pending[state] = oauthPending{Provider: name, Intent: intent, Next: oauthNext(r.URL.Query().Get("next")), Nonce: nonce, Verifier: verifier, Cookie: cookie, UserID: uid, Redirect: redirect, Config: p, Expires: now.Add(10 * time.Minute)}
	http.SetCookie(w, &http.Cookie{Name: oauthStateCookie(state), Value: cookie, Path: "/api/auth/oauth/" + name + "/callback", HttpOnly: true, Secure: a.secure || strings.HasPrefix(redirect, "https://"), SameSite: http.SameSiteLaxMode, MaxAge: 600})
	// 绑定回调需要浏览器携带现有会话，临时放宽为 Lax，仍然仅限顶层安全导航。
	if uid != "" {
		if c, e := r.Cookie("autoship_session"); e == nil {
			a.mu.Lock()
			sess, ok := a.sessions[sessionKey(c.Value)]
			a.mu.Unlock()
			if ok {
				http.SetCookie(w, &http.Cookie{Name: "autoship_session", Value: c.Value, Path: "/", HttpOnly: true, Secure: a.secure, SameSite: http.SameSiteLaxMode, Expires: sess.Expires})
			}
		}
	}
	endpoint, _ := url.Parse(p.AuthorizeURL)
	q := endpoint.Query()
	q.Set("client_id", p.ClientID)
	q.Set("redirect_uri", redirect)
	q.Set("response_type", "code")
	q.Set("scope", p.Scope)
	q.Set("state", state)
	q.Set("nonce", nonce)
	sum := sha256.Sum256([]byte(verifier))
	q.Set("code_challenge", base64.RawURLEncoding.EncodeToString(sum[:]))
	q.Set("code_challenge_method", "S256")
	endpoint.RawQuery = q.Encode()
	http.Redirect(w, r, endpoint.String(), 302)
}

// oauthJSON 不向日志或错误响应透传上游令牌与正文。
func oauthJSON(ctx context.Context, method, endpoint string, form url.Values, bearer, basicID, basicSecret string, out any) error {
	var body io.Reader
	if form != nil {
		body = strings.NewReader(form.Encode())
	}
	req, e := http.NewRequestWithContext(ctx, method, endpoint, body)
	if e != nil {
		return errors.New("第三方请求地址无效")
	}
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", "OpsDeck-OAuth")
	if form != nil {
		req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	}
	if bearer != "" {
		req.Header.Set("Authorization", "Bearer "+bearer)
	}
	if basicID != "" {
		req.SetBasicAuth(basicID, basicSecret)
	}
	client := &http.Client{Timeout: 15 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	resp, e := client.Do(req)
	if e != nil {
		return errors.New("第三方服务请求失败")
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return errors.New("第三方服务拒绝请求")
	}
	raw, e := io.ReadAll(io.LimitReader(resp.Body, (1<<20)+1))
	if e != nil || len(raw) > 1<<20 {
		return errors.New("第三方响应格式无效")
	}
	// 平台主体编号可能超过浮点数精确范围，始终保留 JSON 数字原值。
	decoder := json.NewDecoder(strings.NewReader(string(raw)))
	decoder.UseNumber()
	if decoder.Decode(out) != nil || decoder.Decode(&struct{}{}) != io.EOF {
		return errors.New("第三方响应格式无效")
	}
	return nil
}

func (a *App) oauthKeys(ctx context.Context, endpoint string, refresh bool) (map[string]*rsa.PublicKey, error) {
	s := a.oauthState()
	s.mu.Lock()
	cached := s.JWKS[endpoint]
	s.mu.Unlock()
	if !refresh && a.sessionNow().Before(cached.Expires) {
		return cached.Keys, nil
	}
	var set struct {
		Keys []struct{ Kty, Kid, Use, Alg, N, E string }
	}
	if e := oauthJSON(ctx, "GET", endpoint, nil, "", "", "", &set); e != nil {
		return nil, e
	}
	keys := map[string]*rsa.PublicKey{}
	for _, k := range set.Keys {
		if k.Kty != "RSA" || (k.Use != "" && k.Use != "sig") || (k.Alg != "" && k.Alg != "RS256") {
			continue
		}
		n, en := base64.RawURLEncoding.DecodeString(k.N)
		eb, ee := base64.RawURLEncoding.DecodeString(k.E)
		if en != nil || ee != nil || len(eb) == 0 || len(eb) > 4 {
			continue
		}
		ex := 0
		for _, v := range eb {
			ex = ex*256 + int(v)
		}
		mod := new(big.Int).SetBytes(n)
		if ex < 3 || ex%2 == 0 || mod.BitLen() < 2048 {
			continue
		}
		keys[k.Kid] = &rsa.PublicKey{N: mod, E: ex}
	}
	if len(keys) == 0 {
		return nil, errors.New("第三方公钥集无效")
	}
	s.mu.Lock()
	s.JWKS[endpoint] = oauthKeyCache{keys, a.sessionNow().Add(10 * time.Minute)}
	s.mu.Unlock()
	return keys, nil
}
func (a *App) oauthVerifyID(ctx context.Context, p OAuthProviderConfig, token, nonce string) (string, error) {
	bad := errors.New("身份令牌校验失败")
	parts := strings.Split(token, ".")
	if len(parts) != 3 {
		return "", bad
	}
	var header struct{ Alg, Kid string }
	h, e := base64.RawURLEncoding.DecodeString(parts[0])
	if e != nil || json.Unmarshal(h, &header) != nil || header.Alg != "RS256" {
		return "", bad
	}
	keys, e := a.oauthKeys(ctx, p.JWKSURL, false)
	if e != nil {
		return "", e
	}
	key := keys[header.Kid]
	if key == nil {
		keys, e = a.oauthKeys(ctx, p.JWKSURL, true)
		if e != nil {
			return "", e
		}
		key = keys[header.Kid]
	}
	if key == nil {
		return "", bad
	}
	sig, e := base64.RawURLEncoding.DecodeString(parts[2])
	if e != nil {
		return "", bad
	}
	sum := sha256.Sum256([]byte(parts[0] + "." + parts[1]))
	if rsa.VerifyPKCS1v15(key, crypto.SHA256, sum[:], sig) != nil {
		return "", bad
	}
	var claims struct {
		Issuer   string          `json:"iss"`
		Subject  string          `json:"sub"`
		Audience json.RawMessage `json:"aud"`
		Expires  int64           `json:"exp"`
		Nonce    string          `json:"nonce"`
		AZP      string          `json:"azp"`
	}
	raw, e := base64.RawURLEncoding.DecodeString(parts[1])
	if e != nil || json.Unmarshal(raw, &claims) != nil {
		return "", bad
	}
	var aud string
	var audiences []string
	if json.Unmarshal(claims.Audience, &aud) == nil {
		audiences = []string{aud}
	} else if json.Unmarshal(claims.Audience, &audiences) != nil {
		return "", bad
	}
	match := false
	for _, v := range audiences {
		if v == p.ClientID {
			match = true
		}
	}
	if !match || claims.Issuer != p.Issuer || claims.Subject == "" || claims.Expires <= a.sessionNow().Unix() || subtle.ConstantTimeCompare([]byte(claims.Nonce), []byte(nonce)) != 1 || (len(audiences) > 1 && claims.AZP != p.ClientID) || (claims.AZP != "" && claims.AZP != p.ClientID) {
		return "", bad
	}
	return claims.Subject, nil
}
func oauthString(v any) string {
	switch x := v.(type) {
	case string:
		return x
	case float64:
		return strconv.FormatFloat(x, 'f', -1, 64)
	case json.Number:
		return x.String()
	}
	return ""
}
func oauthFirst(info map[string]any, fields ...string) string {
	for _, f := range fields {
		if s := oauthString(info[f]); s != "" {
			return s
		}
	}
	return ""
}
func oauthBool(v any) bool { return v == true || v == "true" }
func (a *App) oauthIdentity(r *http.Request, pending oauthPending, code string) (oauthBinding, error) {
	p := pending.Config
	secret, e := a.store.decryptString("oauth-"+pending.Provider, p.ClientSecret)
	if e != nil {
		return oauthBinding{}, errors.New("第三方密钥读取失败")
	}
	form := url.Values{"grant_type": {"authorization_code"}, "code": {code}, "redirect_uri": {pending.Redirect}, "code_verifier": {pending.Verifier}}
	id, pass := "", ""
	if pending.Provider == "nodeloc" {
		id, pass = p.ClientID, secret
	} else {
		form.Set("client_id", p.ClientID)
		form.Set("client_secret", secret)
	}
	var token struct {
		AccessToken string `json:"access_token"`
		IDToken     string `json:"id_token"`
		Error       string `json:"error"`
	}
	if e = oauthJSON(r.Context(), "POST", p.TokenURL, form, "", id, pass, &token); e != nil {
		return oauthBinding{}, e
	}
	if token.Error != "" || token.AccessToken == "" {
		return oauthBinding{}, errors.New("第三方授权码换取失败")
	}
	subject := ""
	if pending.Provider != "github" {
		subject, e = a.oauthVerifyID(r.Context(), p, token.IDToken, pending.Nonce)
		if e != nil {
			return oauthBinding{}, e
		}
	}
	info := map[string]any{}
	if e = oauthJSON(r.Context(), "GET", p.UserinfoURL, nil, token.AccessToken, "", "", &info); e != nil {
		return oauthBinding{}, e
	}
	if pending.Provider == "github" {
		subject = oauthFirst(info, "id")
	} else if reported := oauthFirst(info, "sub", "id"); reported == "" || reported != subject {
		return oauthBinding{}, errors.New("用户信息与身份令牌不一致")
	}
	if subject == "" || len(subject) > 255 {
		return oauthBinding{}, errors.New("第三方账号标识无效")
	}
	email, _ := normalizeEmail(oauthFirst(info, "email"))
	verified := oauthBool(info["email_verified"])
	if pending.Provider == "github" && strings.Contains(" "+p.Scope+" ", " user:email ") {
		// 邮箱端点与用户端点保持同一来源，允许企业或本地模拟端点覆盖。
		endpoint := strings.TrimRight(p.UserinfoURL, "/") + "/emails"
		var emails []struct {
			Email             string
			Primary, Verified bool
		}
		if oauthJSON(r.Context(), "GET", endpoint, nil, token.AccessToken, "", "", &emails) == nil {
			for _, v := range emails {
				if v.Primary && v.Verified {
					email, _ = normalizeEmail(v.Email)
					verified = true
					break
				}
			}
		}
	}
	tier, _ := strconv.Atoi(oauthString(info["trust_level"]))
	avatar := oauthFirst(info, "picture", "avatar_url")
	if avatar != "" && !oauthURL(avatar) {
		avatar = ""
	}
	return oauthBinding{Provider: pending.Provider, Key: p.Issuer + "|" + subject, Nickname: oauthFirst(info, "name", "preferred_username", "username", "login"), Avatar: avatar, Email: email, EmailVerified: verified, TrustLevel: tier, TierName: oauthFirst(info, "tier_name"), BoundAt: a.sessionNow()}, nil
}
func oauthBindingMapKey(b oauthBinding) string { return b.Provider + ":" + b.Key }
func oauthErrorRedirect(w http.ResponseWriter, r *http.Request, message string) {
	http.Redirect(w, r, "/console?oauth_error="+url.QueryEscape(message), 302)
}
func (a *App) oauthCallbackHTTP(w http.ResponseWriter, r *http.Request) {
	s := a.oauthState()
	state := r.URL.Query().Get("state")
	s.mu.Lock()
	pending, ok := s.Pending[state]
	cookie, e := r.Cookie(oauthStateCookie(state))
	valid := ok && pending.Provider == r.PathValue("provider") && a.sessionNow().Before(pending.Expires) && e == nil && subtle.ConstantTimeCompare([]byte(cookie.Value), []byte(pending.Cookie)) == 1
	if valid {
		delete(s.Pending, state)
	}
	s.mu.Unlock()
	if !valid {
		oauthErrorRedirect(w, r, "授权状态无效或已过期")
		return
	}
	http.SetCookie(w, &http.Cookie{Name: oauthStateCookie(state), Path: "/api/auth/oauth/" + pending.Provider + "/callback", MaxAge: -1, HttpOnly: true, Secure: a.secure, SameSite: http.SameSiteLaxMode})
	if r.URL.Query().Get("error") != "" || r.URL.Query().Get("code") == "" {
		oauthErrorRedirect(w, r, "第三方授权已取消或失败")
		return
	}
	if pending.Intent == "bind" {
		u, exists := a.user(r)
		if !exists || u.ID != pending.UserID {
			oauthErrorRedirect(w, r, "登录身份已改变，请重新绑定")
			return
		}
	}
	identity, err := a.oauthIdentity(r, pending, r.URL.Query().Get("code"))
	if err != nil {
		oauthErrorRedirect(w, r, err.Error())
		return
	}
	a.accountMu.Lock()
	defer a.accountMu.Unlock()
	if pending.Intent == "bind" {
		current, exists := a.user(r)
		if !exists || current.ID != pending.UserID {
			oauthErrorRedirect(w, r, "登录身份已改变，请重新绑定")
			return
		}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.LoadErr != nil || oauthResolved(pending.Provider, s.Config.Providers[pending.Provider]) != pending.Config {
		oauthErrorRedirect(w, r, "第三方配置已变化，请重新授权")
		return
	}
	key := oauthBindingMapKey(identity)
	existing, bound := s.Bindings[key]
	created := false
	if pending.Intent == "bind" {
		if bound && existing.UserID != pending.UserID {
			oauthErrorRedirect(w, r, "该第三方账号已绑定其他用户")
			return
		}
		for k, b := range s.Bindings {
			if b.UserID == pending.UserID && b.Provider == identity.Provider && k != key {
				oauthErrorRedirect(w, r, "请先解绑原第三方账号")
				return
			}
		}
		identity.UserID = pending.UserID
	} else if bound {
		identity.UserID = existing.UserID
	} else {
		// 严禁按同名邮箱自动合并账号；冲突邮箱留空，用户可在个人中心验证后绑定。
		user, err := a.oauthCreateUser(r, identity, s)
		if err != nil {
			oauthErrorRedirect(w, r, err.Error())
			return
		}
		identity.UserID = user.ID
		created = true
	}
	if bound {
		identity.BoundAt = existing.BoundAt
	}
	s.Bindings[key] = identity
	if !created {
		if err := writeDistributionJSON(filepath.Join(a.store.dir, "oauth-bindings.json"), s.Bindings); err != nil {
			if bound {
				s.Bindings[key] = existing
			} else {
				delete(s.Bindings, key)
			}
			oauthErrorRedirect(w, r, "第三方绑定保存失败")
			return
		}
	}
	if pending.Intent == "login" {
		if err := a.oauthLogin(w, r, identity.UserID); err != nil {
			oauthErrorRedirect(w, r, err.Error())
			return
		}
	}
	http.Redirect(w, r, pending.Next, 302)
}

// oauthCreateUser 在绑定文件与账户权限初始化全部成功后才允许登录，失败时回滚新账户。
// 调用者持有账户协调锁及本实例 OAuth 锁。
func (a *App) oauthCreateUser(r *http.Request, b oauthBinding, runtime *oauthRuntime) (User, error) {
	u := User{ID: newID(), Role: "operator"}
	u.Username = b.Provider + "_" + u.ID
	u.Name = strings.TrimSpace(b.Nickname)
	if !validPersonName(u.Name) {
		u.Name = ""
	}
	u.Avatar = b.Avatar
	a.store.mu.Lock()
	defer a.store.mu.Unlock()
	verifiedEmail := ""
	if b.EmailVerified {
		verifiedEmail = b.Email
	}
	if err := a.checkRegistrationLocked(r, verifiedEmail); err != nil {
		return User{}, err
	}
	if b.EmailVerified {
		u.Email = b.Email
	}
	for _, v := range a.store.state.Users {
		if strings.EqualFold(v.Email, u.Email) {
			u.Email = ""
		}
		if strings.EqualFold(v.Username, u.Username) {
			return User{}, errors.New("用户名生成冲突，请重试")
		}
	}
	rollbackRegistration := a.recordRegistrationLocked(r)
	before := append([]User(nil), a.store.state.Users...)
	if a.store.state.Subscriptions == nil {
		a.store.state.Subscriptions = map[string]UserSubscription{}
	}
	a.store.state.Users = append(a.store.state.Users, u)
	a.store.state.Subscriptions[u.ID] = defaultSubscriptionFor(u, a.sessionNow())
	b.UserID = u.ID
	key := oauthBindingMapKey(b)
	runtime.Bindings[key] = b
	bindingSaved := false
	err := a.collab.write(r.Context(), func(tx *sql.Tx) error {
		if _, e := tx.ExecContext(r.Context(), `INSERT INTO account_lifecycle(user_id,state,permission_version,display_name,legacy_role,updated_at) VALUES(?,'active',1,?,'operator',?)`, u.ID, userDisplay(u), ms(a.sessionNow())); e != nil {
			return e
		}
		if _, e := tx.ExecContext(r.Context(), `INSERT INTO user_roles(user_id,role_id,assigned_by,assigned_at) SELECT ?,'role-ops','oauth-register',? WHERE ?`, u.ID, ms(a.sessionNow()), !isCloudMode()); e != nil {
			return e
		}
		if e := bumpAuthzEpoch(r.Context(), tx); e != nil {
			return e
		}
		if err := a.store.saveLocked(); err != nil {
			return err
		}
		if err := writeDistributionJSON(filepath.Join(a.store.dir, "oauth-bindings.json"), runtime.Bindings); err != nil {
			return err
		}
		bindingSaved = true
		return nil
	})
	if err != nil {
		delete(runtime.Bindings, key)
		if bindingSaved {
			_ = writeDistributionJSON(filepath.Join(a.store.dir, "oauth-bindings.json"), runtime.Bindings)
		}
		rollbackRegistration()
		a.store.state.Users = before
		delete(a.store.state.Subscriptions, u.ID)
		_ = a.store.saveLocked()
		return User{}, errors.New("第三方账号初始化失败")
	}
	return u, nil
}
func (a *App) oauthLogin(w http.ResponseWriter, r *http.Request, userID string) error {
	if a.accountState(r.Context(), userID) != "active" {
		return errors.New("账号不可用，请联系管理员")
	}
	a.store.mu.RLock()
	var workspaceUser User
	for _, v := range a.store.state.Users {
		if v.ID == userID {
			workspaceUser = v
			break
		}
	}
	a.store.mu.RUnlock()
	if _, err := a.ensurePersonalWorkspace(workspaceUser); err != nil {
		return errors.New("初始化个人空间失败")
	}
	a.store.mu.RLock()
	defer a.store.mu.RUnlock()
	var u User
	for _, v := range a.store.state.Users {
		if v.ID == userID {
			u = v
			break
		}
	}
	if u.ID == "" || u.Disabled {
		return errors.New("账号已被停用或删除")
	}
	now := a.sessionNow()
	sub := a.effectiveEntitlementsLocked(u, now)
	enforce := a.shouldEnforceQuotaLocked(u.ID)
	a.mu.Lock()
	defer a.mu.Unlock()
	current := ""
	if c, e := r.Cookie("autoship_session"); e == nil {
		key := sessionKey(c.Value)
		if s, ok := a.sessions[key]; ok && s.User.ID == u.ID && s.Kind == "" {
			current = key
		}
	}
	count := 0
	for k, s := range a.sessions {
		if !now.Before(s.Expires) {
			delete(a.sessions, k)
			continue
		}
		if k != current && s.User.ID == u.ID && s.Kind == "" {
			count++
		}
	}
	if enforce && sub.MaxDevices > 0 && count >= sub.MaxDevices {
		return fmt.Errorf("已达到当前套餐设备上限（%d 台），请先登出闲置设备", sub.MaxDevices)
	}
	token, e := oauthRandom()
	if e != nil {
		return errors.New("会话生成失败")
	}
	mark := passwordMark(u.PasswordHash)
	u.PasswordHash = ""
	expires := now.Add(sessionTTL)
	if current != "" {
		delete(a.sessions, current)
	}
	a.sessions[sessionKey(token)] = session{User: u, Expires: expires, PasswordMark: mark, Device: parseClientDeviceMeta(r, a.clientIP(r), now)}
	a.persistSessionsLocked("第三方登录")
	a.loginCookie(w, "autoship_session", token, expires)
	return nil
}
func (a *App) oauthBindingViews(u User) ([]map[string]any, error) {
	s := a.oauthState()
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.LoadErr != nil {
		return nil, s.LoadErr
	}
	count := 0
	for _, b := range s.Bindings {
		if b.UserID == u.ID {
			count++
		}
	}
	items := []map[string]any{}
	for _, name := range oauthProviderNames {
		v := map[string]any{"provider": name, "label": oauthLabel(name), "enabled": s.Config.Providers[name].Enabled, "bound": false, "hasPassword": u.PasswordHash != "", "canUnbind": false}
		for _, b := range s.Bindings {
			if b.UserID == u.ID && b.Provider == name {
				v["bound"] = true
				v["nickname"] = b.Nickname
				v["avatar"] = b.Avatar
				if b.Provider == "nodeloc" && (b.TrustLevel > 0 || b.TierName != "") {
					v["trustLevel"] = b.TrustLevel
					v["tierName"] = b.TierName
				}
				v["boundAt"] = b.BoundAt
				v["canUnbind"] = u.PasswordHash != "" || count > 1
			}
		}
		items = append(items, v)
	}
	return items, nil
}
func (a *App) oauthBindingsHTTP(w http.ResponseWriter, r *http.Request) {
	u, ok := a.require(w, r, "")
	if !ok {
		return
	}
	u, ok = a.profileUser(u.ID)
	if !ok {
		fail(w, 401, "账号不存在")
		return
	}
	items, e := a.oauthBindingViews(u)
	if e != nil {
		fail(w, 500, e.Error())
		return
	}
	writeJSON(w, 200, map[string]any{"bindings": items, "hasPassword": u.PasswordHash != ""})
}
func (a *App) oauthUnbindHTTP(w http.ResponseWriter, r *http.Request) {
	u, ok := a.require(w, r, "")
	if !ok {
		return
	}
	name := r.PathValue("provider")
	if !oauthKnown(name) {
		fail(w, 404, "第三方平台不存在")
		return
	}
	a.accountMu.Lock()
	defer a.accountMu.Unlock()
	u, ok = a.profileUser(u.ID)
	if !ok {
		fail(w, 401, "账号不存在")
		return
	}
	s := a.oauthState()
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.LoadErr != nil {
		fail(w, 500, s.LoadErr.Error())
		return
	}
	count := 0
	key := ""
	for k, b := range s.Bindings {
		if b.UserID == u.ID {
			count++
			if b.Provider == name {
				key = k
			}
		}
	}
	if key == "" {
		fail(w, 404, "尚未绑定该平台")
		return
	}
	if u.PasswordHash == "" && count <= 1 {
		fail(w, 400, "请先设置本地密码，不能解绑最后一种登录方式")
		return
	}
	old := s.Bindings[key]
	delete(s.Bindings, key)
	if writeDistributionJSON(filepath.Join(a.store.dir, "oauth-bindings.json"), s.Bindings) != nil {
		s.Bindings[key] = old
		fail(w, 500, "解绑保存失败")
		return
	}
	writeJSON(w, 200, map[string]bool{"ok": true})
}
