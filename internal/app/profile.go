// 作者：Lethe；创建日期：2026-12-19。
package app

import (
	"crypto/subtle"
	"fmt"
	"net/http"
	"strings"
	"time"

	"golang.org/x/crypto/bcrypt"
)

// profileUser 重新读取含密码摘要的账户，鉴权返回的公开账户不含该字段。
func (a *App) profileUser(id string) (User, bool) {
	a.store.mu.RLock()
	defer a.store.mu.RUnlock()
	for _, u := range a.store.state.Users {
		if u.ID == id && !u.Disabled {
			return u, true
		}
	}
	return User{}, false
}

func (a *App) profileHTTP(w http.ResponseWriter, r *http.Request) {
	u, ok := a.require(w, r, "")
	if !ok {
		return
	}
	if r.Method == "POST" {
		var in struct {
			Name string `json:"name"`
		}
		if !decode(w, r, &in) {
			return
		}
		in.Name = strings.TrimSpace(in.Name)
		if !validPersonName(in.Name) {
			fail(w, 400, "姓名最多 40 个字符，不能包含控制字符")
			return
		}
		a.accountMu.Lock()
		a.store.mu.Lock()
		found := false
		for i, v := range a.store.state.Users {
			if v.ID == u.ID && !v.Disabled {
				old := v
				a.store.state.Users[i].Name = in.Name
				if a.store.saveLocked() != nil {
					a.store.state.Users[i] = old
					a.store.mu.Unlock()
					a.accountMu.Unlock()
					fail(w, 500, "个人资料保存失败")
					return
				}
				found = true
				break
			}
		}
		a.store.mu.Unlock()
		a.accountMu.Unlock()
		if !found {
			fail(w, 401, "账号不存在")
			return
		}
	}
	u, ok = a.profileUser(u.ID)
	if !ok {
		fail(w, 401, "账号不存在")
		return
	}
	bindings, e := a.oauthBindingViews(u)
	if e != nil {
		fail(w, 500, e.Error())
		return
	}
	_, smtpOK := a.resolveSMTPConfig()
	writeJSON(w, 200, map[string]any{"id": u.ID, "username": u.Username, "name": u.Name, "email": u.Email, "avatar": u.Avatar, "role": u.Role, "hasPassword": u.PasswordHash != "", "smtpConfigured": smtpOK, "cloudMode": isCloudMode(), "oauthBindings": bindings})
}
func (a *App) profilePasswordHTTP(w http.ResponseWriter, r *http.Request) {
	u, ok := a.require(w, r, "")
	if !ok {
		return
	}
	var in struct {
		CurrentPassword string `json:"currentPassword"`
		NewPassword     string `json:"newPassword"`
	}
	if !decode(w, r, &in) {
		return
	}
	if len(in.NewPassword) < 12 || len(in.NewPassword) > 72 {
		fail(w, 400, "新密码长度必须为 12 至 72 字节")
		return
	}
	a.accountMu.Lock()
	defer a.accountMu.Unlock()
	u, ok = a.profileUser(u.ID)
	if !ok {
		fail(w, 401, "账号不存在")
		return
	}
	if u.PasswordHash != "" && bcrypt.CompareHashAndPassword([]byte(u.PasswordHash), []byte(in.CurrentPassword)) != nil {
		fail(w, 400, "当前密码不正确")
		return
	}
	hash, err := bcrypt.GenerateFromPassword([]byte(in.NewPassword), bcrypt.DefaultCost)
	if err != nil {
		fail(w, 400, "新密码无效")
		return
	}
	a.store.mu.Lock()
	defer a.store.mu.Unlock()
	index := -1
	for i, v := range a.store.state.Users {
		if v.ID == u.ID && v.PasswordHash == u.PasswordHash && !v.Disabled {
			index = i
			break
		}
	}
	if index < 0 {
		fail(w, 409, "账号资料已变化，请重新登录")
		return
	}
	a.store.state.Users[index].PasswordHash = string(hash)
	if a.store.saveLocked() != nil {
		a.store.state.Users[index] = u
		fail(w, 500, "密码保存失败")
		return
	}
	current := ""
	if c, e := r.Cookie("autoship_session"); e == nil {
		current = sessionKey(c.Value)
	}
	a.mu.Lock()
	for key, s := range a.sessions {
		if s.User.ID != u.ID {
			continue
		}
		if key == current && s.Kind == "" {
			s.PasswordMark = passwordMark(string(hash))
			a.sessions[key] = s
		} else {
			delete(a.sessions, key)
		}
	}
	a.persistSessionsLocked("个人修改密码")
	a.mu.Unlock()
	writeJSON(w, 200, map[string]bool{"ok": true})
}

func profileCodePurpose(userID, purpose string) string { return "profile:" + userID + ":" + purpose }
func (a *App) profileSendCodeHTTP(w http.ResponseWriter, r *http.Request) {
	u, ok := a.require(w, r, "")
	if !ok {
		return
	}
	var in struct {
		Email   string `json:"email"`
		Purpose string `json:"purpose"`
	}
	if !decode(w, r, &in) {
		return
	}
	if in.Purpose != "bind_email" && in.Purpose != "change_email_old" && in.Purpose != "change_email_new" {
		fail(w, 400, "验证码用途无效")
		return
	}
	u, ok = a.profileUser(u.ID)
	if !ok {
		fail(w, 401, "账号不存在")
		return
	}
	if in.Purpose == "change_email_old" {
		if u.Email == "" {
			fail(w, 400, "当前账号尚未绑定邮箱")
			return
		}
		if in.Email != "" && !strings.EqualFold(strings.TrimSpace(in.Email), u.Email) {
			fail(w, 400, "原邮箱与当前绑定邮箱不一致")
			return
		}
		in.Email = u.Email
	}
	email, ok := normalizeEmail(in.Email)
	if !ok {
		fail(w, 400, "请输入有效的邮箱地址")
		return
	}
	if in.Purpose == "bind_email" && u.Email != "" {
		fail(w, 400, "当前账号已有邮箱，请使用换绑功能")
		return
	}
	if in.Purpose == "change_email_new" && u.Email == "" {
		fail(w, 400, "当前账号尚未绑定邮箱，请先绑定")
		return
	}
	if in.Purpose != "change_email_old" {
		if strings.EqualFold(email, u.Email) {
			fail(w, 400, "新邮箱不能与原邮箱相同")
			return
		}
		a.store.mu.RLock()
		exists := false
		for _, v := range a.store.state.Users {
			if strings.EqualFold(v.Email, email) {
				exists = true
				break
			}
		}
		a.store.mu.RUnlock()
		if exists {
			fail(w, 409, "该邮箱已被其他账号绑定")
			return
		}
	}
	smtpCfg, configured := a.resolveSMTPConfig()
	if !configured {
		fail(w, 503, "邮件发信服务尚未配置，请联系管理员完成 SMTP 配置")
		return
	}
	code, e := generateSixDigitCode()
	if e != nil {
		fail(w, 500, "生成验证码失败")
		return
	}
	now := a.sessionNow()
	purpose := profileCodePurpose(u.ID, in.Purpose)
	key := purpose + ":" + email
	ip := "profile:" + a.clientIP(r)
	runtime := a.oauthState()
	runtime.mu.Lock()
	if sent, exists := runtime.Sent[key]; exists && now.Sub(sent) < time.Minute {
		runtime.mu.Unlock()
		fail(w, 429, "验证码发送过于频繁，请 60 秒后再试")
		return
	}
	a.commercial.mu.Lock()
	recent := []time.Time{}
	for _, sent := range a.commercial.ipWindow[ip] {
		if now.Sub(sent) < time.Hour {
			recent = append(recent, sent)
		}
	}
	if len(recent) >= 20 {
		a.commercial.mu.Unlock()
		runtime.mu.Unlock()
		fail(w, 429, "验证码发送过于频繁，请 1 小时后再试")
		return
	}
	// 清理过期冷却与验证码，避免公开服务长期运行时无限增长。
	for k, sent := range runtime.Sent {
		if now.Sub(sent) >= time.Hour {
			delete(runtime.Sent, k)
		}
	}
	for k, entry := range a.commercial.codes {
		if !now.Before(entry.ExpiresAt) {
			delete(a.commercial.codes, k)
		}
	}
	entry := &emailVerifyEntry{Code: code, Purpose: purpose, ExpiresAt: now.Add(10 * time.Minute), SentAt: now}
	a.commercial.codes[key] = entry
	a.commercial.ipWindow[ip] = append(recent, now)
	runtime.Sent[key] = now
	a.commercial.mu.Unlock()
	runtime.mu.Unlock()
	body := fmt.Sprintf("您好：\n\n您正在绑定或换绑云舵账号邮箱，本次验证码为：%s\n\n验证码 10 分钟内有效，请勿向他人泄露。如非本人操作，请忽略。", code)
	if a.emailSender(smtpCfg, email, "云舵 OpsDeck 邮箱验证", body) != nil {
		runtime.mu.Lock()
		a.commercial.mu.Lock()
		if a.commercial.codes[key] == entry {
			delete(a.commercial.codes, key)
			delete(runtime.Sent, key)
		}
		a.commercial.mu.Unlock()
		runtime.mu.Unlock()
		fail(w, 502, "验证码邮件发送失败，请联系管理员检查 SMTP 配置")
		return
	}
	writeJSON(w, 200, map[string]any{"ok": true, "cooldownSeconds": 60, "expiresInSeconds": 600})
}

// profileCheckCodeLocked 先校验后统一消费，使换绑的两个验证码与账户更新处于同一临界区。
func (a *App) profileCheckCodeLocked(userID, purpose, email, code string) string {
	key := profileCodePurpose(userID, purpose) + ":" + strings.ToLower(strings.TrimSpace(email))
	entry := a.commercial.codes[key]
	if entry == nil || !a.sessionNow().Before(entry.ExpiresAt) {
		delete(a.commercial.codes, key)
		return "验证码无效或已过期，请重新获取"
	}
	if entry.Attempts >= 5 {
		return "验证码错误次数过多，请重新获取"
	}
	if code == "" || subtle.ConstantTimeCompare([]byte(strings.TrimSpace(code)), []byte(entry.Code)) != 1 {
		entry.Attempts++
		if entry.Attempts >= 5 {
			return "验证码错误次数过多，请重新获取"
		}
		return "邮箱验证码不正确"
	}
	return ""
}
func (a *App) profileEmailHTTP(w http.ResponseWriter, r *http.Request) {
	u, ok := a.require(w, r, "")
	if !ok {
		return
	}
	var in struct {
		Email           string `json:"email"`
		NewEmail        string `json:"newEmail"`
		Code            string `json:"code"`
		NewCode         string `json:"newCode"`
		OldCode         string `json:"oldCode"`
		CurrentPassword string `json:"currentPassword"`
	}
	if !decode(w, r, &in) {
		return
	}
	if in.Email == "" {
		in.Email = in.NewEmail
	}
	if in.Code == "" {
		in.Code = in.NewCode
	}
	email, ok := normalizeEmail(in.Email)
	if !ok {
		fail(w, 400, "请输入有效的新邮箱地址")
		return
	}
	a.accountMu.Lock()
	defer a.accountMu.Unlock()
	u, ok = a.profileUser(u.ID)
	if !ok {
		fail(w, 401, "账号不存在")
		return
	}
	change := strings.HasSuffix(r.URL.Path, "/change")
	if change && u.Email == "" {
		fail(w, 400, "当前账号尚未绑定邮箱")
		return
	}
	if !change && u.Email != "" {
		fail(w, 400, "当前账号已有邮箱，请使用换绑功能")
		return
	}
	if strings.EqualFold(u.Email, email) {
		fail(w, 400, "新邮箱不能与原邮箱相同")
		return
	}
	passwordOK := change && in.CurrentPassword != "" && u.PasswordHash != "" && bcrypt.CompareHashAndPassword([]byte(u.PasswordHash), []byte(in.CurrentPassword)) == nil
	a.store.mu.Lock()
	defer a.store.mu.Unlock()
	index := -1
	for i, v := range a.store.state.Users {
		if v.ID == u.ID {
			if v.PasswordHash != u.PasswordHash || v.Email != u.Email || v.Disabled {
				fail(w, 409, "账号资料已变化，请重试")
				return
			}
			index = i
		}
		if v.ID != u.ID && strings.EqualFold(v.Email, email) {
			fail(w, 409, "该邮箱已被其他账号绑定")
			return
		}
	}
	if index < 0 {
		fail(w, 401, "账号不存在")
		return
	}
	a.commercial.mu.Lock()
	defer a.commercial.mu.Unlock()
	purpose := "bind_email"
	if change {
		purpose = "change_email_new"
		if !passwordOK {
			if message := a.profileCheckCodeLocked(u.ID, "change_email_old", u.Email, in.OldCode); message != "" {
				fail(w, 400, "身份核验失败："+message)
				return
			}
		}
	}
	if message := a.profileCheckCodeLocked(u.ID, purpose, email, in.Code); message != "" {
		fail(w, 400, message)
		return
	}
	previous, hadSub := a.store.state.Subscriptions[u.ID]
	sub := previous
	if !hadSub {
		sub = defaultSubscriptionFor(u, a.sessionNow())
	}
	sub.Email = email
	sub.UpdatedAt = a.sessionNow()
	if a.store.state.Subscriptions == nil {
		a.store.state.Subscriptions = map[string]UserSubscription{}
	}
	a.store.state.Users[index].Email = email
	a.store.state.Subscriptions[u.ID] = sub
	if a.store.saveLocked() != nil {
		a.store.state.Users[index] = u
		if hadSub {
			a.store.state.Subscriptions[u.ID] = previous
		} else {
			delete(a.store.state.Subscriptions, u.ID)
		}
		fail(w, 500, "邮箱保存失败")
		return
	}
	delete(a.commercial.codes, profileCodePurpose(u.ID, purpose)+":"+email)
	if change {
		delete(a.commercial.codes, profileCodePurpose(u.ID, "change_email_old")+":"+strings.ToLower(strings.TrimSpace(u.Email)))
	}
	writeJSON(w, 200, map[string]any{"ok": true, "email": email})
}
