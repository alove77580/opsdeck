// 作者：Lethe；创建日期：2026-12-20。
package app

import (
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"net/http"
	"net/url"
	"strings"
	"time"
)

// desktopAuthorization 只在内存保存一分钟的授权码，不保存原始校验凭证。
type desktopAuthorization struct {
	UserID     string
	Challenge  string
	DeviceName string
	Expires    time.Time
}

func (a *App) registerDesktopAuth(m *http.ServeMux) {
	m.HandleFunc("POST /api/auth/desktop/approve", a.desktopApproveHTTP)
	m.HandleFunc("POST /api/auth/desktop/token", a.desktopTokenHTTP)
}
func (a *App) cleanDesktopCodesLocked(now time.Time) {
	for key, v := range a.desktopCodes {
		if !now.Before(v.Expires) {
			delete(a.desktopCodes, key)
		}
	}
}
func (a *App) desktopApproveHTTP(w http.ResponseWriter, r *http.Request) {
	// 与账号密码重置和删除串行，防止旧会话在撤销之后补发授权码。
	a.accountMu.Lock()
	defer a.accountMu.Unlock()
	u, ok := a.require(w, r, "")
	if !ok {
		return
	}
	var in struct {
		CodeChallenge       string `json:"codeChallenge"`
		CodeChallengeMethod string `json:"codeChallengeMethod"`
		State               string `json:"state"`
		DeviceName          string `json:"deviceName"`
		RedirectURI         string `json:"redirectUri"`
	}
	if !decode(w, r, &in) {
		return
	}
	raw, err := base64.RawURLEncoding.DecodeString(in.CodeChallenge)
	if in.CodeChallengeMethod != "S256" || err != nil || len(raw) != 32 || len(in.State) == 0 || len(in.State) > 1024 || len(in.DeviceName) > 128 || (in.RedirectURI != "" && in.RedirectURI != "opsdeck://auth/callback") {
		fail(w, 400, "桌面授权参数无效")
		return
	}
	code, err := oauthRandom()
	if err != nil {
		fail(w, 500, "生成桌面授权码失败")
		return
	}
	a.mu.Lock()
	a.cleanDesktopCodesLocked(a.sessionNow())
	if a.desktopCodes == nil {
		a.desktopCodes = map[string]desktopAuthorization{}
	}
	a.desktopCodes[sessionKey(code)] = desktopAuthorization{UserID: u.ID, Challenge: in.CodeChallenge, DeviceName: in.DeviceName, Expires: a.sessionNow().Add(time.Minute)}
	a.mu.Unlock()
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, 200, map[string]any{"code": code, "state": in.State, "expiresIn": 60, "callbackUrl": "opsdeck://auth/callback?" + url.Values{"code": {code}, "state": {in.State}}.Encode()})
}
func validPKCEVerifier(v string) bool {
	if len(v) < 43 || len(v) > 128 {
		return false
	}
	for _, c := range v {
		if !(c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9' || strings.ContainsRune("-._~", c)) {
			return false
		}
	}
	return true
}
func (a *App) desktopTokenHTTP(w http.ResponseWriter, r *http.Request) {
	a.accountMu.Lock()
	defer a.accountMu.Unlock()
	var in struct {
		Code         string `json:"code"`
		CodeVerifier string `json:"codeVerifier"`
	}
	if !decode(w, r, &in) {
		return
	}
	if !validPKCEVerifier(in.CodeVerifier) || in.Code == "" {
		fail(w, 400, "授权码或校验凭证无效")
		return
	}
	a.mu.Lock()
	pending, exists := a.desktopCodes[sessionKey(in.Code)]
	a.mu.Unlock()
	if exists {
		a.store.mu.RLock()
		var account User
		for _, v := range a.store.state.Users {
			if v.ID == pending.UserID {
				account = v
				break
			}
		}
		a.store.mu.RUnlock()
		if account.ID != "" {
			if _, err := a.ensurePersonalWorkspace(account); err != nil {
				fail(w, 500, "读取工作区失败")
				return
			}
		}
	}
	sum := sha256.Sum256([]byte(in.CodeVerifier))
	challenge := base64.RawURLEncoding.EncodeToString(sum[:])
	// 所有换票与设备计数都遵循存储锁到会话锁的顺序，避免并发绕过设备限额。
	a.store.mu.RLock()
	a.mu.Lock()
	now := a.sessionNow()
	a.cleanDesktopCodesLocked(now)
	key := sessionKey(in.Code)
	grant, ok := a.desktopCodes[key]
	if !ok || subtle.ConstantTimeCompare([]byte(challenge), []byte(grant.Challenge)) != 1 {
		a.mu.Unlock()
		a.store.mu.RUnlock()
		fail(w, 400, "授权码已失效或校验凭证不匹配")
		return
	}
	var u User
	for _, v := range a.store.state.Users {
		if v.ID == grant.UserID {
			u = v
			break
		}
	}
	if u.ID == "" || u.Disabled || a.accountState(r.Context(), u.ID) != "active" {
		delete(a.desktopCodes, key)
		a.mu.Unlock()
		a.store.mu.RUnlock()
		fail(w, 403, "账号已停用或不存在")
		return
	}
	sub := a.effectiveEntitlementsLocked(u, now)
	count := 0
	for _, v := range a.sessions {
		if v.User.ID == u.ID && v.Kind == "" && now.Before(v.Expires) {
			count++
		}
	}
	if a.shouldEnforceQuotaLocked(u.ID) && sub.MaxDevices > 0 && count >= sub.MaxDevices {
		a.mu.Unlock()
		a.store.mu.RUnlock()
		writeJSON(w, 403, map[string]any{"error": "已达到套餐在线设备上限，请先退出其他设备", "code": "DEVICE_LIMIT_REACHED"})
		return
	}
	token, err := oauthRandom()
	if err != nil {
		a.mu.Unlock()
		a.store.mu.RUnlock()
		fail(w, 500, "创建桌面会话失败")
		return
	}
	mark := passwordMark(u.PasswordHash)
	u.PasswordHash = ""
	expires := now.Add(sessionTTL)
	device := parseClientDeviceMeta(r, a.clientIP(r), now)
	if grant.DeviceName != "" {
		device.DeviceName = grant.DeviceName
	}
	delete(a.desktopCodes, key)
	a.sessions[sessionKey(token)] = session{User: u, Expires: expires, PasswordMark: mark, Device: device}
	a.persistSessionsLocked("桌面浏览器授权登录")
	a.mu.Unlock()
	a.store.mu.RUnlock()
	a.workspaces.mu.Lock()
	views := a.workspaceViewsLocked(u.ID)
	a.workspaces.mu.Unlock()
	a.loginCookie(w, "autoship_session", token, expires)
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, 200, map[string]any{"sessionToken": token, "expiresAt": expires, "user": u, "workspaces": views})
}
