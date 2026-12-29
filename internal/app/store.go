// 作者：Lethe；创建日期：2026-10-12。
package app

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"sync"
	"time"

	"golang.org/x/crypto/bcrypt"
)

type Store struct {
	workspaceReady bool // 启动归属迁移完成后才允许为新增派生资源补齐工作区
	mu             sync.RWMutex
	state          State
	dir            string
	aead           cipher.AEAD
	eventMarks     map[string]eventMark // 各任务日志文件已落盘的内容，用于只追加新增日志
	unloadedEvents map[string]bool      // 已落盘但未驻留内存的完成任务日志
	eventAccess    map[string]uint64    // 完成任务日志缓存的最近访问顺序
	eventClock     uint64               // 日志缓存访问序号
}

func newID() string {
	var b [16]byte
	if _, err := rand.Read(b[:]); err != nil {
		panic(err)
	}
	return hex.EncodeToString(b[:])
}

func OpenStore(dir string) (*Store, error) {
	if err := os.MkdirAll(filepath.Join(dir, "uploads"), 0700); err != nil {
		return nil, err
	}
	keyPath := filepath.Join(dir, "master.key")
	key, err := os.ReadFile(keyPath)
	if os.IsNotExist(err) {
		// 已有配置却丢失密钥时拒绝生成新密钥，避免把凭据永久变成不可解密状态。
		if _, e := os.Stat(filepath.Join(dir, "state.json")); e == nil {
			return nil, errors.New("持久化密钥丢失，请恢复 master.key")
		}
		key = make([]byte, 32)
		if _, err = rand.Read(key); err != nil {
			return nil, err
		}
		err = os.WriteFile(keyPath, key, 0600)
	}
	if err != nil {
		return nil, err
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	aead, err := cipher.NewGCM(block)
	if err != nil {
		return nil, err
	}
	s := &Store{dir: dir, aead: aead}
	raw, err := os.ReadFile(filepath.Join(dir, "state.json"))
	if err == nil {
		if err = json.Unmarshal(raw, &s.state); err != nil {
			return nil, err
		}
		if err = s.migrateWorkspacePricing(raw); err != nil {
			return nil, err
		}
	} else if !os.IsNotExist(err) {
		return nil, err
	}
	// 必须先载入独立存放的任务日志，之后任何保存才不会把未载入的日志当作空内容覆盖。
	if err = s.loadTaskEventsLocked(); err != nil {
		return nil, err
	}
	// 删除事务中断时，依据状态记录恢复文件或完成已提交的文件清理。
	if err = s.recoverArtifactDeletes(); err != nil {
		return nil, err
	}
	// 中断任务不能自动重放；远端可能已切换完成，必须通过只读核对后再处理。
	for i := range s.state.Tasks {
		// 旧记录只有用户名，升级时绑定仍然存在的账号，后续改名不再影响通知归属。
		if s.state.Tasks[i].ActorID == "" {
			for _, user := range s.state.Users {
				if user.Username == s.state.Tasks[i].Actor {
					s.state.Tasks[i].ActorID = user.ID
					break
				}
			}
		}
		// 数据库步骤或恢复在重启时中断，结果未知，必须人工核对后再决定是否恢复。
		if d := s.state.Tasks[i].Database; d != nil && (d.Status == "backing_up" || d.Status == "running" || d.RestoreStatus == "running" || d.Dropping) {
			next := *d
			message := "工具重启时数据库变更尚未结束"
			if d.Dropping {
				message = "工具重启时备份表删除尚未结束"
			} else if d.RestoreStatus == "running" {
				message = "工具重启时数据库恢复尚未结束"
			}
			next.markUnknown(message)
			s.state.Tasks[i].Database = &next
			s.state.Tasks[i].Events = append(s.state.Tasks[i].Events, Event{At: time.Now(), Message: "数据库：" + next.Error})
		}
		if s.state.Tasks[i].Status == "running" || s.state.Tasks[i].Status == "queued" {
			if s.state.Tasks[i].Kind == "database" {
				s.state.Tasks[i].Status = "interrupted"
				if d := s.state.Tasks[i].Database; d != nil && d.Status == "pending" {
					next := *d
					next.Status, next.Error = "partial", "工具重启时数据库任务已启动，执行结果待人工核对"
					s.state.Tasks[i].Database = &next
				}
				s.state.Tasks[i].Events = append(s.state.Tasks[i].Events, Event{At: time.Now(), Message: "工具重启时数据库任务正在执行，结果待人工核对；不会自动重放 SQL。"})
				continue
			}
			if s.state.Tasks[i].Status == "queued" && isReleaseTask(s.state.Tasks[i]) {
				s.state.Tasks[i].Status = "failed"
				now := time.Now()
				s.state.Tasks[i].Finished = &now
				s.state.Tasks[i].Events = append(s.state.Tasks[i].Events, Event{At: now, Message: "工具重启时任务尚在发布队列中，未执行远端发布；请重新确认后提交，不自动重放。"})
				continue
			}
			if s.state.Tasks[i].Kind == "script" || s.state.Tasks[i].Kind == "compose" || s.state.Tasks[i].Kind == "container" || s.state.Tasks[i].Kind == "cleanup" || s.state.Tasks[i].Kind == "env_install" {
				s.state.Tasks[i].Status = "interrupted"
				now := time.Now()
				s.state.Tasks[i].Finished = &now
				s.state.Tasks[i].Events = append(s.state.Tasks[i].Events, Event{At: now, Message: "工具重启导致连接中断；远端脚本或构建可能仍在执行，请人工核对，未自动重放。"})
				continue
			}
			if s.state.Tasks[i].BackupPath == "" {
				s.state.Tasks[i].Status = "failed"
				now := time.Now()
				s.state.Tasks[i].Finished = &now
				s.state.Tasks[i].Events = append(s.state.Tasks[i].Events, Event{At: now, Message: "工具重启时尚未进入远端发布阶段，任务已结束，未重复执行。"})
				continue
			}
			s.state.Tasks[i].Status = "interrupted"
			s.state.Tasks[i].Events = append(s.state.Tasks[i].Events, Event{At: time.Now(), Message: "工具重启导致任务中断，请核对远端状态后恢复；未自动重复发布。"})
		}
	}
	if len(s.state.Users) == 0 {
		if os.Getenv("AUTOSHIP_LOCAL_TOKEN") != "" {
			// 本机 Sidecar 模式：自动初始化内置本机管理员，使用不可猜随机密码哈希，免去首次手动设密。
			rawPass := make([]byte, 32)
			if _, e := rand.Read(rawPass); e != nil {
				return nil, e
			}
			hash, e := bcrypt.GenerateFromPassword([]byte(hex.EncodeToString(rawPass)), bcrypt.DefaultCost)
			if e != nil {
				return nil, e
			}
			s.state.Users = []User{{ID: newID(), Username: "local-admin", Name: "本机管理员", Role: "admin", PasswordHash: string(hash)}}
		} else {
			password := os.Getenv("AUTOSHIP_ADMIN_PASSWORD")
			if file := os.Getenv("AUTOSHIP_ADMIN_PASSWORD_FILE"); file != "" {
				raw, e := os.ReadFile(file)
				if e != nil {
					return nil, errors.New("无法读取管理员初始化密码文件")
				}
				password = strings.TrimRight(string(raw), "\r\n")
			}
			if len(password) < 12 {
				return nil, errors.New("首次启动需设置不少于 12 位的 AUTOSHIP_ADMIN_PASSWORD")
			}
			name := os.Getenv("AUTOSHIP_ADMIN_USER")
			if name == "" {
				name = "admin"
			}
			hash, e := bcrypt.GenerateFromPassword([]byte(password), bcrypt.DefaultCost)
			if e != nil {
				return nil, e
			}
			s.state.Users = []User{{ID: newID(), Username: name, Role: "admin", PasswordHash: string(hash)}}
		}
	}
	s.migrateAIConfigsLocked()
	s.migrateJarDirsLocked()
	if err = s.saveLocked(); err != nil {
		return nil, err
	}
	// 初始化成功后移除一次性密码文件，持久存储只保留密码哈希。
	if file := os.Getenv("AUTOSHIP_ADMIN_PASSWORD_FILE"); file != "" {
		if err = os.Remove(file); err != nil && !os.IsNotExist(err) {
			return nil, errors.New("初始化密码文件清理失败")
		}
	}
	return s, nil
}

// saveLocked 先落盘任务日志，再写入不含日志的 state.json；日志频繁追加时不必重写整份状态。
func (s *Store) saveLocked() error {
	if s.workspaceReady {
		s.resourceWorkspaceDefaultsLocked("ws_default")
	}
	if err := s.syncTaskEventsLocked(); err != nil {
		return err
	}
	data, err := json.MarshalIndent(s.stateForDisk(), "", "  ")
	if err != nil {
		return err
	}
	if err := writeFileAtomic(s.dir, "state-*.tmp", filepath.Join(s.dir, "state.json"), data); err != nil {
		return err
	}
	s.compactTaskEventsLocked()
	return nil
}

func (s *Store) saveDiscovery(server Server, d Discovery) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	// 发现期间可能修改连接配置，旧连接返回的结果不能覆盖新配置。
	valid := false
	for _, current := range s.state.Servers {
		if reflect.DeepEqual(current, server) {
			valid = true
			break
		}
	}
	if !valid {
		return errors.New("服务器配置已改变")
	}
	if s.state.Discoveries == nil {
		s.state.Discoveries = map[string]Discovery{}
	}
	previous, existed := s.state.Discoveries[server.ID]
	if existed && previous.At.After(d.At) {
		return nil
	}
	s.state.Discoveries[server.ID] = d
	if err := s.saveLocked(); err != nil {
		if existed {
			s.state.Discoveries[server.ID] = previous
		} else {
			delete(s.state.Discoveries, server.ID)
		}
		return err
	}
	return nil
}
func (s *Store) encrypt(c Credentials) (string, error) {
	raw, err := json.Marshal(c)
	if err != nil {
		return "", err
	}
	nonce := make([]byte, s.aead.NonceSize())
	if _, err = rand.Read(nonce); err != nil {
		return "", err
	}
	return base64.StdEncoding.EncodeToString(s.aead.Seal(nonce, nonce, raw, []byte("autoship-credentials-v1"))), nil
}
func (s *Store) decrypt(v string) (Credentials, error) {
	var c Credentials
	raw, err := base64.StdEncoding.DecodeString(v)
	if err != nil || len(raw) < s.aead.NonceSize() {
		return c, errors.New("凭据数据无效")
	}
	n := s.aead.NonceSize()
	data, err := s.aead.Open(nil, raw[:n], raw[n:], []byte("autoship-credentials-v1"))
	if err != nil {
		return c, errors.New("凭据解密失败")
	}
	err = json.Unmarshal(data, &c)
	return c, err
}

// encryptString 使用主密钥 AES-GCM 加密敏感字符串（例如 SMTP 密码），AAD 绑定用途防止跨字段替换。
func (s *Store) encryptString(purpose, plain string) (string, error) {
	nonce := make([]byte, s.aead.NonceSize())
	if _, err := rand.Read(nonce); err != nil {
		return "", err
	}
	return base64.StdEncoding.EncodeToString(s.aead.Seal(nonce, nonce, []byte(plain), []byte(purpose))), nil
}

// decryptString 解密 encryptString 生成的密文。
func (s *Store) decryptString(purpose, cipherText string) (string, error) {
	raw, err := base64.StdEncoding.DecodeString(cipherText)
	if err != nil || len(raw) < s.aead.NonceSize() {
		return "", errors.New("加密配置数据无效")
	}
	n := s.aead.NonceSize()
	plain, err := s.aead.Open(nil, raw[:n], raw[n:], []byte(purpose))
	if err != nil {
		return "", errors.New("加密配置解密失败")
	}
	return string(plain), nil
}
func (s *Store) server(id string) (Server, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	for _, x := range s.state.Servers {
		if x.ID == id {
			return x, nil
		}
	}
	return Server{}, errors.New("服务器不存在")
}

// migrateJarDirsLocked 一次性为历史未填写 JAR 目录的服务器显式补全 /ldmc，保证老服务器行为不变。
func (s *Store) migrateJarDirsLocked() {
	if s.state.JarDirsDefaultMigrated {
		return
	}
	for i := range s.state.Servers {
		if len(s.state.Servers[i].JarDirs) == 0 && s.state.Servers[i].JarDir == "" {
			s.state.Servers[i].JarDirs = []string{"/ldmc"}
			s.state.Servers[i].JarDir = "/ldmc"
		}
	}
	s.state.JarDirsDefaultMigrated = true
}

func publicServer(s Server) Server {
	s.HasCredentials = s.Secret != ""
	s.Secret = ""
	s.JarDirs = s.jarDirectories()
	if len(s.JarDirs) > 0 {
		s.JarDir = s.JarDirs[0]
	} else {
		s.JarDir = ""
	}
	return s
}
