// 作者：Lethe；创建日期：2026-12-12。
package app

import (
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"
)

func TestDatabaseMutationPlanSQL(t *testing.T) {
	columns := []databaseColumn{{Name: "id", Primary: true}, {Name: "name"}}
	for _, driver := range []string{"mysql", "postgresql", "dm8"} {
		q := `"`
		if driver == "mysql" {
			q = "`"
		}
		quote := func(s string) string { return q + s + q }
		placeholders := map[string][]string{"mysql": {"?", "?", "?"}, "postgresql": {"$1", "$2", "$3"}, "dm8": {":1", ":2", ":3"}}
		bind := func(i int) string { return placeholders[driver][i-1] }
		table := quote("public") + "." + quote("items")
		for _, tc := range []struct {
			name   string
			change databaseChange
			sql    string
			args   []any
		}{
			{"新增按字段排序", databaseChange{Kind: "insert", Values: map[string]any{"name": "新值", "id": float64(1)}}, "INSERT INTO " + table + " (" + quote("id") + "," + quote("name") + ") VALUES (" + bind(1) + "," + bind(2) + ")", []any{float64(1), "新值"}},
			{"更新含旧值并发检查", databaseChange{Kind: "update", Values: map[string]any{"name": "新值"}, Original: map[string]any{"id": float64(1), "name": "旧值"}}, "UPDATE " + table + " SET " + quote("name") + "=" + bind(1) + " WHERE " + quote("id") + "=" + bind(2) + " AND " + quote("name") + "=" + bind(3), []any{"新值", float64(1), "旧值"}},
			{"更新空值检查", databaseChange{Kind: "update", Values: map[string]any{"name": nil}, Original: map[string]any{"id": float64(1), "name": nil}}, "UPDATE " + table + " SET " + quote("name") + "=" + bind(1) + " WHERE " + quote("id") + "=" + bind(2) + " AND " + quote("name") + " IS NULL", []any{nil, float64(1)}},
			{"删除按主键", databaseChange{Kind: "delete", Original: map[string]any{"id": float64(1)}}, "DELETE FROM " + table + " WHERE " + quote("id") + "=" + bind(1), []any{float64(1)}},
		} {
			t.Run(driver+"/"+tc.name, func(t *testing.T) {
				plan, err := databaseMutationPlan(DatabaseConnection{Driver: driver}, "public", "items", columns, []databaseChange{tc.change})
				if err != nil || len(plan) != 1 {
					t.Fatalf("生成失败：%v %v", plan, err)
				}
				if plan[0].SQL != tc.sql || !reflect.DeepEqual(plan[0].Args, tc.args) {
					t.Fatalf("计划不匹配：%+v", plan[0])
				}
			})
		}
		// 引号属于合法标识符内容，必须双写而不能成为 SQL 语法。
		identifier, err := databaseIdentifier("a"+q+"b", driver)
		if err != nil || identifier != q+"a"+q+q+"b"+q {
			t.Fatalf("标识符转义失败：%q %v", identifier, err)
		}
		for _, value := range []string{"", "a\x00b", "a\nb", "a\rb", strings.Repeat("a", 257)} {
			if _, err := databaseIdentifier(value, driver); err == nil {
				t.Fatalf("非法标识符被接受：%q", value)
			}
		}
	}
}

func TestDatabaseMutationPlanRejectsUnsafeChanges(t *testing.T) {
	columns := []databaseColumn{{Name: "id", Primary: true}, {Name: "name"}, {Name: "blob", Binary: true}, {Name: "auto", Generated: true}}
	for _, tc := range []struct {
		name      string
		change    databaseChange
		noPrimary bool
	}{
		{"未知操作", databaseChange{Kind: "drop"}, false},
		{"空新增", databaseChange{Kind: "insert"}, false},
		{"空更新", databaseChange{Kind: "update"}, false},
		{"未知字段", databaseChange{Kind: "insert", Values: map[string]any{"missing": 1}}, false},
		{"二进制字段", databaseChange{Kind: "insert", Values: map[string]any{"blob": "x"}}, false},
		{"生成字段", databaseChange{Kind: "insert", Values: map[string]any{"auto": 1}}, false},
		{"非标量", databaseChange{Kind: "insert", Values: map[string]any{"name": []string{"x"}}}, false},
		{"修改主键", databaseChange{Kind: "update", Values: map[string]any{"id": 2}}, false},
		{"缺少旧值", databaseChange{Kind: "update", Values: map[string]any{"name": "x"}, Original: map[string]any{"id": float64(1)}}, false},
		{"缺少主键值", databaseChange{Kind: "delete"}, false},
		{"无主键表", databaseChange{Kind: "delete", Original: map[string]any{"name": "x"}}, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			cols := columns
			if tc.noPrimary {
				cols = columns[1:]
			}
			if _, err := databaseMutationPlan(DatabaseConnection{Driver: "mysql"}, "s", "t", cols, []databaseChange{tc.change}); err == nil {
				t.Fatal("危险变更被接受")
			}
		})
	}
}

func TestDatabaseConnectionWriteGuards(t *testing.T) {
	a := testApp(t)
	cookie := loginCookie(t, a, "admin", "test-only-initial-password")
	secret, err := a.store.encrypt(Credentials{Password: "仅用于单测"})
	if err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		name             string
		readOnly, write  bool
		revision, header string
		status           int
	}{
		{"只读拒写", true, true, "new", "new", 403},
		{"过期版本", false, true, "new", "old", 409},
		{"缺少版本头", false, true, "new", "", 409},
		{"配置未初始化版本", false, true, "", "", 409},
		{"当前版本允许写", false, true, "new", "new", 200},
		{"只读允许查询", true, false, "new", "", 200},
	} {
		t.Run(tc.name, func(t *testing.T) {
			a.store.state.Databases = []DatabaseConnection{{ID: "db", Revision: tc.revision, ReadOnly: tc.readOnly, Secret: secret}}
			r := httptest.NewRequest("POST", "/", nil)
			r.SetPathValue("id", "db")
			r.AddCookie(cookie)
			r.Header.Set("X-OpsDeck-Database-Revision", tc.header)
			w := httptest.NewRecorder()
			_, _, ok := a.databaseConnection(w, r, tc.write)
			if w.Code != tc.status || ok != (tc.status == 200) {
				t.Fatalf("校验结果错误：%d %v %s", w.Code, ok, w.Body.String())
			}
		})
	}
}
