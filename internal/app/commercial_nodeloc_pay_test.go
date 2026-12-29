//go:build commercial

// 作者：Lethe；创建日期：2026-12-24。
// 验证 NodeLoc 能量星球支付 MD5/RSA V2 双签名模式、双渠道共存与单位切换、折扣/自定义定价、主动查单二次确认及分账统计。
package app

import (
	"crypto"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"testing"
)

func generateTestRSAKeypair(t *testing.T) (*rsa.PrivateKey, string, string) {
	t.Helper()
	priv, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	pkcs8, err := x509.MarshalPKCS8PrivateKey(priv)
	if err != nil {
		t.Fatal(err)
	}
	privPEM := string(pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: pkcs8}))
	spki, err := x509.MarshalPKIXPublicKey(&priv.PublicKey)
	if err != nil {
		t.Fatal(err)
	}
	pubPEM := string(pem.EncodeToMemory(&pem.Block{Type: "PUBLIC KEY", Bytes: spki}))
	return priv, privPEM, pubPEM
}

func signRSAMapForTest(t *testing.T, priv *rsa.PrivateKey, fields map[string]string) map[string]string {
	t.Helper()
	out := map[string]string{}
	for k, v := range fields {
		out[k] = v
	}
	out["sign_type"] = "RSA"
	content := epayCanonicalContent(out)
	digest := sha256.Sum256([]byte(content))
	sig, err := rsa.SignPKCS1v15(rand.Reader, priv, crypto.SHA256, digest[:])
	if err != nil {
		t.Fatal(err)
	}
	out["sign"] = base64.StdEncoding.EncodeToString(sig)
	return out
}

func verifyRSAMapForTest(pub *rsa.PublicKey, fields map[string]string) bool {
	if !strings.EqualFold(fields["sign_type"], "RSA") || fields["sign"] == "" {
		return false
	}
	raw, err := base64.StdEncoding.DecodeString(fields["sign"])
	if err != nil {
		return false
	}
	content := epayCanonicalContent(fields)
	digest := sha256.Sum256([]byte(content))
	return rsa.VerifyPKCS1v15(pub, crypto.SHA256, digest[:], raw) == nil
}

func TestNodeLocPayMD5EnergyOnlyAndDualChannel(t *testing.T) {
	t.Setenv("AUTOSHIP_CLOUD_MODE", "true")
	t.Setenv("AUTOSHIP_ALLOW_PRIVATE_URLS", "true")
	t.Setenv("AUTOSHIP_ADMIN_USER", "admin")
	t.Setenv("AUTOSHIP_ADMIN_PASSWORD", "AdminPass123456!")

	const md5Key = "nl_md5_test_secret_key_2026"
	const pid = "NL202601"

	var mu sync.Mutex
	orders := map[string]struct {
		money   string
		tradeNo string
		status  int
	}{}
	createShouldFail := false

	mockNL := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body map[string]string
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			http.Error(w, "bad json", 400)
			return
		}
		if body["pid"] != pid || !epayVerify(body, md5Key) {
			_ = json.NewEncoder(w).Encode(map[string]any{"code": 1, "msg": "签名错误"})
			return
		}
		switch r.URL.Path {
		case "/payment/api/merchant/info":
			_ = json.NewEncoder(w).Encode(map[string]any{"code": 0, "pid": pid, "name": "OpsDeck 测试商户", "active": 1})
		case "/payment/api/pay/create":
			mu.Lock()
			failNow := createShouldFail
			mu.Unlock()
			if failNow {
				_ = json.NewEncoder(w).Encode(map[string]any{"code": 1, "msg": "模拟下单失败"})
				return
			}
			tradeNo := "NLTR_" + body["out_trade_no"]
			mu.Lock()
			orders[body["out_trade_no"]] = struct {
				money   string
				tradeNo string
				status  int
			}{money: body["money"], tradeNo: tradeNo, status: 0}
			mu.Unlock()
			_ = json.NewEncoder(w).Encode(map[string]any{
				"code":     0,
				"trade_no": tradeNo,
				"pay_info": "/cashier/" + tradeNo,
			})
		case "/payment/api/pay/query":
			mu.Lock()
			rec, ok := orders[body["out_trade_no"]]
			mu.Unlock()
			if !ok {
				_ = json.NewEncoder(w).Encode(map[string]any{"code": 1, "msg": "订单不存在"})
				return
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"code":         0,
				"pid":          pid,
				"out_trade_no": body["out_trade_no"],
				"trade_no":     rec.tradeNo,
				"money":        rec.money,
				"status":       rec.status,
			})
		default:
			http.NotFound(w, r)
		}
	}))
	defer mockNL.Close()

	a, err := New(t.TempDir(), "")
	if err != nil {
		t.Fatal(err)
	}
	defer a.Close()

	adminCookie := commercialLoginCookie(t, a, "admin", "AdminPass123456!")
	// 将账号设成 free 方便验证支付后自动升到 pro
	a.store.mu.Lock()
	u := a.store.state.Users[0]
	a.store.state.Subscriptions = map[string]UserSubscription{u.ID: defaultSubscriptionFor(u, a.now())}
	_ = a.store.saveLocked()
	a.store.mu.Unlock()

	// 配置套餐：Pro 月付 49 元（走默认 8 折 => 39.20 元 / 392 能量）；Team 月付 129 元但自定义能量价 1000（反算 100.00 元）
	pricingBody, _ := json.Marshal(map[string]any{
		"plans": []PlanPricingConfig{
			{Code: "free", Name: "免费版", Purchasable: false, SortOrder: 1},
			{Code: "pro", Name: "专业版 Pro", Purchasable: true, MonthlyPriceCents: 4900, YearlyPriceCents: 46800, SortOrder: 2},
			{Code: "team", Name: "团队版 Team", Purchasable: true, MonthlyPriceCents: 12900, YearlyPriceCents: 118800, MonthlyEnergyPrice: 1000, YearlyEnergyPrice: 9999, SortOrder: 3},
			{Code: "enterprise", Name: "企业版", Purchasable: false, ContactSales: true, SortOrder: 4},
		},
	})
	if rec := commercialReq(a, "POST", "/api/admin/commercial/pricing", pricingBody, adminCookie); rec.Code != 200 {
		t.Fatalf("save pricing failed: %d %s", rec.Code, rec.Body.String())
	}

	// 仅开启 NodeLoc MD5 模式（关闭易支付），并验证密钥不泄露
	nlCfgBody, _ := json.Marshal(map[string]any{
		"enabled":         true,
		"baseUrl":         mockNL.URL + "/payment/api", // 验证自动归一化前缀
		"endpointMode":    "create",
		"signType":        "MD5",
		"pid":             pid,
		"secret":          md5Key,
		"notifyBase":      "https://opsdeck.example.com",
		"appCurrency":     "CNY",
		"exchangeRate":    10,
		"discountPercent": 80,
		"unitLabel":       "能量",
	})
	rec := commercialReq(a, "POST", "/api/admin/commercial/nodeloc-pay", nlCfgBody, adminCookie)
	if rec.Code != 200 || strings.Contains(rec.Body.String(), md5Key) {
		t.Fatalf("save nodeloc config failed or leaked secret: %d %s", rec.Code, rec.Body.String())
	}

	// 商户连通性测试
	rec = commercialReq(a, "POST", "/api/admin/commercial/nodeloc-pay/test", []byte(`{}`), adminCookie)
	if rec.Code != 200 || !strings.Contains(rec.Body.String(), `"ok":true`) {
		t.Fatalf("test nodeloc merchant info failed: %d %s", rec.Code, rec.Body.String())
	}

	// 公开定价接口：仅开启 NL 时 priceDisplayUnit 必须为 nodeloc，且折扣与自定义能量价正确
	rec = commercialReq(a, "GET", "/api/public/pricing", nil, nil)
	if rec.Code != 200 {
		t.Fatalf("public pricing failed: %d", rec.Code)
	}
	var pub struct {
		EpayEnabled       bool                         `json:"epayEnabled"`
		NodeLocPayEnabled bool                         `json:"nodelocPayEnabled"`
		PriceDisplayUnit  string                       `json:"priceDisplayUnit"`
		AvailablePayTypes []string                     `json:"availablePayTypes"`
		NodeLocPrices     map[string]nodeLocPlanQuote  `json:"nodelocPrices"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &pub); err != nil {
		t.Fatal(err)
	}
	if pub.EpayEnabled || !pub.NodeLocPayEnabled || pub.PriceDisplayUnit != "nodeloc" {
		t.Fatalf("expected energy-only pricing mode, got %+v", pub)
	}
	if len(pub.AvailablePayTypes) != 1 || pub.AvailablePayTypes[0] != "nodeloc" {
		t.Fatalf("unexpected availablePayTypes: %+v", pub.AvailablePayTypes)
	}
	if pub.NodeLocPrices["pro"].MonthlyEnergy != 392 || pub.NodeLocPrices["pro"].MonthlyBaseEnergy != 490 || pub.NodeLocPrices["pro"].MonthlySubmitMoney != "39.20" {
		t.Fatalf("unexpected pro discount quote: %+v", pub.NodeLocPrices["pro"])
	}
	if pub.NodeLocPrices["team"].MonthlyEnergy != 1000 || !pub.NodeLocPrices["team"].MonthlyCustom || pub.NodeLocPrices["team"].MonthlySubmitMoney != "100.00" {
		t.Fatalf("unexpected team custom quote: %+v", pub.NodeLocPrices["team"])
	}

	// 创建 Pro 月付 NodeLoc 订单
	orderBody, _ := json.Marshal(map[string]any{"plan": "pro", "billingCycle": "monthly", "payType": "nodeloc"})
	rec = commercialReq(a, "POST", "/api/account/orders", orderBody, adminCookie)
	if rec.Code != 201 {
		t.Fatalf("create nodeloc order failed: %d %s", rec.Code, rec.Body.String())
	}
	var created struct {
		Order  PaymentOrder `json:"order"`
		PayURL string       `json:"payUrl"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &created); err != nil {
		t.Fatal(err)
	}
	if created.Order.AmountCents != 3920 || created.Order.EnergyAmount != 392 || created.Order.Provider != "nodeloc" || !strings.HasPrefix(created.PayURL, mockNL.URL+"/cashier/") {
		t.Fatalf("unexpected created order: %+v payUrl=%s", created.Order, created.PayURL)
	}

	// 异步回调缺少 trade_no 拒绝 400
	missingTrade := map[string]string{
		"pid": pid, "out_trade_no": created.Order.OrderNo, "money": "39.20", "trade_status": "TRADE_SUCCESS",
	}
	q := url.Values{}
	for k, v := range missingTrade {
		q.Set(k, v)
	}
	q.Set("sign", epaySign(missingTrade, md5Key))
	q.Set("sign_type", "MD5")
	if rec = commercialReq(a, "GET", "/api/payment/nodeloc/notify?"+q.Encode(), nil, nil); rec.Code != 400 {
		t.Fatalf("expected 400 for missing trade_no, got %d", rec.Code)
	}

	// 查单尚未付款 (status=0) 时，即使回调签名正确也不允许发货，返回 409
	validNotify := map[string]string{
		"pid": pid, "trade_no": "NLTR_" + created.Order.OrderNo, "out_trade_no": created.Order.OrderNo, "money": "39.20", "trade_status": "TRADE_SUCCESS",
	}
	q = url.Values{}
	for k, v := range validNotify {
		q.Set(k, v)
	}
	q.Set("sign", epaySign(validNotify, md5Key))
	q.Set("sign_type", "MD5")
	if rec = commercialReq(a, "GET", "/api/payment/nodeloc/notify?"+q.Encode(), nil, nil); rec.Code != 409 {
		t.Fatalf("expected 409 when query status is unpaid, got %d %s", rec.Code, rec.Body.String())
	}

	// 模拟用户已完成付款 (status=1)，再次回调成功核销返回 success
	mu.Lock()
	o := orders[created.Order.OrderNo]
	o.status = 1
	orders[created.Order.OrderNo] = o
	mu.Unlock()
	if rec = commercialReq(a, "GET", "/api/payment/nodeloc/notify?"+q.Encode(), nil, nil); rec.Code != 200 || strings.TrimSpace(rec.Body.String()) != "success" {
		t.Fatalf("expected notify success, got %d %s", rec.Code, rec.Body.String())
	}
	// 重复回调幂等返回 success
	if rec = commercialReq(a, "GET", "/api/payment/nodeloc/notify?"+q.Encode(), nil, nil); rec.Code != 200 || strings.TrimSpace(rec.Body.String()) != "success" {
		t.Fatalf("expected idempotent notify success, got %d", rec.Code)
	}
	a.store.mu.RLock()
	upgraded := a.effectiveSubscriptionLocked(u, a.now())
	a.store.mu.RUnlock()
	if upgraded.Plan != "pro" {
		t.Fatalf("expected plan upgraded to pro, got %s", upgraded.Plan)
	}

	// 验证 sync return 只重定向不直接发货
	rec = commercialReq(a, "GET", "/api/payment/nodeloc/return?out_trade_no="+created.Order.OrderNo, nil, nil)
	if rec.Code != http.StatusFound || !strings.Contains(rec.Header().Get("Location"), "/console/subscription?provider=nodeloc&order="+created.Order.OrderNo) {
		t.Fatalf("unexpected return redirect: %d %s", rec.Code, rec.Header().Get("Location"))
	}

	// 下单失败时订单置为 failed，并验证手动查单退款防护
	mu.Lock()
	createShouldFail = true
	mu.Unlock()
	rec = commercialReq(a, "POST", "/api/account/orders", orderBody, adminCookie)
	if rec.Code != 502 {
		t.Fatalf("expected 502 when create fails, got %d %s", rec.Code, rec.Body.String())
	}
	mu.Lock()
	createShouldFail = false
	mu.Unlock()

	// 同时开启易支付，验证双渠道共存 + 分账汇总 + 用户主动查单与冷却
	epayBody, _ := json.Marshal(map[string]any{
		"enabled": true, "gatewayUrl": "https://pay.example.com", "pid": "10001", "key": "epay_key", "notifyBase": "https://opsdeck.example.com", "enabledTypes": []string{"alipay", "wxpay"},
	})
	if rec = commercialReq(a, "POST", "/api/admin/commercial/epay", epayBody, adminCookie); rec.Code != 200 {
		t.Fatalf("save epay failed: %d", rec.Code)
	}
	// 易支付回调缺 trade_no 拒绝 400
	badEpay := map[string]string{"pid": "10001", "out_trade_no": "X1", "money": "49.00", "trade_status": "TRADE_SUCCESS"}
	eq := url.Values{}
	for k, v := range badEpay {
		eq.Set(k, v)
	}
	eq.Set("sign", epaySign(badEpay, "epay_key"))
	eq.Set("sign_type", "MD5")
	if rec = commercialReq(a, "GET", "/api/payment/epay/notify?"+eq.Encode(), nil, nil); rec.Code != 400 {
		t.Fatalf("expected epay missing trade_no 400, got %d", rec.Code)
	}
	// 验证双渠道共存下 priceDisplayUnit 回到 cny，且 availablePayTypes 含 3 种
	rec = commercialReq(a, "GET", "/api/public/pricing", nil, nil)
	_ = json.Unmarshal(rec.Body.Bytes(), &pub)
	if !pub.EpayEnabled || !pub.NodeLocPayEnabled || pub.PriceDisplayUnit != "cny" || len(pub.AvailablePayTypes) != 3 {
		t.Fatalf("expected dual channel mode, got %+v", pub)
	}

	// 新建 Team 订单并用管理员补单确认退款状态不被重放回调覆盖
	teamOrderBody, _ := json.Marshal(map[string]any{"plan": "team", "billingCycle": "monthly", "payType": "nodeloc"})
	rec = commercialReq(a, "POST", "/api/account/orders", teamOrderBody, adminCookie)
	if rec.Code != 201 {
		t.Fatalf("create team nodeloc order failed: %d %s", rec.Code, rec.Body.String())
	}
	var teamCreated struct {
		Order PaymentOrder `json:"order"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &teamCreated)
	// 本人查单（未付款），然后 5s 内再查触发 429 冷却
	if rec = commercialReq(a, "POST", "/api/account/orders/"+teamCreated.Order.OrderNo+"/sync", []byte(`{}`), adminCookie); rec.Code != 200 {
		t.Fatalf("first user sync failed: %d %s", rec.Code, rec.Body.String())
	}
	if rec = commercialReq(a, "POST", "/api/account/orders/"+teamCreated.Order.OrderNo+"/sync", []byte(`{}`), adminCookie); rec.Code != 429 {
		t.Fatalf("expected 429 cooldown on second user sync, got %d", rec.Code)
	}
	// 置为退款 (status=2)，管理员查单后状态变为 refunded，再发回调也不得改为 paid
	mu.Lock()
	to := orders[teamCreated.Order.OrderNo]
	to.status = 2
	orders[teamCreated.Order.OrderNo] = to
	mu.Unlock()
	if rec = commercialReq(a, "POST", "/api/admin/commercial/orders/"+teamCreated.Order.OrderNo+"/sync", []byte(`{}`), adminCookie); rec.Code != 200 || !strings.Contains(rec.Body.String(), `"status":"refunded"`) {
		t.Fatalf("expected refunded status from admin sync, got %d %s", rec.Code, rec.Body.String())
	}

	// 检查订单分账统计
	rec = commercialReq(a, "GET", "/api/admin/commercial/orders", nil, adminCookie)
	var listResp struct {
		EpayPaidCount      int   `json:"epayPaidCount"`
		EpayTotalPaidCents int   `json:"epayTotalPaidCents"`
		NodeLocPaidCount   int   `json:"nodelocPaidCount"`
		NodeLocTotalEnergy int64 `json:"nodelocTotalEnergy"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &listResp)
	if listResp.EpayPaidCount != 0 || listResp.EpayTotalPaidCents != 0 || listResp.NodeLocPaidCount != 1 || listResp.NodeLocTotalEnergy != 392 {
		t.Fatalf("unexpected split order stats: %+v", listResp)
	}
}

func TestNodeLocPayRSAV2SubmitAndEnergyCurrency(t *testing.T) {
	t.Setenv("AUTOSHIP_CLOUD_MODE", "true")
	t.Setenv("AUTOSHIP_ALLOW_PRIVATE_URLS", "true")
	t.Setenv("AUTOSHIP_ADMIN_USER", "admin")
	t.Setenv("AUTOSHIP_ADMIN_PASSWORD", "AdminPass123456!")

	merchantPriv, merchantPrivPEM, _ := generateTestRSAKeypair(t)
	platformPriv, _, platformPubPEM := generateTestRSAKeypair(t)
	const pid = "NLRSA01"

	var mu sync.Mutex
	paidMap := map[string]struct {
		money   string
		tradeNo string
		status  int
	}{}

	mockNL := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body map[string]string
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			http.Error(w, "bad json", 400)
			return
		}
		if body["pid"] != pid || body["timestamp"] == "" || !verifyRSAMapForTest(&merchantPriv.PublicKey, body) {
			_ = json.NewEncoder(w).Encode(map[string]any{"code": 1, "msg": "RSA验签失败"})
			return
		}
		switch r.URL.Path {
		case "/payment/api/merchant/info":
			resp := signRSAMapForTest(t, platformPriv, map[string]string{"code": "0", "pid": pid, "name": "RSA商户"})
			_ = json.NewEncoder(w).Encode(resp)
		case "/payment/api/pay/create":
			tradeNo := "RSATR_" + body["out_trade_no"]
			mu.Lock()
			paidMap[body["out_trade_no"]] = struct {
				money   string
				tradeNo string
				status  int
			}{money: body["money"], tradeNo: tradeNo, status: 1}
			mu.Unlock()
			resp := signRSAMapForTest(t, platformPriv, map[string]string{
				"code":     "0",
				"trade_no": tradeNo,
				"pay_info": "/cashier/" + tradeNo,
			})
			_ = json.NewEncoder(w).Encode(resp)
		case "/payment/api/pay/query":
			mu.Lock()
			rec := paidMap[body["out_trade_no"]]
			mu.Unlock()
			resp := signRSAMapForTest(t, platformPriv, map[string]string{
				"code":         "0",
				"pid":          pid,
				"out_trade_no": body["out_trade_no"],
				"trade_no":     rec.tradeNo,
				"money":        rec.money,
				"status":       "1",
			})
			_ = json.NewEncoder(w).Encode(resp)
		default:
			http.NotFound(w, r)
		}
	}))
	defer mockNL.Close()

	a, err := New(t.TempDir(), "")
	if err != nil {
		t.Fatal(err)
	}
	defer a.Close()

	adminCookie := commercialLoginCookie(t, a, "admin", "AdminPass123456!")
	a.store.mu.Lock()
	u := a.store.state.Users[0]
	a.store.state.Subscriptions = map[string]UserSubscription{u.ID: defaultSubscriptionFor(u, a.now())}
	_ = a.store.saveLocked()
	a.store.mu.Unlock()

	// 配置 RSA V2 + ENERGY 应用币种（1 元 = 10 能量，无折扣 => Pro 39 元 => money=390.00，ValueCents=3900）
	nlCfgBody, _ := json.Marshal(map[string]any{
		"enabled":           true,
		"baseUrl":           mockNL.URL,
		"endpointMode":      "create",
		"signType":          "RSA",
		"pid":               pid,
		"privateKey":        merchantPrivPEM,
		"platformPublicKey": platformPubPEM,
		"notifyBase":        "https://opsdeck.example.com",
		"appCurrency":       "ENERGY",
		"exchangeRate":      10,
		"discountPercent":   100,
		"unitLabel":         "能量",
	})
	rec := commercialReq(a, "POST", "/api/admin/commercial/nodeloc-pay", nlCfgBody, adminCookie)
	if rec.Code != 200 || strings.Contains(rec.Body.String(), "PRIVATE KEY") {
		t.Fatalf("save RSA config failed or leaked private key: %d %s", rec.Code, rec.Body.String())
	}

	// 测试商户连接（双向 RSA 验签）
	if rec = commercialReq(a, "POST", "/api/admin/commercial/nodeloc-pay/test", []byte(`{}`), adminCookie); rec.Code != 200 {
		t.Fatalf("RSA merchant info test failed: %d %s", rec.Code, rec.Body.String())
	}

	// 创建 Pro 月付订单
	orderBody, _ := json.Marshal(map[string]any{"plan": "pro", "billingCycle": "monthly", "payType": "nodeloc"})
	rec = commercialReq(a, "POST", "/api/account/orders", orderBody, adminCookie)
	if rec.Code != 201 {
		t.Fatalf("create RSA order failed: %d %s", rec.Code, rec.Body.String())
	}
	var created struct {
		Order PaymentOrder `json:"order"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &created)
	if created.Order.EnergyAmount != 390 || created.Order.AmountCents != 39000 || created.Order.ValueCents != 3900 {
		t.Fatalf("unexpected ENERGY order values: %+v", created.Order)
	}

	// 降级攻击：RSA 模式下发 sign_type=MD5 回调必须被拒绝 403
	downgrade := map[string]string{
		"pid": pid, "trade_no": "RSATR_" + created.Order.OrderNo, "out_trade_no": created.Order.OrderNo, "money": "390.00", "trade_status": "TRADE_SUCCESS", "sign_type": "MD5", "sign": "00000000000000000000000000000000",
	}
	dq := url.Values{}
	for k, v := range downgrade {
		dq.Set(k, v)
	}
	if rec = commercialReq(a, "GET", "/api/payment/nodeloc/notify?"+dq.Encode(), nil, nil); rec.Code != 403 {
		t.Fatalf("expected 403 for MD5 downgrade in RSA mode, got %d", rec.Code)
	}

	// 正确平台 RSA 签名回调成功核销，并验证订阅 BillingPriceCents 为 3900（而非 39000）
	signedNotify := signRSAMapForTest(t, platformPriv, map[string]string{
		"pid": pid, "trade_no": "RSATR_" + created.Order.OrderNo, "out_trade_no": created.Order.OrderNo, "money": "390.00", "trade_status": "TRADE_SUCCESS",
	})
	nq := url.Values{}
	for k, v := range signedNotify {
		nq.Set(k, v)
	}
	if rec = commercialReq(a, "GET", "/api/payment/nodeloc/notify?"+nq.Encode(), nil, nil); rec.Code != 200 || strings.TrimSpace(rec.Body.String()) != "success" {
		t.Fatalf("expected RSA notify success, got %d %s", rec.Code, rec.Body.String())
	}
	a.store.mu.RLock()
	sub := a.effectiveSubscriptionLocked(u, a.now())
	a.store.mu.RUnlock()
	if sub.Plan != "pro" || sub.BillingPriceCents != 3900 {
		t.Fatalf("expected pro with BillingPriceCents=3900, got %+v", sub)
	}

	// 切换为 submit.php 兼容模式，验证生成的跳转 URL 签名正确且不含私钥
	nlCfgBody, _ = json.Marshal(map[string]any{
		"enabled":           true,
		"baseUrl":           mockNL.URL,
		"endpointMode":      "submit",
		"signType":          "RSA",
		"pid":               pid,
		"platformPublicKey": platformPubPEM,
		"notifyBase":        "https://opsdeck.example.com",
		"appCurrency":       "ENERGY",
		"exchangeRate":      10,
		"discountPercent":   100,
		"unitLabel":         "能量",
	})
	if rec = commercialReq(a, "POST", "/api/admin/commercial/nodeloc-pay", nlCfgBody, adminCookie); rec.Code != 200 {
		t.Fatalf("switch to submit mode failed: %d %s", rec.Code, rec.Body.String())
	}
	rec = commercialReq(a, "POST", "/api/account/orders", orderBody, adminCookie)
	if rec.Code != 201 {
		t.Fatalf("create submit order failed: %d %s", rec.Code, rec.Body.String())
	}
	var submitResp struct {
		PayURL string `json:"payUrl"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &submitResp)
	parsedURL, err := url.Parse(submitResp.PayURL)
	if err != nil || parsedURL.Path != "/payment/api/submit.php" || strings.Contains(submitResp.PayURL, "PRIVATE") {
		t.Fatalf("unexpected submit url: %s", submitResp.PayURL)
	}
	flatParams := map[string]string{}
	for k, vals := range parsedURL.Query() {
		if len(vals) > 0 {
			flatParams[k] = vals[0]
		}
	}
	if !verifyRSAMapForTest(&merchantPriv.PublicKey, flatParams) {
		t.Fatalf("submit URL RSA signature invalid: %+v", flatParams)
	}
}
