//go:build commercial

// 作者：Lethe；创建日期：2026-12-19。
package app

import (
	"crypto"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"math/big"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"golang.org/x/crypto/bcrypt"
)

func bcryptTestHash(password string) (string, error) {
	raw, e := bcrypt.GenerateFromPassword([]byte(password), bcrypt.DefaultCost)
	return string(raw), e
}

func oauthTestApp(t *testing.T) (*App, *http.ServeMux, []*http.Cookie) {
	t.Helper()
	password, e := oauthRandom()
	if e != nil {
		t.Fatal(e)
	}
	t.Setenv("AUTOSHIP_ADMIN_USER", "admin")
	t.Setenv("AUTOSHIP_ADMIN_PASSWORD", password)
	t.Setenv("AUTOSHIP_LOCAL_TOKEN", "")
	t.Setenv("AUTOSHIP_CLOUD_MODE", "")
	t.Setenv("AUTOSHIP_SECURE_COOKIE", "")
	t.Setenv("AUTOSHIP_SMTP_HOST", "")
	t.Setenv("AUTOSHIP_SMTP_FROM", "")
	a, e := New(t.TempDir(), "")
	if e != nil {
		t.Fatal(e)
	}
	t.Cleanup(func() {
		_ = a.collab.close()
		oauthInstances.Lock()
		delete(oauthInstances.items, a)
		oauthInstances.Unlock()
	})
	mux := http.NewServeMux()
	a.registerCommercial(mux)
	a.registerOAuthAndProfile(mux)
	mux.HandleFunc("POST /api/login", a.login)
	login := doCommercialJSON(t, mux, "POST", "/api/login", map[string]any{"username": "admin", "password": password}, nil)
	oauthStatus(t, login, 200)
	return a, mux, login.Result().Cookies()
}
func oauthStatus(t *testing.T, r *httptest.ResponseRecorder, want int) {
	t.Helper()
	if r.Code != want {
		t.Fatalf("响应状态错误：期望 %d，实际 %d，响应 %s", want, r.Code, r.Body.String())
	}
}
func oauthSessionCookie(t *testing.T, r *httptest.ResponseRecorder) []*http.Cookie {
	t.Helper()
	for _, c := range r.Result().Cookies() {
		if c.Name == "autoship_session" && c.Value != "" {
			return []*http.Cookie{c}
		}
	}
	t.Fatalf("响应缺少登录会话：%s", r.Header().Get("Location"))
	return nil
}
func oauthCurrentUser(t *testing.T, a *App, cookies []*http.Cookie) User {
	t.Helper()
	req := httptest.NewRequest("GET", "/", nil)
	for _, c := range cookies {
		req.AddCookie(c)
	}
	u, ok := a.user(req)
	if !ok {
		t.Fatal("会话应有效")
	}
	u, ok = a.profileUser(u.ID)
	if !ok {
		t.Fatal("账户不存在")
	}
	return u
}

type oauthTestGrant struct{ Provider, Nonce, Challenge, Redirect, Subject, Email, Bad string }
type oauthTestProvider struct {
	t      *testing.T
	server *httptest.Server
	key    *rsa.PrivateKey
	secret string
	mu     sync.Mutex
	grants map[string]oauthTestGrant
	keys   atomic.Int32
}

func newOAuthTestProvider(t *testing.T) *oauthTestProvider {
	t.Helper()
	key, e := rsa.GenerateKey(rand.Reader, 2048)
	if e != nil {
		t.Fatal(e)
	}
	secret, e := oauthRandom()
	if e != nil {
		t.Fatal(e)
	}
	p := &oauthTestProvider{t: t, key: key, secret: secret, grants: map[string]oauthTestGrant{}}
	p.server = httptest.NewServer(http.HandlerFunc(p.serve))
	t.Cleanup(p.server.Close)
	return p
}
func (p *oauthTestProvider) config(name string) OAuthProviderConfig {
	return OAuthProviderConfig{Enabled: true, ClientID: "local-test-client", ClientSecret: p.secret, Issuer: p.server.URL, AuthorizeURL: p.server.URL + "/authorize", TokenURL: p.server.URL + "/token/" + name, UserinfoURL: p.server.URL + "/userinfo/" + name, JWKSURL: p.server.URL + "/jwks"}
}
func (p *oauthTestProvider) serve(w http.ResponseWriter, r *http.Request) {
	if r.URL.Path == "/jwks" {
		p.keys.Add(1)
		writeJSON(w, 200, map[string]any{"keys": []any{map[string]any{"kty": "RSA", "kid": "local-key", "use": "sig", "alg": "RS256", "n": base64.RawURLEncoding.EncodeToString(p.key.N.Bytes()), "e": base64.RawURLEncoding.EncodeToString(big.NewInt(int64(p.key.E)).Bytes())}}})
		return
	}
	code := ""
	if strings.HasPrefix(r.URL.Path, "/token/") {
		_ = r.ParseForm()
		code = r.Form.Get("code")
	} else {
		code = strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer local-")
	}
	p.mu.Lock()
	g, ok := p.grants[code]
	p.mu.Unlock()
	if !ok {
		http.Error(w, "无效的模拟授权码", 400)
		return
	}
	if strings.HasPrefix(r.URL.Path, "/token/") {
		if r.Form.Get("grant_type") != "authorization_code" || r.Form.Get("redirect_uri") != g.Redirect {
			p.t.Error("授权码请求参数错误")
			http.Error(w, "请求无效", 400)
			return
		}
		sum := sha256.Sum256([]byte(r.Form.Get("code_verifier")))
		if base64.RawURLEncoding.EncodeToString(sum[:]) != g.Challenge {
			p.t.Error("PKCE 校验失败")
			http.Error(w, "PKCE 校验失败", 400)
			return
		}
		if g.Provider == "nodeloc" {
			id, secret, ok := r.BasicAuth()
			if !ok || id != "local-test-client" || secret != p.secret {
				p.t.Error("NodeLoc 必须使用 HTTP Basic 客户端认证")
				http.Error(w, "客户端认证失败", 401)
				return
			}
		} else if r.Form.Get("client_id") != "local-test-client" || r.Form.Get("client_secret") != p.secret {
			p.t.Error("客户端表单认证失败")
			http.Error(w, "客户端认证失败", 401)
			return
		}
		result := map[string]any{"access_token": "local-" + code, "token_type": "Bearer"}
		if g.Provider != "github" {
			claims := map[string]any{"iss": p.server.URL, "sub": g.Subject, "aud": "local-test-client", "exp": time.Now().Add(time.Hour).Unix(), "nonce": g.Nonce}
			header := map[string]any{"alg": "RS256", "kid": "local-key"}
			switch g.Bad {
			case "nonce":
				claims["nonce"] = "不匹配的随机数"
			case "issuer":
				claims["iss"] = "https://invalid.example"
			case "audience":
				claims["aud"] = "另一客户端"
			case "expired":
				claims["exp"] = time.Now().Add(-time.Hour).Unix()
			case "algorithm":
				header["alg"] = "HS256"
			case "multiple":
				claims["aud"] = []string{"local-test-client", "another"}
				claims["azp"] = "local-test-client"
			}
			h, _ := json.Marshal(header)
			c, _ := json.Marshal(claims)
			content := base64.RawURLEncoding.EncodeToString(h) + "." + base64.RawURLEncoding.EncodeToString(c)
			sum := sha256.Sum256([]byte(content))
			sig, e := rsa.SignPKCS1v15(rand.Reader, p.key, crypto.SHA256, sum[:])
			if e != nil {
				p.t.Error(e)
				return
			}
			if g.Bad == "signature" {
				sig[0] ^= 1
			}
			result["id_token"] = content + "." + base64.RawURLEncoding.EncodeToString(sig)
		}
		writeJSON(w, 200, result)
		return
	}
	if strings.HasSuffix(r.URL.Path, "/emails") {
		writeJSON(w, 200, []any{map[string]any{"email": g.Email, "primary": true, "verified": true}})
		return
	}
	info := map[string]any{"name": "第三方测试用户", "preferred_username": "test-user", "email": g.Email, "email_verified": true, "picture": "https://example.com/avatar.png", "trust_level": 3, "tier_name": "黄金"}
	if g.Provider == "github" {
		info["id"] = g.Subject
		info["email"] = ""
		delete(info, "email_verified")
	} else {
		info["sub"] = g.Subject
		if g.Bad == "userinfo" {
			info["sub"] = "另一个身份"
		}
	}
	writeJSON(w, 200, info)
}
func (p *oauthTestProvider) save(t *testing.T, mux http.Handler, admin []*http.Cookie, names ...string) {
	t.Helper()
	cfg := OAuthConfig{Providers: map[string]OAuthProviderConfig{}}
	for _, name := range names {
		cfg.Providers[name] = p.config(name)
	}
	oauthStatus(t, doCommercialJSON(t, mux, "POST", "/api/admin/commercial/oauth", cfg, admin), 200)
}
func (p *oauthTestProvider) start(t *testing.T, mux http.Handler, name, intent, next, subject, email, bad string, cookies []*http.Cookie) (string, []*http.Cookie) {
	t.Helper()
	start := doCommercialJSON(t, mux, "GET", "/api/auth/oauth/"+name+"/start?"+url.Values{"intent": {intent}, "next": {next}}.Encode(), nil, cookies)
	oauthStatus(t, start, 302)
	location, e := url.Parse(start.Header().Get("Location"))
	if e != nil {
		t.Fatal(e)
	}
	q := location.Query()
	if q.Get("state") == "" || q.Get("nonce") == "" || q.Get("code_challenge") == "" || q.Get("code_challenge_method") != "S256" {
		t.Fatal("授权请求缺少 state、nonce 或 S256 PKCE")
	}
	code, e := oauthRandom()
	if e != nil {
		t.Fatal(e)
	}
	p.mu.Lock()
	p.grants[code] = oauthTestGrant{name, q.Get("nonce"), q.Get("code_challenge"), q.Get("redirect_uri"), subject, email, bad}
	p.mu.Unlock()
	all := append([]*http.Cookie{}, cookies...)
	for _, c := range start.Result().Cookies() {
		if strings.HasPrefix(c.Name, "opsdeck_oauth_") {
			if !c.HttpOnly || c.SameSite != http.SameSiteLaxMode || c.MaxAge != 600 {
				t.Fatal("授权状态 Cookie 安全属性错误")
			}
			all = append(all, c)
		}
	}
	return "/api/auth/oauth/" + name + "/callback?" + url.Values{"state": {q.Get("state")}, "code": {code}}.Encode(), all
}
func (p *oauthTestProvider) flow(t *testing.T, mux http.Handler, name, intent, next, subject, email, bad string, cookies []*http.Cookie) *httptest.ResponseRecorder {
	t.Helper()
	target, all := p.start(t, mux, name, intent, next, subject, email, bad, cookies)
	return doCommercialJSON(t, mux, "GET", target, nil, all)
}
func oauthRedirectError(t *testing.T, r *httptest.ResponseRecorder, contains string) {
	t.Helper()
	oauthStatus(t, r, 302)
	u, e := url.Parse(r.Header().Get("Location"))
	if e != nil || u.Path != "/console" || !strings.Contains(u.Query().Get("oauth_error"), contains) {
		t.Fatalf("错误回跳异常：%s", r.Header().Get("Location"))
	}
}

func TestOAuthConfigEncryptedMaskedAndGuides(t *testing.T) {
	a, mux, admin := oauthTestApp(t)
	p := newOAuthTestProvider(t)
	cfg := OAuthConfig{PublicBaseURL: "https://opsdeck.example.com/", Providers: map[string]OAuthProviderConfig{"nodeloc": p.config("nodeloc")}}
	rr := doCommercialJSON(t, mux, "POST", "/api/admin/commercial/oauth", cfg, admin)
	oauthStatus(t, rr, 200)
	if strings.Contains(rr.Body.String(), p.secret) || !strings.Contains(rr.Body.String(), `"hasSecret":true`) || !strings.Contains(rr.Body.String(), `"clientSecret":""`) {
		t.Fatal("接口必须脱敏客户端密钥")
	}
	var result struct {
		Providers map[string]struct {
			OAuthProviderConfig
			Guide struct {
				CallbackURL  string `json:"callbackUrl"`
				DefaultScope string `json:"defaultScope"`
			} `json:"guide"`
		}
	}
	if e := json.Unmarshal(rr.Body.Bytes(), &result); e != nil {
		t.Fatal(e)
	}
	if result.Providers["nodeloc"].Guide.CallbackURL != "https://opsdeck.example.com/api/auth/oauth/nodeloc/callback" || result.Providers["nodeloc"].Guide.DefaultScope != "openid profile email nodeloc.tier" {
		t.Fatal("回调指引或默认权限错误")
	}
	raw, e := os.ReadFile(filepath.Join(a.store.dir, "oauth-config.json"))
	if e != nil {
		t.Fatal(e)
	}
	if strings.Contains(string(raw), p.secret) {
		t.Fatal("落盘不得保存明文密钥")
	}
	var saved OAuthConfig
	if json.Unmarshal(raw, &saved) != nil {
		t.Fatal("配置无效")
	}
	cipher := saved.Providers["nodeloc"].ClientSecret
	plain, e := a.store.decryptString("oauth-nodeloc", cipher)
	if e != nil || plain != p.secret {
		t.Fatal("配置密钥不能正确解密")
	}
	pc := cfg.Providers["nodeloc"]
	pc.ClientSecret = ""
	cfg.Providers["nodeloc"] = pc
	oauthStatus(t, doCommercialJSON(t, mux, "POST", "/api/admin/commercial/oauth", cfg, admin), 200)
	if a.oauthState().Config.Providers["nodeloc"].ClientSecret != cipher {
		t.Fatal("空密钥应保留旧密文")
	}
	bad := OAuthConfig{Providers: map[string]OAuthProviderConfig{"google": {Enabled: true, ClientID: "client"}}}
	oauthStatus(t, doCommercialJSON(t, mux, "POST", "/api/admin/commercial/oauth", bad, admin), 400)
	oauthStatus(t, doCommercialJSON(t, mux, "GET", "/api/admin/commercial/oauth", nil, nil), 401)
	public := doCommercialJSON(t, mux, "GET", "/api/auth/oauth/providers", nil, nil)
	oauthStatus(t, public, 200)
	if strings.Contains(public.Body.String(), "clientId") || !strings.Contains(public.Body.String(), "nodeloc") {
		t.Fatal("公开平台列表无效")
	}
	defaults := oauthDefaults("nodeloc")
	if defaults.DiscoveryURL != "https://www.nodeloc.com/.well-known/openid-configuration" || defaults.AuthorizeURL != "https://www.nodeloc.com/oauth-provider/authorize" || defaults.TokenURL != "https://www.nodeloc.com/oauth-provider/token" || defaults.UserinfoURL != "https://www.nodeloc.com/oauth-provider/userinfo" || defaults.JWKSURL != "https://www.nodeloc.com/.well-known/jwks.json" || defaults.LogoutURL != "https://www.nodeloc.com/oauth-provider/logout" {
		t.Fatal("NodeLoc 官方端点不匹配")
	}
	// 新实例从磁盘恢复配置和密文，缓存不能跨实例串用。
	second := &App{store: a.store}
	if second.oauthState() == a.oauthState() || second.oauthState().Config.Providers["nodeloc"].ClientSecret != cipher {
		t.Fatal("实例隔离或配置恢复失败")
	}
	t.Cleanup(func() { oauthInstances.Lock(); delete(oauthInstances.items, second); oauthInstances.Unlock() })
}

func TestOAuthGitHubLoginCreationAndDeviceLimit(t *testing.T) {
	a, mux, admin := oauthTestApp(t)
	p := newOAuthTestProvider(t)
	p.save(t, mux, admin, "github")
	rr := p.flow(t, mux, "github", "login", "/console?tab=profile", "gh-user", "github@example.com", "", nil)
	oauthStatus(t, rr, 302)
	if rr.Header().Get("Location") != "/console?tab=profile" {
		t.Fatal("登录回跳错误")
	}
	cookies := oauthSessionCookie(t, rr)
	u := oauthCurrentUser(t, a, cookies)
	if u.PasswordHash != "" || u.Email != "github@example.com" || u.Role != "operator" || !usernamePattern.MatchString(u.Username) {
		t.Fatalf("新账号资料错误：%s", u.Username)
	}
	a.store.mu.RLock()
	sub, ok := a.store.state.Subscriptions[u.ID]
	a.store.mu.RUnlock()
	if !ok || sub.Plan != "free" || sub.Email != u.Email {
		t.Fatal("新账号订阅未初始化")
	}
	var n int
	if a.collab.db.QueryRow(`SELECT COUNT(*) FROM user_roles WHERE user_id=? AND role_id='role-ops'`, u.ID).Scan(&n) != nil || n != 1 {
		t.Fatal("运维角色未初始化")
	}
	if a.accountState(httptest.NewRequest("GET", "/", nil).Context(), u.ID) != "active" {
		t.Fatal("生命周期未激活")
	}
	again := p.flow(t, mux, "github", "login", "/console", "gh-user", "github@example.com", "", cookies)
	if oauthCurrentUser(t, a, oauthSessionCookie(t, again)).ID != u.ID {
		t.Fatal("重复登录应复用已绑定账号")
	}
	fresh := p.flow(t, mux, "github", "login", "/console", "gh-user", "github@example.com", "", nil)
	oauthSessionCookie(t, fresh)
	blocked := p.flow(t, mux, "github", "login", "/console", "gh-user", "github@example.com", "", nil)
	oauthRedirectError(t, blocked, "设备上限")
	// 相同的已验证邮箱也不能把不同第三方身份并入已有账户。
	separate := p.flow(t, mux, "github", "login", "//evil.example/path", "gh-other", "github@example.com", "", nil)
	if separate.Header().Get("Location") != "/console" {
		t.Fatal("外站 next 必须被拒绝")
	}
	other := oauthCurrentUser(t, a, oauthSessionCookie(t, separate))
	if other.ID == u.ID || other.Email != "" {
		t.Fatal("第三方邮箱冲突不得自动合并账户")
	}
}

func TestOAuthNodeLocOIDCPKCEAndValidation(t *testing.T) {
	a, mux, admin := oauthTestApp(t)
	p := newOAuthTestProvider(t)
	p.save(t, mux, admin, "nodeloc", "google")
	target, cookies := p.start(t, mux, "nodeloc", "login", "/console", "nl-subject", "nl@example.com", "", nil)
	missing := doCommercialJSON(t, mux, "GET", target, nil, nil)
	oauthRedirectError(t, missing, "授权状态")
	good := doCommercialJSON(t, mux, "GET", target, nil, cookies)
	u := oauthCurrentUser(t, a, oauthSessionCookie(t, good))
	state := a.oauthState()
	state.mu.Lock()
	b, ok := state.Bindings["nodeloc:"+p.server.URL+"|nl-subject"]
	state.mu.Unlock()
	if !ok || b.UserID != u.ID || b.TrustLevel != 3 || b.TierName != "黄金" || b.Nickname != "第三方测试用户" {
		t.Fatal("NodeLoc 唯一键或段位保存失败")
	}
	oauthRedirectError(t, doCommercialJSON(t, mux, "GET", target, nil, cookies), "授权状态")
	for _, bad := range []string{"nonce", "issuer", "audience", "expired", "signature", "algorithm", "userinfo"} {
		t.Run(bad, func(t *testing.T) {
			rr := p.flow(t, mux, "nodeloc", "login", "/console", "bad-"+bad, "bad@example.com", bad, nil)
			oauthRedirectError(t, rr, "")
			location, _ := url.Parse(rr.Header().Get("Location"))
			if location.Query().Get("oauth_error") == "" {
				t.Fatal("无效身份令牌必须被拒绝")
			}
		})
	}
	google := p.flow(t, mux, "google", "login", "/console", "google-subject", "google@example.com", "multiple", nil)
	oauthSessionCookie(t, google)
	if p.keys.Load() != 1 {
		t.Fatalf("JWKS 应命中内存缓存，实际请求 %d 次", p.keys.Load())
	}
	expiredTarget, expiredCookies := p.start(t, mux, "nodeloc", "login", "/console", "expired-state", "expired@example.com", "", nil)
	parsed, _ := url.Parse(expiredTarget)
	state.mu.Lock()
	entry := state.Pending[parsed.Query().Get("state")]
	entry.Expires = a.sessionNow().Add(-time.Second)
	state.Pending[parsed.Query().Get("state")] = entry
	state.mu.Unlock()
	oauthRedirectError(t, doCommercialJSON(t, mux, "GET", expiredTarget, nil, expiredCookies), "授权状态")
}

func TestOAuthBindDuplicateAndUnbindProtection(t *testing.T) {
	a, mux, admin := oauthTestApp(t)
	p := newOAuthTestProvider(t)
	p.save(t, mux, admin, "github", "nodeloc")
	login := p.flow(t, mux, "github", "login", "/console", "github-one", "one@example.com", "", nil)
	userCookies := oauthSessionCookie(t, login)
	u := oauthCurrentUser(t, a, userCookies)
	oauthStatus(t, doCommercialJSON(t, mux, "DELETE", "/api/account/oauth/github", nil, userCookies), 400)
	bound := p.flow(t, mux, "nodeloc", "bind", "/console?bound=1", "node-one", "node@example.com", "", userCookies)
	oauthStatus(t, bound, 302)
	if bound.Header().Get("Location") != "/console?bound=1" {
		t.Fatal("绑定应成功回跳")
	}
	duplicate := p.flow(t, mux, "nodeloc", "bind", "/console", "node-one", "node@example.com", "", admin)
	oauthRedirectError(t, duplicate, "已绑定其他用户")
	list := doCommercialJSON(t, mux, "GET", "/api/account/oauth/bindings", nil, userCookies)
	oauthStatus(t, list, 200)
	if !strings.Contains(list.Body.String(), `"canUnbind":true`) || !strings.Contains(list.Body.String(), `"tierName":"黄金"`) {
		t.Fatal("绑定状态不完整")
	}
	oauthStatus(t, doCommercialJSON(t, mux, "DELETE", "/api/account/oauth/github", nil, userCookies), 200)
	oauthStatus(t, doCommercialJSON(t, mux, "DELETE", "/api/account/oauth/nodeloc", nil, userCookies), 400)
	// 绑定必须保持开始授权时的登录用户，不能被切换为另一账户。
	target, all := p.start(t, mux, "github", "bind", "/console", "github-new", "new@example.com", "", userCookies)
	switched := append([]*http.Cookie{}, admin...)
	for _, c := range all {
		if strings.HasPrefix(c.Name, "opsdeck_oauth_") {
			switched = append(switched, c)
		}
	}
	oauthRedirectError(t, doCommercialJSON(t, mux, "GET", target, nil, switched), "登录身份已改变")
	password, e := oauthRandom()
	if e != nil {
		t.Fatal(e)
	}
	oauthStatus(t, doCommercialJSON(t, mux, "POST", "/api/account/password", map[string]any{"newPassword": password}, userCookies), 200)
	updated, _ := a.profileUser(u.ID)
	if updated.PasswordHash == "" {
		t.Fatal("无密码账号应能直接设置密码")
	}
	oauthStatus(t, doCommercialJSON(t, mux, "DELETE", "/api/account/oauth/nodeloc", nil, userCookies), 200)
}

func TestProfileNamePasswordAndSessionRefresh(t *testing.T) {
	a, mux, admin := oauthTestApp(t)
	u := oauthCurrentUser(t, a, admin)
	rr := doCommercialJSON(t, mux, "GET", "/api/account/profile", nil, admin)
	oauthStatus(t, rr, 200)
	if !strings.Contains(rr.Body.String(), `"hasPassword":true`) || !strings.Contains(rr.Body.String(), `"smtpConfigured":false`) {
		t.Fatal("个人资料标志错误")
	}
	oauthStatus(t, doCommercialJSON(t, mux, "POST", "/api/account/profile", map[string]any{"name": "测试显示姓名"}, admin), 200)
	updated, _ := a.profileUser(u.ID)
	if updated.Name != "测试显示姓名" {
		t.Fatal("姓名未保存")
	}
	oauthStatus(t, doCommercialJSON(t, mux, "POST", "/api/account/profile", map[string]any{"name": "错误\n姓名"}, admin), 400)
	newPassword, e := oauthRandom()
	if e != nil {
		t.Fatal(e)
	}
	oauthStatus(t, doCommercialJSON(t, mux, "POST", "/api/account/password", map[string]any{"currentPassword": "错误密码", "newPassword": newPassword}, admin), 400)
	oauthStatus(t, doCommercialJSON(t, mux, "POST", "/api/account/password", map[string]any{"newPassword": "short"}, admin), 400)
	// 给现有账号设置仅供测试的随机密码，再模拟另一设备与记住登录凭证。
	oldPassword, e := oauthRandom()
	if e != nil {
		t.Fatal(e)
	}
	hash, e := bcryptTestHash(oldPassword)
	if e != nil {
		t.Fatal(e)
	}
	a.store.mu.Lock()
	for i := range a.store.state.Users {
		if a.store.state.Users[i].ID == u.ID {
			a.store.state.Users[i].PasswordHash = hash
		}
	}
	a.store.mu.Unlock()
	a.mu.Lock()
	for key, s := range a.sessions {
		if s.User.ID == u.ID {
			s.PasswordMark = passwordMark(hash)
			a.sessions[key] = s
		}
	}
	other, e := oauthRandom()
	if e != nil {
		t.Fatal(e)
	}
	a.sessions[sessionKey(other)] = session{User: u, Expires: a.sessionNow().Add(time.Hour), PasswordMark: passwordMark(hash)}
	remember, e := oauthRandom()
	if e != nil {
		t.Fatal(e)
	}
	a.sessions[sessionKey(remember)] = session{User: u, Expires: a.sessionNow().Add(time.Hour), PasswordMark: passwordMark(hash), Kind: "remember"}
	a.mu.Unlock()
	changed := doCommercialJSON(t, mux, "POST", "/api/account/password", map[string]any{"currentPassword": oldPassword, "newPassword": newPassword}, admin)
	oauthStatus(t, changed, 200)
	oauthCurrentUser(t, a, admin)
	oauthStatus(t, doCommercialJSON(t, mux, "GET", "/api/account/profile", nil, []*http.Cookie{{Name: "autoship_session", Value: other}}), 401)
	a.mu.Lock()
	_, exists := a.sessions[sessionKey(remember)]
	a.mu.Unlock()
	if exists {
		t.Fatal("修改密码应撤销其他记住登录会话")
	}
	oauthStatus(t, doCommercialJSON(t, mux, "GET", "/api/account/profile", nil, nil), 401)
}

func TestProfileEmailBindingAndChange(t *testing.T) {
	a, mux, admin := oauthTestApp(t)
	u := oauthCurrentUser(t, a, admin)
	now := a.sessionNow()
	a.now = func() time.Time { return now }
	codes := map[string]string{}
	pattern := regexp.MustCompile(`[0-9]{6}`)
	a.emailSender = func(_ resolvedSMTP, to, subject, body string) error { codes[to] = pattern.FindString(body); return nil }
	oauthStatus(t, doCommercialJSON(t, mux, "POST", "/api/account/email/send-code", map[string]any{"purpose": "bind_email", "email": "first@example.com"}, admin), 503)
	a.store.mu.Lock()
	a.store.state.SMTPConfig = &SMTPConfig{Host: "smtp.example.com", From: "sender@example.com", Port: 587}
	a.store.mu.Unlock()
	send := func(purpose, email string, want int) {
		t.Helper()
		oauthStatus(t, doCommercialJSON(t, mux, "POST", "/api/account/email/send-code", map[string]any{"purpose": purpose, "email": email}, admin), want)
	}
	send("bind_email", "first@example.com", 200)
	send("bind_email", "first@example.com", 429)
	oauthStatus(t, doCommercialJSON(t, mux, "POST", "/api/account/email/bind", map[string]any{"email": "first@example.com", "code": "错误"}, admin), 400)
	oauthStatus(t, doCommercialJSON(t, mux, "POST", "/api/account/email/bind", map[string]any{"email": "first@example.com", "code": codes["first@example.com"]}, admin), 200)
	updated, _ := a.profileUser(u.ID)
	if updated.Email != "first@example.com" || a.store.state.Subscriptions[u.ID].Email != updated.Email {
		t.Fatal("绑定邮箱必须同步订阅")
	}
	oauthStatus(t, doCommercialJSON(t, mux, "POST", "/api/account/email/bind", map[string]any{"email": "other@example.com", "code": "invalid"}, admin), 400)
	send("change_email_old", "someone@example.com", 400)
	send("change_email_old", "first@example.com", 200)
	send("change_email_new", "second@example.com", 200)
	oauthStatus(t, doCommercialJSON(t, mux, "POST", "/api/account/email/change", map[string]any{"email": "second@example.com", "oldCode": "错误", "newCode": codes["second@example.com"]}, admin), 400)
	oauthStatus(t, doCommercialJSON(t, mux, "POST", "/api/account/email/change", map[string]any{"newEmail": "second@example.com", "oldCode": codes["first@example.com"], "newCode": codes["second@example.com"]}, admin), 200)
	password, e := oauthRandom()
	if e != nil {
		t.Fatal(e)
	}
	hash, e := bcryptTestHash(password)
	if e != nil {
		t.Fatal(e)
	}
	a.store.mu.Lock()
	for i := range a.store.state.Users {
		if a.store.state.Users[i].ID == u.ID {
			a.store.state.Users[i].PasswordHash = hash
		}
	}
	a.store.mu.Unlock()
	a.mu.Lock()
	for k, s := range a.sessions {
		if s.User.ID == u.ID {
			s.PasswordMark = passwordMark(hash)
			a.sessions[k] = s
		}
	}
	a.mu.Unlock()
	send("change_email_new", "third@example.com", 200)
	oauthStatus(t, doCommercialJSON(t, mux, "POST", "/api/account/email/change", map[string]any{"email": "third@example.com", "currentPassword": "错误", "newCode": codes["third@example.com"]}, admin), 400)
	oauthStatus(t, doCommercialJSON(t, mux, "POST", "/api/account/email/change", map[string]any{"email": "third@example.com", "currentPassword": password, "newCode": codes["third@example.com"]}, admin), 200)
	updated, _ = a.profileUser(u.ID)
	if updated.Email != "third@example.com" || a.store.state.Subscriptions[u.ID].Email != updated.Email {
		t.Fatal("换绑必须原子同步账户和订阅")
	}
	// 错误次数耗尽，即便随后提交正确值也不能复用。
	send("change_email_new", "attempts@example.com", 200)
	for i := 0; i < 5; i++ {
		oauthStatus(t, doCommercialJSON(t, mux, "POST", "/api/account/email/change", map[string]any{"email": "attempts@example.com", "currentPassword": password, "newCode": "错误"}, admin), 400)
	}
	oauthStatus(t, doCommercialJSON(t, mux, "POST", "/api/account/email/change", map[string]any{"email": "attempts@example.com", "currentPassword": password, "newCode": codes["attempts@example.com"]}, admin), 400)
	now = now.Add(61 * time.Second)
	send("change_email_new", "attempts@example.com", 200)
	now = now.Add(11 * time.Minute)
	oauthStatus(t, doCommercialJSON(t, mux, "POST", "/api/account/email/change", map[string]any{"email": "attempts@example.com", "currentPassword": password, "newCode": codes["attempts@example.com"]}, admin), 400)
}

func TestOAuthCreationFailureRollsBack(t *testing.T) {
	a, mux, admin := oauthTestApp(t)
	p := newOAuthTestProvider(t)
	p.save(t, mux, admin, "github")
	before := len(a.store.state.Users)
	path := filepath.Join(a.store.dir, "oauth-bindings.json")
	if err := os.Mkdir(path, 0700); err != nil {
		t.Fatal(err)
	}
	failed := p.flow(t, mux, "github", "login", "/console", "rollback-subject", "rollback@example.com", "", nil)
	oauthRedirectError(t, failed, "初始化失败")
	if len(a.store.state.Users) != before || len(a.oauthState().Bindings) != 0 {
		t.Fatal("绑定落盘失败必须回滚账户与绑定")
	}
	var count int
	if err := a.collab.db.QueryRow(`SELECT COUNT(*) FROM user_roles WHERE assigned_by='oauth-register'`).Scan(&count); err != nil || count != 0 {
		t.Fatal("绑定落盘失败必须回滚角色及生命周期")
	}
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	retry := p.flow(t, mux, "github", "login", "/console", "rollback-subject", "rollback@example.com", "", nil)
	oauthSessionCookie(t, retry)
	if len(a.store.state.Users) != before+1 {
		t.Fatal("失败重试不应留下孤立账户")
	}
}

func TestProfileEmailOwnershipUniquenessAndSaveFailure(t *testing.T) {
	a, mux, admin := oauthTestApp(t)
	p := newOAuthTestProvider(t)
	p.save(t, mux, admin, "github")
	login := p.flow(t, mux, "github", "login", "/console", "email-binding-user", "", "", nil)
	other := oauthSessionCookie(t, login)
	u := oauthCurrentUser(t, a, other)
	a.store.mu.Lock()
	a.store.state.SMTPConfig = &SMTPConfig{Host: "smtp.example.com", From: "sender@example.com", Port: 587}
	a.store.mu.Unlock()
	pattern := regexp.MustCompile(`[0-9]{6}`)
	var sent []string
	a.emailSender = func(_ resolvedSMTP, _, _, body string) error {
		sent = append(sent, pattern.FindString(body))
		return nil
	}
	request := map[string]any{"email": "unique@example.com", "purpose": "bind_email"}
	oauthStatus(t, doCommercialJSON(t, mux, "POST", "/api/account/email/send-code", request, admin), 200)
	adminCode := sent[len(sent)-1]
	// 验证码属于发起验证的账户，不能被其他登录账户拿去绑定。
	oauthStatus(t, doCommercialJSON(t, mux, "POST", "/api/account/email/bind", map[string]any{"email": "unique@example.com", "code": adminCode}, other), 400)
	oauthStatus(t, doCommercialJSON(t, mux, "POST", "/api/account/email/bind", map[string]any{"email": "unique@example.com", "code": adminCode}, admin), 200)
	oauthStatus(t, doCommercialJSON(t, mux, "POST", "/api/account/email/send-code", map[string]any{"email": "UNIQUE@example.com", "purpose": "bind_email"}, other), 409)
	oauthStatus(t, doCommercialJSON(t, mux, "POST", "/api/account/email/send-code", map[string]any{"email": "available@example.com", "purpose": "bind_email"}, other), 200)
	code := sent[len(sent)-1]
	// 仅将本测试的临时数据目录指向不存在的子目录，模拟账户持久化失败。
	directory := a.store.dir
	a.store.dir = filepath.Join(directory, "missing-test-directory")
	oauthStatus(t, doCommercialJSON(t, mux, "POST", "/api/account/email/bind", map[string]any{"email": "available@example.com", "code": code}, other), 500)
	a.store.dir = directory
	stored, _ := a.profileUser(u.ID)
	if stored.Email != "" || a.store.state.Subscriptions[u.ID].Email != "" {
		t.Fatal("保存失败不得残留邮箱修改")
	}
	oauthStatus(t, doCommercialJSON(t, mux, "POST", "/api/account/email/bind", map[string]any{"email": "available@example.com", "code": code}, other), 200)
}
