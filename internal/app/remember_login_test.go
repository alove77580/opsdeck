// 作者：Lethe；创建日期：2026-11-11。
package app

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func deviceRequest(t *testing.T, a *App, method, endpoint, agent string, body any, cookies ...*http.Cookie) *httptest.ResponseRecorder {
	t.Helper()
	raw, _ := json.Marshal(body)
	r := httptest.NewRequest(method, endpoint, bytes.NewReader(raw))
	r.Header.Set("X-AutoShip-Request", "1")
	r.Header.Set("User-Agent", agent)
	for _, c := range cookies {
		if c != nil {
			r.AddCookie(c)
		}
	}
	w := httptest.NewRecorder()
	a.Handler().ServeHTTP(w, r)
	return w
}
func responseCookie(t *testing.T, w *httptest.ResponseRecorder, name string) *http.Cookie {
	t.Helper()
	for _, c := range w.Result().Cookies() {
		if c.Name == name {
			return c
		}
	}
	t.Fatalf("响应缺少 Cookie %s：%d %s", name, w.Code, w.Body.String())
	return nil
}
func TestDesktopFixedThirtyDaySession(t *testing.T) {
	a := testApp(t)
	start := time.Now().UTC().Truncate(time.Second)
	a.now = func() time.Time { return start }
	req := httptest.NewRequest("POST", "/api/login", bytes.NewReader([]byte(`{"username":"admin","password":"test-only-initial-password"}`)))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-AutoShip-Request", "1")
	req.Header.Set("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64)")
	req.Header.Set("X-OpsDeck-Client", "desktop")
	w := httptest.NewRecorder()
	a.Handler().ServeHTTP(w, req)
	if w.Code != 200 {
		t.Fatal(w.Code, w.Body.String())
	}
	c := responseCookie(t, w, "autoship_session")
	if c.MaxAge != 30*24*3600 || !c.Expires.Equal(start.Add(rememberedTTL)) {
		t.Fatal("Windows 会话不是固定三十天", c)
	}
	a = reopenApp(t, a)
	a.now = func() time.Time { return start.Add(rememberedTTL - time.Second) }
	if w = deviceRequest(t, a, "GET", "/api/me", "", nil, c); w.Code != 200 {
		t.Fatal("三十天内或重启后提前失效", w.Code)
	}
	if a.sessions[sessionKey(c.Value)].Expires != start.Add(rememberedTTL) {
		t.Fatal("业务访问滑动延长了会话")
	}
	a.now = func() time.Time { return start.Add(rememberedTTL) }
	if w = deviceRequest(t, a, "GET", "/api/me", "", nil, c); w.Code != 401 {
		t.Fatal("三十天边界仍可访问", w.Code)
	}
}
func TestRememberedLoginDoesNotStorePasswordOrExtendDeadline(t *testing.T) {
	a := testApp(t)
	start := time.Now().UTC().Truncate(time.Second)
	a.now = func() time.Time { return start }
	w := deviceRequest(t, a, "POST", "/api/login", "browser", map[string]any{"username": "admin", "password": "test-only-initial-password", "remember": true})
	remember := responseCookie(t, w, "autoship_remember")
	login := responseCookie(t, w, "autoship_session")
	if !remember.HttpOnly || remember.SameSite != http.SameSiteStrictMode || remember.MaxAge != 30*24*3600 {
		t.Fatal("设备凭证缺少 Cookie 保护")
	}
	raw := readFile(t, a.sessionsPath())
	for _, secret := range []string{remember.Value, login.Value, "test-only-initial-password"} {
		if strings.Contains(raw, secret) {
			t.Fatal("会话文件泄露凭据")
		}
	}
	a = reopenApp(t, a)
	a.now = func() time.Time { return start.Add(2 * 24 * time.Hour) }
	w = deviceRequest(t, a, "GET", "/api/login/remembered", "browser", nil, remember)
	if w.Code != 200 || !strings.Contains(w.Body.String(), `"username":"admin"`) {
		t.Fatal("重启后未恢复记住状态", w.Body.String())
	}
	w = deviceRequest(t, a, "POST", "/api/login", "browser", map[string]any{"username": "admin", "password": "", "remember": true, "useRemembered": true}, remember)
	if w.Code != 200 {
		t.Fatal(w.Code, w.Body.String())
	}
	renewed := responseCookie(t, w, "autoship_session")
	if !renewed.Expires.Equal(start.Add(rememberedTTL)) {
		t.Fatal("使用设备凭证延长了三十天边界")
	}
	a.now = func() time.Time { return start.Add(rememberedTTL) }
	w = deviceRequest(t, a, "POST", "/api/login", "browser", map[string]any{"username": "admin", "remember": true, "useRemembered": true}, remember)
	if w.Code != 401 {
		t.Fatal("过期凭证仍能登录", w.Code)
	}
}
func TestRememberCredentialIsolationForgetAndPasswordReset(t *testing.T) {
	a := testApp(t)
	login := func() (*http.Cookie, *http.Cookie) {
		w := deviceRequest(t, a, "POST", "/api/login", "browser", map[string]any{"username": "admin", "password": "test-only-initial-password", "remember": true})
		return responseCookie(t, w, "autoship_remember"), responseCookie(t, w, "autoship_session")
	}
	remember, normal := login()
	w := deviceRequest(t, a, "POST", "/api/login", "", map[string]any{"username": "other", "remember": true, "useRemembered": true}, remember)
	if w.Code != 401 {
		t.Fatal("设备凭证可用于其他账号")
	}
	fakeSession := &http.Cookie{Name: "autoship_session", Value: remember.Value}
	if w = deviceRequest(t, a, "GET", "/api/me", "", nil, fakeSession); w.Code != 401 {
		t.Fatal("设备凭证被当成业务会话")
	}
	remember, _ = login()
	if w = deviceRequest(t, a, "POST", "/api/login/forget", "", nil, remember); w.Code != 200 {
		t.Fatal(w.Code)
	}
	w = deviceRequest(t, a, "POST", "/api/login", "", map[string]any{"username": "admin", "remember": true, "useRemembered": true}, remember)
	if w.Code != 401 {
		t.Fatal("清除后凭证仍可登录")
	}
	remember, _ = login()
	a.store.mu.Lock()
	a.store.state.Users[0].PasswordHash += "changed"
	a.store.mu.Unlock()
	w = deviceRequest(t, a, "POST", "/api/login", "", map[string]any{"username": "admin", "remember": true, "useRemembered": true}, remember)
	if w.Code != 401 {
		t.Fatal("改密后设备凭证仍有效")
	}
	if w = deviceRequest(t, a, "GET", "/api/me", "", nil, normal); w.Code != 401 {
		t.Fatal("改密后会话仍有效")
	}
}
func TestBrowserWithoutRememberKeepsShortSession(t *testing.T) {
	a := testApp(t)
	w := deviceRequest(t, a, "POST", "/api/login", "browser", map[string]any{"username": "admin", "password": "test-only-initial-password"})
	c := responseCookie(t, w, "autoship_session")
	if c.MaxAge > int(sessionTTL/time.Second) || c.MaxAge < int(sessionTTL/time.Second)-1 {
		t.Fatal("未记住的浏览器会话被延长")
	}
}
