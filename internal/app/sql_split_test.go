// 作者：Lethe；创建日期：2026-11-05。
package app

import (
	"reflect"
	"testing"
)

func TestSplitSQLScript(t *testing.T) {
	cases := []struct {
		name, driver, script string
		want                 []string
	}{
		{"末尾无分号与空语句", "mysql", "UPDATE a SET b=1;;\n\nSELECT 1", []string{"UPDATE a SET b=1", "SELECT 1"}},
		{"引号与转义中的分号", "mysql", `INSERT INTO t VALUES ('a;b', 'it''s', 'x\';y', "q;r");SELECT 2`, []string{`INSERT INTO t VALUES ('a;b', 'it''s', 'x\';y', "q;r")`, "SELECT 2"}},
		{"注释中的分号", "mysql", "-- 注释;\nUPDATE a SET b=1; # 另一种注释;\n/* 块;注释 */ SELECT 1;", []string{"-- 注释;\nUPDATE a SET b=1", "# 另一种注释;\n/* 块;注释 */ SELECT 1"}},
		{"只有注释的片段被忽略", "postgresql", "SELECT 1;\n-- 结尾注释\n", []string{"SELECT 1"}},
		{"美元引用", "postgresql", "CREATE FUNCTION f() RETURNS int AS $body$ BEGIN RETURN 1; END; $body$ LANGUAGE plpgsql;SELECT $$a;b$$", []string{"CREATE FUNCTION f() RETURNS int AS $body$ BEGIN RETURN 1; END; $body$ LANGUAGE plpgsql", "SELECT $$a;b$$"}},
		{"嵌套块注释", "postgresql", "/* a /* b; */ c; */ SELECT 1;SELECT 2", []string{"/* a /* b; */ c; */ SELECT 1", "SELECT 2"}},
		{"MySQL DELIMITER", "mysql", "DELIMITER //\nCREATE PROCEDURE p() BEGIN SELECT 1; SELECT 2; END//\nDELIMITER ;\nCALL p();", []string{"CREATE PROCEDURE p() BEGIN SELECT 1; SELECT 2; END", "CALL p()"}},
		{"达梦过程块以斜杠结束", "dm8", "CREATE OR REPLACE PROCEDURE p AS BEGIN UPDATE a SET b=1; COMMIT; END;\n/\nUPDATE c SET d=2;", []string{"CREATE OR REPLACE PROCEDURE p AS BEGIN UPDATE a SET b=1; COMMIT; END;", "UPDATE c SET d=2"}},
		{"CRLF 换行", "mysql", "UPDATE a SET b=1;\r\nUPDATE c SET d=2;\r\n", []string{"UPDATE a SET b=1", "UPDATE c SET d=2"}},
	}
	for _, c := range cases {
		got, err := splitSQLScript(c.script, c.driver)
		if err != nil {
			t.Fatalf("%s：%v", c.name, err)
		}
		if !reflect.DeepEqual(got, c.want) {
			t.Fatalf("%s：\n得到 %q\n期望 %q", c.name, got, c.want)
		}
	}
	for _, script := range []string{"SELECT 'abc", "SELECT 1 /* 未结束", "SELECT $x$ 未结束"} {
		if _, err := splitSQLScript(script, "postgresql"); err == nil {
			t.Fatalf("未闭合内容应报错：%s", script)
		}
	}
}

func TestSuggestSQLTables(t *testing.T) {
	statements, err := splitSQLScript(`
UPDATE user_info SET a=1 WHERE id=2;
delete from "Order" where 1=0;
INSERT INTO app.audit_log (x) VALUES ('UPDATE fake SET a=1');
ALTER TABLE IF EXISTS member ADD COLUMN y int;
DROP TABLE IF EXISTS tmp_a, tmp_b CASCADE;
TRUNCATE TABLE cache_data;
CREATE TABLE new_table (id int);
-- UPDATE commented SET a=1;
UPDATE user_info SET b=2;`, "postgresql")
	if err != nil {
		t.Fatal(err)
	}
	got := suggestSQLTables(statements, "postgresql")
	want := []sqlTableRef{{Table: "user_info"}, {Table: "Order"}, {Schema: "app", Table: "audit_log"}, {Table: "member"}, {Table: "tmp_a"}, {Table: "tmp_b"}, {Table: "cache_data"}}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("得到 %+v", got)
	}
	statements, _ = splitSQLScript("RENAME TABLE `a` TO b, c TO d; update Member set x=1;", "mysql")
	if got = suggestSQLTables(statements, "mysql"); !reflect.DeepEqual(got, []sqlTableRef{{Table: "a"}, {Table: "c"}, {Table: "Member"}}) {
		t.Fatalf("MySQL 得到 %+v", got)
	}
	statements, _ = splitSQLScript("update member set x=1;", "dm8")
	if got = suggestSQLTables(statements, "dm8"); !reflect.DeepEqual(got, []sqlTableRef{{Table: "MEMBER"}}) {
		t.Fatalf("达梦得到 %+v", got)
	}
}
