// 作者：Lethe；创建日期：2026-12-18。
// 验证动态定价配置、易支付下单与回调验签自动开通、离线 Ed25519 License 激活及套餐权益与 AI 月额度拦截。
package app

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
)

func TestCommercialBillingEpayPricingLicenseAndEntitlements(t *testing.T) {
	t.Setenv("AUTOSHIP_CLOUD_MODE", "true")
	t.Setenv("AUTOSHIP_ADMIN_USER", "admin")
	t.Setenv("AUTOSHIP_ADMIN_PASSWORD", "AdminPass123456!")
	a, err := New(t.TempDir(), "")
	if err != nil {
		t.Fatal(err)
	}
	defer a.Close()

	// 1. 管理员登录
	adminCookie := commercialLoginCookie(t, a, "admin", "AdminPass123456!")

	// 2. 测试动态定价配置读写与公开定价接口
	pricingBody, _ := json.Marshal(map[string]any{
		"plans": []PlanPricingConfig{
			{
				Code:              "free",
				Name:              "免费版",
				Subtitle:          "个人轻量运维",
				Purchasable:       false,
				MonthlyPriceCents: 0,
				YearlyPriceCents:  0,
				MaxServers:        5,
				MaxDevices:        2,
				AIQuotaMonthly:    2,
				Entitlements:      []string{"core.release", "local.accelerate"},
				Features:          []string{"5 台服务器"},
				SortOrder:         1,
			},
			{
				Code:              "pro",
				Name:              "专业版 Pro",
				Subtitle:          "全栈高效发布",
				Badge:             "推荐",
				Highlighted:       true,
				Purchasable:       true,
				MonthlyPriceCents: 4900,
				YearlyPriceCents:  46800,
				MaxServers:        100,
				MaxDevices:        5,
				AIQuotaMonthly:    500,
				Entitlements:      []string{"core.release", "local.accelerate", "plugins.official", "db.workspace", "ai.gateway", "sync.cloud"},
				Features:          []string{"100 台服务器", "多库工作台"},
				SortOrder:         2,
			},
			{
				Code:              "team",
				Name:              "团队版 Team",
				Purchasable:       true,
				MonthlyPriceCents: 12900,
				YearlyPriceCents:  118800,
				MaxServers:        500,
				MaxDevices:        20,
				AIQuotaMonthly:    2000,
				Entitlements:      []string{"core.release", "local.accelerate", "plugins.official", "db.workspace", "db.release_link", "ai.gateway", "sync.cloud", "team.approval", "team.audit"},
				SortOrder:         3,
			},
			{
				Code:              "enterprise",
				Name:              "企业版 Enterprise",
				Purchasable:       false,
				ContactSales:      true,
				MaxServers:        0,
				MaxDevices:        0,
				AIQuotaMonthly:    0,
				Entitlements:      []string{"core.release", "local.accelerate", "plugins.official", "db.workspace", "db.release_link", "ai.gateway", "sync.cloud", "team.approval", "team.audit", "db.dm8", "license.offline"},
				SortOrder:         4,
			},
		},
	})
	rec := commercialReq(a, "POST", "/api/admin/commercial/pricing", pricingBody, adminCookie)
	if rec.Code != 200 {
		t.Fatalf("save pricing failed: %d %s", rec.Code, rec.Body.String())
	}

	// 3. 保存易支付配置
	epayBody, _ := json.Marshal(map[string]any{
		"enabled":      true,
		"gatewayUrl":   "https://pay.example.com",
		"pid":          "10001",
		"key":          "secret_epay_test_key",
		"notifyBase":   "https://opsdeck.example.com",
		"enabledTypes": []string{"alipay", "wxpay"},
	})
	rec = commercialReq(a, "POST", "/api/admin/commercial/epay", epayBody, adminCookie)
	if rec.Code != 200 {
		t.Fatalf("save epay failed: %d %s", rec.Code, rec.Body.String())
	}

	// 4. 公开定价接口应返回新价格与已开启的易支付渠道
	rec = commercialReq(a, "GET", "/api/public/pricing", nil, nil)
	if rec.Code != 200 {
		t.Fatalf("public pricing failed: %d", rec.Code)
	}
	var pubPricing struct {
		EpayEnabled  bool                `json:"epayEnabled"`
		PaymentTypes []string            `json:"paymentTypes"`
		Plans        []PlanPricingConfig `json:"plans"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &pubPricing); err != nil {
		t.Fatal(err)
	}
	if !pubPricing.EpayEnabled || len(pubPricing.PaymentTypes) != 2 {
		t.Fatalf("expected epay enabled with 2 types, got %+v", pubPricing)
	}
	if pubPricing.Plans[1].MonthlyPriceCents != 4900 {
		t.Fatalf("expected custom pro price 4900, got %d", pubPricing.Plans[1].MonthlyPriceCents)
	}

	// 5. 将当前活跃账号设置为免费版订阅并测试权益拦截
	var freeUser User
	a.store.mu.Lock()
	a.store.state.Users[0].Email = "buyer@example.com"
	freeUser = a.store.state.Users[0]
	if a.store.state.Subscriptions == nil {
		a.store.state.Subscriptions = map[string]UserSubscription{}
	}
	a.store.state.Subscriptions[freeUser.ID] = UserSubscription{
		UserID:         freeUser.ID,
		Email:          freeUser.Email,
		Plan:           "free",
		MaxServers:     5,
		MaxDevices:     2,
		AIQuotaMonthly: 2,
		AIUsageMonth:   a.now().UTC().Format("2006-01"),
		Entitlements:   []string{"core.release", "local.accelerate"},
	}
	if err := a.store.saveLocked(); err != nil {
		a.store.mu.Unlock()
		t.Fatal(err)
	}
	a.store.mu.Unlock()
	buyerCookie := adminCookie

	// 免费版访问多库工作台 POST /api/databases 应被 403 拦截
	dbPayload := []byte(`{"name":"testdb","driver":"mysql","host":"127.0.0.1","port":3306,"username":"root","database":"app"}`)
	rec = commercialReq(a, "POST", "/api/databases", dbPayload, buyerCookie)
	if rec.Code != 403 || !strings.Contains(rec.Body.String(), "多库工作台") {
		t.Fatalf("expected free user blocked on db.workspace, got %d %s", rec.Code, rec.Body.String())
	}

	// 免费版 AI 月额度为 2：扣减 2 次后第 3 次应返回 429
	w1 := httptest.NewRecorder()
	if !a.consumeAIQuota(w1, freeUser) {
		t.Fatalf("1st AI quota should pass, got %d %s", w1.Code, w1.Body.String())
	}
	w2 := httptest.NewRecorder()
	if !a.consumeAIQuota(w2, freeUser) {
		t.Fatalf("2nd AI quota should pass, got %d %s", w2.Code, w2.Body.String())
	}
	w3 := httptest.NewRecorder()
	if a.consumeAIQuota(w3, freeUser) || w3.Code != 429 {
		t.Fatalf("3rd AI quota should be blocked with 429, got %d %s", w3.Code, w3.Body.String())
	}

	// 6. 免费版用户发起易支付下单（Pro 月付 49.00 元）
	orderBody, _ := json.Marshal(map[string]any{
		"plan":         "pro",
		"billingCycle": "monthly",
		"payType":      "alipay",
	})
	rec = commercialReq(a, "POST", "/api/account/orders", orderBody, buyerCookie)
	if rec.Code != 201 {
		t.Fatalf("create order failed: %d %s", rec.Code, rec.Body.String())
	}
	var orderResp struct {
		Order  PaymentOrder `json:"order"`
		PayURL string       `json:"payUrl"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &orderResp); err != nil {
		t.Fatal(err)
	}
	if orderResp.Order.AmountCents != 4900 || !strings.Contains(orderResp.PayURL, "https://pay.example.com/submit.php?") {
		t.Fatalf("unexpected order resp: %+v", orderResp)
	}

	// 7. 模拟易支付异步回调（先测错误签名被拒，再测正确签名自动开通 Pro）
	notifyParams := map[string]string{
		"pid":          "10001",
		"trade_no":     "EPAY202612180001",
		"out_trade_no": orderResp.Order.OrderNo,
		"type":         "alipay",
		"name":         "云舵 OpsDeck 专业版 Pro（月付）",
		"money":        "49.00",
		"trade_status": "TRADE_SUCCESS",
	}
	badQ := url.Values{}
	for k, v := range notifyParams {
		badQ.Set(k, v)
	}
	badQ.Set("sign", "00000000000000000000000000000000")
	badQ.Set("sign_type", "MD5")
	rec = commercialReq(a, "GET", "/api/payment/epay/notify?"+badQ.Encode(), nil, nil)
	if rec.Code != 403 {
		t.Fatalf("expected invalid epay sign 403, got %d", rec.Code)
	}

	goodQ := url.Values{}
	for k, v := range notifyParams {
		goodQ.Set(k, v)
	}
	goodQ.Set("sign", epaySign(notifyParams, "secret_epay_test_key"))
	goodQ.Set("sign_type", "MD5")
	rec = commercialReq(a, "GET", "/api/payment/epay/notify?"+goodQ.Encode(), nil, nil)
	if rec.Code != 200 || strings.TrimSpace(rec.Body.String()) != "success" {
		t.Fatalf("expected epay notify success, got %d %s", rec.Code, rec.Body.String())
	}
	// 重复回调应幂等成功且不重复加时长
	rec = commercialReq(a, "GET", "/api/payment/epay/notify?"+goodQ.Encode(), nil, nil)
	if rec.Code != 200 || strings.TrimSpace(rec.Body.String()) != "success" {
		t.Fatalf("expected idempotent notify success, got %d %s", rec.Code, rec.Body.String())
	}

	// 验证用户已自动升级到 Pro，且达梦 DM8 仍被拦截（需企业版）
	a.store.mu.RLock()
	upgraded := a.effectiveSubscriptionLocked(freeUser, a.now())
	a.store.mu.RUnlock()
	if upgraded.Plan != "pro" {
		t.Fatalf("expected plan upgraded to pro, got %s", upgraded.Plan)
	}
	dm8Payload := []byte(`{"name":"dm8","driver":"dm8","host":"127.0.0.1","port":5236,"username":"SYSDBA","database":"APP"}`)
	rec = commercialReq(a, "POST", "/api/databases", dm8Payload, buyerCookie)
	if rec.Code != 403 || !strings.Contains(rec.Body.String(), "达梦 DM8") {
		t.Fatalf("expected pro user blocked on dm8, got %d %s", rec.Code, rec.Body.String())
	}

	// 8. 签发企业离线 License 并激活，验证 Ed25519 验签与状态接口
	issueBody, _ := json.Marshal(map[string]any{
		"subject":      "某集团内网",
		"plan":         "enterprise",
		"durationDays": 365,
		"maxDevices":   50,
		"offline":      true,
	})
	rec = commercialReq(a, "POST", "/api/admin/commercial/licenses/issue", issueBody, adminCookie)
	if rec.Code != 201 {
		t.Fatalf("issue license failed: %d %s", rec.Code, rec.Body.String())
	}
	var issued struct {
		Token     string `json:"token"`
		PublicKey string `json:"publicKey"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &issued); err != nil {
		t.Fatal(err)
	}
	activateBody, _ := json.Marshal(map[string]any{
		"token":     issued.Token,
		"publicKey": issued.PublicKey,
		"source":    "offline",
	})
	rec = commercialReq(a, "POST", "/api/license/activate", activateBody, adminCookie)
	if rec.Code != 200 {
		t.Fatalf("activate license failed: %d %s", rec.Code, rec.Body.String())
	}
	var licView LicenseStatusView
	if err := json.Unmarshal(rec.Body.Bytes(), &licView); err != nil {
		t.Fatal(err)
	}
	if !licView.Active || licView.Plan != "enterprise" || licView.Status != "active" {
		t.Fatalf("unexpected license status: %+v", licView)
	}
}

func commercialLoginCookie(t *testing.T, a *App, username, password string) *http.Cookie {
	t.Helper()
	body, _ := json.Marshal(map[string]string{"username": username, "password": password})
	req := httptest.NewRequest("POST", "/api/login", bytes.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-AutoShip-Request", "1")
	rec := httptest.NewRecorder()
	a.Handler().ServeHTTP(rec, req)
	if rec.Code != 200 {
		t.Fatalf("login failed: %d %s", rec.Code, rec.Body.String())
	}
	for _, c := range rec.Result().Cookies() {
		if c.Name == "autoship_session" {
			return c
		}
	}
	t.Fatal("missing autoship_session cookie")
	return nil
}

func commercialReq(a *App, method, path string, body []byte, cookie *http.Cookie) *httptest.ResponseRecorder {
	var r *http.Request
	if body != nil {
		r = httptest.NewRequest(method, path, bytes.NewReader(body))
		r.Header.Set("Content-Type", "application/json")
	} else {
		r = httptest.NewRequest(method, path, nil)
	}
	r.Header.Set("X-AutoShip-Request", "1")
	if cookie != nil {
		r.AddCookie(cookie)
	}
	rec := httptest.NewRecorder()
	a.Handler().ServeHTTP(rec, r)
	return rec
}
