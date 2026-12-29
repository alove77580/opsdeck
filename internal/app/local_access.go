// 作者：Lethe；创建日期：2026-12-20。
package app

import (
	"net/http"
	"strings"
)

// localAccessCheck 只携带权限和资源编号，SSH 凭据与文件内容不经过远程工作台。
type localAccessCheck struct {
	Permission string `json:"permission"`         // 本次实际操作所需的已注册能力
	ServerID   string `json:"serverId,omitempty"` // 服务器范围能力对应的服务器编号
	TaskID     string `json:"taskId,omitempty"`   // 本机任务管理时核对远程账本中的操作人
}

// checkLocalAccessHTTP 为桌面网关提供实时权限预检，不执行任何远程操作。
func (a *App) checkLocalAccessHTTP(w http.ResponseWriter, r *http.Request) {
	u, ok := a.require(w, r, "")
	if !ok {
		return
	}
	var in struct {
		Checks []localAccessCheck `json:"checks"` // 同一次直连请求必须全部满足的权限检查
	}
	if !decodeLimit(w, r, &in, 256<<10) {
		return
	}
	if len(in.Checks) > 1000 {
		fail(w, 400, "权限检查数量过多")
		return
	}
	z, err := a.authzFor(r, u.ID)
	if err != nil {
		failErr(w, err)
		return
	}
	for _, c := range in.Checks {
		p, exists := permissionIndex[c.Permission]
		if !exists || (p.Scope != "server" && !strings.HasPrefix(c.Permission, "artifact.")) {
			fail(w, 400, "不支持的本机操作权限")
			return
		}
		if !z.has(c.Permission) {
			fail(w, 403, "当前账号没有此操作权限")
			return
		}
		if p.Scope == "server" {
			if c.ServerID == "" || !z.canServer(c.Permission, c.ServerID) {
				fail(w, 404, "服务器不存在或无权访问")
				return
			}
			s, e := a.store.server(c.ServerID)
			if e != nil {
				fail(w, 404, "服务器不存在或无权访问")
				return
			}
			read := strings.HasSuffix(c.Permission, ".view") || c.Permission == "server.test"
			if s.ReadOnly && !read {
				fail(w, 403, "服务器处于只读模式")
				return
			}
			if c.TaskID != "" {
				t, e := a.task(c.TaskID)
				if e != nil || !t.LocalReported || t.ServerID != c.ServerID ||
					(isCloudMode() && t.WorkspaceID != requestWorkspaceID(r)) ||
					(c.Permission != "task.view" && t.ActorID != u.ID) {
					fail(w, 403, "本机任务不存在或无权管理")
					return
				}
			}
		}
	}
	writeJSON(w, 200, map[string]any{"ok": true, "userId": u.ID, "workspaceId": requestWorkspaceID(r)})
}
