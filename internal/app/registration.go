// 作者：Lethe；创建日期：2026-12-20。
// 注册防护统一约束邮箱和第三方新账号，配额随账号数据一起持久化。
package app

import (
	"fmt"
	"net"
	"net/http"
	"strings"
	"time"
)

// RegistrationConfig 保存管理员配置的注册邮箱范围和来源配额。
type RegistrationConfig struct {
	EmailDomains []string `json:"emailDomains"` // 允许注册的完整邮箱域名，不包含子域名和通配符
	IPDailyLimit int      `json:"ipDailyLimit"` // 同一来源 IP 在滚动二十四小时内可创建的账号上限
}

func defaultRegistrationConfig() RegistrationConfig {
	return RegistrationConfig{
		EmailDomains: strings.Fields("qq.com foxmail.com 163.com 126.com yeah.net gmail.com outlook.com hotmail.com live.com icloud.com yahoo.com sina.com sohu.com 139.com 189.cn aliyun.com proton.me protonmail.com"),
		IPDailyLimit: 3,
	}
}

// registrationConfigLocked 兼容旧数据，未配置时启用默认白名单和注册配额。
func (a *App) registrationConfigLocked() RegistrationConfig {
	if a.store.state.RegistrationConfig == nil {
		return defaultRegistrationConfig()
	}
	c := *a.store.state.RegistrationConfig
	c.EmailDomains = append([]string(nil), c.EmailDomains...)
	return c
}

func normalizeRegistrationConfig(c RegistrationConfig) (RegistrationConfig, error) {
	if c.IPDailyLimit < 1 || c.IPDailyLimit > 100 {
		return c, fmt.Errorf("同一 IP 每 24 小时注册上限须为 1–100 的整数")
	}
	if len(c.EmailDomains) == 0 || len(c.EmailDomains) > 200 {
		return c, fmt.Errorf("请配置 1–200 个邮箱后缀，白名单不能为空")
	}
	domains := make([]string, 0, len(c.EmailDomains))
	seen := map[string]bool{}
	for _, raw := range c.EmailDomains {
		domain := strings.TrimPrefix(strings.ToLower(strings.TrimSpace(raw)), "@")
		valid := len(domain) <= 253 && strings.Contains(domain, ".") && net.ParseIP(domain) == nil
		for _, label := range strings.Split(domain, ".") {
			if len(label) == 0 || len(label) > 63 || label[0] == '-' || label[len(label)-1] == '-' {
				valid = false
				break
			}
			for _, ch := range label {
				if !(ch >= 'a' && ch <= 'z' || ch >= '0' && ch <= '9' || ch == '-') {
					valid = false
				}
			}
		}
		if !valid {
			return c, fmt.Errorf("邮箱后缀格式无效，请填写完整域名，例如 qq.com；不支持通配符")
		}
		if !seen[domain] {
			domains = append(domains, domain)
			seen[domain] = true
		}
	}
	c.EmailDomains = domains
	return c, nil
}

type registrationError struct {
	status  int    // 对外响应状态码
	message string // 面向用户的中文提示
}

func (e *registrationError) Error() string { return e.message }

// checkRegistrationLocked 仅用于创建新账号；登录、找回密码及绑定已有账号不受影响。
// 调用者持有存储锁，创建账号时还须持有账户协调锁以串行检查和记账。
func (a *App) checkRegistrationLocked(r *http.Request, email string) *registrationError {
	c := a.registrationConfigLocked()
	if isCloudMode() {
		normalized, valid := normalizeEmail(email)
		if !valid {
			return &registrationError{403, "注册需要已验证的白名单邮箱，请使用提供已验证邮箱的登录方式"}
		}
		domain := strings.SplitN(normalized, "@", 2)[1]
		allowed := false
		for _, v := range c.EmailDomains {
			if strings.EqualFold(domain, v) {
				allowed = true
				break
			}
		}
		if !allowed {
			return &registrationError{403, "该邮箱后缀不在注册白名单内，请更换邮箱或联系管理员"}
		}
	}
	count := 0
	cutoff := a.sessionNow().Add(-24 * time.Hour)
	for _, ts := range a.store.state.RegistrationRecords[a.clientIP(r)] {
		if ts.After(cutoff) {
			count++
		}
	}
	if count >= c.IPDailyLimit {
		return &registrationError{429, "当前 IP 在 24 小时内注册账号过多，请稍后再试或联系管理员"}
	}
	return nil
}

// recordRegistrationLocked 与账号保存共用持久化操作，失败时由调用者回滚，防止空耗配额。
func (a *App) recordRegistrationLocked(r *http.Request) func() {
	if a.store.state.RegistrationRecords == nil {
		a.store.state.RegistrationRecords = map[string][]time.Time{}
	}
	records := a.store.state.RegistrationRecords
	ip := a.clientIP(r)
	before := records[ip]
	now := a.sessionNow()
	cutoff := now.Add(-24 * time.Hour)
	for key, values := range records {
		recent := make([]time.Time, 0, len(values))
		for _, ts := range values {
			if ts.After(cutoff) {
				recent = append(recent, ts)
			}
		}
		if len(recent) == 0 {
			delete(records, key)
		} else {
			records[key] = recent
		}
	}
	records[ip] = append(records[ip], now)
	return func() {
		if len(before) == 0 {
			delete(records, ip)
		} else {
			records[ip] = before
		}
	}
}

func (a *App) adminRegistrationHTTP(w http.ResponseWriter, r *http.Request) {
	if _, ok := a.requireCommercialAdmin(w, r); !ok {
		return
	}
	if r.Method == "POST" {
		var in RegistrationConfig
		if !decode(w, r, &in) {
			return
		}
		config, err := normalizeRegistrationConfig(in)
		if err != nil {
			fail(w, 400, err.Error())
			return
		}
		a.store.mu.Lock()
		previous := a.store.state.RegistrationConfig
		a.store.state.RegistrationConfig = &config
		if err := a.store.saveLocked(); err != nil {
			a.store.state.RegistrationConfig = previous
			a.store.mu.Unlock()
			fail(w, 500, "注册防护配置保存失败")
			return
		}
		a.store.mu.Unlock()
	}
	a.store.mu.RLock()
	config := a.registrationConfigLocked()
	a.store.mu.RUnlock()
	writeJSON(w, 200, map[string]any{"config": config})
}
