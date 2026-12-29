// 作者：Lethe；创建日期：2026-11-11。
package app

import (
	"net/http"
	"time"
)

func (a *App) sessionNow() time.Time {
	if a.now != nil {
		return a.now()
	}
	return time.Now().UTC()
}

// 设备只保存不可被网页脚本读取的随机凭证，服务端只保存摘要，不保存密码或可逆密文。
func (a *App) rememberedAccount(r *http.Request) (session, bool) {
	cookie, err := r.Cookie("autoship_remember")
	if err != nil {
		return session{}, false
	}
	a.mu.Lock()
	s, ok := a.sessions[sessionKey(cookie.Value)]
	a.mu.Unlock()
	if !ok || s.Kind != "remember" || !a.sessionNow().Before(s.Expires) {
		return session{}, false
	}
	a.store.mu.Lock()
	var user User
	for _, u := range a.store.state.Users {
		if u.ID == s.User.ID && passwordMark(u.PasswordHash) == s.PasswordMark {
			user = u
			break
		}
	}
	a.store.mu.Unlock()
	if user.ID == "" || a.accountState(r.Context(), user.ID) != "active" {
		return session{}, false
	}
	user.PasswordHash = ""
	s.User = user
	return s, true
}
func (a *App) rememberedLoginHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	s, ok := a.rememberedAccount(r)
	if !ok {
		writeJSON(w, 200, map[string]any{"remembered": false})
		return
	}
	writeJSON(w, 200, map[string]any{"remembered": true, "username": s.User.Username, "expires": s.Expires})
}
func (a *App) loginCookie(w http.ResponseWriter, name, token string, expires time.Time) {
	http.SetCookie(w, &http.Cookie{Name: name, Value: token, Path: "/", HttpOnly: true, Secure: a.secure,
		SameSite: http.SameSiteStrictMode, MaxAge: int(expires.Sub(a.sessionNow()) / time.Second), Expires: expires})
}
func (a *App) clearRememberCookie(w http.ResponseWriter) {
	http.SetCookie(w, &http.Cookie{Name: "autoship_remember", Path: "/", HttpOnly: true, Secure: a.secure, SameSite: http.SameSiteStrictMode, MaxAge: -1})
}

// 调用方持有会话锁；取消记住、换账号时撤销旧设备凭证。
func (a *App) removeRememberedLocked(r *http.Request) {
	if c, err := r.Cookie("autoship_remember"); err == nil {
		delete(a.sessions, sessionKey(c.Value))
	}
}
func (a *App) forgetLoginHTTP(w http.ResponseWriter, r *http.Request) {
	a.mu.Lock()
	a.removeRememberedLocked(r)
	a.persistSessionsLocked("清除设备登录凭证")
	a.mu.Unlock()
	a.clearRememberCookie(w)
	writeJSON(w, 200, map[string]bool{"ok": true})
}
