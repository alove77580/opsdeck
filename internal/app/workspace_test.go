//go:build commercial

// 作者：Lethe；创建日期：2026-12-20。
package app

import (
	"bytes"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

type workspaceTestEnv struct {
	t     *testing.T
	a     *App
	admin []*http.Cookie
}

func newWorkspaceTestEnv(t *testing.T) *workspaceTestEnv {
	t.Helper()
	a, _, admin := oauthTestApp(t)
	t.Setenv("AUTOSHIP_CLOUD_MODE", "true")
	return &workspaceTestEnv{t: t, a: a, admin: admin}
}
func (e *workspaceTestEnv) user(id string) []*http.Cookie {
	e.t.Helper()
	u := User{ID: id, Username: id, Email: id + "@example.invalid", Name: "测试成员" + id}
	e.a.store.mu.Lock()
	e.a.store.state.Users = append(e.a.store.state.Users, u)
	e.a.store.mu.Unlock()
	if err := e.a.collab.write(context.Background(), func(tx *sql.Tx) error {
		_, err := tx.Exec(`INSERT INTO account_lifecycle(user_id,state,permission_version,display_name,updated_at) VALUES(?,'active',1,?,0)`, id, u.Name)
		return err
	}); err != nil {
		e.t.Fatal(err)
	}
	ws, err := e.a.ensurePersonalWorkspace(u)
	if err != nil {
		e.t.Fatal(err)
	}
	if ws.ID != "ws_p_"+id {
		e.t.Fatal("个人空间编号错误")
	}
	token, err := oauthRandom()
	if err != nil {
		e.t.Fatal(err)
	}
	e.a.mu.Lock()
	e.a.sessions[sessionKey(token)] = session{User: u, Expires: e.a.sessionNow().Add(time.Hour)}
	e.a.mu.Unlock()
	return []*http.Cookie{{Name: "autoship_session", Value: token}}
}
func (e *workspaceTestEnv) do(method, path, ws string, body any, cookies []*http.Cookie) *httptest.ResponseRecorder {
	e.t.Helper()
	raw, _ := json.Marshal(body)
	r := httptest.NewRequest(method, path, bytes.NewReader(raw))
	r.Header.Set("Content-Type", "application/json")
	r.Header.Set("X-AutoShip-Request", "1")
	if ws != "" {
		r.Header.Set("X-OpsDeck-Workspace", ws)
	}
	for _, c := range cookies {
		r.AddCookie(c)
	}
	w := httptest.NewRecorder()
	e.a.Handler().ServeHTTP(w, r)
	return w
}
func workspaceStatus(t *testing.T, w *httptest.ResponseRecorder, want int) {
	t.Helper()
	if w.Code != want {
		t.Fatalf("期望状态 %d，实际 %d：%s", want, w.Code, w.Body.String())
	}
}
func workspaceDecode[T any](t *testing.T, w *httptest.ResponseRecorder) T {
	t.Helper()
	var v T
	if err := json.Unmarshal(w.Body.Bytes(), &v); err != nil {
		t.Fatal(err)
	}
	return v
}
func (e *workspaceTestEnv) org(c []*http.Cookie, name string) string {
	e.t.Helper()
	w := e.do("POST", "/api/workspaces", "", map[string]string{"name": name}, c)
	workspaceStatus(e.t, w, 201)
	return workspaceDecode[Workspace](e.t, w).ID
}
func (e *workspaceTestEnv) invite(c []*http.Cookie, id, role string, uses int) WorkspaceInvite {
	e.t.Helper()
	w := e.do("POST", "/api/workspaces/"+id+"/invites", "", map[string]any{"role": role, "maxUses": uses}, c)
	workspaceStatus(e.t, w, 201)
	return workspaceDecode[struct {
		Invite WorkspaceInvite `json:"invite"`
	}](e.t, w).Invite
}
func (e *workspaceTestEnv) server(c []*http.Cookie, ws, name string) Server {
	e.t.Helper()
	password, err := oauthRandom()
	if err != nil {
		e.t.Fatal(err)
	}
	w := e.do("POST", "/api/servers", ws, map[string]any{"name": name, "host": "example.invalid", "port": 22, "username": "tester", "fingerprint": "SHA256:模拟指纹", "password": password, "workspaceId": "ws_p_其他用户"}, c)
	workspaceStatus(e.t, w, 200)
	s := workspaceDecode[Server](e.t, w)
	if s.WorkspaceID != ws && ws != "" {
		e.t.Fatal("服务器归属被请求正文覆盖")
	}
	return s
}
func (e *workspaceTestEnv) plan(id, plan string) {
	e.t.Helper()
	e.a.store.mu.Lock()
	defer e.a.store.mu.Unlock()
	if e.a.store.state.Subscriptions == nil {
		e.a.store.state.Subscriptions = map[string]UserSubscription{}
	}
	e.a.store.state.Subscriptions[id] = UserSubscription{UserID: id, Plan: plan}
}

func TestWorkspacePersonalIsolation(t *testing.T) {
	e := newWorkspaceTestEnv(t)
	a, b := e.user("成员甲"), e.user("成员乙")
	s := e.server(a, "", "个人秘密服务器")
	if s.WorkspaceID != "ws_p_成员甲" {
		t.Fatal("个人资源未绑定本人空间")
	}
	for _, c := range [][]*http.Cookie{b, e.admin} {
		for _, path := range []string{"/api/servers", "/api/account/servers"} {
			w := e.do("GET", path, "", nil, c)
			workspaceStatus(t, w, 200)
			if strings.Contains(w.Body.String(), s.ID) || strings.Contains(w.Body.String(), s.Name) {
				t.Fatal("其他用户或超级管理员看到了个人服务器")
			}
		}
		for _, op := range []struct{ method, path string }{{"POST", "/api/servers/" + s.ID + "/test-connection"}, {"DELETE", "/api/servers/" + s.ID}, {"GET", "/api/servers/" + s.ID + "/discovery"}} {
			w := e.do(op.method, op.path, "", nil, c)
			if w.Code != 403 && w.Code != 404 {
				t.Fatalf("跨空间操作应在连接前拒绝：%d", w.Code)
			}
		}
		workspaceStatus(t, e.do("GET", "/api/account/servers?workspaceId=ws_p_成员甲", "", nil, c), 403)
		workspaceStatus(t, e.do("GET", "/api/account/servers", "ws_p_成员甲", nil, c), 403)
	}
	workspaceStatus(t, e.do("POST", "/api/users", "", map[string]string{}, b), 403)
	w := e.do("GET", "/api/account/servers?workspaceId=ws_p_成员乙", "ws_p_成员甲", nil, a)
	workspaceStatus(t, w, 200)
	result := workspaceDecode[struct {
		Servers []accountServerItem `json:"servers"`
		Used    int                 `json:"used"`
	}](t, w)
	if result.Used != 1 || result.Servers[0].WorkspaceID != "ws_p_成员甲" {
		t.Fatal("请求头优先级或服务器工作区字段不正确")
	}
	workspaceStatus(t, e.do("GET", "/api/account/servers?workspaceId=ws_p_成员甲", "", nil, a), 200)
}
func TestWorkspaceOrganizationInvitesAndRevocation(t *testing.T) {
	e := newWorkspaceTestEnv(t)
	a, b, c := e.user("甲"), e.user("乙"), e.user("丙")
	personal := e.server(a, "", "私有资源")
	id := e.org(a, "隔离组织")
	s := e.server(a, id, "组织资源")
	inv := e.invite(a, id, "ops", 1)
	preview := e.do("GET", "/api/invites/"+inv.Token, "", nil, nil)
	workspaceStatus(t, preview, 200)
	for _, sensitive := range []string{"members", "email", "createdBy", "甲@example.invalid", s.ID, personal.ID} {
		if strings.Contains(preview.Body.String(), sensitive) {
			t.Fatal("公开预览泄漏了敏感字段")
		}
	}
	workspaceStatus(t, e.do("POST", "/api/invites/"+inv.Token+"/accept", "", nil, b), 200)
	workspaceStatus(t, e.do("POST", "/api/invites/"+inv.Token+"/accept", "", nil, c), 400)
	w := e.do("GET", "/api/servers", id, nil, b)
	workspaceStatus(t, w, 200)
	if !strings.Contains(w.Body.String(), s.ID) || strings.Contains(w.Body.String(), personal.ID) {
		t.Fatal("组织服务器隔离失败")
	}
	w = e.do("GET", "/api/workspaces", "", nil, b)
	workspaceStatus(t, w, 200)
	if !strings.Contains(w.Body.String(), `"serverCount":1`) {
		t.Fatal("工作区摘要缺少服务器数量")
	}
	workspaceStatus(t, e.do("GET", "/api/account/servers?workspaceId="+id, "", nil, b), 200)
	workspaceStatus(t, e.do("PATCH", "/api/workspaces/"+id+"/members/乙", "", map[string]string{"role": "viewer"}, a), 200)
	workspaceStatus(t, e.do("DELETE", "/api/servers/"+s.ID, id, nil, b), 403)
	workspaceStatus(t, e.do("DELETE", "/api/workspaces/"+id+"/members/乙", "", nil, b), 200)
	workspaceStatus(t, e.do("GET", "/api/servers", id, nil, b), 403)
	unlimited := e.invite(a, id, "developer", 0)
	workspaceStatus(t, e.do("POST", "/api/invites/"+unlimited.Token+"/accept", "", nil, b), 200)
	workspaceStatus(t, e.do("DELETE", "/api/workspaces/"+id+"/members/乙", "", nil, a), 200)
	workspaceStatus(t, e.do("GET", "/api/account/servers", id, nil, b), 403)
	revoked := e.invite(a, id, "viewer", 0)
	workspaceStatus(t, e.do("DELETE", "/api/workspaces/"+id+"/invites/"+revoked.Token, "", nil, a), 200)
	workspaceStatus(t, e.do("POST", "/api/invites/"+revoked.Token+"/accept", "", nil, c), 400)
	expired := e.invite(a, id, "viewer", 0)
	e.a.workspaces.mu.Lock()
	for i := range e.a.workspaces.data.Invites {
		if e.a.workspaces.data.Invites[i].Token == expired.Token {
			e.a.workspaces.data.Invites[i].ExpiresAt = e.a.sessionNow().Add(-time.Second)
		}
	}
	e.a.workspaces.mu.Unlock()
	workspaceStatus(t, e.do("POST", "/api/invites/"+expired.Token+"/accept", "", nil, c), 400)
	workspaceStatus(t, e.do("DELETE", "/api/workspaces/"+id, "", nil, a), 200)
	workspaceStatus(t, e.do("GET", "/api/servers", id, nil, a), 403)
}
func TestWorkspaceQuotas(t *testing.T) {
	for _, tc := range []struct {
		plan                  string
		create, join, members int
	}{{"free", 1, 2, 3}, {"pro", 3, 5, 10}} {
		t.Run(tc.plan, func(t *testing.T) {
			e := newWorkspaceTestEnv(t)
			owner := e.user("组织所有者")
			e.plan("组织所有者", tc.plan)
			var target string
			for i := 0; i < tc.create; i++ {
				id := e.org(owner, fmt.Sprint("组织", i))
				if i == 0 {
					target = id
				}
			}
			workspaceStatus(t, e.do("POST", "/api/workspaces", "", map[string]string{"name": "超过组织配额"}, owner), 403)
			inv := e.invite(owner, target, "viewer", 0)
			for i := 0; i < tc.members-1; i++ {
				c := e.user(fmt.Sprint("成员", i))
				workspaceStatus(t, e.do("POST", "/api/invites/"+inv.Token+"/accept", "", nil, c), 200)
			}
			extra := e.user("超额成员")
			workspaceStatus(t, e.do("POST", "/api/invites/"+inv.Token+"/accept", "", nil, extra), 403)
			joiner := e.user("加入者")
			e.plan("加入者", tc.plan)
			for i := 0; i < tc.join+1; i++ {
				o := e.user(fmt.Sprint("外部所有者", i))
				org := e.org(o, fmt.Sprint("外部组织", i))
				invite := e.invite(o, org, "ops", 0)
				want := 200
				if i == tc.join {
					want = 403
				}
				workspaceStatus(t, e.do("POST", "/api/invites/"+invite.Token+"/accept", "", nil, joiner), want)
			}
		})
	}
}
func TestWorkspacePricingAndPersistence(t *testing.T) {
	e := newWorkspaceTestEnv(t)
	plans := defaultPricingCatalog()
	plans[0].MaxCreateOrgs = 4
	plans[0].MaxJoinOrgs = 7
	plans[0].MaxOrgMembers = 11
	workspaceStatus(t, e.do("POST", "/api/admin/commercial/pricing", "", map[string]any{"plans": plans}, e.admin), 200)
	for _, path := range []string{"/api/admin/commercial/pricing", "/api/public/pricing"} {
		w := e.do("GET", path, "", nil, e.admin)
		workspaceStatus(t, w, 200)
		v := workspaceDecode[struct {
			Plans []PlanPricingConfig `json:"plans"`
		}](t, w)
		if v.Plans[0].MaxCreateOrgs != 4 || v.Plans[0].MaxJoinOrgs != 7 || v.Plans[0].MaxOrgMembers != 11 {
			t.Fatal("定价组织配额丢失")
		}
	}
	c := e.user("持久化用户")
	id := e.org(c, "持久化组织")
	e.server(c, id, "持久化服务器")
	e.a.store.mu.RLock()
	sub := e.a.effectiveSubscriptionLocked(User{ID: "持久化用户"}, e.a.sessionNow())
	e.a.store.mu.RUnlock()
	if sub.MaxCreateOrgs != 4 || sub.MaxJoinOrgs != 7 || sub.MaxOrgMembers != 11 {
		t.Fatal("订阅未继承动态配额")
	}
	raw, err := os.ReadFile(filepath.Join(e.a.store.dir, "workspaces.json"))
	if err != nil || !bytes.Contains(raw, []byte(id)) {
		t.Fatal("组织未持久化")
	}
	plans[0].MaxOrgMembers = -1
	workspaceStatus(t, e.do("POST", "/api/admin/commercial/pricing", "", map[string]any{"plans": plans}, e.admin), 400)
}
func TestWorkspaceInviteAtomicUse(t *testing.T) {
	e := newWorkspaceTestEnv(t)
	owner := e.user("邀请所有者")
	b, c := e.user("并发甲"), e.user("并发乙")
	id := e.org(owner, "并发组织")
	inv := e.invite(owner, id, "viewer", 1)
	var wg sync.WaitGroup
	codes := make(chan int, 2)
	for _, cookies := range [][]*http.Cookie{b, c} {
		wg.Add(1)
		go func(cookies []*http.Cookie) {
			defer wg.Done()
			codes <- e.do("POST", "/api/invites/"+inv.Token+"/accept", "", nil, cookies).Code
		}(cookies)
	}
	wg.Wait()
	close(codes)
	success := 0
	for code := range codes {
		if code == 200 {
			success++
		}
	}
	if success != 1 {
		t.Fatal("一次邀请被并发重复消费")
	}
}
func TestDesktopAuthPKCE(t *testing.T) {
	e := newWorkspaceTestEnv(t)
	c := e.user("桌面用户")
	org := e.org(c, "桌面组织")
	verifier, err := oauthRandom()
	if err != nil {
		t.Fatal(err)
	}
	sum := sha256.Sum256([]byte(verifier))
	challenge := base64.RawURLEncoding.EncodeToString(sum[:])
	approve := func() string {
		w := e.do("POST", "/api/auth/desktop/approve", "", map[string]any{"codeChallenge": challenge, "codeChallengeMethod": "S256", "state": "随机状态示例", "deviceName": "测试桌面", "redirectUri": "opsdeck://auth/callback"}, c)
		workspaceStatus(t, w, 200)
		v := workspaceDecode[struct {
			Code        string `json:"code"`
			CallbackURL string `json:"callbackUrl"`
		}](t, w)
		if !strings.HasPrefix(v.CallbackURL, "opsdeck://auth/callback?") {
			t.Fatal("桌面回调不正确")
		}
		return v.Code
	}
	exchange := func(code, v string) *httptest.ResponseRecorder {
		return e.do("POST", "/api/auth/desktop/token", "", map[string]string{"code": code, "codeVerifier": v}, nil)
	}
	code := approve()
	wrong, _ := oauthRandom()
	workspaceStatus(t, exchange(code, wrong), 400)
	result := exchange(code, verifier)
	workspaceStatus(t, result, 200)
	out := workspaceDecode[struct {
		SessionToken string      `json:"sessionToken"`
		Workspaces   []Workspace `json:"workspaces"`
	}](t, result)
	if out.SessionToken == "" || len(out.Workspaces) != 2 || !strings.Contains(result.Body.String(), org) {
		t.Fatal("换票未返回会话与全部工作区")
	}
	if len(result.Result().Cookies()) == 0 {
		t.Fatal("缺少桌面登录 Cookie")
	}
	workspaceStatus(t, exchange(code, verifier), 400)
	r := httptest.NewRequest("GET", "/api/workspaces", nil)
	r.Header.Set("Authorization", "Bearer "+out.SessionToken)
	w := httptest.NewRecorder()
	e.a.Handler().ServeHTTP(w, r)
	workspaceStatus(t, w, 200)
	expired := approve()
	e.a.mu.Lock()
	g := e.a.desktopCodes[sessionKey(expired)]
	g.Expires = e.a.sessionNow().Add(-time.Second)
	e.a.desktopCodes[sessionKey(expired)] = g
	e.a.mu.Unlock()
	workspaceStatus(t, exchange(expired, verifier), 400)
	limit := approve()
	denied := exchange(limit, verifier)
	workspaceStatus(t, denied, 403)
	if !strings.Contains(denied.Body.String(), "DEVICE_LIMIT_REACHED") {
		t.Fatal("设备上限未返回稳定错误编码")
	}
	workspaceStatus(t, e.do("POST", "/api/auth/desktop/approve", "", map[string]string{"codeChallenge": challenge, "codeChallengeMethod": "S256", "state": "状态", "redirectUri": "https://example.invalid/"}, c), 400)
}

func TestWorkspaceRegistrationAndResourceTypes(t *testing.T) {
	e := newWorkspaceTestEnv(t)
	register := func(name string) (User, []*http.Cookie) {
		password, _ := oauthRandom()
		email := name + "@outlook.com"
		code, _ := oauthRandom()
		e.a.commercial.mu.Lock()
		e.a.commercial.codes["register:"+email] = &emailVerifyEntry{Code: code, Purpose: "register", ExpiresAt: e.a.sessionNow().Add(time.Minute)}
		e.a.commercial.mu.Unlock()
		w := e.do("POST", "/api/auth/register", "", map[string]string{"username": name, "email": email, "password": password, "code": code}, nil)
		workspaceStatus(t, w, 201)
		u := workspaceDecode[struct {
			User User `json:"user"`
		}](t, w).User
		var roles int
		if err := e.a.collab.db.QueryRow(`SELECT COUNT(*) FROM user_roles WHERE user_id=? AND role_id='role-ops'`, u.ID).Scan(&roles); err != nil || roles != 0 {
			t.Fatal("云端注册用户错误绑定了全局运维角色")
		}
		e.a.workspaces.mu.Lock()
		ws, m, err := e.a.memberWorkspaceLocked("ws_p_"+u.ID, u.ID)
		e.a.workspaces.mu.Unlock()
		if err != nil || ws.Type != "personal" || m.Role != "owner" {
			t.Fatal("注册时没有建立个人空间")
		}
		return u, w.Result().Cookies()
	}
	u, a := register("workspace_alpha")
	_, b := register("workspace_beta")
	s := e.server(a, "", "注册用户服务器")
	ws := "ws_p_" + u.ID
	artifactID := newID()
	taskID := newID()
	scriptID := newID()
	dbID := newID()
	e.a.store.mu.Lock()
	e.a.store.state.Artifacts = append(e.a.store.state.Artifacts, Artifact{ID: artifactID, WorkspaceID: ws, Name: "个人安装包", Kind: "jar"})
	e.a.store.state.Tasks = append(e.a.store.state.Tasks, Task{ID: taskID, WorkspaceID: ws, ServerID: s.ID, ServerName: s.Name, Kind: "jar", Status: "succeeded", ActorID: u.ID})
	e.a.store.state.Scripts = append(e.a.store.state.Scripts, RemoteScript{ID: scriptID, WorkspaceID: ws, ServerID: s.ID, Name: "个人脚本"})
	e.a.store.state.Databases = append(e.a.store.state.Databases, DatabaseConnection{ID: dbID, WorkspaceID: ws, Name: "个人数据库"})
	e.a.store.mu.Unlock()
	for _, cookies := range [][]*http.Cookie{b, e.admin} {
		for _, path := range []string{"/api/servers", "/api/account/servers", "/api/tasks", "/api/artifacts", "/api/scripts", "/api/databases"} {
			w := e.do("GET", path, "", nil, cookies)
			workspaceStatus(t, w, 200)
			for _, id := range []string{s.ID, artifactID, taskID, scriptID, dbID} {
				if strings.Contains(w.Body.String(), id) {
					t.Fatalf("列表泄漏其他用户资源：%s", path)
				}
			}
		}
		for _, op := range []struct{ method, path string }{{"GET", "/api/tasks/" + taskID}, {"DELETE", "/api/artifacts/" + artifactID}, {"DELETE", "/api/scripts/" + scriptID}, {"DELETE", "/api/databases/" + dbID}, {"POST", "/api/databases/" + dbID + "/test"}, {"POST", "/api/servers/" + s.ID + "/test-connection"}} {
			w := e.do(op.method, op.path, "", nil, cookies)
			if w.Code != 403 && w.Code != 404 {
				t.Fatalf("跨空间接口未拒绝：%s，状态 %d", op.path, w.Code)
			}
		}
		workspaceStatus(t, e.do("POST", "/api/tasks", "", map[string]string{"kind": "jar", "serverId": s.ID, "artifactId": artifactID}, cookies), 403)
	}
	runtime := e.a.oauthState()
	runtime.mu.Lock()
	third, err := e.a.oauthCreateUser(httptest.NewRequest("GET", "http://localhost/", nil), oauthBinding{Provider: "github", Key: "测试第三方身份", Nickname: "第三方用户", Email: "workspace_oauth@outlook.com", EmailVerified: true}, runtime)
	runtime.mu.Unlock()
	if err != nil {
		t.Fatal(err)
	}
	var count int
	err = e.a.collab.db.QueryRow(`SELECT COUNT(*) FROM user_roles WHERE user_id=? AND role_id='role-ops'`, third.ID).Scan(&count)
	if err != nil || count != 0 {
		t.Fatal("云端第三方账号错误绑定全局角色")
	}
	login := httptest.NewRecorder()
	if err = e.a.oauthLogin(login, httptest.NewRequest("POST", "http://localhost/", nil), third.ID); err != nil {
		t.Fatal(err)
	}
	e.a.workspaces.mu.Lock()
	_, _, err = e.a.memberWorkspaceLocked("ws_p_"+third.ID, third.ID)
	e.a.workspaces.mu.Unlock()
	if err != nil {
		t.Fatal("第三方新账号缺少个人空间")
	}
}

func TestWorkspaceLegacyMigrationAndRestart(t *testing.T) {
	a, _, _ := oauthTestApp(t)
	a.store.mu.Lock()
	admin := a.store.state.Users[0]
	a.store.state.Servers = append(a.store.state.Servers, Server{ID: newID(), Name: "历史服务器"})
	a.store.state.Artifacts = append(a.store.state.Artifacts, Artifact{ID: newID(), Name: "历史安装包"})
	a.store.state.Databases = append(a.store.state.Databases, DatabaseConnection{ID: newID(), Name: "历史数据库"})
	a.store.state.Tasks = append(a.store.state.Tasks, Task{ID: newID(), ServerID: a.store.state.Servers[0].ID, Status: "succeeded"})
	a.store.state.Scripts = append(a.store.state.Scripts, RemoteScript{ID: newID(), ServerID: a.store.state.Servers[0].ID})
	if err := a.store.saveLocked(); err != nil {
		t.Fatal(err)
	}
	a.store.mu.Unlock()
	// 模拟升级前尚无工作区字段的持久化数据。
	filename := filepath.Join(a.store.dir, "state.json")
	raw, err := os.ReadFile(filename)
	if err != nil {
		t.Fatal(err)
	}
	var state map[string]any
	if err = json.Unmarshal(raw, &state); err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{"servers", "artifacts", "databases", "tasks", "scripts"} {
		for _, v := range state[key].([]any) {
			delete(v.(map[string]any), "workspaceId")
		}
	}
	state["pricingPlans"] = []map[string]any{{"code": "free", "maxServers": 5, "maxDevices": 2}, {"code": "enterprise", "maxCreateOrgs": 0, "maxJoinOrgs": 0, "maxOrgMembers": 0}}
	raw, _ = json.Marshal(state)
	if err = os.WriteFile(filename, raw, 0600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("AUTOSHIP_CLOUD_MODE", "true")
	reopened, err := New(a.store.dir, "")
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.Close()
	want := "ws_p_" + admin.ID
	reopened.store.mu.RLock()
	for _, ws := range []string{reopened.store.state.Servers[0].WorkspaceID, reopened.store.state.Artifacts[0].WorkspaceID, reopened.store.state.Databases[0].WorkspaceID, reopened.store.state.Tasks[0].WorkspaceID, reopened.store.state.Scripts[0].WorkspaceID} {
		if ws != want {
			t.Fatalf("旧数据归属迁移错误：%s", ws)
		}
	}
	free, _ := reopened.effectivePlanSpecLocked("free")
	enterprise, _ := reopened.effectivePlanSpecLocked("enterprise")
	reopened.store.mu.RUnlock()
	if free.MaxCreateOrgs != 1 || free.MaxJoinOrgs != 2 || free.MaxOrgMembers != 3 || enterprise.MaxOrgMembers != 0 {
		t.Fatal("旧配置默认配额或显式不限配额迁移错误")
	}
}

func TestWorkspaceServerQuotaAndDatabaseOwnership(t *testing.T) {
	e := newWorkspaceTestEnv(t)
	a, b := e.user("配额所有者"), e.user("其他空间所有者")
	e.plan("配额所有者", "pro")
	e.a.store.mu.Lock()
	sub := e.a.store.state.Subscriptions["配额所有者"]
	sub.MaxServers = 1
	e.a.store.state.Subscriptions["配额所有者"] = sub
	e.a.store.mu.Unlock()
	e.server(b, "", "其他账号服务器")
	e.server(a, "", "配额个人服务器")
	id := e.org(a, "配额组织")
	e.server(a, id, "配额组织服务器")
	for _, ws := range []string{"ws_p_配额所有者", id} {
		w := e.do("POST", "/api/servers", ws, map[string]any{"name": "超额服务器", "host": "example.invalid", "port": 22, "username": "tester", "fingerprint": "SHA256:模拟指纹"}, a)
		workspaceStatus(t, w, 403)
		view := e.do("GET", "/api/account/servers", ws, nil, a)
		workspaceStatus(t, view, 200)
		v := workspaceDecode[struct {
			Used       int `json:"used"`
			MaxServers int `json:"maxServers"`
		}](t, view)
		if v.Used != 1 || v.MaxServers != 1 {
			t.Fatal("服务器额度未按当前工作区计算")
		}
	}
	password, _ := oauthRandom()
	w := e.do("POST", "/api/databases", id, map[string]any{"name": "组织数据库", "driver": "mysql", "host": "example.invalid", "port": 3306, "username": "tester", "password": password}, a)
	workspaceStatus(t, w, 200)
	db := workspaceDecode[DatabaseConnection](t, w)
	if db.WorkspaceID != id || db.Secret != "" || db.SSHSecret != "" {
		t.Fatal("数据库归属错误或泄漏认证密文")
	}
	workspaceStatus(t, e.do("GET", "/api/databases", id, nil, b), 403)
	w = e.do("GET", "/api/databases", "", nil, a)
	workspaceStatus(t, w, 200)
	if strings.Contains(w.Body.String(), db.ID) {
		t.Fatal("个人空间看到了组织数据库")
	}
}

func TestDesktopAuthDisabledAndConcurrentConsumption(t *testing.T) {
	e := newWorkspaceTestEnv(t)
	cookies := e.user("桌面并发用户")
	e.plan("桌面并发用户", "enterprise")
	verifier, _ := oauthRandom()
	sum := sha256.Sum256([]byte(verifier))
	challenge := base64.RawURLEncoding.EncodeToString(sum[:])
	approve := func() string {
		w := e.do("POST", "/api/auth/desktop/approve", "", map[string]string{"codeChallenge": challenge, "codeChallengeMethod": "S256", "state": "测试状态"}, cookies)
		workspaceStatus(t, w, 200)
		return workspaceDecode[struct {
			Code string `json:"code"`
		}](t, w).Code
	}
	code := approve()
	var wg sync.WaitGroup
	codes := make(chan int, 2)
	for i := 0; i < 2; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			codes <- e.do("POST", "/api/auth/desktop/token", "", map[string]string{"code": code, "codeVerifier": verifier}, nil).Code
		}()
	}
	wg.Wait()
	close(codes)
	success := 0
	for status := range codes {
		if status == 200 {
			success++
		}
	}
	if success != 1 {
		t.Fatal("桌面授权码被并发重复消费")
	}
	code = approve()
	e.a.store.mu.Lock()
	for i := range e.a.store.state.Users {
		if e.a.store.state.Users[i].ID == "桌面并发用户" {
			e.a.store.state.Users[i].Disabled = true
		}
	}
	e.a.store.mu.Unlock()
	workspaceStatus(t, e.do("POST", "/api/auth/desktop/token", "", map[string]string{"code": code, "codeVerifier": verifier}, nil), 403)
}

func TestWorkspaceMemberServerAssignment(t *testing.T) {
	e := newWorkspaceTestEnv(t)
	owner, member := e.user("组织所有者"), e.user("受限组员")
	e.plan("组织所有者", "pro")
	e.plan("受限组员", "pro")
	wsID := e.org(owner, "权限分配组织")
	otherWS := e.org(owner, "另一组织")

	srvA := e.server(owner, wsID, "服务器A").ID
	srvB := e.server(owner, wsID, "服务器B").ID
	srvOther := e.server(owner, otherWS, "其他组织服务器").ID

	e.a.store.mu.Lock()
	e.a.store.state.Tasks = append(e.a.store.state.Tasks,
		Task{ID: "task-srv-a", WorkspaceID: wsID, ServerID: srvA, Kind: "jar", Status: "success"},
		Task{ID: "task-srv-b", WorkspaceID: wsID, ServerID: srvB, Kind: "jar", Status: "success"},
	)
	e.a.store.mu.Unlock()

	inv := e.do("POST", "/api/workspaces/"+wsID+"/invites", "", map[string]any{"role": "ops", "expiresHours": 24, "maxUses": 2}, owner)
	workspaceStatus(t, inv, 201)
	token := workspaceDecode[struct {
		Invite WorkspaceInvite `json:"invite"`
	}](t, inv).Invite.Token
	workspaceStatus(t, e.do("POST", "/api/invites/"+token+"/accept", "", nil, member), 200)

	// 组员不能自行修改自己的服务器分配。
	workspaceStatus(t, e.do("PATCH", "/api/workspaces/"+wsID+"/members/受限组员", "", map[string]any{
		"restrictServers":  true,
		"allowedServerIds": []string{srvA},
	}, member), 403)

	// 所有者限制组员仅可访问服务器A（同时传入其他组织服务器应被自动过滤）。
	workspaceStatus(t, e.do("PATCH", "/api/workspaces/"+wsID+"/members/受限组员", "", map[string]any{
		"restrictServers":  true,
		"allowedServerIds": []string{srvA, srvOther},
	}, owner), 200)

	// 验证工作区列表中的 serverCount 仅统计被分配的服务器。
	wsResp := e.do("GET", "/api/workspaces", "", nil, member)
	workspaceStatus(t, wsResp, 200)
	var wsList struct {
		Workspaces []struct {
			ID          string `json:"id"`
			ServerCount int    `json:"serverCount"`
		} `json:"workspaces"`
	}
	wsList = workspaceDecode[struct {
		Workspaces []struct {
			ID          string `json:"id"`
			ServerCount int    `json:"serverCount"`
		} `json:"workspaces"`
	}](t, wsResp)
	for _, item := range wsList.Workspaces {
		if item.ID == wsID && item.ServerCount != 1 {
			t.Fatalf("受限组员看到的工作区服务器数量应为 1，实际为 %d", item.ServerCount)
		}
	}

	// 验证服务器列表、个人控制台服务器列表均只包含服务器A。
	for _, path := range []string{"/api/servers", "/api/account/servers"} {
		w := e.do("GET", path, wsID, nil, member)
		workspaceStatus(t, w, 200)
		if !strings.Contains(w.Body.String(), srvA) || strings.Contains(w.Body.String(), srvB) || strings.Contains(w.Body.String(), srvOther) {
			t.Fatalf("%s 未按成员分配过滤服务器：%s", path, w.Body.String())
		}
	}

	// 验证任务列表仅包含服务器A的任务。
	tasksResp := e.do("GET", "/api/tasks", wsID, nil, member)
	workspaceStatus(t, tasksResp, 200)
	if !strings.Contains(tasksResp.Body.String(), "task-srv-a") || strings.Contains(tasksResp.Body.String(), "task-srv-b") {
		t.Fatalf("任务列表未按成员服务器分配过滤：%s", tasksResp.Body.String())
	}

	// 验证未分配服务器和其任务详情均返回 404。
	workspaceStatus(t, e.do("GET", "/api/tasks/task-srv-a", wsID, nil, member), 200)
	workspaceStatus(t, e.do("GET", "/api/tasks/task-srv-b", wsID, nil, member), 404)
	workspaceStatus(t, e.do("GET", "/api/servers/"+srvB+"/overview", wsID, nil, member), 404)

	// 取消限制后可重新看到全部组织服务器与任务。
	workspaceStatus(t, e.do("PATCH", "/api/workspaces/"+wsID+"/members/受限组员", "", map[string]any{
		"restrictServers": false,
	}, owner), 200)
	tasksResp = e.do("GET", "/api/tasks", wsID, nil, member)
	workspaceStatus(t, tasksResp, 200)
	if !strings.Contains(tasksResp.Body.String(), "task-srv-a") || !strings.Contains(tasksResp.Body.String(), "task-srv-b") {
		t.Fatalf("解除限制后应恢复全部组织任务可见性：%s", tasksResp.Body.String())
	}
}
