// 作者：Lethe；创建日期：2026-10-30。
package app

import (
	"context"
	"crypto/tls"
	"database/sql"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"autoship/internal/transport"
	_ "gitee.com/chunanyong/dm"
	mysql "github.com/go-sql-driver/mysql"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/stdlib"
)

// DatabaseConnection 只保存连接元数据；认证密码保存在加密字段中。
type DatabaseConnection struct {
	WorkspaceID string `json:"workspaceId,omitempty"` // 资源所属工作区

	ID                string `json:"id"`                  // 连接唯一编号
	Revision          string `json:"revision"`            // 连接配置版本，防止对变更后的目标提交旧数据
	Name              string `json:"name"`                // 显示名称
	Driver            string `json:"driver"`              // 数据库类型：mysql、postgresql、dm8
	Host              string `json:"host"`                // 数据库地址
	Port              int    `json:"port"`                // 数据库端口
	Database          string `json:"database"`            // 默认数据库名称
	Username          string `json:"username"`            // 数据库用户名
	TLS               bool   `json:"tls"`                 // 是否要求校验数据库 TLS 证书
	ReadOnly          bool   `json:"readOnly"`            // 只允许浏览数据，不开放 SQL 执行与写操作
	Production        bool   `json:"production"`          // 是否标记为生产数据库
	ReleaseLinked     bool   `json:"releaseLinked"`       // 是否允许操作员在发布时附带此连接的数据库变更
	Secret            string `json:"secret,omitempty"`    // 加密后的数据库密码，不返回给客户端
	HasPassword       bool   `json:"hasPassword"`         // 是否已保存密码
	SSHEnabled        bool   `json:"sshEnabled"`          // 是否通过 SSH 转发连接数据库
	SSHHost           string `json:"sshHost"`             // SSH 跳板机地址
	SSHPort           int    `json:"sshPort"`             // SSH 跳板机端口
	SSHUsername       string `json:"sshUsername"`         // SSH 用户名
	SSHFingerprint    string `json:"sshFingerprint"`      // 核对后的 SSH 主机指纹
	SSHSecret         string `json:"sshSecret,omitempty"` // 加密保存的 SSH 凭据，不返回客户端
	HasSSHCredentials bool   `json:"hasSshCredentials"`   // 是否已保存 SSH 凭据
}

type databaseInput struct {
	ID             string `json:"id"`
	Name           string `json:"name"`
	Driver         string `json:"driver"`
	Host           string `json:"host"`
	Port           int    `json:"port"`
	Database       string `json:"database"`
	Username       string `json:"username"`
	Password       string `json:"password"`
	TLS            bool   `json:"tls"`
	ReadOnly       bool   `json:"readOnly"`
	Production     bool   `json:"production"`
	ReleaseLinked  bool   `json:"releaseLinked"`
	SSHEnabled     bool   `json:"sshEnabled"`
	SSHHost        string `json:"sshHost"`
	SSHPort        int    `json:"sshPort"`
	SSHUsername    string `json:"sshUsername"`
	SSHFingerprint string `json:"sshFingerprint"`
	SSHPassword    string `json:"sshPassword"`
	SSHPrivateKey  string `json:"sshPrivateKey"`
	SSHPassphrase  string `json:"sshPassphrase"`
}

type databaseColumn struct {
	Name      string `json:"name"`      // 字段名
	Type      string `json:"type"`      // 数据库字段类型
	Nullable  bool   `json:"nullable"`  // 是否允许空值
	Default   string `json:"default"`   // 数据库默认表达式
	Comment   string `json:"comment"`   // 字段注释
	Primary   bool   `json:"primary"`   // 是否为主键组成部分
	Generated bool   `json:"generated"` // 是否由数据库生成
	Binary    bool   `json:"binary"`    // 二进制字段不允许通过文本网格修改
}

func (a *App) registerDatabase(m *http.ServeMux) {
	a.route(m, "GET /api/databases", "database.view", a.databaseList)
	a.route(m, "POST /api/databases", "database.manage", a.databaseSave)
	a.route(m, "DELETE /api/databases/{id}", "database.manage", a.databaseDelete)
	a.route(m, "POST /api/databases/{id}/test", "database.metadata", a.databaseTest)
	a.route(m, "GET /api/databases/{id}/catalog", "database.metadata", a.databaseCatalog)
	a.route(m, "GET /api/databases/{id}/schemas", "database.metadata", a.databaseSchemas)
	a.route(m, "GET /api/databases/{id}/columns", "database.metadata", a.databaseColumnList)
	a.route(m, "GET /api/databases/{id}/structure", "database.metadata", a.databaseStructure)
	a.route(m, "POST /api/databases/{id}/structure/apply", "database.write", a.databaseStructureApply)
	a.route(m, "GET /api/databases/{id}/tables", "database.metadata", a.databaseTables)
	a.route(m, "POST /api/databases/{id}/rows", "database.query", a.databaseRows)
	a.route(m, "POST /api/databases/{id}/changes", "database.write", a.databaseChanges)
	a.route(m, "POST /api/databases/{id}/preview", "database.write", a.databasePreview)
	a.route(m, "POST /api/databases/{id}/sql", "database.write", a.databaseSQL)
	a.route(m, "GET /api/release-databases", "database.release", a.releaseDatabaseList)
	a.route(m, "GET /api/database-releases", "database.release", a.listDatabaseReleasesHTTP)
	a.route(m, "POST /api/database-releases", "database.release", a.createDatabaseReleaseHTTP)
	a.route(m, "GET /api/database-releases/{id}", "database.release", a.taskDetailHTTP)
	a.route(m, "POST /api/database-releases/{id}/schedule", "database.release", a.databaseReleaseScheduleHTTP)
	a.route(m, "POST /api/database-releases/{id}/resolve", "database.write", a.resolveDatabaseReleaseHTTP)
	a.route(m, "POST /api/database-releases/{id}/restore", "database.write", a.restoreReleaseDatabaseHTTP)
	a.route(m, "POST /api/database-releases/{id}/drop-backups", "database.write", a.dropReleaseBackupsHTTP)
	a.route(m, "GET /api/release-databases/{id}/catalog", "database.release", a.releaseDatabaseCatalog)
	a.route(m, "GET /api/release-databases/{id}/schemas", "database.release", a.releaseDatabaseSchemas)
	a.route(m, "POST /api/release-databases/{id}/check", "database.release", a.releaseDatabaseCheck)
	a.route(m, "POST /api/tasks/{id}/database/resolve", "task.resolve", a.resolveDatabaseReleaseHTTP)
	a.route(m, "POST /api/tasks/{id}/database/restore", "backup.restore", a.restoreReleaseDatabaseHTTP)
	a.route(m, "POST /api/tasks/{id}/database/drop-backups", "backup.delete", a.dropReleaseBackupsHTTP)
}

func (a *App) databaseList(w http.ResponseWriter, r *http.Request) {
	u, ok := a.require(w, r, "")
	if !ok {
		return
	}
	z, err := a.authzFor(r, u.ID)
	if err != nil {
		failErr(w, err)
		return
	}
	a.store.mu.RLock()
	defer a.store.mu.RUnlock()
	items := make([]DatabaseConnection, 0, len(a.store.state.Databases))
	for _, item := range a.store.state.Databases {
		// 只返回授权范围内的数据库连接。
		if !z.canDatabase("database.view", item.ID) {
			continue
		}
		item.HasPassword = item.Secret != ""
		item.HasSSHCredentials = item.SSHSecret != ""
		item.Secret = ""
		item.SSHSecret = ""
		items = append(items, item)
	}
	writeJSON(w, 200, items)
}

func (a *App) databaseSave(w http.ResponseWriter, r *http.Request) {
	u, ok := a.require(w, r, "")
	if !ok {
		return
	}
	var input databaseInput
	if !decode(w, r, &input) {
		return
	}
	// 新增连接需要“全部数据库”范围，修改已有连接需要覆盖该连接的授权。
	if z, e := a.authzFor(r, u.ID); e != nil || (input.ID == "" && !z.canAllResources("database", "database.manage")) || (input.ID != "" && !z.canDatabase("database.manage", input.ID)) {
		fail(w, 403, "当前账号没有该数据库连接的维护权限")
		return
	}
	input.Name, input.Host, input.Username, input.Database = strings.TrimSpace(input.Name), strings.TrimSpace(input.Host), strings.TrimSpace(input.Username), strings.TrimSpace(input.Database)
	if input.Name == "" || len(input.Name) > 100 || !validHost(input.Host) || input.Port < 1 || input.Port > 65535 || input.Username == "" || len(input.Username) > 128 || len(input.Database) > 128 || strings.ContainsAny(input.Username+input.Database, "\x00\r\n") || (input.Driver != "mysql" && input.Driver != "postgresql" && input.Driver != "dm8") {
		fail(w, 400, "请填写有效的连接名称、数据库类型、地址、端口和用户名")
		return
	}
	if input.Driver == "postgresql" && input.Database == "" {
		fail(w, 400, "PostgreSQL 需要填写数据库名")
		return
	}
	if input.Driver == "dm8" && (strings.Contains(input.Username, ":") || (input.Database != "" && url.QueryEscape(input.Database) != input.Database)) {
		fail(w, 400, "达梦用户名不能包含冒号，默认模式名只能使用不需要 URL 转义的字符")
		return
	}
	if !a.checkDatabaseEngineEntitlement(w, u, input.Driver) {
		return
	}
	if input.Driver == "dm8" && input.TLS {
		fail(w, 400, "达梦 TLS 证书配置尚未支持，请使用受信任的网络连接")
		return
	}
	input.SSHHost, input.SSHUsername, input.SSHFingerprint = strings.TrimSpace(input.SSHHost), strings.TrimSpace(input.SSHUsername), strings.TrimSpace(input.SSHFingerprint)
	if input.SSHEnabled && (!validHost(input.SSHHost) || input.SSHPort < 1 || input.SSHPort > 65535 || input.SSHUsername == "" || len(input.SSHUsername) > 128 || !strings.HasPrefix(input.SSHFingerprint, "SHA256:")) {
		fail(w, 400, "请填写有效的 SSH 地址、端口、用户名和已核对的主机指纹")
		return
	}
	item := DatabaseConnection{WorkspaceID: requestWorkspaceID(r), ID: input.ID, Name: input.Name, Driver: input.Driver, Host: input.Host, Port: input.Port, Database: input.Database, Username: input.Username, TLS: input.TLS, ReadOnly: input.ReadOnly, Production: input.Production, ReleaseLinked: input.ReleaseLinked, SSHEnabled: input.SSHEnabled, SSHHost: input.SSHHost, SSHPort: input.SSHPort, SSHUsername: input.SSHUsername, SSHFingerprint: input.SSHFingerprint}
	a.store.mu.Lock()
	defer a.store.mu.Unlock()
	index := -1
	for i, existing := range a.store.state.Databases {
		if existing.ID == item.ID && item.ID != "" {
			index = i
			item.Secret = existing.Secret
			item.SSHSecret = existing.SSHSecret
			break
		}
	}
	if item.ID != "" && index < 0 {
		fail(w, 404, "数据库连接不存在")
		return
	}
	if input.Password != "" {
		encrypted, err := a.store.encrypt(Credentials{Password: input.Password})
		if err != nil {
			fail(w, 500, "数据库密码加密失败")
			return
		}
		item.Secret = encrypted
	}
	if item.Secret == "" {
		fail(w, 400, "首次配置需要填写数据库密码")
		return
	}
	if input.SSHPassword != "" || input.SSHPrivateKey != "" {
		var err error
		item.SSHSecret, err = a.store.encrypt(Credentials{Password: input.SSHPassword, PrivateKey: input.SSHPrivateKey, Passphrase: input.SSHPassphrase})
		if err != nil {
			fail(w, 500, "SSH 凭据加密失败")
			return
		}
	}
	if item.SSHEnabled && item.SSHSecret == "" {
		fail(w, 400, "启用 SSH 隧道需要密码或私钥")
		return
	}
	item.Revision = newID()
	previous := append([]DatabaseConnection(nil), a.store.state.Databases...)
	if index < 0 {
		item.ID = newID()
		a.store.state.Databases = append(a.store.state.Databases, item)
	} else {
		a.store.state.Databases[index] = item
	}
	if err := a.store.saveLocked(); err != nil {
		a.store.state.Databases = previous
		fail(w, 500, "保存数据库连接失败")
		return
	}
	item.HasPassword = true
	item.HasSSHCredentials = item.SSHSecret != ""
	item.Secret = ""
	item.SSHSecret = ""
	writeJSON(w, 200, item)
}

func (a *App) databaseDelete(w http.ResponseWriter, r *http.Request) {
	if _, ok := a.require(w, r, ""); !ok {
		return
	}
	id := r.PathValue("id")
	release, err := a.acquireDatabase(id, "删除连接")
	if err != nil {
		failError(w, err, 409)
		return
	}
	defer release()
	a.store.mu.Lock()
	defer a.store.mu.Unlock()
	for _, task := range a.store.state.Tasks {
		if ((task.Database != nil && task.Database.ConnectionID == id) || (task.Kind == "database" && task.Target == id)) && (task.Status == "scheduled" || task.Status == "running" || task.Status == "queued" || (task.Database != nil && (task.Database.Status == "running" || task.Database.Status == "backing_up" || task.Database.RestoreStatus == "running"))) {
			fail(w, 409, "数据库连接存在活动任务，不能删除")
			return
		}
	}
	previous := append([]DatabaseConnection(nil), a.store.state.Databases...)
	items := make([]DatabaseConnection, 0, len(previous))
	for _, item := range previous {
		if item.ID != r.PathValue("id") {
			items = append(items, item)
		}
	}
	if len(items) == len(previous) {
		fail(w, 404, "数据库连接不存在")
		return
	}
	a.store.state.Databases = items
	if err := a.store.saveLocked(); err != nil {
		a.store.state.Databases = previous
		fail(w, 500, "删除数据库连接失败")
		return
	}
	writeJSON(w, 200, map[string]bool{"ok": true})
}

func (a *App) databaseConnection(w http.ResponseWriter, r *http.Request, write bool) (DatabaseConnection, string, bool) {
	if _, ok := a.require(w, r, ""); !ok {
		return DatabaseConnection{}, "", false
	}
	a.store.mu.RLock()
	var item DatabaseConnection
	for _, candidate := range a.store.state.Databases {
		if candidate.ID == r.PathValue("id") {
			item = candidate
			break
		}
	}
	a.store.mu.RUnlock()
	if item.ID == "" {
		fail(w, 404, "数据库连接不存在")
		return item, "", false
	}
	if write && item.ReadOnly {
		fail(w, 403, "此数据库连接为只读，不能执行 SQL 或修改数据")
		return item, "", false
	}
	if write && (item.Revision == "" || r.Header.Get("X-OpsDeck-Database-Revision") != item.Revision) {
		fail(w, 409, "数据库连接配置已变化，请关闭旧标签并重新打开后操作")
		return item, "", false
	}
	if target := r.URL.Query().Get("database"); target != "" {
		if item.Driver != "postgresql" || len(target) > 256 || !utf8.ValidString(target) || strings.ContainsAny(target, "\x00\r\n") {
			fail(w, 400, "目标数据库无效")
			return item, "", false
		}
		item.Database = target
	}
	secret, err := a.store.decrypt(item.Secret)
	if err != nil {
		fail(w, 500, "数据库凭据解密失败")
		return item, "", false
	}
	return item, secret.Password, true
}

func (a *App) databaseCatalog(w http.ResponseWriter, r *http.Request) {
	item, password, ok := a.databaseConnection(w, r, false)
	if !ok {
		return
	}
	if item.Driver != "postgresql" {
		fail(w, 400, "仅 PostgreSQL 支持数据库列表")
		return
	}
	db, err := a.openDatabase(r.Context(), item, password)
	if err != nil {
		databaseError(w, err, password)
		return
	}
	defer db.Close()
	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	defer cancel()
	rows, err := db.QueryContext(ctx, `SELECT datname FROM pg_database WHERE datallowconn AND NOT datistemplate ORDER BY datname`)
	if err != nil {
		databaseError(w, err, password)
		return
	}
	defer rows.Close()
	items := []string{}
	for rows.Next() {
		var name string
		if err = rows.Scan(&name); err != nil {
			databaseError(w, err, password)
			return
		}
		items = append(items, name)
	}
	if err = rows.Err(); err != nil {
		databaseError(w, err, password)
		return
	}
	writeJSON(w, 200, items)
}

func (a *App) databaseSchemas(w http.ResponseWriter, r *http.Request) {
	item, password, ok := a.databaseConnection(w, r, false)
	if !ok {
		return
	}
	db, err := a.openDatabase(r.Context(), item, password)
	if err != nil {
		databaseError(w, err, password)
		return
	}
	defer db.Close()
	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	defer cancel()
	var query string
	switch item.Driver {
	case "postgresql":
		query = `SELECT schema_name FROM information_schema.schemata WHERE schema_name <> 'information_schema' AND left(schema_name, 3) <> 'pg_' ORDER BY schema_name`
	case "mysql":
		query = `SELECT schema_name FROM information_schema.schemata WHERE schema_name NOT IN ('information_schema','performance_schema','mysql','sys') ORDER BY schema_name`
	case "dm8":
		query = `SELECT USERNAME FROM ALL_USERS WHERE USERNAME NOT IN ('SYS','SYSTEM','SYSAUDITOR','SYSDBA') OR USERNAME=USER ORDER BY USERNAME`
	}
	rows, err := db.QueryContext(ctx, query)
	if err != nil {
		databaseError(w, err, password)
		return
	}
	defer rows.Close()
	items := []string{}
	for rows.Next() {
		var name string
		if err = rows.Scan(&name); err != nil {
			databaseError(w, err, password)
			return
		}
		items = append(items, name)
	}
	if err = rows.Err(); err != nil {
		databaseError(w, err, password)
		return
	}
	writeJSON(w, 200, items)
}

type databaseHandle struct {
	*sql.DB
	cleanup func()
}

func (db *databaseHandle) Close() error {
	err := db.DB.Close()
	if db.cleanup != nil {
		db.cleanup()
	}
	return err
}

func (a *App) openDatabase(ctx context.Context, item DatabaseConnection, password string) (*databaseHandle, error) {
	return a.openDatabaseTimeout(ctx, item, password, 60*time.Second)
}

// openDatabaseTimeout 允许发布联动等长时操作放宽套接字读写超时；交互查询仍使用 60 秒。
func (a *App) openDatabaseTimeout(ctx context.Context, item DatabaseConnection, password string, ioTimeout time.Duration) (*databaseHandle, error) {
	var driver, dsn string
	address := net.JoinHostPort(item.Host, strconv.Itoa(item.Port))
	var cleanup func()
	tlsName := ""
	if item.SSHEnabled {
		credential, err := a.store.decrypt(item.SSHSecret)
		if err != nil {
			return nil, errors.New("SSH 凭据解密失败")
		}
		client, err := transport.Connect(ctx, transport.Config{Host: item.SSHHost, Port: item.SSHPort, Username: item.SSHUsername, Fingerprint: item.SSHFingerprint, Password: credential.Password, PrivateKey: credential.PrivateKey, Passphrase: credential.Passphrase})
		if err != nil {
			return nil, err
		}
		listener, err := net.Listen("tcp", "127.0.0.1:0")
		if err != nil {
			_ = client.Close()
			return nil, err
		}
		cleanup = func() {
			_ = listener.Close()
			_ = client.Close()
			if tlsName != "" {
				mysql.DeregisterTLSConfig(tlsName)
			}
		}
		remote := address
		address = listener.Addr().String()
		go func() {
			for {
				local, err := listener.Accept()
				if err != nil {
					return
				}
				go func() {
					upstream, err := client.Dial("tcp", remote)
					if err != nil {
						_ = local.Close()
						return
					}
					go func() { _, _ = io.Copy(upstream, local); _ = upstream.Close(); _ = local.Close() }()
					_, _ = io.Copy(local, upstream)
					_ = upstream.Close()
					_ = local.Close()
				}()
			}
		}()
	}
	switch item.Driver {
	case "mysql":
		cfg := mysql.NewConfig()
		cfg.User = item.Username
		cfg.Passwd = password
		cfg.Net = "tcp"
		cfg.Addr = address
		cfg.DBName = item.Database
		cfg.ParseTime = true
		cfg.Timeout = 10 * time.Second
		cfg.ReadTimeout = ioTimeout
		cfg.WriteTimeout = ioTimeout / 2
		cfg.MultiStatements = true
		if item.TLS {
			if item.SSHEnabled {
				tlsName = "opsdeck-" + newID()
				if err := mysql.RegisterTLSConfig(tlsName, &tls.Config{ServerName: item.Host, MinVersion: tls.VersionTLS12}); err != nil {
					cleanup()
					return nil, err
				}
				cfg.TLSConfig = tlsName
			} else {
				cfg.TLSConfig = "true"
			}
		}
		driver, dsn = "mysql", cfg.FormatDSN()
	case "postgresql":
		u := &url.URL{Scheme: "postgres", User: url.UserPassword(item.Username, password), Host: address, Path: "/" + item.Database, RawPath: "/" + url.PathEscape(item.Database)}
		q := u.Query()
		q.Set("connect_timeout", "10")
		q.Set("default_query_exec_mode", "simple_protocol")
		if item.SSHEnabled {
			_, port, _ := net.SplitHostPort(address)
			u.Host = net.JoinHostPort(item.Host, port)
		}
		if item.TLS {
			q.Set("sslmode", "verify-full")
		} else {
			q.Set("sslmode", "disable")
		}
		u.RawQuery = q.Encode()
		driver, dsn = "pgx", u.String()
	case "dm8":
		// 达梦驱动按最后一个 @ 和首个冒号拆分凭据，不会自动解码标准 URL 用户信息。
		q := url.Values{}
		q.Set("socketTimeout", strconv.Itoa(int(ioTimeout/time.Second)))
		q.Set("autoCommit", "true")
		if item.Database != "" {
			q.Set("schema", item.Database)
		}
		driver, dsn = "dm", "dm://"+item.Username+":"+password+"@"+address+"?"+q.Encode()
	default:
		if cleanup != nil {
			cleanup()
		}
		return nil, errors.New("不支持的数据库类型")
	}
	var db *sql.DB
	var err error
	if item.Driver == "postgresql" && item.SSHEnabled {
		var config *pgx.ConnConfig
		config, err = pgx.ParseConfig(dsn)
		if err == nil {
			config.LookupFunc = func(context.Context, string) ([]string, error) { return []string{"127.0.0.1"}, nil }
			db = sql.OpenDB(stdlib.GetConnector(*config))
		}
	} else {
		db, err = sql.Open(driver, dsn)
	}
	if err != nil {
		if cleanup != nil {
			cleanup()
		}
		return nil, err
	}
	db.SetMaxOpenConns(2)
	db.SetMaxIdleConns(0)
	return &databaseHandle{DB: db, cleanup: cleanup}, nil
}

func databaseError(w http.ResponseWriter, err error, password string) {
	if errors.Is(err, errSchemaMissing) {
		fail(w, 400, errSchemaMissing.Error())
		return
	}
	fail(w, 400, "数据库操作失败："+databaseErrorText(err, password))
}

// databaseErrorText 去除错误中的数据库密码并限制长度，可写入任务日志。
func databaseErrorText(err error, password string) string {
	message := err.Error()
	if password != "" {
		message = strings.ReplaceAll(message, password, "***")
		message = strings.ReplaceAll(message, url.QueryEscape(password), "***")
		message = strings.ReplaceAll(message, url.PathEscape(password), "***")
	}
	if len(message) > 500 {
		message = strings.ToValidUTF8(message[:500], "")
	}
	return message
}

func (a *App) databaseTest(w http.ResponseWriter, r *http.Request) {
	item, password, ok := a.databaseConnection(w, r, false)
	if !ok {
		return
	}
	db, err := a.openDatabase(r.Context(), item, password)
	if err != nil {
		databaseError(w, err, password)
		return
	}
	defer db.Close()
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()
	if err = db.PingContext(ctx); err != nil {
		databaseError(w, err, password)
		return
	}
	writeJSON(w, 200, map[string]bool{"ok": true})
}

func databasePlaceholder(driver string, index int) string {
	if driver == "postgresql" {
		return "$" + strconv.Itoa(index)
	}
	if driver == "dm8" {
		return ":" + strconv.Itoa(index)
	}
	return "?"
}
func databaseIdentifier(value, driver string) (string, error) {
	if value == "" || len(value) > 256 || strings.ContainsAny(value, "\x00\r\n") {
		return "", errors.New("数据库标识无效")
	}
	quote := `"`
	if driver == "mysql" {
		quote = "`"
	}
	return quote + strings.ReplaceAll(value, quote, quote+quote) + quote, nil
}
func databaseTableName(schema, table, driver string) (string, error) {
	s, err := databaseIdentifier(schema, driver)
	if err != nil {
		return "", err
	}
	t, err := databaseIdentifier(table, driver)
	if err != nil {
		return "", err
	}
	return s + "." + t, nil
}

func (a *App) databaseTables(w http.ResponseWriter, r *http.Request) {
	item, password, ok := a.databaseConnection(w, r, false)
	if !ok {
		return
	}
	db, err := a.openDatabase(r.Context(), item, password)
	if err != nil {
		databaseError(w, err, password)
		return
	}
	defer db.Close()
	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	defer cancel()
	query := ""
	switch item.Driver {
	case "mysql":
		query = `SELECT TABLE_SCHEMA,TABLE_NAME,COALESCE(TABLE_COMMENT,''),TABLE_ROWS FROM information_schema.tables WHERE TABLE_TYPE='BASE TABLE' AND TABLE_SCHEMA NOT IN ('information_schema','performance_schema','mysql','sys') ORDER BY TABLE_SCHEMA,TABLE_NAME`
	case "postgresql":
		query = `SELECT t.table_schema,t.table_name,COALESCE(obj_description(c.oid,'pg_class'),''),CASE WHEN c.reltuples < 0 THEN NULL ELSE c.reltuples::bigint END FROM information_schema.tables t JOIN pg_namespace n ON n.nspname=t.table_schema JOIN pg_class c ON c.relnamespace=n.oid AND c.relname=t.table_name WHERE t.table_type='BASE TABLE' AND t.table_schema NOT IN ('pg_catalog','information_schema') AND t.table_schema NOT LIKE 'pg_toast%' ORDER BY t.table_schema,t.table_name`
	case "dm8":
		query = `SELECT t.OWNER,t.TABLE_NAME,COALESCE(c.COMMENTS,''),t.NUM_ROWS FROM ALL_TABLES t LEFT JOIN ALL_TAB_COMMENTS c ON c.OWNER=t.OWNER AND c.TABLE_NAME=t.TABLE_NAME WHERE t.OWNER NOT IN ('SYS','SYSTEM','SYSAUDITOR','SYSDBA') OR t.OWNER=USER ORDER BY t.OWNER,t.TABLE_NAME`
	}
	rows, err := db.QueryContext(ctx, query)
	if err != nil {
		databaseError(w, err, password)
		return
	}
	defer rows.Close()
	type table struct {
		Schema        string `json:"schema"`        // 表所属模式
		Name          string `json:"name"`          // 表名称
		Comment       string `json:"comment"`       // 表注释
		EstimatedRows *int64 `json:"estimatedRows"` // 数据库统计行数；未采集时为空，不执行全表计数
	}
	items := []table{}
	for rows.Next() {
		var t table
		if err = rows.Scan(&t.Schema, &t.Name, &t.Comment, &t.EstimatedRows); err != nil {
			databaseError(w, err, password)
			return
		}
		if t.EstimatedRows != nil && *t.EstimatedRows < 0 {
			t.EstimatedRows = nil
		}
		items = append(items, t)
		if len(items) >= 10000 {
			break
		}
	}
	if err = rows.Err(); err != nil {
		databaseError(w, err, password)
		return
	}
	writeJSON(w, 200, items)
}

func databaseColumns(ctx context.Context, db *sql.DB, item DatabaseConnection, schema, table string) ([]databaseColumn, error) {
	if _, err := databaseTableName(schema, table, item.Driver); err != nil {
		return nil, err
	}
	var query string
	switch item.Driver {
	case "mysql":
		query = `SELECT COLUMN_NAME,COLUMN_TYPE,IS_NULLABLE,COALESCE(COLUMN_DEFAULT,''),COALESCE(COLUMN_COMMENT,''),CASE WHEN COLUMN_KEY='PRI' THEN 1 ELSE 0 END,CASE WHEN EXTRA LIKE '%auto_increment%' OR EXTRA LIKE '%VIRTUAL GENERATED%' OR EXTRA LIKE '%STORED GENERATED%' THEN 1 ELSE 0 END FROM information_schema.columns WHERE TABLE_SCHEMA=? AND TABLE_NAME=? ORDER BY ORDINAL_POSITION`
	case "postgresql":
		query = `SELECT c.column_name,c.data_type,c.is_nullable,COALESCE(c.column_default,''),COALESCE(pg_catalog.col_description(to_regclass(quote_ident(c.table_schema)||'.'||quote_ident(c.table_name))::oid,c.ordinal_position),''),CASE WHEN EXISTS(SELECT 1 FROM information_schema.table_constraints t JOIN information_schema.key_column_usage k ON k.constraint_name=t.constraint_name AND k.constraint_schema=t.constraint_schema AND k.table_name=t.table_name WHERE t.constraint_type='PRIMARY KEY' AND t.table_schema=c.table_schema AND t.table_name=c.table_name AND k.column_name=c.column_name) THEN 1 ELSE 0 END,CASE WHEN c.is_identity='YES' OR c.is_generated='ALWAYS' OR COALESCE(c.column_default,'') LIKE 'nextval(%' THEN 1 ELSE 0 END FROM information_schema.columns c WHERE c.table_schema=$1 AND c.table_name=$2 ORDER BY c.ordinal_position`
	case "dm8":
		query = `SELECT c.COLUMN_NAME,c.DATA_TYPE,CASE WHEN c.NULLABLE='Y' THEN 'YES' ELSE 'NO' END,COALESCE(c.DATA_DEFAULT,''),COALESCE(m.COMMENTS,''),CASE WHEN EXISTS(SELECT 1 FROM ALL_CONSTRAINTS k JOIN ALL_CONS_COLUMNS x ON x.OWNER=k.OWNER AND x.CONSTRAINT_NAME=k.CONSTRAINT_NAME WHERE k.CONSTRAINT_TYPE='P' AND k.OWNER=c.OWNER AND k.TABLE_NAME=c.TABLE_NAME AND x.COLUMN_NAME=c.COLUMN_NAME) THEN 1 ELSE 0 END,0 FROM ALL_TAB_COLUMNS c LEFT JOIN ALL_COL_COMMENTS m ON m.OWNER=c.OWNER AND m.TABLE_NAME=c.TABLE_NAME AND m.COLUMN_NAME=c.COLUMN_NAME WHERE c.OWNER=:1 AND c.TABLE_NAME=:2 ORDER BY c.COLUMN_ID`
	}
	rows, err := db.QueryContext(ctx, query, schema, table)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	columns := []databaseColumn{}
	for rows.Next() {
		var c databaseColumn
		var nullable string
		var primary, generated int
		if err = rows.Scan(&c.Name, &c.Type, &nullable, &c.Default, &c.Comment, &primary, &generated); err != nil {
			return nil, err
		}
		c.Nullable = strings.EqualFold(nullable, "YES")
		c.Primary = primary != 0
		c.Generated = generated != 0
		t := strings.ToLower(c.Type)
		c.Binary = strings.Contains(t, "blob") || strings.Contains(t, "binary") || t == "bytea" || t == "image" || t == "raw"
		columns = append(columns, c)
	}
	if err = rows.Err(); err != nil {
		return nil, err
	}
	if len(columns) == 0 {
		return nil, errors.New("未找到表字段或没有权限")
	}
	return columns, nil
}

func (a *App) databaseColumnList(w http.ResponseWriter, r *http.Request) {
	item, password, ok := a.databaseConnection(w, r, false)
	if !ok {
		return
	}
	db, err := a.openDatabase(r.Context(), item, password)
	if err != nil {
		databaseError(w, err, password)
		return
	}
	defer db.Close()
	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	defer cancel()
	columns, err := databaseColumns(ctx, db.DB, item, r.URL.Query().Get("schema"), r.URL.Query().Get("table"))
	if err != nil {
		databaseError(w, err, password)
		return
	}
	writeJSON(w, 200, columns)
}

type databaseTableRequest struct {
	Schema       string `json:"schema"`
	Table        string `json:"table"`
	Page         int    `json:"page"`
	PageSize     int    `json:"pageSize"`
	FilterColumn string `json:"filterColumn"` // 精确筛选的字段名
	FilterValue  string `json:"filterValue"`  // 精确筛选值，始终作为 SQL 参数
	FilterNull   bool   `json:"filterNull"`   // 筛选 SQL NULL
}

func databaseRowsResult(rows *sql.Rows, max int) ([]string, [][]any, bool, error) {
	columns, err := rows.Columns()
	if err != nil {
		return nil, nil, false, err
	}
	data := [][]any{}
	truncated := false
	bytesTotal := 0
	for rows.Next() {
		if len(data) >= max {
			truncated = true
			break
		}
		values := make([]any, len(columns))
		destinations := make([]any, len(columns))
		for i := range values {
			destinations[i] = &values[i]
		}
		if err = rows.Scan(destinations...); err != nil {
			return nil, nil, false, err
		}
		for i, value := range values {
			switch v := value.(type) {
			case []byte:
				if utf8.Valid(v) {
					values[i] = string(v)
				} else {
					values[i] = "base64:" + base64.StdEncoding.EncodeToString(v)
				}
			case int64:
				values[i] = strconv.FormatInt(v, 10)
			case time.Time:
				values[i] = v.Format(time.RFC3339Nano)
			}
			if s, ok := values[i].(string); ok {
				bytesTotal += len(s)
				if len(s) > 1<<20 || bytesTotal > 8<<20 {
					return nil, nil, false, errors.New("结果数据过大，请缩小查询范围")
				}
			}
		}
		data = append(data, values)
	}
	return columns, data, truncated, rows.Err()
}

func (a *App) databaseRows(w http.ResponseWriter, r *http.Request) {
	item, password, ok := a.databaseConnection(w, r, false)
	if !ok {
		return
	}
	var in databaseTableRequest
	if !decode(w, r, &in) {
		return
	}
	if in.Page < 1 {
		in.Page = 1
	}
	if in.PageSize < 1 || in.PageSize > 100 {
		in.PageSize = 50
	}
	if in.Page > 100000 {
		fail(w, 400, "页码过大")
		return
	}
	qualified, err := databaseTableName(in.Schema, in.Table, item.Driver)
	if err != nil {
		databaseError(w, err, password)
		return
	}
	db, err := a.openDatabase(r.Context(), item, password)
	if err != nil {
		databaseError(w, err, password)
		return
	}
	defer db.Close()
	ctx, cancel := context.WithTimeout(r.Context(), 45*time.Second)
	defer cancel()
	columns, err := databaseColumns(ctx, db.DB, item, in.Schema, in.Table)
	if err != nil {
		databaseError(w, err, password)
		return
	}
	order := []string{}
	for _, col := range columns {
		if col.Primary {
			name, _ := databaseIdentifier(col.Name, item.Driver)
			order = append(order, name)
		}
	}
	query := "SELECT * FROM " + qualified
	args := []any{}
	if in.FilterColumn != "" {
		valid := false
		for _, column := range columns {
			if column.Name == in.FilterColumn && !column.Binary {
				valid = true
				break
			}
		}
		if !valid || len(in.FilterValue) > 1000 {
			fail(w, 400, "筛选字段或筛选值无效")
			return
		}
		name, _ := databaseIdentifier(in.FilterColumn, item.Driver)
		if in.FilterNull {
			query += " WHERE " + name + " IS NULL"
		} else {
			query += " WHERE " + name + "=" + databasePlaceholder(item.Driver, 1)
			args = append(args, in.FilterValue)
		}
	}
	if len(order) > 0 {
		query += " ORDER BY " + strings.Join(order, ",")
	}
	offset := (in.Page - 1) * in.PageSize
	if item.Driver == "dm8" {
		query += fmt.Sprintf(" OFFSET %d ROWS FETCH NEXT %d ROWS ONLY", offset, in.PageSize+1)
	} else {
		query += fmt.Sprintf(" LIMIT %d OFFSET %d", in.PageSize+1, offset)
	}
	rows, err := db.QueryContext(ctx, query, args...)
	if err != nil {
		databaseError(w, err, password)
		return
	}
	defer rows.Close()
	_, data, more, err := databaseRowsResult(rows, in.PageSize)
	if err != nil {
		databaseError(w, err, password)
		return
	}
	writeJSON(w, 200, map[string]any{"columns": columns, "rows": data, "page": in.Page, "pageSize": in.PageSize, "more": more})
}

type databaseChange struct {
	Kind     string         `json:"kind"`
	Values   map[string]any `json:"values"`
	Original map[string]any `json:"original"`
}

type databaseMutationRequest struct {
	Schema    string           `json:"schema"`
	Table     string           `json:"table"`
	Changes   []databaseChange `json:"changes"`
	Confirmed bool             `json:"confirmed"`
}

type databaseStatement struct {
	SQL  string `json:"sql"`
	Args []any  `json:"args"`
}

func databaseMutationPlan(item DatabaseConnection, schema, table string, columns []databaseColumn, changes []databaseChange) ([]databaseStatement, error) {
	qualified, err := databaseTableName(schema, table, item.Driver)
	if err != nil {
		return nil, err
	}
	byName := map[string]databaseColumn{}
	primary := []string{}
	for _, col := range columns {
		byName[col.Name] = col
		if col.Primary {
			primary = append(primary, col.Name)
		}
	}
	plan := make([]databaseStatement, 0, len(changes))
	for _, change := range changes {
		if change.Kind != "insert" && change.Kind != "update" && change.Kind != "delete" {
			return nil, errors.New("未知的数据修改类型")
		}
		keys := make([]string, 0, len(change.Values))
		for key, value := range change.Values {
			col, exists := byName[key]
			if !exists || col.Binary || col.Generated || (change.Kind == "update" && col.Primary) || !databaseScalar(value) {
				return nil, errors.New("字段不存在、不可编辑或值类型不支持")
			}
			keys = append(keys, key)
		}
		sort.Strings(keys)
		args := []any{}
		bind := func(value any) string { args = append(args, value); return databasePlaceholder(item.Driver, len(args)) }
		query := ""
		if change.Kind == "insert" {
			if len(keys) == 0 {
				return nil, errors.New("新增记录至少需要填写一个字段")
			}
			names, values := []string{}, []string{}
			for _, key := range keys {
				name, _ := databaseIdentifier(key, item.Driver)
				names = append(names, name)
				values = append(values, bind(change.Values[key]))
			}
			query = "INSERT INTO " + qualified + " (" + strings.Join(names, ",") + ") VALUES (" + strings.Join(values, ",") + ")"
		} else {
			if len(primary) == 0 {
				return nil, errors.New("表没有主键，不能通过网格修改或删除")
			}
			if change.Kind == "update" && len(keys) == 0 {
				return nil, errors.New("没有需要修改的字段")
			}
			sets := []string{}
			for _, key := range keys {
				name, _ := databaseIdentifier(key, item.Driver)
				sets = append(sets, name+"="+bind(change.Values[key]))
			}
			if change.Kind == "update" {
				query = "UPDATE " + qualified + " SET " + strings.Join(sets, ",")
			} else {
				query = "DELETE FROM " + qualified
			}
			where := []string{}
			checks := append([]string{}, primary...)
			if change.Kind == "update" {
				checks = append(checks, keys...)
			}
			for _, key := range checks {
				value, exists := change.Original[key]
				if !exists || !databaseScalar(value) {
					return nil, errors.New("缺少主键或修改前的字段值，请刷新后重试")
				}
				name, _ := databaseIdentifier(key, item.Driver)
				if value == nil {
					where = append(where, name+" IS NULL")
				} else {
					where = append(where, name+"="+bind(value))
				}
			}
			query += " WHERE " + strings.Join(where, " AND ")
		}
		plan = append(plan, databaseStatement{SQL: query, Args: args})
	}
	return plan, nil
}

func (a *App) databasePreview(w http.ResponseWriter, r *http.Request) {
	item, password, ok := a.databaseConnection(w, r, true)
	if !ok {
		return
	}
	var in databaseMutationRequest
	if !decode(w, r, &in) {
		return
	}
	if len(in.Changes) == 0 || len(in.Changes) > 100 {
		fail(w, 400, "请提供 1 至 100 条数据修改")
		return
	}
	db, err := a.openDatabase(r.Context(), item, password)
	if err != nil {
		databaseError(w, err, password)
		return
	}
	defer db.Close()
	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	defer cancel()
	columns, err := databaseColumns(ctx, db.DB, item, in.Schema, in.Table)
	if err != nil {
		databaseError(w, err, password)
		return
	}
	plan, err := databaseMutationPlan(item, in.Schema, in.Table, columns, in.Changes)
	if err != nil {
		databaseError(w, err, password)
		return
	}
	writeJSON(w, 200, plan)
}

func (a *App) databaseChanges(w http.ResponseWriter, r *http.Request) {
	item, password, ok := a.databaseConnection(w, r, true)
	if !ok {
		return
	}
	var in databaseMutationRequest
	if !decode(w, r, &in) {
		return
	}
	if !in.Confirmed || len(in.Changes) == 0 || len(in.Changes) > 100 {
		fail(w, 400, "请确认 1 至 100 条数据修改")
		return
	}
	db, err := a.openDatabase(r.Context(), item, password)
	if err != nil {
		databaseError(w, err, password)
		return
	}
	defer db.Close()
	ctx, cancel := context.WithTimeout(r.Context(), 60*time.Second)
	defer cancel()
	columns, err := databaseColumns(ctx, db.DB, item, in.Schema, in.Table)
	if err != nil {
		databaseError(w, err, password)
		return
	}
	if item.Driver == "mysql" {
		var engine sql.NullString
		if err = db.QueryRowContext(ctx, `SELECT ENGINE FROM information_schema.tables WHERE TABLE_SCHEMA=? AND TABLE_NAME=? AND TABLE_TYPE='BASE TABLE'`, in.Schema, in.Table).Scan(&engine); err != nil {
			databaseError(w, err, password)
			return
		}
		if !engine.Valid || !strings.EqualFold(engine.String, "InnoDB") {
			fail(w, 400, "网格批量编辑仅支持 InnoDB 事务表；其他引擎请在 SQL 编辑器中操作")
			return
		}
	}
	plan, err := databaseMutationPlan(item, in.Schema, in.Table, columns, in.Changes)
	if err != nil {
		databaseError(w, err, password)
		return
	}
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		databaseError(w, err, password)
		return
	}
	defer tx.Rollback()
	for _, statement := range plan {
		result, e := tx.ExecContext(ctx, statement.SQL, statement.Args...)
		if e != nil {
			databaseError(w, e, password)
			return
		}
		affected, e := result.RowsAffected()
		if e != nil || affected != 1 {
			fail(w, 409, "数据已变化或影响行数不为 1，整批修改已回滚，请刷新后重试")
			return
		}
	}
	a.store.mu.RLock()
	currentRevision := ""
	for _, current := range a.store.state.Databases {
		if current.ID == item.ID {
			currentRevision = current.Revision
			break
		}
	}
	a.store.mu.RUnlock()
	if currentRevision != item.Revision {
		fail(w, 409, "数据库连接配置已变化，本批修改已回滚")
		return
	}
	err = tx.Commit()
	if err != nil {
		fail(w, 500, "数据库事务提交结果未确认，请刷新核对数据，不能直接重复提交")
		return
	}
	writeJSON(w, 200, map[string]int{"affected": len(in.Changes)})
}
func databaseScalar(v any) bool {
	switch v.(type) {
	case nil, string, bool, float64:
		return true
	}
	return false
}

type databaseSQLInput struct {
	SQL       string `json:"sql"`
	Mode      string `json:"mode"`
	Schema    string `json:"schema"`
	Confirmed bool   `json:"confirmed"`
}

func (a *App) databaseSQL(w http.ResponseWriter, r *http.Request) {
	item, password, ok := a.databaseConnection(w, r, true)
	if !ok {
		return
	}
	var in databaseSQLInput
	if !decode(w, r, &in) {
		return
	}
	if !in.Confirmed || strings.TrimSpace(in.SQL) == "" || len(in.SQL) > 100000 || (in.Mode != "query" && in.Mode != "execute" && in.Mode != "auto") {
		fail(w, 400, "请确认 SQL 内容与执行方式")
		return
	}
	db, err := a.openDatabase(r.Context(), item, password)
	if err != nil {
		databaseError(w, err, password)
		return
	}
	defer db.Close()
	ctx, cancel := context.WithTimeout(r.Context(), 60*time.Second)
	defer cancel()
	databaseSQLResult(ctx, w, db.DB, item.Driver, password, in)
}

const (
	maxSQLStatements = 500
	maxSQLResultSets = 20
)

// databaseSQLResult 按数据库方言拆分脚本并在同一连接上先切换模式，再逐条执行。
// 避免达梦 DM8 等默认按单条解析的驱动直接执行多语句脚本时报错。
func databaseSQLResult(ctx context.Context, w http.ResponseWriter, db *sql.DB, driver, password string, in databaseSQLInput) {
	statements, err := splitSQLScript(in.SQL, driver)
	if err != nil {
		fail(w, 400, err.Error())
		return
	}
	if len(statements) == 0 {
		fail(w, 400, "没有可执行的 SQL 语句")
		return
	}
	if len(statements) > maxSQLStatements {
		fail(w, 400, fmt.Sprintf("单次最多执行 %d 条 SQL 语句，请分批执行", maxSQLStatements))
		return
	}
	if in.Mode == "query" && len(statements) != 1 {
		fail(w, 400, "查询模式仅支持执行单条语句")
		return
	}
	conn, err := databaseSQLConnection(ctx, db, driver, in.Schema)
	if err != nil {
		databaseError(w, err, password)
		return
	}
	defer conn.Close()
	if in.Mode == "execute" {
		var affected int64
		for i, statement := range statements {
			result, execErr := conn.ExecContext(ctx, statement)
			if execErr != nil {
				writeSQLStatementError(w, len(statements), i, execErr, password)
				return
			}
			if n, affErr := result.RowsAffected(); affErr == nil {
				affected += n
			}
		}
		writeJSON(w, 200, map[string]any{"affected": affected, "statements": len(statements)})
		return
	}
	if in.Mode == "auto" {
		results := []map[string]any{}
		var affected int64
		hasAffected := false
		for i, statement := range statements {
			if isSQLResultStatement(statement, driver) {
				sets, tooMany, queryErr := querySQLStatement(ctx, conn, statement, maxSQLResultSets-len(results))
				if queryErr != nil {
					writeSQLStatementError(w, len(statements), i, queryErr, password)
					return
				}
				if tooMany {
					fail(w, 400, fmt.Sprintf("第 %d 条语句返回结果集过多，前 %d 条已执行，请核对后再操作", i+1, i))
					return
				}
				results = append(results, sets...)
				continue
			}
			result, execErr := conn.ExecContext(ctx, statement)
			if execErr != nil {
				writeSQLStatementError(w, len(statements), i, execErr, password)
				return
			}
			if n, affErr := result.RowsAffected(); affErr == nil {
				hasAffected = true
				affected += n
			}
		}
		payload := map[string]any{"results": results, "statements": len(statements)}
		if hasAffected {
			payload["affected"] = affected
		}
		writeJSON(w, 200, payload)
		return
	}
	rows, err := conn.QueryContext(ctx, statements[0])
	if err != nil {
		databaseError(w, err, password)
		return
	}
	defer rows.Close()
	columns, data, truncated, err := databaseRowsResult(rows, 1000)
	if err != nil {
		databaseError(w, err, password)
		return
	}
	writeJSON(w, 200, map[string]any{"columns": columns, "rows": data, "truncated": truncated})
}

// querySQLStatement 执行可能返回结果集的单条语句，仅对实际包含列的结果集占用数量配额。
func querySQLStatement(ctx context.Context, conn *sql.Conn, statement string, remaining int) ([]map[string]any, bool, error) {
	rows, err := conn.QueryContext(ctx, statement)
	if err != nil {
		return nil, false, err
	}
	defer rows.Close()
	sets := []map[string]any{}
	for {
		columns, data, truncated, readErr := databaseRowsResult(rows, 1000)
		if readErr != nil {
			return nil, false, readErr
		}
		if len(columns) > 0 {
			if len(sets) >= remaining {
				return nil, true, nil
			}
			sets = append(sets, map[string]any{"columns": columns, "rows": data, "truncated": truncated})
		}
		if truncated || !rows.NextResultSet() {
			break
		}
	}
	if err = rows.Err(); err != nil {
		return nil, false, err
	}
	return sets, false, nil
}

// writeSQLStatementError 保留单条失败的原有报错格式，多条脚本失败时明确提示已执行条数并脱敏密码。
func writeSQLStatementError(w http.ResponseWriter, total, index int, err error, password string) {
	if total <= 1 {
		databaseError(w, err, password)
		return
	}
	fail(w, 400, fmt.Sprintf("第 %d 条语句执行失败（前 %d 条已执行）：%s", index+1, index, databaseErrorText(err, password)))
}

// databaseSQLConnection 确保模式切换与后续读写始终使用同一物理连接。
func databaseSQLConnection(ctx context.Context, db *sql.DB, driver, schema string) (*sql.Conn, error) {
	conn, err := db.Conn(ctx)
	if err != nil {
		return nil, err
	}
	if schema != "" {
		if err = selectDatabaseSchema(ctx, conn, driver, schema); err != nil {
			conn.Close()
			return nil, err
		}
	}
	return conn, nil
}
