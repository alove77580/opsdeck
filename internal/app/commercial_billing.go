// 作者：Lethe；创建日期：2026-12-18。
// 商业化定价目录、彩虹易支付（Epay）下单与异步回调验签、订单流水、以及本机/离线 Ed25519 授权令牌激活管理。
package app

import (
	"crypto/ed25519"
	"crypto/md5"
	"crypto/subtle"
	"crypto/x509"
	"encoding/hex"
	"encoding/pem"
	"errors"
	"fmt"
	"math"
	"net/http"
	"net/url"
	"os"
	"sort"
	"strconv"
	"strings"
	"time"
)

const epaySecretPurpose = "autoship-epay-secret-v1"

// defaultPricingCatalog 返回内置默认商业化套餐定价与官网展示特性。
func defaultPricingCatalog() []PlanPricingConfig {
	return []PlanPricingConfig{
		{
			Code:          "free",
			MaxCreateOrgs: 1, MaxJoinOrgs: 2, MaxOrgMembers: 3,
			Name:              "免费版",
			Subtitle:          "个人开发者日常轻量运维与单机直连加速",
			Badge:             "",
			Highlighted:       false,
			Purchasable:       false,
			ContactSales:      false,
			MonthlyPriceCents: 0,
			YearlyPriceCents:  0,
			MaxServers:        5,
			MaxDevices:        2,
			AIQuotaMonthly:    0,
			Entitlements:      []string{"core.release", "local.accelerate"},
			Features: []string{
				"最多管理 5 台服务器、2 台登录设备",
				"安全原子发布、发布前自动备份与一键回滚",
				"桌面端本机直连加速与基础 SSH 终端",
			},
			SortOrder: 1,
		},
		{
			Code:          "pro",
			MaxCreateOrgs: 3, MaxJoinOrgs: 5, MaxOrgMembers: 10,
			Name:              "专业版 Pro",
			Subtitle:          "全栈开发者与独立工作室的高效自动化工作台",
			Badge:             "最受欢迎",
			Highlighted:       true,
			Purchasable:       true,
			ContactSales:      false,
			MonthlyPriceCents: 3900,
			YearlyPriceCents:  36000,
			MaxServers:        100,
			MaxDevices:        5,
			AIQuotaMonthly:    0,
			Entitlements:      []string{"core.release", "local.accelerate", "plugins.official", "db.workspace", "ai.gateway", "sync.cloud"},
			Features: []string{
				"最多管理 100 台服务器、5 台多端设备同步",
				"解锁官方签名插件市场与多库工作台（MySQL/PG）",
				"支持自有 API Key 接入小柚 AI 智能诊断与记忆增强",
				"多端云同步与桌面离线 14 天宽限期授权",
			},
			SortOrder: 2,
		},
		{
			Code:          "team",
			MaxCreateOrgs: 10, MaxJoinOrgs: 20, MaxOrgMembers: 50,
			Name:              "团队版 Team",
			Subtitle:          "产研团队协作发布、审批门禁与全链路审计",
			Badge:             "团队首选",
			Highlighted:       false,
			Purchasable:       true,
			ContactSales:      false,
			MonthlyPriceCents: 12900,
			YearlyPriceCents:  118800,
			MaxServers:        500,
			MaxDevices:        20,
			AIQuotaMonthly:    0,
			Entitlements:      []string{"core.release", "local.accelerate", "plugins.official", "db.workspace", "db.release_link", "ai.gateway", "sync.cloud", "team.approval", "team.audit"},
			Features: []string{
				"最多管理 500 台服务器、20 台团队设备并发",
				"解锁发布联动 SQL 变更与生产安全门禁",
				"团队发布审批流与全链路操作审计日志",
				"支持小柚 AI 诊断与团队协同能力",
			},
			SortOrder: 3,
		},
		{
			Code:          "enterprise",
			MaxCreateOrgs: 0, MaxJoinOrgs: 0, MaxOrgMembers: 0,
			Name:              "企业版 Enterprise",
			Subtitle:          "内网离线交付、国产数据库与无限制席位授权",
			Badge:             "私有化 / 离线",
			Highlighted:       false,
			Purchasable:       false,
			ContactSales:      true,
			MonthlyPriceCents: 0,
			YearlyPriceCents:  0,
			MaxServers:        0,
			MaxDevices:        0,
			AIQuotaMonthly:    0,
			Entitlements:      []string{"core.release", "local.accelerate", "plugins.official", "db.workspace", "db.release_link", "ai.gateway", "sync.cloud", "team.approval", "team.audit", "db.dm8", "license.offline"},
			Features: []string{
				"不限服务器数、不限登录设备席位",
				"支持达梦 DM8 国产数据库与企业级安全策略",
				"支持 Ed25519 企业离线 License 导入激活",
				"专属私有化部署协助与 SLA 技术支持",
			},
			SortOrder: 4,
		},
	}
}

func clonePricingConfig(in PlanPricingConfig) PlanPricingConfig {
	out := in
	out.Entitlements = append([]string(nil), in.Entitlements...)
	out.Features = append([]string(nil), in.Features...)
	return out
}

// effectivePricingCatalogLocked 合并默认套餐目录与后台自定义定价配置。
func (a *App) effectivePricingCatalogLocked() []PlanPricingConfig {
	defaults := defaultPricingCatalog()
	customByCode := map[string]PlanPricingConfig{}
	if a.store != nil {
		for _, item := range a.store.state.PricingPlans {
			code := strings.ToLower(strings.TrimSpace(item.Code))
			if code != "" {
				customByCode[code] = item
			}
		}
	}
	out := make([]PlanPricingConfig, 0, len(defaults))
	for _, base := range defaults {
		merged := clonePricingConfig(base)
		if custom, ok := customByCode[base.Code]; ok {
			if strings.TrimSpace(custom.Name) != "" {
				merged.Name = strings.TrimSpace(custom.Name)
			}
			merged.MaxCreateOrgs = custom.MaxCreateOrgs
			merged.MaxJoinOrgs = custom.MaxJoinOrgs
			merged.MaxOrgMembers = custom.MaxOrgMembers
			merged.Subtitle = strings.TrimSpace(custom.Subtitle)
			merged.Badge = strings.TrimSpace(custom.Badge)
			merged.Highlighted = custom.Highlighted
			merged.Purchasable = custom.Purchasable
			merged.ContactSales = custom.ContactSales
			if custom.MonthlyPriceCents >= 0 {
				merged.MonthlyPriceCents = custom.MonthlyPriceCents
			}
			if custom.YearlyPriceCents >= 0 {
				merged.YearlyPriceCents = custom.YearlyPriceCents
			}
			if custom.MaxServers >= 0 {
				merged.MaxServers = custom.MaxServers
			}
			if custom.MaxDevices >= 0 {
				merged.MaxDevices = custom.MaxDevices
			}
			if custom.AIQuotaMonthly >= 0 {
				merged.AIQuotaMonthly = custom.AIQuotaMonthly
			}
			if len(custom.Entitlements) > 0 {
				merged.Entitlements = append([]string(nil), custom.Entitlements...)
			}
			if len(custom.Features) > 0 {
				merged.Features = append([]string(nil), custom.Features...)
			}
			if custom.SortOrder > 0 {
				merged.SortOrder = custom.SortOrder
			}
		}
		out = append(out, merged)
	}
	sort.SliceStable(out, func(i, j int) bool {
		return out[i].SortOrder < out[j].SortOrder
	})
	return out
}

// effectivePlanSpecLocked 根据动态定价配置返回对应套餐的运行配额与权益。
func (a *App) effectivePlanSpecLocked(plan string) (PlanSpec, bool) {
	code := strings.ToLower(strings.TrimSpace(plan))
	for _, item := range a.effectivePricingCatalogLocked() {
		if item.Code == code {
			return PlanSpec{
				MaxCreateOrgs: item.MaxCreateOrgs, MaxJoinOrgs: item.MaxJoinOrgs, MaxOrgMembers: item.MaxOrgMembers,
				Code:           item.Code,
				Name:           item.Name,
				MaxServers:     item.MaxServers,
				MaxDevices:     item.MaxDevices,
				AIQuotaMonthly: item.AIQuotaMonthly,
				Entitlements:   append([]string(nil), item.Entitlements...),
			}, true
		}
	}
	return planSpecFor(code)
}

func (a *App) effectivePricingForLocked(plan string) (PlanPricingConfig, bool) {
	code := strings.ToLower(strings.TrimSpace(plan))
	for _, item := range a.effectivePricingCatalogLocked() {
		if item.Code == code {
			return item, true
		}
	}
	return PlanPricingConfig{}, false
}

// ---------- 易支付（彩虹易支付标准协议）配置与验签 ----------

type resolvedEpay struct {
	Enabled      bool
	GatewayURL   string
	PID          string
	Key          string
	NotifyBase   string
	EnabledTypes []string
}

func normalizeEpayTypes(types []string) []string {
	allowed := map[string]bool{"alipay": true, "wxpay": true, "qqpay": true}
	seen := map[string]bool{}
	out := make([]string, 0, len(types))
	for _, raw := range types {
		v := strings.ToLower(strings.TrimSpace(raw))
		if allowed[v] && !seen[v] {
			seen[v] = true
			out = append(out, v)
		}
	}
	if len(out) == 0 {
		return []string{"alipay", "wxpay"}
	}
	return out
}

func (a *App) resolveEpayConfigLocked() (resolvedEpay, bool) {
	if a.store == nil || a.store.state.EpayConfig == nil {
		return resolvedEpay{}, false
	}
	cfg := a.store.state.EpayConfig
	gateway := strings.TrimRight(strings.TrimSpace(cfg.GatewayURL), "/")
	pid := strings.TrimSpace(cfg.PID)
	if !cfg.Enabled || gateway == "" || pid == "" || cfg.Secret == "" {
		return resolvedEpay{}, false
	}
	key, err := a.store.decryptString(epaySecretPurpose, cfg.Secret)
	if err != nil || strings.TrimSpace(key) == "" {
		return resolvedEpay{}, false
	}
	return resolvedEpay{
		Enabled:      cfg.Enabled,
		GatewayURL:   gateway,
		PID:          pid,
		Key:          strings.TrimSpace(key),
		NotifyBase:   strings.TrimRight(strings.TrimSpace(cfg.NotifyBase), "/"),
		EnabledTypes: normalizeEpayTypes(cfg.EnabledTypes),
	}, true
}

// epaySign 按彩虹易支付规范生成 MD5 签名：过滤空值与 sign/sign_type 后按参数名 ASCII 升序拼接，末尾直接追加商户密钥。
func epaySign(params map[string]string, secretKey string) string {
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
	b.WriteString(secretKey)
	sum := md5.Sum([]byte(b.String()))
	return hex.EncodeToString(sum[:])
}

func epayVerify(params map[string]string, secretKey string) bool {
	got := strings.ToLower(strings.TrimSpace(params["sign"]))
	if len(got) != 32 {
		return false
	}
	expected := epaySign(params, secretKey)
	return subtle.ConstantTimeCompare([]byte(got), []byte(expected)) == 1
}

func formatCentsYuan(cents int) string {
	return fmt.Sprintf("%.2f", float64(cents)/100.0)
}

func parseYuanToCents(raw string) (int, error) {
	v, err := strconv.ParseFloat(strings.TrimSpace(raw), 64)
	if err != nil || math.IsNaN(v) || math.IsInf(v, 0) || v < 0 {
		return 0, errors.New("金额格式无效")
	}
	return int(math.Round(v * 100)), nil
}

func (a *App) buildEpaySubmitURL(cfg resolvedEpay, order PaymentOrder, req *http.Request) string {
	base := cfg.NotifyBase
	if base == "" {
		scheme := "https"
		if req != nil {
			if proto := strings.TrimSpace(req.Header.Get("X-Forwarded-Proto")); proto != "" {
				scheme = strings.Split(proto, ",")[0]
			} else if req.TLS == nil {
				scheme = "http"
			}
			if host := strings.TrimSpace(req.Host); host != "" {
				base = scheme + "://" + host
			}
		}
	}
	base = strings.TrimRight(base, "/")
	cycleLabel := "月付"
	if order.BillingCycle == "yearly" {
		cycleLabel = "年付"
	}
	params := map[string]string{
		"pid":          cfg.PID,
		"type":         order.PayType,
		"out_trade_no": order.OrderNo,
		"notify_url":   base + "/api/payment/epay/notify",
		"return_url":   base + "/api/payment/epay/return",
		"name":         fmt.Sprintf("云舵 OpsDeck %s（%s）", order.PlanName, cycleLabel),
		"money":        formatCentsYuan(order.AmountCents),
	}
	sign := epaySign(params, cfg.Key)
	q := url.Values{}
	for k, v := range params {
		q.Set(k, v)
	}
	q.Set("sign", sign)
	q.Set("sign_type", "MD5")
	return cfg.GatewayURL + "/submit.php?" + q.Encode()
}

// ---------- 公开定价与管理后台定价/易支付接口 ----------

func (a *App) publicPricingHTTP(w http.ResponseWriter, r *http.Request) {
	a.store.mu.RLock()
	plans := a.effectivePricingCatalogLocked()
	epay, epayReady := a.resolveEpayConfigLocked()
	a.store.mu.RUnlock()

	payTypes := []string{}
	if epayReady {
		payTypes = epay.EnabledTypes
	}
	writeJSON(w, 200, map[string]any{
		"plans":        plans,
		"epayEnabled":  epayReady,
		"paymentTypes": payTypes,
		"cloudMode":    isCloudMode(),
	})
}

// licensePublicKeyHTTP 公开发行方验签公钥，客户端通过固定 HTTPS 地址建立信任。
func (a *App) licensePublicKeyHTTP(w http.ResponseWriter, r *http.Request) {
	_, _, publicKey, err := a.ensureLicenseKeys()
	if err != nil {
		fail(w, 500, "读取授权公钥失败")
		return
	}
	writeJSON(w, 200, map[string]string{"publicKey": publicKey})
}

func (a *App) adminCommercialGetPricingHTTP(w http.ResponseWriter, r *http.Request) {
	if _, ok := a.requireCommercialAdmin(w, r); !ok {
		return
	}
	a.store.mu.RLock()
	plans := a.effectivePricingCatalogLocked()
	a.store.mu.RUnlock()
	writeJSON(w, 200, map[string]any{"plans": plans})
}

func (a *App) adminCommercialSavePricingHTTP(w http.ResponseWriter, r *http.Request) {
	if _, ok := a.requireCommercialAdmin(w, r); !ok {
		return
	}
	var in struct {
		Plans []PlanPricingConfig `json:"plans"`
	}
	if !decode(w, r, &in) {
		return
	}
	if len(in.Plans) == 0 {
		fail(w, 400, "请提交有效的套餐定价配置")
		return
	}
	validCodes := map[string]bool{"free": true, "pro": true, "team": true, "enterprise": true}
	sanitized := make([]PlanPricingConfig, 0, len(in.Plans))
	seen := map[string]bool{}
	for idx, item := range in.Plans {
		code := strings.ToLower(strings.TrimSpace(item.Code))
		if !validCodes[code] || seen[code] {
			fail(w, 400, "包含无效或重复的套餐代码："+item.Code)
			return
		}
		seen[code] = true
		if item.MonthlyPriceCents < 0 || item.YearlyPriceCents < 0 {
			fail(w, 400, "套餐价格不能为负数")
			return
		}
		if item.MaxCreateOrgs < 0 || item.MaxJoinOrgs < 0 || item.MaxOrgMembers < 0 || item.MaxServers < 0 || item.MaxDevices < 0 || item.AIQuotaMonthly < 0 {
			fail(w, 400, "套餐配额不能为负数（0 表示不限）")
			return
		}
		if code == "free" {
			item.Purchasable = false
			item.MonthlyPriceCents = 0
			item.YearlyPriceCents = 0
		}
		cleanFeatures := make([]string, 0, len(item.Features))
		for _, f := range item.Features {
			f = strings.TrimSpace(f)
			if f != "" {
				cleanFeatures = append(cleanFeatures, f)
			}
		}
		cleanEnts := make([]string, 0, len(item.Entitlements))
		for _, e := range item.Entitlements {
			e = strings.TrimSpace(e)
			if e != "" {
				cleanEnts = append(cleanEnts, e)
			}
		}
		item.Code = code
		item.Name = strings.TrimSpace(item.Name)
		item.Subtitle = strings.TrimSpace(item.Subtitle)
		item.Badge = strings.TrimSpace(item.Badge)
		item.Features = cleanFeatures
		item.Entitlements = cleanEnts
		if item.SortOrder <= 0 {
			item.SortOrder = idx + 1
		}
		sanitized = append(sanitized, item)
	}

	a.store.mu.Lock()
	defer a.store.mu.Unlock()
	prev := a.store.state.PricingPlans
	a.store.state.PricingPlans = sanitized
	if err := a.store.saveLocked(); err != nil {
		a.store.state.PricingPlans = prev
		fail(w, 500, "保存套餐定价配置失败")
		return
	}
	writeJSON(w, 200, map[string]any{
		"ok":    true,
		"plans": a.effectivePricingCatalogLocked(),
	})
}

func (a *App) adminCommercialGetEpayHTTP(w http.ResponseWriter, r *http.Request) {
	if _, ok := a.requireCommercialAdmin(w, r); !ok {
		return
	}
	a.store.mu.RLock()
	var out EpayConfig
	if a.store.state.EpayConfig != nil {
		out = *a.store.state.EpayConfig
		out.HasSecret = out.Secret != ""
		out.Secret = ""
		out.EnabledTypes = normalizeEpayTypes(out.EnabledTypes)
	} else {
		out.EnabledTypes = []string{"alipay", "wxpay"}
	}
	_, configured := a.resolveEpayConfigLocked()
	a.store.mu.RUnlock()
	writeJSON(w, 200, map[string]any{
		"config":     out,
		"configured": configured,
	})
}

func (a *App) adminCommercialSaveEpayHTTP(w http.ResponseWriter, r *http.Request) {
	if _, ok := a.requireCommercialAdmin(w, r); !ok {
		return
	}
	var in struct {
		Enabled      bool     `json:"enabled"`
		GatewayURL   string   `json:"gatewayUrl"`
		PID          string   `json:"pid"`
		Key          string   `json:"key"`
		NotifyBase   string   `json:"notifyBase"`
		EnabledTypes []string `json:"enabledTypes"`
	}
	if !decode(w, r, &in) {
		return
	}
	in.GatewayURL = strings.TrimRight(strings.TrimSpace(in.GatewayURL), "/")
	in.PID = strings.TrimSpace(in.PID)
	in.NotifyBase = strings.TrimRight(strings.TrimSpace(in.NotifyBase), "/")
	if in.GatewayURL != "" {
		u, err := url.Parse(in.GatewayURL)
		if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
			fail(w, 400, "易支付网关地址格式无效，请填写完整 http(s):// 域名")
			return
		}
	}
	if in.NotifyBase != "" {
		u, err := url.Parse(in.NotifyBase)
		if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
			fail(w, 400, "回调根地址格式无效，请填写完整 http(s):// 域名")
			return
		}
	}

	a.store.mu.Lock()
	defer a.store.mu.Unlock()
	prev := a.store.state.EpayConfig
	secret := ""
	if prev != nil {
		secret = prev.Secret
	}
	if strings.TrimSpace(in.Key) != "" {
		enc, err := a.store.encryptString(epaySecretPurpose, strings.TrimSpace(in.Key))
		if err != nil {
			fail(w, 500, "易支付商户密钥加密失败")
			return
		}
		secret = enc
	}
	if in.Enabled && (in.GatewayURL == "" || in.PID == "" || secret == "") {
		fail(w, 400, "启用易支付前请完整填写网关地址、商户 PID 和商户密钥")
		return
	}
	next := &EpayConfig{
		Enabled:      in.Enabled,
		GatewayURL:   in.GatewayURL,
		PID:          in.PID,
		Secret:       secret,
		EnabledTypes: normalizeEpayTypes(in.EnabledTypes),
		NotifyBase:   in.NotifyBase,
	}
	a.store.state.EpayConfig = next
	if err := a.store.saveLocked(); err != nil {
		a.store.state.EpayConfig = prev
		fail(w, 500, "保存易支付配置失败")
		return
	}
	pub := *next
	pub.HasSecret = pub.Secret != ""
	pub.Secret = ""
	_, configured := a.resolveEpayConfigLocked()
	writeJSON(w, 200, map[string]any{
		"ok":         true,
		"config":     pub,
		"configured": configured,
	})
}

func (a *App) adminCommercialListOrdersHTTP(w http.ResponseWriter, r *http.Request) {
	if _, ok := a.requireCommercialAdmin(w, r); !ok {
		return
	}
	a.store.mu.RLock()
	orders := append([]PaymentOrder(nil), a.store.state.PaymentOrders...)
	a.store.mu.RUnlock()
	sort.Slice(orders, func(i, j int) bool { return orders[i].CreatedAt.After(orders[j].CreatedAt) })
	totalPaidCents := 0
	paidCount := 0
	for _, o := range orders {
		if o.Status == "paid" {
			paidCount++
			totalPaidCents += o.AmountCents
		}
	}
	writeJSON(w, 200, map[string]any{
		"orders":         orders,
		"paidCount":      paidCount,
		"totalPaidCents": totalPaidCents,
	})
}

// ---------- 用户下单、查单与易支付回调 ----------

func (a *App) accountCreateOrderHTTP(w http.ResponseWriter, r *http.Request) {
	u, ok := a.require(w, r, "")
	if !ok {
		return
	}
	var in struct {
		Plan         string `json:"plan"`
		BillingCycle string `json:"billingCycle"` // monthly / yearly
		PayType      string `json:"payType"`      // alipay / wxpay / qqpay
	}
	if !decode(w, r, &in) {
		return
	}
	planCode := strings.ToLower(strings.TrimSpace(in.Plan))
	cycle := strings.ToLower(strings.TrimSpace(in.BillingCycle))
	if cycle != "monthly" && cycle != "yearly" {
		cycle = "monthly"
	}
	payType := strings.ToLower(strings.TrimSpace(in.PayType))

	a.store.mu.Lock()
	defer a.store.mu.Unlock()
	epay, epayReady := a.resolveEpayConfigLocked()
	if !epayReady {
		fail(w, 503, "在线支付暂未开启，请使用兑换码或联系管理员开通")
		return
	}
	if payType == "" {
		payType = epay.EnabledTypes[0]
	}
	typeAllowed := false
	for _, allowed := range epay.EnabledTypes {
		if allowed == payType {
			typeAllowed = true
			break
		}
	}
	if !typeAllowed {
		fail(w, 400, "暂不支持该支付方式")
		return
	}
	pricing, okPlan := a.effectivePricingForLocked(planCode)
	if !okPlan || !pricing.Purchasable {
		fail(w, 400, "该套餐暂不支持在线自助下单")
		return
	}
	amountCents := pricing.MonthlyPriceCents
	durationDays := 30
	if cycle == "yearly" {
		amountCents = pricing.YearlyPriceCents
		durationDays = 365
	}
	if amountCents <= 0 {
		fail(w, 400, "当前计费周期未配置有效价格")
		return
	}

	now := a.now()
	current := a.effectiveSubscriptionLocked(u, now)
	if current.Plan != "free" && planRank(current.Plan) > planRank(planCode) && (current.ExpiresAt == nil || current.ExpiresAt.After(now)) {
		fail(w, 400, "当前高阶套餐尚未到期，请到期后再购买低阶套餐")
		return
	}
	orderNo := fmt.Sprintf("OPSD%s%s", now.UTC().Format("20060102150405"), strings.ToUpper(newID()[:6]))
	order := PaymentOrder{
		OrderNo:      orderNo,
		UserID:       u.ID,
		Username:     u.Username,
		Email:        u.Email,
		Plan:         pricing.Code,
		PlanName:     pricing.Name,
		BillingCycle: cycle,
		DurationDays: durationDays,
		AmountCents:  amountCents,
		PayType:      payType,
		Status:       "pending",
		CreatedAt:    now,
	}
	prev := a.store.state.PaymentOrders
	a.store.state.PaymentOrders = append(a.store.state.PaymentOrders, order)
	if err := a.store.saveLocked(); err != nil {
		a.store.state.PaymentOrders = prev
		fail(w, 500, "创建支付订单失败")
		return
	}
	payURL := a.buildEpaySubmitURL(epay, order, r)
	writeJSON(w, 201, map[string]any{
		"order":  order,
		"payUrl": payURL,
	})
}

func (a *App) accountListOrdersHTTP(w http.ResponseWriter, r *http.Request) {
	u, ok := a.require(w, r, "")
	if !ok {
		return
	}
	a.store.mu.RLock()
	out := make([]PaymentOrder, 0)
	for _, o := range a.store.state.PaymentOrders {
		if o.UserID == u.ID {
			out = append(out, o)
		}
	}
	a.store.mu.RUnlock()
	sort.Slice(out, func(i, j int) bool { return out[i].CreatedAt.After(out[j].CreatedAt) })
	writeJSON(w, 200, map[string]any{"orders": out})
}

func (a *App) accountGetOrderHTTP(w http.ResponseWriter, r *http.Request) {
	u, ok := a.require(w, r, "")
	if !ok {
		return
	}
	orderNo := strings.TrimSpace(r.PathValue("orderNo"))
	a.store.mu.RLock()
	defer a.store.mu.RUnlock()
	for _, o := range a.store.state.PaymentOrders {
		if o.OrderNo == orderNo && o.UserID == u.ID {
			sub := a.effectiveSubscriptionLocked(u, a.now())
			writeJSON(w, 200, map[string]any{
				"order":        o,
				"subscription": sub,
			})
			return
		}
	}
	fail(w, 404, "订单不存在")
}

func extractEpayParams(r *http.Request) map[string]string {
	params := map[string]string{}
	_ = r.ParseForm()
	for k, vals := range r.Form {
		if len(vals) > 0 {
			params[k] = vals[0]
		}
	}
	for k, vals := range r.URL.Query() {
		if len(vals) > 0 && params[k] == "" {
			params[k] = vals[0]
		}
	}
	return params
}

// applyPaidOrderLocked 幂等核销支付订单并升级/顺延用户订阅有效期。
func (a *App) applyPaidOrderLocked(orderIdx int, tradeNo string, now time.Time) error {
	order := a.store.state.PaymentOrders[orderIdx]
	if order.Status == "paid" {
		return nil
	}
	var targetUser User
	foundUser := false
	for _, u := range a.store.state.Users {
		if u.ID == order.UserID {
			targetUser = u
			foundUser = true
			break
		}
	}
	if !foundUser {
		return errors.New("订单关联账号不存在")
	}
	spec, okSpec := a.effectivePlanSpecLocked(order.Plan)
	if !okSpec {
		return errors.New("订单关联套餐不存在")
	}

	if a.store.state.Subscriptions == nil {
		a.store.state.Subscriptions = map[string]UserSubscription{}
	}
	prevSub, hadPrevSub := a.store.state.Subscriptions[targetUser.ID]
	prevOrder := order

	current := a.effectiveSubscriptionLocked(targetUser, now)
	targetPlan := spec.Code
	targetSpec := spec
	priceCents, priceDays := order.AmountCents, order.DurationDays
	if priceCents <= 0 || priceDays <= 0 || priceDays > 3650 {
		return errors.New("订单金额或时长无效")
	}
	baseTime := now
	added := time.Duration(priceDays) * 24 * time.Hour
	active := current.Plan != "free" && (current.ExpiresAt == nil || current.ExpiresAt.After(now))
	currentCents, currentSeconds := current.BillingPriceCents, current.BillingDurationSeconds
	if active && (currentCents <= 0 || currentSeconds <= 0) {
		// 旧订阅缺少成交单价时，使用该套餐月价迁移，不能把低阶剩余天数原样升级。
		if pricing, ok := a.effectivePricingForLocked(current.Plan); ok {
			currentCents, currentSeconds = pricing.MonthlyPriceCents, 30*24*3600
		}
	}
	if active && planRank(current.Plan) > planRank(spec.Code) {
		targetPlan = current.Plan
		if curSpec, ok := a.effectivePlanSpecLocked(current.Plan); ok {
			targetSpec = curSpec
		}
		if currentCents <= 0 || currentSeconds <= 0 {
			return errors.New("当前高阶套餐未配置可折算价格，请联系管理员处理订单")
		}
		// 处理先下低阶订单、后升级再到账的竞态：按实付价值折算高阶时长。
		added = time.Duration(float64(time.Second) * float64(order.AmountCents) * float64(currentSeconds) / float64(currentCents))
	} else if active && current.Plan != spec.Code && current.ExpiresAt != nil && currentCents > 0 && currentSeconds > 0 {
		// 升级保留旧套餐剩余价值，按新订单成交单价折算，而非保留全部旧天数。
		remaining := current.ExpiresAt.Sub(now)
		added += time.Duration(float64(remaining) * float64(currentCents) / float64(currentSeconds) * float64(priceDays*24*3600) / float64(priceCents))
	}
	if active && targetPlan == current.Plan && current.ExpiresAt != nil {
		baseTime = *current.ExpiresAt
	}
	newExp := baseTime.Add(added)
	billingCents := order.AmountCents
	if active && current.ExpiresAt != nil && currentCents > 0 && currentSeconds > 0 {
		// 合并剩余价值与本次实付，避免切换月付/年付后按最后一单高价重估全部存量时长。
		billingCents += int(math.Floor(current.ExpiresAt.Sub(now).Seconds() * float64(currentCents) / float64(currentSeconds)))
	}
	var expiresAt *time.Time = &newExp
	if active && targetPlan == current.Plan && current.ExpiresAt == nil {
		// 永久套餐保持永久，不能被普通支付订单改成限时授权。
		expiresAt = nil
	}
	paidAt := now
	a.store.state.PaymentOrders[orderIdx].Status = "paid"
	a.store.state.PaymentOrders[orderIdx].TradeNo = tradeNo
	a.store.state.PaymentOrders[orderIdx].PaidAt = &paidAt

	a.store.state.Subscriptions[targetUser.ID] = UserSubscription{
		BonusServers: current.BonusServers, BonusDevices: current.BonusDevices, PremiumRelayExpiresAt: current.PremiumRelayExpiresAt, PointsBalance: current.PointsBalance,
		UserID:                 targetUser.ID,
		Email:                  targetUser.Email,
		Plan:                   targetPlan,
		ExpiresAt:              expiresAt,
		BillingPriceCents:      billingCents,
		BillingDurationSeconds: int64(newExp.Sub(now).Seconds()),
		MaxServers:             targetSpec.MaxServers,
		MaxDevices:             targetSpec.MaxDevices,
		AIQuotaMonthly:         targetSpec.AIQuotaMonthly,
		AIUsedThisMonth:        current.AIUsedThisMonth,
		AIUsageMonth:           current.AIUsageMonth,
		Entitlements:           targetSpec.Entitlements,
		Disabled:               targetUser.Disabled,
		UpdatedAt:              now,
	}
	if err := a.store.saveLocked(); err != nil {
		a.store.state.PaymentOrders[orderIdx] = prevOrder
		if hadPrevSub {
			a.store.state.Subscriptions[targetUser.ID] = prevSub
		} else {
			delete(a.store.state.Subscriptions, targetUser.ID)
		}
		return err
	}
	return nil
}

// epayNotifyHTTP 处理易支付异步回调通知：验签、校验金额、幂等自动开通套餐，成功返回纯文本 "success"。
func (a *App) epayNotifyHTTP(w http.ResponseWriter, r *http.Request) {
	params := extractEpayParams(r)
	a.store.mu.Lock()
	defer a.store.mu.Unlock()

	epay, ready := a.resolveEpayConfigLocked()
	if !ready {
		http.Error(w, "fail", http.StatusServiceUnavailable)
		return
	}
	if strings.TrimSpace(params["pid"]) != epay.PID {
		http.Error(w, "fail", http.StatusForbidden)
		return
	}
	if !epayVerify(params, epay.Key) {
		http.Error(w, "fail", http.StatusForbidden)
		return
	}
	if strings.TrimSpace(params["trade_status"]) != "TRADE_SUCCESS" {
		_, _ = w.Write([]byte("success"))
		return
	}
	orderNo := strings.TrimSpace(params["out_trade_no"])
	tradeNo := strings.TrimSpace(params["trade_no"])
	paidCents, err := parseYuanToCents(params["money"])
	if err != nil {
		http.Error(w, "fail", http.StatusBadRequest)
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
		http.Error(w, "fail", http.StatusNotFound)
		return
	}
	if a.store.state.PaymentOrders[idx].AmountCents != paidCents {
		http.Error(w, "fail", http.StatusBadRequest)
		return
	}
	if err := a.applyPaidOrderLocked(idx, tradeNo, a.now()); err != nil {
		http.Error(w, "fail", http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write([]byte("success"))
}

// epayReturnHTTP 处理易支付支付完成后浏览器同步跳转：若验签通过则同样幂等确认订单并重定向到个人控制台。
func (a *App) epayReturnHTTP(w http.ResponseWriter, r *http.Request) {
	params := extractEpayParams(r)
	orderNo := strings.TrimSpace(params["out_trade_no"])
	paid := "0"

	a.store.mu.Lock()
	epay, ready := a.resolveEpayConfigLocked()
	if ready && strings.TrimSpace(params["pid"]) == epay.PID && epayVerify(params, epay.Key) && strings.TrimSpace(params["trade_status"]) == "TRADE_SUCCESS" {
		if paidCents, err := parseYuanToCents(params["money"]); err == nil {
			for i, o := range a.store.state.PaymentOrders {
				if o.OrderNo == orderNo && o.AmountCents == paidCents {
					if applyErr := a.applyPaidOrderLocked(i, strings.TrimSpace(params["trade_no"]), a.now()); applyErr == nil {
						paid = "1"
					}
					break
				}
			}
		}
	}
	a.store.mu.Unlock()

	target := "/console?order=" + url.QueryEscape(orderNo) + "&paid=" + paid
	http.Redirect(w, r, target, http.StatusFound)
}

// ---------- 客户端 / 离线 License 验签与激活 ----------

func parseEd25519PublicKeyPEM(pemStr string) (ed25519.PublicKey, error) {
	block, _ := pem.Decode([]byte(strings.TrimSpace(pemStr)))
	if block == nil {
		return nil, errors.New("公钥 PEM 格式无效")
	}
	parsed, err := x509.ParsePKIXPublicKey(block.Bytes)
	if err != nil {
		return nil, errors.New("无法解析 Ed25519 公钥")
	}
	pub, ok := parsed.(ed25519.PublicKey)
	if !ok {
		return nil, errors.New("公钥类型不是 Ed25519")
	}
	return pub, nil
}

// LicenseStatusView 描述当前实例已激活授权令牌的实时校验状态。
type LicenseStatusView struct {
	BonusServers int `json:"bonusServers,omitempty"` // 令牌额度已包含的永久服务器加成
	BonusDevices int `json:"bonusDevices,omitempty"` // 令牌额度已包含的永久设备加成

	Active       bool     `json:"active"`
	Source       string   `json:"source,omitempty"` // cloud / offline / none
	Status       string   `json:"status"`           // none / active / grace / expired / invalid
	ID           string   `json:"id,omitempty"`
	Subject      string   `json:"subject,omitempty"`
	Plan         string   `json:"plan,omitempty"`
	Entitlements []string `json:"entitlements,omitempty"`
	MaxServers   int      `json:"maxServers,omitempty"`
	MaxDevices   int      `json:"maxDevices,omitempty"`
	Offline      bool     `json:"offline,omitempty"`
	IssuedAt     int64    `json:"issuedAt,omitempty"`
	ExpiresAt    int64    `json:"expiresAt,omitempty"`
	GraceUntil   int64    `json:"graceUntil,omitempty"`
	InGrace      bool     `json:"inGrace,omitempty"`
	Error        string   `json:"error,omitempty"`
}

func (a *App) verifyWithInstalledKey(token, pubPEM string) (LicensePayload, string, error) {
	trustedPEM := strings.TrimSpace(os.Getenv("AUTOSHIP_LICENSE_PUBLIC_KEY"))
	if keyFile := strings.TrimSpace(os.Getenv("AUTOSHIP_LICENSE_PUBLIC_KEY_FILE")); keyFile != "" {
		raw, err := os.ReadFile(keyFile)
		if err != nil {
			return LicensePayload{}, "", errors.New("尚未配置可信授权公钥，请先连接授权发行方")
		}
		trustedPEM = strings.TrimSpace(string(raw))
	}
	if trustedPEM == "" {
		_, _, localPEM, err := a.ensureLicenseKeys()
		if err != nil {
			return LicensePayload{}, "", errors.New("缺少用于验签的 Ed25519 公钥")
		}
		trustedPEM = localPEM
	}
	pub, err := parseEd25519PublicKeyPEM(trustedPEM)
	if err != nil {
		return LicensePayload{}, "", err
	}
	if strings.TrimSpace(pubPEM) != "" {
		provided, err := parseEd25519PublicKeyPEM(pubPEM)
		if err != nil || subtle.ConstantTimeCompare(provided, pub) != 1 {
			return LicensePayload{}, "", errors.New("授权公钥不属于可信发行方")
		}
	}
	payload, err := verifyLicenseToken(pub, strings.TrimSpace(token))
	if err != nil {
		return LicensePayload{}, "", err
	}
	return payload, trustedPEM, nil
}

// evaluateInstalledLicenseLocked 实时验签并评估当前保存的本机/离线授权令牌状态。
func (a *App) evaluateInstalledLicenseLocked(now time.Time) LicenseStatusView {
	if a.store == nil || a.store.state.InstalledLicense == nil || strings.TrimSpace(a.store.state.InstalledLicense.Token) == "" {
		return LicenseStatusView{Active: false, Source: "none", Status: "none"}
	}
	inst := a.store.state.InstalledLicense
	payload, _, err := a.verifyWithInstalledKey(inst.Token, inst.PublicKey)
	if err != nil {
		return LicenseStatusView{Active: false, Source: inst.Source, Status: "invalid", Error: err.Error()}
	}
	// 如果是本实例签发的企业 License，同时检查是否已被吊销
	for _, issued := range a.store.state.IssuedLicenses {
		if issued.ID == payload.ID && issued.Revoked {
			return LicenseStatusView{Active: false, Source: inst.Source, Status: "invalid", Error: "该授权令牌已被管理员吊销"}
		}
	}
	nowUnix := now.Unix()
	status := "active"
	active := true
	inGrace := false
	if payload.ExpiresAt > 0 && nowUnix > payload.ExpiresAt {
		if payload.GraceUntil > 0 && nowUnix <= payload.GraceUntil {
			status = "grace"
			inGrace = true
		} else {
			status = "expired"
			active = false
		}
	}
	src := inst.Source
	if src == "" {
		if payload.Offline {
			src = "offline"
		} else {
			src = "cloud"
		}
	}
	return LicenseStatusView{
		BonusServers: payload.BonusServers, BonusDevices: payload.BonusDevices,
		Active:       active,
		Source:       src,
		Status:       status,
		ID:           payload.ID,
		Subject:      payload.Subject,
		Plan:         payload.Plan,
		Entitlements: append([]string(nil), payload.Entitlements...),
		MaxServers:   payload.MaxServers,
		MaxDevices:   payload.MaxDevices,
		Offline:      payload.Offline,
		IssuedAt:     payload.IssuedAt,
		ExpiresAt:    payload.ExpiresAt,
		GraceUntil:   payload.GraceUntil,
		InGrace:      inGrace,
	}
}

func (a *App) licenseStatusHTTP(w http.ResponseWriter, r *http.Request) {
	if !a.hasValidLocalToken(r) {
		if _, ok := a.require(w, r, ""); !ok {
			return
		}
	}
	a.store.mu.RLock()
	view := a.evaluateInstalledLicenseLocked(a.now())
	a.store.mu.RUnlock()
	writeJSON(w, 200, view)
}

func (a *App) licenseActivateHTTP(w http.ResponseWriter, r *http.Request) {
	if !a.hasValidLocalToken(r) {
		u, ok := a.require(w, r, "")
		if !ok {
			return
		}
		// 非本机引擎场景仅允许管理员导入离线 License
		z, err := a.authzFor(r, u.ID)
		if err != nil {
			failErr(w, err)
			return
		}
		if !z.Super && u.Role != "admin" {
			fail(w, 403, "仅管理员可导入或更新实例离线授权")
			return
		}
	}
	var in struct {
		Token     string `json:"token"`
		PublicKey string `json:"publicKey"`
		Source    string `json:"source"` // cloud / offline
	}
	if !decode(w, r, &in) {
		return
	}
	in.Token = strings.TrimSpace(in.Token)
	if in.Token == "" {
		fail(w, 400, "请输入有效的 OPS1 授权令牌")
		return
	}
	payload, pubPEM, err := a.verifyWithInstalledKey(in.Token, in.PublicKey)
	if err != nil {
		fail(w, 400, "授权令牌校验失败："+err.Error())
		return
	}
	now := a.now()
	if payload.ExpiresAt > 0 && now.Unix() > payload.ExpiresAt {
		if payload.GraceUntil <= 0 || now.Unix() > payload.GraceUntil {
			fail(w, 400, "授权令牌已过期且超出离线宽限期")
			return
		}
	}
	src := "cloud"
	if payload.Offline {
		src = "offline"
	}
	if supplied := strings.TrimSpace(in.Source); supplied != "" && supplied != src {
		fail(w, 400, "授权类型与签名载荷不一致")
		return
	}

	a.store.mu.Lock()
	prev := a.store.state.InstalledLicense
	a.store.state.InstalledLicense = &InstalledLicense{
		Token:       in.Token,
		PublicKey:   pubPEM,
		Source:      src,
		InstalledAt: now,
		UpdatedAt:   now,
	}
	if err := a.store.saveLocked(); err != nil {
		a.store.state.InstalledLicense = prev
		a.store.mu.Unlock()
		fail(w, 500, "保存授权令牌失败")
		return
	}
	view := a.evaluateInstalledLicenseLocked(now)
	a.store.mu.Unlock()
	writeJSON(w, 200, view)
}

func (a *App) licenseClearHTTP(w http.ResponseWriter, r *http.Request) {
	if !a.hasValidLocalToken(r) {
		if _, ok := a.requireCommercialAdmin(w, r); !ok {
			return
		}
	}
	a.store.mu.Lock()
	prev := a.store.state.InstalledLicense
	a.store.state.InstalledLicense = nil
	if err := a.store.saveLocked(); err != nil {
		a.store.state.InstalledLicense = prev
		a.store.mu.Unlock()
		fail(w, 500, "清除授权令牌失败")
		return
	}
	a.store.mu.Unlock()
	writeJSON(w, 200, LicenseStatusView{Active: false, Source: "none", Status: "none"})
}
