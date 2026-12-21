// 作者：Lethe；创建日期：2026-11-09。
package app

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"io"
	"log"
	"mime"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"
	"unicode/utf8"
)

// WorkComment 是工作项评论，正文按纯文本存储与渲染，不执行 HTML 或脚本。
type WorkComment struct {
	ID         string     `json:"id"`                 // 编号
	Body       string     `json:"body"`               // 正文
	AuthorID   string     `json:"authorId"`           // 作者
	AuthorName string     `json:"authorName"`         // 作者姓名快照
	EditedAt   *time.Time `json:"editedAt,omitempty"` // 编辑时间
	Hidden     bool       `json:"hidden"`             // 是否被管理隐藏
	CreatedAt  time.Time  `json:"createdAt"`          // 创建时间
}

func (a *App) listComments(w http.ResponseWriter, r *http.Request) {
	r = r.WithContext(a.withCollabAccountSnapshot(r.Context()))
	u, ok := a.require(w, r, "work.view")
	if !ok {
		return
	}
	x, _, _, err := a.workFor(r, u, r.PathValue("id"), "")
	if err != nil {
		failErr(w, err)
		return
	}
	rows, err := a.collab.db.QueryContext(r.Context(), `SELECT id, body, author_id, author_name, edited_at, hidden_at IS NOT NULL, created_at FROM work_comments WHERE work_id = ? ORDER BY created_at, id`, x.ID)
	if err != nil {
		failErr(w, err)
		return
	}
	defer rows.Close()
	out := []WorkComment{}
	for rows.Next() {
		var c WorkComment
		var edited sql.NullInt64
		var created int64
		_ = rows.Scan(&c.ID, &c.Body, &c.AuthorID, &c.AuthorName, &edited, &c.Hidden, &created)
		c.EditedAt, c.CreatedAt = timePtr(edited), fromMS(created)
		if c.Hidden {
			c.Body = ""
		}
		out = append(out, c)
	}
	writeJSON(w, 200, out)
}

func (a *App) createComment(w http.ResponseWriter, r *http.Request) {
	r = r.WithContext(a.withCollabAccountSnapshot(r.Context()))
	u, ok := a.require(w, r, "work.comment")
	if !ok {
		return
	}
	var in struct {
		Body string `json:"body"` // 评论正文，最多 5000 字
	}
	if !decode(w, r, &in) {
		return
	}
	in.Body = strings.TrimSpace(in.Body)
	if in.Body == "" || utf8.RuneCountInString(in.Body) > 5000 || strings.ContainsRune(in.Body, 0) {
		fail(w, 400, "评论不能为空，最多 5000 字")
		return
	}
	id := r.PathValue("id")
	now := a.now()
	err := a.collab.write(r.Context(), func(tx *sql.Tx) error {
		x, p, _, _, e := a.workMutation(r, tx, u, id, "work.comment", 0, now)
		if e != nil {
			return e
		}
		_, e = tx.ExecContext(r.Context(), `INSERT INTO work_comments(id, work_id, body, author_id, author_name, created_at, updated_at) VALUES(?,?,?,?,?,?,?)`, newID(), x.ID, in.Body, u.ID, userDisplay(u), ms(now), ms(now))
		_ = p
		return e
	})
	if err != nil {
		failErr(w, err)
		return
	}
	writeJSON(w, 201, map[string]bool{"ok": true})
}

// WorkAttachment 是附件元数据，下载需通过鉴权接口，不提供公开静态直链。
type WorkAttachment struct {
	ID           string    `json:"id"`           // 编号
	OriginalName string    `json:"originalName"` // 原文件名
	MimeType     string    `json:"mimeType"`     // 校验后的类型
	Size         int64     `json:"size"`         // 字节数
	SHA256       string    `json:"sha256"`       // 内容校验
	UploaderID   string    `json:"uploaderId"`   // 上传者
	UploaderName string    `json:"uploaderName"` // 上传者姓名
	CreatedAt    time.Time `json:"createdAt"`    // 上传时间
}

const (
	attachmentMaxSize  = 20 << 20 // 单文件 20 MiB
	attachmentMaxCount = 20       // 每工作项 20 个
)

// attachmentKinds 允许的扩展名及对应类型；最终类型以内容检测为准，不信任扩展名与客户端 MIME。
var attachmentKinds = map[string]string{".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".pdf": "application/pdf",
	".txt": "text/plain; charset=utf-8", ".log": "text/plain; charset=utf-8", ".md": "text/markdown; charset=utf-8",
	".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document", ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"}

func (a *App) attachmentDir() string { return filepath.Join(a.store.dir, "work-attachments") }

// sniffAttachment 按内容校验类型：图片与 PDF 依据魔数，文本必须为有效 UTF-8 且不含 NUL，DOCX/XLSX 必须是含对应主文档的 ZIP。
func sniffAttachment(ext string, head []byte, path string, size int64) (string, bool) {
	expected, ok := attachmentKinds[ext]
	if !ok {
		return "", false
	}
	detected := http.DetectContentType(head)
	switch ext {
	case ".png", ".jpg", ".jpeg", ".gif", ".webp":
		return expected, detected == expected
	case ".pdf":
		return expected, bytes.HasPrefix(head, []byte("%PDF-"))
	case ".txt", ".log", ".md":
		raw, err := os.ReadFile(path)
		return expected, err == nil && utf8.Valid(raw) && !bytes.ContainsRune(raw, 0)
	case ".docx", ".xlsx":
		zr, err := zip.OpenReader(path)
		if err != nil {
			return "", false
		}
		defer zr.Close()
		want := "word/document.xml"
		if ext == ".xlsx" {
			want = "xl/workbook.xml"
		}
		for _, f := range zr.File {
			// 拒绝包含宏的文档。
			if strings.Contains(strings.ToLower(f.Name), "vbaproject") {
				return "", false
			}
		}
		for _, f := range zr.File {
			if f.Name == want {
				return expected, true
			}
		}
	}
	return "", false
}

// uploadAttachment 先以“待确认”写入记录与随机存储名，文件校验通过后再置为有效；失败不留下可访问文件。
func (a *App) uploadAttachment(w http.ResponseWriter, r *http.Request) {
	r = r.WithContext(a.withCollabAccountSnapshot(r.Context()))
	u, ok := a.require(w, r, "work.attachment")
	if !ok {
		return
	}
	id := r.PathValue("id")
	if _, _, _, err := a.workFor(r, u, id, "work.attachment"); err != nil {
		failErr(w, err)
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, attachmentMaxSize+(1<<20))
	reader, err := r.MultipartReader()
	if err != nil {
		fail(w, 400, "请使用表单上传文件")
		return
	}
	part, err := reader.NextPart()
	if err != nil || part.FormName() != "file" {
		fail(w, 400, "缺少上传文件")
		return
	}
	defer part.Close()
	name := filepath.Base(strings.ReplaceAll(part.FileName(), "\\", "/"))
	if name == "" || name == "." || utf8.RuneCountInString(name) > 200 || strings.ContainsAny(name, "\x00\r\n") {
		fail(w, 400, "文件名无效")
		return
	}
	ext := strings.ToLower(filepath.Ext(name))
	if _, allowed := attachmentKinds[ext]; !allowed {
		fail(w, 400, "仅支持图片、PDF、TXT/LOG、DOCX/XLSX")
		return
	}
	if err = os.MkdirAll(a.attachmentDir(), 0700); err != nil {
		fail(w, 500, "附件目录不可用")
		return
	}
	attID, key := newID(), newID()+newID()
	path := filepath.Join(a.attachmentDir(), key)
	now := a.now()
	// 第一步：在数据库登记待确认记录（含数量限制检查），保证文件不会成为无记录的孤立文件。
	err = a.collab.write(r.Context(), func(tx *sql.Tx) error {
		x, _, _, _, e := a.workMutation(r, tx, u, id, "work.attachment", 0, now)
		if e != nil {
			return e
		}
		var n int
		_ = tx.QueryRowContext(r.Context(), `SELECT COUNT(*) FROM work_attachments WHERE work_id = ? AND state IN ('pending','active')`, x.ID).Scan(&n)
		if n >= attachmentMaxCount {
			return httpError(409, "每个工作项最多 20 个附件")
		}
		_, e = tx.ExecContext(r.Context(), `INSERT INTO work_attachments(id, work_id, original_name, storage_key, mime_type, size, sha256, uploader_id, uploader_name, state, created_at, updated_at) VALUES(?,?,?,?, '', 0, '', ?,?, 'pending', ?, ?)`,
			attID, x.ID, name, key, u.ID, userDisplay(u), ms(now), ms(now))
		return e
	})
	if err != nil {
		failErr(w, err)
		return
	}
	cleanup := func() {
		_ = os.Remove(path)
		_ = a.collab.write(context.Background(), func(tx *sql.Tx) error {
			_, e := tx.ExecContext(context.Background(), `UPDATE work_attachments SET state = 'removed', updated_at = ? WHERE id = ? AND state = 'pending'`, ms(a.now()), attID)
			return e
		})
	}
	f, err := os.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		cleanup()
		fail(w, 500, "无法保存附件")
		return
	}
	hash := sha256.New()
	head := &limitedBuffer{max: 512}
	n, err := io.Copy(io.MultiWriter(f, hash, head), io.LimitReader(part, attachmentMaxSize+1))
	closeErr := f.Close()
	if err != nil || closeErr != nil || n > attachmentMaxSize || n == 0 {
		cleanup()
		fail(w, 400, "附件为空、上传中断或超过 20 MiB")
		return
	}
	mimeType, valid := sniffAttachment(ext, head.Bytes(), path, n)
	if !valid {
		cleanup()
		fail(w, 400, "文件内容与类型不符或包含不允许的内容")
		return
	}
	err = a.collab.write(r.Context(), func(tx *sql.Tx) error {
		res, e := tx.ExecContext(r.Context(), `UPDATE work_attachments SET state = 'active', mime_type = ?, size = ?, sha256 = ?, updated_at = ? WHERE id = ? AND state = 'pending'`, mimeType, n, hex.EncodeToString(hash.Sum(nil)), ms(a.now()), attID)
		if e != nil {
			return e
		}
		if c, _ := res.RowsAffected(); c == 0 {
			return httpError(409, "附件登记已失效，请重新上传")
		}
		var projectID string
		_ = tx.QueryRowContext(r.Context(), `SELECT project_id FROM work_items WHERE id = ?`, id).Scan(&projectID)
		return writeAudit(r.Context(), tx, a.now(), auditEntry{ActorID: u.ID, ActorName: userDisplay(u), Action: "work.attachment.upload", ResourceKind: "work", ResourceID: id, ProjectID: projectID, After: map[string]any{"name": name, "size": n}, RequestID: requestID(r)})
	})
	if err != nil {
		cleanup()
		failErr(w, err)
		return
	}
	writeJSON(w, 201, WorkAttachment{ID: attID, OriginalName: name, MimeType: mimeType, Size: n, UploaderID: u.ID, UploaderName: userDisplay(u), CreatedAt: now})
}

// limitedBuffer 只保留前若干字节用于内容类型检测。
type limitedBuffer struct {
	buf bytes.Buffer
	max int
}

func (b *limitedBuffer) Write(p []byte) (int, error) {
	if room := b.max - b.buf.Len(); room > 0 {
		if len(p) < room {
			room = len(p)
		}
		b.buf.Write(p[:room])
	}
	return len(p), nil
}
func (b *limitedBuffer) Bytes() []byte { return b.buf.Bytes() }

func (a *App) listAttachments(w http.ResponseWriter, r *http.Request) {
	r = r.WithContext(a.withCollabAccountSnapshot(r.Context()))
	u, ok := a.require(w, r, "work.view")
	if !ok {
		return
	}
	x, _, _, err := a.workFor(r, u, r.PathValue("id"), "")
	if err != nil {
		failErr(w, err)
		return
	}
	rows, err := a.collab.db.QueryContext(r.Context(), `SELECT id, original_name, mime_type, size, sha256, uploader_id, uploader_name, created_at FROM work_attachments WHERE work_id = ? AND state = 'active' ORDER BY created_at`, x.ID)
	if err != nil {
		failErr(w, err)
		return
	}
	defer rows.Close()
	out := []WorkAttachment{}
	for rows.Next() {
		var at WorkAttachment
		var created int64
		_ = rows.Scan(&at.ID, &at.OriginalName, &at.MimeType, &at.Size, &at.SHA256, &at.UploaderID, &at.UploaderName, &created)
		at.CreatedAt = fromMS(created)
		out = append(out, at)
	}
	writeJSON(w, 200, out)
}

// attachmentFor 读取附件并按所属工作项校验权限。
func (a *App) attachmentFor(r *http.Request, u User, perm string) (WorkAttachment, string, string, error) {
	var at WorkAttachment
	var workID, key, state string
	err := a.collab.db.QueryRowContext(r.Context(), `SELECT id, work_id, original_name, storage_key, mime_type, size, uploader_id, state FROM work_attachments WHERE id = ?`, r.PathValue("id")).
		Scan(&at.ID, &workID, &at.OriginalName, &key, &at.MimeType, &at.Size, &at.UploaderID, &state)
	if err != nil || state != "active" {
		return at, "", "", errNotFound
	}
	if _, _, _, err = a.workFor(r, u, workID, perm); err != nil {
		return at, "", "", err
	}
	return at, workID, key, nil
}

// downloadAttachment 鉴权下载，强制作为附件并禁止内容嗅探与脚本执行。
func (a *App) downloadAttachment(w http.ResponseWriter, r *http.Request) {
	r = r.WithContext(a.withCollabAccountSnapshot(r.Context()))
	u, ok := a.require(w, r, "work.view")
	if !ok {
		return
	}
	at, _, key, err := a.attachmentFor(r, u, "")
	if err != nil {
		failErr(w, err)
		return
	}
	f, err := os.Open(filepath.Join(a.attachmentDir(), key))
	if err != nil {
		fail(w, 404, "附件文件不存在")
		return
	}
	defer f.Close()
	w.Header().Set("Content-Type", at.MimeType)
	w.Header().Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": at.OriginalName}))
	w.Header().Set("Content-Security-Policy", "sandbox; default-src 'none'")
	w.Header().Set("Cache-Control", "private, no-store")
	http.ServeContent(w, r, "", time.Time{}, f)
}

// previewAttachment 复用附件可见范围，以 JSON 返回 Markdown 文本，避免浏览器直接执行文档中的 HTML。
func (a *App) previewAttachment(w http.ResponseWriter, r *http.Request) {
	r = r.WithContext(a.withCollabAccountSnapshot(r.Context()))
	u, ok := a.require(w, r, "work.view")
	if !ok {
		return
	}
	at, _, key, err := a.attachmentFor(r, u, "")
	if err != nil {
		failErr(w, err)
		return
	}
	if !strings.EqualFold(filepath.Ext(at.OriginalName), ".md") {
		fail(w, 400, "该附件暂不支持在线预览")
		return
	}
	const previewMaxSize = 2 << 20 // 在线阅读最多 2 MiB，较大文件保留完整下载。
	f, err := os.Open(filepath.Join(a.attachmentDir(), key))
	if err != nil {
		fail(w, 404, "附件文件不存在")
		return
	}
	defer f.Close()
	raw, err := io.ReadAll(io.LimitReader(f, previewMaxSize+1))
	if err != nil {
		failErr(w, err)
		return
	}
	if len(raw) > previewMaxSize {
		fail(w, 413, "文档超过 2 MiB，请下载后阅读")
		return
	}
	if !utf8.Valid(raw) || bytes.ContainsRune(raw, 0) {
		fail(w, 400, "文档不是有效的 UTF-8 文本")
		return
	}
	w.Header().Set("Cache-Control", "private, no-store")
	writeJSON(w, 200, map[string]string{"content": string(raw)})
}

// removeAttachment 逻辑移除：上传者本人或具备附件权限者，保留审计。
func (a *App) removeAttachment(w http.ResponseWriter, r *http.Request) {
	r = r.WithContext(a.withCollabAccountSnapshot(r.Context()))
	u, ok := a.require(w, r, "work.attachment")
	if !ok {
		return
	}
	at, workID, _, err := a.attachmentFor(r, u, "work.attachment")
	if err != nil {
		failErr(w, err)
		return
	}
	now := a.now()
	err = a.collab.write(r.Context(), func(tx *sql.Tx) error {
		x, p, z, ref, e := a.workMutation(r, tx, u, workID, "work.attachment", 0, now)
		if e != nil {
			return e
		}
		if at.UploaderID != u.ID && !z.canWork("work.edit", ref) {
			return httpError(403, "只能移除自己上传的附件")
		}
		if _, e = tx.ExecContext(r.Context(), `UPDATE work_attachments SET state = 'removed', removed_by = ?, updated_at = ? WHERE id = ? AND state = 'active'`, u.ID, ms(now), at.ID); e != nil {
			return e
		}
		return writeAudit(r.Context(), tx, now, auditEntry{ActorID: u.ID, ActorName: userDisplay(u), Action: "work.attachment.remove", ResourceKind: "work", ResourceID: x.ID, ProjectID: p.ID, Before: at.OriginalName, RequestID: requestID(r)})
	})
	if err != nil {
		failErr(w, err)
		return
	}
	writeJSON(w, 200, map[string]bool{"ok": true})
}

// cleanupAttachments 定期清理：超过 1 小时仍待确认的记录作废并删除文件，已移除记录的文件同步删除。
func (a *App) cleanupAttachments(ctx context.Context, now time.Time) {
	rows, err := a.collab.db.QueryContext(ctx, `SELECT id, storage_key, state FROM work_attachments WHERE (state = 'pending' AND created_at < ?) OR state = 'removed'`, ms(now.Add(-time.Hour)))
	if err != nil {
		return
	}
	type item struct{ id, key, state string }
	list := []item{}
	for rows.Next() {
		var x item
		_ = rows.Scan(&x.id, &x.key, &x.state)
		list = append(list, x)
	}
	rows.Close()
	for _, x := range list {
		if err := os.Remove(filepath.Join(a.attachmentDir(), x.key)); err != nil && !os.IsNotExist(err) {
			log.Printf("清理附件文件失败：%v", err)
			continue
		}
		if x.state == "pending" {
			_ = a.collab.write(ctx, func(tx *sql.Tx) error {
				_, e := tx.ExecContext(ctx, `UPDATE work_attachments SET state = 'removed', updated_at = ? WHERE id = ? AND state = 'pending'`, ms(now), x.id)
				return e
			})
		}
	}
}
