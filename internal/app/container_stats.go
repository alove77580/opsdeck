// 作者：Lethe；创建日期：2026-10-26。
package app

import (
	"context"
	"encoding/json"
	"net/http"
	"time"

	"autoship/internal/transport"
)

// containerStatsHTTP 独立读取运行指标，不触发资源重新发现或修改容器。
func (a *App) containerStatsHTTP(w http.ResponseWriter, r *http.Request) {
	if _, ok := a.require(w, r, ""); !ok {
		return
	}
	s, err := a.store.server(r.PathValue("id"))
	if err != nil {
		fail(w, 404, err.Error())
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 35*time.Second)
	defer cancel()
	c, _, err := a.connect(ctx, s)
	if err != nil {
		if writeLocalCredentialsErrorIfNeeded(w, err) {
			return
		}
		fail(w, 502, "无法连接服务器读取容器用量")
		return
	}
	defer c.Close()
	raw, err := transport.Run(ctx, c, remoteCommand("container_stats.py"), "", nil)
	var result []map[string]any
	if err != nil || json.Unmarshal([]byte(raw), &result) != nil {
		fail(w, 502, "容器用量暂不可用，请检查 Docker 响应及访问权限")
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, 200, result)
}
