// 作者：Lethe；创建日期：2026-11-09。
package app

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
	"fmt"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	_ "modernc.org/sqlite"
)

// collabDB 是角色授权、项目进度、审批与通知的唯一事实来源（collaboration.db）。
// 旧用户、服务器、凭据和会话仍保存在 state.json，二者不能在一次事务中原子提交。
type collabDB struct {
	db      *sql.DB    // SQLite 连接池，开启外键与锁等待
	writeMu sync.Mutex // 单实例内串行化写事务，避免并发写入互相等待超时
	path    string     // 数据库文件绝对路径，位于持久数据目录
}

// queryer 同时适配事务与连接池的只读查询。
type queryer interface {
	ExecContext(ctx context.Context, query string, args ...any) (sql.Result, error)
	QueryContext(ctx context.Context, query string, args ...any) (*sql.Rows, error)
	QueryRowContext(ctx context.Context, query string, args ...any) *sql.Row
}

// ms 把时间转换为 UTC 毫秒时间戳；数据库统一保存绝对时间。
func ms(t time.Time) int64 { return t.UTC().UnixMilli() }

// fromMS 把数据库毫秒时间戳转换回 UTC 时间。
func fromMS(v int64) time.Time { return time.UnixMilli(v).UTC() }

// collabMigration 描述一次带版本号的结构迁移。
type collabMigration struct {
	Version int    // 迁移版本号，从 1 递增
	SQL     string // 迁移脚本，在单个事务中执行
}

// openCollabDB 打开或创建 collaboration.db 并执行迁移；任何失败都拒绝启动，不能降级成全部放行。
func openCollabDB(dir string) (*collabDB, error) {
	path, err := filepath.Abs(filepath.Join(dir, "collaboration.db"))
	if err != nil {
		return nil, err
	}
	existed := false
	if info, statErr := os.Stat(path); statErr == nil && info.Size() > 0 {
		existed = true
	}
	// DSN 为编译期常量拼接的受控路径，仅设置外键、锁等待与 WAL 日志模式。
	dsn := "file:" + filepath.ToSlash(path) + "?_pragma=foreign_keys(1)&_pragma=busy_timeout(10000)&_pragma=journal_mode(WAL)&_pragma=synchronous(FULL)"
	db, err := sql.Open("sqlite", dsn)
	if err != nil {
		return nil, fmt.Errorf("打开协作数据库失败：%w", err)
	}
	db.SetMaxOpenConns(4)
	c := &collabDB{db: db, path: path}
	if err = c.migrate(existed); err != nil {
		_ = db.Close()
		return nil, err
	}
	return c, nil
}

// migrate 按版本顺序执行迁移；已有数据库在迁移前先做一致性备份，备份失败则停止。
func (c *collabDB) migrate(existed bool) error {
	ctx := context.Background()
	if _, err := c.db.ExecContext(ctx, `CREATE TABLE IF NOT EXISTS schema_migrations(
		version INTEGER PRIMARY KEY, -- 迁移版本号
		applied_at INTEGER NOT NULL, -- 执行时间，UTC 毫秒时间戳
		checksum TEXT NOT NULL -- 迁移脚本内容的 SHA-256 校验值
	)`); err != nil {
		return fmt.Errorf("初始化迁移表失败：%w", err)
	}
	applied := map[int]string{}
	rows, err := c.db.QueryContext(ctx, `SELECT version, checksum FROM schema_migrations`)
	if err != nil {
		return fmt.Errorf("读取迁移版本失败：%w", err)
	}
	for rows.Next() {
		var v int
		var sum string
		if err = rows.Scan(&v, &sum); err != nil {
			rows.Close()
			return err
		}
		applied[v] = sum
	}
	rows.Close()
	migrations := collabMigrations()
	sort.Slice(migrations, func(i, j int) bool { return migrations[i].Version < migrations[j].Version })
	pending := []collabMigration{}
	for _, m := range migrations {
		sum := sha256.Sum256([]byte(m.SQL))
		checksum := hex.EncodeToString(sum[:])
		if old, ok := applied[m.Version]; ok {
			// 已执行的迁移内容被改动属于严重不一致，拒绝启动而不是静默继续。
			if old != checksum {
				return fmt.Errorf("协作数据库迁移 %d 校验值不一致，请核对程序版本与数据库备份", m.Version)
			}
			continue
		}
		pending = append(pending, m)
	}
	if len(pending) == 0 {
		return nil
	}
	if existed {
		backup := fmt.Sprintf("%s.before-v%d-%s.bak", c.path, pending[0].Version, time.Now().UTC().Format("20060102T150405Z"))
		// VACUUM INTO 生成一致性副本，包含 WAL 中已提交的内容。
		if _, err = c.db.ExecContext(ctx, `VACUUM INTO ?`, backup); err != nil {
			return fmt.Errorf("迁移前备份协作数据库失败，已停止迁移：%w", err)
		}
	}
	for _, m := range pending {
		sum := sha256.Sum256([]byte(m.SQL))
		tx, err := c.db.BeginTx(ctx, nil)
		if err != nil {
			return err
		}
		if _, err = tx.ExecContext(ctx, m.SQL); err != nil {
			_ = tx.Rollback()
			return fmt.Errorf("执行协作数据库迁移 %d 失败：%w", m.Version, err)
		}
		if _, err = tx.ExecContext(ctx, `INSERT INTO schema_migrations(version, applied_at, checksum) VALUES(?,?,?)`, m.Version, ms(time.Now()), hex.EncodeToString(sum[:])); err != nil {
			_ = tx.Rollback()
			return err
		}
		if err = tx.Commit(); err != nil {
			return fmt.Errorf("提交协作数据库迁移 %d 失败：%w", m.Version, err)
		}
	}
	return nil
}

// write 串行执行写事务；回调返回错误时整体回滚。事务内禁止发起网络请求。
func (c *collabDB) write(ctx context.Context, fn func(tx *sql.Tx) error) error {
	c.writeMu.Lock()
	defer c.writeMu.Unlock()
	tx, err := c.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	if err = fn(tx); err != nil {
		_ = tx.Rollback()
		return err
	}
	return tx.Commit()
}

func (c *collabDB) close() error { return c.db.Close() }

// bumpAuthzEpoch 在角色、授权、成员或汇报关系变化后递增全局权限版本，前端据此刷新菜单。
func bumpAuthzEpoch(ctx context.Context, tx queryer) error {
	_, err := tx.ExecContext(ctx, `INSERT INTO collab_meta(key, value) VALUES('authz_epoch', '1')
		ON CONFLICT(key) DO UPDATE SET value = CAST(CAST(value AS INTEGER) + 1 AS TEXT)`)
	return err
}

func authzEpoch(ctx context.Context, q queryer) int64 {
	var v int64
	_ = q.QueryRowContext(ctx, `SELECT CAST(value AS INTEGER) FROM collab_meta WHERE key='authz_epoch'`).Scan(&v)
	return v
}

// placeholders 生成 IN 子句占位符。
func placeholders(n int) string {
	if n <= 0 {
		return "NULL"
	}
	return strings.TrimSuffix(strings.Repeat("?,", n), ",")
}

// errNotFound 统一表示目标不存在或无权访问，接口以 404 返回，防止枚举。
var errNotFound = errors.New("目标不存在或无权访问")

// nullString 把空字符串写成 NULL，便于可空外键与唯一约束。
func nullString(s string) any {
	if s == "" {
		return nil
	}
	return s
}

// nullInt64 把零值毫秒时间戳写成 NULL。
func nullTime(t *time.Time) any {
	if t == nil || t.IsZero() {
		return nil
	}
	return ms(*t)
}

func timePtr(v sql.NullInt64) *time.Time {
	if !v.Valid {
		return nil
	}
	t := fromMS(v.Int64)
	return &t
}

// httpError 构造携带 HTTP 状态码的业务错误。
func httpError(code int, msg string) error { return newStatusError(code, msg) }

// failErr 统一输出协作模块错误：业务错误按状态码返回，不存在返回 404，其余记录日志后返回通用 500，不泄露内部细节。
func failErr(w http.ResponseWriter, err error) {
	var se *statusError
	switch {
	case errors.As(err, &se):
		fail(w, se.code, se.msg)
	case errors.Is(err, errNotFound), errors.Is(err, sql.ErrNoRows):
		fail(w, 404, errNotFound.Error())
	default:
		log.Printf("协作模块操作失败：%v", err)
		fail(w, 500, "操作失败，请稍后重试")
	}
}
