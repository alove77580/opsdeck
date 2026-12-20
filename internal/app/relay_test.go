//go:build commercial

// 作者：Lethe；创建日期：2026-12-18。
// 官方多中继池控制面单元测试：节点登记、心跳鉴权、90% 流量排空、离线摘除与公开发现缓存头校验。
package app

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestRelayLifecycleHeartbeatQuotaDrainAndDiscovery(t *testing.T) {
	a, _, cookies := newCommercialTestApp(t, true)
	h := a.Handler()

	// 1. 管理员新增中继节点（月限 100GB，每月 1 日重置）
	rr := doCommercialJSON(t, h, "POST", "/api/admin/commercial/relays", map[string]any{
		"name":           "香港 · CMI",
		"host":           "43.132.10.20",
		"port":           18443,
		"monthlyQuotaGb": 100,
		"resetDay":       1,
		"note":           "官方首台中继",
	}, cookies)
	if rr.Code != 200 {
		t.Fatalf("新增中继节点失败: status=%d body=%s", rr.Code, rr.Body.String())
	}
	var created struct {
		Node           relayAdminNode `json:"node"`
		Token          string         `json:"token"`
		InstallCommand string         `json:"installCommand"`
	}
	if err := json.Unmarshal(rr.Body.Bytes(), &created); err != nil {
		t.Fatalf("解析新增结果失败: %v", err)
	}
	if created.Node.ID == "" || created.Token == "" || !strings.Contains(created.InstallCommand, created.Node.ID) {
		t.Fatalf("新增结果缺少节点标识、密钥或安装命令: %+v", created)
	}
	if created.Node.Status != "pending" {
		t.Fatalf("未收到心跳前状态应为 pending，实际为 %s", created.Node.Status)
	}

	// 2. 尚未收到心跳，公开节点发现列表应为空且返回可缓存头
	pubReq := httptest.NewRequest("GET", "/api/relay/nodes", nil)
	pubRR := httptest.NewRecorder()
	h.ServeHTTP(pubRR, pubReq)
	if pubRR.Code != 200 {
		t.Fatalf("获取公开节点清单失败: %d", pubRR.Code)
	}
	if cc := pubRR.Header().Get("Cache-Control"); !strings.Contains(cc, "max-age=30") {
		t.Fatalf("公开节点清单应允许边缘缓存 30s，实际 Cache-Control=%q", cc)
	}
	var pubResp struct {
		Nodes []relayPublicNode `json:"nodes"`
	}
	_ = json.Unmarshal(pubRR.Body.Bytes(), &pubResp)
	if len(pubResp.Nodes) != 0 {
		t.Fatalf("未上线节点不应出现在公开列表中: %+v", pubResp.Nodes)
	}

	// 3. 错误令牌上报心跳必须被拒绝
	badHB, _ := json.Marshal(map[string]any{"nodeId": created.Node.ID, "port": 18443})
	reqBad := httptest.NewRequest("POST", "/api/relay/heartbeat", bytes.NewReader(badHB))
	reqBad.Header.Set("Content-Type", "application/json")
	reqBad.Header.Set("X-AutoShip-Request", "1")
	reqBad.Header.Set("Authorization", "Bearer wrong-token-0000000000000000")
	rrBad := httptest.NewRecorder()
	h.ServeHTTP(rrBad, reqBad)
	if rrBad.Code != 401 {
		t.Fatalf("错误令牌应返回 401，实际 %d", rrBad.Code)
	}

	// 4. 正确令牌上报心跳（已用 10GB，未触发排空）→ 节点上线并出现在发现清单
	okHB, _ := json.Marshal(map[string]any{
		"nodeId":      created.Node.ID,
		"host":        "43.132.10.20",
		"port":        18443,
		"usedBytes":   int64(10) * 1024 * 1024 * 1024,
		"periodKey":   "2026-12",
		"activeConns": 3,
		"version":     "1.0.0",
	})
	reqOK := httptest.NewRequest("POST", "/api/relay/heartbeat", bytes.NewReader(okHB))
	reqOK.Header.Set("Content-Type", "application/json")
	reqOK.Header.Set("X-AutoShip-Request", "1")
	reqOK.Header.Set("Authorization", "Bearer "+created.Token)
	rrOK := httptest.NewRecorder()
	h.ServeHTTP(rrOK, reqOK)
	if rrOK.Code != 200 {
		t.Fatalf("正常心跳上报失败: status=%d body=%s", rrOK.Code, rrOK.Body.String())
	}

	pubRR = httptest.NewRecorder()
	h.ServeHTTP(pubRR, httptest.NewRequest("GET", "/api/relay/nodes", nil))
	_ = json.Unmarshal(pubRR.Body.Bytes(), &pubResp)
	if len(pubResp.Nodes) != 1 || pubResp.Nodes[0].ID != created.Node.ID || pubResp.Nodes[0].Port != 18443 {
		t.Fatalf("心跳上线后应出现在公开列表中: %+v", pubResp.Nodes)
	}

	// 5. 流量达到 90%（90GB/100GB）自动进入 draining 并从公开列表摘除
	drainHB, _ := json.Marshal(map[string]any{
		"nodeId":    created.Node.ID,
		"host":      "43.132.10.20",
		"port":      18443,
		"usedBytes": int64(90) * 1024 * 1024 * 1024,
	})
	reqDrain := httptest.NewRequest("POST", "/api/relay/heartbeat", bytes.NewReader(drainHB))
	reqDrain.Header.Set("Content-Type", "application/json")
	reqDrain.Header.Set("X-AutoShip-Request", "1")
	reqDrain.Header.Set("Authorization", "Bearer "+created.Token)
	rrDrain := httptest.NewRecorder()
	h.ServeHTTP(rrDrain, reqDrain)
	if rrDrain.Code != 200 {
		t.Fatalf("排空心跳上报失败: %d", rrDrain.Code)
	}
	var drainResp struct {
		Status   string `json:"status"`
		Draining bool   `json:"draining"`
	}
	_ = json.Unmarshal(rrDrain.Body.Bytes(), &drainResp)
	if !drainResp.Draining || drainResp.Status != "draining" {
		t.Fatalf("达到 90%% 流量配额必须自动排空: %+v", drainResp)
	}
	pubRR = httptest.NewRecorder()
	h.ServeHTTP(pubRR, httptest.NewRequest("GET", "/api/relay/nodes", nil))
	_ = json.Unmarshal(pubRR.Body.Bytes(), &pubResp)
	if len(pubResp.Nodes) != 0 {
		t.Fatalf("排空节点不应再下发给新客户端: %+v", pubResp.Nodes)
	}

	// 6. 模拟心跳超时（>90s），节点自动变为 offline
	s := a.relayState()
	s.mu.Lock()
	s.nodes[created.Node.ID].UsedBytes = 0
	s.nodes[created.Node.ID].Draining = false
	s.nodes[created.Node.ID].LastHeartbeatAt = time.Now().Add(-2 * time.Minute)
	s.mu.Unlock()
	if st := relayEffectiveStatus(s.nodes[created.Node.ID], time.Now()); st != "offline" {
		t.Fatalf("超时节点应为 offline，实际 %s", st)
	}
}

func relayTestCreate(t *testing.T, a *App, cookies []*http.Cookie, premium bool, account bool) (relayAdminNode, string) {
	t.Helper()
	path := "/api/admin/commercial/relays"
	if account {
		path = "/api/account/relays"
	}
	rr := doCommercialJSON(t, a.Handler(), "POST", path, map[string]any{"name": "测试公网节点", "host": "8.8.8.8", "port": 18443, "monthlyQuotaGb": 100, "resetDay": 1, "isPremium": premium}, cookies)
	pointsAssertStatus(t, rr, 200)
	var out struct {
		Node           relayAdminNode
		Token          string
		InstallCommand string
	}
	if err := json.Unmarshal(rr.Body.Bytes(), &out); err != nil {
		t.Fatal(err)
	}
	if out.Token == "" || out.InstallCommand == "" {
		t.Fatal("缺少安装凭据或命令")
	}
	return out.Node, out.Token
}
func relayTestHeartbeat(t *testing.T, a *App, id, token string) {
	t.Helper()
	raw, _ := json.Marshal(map[string]any{"nodeId": id, "host": "8.8.8.8", "port": 18443})
	r := httptest.NewRequest("POST", "/api/relay/heartbeat", bytes.NewReader(raw))
	r.Header.Set("Content-Type", "application/json")
	r.Header.Set("X-AutoShip-Request", "1")
	r.Header.Set("Authorization", "Bearer "+token)
	rr := httptest.NewRecorder()
	a.Handler().ServeHTTP(rr, r)
	pointsAssertStatus(t, rr, 200)
}

func TestRelaySelfServiceOwnershipAndPremiumAccess(t *testing.T) {
	a, _, admin := newCommercialTestApp(t, true)
	owner, ownCookies := pointsTestUser(t, a, "节点归属用户")
	_, otherCookies := pointsTestUser(t, a, "其他节点用户")
	h := a.Handler()
	node, token := relayTestCreate(t, a, ownCookies, false, true)
	if node.OwnerUserID != owner.ID || node.OwnerName != owner.Name || node.IsPremium {
		t.Fatalf("节点归属错误：%+v", node)
	}
	pointsAssertStatus(t, doCommercialJSON(t, h, "GET", "/api/account/relays", nil, nil), 401)
	for _, tc := range []struct {
		method string
		body   any
	}{{"PATCH", map[string]any{"name": "越权修改"}}, {"DELETE", nil}} {
		pointsAssertStatus(t, doCommercialJSON(t, h, tc.method, "/api/account/relays/"+node.ID, tc.body, otherCookies), 403)
	}
	pointsAssertStatus(t, doCommercialJSON(t, h, "PATCH", "/api/account/relays/"+node.ID, map[string]any{"isPremium": true}, ownCookies), 403)
	pointsAssertStatus(t, doCommercialJSON(t, h, "POST", "/api/account/relays", map[string]any{"name": "禁止自标", "host": "8.8.4.4", "isPremium": true}, ownCookies), 403)
	rr := doCommercialJSON(t, h, "PATCH", "/api/account/relays/"+node.ID, map[string]any{"name": "修改后节点", "rotateToken": true}, ownCookies)
	pointsAssertStatus(t, rr, 200)
	var updated struct {
		Node  relayAdminNode
		Token string
	}
	if err := json.Unmarshal(rr.Body.Bytes(), &updated); err != nil {
		t.Fatal(err)
	}
	if updated.Node.Name != "修改后节点" || updated.Token == token {
		t.Fatal("节点编辑或令牌轮换失败")
	}
	token = updated.Token
	pointsAssertStatus(t, doCommercialJSON(t, h, "PATCH", "/api/account/relays/"+node.ID, map[string]any{"name": "不应残留", "port": 80}, ownCookies), 400)
	rs := a.relayState()
	rs.mu.Lock()
	name := rs.nodes[node.ID].Name
	rs.mu.Unlock()
	if name != "修改后节点" {
		t.Fatal("失败编辑残留了内存修改")
	}
	pointsAssertStatus(t, doCommercialJSON(t, h, "PATCH", "/api/admin/commercial/relays/"+node.ID, map[string]any{"isPremium": true}, admin), 200)
	relayTestHeartbeat(t, a, node.ID, token)
	for _, tc := range []struct {
		cookies []*http.Cookie
		want    int
		access  bool
		cache   string
	}{{nil, 0, false, "public, max-age=30"}, {ownCookies, 0, false, "private, no-store"}, {admin, 1, true, "private, no-store"}} {
		rr := doCommercialJSON(t, h, "GET", "/api/relay/nodes", nil, tc.cookies)
		pointsAssertStatus(t, rr, 200)
		var out struct {
			Nodes         []relayPublicNode
			PremiumAccess bool
		}
		if err := json.Unmarshal(rr.Body.Bytes(), &out); err != nil {
			t.Fatal(err)
		}
		if len(out.Nodes) != tc.want || out.PremiumAccess != tc.access || rr.Header().Get("Cache-Control") != tc.cache {
			t.Fatalf("优质节点过滤或缓存错误：%s，缓存 %s", rr.Body.String(), rr.Header().Get("Cache-Control"))
		}
		if tc.want > 0 && !out.Nodes[0].Premium {
			t.Fatal("优质标记未返回")
		}
	}
	pointsAssertStatus(t, doCommercialJSON(t, h, "POST", "/api/admin/commercial/users/"+owner.ID, map[string]any{"addPremiumRelayDays": 7}, admin), 200)
	rr = doCommercialJSON(t, h, "GET", "/api/relay/nodes", nil, ownCookies)
	var out struct {
		Nodes         []relayPublicNode
		PremiumAccess bool
	}
	if err := json.Unmarshal(rr.Body.Bytes(), &out); err != nil {
		t.Fatal(err)
	}
	if len(out.Nodes) != 1 || !out.PremiumAccess {
		t.Fatalf("优质权益未放行：%s", rr.Body.String())
	}
	pointsAssertStatus(t, doCommercialJSON(t, h, "POST", "/api/admin/commercial/users/"+owner.ID, map[string]any{"premiumRelayExpiresAt": "2020-01-01"}, admin), 200)
	rr = doCommercialJSON(t, h, "GET", "/api/relay/nodes", nil, ownCookies)
	if err := json.Unmarshal(rr.Body.Bytes(), &out); err != nil {
		t.Fatal(err)
	}
	if len(out.Nodes) != 0 || out.PremiumAccess {
		t.Fatal("过期权益仍能发现优质节点")
	}
	pointsAssertStatus(t, doCommercialJSON(t, h, "PATCH", "/api/admin/commercial/relays/"+node.ID, map[string]any{"isPremium": false}, admin), 200)
	rr = doCommercialJSON(t, h, "GET", "/api/relay/nodes", nil, nil)
	if err := json.Unmarshal(rr.Body.Bytes(), &out); err != nil {
		t.Fatal(err)
	}
	if len(out.Nodes) != 1 || out.Nodes[0].Premium {
		t.Fatal("取消优质未立即生效")
	}
	pointsAssertStatus(t, doCommercialJSON(t, h, "DELETE", "/api/account/relays/"+node.ID, nil, ownCookies), 200)
	pointsAssertStatus(t, doCommercialJSON(t, h, "PATCH", "/api/account/relays/"+node.ID, map[string]any{"name": "已删除节点"}, ownCookies), 404)
}

func TestRelaySelfServiceValidationAndLimit(t *testing.T) {
	a, _, admin := newCommercialTestApp(t, true)
	_, cookies := pointsTestUser(t, a, "节点配额用户")
	h := a.Handler()
	for _, host := range []string{"", "127.0.0.1", "10.1.1.1", "192.168.1.2", "::1", "localhost", "node.local", "node.internal", "bad.example;id", "-bad.example"} {
		pointsAssertStatus(t, doCommercialJSON(t, h, "POST", "/api/account/relays", map[string]any{"name": "非法节点", "host": host, "port": 18443}, cookies), 400)
	}
	for _, payload := range []map[string]any{{"port": 80}, {"port": 65536}, {"monthlyQuotaGb": -1}, {"resetDay": 29}} {
		payload["name"] = "非法参数"
		payload["host"] = "8.8.8.8"
		pointsAssertStatus(t, doCommercialJSON(t, h, "POST", "/api/account/relays", payload, cookies), 400)
	}
	cfg := defaultPointsConfig()
	cfg.MaxRelaysPerUser = 1
	pointsAssertStatus(t, doCommercialJSON(t, h, "POST", "/api/admin/commercial/points-config", map[string]any{"config": cfg}, admin), 200)
	relayTestCreate(t, a, cookies, false, true)
	pointsAssertStatus(t, doCommercialJSON(t, h, "POST", "/api/account/relays", map[string]any{"name": "超出配额", "host": "8.8.4.4", "port": 18443}, cookies), 400)
	rr := doCommercialJSON(t, h, "GET", "/api/account/relays", nil, cookies)
	var out struct {
		Nodes         []relayAdminNode
		MaxUserRelays int
		Config        PointsConfig
	}
	if err := json.Unmarshal(rr.Body.Bytes(), &out); err != nil {
		t.Fatal(err)
	}
	if len(out.Nodes) != 1 || out.MaxUserRelays != 1 || out.Config.IntervalSeconds != 3600 {
		t.Fatalf("用户节点列表不完整：%s", rr.Body.String())
	}
}

func TestRelayUptimeRewardsReconnectMultiplierAndDailyCap(t *testing.T) {
	a, _, admin := newCommercialTestApp(t, true)
	u, cookies := pointsTestUser(t, a, "在线奖励用户")
	now := time.Date(2026, 12, 19, 12, 0, 0, 0, time.UTC)
	a.now = func() time.Time { return now }
	node, token := relayTestCreate(t, a, cookies, false, true)
	relayTestHeartbeat(t, a, node.ID, token)
	now = now.Add(121 * time.Second)
	relayTestHeartbeat(t, a, node.ID, token)
	rs := a.relayState()
	rs.mu.Lock()
	seconds := rs.nodes[node.ID].OnlineSeconds
	rs.mu.Unlock()
	if seconds != 0 {
		t.Fatal("断线超过 120 秒仍被补算")
	}
	for i := 0; i < 30; i++ {
		now = now.Add(120 * time.Second)
		relayTestHeartbeat(t, a, node.ID, token)
	}
	sub := pointsTestSub(a, u)
	if sub.PointsBalance != 1 {
		t.Fatalf("一小时应获得 1 积分：%+v", sub)
	}
	rs.mu.Lock()
	n := *rs.nodes[node.ID]
	rs.mu.Unlock()
	if n.OnlineSeconds != 3600 || n.PendingRewardSeconds != 0 || n.TotalPointsEarned != 1 {
		t.Fatalf("在线结算状态错误：%+v", n)
	}
	pointsAssertStatus(t, doCommercialJSON(t, a.Handler(), "PATCH", "/api/admin/commercial/relays/"+node.ID, map[string]any{"isPremium": true}, admin), 200)
	for i := 0; i < 30; i++ {
		now = now.Add(120 * time.Second)
		relayTestHeartbeat(t, a, node.ID, token)
	}
	if pointsTestSub(a, u).PointsBalance != 3 {
		t.Fatal("优质节点未获得双倍积分")
	}
	cfg := defaultPointsConfig()
	cfg.IntervalSeconds = 60
	cfg.DailyCapPerNode = 4
	pointsAssertStatus(t, doCommercialJSON(t, a.Handler(), "POST", "/api/admin/commercial/points-config", map[string]any{"config": cfg}, admin), 200)
	now = now.Add(60 * time.Second)
	relayTestHeartbeat(t, a, node.ID, token)
	now = now.Add(60 * time.Second)
	relayTestHeartbeat(t, a, node.ID, token)
	if pointsTestSub(a, u).PointsBalance != 4 {
		t.Fatal("每日上限未截断奖励")
	}
	rs.mu.Lock()
	n = *rs.nodes[node.ID]
	rs.mu.Unlock()
	if n.DailyCreditedPoints != 4 || n.PendingRewardSeconds != 0 {
		t.Fatalf("每日结算状态错误：%+v", n)
	}
	now = now.AddDate(0, 0, 1)
	relayTestHeartbeat(t, a, node.ID, token)
	now = now.Add(60 * time.Second)
	relayTestHeartbeat(t, a, node.ID, token)
	if pointsTestSub(a, u).PointsBalance != 6 {
		t.Fatal("UTC 新一天未重置每日上限")
	}
	pointsAssertStatus(t, doCommercialJSON(t, a.Handler(), "PATCH", "/api/account/relays/"+node.ID, map[string]any{"enabled": false}, cookies), 200)
	now = now.Add(60 * time.Second)
	relayTestHeartbeat(t, a, node.ID, token)
	if pointsTestSub(a, u).PointsBalance != 6 {
		t.Fatal("禁用节点仍在获得积分")
	}
}

func TestRelayInvalidAndDisabledRewards(t *testing.T) {
	a, _, admin := newCommercialTestApp(t, true)
	u, cookies := pointsTestUser(t, a, "奖励边界用户")
	now := a.now()
	a.now = func() time.Time { return now }
	node, _ := relayTestCreate(t, a, cookies, false, true)
	cfg := defaultPointsConfig()
	cfg.IntervalSeconds = 60
	pointsAssertStatus(t, doCommercialJSON(t, a.Handler(), "POST", "/api/admin/commercial/points-config", map[string]any{"config": cfg}, admin), 200)
	rs := a.relayState()
	rs.mu.Lock()
	defer rs.mu.Unlock()
	n := rs.nodes[node.ID]
	original := *n
	for _, mutate := range []func(){func() { n.Enabled = false }, func() { n.OwnerUserID = "" }, func() { n.Host = "127.0.0.1" }, func() { n.Port = 80 }, func() { a.points.Config.Enabled = false }} {
		*n = original
		n.LastValidTickAt = now.Add(-60 * time.Second)
		mutate()
		if err := a.creditRelayUptimeLocked(n, now); err != nil {
			t.Fatal(err)
		}
		if n.OnlineSeconds != 0 || n.TotalPointsEarned != 0 || pointsTestSub(a, u).PointsBalance != 0 || !n.LastValidTickAt.IsZero() {
			t.Fatalf("非法或禁用节点获得了在线积分：%+v", n)
		}
		a.points.Config.Enabled = true
	}
}

func TestRelayRewardPersistenceFailureRollback(t *testing.T) {
	a, dir, admin := newCommercialTestApp(t, true)
	u, cookies := pointsTestUser(t, a, "节点写入失败用户")
	now := a.now()
	a.now = func() time.Time { return now }
	node, token := relayTestCreate(t, a, cookies, false, true)
	cfg := defaultPointsConfig()
	cfg.IntervalSeconds = 60
	pointsAssertStatus(t, doCommercialJSON(t, a.Handler(), "POST", "/api/admin/commercial/points-config", map[string]any{"config": cfg}, admin), 200)
	relayTestHeartbeat(t, a, node.ID, token)
	path := filepath.Join(dir, "relay-nodes.json")
	backup := filepath.Join(dir, "relay-test-backup.json")
	if err := os.Rename(path, backup); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(path, 0700); err != nil {
		t.Fatal(err)
	}
	now = now.Add(60 * time.Second)
	raw, _ := json.Marshal(map[string]any{"nodeId": node.ID, "host": "8.8.8.8", "port": 18443})
	r := httptest.NewRequest("POST", "/api/relay/heartbeat", bytes.NewReader(raw))
	r.Header.Set("Content-Type", "application/json")
	r.Header.Set("X-AutoShip-Request", "1")
	r.Header.Set("Authorization", "Bearer "+token)
	rr := httptest.NewRecorder()
	a.Handler().ServeHTTP(rr, r)
	pointsAssertStatus(t, rr, 500)
	if pointsTestSub(a, u).PointsBalance != 0 {
		t.Fatal("节点写入失败仍发放积分")
	}
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(backup, path); err != nil {
		t.Fatal(err)
	}
	restarted, err := New(dir, dir)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = restarted.collab.close() })
	if pointsTestSub(restarted, u).PointsBalance != 0 || restarted.relayState().nodes[node.ID].TotalPointsEarned != 0 || len(restarted.pointsState().Ledger) != 0 {
		t.Fatal("节点写入失败后重启未撤回积分")
	}
}

func TestRelayPublicAddressValidation(t *testing.T) {
	for _, host := range []string{"8.8.8.8", "2001:4860:4860::8888", "relay.example.com"} {
		if !isValidPublicRelayHost(host) {
			t.Fatalf("合法公网地址被拒绝：%s", host)
		}
	}
	for _, host := range []string{"127.1", "127.000.0.1", "100.64.0.1", "0.1.2.3", "240.0.0.1", "::1", "fe80::1", "fc00::1", "::ffff:192.168.1.1", "relay.localhost", "relay.example.com;id"} {
		if isValidPublicRelayHost(host) {
			t.Fatalf("非公网地址被放行：%s", host)
		}
	}
}
