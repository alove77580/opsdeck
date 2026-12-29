// 作者：Lethe；创建日期：2026-10-23。
package app

import (
	"context"
	"net/http"
	"path/filepath"
	"strings"
	"time"
)

func (a *App) jarBatchReleaseHTTP(w http.ResponseWriter, r *http.Request) {
	u, ok := a.require(w, r, "")
	if !ok {
		return
	}
	var in struct {
		ScheduledFor *time.Time `json:"scheduledFor"`
		Confirmed    bool       `json:"confirmed"`
		Items        []struct {
			Target              string `json:"target"`              // 选中的容器名称
			ExpectedContainerID string `json:"expectedContainerId"` // 用户核对时的容器编号
			ArtifactID          string `json:"artifactId"`          // 对应的已上传安装包编号
			ReuseTaskID         string `json:"reuseTaskId"`         // 用户明确选择复用的原任务编号，空值表示重新传输
			UploadDir           string `json:"uploadDir"`           // 运行时本地上传目录
			ExternalUpload      bool   `json:"externalUpload"`      // 已确认无需本地上传目录
		} `json:"items"`
	}
	if !decode(w, r, &in) {
		return
	}
	if err := validateReleaseTime(in.ScheduledFor); err != nil {
		fail(w, 400, err.Error())
		return
	}
	if !in.Confirmed || len(in.Items) == 0 || len(in.Items) > 50 {
		fail(w, 400, "请确认本次发布，且每批选择 1 至 50 个容器")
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
	for _, item := range in.Items {
		if in.ScheduledFor == nil {
			if err = a.checkJarTargetBusy(s.ID, item.Target); err != nil {
				fail(w, 409, err.Error())
				return
			}
		}
	}
	ctx, cancel := context.WithTimeout(r.Context(), 90*time.Second)
	defer cancel()
	d, err := a.discover(ctx, s)
	if err != nil {
		writeConnectError(w, 400, err)
		return
	}
	if s.BackupDir == "" && len(d.Backups) == 0 {
		fail(w, 400, "没有可用备份目录")
		return
	}
	tasks := []Task{}
	artifacts := []Artifact{}
	containers := []Container{}
	seen := map[string]bool{}
	for _, item := range in.Items {
		if seen[item.Target] {
			fail(w, 400, "同一容器不能重复发布")
			return
		}
		seen[item.Target] = true
		var c Container
		for _, candidate := range d.Containers {
			if candidate.Name == item.Target {
				c = candidate
				break
			}
		}
		if c.ID == "" || !c.Deployable || c.State != "running" {
			fail(w, 400, item.Target+"：容器未运行或部署资料不完整")
			return
		}
		if c.ID != item.ExpectedContainerID {
			fail(w, 409, item.Target+"：容器已变化，请重新发现资源")
			return
		}
		var artifact Artifact
		a.store.mu.Lock()
		for _, candidate := range a.store.state.Artifacts {
			if candidate.ID == item.ArtifactID && resourceBelongsToWorkspace(candidate.WorkspaceID, requestWorkspaceID(r)) {
				artifact = candidate
				break
			}
		}
		mounts := append([]DirectoryMount(nil), a.store.state.ServiceMounts[s.ID][c.Name]...)
		a.store.mu.Unlock()
		if artifact.ID == "" || artifact.Kind != "jar" {
			if isCloudMode() && artifact.ID == "" {
				fail(w, 404, "安装包不存在或无权访问")
				return
			}
			fail(w, 400, item.Target+"：请选择有效的 JAR 安装包")
			return
		}
		if err = a.validateJarReuse(s.ID, c.Name, artifact.ID, item.ReuseTaskID); err != nil {
			fail(w, 409, c.Name+"："+err.Error())
			return
		}
		if artifact.UploadDirs == nil {
			artifact.UploadDirs = jarUploadDirs(filepath.Join(a.store.dir, "uploads", artifact.ID))
		}
		dir := strings.TrimSpace(item.UploadDir)
		if item.ExternalUpload {
			dir = ""
		}
		if len(artifact.UploadDirs) > 0 && dir == "" && !item.ExternalUpload {
			fail(w, 400, item.Target+"：请核对运行时上传目录")
			return
		}
		if dir != "" && !safeDirectory(dir) {
			fail(w, 400, item.Target+"：上传目录必须是安全的绝对路径")
			return
		}
		now := time.Now()
		tasks = append(tasks, Task{ID: newID(), WorkspaceID: s.WorkspaceID, ServerID: s.ID, ServerName: s.Name, Kind: "jar", Target: c.Name, TargetName: c.Name, JarPath: c.JarPath, ArtifactID: artifact.ID, ReuseTaskID: item.ReuseTaskID, DirectoryMounts: mounts, UploadDir: dir, Status: "queued", Actor: u.Username, ActorID: u.ID, Created: now, Events: []Event{{At: now, Message: "批量 JAR 发布已受理，按服务器并发额度执行；各服务独立发布，关闭浏览器不影响执行"}}})
		artifacts = append(artifacts, artifact)
		containers = append(containers, c)
	}
	if err = a.store.saveDiscovery(s, d); err != nil {
		fail(w, 409, "服务器资源快照保存失败，请刷新后重试")
		return
	}
	for i := range tasks {
		planRelease(&tasks[i], in.ScheduledFor, s, nil, &containers[i], nil)
	}
	if err = a.reserveReleaseTasks(tasks); err != nil {
		fail(w, 409, err.Error())
		return
	}
	// 整批原子预留，各服务独立执行；同服务器所有请求共享并发额度。
	for i, task := range tasks {
		if task.Status != "scheduled" {
			go a.runQueuedRelease(s, task, artifacts[i], nil, &containers[i], u.ID)
		}
	}
	writeJSON(w, 202, tasks)
}
