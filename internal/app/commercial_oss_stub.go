//go:build !commercial

// 作者：Lethe；创建日期：2026-12-20。
// 开源版商业化能力空实现桩：不注册官网商业后台、支付、兑换码与积分接口，默认不限制配额与权益。
package app

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"sync"
	"time"
)

// isCloudMode 判断当前后端是否运行于云端多租户模式；开源构建固定返回 false。
func isCloudMode() bool {
	return false
}

// isLocalMode 判断当前后端进程是否作为桌面端本机 Sidecar 加速引擎运行。
func (a *App) isLocalMode() bool {
	return a.localToken != ""
}

// sessionDeviceMeta 描述单个登录会话对应的终端设备信息。
type sessionDeviceMeta struct {
	DeviceName string    `json:"deviceName,omitempty"`
	ClientType string    `json:"clientType,omitempty"` // desktop / web
	Platform   string    `json:"platform,omitempty"`   // Windows / macOS / Linux / iOS / Android / Browser
	Arch       string    `json:"arch,omitempty"`       // x64 / arm64
	AppVersion string    `json:"appVersion,omitempty"`
	IP         string    `json:"ip,omitempty"`
	LastActive time.Time `json:"lastActive,omitempty"`
}

func parseClientDeviceMeta(r *http.Request, ip string, now time.Time) sessionDeviceMeta {
	return sessionDeviceMeta{
		ClientType: "web",
		Platform:   "Web",
		IP:         ip,
		LastActive: now,
	}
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
	if saved == nil || strings.TrimSpace(saved.Host) == "" || strings.TrimSpace(saved.From) == "" {
		return resolvedSMTP{}, false
	}
	return resolvedSMTP{
		Host:     strings.TrimSpace(saved.Host),
		Port:     saved.Port,
		Username: strings.TrimSpace(saved.Username),
		From:     strings.TrimSpace(saved.From),
		FromName: strings.TrimSpace(saved.FromName),
		UseTLS:   saved.UseTLS,
	}, true
}

func sendSMTPEmail(cfg resolvedSMTP, to, subject, body string) error {
	return errors.New("当前为开源社区版，未启用商业 SMTP 邮件服务")
}

type publicMetaState struct {
	mu sync.Mutex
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
}

func newCommercialState() *commercialState {
	return &commercialState{
		codes:    map[string]*emailVerifyEntry{},
		ipWindow: map[string][]time.Time{},
	}
}

// PointsConfig 保留开源中继接口所需的最小节点上限配置视图。
type PointsConfig struct {
	Enabled           bool  `json:"enabled"`           // 是否启用积分结算（开源版固定关闭）
	IntervalSeconds   int64 `json:"intervalSeconds"`   // 每个结算周期秒数
	PointsPerInterval int64 `json:"pointsPerInterval"` // 每周期基础积分
	PremiumMultiplier int64 `json:"premiumMultiplier"` // 优质节点奖励倍率
	DailyCapPerNode   int64 `json:"dailyCapPerNode"`   // 单节点每日积分上限
	MaxRelaysPerUser  int   `json:"maxRelaysPerUser"`  // 每用户最多可登记节点数
}

type pointsState struct {
	mu      sync.Mutex
	Config  PointsConfig
	loadErr error
}

func (a *App) pointsState() *pointsState {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.points != nil {
		return a.points
	}
	a.points = &pointsState{
		Config: PointsConfig{
			Enabled:          false,
			MaxRelaysPerUser: 5,
		},
	}
	return a.points
}

type PlanSpec struct {
	Code              string   `json:"code"`              // 套餐代码
	Name              string   `json:"name"`              // 套餐名称
	PriceText         string   `json:"priceText"`         // 展示价格
	MaxServers        int      `json:"maxServers"`        // 0 表示不限
	MaxDevices        int      `json:"maxDevices"`        // 0 表示不限
	MaxCreateOrgs     int      `json:"maxCreateOrgs"`     // 0 表示不限
	MaxJoinOrgs       int      `json:"maxJoinOrgs"`       // 0 表示不限
	MaxOrgMembers     int      `json:"maxOrgMembers"`     // 0 表示不限
	AIDailyLimit      int      `json:"aiDailyLimit"`      // 0 表示不限
	AllowTeams        bool     `json:"allowTeams"`        // 是否允许团队协作
	AllowAudit        bool     `json:"allowAudit"`        // 是否允许审计日志
	AllowSelfHost     bool     `json:"allowSelfHost"`     // 是否允许私有化部署
	Entitlements      []string `json:"entitlements"`      // 功能权益列表
	Recommended       bool     `json:"recommended"`       // 是否推荐
	Description       string   `json:"description"`       // 中文说明
	BadgeColor        string   `json:"badgeColor"`        // 徽章颜色
	DatabaseEngines   []string `json:"databaseEngines"`   // 数据库引擎
	DefaultPlanMonths int      `json:"defaultPlanMonths"` // 默认周期月数
}

// LicenseStatusView 保持 /api/auth/me 返回结构与商业版一致。
type LicenseStatusView struct {
	Installed   bool   `json:"installed"`
	Valid       bool   `json:"valid"`
	Status      string `json:"status"`
	Message     string `json:"message,omitempty"`
	Plan        string `json:"plan,omitempty"`
	PlanName    string `json:"planName,omitempty"`
	LicenseID   string `json:"licenseId,omitempty"`
	Customer    string `json:"customer,omitempty"`
	ExpiresAt   string `json:"expiresAt,omitempty"`
	MaxServers  int    `json:"maxServers"`
	MaxDevices  int    `json:"maxDevices"`
	Fingerprint string `json:"fingerprint,omitempty"`
}

func planSpecFor(plan string) (PlanSpec, bool) {
	return PlanSpec{
		Code:          plan,
		Name:          "开源版",
		PriceText:     "免费",
		AllowTeams:    true,
		AllowAudit:    true,
		AllowSelfHost: true,
		Description:   "开源社区版默认不限制服务器、设备与 AI 配额",
	}, true
}

func normalizeEmail(raw string) (string, bool) {
	v := strings.ToLower(strings.TrimSpace(raw))
	if !strings.Contains(v, "@") || strings.ContainsAny(v, " \t\r\n") {
		return "", false
	}
	return v, true
}

func generateSixDigitCode() (string, error) {
	return "", errors.New("当前为开源社区版，未启用商业邮件验证码")
}

func (a *App) recoverPointsTransaction() error {
	// 开源构建无商业积分账本事务。
	return nil
}

func (a *App) creditRelayUptimeLocked(node *relayNode, now time.Time) error {
	// 开源构建不进行积分结算。
	return nil
}

func (a *App) effectivePlanSpecLocked(plan string) (PlanSpec, bool) {
	return planSpecFor(plan)
}

func defaultSubscriptionFor(u User, now time.Time) UserSubscription {
	return UserSubscription{
		UserID:    u.ID,
		Email:     u.Email,
		Plan:      "oss",
		UpdatedAt: now,
	}
}

func (a *App) registerCommercial(m *http.ServeMux) {
	// 开源构建不注册商业后台、官网定价、易支付、兑换码、License 与积分接口。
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
	if !z.Super {
		fail(w, 403, "仅超级管理员可访问该管理接口")
		return User{}, false
	}
	return u, true
}

func (a *App) shouldEnforceQuotaLocked(userID string) bool {
	return false
}

func (a *App) effectiveSubscriptionLocked(u User, now time.Time) UserSubscription {
	if sub, ok := a.store.state.Subscriptions[u.ID]; ok {
		return sub
	}
	return defaultSubscriptionFor(u, now)
}

func (a *App) effectiveEntitlementsLocked(u User, now time.Time) UserSubscription {
	return a.effectiveSubscriptionLocked(u, now)
}

func (a *App) evaluateInstalledLicenseLocked(now time.Time) LicenseStatusView {
	return LicenseStatusView{
		Installed: false,
		Valid:     false,
		Status:    "oss",
		Message:   "当前为开源社区版，未启用商业授权校验",
		Plan:      "oss",
		PlanName:  "开源版",
	}
}

func (a *App) checkRouteEntitlement(w http.ResponseWriter, u User, pattern, perm string) bool {
	return true
}

func (a *App) checkDatabaseEngineEntitlement(w http.ResponseWriter, u User, engine string) bool {
	return true
}

func (a *App) consumeAIQuota(w http.ResponseWriter, u User) bool {
	return true
}

func (a *App) verifyCaptcha(r *http.Request, captchaID, captchaCode, turnstileToken string) error {
	return nil
}

func (a *App) attachPlanProjectGrant(ctx context.Context, q queryer, z *authz) {}

func (a *App) planProjectsLocked(u User, now time.Time) bool { return false }

func (a *App) planProjectVersionSuffix(z *authz) string {
	return ""
}
