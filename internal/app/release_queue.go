// 作者：Lethe；创建日期：2026-10-26。
package app

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"time"
)

var errDatabaseUnconfirmed = errors.New("同连接数据库结果待核对，未执行发布")
var errReleaseWithdrawn = errors.New("任务已不在发布队列中")

func isReleaseTask(t Task) bool { return t.Kind == "site" || t.Kind == "jar" }

// 队列检查与订阅通知使用同一把锁，防止前序任务结束时丢失唤醒。
func (a *App) releaseSignalLocked(serverID string) chan struct{} {
	if a.releaseWake == nil {
		a.releaseWake = map[string]chan struct{}{}
	}
	if a.releaseWake[serverID] == nil {
		a.releaseWake[serverID] = make(chan struct{})
	}
	return a.releaseWake[serverID]
}

func (a *App) signalReleaseQueueLocked(serverID string) {
	if ch := a.releaseWake[serverID]; ch != nil {
		close(ch)
		delete(a.releaseWake, serverID)
	}
}

// 同一连接可被不同服务器引用，释放时唤醒所有相关队列。
func (a *App) signalDatabaseQueueLocked(id string) {
	for _, t := range a.store.state.Tasks {
		if t.Status == "queued" && t.Database != nil && t.Database.ConnectionID == id {
			a.signalReleaseQueueLocked(t.ServerID)
		}
	}
}

// 按持久化受理顺序分配名额，无数据库变更的 JAR 与前端网站互不阻塞，独占操作仍保持串行。
func (a *App) waitReleaseTurn(task Task) error {
	for {
		a.store.mu.Lock()
		index, running, ahead, blocked := -1, 0, 0, false
		for i, t := range a.store.state.Tasks {
			if t.ID == task.ID && t.Status == "queued" {
				index = i
				break
			}
		}
		if index < 0 {
			a.store.mu.Unlock()
			return errReleaseWithdrawn
		}
		sites := a.store.state.Discoveries[task.ServerID].Sites
		for i, t := range a.store.state.Tasks {
			if sameReleaseConnection(t, task) && i != index {
				if t.Database.NeedsReview || t.Status == "interrupted" {
					a.store.mu.Unlock()
					return errDatabaseUnconfirmed
				}
				if t.Status == "running" || t.Status == "queued" && i < index || t.Database.Dropping || t.Database.RestoreStatus == "running" {
					blocked = true
				}
			}
			if t.ServerID != task.ServerID || t.ID == task.ID {
				continue
			}
			parallel := parallelReleaseTask(task) && parallelReleaseTask(t)
			conflict := sameParallelTarget(task, t, sites)
			// 同类并发额度独立计数：前端静态替换不占用 JAR 并发名额，也不被无关 JAR 阻塞。
			samePool := (parallelJarTask(task) && parallelJarTask(t)) || (parallelSiteTask(task) && parallelSiteTask(t))
			if t.Status == "running" {
				if parallel && !conflict {
					if samePool {
						running++
					}
				} else {
					blocked = true
				}
			}
			if t.Status == "interrupted" {
				// 远端可能仍在运行：无关同池任务保留一个名额，冲突目标及独占操作等待人工核对。
				if parallel && !conflict {
					if samePool {
						running++
					}
				} else {
					blocked = true
				}
			}
			if t.Status == "queued" && i < index {
				if parallel && !conflict {
					if samePool {
						ahead++
					}
				} else {
					blocked = true
				}
			}
		}
		if task.Database != nil && a.databaseBusy[task.Database.ConnectionID] != "" {
			blocked = true
		}
		limit := 1
		if parallelJarTask(task) {
			limit = a.jarConcurrencyLocked(task.ServerID)
		} else if parallelSiteTask(task) {
			limit = 8
		}
		if !blocked && running+ahead < limit {
			previous := a.store.state.Tasks[index]
			now := time.Now()
			a.store.state.Tasks[index].Status = "running"
			a.store.state.Tasks[index].Started = &now
			a.store.state.Tasks[index].Events = append(append([]Event(nil), previous.Events...), Event{At: now, Message: "已获得执行名额，开始重新核对发布目标"})
			if err := a.store.saveLocked(); err != nil {
				a.store.state.Tasks[index] = previous
				a.store.mu.Unlock()
				return err
			}
			a.store.mu.Unlock()
			return nil
		}
		wake := a.releaseSignalLocked(task.ServerID)
		a.store.mu.Unlock()
		<-wake
	}
}

func (a *App) runQueuedRelease(s Server, t Task, artifact Artifact, site *Site, container *Container, actorID string) {
	if err := a.waitReleaseTurn(t); err != nil {
		if errors.Is(err, errReleaseWithdrawn) {
			return
		}
		current, lookupErr := a.task(t.ID)
		if lookupErr == nil && current.Status == "queued" {
			message := "无法开始排队任务，未执行远端发布"
			if errors.Is(err, errDatabaseUnconfirmed) {
				message = err.Error()
			}
			a.finish(t.ID, "failed", message)
		}
		return
	}
	// 排队期间账号、服务器或发布范围可能改变，执行前重新核对；不扩大已确认范围。
	current, err := a.store.server(s.ID)
	if err != nil || current.ReadOnly || !reflect.DeepEqual(current, s) {
		a.finish(t.ID, "failed", "服务器配置已变化或已改为只读，请重新确认并提交；未执行发布")
		return
	}
	// 按任务类型复核发起账号当前仍具备对该服务器的发布或恢复能力。
	authorized := a.userCanServer(context.Background(), actorID, releasePermission(t), s.ID)
	if !authorized {
		a.finish(t.ID, "failed", "发起账号已删除或已失去发布权限，未执行发布")
		return
	}
	if t.Database != nil {
		if _, _, err := a.releaseDatabaseForTask(t); err != nil {
			a.finish(t.ID, "failed", err.Error()+"；未执行发布")
			return
		}
	}
	if _, err := os.Stat(filepath.Join(a.store.dir, "maintenance.lock")); err == nil {
		a.finish(t.ID, "failed", "工具已进入升级维护，未执行排队中的发布")
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()
	d, err := a.discover(ctx, current)
	if err != nil {
		a.finish(t.ID, "failed", "执行前重新发现资源失败，未执行发布")
		return
	}
	freshSite, freshContainer, err := revalidateQueuedTarget(site, container, d)
	if err != nil {
		a.finish(t.ID, "failed", err.Error())
		return
	}
	a.runRelease(current, t, artifact, d, freshSite, freshContainer)
}

func revalidateQueuedTarget(site *Site, container *Container, d Discovery) (*Site, *Container, error) {
	if site != nil {
		for _, candidate := range d.Sites {
			trusted := candidate.TrustStatus == "" || candidate.TrustStatus == "trusted"
			if candidate.ID == site.ID && candidate.Valid && trusted && candidate.Path == site.Path && candidate.AllowedRoot == site.AllowedRoot && validateSiteScope(candidate, site.RealPath, site.Shared) == nil {
				return &candidate, nil, nil
			}
		}
	}
	if container != nil {
		for _, candidate := range d.Containers {
			if candidate.Name == container.Name && candidate.ID == container.ID && candidate.Deployable && candidate.State == "running" && candidate.JarPath == container.JarPath && candidate.ComposeFile == container.ComposeFile && candidate.Project == container.Project && candidate.Service == container.Service && candidate.DeployMode == container.DeployMode && candidate.Dockerfile == container.Dockerfile && candidate.ImageJarPath == container.ImageJarPath && candidate.BuildSource == container.BuildSource && candidate.BuildSourceKind == container.BuildSourceKind && candidate.BuildSourceSHA256 == container.BuildSourceSHA256 {
				return nil, &candidate, nil
			}
		}
	}
	return nil, nil, errors.New("排队期间发布目标、容器或网站目录范围已变化，请重新发现并确认；未执行发布")
}

// releasePermission 返回执行发布或恢复任务所需的能力，供排队任务执行前复核。
func releasePermission(t Task) string {
	switch t.Kind {
	case "site":
		return "site.release"
	case "rollback":
		return "backup.restore"
	default:
		return "container.release"
	}
}
