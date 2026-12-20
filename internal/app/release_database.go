// 作者：Lethe；创建日期：2026-11-05。
package app

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"database/sql/driver"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"
	"unicode/utf8"
)

const (
	releaseScriptLimit      = 1 << 20          // 变更脚本与回滚脚本各自的大小上限
	releaseDatabaseTimeout  = 30 * time.Minute // 备份、执行或恢复的总时长上限
	releaseBackupTableLimit = 50               // 单次发布最多备份的表数量
	releaseSQLDir           = "release-sql"
)

// ReleaseDatabase 记录发布任务附带的数据库变更；脚本正文单独保存，任务中只保留摘要。
type ReleaseDatabase struct {
	ConnectionID     string                  `json:"connectionId"`               // 数据库连接编号
	ConnectionName   string                  `json:"connectionName"`             // 提交时的连接名称快照
	Driver           string                  `json:"driver"`                     // 数据库类型：mysql、postgresql、dm8
	Host             string                  `json:"host"`                       // 提交时的数据库地址，恢复前核对连接未指向其他实例
	Port             int                     `json:"port"`                       // 提交时的数据库端口
	Revision         string                  `json:"revision"`                   // 提交时的连接配置版本，执行前必须一致
	Database         string                  `json:"database,omitempty"`         // PostgreSQL 目标数据库，空值使用连接默认库
	Schema           string                  `json:"schema"`                     // 执行与备份所在的库（MySQL）或模式
	Production       bool                    `json:"production"`                 // 提交时连接是否标记为生产数据库
	Phase            string                  `json:"phase"`                      // 执行时机：before 应用切换前，after 发布验证通过后
	ScriptSHA256     string                  `json:"scriptSha256"`               // 变更脚本的 SHA-256，执行前核对文件未被替换
	Statements       int                     `json:"statements"`                 // 变更脚本拆分后的语句条数
	HasRollback      bool                    `json:"hasRollback"`                // 是否提供恢复时先执行的回滚脚本
	RollbackSHA256   string                  `json:"rollbackSha256,omitempty"`   // 回滚脚本的 SHA-256
	Tables           []sqlTableRef           `json:"tables"`                     // 执行前需要备份的表
	NoBackup         bool                    `json:"noBackup"`                   // 提交者明确选择本次不备份任何表
	Status           string                  `json:"status"`                     // 数据库步骤状态：pending、backing_up、running、succeeded、partial、failed、skipped
	Executed         int                     `json:"executed"`                   // 已执行成功的语句条数；PostgreSQL 事务回滚后为 0
	Backups          []ReleaseDatabaseBackup `json:"backups,omitempty"`          // 已创建的库内备份表
	BackupsDroppedAt *time.Time              `json:"backupsDroppedAt,omitempty"` // 备份表被管理员删除的时间
	PendingBackup    string                  `json:"pendingBackup,omitempty"`    // 已计划但尚未确认完成的备份表名
	NeedsReview      bool                    `json:"needsReview,omitempty"`      // 操作结果未知，人工核对前禁止重复操作
	Dropping         bool                    `json:"dropping,omitempty"`         // 正在删除备份表
	RestoreStatus    string                  `json:"restoreStatus,omitempty"`    // 数据库恢复状态：running、succeeded、failed
	RestoredAt       *time.Time              `json:"restoredAt,omitempty"`       // 最近一次恢复成功的时间
	Error            string                  `json:"error,omitempty"`            // 最近一次数据库步骤或恢复的失败原因
}

// ReleaseDatabaseBackup 是执行变更前在同一库内复制的备份表。
type ReleaseDatabaseBackup struct {
	Schema string `json:"schema"` // 原表所在库或模式，备份表与其相同
	Table  string `json:"table"`  // 原表名
	Backup string `json:"backup"` // 备份表名
	Rows   int64  `json:"rows"`   // 备份时复制的行数
}

type releaseDatabaseInput struct {
	ConnectionID string        `json:"connectionId"`
	Revision     string        `json:"revision"`
	Database     string        `json:"database"`
	Schema       string        `json:"schema"`
	Phase        string        `json:"phase"`
	SQL          string        `json:"sql"`
	RollbackSQL  string        `json:"rollbackSql"`
	Tables       []sqlTableRef `json:"tables"`
	NoBackup     bool          `json:"noBackup"`
	Confirmed    bool          `json:"confirmed"`
}

// statusError 携带返回给页面的状态码和中文说明。
type statusError struct {
	code int
	msg  string
}

func (e *statusError) Error() string { return e.msg }

func newStatusError(code int, msg string) error { return &statusError{code: code, msg: msg} }

func failError(w http.ResponseWriter, err error, fallback int) {
	var se *statusError
	if errors.As(err, &se) {
		fail(w, se.code, se.msg)
		return
	}
	fail(w, fallback, err.Error())
}

// sqlRunner 同时适配单连接与事务，保证会话设置（库、模式、外键开关）作用于同一连接。
type sqlRunner interface {
	ExecContext(ctx context.Context, query string, args ...any) (sql.Result, error)
	QueryContext(ctx context.Context, query string, args ...any) (*sql.Rows, error)
	QueryRowContext(ctx context.Context, query string, args ...any) *sql.Row
}

// releaseDatabaseAllowed 发布联动需要对该连接具备 database.release；未开启发布联动的连接还需要 database.write。
func (a *App) releaseDatabaseAllowed(u User, item DatabaseConnection) bool {
	if item.ReadOnly {
		return false
	}
	var z *authz
	var err error
	if isCloudMode() {
		r, _ := http.NewRequest("GET", "http://localhost/", nil)
		r.Header.Set("X-OpsDeck-Workspace", item.WorkspaceID)
		z, err = a.authzFor(r, u.ID)
	} else {
		z, err = a.loadAuthz(context.Background(), u.ID)
	}
	if err != nil || !z.canDatabase("database.release", item.ID) {
		return false
	}
	return item.ReleaseLinked || z.canDatabase("database.write", item.ID)
}

// lookupReleaseDatabase 按账号当前角色取可用于发布联动的连接，并返回解密后的密码。
func (a *App) lookupReleaseDatabase(u User, id, database string) (DatabaseConnection, string, error) {
	a.store.mu.RLock()
	var item DatabaseConnection
	for _, candidate := range a.store.state.Databases {
		if candidate.ID == id {
			item = candidate
			break
		}
	}
	a.store.mu.RUnlock()
	if item.ID == "" {
		return item, "", newStatusError(404, "数据库连接不存在")
	}
	if !a.releaseDatabaseAllowed(u, item) {
		return item, "", newStatusError(403, "当前账号不能在发布中使用此数据库连接：连接不能为只读，操作员仅可使用管理员开启“允许发布联动”的连接")
	}
	if database != "" && database != item.Database {
		if item.Driver != "postgresql" || len(database) > 256 || !utf8.ValidString(database) || strings.ContainsAny(database, "\x00\r\n") {
			return item, "", newStatusError(400, "目标数据库无效")
		}
		item.Database = database
	}
	secret, err := a.store.decrypt(item.Secret)
	if err != nil {
		return item, "", newStatusError(500, "数据库凭据解密失败")
	}
	return item, secret.Password, nil
}

type releaseDatabaseOption struct {
	ID         string `json:"id"`         // 连接编号
	Name       string `json:"name"`       // 显示名称
	Driver     string `json:"driver"`     // 数据库类型
	Database   string `json:"database"`   // 默认库或模式
	Username   string `json:"username"`   // 数据库用户名，用于推断达梦默认模式
	Production bool   `json:"production"` // 是否生产数据库
	Revision   string `json:"revision"`   // 连接配置版本
}

func (a *App) releaseDatabaseList(w http.ResponseWriter, r *http.Request) {
	u, ok := a.require(w, r, "")
	if !ok {
		return
	}
	z, err := a.authzFor(r, u.ID)
	if err != nil {
		fail(w, 500, "权限数据读取失败")
		return
	}
	a.store.mu.RLock()
	out := []releaseDatabaseOption{}
	for _, item := range a.store.state.Databases {
		if !item.ReadOnly && z.canDatabase("database.release", item.ID) && (item.ReleaseLinked || z.canDatabase("database.write", item.ID)) {
			out = append(out, releaseDatabaseOption{ID: item.ID, Name: item.Name, Driver: item.Driver, Database: item.Database, Username: item.Username, Production: item.Production, Revision: item.Revision})
		}
	}
	a.store.mu.RUnlock()
	writeJSON(w, 200, out)
}

func (a *App) releaseDatabaseCatalog(w http.ResponseWriter, r *http.Request) {
	a.releaseDatabaseNames(w, r, true)
}

func (a *App) releaseDatabaseSchemas(w http.ResponseWriter, r *http.Request) {
	a.releaseDatabaseNames(w, r, false)
}

// 发布者只读查询已授权连接的库和模式，不要求数据库工作台的查询或写入权限。
func (a *App) releaseDatabaseNames(w http.ResponseWriter, r *http.Request, catalog bool) {
	u, ok := a.require(w, r, "")
	if !ok {
		return
	}
	item, password, err := a.lookupReleaseDatabase(u, r.PathValue("id"), r.URL.Query().Get("database"))
	if err != nil {
		failError(w, err, 400)
		return
	}
	var query string
	if catalog {
		if item.Driver != "postgresql" {
			fail(w, 400, "仅 PostgreSQL 支持独立选择数据库与模式")
			return
		}
		query = `SELECT datname FROM pg_database WHERE datallowconn AND NOT datistemplate AND has_database_privilege(datname, 'CONNECT') ORDER BY datname`
	} else {
		switch item.Driver {
		case "postgresql":
			query = `SELECT schema_name FROM information_schema.schemata WHERE schema_name <> 'information_schema' AND left(schema_name, 3) <> 'pg_' ORDER BY schema_name`
		case "mysql":
			query = `SELECT schema_name FROM information_schema.schemata WHERE schema_name NOT IN ('information_schema','performance_schema','mysql','sys') ORDER BY schema_name`
		case "dm8":
			query = `SELECT USERNAME FROM ALL_USERS WHERE USERNAME NOT IN ('SYS','SYSTEM','SYSAUDITOR','SYSDBA') OR USERNAME=USER ORDER BY USERNAME`
		}
	}
	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	defer cancel()
	db, err := a.openDatabase(ctx, item, password)
	if err != nil {
		databaseError(w, err, password)
		return
	}
	defer db.Close()
	rows, err := db.QueryContext(ctx, query)
	if err != nil {
		databaseError(w, err, password)
		return
	}
	defer rows.Close()
	names := []string{}
	for rows.Next() {
		var name string
		if err = rows.Scan(&name); err != nil {
			databaseError(w, err, password)
			return
		}
		names = append(names, name)
	}
	if err = rows.Err(); err != nil {
		databaseError(w, err, password)
		return
	}
	writeJSON(w, 200, names)
}

func validReleaseSchema(schema string) error {
	if strings.TrimSpace(schema) == "" || len(schema) > 128 || !utf8.ValidString(schema) || strings.ContainsAny(schema, "\x00\r\n") {
		return newStatusError(400, "请选择有效的库或模式")
	}
	return nil
}

// parseReleaseScripts 校验脚本大小并按方言拆分；变更脚本至少包含一条语句。
func parseReleaseScripts(driver, script, rollback string) ([]string, []string, error) {
	if len(script) > releaseScriptLimit || len(rollback) > releaseScriptLimit {
		return nil, nil, newStatusError(400, "变更脚本和回滚脚本各自不能超过 1 MiB")
	}
	if !utf8.ValidString(script) || !utf8.ValidString(rollback) {
		return nil, nil, newStatusError(400, "脚本必须是 UTF-8 文本")
	}
	statements, err := splitSQLScript(script, driver)
	if err != nil {
		return nil, nil, newStatusError(400, "变更脚本解析失败："+err.Error())
	}
	if len(statements) == 0 {
		return nil, nil, newStatusError(400, "变更脚本中没有可执行的语句")
	}
	rollbackStatements, err := splitSQLScript(rollback, driver)
	if err != nil {
		return nil, nil, newStatusError(400, "回滚脚本解析失败："+err.Error())
	}
	return statements, rollbackStatements, nil
}

type releaseTableInfo struct {
	Schema string `json:"schema"` // 实际库或模式名
	Table  string `json:"table"`  // 实际表名
	Rows   int64  `json:"rows"`   // 统计信息中的估算行数
	Exists bool   `json:"exists"` // 表是否存在
}

// releaseTables 读取指定库或模式中的普通表及估算行数。
func releaseTables(ctx context.Context, q sqlRunner, driver, schema string) ([]releaseTableInfo, error) {
	var query string
	switch driver {
	case "mysql":
		query = `SELECT TABLE_NAME, COALESCE(TABLE_ROWS,0) FROM information_schema.tables WHERE TABLE_TYPE='BASE TABLE' AND TABLE_SCHEMA=?`
	case "postgresql":
		query = `SELECT c.relname, GREATEST(c.reltuples,0)::bigint FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE c.relkind IN ('r','p') AND n.nspname=$1`
	case "dm8":
		query = `SELECT TABLE_NAME, COALESCE(NUM_ROWS,0) FROM ALL_TABLES WHERE OWNER=:1`
	default:
		return nil, errors.New("不支持的数据库类型")
	}
	rows, err := q.QueryContext(ctx, query, schema)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []releaseTableInfo{}
	for rows.Next() {
		item := releaseTableInfo{Schema: schema, Exists: true}
		if err = rows.Scan(&item.Table, &item.Rows); err != nil {
			return nil, err
		}
		out = append(out, item)
	}
	return out, rows.Err()
}

// resolveReleaseTables 把用户或脚本中的表名对应到实际存在的表；先精确匹配，再匹配唯一的大小写不同名称。
func resolveReleaseTables(ctx context.Context, q sqlRunner, driver, schema string, refs []sqlTableRef) ([]releaseTableInfo, error) {
	catalogs := map[string][]releaseTableInfo{}
	out := []releaseTableInfo{}
	seen := map[string]bool{}
	for _, ref := range refs {
		ref.Schema, ref.Table = strings.TrimSpace(ref.Schema), strings.TrimSpace(ref.Table)
		if ref.Schema == "" {
			ref.Schema = schema
		}
		if ref.Table == "" || len(ref.Table) > 128 || validReleaseSchema(ref.Schema) != nil || strings.ContainsAny(ref.Table, "\x00\r\n") {
			return nil, newStatusError(400, "表名无效")
		}
		catalog, ok := catalogs[ref.Schema]
		if !ok {
			var err error
			if catalog, err = releaseTables(ctx, q, driver, ref.Schema); err != nil {
				return nil, err
			}
			catalogs[ref.Schema] = catalog
		}
		match := releaseTableInfo{Schema: ref.Schema, Table: ref.Table}
		candidates := []releaseTableInfo{}
		for _, item := range catalog {
			if item.Table == ref.Table {
				candidates = []releaseTableInfo{item}
				break
			}
			if strings.EqualFold(item.Table, ref.Table) {
				candidates = append(candidates, item)
			}
		}
		if len(candidates) == 1 {
			match = candidates[0]
		}
		key := match.Schema + "\x00" + match.Table
		if !seen[key] {
			seen[key] = true
			out = append(out, match)
		}
	}
	return out, nil
}

type releaseDatabaseCheckInput struct {
	Database    string        `json:"database"`
	Schema      string        `json:"schema"`
	SQL         string        `json:"sql"`
	RollbackSQL string        `json:"rollbackSql"`
	Tables      []sqlTableRef `json:"tables"`
}

// releaseDatabaseCheck 只读核对脚本与备份表，不执行任何变更语句。
func (a *App) releaseDatabaseCheck(w http.ResponseWriter, r *http.Request) {
	u, ok := a.require(w, r, "")
	if !ok {
		return
	}
	var in releaseDatabaseCheckInput
	if !decodeLimit(w, r, &in, 3*releaseScriptLimit) {
		return
	}
	item, password, err := a.lookupReleaseDatabase(u, r.PathValue("id"), in.Database)
	if err != nil {
		failError(w, err, 400)
		return
	}
	if err = validReleaseSchema(in.Schema); err != nil {
		failError(w, err, 400)
		return
	}
	statements, rollback, err := parseReleaseScripts(item.Driver, in.SQL, in.RollbackSQL)
	if err != nil {
		failError(w, err, 400)
		return
	}
	if len(in.Tables) > releaseBackupTableLimit {
		fail(w, 400, fmt.Sprintf("单次最多备份 %d 张表", releaseBackupTableLimit))
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	defer cancel()
	db, err := a.openDatabase(ctx, item, password)
	if err != nil {
		databaseError(w, err, password)
		return
	}
	defer db.Close()
	conn, err := db.Conn(ctx)
	if err != nil {
		databaseError(w, err, password)
		return
	}
	defer conn.Close()
	if err = selectDatabaseSchema(ctx, conn, item.Driver, in.Schema); err != nil {
		databaseError(w, err, password)
		return
	}
	suggested, err := resolveReleaseTables(ctx, conn, item.Driver, in.Schema, suggestSQLTables(statements, item.Driver))
	if err != nil {
		databaseError(w, err, password)
		return
	}
	tables, err := resolveReleaseTables(ctx, conn, item.Driver, in.Schema, in.Tables)
	if err != nil {
		databaseError(w, err, password)
		return
	}
	writeJSON(w, 200, map[string]any{"statements": len(statements), "rollbackStatements": len(rollback), "suggestions": suggested, "tables": tables})
}

// prepareReleaseDatabase 在提交发布时完成全部只读校验，返回任务快照与脚本正文。
func (a *App) prepareReleaseDatabase(ctx context.Context, u User, in *releaseDatabaseInput) (*ReleaseDatabase, string, string, error) {
	if isCloudMode() {
		if ws, ok := ctx.Value(workspaceContextKey{}).(Workspace); ok {
			a.store.mu.RLock()
			allowed := false
			for _, v := range a.store.state.Databases {
				if v.ID == in.ConnectionID && resourceBelongsToWorkspace(v.WorkspaceID, ws.ID) {
					allowed = true
					break
				}
			}
			a.store.mu.RUnlock()
			if !allowed {
				return nil, "", "", newStatusError(404, "数据库连接不存在或不属于当前工作区")
			}
		}
	}
	if in.Phase != "before" && in.Phase != "after" {
		return nil, "", "", newStatusError(400, "请选择数据库变更的执行时机")
	}
	if !in.Confirmed {
		return nil, "", "", newStatusError(400, "请确认数据库变更内容与备份范围")
	}
	item, password, err := a.lookupReleaseDatabase(u, in.ConnectionID, in.Database)
	if err != nil {
		return nil, "", "", err
	}
	if in.Revision == "" || in.Revision != item.Revision {
		return nil, "", "", newStatusError(409, "数据库连接配置已变化，请重新选择连接后提交")
	}
	if err = validReleaseSchema(in.Schema); err != nil {
		return nil, "", "", err
	}
	statements, _, err := parseReleaseScripts(item.Driver, in.SQL, in.RollbackSQL)
	if err != nil {
		return nil, "", "", err
	}
	if len(in.Tables) > releaseBackupTableLimit {
		return nil, "", "", newStatusError(400, fmt.Sprintf("单次最多备份 %d 张表", releaseBackupTableLimit))
	}
	if len(in.Tables) == 0 && !in.NoBackup {
		return nil, "", "", newStatusError(400, "请选择需要备份的表，或明确选择本次不备份")
	}
	if len(in.Tables) > 0 && in.NoBackup {
		return nil, "", "", newStatusError(400, "已选择备份表时不能同时选择不备份")
	}
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	db, err := a.openDatabase(ctx, item, password)
	if err != nil {
		return nil, "", "", newStatusError(400, "数据库连接失败："+databaseErrorText(err, password))
	}
	defer db.Close()
	conn, err := db.Conn(ctx)
	if err != nil {
		return nil, "", "", newStatusError(400, "数据库连接失败："+databaseErrorText(err, password))
	}
	defer conn.Close()
	if err = selectDatabaseSchema(ctx, conn, item.Driver, in.Schema); err != nil {
		return nil, "", "", newStatusError(400, "无法切换到所选库或模式："+databaseErrorText(err, password))
	}
	tables, err := resolveReleaseTables(ctx, conn, item.Driver, in.Schema, in.Tables)
	if err != nil {
		return nil, "", "", newStatusError(400, "读取表信息失败："+databaseErrorText(err, password))
	}
	refs := make([]sqlTableRef, 0, len(tables))
	for _, table := range tables {
		if !table.Exists {
			return nil, "", "", newStatusError(400, "需要备份的表不存在："+table.Schema+"."+table.Table)
		}
		refs = append(refs, sqlTableRef{Schema: table.Schema, Table: table.Table})
	}
	rd := &ReleaseDatabase{ConnectionID: item.ID, ConnectionName: item.Name, Driver: item.Driver, Host: item.Host, Port: item.Port, Revision: item.Revision, Schema: in.Schema, Production: item.Production, Phase: in.Phase, ScriptSHA256: sha256Text(in.SQL), Statements: len(statements), Tables: refs, NoBackup: len(refs) == 0, Status: "pending"}
	if item.Driver == "postgresql" {
		rd.Database = item.Database
	}
	if strings.TrimSpace(in.RollbackSQL) != "" {
		rd.HasRollback, rd.RollbackSHA256 = true, sha256Text(in.RollbackSQL)
	}
	return rd, in.SQL, in.RollbackSQL, nil
}

func sha256Text(text string) string {
	sum := sha256.Sum256([]byte(text))
	return hex.EncodeToString(sum[:])
}

func (s *Store) releaseScriptPath(taskID string, rollback bool) string {
	name := taskID + ".sql"
	if rollback {
		name = taskID + ".rollback.sql"
	}
	return filepath.Join(s.dir, releaseSQLDir, name)
}

// writeReleaseScripts 在任务入队前保存脚本正文；入队失败时由调用方删除。
func (s *Store) writeReleaseScripts(taskID, script, rollback string) error {
	dir := filepath.Join(s.dir, releaseSQLDir)
	if err := os.MkdirAll(dir, 0700); err != nil {
		return err
	}
	if err := writeFileAtomic(dir, "sql-*.tmp", s.releaseScriptPath(taskID, false), []byte(script)); err != nil {
		return err
	}
	if strings.TrimSpace(rollback) != "" {
		return writeFileAtomic(dir, "sql-*.tmp", s.releaseScriptPath(taskID, true), []byte(rollback))
	}
	return nil
}

func (s *Store) removeReleaseScripts(taskID string) {
	_ = os.Remove(s.releaseScriptPath(taskID, false))
	_ = os.Remove(s.releaseScriptPath(taskID, true))
}

// readReleaseScript 读取并核对脚本摘要，防止排队期间文件被替换。
func (s *Store) readReleaseScript(taskID string, rollback bool, digest string) (string, error) {
	raw, err := os.ReadFile(s.releaseScriptPath(taskID, rollback))
	if err != nil {
		return "", errors.New("脚本文件不可读取")
	}
	if sha256Text(string(raw)) != digest {
		return "", errors.New("脚本文件与提交时不一致，拒绝执行")
	}
	return string(raw), nil
}

// releaseDatabaseForTask 在执行或排队轮到时重新核对发起账号、连接授权与配置版本。
func (a *App) releaseDatabaseForTask(t Task) (DatabaseConnection, string, error) {
	rd := t.Database
	a.store.mu.RLock()
	var actor User
	for _, user := range a.store.state.Users {
		if user.ID == t.ActorID {
			actor = user
		}
	}
	a.store.mu.RUnlock()
	if actor.ID == "" {
		return DatabaseConnection{}, "", errors.New("发起账号已删除，未执行数据库变更")
	}
	item, password, err := a.lookupReleaseDatabase(actor, rd.ConnectionID, rd.Database)
	if err != nil {
		return item, "", errors.New("数据库连接授权已变化：" + err.Error())
	}
	if item.Revision != rd.Revision {
		return item, "", errors.New("数据库连接配置已变化，请重新确认后提交")
	}
	return item, password, nil
}

// acquireDatabase 保证同一连接上的发布变更、恢复和删除备份不会并发执行。
func (a *App) acquireDatabase(id, purpose string) (func(), error) {
	a.store.mu.Lock()
	defer a.store.mu.Unlock()
	if a.databaseBusy == nil {
		a.databaseBusy = map[string]string{}
	}
	if current := a.databaseBusy[id]; current != "" {
		return nil, newStatusError(409, "该数据库连接正在执行"+current+"，请稍后重试")
	}
	if purpose != "发布变更" {
		for _, t := range a.store.state.Tasks {
			if t.Database != nil && t.Database.ConnectionID == id && t.Status == "running" {
				return nil, newStatusError(409, "该连接正在发布，请稍后重试")
			}
		}
	}
	a.databaseBusy[id] = purpose
	return func() {
		a.store.mu.Lock()
		delete(a.databaseBusy, id)
		a.signalDatabaseQueueLocked(id)
		a.store.mu.Unlock()
	}, nil
}

// setReleaseDatabase 修改任务中的数据库记录；复制后再修改，保存失败时不污染原记录。
func (a *App) setReleaseDatabase(id string, fn func(*ReleaseDatabase)) error {
	return a.changeReleaseDatabase(id, nil, fn)
}

// 在锁内核对开始操作时的快照，防止过期请求重放已结束的操作。
func (a *App) changeReleaseDatabase(id string, expected *ReleaseDatabase, fn func(*ReleaseDatabase)) error {
	changed := false
	err := a.updateTask(id, func(t *Task) {
		if t.Database == nil || expected != nil && t.Database != expected {
			return
		}
		next := *t.Database
		next.Tables = append([]sqlTableRef(nil), t.Database.Tables...)
		next.Backups = append([]ReleaseDatabaseBackup(nil), t.Database.Backups...)
		fn(&next)
		t.Database = &next
		changed = true
	})
	if err != nil {
		log.Printf("任务 %s 数据库状态保存失败：%v", id, err)
		return fmt.Errorf("数据库状态保存失败：%w", err)
	}
	if !changed {
		return newStatusError(409, "数据库状态已变化，请刷新核对")
	}
	return nil
}

// 即使持续写盘失败也在内存中禁止重放，重启后从执行中标记恢复。
func (a *App) databaseReview(id, message string, backup *ReleaseDatabaseBackup) error {
	a.store.mu.Lock()
	for i := range a.store.state.Tasks {
		t := &a.store.state.Tasks[i]
		if t.ID != id || t.Database == nil {
			continue
		}
		d := *t.Database
		if backup != nil {
			d.PendingBackup = ""
			d.Backups = append(append([]ReleaseDatabaseBackup(nil), d.Backups...), *backup)
		}
		d.markUnknown(message)
		message = d.Error
		t.Database = &d
		if err := a.store.saveLocked(); err != nil {
			log.Printf("任务 %s 待核对状态保存失败：%v", id, err)
		}
		break
	}
	a.store.mu.Unlock()
	a.event(id, "数据库："+message)
	return errors.New(message)
}

func (d *ReleaseDatabase) markUnknown(message string) {
	if d.Status == "running" || d.Status == "backing_up" {
		d.Status = "partial"
	}
	if d.RestoreStatus == "running" {
		d.RestoreStatus = "failed"
	}
	d.Dropping = false
	d.NeedsReview = true
	if d.PendingBackup != "" {
		message += "；请检查备份表 " + d.PendingBackup
	}
	d.Error = message + "，结果待人工核对，禁止重放"
}

// releaseBackupName 生成带时间戳的备份表名，并按各数据库的标识长度上限截断原表名。
func releaseBackupName(table, stamp, driver string) string {
	suffix := "__osbak_" + stamp + "_" + newID()[:4]
	limit := 64
	switch driver {
	case "postgresql":
		limit = 63
	case "dm8":
		limit, suffix = 128, strings.ToUpper(suffix)
	}
	prefix := table
	for len(prefix)+len(suffix) > limit {
		_, size := utf8.DecodeLastRuneInString(prefix)
		prefix = prefix[:len(prefix)-size]
	}
	return prefix + suffix
}

// releaseInsertColumns 返回可以显式写入的字段，排除数据库计算生成的字段，保留自增字段。
func releaseInsertColumns(ctx context.Context, q sqlRunner, driver, schema, table string) ([]string, error) {
	var query string
	switch driver {
	case "mysql":
		query = `SELECT COLUMN_NAME FROM information_schema.columns WHERE TABLE_SCHEMA=? AND TABLE_NAME=? AND EXTRA NOT LIKE '%GENERATED%' ORDER BY ORDINAL_POSITION`
	case "postgresql":
		query = `SELECT column_name FROM information_schema.columns WHERE table_schema=$1 AND table_name=$2 AND COALESCE(is_generated,'NEVER')<>'ALWAYS' ORDER BY ordinal_position`
	case "dm8":
		query = `SELECT COLUMN_NAME FROM ALL_TAB_COLUMNS WHERE OWNER=:1 AND TABLE_NAME=:2 ORDER BY COLUMN_ID`
	}
	rows, err := q.QueryContext(ctx, query, schema, table)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	columns := []string{}
	for rows.Next() {
		var name string
		if err = rows.Scan(&name); err != nil {
			return nil, err
		}
		columns = append(columns, name)
	}
	if err = rows.Err(); err != nil {
		return nil, err
	}
	if len(columns) == 0 {
		return nil, fmt.Errorf("未读取到表 %s.%s 的字段", schema, table)
	}
	return columns, nil
}

func quoteColumns(columns []string, driver string) string {
	quoted := make([]string, len(columns))
	for i, column := range columns {
		quoted[i], _ = databaseIdentifier(column, driver)
	}
	return strings.Join(quoted, ",")
}

// createReleaseBackup 把原表完整复制到同库备份表，返回备份表名和行数。
func createReleaseBackup(ctx context.Context, q sqlRunner, driver string, ref sqlTableRef, name string) (string, int64, error) {
	source, err := databaseTableName(ref.Schema, ref.Table, driver)
	if err != nil {
		return "", 0, err
	}

	target, _ := databaseTableName(ref.Schema, name, driver)
	switch driver {
	case "mysql":
		// LIKE 保留字段、索引与生成列定义；生成列由数据库重新计算，不能显式写入。
		columns, err := releaseInsertColumns(ctx, q, driver, ref.Schema, ref.Table)
		if err != nil {
			return "", 0, err
		}
		if _, err = q.ExecContext(ctx, "CREATE TABLE "+target+" LIKE "+source); err != nil {
			return "", 0, err
		}
		list := quoteColumns(columns, driver)
		result, err := q.ExecContext(ctx, "INSERT INTO "+target+" ("+list+") SELECT "+list+" FROM "+source)
		if err != nil {
			if _, dropErr := q.ExecContext(ctx, "DROP TABLE "+target); dropErr != nil {
				return name, 0, fmt.Errorf("%w；清理未完成的备份表 %s 也失败：%v", err, name, dropErr)
			}
			return "", 0, err
		}
		rows, _ := result.RowsAffected()
		return name, rows, nil
	case "postgresql":
		_, err = q.ExecContext(ctx, "CREATE TABLE "+target+" AS TABLE "+source)
	case "dm8":
		_, err = q.ExecContext(ctx, "CREATE TABLE "+target+" AS SELECT * FROM "+source)
	}
	if err != nil {
		return "", 0, err
	}
	var rows int64
	if err = q.QueryRowContext(ctx, "SELECT COUNT(*) FROM "+target).Scan(&rows); err != nil {
		return name, 0, err
	}
	return name, rows, nil
}

var errCommitUnknown = errors.New("事务提交结果未确认，变更可能已生效")

// executeReleaseStatements 执行变更语句：PostgreSQL 整体放在一个事务中，失败时全部回滚；
// MySQL 与达梦的 DDL 会隐式提交，只能逐条执行并在失败处停止。返回已生效的语句条数。
func executeReleaseStatements(ctx context.Context, conn *sql.Conn, driver string, statements []string, report func(int, string, int64)) (int, error) {
	if driver == "postgresql" {
		tx, err := conn.BeginTx(ctx, nil)
		if err != nil {
			return 0, err
		}
		for i, statement := range statements {
			result, err := tx.ExecContext(ctx, statement)
			if err != nil {
				_ = tx.Rollback()
				return 0, fmt.Errorf("第 %d 条语句失败，整个事务已回滚：%w", i+1, err)
			}
			affected, _ := result.RowsAffected()
			report(i, statement, affected)
		}
		if err = tx.Commit(); err != nil {
			return len(statements), fmt.Errorf("%w：%v", errCommitUnknown, err)
		}
		return len(statements), nil
	}
	for i, statement := range statements {
		result, err := conn.ExecContext(ctx, statement)
		if err != nil {
			return i, fmt.Errorf("第 %d 条语句失败：%w", i+1, err)
		}
		affected, _ := result.RowsAffected()
		report(i, statement, affected)
	}
	return len(statements), nil
}

// statementPreview 把语句压成单行并截断，用于任务日志。
func statementPreview(statement string) string {
	text := strings.Join(strings.Fields(statement), " ")
	if runes := []rune(text); len(runes) > 200 {
		text = string(runes[:200]) + "…"
	}
	return text
}

func databaseConnectionLost(err error) bool {
	var networkErr net.Error
	return errors.Is(err, driver.ErrBadConn) || errors.Is(err, sql.ErrConnDone) || errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF) || errors.Is(err, context.Canceled) || errors.As(err, &networkErr)
}

// runReleaseDatabase 执行发布任务附带的数据库变更：核对授权、备份表、执行脚本，并把结果写入任务。
func (a *App) runReleaseDatabase(t Task) error {
	rd := t.Database
	if rd == nil || rd.Status != "pending" || rd.NeedsReview || len(rd.Backups) > 0 || rd.Executed != 0 {
		return errors.New("数据库步骤不处于待执行状态，禁止重放")
	}
	if rd.NoBackup != (len(rd.Tables) == 0) {
		return errors.New("备份范围与确认记录不一致，未执行变更脚本")
	}
	if err := a.changeReleaseDatabase(t.ID, rd, func(d *ReleaseDatabase) { d.Status = "backing_up" }); err != nil {
		return err
	}
	fail := func(status, message string) error {
		if err := a.setReleaseDatabase(t.ID, func(d *ReleaseDatabase) { d.Status, d.Error, d.PendingBackup = status, message, "" }); err != nil {
			return a.databaseReview(t.ID, message+"，失败状态保存失败", nil)
		}
		a.event(t.ID, "数据库：变更失败，"+message)
		return errors.New(message)
	}

	a.event(t.ID, "数据库：开始核对连接「"+rd.ConnectionName+"」与变更脚本")
	item, password, err := a.releaseDatabaseForTask(t)
	if err != nil {
		return fail("failed", err.Error())
	}
	release, err := a.acquireDatabase(item.ID, "发布变更")
	if err != nil {
		return fail("failed", err.Error())
	}
	defer release()
	script, err := a.store.readReleaseScript(t.ID, false, rd.ScriptSHA256)
	if err != nil {
		return fail("failed", err.Error())
	}
	statements, err := splitSQLScript(script, item.Driver)
	if err != nil || len(statements) != rd.Statements {
		return fail("failed", "变更脚本解析结果与提交时不一致")
	}
	ctx, cancel := context.WithTimeout(context.Background(), releaseDatabaseTimeout)
	defer cancel()
	db, err := a.openDatabaseTimeout(ctx, item, password, releaseDatabaseTimeout)
	if err != nil {
		return fail("failed", "数据库连接失败："+databaseErrorText(err, password))
	}
	defer db.Close()
	conn, err := db.Conn(ctx)
	if err != nil {
		return fail("failed", "数据库连接失败："+databaseErrorText(err, password))
	}
	defer conn.Close()
	if err = selectDatabaseSchema(ctx, conn, item.Driver, rd.Schema); err != nil {
		return fail("failed", "无法切换到库或模式 "+rd.Schema+"："+databaseErrorText(err, password))
	}
	stamp := time.Now().Format("200601021504")
	for _, table := range rd.Tables {
		// 先登记拟创建的表名，重启后也能找到已建表但尚未保存行数的备份。
		planned := releaseBackupName(table.Table, stamp, item.Driver)
		if err := a.setReleaseDatabase(t.ID, func(d *ReleaseDatabase) { d.PendingBackup = table.Schema + "." + planned }); err != nil {
			return fail("failed", "备份计划保存失败，未执行变更脚本")
		}
		name, rows, err := createReleaseBackup(ctx, conn, item.Driver, table, planned)
		if err != nil {
			if name != "" || databaseConnectionLost(err) {
				return a.databaseReview(t.ID, "备份完整性未确认，未执行变更脚本："+databaseErrorText(err, password), nil)
			}
			return fail("failed", "备份表 "+table.Schema+"."+table.Table+" 失败，未执行变更脚本："+databaseErrorText(err, password))
		}
		backup := ReleaseDatabaseBackup{Schema: table.Schema, Table: table.Table, Backup: name, Rows: rows}
		if err := a.setReleaseDatabase(t.ID, func(d *ReleaseDatabase) { d.PendingBackup = ""; d.Backups = append(d.Backups, backup) }); err != nil {
			return a.databaseReview(t.ID, "备份表 "+table.Schema+"."+name+" 记录保存失败，未执行变更脚本", &backup)
		}
		a.event(t.ID, fmt.Sprintf("数据库：已备份 %s.%s → %s，共 %d 行", table.Schema, table.Table, name, rows))
	}
	if rd.NoBackup {
		a.event(t.ID, "数据库：提交者已确认本次不备份任何表")
	}
	if err := a.setReleaseDatabase(t.ID, func(d *ReleaseDatabase) { d.Status = "running" }); err != nil {
		return fail("failed", "执行状态保存失败，未执行变更脚本")
	}
	total := len(statements)
	a.event(t.ID, fmt.Sprintf("数据库：开始执行 %d 条语句", total))
	executed, err := executeReleaseStatements(ctx, conn, item.Driver, statements, func(i int, statement string, affected int64) {
		// 语句很多时只记录开头、每 50 条和最后一条，避免挤掉其他步骤日志。
		if total <= 100 || i < 20 || (i+1)%50 == 0 || i == total-1 {
			a.event(t.ID, fmt.Sprintf("数据库：第 %d/%d 条完成，影响 %d 行：%s", i+1, total, affected, statementPreview(statement)))
		}
	})
	if databaseConnectionLost(err) {
		return a.databaseReview(t.ID, "执行连接中断："+databaseErrorText(err, password), nil)
	}
	if errors.Is(err, errCommitUnknown) {
		return a.databaseReview(t.ID, "事务提交结果未确认", nil)
	}
	status, message := "succeeded", ""
	if err != nil {
		status, message = "failed", databaseErrorText(err, password)
		if executed > 0 {
			status = "partial"
			message += "；已生效的语句不会自动撤销，请核对后使用“恢复数据库”"
		}
	}
	if saveErr := a.setReleaseDatabase(t.ID, func(d *ReleaseDatabase) { d.Executed, d.Status, d.Error = executed, status, message }); saveErr != nil {
		return a.databaseReview(t.ID, fmt.Sprintf("已执行 %d 条，变更结果保存失败", executed), nil)
	}
	if err != nil {
		a.event(t.ID, "数据库：变更失败，"+message)
		return errors.New(message)
	}
	a.event(t.ID, fmt.Sprintf("数据库：%d 条语句执行完成", total))
	return nil
}

// releaseDatabaseTarget 取当前账号可用的连接，并确认仍指向任务记录中的同一数据库实例。
func (a *App) releaseDatabaseTarget(u User, rd *ReleaseDatabase) (DatabaseConnection, string, error) {
	item, password, err := a.lookupReleaseDatabase(u, rd.ConnectionID, rd.Database)
	if err != nil {
		return item, "", err
	}
	if item.Driver != rd.Driver || item.Host != rd.Host || item.Port != rd.Port {
		return item, "", newStatusError(409, "数据库连接已指向其他实例，不能按此任务的备份操作")
	}
	return item, password, nil
}

// restoreReleaseDatabaseHTTP 异步恢复任务的数据库备份，过程写入原任务日志。
func (a *App) restoreReleaseDatabaseHTTP(w http.ResponseWriter, r *http.Request) {
	u, ok := a.require(w, r, "")
	if !ok {
		return
	}
	var in struct {
		Confirmed bool `json:"confirmed"`
	}
	if !decode(w, r, &in) {
		return
	}
	if !in.Confirmed {
		fail(w, 400, "请确认恢复范围")
		return
	}
	t, err := a.task(r.PathValue("id"))
	if err != nil {
		fail(w, 404, err.Error())
		return
	}
	rd := t.Database
	if rd == nil {
		fail(w, 400, "此任务没有数据库变更")
		return
	}
	if rd.NeedsReview || rd.Dropping {
		fail(w, 409, "数据库操作尚未结束或待人工核对，禁止重复操作")
		return
	}
	if t.Status == "scheduled" || t.Status == "queued" || t.Status == "running" || rd.Status == "pending" || rd.Status == "backing_up" || rd.Status == "running" || rd.RestoreStatus == "running" {
		fail(w, 409, "任务或数据库步骤尚未结束，暂不能恢复")
		return
	}
	if t.Status == "cancelled" || t.Status == "expired" || rd.Status == "skipped" {
		fail(w, 409, "此数据库任务未执行，无需运行回滚脚本")
		return
	}
	if len(rd.Backups) == 0 && !rd.HasRollback {
		fail(w, 400, "此任务没有可用的备份表或回滚脚本")
		return
	}
	if len(rd.Backups) > 0 && rd.BackupsDroppedAt != nil {
		fail(w, 409, "备份表已删除，无法恢复")
		return
	}
	item, password, err := a.releaseDatabaseTarget(u, rd)
	if err != nil {
		failError(w, err, 400)
		return
	}
	release, err := a.acquireDatabase(item.ID, "数据库恢复")
	if err != nil {
		failError(w, err, 409)
		return
	}
	err = a.changeReleaseDatabase(t.ID, rd, func(d *ReleaseDatabase) { d.RestoreStatus, d.Error = "running", "" })
	if err != nil {
		release()
		fail(w, 500, "恢复状态未保存，未执行恢复，请刷新核对")
		return
	}
	a.event(t.ID, "数据库恢复："+u.Username+" 已确认恢复，开始核对备份表")
	go func() {
		defer release()
		a.runReleaseDatabaseRestore(t, item, password)
	}()
	writeJSON(w, 202, map[string]bool{"ok": true})
}

type restoreTablePlan struct {
	backup  ReleaseDatabaseBackup
	exists  bool     // 原表当前是否存在
	columns []string // 原表与备份表共有、可显式写入的字段
}

// runReleaseDatabaseRestore 先执行回滚脚本，再把备份表数据写回原表；表结构的回退依赖回滚脚本。
func (a *App) runReleaseDatabaseRestore(t Task, item DatabaseConnection, password string) {
	rd := t.Database
	failRestore := func(message string) {
		if err := a.setReleaseDatabase(t.ID, func(d *ReleaseDatabase) { d.RestoreStatus, d.Error = "failed", message }); err != nil {
			a.databaseReview(t.ID, message+"，恢复失败状态保存失败", nil)
			return
		}
		a.event(t.ID, "数据库恢复失败："+message)
	}
	var rollback []string
	if rd.HasRollback {
		script, err := a.store.readReleaseScript(t.ID, true, rd.RollbackSHA256)
		if err == nil {
			rollback, err = splitSQLScript(script, item.Driver)
		}
		if err != nil {
			failRestore("回滚脚本不可用：" + err.Error())
			return
		}
	}
	ctx, cancel := context.WithTimeout(context.Background(), releaseDatabaseTimeout)
	defer cancel()
	db, err := a.openDatabaseTimeout(ctx, item, password, releaseDatabaseTimeout)
	if err != nil {
		failRestore("数据库连接失败：" + databaseErrorText(err, password))
		return
	}
	defer db.Close()
	conn, err := db.Conn(ctx)
	if err != nil {
		failRestore("数据库连接失败：" + databaseErrorText(err, password))
		return
	}
	defer conn.Close()
	if err = selectDatabaseSchema(ctx, conn, item.Driver, rd.Schema); err != nil {
		failRestore("无法切换到库或模式：" + databaseErrorText(err, password))
		return
	}
	// 先确认全部备份表存在，避免回滚脚本执行后才发现无法写回数据。
	for _, backup := range rd.Backups {
		found, err := resolveReleaseTables(ctx, conn, item.Driver, backup.Schema, []sqlTableRef{{Schema: backup.Schema, Table: backup.Backup}})
		if err != nil || len(found) != 1 || !found[0].Exists || found[0].Table != backup.Backup {
			failRestore("备份表 " + backup.Schema + "." + backup.Backup + " 不存在或无法读取，未执行恢复")
			return
		}
	}
	err = restoreReleaseTables(ctx, conn, item.Driver, rd.Backups, rollback, func(message string) { a.event(t.ID, "数据库恢复："+message) })
	if err != nil {
		a.databaseReview(t.ID, "恢复未确认完成："+databaseErrorText(err, password), nil)
		return
	}
	now := time.Now()
	if err := a.setReleaseDatabase(t.ID, func(d *ReleaseDatabase) { d.RestoreStatus, d.RestoredAt, d.Error = "succeeded", &now, "" }); err != nil {
		a.databaseReview(t.ID, "恢复结果保存失败", nil)
		return
	}
	a.event(t.ID, "数据库恢复：已完成，备份表保留，可在确认后由管理员删除")
}

func restoreReleaseTables(ctx context.Context, conn *sql.Conn, driver string, backups []ReleaseDatabaseBackup, rollback []string, report func(string)) error {
	var tx *sql.Tx
	var err error
	runner := sqlRunner(conn)
	if driver == "postgresql" {
		// PostgreSQL 支持事务性 DDL，回滚脚本与数据写回放在同一事务中，失败时整体撤销。
		if tx, err = conn.BeginTx(ctx, nil); err != nil {
			return err
		}
		defer tx.Rollback()
		runner = tx
	}
	for i, statement := range rollback {
		if _, err = runner.ExecContext(ctx, statement); err != nil {
			return fmt.Errorf("回滚脚本第 %d 条失败：%w", i+1, err)
		}
		report(fmt.Sprintf("回滚脚本第 %d/%d 条完成：%s", i+1, len(rollback), statementPreview(statement)))
	}
	plans := make([]restoreTablePlan, 0, len(backups))
	for _, backup := range backups {
		plan := restoreTablePlan{backup: backup}
		found, err := resolveReleaseTables(ctx, runner, driver, backup.Schema, []sqlTableRef{{Schema: backup.Schema, Table: backup.Table}})
		if err != nil {
			return err
		}
		plan.exists = len(found) == 1 && found[0].Exists && found[0].Table == backup.Table
		source, _ := databaseTableName(backup.Schema, backup.Backup, driver)
		target, _ := databaseTableName(backup.Schema, backup.Table, driver)
		if !plan.exists {
			// 原表已被变更删除时按备份表结构重建；约束与索引需由回滚脚本补齐。
			create := map[string]string{"mysql": "CREATE TABLE " + target + " LIKE " + source, "postgresql": "CREATE TABLE " + target + " AS TABLE " + source + " WITH NO DATA", "dm8": "CREATE TABLE " + target + " AS SELECT * FROM " + source + " WHERE 1=0"}[driver]
			if _, err = runner.ExecContext(ctx, create); err != nil {
				return fmt.Errorf("重建表 %s 失败：%w", backup.Table, err)
			}
			report("原表 " + backup.Table + " 不存在，已按备份表结构重建")
		}
		targetColumns, err := releaseInsertColumns(ctx, runner, driver, backup.Schema, backup.Table)
		if err != nil {
			return err
		}
		backupColumns, err := releaseInsertColumns(ctx, runner, driver, backup.Schema, backup.Backup)
		if err != nil {
			return err
		}
		available := map[string]bool{}
		for _, column := range backupColumns {
			available[column] = true
		}
		for _, column := range targetColumns {
			if available[column] {
				plan.columns = append(plan.columns, column)
			}
		}
		if len(plan.columns) == 0 {
			return fmt.Errorf("表 %s 与备份表没有共同字段，无法写回", backup.Table)
		}
		plans = append(plans, plan)
	}
	plans, err = sortRestorePlans(ctx, runner, driver, plans)
	if err != nil {
		return err
	}
	if driver == "mysql" {
		// 外键检查只在本会话关闭，写回结束后恢复，避免子表顺序导致失败。
		if _, err = conn.ExecContext(ctx, "SET FOREIGN_KEY_CHECKS=0"); err != nil {
			return err
		}
		defer conn.ExecContext(context.Background(), "SET FOREIGN_KEY_CHECKS=1")
	}
	if tx == nil {
		if tx, err = conn.BeginTx(ctx, nil); err != nil {
			return err
		}
		defer tx.Rollback()
	}
	if driver == "postgresql" {
		if _, err = tx.ExecContext(ctx, "SET CONSTRAINTS ALL DEFERRED"); err != nil {
			return err
		}
	}
	// 子表先清空、父表先写回，满足不可延迟的外键约束。
	for i := len(plans) - 1; i >= 0; i-- {
		target, _ := databaseTableName(plans[i].backup.Schema, plans[i].backup.Table, driver)
		if _, err = tx.ExecContext(ctx, "DELETE FROM "+target); err != nil {
			return fmt.Errorf("清空表 %s 失败：%w", plans[i].backup.Table, err)
		}
	}
	for _, plan := range plans {
		source, _ := databaseTableName(plan.backup.Schema, plan.backup.Backup, driver)
		target, _ := databaseTableName(plan.backup.Schema, plan.backup.Table, driver)
		list := quoteColumns(plan.columns, driver)
		// 达梦同一会话只允许一张表开启自增列显式插入；无自增列时开启会失败，记录后继续。
		identityInsert := false
		if driver == "dm8" {
			if _, err := tx.ExecContext(ctx, "SET IDENTITY_INSERT "+target+" ON"); err != nil {
				report("表 " + plan.backup.Table + " 未开启自增列显式插入：" + statementPreview(err.Error()))
			} else {
				identityInsert = true
			}
		}
		insert := "INSERT INTO " + target + " (" + list + ") SELECT " + list + " FROM " + source
		if driver == "postgresql" {
			insert = "INSERT INTO " + target + " (" + list + ") OVERRIDING SYSTEM VALUE SELECT " + list + " FROM " + source
		}
		result, err := tx.ExecContext(ctx, insert)
		if err != nil {
			return fmt.Errorf("写回表 %s 失败：%w", plan.backup.Table, err)
		}
		if identityInsert {
			if _, err = tx.ExecContext(ctx, "SET IDENTITY_INSERT "+target+" OFF"); err != nil {
				return fmt.Errorf("关闭表 %s 自增列显式插入失败：%w", plan.backup.Table, err)
			}
		}
		rows, _ := result.RowsAffected()
		report(fmt.Sprintf("表 %s 已从 %s 写回 %d 行", plan.backup.Table, plan.backup.Backup, rows))
	}
	if err = tx.Commit(); err != nil {
		return fmt.Errorf("%w：%v", errCommitUnknown, err)
	}
	return nil
}

// sortRestorePlans 按待恢复表之间的外键关系排序，父表在前；存在环时保持原顺序，由事务兜底。
func sortRestorePlans(ctx context.Context, q sqlRunner, driver string, plans []restoreTablePlan) ([]restoreTablePlan, error) {
	if len(plans) < 2 {
		return plans, nil
	}
	query := map[string]string{
		"mysql":      `SELECT TABLE_SCHEMA, TABLE_NAME, REFERENCED_TABLE_SCHEMA, REFERENCED_TABLE_NAME FROM information_schema.KEY_COLUMN_USAGE WHERE REFERENCED_TABLE_NAME IS NOT NULL AND TABLE_SCHEMA=?`,
		"postgresql": `SELECT cn.nspname, c.relname, pn.nspname, p.relname FROM pg_constraint k JOIN pg_class c ON c.oid=k.conrelid JOIN pg_namespace cn ON cn.oid=c.relnamespace JOIN pg_class p ON p.oid=k.confrelid JOIN pg_namespace pn ON pn.oid=p.relnamespace WHERE k.contype='f' AND cn.nspname=$1`,
		"dm8":        `SELECT c.OWNER, c.TABLE_NAME, p.OWNER, p.TABLE_NAME FROM ALL_CONSTRAINTS c JOIN ALL_CONSTRAINTS p ON p.OWNER=c.R_OWNER AND p.CONSTRAINT_NAME=c.R_CONSTRAINT_NAME WHERE c.CONSTRAINT_TYPE='R' AND c.OWNER=:1`,
	}[driver]
	index := map[string]int{}
	for i, plan := range plans {
		index[plan.backup.Schema+"\x00"+plan.backup.Table] = i
	}
	parents := make([]map[int]bool, len(plans))
	done := map[string]bool{}
	for _, plan := range plans {
		if done[plan.backup.Schema] {
			continue
		}
		done[plan.backup.Schema] = true
		rows, err := q.QueryContext(ctx, query, plan.backup.Schema)
		if err != nil {
			return nil, fmt.Errorf("读取外键关系失败：%w", err)
		}
		for rows.Next() {
			var childSchema, child, parentSchema, parent string
			if err = rows.Scan(&childSchema, &child, &parentSchema, &parent); err != nil {
				rows.Close()
				return nil, err
			}
			c, okChild := index[childSchema+"\x00"+child]
			p, okParent := index[parentSchema+"\x00"+parent]
			if okChild && okParent && c != p {
				if parents[c] == nil {
					parents[c] = map[int]bool{}
				}
				parents[c][p] = true
			}
		}
		err = rows.Err()
		rows.Close()
		if err != nil {
			return nil, err
		}
	}
	sorted := make([]restoreTablePlan, 0, len(plans))
	placed := make([]bool, len(plans))
	for len(sorted) < len(plans) {
		progress := false
		for i := range plans {
			if placed[i] {
				continue
			}
			ready := true
			for p := range parents[i] {
				ready = ready && placed[p]
			}
			if ready {
				sorted, placed[i], progress = append(sorted, plans[i]), true, true
			}
		}
		if !progress {
			// 外键成环无法排出顺序，剩余表按原顺序处理。
			for i := range plans {
				if !placed[i] {
					sorted, placed[i] = append(sorted, plans[i]), true
				}
			}
		}
	}
	return sorted, nil
}

// dropReleaseBackupsHTTP 由管理员确认后删除任务创建的备份表，删除后不能再恢复数据库。
func (a *App) dropReleaseBackupsHTTP(w http.ResponseWriter, r *http.Request) {
	u, ok := a.require(w, r, "")
	if !ok {
		return
	}
	var in struct {
		Confirmed bool `json:"confirmed"`
	}
	if !decode(w, r, &in) {
		return
	}
	if !in.Confirmed {
		fail(w, 400, "请确认删除备份表")
		return
	}
	t, err := a.task(r.PathValue("id"))
	if err != nil {
		fail(w, 404, err.Error())
		return
	}
	rd := t.Database
	if rd == nil || len(rd.Backups) == 0 || rd.BackupsDroppedAt != nil {
		fail(w, 400, "此任务没有可删除的备份表")
		return
	}
	if rd.NeedsReview || rd.Dropping {
		fail(w, 409, "数据库操作尚未结束或待人工核对，禁止重复操作")
		return
	}
	if t.Status == "scheduled" || t.Status == "queued" || t.Status == "running" || rd.Status == "backing_up" || rd.Status == "running" || rd.RestoreStatus == "running" {
		fail(w, 409, "任务或数据库恢复尚未结束，暂不能删除备份表")
		return
	}
	item, password, err := a.releaseDatabaseTarget(u, rd)
	if err != nil {
		failError(w, err, 400)
		return
	}
	release, err := a.acquireDatabase(item.ID, "删除备份表")
	if err != nil {
		failError(w, err, 409)
		return
	}
	defer release()
	ctx, cancel := context.WithTimeout(r.Context(), 2*time.Minute)
	defer cancel()
	db, err := a.openDatabaseTimeout(ctx, item, password, 2*time.Minute)
	if err != nil {
		databaseError(w, err, password)
		return
	}
	defer db.Close()
	conn, err := db.Conn(ctx)
	if err != nil {
		databaseError(w, err, password)
		return
	}
	defer conn.Close()
	if err := a.changeReleaseDatabase(t.ID, rd, func(d *ReleaseDatabase) { d.Dropping = true }); err != nil {
		fail(w, 500, "删除状态未保存，未删除备份表，请刷新核对")
		return
	}
	for _, backup := range rd.Backups {
		found, err := resolveReleaseTables(ctx, conn, item.Driver, backup.Schema, []sqlTableRef{{Schema: backup.Schema, Table: backup.Backup}})
		if err != nil {
			fail(w, 500, a.databaseReview(t.ID, "删除备份表未确认完成："+databaseErrorText(err, password), nil).Error())
			return
		}
		if len(found) != 1 || !found[0].Exists || found[0].Table != backup.Backup {
			a.event(t.ID, "数据库：备份表 "+backup.Schema+"."+backup.Backup+" 已不存在，跳过")
			continue
		}
		name, _ := databaseTableName(backup.Schema, backup.Backup, item.Driver)
		if _, err = conn.ExecContext(ctx, "DROP TABLE "+name); err != nil {
			fail(w, 500, a.databaseReview(t.ID, "删除备份表未确认完成："+databaseErrorText(err, password), nil).Error())
			return
		}
		a.event(t.ID, "数据库：已删除备份表 "+backup.Schema+"."+backup.Backup)
	}
	now := time.Now()
	if err := a.setReleaseDatabase(t.ID, func(d *ReleaseDatabase) { d.Dropping = false; d.BackupsDroppedAt = &now }); err != nil {
		fail(w, 500, a.databaseReview(t.ID, "备份表删除结果保存失败", nil).Error())
		return
	}
	a.event(t.ID, "数据库："+u.Username+" 已删除本任务的全部备份表，之后不能再恢复数据库")
	writeJSON(w, 200, map[string]bool{"ok": true})
}

// selectDatabaseSchema 在单连接上切换到指定库或模式，PostgreSQL 先核对模式存在且有访问权限。
func selectDatabaseSchema(ctx context.Context, conn *sql.Conn, driver, schema string) error {
	name, err := databaseIdentifier(schema, driver)
	if err != nil {
		return err
	}
	switch driver {
	case "postgresql":
		var exists bool
		if err = conn.QueryRowContext(ctx, `SELECT EXISTS (SELECT 1 FROM pg_namespace WHERE nspname=$1 AND has_schema_privilege(oid, 'USAGE'))`, schema).Scan(&exists); err != nil {
			return err
		}
		if !exists {
			return errSchemaMissing
		}
		_, err = conn.ExecContext(ctx, `SELECT set_config('search_path', quote_ident($1) || ', pg_catalog', false)`, schema)
	case "mysql":
		_, err = conn.ExecContext(ctx, "USE "+name)
	case "dm8":
		_, err = conn.ExecContext(ctx, "SET SCHEMA "+name)
	}
	return err
}

var errSchemaMissing = errors.New("所选模式不存在或没有访问权限")
