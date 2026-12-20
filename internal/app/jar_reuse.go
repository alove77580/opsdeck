// 作者：Lethe；创建日期：2026-10-28。
package app

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"sort"
	"time"

	"autoship/internal/transport"
)

type jarReuseItem struct {
	Target              string `json:"target"`              // 本次选中的容器名称
	ExpectedContainerID string `json:"expectedContainerId"` // 用户核对时的完整容器编号
	ArtifactID          string `json:"artifactId"`          // 本次选择的安装包编号
}

type jarReuseCandidate struct {
	Target              string    `json:"target"`              // 远端包所对应的容器名称
	ExpectedContainerID string    `json:"expectedContainerId"` // 本次容器身份快照
	ArtifactID          string    `json:"artifactId"`          // 本次安装包编号
	TaskID              string    `json:"taskId"`              // 已传输包的原发布任务编号
	ServerID            string    `json:"serverId"`            // 原发布任务所属服务器编号
	Name                string    `json:"name"`                // 本次安装包名称
	SHA256              string    `json:"sha256"`              // 要求远端完整匹配的内容摘要
	Size                int64     `json:"size"`                // 要求远端完整匹配的文件大小
	Created             time.Time `json:"created"`             // 原任务创建时间
	BackupPath          string    `json:"backupPath"`          // 受登记的原任务暂存及备份目录
}

func reusableTask(t Task) bool {
	return t.Kind == "jar" && t.BackupPath != "" && t.BackupDeletedAt == nil && (t.Status == "failed" || t.Status == "rolled_back" || t.Status == "succeeded" || t.Status == "partial" || t.Status == "restored")
}

// jarReuseCandidates 只从已登记的同服务器、同容器任务选取来源，绝不接受浏览器指定的远端路径。
func (a *App) jarReuseCandidates(serverID string, item jarReuseItem, onlyTask string) ([]jarReuseCandidate, error) {
	a.store.mu.Lock()
	defer a.store.mu.Unlock()
	artifacts := map[string]Artifact{}
	wsID := ""
	for _, server := range a.store.state.Servers {
		if server.ID == serverID {
			wsID = server.WorkspaceID
			break
		}
	}
	for _, artifact := range a.store.state.Artifacts {
		if isCloudMode() && !resourceBelongsToWorkspace(artifact.WorkspaceID, wsID) {
			continue
		}
		artifacts[artifact.ID] = artifact
	}
	artifact, exists := artifacts[item.ArtifactID]
	if !exists || artifact.Kind != "jar" {
		return nil, errors.New("请选择有效的 JAR 安装包")
	}
	result := []jarReuseCandidate{}
	for _, task := range a.store.state.Tasks {
		if task.ServerID != serverID || task.Target != item.Target || !reusableTask(task) || (onlyTask != "" && task.ID != onlyTask) {
			continue
		}
		original, exists := artifacts[task.ArtifactID]
		if !exists || original.Size != artifact.Size || original.SHA256 != artifact.SHA256 {
			continue
		}
		result = append(result, jarReuseCandidate{Target: item.Target, ExpectedContainerID: item.ExpectedContainerID, ArtifactID: artifact.ID, TaskID: task.ID, ServerID: serverID, Name: artifact.Name, SHA256: artifact.SHA256, Size: artifact.Size, Created: task.Created, BackupPath: task.BackupPath})
	}
	sort.Slice(result, func(i, j int) bool { return result[i].Created.After(result[j].Created) })
	return result, nil
}

func (a *App) jarReuseCheckHTTP(w http.ResponseWriter, r *http.Request) {
	if _, ok := a.require(w, r, ""); !ok {
		return
	}
	s, err := a.store.server(r.PathValue("id"))
	if err != nil {
		fail(w, 404, err.Error())
		return
	}
	if s.ReadOnly {
		fail(w, 403, "服务器处于只读模式")
		return
	}
	var in struct {
		Items []jarReuseItem `json:"items"`
	}
	if !decode(w, r, &in) {
		return
	}
	if len(in.Items) < 1 || len(in.Items) > 50 {
		fail(w, 400, "每次检查 1 至 50 个容器")
		return
	}
	candidates := []jarReuseCandidate{}
	seen := map[string]bool{}
	for _, item := range in.Items {
		if !composeServiceName.MatchString(item.Target) || len(item.ExpectedContainerID) != 64 || seen[item.Target] {
			fail(w, 400, "容器名称、编号无效或重复")
			return
		}
		seen[item.Target] = true
		rows, e := a.jarReuseCandidates(s.ID, item, "")
		if e != nil {
			fail(w, 400, e.Error())
			return
		}
		candidates = append(candidates, rows...)
	}
	if len(candidates) == 0 {
		writeJSON(w, 200, map[string]any{"matches": []jarReuseCandidate{}})
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 5*time.Minute)
	defer cancel()
	client, _, err := a.connect(ctx, s)
	if err != nil {
		fail(w, 502, "远端包检查连接失败，未开始发布，请稍后重试")
		return
	}
	defer client.Close()
	raw, err := transport.Run(ctx, client, remoteCommand("jar_reuse.py"), payload(map[string]any{"action": "check", "candidates": candidates}), nil)
	var result struct {
		Matches []jarReuseCandidate `json:"matches"`
	}
	if err != nil || json.Unmarshal([]byte(raw), &result) != nil {
		fail(w, 502, "远端安装包检查未完成，未开始发布，请重试")
		return
	}
	writeJSON(w, 200, result)
}

func (a *App) validateJarReuse(serverID, target, artifactID, taskID string) error {
	if taskID == "" {
		return nil
	}
	rows, err := a.jarReuseCandidates(serverID, jarReuseItem{Target: target, ArtifactID: artifactID}, taskID)
	if err != nil {
		return err
	}
	if len(rows) != 1 {
		return errors.New("所选远端包来源已失效，请重新检查并选择复用或覆盖传输")
	}
	return nil
}
