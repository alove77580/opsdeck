// 作者：Lethe；创建日期：2026-11-04。
package app

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"log"
	"os"
	"path/filepath"
	"time"
)

const sessionTTL = 12 * time.Hour
const rememberedTTL = 30 * 24 * time.Hour

// storedSession 是持久化的登录会话，只保存令牌摘要，文件泄露也无法直接冒用登录。
type storedSession struct {
	Key          string            `json:"key"`            // 会话令牌的 SHA-256 摘要
	UserID       string            `json:"userId"`         // 登录账号的固定编号
	PasswordMark string            `json:"passwordMark"`   // 签发时密码哈希的摘要，密码重置后会话自动失效
	Expires      time.Time         `json:"expires"`        // 会话过期时间，与 Cookie 有效期一致
	Kind         string            `json:"kind,omitempty"` // remember 为设备登录凭证，其余为空的正式会话
	Device       sessionDeviceMeta `json:"device,omitempty"`
}

// sessionKey 把浏览器持有的原始令牌转换为内存与文件中使用的索引。
func sessionKey(token string) string {
	sum := sha256.Sum256([]byte(token))
	return hex.EncodeToString(sum[:])
}

// passwordMark 用于判断会话签发后密码是否被重置，不保存可用于离线破解的原始哈希。
func passwordMark(hash string) string {
	if hash == "" {
		return ""
	}
	sum := sha256.Sum256([]byte("autoship-session\x00" + hash))
	return hex.EncodeToString(sum[:16])
}

func (a *App) sessionsPath() string {
	return filepath.Join(a.store.dir, "sessions.json")
}

// loadSessions 在启动时恢复未过期会话；文件损坏只记录原因并要求重新登录，不阻止工具启动。
func (a *App) loadSessions() {
	raw, err := os.ReadFile(a.sessionsPath())
	if os.IsNotExist(err) {
		return
	}
	var items []storedSession
	if err == nil {
		err = json.Unmarshal(raw, &items)
	}
	if err != nil {
		log.Printf("登录会话文件无法读取，已忽略并需要重新登录：%v", err)
		return
	}
	now := a.sessionNow()
	for _, item := range items {
		if len(item.Key) != 64 || item.UserID == "" || item.PasswordMark == "" || !now.Before(item.Expires) {
			continue
		}
		if item.Kind != "" && item.Kind != "remember" {
			continue
		}
		a.sessions[item.Key] = session{User: User{ID: item.UserID}, Expires: item.Expires, PasswordMark: item.PasswordMark, Kind: item.Kind, Device: item.Device}
	}
}

// saveSessionsLocked 调用方需持有 a.mu。仅持久化带密码摘要的正式登录会话。
func (a *App) saveSessionsLocked() error {
	items := []storedSession{}
	now := a.sessionNow()
	for key, s := range a.sessions {
		if s.PasswordMark == "" || s.User.ID == "" || !now.Before(s.Expires) {
			continue
		}
		items = append(items, storedSession{Key: key, UserID: s.User.ID, PasswordMark: s.PasswordMark, Expires: s.Expires, Kind: s.Kind, Device: s.Device})
	}
	data, err := json.Marshal(items)
	if err != nil {
		return err
	}
	return writeFileAtomic(a.store.dir, "sessions-*.tmp", a.sessionsPath(), data)
}

// persistSessionsLocked 会话已在内存中生效，写盘失败只影响重启后的保持，因此记录日志后继续。
func (a *App) persistSessionsLocked(action string) {
	if err := a.saveSessionsLocked(); err != nil {
		log.Printf("%s后保存登录会话失败：%v", action, err)
	}
}

// writeFileAtomic 先写同目录临时文件并落盘，再替换目标文件，避免中断时留下半个文件。
func writeFileAtomic(dir, pattern, target string, data []byte) error {
	f, err := os.CreateTemp(dir, pattern)
	if err != nil {
		return err
	}
	name := f.Name()
	defer os.Remove(name)
	if err = f.Chmod(0600); err == nil {
		_, err = f.Write(data)
	}
	if err == nil {
		err = f.Sync()
	}
	closeErr := f.Close()
	if err != nil {
		return err
	}
	if closeErr != nil {
		return closeErr
	}
	return os.Rename(name, target)
}
