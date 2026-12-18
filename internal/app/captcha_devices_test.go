// 作者：Lethe；创建日期：2026-12-18。
// 验证内置图形验证码、Cloudflare Turnstile 校验，以及个人控制台设备/服务器管理接口。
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

func TestDesktopTurnstileFallbackToBuiltinCaptcha(t *testing.T) {
	t.Setenv("AUTOSHIP_ADMIN_PASSWORD", "test-pass-placeholder-1234")
	t.Setenv("AUTOSHIP_CAPTCHA_PROVIDER", "turnstile")
	t.Setenv("AUTOSHIP_TURNSTILE_SITE_KEY", "site-key-desktop")
	t.Setenv("AUTOSHIP_TURNSTILE_SECRET_KEY", "secret-key-desktop")

	a, err := New(t.TempDir(), "")
	if err != nil {
		t.Fatal(err)
	}
	defer a.Close()
	h := a.Handler()

	// 桌面端请求验证码接口，应自动降级为内置 SVG 图形验证码
	capReq := httptest.NewRequest(http.MethodGet, "/api/auth/captcha?client=desktop", nil)
	capReq.Header.Set("X-OpsDeck-Client", "desktop")
	capRec := httptest.NewRecorder()
	h.ServeHTTP(capRec, capReq)
	if capRec.Code != 200 {
		t.Fatalf("桌面端获取验证码失败: %d %s", capRec.Code, capRec.Body.String())
	}
	var capResp struct {
		Provider string `json:"provider"`
		ID       string `json:"id"`
		Image    string `json:"image"`
	}
	if err := json.Unmarshal(capRec.Body.Bytes(), &capResp); err != nil {
		t.Fatal(err)
	}
	if capResp.Provider != "builtin" || capResp.ID == "" || !strings.HasPrefix(capResp.Image, "data:image/svg+xml;base64,") {
		t.Fatalf("桌面端在 Turnstile 模式下应自动降级为内置图形验证码，实际: %+v", capResp)
	}

	// 取出答案模拟桌面端登录
	a.publicMeta().mu.Lock()
	answer := a.publicMeta().captchas[capResp.ID].Answer
	a.publicMeta().mu.Unlock()

	body, _ := json.Marshal(map[string]any{
		"username":    "admin",
		"password":    "test-pass-placeholder-1234",
		"captchaId":   capResp.ID,
		"captchaCode": answer,
	})
	loginReq := httptest.NewRequest(http.MethodPost, "/api/login", bytes.NewReader(body))
	loginReq.Header.Set("Content-Type", "application/json")
	loginReq.Header.Set("X-AutoShip-Request", "1")
	loginReq.Header.Set("X-OpsDeck-Client", "desktop")
	loginRec := httptest.NewRecorder()
	h.ServeHTTP(loginRec, loginReq)
	if loginRec.Code != 200 {
		t.Fatalf("桌面端使用降级图形验证码登录失败: %d %s", loginRec.Code, loginRec.Body.String())
	}
}

func TestDeviceAndServerQuotaEnforcement(t *testing.T) {
	t.Setenv("AUTOSHIP_ADMIN_PASSWORD", "test-pass-placeholder-1234")
	t.Setenv("AUTOSHIP_CLOUD_MODE", "true")
	t.Setenv("AUTOSHIP_CAPTCHA_PROVIDER", "off")
	a, err := New(t.TempDir(), "")
	if err != nil {
		t.Fatal(err)
	}
	defer a.Close()
	h := a.Handler()

	doLogin := func(ua string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodPost, "/api/login", bytes.NewBufferString(`{"username":"admin","password":"test-pass-placeholder-1234"}`))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("X-AutoShip-Request", "1")
		req.Header.Set("User-Agent", ua)
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		return rec
	}

	// 免费版默认最多 2 台设备
	r1 := doLogin("Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130.0.0.0")
	if r1.Code != 200 {
		t.Fatalf("第 1 台设备登录应成功: %d %s", r1.Code, r1.Body.String())
	}
	var token1 string
	for _, c := range r1.Result().Cookies() {
		if c.Name == "autoship_session" {
			token1 = c.Value
		}
	}

	r2 := doLogin("OpsDeckDesktop/1.4.0 (Windows x64)")
	if r2.Code != 200 {
		t.Fatalf("第 2 台设备登录应成功: %d %s", r2.Code, r2.Body.String())
	}

	// 第 3 台设备应触发 DEVICE_LIMIT_REACHED 拦截
	r3 := doLogin("Mozilla/5.0 (Macintosh; Intel Mac OS X) Safari/605.1")
	if r3.Code != 403 || !strings.Contains(r3.Body.String(), "DEVICE_LIMIT_REACHED") {
		t.Fatalf("第 3 台设备应被 403 DEVICE_LIMIT_REACHED 拦截，实际: %d %s", r3.Code, r3.Body.String())
	}

	// 免费版服务器上限 5 台，新增第 6 台应被拦截
	for i := 1; i <= 5; i++ {
		payload := map[string]any{
			"name":        "srv-" + string(rune('0'+i)),
			"host":        "10.0.0." + string(rune('0'+i)),
			"port":        22,
			"username":    "root",
			"password":    "test-ssh-placeholder",
			"fingerprint": "SHA256:testfingerprint" + string(rune('0'+i)),
		}
		raw, _ := json.Marshal(payload)
		req := httptest.NewRequest(http.MethodPost, "/api/servers", bytes.NewReader(raw))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("X-AutoShip-Request", "1")
		req.AddCookie(&http.Cookie{Name: "autoship_session", Value: token1})
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if rec.Code != 200 {
			t.Fatalf("第 %d 台服务器添加失败: %d %s", i, rec.Code, rec.Body.String())
		}
	}
	raw6, _ := json.Marshal(map[string]any{
		"name":        "srv-6",
		"host":        "10.0.0.6",
		"port":        22,
		"username":    "root",
		"password":    "test-ssh-placeholder",
		"fingerprint": "SHA256:testfingerprint6",
	})
	req6 := httptest.NewRequest(http.MethodPost, "/api/servers", bytes.NewReader(raw6))
	req6.Header.Set("Content-Type", "application/json")
	req6.Header.Set("X-AutoShip-Request", "1")
	req6.AddCookie(&http.Cookie{Name: "autoship_session", Value: token1})
	rec6 := httptest.NewRecorder()
	h.ServeHTTP(rec6, req6)
	if rec6.Code != 403 || !strings.Contains(rec6.Body.String(), "SERVER_LIMIT_REACHED") {
		t.Fatalf("第 6 台服务器应被 403 SERVER_LIMIT_REACHED 拦截，实际: %d %s", rec6.Code, rec6.Body.String())
	}
}

func TestAccountAvatarUploadAndDelete(t *testing.T) {
	t.Setenv("AUTOSHIP_ADMIN_PASSWORD", "test-pass-placeholder-1234")
	t.Setenv("AUTOSHIP_CAPTCHA_PROVIDER", "off")
	a, err := New(t.TempDir(), "")
	if err != nil {
		t.Fatal(err)
	}
	defer a.Close()
	h := a.Handler()

	loginReq := httptest.NewRequest(http.MethodPost, "/api/login", bytes.NewBufferString(`{"username":"admin","password":"test-pass-placeholder-1234"}`))
	loginReq.Header.Set("Content-Type", "application/json")
	loginReq.Header.Set("X-AutoShip-Request", "1")
	loginRec := httptest.NewRecorder()
	h.ServeHTTP(loginRec, loginReq)
	var token string
	for _, c := range loginRec.Result().Cookies() {
		if c.Name == "autoship_session" {
			token = c.Value
		}
	}

	// 非法格式应拒绝
	badReq := httptest.NewRequest(http.MethodPost, "/api/account/avatar", bytes.NewBufferString(`{"avatar":"data:image/svg+xml;base64,PHN2Zz48L3N2Zz4="}`))
	badReq.Header.Set("Content-Type", "application/json")
	badReq.Header.Set("X-AutoShip-Request", "1")
	badReq.AddCookie(&http.Cookie{Name: "autoship_session", Value: token})
	badRec := httptest.NewRecorder()
	h.ServeHTTP(badRec, badReq)
	if badRec.Code != 400 {
		t.Fatalf("非法头像格式应返回 400，实际: %d %s", badRec.Code, badRec.Body.String())
	}

	// 合法 1x1 PNG 上传应成功并在 /api/me 中返回
	samplePNG := "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
	upBody, _ := json.Marshal(map[string]string{"avatar": samplePNG})
	upReq := httptest.NewRequest(http.MethodPost, "/api/account/avatar", bytes.NewReader(upBody))
	upReq.Header.Set("Content-Type", "application/json")
	upReq.Header.Set("X-AutoShip-Request", "1")
	upReq.AddCookie(&http.Cookie{Name: "autoship_session", Value: token})
	upRec := httptest.NewRecorder()
	h.ServeHTTP(upRec, upReq)
	if upRec.Code != 200 {
		t.Fatalf("合法头像上传失败: %d %s", upRec.Code, upRec.Body.String())
	}

	meReq := httptest.NewRequest(http.MethodGet, "/api/me", nil)
	meReq.AddCookie(&http.Cookie{Name: "autoship_session", Value: token})
	meRec := httptest.NewRecorder()
	h.ServeHTTP(meRec, meReq)
	if !strings.Contains(meRec.Body.String(), samplePNG) || !strings.Contains(meRec.Body.String(), `"plan":"free"`) {
		t.Fatalf("/api/me 未返回头像或套餐字段: %s", meRec.Body.String())
	}

	// 删除头像
	delReq := httptest.NewRequest(http.MethodDelete, "/api/account/avatar", nil)
	delReq.Header.Set("X-AutoShip-Request", "1")
	delReq.AddCookie(&http.Cookie{Name: "autoship_session", Value: token})
	delRec := httptest.NewRecorder()
	h.ServeHTTP(delRec, delReq)
	if delRec.Code != 200 {
		t.Fatalf("清除头像失败: %d %s", delRec.Code, delRec.Body.String())
	}
}
