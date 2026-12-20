// 作者：Lethe；创建日期：2026-10-28。
package app

import (
	"strings"
	"unicode"
	"unicode/utf8"
)

func validPersonName(name string) bool {
	return utf8.ValidString(name) && utf8.RuneCountInString(name) <= 40 && strings.IndexFunc(name, unicode.IsControl) < 0
}

func userDisplay(user User) string {
	if strings.TrimSpace(user.Name) != "" {
		return user.Name
	}
	return user.Username
}

// actorDisplayLocked 按固定账号编号显示现有姓名；账号删除后保留任务中的历史显示快照。
func (a *App) actorDisplayLocked(actorID, fallback string) string {
	for _, user := range a.store.state.Users {
		if user.ID == actorID {
			return userDisplay(user)
		}
	}
	return fallback
}

func (a *App) actorDisplay(actorID, fallback string) string {
	a.store.mu.Lock()
	defer a.store.mu.Unlock()
	return a.actorDisplayLocked(actorID, fallback)
}
