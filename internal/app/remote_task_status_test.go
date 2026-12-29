// 作者：Lethe；创建日期：2026-11-20。
package app

import (
	"errors"
	"net/http"
	"strings"
	"testing"
	"time"

	"golang.org/x/crypto/ssh"
)

func TestRemoteTaskRequiresExplicitReleaseResult(t *testing.T) {
	for _, kind := range []string{"container", "compose"} {
		for _, row := range []struct {
			result string
			err    error
			want   string
		}{
			{"succeeded", nil, "succeeded"},
			{"failed", nil, "failed"},
			{"interrupted", nil, "interrupted"},
			{"", nil, "interrupted"},
			{"unknown", nil, "interrupted"},
			{"succeeded", errors.New("模拟连接中断"), "interrupted"},
			{"", &ssh.ExitError{}, "interrupted"},
		} {
			if got := remoteTaskStatus(kind, row.result, row.err); got != row.want {
				t.Fatalf("%s/%s：得到 %s，预期 %s", kind, row.result, got, row.want)
			}
		}
	}
	if remoteTaskStatus("compose", "rolled_back", nil) != "rolled_back" || remoteTaskStatus("container", "rolled_back", nil) != "interrupted" {
		t.Fatal("只有已明确完成恢复的批量发布才能记为已回退")
	}
	if remoteTaskStatus("script", "", &ssh.ExitError{}) != "failed" || remoteTaskStatus("script", "", nil) != "succeeded" {
		t.Fatal("普通脚本仍应按进程退出结果记录")
	}
}

func TestInterruptedComposeBlocksNextRelease(t *testing.T) {
	a := testApp(t)
	status := remoteTaskStatus("compose", "interrupted", nil)
	a.store.state.Tasks = []Task{{ID: newID(), ServerID: "server", Kind: "compose", Status: status, Created: time.Now()}}
	if err := a.reserve(Task{ID: newID(), ServerID: "server", Kind: "jar", Status: "queued"}, ""); err == nil {
		t.Fatal("批量恢复失败后必须阻止后续发布，等待人工核对")
	}
}

func TestJarReuseCheckAcceptsBatchIdentityFields(t *testing.T) {
	a := testApp(t)
	a.store.state.Servers = []Server{{ID: "server"}}
	a.store.state.Artifacts = []Artifact{{ID: "jar-school", Kind: "jar"}, {ID: "jar-system", Kind: "jar"}}
	admin := loginCookie(t, a, "admin", "test-only-initial-password")
	items := []jarReuseItem{
		{Target: "ruoyi-school", ExpectedContainerID: strings.Repeat("a", 64), ArtifactID: "jar-school"},
		{Target: "ruoyi-system", ExpectedContainerID: strings.Repeat("b", 64), ArtifactID: "jar-system"},
	}
	w := request(t, a, http.MethodPost, "/api/servers/server/jar-reuse-check", map[string]any{"items": items}, admin)
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"matches":[]`) {
		t.Fatalf("批量发布身份参数应通过严格解码：%d %s", w.Code, w.Body.String())
	}
}
