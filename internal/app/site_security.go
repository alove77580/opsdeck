// 作者：Lethe；创建日期：2026-12-14。
package app

import (
	"errors"
	"net/http"
	"path"
	"strings"
)

// exactForbiddenSitePaths 这些目录本身绝对禁止作为站点发布目标，但其下合规子目录可在授权后使用。
var exactForbiddenSitePaths = map[string]bool{
	"/":            true,
	"/var":         true,
	"/var/www":     true,
	"/www":         true,
	"/www/wwwroot": true,
	"/opt":         true,
	"/home":        true,
	"/srv":         true,
	"/mnt":         true,
	"/media":       true,
}

// tooBroadAllowedRoots 这些顶层目录过于宽泛，不能直接作为允许发布的站点白名单根目录。
var tooBroadAllowedRoots = map[string]bool{
	"/":      true,
	"/var":   true,
	"/www":   true,
	"/opt":   true,
	"/home":  true,
	"/mnt":   true,
	"/media": true,
}

// subtreeForbiddenSitePaths 这些目录及其任意子路径均属于系统禁区，一律禁止发布或信任。
var subtreeForbiddenSitePaths = []string{
	"/etc", "/usr", "/root", "/tmp", "/var/tmp", "/bin", "/sbin",
	"/proc", "/sys", "/dev", "/boot", "/lib", "/lib64", "/run",
}

func cleanPosixAbsPath(raw string) (string, error) {
	value := strings.TrimSpace(raw)
	if value == "" || !strings.HasPrefix(value, "/") || strings.ContainsAny(value, "\r\n\x00\\") {
		return "", errors.New("路径必须是合法的 Linux 绝对路径")
	}
	return path.Clean(value), nil
}

func isForbiddenSitePath(p string) bool {
	cleaned := path.Clean(strings.TrimSpace(p))
	if cleaned == "" || exactForbiddenSitePaths[cleaned] {
		return true
	}
	for _, prefix := range subtreeForbiddenSitePaths {
		if cleaned == prefix || strings.HasPrefix(cleaned, prefix+"/") {
			return true
		}
	}
	return false
}

func isForbiddenAllowedSiteRoot(p string) bool {
	cleaned := path.Clean(strings.TrimSpace(p))
	if cleaned == "" || tooBroadAllowedRoots[cleaned] {
		return true
	}
	for _, prefix := range subtreeForbiddenSitePaths {
		if cleaned == prefix || strings.HasPrefix(cleaned, prefix+"/") {
			return true
		}
	}
	return false
}

func normalizeAllowedSiteRoots(roots []string) ([]string, error) {
	out := []string{}
	seen := map[string]bool{}
	for _, raw := range roots {
		if strings.TrimSpace(raw) == "" {
			continue
		}
		cleaned, err := cleanPosixAbsPath(raw)
		if err != nil {
			return nil, errors.New("允许发布的站点根目录必须是绝对路径")
		}
		if isForbiddenAllowedSiteRoot(cleaned) {
			return nil, errors.New("不允许将系统禁区或过宽的顶层目录加入站点白名单：" + cleaned)
		}
		if !seen[cleaned] {
			seen[cleaned] = true
			out = append(out, cleaned)
		}
	}
	return out, nil
}

func normalizeManualSites(items []ManualSiteBinding) ([]ManualSiteBinding, error) {
	out := []ManualSiteBinding{}
	usedIDs := map[string]bool{}
	for _, item := range items {
		if strings.TrimSpace(item.Path) == "" && strings.TrimSpace(item.Name) == "" && strings.TrimSpace(item.ID) == "" {
			continue
		}
		cleaned, err := cleanPosixAbsPath(item.Path)
		if err != nil {
			return nil, errors.New("手动绑定站点路径必须是绝对路径")
		}
		if isForbiddenSitePath(cleaned) {
			return nil, errors.New("手动绑定站点路径位于系统禁区，禁止配置：" + cleaned)
		}
		name := strings.TrimSpace(item.Name)
		if name == "" {
			name = path.Base(cleaned)
		}
		if strings.ContainsAny(name, "\r\n\x00") || len(name) > 120 {
			return nil, errors.New("手动绑定站点名称无效或过长")
		}
		id := strings.TrimSpace(item.ID)
		if id == "" {
			id = "manual-" + sanitizeSiteID(name)
		}
		if strings.ContainsAny(id, "\r\n\x00") || len(id) > 120 {
			return nil, errors.New("手动绑定站点编号无效")
		}
		baseID := id
		for suffix := 2; usedIDs[id]; suffix++ {
			id = baseID + "-" + string(rune('0'+suffix%10))
			if suffix >= 10 {
				id = baseID + "-" + newID()[:6]
			}
		}
		usedIDs[id] = true
		domains := []string{}
		seenDomain := map[string]bool{}
		for _, d := range item.Domains {
			d = strings.TrimSpace(d)
			if d == "" || strings.ContainsAny(d, " \t\r\n\x00") {
				continue
			}
			if !seenDomain[d] {
				seenDomain[d] = true
				domains = append(domains, d)
			}
		}
		out = append(out, ManualSiteBinding{
			ID:      id,
			Name:    name,
			Domains: domains,
			Path:    cleaned,
		})
	}
	return out, nil
}

func sanitizeSiteID(value string) string {
	var b strings.Builder
	for _, r := range value {
		if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') || r == '.' || r == '_' || r == '-' {
			b.WriteRune(r)
		} else {
			b.WriteByte('-')
		}
	}
	result := strings.Trim(b.String(), "-")
	if result == "" {
		return "site"
	}
	return result
}

// parseExtraBackupDirs 从环境变量 AUTOSHIP_EXTRA_BACKUP_DIRS 解析额外备份目录（逗号或分号分隔）。
func parseExtraBackupDirs(raw string) []string {
	out := []string{}
	seen := map[string]bool{}
	fields := strings.FieldsFunc(raw, func(r rune) bool { return r == ',' || r == ';' })
	for _, item := range fields {
		cleaned, err := cleanPosixAbsPath(item)
		if err != nil {
			continue
		}
		if !seen[cleaned] {
			seen[cleaned] = true
			out = append(out, cleaned)
		}
	}
	return out
}

// trustSiteRootHTTP 管理员信任站点根目录：校验不在系统禁区后追加到服务器的 AllowedSiteRoots。
func (a *App) trustSiteRootHTTP(w http.ResponseWriter, r *http.Request) {
	if _, ok := a.require(w, r, ""); !ok {
		return
	}
	serverID := r.PathValue("id")
	var in struct {
		Root     string `json:"root"`     // 直接指定的站点根目录白名单
		SitePath string `json:"sitePath"` // 或传入未信任站点的真实路径，自动推导安全父目录
	}
	if !decode(w, r, &in) {
		return
	}
	candidate := strings.TrimSpace(in.Root)
	if candidate == "" && strings.TrimSpace(in.SitePath) != "" {
		siteClean, err := cleanPosixAbsPath(in.SitePath)
		if err != nil {
			fail(w, 400, "站点路径必须是绝对路径")
			return
		}
		if isForbiddenSitePath(siteClean) {
			fail(w, 400, "该站点位于系统禁区，禁止信任")
			return
		}
		candidate = path.Dir(siteClean)
	}
	cleaned, err := cleanPosixAbsPath(candidate)
	if err != nil {
		fail(w, 400, "请提供合法的站点根目录绝对路径")
		return
	}
	if isForbiddenAllowedSiteRoot(cleaned) {
		fail(w, 400, "无法信任系统禁区或过宽的顶层目录（"+cleaned+"），请将站点放在独立子目录中")
		return
	}

	a.store.mu.Lock()
	defer a.store.mu.Unlock()
	if a.backupBusy[serverID] {
		fail(w, 409, "备份维护进行中，暂不能修改服务器白名单")
		return
	}
	index := -1
	for i, x := range a.store.state.Servers {
		if x.ID == serverID {
			index = i
			break
		}
	}
	if index < 0 {
		fail(w, 404, "服务器不存在")
		return
	}
	previous := a.store.state.Servers[index]
	updated := previous
	roots := append([]string(nil), updated.AllowedSiteRoots...)
	exists := false
	for _, existing := range roots {
		if path.Clean(existing) == cleaned {
			exists = true
			break
		}
	}
	if !exists {
		roots = append(roots, cleaned)
		updated.AllowedSiteRoots = roots
		a.store.state.Servers[index] = updated
		if err := a.store.saveLocked(); err != nil {
			a.store.state.Servers[index] = previous
			fail(w, 500, "站点白名单保存失败")
			return
		}
	}
	writeJSON(w, 200, map[string]any{
		"server":      publicServer(updated),
		"trustedRoot": cleaned,
	})
}
