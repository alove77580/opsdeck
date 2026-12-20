// 作者：Lethe；创建日期：2026-11-10。
package app

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/cloudwego/eino/components/tool"
	"github.com/cloudwego/eino/schema"
)

func agentFixture(t *testing.T) (*collabEnv, AIRecord) {
	t.Helper()
	env := newCollabEnv(t)
	role := env.role("agent-test", []string{"ai.use", "server.view", "artifact.view", "task.view"}, roleScope{ResourceKind: "server", Selector: "all"})
	env.user("agent-user", role)
	_ = env.a.Handler()
	record := AIRecord{ID: "agent-record", ActorID: "agent-user", Kind: "chat", Status: "running", Model: "test-model", Created: time.Now()}
	env.a.store.mu.Lock()
	env.a.store.state.AIRecords = append(env.a.store.state.AIRecords, record)
	env.a.store.mu.Unlock()
	return env, record
}

func TestAgentEinoToolLoop(t *testing.T) {
	t.Setenv("AUTOSHIP_ALLOWED_URL_CIDRS", "127.0.0.0/8,::1/128")
	env, record := agentFixture(t)
	var calls atomic.Int32
	modelServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var input struct {
			Messages []map[string]any `json:"messages"`
			Tools    []map[string]any `json:"tools"`
		}
		if err := json.NewDecoder(r.Body).Decode(&input); err != nil {
			t.Error(err)
			return
		}
		encoded, _ := json.Marshal(input.Tools)
		if strings.Contains(string(encoded), "release_selected") || strings.Contains(string(encoded), "replace_project_text") {
			t.Error("未授权时暴露写入工具")
		}
		n := calls.Add(1)
		reply := map[string]any{"role": "assistant"}
		if n < 3 {
			name := "list_servers"
			if n == 2 {
				name = "list_artifacts"
				if input.Messages[len(input.Messages)-1]["role"] != "tool" {
					t.Error("工具结果未反馈给模型")
				}
			}
			reply["tool_calls"] = []any{map[string]any{"id": "call-" + name, "type": "function", "function": map[string]string{"name": name, "arguments": "{}"}}}
		} else {
			reply["content"] = "已查询服务器与安装包，未进行发布。"
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"choices": []any{map[string]any{"message": reply}}, "usage": map[string]int{"prompt_tokens": 10, "completion_tokens": 5, "total_tokens": 15}})
	}))
	defer modelServer.Close()
	answer, input, output, total, billing, err := env.a.aiRunAgent(context.Background(), record, AIProvider{BaseURL: modelServer.URL}, "test-token", []AIMessage{{Role: "user", Content: "查一下服务器和安装包"}})
	if err != nil {
		t.Fatal(err)
	}
	if billing == nil || billing.ModelElapsedMS <= 0 {
		t.Fatal("模型请求耗时未累计")
	}
	if calls.Load() != 3 || !strings.Contains(answer, "未进行发布") || input == nil || *input != 30 || output == nil || *output != 15 || total == nil || *total != 45 {
		t.Fatalf("循环或累计用量错误：%d %s %v %v %v", calls.Load(), answer, input, output, total)
	}
	env.a.store.mu.Lock()
	saved := env.a.store.state.AIRecords[0]
	env.a.store.mu.Unlock()
	if len(saved.AgentSteps) != 2 || saved.AgentSteps[1].Status != "succeeded" {
		t.Fatalf("执行过程未保存：%+v", saved.AgentSteps)
	}
}

func TestAgentResponsesToolsAndImages(t *testing.T) {
	t.Setenv("AUTOSHIP_ALLOWED_URL_CIDRS", "127.0.0.0/8,::1/128")
	var calls atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/chat/completions" {
			w.WriteHeader(404)
			return
		}
		var body map[string]any
		_ = json.NewDecoder(r.Body).Decode(&body)
		encoded, _ := json.Marshal(body["input"])
		n := calls.Add(1)
		var output any
		if n == 1 {
			if !strings.Contains(string(encoded), "input_image") {
				t.Error("图片在协议转换时丢失")
			}
			output = []any{map[string]string{"type": "function_call", "call_id": "c1", "name": "lookup", "arguments": "{}"}}
		} else {
			if !strings.Contains(string(encoded), "function_call_output") || !strings.Contains(string(encoded), "c1") {
				t.Error("工具结果关联丢失")
			}
			output = []any{map[string]any{"type": "message", "content": []any{map[string]string{"type": "output_text", "text": "完成"}}}}
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"status": "completed", "output": output, "usage": map[string]int{"input_tokens": 8, "output_tokens": 2}})
	}))
	defer server.Close()
	meter := &aiAgentMeter{}
	m := &aiAgentModel{provider: AIProvider{BaseURL: server.URL}, name: "test", meter: meter, tools: []*schema.ToolInfo{{Name: "lookup", ParamsOneOf: schema.NewParamsOneOfByParams(nil)}}}
	input := []*schema.Message{{Role: schema.User, Content: "看图", Extra: map[string]any{"imageData": []string{"data:image/png;base64,AA=="}}}}
	first, err := m.Generate(context.Background(), input)
	if err != nil {
		t.Fatal(err)
	}
	if len(first.ToolCalls) != 1 {
		t.Fatal("未读取 Responses 工具调用")
	}
	input = append(input, first, &schema.Message{Role: schema.Tool, ToolCallID: "c1", Content: "查询结果"})
	final, err := m.Generate(context.Background(), input)
	if err != nil || final.Content != "完成" || meter.total == nil || *meter.total != 20 {
		t.Fatalf("Responses 后续轮次错误：%v %+v", err, final)
	}
}

func TestAgentReleaseGrantAndSingleSubmission(t *testing.T) {
	t.Setenv("AUTOSHIP_ALLOWED_URL_CIDRS", "127.0.0.0/8,::1/128")
	env, record := agentFixture(t)
	record.ReleaseGrant = &AIReleaseGrant{ServerID: "selected-server", Kind: "site", ArtifactID: "selected-artifact", Target: "selected-site", ExpectedRealPath: "/sites/selected"}
	var submitted atomic.Int32
	runtime := &aiAgentRuntime{app: env.a, record: record, handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		submitted.Add(1)
		var grant AIReleaseGrant
		_ = json.NewDecoder(r.Body).Decode(&grant)
		if grant.Target != "selected-site" || grant.ServerID != "selected-server" {
			t.Error("模型扩大了授权范围")
		}
		w.WriteHeader(202)
		_, _ = w.Write([]byte(`{"id":"accepted-task","status":"queued"}`))
	})}
	var release tool.InvokableTool
	for _, item := range runtime.tools() {
		info, _ := item.Info(context.Background())
		if info.Name == "release_selected" {
			release = item.(tool.InvokableTool)
		}
	}
	if release == nil {
		t.Fatal("缺少发布工具")
	}
	first, err := release.InvokableRun(context.Background(), `{}`)
	if err != nil || !strings.Contains(first, "accepted-task") {
		t.Fatal(first, err)
	}
	second, err := release.InvokableRun(context.Background(), `{}`)
	if err != nil || !strings.Contains(second, "不可重复提交") || submitted.Load() != 1 {
		t.Fatal("重复发布未被拦截", second, err)
	}
	// 撤销能力后，既有智能体也不得继续调用工具。
	_, _ = env.a.collab.db.Exec(`DELETE FROM user_roles WHERE user_id = ?`, record.ActorID)
	if _, err = release.InvokableRun(context.Background(), `{}`); err == nil {
		t.Fatal("撤销权限后仍执行工具")
	}
}

func TestAgentScopeCannotBeGrantedByText(t *testing.T) {
	t.Setenv("AUTOSHIP_ALLOWED_URL_CIDRS", "127.0.0.0/8,::1/128")
	env, record := agentFixture(t)
	runtime := &aiAgentRuntime{app: env.a, record: record, handler: env.a.Handler()}
	for _, item := range runtime.tools() {
		info, _ := item.Info(context.Background())
		if info.Name == "release_selected" || info.Name == "replace_project_text" {
			t.Fatal("无结构化授权时出现写入工具")
		}
	}
	if err := env.a.aiValidateAgentGrant(context.Background(), User{ID: record.ActorID}, &AIReleaseGrant{ServerID: "missing", Kind: "site", Target: "x", ArtifactID: "x"}, false); err == nil {
		t.Fatal("接受了未授权服务器")
	}
}

func TestAgentSourceBoundary(t *testing.T) {
	t.Setenv("AUTOSHIP_ALLOWED_URL_CIDRS", "127.0.0.0/8,::1/128")
	directory := t.TempDir()
	if err := os.MkdirAll(filepath.Join(directory, "internal", "app"), 0700); err != nil {
		t.Fatal(err)
	}
	_ = os.WriteFile(filepath.Join(directory, "internal", "app", "example.go"), []byte("package app\n"), 0600)
	root, err := os.OpenRoot(directory)
	if err != nil {
		t.Fatal(err)
	}
	defer root.Close()
	for _, name := range []string{"../outside.go", "/etc/passwd", "data/state.json", ".env", "frontend/.env", "internal/../data/config.go", "internal/app/key.pem", `internal\app\example.go`} {
		if _, _, err := aiReadSource(root, name); err == nil {
			t.Fatalf("允许越界或敏感路径：%s", name)
		}
	}
	data, sum, err := aiReadSource(root, "internal/app/example.go")
	if err != nil || string(data) != "package app\n" || len(sum) != 64 {
		t.Fatal("合法源码读取失败", err)
	}
	if err := os.Symlink(t.TempDir(), filepath.Join(directory, "internal", "escape")); err == nil {
		if _, _, err := aiReadSource(root, "internal/escape/file.go"); err == nil {
			t.Fatal("允许符号链接越界")
		}
	}
}

func TestAgentMeterUnknownAndCancellation(t *testing.T) {
	t.Setenv("AUTOSHIP_ALLOWED_URL_CIDRS", "127.0.0.0/8,::1/128")
	meter := &aiAgentMeter{}
	meter.add([]byte(`{"usage":{"prompt_tokens":10,"completion_tokens":5}}`), "test")
	meter.add(nil, "test")
	if meter.input != nil || meter.output != nil || meter.total != nil || meter.billing.Cost != nil {
		t.Fatal("未知调用被漏计为已知总费用")
	}
	env, record := agentFixture(t)
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	tool := env.a
	_, _, _, _, _, err := tool.aiRunAgent(ctx, record, AIProvider{BaseURL: "http://127.0.0.1:1"}, "", []AIMessage{{Role: "user", Content: "停止"}})
	if err == nil || !strings.Contains(err.Error(), "已停止") {
		t.Fatal("取消未生效", err)
	}
}

func TestAgentSourceEditSnapshotAndStaleVersion(t *testing.T) {
	t.Setenv("AUTOSHIP_ALLOWED_URL_CIDRS", "127.0.0.0/8,::1/128")
	env, record := agentFixture(t)
	record.AllowCodeWrite = true
	runtime := &aiAgentRuntime{app: env.a, record: record}
	directory := t.TempDir()
	if err := os.MkdirAll(filepath.Join(directory, "internal", "app"), 0700); err != nil {
		t.Fatal(err)
	}
	filename := filepath.Join(directory, "internal", "app", "example.go")
	original := "package app\n\nconst 名称 = \"原值\"\n"
	if err := os.WriteFile(filename, []byte(original), 0600); err != nil {
		t.Fatal(err)
	}
	root, err := os.OpenRoot(directory)
	if err != nil {
		t.Fatal(err)
	}
	defer root.Close()
	_, before, _ := aiReadSource(root, "internal/app/example.go")
	input := aiToolInput{Path: "internal/app/example.go", SHA256: before, OldText: "原值", NewText: "新值"}
	result, err := runtime.replaceProjectText(root, input)
	if err != nil || !strings.Contains(result, "尚未编译") {
		t.Fatal(result, err)
	}
	updated, err := os.ReadFile(filename)
	if err != nil || !strings.Contains(string(updated), "新值") {
		t.Fatal("源码未替换", err)
	}
	snapshot, err := os.ReadFile(filepath.Join(env.a.store.dir, "agent-snapshots", record.ID, before))
	if err != nil || string(snapshot) != original {
		t.Fatal("快照不完整", err)
	}
	if _, err = runtime.replaceProjectText(root, input); err == nil {
		t.Fatal("未拒绝过期源码版本")
	}
	env.a.store.mu.Lock()
	saved := env.a.store.state.AIRecords[0]
	env.a.store.mu.Unlock()
	if len(saved.AgentChanges) != 1 || saved.AgentChanges[0].Status != "applied" {
		t.Fatal("源码修改状态未保存")
	}
	runtime.record.AllowCodeWrite = false
	if _, err = runtime.replaceProjectText(root, input); err == nil {
		t.Fatal("未授权时修改了源码")
	}
}

func TestAgentStopOwnership(t *testing.T) {
	t.Setenv("AUTOSHIP_ALLOWED_URL_CIDRS", "127.0.0.0/8,::1/128")
	env, record := agentFixture(t)
	other := env.user("agent-other", "agent-test")
	owner := &http.Cookie{Name: "autoship_session", Value: "tok-agent-user"}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	env.a.mu.Lock()
	env.a.aiCancels = map[string]context.CancelFunc{record.ID: cancel}
	env.a.mu.Unlock()
	if response := env.do("POST", "/api/ai/records/"+record.ID+"/stop", map[string]any{}, other, ""); response.Code != 409 {
		t.Fatal("其他账号停止了本人的智能体", response.Code)
	}
	if ctx.Err() != nil {
		t.Fatal("越权请求取消了本轮执行")
	}
	if response := env.do("POST", "/api/ai/records/"+record.ID+"/stop", map[string]any{}, owner, ""); response.Code != 200 {
		t.Fatal(response.Body.String())
	}
	if ctx.Err() == nil {
		t.Fatal("本人停止没有取消执行上下文")
	}
	env.a.store.mu.Lock()
	saved := env.a.store.state.AIRecords[0]
	env.a.store.mu.Unlock()
	if !saved.AgentStopped {
		t.Fatal("停止标识没有持久化")
	}
}
