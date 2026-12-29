// 作者：Lethe；创建日期：2026-11-30。
package app

import (
	"errors"
	"io"
	"io/fs"
	"log"
	"net/http"
	"os"
	"path"
	"sort"
	"strings"
	"time"
	"unicode/utf8"
)

const defaultDocumentsDir = "/opt/opsdeck/documents"
const maxDocumentBytes = 2 << 20
const maxDocumentEntries = 5000

type documentEntry struct {
	Name      string    `json:"name"`      // 文件或目录名称
	Path      string    `json:"path"`      // 文档根目录内的相对路径
	Directory bool      `json:"directory"` // 是否为可浏览的目录
	Size      int64     `json:"size"`      // 文件字节数，目录为零
	Modified  time.Time `json:"modified"`  // 文件实际修改时间
}

func documentsDirPath() string {
	directory := strings.TrimSpace(os.Getenv("AUTOSHIP_DOCUMENTS_DIR"))
	if directory == "" {
		return defaultDocumentsDir
	}
	return directory
}

// openDocumentsRoot 将每次读取限制在部署机器的文档目录内；不读取已配置的远端服务器。
func openDocumentsRoot() (*os.Root, error) {
	return os.OpenRoot(documentsDirPath())
}

func documentRootUnavailable(w http.ResponseWriter, err error) {
	log.Printf("文档中心打开目录失败（%s）：%v", documentsDirPath(), err)
	if errors.Is(err, fs.ErrNotExist) {
		fail(w, 503, "文档目录不存在或尚未挂载，请检查文档目录挂载及 AUTOSHIP_DOCUMENTS_DIR 配置")
		return
	}
	if errors.Is(err, fs.ErrPermission) {
		fail(w, 503, "程序没有读取文档目录的权限，请检查挂载目录的读取权限")
		return
	}
	fail(w, 503, "文档目录不可用，请检查文档目录只读挂载、AUTOSHIP_DOCUMENTS_DIR 与读取权限")
}

func documentPath(raw string) (string, bool) {
	if raw == "" || raw == "." {
		return ".", true
	}
	if !fs.ValidPath(raw) || strings.ContainsAny(raw, "\\:\x00") {
		return "", false
	}
	return raw, true
}

func documentFileError(w http.ResponseWriter, err error) {
	if errors.Is(err, fs.ErrNotExist) {
		fail(w, 404, "文档或目录不存在，可能已被移动或删除")
		return
	}
	if errors.Is(err, fs.ErrPermission) {
		fail(w, 403, "程序没有读取此文档目录的权限，请检查部署目录的读取权限")
		return
	}
	fail(w, 400, "无法读取该文档路径，仅允许访问文档中心目录内的普通文件")
}

func (a *App) listDocuments(w http.ResponseWriter, r *http.Request) {
	relative, ok := documentPath(r.URL.Query().Get("path"))
	if !ok {
		fail(w, 400, "文档目录路径无效")
		return
	}
	root, err := openDocumentsRoot()
	if err != nil {
		documentRootUnavailable(w, err)
		return
	}
	defer root.Close()
	directory, err := root.Open(relative)
	if err != nil {
		documentFileError(w, err)
		return
	}
	defer directory.Close()
	items := []documentEntry{}
	for count := 0; ; {
		if r.Context().Err() != nil {
			return
		}
		entries, readErr := directory.ReadDir(128)
		for _, entry := range entries {
			count++
			if count > maxDocumentEntries {
				fail(w, 422, "当前目录条目过多，请将文档整理到子目录后再浏览")
				return
			}
			// 不展示隐藏文件、软链接及特殊设备；读取时仍由 os.Root 防止路径逃逸。
			if strings.HasPrefix(entry.Name(), ".") || entry.Type()&fs.ModeSymlink != 0 || (!entry.IsDir() && !strings.EqualFold(path.Ext(entry.Name()), ".md")) {
				continue
			}
			info, statErr := entry.Info()
			if statErr != nil {
				documentFileError(w, statErr)
				return
			}
			if !info.IsDir() && !info.Mode().IsRegular() {
				continue
			}
			size := info.Size()
			if info.IsDir() {
				size = 0
			}
			items = append(items, documentEntry{Name: entry.Name(), Path: path.Join(relative, entry.Name()), Directory: info.IsDir(), Size: size, Modified: info.ModTime()})
		}
		if errors.Is(readErr, io.EOF) {
			break
		}
		if readErr != nil {
			documentFileError(w, readErr)
			return
		}
	}
	sort.Slice(items, func(i, j int) bool {
		if items[i].Directory != items[j].Directory {
			return items[i].Directory
		}
		return items[i].Name < items[j].Name
	})
	writeConditionalJSON(w, r, map[string]any{"path": relative, "items": items})
}

func (a *App) readDocument(w http.ResponseWriter, r *http.Request) {
	relative, ok := documentPath(r.URL.Query().Get("path"))
	if !ok || !strings.EqualFold(path.Ext(relative), ".md") {
		fail(w, 400, "请选择 Markdown 文档")
		return
	}
	root, err := openDocumentsRoot()
	if err != nil {
		documentRootUnavailable(w, err)
		return
	}
	defer root.Close()
	file, err := root.Open(relative)
	if err != nil {
		documentFileError(w, err)
		return
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil {
		documentFileError(w, err)
		return
	}
	if !info.Mode().IsRegular() {
		fail(w, 400, "只能读取普通 Markdown 文件")
		return
	}
	if info.Size() > maxDocumentBytes {
		fail(w, 413, "文档超过 2 MiB，请拆分为多个 Markdown 文件")
		return
	}
	content, err := io.ReadAll(io.LimitReader(file, maxDocumentBytes+1))
	if err != nil {
		documentFileError(w, err)
		return
	}
	if len(content) > maxDocumentBytes {
		fail(w, 413, "文档超过 2 MiB，请拆分后阅读")
		return
	}
	if !utf8.Valid(content) {
		fail(w, 422, "文档不是有效的 UTF-8 编码，请转换后重试")
		return
	}
	writeConditionalJSON(w, r, map[string]any{"path": relative, "name": path.Base(relative), "modified": info.ModTime(), "size": len(content), "content": strings.TrimPrefix(string(content), "\uFEFF")})
}

// documentAsset 只提供本地常见图片，SVG、HTML 和其他文件不能通过文档接口执行或下载。
func (a *App) documentAsset(w http.ResponseWriter, r *http.Request) {
	relative, ok := documentPath(r.URL.Query().Get("path"))
	allowed := map[string]string{".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".avif": "image/avif", ".bmp": "image/bmp", ".ico": "image/x-icon"}
	kind := allowed[strings.ToLower(path.Ext(relative))]
	if !ok || kind == "" {
		fail(w, 400, "文档中心仅支持常见图片附件")
		return
	}
	root, err := openDocumentsRoot()
	if err != nil {
		documentRootUnavailable(w, err)
		return
	}
	defer root.Close()
	file, err := root.Open(relative)
	if err != nil {
		documentFileError(w, err)
		return
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil {
		documentFileError(w, err)
		return
	}
	if !info.Mode().IsRegular() || info.Size() > 20<<20 {
		fail(w, 413, "仅支持不超过 20 MiB 的普通图片文件")
		return
	}
	w.Header().Set("Content-Type", kind)
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Cache-Control", "private, no-cache")
	w.Header().Set("Vary", "Cookie")
	http.ServeContent(w, r, info.Name(), info.ModTime(), file)
}
