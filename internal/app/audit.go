// 作者：Lethe；创建日期：2026-11-09。
package app

import (
	"context"
	"encoding/json"
	"net/http"
	"strconv"
	"strings"
	"time"
)

// jsonText 把审计快照序列化为文本；调用方负责只传入脱敏字段。
func jsonText(v any) string {
	if v == nil {
		return ""
	}
	raw, err := json.Marshal(v)
	if err != nil {
		return ""
	}
	return string(raw)
}

// auditEntry 是一条待写入的审计记录。
type auditEntry struct {
	ActorID, ActorName       string // 操作人及姓名快照
	Action                   string // 动作编码
	ResourceKind, ResourceID string // 目标
	ProjectID                string // 所属项目
	Before, After            any    // 脱敏快照
	Reason                   string // 原因
	RequestID                string // 请求追踪号
}

// writeAudit 与业务更新在同一事务内写入审计。
func writeAudit(ctx context.Context, tx queryer, now time.Time, e auditEntry) error {
	_, err := tx.ExecContext(ctx, `INSERT INTO audit_events(id, actor_id, actor_name, action, resource_kind, resource_id, project_id, before, after, reason, request_id, occurred_at)
		VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`, newID(), e.ActorID, e.ActorName, e.Action, e.ResourceKind, e.ResourceID, nullString(e.ProjectID),
		jsonText(e.Before), jsonText(e.After), e.Reason, e.RequestID, ms(now))
	return err
}

// requestID 读取或生成请求追踪号。
func requestID(r *http.Request) string {
	if v := strings.TrimSpace(r.Header.Get("X-Request-Id")); v != "" && len(v) <= 64 {
		return v
	}
	return newID()[:16]
}

// AuditEvent 是审计查询结果。
type AuditEvent struct {
	ID           string    `json:"id"`           // 审计编号
	ActorID      string    `json:"actorId"`      // 操作人
	ActorName    string    `json:"actorName"`    // 操作人姓名快照
	Action       string    `json:"action"`       // 动作编码
	ResourceKind string    `json:"resourceKind"` // 目标类型
	ResourceID   string    `json:"resourceId"`   // 目标编号
	ProjectID    string    `json:"projectId"`    // 所属项目
	Before       string    `json:"before"`       // 变更前快照
	After        string    `json:"after"`        // 变更后快照
	Reason       string    `json:"reason"`       // 原因
	RequestID    string    `json:"requestId"`    // 请求追踪号
	OccurredAt   time.Time `json:"occurredAt"`   // 发生时间
}

// pageParams 解析新接口统一分页参数：默认 20 条，最大 100 条。
func pageParams(r *http.Request) (int, int) {
	page, _ := strconv.Atoi(r.URL.Query().Get("page"))
	size, _ := strconv.Atoi(r.URL.Query().Get("pageSize"))
	if page < 1 {
		page = 1
	}
	if size < 1 {
		size = 20
	}
	if size > 100 {
		size = 100
	}
	return page, size
}

// pageResult 是新接口统一分页结构。
type pageResult[T any] struct {
	Items    []T `json:"items"`    // 当前页数据
	Total    int `json:"total"`    // 总数（当前可见范围）
	Page     int `json:"page"`     // 页码
	PageSize int `json:"pageSize"` // 每页条数
}

// paginate 在已按权限过滤、稳定排序的切片上分页。
func paginate[T any](items []T, page, size int) pageResult[T] {
	total := len(items)
	start := (page - 1) * size
	if start > total {
		start = total
	}
	end := start + size
	if end > total {
		end = total
	}
	out := append([]T{}, items[start:end]...)
	return pageResult[T]{Items: out, Total: total, Page: page, PageSize: size}
}

// listAuditEvents 按权限查询审计：超级管理员查看全部，其他授权者仅查看与自己有项目查看权限的项目审计及本人操作。
func (a *App) listAuditEvents(w http.ResponseWriter, r *http.Request) {
	u, ok := a.require(w, r, "system.audit.view")
	if !ok {
		return
	}
	z, _ := a.authzFor(r, u.ID)
	page, size := pageParams(r)
	q := r.URL.Query()
	where := []string{"1=1"}
	args := []any{}
	if v := strings.TrimSpace(q.Get("action")); v != "" {
		where = append(where, "action LIKE ?")
		args = append(args, v+"%")
	}
	if v := strings.TrimSpace(q.Get("projectId")); v != "" {
		where = append(where, "project_id = ?")
		args = append(args, v)
	}
	if v := strings.TrimSpace(q.Get("actor")); v != "" {
		where = append(where, "(actor_id = ? OR actor_name LIKE ?)")
		args = append(args, v, "%"+v+"%")
	}
	rows, err := a.collab.db.QueryContext(r.Context(), `SELECT id, actor_id, actor_name, action, resource_kind, resource_id, COALESCE(project_id,''), before, after, reason, request_id, occurred_at
		FROM audit_events WHERE `+strings.Join(where, " AND ")+` ORDER BY occurred_at DESC, id DESC LIMIT 5000`, args...)
	if err != nil {
		failErr(w, err)
		return
	}
	defer rows.Close()
	items := []AuditEvent{}
	visibleProjects := map[string]bool{}
	for rows.Next() {
		var e AuditEvent
		var at int64
		if err = rows.Scan(&e.ID, &e.ActorID, &e.ActorName, &e.Action, &e.ResourceKind, &e.ResourceID, &e.ProjectID, &e.Before, &e.After, &e.Reason, &e.RequestID, &at); err != nil {
			failErr(w, err)
			return
		}
		e.OccurredAt = fromMS(at)
		if !z.Super {
			// 非超级管理员只能查看授权项目内或本人发起的审计，不能看到系统级授权变更详情。
			if e.ProjectID == "" {
				if e.ActorID != u.ID {
					continue
				}
			} else {
				allowed, seen := visibleProjects[e.ProjectID]
				if !seen {
					ref, refErr := a.projectRefFor(r.Context(), a.collab.db, e.ProjectID, u.ID)
					allowed = refErr == nil && z.canProject("project.view", ref)
					visibleProjects[e.ProjectID] = allowed
				}
				if !allowed {
					continue
				}
			}
		}
		items = append(items, e)
	}
	writeJSON(w, 200, paginate(items, page, size))
}
