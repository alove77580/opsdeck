// 作者：Lethe；创建日期：2026-12-18。
// 个人控制台设备会话管理与服务器配额清单接口。
package app

import (
	"net/http"
	"sort"
	"strings"
	"time"
)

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

// parseClientDeviceMeta 根据请求头与 User-Agent 识别当前登录设备信息。
func parseClientDeviceMeta(r *http.Request, ip string, now time.Time) sessionDeviceMeta {
	ua := r.UserAgent()
	uaLower := strings.ToLower(ua)
	meta := sessionDeviceMeta{
		ClientType: "web",
		Platform:   "Web",
		IP:         ip,
		LastActive: now,
	}

	if strings.Contains(ua, "OpsDeckDesktop/") || strings.EqualFold(r.Header.Get("X-OpsDeck-Client"), "desktop") {
		meta.ClientType = "desktop"
		if idx := strings.Index(ua, "OpsDeckDesktop/"); idx >= 0 {
			rest := ua[idx+len("OpsDeckDesktop/"):]
			if sp := strings.IndexAny(rest, " ();"); sp >= 0 {
				rest = rest[:sp]
			}
			meta.AppVersion = strings.TrimSpace(rest)
		}
	}
	if v := strings.TrimSpace(r.Header.Get("X-OpsDeck-Version")); v != "" {
		meta.AppVersion = v
	}

	// 识别操作系统
	switch {
	case strings.Contains(uaLower, "windows"):
		meta.Platform = "Windows"
	case strings.Contains(uaLower, "iphone") || strings.Contains(uaLower, "ipad"):
		meta.Platform = "iOS"
	case strings.Contains(uaLower, "android"):
		meta.Platform = "Android"
	case strings.Contains(uaLower, "mac os x") || strings.Contains(uaLower, "macintosh") || strings.Contains(uaLower, "macos"):
		meta.Platform = "macOS"
	case strings.Contains(uaLower, "linux"):
		meta.Platform = "Linux"
	}

	// 识别架构
	switch {
	case strings.Contains(uaLower, "arm64") || strings.Contains(uaLower, "aarch64"):
		meta.Arch = "arm64"
	case strings.Contains(uaLower, "x86_64") || strings.Contains(uaLower, "win64") || strings.Contains(uaLower, "x64") || strings.Contains(uaLower, "wow64"):
		meta.Arch = "x64"
	}

	// 识别浏览器（Web 端用于生成可读设备名）
	browser := ""
	switch {
	case strings.Contains(uaLower, "edg/"):
		browser = "Edge"
	case strings.Contains(uaLower, "chrome/") && !strings.Contains(uaLower, "edg/"):
		browser = "Chrome"
	case strings.Contains(uaLower, "firefox/"):
		browser = "Firefox"
	case strings.Contains(uaLower, "safari/") && !strings.Contains(uaLower, "chrome/"):
		browser = "Safari"
	}

	if customName := strings.TrimSpace(r.Header.Get("X-OpsDeck-Device-Name")); customName != "" && len(customName) <= 64 {
		meta.DeviceName = customName
	} else if meta.ClientType == "desktop" {
		meta.DeviceName = meta.Platform + " Desktop"
	} else if browser != "" {
		meta.DeviceName = meta.Platform + " · " + browser
	} else {
		meta.DeviceName = meta.Platform + " Browser"
	}

	return meta
}

type accountDeviceItem struct {
	ID         string    `json:"id"`
	DeviceName string    `json:"deviceName"`
	ClientType string    `json:"clientType"`
	Platform   string    `json:"platform"`
	Arch       string    `json:"arch,omitempty"`
	AppVersion string    `json:"appVersion,omitempty"`
	IP         string    `json:"ip,omitempty"`
	LastActive time.Time `json:"lastActive"`
	ExpiresAt  time.Time `json:"expiresAt"`
	Current    bool      `json:"current"`
}

// accountDevicesHTTP 返回当前登录账号的活跃设备列表与套餐设备上限。
func (a *App) accountDevicesHTTP(w http.ResponseWriter, r *http.Request) {
	u, ok := a.require(w, r, "")
	if !ok {
		return
	}
	currentKey := ""
	if c, err := r.Cookie("autoship_session"); err == nil {
		currentKey = sessionKey(c.Value)
	}
	now := a.sessionNow()

	a.store.mu.RLock()
	sub := a.effectiveSubscriptionLocked(u, now)
	a.store.mu.RUnlock()

	a.mu.Lock()
	devices := []accountDeviceItem{}
	for key, s := range a.sessions {
		if s.User.ID != u.ID || s.Kind != "" || !now.Before(s.Expires) {
			continue
		}
		meta := s.Device
		if meta.DeviceName == "" {
			if meta.ClientType == "desktop" {
				meta.DeviceName = "OpsDeck Desktop"
			} else {
				meta.DeviceName = "Web Browser"
			}
		}
		if meta.ClientType == "" {
			meta.ClientType = "web"
		}
		if meta.Platform == "" {
			meta.Platform = "Web"
		}
		lastActive := meta.LastActive
		if lastActive.IsZero() {
			lastActive = now
		}
		devices = append(devices, accountDeviceItem{
			ID:         key[:16],
			DeviceName: meta.DeviceName,
			ClientType: meta.ClientType,
			Platform:   meta.Platform,
			Arch:       meta.Arch,
			AppVersion: meta.AppVersion,
			IP:         meta.IP,
			LastActive: lastActive,
			ExpiresAt:  s.Expires,
			Current:    key == currentKey,
		})
	}
	a.mu.Unlock()

	sort.Slice(devices, func(i, j int) bool {
		if devices[i].Current != devices[j].Current {
			return devices[i].Current
		}
		return devices[i].LastActive.After(devices[j].LastActive)
	})

	writeJSON(w, 200, map[string]any{
		"devices":    devices,
		"used":       len(devices),
		"maxDevices": sub.MaxDevices,
	})
}

// accountDeviceLogoutHTTP 登出当前账号指定的某台活跃设备会话。
func (a *App) accountDeviceLogoutHTTP(w http.ResponseWriter, r *http.Request) {
	u, ok := a.require(w, r, "")
	if !ok {
		return
	}
	targetPrefix := strings.TrimSpace(r.PathValue("id"))
	if len(targetPrefix) < 8 {
		fail(w, 400, "设备会话编号无效")
		return
	}
	currentKey := ""
	if c, err := r.Cookie("autoship_session"); err == nil {
		currentKey = sessionKey(c.Value)
	}

	removed := false
	removedCurrent := false
	a.mu.Lock()
	for key, s := range a.sessions {
		if s.User.ID == u.ID && s.Kind == "" && strings.HasPrefix(key, targetPrefix) {
			delete(a.sessions, key)
			removed = true
			if key == currentKey {
				removedCurrent = true
			}
			break
		}
	}
	if removed {
		a.persistSessionsLocked("远程登出设备")
	}
	a.mu.Unlock()

	if !removed {
		fail(w, 404, "未找到对应的活跃设备会话")
		return
	}
	if removedCurrent {
		http.SetCookie(w, &http.Cookie{Name: "autoship_session", Path: "/", HttpOnly: true, Secure: a.secure, SameSite: http.SameSiteStrictMode, MaxAge: -1})
	}
	writeJSON(w, 200, map[string]any{"ok": true, "loggedOutCurrent": removedCurrent})
}

type accountServerItem struct {
	ID             string `json:"id"`
	Name           string `json:"name"`
	Host           string `json:"host"`
	Port           int    `json:"port"`
	Username       string `json:"username"`
	Production     bool   `json:"production"`
	ReadOnly       bool   `json:"readOnly"`
	HasCredentials bool   `json:"hasCredentials"`
}

// accountServersHTTP 返回当前账号可见的服务器列表及套餐服务器上限。
func (a *App) accountServersHTTP(w http.ResponseWriter, r *http.Request) {
	u, ok := a.require(w, r, "")
	if !ok {
		return
	}
	z, err := a.authzFor(r, u.ID)
	if err != nil {
		failErr(w, err)
		return
	}
	now := a.sessionNow()
	a.store.mu.RLock()
	sub := a.effectiveSubscriptionLocked(u, now)
	list := make([]accountServerItem, 0, len(a.store.state.Servers))
	for _, s := range a.store.state.Servers {
		if !z.canServer("server.view", s.ID) {
			continue
		}
		list = append(list, accountServerItem{
			ID:             s.ID,
			Name:           s.Name,
			Host:           s.Host,
			Port:           s.Port,
			Username:       s.Username,
			Production:     s.Production,
			ReadOnly:       s.ReadOnly,
			HasCredentials: s.Secret != "" || s.HasCredentials,
		})
	}
	a.store.mu.RUnlock()

	writeJSON(w, 200, map[string]any{
		"servers":    list,
		"used":       len(list),
		"maxServers": sub.MaxServers,
	})
}
