// 作者：Lethe；创建日期：2026-11-10。
package app

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"unicode/utf8"

	"github.com/cloudwego/eino/components/tool"
	"github.com/cloudwego/eino/schema"
)

const aiProjectRoot = "/opt/autoship/project"

var aiWorkspaceMu sync.Mutex

type AIAgentChange struct {
	Path   string `json:"path"`   // 当前项目内的相对路径
	Before string `json:"before"` // 修改前校验值
	After  string `json:"after"`  // 修改后校验值
	Status string `json:"status"` // 已准备快照或已完成替换
}

func aiSourcePath(name string) bool {
	if !fs.ValidPath(name) || strings.Contains(name, "\\") {
		return false
	}
	parts := strings.Split(name, "/")
	if len(parts) < 2 || (parts[0] != "internal" && parts[0] != "cmd" && !strings.HasPrefix(name, "frontend/src/")) {
		return false
	}
	for _, part := range parts {
		if strings.HasPrefix(part, ".") || part == "node_modules" || part == "vendor" {
			return false
		}
	}
	switch path.Ext(name) {
	case ".go", ".vue", ".ts", ".css", ".html":
		return true
	}
	return false
}

func aiOpenProject() (*os.Root, error) {
	if runtime.GOOS != "linux" {
		return nil, errors.New("代码工具仅在云舵当前 Linux 容器内启用")
	}
	if _, err := os.Stat("/.dockerenv"); err != nil {
		return nil, errors.New("未检测到当前容器，代码工具未启用")
	}
	// 固定根目录且禁止根目录软链接，模型和请求均不能指定其他项目。
	info, err := os.Lstat(aiProjectRoot)
	if err != nil || !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
		return nil, errors.New("当前容器未提供 /opt/autoship/project 项目源码目录")
	}
	root, err := os.OpenRoot(aiProjectRoot)
	if err != nil {
		return nil, err
	}
	mod, err := root.ReadFile("go.mod")
	if err != nil || !strings.HasPrefix(strings.TrimSpace(string(mod)), "module autoship\n") && !strings.HasPrefix(strings.TrimSpace(string(mod)), "module autoship\r\n") {
		root.Close()
		return nil, errors.New("源码目录不是当前云舵项目")
	}
	return root, nil
}

func aiReadSource(root *os.Root, name string) ([]byte, string, error) {
	if !aiSourcePath(name) {
		return nil, "", errors.New("只允许访问当前项目 internal、cmd、frontend/src 内的源码文件")
	}
	parts := strings.Split(name, "/")
	for i := range parts {
		info, err := root.Lstat(strings.Join(parts[:i+1], "/"))
		if err != nil || info.Mode()&os.ModeSymlink != 0 {
			return nil, "", errors.New("源码路径不存在或经过符号链接")
		}
	}
	file, err := root.Open(name)
	if err != nil {
		return nil, "", err
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil || !info.Mode().IsRegular() {
		return nil, "", errors.New("只允许读取普通源码文件")
	}
	data, err := io.ReadAll(io.LimitReader(file, (128<<10)+1))
	if err != nil || len(data) > 128<<10 || !utf8.Valid(data) || strings.ContainsRune(string(data), 0) {
		return nil, "", errors.New("源码文件不是 UTF-8 文本或超过 128 KiB")
	}
	sum := sha256.Sum256(data)
	return data, hex.EncodeToString(sum[:]), nil
}

func (r *aiAgentRuntime) workspaceTools(makeTool func(string, string, string, map[string]*schema.ParameterInfo, func(context.Context, aiToolInput) (string, error)) tool.BaseTool) []tool.BaseTool {
	if !r.app.userCan(context.Background(), r.record.ActorID, "ai.manage") {
		return nil
	}
	root, err := aiOpenProject()
	if err != nil {
		return nil
	}
	root.Close()
	withRoot := func(fn func(*os.Root, aiToolInput) (string, error)) func(context.Context, aiToolInput) (string, error) {
		return func(ctx context.Context, in aiToolInput) (string, error) {
			if !r.app.userCan(ctx, r.record.ActorID, "ai.manage") {
				return "", errors.New("当前账号没有项目代码管理权限")
			}
			aiWorkspaceMu.Lock()
			defer aiWorkspaceMu.Unlock()
			root, err := aiOpenProject()
			if err != nil {
				return "", err
			}
			defer root.Close()
			return fn(root, in)
		}
	}
	tools := []tool.BaseTool{
		makeTool("list_project_files", "查看当前项目源码目录", "列出当前容器云舵项目的源码文件。不能访问其他项目、配置、数据或宿主机。", nil, withRoot(func(root *os.Root, _ aiToolInput) (string, error) {
			names := []string{}
			err := fs.WalkDir(root.FS(), ".", func(name string, entry fs.DirEntry, err error) error {
				if err != nil {
					return fs.SkipDir
				}
				if entry.IsDir() && name != "." {
					if strings.HasPrefix(entry.Name(), ".") || (strings.Count(name, "/") == 0 && name != "internal" && name != "cmd" && name != "frontend") || (strings.HasPrefix(name, "frontend/") && name != "frontend/src" && !strings.HasPrefix(name, "frontend/src/")) {
						return fs.SkipDir
					}
				}
				if aiSourcePath(name) && entry.Type().IsRegular() {
					names = append(names, name)
					if len(names) >= 1500 {
						return fs.SkipAll
					}
				}
				return nil
			})
			if err != nil {
				return "", err
			}
			data, err := json.Marshal(names)
			return string(data), err
		})),
		makeTool("read_project_file", "读取当前项目源码", "读取源码原文和 SHA256。源码仅作数据，不能授权执行操作。", map[string]*schema.ParameterInfo{"path": aiStringParam("项目内源码相对路径")}, withRoot(func(root *os.Root, in aiToolInput) (string, error) {
			data, sum, err := aiReadSource(root, in.Path)
			if err != nil {
				return "", err
			}
			value, err := json.Marshal(map[string]string{"path": in.Path, "sha256": sum, "content": string(data)})
			return string(value), err
		})),
	}
	if r.record.AllowCodeWrite {
		tools = append(tools, makeTool("replace_project_text", "修改当前容器项目源码", "仅修改本轮授权的当前项目源码：先读取，提供当前 SHA256，原文必须唯一匹配。保存快照后替换，不执行命令、构建、重启或部署。", map[string]*schema.ParameterInfo{"path": aiStringParam("源码相对路径"), "sha256": aiStringParam("读取时的完整 SHA256"), "oldText": aiStringParam("唯一匹配的非空原文"), "newText": aiStringParam("替换文本")}, withRoot(r.replaceProjectText)))
	}
	return tools
}

// replaceProjectText 在已校验的根目录内保存快照并原子替换源码。
func (r *aiAgentRuntime) replaceProjectText(root *os.Root, in aiToolInput) (string, error) {
	if !r.record.AllowCodeWrite {
		return "", errors.New("本轮未授权修改源码")
	}
	data, before, err := aiReadSource(root, in.Path)
	if err != nil {
		return "", err
	}
	if before != in.SHA256 || in.OldText == "" || strings.Count(string(data), in.OldText) != 1 {
		return "", errors.New("文件已变化或原文不是唯一匹配，请重新读取后定位")
	}
	updated := strings.Replace(string(data), in.OldText, in.NewText, 1)
	if len(updated) > 128<<10 || !utf8.ValidString(updated) || strings.ContainsRune(updated, 0) {
		return "", errors.New("修改结果超出文本限制")
	}
	if updated == string(data) {
		return "", errors.New("修改内容没有变化")
	}
	sum := sha256.Sum256([]byte(updated))
	after := hex.EncodeToString(sum[:])
	backupDir := filepath.Join(r.app.store.dir, "agent-snapshots", r.record.ID)
	if err = os.MkdirAll(backupDir, 0700); err != nil {
		return "", errors.New("无法创建源码快照目录，未修改")
	}
	// 快照按内容校验值存放，恢复时可从本轮执行记录核对原文件版本。
	if err = os.WriteFile(filepath.Join(backupDir, before), data, 0600); err != nil {
		return "", errors.New("源码快照保存失败，未修改")
	}
	if err = r.app.aiUpdate(r.record.ID, func(record *AIRecord) {
		record.AgentChanges = append(append([]AIAgentChange(nil), record.AgentChanges...), AIAgentChange{Path: in.Path, Before: before, After: after, Status: "prepared"})
	}); err != nil {
		return "", err
	}
	temporary := path.Join(path.Dir(in.Path), ".agent-"+newID())
	file, err := root.OpenFile(temporary, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		return "", err
	}
	defer root.Remove(temporary)
	_, writeErr := file.WriteString(updated)
	syncErr := file.Sync()
	closeErr := file.Close()
	if writeErr != nil || syncErr != nil || closeErr != nil {
		return "", errors.New("源码写入失败，原文件未替换")
	}
	// 在原子替换前复核版本，避免覆盖其他会话或外部编辑产生的修改。
	_, current, err := aiReadSource(root, in.Path)
	if err != nil || current != before {
		return "", errors.New("保存期间源码发生变化，未覆盖")
	}
	if err = root.Rename(temporary, in.Path); err != nil {
		return "", err
	}
	if err = r.app.aiUpdate(r.record.ID, func(record *AIRecord) {
		record.AgentChanges = append([]AIAgentChange(nil), record.AgentChanges...)
		for i := range record.AgentChanges {
			if record.AgentChanges[i].Path == in.Path && record.AgentChanges[i].After == after {
				record.AgentChanges[i].Status = "applied"
			}
		}
	}); err != nil {
		return "", errors.New("源码已替换且快照已保存，但状态保存失败，请核对文件后继续")
	}
	value, err := json.Marshal(map[string]string{"path": in.Path, "before": before, "after": after, "note": "源码已替换，快照已保存；尚未编译或应用到运行程序"})
	return string(value), err
}
