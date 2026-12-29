// 作者：Lethe；创建日期：2026-12-28。
package app

import (
	"context"
	"database/sql"
	"database/sql/driver"
	"encoding/json"
	"errors"
	"io"
	"net/http/httptest"
	"strings"
	"testing"
)

type sqlProbeCall struct {
	kind string
	sql  string
}

type sqlScriptProbe struct {
	calls    []sqlProbeCall
	affected int64
	failAt   int // 从 1 开始计数的语句（不含切库），等于 0 表示不失败
	failErr  error
}

func (p *sqlScriptProbe) Connect(context.Context) (driver.Conn, error) { return p, nil }
func (p *sqlScriptProbe) Driver() driver.Driver                        { return nil }
func (*sqlScriptProbe) Prepare(string) (driver.Stmt, error)            { return nil, errors.New("unused") }
func (*sqlScriptProbe) Close() error                                   { return nil }
func (*sqlScriptProbe) Begin() (driver.Tx, error)                      { return nil, errors.New("unused") }

func (p *sqlScriptProbe) ExecContext(_ context.Context, query string, _ []driver.NamedValue) (driver.Result, error) {
	p.calls = append(p.calls, sqlProbeCall{kind: "exec", sql: query})
	if len(p.calls) > 0 && p.failAt > 0 {
		nonSchema := 0
		for _, c := range p.calls {
			if !strings.Contains(c.sql, "SET SCHEMA") && !strings.HasPrefix(c.sql, "USE ") {
				nonSchema++
			}
		}
		if nonSchema == p.failAt {
			return nil, p.failErr
		}
	}
	return driver.RowsAffected(p.affected), nil
}

func (p *sqlScriptProbe) QueryContext(_ context.Context, query string, _ []driver.NamedValue) (driver.Rows, error) {
	p.calls = append(p.calls, sqlProbeCall{kind: "query", sql: query})
	if p.failAt > 0 {
		nonSchema := 0
		for _, c := range p.calls {
			if !strings.Contains(c.sql, "SET SCHEMA") && !strings.HasPrefix(c.sql, "USE ") {
				nonSchema++
			}
		}
		if nonSchema == p.failAt {
			return nil, p.failErr
		}
	}
	return &sqlProbeRows{col: "val", val: query}, nil
}

type sqlProbeRows struct {
	col  string
	val  string
	done bool
}

func (r *sqlProbeRows) Columns() []string { return []string{r.col} }
func (*sqlProbeRows) Close() error        { return nil }
func (r *sqlProbeRows) Next(values []driver.Value) error {
	if r.done {
		return io.EOF
	}
	r.done = true
	values[0] = r.val
	return nil
}

// 回归验证达梦 DM8 多语句建表、注释、索引与 COMMIT 脚本按单条拆分后逐条执行，且不触发 20 结果集上限。
func TestDatabaseSQLAutoSplitsDM8Script(t *testing.T) {
	const script = `-- 片区管理初始化脚本，作者：Lethe，创建日期：2026-12-28。
-- 在目标业务模式手工执行一次；不接入自动迁移，不修改任何现有业务表。
-- 主表与关联表整体事务维护，删除片区时先删除关联，历史营收按最新片区配置计算。

CREATE TABLE ECONOMY_AREA (
    ID VARCHAR(36) NOT NULL,
    AREA_NAME VARCHAR(400) NOT NULL,
    TENANT_ID VARCHAR(9) DEFAULT '0' NOT NULL,
    SYS_DEPT_CODE VARCHAR(36),
    SYS_ORG_CODE VARCHAR(100),
    CREATE_BY VARCHAR(100) NOT NULL,
    CREATE_TIME TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL,
    UPDATE_BY VARCHAR(100),
    UPDATE_TIME TIMESTAMP,
    CONSTRAINT PK_ECONOMY_AREA PRIMARY KEY (ID),
    CONSTRAINT UK_ECONOMY_AREA_NAME UNIQUE (TENANT_ID, AREA_NAME),
    CONSTRAINT UK_ECONOMY_AREA_TENANT UNIQUE (ID, TENANT_ID)
);

COMMENT ON TABLE ECONOMY_AREA IS '路衍经济片区配置，按当前配置汇总年度营收';
COMMENT ON COLUMN ECONOMY_AREA.ID IS '片区主键，由服务端生成';
COMMENT ON COLUMN ECONOMY_AREA.AREA_NAME IS '片区名称，接口最多100个字符，保存前去除首尾空白，同租户唯一';
COMMENT ON COLUMN ECONOMY_AREA.TENANT_ID IS '当前单一租户ID，由登录上下文确定，未分配租户时为0';
COMMENT ON COLUMN ECONOMY_AREA.SYS_DEPT_CODE IS '创建片区时所属机构ID，对应SYS_DEPART.ID，用于后管数据权限';
COMMENT ON COLUMN ECONOMY_AREA.SYS_ORG_CODE IS '创建片区时所属机构编码，用于保留机构归属';
COMMENT ON COLUMN ECONOMY_AREA.CREATE_BY IS '创建人的登录账号';
COMMENT ON COLUMN ECONOMY_AREA.CREATE_TIME IS '创建时间，大屏按创建时间及主键升序展示';
COMMENT ON COLUMN ECONOMY_AREA.UPDATE_BY IS '最近修改人的登录账号';
COMMENT ON COLUMN ECONOMY_AREA.UPDATE_TIME IS '最近修改时间';

CREATE INDEX IDX_ECONOMY_AREA_SCOPE ON ECONOMY_AREA (TENANT_ID, SYS_DEPT_CODE);
CREATE INDEX IDX_ECONOMY_AREA_ORDER ON ECONOMY_AREA (TENANT_ID, CREATE_TIME, ID);

CREATE TABLE ECONOMY_AREA_UNIT (
    AREA_ID VARCHAR(36) NOT NULL,
    TENANT_ID VARCHAR(9) DEFAULT '0' NOT NULL,
    DEPARTMENT_ID VARCHAR(36) NOT NULL,
    CONSTRAINT PK_ECONOMY_AREA_UNIT PRIMARY KEY (TENANT_ID, DEPARTMENT_ID),
    CONSTRAINT FK_ECONOMY_AREA_UNIT_AREA FOREIGN KEY (AREA_ID, TENANT_ID)
        REFERENCES ECONOMY_AREA (ID, TENANT_ID)
);

COMMENT ON TABLE ECONOMY_AREA_UNIT IS '片区多选责任单位关联，同一租户内一个责任单位只能归属一个片区';
COMMENT ON COLUMN ECONOMY_AREA_UNIT.AREA_ID IS '所属片区主键，与TENANT_ID共同关联片区主表';
COMMENT ON COLUMN ECONOMY_AREA_UNIT.TENANT_ID IS '当前单一租户ID，必须与所属片区租户一致';
COMMENT ON COLUMN ECONOMY_AREA_UNIT.DEPARTMENT_ID IS '责任单位机构ID，对应SYS_DEPART.ID，新增或修改时校验有效性和数据权限';

CREATE INDEX IDX_ECONOMY_AREA_UNIT_AREA ON ECONOMY_AREA_UNIT (TENANT_ID, AREA_ID);

COMMIT;`

	probe := &sqlScriptProbe{affected: 0}
	db := sql.OpenDB(probe)
	defer db.Close()

	rec := httptest.NewRecorder()
	databaseSQLResult(context.Background(), rec, db, "dm8", "", databaseSQLInput{
		Mode:   "auto",
		Schema: "SELF_LANE_ECONOMY",
		SQL:    script,
	})
	if rec.Code != 200 {
		t.Fatalf("期望 200，实际 %d：%s", rec.Code, rec.Body.String())
	}
	var resp struct {
		Results    []map[string]any `json:"results"`
		Statements int              `json:"statements"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatal(err)
	}
	if resp.Statements != 20 {
		t.Fatalf("期望拆分执行 20 条语句，实际 %d", resp.Statements)
	}
	if len(resp.Results) != 0 {
		t.Fatalf("DDL/COMMENT/COMMIT 不应占用结果集列表，实际 %d", len(resp.Results))
	}
	if len(probe.calls) != 21 {
		t.Fatalf("期望 1 次切库 + 20 次单条执行，实际 %d 次", len(probe.calls))
	}
	if probe.calls[0].kind != "exec" || !strings.Contains(probe.calls[0].sql, `SET SCHEMA "SELF_LANE_ECONOMY"`) {
		t.Fatalf("首条应先切换模式，实际：%#v", probe.calls[0])
	}
	for i, call := range probe.calls[1:] {
		if call.kind != "exec" {
			t.Fatalf("第 %d 条非查询语句应走 ExecContext，实际：%s", i+1, call.kind)
		}
		if strings.Contains(call.sql, ";") {
			t.Fatalf("第 %d 条拆分后仍含分号：%s", i+1, call.sql)
		}
	}
	if !strings.Contains(probe.calls[1].sql, "CREATE TABLE ECONOMY_AREA") ||
		!strings.HasPrefix(probe.calls[2].sql, "COMMENT ON TABLE ECONOMY_AREA") ||
		probe.calls[20].sql != "COMMIT" {
		t.Fatalf("拆分边界不符合预期：首=%q 次=%q 末=%q", probe.calls[1].sql, probe.calls[2].sql, probe.calls[20].sql)
	}
}

func TestDatabaseSQLAutoMixedAndErrors(t *testing.T) {
	t.Run("混合查询与写操作", func(t *testing.T) {
		probe := &sqlScriptProbe{affected: 2}
		db := sql.OpenDB(probe)
		defer db.Close()
		rec := httptest.NewRecorder()
		databaseSQLResult(context.Background(), rec, db, "mysql", "", databaseSQLInput{
			Mode:   "auto",
			Schema: "demo",
			SQL:    "INSERT INTO t(a) VALUES (1); SELECT a FROM t; UPDATE t SET a=2; /* 注释 */ WITH c AS (SELECT 1) SELECT * FROM c;",
		})
		if rec.Code != 200 {
			t.Fatalf("执行失败：%d %s", rec.Code, rec.Body.String())
		}
		var resp struct {
			Results    []map[string]any `json:"results"`
			Statements int              `json:"statements"`
			Affected   int64            `json:"affected"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
			t.Fatal(err)
		}
		if resp.Statements != 4 || len(resp.Results) != 2 || resp.Affected != 4 {
			t.Fatalf("返回不符合预期：%+v", resp)
		}
		wantKinds := []string{"exec", "exec", "query", "exec", "query"}
		if len(probe.calls) != len(wantKinds) {
			t.Fatalf("调用次数错误：%#v", probe.calls)
		}
		for i, want := range wantKinds {
			if probe.calls[i].kind != want {
				t.Fatalf("第 %d 次调用应为 %s，实际 %#v", i+1, want, probe.calls[i])
			}
		}
	})

	t.Run("超过20条非查询语句后查询不误报上限", func(t *testing.T) {
		var sb strings.Builder
		for i := 0; i < 25; i++ {
			sb.WriteString("COMMENT ON TABLE t IS 'note';\n")
		}
		sb.WriteString("SELECT 1;")
		probe := &sqlScriptProbe{}
		db := sql.OpenDB(probe)
		defer db.Close()
		rec := httptest.NewRecorder()
		databaseSQLResult(context.Background(), rec, db, "dm8", "", databaseSQLInput{
			Mode: "auto",
			SQL:  sb.String(),
		})
		if rec.Code != 200 {
			t.Fatalf("不应触发结果集上限：%d %s", rec.Code, rec.Body.String())
		}
	})

	t.Run("超过20个查询结果集应拒绝并提示已执行条数", func(t *testing.T) {
		var sb strings.Builder
		for i := 0; i < 21; i++ {
			sb.WriteString("SELECT 1;\n")
		}
		probe := &sqlScriptProbe{}
		db := sql.OpenDB(probe)
		defer db.Close()
		rec := httptest.NewRecorder()
		databaseSQLResult(context.Background(), rec, db, "mysql", "", databaseSQLInput{
			Mode: "auto",
			SQL:  sb.String(),
		})
		if rec.Code != 400 || !strings.Contains(rec.Body.String(), "第 21 条语句返回结果集过多，前 20 条已执行") {
			t.Fatalf("结果集上限提示不符合预期：%d %s", rec.Code, rec.Body.String())
		}
	})

	t.Run("多语句中途失败提示进度并脱敏密码", func(t *testing.T) {
		probe := &sqlScriptProbe{failAt: 3, failErr: errors.New("bad token s3cr3t!")}
		db := sql.OpenDB(probe)
		defer db.Close()
		rec := httptest.NewRecorder()
		databaseSQLResult(context.Background(), rec, db, "dm8", "s3cr3t!", databaseSQLInput{
			Mode: "auto",
			SQL:  "CREATE TABLE a(id INT); CREATE TABLE b(id INT); CREATE INDEX i ON b(id); COMMIT;",
		})
		body := rec.Body.String()
		if rec.Code != 400 || !strings.Contains(body, "第 3 条语句执行失败（前 2 条已执行）") || strings.Contains(body, "s3cr3t!") || !strings.Contains(body, "***") {
			t.Fatalf("错误提示或脱敏不符合预期：%d %s", rec.Code, body)
		}
		if len(probe.calls) != 3 {
			t.Fatalf("第 3 条失败后不应继续执行第 4 条，实际调用 %d 次", len(probe.calls))
		}
	})

	t.Run("语法错误空脚本与query多语句拦截", func(t *testing.T) {
		probe := &sqlScriptProbe{}
		db := sql.OpenDB(probe)
		defer db.Close()
		cases := []struct {
			name string
			in   databaseSQLInput
			want string
		}{
			{"未闭合引号", databaseSQLInput{Mode: "auto", SQL: "SELECT 'abc"}, "未闭合"},
			{"纯注释空脚本", databaseSQLInput{Mode: "auto", SQL: "-- only comment\n/* block */"}, "没有可执行的 SQL 语句"},
			{"query 多语句", databaseSQLInput{Mode: "query", SQL: "SELECT 1; SELECT 2;"}, "查询模式仅支持执行单条语句"},
		}
		for _, c := range cases {
			rec := httptest.NewRecorder()
			databaseSQLResult(context.Background(), rec, db, "dm8", "", c.in)
			if rec.Code != 400 || !strings.Contains(rec.Body.String(), c.want) {
				t.Fatalf("%s 返回不符合预期：%d %s", c.name, rec.Code, rec.Body.String())
			}
		}
		if len(probe.calls) != 0 {
			t.Fatalf("前置校验失败不应执行任何 SQL：%#v", probe.calls)
		}
	})

	t.Run("execute 多语句逐条执行并累加影响行数", func(t *testing.T) {
		probe := &sqlScriptProbe{affected: 3}
		db := sql.OpenDB(probe)
		defer db.Close()
		rec := httptest.NewRecorder()
		databaseSQLResult(context.Background(), rec, db, "dm8", "", databaseSQLInput{
			Mode: "execute",
			SQL:  "UPDATE a SET x=1; DELETE FROM b WHERE y=2;",
		})
		if rec.Code != 200 || !strings.Contains(rec.Body.String(), `"affected":6`) || !strings.Contains(rec.Body.String(), `"statements":2`) {
			t.Fatalf("execute 多语句返回不符合预期：%d %s", rec.Code, rec.Body.String())
		}
	})

	t.Run("达梦过程块按斜杠保留单条下发", func(t *testing.T) {
		probe := &sqlScriptProbe{}
		db := sql.OpenDB(probe)
		defer db.Close()
		rec := httptest.NewRecorder()
		databaseSQLResult(context.Background(), rec, db, "dm8", "", databaseSQLInput{
			Mode: "auto",
			SQL:  "BEGIN\n  UPDATE t SET x = 1;\n  COMMIT;\nEND;\n/\nCOMMIT;",
		})
		if rec.Code != 200 || len(probe.calls) != 2 || probe.calls[0].kind != "exec" || probe.calls[1].sql != "COMMIT" {
			t.Fatalf("达梦过程块拆分执行异常：%d %s %#v", rec.Code, rec.Body.String(), probe.calls)
		}
	})
}

func TestIsSQLResultStatement(t *testing.T) {
	cases := []struct {
		sql    string
		driver string
		want   bool
	}{
		{"SELECT 1", "dm8", true},
		{"-- 注释\nWITH a AS (SELECT 1) SELECT * FROM a", "dm8", true},
		{"(SELECT 1) UNION (SELECT 2)", "mysql", true},
		{"SHOW TABLES", "mysql", true},
		{"EXPLAIN SELECT 1", "postgresql", true},
		{"CREATE TABLE t (id INT)", "dm8", false},
		{"COMMENT ON TABLE t IS 'SELECT 1'", "dm8", false},
		{"COMMIT", "dm8", false},
		{"INSERT INTO t VALUES ('RETURNING')", "postgresql", false},
		{"INSERT INTO t VALUES (1) RETURNING id", "postgresql", true},
		{"INSERT INTO t VALUES (1) RETURNING id", "mysql", false},
	}
	for _, c := range cases {
		if got := isSQLResultStatement(c.sql, c.driver); got != c.want {
			t.Fatalf("isSQLResultStatement(%q, %q) = %v, 期望 %v", c.sql, c.driver, got, c.want)
		}
	}
}
