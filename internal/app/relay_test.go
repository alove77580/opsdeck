// 作者：Lethe；创建日期：2026-12-18。
// 官方多中继池控制面单元测试：节点登记、心跳鉴权、90% 流量排空、离线摘除与公开发现缓存头校验。
package app

import (
	"bytes"
	"encoding/json"
	"net/http/httptest"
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
