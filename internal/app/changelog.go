// 作者：Lethe；创建日期：2026-10-28。
package app

import (
	_ "embed"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"path/filepath"
)

//go:embed changelog/catalog.json
var changelogCatalogue []byte

type ChangelogEntry struct {
	ID            string   `json:"id"`                      // 稳定更新条目标识，用于跨部署范围核对是否全部生效
	Date          string   `json:"date"`                    // 更新内容记录日期，不冒充实际上线时间
	Category      string   `json:"category"`                // 新增、优化或修复
	Title         string   `json:"title"`                   // 面向用户的变更标题
	Description   string   `json:"description"`             // 具体行为说明
	Scopes        []string `json:"scopes"`                  // 生效所需的前端、后端或部署工具范围
	Commit        string   `json:"commit,omitempty"`        // 可选 Git 提交来源
	PendingScopes []string `json:"pendingScopes,omitempty"` // 此次成功部署后仍未更新的范围
}

type ChangelogRelease struct {
	ID         string           `json:"id"`         // 以内容和部署范围生成的稳定发布标识
	Version    string           `json:"version"`    // 构建时的软件版本和提交编号
	Commit     string           `json:"commit"`     // 构建时 Git 提交
	BuiltAt    string           `json:"builtAt"`    // 构建时间
	DeployedAt string           `json:"deployedAt"` // 真实健康检查通过后的部署时间
	Mode       string           `json:"mode"`       // 实际部署范围 all、backend 或 frontend
	Entries    []ChangelogEntry `json:"entries"`    // 此次选中范围发生变化的更新条目
}

func (a *App) RegisterChangelog(m *http.ServeMux) {
	a.route(m, "GET /api/changelog", "", a.changelogHTTP)
}

func (a *App) changelogHTTP(w http.ResponseWriter, r *http.Request) {
	if _, ok := a.require(w, r, ""); !ok {
		return
	}
	var catalogue struct {
		Entries []ChangelogEntry `json:"entries"`
	}
	_ = json.Unmarshal(changelogCatalogue, &catalogue)
	out := struct {
		Published    bool               `json:"published"`              // 是否存在成功部署记录
		Entries      []ChangelogEntry   `json:"entries"`                // 本地未部署时的构建内容参考
		Releases     []ChangelogRelease `json:"releases"`               // 已确认部署的历史时间轴
		HistoryError string             `json:"historyError,omitempty"` // 历史文件损坏时明确说明，不能伪装为已上线
	}{Entries: catalogue.Entries, Releases: []ChangelogRelease{}}
	filename := filepath.Join(a.store.dir, "release-history.json")
	info, err := os.Lstat(filename)
	if err == nil {
		if !info.Mode().IsRegular() || info.Size() > 16<<20 {
			out.HistoryError = "部署日志文件异常，请管理员核对持久存储；下方仅展示本地构建内容。"
		} else if f, openErr := os.Open(filename); openErr == nil {
			defer f.Close()
			var history struct {
				Releases []ChangelogRelease `json:"releases"`
			}
			if json.NewDecoder(io.LimitReader(f, 16<<20)).Decode(&history) == nil {
				out.Releases = history.Releases
				out.Published = len(history.Releases) > 0
			} else {
				out.HistoryError = "部署日志无法解析，下方仅展示本地构建内容。"
			}
		} else {
			out.HistoryError = "部署日志暂不可读，下方仅展示本地构建内容。"
		}
	} else if !os.IsNotExist(err) {
		out.HistoryError = "部署日志暂不可读，下方仅展示本地构建内容。"
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, 200, out)
}
