// 作者：Lethe；创建日期：2026-11-17。
package app

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestAIAccountConfigIsolation(t *testing.T) {
	t.Setenv("AUTOSHIP_ALLOWED_URL_CIDRS", "127.0.0.0/8,::1/128")
	e := newCollabEnv(t)
	role := e.role("personal-ai", []string{"ai.use"})
	a, b := e.user("account-a", role), e.user("account-b", role)
	admin := loginCookie(t, e.a, e.a.store.state.Users[0].Username, "test-only-initial-password")
	var modelsA, modelsB, chatsA, chatsB atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		key := r.Header.Get("Authorization")
		if key != "Bearer fixture-account-a" && key != "Bearer fixture-account-b" {
			t.Error("模拟上游收到未授权的测试密钥")
			w.WriteHeader(401)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		if strings.HasSuffix(r.URL.Path, "/models") {
			if key == "Bearer fixture-account-a" {
				modelsA.Add(1)
			} else {
				modelsB.Add(1)
			}
			_, _ = w.Write([]byte(`{"data":[{"id":"model-one"}]}`))
			return
		}
		if !strings.HasSuffix(r.URL.Path, "/chat/completions") {
			t.Errorf("不应额外获取报价：%s", r.URL.Path)
			w.WriteHeader(404)
			return
		}
		if key == "Bearer fixture-account-a" {
			chatsA.Add(1)
		} else {
			chatsB.Add(1)
		}
		_, _ = w.Write([]byte(`{"choices":[{"message":{"role":"assistant","content":"本地模拟回答"}}],"usage":{"prompt_tokens":2,"completion_tokens":3,"total_tokens":5}}`))
	}))
	defer upstream.Close()
	config := func(key string) map[string]any {
		return map[string]any{"providers": []map[string]any{{"id": "same-provider", "name": "个人平台", "baseUrl": upstream.URL + "/v1", "apiKey": key, "models": []map[string]any{{"id": "model-one", "enabled": true}}}}, "defaultProviderId": "same-provider", "defaultModelId": "model-one"}
	}
	e.ok(e.do("POST", "/api/ai/config", config("fixture-account-a"), a, ""), 200, "普通账号保存本人配置")
	// 即使旧全局加密存档仍存在，也不能被无配置账号作为后备模型使用。
	e.a.store.state.AIConfig = e.a.store.state.AIConfigs["account-a"]
	for _, cookie := range []*http.Cookie{b, admin} {
		result := decodeBody[AIConfig](t, e.do("GET", "/api/ai/config", nil, cookie, ""))
		if len(result.Providers) != 0 || result.DefaultProviderID != "" {
			t.Fatal("其他账号或管理员读取到了 A 的配置")
		}
	}
	for _, route := range []string{"/api/ai/models", "/api/ai/test"} {
		e.ok(e.do("POST", route, map[string]any{"providerId": "same-provider", "model": "model-one"}, b, ""), 400, "拒绝跨账号借用密钥")
	}
	e.ok(e.do("POST", "/api/ai/config", config(""), b, ""), 400, "相同平台编号不能继承另一账号密钥")
	forged := config("")
	forged["providers"].([]map[string]any)[0]["secret"] = e.a.store.state.AIConfigs["account-a"].Providers[0].Secret
	e.ok(e.do("POST", "/api/ai/config", forged, b, ""), 400, "客户端伪造加密字段也不能继承另一账号密钥")
	conversation := decodeBody[struct {
		Conversation AIConversation `json:"conversation"`
	}](t, e.do("POST", "/api/ai/conversations", map[string]any{}, b, ""))
	if conversation.Conversation.ID == "" {
		t.Fatal("未创建本人会话")
	}
	messageURL := "/api/ai/conversations/" + conversation.Conversation.ID + "/messages"
	e.ok(e.do("POST", messageURL, map[string]any{"prompt": "你好", "requestId": "blocked", "providerId": "same-provider", "model": "model-one"}, b, ""), 400, "聊天不能借用其他账号模型")
	e.ok(e.do("POST", messageURL, map[string]any{"prompt": "你好", "requestId": "no-default"}, b, ""), 400, "未配置账号不能回退全局默认模型")
	e.a.store.mu.Lock()
	e.a.store.state.Tasks = append(e.a.store.state.Tasks, Task{ID: "b-failed-task", ActorID: "account-b", Actor: "account-b", Status: "failed", TargetName: "模拟任务", Created: time.Now()})
	e.a.store.mu.Unlock()
	e.ok(e.do("POST", "/api/ai/questions", map[string]any{"taskId": "b-failed-task", "prompt": "分析故障", "providerId": "same-provider", "model": "model-one"}, b, ""), 400, "故障分析不能借用其他账号模型")
	if modelsA.Load()+modelsB.Load()+chatsA.Load()+chatsB.Load() != 0 {
		t.Fatal("拒绝请求仍然访问了上游")
	}
	e.ok(e.do("POST", "/api/ai/config", config("fixture-account-b"), b, ""), 200, "B 保存独立同编号配置")
	for _, cookie := range []*http.Cookie{a, b} {
		e.ok(e.do("POST", "/api/ai/models", map[string]any{"providerId": "same-provider"}, cookie, ""), 200, "本人密钥获取模型")
		response := e.do("POST", "/api/ai/test", map[string]any{"providerId": "same-provider", "model": "model-one"}, cookie, "")
		e.ok(response, 202, "普通账号测试本人模型")
		var record AIRecord
		if err := json.Unmarshal(response.Body.Bytes(), &record); err != nil {
			t.Fatal(err)
		}
		waitAIRecord(t, e.a, record.ID)
	}
	e.ok(e.do("POST", messageURL, map[string]any{"prompt": "本人默认模型", "requestId": "own-default"}, b, ""), 202, "聊天使用本账号默认模型")
	for i := 0; i < 100 && chatsB.Load() < 2; i++ {
		time.Sleep(20 * time.Millisecond)
	}
	e.a.store.mu.Lock()
	var pending []string
	for _, record := range e.a.store.state.AIRecords {
		pending = append(pending, record.ID)
	}
	e.a.store.mu.Unlock()
	for _, id := range pending {
		waitAIRecord(t, e.a, id)
	}
	if modelsA.Load() != 1 || modelsB.Load() != 1 || chatsA.Load() != 1 || chatsB.Load() != 2 {
		t.Fatalf("账号密钥路由异常：模型 %d/%d，聊天 %d/%d", modelsA.Load(), modelsB.Load(), chatsA.Load(), chatsB.Load())
	}
	e.ok(e.do("POST", "/api/ai/config", map[string]any{"providers": []any{}, "defaultProviderId": "", "defaultModelId": ""}, a, ""), 200, "A 删除个人配置")
	remaining := decodeBody[AIConfig](t, e.do("GET", "/api/ai/config", nil, b, ""))
	if len(remaining.Providers) != 1 {
		t.Fatal("A 删除配置影响 B")
	}
	raw, err := os.ReadFile(filepath.Join(e.a.store.dir, "state.json"))
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(raw), "fixture-account-") {
		t.Fatal("密钥被写入明文持久化")
	}
	reopened, err := OpenStore(e.a.store.dir)
	if err != nil {
		t.Fatal(err)
	}
	if len(reopened.state.AIConfigs["account-b"].Providers) != 1 || len(reopened.state.AIConfigs["account-a"].Providers) != 0 {
		t.Fatal("重启后账号配置归属丢失")
	}
}

func waitAIRecord(t *testing.T, a *App, id string) {
	t.Helper()
	for i := 0; i < 150; i++ {
		a.store.mu.Lock()
		var found AIRecord
		for _, record := range a.store.state.AIRecords {
			if record.ID == id {
				found = record
				break
			}
		}
		a.store.mu.Unlock()
		if found.Status == "succeeded" {
			return
		}
		if found.Status == "failed" || found.Status == "interrupted" {
			t.Fatalf("模拟模型请求失败：%s", found.Error)
		}
		time.Sleep(20 * time.Millisecond)
	}
	t.Fatal("本地模拟模型请求未完成")
}

func TestAILegacyConfigMigration(t *testing.T) {
	t.Setenv("AUTOSHIP_ALLOWED_URL_CIDRS", "127.0.0.0/8,::1/128")
	for _, multiple := range []bool{false, true} {
		t.Run(map[bool]string{false: "唯一账号", true: "多账号"}[multiple], func(t *testing.T) {
			a := testApp(t)
			a.store.state.AIConfigs = nil
			a.store.state.AIConfigAccountScoped = false
			a.store.state.AIConfig = AIConfig{Providers: []AIProvider{{ID: "legacy-provider"}}}
			owner := a.store.state.Users[0]
			if multiple {
				a.store.state.Users = append(a.store.state.Users, User{ID: "other", Username: "other"})
			}
			a.store.migrateAIConfigsLocked()
			if !multiple && len(a.store.state.AIConfigs[owner.ID].Providers) != 1 {
				t.Fatal("唯一账号旧配置未迁入")
			}
			if multiple && len(a.store.state.AIConfigs) != 0 {
				t.Fatal("不明归属旧配置被分配给账号")
			}
			if err := a.store.saveLocked(); err != nil {
				t.Fatal(err)
			}
			s, err := OpenStore(a.store.dir)
			if err != nil {
				t.Fatal(err)
			}
			if multiple {
				s.state.Users = []User{owner}
				s.migrateAIConfigsLocked()
				if len(s.state.AIConfigs) != 0 {
					t.Fatal("后续删除账号不应重新认领旧配置")
				}
			}
		})
	}
}
