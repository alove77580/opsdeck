// 作者：Lethe；创建日期：2026-11-09。
package app

import (
	"context"
	"database/sql"
	"net/http"
	"strings"
	"testing"
	"time"
)

func TestWorkProjectNameValidationHistoryAndIsolation(t *testing.T) {
	f := newProjectFixture(t, 0, false)
	e := f.env
	path := "/api/projects/" + f.project.ID
	payload := map[string]any{"title": "项目名称测试", "typeId": "type-task", "priority": "normal", "deadlineAt": e.a.now().Add(72 * time.Hour).Format(time.RFC3339)}
	for _, name := range []string{"", "   ", strings.Repeat("名", 81), "小\n程序", "小\u2028程序"} {
		payload["workProjectName"] = name
		e.ok(e.do("POST", path+"/work-items", payload, f.dev, ""), 400, "拒绝无效项目名称")
	}
	delete(payload, "workProjectName")
	e.ok(e.do("POST", path+"/work-items", payload, f.dev, ""), 400, "项目名称缺失")
	getNames := func(cookie *http.Cookie) []string {
		w := e.do("GET", path+"/work-project-names", nil, cookie, "")
		e.ok(w, 200, "读取本人历史名称")
		return decodeBody[[]string](t, w)
	}
	if names := getNames(f.dev); len(names) != 0 {
		t.Fatalf("失败创建不应记住名称：%v", names)
	}
	payload["workProjectName"] = "  小程序  "
	w := e.do("POST", path+"/work-items", payload, f.dev, "")
	e.ok(w, 201, "创建手填项目名称")
	x := decodeBody[struct{ Item WorkItem }](t, w).Item
	if x.WorkProjectName != "小程序" || x.ProjectName != f.project.Name || x.ProjectID != f.project.ID {
		t.Fatalf("手填项目名称不能修改所属项目：%+v", x)
	}
	e.ok(e.do("POST", path+"/work-items", payload, f.dev, ""), 201, "重复使用名称")
	if names := getNames(f.dev); len(names) != 1 || names[0] != "小程序" {
		t.Fatalf("历史名称应去重：%v", names)
	}
	if names := getNames(f.dev2); len(names) != 0 {
		t.Fatalf("账号间历史泄漏：%v", names)
	}
	w = e.do("PATCH", "/api/work-items/"+x.ID, map[string]any{"workProjectName": "管理后台", "expectedVersion": x.Version}, f.lead, "")
	e.ok(w, 200, "有权限的账号可修改手填项目名称")
	updated := decodeBody[WorkItem](t, w)
	if updated.WorkProjectName != "管理后台" || updated.ProjectID != x.ProjectID {
		t.Fatal("编辑名称未保存或修改了所属项目")
	}
	e.ok(e.do("PATCH", "/api/work-items/"+x.ID, map[string]any{"workProjectName": "", "expectedVersion": updated.Version}, f.lead, ""), 400, "编辑不能清空名称")
	e.ok(e.do("PATCH", "/api/work-items/"+x.ID, map[string]any{"workProjectName": "过期名称", "expectedVersion": x.Version}, f.lead, ""), 409, "过期版本不能记忆名称")
	if names := getNames(f.lead); len(names) != 1 || names[0] != "管理后台" {
		t.Fatalf("只有编辑成功的名称才能记忆：%v", names)
	}
	list := decodeBody[pageResult[WorkItem]](t, e.do("GET", path+"/work-items?q="+"管理后台", nil, f.lead, ""))
	if list.Total != 1 || list.Items[0].WorkProjectName != "管理后台" {
		t.Fatal("列表应支持按手填项目名称搜索")
	}
	// 新建另一个可见项目，个人历史仍按所属项目隔离。
	w = e.do("POST", "/api/projects", map[string]any{"code": "NAME", "name": "隔离项目", "ownerId": "lead", "endDate": "2026-12-31"}, f.lead, "")
	e.ok(w, 201, "创建隔离项目")
	other := decodeBody[struct{ Project Project }](t, w).Project
	w = e.do("GET", "/api/projects/"+other.ID+"/work-project-names", nil, f.lead, "")
	e.ok(w, 200, "读取其他项目本人历史")
	if len(decodeBody[[]string](t, w)) != 0 {
		t.Fatal("项目间历史泄漏")
	}
	e.ok(e.do("GET", "/api/projects/"+other.ID+"/work-project-names", nil, f.dev, ""), 404, "无权查看项目不能读取历史")
	// 再次打开同一数据库验证历史落盘，不依赖页面缓存。
	reopened, err := openCollabDB(e.a.store.dir)
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.close()
	var name string
	if err := reopened.db.QueryRow(`SELECT name FROM work_project_names WHERE project_id = ? AND user_id = ?`, f.project.ID, "dev").Scan(&name); err != nil || name != "小程序" {
		t.Fatalf("历史名称未持久化：%q，%v", name, err)
	}
}

func TestWorkProjectNameMigrationPreservesLegacy(t *testing.T) {
	db, err := sql.Open("sqlite", ":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	db.SetMaxOpenConns(1)
	for _, statement := range []string{collabSchemaV1, collabSchemaV2,
		`INSERT INTO projects(id,code,name,owner_id,end_date,initial_bp,current_bp,status,reminder_policy,created_at,updated_at,created_by) VALUES('p','P','所属项目','u','2026-12-31',0,0,'in_progress','{}',0,0,'u')`,
		`INSERT INTO work_items(id,project_id,number,title,type_id,priority,assignee_id,deadline_at,status,acceptance_enabled,created_at,updated_at,created_by) VALUES('w','p',1,'原有标题','type-task','normal','u',0,'todo',0,0,0,'u')`, collabSchemaV3} {
		if _, err := db.ExecContext(context.Background(), statement); err != nil {
			t.Fatal(err)
		}
	}
	x, err := loadWork(context.Background(), db, "w", time.Now())
	if err != nil || x.Title != "原有标题" || x.WorkProjectName != "" || x.ProjectName != "所属项目" {
		t.Fatalf("迁移应保留原数据并将新增字段留空：%+v，%v", x, err)
	}
}
