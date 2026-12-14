// 作者：Lethe；创建日期：2026-11-05。
package app

import (
	"context"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"testing"
	"time"
)

// 集成测试需要可写的临时数据库，未设置环境变量时跳过，不连接任何真实业务库：
// AUTOSHIP_TEST_MYSQL=mysql://用户:密码@主机:端口/测试库
// AUTOSHIP_TEST_PG=postgres://用户:密码@主机:端口/测试库
type integrationDB struct {
	app      *App
	item     DatabaseConnection
	password string
	schema   string
}

func openIntegrationDB(t *testing.T, env, driver string) *integrationDB {
	t.Helper()
	raw := os.Getenv(env)
	if raw == "" {
		t.Skip("未设置 " + env + "，跳过真实数据库集成测试")
	}
	u, err := url.Parse(raw)
	if err != nil {
		t.Fatal(err)
	}
	port, _ := strconv.Atoi(u.Port())
	password, _ := u.User.Password()
	a := testApp(t)
	item := addReleaseConnection(t, a, DatabaseConnection{Name: "集成测试", Driver: driver, ReleaseLinked: true})
	item.Host, item.Port, item.Username, item.Database = u.Hostname(), port, u.User.Username(), u.Path[1:]
	secret, _ := a.store.encrypt(Credentials{Password: password})
	item.Secret = secret
	a.store.mu.Lock()
	a.store.state.Databases[len(a.store.state.Databases)-1] = item
	a.store.state.Users = append(a.store.state.Users, User{ID: "op", Username: "op", Role: "operator"})
	a.store.mu.Unlock()
	if err := a.importLegacyAccount(User{ID: "op", Username: "op", Role: "operator"}); err != nil {
		t.Fatal(err)
	}
	schema := item.Database
	if driver == "postgresql" {
		schema = "public"
	}
	return &integrationDB{app: a, item: item, password: password, schema: schema}
}

func (d *integrationDB) exec(t *testing.T, statements ...string) {
	t.Helper()
	ctx := context.Background()
	db, err := d.app.openDatabase(ctx, d.item, d.password)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	conn, err := db.Conn(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	if err = selectDatabaseSchema(ctx, conn, d.item.Driver, d.schema); err != nil {
		t.Fatal(err)
	}
	for _, statement := range statements {
		if _, err = conn.ExecContext(ctx, statement); err != nil {
			t.Fatalf("%s：%v", statement, err)
		}
	}
}

func (d *integrationDB) scalar(t *testing.T, query string) string {
	t.Helper()
	ctx := context.Background()
	db, err := d.app.openDatabase(ctx, d.item, d.password)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	conn, err := db.Conn(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	if err = selectDatabaseSchema(ctx, conn, d.item.Driver, d.schema); err != nil {
		t.Fatal(err)
	}
	var value string
	if err = conn.QueryRowContext(ctx, query).Scan(&value); err != nil {
		t.Fatalf("%s：%v", query, err)
	}
	return value
}

// newTask 按提交流程生成任务并保存脚本，模拟操作员在发布中附带变更。
func (d *integrationDB) newTask(t *testing.T, script, rollback string, tables ...string) Task {
	t.Helper()
	refs := []sqlTableRef{}
	for _, table := range tables {
		refs = append(refs, sqlTableRef{Table: table})
	}
	in := &releaseDatabaseInput{ConnectionID: d.item.ID, Revision: d.item.Revision, Schema: d.schema, Phase: "before", SQL: script, RollbackSQL: rollback, Tables: refs, NoBackup: len(refs) == 0, Confirmed: true}
	rd, sqlText, rollbackText, err := d.app.prepareReleaseDatabase(context.Background(), User{ID: "op", Role: "operator"}, in)
	if err != nil {
		t.Fatal(err)
	}
	task := Task{ID: newID(), Kind: "jar", Status: "running", ActorID: "op", Created: time.Now(), Database: rd}
	if err = d.app.store.writeReleaseScripts(task.ID, sqlText, rollbackText); err != nil {
		t.Fatal(err)
	}
	d.app.store.mu.Lock()
	d.app.store.state.Tasks = append(d.app.store.state.Tasks, task)
	d.app.store.mu.Unlock()
	return task
}

func (d *integrationDB) restore(t *testing.T, id string) *ReleaseDatabase {
	t.Helper()
	d.app.finish(id, "succeeded", "")
	setTestSession(d.app, "integration-op", "operator")
	cookie := &http.Cookie{Name: "autoship_session", Value: "integration-op"}
	if w := request(t, d.app, "POST", "/api/tasks/"+id+"/database/restore", map[string]bool{"confirmed": true}, cookie); w.Code != 202 {
		t.Fatal(w.Code, w.Body.String())
	}
	deadline := time.Now().Add(time.Minute)
	for time.Now().Before(deadline) {
		task, _ := d.app.task(id)
		if task.Database.RestoreStatus != "running" {
			return task.Database
		}
		time.Sleep(100 * time.Millisecond)
	}
	t.Fatal("恢复超时")
	return nil
}

func runReleaseDatabaseIntegration(t *testing.T, d *integrationDB) {
	driver := d.item.Driver
	idColumn := map[string]string{"mysql": "id INT AUTO_INCREMENT PRIMARY KEY", "postgresql": "id INT GENERATED ALWAYS AS IDENTITY PRIMARY KEY"}[driver]
	d.exec(t, "DROP TABLE IF EXISTS order_item", "DROP TABLE IF EXISTS member",
		"CREATE TABLE member ("+idColumn+", name VARCHAR(50) NOT NULL, score INT NOT NULL, doubled INT GENERATED ALWAYS AS (score*2) STORED)",
		"CREATE TABLE order_item (id INT PRIMARY KEY, member_id INT NOT NULL REFERENCES member(id), amount INT NOT NULL)",
		"INSERT INTO member (name, score) VALUES ('甲', 10), ('乙', 20), ('丙', 30)",
		"INSERT INTO order_item VALUES (1, 1, 100), (2, 2, 200)")
	if driver == "mysql" {
		d.exec(t, "ALTER TABLE order_item ADD CONSTRAINT fk_member FOREIGN KEY (member_id) REFERENCES member(id)")
	}

	// 成功变更：结构与数据都改变，然后按备份恢复数据，回滚脚本撤销新增字段。
	task := d.newTask(t, "ALTER TABLE member ADD COLUMN level INT NOT NULL DEFAULT 1;\nUPDATE member SET score = score + 5;\nDELETE FROM order_item WHERE id = 2;", "ALTER TABLE member DROP COLUMN level;", "member", "order_item")
	if err := d.app.runReleaseDatabase(task); err != nil {
		t.Fatal(err)
	}
	got, _ := d.app.task(task.ID)
	if got.Database.Status != "succeeded" || got.Database.Executed != 3 || len(got.Database.Backups) != 2 || got.Database.Backups[0].Rows != 3 || got.Database.Backups[1].Rows != 2 {
		t.Fatalf("执行结果 %+v", got.Database)
	}
	if v := d.scalar(t, "SELECT SUM(score) FROM member"); v != "75" {
		t.Fatal("变更未生效：", v)
	}
	if restored := d.restore(t, task.ID); restored.RestoreStatus != "succeeded" {
		t.Fatalf("恢复失败 %+v", restored)
	}
	if v := d.scalar(t, "SELECT SUM(score) FROM member"); v != "60" {
		t.Fatal("数据未恢复：", v)
	}
	if v := d.scalar(t, "SELECT SUM(doubled) FROM member"); v != "120" {
		t.Fatal("生成列未重新计算：", v)
	}
	if v := d.scalar(t, "SELECT COUNT(*) FROM order_item"); v != "2" {
		t.Fatal("被删除的行未恢复：", v)
	}
	if v := d.scalar(t, "SELECT COUNT(*) FROM information_schema.columns WHERE table_name='member' AND column_name='level'"); v != "0" {
		t.Fatal("回滚脚本未撤销新增字段")
	}
	d.exec(t, "INSERT INTO member (name, score) VALUES ('丁', 40)")
	if v := d.scalar(t, "SELECT MAX(id) FROM member"); v != "4" {
		t.Fatal("恢复后自增序列异常：", v)
	}

	// 删除备份表后不能再恢复。
	setTestSession(d.app, "integration-admin", "admin")
	admin := &http.Cookie{Name: "autoship_session", Value: "integration-admin"}
	if w := request(t, d.app, "POST", "/api/tasks/"+task.ID+"/database/drop-backups", map[string]bool{"confirmed": true}, admin); w.Code != 200 {
		t.Fatal(w.Code, w.Body.String())
	}
	for _, backup := range got.Database.Backups {
		if v := d.scalar(t, "SELECT COUNT(*) FROM information_schema.tables WHERE table_name='"+backup.Backup+"'"); v != "0" {
			t.Fatal("备份表未删除：", backup.Backup)
		}
	}

	// 失败变更：PostgreSQL 整体回滚；MySQL 停在失败语句，前一条已生效。
	task = d.newTask(t, "UPDATE member SET score = 0;\nUPDATE missing_table SET a = 1;\nUPDATE member SET score = 99;", "", "member")
	if err := d.app.runReleaseDatabase(task); err == nil {
		t.Fatal("失败语句应返回错误")
	}
	got, _ = d.app.task(task.ID)
	want := map[string]string{"postgresql": "failed", "mysql": "partial"}[driver]
	wantSum := map[string]string{"postgresql": "100", "mysql": "0"}[driver]
	if got.Database.Status != want || d.scalar(t, "SELECT SUM(score) FROM member") != wantSum {
		t.Fatalf("失败处理不符合预期：%+v", got.Database)
	}
	if driver == "mysql" {
		if restored := d.restore(t, task.ID); restored.RestoreStatus != "succeeded" || d.scalar(t, "SELECT SUM(score) FROM member") != "100" {
			t.Fatalf("部分生效后恢复失败 %+v", restored)
		}
	}
	got, _ = d.app.task(task.ID)
	for _, backup := range got.Database.Backups {
		name, _ := databaseIdentifier(backup.Backup, driver)
		d.exec(t, "DROP TABLE "+name)
	}
	d.exec(t, "DROP TABLE IF EXISTS order_item", "DROP TABLE IF EXISTS member")
}

func TestReleaseDatabaseMySQLIntegration(t *testing.T) {
	runReleaseDatabaseIntegration(t, openIntegrationDB(t, "AUTOSHIP_TEST_MYSQL", "mysql"))
}

func TestReleaseDatabasePostgreSQLIntegration(t *testing.T) {
	runReleaseDatabaseIntegration(t, openIntegrationDB(t, "AUTOSHIP_TEST_PG", "postgresql"))
}
