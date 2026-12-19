// 作者：Lethe；创建日期：2026-12-18。
// 云端模式零大文件红线、邮箱验证码注册找回密码、Ed25519 授权签发、个人订阅控制台与商业管理后台。
package app

import (
	"crypto/ed25519"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"math/big"
	"net"
	"net/http"
	"net/mail"
	"net/smtp"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"golang.org/x/crypto/bcrypt"
)

const (
	smtpSecretPurpose = "autoship-smtp-secret-v1"
	licensePrefix     = "OPS1."
)

// isCloudMode 判断当前后端是否运行于官方云端 SaaS 模式（由环境变量 AUTOSHIP_CLOUD_MODE 控制）。
func isCloudMode() bool {
	v := strings.ToLower(strings.TrimSpace(os.Getenv("AUTOSHIP_CLOUD_MODE")))
	return v == "true" || v == "1"
}

// officialEndpoint 读取可选的官方服务端点配置，避免在开源源码中硬编码私域域名。
func officialEndpoint() string {
	return strings.TrimSpace(os.Getenv("AUTOSHIP_OFFICIAL_ENDPOINT"))
}

// isLocalMode 判断当前后端进程是否作为桌面端本机 Sidecar 加速引擎运行。
func (a *App) isLocalMode() bool {
	return a.localToken != ""
}

// PlanSpec 定义每个商业化套餐的默认配额与权益清单。
type PlanSpec struct {
	MaxCreateOrgs int `json:"maxCreateOrgs"` // 可创建组织上限，零表示不限
	MaxJoinOrgs   int `json:"maxJoinOrgs"`   // 可加入组织上限，零表示不限
	MaxOrgMembers int `json:"maxOrgMembers"` // 每个组织成员上限，零表示不限

	Code           string   `json:"code"`
	Name           string   `json:"name"`
	MaxServers     int      `json:"maxServers"`
	MaxDevices     int      `json:"maxDevices"`
	AIQuotaMonthly int      `json:"aiQuotaMonthly"`
	Entitlements   []string `json:"entitlements"`
}

func planCatalog() []PlanSpec {
	return []PlanSpec{
		{
			Code:          "free",
			MaxCreateOrgs: 1, MaxJoinOrgs: 2, MaxOrgMembers: 3,
			Name:           "免费版",
			MaxServers:     5,
			MaxDevices:     2,
			AIQuotaMonthly: 0,
			Entitlements:   []string{"core.release", "local.accelerate"},
		},
		{
			Code:          "pro",
			MaxCreateOrgs: 3, MaxJoinOrgs: 5, MaxOrgMembers: 10,
			Name:           "专业版 Pro",
			MaxServers:     100,
			MaxDevices:     5,
			AIQuotaMonthly: 0,
			Entitlements:   []string{"core.release", "local.accelerate", "plugins.official", "db.workspace", "ai.gateway", "sync.cloud"},
		},
		{
			Code:          "team",
			MaxCreateOrgs: 10, MaxJoinOrgs: 20, MaxOrgMembers: 50,
			Name:           "团队版 Team",
			MaxServers:     500,
			MaxDevices:     20,
			AIQuotaMonthly: 0,
			Entitlements:   []string{"core.release", "local.accelerate", "plugins.official", "db.workspace", "db.release_link", "ai.gateway", "sync.cloud", "team.approval", "team.audit"},
		},
		{
			Code:          "enterprise",
			MaxCreateOrgs: 0, MaxJoinOrgs: 0, MaxOrgMembers: 0,
			Name:           "企业版 Enterprise",
			MaxServers:     0,
			MaxDevices:     0,
			AIQuotaMonthly: 0,
			Entitlements:   []string{"core.release", "local.accelerate", "plugins.official", "db.workspace", "db.release_link", "ai.gateway", "sync.cloud", "team.approval", "team.audit", "db.dm8", "license.offline"},
		},
	}
}

func planSpecFor(plan string) (PlanSpec, bool) {
	for _, item := range planCatalog() {
		if item.Code == plan {
			item.Entitlements = append([]string(nil), item.Entitlements...)
			return item, true
		}
	}
	return PlanSpec{}, false
}

func planRank(plan string) int {
	switch plan {
	case "free":
		return 0
	case "pro":
		return 1
	case "team":
		return 2
	case "enterprise":
		return 3
	default:
		return 0
	}
}

func defaultSubscriptionFor(u User, now time.Time) UserSubscription {
	spec, _ := planSpecFor("free")
	return UserSubscription{
		BaseMaxServers: spec.MaxServers, BaseMaxDevices: spec.MaxDevices,
		MaxCreateOrgs: spec.MaxCreateOrgs, MaxJoinOrgs: spec.MaxJoinOrgs, MaxOrgMembers: spec.MaxOrgMembers,
		UserID:         u.ID,
		Email:          u.Email,
		Plan:           spec.Code,
		MaxServers:     spec.MaxServers,
		MaxDevices:     spec.MaxDevices,
		AIQuotaMonthly: spec.AIQuotaMonthly,
		AIUsageMonth:   now.UTC().Format("2006-01"),
		Entitlements:   spec.Entitlements,
		Disabled:       u.Disabled,
		UpdatedAt:      now.UTC(),
	}
}

// LicensePayload 是签发给桌面端或企业离线环境的授权载荷。
type LicensePayload struct {
	BonusServers int `json:"bonusServers,omitempty"` // 已包含在服务器额度中的永久加成，合并时去重
	BonusDevices int `json:"bonusDevices,omitempty"` // 已包含在设备额度中的永久加成，合并时去重

	ID           string   `json:"id"`
	Subject      string   `json:"subject"`
	UserID       string   `json:"userId,omitempty"`
	Plan         string   `json:"plan"`
	Entitlements []string `json:"entitlements"`
	MaxServers   int      `json:"maxServers"`
	MaxDevices   int      `json:"maxDevices"`
	Offline      bool     `json:"offline"`
	IssuedAt     int64    `json:"iat"`
	ExpiresAt    int64    `json:"exp"`
	GraceUntil   int64    `json:"graceUntil,omitempty"`
}

type emailVerifyEntry struct {
	Code      string
	Purpose   string
	ExpiresAt time.Time
	SentAt    time.Time
	Attempts  int
}

type commercialState struct {
	mu       sync.Mutex
	codes    map[string]*emailVerifyEntry // key = purpose + ":" + lower(email)
	ipWindow map[string][]time.Time       // 单 IP 每小时发送记录
	keyMu    sync.Mutex
	privKey  ed25519.PrivateKey
	pubKey   ed25519.PublicKey
	pubPEM   string
}

func newCommercialState() *commercialState {
	return &commercialState{
		codes:    map[string]*emailVerifyEntry{},
		ipWindow: map[string][]time.Time{},
	}
}

// ensureLicenseKeys 首次使用时在数据目录自动生成并持久化 Ed25519 密钥对。
func (a *App) ensureLicenseKeys() (ed25519.PrivateKey, ed25519.PublicKey, string, error) {
	c := a.commercial
	c.keyMu.Lock()
	defer c.keyMu.Unlock()
	if len(c.privKey) == ed25519.PrivateKeySize && len(c.pubKey) == ed25519.PublicKeySize && c.pubPEM != "" {
		return c.privKey, c.pubKey, c.pubPEM, nil
	}
	privPath := filepath.Join(a.store.dir, "license_private.pem")
	pubPath := filepath.Join(a.store.dir, "license_public.pem")
	if rawPriv, err := os.ReadFile(privPath); err == nil {
		block, _ := pem.Decode(rawPriv)
		if block == nil {
			return nil, nil, "", errors.New("授权签名私钥文件格式无效")
		}
		parsed, err := x509.ParsePKCS8PrivateKey(block.Bytes)
		if err != nil {
			return nil, nil, "", errors.New("无法解析授权签名私钥")
		}
		priv, ok := parsed.(ed25519.PrivateKey)
		if !ok {
			return nil, nil, "", errors.New("授权签名私钥类型不匹配")
		}
		pub := priv.Public().(ed25519.PublicKey)
		pubDER, err := x509.MarshalPKIXPublicKey(pub)
		if err != nil {
			return nil, nil, "", err
		}
		pubPEMBytes := pem.EncodeToMemory(&pem.Block{Type: "PUBLIC KEY", Bytes: pubDER})
		if _, statErr := os.Stat(pubPath); os.IsNotExist(statErr) {
			_ = os.WriteFile(pubPath, pubPEMBytes, 0644)
		}
		c.privKey, c.pubKey, c.pubPEM = priv, pub, string(pubPEMBytes)
		return c.privKey, c.pubKey, c.pubPEM, nil
	} else if !os.IsNotExist(err) {
		return nil, nil, "", err
	}
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		return nil, nil, "", err
	}
	privDER, err := x509.MarshalPKCS8PrivateKey(priv)
	if err != nil {
		return nil, nil, "", err
	}
	pubDER, err := x509.MarshalPKIXPublicKey(pub)
	if err != nil {
		return nil, nil, "", err
	}
	privPEMBytes := pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: privDER})
	pubPEMBytes := pem.EncodeToMemory(&pem.Block{Type: "PUBLIC KEY", Bytes: pubDER})
	if err := os.WriteFile(privPath, privPEMBytes, 0600); err != nil {
		return nil, nil, "", err
	}
	if err := os.WriteFile(pubPath, pubPEMBytes, 0644); err != nil {
		return nil, nil, "", err
	}
	c.privKey, c.pubKey, c.pubPEM = priv, pub, string(pubPEMBytes)
	return c.privKey, c.pubKey, c.pubPEM, nil
}

// signLicenseToken 使用 Ed25519 签发紧凑令牌：OPS1.<base64url(payloadJSON)>.<base64url(signature)>。
func signLicenseToken(priv ed25519.PrivateKey, payload LicensePayload) (string, error) {
	raw, err := json.Marshal(payload)
	if err != nil {
		return "", err
	}
	encodedPayload := base64.RawURLEncoding.EncodeToString(raw)
	sig := ed25519.Sign(priv, []byte(encodedPayload))
	return licensePrefix + encodedPayload + "." + base64.RawURLEncoding.EncodeToString(sig), nil
}

// verifyLicenseToken 校验 OPS1 签名令牌并返回解码后的载荷。
func verifyLicenseToken(pub ed25519.PublicKey, token string) (LicensePayload, error) {
	var payload LicensePayload
	if !strings.HasPrefix(token, licensePrefix) {
		return payload, errors.New("授权令牌前缀无效")
	}
	rest := strings.TrimPrefix(token, licensePrefix)
	parts := strings.Split(rest, ".")
	if len(parts) != 2 || parts[0] == "" || parts[1] == "" {
		return payload, errors.New("授权令牌格式无效")
	}
	sig, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil || len(sig) != ed25519.SignatureSize {
		return payload, errors.New("授权令牌签名格式无效")
	}
	if !ed25519.Verify(pub, []byte(parts[0]), sig) {
		return payload, errors.New("授权令牌签名校验失败")
	}
	raw, err := base64.RawURLEncoding.DecodeString(parts[0])
	if err != nil {
		return payload, errors.New("授权令牌载荷解码失败")
	}
	if err := json.Unmarshal(raw, &payload); err != nil {
		return payload, errors.New("授权令牌载荷格式无效")
	}
	return payload, nil
}

type resolvedSMTP struct {
	Host     string
	Port     int
	Username string
	Password string
	From     string
	FromName string
	UseTLS   bool
}

func (a *App) resolveSMTPConfig() (resolvedSMTP, bool) {
	a.store.mu.RLock()
	var saved *SMTPConfig
	if a.store.state.SMTPConfig != nil {
		cp := *a.store.state.SMTPConfig
		saved = &cp
	}
	a.store.mu.RUnlock()

	if saved != nil && strings.TrimSpace(saved.Host) != "" && strings.TrimSpace(saved.From) != "" {
		pass := ""
		if saved.Secret != "" {
			if p, err := a.store.decryptString(smtpSecretPurpose, saved.Secret); err == nil {
				pass = p
			}
		}
		port := saved.Port
		if port <= 0 {
			port = 465
		}
		return resolvedSMTP{
			Host:     strings.TrimSpace(saved.Host),
			Port:     port,
			Username: strings.TrimSpace(saved.Username),
			Password: pass,
			From:     strings.TrimSpace(saved.From),
			FromName: strings.TrimSpace(saved.FromName),
			UseTLS:   saved.UseTLS || port == 465,
		}, true
	}

	host := strings.TrimSpace(os.Getenv("AUTOSHIP_SMTP_HOST"))
	from := strings.TrimSpace(os.Getenv("AUTOSHIP_SMTP_FROM"))
	if host == "" || from == "" {
		return resolvedSMTP{}, false
	}
	port := 465
	if p, err := strconv.Atoi(strings.TrimSpace(os.Getenv("AUTOSHIP_SMTP_PORT"))); err == nil && p > 0 && p <= 65535 {
		port = p
	}
	user := strings.TrimSpace(os.Getenv("AUTOSHIP_SMTP_USER"))
	if user == "" {
		user = from
	}
	pass := os.Getenv("AUTOSHIP_SMTP_PASS")
	fromName := strings.TrimSpace(os.Getenv("AUTOSHIP_SMTP_FROM_NAME"))
	if fromName == "" {
		fromName = "云舵 OpsDeck"
	}
	return resolvedSMTP{
		Host:     host,
		Port:     port,
		Username: user,
		Password: pass,
		From:     from,
		FromName: fromName,
		UseTLS:   port == 465 || strings.EqualFold(strings.TrimSpace(os.Getenv("AUTOSHIP_SMTP_TLS")), "true"),
	}, true
}

// sendSMTPEmail 使用标准库 net/smtp + crypto/tls 发送邮件，兼容 465 隐式 TLS 与 587 STARTTLS。
func sendSMTPEmail(cfg resolvedSMTP, to, subject, body string) error {
	if cfg.Host == "" || cfg.From == "" {
		return errors.New("邮件发信服务尚未配置")
	}
	addr := net.JoinHostPort(cfg.Host, strconv.Itoa(cfg.Port))
	tlsCfg := &tls.Config{ServerName: cfg.Host, MinVersion: tls.VersionTLS12}
	var client *smtp.Client
	if cfg.UseTLS || cfg.Port == 465 {
		conn, err := tls.DialWithDialer(&net.Dialer{Timeout: 12 * time.Second}, "tcp", addr, tlsCfg)
		if err != nil {
			return fmt.Errorf("连接 SMTP TLS 服务失败：%w", err)
		}
		c, err := smtp.NewClient(conn, cfg.Host)
		if err != nil {
			_ = conn.Close()
			return fmt.Errorf("初始化 SMTP 客户端失败：%w", err)
		}
		client = c
	} else {
		conn, err := net.DialTimeout("tcp", addr, 12*time.Second)
		if err != nil {
			return fmt.Errorf("连接 SMTP 服务失败：%w", err)
		}
		c, err := smtp.NewClient(conn, cfg.Host)
		if err != nil {
			_ = conn.Close()
			return fmt.Errorf("初始化 SMTP 客户端失败：%w", err)
		}
		if ok, _ := c.Extension("STARTTLS"); ok {
			if err := c.StartTLS(tlsCfg); err != nil {
				_ = c.Close()
				return fmt.Errorf("SMTP STARTTLS 握手失败：%w", err)
			}
		}
		client = c
	}
	defer client.Close()

	if cfg.Username != "" && cfg.Password != "" {
		auth := smtp.PlainAuth("", cfg.Username, cfg.Password, cfg.Host)
		if err := client.Auth(auth); err != nil {
			return fmt.Errorf("SMTP 认证失败：%w", err)
		}
	}
	if err := client.Mail(cfg.From); err != nil {
		return fmt.Errorf("设置发件人失败：%w", err)
	}
	if err := client.Rcpt(to); err != nil {
		return fmt.Errorf("设置收件人失败：%w", err)
	}
	wc, err := client.Data()
	if err != nil {
		return fmt.Errorf("打开邮件写入流失败：%w", err)
	}
	fromHeader := cfg.From
	if cfg.FromName != "" {
		fromHeader = fmt.Sprintf("=?UTF-8?B?%s?= <%s>", base64.StdEncoding.EncodeToString([]byte(cfg.FromName)), cfg.From)
	}
	encodedSubject := fmt.Sprintf("=?UTF-8?B?%s?=", base64.StdEncoding.EncodeToString([]byte(subject)))
	msg := strings.Join([]string{
		"From: " + fromHeader,
		"To: " + to,
		"Subject: " + encodedSubject,
		"MIME-Version: 1.0",
		"Content-Type: text/plain; charset=UTF-8",
		"Content-Transfer-Encoding: base64",
		"",
		base64.StdEncoding.EncodeToString([]byte(body)),
	}, "\r\n")
	if _, err := wc.Write([]byte(msg)); err != nil {
		_ = wc.Close()
		return fmt.Errorf("发送邮件内容失败：%w", err)
	}
	if err := wc.Close(); err != nil {
		return fmt.Errorf("提交邮件失败：%w", err)
	}
	_ = client.Quit()
	return nil
}

func normalizeEmail(raw string) (string, bool) {
	s := strings.ToLower(strings.TrimSpace(raw))
	if s == "" || len(s) > 120 || strings.ContainsAny(s, "\r\n\x00 ") {
		return "", false
	}
	parsed, err := mail.ParseAddress(s)
	if err != nil || !strings.EqualFold(parsed.Address, s) {
		return "", false
	}
	parts := strings.Split(s, "@")
	if len(parts) != 2 || parts[0] == "" || !strings.Contains(parts[1], ".") {
		return "", false
	}
	return s, true
}

func generateSixDigitCode() (string, error) {
	n, err := rand.Int(rand.Reader, big.NewInt(1000000))
	if err != nil {
		return "", err
	}
	return fmt.Sprintf("%06d", n.Int64()), nil
}

const redeemAlphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"

func generateRedeemCode() (string, error) {
	seg := func() (string, error) {
		buf := make([]byte, 4)
		for i := range buf {
			n, err := rand.Int(rand.Reader, big.NewInt(int64(len(redeemAlphabet))))
			if err != nil {
				return "", err
			}
			buf[i] = redeemAlphabet[n.Int64()]
		}
		return string(buf), nil
	}
	a, err := seg()
	if err != nil {
		return "", err
	}
	b, err := seg()
	if err != nil {
		return "", err
	}
	c, err := seg()
	if err != nil {
		return "", err
	}
	return fmt.Sprintf("OPSD-%s-%s-%s", a, b, c), nil
}

func (a *App) registerCommercial(m *http.ServeMux) {
	// 公开信息、验证码、GitHub 星标与云端邮箱注册/找回密码
	m.HandleFunc("GET /api/cloud/public-info", a.cloudPublicInfoHTTP)
	m.HandleFunc("GET /api/auth/captcha", a.authCaptchaHTTP)
	m.HandleFunc("GET /api/public/github-meta", a.githubMetaHTTP)
	m.HandleFunc("POST /api/auth/email/send-code", a.sendEmailCodeHTTP)
	m.HandleFunc("POST /api/auth/register", a.registerAccountHTTP)
	m.HandleFunc("POST /api/auth/reset-password", a.resetPasswordHTTP)

	// 个人订阅与设备/服务器控制台（任意已登录账号可用）
	// 公开定价与易支付回调
	m.HandleFunc("GET /api/public/pricing", a.publicPricingHTTP)
	m.HandleFunc("GET /api/payment/epay/notify", a.epayNotifyHTTP)
	m.HandleFunc("POST /api/payment/epay/notify", a.epayNotifyHTTP)
	m.HandleFunc("GET /api/payment/epay/return", a.epayReturnHTTP)

	// 本机/离线 License 验签与激活状态
	m.HandleFunc("GET /api/license/status", a.licenseStatusHTTP)
	m.HandleFunc("GET /api/license/public-key", a.licensePublicKeyHTTP)
	m.HandleFunc("POST /api/license/activate", a.licenseActivateHTTP)
	m.HandleFunc("DELETE /api/license/activate", a.licenseClearHTTP)

	m.HandleFunc("GET /api/account/subscription", a.accountSubscriptionHTTP)
	m.HandleFunc("POST /api/account/redeem", a.accountRedeemHTTP)
	m.HandleFunc("POST /api/account/orders", a.accountCreateOrderHTTP)
	m.HandleFunc("GET /api/account/orders", a.accountListOrdersHTTP)
	m.HandleFunc("GET /api/account/orders/{orderNo}", a.accountGetOrderHTTP)
	m.HandleFunc("GET /api/account/devices", a.accountDevicesHTTP)
	m.HandleFunc("POST /api/account/devices/{id}/logout", a.accountDeviceLogoutHTTP)
	m.HandleFunc("GET /api/account/servers", a.accountServersHTTP)
	m.HandleFunc("POST /api/account/avatar", a.accountAvatarUploadHTTP)
	m.HandleFunc("DELETE /api/account/avatar", a.accountAvatarDeleteHTTP)

	// 商业化管理后台（仅超级管理员可用）
	m.HandleFunc("GET /api/admin/commercial/overview", a.adminCommercialOverviewHTTP)
	m.HandleFunc("GET /api/admin/commercial/pricing", a.adminCommercialGetPricingHTTP)
	m.HandleFunc("POST /api/admin/commercial/pricing", a.adminCommercialSavePricingHTTP)
	m.HandleFunc("GET /api/admin/commercial/epay", a.adminCommercialGetEpayHTTP)
	m.HandleFunc("POST /api/admin/commercial/epay", a.adminCommercialSaveEpayHTTP)
	m.HandleFunc("GET /api/admin/commercial/orders", a.adminCommercialListOrdersHTTP)
	m.HandleFunc("GET /api/admin/commercial/users", a.adminCommercialUsersHTTP)
	m.HandleFunc("POST /api/admin/commercial/users/{id}", a.adminCommercialUpdateUserHTTP)
	m.HandleFunc("GET /api/admin/commercial/redeem-codes", a.adminCommercialListRedeemHTTP)
	m.HandleFunc("POST /api/admin/commercial/redeem-codes", a.adminCommercialCreateRedeemHTTP)
	m.HandleFunc("POST /api/admin/commercial/redeem-codes/{code}/revoke", a.adminCommercialRevokeRedeemHTTP)
	m.HandleFunc("GET /api/admin/commercial/licenses", a.adminCommercialListLicensesHTTP)
	m.HandleFunc("POST /api/admin/commercial/licenses/issue", a.adminCommercialIssueLicenseHTTP)
	m.HandleFunc("POST /api/admin/commercial/licenses/{id}/revoke", a.adminCommercialRevokeLicenseHTTP)
	m.HandleFunc("GET /api/admin/commercial/smtp", a.adminCommercialGetSMTPHTTP)
	m.HandleFunc("POST /api/admin/commercial/smtp", a.adminCommercialSaveSMTPHTTP)
	m.HandleFunc("POST /api/admin/commercial/smtp/test", a.adminCommercialTestSMTPHTTP)
	m.HandleFunc("GET /api/admin/commercial/captcha", a.adminCommercialGetCaptchaHTTP)
	m.HandleFunc("POST /api/admin/commercial/captcha", a.adminCommercialSaveCaptchaHTTP)
}

func (a *App) requireCommercialAdmin(w http.ResponseWriter, r *http.Request) (User, bool) {
	u, ok := a.require(w, r, "")
	if !ok {
		return User{}, false
	}
	z, err := a.authzFor(r, u.ID)
	if err != nil {
		failErr(w, err)
		return User{}, false
	}
	if !z.Super && u.Role != "admin" {
		fail(w, 403, "仅超级管理员可访问商业化管理后台")
		return User{}, false
	}
	return u, true
}

func (a *App) cloudPublicInfoHTTP(w http.ResponseWriter, r *http.Request) {
	_, smtpOK := a.resolveSMTPConfig()
	cloud := isCloudMode()
	captchaProvider, turnstileSiteKey, _ := a.resolveCaptchaProvider()
	a.store.mu.RLock()
	plans := a.effectivePricingCatalogLocked()
	_, epayReady := a.resolveEpayConfigLocked()
	a.store.mu.RUnlock()
	writeJSON(w, 200, map[string]any{
		"cloudMode":           cloud,
		"registrationEnabled": cloud,
		"smtpConfigured":      smtpOK,
		"epayEnabled":         epayReady,
		"captchaProvider":     captchaProvider,
		"turnstileSiteKey":    turnstileSiteKey,
		"officialEndpoint":    officialEndpoint(),
		"plans":               plans,
	})
}

func (a *App) sendEmailCodeHTTP(w http.ResponseWriter, r *http.Request) {
	if !isCloudMode() {
		fail(w, 403, "当前实例未开启云端注册与邮箱验证服务")
		return
	}
	var in struct {
		Email          string `json:"email"`
		Purpose        string `json:"purpose"`
		CaptchaID      string `json:"captchaId"`
		CaptchaCode    string `json:"captchaCode"`
		TurnstileToken string `json:"turnstileToken"`
	}
	if !decode(w, r, &in) {
		return
	}
	if err := a.verifyCaptcha(r, in.CaptchaID, in.CaptchaCode, in.TurnstileToken); err != nil {
		fail(w, 400, err.Error())
		return
	}
	email, ok := normalizeEmail(in.Email)
	if !ok {
		fail(w, 400, "请输入有效的邮箱地址")
		return
	}
	if in.Purpose != "register" && in.Purpose != "reset" {
		fail(w, 400, "验证码用途无效")
		return
	}
	smtpCfg, configured := a.resolveSMTPConfig()
	if !configured {
		fail(w, 503, "邮件发信服务尚未配置，请联系管理员在商业后台完成 SMTP 配置")
		return
	}

	// 检查账号存在性：注册时邮箱不能已绑定；找回密码时邮箱必须已绑定
	a.store.mu.RLock()
	emailExists := false
	for _, u := range a.store.state.Users {
		if u.Email != "" && strings.EqualFold(u.Email, email) {
			emailExists = true
			break
		}
	}
	a.store.mu.RUnlock()
	if in.Purpose == "register" && emailExists {
		fail(w, 409, "该邮箱已注册，请直接登录或使用找回密码")
		return
	}
	if in.Purpose == "reset" && !emailExists {
		fail(w, 404, "未找到该邮箱对应的账号")
		return
	}

	now := a.now()
	ip := a.clientIP(r)
	key := in.Purpose + ":" + email

	a.commercial.mu.Lock()
	// 清理单 IP 超过 1 小时的发送记录并检查每小时 20 次上限
	cutoff := now.Add(-time.Hour)
	recent := a.commercial.ipWindow[ip][:0]
	for _, ts := range a.commercial.ipWindow[ip] {
		if ts.After(cutoff) {
			recent = append(recent, ts)
		}
	}
	if len(recent) >= 20 {
		a.commercial.ipWindow[ip] = recent
		a.commercial.mu.Unlock()
		fail(w, 429, "当前 IP 发送验证码过于频繁，请 1 小时后再试")
		return
	}
	if prev, exists := a.commercial.codes[key]; exists && now.Sub(prev.SentAt) < 60*time.Second {
		remain := int(60 - now.Sub(prev.SentAt).Seconds())
		if remain < 1 {
			remain = 1
		}
		a.commercial.mu.Unlock()
		fail(w, 429, fmt.Sprintf("验证码发送过于频繁，请 %d 秒后再试", remain))
		return
	}
	code, err := generateSixDigitCode()
	if err != nil {
		a.commercial.mu.Unlock()
		fail(w, 500, "生成验证码失败")
		return
	}
	a.commercial.codes[key] = &emailVerifyEntry{
		Code:      code,
		Purpose:   in.Purpose,
		ExpiresAt: now.Add(10 * time.Minute),
		SentAt:    now,
		Attempts:  0,
	}
	a.commercial.ipWindow[ip] = append(recent, now)
	a.commercial.mu.Unlock()

	subject := "云舵 OpsDeck 邮箱注册验证码"
	actionText := "注册云舵账号"
	if in.Purpose == "reset" {
		subject = "云舵 OpsDeck 重置密码验证码"
		actionText = "重置云舵账号密码"
	}
	body := fmt.Sprintf("您好：\n\n您正在%s，本次邮箱验证码为：%s\n\n验证码 10 分钟内有效，请勿向他人泄露。如非本人操作，请忽略本邮件。\n\n—— 云舵 OpsDeck", actionText, code)
	if err := a.emailSender(smtpCfg, email, subject, body); err != nil {
		// 发送失败时回退该条验证码冷却，避免用户因配置问题被锁定 60 秒
		a.commercial.mu.Lock()
		delete(a.commercial.codes, key)
		a.commercial.mu.Unlock()
		fail(w, 502, "验证码邮件发送失败："+err.Error())
		return
	}
	writeJSON(w, 200, map[string]any{"ok": true, "cooldownSeconds": 60, "expiresInSeconds": 600})
}

func (a *App) verifyEmailCode(purpose, email, code string) error {
	now := a.now()
	key := purpose + ":" + email
	a.commercial.mu.Lock()
	defer a.commercial.mu.Unlock()
	entry, exists := a.commercial.codes[key]
	if !exists {
		return errors.New("验证码无效或已过期，请重新获取")
	}
	if !now.Before(entry.ExpiresAt) {
		delete(a.commercial.codes, key)
		return errors.New("验证码已过期，请重新获取")
	}
	if entry.Attempts >= 5 {
		delete(a.commercial.codes, key)
		return errors.New("验证码错误次数过多，请重新获取")
	}
	if strings.TrimSpace(code) != entry.Code {
		entry.Attempts++
		if entry.Attempts >= 5 {
			delete(a.commercial.codes, key)
			return errors.New("验证码错误次数过多，请重新获取")
		}
		return errors.New("邮箱验证码不正确")
	}
	delete(a.commercial.codes, key)
	return nil
}

func (a *App) registerAccountHTTP(w http.ResponseWriter, r *http.Request) {
	if !isCloudMode() {
		fail(w, 403, "当前实例未开启自助注册")
		return
	}
	var in struct {
		Email    string `json:"email"`
		Code     string `json:"code"`
		Username string `json:"username"`
		Name     string `json:"name"`
		Password string `json:"password"`
	}
	if !decode(w, r, &in) {
		return
	}
	email, ok := normalizeEmail(in.Email)
	if !ok {
		fail(w, 400, "请输入有效的邮箱地址")
		return
	}
	in.Username = strings.TrimSpace(in.Username)
	in.Name = strings.TrimSpace(in.Name)
	if !usernamePattern.MatchString(in.Username) {
		fail(w, 400, "用户名需为 3–40 位字母、数字、下划线或短横线")
		return
	}
	if !validPersonName(in.Name) {
		fail(w, 400, "姓名最多 40 个字符，不能包含控制字符")
		return
	}
	if len(in.Password) < 12 {
		fail(w, 400, "密码长度至少为 12 位")
		return
	}
	if err := a.verifyEmailCode("register", email, in.Code); err != nil {
		fail(w, 400, err.Error())
		return
	}
	hash, err := bcrypt.GenerateFromPassword([]byte(in.Password), bcrypt.DefaultCost)
	if err != nil {
		fail(w, 400, "密码过长")
		return
	}

	a.accountMu.Lock()
	defer a.accountMu.Unlock()

	now := a.now()
	newUser := User{
		ID:           newID(),
		Username:     in.Username,
		Name:         in.Name,
		Email:        email,
		Role:         "operator",
		PasswordHash: string(hash),
	}
	sub := defaultSubscriptionFor(newUser, now)

	a.store.mu.Lock()
	for _, existing := range a.store.state.Users {
		if strings.EqualFold(existing.Username, newUser.Username) {
			a.store.mu.Unlock()
			fail(w, 409, "用户名已被占用，请更换其他用户名")
			return
		}
		if existing.Email != "" && strings.EqualFold(existing.Email, email) {
			a.store.mu.Unlock()
			fail(w, 409, "该邮箱已注册，请直接登录")
			return
		}
	}
	prevUsers := append([]User(nil), a.store.state.Users...)
	if a.store.state.Subscriptions == nil {
		a.store.state.Subscriptions = map[string]UserSubscription{}
	}
	a.store.state.Users = append(a.store.state.Users, newUser)
	a.store.state.Subscriptions[newUser.ID] = sub
	if err := a.store.saveLocked(); err != nil {
		a.store.state.Users = prevUsers
		delete(a.store.state.Subscriptions, newUser.ID)
		a.store.mu.Unlock()
		fail(w, 500, "账号注册保存失败")
		return
	}
	a.store.mu.Unlock()

	// 激活账号生命周期，云端账号只依据工作区成员关系授权。
	if err := a.collab.write(r.Context(), func(tx *sql.Tx) error {
		display := userDisplay(newUser)
		if _, err := tx.ExecContext(r.Context(),
			`INSERT INTO account_lifecycle(user_id, state, permission_version, display_name, legacy_role, updated_at) VALUES(?, 'active', 1, ?, 'operator', ?)
			 ON CONFLICT(user_id) DO UPDATE SET state='active', display_name=excluded.display_name, updated_at=excluded.updated_at`,
			newUser.ID, display, ms(now)); err != nil {
			return err
		}
		var hasOps int
		if err := tx.QueryRowContext(r.Context(), `SELECT COUNT(*) FROM roles WHERE id = 'role-ops'`).Scan(&hasOps); !isCloudMode() && err == nil && hasOps > 0 {
			_, _ = tx.ExecContext(r.Context(), `INSERT OR IGNORE INTO user_roles(user_id, role_id, assigned_by, assigned_at) VALUES(?, 'role-ops', 'cloud-register', ?)`, newUser.ID, ms(now))
		}
		return bumpAuthzEpoch(r.Context(), tx)
	}); err != nil {
		// 回滚 state.json 中的新用户
		a.store.mu.Lock()
		a.store.state.Users = prevUsers
		delete(a.store.state.Subscriptions, newUser.ID)
		_ = a.store.saveLocked()
		a.store.mu.Unlock()
		fail(w, 500, "初始化账号权限失败，请重试")
		return
	}

	if _, err := a.ensurePersonalWorkspace(newUser); err != nil {
		fail(w, 500, "初始化个人空间失败，请稍后登录")
		return
	}
	// 立即签发登录会话
	mark := passwordMark(newUser.PasswordHash)
	publicUser := newUser
	publicUser.PasswordHash = ""
	token := newID() + newID()
	expires := a.sessionNow().Add(sessionTTL)
	deviceMeta := parseClientDeviceMeta(r, a.clientIP(r), a.sessionNow())
	a.mu.Lock()
	a.sessions[sessionKey(token)] = session{User: publicUser, Expires: expires, PasswordMark: mark, Device: deviceMeta}
	a.loginCookie(w, "autoship_session", token, expires)
	a.persistSessionsLocked("注册登录")
	a.mu.Unlock()

	writeJSON(w, 201, map[string]any{
		"user":         publicUser,
		"subscription": sub,
	})
}

func (a *App) resetPasswordHTTP(w http.ResponseWriter, r *http.Request) {
	if !isCloudMode() {
		fail(w, 403, "当前实例未开启邮箱找回密码")
		return
	}
	var in struct {
		Email    string `json:"email"`
		Code     string `json:"code"`
		Password string `json:"password"`
	}
	if !decode(w, r, &in) {
		return
	}
	email, ok := normalizeEmail(in.Email)
	if !ok {
		fail(w, 400, "请输入有效的邮箱地址")
		return
	}
	if len(in.Password) < 12 {
		fail(w, 400, "新密码长度至少为 12 位")
		return
	}
	if err := a.verifyEmailCode("reset", email, in.Code); err != nil {
		fail(w, 400, err.Error())
		return
	}
	hash, err := bcrypt.GenerateFromPassword([]byte(in.Password), bcrypt.DefaultCost)
	if err != nil {
		fail(w, 400, "密码过长")
		return
	}

	a.store.mu.Lock()
	targetID := ""
	targetIdx := -1
	for i, u := range a.store.state.Users {
		if u.Email != "" && strings.EqualFold(u.Email, email) {
			targetID = u.ID
			targetIdx = i
			break
		}
	}
	if targetIdx < 0 {
		a.store.mu.Unlock()
		fail(w, 404, "未找到该邮箱对应的账号")
		return
	}
	prevHash := a.store.state.Users[targetIdx].PasswordHash
	a.store.state.Users[targetIdx].PasswordHash = string(hash)
	if err := a.store.saveLocked(); err != nil {
		a.store.state.Users[targetIdx].PasswordHash = prevHash
		a.store.mu.Unlock()
		fail(w, 500, "重置密码保存失败")
		return
	}
	a.store.mu.Unlock()

	// 立即踢掉该用户的全部旧会话与记住登录凭证
	a.revokeUserSessions(targetID, "邮箱重置密码")
	writeJSON(w, 200, map[string]bool{"ok": true})
}

func (a *App) revokeUserSessions(userID, reason string) {
	a.mu.Lock()
	defer a.mu.Unlock()
	changed := false
	for key, s := range a.sessions {
		if s.User.ID == userID {
			delete(a.sessions, key)
			changed = true
		}
	}
	if changed {
		a.persistSessionsLocked(reason)
	}
}

func (a *App) effectiveSubscriptionLocked(u User, now time.Time) UserSubscription {
	if a.store.state.Subscriptions != nil {
		if sub, ok := a.store.state.Subscriptions[u.ID]; ok {
			if sub.Email == "" {
				sub.Email = u.Email
			}
			sub.Disabled = u.Disabled || sub.Disabled
			// 订阅已过期则平滑回落到 free 权益展示，但保留到期时间记录便于用户续费
			if sub.Plan != "free" && sub.ExpiresAt != nil && !now.Before(*sub.ExpiresAt) {
				freeSpec, _ := a.effectivePlanSpecLocked("free")
				sub.Plan = freeSpec.Code
				sub.MaxServers = freeSpec.MaxServers
				sub.MaxDevices = freeSpec.MaxDevices
				sub.AIQuotaMonthly = freeSpec.AIQuotaMonthly
				sub.Entitlements = freeSpec.Entitlements
			}
			if len(sub.Entitlements) == 0 {
				if spec, ok := a.effectivePlanSpecLocked(sub.Plan); ok {
					sub.Entitlements = spec.Entitlements
				}
			}
			a.applyWorkspaceQuotaLocked(&sub)
			applyBonusQuota(&sub)
			return sub
		}
	}
	sub := defaultSubscriptionFor(u, now)
	a.applyWorkspaceQuotaLocked(&sub)
	applyBonusQuota(&sub)
	return sub
}

func (a *App) accountSubscriptionHTTP(w http.ResponseWriter, r *http.Request) {
	u, ok := a.require(w, r, "")
	if !ok {
		return
	}
	now := a.now()
	a.store.mu.RLock()
	sub := a.effectiveSubscriptionLocked(u, now)
	a.store.mu.RUnlock()

	priv, _, pubPEM, err := a.ensureLicenseKeys()
	if err != nil {
		fail(w, 500, "加载授权签名密钥失败")
		return
	}
	// 签发 7 天短期令牌，附带 14 天离线宽限期
	exp := now.Add(7 * 24 * time.Hour)
	if sub.ExpiresAt != nil && sub.ExpiresAt.After(now) && sub.ExpiresAt.Before(exp) {
		exp = *sub.ExpiresAt
	}
	payload := LicensePayload{
		BonusServers: sub.BonusServers, BonusDevices: sub.BonusDevices,
		ID:           "sub-" + u.ID,
		Subject:      userDisplay(u),
		UserID:       u.ID,
		Plan:         sub.Plan,
		Entitlements: sub.Entitlements,
		MaxServers:   sub.MaxServers,
		MaxDevices:   sub.MaxDevices,
		Offline:      false,
		IssuedAt:     now.Unix(),
		ExpiresAt:    exp.Unix(),
		GraceUntil:   exp.Add(14 * 24 * time.Hour).Unix(),
	}
	token, err := signLicenseToken(priv, payload)
	if err != nil {
		fail(w, 500, "签发授权令牌失败")
		return
	}
	writeJSON(w, 200, map[string]any{
		"subscription": sub,
		"licenseToken": token,
		"publicKey":    pubPEM,
		"cloudMode":    isCloudMode(),
	})
}

func (a *App) accountRedeemHTTP(w http.ResponseWriter, r *http.Request) {
	u, ok := a.require(w, r, "")
	if !ok {
		return
	}
	var in struct {
		Code string `json:"code"`
	}
	if !decode(w, r, &in) {
		return
	}
	code := strings.ToUpper(strings.TrimSpace(in.Code))
	if code == "" {
		fail(w, 400, "请输入兑换码")
		return
	}

	now := a.now()
	a.store.mu.Lock()
	defer a.store.mu.Unlock()

	idx := -1
	for i := range a.store.state.RedeemCodes {
		if strings.EqualFold(a.store.state.RedeemCodes[i].Code, code) {
			idx = i
			break
		}
	}
	if idx < 0 {
		fail(w, 404, "兑换码不存在，请核对后重试")
		return
	}
	rc := a.store.state.RedeemCodes[idx]
	if rc.Revoked {
		fail(w, 409, "该兑换码已作废")
		return
	}
	if rc.UsedBy != "" || rc.UsedAt != nil {
		fail(w, 409, "该兑换码已被核销使用")
		return
	}
	spec, okSpec := a.effectivePlanSpecLocked(rc.Plan)
	if !okSpec || rc.DurationDays <= 0 {
		fail(w, 400, "兑换码配置无效")
		return
	}

	prevRC := rc
	if a.store.state.Subscriptions == nil {
		a.store.state.Subscriptions = map[string]UserSubscription{}
	}
	prevSub, hadPrevSub := a.store.state.Subscriptions[u.ID]
	current := a.effectiveSubscriptionLocked(u, now)

	// 活跃套餐仅允许同级兑换，跨套餐须按支付订单折算价值，不能使用低阶兑换码延长高阶授权。
	if current.Plan != "free" && current.Plan != spec.Code && (current.ExpiresAt == nil || current.ExpiresAt.After(now)) {
		fail(w, 400, "当前套餐尚未到期，仅可兑换同级套餐；跨级升级请使用在线购买")
		return
	}
	// 同级叠加有效期，过期套餐从当前时间重新开通。
	targetPlan := spec.Code
	targetSpec := spec
	baseTime := now
	if current.ExpiresAt != nil && current.ExpiresAt.After(now) && current.Plan != "free" {
		baseTime = *current.ExpiresAt
	}
	newExp := baseTime.Add(time.Duration(rc.DurationDays) * 24 * time.Hour)
	nextSub := UserSubscription{
		BonusServers: current.BonusServers, BonusDevices: current.BonusDevices, PremiumRelayExpiresAt: current.PremiumRelayExpiresAt, PointsBalance: current.PointsBalance,
		UserID:          u.ID,
		Email:           u.Email,
		Plan:            targetPlan,
		ExpiresAt:       &newExp,
		MaxServers:      targetSpec.MaxServers,
		MaxDevices:      targetSpec.MaxDevices,
		AIQuotaMonthly:  targetSpec.AIQuotaMonthly,
		AIUsedThisMonth: current.AIUsedThisMonth,
		AIUsageMonth:    current.AIUsageMonth,
		Entitlements:    targetSpec.Entitlements,
		Disabled:        u.Disabled,
		UpdatedAt:       now,
	}

	usedAt := now
	a.store.state.RedeemCodes[idx].UsedBy = u.ID
	a.store.state.RedeemCodes[idx].UsedByName = userDisplay(u)
	a.store.state.RedeemCodes[idx].UsedAt = &usedAt
	a.store.state.Subscriptions[u.ID] = nextSub

	if err := a.store.saveLocked(); err != nil {
		a.store.state.RedeemCodes[idx] = prevRC
		if hadPrevSub {
			a.store.state.Subscriptions[u.ID] = prevSub
		} else {
			delete(a.store.state.Subscriptions, u.ID)
		}
		fail(w, 500, "核销兑换码保存失败，请重试")
		return
	}
	writeJSON(w, 200, map[string]any{
		"ok":           true,
		"subscription": a.effectiveSubscriptionLocked(u, now),
		"redeemCode":   a.store.state.RedeemCodes[idx],
	})
}

func (a *App) adminCommercialOverviewHTTP(w http.ResponseWriter, r *http.Request) {
	if _, ok := a.requireCommercialAdmin(w, r); !ok {
		return
	}
	now := a.now()
	_, smtpOK := a.resolveSMTPConfig()

	a.store.mu.RLock()
	totalUsers := len(a.store.state.Users)
	enabledUsers := 0
	disabledUsers := 0
	paidUsers := 0
	for _, u := range a.store.state.Users {
		if u.Disabled {
			disabledUsers++
		} else {
			enabledUsers++
		}
		sub := a.effectiveSubscriptionLocked(u, now)
		if sub.Plan != "free" {
			paidUsers++
		}
	}
	validCodes := 0
	usedCodes := 0
	for _, rc := range a.store.state.RedeemCodes {
		if rc.UsedBy != "" || rc.UsedAt != nil {
			usedCodes++
		} else if !rc.Revoked {
			validCodes++
		}
	}
	issuedLicenses := len(a.store.state.IssuedLicenses)
	activeLicenses := 0
	for _, lic := range a.store.state.IssuedLicenses {
		if !lic.Revoked && now.Before(lic.ExpiresAt) {
			activeLicenses++
		}
	}
	a.store.mu.RUnlock()

	writeJSON(w, 200, map[string]any{
		"totalUsers":     totalUsers,
		"paidUsers":      paidUsers,
		"enabledUsers":   enabledUsers,
		"disabledUsers":  disabledUsers,
		"validCodes":     validCodes,
		"usedCodes":      usedCodes,
		"issuedLicenses": issuedLicenses,
		"activeLicenses": activeLicenses,
		"smtpConfigured": smtpOK,
		"cloudMode":      isCloudMode(),
	})
}

type commercialUserRow struct {
	BonusServers          int        `json:"bonusServers"`
	BonusDevices          int        `json:"bonusDevices"`
	BaseMaxServers        int        `json:"baseMaxServers"`
	BaseMaxDevices        int        `json:"baseMaxDevices"`
	PremiumRelayExpiresAt *time.Time `json:"premiumRelayExpiresAt,omitempty"`
	PointsBalance         int64      `json:"pointsBalance"`

	ID             string     `json:"id"`
	Username       string     `json:"username"`
	Name           string     `json:"name,omitempty"`
	Email          string     `json:"email,omitempty"`
	Role           string     `json:"role"`
	Disabled       bool       `json:"disabled"`
	Plan           string     `json:"plan"`
	ExpiresAt      *time.Time `json:"expiresAt,omitempty"`
	MaxServers     int        `json:"maxServers"`
	MaxDevices     int        `json:"maxDevices"`
	MaxCreateOrgs  int        `json:"maxCreateOrgs"`
	MaxJoinOrgs    int        `json:"maxJoinOrgs"`
	MaxOrgMembers  int        `json:"maxOrgMembers"`
	AIQuotaMonthly int        `json:"aiQuotaMonthly"`
	Entitlements   []string   `json:"entitlements"`
}

func (a *App) adminCommercialUsersHTTP(w http.ResponseWriter, r *http.Request) {
	if _, ok := a.requireCommercialAdmin(w, r); !ok {
		return
	}
	now := a.now()
	a.store.mu.RLock()
	rows := make([]commercialUserRow, 0, len(a.store.state.Users))
	for _, u := range a.store.state.Users {
		sub := a.effectiveSubscriptionLocked(u, now)
		rows = append(rows, commercialUserRow{
			BonusServers: sub.BonusServers, BonusDevices: sub.BonusDevices, BaseMaxServers: sub.BaseMaxServers, BaseMaxDevices: sub.BaseMaxDevices, PremiumRelayExpiresAt: sub.PremiumRelayExpiresAt, PointsBalance: sub.PointsBalance,
			ID:             u.ID,
			Username:       u.Username,
			Name:           u.Name,
			Email:          u.Email,
			Role:           u.Role,
			Disabled:       u.Disabled,
			Plan:           sub.Plan,
			ExpiresAt:      sub.ExpiresAt,
			MaxServers:     sub.MaxServers,
			MaxDevices:     sub.MaxDevices,
			MaxCreateOrgs:  sub.MaxCreateOrgs,
			MaxJoinOrgs:    sub.MaxJoinOrgs,
			MaxOrgMembers:  sub.MaxOrgMembers,
			AIQuotaMonthly: sub.AIQuotaMonthly,
			Entitlements:   sub.Entitlements,
		})
	}
	a.store.mu.RUnlock()
	writeJSON(w, 200, rows)
}

func (a *App) adminCommercialUpdateUserHTTP(w http.ResponseWriter, r *http.Request) {
	actor, ok := a.requireCommercialAdmin(w, r)
	if !ok {
		return
	}
	targetID := r.PathValue("id")
	var in struct {
		pointsUserAdjustment
		Plan           *string `json:"plan"`
		ExpiresAt      *string `json:"expiresAt"` // RFC3339 或 YYYY-MM-DD，空字符串表示清空到期时间
		AIQuotaMonthly *int    `json:"aiQuotaMonthly"`
		Disabled       *bool   `json:"disabled"`
	}
	if !decode(w, r, &in) {
		return
	}
	if in.Disabled != nil && *in.Disabled && targetID == actor.ID {
		fail(w, 400, "不能禁用当前登录的超级管理员账号")
		return
	}

	now := a.now()
	ps := a.pointsState()
	ps.mu.Lock()
	defer ps.mu.Unlock()
	a.store.mu.Lock()
	idx := -1
	for i, u := range a.store.state.Users {
		if u.ID == targetID {
			idx = i
			break
		}
	}
	if idx < 0 {
		a.store.mu.Unlock()
		fail(w, 404, "用户不存在")
		return
	}
	prevUser := a.store.state.Users[idx]
	if a.store.state.Subscriptions == nil {
		a.store.state.Subscriptions = map[string]UserSubscription{}
	}
	prevSub, hadPrevSub := a.store.state.Subscriptions[targetID]
	sub := baseSubscription(a.effectiveSubscriptionLocked(prevUser, now))

	if in.Plan != nil {
		spec, okSpec := a.effectivePlanSpecLocked(strings.TrimSpace(*in.Plan))
		if !okSpec {
			a.store.mu.Unlock()
			fail(w, 400, "无效的套餐类型")
			return
		}
		sub.Plan = spec.Code
		sub.MaxServers = spec.MaxServers
		sub.MaxDevices = spec.MaxDevices
		sub.AIQuotaMonthly = spec.AIQuotaMonthly
		sub.Entitlements = spec.Entitlements
		if spec.Code == "free" {
			sub.ExpiresAt = nil
		}
	}
	if in.ExpiresAt != nil {
		raw := strings.TrimSpace(*in.ExpiresAt)
		if raw == "" {
			sub.ExpiresAt = nil
		} else {
			parsed, err := parseFlexibleTime(raw)
			if err != nil {
				a.store.mu.Unlock()
				fail(w, 400, "到期时间格式无效，请使用 RFC3339 或 YYYY-MM-DD")
				return
			}
			sub.ExpiresAt = &parsed
		}
	}
	if in.AIQuotaMonthly != nil {
		if *in.AIQuotaMonthly < 0 {
			a.store.mu.Unlock()
			fail(w, 400, "AI 额度不能为负数")
			return
		}
		sub.AIQuotaMonthly = *in.AIQuotaMonthly
	}
	entry, err := applyAdminPointsAdjustment(&sub, in.pointsUserAdjustment, now)
	if err != nil {
		a.store.mu.Unlock()
		fail(w, 400, err.Error())
		return
	}
	kicked := false
	if in.Disabled != nil {
		a.store.state.Users[idx].Disabled = *in.Disabled
		sub.Disabled = *in.Disabled
		kicked = *in.Disabled
	}
	sub.UpdatedAt = now
	if err := a.savePointsSubscriptionLocked(ps, sub, entry, pointsTransaction{BeforeDisabled: &prevUser.Disabled}); err != nil {
		a.store.state.Users[idx] = prevUser
		if hadPrevSub {
			a.store.state.Subscriptions[targetID] = prevSub
		} else {
			delete(a.store.state.Subscriptions, targetID)
		}
		a.store.mu.Unlock()
		fail(w, 500, "保存用户商业化配置失败")
		return
	}
	updatedUser := a.store.state.Users[idx]
	a.store.mu.Unlock()

	if in.Disabled != nil {
		nextLife := "active"
		if *in.Disabled {
			nextLife = "disabled"
		}
		_ = a.collab.write(r.Context(), func(tx *sql.Tx) error {
			_, err := tx.ExecContext(r.Context(), `UPDATE account_lifecycle SET state = ?, updated_at = ? WHERE user_id = ?`, nextLife, ms(now), targetID)
			return err
		})
	}
	if kicked {
		a.revokeUserSessions(targetID, "管理员禁用账号")
	}

	applyBonusQuota(&sub)
	writeJSON(w, 200, commercialUserRow{
		BonusServers: sub.BonusServers, BonusDevices: sub.BonusDevices, BaseMaxServers: sub.BaseMaxServers, BaseMaxDevices: sub.BaseMaxDevices, PremiumRelayExpiresAt: sub.PremiumRelayExpiresAt, PointsBalance: sub.PointsBalance,
		ID:             updatedUser.ID,
		Username:       updatedUser.Username,
		Name:           updatedUser.Name,
		Email:          updatedUser.Email,
		Role:           updatedUser.Role,
		Disabled:       updatedUser.Disabled,
		Plan:           sub.Plan,
		ExpiresAt:      sub.ExpiresAt,
		MaxServers:     sub.MaxServers,
		MaxDevices:     sub.MaxDevices,
		MaxCreateOrgs:  sub.MaxCreateOrgs,
		MaxJoinOrgs:    sub.MaxJoinOrgs,
		MaxOrgMembers:  sub.MaxOrgMembers,
		AIQuotaMonthly: sub.AIQuotaMonthly,
		Entitlements:   sub.Entitlements,
	})
}

func parseFlexibleTime(raw string) (time.Time, error) {
	if t, err := time.Parse(time.RFC3339, raw); err == nil {
		return t.UTC(), nil
	}
	if t, err := time.Parse("2006-01-02", raw); err == nil {
		return time.Date(t.Year(), t.Month(), t.Day(), 23, 59, 59, 0, time.UTC), nil
	}
	return time.Time{}, errors.New("时间格式无效")
}

func (a *App) adminCommercialListRedeemHTTP(w http.ResponseWriter, r *http.Request) {
	if _, ok := a.requireCommercialAdmin(w, r); !ok {
		return
	}
	a.store.mu.RLock()
	out := append([]RedeemCode(nil), a.store.state.RedeemCodes...)
	a.store.mu.RUnlock()
	sort.Slice(out, func(i, j int) bool { return out[i].CreatedAt.After(out[j].CreatedAt) })
	writeJSON(w, 200, out)
}

func (a *App) adminCommercialCreateRedeemHTTP(w http.ResponseWriter, r *http.Request) {
	actor, ok := a.requireCommercialAdmin(w, r)
	if !ok {
		return
	}
	var in struct {
		Plan         string `json:"plan"`
		DurationDays int    `json:"durationDays"`
		Count        int    `json:"count"`
		Note         string `json:"note"`
	}
	if !decode(w, r, &in) {
		return
	}
	in.Plan = strings.TrimSpace(in.Plan)
	if in.Plan == "" || in.Plan == "free" {
		fail(w, 400, "请选择付费套餐（pro / team / enterprise）")
		return
	}
	if _, okSpec := planSpecFor(in.Plan); !okSpec {
		fail(w, 400, "无效的套餐类型")
		return
	}
	if in.DurationDays < 1 || in.DurationDays > 3650 {
		fail(w, 400, "有效天数须在 1 到 3650 天之间")
		return
	}
	if in.Count <= 0 {
		in.Count = 1
	}
	if in.Count > 100 {
		fail(w, 400, "单次最多批量生成 100 个兑换码")
		return
	}

	now := a.now()
	a.store.mu.Lock()
	defer a.store.mu.Unlock()
	existing := map[string]bool{}
	for _, rc := range a.store.state.RedeemCodes {
		existing[rc.Code] = true
	}
	created := make([]RedeemCode, 0, in.Count)
	for len(created) < in.Count {
		code, err := generateRedeemCode()
		if err != nil {
			fail(w, 500, "生成兑换码失败")
			return
		}
		if existing[code] {
			continue
		}
		existing[code] = true
		created = append(created, RedeemCode{
			Code:         code,
			Plan:         in.Plan,
			DurationDays: in.DurationDays,
			Note:         strings.TrimSpace(in.Note),
			CreatedBy:    userDisplay(actor),
			CreatedAt:    now,
		})
	}
	prev := a.store.state.RedeemCodes
	a.store.state.RedeemCodes = append(a.store.state.RedeemCodes, created...)
	if err := a.store.saveLocked(); err != nil {
		a.store.state.RedeemCodes = prev
		fail(w, 500, "保存兑换码失败")
		return
	}
	writeJSON(w, 201, map[string]any{"codes": created})
}

func (a *App) adminCommercialRevokeRedeemHTTP(w http.ResponseWriter, r *http.Request) {
	if _, ok := a.requireCommercialAdmin(w, r); !ok {
		return
	}
	code := strings.ToUpper(strings.TrimSpace(r.PathValue("code")))
	a.store.mu.Lock()
	defer a.store.mu.Unlock()
	idx := -1
	for i, rc := range a.store.state.RedeemCodes {
		if strings.EqualFold(rc.Code, code) {
			idx = i
			break
		}
	}
	if idx < 0 {
		fail(w, 404, "兑换码不存在")
		return
	}
	if a.store.state.RedeemCodes[idx].UsedBy != "" {
		fail(w, 409, "已核销的兑换码不能作废")
		return
	}
	a.store.state.RedeemCodes[idx].Revoked = true
	if err := a.store.saveLocked(); err != nil {
		a.store.state.RedeemCodes[idx].Revoked = false
		fail(w, 500, "作废兑换码保存失败")
		return
	}
	writeJSON(w, 200, a.store.state.RedeemCodes[idx])
}

func (a *App) adminCommercialListLicensesHTTP(w http.ResponseWriter, r *http.Request) {
	if _, ok := a.requireCommercialAdmin(w, r); !ok {
		return
	}
	_, _, pubPEM, err := a.ensureLicenseKeys()
	if err != nil {
		fail(w, 500, "加载签名公钥失败")
		return
	}
	a.store.mu.RLock()
	out := append([]IssuedLicense(nil), a.store.state.IssuedLicenses...)
	a.store.mu.RUnlock()
	sort.Slice(out, func(i, j int) bool { return out[i].IssuedAt.After(out[j].IssuedAt) })
	writeJSON(w, 200, map[string]any{
		"licenses":  out,
		"publicKey": pubPEM,
	})
}

func (a *App) adminCommercialIssueLicenseHTTP(w http.ResponseWriter, r *http.Request) {
	if _, ok := a.requireCommercialAdmin(w, r); !ok {
		return
	}
	var in struct {
		Subject      string `json:"subject"`
		Plan         string `json:"plan"`
		DurationDays int    `json:"durationDays"`
		MaxDevices   int    `json:"maxDevices"`
		Offline      bool   `json:"offline"`
		Note         string `json:"note"`
	}
	if !decode(w, r, &in) {
		return
	}
	in.Subject = strings.TrimSpace(in.Subject)
	if in.Subject == "" {
		fail(w, 400, "请填写授权主体（公司名、团队名或客户邮箱）")
		return
	}
	spec, okSpec := planSpecFor(strings.TrimSpace(in.Plan))
	if !okSpec || spec.Code == "free" {
		fail(w, 400, "请选择有效商业套餐（pro / team / enterprise）")
		return
	}
	if in.DurationDays < 1 || in.DurationDays > 3650 {
		fail(w, 400, "授权有效天数须在 1 到 3650 天之间")
		return
	}
	priv, _, pubPEM, err := a.ensureLicenseKeys()
	if err != nil {
		fail(w, 500, "初始化签名密钥失败")
		return
	}
	now := a.now()
	exp := now.Add(time.Duration(in.DurationDays) * 24 * time.Hour)
	maxDevices := in.MaxDevices
	if maxDevices <= 0 {
		maxDevices = spec.MaxDevices
	}
	lic := IssuedLicense{
		ID:           "lic-" + newID()[:12],
		Subject:      in.Subject,
		Plan:         spec.Code,
		Entitlements: spec.Entitlements,
		MaxDevices:   maxDevices,
		Offline:      in.Offline,
		IssuedAt:     now,
		ExpiresAt:    exp,
		Note:         strings.TrimSpace(in.Note),
	}
	payload := LicensePayload{
		ID:           lic.ID,
		Subject:      lic.Subject,
		Plan:         lic.Plan,
		Entitlements: lic.Entitlements,
		MaxServers:   spec.MaxServers,
		MaxDevices:   lic.MaxDevices,
		Offline:      lic.Offline,
		IssuedAt:     now.Unix(),
		ExpiresAt:    exp.Unix(),
		GraceUntil:   exp.Add(14 * 24 * time.Hour).Unix(),
	}
	token, err := signLicenseToken(priv, payload)
	if err != nil {
		fail(w, 500, "签发 License 失败")
		return
	}

	a.store.mu.Lock()
	prev := a.store.state.IssuedLicenses
	a.store.state.IssuedLicenses = append(a.store.state.IssuedLicenses, lic)
	if err := a.store.saveLocked(); err != nil {
		a.store.state.IssuedLicenses = prev
		a.store.mu.Unlock()
		fail(w, 500, "保存 License 签发记录失败")
		return
	}
	a.store.mu.Unlock()

	writeJSON(w, 201, map[string]any{
		"license":   lic,
		"token":     token,
		"publicKey": pubPEM,
	})
}

func (a *App) adminCommercialRevokeLicenseHTTP(w http.ResponseWriter, r *http.Request) {
	if _, ok := a.requireCommercialAdmin(w, r); !ok {
		return
	}
	id := strings.TrimSpace(r.PathValue("id"))
	a.store.mu.Lock()
	defer a.store.mu.Unlock()
	idx := -1
	for i, lic := range a.store.state.IssuedLicenses {
		if lic.ID == id {
			idx = i
			break
		}
	}
	if idx < 0 {
		fail(w, 404, "License 记录不存在")
		return
	}
	a.store.state.IssuedLicenses[idx].Revoked = true
	if err := a.store.saveLocked(); err != nil {
		a.store.state.IssuedLicenses[idx].Revoked = false
		fail(w, 500, "吊销 License 保存失败")
		return
	}
	writeJSON(w, 200, a.store.state.IssuedLicenses[idx])
}

func (a *App) adminCommercialGetSMTPHTTP(w http.ResponseWriter, r *http.Request) {
	if _, ok := a.requireCommercialAdmin(w, r); !ok {
		return
	}
	a.store.mu.RLock()
	var out SMTPConfig
	if a.store.state.SMTPConfig != nil {
		out = *a.store.state.SMTPConfig
		out.HasSecret = out.Secret != ""
		out.Secret = ""
	}
	a.store.mu.RUnlock()
	_, effective := a.resolveSMTPConfig()
	writeJSON(w, 200, map[string]any{
		"config":     out,
		"configured": effective,
	})
}

func (a *App) adminCommercialSaveSMTPHTTP(w http.ResponseWriter, r *http.Request) {
	if _, ok := a.requireCommercialAdmin(w, r); !ok {
		return
	}
	var in struct {
		Host     string `json:"host"`
		Port     int    `json:"port"`
		Username string `json:"username"`
		Password string `json:"password"`
		From     string `json:"from"`
		FromName string `json:"fromName"`
		UseTLS   bool   `json:"useTLS"`
	}
	if !decode(w, r, &in) {
		return
	}
	in.Host = strings.TrimSpace(in.Host)
	in.Username = strings.TrimSpace(in.Username)
	in.From = strings.TrimSpace(in.From)
	in.FromName = strings.TrimSpace(in.FromName)
	if in.Host == "" || in.From == "" {
		fail(w, 400, "请填写 SMTP 服务器主机和发件人邮箱")
		return
	}
	if _, okEmail := normalizeEmail(in.From); !okEmail {
		fail(w, 400, "发件人邮箱格式无效")
		return
	}
	if in.Port <= 0 || in.Port > 65535 {
		in.Port = 465
	}
	if in.FromName == "" {
		in.FromName = "云舵 OpsDeck"
	}

	a.store.mu.Lock()
	defer a.store.mu.Unlock()
	prev := a.store.state.SMTPConfig
	secret := ""
	if prev != nil {
		secret = prev.Secret
	}
	if in.Password != "" {
		enc, err := a.store.encryptString(smtpSecretPurpose, in.Password)
		if err != nil {
			fail(w, 500, "SMTP 密码加密失败")
			return
		}
		secret = enc
	}
	next := &SMTPConfig{
		Host:     in.Host,
		Port:     in.Port,
		Username: in.Username,
		Secret:   secret,
		From:     in.From,
		FromName: in.FromName,
		UseTLS:   in.UseTLS || in.Port == 465,
	}
	a.store.state.SMTPConfig = next
	if err := a.store.saveLocked(); err != nil {
		a.store.state.SMTPConfig = prev
		fail(w, 500, "SMTP 配置保存失败")
		return
	}
	pub := *next
	pub.HasSecret = pub.Secret != ""
	pub.Secret = ""
	writeJSON(w, 200, map[string]any{"ok": true, "config": pub})
}

func (a *App) adminCommercialTestSMTPHTTP(w http.ResponseWriter, r *http.Request) {
	if _, ok := a.requireCommercialAdmin(w, r); !ok {
		return
	}
	var in struct {
		To string `json:"to"`
	}
	if !decode(w, r, &in) {
		return
	}
	to, okEmail := normalizeEmail(in.To)
	if !okEmail {
		fail(w, 400, "请输入有效的测试收件人邮箱")
		return
	}
	cfg, configured := a.resolveSMTPConfig()
	if !configured {
		fail(w, 400, "请先保存 SMTP 发信配置后再测试")
		return
	}
	body := fmt.Sprintf("您好：\n\n这是一封来自云舵 OpsDeck 商业化管理后台的 SMTP 测试邮件。\n发送时间：%s\n\n如您收到本邮件，说明发信服务已配置正常。", a.now().Format(time.RFC3339))
	if err := a.emailSender(cfg, to, "云舵 OpsDeck 邮件发信测试", body); err != nil {
		fail(w, 502, "测试邮件发送失败："+err.Error())
		return
	}
	writeJSON(w, 200, map[string]any{"ok": true, "message": "测试邮件已发送至 " + to})
}
