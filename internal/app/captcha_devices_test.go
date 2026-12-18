// 作者：Lethe；创建日期：2026-12-18。
// 验证内置图形验证码、Cloudflare Turnstile 校验，以及个人控制台设备/服务器管理接口。
package app

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

func TestCaptchaBuiltinLogin(t *testing.T) {
	t.Setenv("AUTOSHIP_ADMIN_PASSWORD", "test-pass-placeholder-1234")
	t.Setenv("AUTOSHIP_CAPTCHA_PROVIDER", "builtin")
	a, err := New(t.TempDir(), "")
	if err != nil {
		t.Fatal(err)
	}
	defer a.Close()
	h := a.Handler()

	// 1. 不带验证码登录应返回 400
	req := httptest.NewRequest(http.MethodPost, "/api/login", bytes.NewBufferString(`{"username":"admin","password":"wrong"}`))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-AutoShip-Request", "1")
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != 400 {
		t.Fatalf("未传图形验证码期望 400，实际 %d: %s", rec.Code, rec.Body.String())
	}

	// 2. 获取图形验证码
	cReq := httptest.NewRequest(http.MethodGet, "/api/auth/captcha", nil)
	cRec := httptest.NewRecorder()
	h.ServeHTTP(cRec, cReq)
	if cRec.Code != 200 {
		t.Fatalf("获取图形验证码失败: %d %s", cRec.Code, cRec.Body.String())
	}
	var cResp struct {
		Provider string `json:"provider"`
		ID       string `json:"id"`
		Image    string `json:"image"`
	}
	if err := json.Unmarshal(cRec.Body.Bytes(), &cResp); err != nil {
		t.Fatal(err)
	}
	if cResp.Provider != "builtin" || cResp.ID == "" || cResp.Image == "" {
		t.Fatalf("图形验证码响应不完整: %+v", cResp)
	}

	// 取出服务端答案并验证通过（随后进入密码核对返回 401，证明验证码已过关）
	a.publicMeta().mu.Lock()
	answer := a.publicMeta().captchas[cResp.ID].Answer
	a.publicMeta().mu.Unlock()
	if len(answer) != 4 {
		t.Fatalf("期望 4 位验证码答案，实际 %q", answer)
	}

	body, _ := json.Marshal(map[string]any{
		"username":    "admin",
		"password":    "definitely-wrong-pass",
		"captchaId":   cResp.ID,
		"captchaCode": answer,
	})
	req2 := httptest.NewRequest(http.MethodPost, "/api/login", bytes.NewReader(body))
	req2.Header.Set("Content-Type", "application/json")
	req2.Header.Set("X-AutoShip-Request", "1")
	rec2 := httptest.NewRecorder()
	h.ServeHTTP(rec2, req2)
	if rec2.Code != 401 {
		t.Fatalf("正确验证码+错误密码期望进入密码校验 401，实际 %d: %s", rec2.Code, rec2.Body.String())
	}

	// 3. 同一验证码重放应失败（返回 400）
	req3 := httptest.NewRequest(http.MethodPost, "/api/login", bytes.NewReader(body))
	req3.Header.Set("Content-Type", "application/json")
	req3.Header.Set("X-AutoShip-Request", "1")
	rec3 := httptest.NewRecorder()
	h.ServeHTTP(rec3, req3)
	if rec3.Code != 400 {
		t.Fatalf("重复使用已核销验证码期望 400，实际 %d: %s", rec3.Code, rec3.Body.String())
	}
}

func TestCaptchaTurnstileVerify(t *testing.T) {
	mockCF := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = r.ParseForm()
		ok := r.FormValue("response") == "valid-cf-token" && r.FormValue("secret") == "test-secret"
		_ = json.NewEncoder(w).Encode(map[string]bool{"success": ok})
	}))
	defer mockCF.Close()

	t.Setenv("AUTOSHIP_ADMIN_PASSWORD", "test-pass-placeholder-1234")
	t.Setenv("AUTOSHIP_CAPTCHA_PROVIDER", "turnstile")
	t.Setenv("AUTOSHIP_TURNSTILE_SITE_KEY", "test-site-key")
	t.Setenv("AUTOSHIP_TURNSTILE_SECRET_KEY", "test-secret")
	t.Setenv("AUTOSHIP_TURNSTILE_VERIFY_URL", mockCF.URL)

	a, err := New(t.TempDir(), "")
	if err != nil {
		t.Fatal(err)
	}
	defer a.Close()
	h := a.Handler()

	// 无效 token -> 400
	req := httptest.NewRequest(http.MethodPost, "/api/login", bytes.NewBufferString(`{"username":"admin","password":"x","turnstileToken":"bad"}`))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-AutoShip-Request", "1")
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != 400 {
		t.Fatalf("无效 Turnstile token 期望 400，实际 %d", rec.Code)
	}

	// 有效 token -> 进入密码校验 401
	req2 := httptest.NewRequest(http.MethodPost, "/api/login", bytes.NewBufferString(`{"username":"admin","password":"x","turnstileToken":"valid-cf-token"}`))
	req2.Header.Set("Content-Type", "application/json")
	req2.Header.Set("X-AutoShip-Request", "1")
	rec2 := httptest.NewRecorder()
	h.ServeHTTP(rec2, req2)
	if rec2.Code != 401 {
		t.Fatalf("有效 Turnstile token 期望进入密码校验 401，实际 %d: %s", rec2.Code, rec2.Body.String())
	}
}

func TestAccountDevicesAndServersAPI(t *testing.T) {
	t.Setenv("AUTOSHIP_ADMIN_PASSWORD", "test-pass-placeholder-1234")
	a, err := New(t.TempDir(), "")
	if err != nil {
		t.Fatal(err)
	}
	defer a.Close()
	h := a.Handler()

	// 准备两个会话：当前浏览器会话 + 另一台桌面端会话
	u := a.store.state.Users[0]
	now := a.sessionNow()
	webToken := newID() + newID()
	desktopToken := newID() + newID()
	a.mu.Lock()
	a.sessions[sessionKey(webToken)] = session{
		User: u, Expires: now.Add(sessionTTL), PasswordMark: passwordMark(u.PasswordHash),
		Device: sessionDeviceMeta{DeviceName: "Windows · Chrome", ClientType: "web", Platform: "Windows", Arch: "x64", LastActive: now},
	}
	a.sessions[sessionKey(desktopToken)] = session{
		User: u, Expires: now.Add(sessionTTL), PasswordMark: passwordMark(u.PasswordHash),
		Device: sessionDeviceMeta{DeviceName: "Workstation-Mac", ClientType: "desktop", Platform: "macOS", Arch: "arm64", AppVersion: "0.2.57", LastActive: now.Add(-time.Hour)},
	}
	a.mu.Unlock()

	// 查询设备列表
	req := httptest.NewRequest(http.MethodGet, "/api/account/devices", nil)
	req.AddCookie(&http.Cookie{Name: "autoship_session", Value: webToken})
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != 200 {
		t.Fatalf("获取设备列表失败: %d %s", rec.Code, rec.Body.String())
	}
	var devResp struct {
		Devices    []accountDeviceItem `json:"devices"`
		Used       int                 `json:"used"`
		MaxDevices int                 `json:"maxDevices"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &devResp); err != nil {
		t.Fatal(err)
	}
	if devResp.Used != 2 || len(devResp.Devices) != 2 {
		t.Fatalf("期望 2 台活跃设备，实际 %+v", devResp)
	}

	// 远程登出另一台桌面端设备
	otherID := ""
	for _, d := range devResp.Devices {
		if !d.Current {
			otherID = d.ID
		}
	}
	if otherID == "" {
		t.Fatal("未找到非当前设备")
	}
	loReq := httptest.NewRequest(http.MethodPost, "/api/account/devices/"+otherID+"/logout", nil)
	loReq.Header.Set("X-AutoShip-Request", "1")
	loReq.AddCookie(&http.Cookie{Name: "autoship_session", Value: webToken})
	loRec := httptest.NewRecorder()
	h.ServeHTTP(loRec, loReq)
	if loRec.Code != 200 {
		t.Fatalf("远程登出设备失败: %d %s", loRec.Code, loRec.Body.String())
	}

	// 再次查询应只剩 1 台
	req2 := httptest.NewRequest(http.MethodGet, "/api/account/devices", nil)
	req2.AddCookie(&http.Cookie{Name: "autoship_session", Value: webToken})
	rec2 := httptest.NewRecorder()
	h.ServeHTTP(rec2, req2)
	var devResp2 struct {
		Used int `json:"used"`
	}
	_ = json.Unmarshal(rec2.Body.Bytes(), &devResp2)
	if devResp2.Used != 1 {
		t.Fatalf("登出后期望剩余 1 台设备，实际 %d", devResp2.Used)
	}

	// 查询服务器列表
	srvReq := httptest.NewRequest(http.MethodGet, "/api/account/servers", nil)
	srvReq.AddCookie(&http.Cookie{Name: "autoship_session", Value: webToken})
	srvRec := httptest.NewRecorder()
	h.ServeHTTP(srvRec, srvReq)
	if srvRec.Code != 200 {
		t.Fatalf("获取服务器列表失败: %d %s", srvRec.Code, srvRec.Body.String())
	}

	// 管理后台保存 Cloudflare Turnstile 配置并验证立即生效且 Secret 不回传
	saveReq := httptest.NewRequest(http.MethodPost, "/api/admin/commercial/captcha", bytes.NewBufferString(`{"provider":"turnstile","turnstileSiteKey":"site-abc","turnstileSecret":"secret-xyz"}`))
	saveReq.Header.Set("Content-Type", "application/json")
	saveReq.Header.Set("X-AutoShip-Request", "1")
	saveReq.AddCookie(&http.Cookie{Name: "autoship_session", Value: webToken})
	saveRec := httptest.NewRecorder()
	h.ServeHTTP(saveRec, saveReq)
	if saveRec.Code != 200 {
		t.Fatalf("保存人机验证配置失败: %d %s", saveRec.Code, saveRec.Body.String())
	}
	if bytes.Contains(saveRec.Body.Bytes(), []byte("secret-xyz")) {
		t.Fatalf("接口不应回传明文 Turnstile Secret: %s", saveRec.Body.String())
	}

	pubReq := httptest.NewRequest(http.MethodGet, "/api/cloud/public-info", nil)
	pubRec := httptest.NewRecorder()
	h.ServeHTTP(pubRec, pubReq)
	var pubResp struct {
		CaptchaProvider  string `json:"captchaProvider"`
		TurnstileSiteKey string `json:"turnstileSiteKey"`
	}
	_ = json.Unmarshal(pubRec.Body.Bytes(), &pubResp)
	if pubResp.CaptchaProvider != "turnstile" || pubResp.TurnstileSiteKey != "site-abc" {
		t.Fatalf("公开接口未立即生效管理后台配置: %+v", pubResp)
	}
}
