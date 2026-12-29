// 作者：Lethe；创建日期：2026-11-25。
package app

import (
	"fmt"
	"path"
)

// 附带数据库变更的发布仍独占服务器，避免应用并发改变数据库执行顺序。
func parallelJarTask(t Task) bool  { return t.Kind == "jar" && t.Database == nil }
func parallelSiteTask(t Task) bool { return t.Kind == "site" && t.Database == nil }
func parallelReleaseTask(t Task) bool {
	return parallelJarTask(t) || parallelSiteTask(t)
}

func sameJarTarget(a, b Task) bool {
	return a.Kind == "jar" && b.Kind == "jar" && (a.Target == b.Target || a.JarPath != "" && b.JarPath != "" && path.Clean(a.JarPath) == path.Clean(b.JarPath))
}

func siteRealPathForTarget(target string, sites []Site) string {
	for _, s := range sites {
		if s.ID == target && s.RealPath != "" {
			return path.Clean(s.RealPath)
		}
	}
	return ""
}

// sameSiteTarget 判断两个网站发布是否指向同一站点或共用同一真实内容目录。
func sameSiteTarget(a, b Task, sites []Site) bool {
	if a.Kind != "site" || b.Kind != "site" {
		return false
	}
	if a.Target != "" && a.Target == b.Target {
		return true
	}
	pa, pb := siteRealPathForTarget(a.Target, sites), siteRealPathForTarget(b.Target, sites)
	return pa != "" && pb != "" && pa == pb
}

// sameParallelTarget 判断两个可并行发布任务是否指向冲突目标（前端与后端 JAR 互不冲突）。
func sameParallelTarget(a, b Task, sites []Site) bool {
	return sameJarTarget(a, b) || sameSiteTarget(a, b, sites)
}

func (a *App) jarConflictMessageLocked(t Task) error {
	actor := a.actorDisplayLocked(t.ActorID, t.Actor)
	return fmt.Errorf("%s 正在由 %s 发布或等待核对，请勿重复部署；任务编号：%s", t.TargetName, actor, t.ID)
}

// 资源发现前先拒绝已占用的容器；最终仍由原子预留再次检查，覆盖并发提交。
func (a *App) checkJarTargetBusy(serverID, target string) error {
	a.store.mu.Lock()
	defer a.store.mu.Unlock()
	for _, t := range a.store.state.Tasks {
		if t.ServerID == serverID && t.Kind == "jar" && t.Target == target && activeStatus(t.Status) {
			return a.jarConflictMessageLocked(t)
		}
	}
	return nil
}

// 按每两个逻辑核一个名额、每项预留三 GiB 启动余量估算，并额外保留两 GiB。
// 这是保守起点而非最优值；采集失败退回单并发，自动模式最多八项。
func recommendedJarConcurrency(r *ServerResources) int {
	if r == nil || r.CPUCores <= 0 || r.MemoryAvailable <= 0 {
		return 1
	}
	const gib = int64(1024 * 1024 * 1024)
	return max(1, min(8, r.CPUCores/2, int((r.MemoryAvailable-2*gib)/(3*gib))))
}

// 调用方持有存储锁，所有批次和单项请求共享服务器的额度。
func (a *App) jarConcurrencyLocked(serverID string) int {
	for _, s := range a.store.state.Servers {
		if s.ID == serverID && s.JarConcurrency > 0 {
			return min(16, s.JarConcurrency)
		}
	}
	return recommendedJarConcurrency(a.store.state.Discoveries[serverID].Resources)
}
