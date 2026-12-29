// 作者：Lethe；创建日期：2026-10-28。
package app

import (
	"net/http"
	"regexp"
	"time"
)

// containerControlHTTP 只受理单个明确容器的操作，并复用服务器任务互斥及审计记录。
func (a *App) containerControlHTTP(w http.ResponseWriter, r *http.Request) {
	u, ok := a.require(w, r, "")
	if !ok {
		return
	}
	s, err := a.store.server(r.PathValue("id"))
	if err != nil {
		fail(w, 404, err.Error())
		return
	}
	if s.ReadOnly {
		fail(w, 403, "服务器处于只读模式，不能操作容器")
		return
	}
	var in struct {
		Container  string `json:"container"`
		ExpectedID string `json:"expectedContainerId"`
		Action     string `json:"action"`
		Confirmed  bool   `json:"confirmed"`
	}
	if !decode(w, r, &in) {
		return
	}
	labels := map[string]string{"start": "启动", "restart": "重启", "stop": "停止"}
	if !in.Confirmed || labels[in.Action] == "" || !composeServiceName.MatchString(in.Container) || !regexp.MustCompile(`^[a-f0-9]{64}$`).MatchString(in.ExpectedID) {
		fail(w, 400, "请核对容器名称、完整容器编号及启动、重启或停止操作")
		return
	}
	// 为 Docker 操作及最长三分钟的应用就绪检查预留独立时间，超时后不自动重启。
	a.startRemoteTask(w, s, u, "container", in.Container, labels[in.Action]+"容器："+in.Container, "container_control.py", map[string]any{"container": in.Container, "expectedContainerId": in.ExpectedID, "action": in.Action}, 330*time.Second)
}

// repairContainerBuildHTTP 只恢复选中容器的构建资料，不切换镜像或重启业务。
func (a *App) repairContainerBuildHTTP(w http.ResponseWriter, r *http.Request) {
	u, ok := a.require(w, r, "")
	if !ok {
		return
	}
	s, err := a.store.server(r.PathValue("id"))
	if err != nil {
		fail(w, 404, err.Error())
		return
	}
	if s.ReadOnly {
		fail(w, 403, "服务器处于只读模式，不能修复构建资料")
		return
	}
	var in struct {
		Container  string `json:"container"`           // 仅修复此名称对应的容器
		ExpectedID string `json:"expectedContainerId"` // 用户选中时的完整容器编号
		Confirmed  bool   `json:"confirmed"`           // 已确认修复范围
	}
	if !decode(w, r, &in) {
		return
	}
	if !in.Confirmed || !composeServiceName.MatchString(in.Container) || !regexp.MustCompile(`^[a-f0-9]{64}$`).MatchString(in.ExpectedID) {
		fail(w, 400, "请核对选中容器名称和完整编号")
		return
	}
	scriptPaths := []string{}
	backupDir := s.BackupDir
	a.store.mu.Lock()
	if backupDir == "" {
		if discovery, exists := a.store.state.Discoveries[s.ID]; exists && len(discovery.Backups) > 0 {
			backupDir = discovery.Backups[0].Path
		}
	}
	for _, script := range a.store.state.Scripts {
		if script.ServerID == s.ID {
			scriptPaths = append(scriptPaths, script.Path)
		}
	}
	a.store.mu.Unlock()
	a.startRemoteTask(w, s, u, "container", in.Container, "修复构建资料："+in.Container, "repair_build.py", map[string]any{"container": in.Container, "expectedContainerId": in.ExpectedID, "jarDirs": s.jarDirectories(), "scriptPaths": scriptPaths, "backupDir": backupDir}, 10*time.Minute)
}
