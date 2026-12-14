// 作者：Lethe；创建日期：2026-10-15。
package app

import (
	"archive/zip"
	"bufio"
	"errors"
	"io"
	"net/http"
	"path"
	"regexp"
	"sort"
	"strings"
)

func safeDirectory(value string) bool {
	if !strings.HasPrefix(value, "/") || value == "/" || path.Clean(value) != value || strings.ContainsAny(value, "\\\x00\r\n:,$") {
		return false
	}
	for _, root := range []string{"/proc", "/sys", "/dev", "/etc", "/bin", "/sbin", "/usr", "/boot", "/run", "/var/run"} {
		if value == root || strings.HasPrefix(value, root+"/") {
			return false
		}
	}
	return true
}
func validateDirectoryMounts(mounts []DirectoryMount) error {
	if len(mounts) > 20 {
		return errors.New("每个服务最多配置 20 个目录映射")
	}
	for i, m := range mounts {
		if !safeDirectory(m.Source) || !safeDirectory(m.Target) {
			return errors.New("映射必须使用安全的绝对目录，禁止系统目录、软链接别名及特殊字符")
		}
		if m.ReadOnly && m.Initialize {
			return errors.New("只读映射不能启用首次初始化")
		}
		for _, other := range mounts[:i] {
			if directoryOverlap(m.Target, other.Target) {
				return errors.New("容器目录映射重复或存在父子覆盖关系")
			}
			if directoryOverlap(m.Source, other.Source) {
				return errors.New("宿主目录映射重复或存在父子覆盖关系")
			}
		}
	}
	return nil
}
func directoryOverlap(a, b string) bool {
	return a == b || strings.HasPrefix(a, b+"/") || strings.HasPrefix(b, a+"/")
}

func (a *App) getDirectoryMounts(w http.ResponseWriter, r *http.Request) {
	if _, ok := a.require(w, r, ""); !ok {
		return
	}
	id, name := r.PathValue("id"), r.URL.Query().Get("container")
	if _, err := a.store.server(id); err != nil {
		fail(w, 404, err.Error())
		return
	}
	a.store.mu.Lock()
	defer a.store.mu.Unlock()
	mounts := append([]DirectoryMount{}, a.store.state.ServiceMounts[id][name]...)
	writeJSON(w, 200, mounts)
}
func (a *App) saveDirectoryMounts(w http.ResponseWriter, r *http.Request) {
	if _, ok := a.require(w, r, ""); !ok {
		return
	}
	var in struct {
		Container string           `json:"container"`
		Mounts    []DirectoryMount `json:"mounts"`
	}
	if !decode(w, r, &in) {
		return
	}
	in.Container = strings.TrimSpace(in.Container)
	if !regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$`).MatchString(in.Container) {
		fail(w, 400, "容器名称无效")
		return
	}
	for i := range in.Mounts {
		in.Mounts[i].Source = strings.TrimSpace(in.Mounts[i].Source)
		in.Mounts[i].Target = strings.TrimSpace(in.Mounts[i].Target)
	}
	if err := validateDirectoryMounts(in.Mounts); err != nil {
		fail(w, 400, err.Error())
		return
	}
	id := r.PathValue("id")
	a.store.mu.Lock()
	defer a.store.mu.Unlock()
	found := false
	for _, s := range a.store.state.Servers {
		if s.ID == id {
			found = true
			break
		}
	}
	if !found {
		fail(w, 404, "服务器不存在")
		return
	}
	if a.store.state.ServiceMounts == nil {
		a.store.state.ServiceMounts = map[string]map[string][]DirectoryMount{}
	}
	if a.store.state.ServiceMounts[id] == nil {
		a.store.state.ServiceMounts[id] = map[string][]DirectoryMount{}
	}
	old, existed := a.store.state.ServiceMounts[id][in.Container]
	a.store.state.ServiceMounts[id][in.Container] = append([]DirectoryMount{}, in.Mounts...)
	if err := a.store.saveLocked(); err != nil {
		if existed {
			a.store.state.ServiceMounts[id][in.Container] = old
		} else {
			delete(a.store.state.ServiceMounts[id], in.Container)
		}
		fail(w, 500, "目录映射保存失败")
		return
	}
	writeJSON(w, 200, a.store.state.ServiceMounts[id][in.Container])
}

// jarUploadDirs 只提取配置中的绝对上传目录作为提示，不执行 JAR，也不输出其他配置或凭据。
func jarUploadDirs(filename string) []string {
	z, err := zip.OpenReader(filename)
	if err != nil {
		return nil
	}
	defer z.Close()
	dirs := map[string]bool{}
	pattern := regexp.MustCompile(`^\s*(?:upload|(?:[A-Za-z0-9_-]+\.)*path\.upload)\s*[:=]\s*["']?(/[^\s"'#]+)`)
	for _, f := range z.File {
		name := strings.TrimPrefix(f.Name, "BOOT-INF/classes/")
		if strings.Contains(name, "/") || !(strings.HasPrefix(name, "application") || strings.HasPrefix(name, "bootstrap")) || !(strings.HasSuffix(name, ".yml") || strings.HasSuffix(name, ".yaml") || strings.HasSuffix(name, ".properties")) || f.UncompressedSize64 > 2<<20 {
			continue
		}
		r, err := f.Open()
		if err != nil {
			continue
		}
		scanner := bufio.NewScanner(io.LimitReader(r, 2<<20))
		scanner.Buffer(make([]byte, 4096), 64<<10)
		for scanner.Scan() {
			match := pattern.FindStringSubmatch(scanner.Text())
			if len(match) > 1 && safeDirectory(match[1]) {
				dirs[match[1]] = true
			}
		}
		r.Close()
	}
	result := []string{}
	for d := range dirs {
		result = append(result, d)
	}
	sort.Strings(result)
	return result
}
