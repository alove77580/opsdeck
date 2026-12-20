// 作者：Lethe；创建日期：2026-11-09。
package app

import (
	"context"
	"database/sql"
	"net/http"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

// validWorkProjectName 统一新建与编辑校验，名称去除首尾空白后必须为 1 至 80 字的单行文本。
func validWorkProjectName(name string) (string, error) {
	name = strings.TrimSpace(name)
	if name == "" || !utf8.ValidString(name) || utf8.RuneCountInString(name) > 80 || strings.IndexFunc(name, func(r rune) bool {
		return unicode.IsControl(r) || unicode.Is(unicode.Zl, r) || unicode.Is(unicode.Zp, r)
	}) >= 0 {
		return "", httpError(400, "项目名称必填，最多 80 字，不能包含换行或控制字符")
	}
	return name, nil
}

// rememberWorkProjectName 仅在工作项成功保存的同一事务内记忆名称，重复使用时更新排序时间。
func rememberWorkProjectName(ctx context.Context, tx *sql.Tx, projectID, userID, name string, now time.Time) error {
	_, err := tx.ExecContext(ctx, `INSERT INTO work_project_names(project_id, user_id, name, last_used_at) VALUES(?,?,?,?)
		ON CONFLICT(project_id, user_id, name) DO UPDATE SET last_used_at = excluded.last_used_at`, projectID, userID, name, ms(now))
	return err
}

// listWorkProjectNames 返回本人在当前所属项目成功使用过的名称，不能读取其他账号或其他项目的历史。
func (a *App) listWorkProjectNames(w http.ResponseWriter, r *http.Request) {
	u, ok := a.require(w, r, "work.view")
	if !ok {
		return
	}
	p, _, _, err := a.projectFor(r, u, r.PathValue("id"), "")
	if err != nil {
		failErr(w, err)
		return
	}
	rows, err := a.collab.db.QueryContext(r.Context(), `SELECT name FROM work_project_names WHERE project_id = ? AND user_id = ? ORDER BY last_used_at DESC, name`, p.ID, u.ID)
	if err != nil {
		failErr(w, err)
		return
	}
	defer rows.Close()
	names := []string{}
	for rows.Next() {
		var name string
		if err = rows.Scan(&name); err != nil {
			failErr(w, err)
			return
		}
		names = append(names, name)
	}
	if err = rows.Err(); err != nil {
		failErr(w, err)
		return
	}
	w.Header().Set("Cache-Control", "private, no-store")
	writeJSON(w, 200, names)
}
