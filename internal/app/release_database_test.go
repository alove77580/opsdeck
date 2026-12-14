// 作者：Lethe；创建日期：2026-11-05。
package app

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"strings"
	"testing"
	"time"
	"unicode/utf8"
)

func addReleaseConnection(t *testing.T, a *App, item DatabaseConnection) DatabaseConnection {
	t.Helper()
	secret, err := a.store.encrypt(Credentials{Password: "db-test-password"})
	if err != nil {
		t.Fatal(err)
	}
	item.ID, item.Revision, item.Secret = newID(), newID(), secret
	if item.Driver == "" {
		item.Driver = "mysql"
	}
	item.Host, item.Port, item.Username = "127.0.0.1", 1, "app"
	a.store.mu.Lock()
	a.store.state.Databases = append(a.store.state.Databases, item)
	a.store.mu.Unlock()
	return item
}

func TestReleaseDatabaseListAndPermissions(t *testing.T) {
	a := testApp(t)
	linked := addReleaseConnection(t, a, DatabaseConnection{Name: "已授权", ReleaseLinked: true})
	plain := addReleaseConnection(t, a, DatabaseConnection{Name: "未授权"})
	addReleaseConnection(t, a, DatabaseConnection{Name: "只读", ReadOnly: true, ReleaseLinked: true})
	names := func(role string) []string {
		setTestSession(a, "release-db-"+role, role)
		w := request(t, a, "GET", "/api/release-databases", nil, &http.Cookie{Name: "autoship_session", Value: "release-db-" + role})
		if w.Code != 200 {
			t.Fatal(role, w.Code, w.Body.String())
		}
		var items []releaseDatabaseOption
		if err := json.Unmarshal(w.Body.Bytes(), &items); err != nil {
			t.Fatal(err)
		}
		out := []string{}
		for _, item := range items {
			out = append(out, item.Name)
		}
		return out
	}
	if got := strings.Join(names("admin"), ","); got != "已授权,未授权" {
		t.Fatal("管理员应看到全部非只读连接：", got)
	}
	if got := strings.Join(names("operator"), ","); got != "已授权" {
		t.Fatal("操作员只能看到允许发布联动的连接：", got)
	}
	setTestSession(a, "release-db-viewer", "viewer")
	if w := request(t, a, "GET", "/api/release-databases", nil, &http.Cookie{Name: "autoship_session", Value: "release-db-viewer"}); w.Code != 403 {
		t.Fatal("只读账号不能使用发布联动", w.Code)
	}
	operator := User{ID: "op", Role: "operator"}
	if err := a.importLegacyAccount(operator); err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	base := releaseDatabaseInput{Phase: "before", Schema: "app", SQL: "UPDATE t SET a=1", Tables: []sqlTableRef{{Table: "t"}}, Confirmed: true}
	cases := []struct {
		name string
		edit func(*releaseDatabaseInput)
		code int
	}{
		{"操作员使用未授权连接", func(in *releaseDatabaseInput) { in.ConnectionID, in.Revision = plain.ID, plain.Revision }, 403},
		{"连接配置版本变化", func(in *releaseDatabaseInput) { in.Revision = "stale" }, 409},
		{"执行时机无效", func(in *releaseDatabaseInput) { in.Phase = "later" }, 400},
		{"未确认", func(in *releaseDatabaseInput) { in.Confirmed = false }, 400},
		{"没有可执行语句", func(in *releaseDatabaseInput) { in.SQL = "-- 只有注释" }, 400},
		{"未选择备份表也未声明不备份", func(in *releaseDatabaseInput) { in.Tables = nil }, 400},
		{"同时选择备份与不备份", func(in *releaseDatabaseInput) { in.NoBackup = true }, 400},
		{"脚本超过上限", func(in *releaseDatabaseInput) { in.SQL = strings.Repeat("x", releaseScriptLimit+1) }, 400},
		{"未选择库或模式", func(in *releaseDatabaseInput) { in.Schema = " " }, 400},
	}
	for _, c := range cases {
		in := base
		in.ConnectionID, in.Revision = linked.ID, linked.Revision
		c.edit(&in)
		_, _, _, err := a.prepareReleaseDatabase(ctx, operator, &in)
		var se *statusError
		if !errors.As(err, &se) || se.code != c.code {
			t.Fatalf("%s：期望 %d，得到 %v", c.name, c.code, err)
		}
	}
}

func TestReleaseDatabaseQueueRecheck(t *testing.T) {
	a := testApp(t)
	item := addReleaseConnection(t, a, DatabaseConnection{Name: "库", ReleaseLinked: true})
	a.store.mu.Lock()
	a.store.state.Users = append(a.store.state.Users, User{ID: "op", Username: "op", Role: "operator"})
	a.store.mu.Unlock()
	if err := a.importLegacyAccount(User{ID: "op", Username: "op", Role: "operator"}); err != nil {
		t.Fatal(err)
	}
	task := Task{ID: newID(), ActorID: "op", Database: &ReleaseDatabase{ConnectionID: item.ID, Revision: item.Revision, Driver: "mysql"}}
	if _, _, err := a.releaseDatabaseForTask(task); err != nil {
		t.Fatal("授权有效时应通过：", err)
	}
	a.store.mu.Lock()
	a.store.state.Databases[0].ReleaseLinked = false
	a.store.mu.Unlock()
	if _, _, err := a.releaseDatabaseForTask(task); err == nil {
		t.Fatal("排队期间取消发布联动授权后应拒绝执行")
	}
	a.store.mu.Lock()
	a.store.state.Databases[0].ReleaseLinked, a.store.state.Databases[0].Revision = true, newID()
	a.store.mu.Unlock()
	if _, _, err := a.releaseDatabaseForTask(task); err == nil || !strings.Contains(err.Error(), "配置已变化") {
		t.Fatal("连接配置变化后应拒绝执行：", err)
	}
}

func TestReleaseDatabaseTaskLifecycle(t *testing.T) {
	a := testApp(t)
	id := newID()
	a.store.mu.Lock()
	a.store.state.Tasks = []Task{{ID: id, Kind: "jar", Status: "running", Database: &ReleaseDatabase{ConnectionName: "库", Schema: "app", Status: "pending", Statements: 3}}}
	a.store.mu.Unlock()
	// 应用在数据库步骤之前失败时，数据库记录标为未执行。
	a.finish(id, "failed", "SSH 连接失败")
	got, err := a.task(id)
	if err != nil || got.Database.Status != "skipped" {
		t.Fatal("数据库步骤应标为未执行：", got.Database.Status, err)
	}
	// 工具重启时数据库步骤中断，结果未知，必须标为部分生效等待核对。
	a.setReleaseDatabase(id, func(d *ReleaseDatabase) { d.Status = "running" })
	s, err := OpenStore(a.store.dir)
	if err != nil {
		t.Fatal(err)
	}
	if d := s.state.Tasks[0].Database; d.Status != "partial" || !strings.Contains(d.Error, "重启") {
		t.Fatalf("重启后数据库状态 %+v", d)
	}
}

func TestReleaseDatabaseNotification(t *testing.T) {
	task := Task{Status: "succeeded", Database: &ReleaseDatabase{ConnectionName: "订单库", Schema: "shop", Status: "partial", Executed: 2, Statements: 5}}
	if !taskDatabaseFailed(task) {
		t.Fatal("部分生效应按失败通知")
	}
	if line := databaseNotificationLine(task.Database); !strings.Contains(line, "订单库 · shop · 部分生效，需核对（2/5 条）") {
		t.Fatal(line)
	}
	task.Database.Status = "succeeded"
	if taskDatabaseFailed(task) {
		t.Fatal("成功的数据库变更不应按失败通知")
	}
}

func TestReleaseScriptsAndBackupNames(t *testing.T) {
	a := testApp(t)
	id := newID()
	if err := a.store.writeReleaseScripts(id, "UPDATE a SET b=1;", ""); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(a.store.releaseScriptPath(id, true)); !os.IsNotExist(err) {
		t.Fatal("没有回滚脚本时不应创建空文件")
	}
	if text, err := a.store.readReleaseScript(id, false, sha256Text("UPDATE a SET b=1;")); err != nil || text != "UPDATE a SET b=1;" {
		t.Fatal(text, err)
	}
	if _, err := a.store.readReleaseScript(id, false, sha256Text("other")); err == nil {
		t.Fatal("摘要不一致时应拒绝执行")
	}
	a.store.removeReleaseScripts(id)
	if _, err := os.Stat(a.store.releaseScriptPath(id, false)); !os.IsNotExist(err) {
		t.Fatal("脚本文件未删除")
	}
	stamp := time.Date(2026, 11, 5, 15, 30, 0, 0, time.Local).Format("200601021504")
	for driver, limit := range map[string]int{"mysql": 64, "postgresql": 63, "dm8": 128} {
		for _, table := range []string{"user_info", strings.Repeat("长表名", 40), strings.Repeat("a", 200)} {
			name := releaseBackupName(table, stamp, driver)
			if len(name) > limit || !utf8.ValidString(name) || !strings.Contains(strings.ToLower(name), "__osbak_202611051530_") {
				t.Fatalf("%s 备份表名无效：%s（%d 字节）", driver, name, len(name))
			}
		}
	}
	if name := releaseBackupName("member", stamp, "dm8"); !strings.HasPrefix(name, "member__OSBAK_") {
		t.Fatal("达梦备份后缀应为大写：", name)
	}
}
