// 作者：Lethe；创建日期：2026-12-18。
// 云端模式零大文件红线、邮箱验证码注册找回密码、兑换码核销、Ed25519 签名 License 与商业管理后台单元测试。
package app

import (
	"bytes"
	"encoding/json"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
	"time"
)

func newCommercialTestApp(t *testing.T, cloud bool) (*App, string, []*http.Cookie) {
	t.Helper()
	if cloud {
		t.Setenv("AUTOSHIP_CLOUD_MODE", "true")
	} else {
		t.Setenv("AUTOSHIP_CLOUD_MODE", "")
	}
	t.Setenv("AUTOSHIP_ADMIN_USER", "admin")
	t.Setenv("AUTOSHIP_ADMIN_PASSWORD", "AdminPass123456!")
	dir := t.TempDir()
	a, err := New(dir, dir)
	if err != nil {
		t.Fatalf("初始化 App 失败: %v", err)
	}
	t.Cleanup(func() { _ = a.collab.close() })

	// 登录超级管理员获取会话 Cookie
	body, _ := json.Marshal(map[string]any{"username": "admin", "password": "AdminPass123456!"})
	req := httptest.NewRequest("POST", "/api/login", bytes.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-AutoShip-Request", "1")
	rr := httptest.NewRecorder()
	a.Handler().ServeHTTP(rr, req)
	if rr.Code != 200 {
		t.Fatalf("管理员登录失败: status=%d body=%s", rr.Code, rr.Body.String())
	}
	return a, dir, rr.Result().Cookies()
}

func doCommercialJSON(t *testing.T, h http.Handler, method, target string, payload any, cookies []*http.Cookie) *httptest.ResponseRecorder {
	t.Helper()
	var reader *bytes.Reader
	if payload != nil {
		raw, err := json.Marshal(payload)
		if err != nil {
			t.Fatalf("序列化请求体失败: %v", err)
		}
		reader = bytes.NewReader(raw)
	} else {
		reader = bytes.NewReader(nil)
	}
	req := httptest.NewRequest(method, target, reader)
	req.Header.Set("Content-Type", "application/json")
	if method != "GET" && method != "HEAD" {
		req.Header.Set("X-AutoShip-Request", "1")
	}
	for _, c := range cookies {
		req.AddCookie(c)
	}
	rr := httptest.NewRecorder()
	h.ServeHTTP(rr, req)
	return rr
}

func TestCloudModeBlocksArtifactUploadAndKeepsNonCloudUnaffected(t *testing.T) {
	// 1. 云端模式禁止普通 /api/artifacts 上传
	cloudApp, _, adminCookies := newCommercialTestApp(t, true)
	var buf bytes.Buffer
	mw := multipart.NewWriter(&buf)
	part, _ := mw.CreateFormFile("file", "demo.zip")
	_, _ = part.Write([]byte("not-a-real-zip"))
	_ = mw.Close()

	req := httptest.NewRequest("POST", "/api/artifacts", &buf)
	req.Header.Set("Content-Type", mw.FormDataContentType())
	req.Header.Set("X-AutoShip-Request", "1")
	for _, c := range adminCookies {
		req.AddCookie(c)
	}
	rr := httptest.NewRecorder()
	cloudApp.Handler().ServeHTTP(rr, req)
	if rr.Code != 403 {
		t.Fatalf("云端模式应拦截 /api/artifacts 返回 403，实际 %d: %s", rr.Code, rr.Body.String())
	}
	if !strings.Contains(rr.Body.String(), "官方云端服务不中转大文件") {
		t.Fatalf("错误提示应明确说明零大文件红线，实际: %s", rr.Body.String())
	}

	// 2. 非云端模式（飞牛单团队模式）不拦截 /api/artifacts，也不会开启公开自助注册
	selfApp, _, selfCookies := newCommercialTestApp(t, false)
	var buf2 bytes.Buffer
	mw2 := multipart.NewWriter(&buf2)
	part2, _ := mw2.CreateFormFile("file", "demo.zip")
	_, _ = part2.Write([]byte("not-a-real-zip"))
	_ = mw2.Close()

	req2 := httptest.NewRequest("POST", "/api/artifacts", &buf2)
	req2.Header.Set("Content-Type", mw2.FormDataContentType())
	req2.Header.Set("X-AutoShip-Request", "1")
	for _, c := range selfCookies {
		req2.AddCookie(c)
	}
	rr2 := httptest.NewRecorder()
	selfApp.Handler().ServeHTTP(rr2, req2)
	if rr2.Code == 403 {
		t.Fatalf("非云端模式不应被云端大文件红线拦截，实际返回 403: %s", rr2.Body.String())
	}

	// 非云端模式关闭公开注册
	regRR := doCommercialJSON(t, selfApp.Handler(), "POST", "/api/auth/register", map[string]any{
		"email": "test@example.com", "code": "123456", "username": "newuser", "password": "Password123456!",
	}, nil)
	if regRR.Code != 403 {
		t.Fatalf("非云端模式应拒绝自助注册，实际 %d", regRR.Code)
	}

	pubRR := doCommercialJSON(t, selfApp.Handler(), "GET", "/api/cloud/public-info", nil, nil)
	if pubRR.Code != 200 || !strings.Contains(pubRR.Body.String(), `"cloudMode":false`) {
		t.Fatalf("非云端模式 public-info 异常: %d %s", pubRR.Code, pubRR.Body.String())
	}
}

func TestCommercialEmailRegisterResetRedeemLicenseSMTPAndBan(t *testing.T) {
	a, dir, adminCookies := newCommercialTestApp(t, true)
	now := time.Date(2026, 12, 18, 10, 0, 0, 0, time.UTC)
	a.now = func() time.Time { return now }

	// 1. 管理员加密保存 SMTP 配置，并验证磁盘不存明文且 GET 不返回密码
	smtpSave := doCommercialJSON(t, a.Handler(), "POST", "/api/admin/commercial/smtp", map[string]any{
		"host":     "smtp.example.com",
		"port":     465,
		"username": "noreply@example.com",
		"password": "SuperSecretSmtpPassword99!",
		"from":     "noreply@example.com",
		"fromName": "云舵测试",
		"useTLS":   true,
	}, adminCookies)
	if smtpSave.Code != 200 {
		t.Fatalf("保存 SMTP 失败: %d %s", smtpSave.Code, smtpSave.Body.String())
	}
	stateRaw, err := os.ReadFile(filepath.Join(dir, "state.json"))
	if err != nil {
		t.Fatalf("读取 state.json 失败: %v", err)
	}
	if strings.Contains(string(stateRaw), "SuperSecretSmtpPassword99!") {
		t.Fatal("state.json 中不得保存明文 SMTP 密码")
	}
	smtpGet := doCommercialJSON(t, a.Handler(), "GET", "/api/admin/commercial/smtp", nil, adminCookies)
	if smtpGet.Code != 200 || strings.Contains(smtpGet.Body.String(), "SuperSecretSmtpPassword99!") || !strings.Contains(smtpGet.Body.String(), `"hasSecret":true`) {
		t.Fatalf("GET SMTP 配置异常: %d %s", smtpGet.Code, smtpGet.Body.String())
	}

	// 注入模拟邮件发送器捕获验证码
	codePattern := regexp.MustCompile(`\b(\d{6})\b`)
	lastCode := ""
	sentCount := 0
	a.emailSender = func(cfg resolvedSMTP, to, subject, body string) error {
		if cfg.Password != "SuperSecretSmtpPassword99!" {
			t.Errorf("SMTP 解密密码不匹配")
		}
		sentCount++
		if m := codePattern.FindStringSubmatch(body); len(m) == 2 {
			lastCode = m[1]
		}
		return nil
	}

	// 2. 发送注册验证码 + 60 秒限流 + 5 次试错保护
	sendRR := doCommercialJSON(t, a.Handler(), "POST", "/api/auth/email/send-code", map[string]any{
		"email": "alice@example.com", "purpose": "register",
	}, nil)
	if sendRR.Code != 200 || len(lastCode) != 6 {
		t.Fatalf("发送注册验证码失败: %d %s code=%q", sendRR.Code, sendRR.Body.String(), lastCode)
	}
	// 立即重发应触发 60 秒冷却 429
	rateRR := doCommercialJSON(t, a.Handler(), "POST", "/api/auth/email/send-code", map[string]any{
		"email": "alice@example.com", "purpose": "register",
	}, nil)
	if rateRR.Code != 429 {
		t.Fatalf("60 秒内重发应返回 429，实际 %d", rateRR.Code)
	}

	// 3. 注册账号并立即拿到有效登录会话
	regRR := doCommercialJSON(t, a.Handler(), "POST", "/api/auth/register", map[string]any{
		"email":    "alice@example.com",
		"code":     lastCode,
		"username": "alice_ops",
		"name":     "爱丽丝",
		"password": "AlicePassword123456!",
	}, nil)
	if regRR.Code != 201 {
		t.Fatalf("注册账号失败: %d %s", regRR.Code, regRR.Body.String())
	}
	aliceCookies := regRR.Result().Cookies()
	if len(aliceCookies) == 0 {
		t.Fatal("注册后应立即签发登录 Cookie")
	}
	var regResp struct {
		User struct {
			ID string `json:"id"`
		} `json:"user"`
	}
	_ = json.Unmarshal(regRR.Body.Bytes(), &regResp)

	// 普通用户无权访问商业管理后台
	deniedRR := doCommercialJSON(t, a.Handler(), "GET", "/api/admin/commercial/overview", nil, aliceCookies)
	if deniedRR.Code != 403 {
		t.Fatalf("普通用户访问商业后台应返回 403，实际 %d", deniedRR.Code)
	}

	// 4. 管理员批量生成 2 个 Pro 兑换码，作废 1 个，用户核销另 1 个并防止重复核销
	genRR := doCommercialJSON(t, a.Handler(), "POST", "/api/admin/commercial/redeem-codes", map[string]any{
		"plan": "pro", "durationDays": 30, "count": 2, "note": "首单活动",
	}, adminCookies)
	if genRR.Code != 201 {
		t.Fatalf("生成兑换码失败: %d %s", genRR.Code, genRR.Body.String())
	}
	var genResp struct {
		Codes []RedeemCode `json:"codes"`
	}
	_ = json.Unmarshal(genRR.Body.Bytes(), &genResp)
	if len(genResp.Codes) != 2 || !strings.HasPrefix(genResp.Codes[0].Code, "OPSD-") {
		t.Fatalf("生成的兑换码格式异常: %+v", genResp.Codes)
	}
	codeUse := genResp.Codes[0].Code
	codeRevoke := genResp.Codes[1].Code

	// 作废第二个码后核销应失败
	revRR := doCommercialJSON(t, a.Handler(), "POST", "/api/admin/commercial/redeem-codes/"+codeRevoke+"/revoke", nil, adminCookies)
	if revRR.Code != 200 {
		t.Fatalf("作废兑换码失败: %d %s", revRR.Code, revRR.Body.String())
	}
	useRevokedRR := doCommercialJSON(t, a.Handler(), "POST", "/api/account/redeem", map[string]any{"code": codeRevoke}, aliceCookies)
	if useRevokedRR.Code != 409 {
		t.Fatalf("核销已作废兑换码应返回 409，实际 %d", useRevokedRR.Code)
	}

	// 正常核销第一个码升级 Pro
	useRR := doCommercialJSON(t, a.Handler(), "POST", "/api/account/redeem", map[string]any{"code": codeUse}, aliceCookies)
	if useRR.Code != 200 || !strings.Contains(useRR.Body.String(), `"plan":"pro"`) {
		t.Fatalf("核销兑换码升级 Pro 失败: %d %s", useRR.Code, useRR.Body.String())
	}
	// 重复核销应返回 409
	dupRR := doCommercialJSON(t, a.Handler(), "POST", "/api/account/redeem", map[string]any{"code": codeUse}, aliceCookies)
	if dupRR.Code != 409 {
		t.Fatalf("重复核销兑换码应返回 409，实际 %d", dupRR.Code)
	}

	// 5. 查询个人订阅并验签 Ed25519 短期授权令牌
	subRR := doCommercialJSON(t, a.Handler(), "GET", "/api/account/subscription", nil, aliceCookies)
	if subRR.Code != 200 {
		t.Fatalf("查询个人订阅失败: %d %s", subRR.Code, subRR.Body.String())
	}
	var subResp struct {
		Subscription UserSubscription `json:"subscription"`
		LicenseToken string           `json:"licenseToken"`
		PublicKey    string           `json:"publicKey"`
	}
	_ = json.Unmarshal(subRR.Body.Bytes(), &subResp)
	if subResp.Subscription.Plan != "pro" || !strings.HasPrefix(subResp.LicenseToken, "OPS1.") {
		t.Fatalf("订阅或令牌返回异常: %+v", subResp)
	}
	_, pubKey, _, err := a.ensureLicenseKeys()
	if err != nil {
		t.Fatalf("读取公钥失败: %v", err)
	}
	verified, err := verifyLicenseToken(pubKey, subResp.LicenseToken)
	if err != nil || verified.Plan != "pro" || verified.UserID != regResp.User.ID {
		t.Fatalf("Ed25519 验签失败: err=%v payload=%+v", err, verified)
	}
	if _, err := verifyLicenseToken(pubKey, subResp.LicenseToken+"tampered"); err == nil {
		t.Fatal("篡改后的 License 令牌必须验签失败")
	}

	// 6. 管理员签发企业离线 License 并验签
	licRR := doCommercialJSON(t, a.Handler(), "POST", "/api/admin/commercial/licenses/issue", map[string]any{
		"subject": "某企业内网团队", "plan": "enterprise", "durationDays": 365, "maxDevices": 50, "offline": true, "note": "年度离线授权",
	}, adminCookies)
	if licRR.Code != 201 {
		t.Fatalf("签发离线 License 失败: %d %s", licRR.Code, licRR.Body.String())
	}
	var licResp struct {
		License IssuedLicense `json:"license"`
		Token   string        `json:"token"`
	}
	_ = json.Unmarshal(licRR.Body.Bytes(), &licResp)
	licPayload, err := verifyLicenseToken(pubKey, licResp.Token)
	if err != nil || licPayload.Plan != "enterprise" || !licPayload.Offline {
		t.Fatalf("离线 License 验签失败: err=%v payload=%+v", err, licPayload)
	}

	// 7. 邮箱重置密码应失效旧会话
	now = now.Add(2 * time.Minute)
	resetSend := doCommercialJSON(t, a.Handler(), "POST", "/api/auth/email/send-code", map[string]any{
		"email": "alice@example.com", "purpose": "reset",
	}, nil)
	if resetSend.Code != 200 {
		t.Fatalf("发送重置密码验证码失败: %d %s", resetSend.Code, resetSend.Body.String())
	}
	resetRR := doCommercialJSON(t, a.Handler(), "POST", "/api/auth/reset-password", map[string]any{
		"email": "alice@example.com", "code": lastCode, "password": "AliceNewPassword789!",
	}, nil)
	if resetRR.Code != 200 {
		t.Fatalf("重置密码失败: %d %s", resetRR.Code, resetRR.Body.String())
	}
	oldMe := doCommercialJSON(t, a.Handler(), "GET", "/api/me", nil, aliceCookies)
	if oldMe.Code != 401 {
		t.Fatalf("重置密码后旧会话应失效返回 401，实际 %d", oldMe.Code)
	}

	// 用新密码通过邮箱重新登录
	relogin := doCommercialJSON(t, a.Handler(), "POST", "/api/login", map[string]any{
		"username": "alice@example.com", "password": "AliceNewPassword789!",
	}, nil)
	if relogin.Code != 200 {
		t.Fatalf("使用新密码与邮箱登录失败: %d %s", relogin.Code, relogin.Body.String())
	}
	newCookies := relogin.Result().Cookies()

	// 8. 管理员禁用账号：立即踢会话，且再次登录返回 403
	banRR := doCommercialJSON(t, a.Handler(), "POST", "/api/admin/commercial/users/"+regResp.User.ID, map[string]any{
		"disabled": true,
	}, adminCookies)
	if banRR.Code != 200 {
		t.Fatalf("禁用账号失败: %d %s", banRR.Code, banRR.Body.String())
	}
	kickedMe := doCommercialJSON(t, a.Handler(), "GET", "/api/me", nil, newCookies)
	if kickedMe.Code != 401 {
		t.Fatalf("禁用账号后现有会话应立即失效，实际 %d", kickedMe.Code)
	}
	bannedLogin := doCommercialJSON(t, a.Handler(), "POST", "/api/login", map[string]any{
		"username": "alice_ops", "password": "AliceNewPassword789!",
	}, nil)
	if bannedLogin.Code != 403 {
		t.Fatalf("被禁用账号重新登录应返回 403，实际 %d: %s", bannedLogin.Code, bannedLogin.Body.String())
	}
}
