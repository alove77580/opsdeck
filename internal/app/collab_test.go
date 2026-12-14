// 作者：Lethe；创建日期：2026-11-09。
package app

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"
)

// collabEnv 是协作模块测试环境：固定时钟、模拟外部渠道，不连接任何真实服务。
type collabEnv struct {
	t     *testing.T
	a     *App
	clock time.Time
	mu    sync.Mutex
	sent  []string
	fail  bool
}

func newCollabEnv(t *testing.T) *collabEnv {
	e := &collabEnv{t: t, a: testApp(t), clock: time.Date(2026, 11, 9, 2, 0, 0, 0, time.UTC)}
	e.a.now = func() time.Time { e.mu.Lock(); defer e.mu.Unlock(); return e.clock }
	e.a.externalSender = func(ctx context.Context, c NotificationChannel, title, body string, data map[string]any) error {
		e.mu.Lock()
		defer e.mu.Unlock()
		if e.fail {
			return errors.New("模拟渠道失败")
		}
		e.sent = append(e.sent, title)
		return nil
	}
	return e
}

func (e *collabEnv) advance(d time.Duration) { e.mu.Lock(); e.clock = e.clock.Add(d); e.mu.Unlock() }

// role 直接在数据库创建测试角色。
func (e *collabEnv) role(id string, perms []string, scopes ...roleScope) string {
	e.t.Helper()
	err := e.a.collab.write(context.Background(), func(tx *sql.Tx) error {
		if _, err := tx.Exec(`INSERT INTO roles(id, code, name, enabled, system_kind, created_at, updated_at) VALUES(?,?,?,1,'custom',0,0)`, id, "r_"+strings.ReplaceAll(id, "-", "_"), id); err != nil {
			return err
		}
		for _, p := range perms {
			if _, err := tx.Exec(`INSERT INTO role_permissions(role_id, permission_code) VALUES(?,?)`, id, p); err != nil {
				return err
			}
		}
		for _, s := range scopes {
			if _, err := tx.Exec(`INSERT INTO role_scopes(id, role_id, resource_kind, selector, item_scope, resource_id) VALUES(?,?,?,?,?,?)`, newID(), id, s.ResourceKind, s.Selector, nullString(s.ItemScope), nullString(s.ResourceID)); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		e.t.Fatal(err)
	}
	return id
}

// user 创建有效账号、绑定角色并注入登录会话。
func (e *collabEnv) user(id string, roles ...string) *http.Cookie {
	e.t.Helper()
	e.a.store.mu.Lock()
	e.a.store.state.Users = append(e.a.store.state.Users, User{ID: id, Username: id, Name: "用户" + id})
	e.a.store.mu.Unlock()
	err := e.a.collab.write(context.Background(), func(tx *sql.Tx) error {
		if _, err := tx.Exec(`INSERT INTO account_lifecycle(user_id, state, display_name, updated_at) VALUES(?, 'active', ?, 0)`, id, "用户"+id); err != nil {
			return err
		}
		for _, r := range roles {
			if _, err := tx.Exec(`INSERT INTO user_roles(user_id, role_id, assigned_at) VALUES(?,?,0)`, id, r); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		e.t.Fatal(err)
	}
	token := "tok-" + id
	e.a.mu.Lock()
	e.a.sessions[sessionKey(token)] = session{User: User{ID: id}, Expires: time.Now().Add(time.Hour)}
	e.a.mu.Unlock()
	return &http.Cookie{Name: "autoship_session", Value: token}
}

// do 发送请求；key 非空时附带 Idempotency-Key。
func (e *collabEnv) do(method, path string, body any, cookie *http.Cookie, key string) *httptest.ResponseRecorder {
	e.t.Helper()
	var data []byte
	if body != nil {
		data, _ = json.Marshal(body)
	}
	r := httptest.NewRequest(method, path, bytes.NewReader(data))
	r.Header.Set("X-AutoShip-Request", "1")
	if key != "" {
		r.Header.Set("Idempotency-Key", key)
	}
	if cookie != nil {
		r.AddCookie(cookie)
	}
	w := httptest.NewRecorder()
	e.a.Handler().ServeHTTP(w, r)
	return w
}

func (e *collabEnv) ok(w *httptest.ResponseRecorder, code int, label string) {
	e.t.Helper()
	if w.Code != code {
		e.t.Fatalf("%s：期望 %d，得到 %d %s", label, code, w.Code, w.Body.String())
	}
}

func decodeBody[T any](t *testing.T, w *httptest.ResponseRecorder) T {
	t.Helper()
	var v T
	if err := json.Unmarshal(w.Body.Bytes(), &v); err != nil {
		t.Fatal(err, w.Body.String())
	}
	return v
}

// setupProject 创建项目负责人、研发、观察者与一个初始进度项目。
type projectFixture struct {
	env                     *collabEnv
	lead, dev, dev2, viewer *http.Cookie
	project                 Project
}

func newProjectFixture(t *testing.T, initialBp int, acceptance bool) *projectFixture {
	e := newCollabEnv(t)
	f := &projectFixture{env: e}
	f.lead = e.user("lead", "role-project-lead", "role-developer")
	f.dev = e.user("dev", "role-developer")
	f.dev2 = e.user("dev2", "role-developer")
	f.viewer = e.user("watcher", "role-observer")
	w := e.do("POST", "/api/projects", map[string]any{"code": "ETL", "name": "数据平台", "ownerId": "lead", "endDate": "2026-12-31", "initialBp": initialBp, "status": "in_progress", "acceptanceEnabled": acceptance}, f.lead, "")
	e.ok(w, 201, "创建项目")
	f.project = decodeBody[struct{ Project Project }](t, w).Project
	f.setMembers(map[string]string{"dev": "lead", "dev2": "lead", "watcher": ""})
	return f
}

func (f *projectFixture) reload() Project {
	w := f.env.do("GET", "/api/projects/"+f.project.ID, nil, f.lead, "")
	f.env.ok(w, 200, "读取项目")
	f.project = decodeBody[struct{ Project Project }](f.env.t, w).Project
	return f.project
}

func (f *projectFixture) setMembers(managers map[string]string) {
	members := []map[string]string{{"userId": "lead", "memberKind": "owner"}}
	for id, mgr := range managers {
		kind := "developer"
		if id == "watcher" {
			kind = "observer"
		}
		members = append(members, map[string]string{"userId": id, "memberKind": kind, "managerId": mgr})
	}
	p := f.reload()
	f.env.ok(f.env.do("PUT", "/api/projects/"+p.ID+"/members", map[string]any{"expectedVersion": p.Version, "members": members}, f.lead, ""), 200, "保存成员")
}

func (f *projectFixture) createWork(cookie *http.Cookie, assignee string) WorkItem {
	deadline := f.env.a.now().Add(72 * time.Hour).Format(time.RFC3339)
	w := f.env.do("POST", "/api/projects/"+f.project.ID+"/work-items", map[string]any{"workProjectName": "小程序", "title": "接口开发", "typeId": "type-task", "priority": "normal", "assigneeId": assignee, "deadlineAt": deadline}, cookie, "")
	f.env.ok(w, 201, "创建工作项")
	return decodeBody[struct{ Item WorkItem }](f.env.t, w).Item
}

func (f *projectFixture) work(cookie *http.Cookie, id string) WorkItem {
	w := f.env.do("GET", "/api/work-items/"+id, nil, cookie, "")
	f.env.ok(w, 200, "读取工作项")
	return decodeBody[WorkItem](f.env.t, w)
}

func (f *projectFixture) start(cookie *http.Cookie, x WorkItem) WorkItem {
	f.env.ok(f.env.do("POST", "/api/work-items/"+x.ID+"/transition", map[string]any{"to": "in_progress", "expectedVersion": x.Version}, cookie, ""), 200, "开始工作")
	return f.work(cookie, x.ID)
}

func TestParsePercentTextStrict(t *testing.T) {
	for in, want := range map[string]int{"0.01": 1, "60": 6000, "60.01": 6001, "100.00": 10000, "0.1": 10} {
		if got, err := parsePercentText(in); err != nil || got != want {
			t.Fatalf("%s 解析为 %d %v", in, got, err)
		}
	}
	for _, in := range []string{"0.001", "1.234", "-1", "100.01", "abc", ""} {
		if _, err := parsePercentText(in); err == nil {
			t.Fatalf("%s 应被拒绝", in)
		}
	}
	if formatBp(6001) != "60.01%" || formatBp(-15) != "-0.15%" {
		t.Fatal("bp 格式化错误")
	}
}

func TestLegacyMigrationIdempotentAndDeniesUnknown(t *testing.T) {
	a := testApp(t)
	admin := a.store.state.Users[0]
	var roles int
	_ = a.collab.db.QueryRow(`SELECT COUNT(*) FROM user_roles WHERE user_id = ? AND role_id = 'role-super-admin'`, admin.ID).Scan(&roles)
	if roles != 1 {
		t.Fatal("旧 admin 未迁移为超级管理员")
	}
	// 管理员后续调整：额外绑定运维角色；再次导入不能覆盖或重复授权。
	if _, err := a.collab.db.Exec(`INSERT INTO user_roles(user_id, role_id, assigned_at) VALUES(?, 'role-ops', 0)`, admin.ID); err != nil {
		t.Fatal(err)
	}
	if err := a.importLegacyAccount(admin); err != nil {
		t.Fatal(err)
	}
	_ = a.collab.db.QueryRow(`SELECT COUNT(*) FROM user_roles WHERE user_id = ?`, admin.ID).Scan(&roles)
	if roles != 2 {
		t.Fatalf("重复迁移覆盖了后续配置：%d", roles)
	}
	// 未知旧角色：账号有效但没有任何角色，所有业务接口拒绝。
	a.store.state.Users = append(a.store.state.Users, User{ID: "strange", Username: "strange", Role: "superuser"})
	if err := a.importLegacyAccount(User{ID: "strange", Username: "strange", Role: "superuser"}); err != nil {
		t.Fatal(err)
	}
	a.sessions[sessionKey("strange-token")] = session{User: User{ID: "strange"}, Expires: time.Now().Add(time.Hour)}
	cookie := &http.Cookie{Name: "autoship_session", Value: "strange-token"}
	for _, path := range []string{"/api/servers", "/api/tasks", "/api/users", "/api/projects"} {
		if w := request(t, a, "GET", path, nil, cookie); w.Code != 403 {
			t.Fatalf("未知角色访问 %s 得到 %d", path, w.Code)
		}
	}
	// 迁移重启后再次执行，不重复导入。
	next, err := New(a.store.dir, a.webDir)
	if err != nil {
		t.Fatal(err)
	}
	defer next.Close()
	_ = next.collab.db.QueryRow(`SELECT COUNT(*) FROM user_roles WHERE user_id = ?`, admin.ID).Scan(&roles)
	if roles != 2 {
		t.Fatal("重启后授权被重建")
	}
}

func TestProjectOnlyRoleCannotReachOpsAndNeedsNoServer(t *testing.T) {
	e := newCollabEnv(t)
	dev := e.user("pm", "role-project-lead")
	for _, c := range []struct{ method, path string }{{"GET", "/api/servers"}, {"GET", "/api/databases"}, {"POST", "/api/servers/x/terminal/check"}, {"GET", "/api/tasks"}, {"GET", "/api/artifacts"}, {"GET", "/api/users"}} {
		if w := e.do(c.method, c.path, nil, dev, ""); w.Code != 403 {
			t.Fatalf("项目角色访问 %s %s 得到 %d", c.method, c.path, w.Code)
		}
	}
	w := e.do("GET", "/api/me/authorization", nil, dev, "")
	e.ok(w, 200, "读取授权")
	auth := decodeBody[MyAuthorization](t, w)
	for _, ws := range auth.Workspaces {
		if ws.Code != "projects" {
			t.Fatalf("只应展示项目进度工作区：%v", auth.Workspaces)
		}
	}
	if len(auth.Workspaces) != 1 || auth.ServerScope != "none" {
		t.Fatalf("授权摘要错误：%+v", auth)
	}
	e.ok(e.do("POST", "/api/projects", map[string]any{"code": "NOSRV", "name": "无服务器项目", "ownerId": "pm", "endDate": "2026-12-31"}, dev, ""), 201, "无服务器创建项目")
}

func TestMultiRoleScopesDoNotCombine(t *testing.T) {
	f := newProjectFixture(t, 0, false)
	e := f.env
	// 第二个项目 B，由 lead 负责，dev2 负责一个工作项。
	w := e.do("POST", "/api/projects", map[string]any{"code": "BBB", "name": "项目B", "ownerId": "lead", "endDate": "2026-12-31", "status": "in_progress"}, f.lead, "")
	e.ok(w, 201, "创建项目B")
	pb := decodeBody[struct{ Project Project }](t, w).Project
	e.ok(e.do("PUT", "/api/projects/"+pb.ID+"/members", map[string]any{"expectedVersion": pb.Version + 0, "members": []map[string]string{{"userId": "lead"}, {"userId": "dev2", "memberKind": "developer"}, {"userId": "mixed", "memberKind": "developer"}}}, f.lead, ""), 400, "未创建账号的成员")
	// 角色 A：项目 A 全部工作项可编辑；角色 B：项目 B 仅本人工作项可查看。
	ra := e.role("scope-a", []string{"project.view", "work.view", "work.edit"}, roleScope{ResourceKind: "project", Selector: "specified", ResourceID: f.project.ID, ItemScope: "all"})
	rb := e.role("scope-b", []string{"project.view", "work.view"}, roleScope{ResourceKind: "project", Selector: "specified", ResourceID: pb.ID, ItemScope: "self"})
	mixed := e.user("mixed", ra, rb)
	pb2 := decodeBody[struct{ Project Project }](t, e.do("GET", "/api/projects/"+pb.ID, nil, f.lead, "")).Project
	e.ok(e.do("PUT", "/api/projects/"+pb.ID+"/members", map[string]any{"expectedVersion": pb2.Version, "members": []map[string]string{{"userId": "lead"}, {"userId": "dev2", "memberKind": "developer"}, {"userId": "mixed", "memberKind": "developer"}}}, f.lead, ""), 200, "项目B成员")
	deadline := e.a.now().Add(48 * time.Hour).Format(time.RFC3339)
	w = e.do("POST", "/api/projects/"+pb.ID+"/work-items", map[string]any{"workProjectName": "小程序", "title": "B 的工作", "typeId": "type-task", "priority": "normal", "assigneeId": "dev2", "deadlineAt": deadline}, f.lead, "")
	e.ok(w, 201, "项目B工作项")
	bItem := decodeBody[struct{ Item WorkItem }](t, w).Item
	aItem := f.createWork(f.lead, "dev")
	e.ok(e.do("GET", "/api/work-items/"+aItem.ID, nil, mixed, ""), 200, "项目A全部可见")
	if w := e.do("GET", "/api/work-items/"+bItem.ID, nil, mixed, ""); w.Code != 404 {
		t.Fatalf("两条授权被拼接放大：项目B他人工作项得到 %d", w.Code)
	}
	if w := e.do("PATCH", "/api/work-items/"+aItem.ID, map[string]any{"title": "改", "expectedVersion": aItem.Version}, mixed, ""); w.Code != 200 {
		t.Fatalf("项目A应可编辑：%d %s", w.Code, w.Body.String())
	}
	list := decodeBody[pageResult[WorkItem]](t, e.do("GET", "/api/projects/"+pb.ID+"/work-items", nil, mixed, ""))
	if list.Total != 0 {
		t.Fatal("统计按可见范围计算，不能泄漏他人工作项数量")
	}
}

func TestCompletionPrecisionIdempotencyAndCap(t *testing.T) {
	f := newProjectFixture(t, 6000, false)
	e := f.env
	x := f.start(f.dev, f.createWork(f.dev, "dev"))
	path := "/api/work-items/" + x.ID + "/complete"
	e.ok(e.do("POST", path, map[string]any{"note": "完成", "expectedVersion": x.Version}, f.dev, "k0"), 400, "未填写增长")
	e.ok(e.do("POST", path, map[string]any{"contributionBp": 0, "note": "完成", "expectedVersion": x.Version}, f.dev, "k1"), 400, "零贡献无原因")
	e.ok(e.do("POST", path, map[string]any{"contributionBp": 1, "note": "完成", "expectedVersion": x.Version}, f.dev, ""), 400, "缺少幂等键")
	body := map[string]any{"contributionBp": 1, "note": "完成", "expectedVersion": x.Version}
	e.ok(e.do("POST", path, body, f.dev, "k2"), 200, "完成")
	w := e.do("POST", path, body, f.dev, "k2")
	e.ok(w, 200, "同键重放")
	if w.Header().Get("Idempotent-Replay") != "true" {
		t.Fatal("重复提交应返回既有结果")
	}
	e.ok(e.do("POST", path, map[string]any{"contributionBp": 2, "note": "完成", "expectedVersion": x.Version}, f.dev, "k2"), 409, "同键不同内容")
	if p := f.reload(); p.CurrentBp != 6001 {
		t.Fatalf("60.00%% + 0.01 应为 60.01%%，得到 %s", formatBp(p.CurrentBp))
	}
	// 并发上限：剩余 3999 bp，两项各提交 2000 只能成功一项，结果不超过 100%。
	y := f.start(f.dev, f.createWork(f.dev, "dev"))
	z := f.start(f.dev2, f.createWork(f.dev2, "dev2"))
	big := f.reload().CurrentBp
	codes := make(chan int, 2)
	var wg sync.WaitGroup
	for _, c := range []struct {
		item   WorkItem
		cookie *http.Cookie
	}{{y, f.dev}, {z, f.dev2}} {
		wg.Add(1)
		go func(item WorkItem, cookie *http.Cookie) {
			defer wg.Done()
			codes <- e.do("POST", "/api/work-items/"+item.ID+"/complete", map[string]any{"contributionBp": 3000, "note": "大功能", "expectedVersion": item.Version}, cookie, "c-"+item.ID).Code
		}(c.item, c.cookie)
	}
	wg.Wait()
	close(codes)
	success := 0
	for c := range codes {
		if c == 200 {
			success++
		} else if c != 409 {
			t.Fatalf("并发完成得到意外状态 %d", c)
		}
	}
	p := f.reload()
	if success != 1 || p.CurrentBp != big+3000 || p.CurrentBp > maxBp {
		t.Fatalf("并发上限失效：成功 %d，进度 %s", success, formatBp(p.CurrentBp))
	}
	var check struct{ Consistent bool }
	check = decodeBody[struct{ Consistent bool }](t, e.do("GET", "/api/projects/"+p.ID+"/progress-check", nil, f.lead, ""))
	if !check.Consistent {
		t.Fatal("重新计算校验不一致")
	}
}

func TestAcceptanceReopenAdjustCloseArchive(t *testing.T) {
	f := newProjectFixture(t, 9000, true)
	e := f.env
	x := f.start(f.dev, f.createWork(f.dev, "dev"))
	if x.ApproverID != "lead" {
		t.Fatalf("审批人应解析为项目内上级 lead，得到 %q", x.ApproverID)
	}
	e.ok(e.do("POST", "/api/work-items/"+x.ID+"/complete", map[string]any{"contributionBp": 500, "note": "提交验收", "expectedVersion": x.Version}, f.dev, "a1"), 200, "提交验收")
	if f.reload().CurrentBp != 9000 {
		t.Fatal("验收前不应增加进度")
	}
	x = f.work(f.dev, x.ID)
	acc := x.PendingAcceptance
	if x.Status != "pending_acceptance" || acc == nil || acc.ProposedBp != 500 {
		t.Fatalf("待验收状态错误：%+v", x)
	}
	// 研发本人不能验收；越权账号看不到验收记录。
	e.ok(e.do("POST", "/api/work-acceptances/"+acc.ID+"/decision", map[string]any{"approve": true, "expectedVersion": acc.Version}, f.dev, "d0"), 403, "研发无验收能力")
	e.ok(e.do("POST", "/api/work-acceptances/"+acc.ID+"/decision", map[string]any{"approve": true, "expectedVersion": acc.Version}, f.lead, "d1"), 200, "验收通过")
	if p := f.reload(); p.CurrentBp != 9500 {
		t.Fatalf("验收通过后应为 95.00%%：%s", formatBp(p.CurrentBp))
	}
	x = f.work(f.lead, x.ID)
	// 人工下调不能低于尚有效贡献之和（500）。
	p := f.reload()
	e.ok(e.do("POST", "/api/projects/"+p.ID+"/progress-adjustments", map[string]any{"targetBp": 400, "reason": "下调", "expectedVersion": p.Version}, f.lead, "adj1"), 409, "下调低于有效贡献")
	// 重新打开冲回一次，再完成只计新贡献；零贡献也留完整流水。
	e.ok(e.do("POST", "/api/work-items/"+x.ID+"/reopen", map[string]any{"reason": "发现缺陷", "expectedVersion": x.Version}, f.lead, "r1"), 200, "重新打开")
	if f.reload().CurrentBp != 9000 {
		t.Fatal("重新打开未冲回贡献")
	}
	x = f.work(f.dev, x.ID)
	e.ok(e.do("POST", "/api/work-items/"+x.ID+"/complete", map[string]any{"contributionBp": 0, "zeroReason": "修复不增加进度", "note": "修复", "expectedVersion": x.Version}, f.dev, "a2"), 200, "零贡献提交")
	x = f.work(f.dev, x.ID)
	e.ok(e.do("POST", "/api/work-acceptances/"+x.PendingAcceptance.ID+"/decision", map[string]any{"approve": true, "expectedVersion": x.PendingAcceptance.Version}, f.lead, "d2"), 200, "零贡献验收")
	entries := decodeBody[pageResult[ProgressEntry]](t, e.do("GET", "/api/projects/"+p.ID+"/progress-entries", nil, f.lead, ""))
	kinds := []string{}
	for _, en := range entries.Items {
		kinds = append(kinds, fmt.Sprintf("%s:%d", en.Kind, en.DeltaBp))
	}
	if strings.Join(kinds, ",") != "completion:0,reversal:-500,completion:500" {
		t.Fatalf("流水不完整：%v", kinds)
	}
	// 人工上调到 100% → 待结项；有未完成工作项时不能结项。
	p = f.reload()
	e.ok(e.do("POST", "/api/projects/"+p.ID+"/progress-adjustments", map[string]any{"targetBp": 10000, "reason": "里程碑达成", "expectedVersion": p.Version}, f.lead, "adj2"), 200, "人工上调")
	p = f.reload()
	if p.Status != "pending_close" {
		t.Fatalf("100%% 应进入待结项，得到 %s", p.Status)
	}
	open := f.createWork(f.lead, "dev")
	p = f.reload()
	e.ok(e.do("POST", "/api/projects/"+p.ID+"/close", map[string]any{"expectedVersion": p.Version}, f.lead, ""), 409, "有未完成工作项结项")
	e.ok(e.do("POST", "/api/work-items/"+open.ID+"/cancel", map[string]any{"reason": "需求取消", "expectedVersion": open.Version}, f.lead, "cx"), 200, "取消收尾工作")
	p = f.reload()
	e.ok(e.do("POST", "/api/projects/"+p.ID+"/close", map[string]any{"expectedVersion": p.Version}, f.lead, ""), 200, "结项")
	p = f.reload()
	e.ok(e.do("POST", "/api/projects/"+p.ID+"/archive", map[string]any{"expectedVersion": p.Version}, f.lead, ""), 200, "归档")
	e.ok(e.do("POST", "/api/projects/"+p.ID+"/work-items", map[string]any{"workProjectName": "小程序", "title": "归档后", "typeId": "type-task", "priority": "low", "deadlineDate": "2026-12-01"}, f.lead, ""), 409, "归档后只读")
	p = f.reload()
	e.ok(e.do("POST", "/api/projects/"+p.ID+"/progress-adjustments", map[string]any{"targetBp": 9000, "reason": "x", "expectedVersion": p.Version}, f.lead, "adj3"), 409, "归档后禁止改进度")
}

func TestDeadlineIsReadOnlyAndRequiresApproval(t *testing.T) {
	f := newProjectFixture(t, 0, false)
	e := f.env
	x := f.createWork(f.dev, "dev")
	// 普通编辑白名单拒绝受控字段，包括直接上传 deadline。
	for _, body := range []map[string]any{{"deadlineAt": "2027-01-01T00:00:00Z", "expectedVersion": x.Version}, {"approverId": "dev", "expectedVersion": x.Version}, {"projectId": "x", "expectedVersion": x.Version}} {
		e.ok(e.do("PATCH", "/api/work-items/"+x.ID, body, f.dev, ""), 400, "受控字段")
	}
	target := e.a.now().Add(10 * 24 * time.Hour).Format(time.RFC3339)
	e.ok(e.do("POST", "/api/work-items/"+x.ID+"/deadline-requests", map[string]any{"newDeadlineAt": target, "reason": "依赖延期", "expectedVersion": x.Version}, f.dev, "q1"), 200, "申请改期")
	e.ok(e.do("POST", "/api/work-items/"+x.ID+"/deadline-requests", map[string]any{"newDeadlineAt": target, "reason": "再次申请", "expectedVersion": x.Version}, f.dev, "q2"), 409, "重复待审批")
	x = f.work(f.dev, x.ID)
	old := x.DeadlineAt
	d := x.PendingDeadline
	if d == nil || d.ApproverID != "lead" || !x.DeadlineAt.Equal(old) {
		t.Fatal("审批前截止时间不应改变")
	}
	e.ok(e.do("POST", "/api/deadline-requests/"+d.ID+"/decision", map[string]any{"approve": true, "expectedVersion": d.Version}, f.dev2, "x1"), 403, "研发无审批能力")
	e.ok(e.do("POST", "/api/deadline-requests/"+d.ID+"/decision", map[string]any{"approve": false, "expectedVersion": d.Version}, f.lead, "x2"), 400, "驳回无原因")
	// 目标时间已过去时不能通过。
	e.advance(11 * 24 * time.Hour)
	e.ok(e.do("POST", "/api/deadline-requests/"+d.ID+"/decision", map[string]any{"approve": true, "expectedVersion": d.Version}, f.lead, "x3"), 409, "过期目标时间")
	e.ok(e.do("POST", "/api/deadline-requests/"+d.ID+"/withdraw", map[string]any{"expectedVersion": d.Version}, f.dev, ""), 200, "撤回")
	target = e.a.now().Add(5 * 24 * time.Hour).Format(time.RFC3339)
	x = f.work(f.dev, x.ID)
	e.ok(e.do("POST", "/api/work-items/"+x.ID+"/deadline-requests", map[string]any{"newDeadlineAt": target, "reason": "重新申请", "expectedVersion": x.Version}, f.dev, "q3"), 200, "重新申请")
	x = f.work(f.dev, x.ID)
	e.ok(e.do("POST", "/api/deadline-requests/"+x.PendingDeadline.ID+"/decision", map[string]any{"approve": true, "reason": "同意", "expectedVersion": x.PendingDeadline.Version}, f.lead, "x4"), 200, "通过")
	x = f.work(f.dev, x.ID)
	if x.DeadlineVersion != 2 || x.DeadlineAt.Format(time.RFC3339) != target {
		t.Fatalf("通过后截止时间未生效：%v v%d", x.DeadlineAt, x.DeadlineVersion)
	}
	// 负责人本人的工作没有独立审批人：禁止自审。
	own := f.createWork(f.lead, "lead")
	if own.ApproverID != "" {
		t.Fatalf("负责人自己的工作不应把自己作为审批人：%q", own.ApproverID)
	}
	e.ok(e.do("POST", "/api/work-items/"+own.ID+"/deadline-requests", map[string]any{"newDeadlineAt": target, "reason": "自审", "expectedVersion": own.Version}, f.lead, "q4"), 409, "禁止自审")
}

func TestRelationCycleAndLastSuperAdmin(t *testing.T) {
	e := newCollabEnv(t)
	admin := e.user("root", "role-super-admin")
	e.user("u1", "role-developer")
	e.user("u2", "role-developer")
	e.ok(e.do("PUT", "/api/reporting-relations", map[string]string{"userId": "u1", "managerId": "u2"}, admin, ""), 200, "设置上级")
	e.ok(e.do("PUT", "/api/reporting-relations", map[string]string{"userId": "u2", "managerId": "u1"}, admin, ""), 400, "循环关系")
	e.ok(e.do("PUT", "/api/reporting-relations", map[string]string{"userId": "u1", "managerId": "u1"}, admin, ""), 400, "自指")
	// 原始管理员 + root 两名超级管理员：并发停用双方，至少保留一名。
	first := e.a.store.state.Users[0].ID
	setTestSession(e.a, "admin-token", "admin")
	other := &http.Cookie{Name: "autoship_session", Value: "admin-token"}
	var wg sync.WaitGroup
	codes := make(chan int, 3)
	for _, c := range []struct {
		cookie *http.Cookie
		target string
	}{{admin, first}, {admin, "test-admin"}, {other, "root"}} {
		wg.Add(1)
		go func(cookie *http.Cookie, target string) {
			defer wg.Done()
			codes <- e.do("POST", "/api/users/"+target+"/disable", nil, cookie, "").Code
		}(c.cookie, c.target)
	}
	wg.Wait()
	close(codes)
	var n int
	_ = e.a.collab.db.QueryRow(`SELECT COUNT(DISTINCT ur.user_id) FROM user_roles ur JOIN account_lifecycle l ON l.user_id = ur.user_id AND l.state = 'active' WHERE ur.role_id = 'role-super-admin'`).Scan(&n)
	if n < 1 {
		t.Fatal("并发停用后没有保留超级管理员")
	}
	// 解绑最后一名有效超级管理员的角色同样被拒绝。
	var last string
	_ = e.a.collab.db.QueryRow(`SELECT ur.user_id FROM user_roles ur JOIN account_lifecycle l ON l.user_id = ur.user_id AND l.state = 'active' WHERE ur.role_id = 'role-super-admin' LIMIT 1`).Scan(&last)
	if n == 1 {
		token := map[string]*http.Cookie{"root": admin, "test-admin": other}[last]
		if token != nil {
			e.ok(e.do("PUT", "/api/users/"+last+"/roles", map[string]any{"roleIds": []string{"role-developer"}}, token, ""), 400, "解绑最后管理员")
		}
	}
}

func TestNotificationsDedupeAndRemindersSurviveRestart(t *testing.T) {
	f := newProjectFixture(t, 0, false)
	e := f.env
	// dev 的上级同时是项目负责人：完成通知只生成一份。
	x := f.start(f.dev, f.createWork(f.dev, "dev"))
	e.ok(e.do("POST", "/api/work-items/"+x.ID+"/complete", map[string]any{"contributionBp": 100, "note": "完成", "expectedVersion": x.Version}, f.dev, "n1"), 200, "完成")
	var count int
	_ = e.a.collab.db.QueryRow(`SELECT COUNT(*) FROM inbox_messages m JOIN notification_events ev ON ev.id = m.event_id WHERE ev.kind = 'work.completed' AND m.recipient_id = 'lead'`).Scan(&count)
	if count != 1 {
		t.Fatalf("完成通知应只给上级一份：%d", count)
	}
	notes := decodeBody[[]MyNotification](t, e.do("GET", "/api/my-notifications", nil, f.lead, ""))
	found := false
	for _, n := range notes {
		found = found || (n.Source == "project" && n.WorkID == x.ID)
	}
	if !found {
		t.Fatal("铃铛未聚合站内项目通知")
	}
	// 提醒：创建后 72 小时截止；模拟停机 5 天后恢复，只投递最近一条有意义的提醒。
	y := f.createWork(f.dev, "dev")
	var pending int
	_ = e.a.collab.db.QueryRow(`SELECT COUNT(*) FROM reminder_jobs WHERE work_id = ? AND state = 'pending'`, y.ID).Scan(&pending)
	if pending < 3 {
		t.Fatalf("应生成提前、当天、到期、逾期提醒计划：%d", pending)
	}
	e.advance(5 * 24 * time.Hour)
	reopened, err := New(e.a.store.dir, e.a.webDir)
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.Close()
	reopened.now = e.a.now
	if err = reopened.runReminderScan(context.Background(), reopened.now()); err != nil {
		t.Fatal(err)
	}
	_ = reopened.collab.db.QueryRow(`SELECT COUNT(*) FROM notification_events WHERE work_id = ? AND kind LIKE 'reminder.%'`, y.ID).Scan(&count)
	if count != 1 {
		t.Fatalf("停机恢复后应合并为一条提醒，得到 %d", count)
	}
	var kind string
	_ = reopened.collab.db.QueryRow(`SELECT kind FROM notification_events WHERE work_id = ? AND kind LIKE 'reminder.%'`, y.ID).Scan(&kind)
	if kind != "reminder.overdue" {
		t.Fatalf("恢复后应投递逾期提醒：%s", kind)
	}
	_ = reopened.collab.db.QueryRow(`SELECT COUNT(*) FROM reminder_jobs WHERE work_id = ? AND state = 'pending' AND kind = 'overdue'`, y.ID).Scan(&count)
	if count != 1 {
		t.Fatal("逾期提醒应安排下一次")
	}
	// 再次扫描不重复发送同一窗口。
	_ = reopened.runReminderScan(context.Background(), reopened.now())
	_ = reopened.collab.db.QueryRow(`SELECT COUNT(*) FROM notification_events WHERE work_id = ? AND kind LIKE 'reminder.%'`, y.ID).Scan(&count)
	if count != 1 {
		t.Fatal("重复扫描不应重复提醒")
	}
}

func TestPlanRemindersMergeAndNoBackfill(t *testing.T) {
	loc, _ := time.LoadLocation("Asia/Shanghai")
	policy := defaultReminderPolicy()
	// 截止 08:30：当天 09:00 晚于截止时间，不生成当天提醒。
	deadline := time.Date(2026, 11, 12, 8, 30, 0, 0, loc).UTC()
	now := time.Date(2026, 11, 9, 10, 0, 0, 0, loc).UTC()
	kinds := []string{}
	for _, n := range planReminders(deadline, now, policy, loc, true) {
		kinds = append(kinds, n.Kind)
	}
	if strings.Join(kinds, ",") != "advance,due,overdue" {
		t.Fatalf("提醒节点错误：%v", kinds)
	}
	// 创建时已错过提前提醒：立即提醒一次，不追溯轰炸。
	now = time.Date(2026, 11, 12, 7, 0, 0, 0, loc).UTC()
	kinds = kinds[:0]
	for _, n := range planReminders(deadline, now, policy, loc, true) {
		kinds = append(kinds, n.Kind)
	}
	if strings.Join(kinds, ",") != "immediate,due,overdue" {
		t.Fatalf("错过节点处理错误：%v", kinds)
	}
}

func TestExternalDeliveryRetryQuietHoursAndRevocation(t *testing.T) {
	f := newProjectFixture(t, 0, false)
	e := f.env
	e.a.store.mu.Lock()
	e.a.store.state.Notifications = append(e.a.store.state.Notifications, NotificationChannel{ID: "ch1", Name: "模拟渠道", Kind: "webhook", Enabled: true})
	e.a.store.mu.Unlock()
	admin := e.user("noteadmin", "role-super-admin")
	e.ok(e.do("PUT", "/api/notification-channel-grants", map[string]any{"grants": []ChannelGrant{{ChannelID: "ch1"}}}, admin, ""), 200, "授权渠道")
	e.ok(e.do("PUT", "/api/me/notification-bindings", map[string]any{"bindings": []NotificationBinding{{ChannelID: "ch1", EventKinds: []string{"work.assigned"}, Enabled: true}}}, f.dev, ""), 200, "绑定渠道")
	e.ok(e.do("PUT", "/api/me/notification-bindings", map[string]any{"bindings": []NotificationBinding{{ChannelID: "nope", EventKinds: []string{"work.assigned"}, Enabled: true}}}, f.dev2, ""), 403, "未授权渠道")
	// 免打扰：上海时间 23:00 产生的分配通知延后到 08:00 发送。
	e.mu.Lock()
	e.clock = time.Date(2026, 11, 9, 15, 0, 0, 0, time.UTC)
	e.fail = true
	e.mu.Unlock()
	f.createWork(f.lead, "dev")
	e.a.runDeliveries(context.Background(), e.a.now())
	var status string
	var next int64
	_ = e.a.collab.db.QueryRow(`SELECT status, next_attempt_at FROM notification_deliveries`).Scan(&status, &next)
	if status != "pending" || fromMS(next).Hour() != 0 {
		t.Fatalf("免打扰应延后至上海 08:00（UTC 00:00）：%s %v", status, fromMS(next))
	}
	// 渠道失败：按 1、5、15、60 分钟重试，第五次失败记为最终失败。
	e.mu.Lock()
	e.clock = fromMS(next)
	e.mu.Unlock()
	for i, wait := range append([]time.Duration{0}, deliveryBackoff...) {
		e.advance(wait)
		e.a.runDeliveries(context.Background(), e.a.now())
		_ = e.a.collab.db.QueryRow(`SELECT status FROM notification_deliveries`).Scan(&status)
		if (i < 4 && status != "pending") || (i == 4 && status != "failed") {
			t.Fatalf("第 %d 次发送后状态 %s", i+1, status)
		}
	}
	if len(e.sent) != 0 {
		t.Fatal("失败渠道不应记录成功")
	}
	// 人工重试成功。
	var id string
	_ = e.a.collab.db.QueryRow(`SELECT id FROM notification_deliveries`).Scan(&id)
	e.mu.Lock()
	e.fail = false
	e.mu.Unlock()
	e.ok(e.do("POST", "/api/notification-deliveries/"+id+"/retry", nil, admin, ""), 200, "人工重试")
	e.a.runDeliveries(context.Background(), e.a.now())
	if len(e.sent) != 1 {
		t.Fatal("人工重试未发送")
	}
	// 收件人失去访问权：未发送记录作废，不继续发送。
	f.createWork(f.lead, "dev")
	e.ok(e.do("POST", "/api/users/dev/disable", nil, admin, ""), 409, "有未完成工作项不能停用")
	_, _ = e.a.collab.db.Exec(`DELETE FROM user_roles WHERE user_id = 'dev'`)
	e.a.runDeliveries(context.Background(), e.a.now())
	_ = e.a.collab.db.QueryRow(`SELECT COUNT(*) FROM notification_deliveries WHERE status = 'void'`).Scan(&next)
	if next != 1 || len(e.sent) != 1 {
		t.Fatalf("失去访问权后应作废未发送记录：void=%d sent=%d", next, len(e.sent))
	}
}

func TestAttachmentValidationAndAccess(t *testing.T) {
	f := newProjectFixture(t, 0, false)
	e := f.env
	x := f.createWork(f.dev, "dev")
	upload := func(cookie *http.Cookie, name string, content []byte) *httptest.ResponseRecorder {
		var buf bytes.Buffer
		mw := multipart.NewWriter(&buf)
		part, _ := mw.CreateFormFile("file", name)
		_, _ = part.Write(content)
		_ = mw.Close()
		r := httptest.NewRequest("POST", "/api/work-items/"+x.ID+"/attachments", &buf)
		r.Header.Set("Content-Type", mw.FormDataContentType())
		r.Header.Set("X-AutoShip-Request", "1")
		r.AddCookie(cookie)
		w := httptest.NewRecorder()
		e.a.Handler().ServeHTTP(w, r)
		return w
	}
	e.ok(upload(f.dev, "evil.html", []byte("<script>alert(1)</script>")), 400, "不允许的类型")
	e.ok(upload(f.dev, "fake.png", []byte("<script>alert(1)</script>")), 400, "伪装图片")
	e.ok(upload(f.dev, "fake.pdf", []byte("not a pdf")), 400, "伪装 PDF")
	w := upload(f.dev, "../../etc/日志.log", []byte("正常日志内容\n"))
	e.ok(w, 201, "上传日志")
	att := decodeBody[WorkAttachment](t, w)
	if att.OriginalName != "日志.log" {
		t.Fatalf("路径穿越未清理：%s", att.OriginalName)
	}
	dl := e.do("GET", "/api/work-attachments/"+att.ID, nil, f.dev, "")
	e.ok(dl, 200, "本人下载")
	if !strings.HasPrefix(dl.Header().Get("Content-Disposition"), "attachment") || !strings.Contains(dl.Header().Get("Content-Security-Policy"), "sandbox") {
		t.Fatal("下载必须作为附件并禁止执行")
	}
	// dev2 只能看本人工作项：附件下载同样拒绝。
	e.ok(e.do("GET", "/api/work-attachments/"+att.ID, nil, f.dev2, ""), 404, "越权下载")
	e.ok(e.do("GET", "/api/work-attachments/"+att.ID+"/preview", nil, f.dev, ""), 400, "非 Markdown 附件不可预览")
	e.ok(upload(f.dev, "binary.md", []byte{0xff, 0x00}), 400, "拒绝二进制伪装 Markdown")
	markdown := "# 需求文档\n\n**说明**\n\n<script>alert(1)</script>\n"
	mdUpload := upload(f.dev, "需求.MD", []byte(markdown))
	e.ok(mdUpload, 201, "上传 Markdown")
	md := decodeBody[WorkAttachment](t, mdUpload)
	preview := e.do("GET", "/api/work-attachments/"+md.ID+"/preview", nil, f.dev, "")
	e.ok(preview, 200, "本人预览 Markdown")
	if decodeBody[map[string]string](t, preview)["content"] != markdown || preview.Header().Get("Cache-Control") != "private, no-store" {
		t.Fatal("预览必须保留原文且禁止共享缓存")
	}
	e.ok(e.do("GET", "/api/work-attachments/"+md.ID+"/preview", nil, f.dev2, ""), 404, "拒绝越权预览")
	mdDownload := e.do("GET", "/api/work-attachments/"+md.ID, nil, f.dev, "")
	e.ok(mdDownload, 200, "Markdown 仍可下载")
	if mdDownload.Body.String() != markdown || !strings.HasPrefix(mdDownload.Header().Get("Content-Type"), "text/markdown") {
		t.Fatal("Markdown 下载应保留原文及类型")
	}
	largeUpload := upload(f.dev, "large.md", bytes.Repeat([]byte("a"), (2<<20)+1))
	e.ok(largeUpload, 201, "较大 Markdown 允许上传")
	large := decodeBody[WorkAttachment](t, largeUpload)
	e.ok(e.do("GET", "/api/work-attachments/"+large.ID+"/preview", nil, f.dev, ""), 413, "较大文档提示下载")
	var pendingFiles int
	_ = e.a.collab.db.QueryRow(`SELECT COUNT(*) FROM work_attachments WHERE state = 'pending'`).Scan(&pendingFiles)
	if pendingFiles != 0 {
		t.Fatal("失败上传不应遗留待确认记录")
	}

	otherResponse := e.do("POST", "/api/projects", map[string]any{"code": "OTHER", "name": "其他项目", "ownerId": "lead", "endDate": "2026-12-31"}, f.lead, "")
	e.ok(otherResponse, 201, "创建其他项目")
	other := decodeBody[struct{ Project Project }](t, otherResponse).Project
	editOther := e.role("edit-other", []string{"project.view", "work.view", "work.edit"}, roleScope{ResourceKind: "project", Selector: "specified", ResourceID: other.ID, ItemScope: "all"})
	attachHere := e.role("attach-here", []string{"project.view", "work.view", "work.attachment"}, roleScope{ResourceKind: "project", Selector: "specified", ResourceID: f.project.ID, ItemScope: "all"})
	scoped := e.user("scoped", editOther, attachHere)
	f.setMembers(map[string]string{"dev": "lead", "dev2": "lead", "watcher": "", "scoped": "lead"})
	e.ok(e.do("DELETE", "/api/work-attachments/"+att.ID, nil, scoped, ""), 403, "其他项目编辑权限不能删除本项目他人附件")
	e.ok(e.do("DELETE", "/api/work-attachments/"+att.ID, nil, f.dev, ""), 200, "上传者仍能删除本人附件")
	editHere := e.role("edit-here", []string{"work.edit"}, roleScope{ResourceKind: "project", Selector: "specified", ResourceID: f.project.ID, ItemScope: "all"})
	if _, err := e.a.collab.db.Exec(`INSERT INTO user_roles(user_id,role_id,assigned_at) VALUES(?,?,0)`, "scoped", editHere); err != nil {
		t.Fatal(err)
	}
	e.ok(e.do("DELETE", "/api/work-attachments/"+md.ID, nil, scoped, ""), 200, "当前项目编辑权限允许删除他人附件")
}

func TestWorkAssignmentRequiresScopeAndObserverReadOnly(t *testing.T) {
	f := newProjectFixture(t, 0, false)
	e := f.env
	deadline := e.a.now().Add(48 * time.Hour).Format(time.RFC3339)
	e.ok(e.do("POST", "/api/projects/"+f.project.ID+"/work-items", map[string]any{"workProjectName": "小程序", "title": "给别人", "typeId": "type-task", "priority": "normal", "assigneeId": "dev2", "deadlineAt": deadline}, f.dev, ""), 403, "研发指派他人")
	x := f.createWork(f.lead, "dev")
	e.ok(e.do("GET", "/api/work-items/"+x.ID, nil, f.viewer, ""), 200, "观察者查看")
	e.ok(e.do("PATCH", "/api/work-items/"+x.ID, map[string]any{"title": "改", "expectedVersion": x.Version}, f.viewer, ""), 403, "观察者修改")
	e.ok(e.do("POST", "/api/work-items/"+x.ID+"/assign", map[string]any{"assigneeId": "dev2", "expectedVersion": x.Version}, f.lead, ""), 200, "负责人转交")
	if w := e.do("GET", "/api/work-items/"+x.ID, nil, f.dev, ""); w.Code != 404 {
		t.Fatalf("转交后原负责人不应继续查看：%d", w.Code)
	}
}

// 例外改期的审计应记录改期前的截止时间，时间线不重复展示同一次改期。
func TestDeadlineOverrideAuditKeepsPreviousDeadline(t *testing.T) {
	f := newProjectFixture(t, 0, false)
	e := f.env
	x := f.createWork(f.lead, "dev")
	admin := e.user("override-admin", "role-super-admin")
	target := e.a.now().Add(10 * 24 * time.Hour).UTC().Truncate(time.Minute)
	e.ok(e.do("POST", "/api/work-items/"+x.ID+"/deadline-override", map[string]any{"newDeadlineAt": target.Format(time.RFC3339), "reason": "客户要求", "confirmed": true, "expectedVersion": x.Version}, admin, "ov"), 200, "例外改期")
	var before, after string
	if err := e.a.collab.db.QueryRow(`SELECT before, after FROM audit_events WHERE action = 'deadline.override' AND resource_id = ?`, x.ID).Scan(&before, &after); err != nil {
		t.Fatal(err)
	}
	var b, a time.Time
	_ = json.Unmarshal([]byte(before), &b)
	_ = json.Unmarshal([]byte(after), &a)
	if !b.Equal(x.DeadlineAt) || !a.Equal(target) {
		t.Fatalf("审计前后值错误：%s → %s", before, after)
	}
	entries := decodeBody[[]TimelineEntry](t, e.do("GET", "/api/work-items/"+x.ID+"/timeline", nil, admin, ""))
	count := 0
	for _, en := range entries {
		if strings.Contains(en.Action, "override") {
			count++
		}
	}
	if count != 1 {
		t.Fatalf("时间线中例外改期应只出现一次，实际 %d 次", count)
	}
}
