// 作者：Lethe；创建日期：2026-12-18。
// 商业化套餐权益校验与 AI 月额度扣减：统一覆盖云端 SaaS 订阅、桌面本机已激活令牌及企业离线 License。
package app

import (
	"fmt"
	"net/http"
	"strings"
	"time"
)

// entitlementLabelsCN 提供面向用户的权益中文名称，用于拦截提示。
var entitlementLabelsCN = map[string]string{
	"core.release":     "安全发布与一键回滚",
	"local.accelerate": "桌面端本机直连加速",
	"plugins.official": "官方签名插件市场",
	"db.workspace":     "多库工作台",
	"db.release_link":  "发布数据库联动变更",
	"db.dm8":           "达梦 DM8 企业级支持",
	"ai.gateway":       "小柚 AI 诊断与记忆",
	"sync.cloud":       "多端云同步",
	"team.approval":    "团队发布审批",
	"team.audit":       "团队审计日志",
	"license.offline":  "企业离线授权",
}

func entitlementDisplayName(code string) string {
	if name, ok := entitlementLabelsCN[code]; ok {
		return name
	}
	return code
}

func hasEntitlement(list []string, target string) bool {
	for _, item := range list {
		if item == target {
			return true
		}
	}
	return false
}

// shouldEnforceEntitlementLocked 判断当前实例与账号是否处于商业权益受控状态。
// - 云端 SaaS 模式：始终启用校验
// - 账号已建立订阅记录：启用校验
// - 本机/自托管实例已导入授权令牌（无论是否过期）：按令牌权益与宽限期校验（超期自动回落免费版）
// - 未导入授权的开源自托管/未开启云端模式的单机引擎：默认不阻塞基础使用
func (a *App) shouldEnforceEntitlementLocked(userID string) bool {
	if a.store != nil && a.store.state.InstalledLicense != nil && strings.TrimSpace(a.store.state.InstalledLicense.Token) != "" {
		return true
	}
	if a.isLocalMode() {
		return false
	}
	if isCloudMode() {
		return true
	}
	if a.store != nil && a.store.state.Subscriptions != nil {
		_, ok := a.store.state.Subscriptions[userID]
		return ok
	}
	return false
}

// effectiveEntitlementsLocked 汇总当前账号实际生效的套餐、权益清单与配额（云端订阅与已激活离线/客户端令牌取有效高阶）。
func (a *App) effectiveEntitlementsLocked(u User, now time.Time) UserSubscription {
	sub := baseSubscription(a.effectiveSubscriptionLocked(u, now))
	if a.store != nil && a.store.state.InstalledLicense != nil && strings.TrimSpace(a.store.state.InstalledLicense.Token) != "" {
		lic := a.evaluateInstalledLicenseLocked(now)
		if lic.Active {
			if a.isLocalMode() || planRank(lic.Plan) >= planRank(sub.Plan) {
				sub.Plan = lic.Plan
				if len(lic.Entitlements) > 0 {
					sub.Entitlements = append([]string(nil), lic.Entitlements...)
				} else if spec, ok := a.effectivePlanSpecLocked(lic.Plan); ok {
					sub.Entitlements = spec.Entitlements
				}
				sub.MaxServers = lic.MaxServers
				sub.MaxDevices = lic.MaxDevices
				// 云端令牌已经包含同一份永久配额，合并本地权益时只叠加未包含的部分。
				if sub.MaxServers > 0 && lic.BonusServers > 0 {
					sub.MaxServers -= min(lic.BonusServers, sub.BonusServers, sub.MaxServers-1)
				}
				if sub.MaxDevices > 0 && lic.BonusDevices > 0 {
					sub.MaxDevices -= min(lic.BonusDevices, sub.BonusDevices, sub.MaxDevices-1)
				}
				if spec, ok := a.effectivePlanSpecLocked(lic.Plan); ok && sub.AIQuotaMonthly == 0 && lic.Plan != "enterprise" {
					sub.AIQuotaMonthly = spec.AIQuotaMonthly
				}
				if lic.ExpiresAt > 0 {
					exp := time.Unix(lic.ExpiresAt, 0).UTC()
					sub.ExpiresAt = &exp
				}
			}
		} else if a.isLocalMode() {
			// 本机引擎曾激活令牌但已过期且超出离线宽限期：自动回落免费版配额与权益
			freeSpec, _ := a.effectivePlanSpecLocked("free")
			sub.Plan = freeSpec.Code
			sub.MaxServers = freeSpec.MaxServers
			sub.MaxDevices = freeSpec.MaxDevices
			sub.AIQuotaMonthly = freeSpec.AIQuotaMonthly
			sub.Entitlements = freeSpec.Entitlements
		}
	}
	a.applyWorkspaceQuotaLocked(&sub)
	applyBonusQuota(&sub)
	return sub
}

// requiredEntitlementForRoute 将受控 API 路由映射到所需的商业套餐权益代码。
func requiredEntitlementForRoute(pattern, perm string) string {
	switch {
	case strings.HasPrefix(pattern, "POST /api/ai/"), strings.HasPrefix(pattern, "PUT /api/ai/"):
		return "ai.gateway"
	// 发布联动数据库变更
	case strings.HasPrefix(pattern, "POST /api/database-releases"),
		strings.HasPrefix(pattern, "POST /api/release-databases/"):
		return "db.release_link"
	// 多库工作台（允许 GET /api/databases 读取空/列表以便前端展示升级提示，拦截连接测试、查询与写入）
	case strings.HasPrefix(pattern, "POST /api/databases"),
		strings.HasPrefix(pattern, "DELETE /api/databases"),
		strings.Contains(pattern, "/api/databases/{id}/catalog"),
		strings.Contains(pattern, "/api/databases/{id}/schemas"),
		strings.Contains(pattern, "/api/databases/{id}/tables"),
		strings.Contains(pattern, "/api/databases/{id}/columns"),
		strings.Contains(pattern, "/api/databases/{id}/structure"):
		return "db.workspace"
	// 团队审批操作（创建/审批/提交变更）
	case strings.HasPrefix(pattern, "POST /api/approvals"),
		strings.HasPrefix(pattern, "PUT /api/approvals"),
		strings.HasPrefix(pattern, "PATCH /api/approvals"),
		strings.Contains(pattern, "/api/deadline-requests/"),
		strings.Contains(pattern, "/api/work-acceptances/"),
		strings.Contains(pattern, "/approver-transfer"),
		strings.HasSuffix(pattern, "/deadline-requests"),
		strings.HasSuffix(pattern, "/deadline-override"),
		strings.HasSuffix(pattern, "/complete") && perm == "work.complete":
		return "team.approval"
	// 团队审计日志
	case pattern == "GET /api/audit-events":
		return "team.audit"
	default:
		return ""
	}
}

// checkRouteEntitlement 在路由进入业务处理器前校验套餐权益。
func (a *App) checkRouteEntitlement(w http.ResponseWriter, u User, pattern, perm string) bool {
	need := requiredEntitlementForRoute(pattern, perm)
	if need == "" {
		return true
	}
	return a.requireEntitlement(w, u, need)
}

// requireEntitlement 校验指定用户是否具备某项商业化权益，不具备时返回 HTTP 403 与明确升级提示。
func (a *App) requireEntitlement(w http.ResponseWriter, u User, entitlement string) bool {
	if entitlement == "" {
		return true
	}
	now := a.now()
	a.store.mu.RLock()
	enforced := a.shouldEnforceEntitlementLocked(u.ID)
	if !enforced {
		a.store.mu.RUnlock()
		return true
	}
	sub := a.effectiveEntitlementsLocked(u, now)
	planName := sub.Plan
	if spec, ok := a.effectivePlanSpecLocked(sub.Plan); ok && spec.Name != "" {
		planName = spec.Name
	}
	a.store.mu.RUnlock()

	if hasEntitlement(sub.Entitlements, entitlement) {
		return true
	}
	fail(w, http.StatusForbidden, fmt.Sprintf("当前套餐（%s）未包含「%s」权益，请前往个人控制台升级套餐或导入有效授权", planName, entitlementDisplayName(entitlement)))
	return false
}

// checkDatabaseEngineEntitlement 校验数据库引擎专属权益（例如达梦 DM8 需企业版 db.dm8 权益）。
func (a *App) checkDatabaseEngineEntitlement(w http.ResponseWriter, u User, engine string) bool {
	eng := strings.ToLower(strings.TrimSpace(engine))
	if eng == "dm8" || eng == "dameng" {
		return a.requireEntitlement(w, u, "db.dm8")
	}
	return true
}

// consumeAIQuota 校验并扣减当前账号本月 AI 调用额度（跨月自动清零，0 表示不限额）。
func (a *App) consumeAIQuota(w http.ResponseWriter, u User) bool {
	now := a.now()
	monthKey := now.UTC().Format("2006-01")

	a.store.mu.Lock()
	defer a.store.mu.Unlock()
	if !a.shouldEnforceEntitlementLocked(u.ID) {
		return true
	}
	eff := a.effectiveEntitlementsLocked(u, now)
	// 当前 AI 采用用户自有 API Key 模式，默认不设平台 AI 月额度（AIQuotaMonthly <= 0 时不拦截）
	if eff.AIQuotaMonthly <= 0 {
		return true
	}

	if a.store.state.Subscriptions == nil {
		a.store.state.Subscriptions = map[string]UserSubscription{}
	}
	rec, exists := a.store.state.Subscriptions[u.ID]
	if !exists {
		rec = baseSubscription(eff)
	}
	if rec.AIUsageMonth != monthKey {
		rec.AIUsageMonth = monthKey
		rec.AIUsedThisMonth = 0
	}
	if eff.AIQuotaMonthly > 0 && rec.AIUsedThisMonth >= eff.AIQuotaMonthly {
		fail(w, http.StatusTooManyRequests, fmt.Sprintf("本月 AI 诊断额度已用完（%d/%d），请升级套餐获取更多额度", rec.AIUsedThisMonth, eff.AIQuotaMonthly))
		return false
	}
	prevRec := rec
	rec.AIUsedThisMonth++
	rec.UpdatedAt = now
	a.store.state.Subscriptions[u.ID] = rec
	if err := a.store.saveLocked(); err != nil {
		if exists {
			a.store.state.Subscriptions[u.ID] = prevRec
		} else {
			delete(a.store.state.Subscriptions, u.ID)
		}
		fail(w, http.StatusInternalServerError, "更新 AI 额度计数失败")
		return false
	}
	return true
}
