//go:build commercial

// 作者：Lethe；创建日期：2026-12-24。
// NodeLoc 能量星球支付集成（易支付兼容 V2 / submit.php 兼容）：支持 RSA V2 与 MD5 双签名模式、独立定价折扣、主动查单二次确认与幂等核销。
package app

import (
	"bytes"
	"context"
	"crypto"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"io"
	"math"
	"net/http"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"time"
)

const (
	defaultNodeLocPayBaseURL   = "https://www.nodeloc.com"
	defaultNodeLocExchangeRate = int64(10)
	defaultNodeLocUnitLabel    = "能量"
	maxNodeLocEnergyAmount     = int64(100000000)

	nodelocSecretPurpose     = "autoship-nodeloc-pay-secret-v1"
	nodelocPrivateKeyPurpose = "autoship-nodeloc-pay-private-key-v1"
	nodelocSyncCooldown      = 5 * time.Second
)

type resolvedNodeLocPay struct {
	Enabled           bool
	BaseURL           string
	EndpointMode      string // create / submit
	SignType          string // RSA / MD5
	PID               string
	SecretKey         string
	PrivateKey        *rsa.PrivateKey
	PlatformPublicKey *rsa.PublicKey
	NotifyBase        string
	AppCurrency       string // CNY / ENERGY
	ExchangeRate      int64
	DiscountPercent   int
	UnitLabel         string
}

type nodeLocPlanQuote struct {
	MonthlyEnergy      int64  `json:"monthlyEnergy"`
	YearlyEnergy       int64  `json:"yearlyEnergy"`
	MonthlyBaseEnergy  int64  `json:"monthlyBaseEnergy"`
	YearlyBaseEnergy   int64  `json:"yearlyBaseEnergy"`
	MonthlyCustom      bool   `json:"monthlyCustom"`
	YearlyCustom       bool   `json:"yearlyCustom"`
	MonthlySubmitMoney string `json:"monthlySubmitMoney,omitempty"`
	YearlySubmitMoney  string `json:"yearlySubmitMoney,omitempty"`
	MonthlySubmitCents int    `json:"-"`
	YearlySubmitCents  int    `json:"-"`
	MonthlyValueCents  int    `json:"-"`
	YearlyValueCents   int    `json:"-"`
}

func orderProvider(o PaymentOrder) string {
	p := strings.ToLower(strings.TrimSpace(o.Provider))
	if p == "nodeloc" || strings.ToLower(strings.TrimSpace(o.PayType)) == "nodeloc" {
		return "nodeloc"
	}
	return "epay"
}

func orderValueCents(o PaymentOrder) int {
	if o.ValueCents > 0 {
		return o.ValueCents
	}
	return o.AmountCents
}

func normalizeNodeLocBaseURL(raw string) string {
	u := strings.TrimRight(strings.TrimSpace(raw), "/")
	if u == "" {
		return defaultNodeLocPayBaseURL
	}
	// 容忍用户误贴了 /payment/api 或 /payment/api/submit.php 后缀，统一归一化为站点根地址。
	for _, suffix := range []string{"/payment/api/pay/create", "/payment/api/submit.php", "/payment/api"} {
		if strings.HasSuffix(strings.ToLower(u), suffix) {
			u = strings.TrimRight(u[:len(u)-len(suffix)], "/")
		}
	}
	if u == "" {
		return defaultNodeLocPayBaseURL
	}
	return u
}

func normalizeNodeLocEndpointMode(raw string) string {
	if strings.EqualFold(strings.TrimSpace(raw), "submit") {
		return "submit"
	}
	return "create"
}

func normalizeNodeLocSignType(raw string) string {
	if strings.EqualFold(strings.TrimSpace(raw), "MD5") {
		return "MD5"
	}
	return "RSA"
}

func normalizeNodeLocAppCurrency(raw string) string {
	if strings.EqualFold(strings.TrimSpace(raw), "ENERGY") {
		return "ENERGY"
	}
	return "CNY"
}

func normalizeNodeLocExchangeRate(rate int64) int64 {
	if rate <= 0 {
		return defaultNodeLocExchangeRate
	}
	return rate
}

func normalizeNodeLocDiscountPercent(pct int) int {
	if pct <= 0 {
		return 100
	}
	if pct > 100 {
		return 100
	}
	return pct
}

func normalizeNodeLocUnitLabel(label string) string {
	label = strings.TrimSpace(label)
	if label == "" {
		return defaultNodeLocUnitLabel
	}
	return label
}

func normalizePEMInput(raw, header string) string {
	s := strings.TrimSpace(raw)
	s = strings.ReplaceAll(s, "\\n", "\n")
	if s == "" || strings.Contains(s, "-----BEGIN ") {
		return s
	}
	// 允许后台直接粘贴裸 Base64 密钥文本，自动包装为标准 PEM 块。
	compact := strings.Map(func(r rune) rune {
		if r == '\r' || r == '\n' || r == ' ' || r == '\t' {
			return -1
		}
		return r
	}, s)
	var b strings.Builder
	b.WriteString("-----BEGIN ")
	b.WriteString(header)
	b.WriteString("-----\n")
	for i := 0; i < len(compact); i += 64 {
		end := i + 64
		if end > len(compact) {
			end = len(compact)
		}
		b.WriteString(compact[i:end])
		b.WriteByte('\n')
	}
	b.WriteString("-----END ")
	b.WriteString(header)
	b.WriteString("-----")
	return b.String()
}

func parseRSAPrivateKeyPEM(raw string) (*rsa.PrivateKey, error) {
	normalized := normalizePEMInput(raw, "PRIVATE KEY")
	block, _ := pem.Decode([]byte(normalized))
	if block == nil {
		return nil, errors.New("RSA 商户私钥 PEM 格式无效")
	}
	if key, err := x509.ParsePKCS8PrivateKey(block.Bytes); err == nil {
		rsaKey, ok := key.(*rsa.PrivateKey)
		if !ok {
			return nil, errors.New("商户私钥不是 RSA 类型")
		}
		return rsaKey, nil
	}
	if rsaKey, err := x509.ParsePKCS1PrivateKey(block.Bytes); err == nil {
		return rsaKey, nil
	}
	return nil, errors.New("无法解析 RSA 商户私钥（仅支持 PKCS#8 或 PKCS#1）")
}

func parseRSAPublicKeyPEM(raw string) (*rsa.PublicKey, error) {
	normalized := normalizePEMInput(raw, "PUBLIC KEY")
	block, _ := pem.Decode([]byte(normalized))
	if block == nil {
		return nil, errors.New("RSA 平台公钥 PEM 格式无效")
	}
	if key, err := x509.ParsePKIXPublicKey(block.Bytes); err == nil {
		rsaPub, ok := key.(*rsa.PublicKey)
		if !ok {
			return nil, errors.New("平台公钥不是 RSA 类型")
		}
		return rsaPub, nil
	}
	if rsaPub, err := x509.ParsePKCS1PublicKey(block.Bytes); err == nil {
		return rsaPub, nil
	}
	return nil, errors.New("无法解析 RSA 平台公钥（仅支持 PKIX 或 PKCS#1）")
}

// epayCanonicalContent 按 NodeLoc / 易支付规范构造签名原串：剔除 sign、sign_type 与空值/纯空白，按参数名升序拼接未编码 k=v&...。
func epayCanonicalContent(params map[string]string) string {
	keys := make([]string, 0, len(params))
	for k, v := range params {
		if k == "sign" || k == "sign_type" || strings.TrimSpace(v) == "" {
			continue
		}
		keys = append(keys, k)
	}
	sort.Strings(keys)
	var b strings.Builder
	for i, k := range keys {
		if i > 0 {
			b.WriteByte('&')
		}
		b.WriteString(k)
		b.WriteByte('=')
		b.WriteString(params[k])
	}
	return b.String()
}

func nodeLocSignParams(cfg resolvedNodeLocPay, params map[string]string, now time.Time) (map[string]string, error) {
	out := make(map[string]string, len(params)+3)
	for k, v := range params {
		if k == "sign" || k == "sign_type" {
			continue
		}
		if strings.TrimSpace(v) != "" {
			out[k] = v
		}
	}
	if cfg.SignType == "RSA" {
		if cfg.PrivateKey == nil {
			return nil, errors.New("NodeLoc RSA 商户私钥未配置")
		}
		if strings.TrimSpace(out["timestamp"]) == "" {
			out["timestamp"] = strconv.FormatInt(now.Unix(), 10)
		}
		out["sign_type"] = "RSA"
		content := epayCanonicalContent(out)
		digest := sha256.Sum256([]byte(content))
		sig, err := rsa.SignPKCS1v15(rand.Reader, cfg.PrivateKey, crypto.SHA256, digest[:])
		if err != nil {
			return nil, errors.New("生成 NodeLoc RSA 签名失败")
		}
		out["sign"] = base64.StdEncoding.EncodeToString(sig)
		return out, nil
	}
	if strings.TrimSpace(cfg.SecretKey) == "" {
		return nil, errors.New("NodeLoc MD5 商户密钥未配置")
	}
	out["sign_type"] = "MD5"
	out["sign"] = epaySign(out, cfg.SecretKey)
	return out, nil
}

func nodeLocVerifyParams(cfg resolvedNodeLocPay, params map[string]string) bool {
	sig := strings.TrimSpace(params["sign"])
	if sig == "" {
		return false
	}
	sigType := strings.ToUpper(strings.TrimSpace(params["sign_type"]))
	if cfg.SignType == "RSA" {
		// RSA V2 模式下严禁降级为 MD5 验签。
		if sigType != "RSA" || cfg.PlatformPublicKey == nil {
			return false
		}
		rawSig, err := base64.StdEncoding.DecodeString(sig)
		if err != nil || len(rawSig) == 0 {
			return false
		}
		content := epayCanonicalContent(params)
		digest := sha256.Sum256([]byte(content))
		return rsa.VerifyPKCS1v15(cfg.PlatformPublicKey, crypto.SHA256, digest[:], rawSig) == nil
	}
	if sigType != "" && sigType != "MD5" {
		return false
	}
	if strings.TrimSpace(cfg.SecretKey) == "" {
		return false
	}
	return epayVerify(params, cfg.SecretKey)
}

func (a *App) resolveNodeLocPayConfigLocked() (resolvedNodeLocPay, bool) {
	defaults := resolvedNodeLocPay{
		BaseURL:         defaultNodeLocPayBaseURL,
		EndpointMode:    "create",
		SignType:        "RSA",
		AppCurrency:     "CNY",
		ExchangeRate:    defaultNodeLocExchangeRate,
		DiscountPercent: 100,
		UnitLabel:       defaultNodeLocUnitLabel,
	}
	if a.store == nil || a.store.state.NodeLocPayConfig == nil {
		return defaults, false
	}
	cfg := a.store.state.NodeLocPayConfig
	out := resolvedNodeLocPay{
		Enabled:         cfg.Enabled,
		BaseURL:         normalizeNodeLocBaseURL(cfg.BaseURL),
		EndpointMode:    normalizeNodeLocEndpointMode(cfg.EndpointMode),
		SignType:        normalizeNodeLocSignType(cfg.SignType),
		PID:             strings.TrimSpace(cfg.PID),
		NotifyBase:      strings.TrimRight(strings.TrimSpace(cfg.NotifyBase), "/"),
		AppCurrency:     normalizeNodeLocAppCurrency(cfg.AppCurrency),
		ExchangeRate:    normalizeNodeLocExchangeRate(cfg.ExchangeRate),
		DiscountPercent: normalizeNodeLocDiscountPercent(cfg.DiscountPercent),
		UnitLabel:       normalizeNodeLocUnitLabel(cfg.UnitLabel),
	}
	if cfg.Secret != "" {
		if plain, err := a.store.decryptString(nodelocSecretPurpose, cfg.Secret); err == nil {
			out.SecretKey = strings.TrimSpace(plain)
		}
	}
	if cfg.PrivateKey != "" {
		if plain, err := a.store.decryptString(nodelocPrivateKeyPurpose, cfg.PrivateKey); err == nil {
			if pk, parseErr := parseRSAPrivateKeyPEM(plain); parseErr == nil {
				out.PrivateKey = pk
			}
		}
	}
	if strings.TrimSpace(cfg.PlatformPublicKey) != "" {
		if pub, parseErr := parseRSAPublicKeyPEM(cfg.PlatformPublicKey); parseErr == nil {
			out.PlatformPublicKey = pub
		}
	}
	if !out.Enabled || out.BaseURL == "" || out.PID == "" {
		return out, false
	}
	if out.SignType == "RSA" {
		if out.PrivateKey == nil || out.PlatformPublicKey == nil {
			return out, false
		}
		return out, true
	}
	if out.SecretKey == "" {
		return out, false
	}
	return out, true
}

func computeNodeLocCycleQuote(cnyCents int, customEnergy int64, cfg resolvedNodeLocPay) (energy int64, baseEnergy int64, isCustom bool, submitCents int, valueCents int) {
	rate := normalizeNodeLocExchangeRate(cfg.ExchangeRate)
	discount := normalizeNodeLocDiscountPercent(cfg.DiscountPercent)
	if cnyCents > 0 {
		baseEnergy = int64(math.Round(float64(cnyCents) / 100.0 * float64(rate)))
		if baseEnergy < 1 {
			baseEnergy = 1
		}
	}
	if customEnergy > 0 {
		energy = customEnergy
		isCustom = true
		if cfg.AppCurrency == "ENERGY" {
			submitCents = int(energy * 100)
		} else {
			submitCents = int(math.Round(float64(energy) * 100.0 / float64(rate)))
			if submitCents < 1 {
				submitCents = 1
			}
		}
		valueCents = int(math.Round(float64(energy) * 100.0 / float64(rate)))
		if valueCents < 1 {
			valueCents = 1
		}
		return
	}
	if cnyCents <= 0 {
		return
	}
	if cfg.AppCurrency == "ENERGY" {
		energy = int64(math.Round(float64(cnyCents) / 100.0 * float64(rate) * float64(discount) / 100.0))
		if energy < 1 {
			energy = 1
		}
		submitCents = int(energy * 100)
		valueCents = int(math.Round(float64(cnyCents) * float64(discount) / 100.0))
		if valueCents < 1 {
			valueCents = 1
		}
		return
	}
	submitCents = int(math.Round(float64(cnyCents) * float64(discount) / 100.0))
	if submitCents < 1 {
		submitCents = 1
	}
	energy = int64(math.Round(float64(submitCents) / 100.0 * float64(rate)))
	if energy < 1 {
		energy = 1
	}
	valueCents = submitCents
	return
}

func buildNodeLocPlanQuote(p PlanPricingConfig, cfg resolvedNodeLocPay) nodeLocPlanQuote {
	me, mbe, mc, ms, mv := computeNodeLocCycleQuote(p.MonthlyPriceCents, p.MonthlyEnergyPrice, cfg)
	ye, ybe, yc, ys, yv := computeNodeLocCycleQuote(p.YearlyPriceCents, p.YearlyEnergyPrice, cfg)
	q := nodeLocPlanQuote{
		MonthlyEnergy:      me,
		YearlyEnergy:       ye,
		MonthlyBaseEnergy:  mbe,
		YearlyBaseEnergy:   ybe,
		MonthlyCustom:      mc,
		YearlyCustom:       yc,
		MonthlySubmitCents: ms,
		YearlySubmitCents:  ys,
		MonthlyValueCents:  mv,
		YearlyValueCents:   yv,
	}
	if ms > 0 {
		q.MonthlySubmitMoney = formatCentsYuan(ms)
	}
	if ys > 0 {
		q.YearlySubmitMoney = formatCentsYuan(ys)
	}
	return q
}

func resolveCallbackBase(notifyBase string, req *http.Request) string {
	base := strings.TrimRight(strings.TrimSpace(notifyBase), "/")
	if base != "" {
		return base
	}
	if req == nil {
		return ""
	}
	scheme := "https"
	if proto := strings.TrimSpace(req.Header.Get("X-Forwarded-Proto")); proto != "" {
		scheme = strings.TrimSpace(strings.Split(proto, ",")[0])
	} else if req.TLS == nil {
		scheme = "http"
	}
	if host := strings.TrimSpace(req.Host); host != "" {
		return strings.TrimRight(scheme+"://"+host, "/")
	}
	return ""
}

func (a *App) nodeLocHTTPClient() *http.Client {
	return &http.Client{
		Transport: outboundTransport(),
		Timeout:   12 * time.Second,
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}
}

func stringifyFlatJSONMap(data map[string]any) map[string]string {
	out := make(map[string]string, len(data))
	for k, v := range data {
		if v == nil {
			continue
		}
		switch val := v.(type) {
		case string:
			out[k] = val
		case json.Number:
			out[k] = val.String()
		case bool:
			if val {
				out[k] = "true"
			} else {
				out[k] = "false"
			}
		}
	}
	return out
}

func codeIsZero(v any) bool {
	switch val := v.(type) {
	case json.Number:
		return val.String() == "0"
	case string:
		return strings.TrimSpace(val) == "0"
	case float64:
		return val == 0
	case int:
		return val == 0
	}
	return false
}

func parseNodeLocStatus(v any) int {
	switch val := v.(type) {
	case json.Number:
		n, err := strconv.Atoi(strings.TrimSpace(val.String()))
		if err == nil {
			return n
		}
	case string:
		n, err := strconv.Atoi(strings.TrimSpace(val))
		if err == nil {
			return n
		}
	case float64:
		return int(val)
	case int:
		return val
	}
	return -1
}

func parseNodeLocResponseMessage(data map[string]any, fallback string) string {
	for _, key := range []string{"msg", "message", "error"} {
		if s, ok := data[key].(string); ok && strings.TrimSpace(s) != "" {
			return strings.TrimSpace(s)
		}
	}
	return fallback
}

func (a *App) nodeLocPostJSON(ctx context.Context, endpoint string, payload map[string]string) (map[string]any, error) {
	bodyBytes, err := json.Marshal(payload)
	if err != nil {
		return nil, errors.New("构造 NodeLoc 请求参数失败")
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(bodyBytes))
	if err != nil {
		return nil, errors.New("构造 NodeLoc 请求失败")
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")
	client := a.nodeLocHTTPClient()
	defer client.CloseIdleConnections()
	resp, err := client.Do(req)
	if err != nil {
		return nil, errors.New("请求 NodeLoc 支付接口失败，请检查网络或网关地址")
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return nil, errors.New("读取 NodeLoc 支付接口响应失败")
	}
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.UseNumber()
	var parsed map[string]any
	if err := dec.Decode(&parsed); err != nil {
		if resp.StatusCode >= 400 {
			return nil, fmt.Errorf("NodeLoc 支付接口返回 HTTP %d", resp.StatusCode)
		}
		return nil, errors.New("NodeLoc 支付接口响应不是有效 JSON")
	}
	return parsed, nil
}

func sanitizeNodeLocPayURL(rawPayInfo, baseURL string) (string, error) {
	target := strings.TrimSpace(rawPayInfo)
	if target == "" {
		return "", errors.New("NodeLoc 未返回收银页地址")
	}
	if strings.HasPrefix(target, "/") && !strings.HasPrefix(target, "//") {
		target = strings.TrimRight(baseURL, "/") + target
	}
	u, err := url.Parse(target)
	if err != nil || u.Host == "" {
		return "", errors.New("NodeLoc 返回的收银页地址无效")
	}
	scheme := strings.ToLower(u.Scheme)
	if scheme != "https" && scheme != "http" {
		return "", errors.New("NodeLoc 返回了不支持的收银页协议")
	}
	if strings.HasPrefix(strings.ToLower(baseURL), "https://") && scheme != "https" {
		return "", errors.New("NodeLoc 收银页地址必须使用 HTTPS")
	}
	return u.String(), nil
}

func (a *App) buildNodeLocSubmitURL(cfg resolvedNodeLocPay, order PaymentOrder, req *http.Request) (string, error) {
	base := resolveCallbackBase(cfg.NotifyBase, req)
	cycleLabel := "月付"
	if order.BillingCycle == "yearly" {
		cycleLabel = "年付"
	}
	params := map[string]string{
		"pid":          cfg.PID,
		"out_trade_no": order.OrderNo,
		"notify_url":   base + "/api/payment/nodeloc/notify",
		"return_url":   base + "/api/payment/nodeloc/return?order=" + url.QueryEscape(order.OrderNo),
		"name":         fmt.Sprintf("云舵 OpsDeck %s（%s）", order.PlanName, cycleLabel),
		"money":        formatCentsYuan(order.AmountCents),
	}
	signed, err := nodeLocSignParams(cfg, params, a.now())
	if err != nil {
		return "", err
	}
	q := url.Values{}
	for k, v := range signed {
		q.Set(k, v)
	}
	return cfg.BaseURL + "/payment/api/submit.php?" + q.Encode(), nil
}

func (a *App) callNodeLocCreateOrder(ctx context.Context, cfg resolvedNodeLocPay, order PaymentOrder, req *http.Request) (string, string, error) {
	base := resolveCallbackBase(cfg.NotifyBase, req)
	cycleLabel := "月付"
	if order.BillingCycle == "yearly" {
		cycleLabel = "年付"
	}
	params := map[string]string{
		"pid":          cfg.PID,
		"out_trade_no": order.OrderNo,
		"notify_url":   base + "/api/payment/nodeloc/notify",
		"return_url":   base + "/api/payment/nodeloc/return?order=" + url.QueryEscape(order.OrderNo),
		"name":         fmt.Sprintf("云舵 OpsDeck %s（%s）", order.PlanName, cycleLabel),
		"money":        formatCentsYuan(order.AmountCents),
	}
	signed, err := nodeLocSignParams(cfg, params, a.now())
	if err != nil {
		return "", "", err
	}
	respMap, err := a.nodeLocPostJSON(ctx, cfg.BaseURL+"/payment/api/pay/create", signed)
	if err != nil {
		return "", "", err
	}
	if !codeIsZero(respMap["code"]) {
		return "", "", errors.New(parseNodeLocResponseMessage(respMap, "NodeLoc 创建订单失败"))
	}
	flat := stringifyFlatJSONMap(respMap)
	if cfg.SignType == "RSA" && strings.TrimSpace(flat["sign"]) != "" {
		if !nodeLocVerifyParams(cfg, flat) {
			return "", "", errors.New("NodeLoc 下单响应 RSA 签名校验失败")
		}
	}
	payInfo := strings.TrimSpace(flat["pay_info"])
	if payInfo == "" {
		payInfo = strings.TrimSpace(flat["payurl"])
	}
	payURL, err := sanitizeNodeLocPayURL(payInfo, cfg.BaseURL)
	if err != nil {
		return "", "", err
	}
	return payURL, strings.TrimSpace(flat["trade_no"]), nil
}

type nodeLocQueryResult struct {
	Status     int
	TradeNo    string
	OutTradeNo string
	PID        string
	MoneyRaw   string
}

func (a *App) callNodeLocQueryOrder(ctx context.Context, cfg resolvedNodeLocPay, order PaymentOrder) (nodeLocQueryResult, error) {
	params := map[string]string{
		"pid":          cfg.PID,
		"out_trade_no": order.OrderNo,
	}
	if strings.TrimSpace(order.TradeNo) != "" {
		params["trade_no"] = strings.TrimSpace(order.TradeNo)
	}
	signed, err := nodeLocSignParams(cfg, params, a.now())
	if err != nil {
		return nodeLocQueryResult{}, err
	}
	respMap, err := a.nodeLocPostJSON(ctx, cfg.BaseURL+"/payment/api/pay/query", signed)
	if err != nil {
		return nodeLocQueryResult{}, err
	}
	if !codeIsZero(respMap["code"]) {
		return nodeLocQueryResult{}, errors.New(parseNodeLocResponseMessage(respMap, "NodeLoc 查询订单失败"))
	}
	flat := stringifyFlatJSONMap(respMap)
	if cfg.SignType == "RSA" && strings.TrimSpace(flat["sign"]) != "" {
		if !nodeLocVerifyParams(cfg, flat) {
			return nodeLocQueryResult{}, errors.New("NodeLoc 查单响应 RSA 签名校验失败")
		}
	}
	return nodeLocQueryResult{
		Status:     parseNodeLocStatus(respMap["status"]),
		TradeNo:    strings.TrimSpace(flat["trade_no"]),
		OutTradeNo: strings.TrimSpace(flat["out_trade_no"]),
		PID:        strings.TrimSpace(flat["pid"]),
		MoneyRaw:   strings.TrimSpace(flat["money"]),
	}, nil
}

func validateNodeLocQueryAgainstOrder(res nodeLocQueryResult, cfg resolvedNodeLocPay, order PaymentOrder) error {
	if res.PID != "" && res.PID != cfg.PID {
		return errors.New("查单返回的商户号不匹配")
	}
	if res.OutTradeNo != "" && res.OutTradeNo != order.OrderNo {
		return errors.New("查单返回的商户订单号不匹配")
	}
	if res.MoneyRaw != "" {
		paidCents, err := parseYuanToCents(res.MoneyRaw)
		if err != nil || paidCents != order.AmountCents {
			return errors.New("查单返回的支付金额与订单不一致")
		}
	}
	return nil
}

// ---------- 管理后台配置与连通测试 ----------

func (a *App) adminCommercialGetNodeLocPayHTTP(w http.ResponseWriter, r *http.Request) {
	if _, ok := a.requireCommercialAdmin(w, r); !ok {
		return
	}
	a.store.mu.RLock()
	var out NodeLocPayConfig
	if a.store.state.NodeLocPayConfig != nil {
		out = *a.store.state.NodeLocPayConfig
		out.HasSecret = out.Secret != ""
		out.Secret = ""
		out.HasPrivateKey = out.PrivateKey != ""
		out.PrivateKey = ""
		out.BaseURL = normalizeNodeLocBaseURL(out.BaseURL)
		out.EndpointMode = normalizeNodeLocEndpointMode(out.EndpointMode)
		out.SignType = normalizeNodeLocSignType(out.SignType)
		out.AppCurrency = normalizeNodeLocAppCurrency(out.AppCurrency)
		out.ExchangeRate = normalizeNodeLocExchangeRate(out.ExchangeRate)
		out.DiscountPercent = normalizeNodeLocDiscountPercent(out.DiscountPercent)
		out.UnitLabel = normalizeNodeLocUnitLabel(out.UnitLabel)
	} else {
		out = NodeLocPayConfig{
			BaseURL:         defaultNodeLocPayBaseURL,
			EndpointMode:    "create",
			SignType:        "RSA",
			AppCurrency:     "CNY",
			ExchangeRate:    defaultNodeLocExchangeRate,
			DiscountPercent: 100,
			UnitLabel:       defaultNodeLocUnitLabel,
		}
	}
	_, configured := a.resolveNodeLocPayConfigLocked()
	a.store.mu.RUnlock()
	writeJSON(w, 200, map[string]any{
		"config":     out,
		"configured": configured,
	})
}

func (a *App) adminCommercialSaveNodeLocPayHTTP(w http.ResponseWriter, r *http.Request) {
	if _, ok := a.requireCommercialAdmin(w, r); !ok {
		return
	}
	var in struct {
		Enabled           bool   `json:"enabled"`
		BaseURL           string `json:"baseUrl"`
		EndpointMode      string `json:"endpointMode"`
		SignType          string `json:"signType"`
		PID               string `json:"pid"`
		Secret            string `json:"secret"`
		PrivateKey        string `json:"privateKey"`
		PlatformPublicKey string `json:"platformPublicKey"`
		NotifyBase        string `json:"notifyBase"`
		AppCurrency       string `json:"appCurrency"`
		ExchangeRate      int64  `json:"exchangeRate"`
		DiscountPercent   int    `json:"discountPercent"`
		UnitLabel         string `json:"unitLabel"`
	}
	if !decode(w, r, &in) {
		return
	}
	baseURL := normalizeNodeLocBaseURL(in.BaseURL)
	if u, err := url.Parse(baseURL); err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		fail(w, 400, "NodeLoc 站点地址格式无效，请填写完整 https:// 域名")
		return
	}
	notifyBase := strings.TrimRight(strings.TrimSpace(in.NotifyBase), "/")
	if notifyBase != "" {
		if u, err := url.Parse(notifyBase); err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
			fail(w, 400, "回调根域名格式无效，请填写完整 http(s):// 域名")
			return
		}
	}
	if in.ExchangeRate < 0 || in.ExchangeRate > 1000000 {
		fail(w, 400, "兑换汇率需在 1 到 1000000 之间")
		return
	}
	if in.DiscountPercent < 0 || in.DiscountPercent > 100 {
		fail(w, 400, "能量折扣百分比需在 1 到 100 之间")
		return
	}
	unitLabel := normalizeNodeLocUnitLabel(in.UnitLabel)
	if len([]rune(unitLabel)) > 12 {
		fail(w, 400, "能量单位名称最多 12 个字符")
		return
	}
	endpointMode := normalizeNodeLocEndpointMode(in.EndpointMode)
	signType := normalizeNodeLocSignType(in.SignType)
	appCurrency := normalizeNodeLocAppCurrency(in.AppCurrency)
	exchangeRate := normalizeNodeLocExchangeRate(in.ExchangeRate)
	discountPercent := normalizeNodeLocDiscountPercent(in.DiscountPercent)
	pid := strings.TrimSpace(in.PID)

	platformPub := strings.TrimSpace(in.PlatformPublicKey)
	if platformPub != "" {
		if _, err := parseRSAPublicKeyPEM(platformPub); err != nil {
			fail(w, 400, err.Error())
			return
		}
		platformPub = normalizePEMInput(platformPub, "PUBLIC KEY")
	}
	if strings.TrimSpace(in.PrivateKey) != "" {
		if _, err := parseRSAPrivateKeyPEM(in.PrivateKey); err != nil {
			fail(w, 400, err.Error())
			return
		}
	}

	a.store.mu.Lock()
	defer a.store.mu.Unlock()
	prev := a.store.state.NodeLocPayConfig
	secretEnc := ""
	privEnc := ""
	if prev != nil {
		secretEnc = prev.Secret
		privEnc = prev.PrivateKey
		if strings.TrimSpace(prev.PlatformPublicKey) != "" && in.PlatformPublicKey == "" {
			// 允许显式清空平台公钥以便切换模式或重新粘贴。
		}
	}
	if strings.TrimSpace(in.Secret) != "" {
		enc, err := a.store.encryptString(nodelocSecretPurpose, strings.TrimSpace(in.Secret))
		if err != nil {
			fail(w, 500, "NodeLoc 商户密钥加密失败")
			return
		}
		secretEnc = enc
	}
	if strings.TrimSpace(in.PrivateKey) != "" {
		normalizedPriv := normalizePEMInput(in.PrivateKey, "PRIVATE KEY")
		enc, err := a.store.encryptString(nodelocPrivateKeyPurpose, normalizedPriv)
		if err != nil {
			fail(w, 500, "NodeLoc RSA 商户私钥加密失败")
			return
		}
		privEnc = enc
	}
	if in.Enabled {
		if pid == "" {
			fail(w, 400, "启用 NodeLoc 能量支付前请填写商户 ID（PID）")
			return
		}
		if signType == "RSA" {
			if privEnc == "" || platformPub == "" {
				fail(w, 400, "RSA V2 模式启用前请完整填写商户私钥与平台公钥")
				return
			}
			plainPriv, err := a.store.decryptString(nodelocPrivateKeyPurpose, privEnc)
			if err != nil {
				fail(w, 400, "已保存的 RSA 私钥无法解密，请重新输入")
				return
			}
			if _, err := parseRSAPrivateKeyPEM(plainPriv); err != nil {
				fail(w, 400, err.Error())
				return
			}
		} else {
			if secretEnc == "" {
				fail(w, 400, "MD5 模式启用前请填写商户密钥")
				return
			}
		}
	}

	next := &NodeLocPayConfig{
		Enabled:           in.Enabled,
		BaseURL:           baseURL,
		EndpointMode:      endpointMode,
		SignType:          signType,
		PID:               pid,
		Secret:            secretEnc,
		PrivateKey:        privEnc,
		PlatformPublicKey: platformPub,
		NotifyBase:        notifyBase,
		AppCurrency:       appCurrency,
		ExchangeRate:      exchangeRate,
		DiscountPercent:   discountPercent,
		UnitLabel:         unitLabel,
	}
	a.store.state.NodeLocPayConfig = next
	if err := a.store.saveLocked(); err != nil {
		a.store.state.NodeLocPayConfig = prev
		fail(w, 500, "保存 NodeLoc 能量支付配置失败")
		return
	}
	pub := *next
	pub.HasSecret = pub.Secret != ""
	pub.Secret = ""
	pub.HasPrivateKey = pub.PrivateKey != ""
	pub.PrivateKey = ""
	_, configured := a.resolveNodeLocPayConfigLocked()
	writeJSON(w, 200, map[string]any{
		"ok":         true,
		"config":     pub,
		"configured": configured,
	})
}

func (a *App) adminCommercialTestNodeLocPayHTTP(w http.ResponseWriter, r *http.Request) {
	if _, ok := a.requireCommercialAdmin(w, r); !ok {
		return
	}
	a.store.mu.RLock()
	cfg, _ := a.resolveNodeLocPayConfigLocked()
	a.store.mu.RUnlock()
	if cfg.PID == "" {
		fail(w, 400, "请先保存商户 ID（PID）及对应密钥后再测试连接")
		return
	}
	if cfg.SignType == "RSA" && (cfg.PrivateKey == nil || cfg.PlatformPublicKey == nil) {
		fail(w, 400, "RSA V2 模式请先保存有效的商户私钥与平台公钥")
		return
	}
	if cfg.SignType == "MD5" && cfg.SecretKey == "" {
		fail(w, 400, "MD5 模式请先保存商户密钥")
		return
	}
	signed, err := nodeLocSignParams(cfg, map[string]string{"pid": cfg.PID}, a.now())
	if err != nil {
		fail(w, 400, err.Error())
		return
	}
	started := time.Now()
	respMap, err := a.nodeLocPostJSON(r.Context(), cfg.BaseURL+"/payment/api/merchant/info", signed)
	if err != nil {
		fail(w, 502, err.Error())
		return
	}
	if !codeIsZero(respMap["code"]) {
		fail(w, 502, parseNodeLocResponseMessage(respMap, "NodeLoc 商户信息校验未通过"))
		return
	}
	flat := stringifyFlatJSONMap(respMap)
	if cfg.SignType == "RSA" && strings.TrimSpace(flat["sign"]) != "" && !nodeLocVerifyParams(cfg, flat) {
		fail(w, 502, "NodeLoc 商户信息响应 RSA 签名校验失败，请核对平台公钥")
		return
	}
	writeJSON(w, 200, map[string]any{
		"ok":        true,
		"latencyMs": time.Since(started).Milliseconds(),
		"signType":  cfg.SignType,
		"pid":       firstNonEmpty(flat["pid"], cfg.PID),
		"name":      flat["name"],
		"active":    flat["active"],
		"money":     flat["money"],
		"msg":       parseNodeLocResponseMessage(respMap, "商户接口连通且签名校验通过"),
	})
}

func firstNonEmpty(vals ...string) string {
	for _, v := range vals {
		if strings.TrimSpace(v) != "" {
			return strings.TrimSpace(v)
		}
	}
	return ""
}

// ---------- 用户下单、主动查单与异步回调 ----------

func (a *App) createNodeLocOrderHTTP(w http.ResponseWriter, r *http.Request, u User, planCode, cycle string) {
	a.store.mu.Lock()
	cfg, ready := a.resolveNodeLocPayConfigLocked()
	if !ready {
		a.store.mu.Unlock()
		fail(w, 503, "NodeLoc 能量支付暂未开启或配置不完整")
		return
	}
	pricing, okPlan := a.effectivePricingForLocked(planCode)
	if !okPlan || !pricing.Purchasable {
		a.store.mu.Unlock()
		fail(w, 400, "该套餐暂不支持在线自助下单")
		return
	}
	quote := buildNodeLocPlanQuote(pricing, cfg)
	durationDays := 30
	energyAmount := quote.MonthlyEnergy
	submitCents := quote.MonthlySubmitCents
	valueCents := quote.MonthlyValueCents
	if cycle == "yearly" {
		durationDays = 365
		energyAmount = quote.YearlyEnergy
		submitCents = quote.YearlySubmitCents
		valueCents = quote.YearlyValueCents
	}
	if energyAmount <= 0 || submitCents <= 0 {
		a.store.mu.Unlock()
		fail(w, 400, "当前计费周期未配置有效的能量价格")
		return
	}
	now := a.now()
	current := a.effectiveSubscriptionLocked(u, now)
	if current.Plan != "free" && planRank(current.Plan) > planRank(planCode) && (current.ExpiresAt == nil || current.ExpiresAt.After(now)) {
		a.store.mu.Unlock()
		fail(w, 400, "当前高阶套餐尚未到期，请到期后再购买低阶套餐")
		return
	}
	orderNo := fmt.Sprintf("NLOD%s%s", now.UTC().Format("20060102150405"), strings.ToUpper(newID()[:6]))
	order := PaymentOrder{
		OrderNo:      orderNo,
		Provider:     "nodeloc",
		Currency:     "NL_ENERGY",
		EnergyAmount: energyAmount,
		UnitLabel:    cfg.UnitLabel,
		ValueCents:   valueCents,
		UserID:       u.ID,
		Username:     u.Username,
		Email:        u.Email,
		Plan:         pricing.Code,
		PlanName:     pricing.Name,
		BillingCycle: cycle,
		DurationDays: durationDays,
		AmountCents:  submitCents,
		PayType:      "nodeloc",
		Status:       "pending",
		CreatedAt:    now,
	}
	prev := a.store.state.PaymentOrders
	a.store.state.PaymentOrders = append(a.store.state.PaymentOrders, order)
	if err := a.store.saveLocked(); err != nil {
		a.store.state.PaymentOrders = prev
		a.store.mu.Unlock()
		fail(w, 500, "创建 NodeLoc 支付订单失败")
		return
	}
	// 释放全局状态锁后再发起出站 HTTPS 下单，避免网络抖动阻塞其他请求。
	a.store.mu.Unlock()

	var (
		payURL  string
		tradeNo string
		err     error
	)
	if cfg.EndpointMode == "submit" {
		payURL, err = a.buildNodeLocSubmitURL(cfg, order, r)
	} else {
		payURL, tradeNo, err = a.callNodeLocCreateOrder(r.Context(), cfg, order, r)
	}
	if err != nil {
		a.store.mu.Lock()
		for i := range a.store.state.PaymentOrders {
			if a.store.state.PaymentOrders[i].OrderNo == orderNo && a.store.state.PaymentOrders[i].Status == "pending" {
				a.store.state.PaymentOrders[i].Status = "failed"
				_ = a.store.saveLocked()
				break
			}
		}
		a.store.mu.Unlock()
		fail(w, 502, err.Error())
		return
	}
	if tradeNo != "" {
		a.store.mu.Lock()
		for i := range a.store.state.PaymentOrders {
			if a.store.state.PaymentOrders[i].OrderNo == orderNo && a.store.state.PaymentOrders[i].TradeNo == "" {
				a.store.state.PaymentOrders[i].TradeNo = tradeNo
				_ = a.store.saveLocked()
				order.TradeNo = tradeNo
				break
			}
		}
		a.store.mu.Unlock()
	}
	writeJSON(w, 201, map[string]any{
		"order":  order,
		"payUrl": payURL,
	})
}

func (a *App) syncNodeLocOrderInternal(ctx context.Context, orderNo string, enforceOwner string, enforceCooldown bool) (PaymentOrder, UserSubscription, bool, int, string) {
	a.store.mu.RLock()
	cfg, ready := a.resolveNodeLocPayConfigLocked()
	idx := -1
	for i, o := range a.store.state.PaymentOrders {
		if o.OrderNo == orderNo {
			idx = i
			break
		}
	}
	if idx < 0 {
		a.store.mu.RUnlock()
		return PaymentOrder{}, UserSubscription{}, false, 404, "订单不存在"
	}
	order := a.store.state.PaymentOrders[idx]
	if enforceOwner != "" && order.UserID != enforceOwner {
		a.store.mu.RUnlock()
		return PaymentOrder{}, UserSubscription{}, false, 404, "订单不存在"
	}
	if orderProvider(order) != "nodeloc" {
		var sub UserSubscription
		if u, ok := a.findUserLocked(order.UserID); ok {
			sub = a.effectiveSubscriptionLocked(u, a.now())
		}
		a.store.mu.RUnlock()
		return order, sub, order.Status == "paid", 200, "该订单由易支付异步回调自动确认"
	}
	if order.Status == "refunded" {
		var sub UserSubscription
		if u, ok := a.findUserLocked(order.UserID); ok {
			sub = a.effectiveSubscriptionLocked(u, a.now())
		}
		a.store.mu.RUnlock()
		return order, sub, false, 200, "该订单已退款"
	}
	if order.Status == "paid" {
		var sub UserSubscription
		if u, ok := a.findUserLocked(order.UserID); ok {
			sub = a.effectiveSubscriptionLocked(u, a.now())
		}
		a.store.mu.RUnlock()
		return order, sub, true, 200, "订单已支付生效"
	}
	if !ready {
		a.store.mu.RUnlock()
		return order, UserSubscription{}, false, 503, "NodeLoc 能量支付配置未启用"
	}
	now := a.now()
	if enforceCooldown && order.LastCheckedAt != nil && now.Sub(*order.LastCheckedAt) < nodelocSyncCooldown {
		a.store.mu.RUnlock()
		return order, UserSubscription{}, false, 429, "查询过于频繁，请稍后再试"
	}
	a.store.mu.RUnlock()

	qRes, err := a.callNodeLocQueryOrder(ctx, cfg, order)
	if err != nil {
		return order, UserSubscription{}, false, 502, err.Error()
	}
	if err := validateNodeLocQueryAgainstOrder(qRes, cfg, order); err != nil {
		return order, UserSubscription{}, false, 400, err.Error()
	}

	a.store.mu.Lock()
	defer a.store.mu.Unlock()
	idx = -1
	for i, o := range a.store.state.PaymentOrders {
		if o.OrderNo == orderNo {
			idx = i
			break
		}
	}
	if idx < 0 {
		return PaymentOrder{}, UserSubscription{}, false, 404, "订单不存在"
	}
	if a.store.state.PaymentOrders[idx].Status == "refunded" {
		return a.store.state.PaymentOrders[idx], UserSubscription{}, false, 200, "该订单已退款"
	}
	checkedAt := a.now()
	a.store.state.PaymentOrders[idx].LastCheckedAt = &checkedAt
	if qRes.TradeNo != "" && a.store.state.PaymentOrders[idx].TradeNo == "" {
		a.store.state.PaymentOrders[idx].TradeNo = qRes.TradeNo
	}
	msg := "订单尚未支付完成"
	paid := false
	if qRes.Status == 1 {
		tradeNo := firstNonEmpty(qRes.TradeNo, a.store.state.PaymentOrders[idx].TradeNo, "NL-QUERY-"+orderNo)
		if err := a.applyPaidOrderLocked(idx, tradeNo, checkedAt); err != nil {
			return a.store.state.PaymentOrders[idx], UserSubscription{}, false, 500, "核销订单失败：" + err.Error()
		}
		paid = true
		msg = "支付已确认，套餐权益已自动生效"
	} else if qRes.Status == 2 {
		if a.store.state.PaymentOrders[idx].Status != "refunded" {
			a.store.state.PaymentOrders[idx].Status = "refunded"
			_ = a.store.saveLocked()
		}
		msg = "该订单在 NodeLoc 已退款"
	} else {
		_ = a.store.saveLocked()
	}
	updatedOrder := a.store.state.PaymentOrders[idx]
	var sub UserSubscription
	if u, ok := a.findUserLocked(updatedOrder.UserID); ok {
		sub = a.effectiveSubscriptionLocked(u, checkedAt)
	}
	return updatedOrder, sub, paid, 200, msg
}

func (a *App) findUserLocked(userID string) (User, bool) {
	for _, u := range a.store.state.Users {
		if u.ID == userID {
			return u, true
		}
	}
	return User{}, false
}

func (a *App) accountSyncOrderHTTP(w http.ResponseWriter, r *http.Request) {
	u, ok := a.require(w, r, "")
	if !ok {
		return
	}
	orderNo := strings.TrimSpace(r.PathValue("orderNo"))
	order, sub, paid, code, msg := a.syncNodeLocOrderInternal(r.Context(), orderNo, u.ID, true)
	if code != 200 {
		fail(w, code, msg)
		return
	}
	writeJSON(w, 200, map[string]any{
		"order":        order,
		"subscription": sub,
		"paid":         paid,
		"message":      msg,
	})
}

func (a *App) adminCommercialSyncOrderHTTP(w http.ResponseWriter, r *http.Request) {
	if _, ok := a.requireCommercialAdmin(w, r); !ok {
		return
	}
	orderNo := strings.TrimSpace(r.PathValue("orderNo"))
	order, sub, paid, code, msg := a.syncNodeLocOrderInternal(r.Context(), orderNo, "", false)
	if code != 200 {
		fail(w, code, msg)
		return
	}
	writeJSON(w, 200, map[string]any{
		"order":        order,
		"subscription": sub,
		"paid":         paid,
		"message":      msg,
	})
}

// nodelocPayNotifyHTTP 处理 NodeLoc 异步通知：验签并核对订单参数后，释放锁主动调 /pay/query 二次确认再幂等核销。
func (a *App) nodelocPayNotifyHTTP(w http.ResponseWriter, r *http.Request) {
	params := extractEpayParams(r)
	orderNo := strings.TrimSpace(params["out_trade_no"])
	tradeNo := strings.TrimSpace(params["trade_no"])
	if orderNo == "" || tradeNo == "" {
		http.Error(w, "fail", http.StatusBadRequest)
		return
	}
	paidCents, err := parseYuanToCents(params["money"])
	if err != nil {
		http.Error(w, "fail", http.StatusBadRequest)
		return
	}

	a.store.mu.RLock()
	cfg, ready := a.resolveNodeLocPayConfigLocked()
	if !ready {
		a.store.mu.RUnlock()
		http.Error(w, "fail", http.StatusServiceUnavailable)
		return
	}
	if strings.TrimSpace(params["pid"]) != cfg.PID || !nodeLocVerifyParams(cfg, params) {
		a.store.mu.RUnlock()
		http.Error(w, "fail", http.StatusForbidden)
		return
	}
	if strings.TrimSpace(params["trade_status"]) != "TRADE_SUCCESS" {
		a.store.mu.RUnlock()
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		_, _ = w.Write([]byte("success"))
		return
	}
	idx := -1
	for i, o := range a.store.state.PaymentOrders {
		if o.OrderNo == orderNo {
			idx = i
			break
		}
	}
	if idx < 0 {
		a.store.mu.RUnlock()
		http.Error(w, "fail", http.StatusNotFound)
		return
	}
	order := a.store.state.PaymentOrders[idx]
	a.store.mu.RUnlock()

	if orderProvider(order) != "nodeloc" {
		http.Error(w, "fail", http.StatusForbidden)
		return
	}
	if order.AmountCents != paidCents {
		http.Error(w, "fail", http.StatusBadRequest)
		return
	}
	if order.Status == "paid" || order.Status == "refunded" {
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		_, _ = w.Write([]byte("success"))
		return
	}
	// 二次主动查单确认（避免伪造/重放回调直接发货）。
	qOrder := order
	qOrder.TradeNo = tradeNo
	qRes, err := a.callNodeLocQueryOrder(r.Context(), cfg, qOrder)
	if err != nil {
		http.Error(w, "fail", http.StatusBadGateway)
		return
	}
	if err := validateNodeLocQueryAgainstOrder(qRes, cfg, order); err != nil {
		http.Error(w, "fail", http.StatusBadRequest)
		return
	}
	if qRes.Status != 1 {
		http.Error(w, "fail", http.StatusConflict)
		return
	}

	a.store.mu.Lock()
	defer a.store.mu.Unlock()
	idx = -1
	for i, o := range a.store.state.PaymentOrders {
		if o.OrderNo == orderNo {
			idx = i
			break
		}
	}
	if idx < 0 {
		http.Error(w, "fail", http.StatusNotFound)
		return
	}
	if a.store.state.PaymentOrders[idx].Status == "refunded" {
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		_, _ = w.Write([]byte("success"))
		return
	}
	now := a.now()
	a.store.state.PaymentOrders[idx].LastCheckedAt = &now
	finalTradeNo := firstNonEmpty(qRes.TradeNo, tradeNo)
	if err := a.applyPaidOrderLocked(idx, finalTradeNo, now); err != nil {
		http.Error(w, "fail", http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write([]byte("success"))
}

// nodelocPayReturnHTTP 不凭浏览器回跳参数直接发货，统一跳转控制台触发主动查单核销并刷新订阅。
func (a *App) nodelocPayReturnHTTP(w http.ResponseWriter, r *http.Request) {
	params := extractEpayParams(r)
	orderNo := firstNonEmpty(strings.TrimSpace(params["out_trade_no"]), strings.TrimSpace(params["order"]))
	target := "/console/subscription?provider=nodeloc&order=" + url.QueryEscape(orderNo)
	http.Redirect(w, r, target, http.StatusFound)
}
