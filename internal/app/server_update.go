// 作者：Lethe；创建日期：2026-12-20。
package app

import (
	"archive/tar"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"
)

// ServerBuildVersion 由私有版流水线注入，旧挂载部署仍可读取同级版本文件。
var ServerBuildVersion string

type serverUpdateAsset struct {
	Arch   string `json:"arch"`   // Linux 架构
	Name   string `json:"name"`   // 不含路径的附件名称
	Size   int64  `json:"size"`   // 压缩包字节数
	SHA256 string `json:"sha256"` // 压缩包完整摘要
}
type serverUpdateRelease struct {
	SchemaVersion int                 `json:"schemaVersion"` // 清单协议版本
	Version       string              `json:"version"`       // 语义化版本
	Channel       string              `json:"channel"`       // 稳定或抢先通道
	Edition       string              `json:"edition"`       // 仅接受开源私有版
	ReleaseNotes  string              `json:"releaseNotes"`  // 更新说明
	Assets        []serverUpdateAsset `json:"assets"`        // 双架构附件
}
type serverUpdateStatus struct {
	Source string `json:"source,omitempty"` // 当前下载线路域名

	CurrentVersion string               `json:"currentVersion"`   // 当前后端版本
	Arch           string               `json:"arch"`             // 当前架构
	Supported      bool                 `json:"supported"`        // 是否可切换程序
	Reason         string               `json:"reason"`           // 不支持原因
	State          string               `json:"state"`            // 更新阶段
	Latest         *serverUpdateRelease `json:"latest,omitempty"` // 已验签的新版本
	Downloaded     int64                `json:"downloaded"`       // 已下载字节
	Total          int64                `json:"total"`            // 总字节数
	Error          string               `json:"error,omitempty"`  // 最近失败提示
	LastChecked    time.Time            `json:"lastChecked"`      // 最近检查时间
}
type serverUpdateState struct {
	mu       sync.Mutex
	status   serverUpdateStatus
	envelope json.RawMessage
	urls     []string
	shutdown chan struct{}
}
type serverUpdatePending struct {
	Version  string          `json:"version"`  // 待应用版本
	Envelope json.RawMessage `json:"envelope"` // 重启后重新验证的签名清单
}

var serverVersionPattern = regexp.MustCompile(`^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$`)

func compareServerVersion(a, b string) (int, error) {
	x, y := serverVersionPattern.FindStringSubmatch(a), serverVersionPattern.FindStringSubmatch(b)
	if x == nil || y == nil {
		return 0, errors.New("版本格式无效")
	}
	for _, parts := range [][]string{x, y} {
		for _, item := range strings.Split(parts[4], ".") {
			if len(item) > 1 && item[0] == '0' {
				if _, err := strconv.ParseUint(item, 10, 64); err == nil {
					return 0, errors.New("预发布版本格式无效")
				}
			}
		}
	}
	for i := 1; i <= 3; i++ {
		n, e := strconv.ParseUint(x[i], 10, 64)
		m, f := strconv.ParseUint(y[i], 10, 64)
		if e != nil || f != nil {
			return 0, errors.New("版本号过大")
		}
		if n > m {
			return 1, nil
		}
		if n < m {
			return -1, nil
		}
	}
	if x[4] == y[4] {
		return 0, nil
	}
	if x[4] == "" {
		return 1, nil
	}
	if y[4] == "" {
		return -1, nil
	}
	xp, yp := strings.Split(x[4], "."), strings.Split(y[4], ".")
	for i := 0; i < len(xp) && i < len(yp); i++ {
		if xp[i] == yp[i] {
			continue
		}
		n, e := strconv.ParseUint(xp[i], 10, 64)
		m, f := strconv.ParseUint(yp[i], 10, 64)
		if e == nil && f == nil {
			if n > m {
				return 1, nil
			}
			return -1, nil
		}
		if e == nil {
			return -1, nil
		}
		if f == nil {
			return 1, nil
		}
		if xp[i] > yp[i] {
			return 1, nil
		}
		return -1, nil
	}
	if len(xp) > len(yp) {
		return 1, nil
	}
	return -1, nil
}

func verifyServerRelease(raw []byte, key, current, arch, channel string) (serverUpdateRelease, serverUpdateAsset, error) {
	var release serverUpdateRelease
	var selected serverUpdateAsset
	if len(raw) > 128<<10 {
		return release, selected, errors.New("更新清单过大")
	}
	if err := verifyDistributionEnvelope(raw, key, &release); err != nil {
		return release, selected, err
	}
	if release.SchemaVersion != 1 || release.Edition != "oss" || release.Channel != channel || (channel != "stable" && channel != "beta") || len(release.ReleaseNotes) > 12000 || len(release.Assets) != 2 {
		return release, selected, errors.New("更新清单版本、版本类型或通道无效")
	}
	cmp, err := compareServerVersion(release.Version, current)
	if err != nil {
		return release, selected, err
	}
	if cmp <= 0 {
		return release, selected, errors.New("发布版本未高于当前版本")
	}
	if channel == "stable" && strings.Contains(release.Version, "-") {
		return release, selected, errors.New("稳定通道不接受预发布版本")
	}
	seen := map[string]bool{}
	for _, asset := range release.Assets {
		if (asset.Arch != "amd64" && asset.Arch != "arm64") || seen[asset.Arch] || asset.Name != "OpsDeck-server-"+release.Version+"-linux-"+asset.Arch+".tar.gz" || asset.Size <= 0 || asset.Size > 512<<20 || !regexp.MustCompile(`^[a-f0-9]{64}$`).MatchString(asset.SHA256) {
			return release, selected, errors.New("更新附件无效")
		}
		seen[asset.Arch] = true
		if asset.Arch == arch {
			selected = asset
		}
	}
	if selected.Name == "" {
		return release, selected, errors.New("没有适用于当前架构的更新包")
	}
	return release, selected, nil
}

func (a *App) serverVersion() string {
	if ServerBuildVersion != "" {
		return ServerBuildVersion
	}
	var value struct {
		Version string `json:"version"`
	}
	if raw, err := os.ReadFile(filepath.Join(filepath.Dir(a.webDir), "release-version.json")); err == nil && len(raw) < 64<<10 && json.Unmarshal(raw, &value) == nil && serverVersionPattern.MatchString(value.Version) {
		return value.Version
	}
	return "0.0.0"
}
func (a *App) updateRoot() string { return filepath.Join(a.store.dir, "updates") }

// 只有新入口脚本设置的当前版本路径和实际二进制一致时才允许修改运行目录。
func (a *App) serverUpdateSupport() (bool, string) {
	if !serverUpdateEnabled {
		return false, "商业版不提供在线自更新"
	}
	if runtime.GOOS != "linux" || (runtime.GOARCH != "amd64" && runtime.GOARCH != "arm64") {
		return false, "仅支持 Linux amd64 / arm64 Docker 私有部署"
	}
	root, _ := filepath.Abs(a.updateRoot())
	configured, _ := filepath.Abs(os.Getenv("AUTOSHIP_UPDATE_ROOT"))
	if os.Getenv("AUTOSHIP_UPDATE_MANAGED") != "1" || root != configured {
		return false, "当前部署未启用可写更新目录与更新启动入口"
	}
	current, err := filepath.EvalSymlinks(filepath.Join(root, "current"))
	if err != nil {
		return false, "运行目录未就绪"
	}
	exe, err := os.Executable()
	if err != nil || filepath.Clean(exe) != filepath.Join(current, "autoship") {
		return false, "当前程序未通过更新入口启动"
	}
	if err := safeUpdateDirectories(root, root); err != nil {
		return false, err.Error()
	}
	f, err := os.CreateTemp(root, ".writable-")
	if err != nil {
		return false, "更新目录不可写"
	}
	name := f.Name()
	_ = f.Close()
	_ = os.Remove(name)
	return true, ""
}

func (a *App) serverUpdates() *serverUpdateState {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.serverUpdate != nil {
		return a.serverUpdate
	}
	s := &serverUpdateState{shutdown: make(chan struct{}), status: serverUpdateStatus{CurrentVersion: a.serverVersion(), Arch: runtime.GOARCH, State: "idle"}}
	s.status.Supported, s.status.Reason = a.serverUpdateSupport()
	if s.status.Supported {
		if raw, err := os.ReadFile(filepath.Join(a.updateRoot(), "rollback-error")); err == nil {
			s.status.State = "error"
			s.status.Error = strings.TrimSpace(string(raw))
		}
		if raw, err := os.ReadFile(filepath.Join(a.updateRoot(), "pending.json")); err == nil && len(raw) < 256<<10 {
			var p serverUpdatePending
			if json.Unmarshal(raw, &p) == nil {
				if release, _, err := verifyServerRelease(p.Envelope, distributionUpdateKey, s.status.CurrentVersion, runtime.GOARCH, serverUpdateChannel()); err == nil && release.Version == p.Version {
					s.envelope = p.Envelope
					s.status.Latest = &release
					s.status.State = "ready"
				}
			}
		}
	}
	a.serverUpdate = s
	return s
}
func serverUpdateChannel() string {
	if os.Getenv("AUTOSHIP_UPDATE_CHANNEL") == "beta" {
		return "beta"
	}
	return "stable"
}

// UpdateShutdown 交由主进程统一停止 HTTP、调度器和数据库，禁止直接强制退出。
func (a *App) UpdateShutdown() <-chan struct{} { return a.serverUpdates().shutdown }

func (a *App) registerServerUpdates(m *http.ServeMux) {
	if !serverUpdateEnabled {
		return
	}
	for _, action := range []string{"status", "check", "download", "apply"} {
		method := "POST"
		if action == "status" {
			method = "GET"
		}
		m.HandleFunc(method+" /api/system/update/"+action, a.serverUpdateHTTP)
	}
}
func (a *App) serverUpdateHTTP(w http.ResponseWriter, r *http.Request) {
	if !serverUpdateEnabled {
		http.NotFound(w, r)
		return
	}
	u, ok := a.require(w, r, "")
	if !ok {
		return
	}
	z, err := a.authzFor(r, u.ID)
	if err != nil {
		fail(w, 500, "管理员权限读取失败")
		return
	}
	if !z.Super {
		fail(w, 403, "仅系统管理员可管理软件更新")
		return
	}
	s := a.serverUpdates()
	s.mu.Lock()
	defer s.mu.Unlock()
	w.Header().Set("Cache-Control", "no-store")
	action := path.Base(r.URL.Path)
	if action != "status" {
		if !s.status.Supported {
			fail(w, 409, s.status.Reason)
			return
		}
		switch action {
		case "check":
			if s.status.State == "checking" || s.status.State == "downloading" || s.status.State == "ready" || s.status.State == "applying" {
				fail(w, 409, "当前更新尚未结束")
				return
			}
			s.status.State = "checking"
			s.status.Error = ""
			s.status.LastChecked = time.Now().UTC()
			go a.checkServerUpdate(s)
		case "download":
			if s.status.Latest == nil || (s.status.State != "available" && s.status.State != "error") {
				fail(w, 409, "请先检查可用更新")
				return
			}
			s.status.State = "downloading"
			s.status.Error = ""
			s.status.Downloaded = 0
			go a.downloadServerUpdate(s)
		case "apply":
			if s.status.State != "ready" || s.status.Latest == nil {
				fail(w, 409, "更新包尚未就绪")
				return
			}
			if err := a.prepareServerApply(s); err != nil {
				s.status.State = "error"
				s.status.Error = err.Error()
				fail(w, 409, err.Error())
				return
			}
			s.status.State = "applying"
			go func() { time.Sleep(time.Second); close(s.shutdown) }()
		default:
			http.NotFound(w, r)
			return
		}
	}
	value := s.status
	if value.State == "idle" && value.Supported {
		if _, err := os.Stat(filepath.Join(a.updateRoot(), "rollback-required")); err == nil {
			value.State = "applying"
		}
	}
	writeJSON(w, 200, value)
}
func (a *App) checkServerUpdate(s *serverUpdateState) {
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Minute)
	defer cancel()
	c := a.effectiveServerDistribution(ctx)
	var latest *serverUpdateRelease
	var envelope []byte
	var urls []string
	err := validateDistributionConfig(c)
	if err == nil {
		for page := 1; page <= 10; page++ {
			var raw []byte
			raw, err = fetchDistributionJSON(ctx, distributionURLs(fmt.Sprintf("https://api.github.com/repos/%s/releases?per_page=100&page=%d", c.Repository, page), c.Mirrors), 8<<20)
			if err != nil {
				break
			}
			var releases []distributionRelease
			if err = json.Unmarshal(raw, &releases); err != nil {
				break
			}
			for _, item := range releases {
				if item.Draft || !strings.HasPrefix(item.Tag, "server-v") || item.Prerelease != (serverUpdateChannel() == "beta") {
					continue
				}
				for _, asset := range item.Assets {
					if asset.Name != "server-release.json" || !validDistributionAsset(c.Repository, asset) {
						continue
					}
					var release serverUpdateRelease
					var selected serverUpdateAsset
					for _, address := range distributionURLs(asset.URL, c.Mirrors) {
						raw, err = fetchDistributionJSON(ctx, []string{address}, 128<<10)
						if err == nil {
							release, selected, err = verifyServerRelease(raw, distributionUpdateKey, s.status.CurrentVersion, runtime.GOARCH, serverUpdateChannel())
						}
						if err == nil {
							break
						}
					}
					if err != nil {
						if release.Version != "" {
							cmp, e := compareServerVersion(release.Version, s.status.CurrentVersion)
							if e == nil && cmp <= 0 {
								err = nil
								continue
							}
						}
						break
					}
					tag := "server-v" + release.Version
					if serverUpdateChannel() == "beta" && !strings.Contains(release.Version, "-") {
						tag += "-beta"
					}
					if item.Tag != tag {
						err = errors.New("发布标签与签名版本不一致")
						break
					}
					found := false
					for _, file := range item.Assets {
						if file.Name == selected.Name && file.Size == selected.Size && validDistributionAsset(c.Repository, file) {
							found = true
							if latest == nil {
								latest = &release
								envelope = append([]byte(nil), raw...)
								urls = distributionURLs(file.URL, c.Mirrors)
							} else if cmp, _ := compareServerVersion(release.Version, latest.Version); cmp > 0 {
								latest = &release
								envelope = append([]byte(nil), raw...)
								urls = distributionURLs(file.URL, c.Mirrors)
							}
						}
					}
					if !found {
						err = errors.New("发布缺少完整更新附件")
					}
				}
				if err != nil {
					break
				}
			}
			if err != nil || len(releases) < 100 {
				break
			}
		}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if err != nil {
		s.status.State = "error"
		s.status.Error = err.Error()
		return
	}
	s.status.Latest = latest
	s.envelope = envelope
	s.urls = urls
	s.status.State = "idle"
	if latest != nil {
		s.status.State = "available"
	}
}

// safeUpdateDirectories 拒绝更新根目录及子目录中的链接，避免写入业务数据或挂载之外。
func safeUpdateDirectories(root, target string) error {
	root, err := filepath.Abs(root)
	if err != nil {
		return err
	}
	target, err = filepath.Abs(target)
	if err != nil {
		return err
	}
	rel, err := filepath.Rel(root, target)
	if err != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
		return errors.New("更新路径超出范围")
	}
	for cur := target; ; cur = filepath.Dir(cur) {
		info, err := os.Lstat(cur)
		if err == nil && (!info.IsDir() || info.Mode()&os.ModeSymlink != 0) {
			return errors.New("更新目录不允许符号链接")
		}
		if err != nil && !os.IsNotExist(err) {
			return err
		}
		if cur == root {
			break
		}
	}
	return os.MkdirAll(target, 0700)
}

func verifyServerArchive(filename string, asset serverUpdateAsset) error {
	f, err := os.Open(filename)
	if err != nil {
		return err
	}
	defer f.Close()
	h := sha256.New()
	n, err := io.Copy(h, io.LimitReader(f, asset.Size+1))
	if err != nil {
		return err
	}
	if n != asset.Size || hex.EncodeToString(h.Sum(nil)) != asset.SHA256 {
		return errors.New("更新包大小或 SHA-256 不匹配")
	}
	return nil
}
func extractServerArchive(filename, dest, version string) error {
	f, err := os.Open(filename)
	if err != nil {
		return err
	}
	defer f.Close()
	gz, err := gzip.NewReader(f)
	if err != nil {
		return err
	}
	defer gz.Close()
	tr := tar.NewReader(gz)
	seen := map[string]bool{}
	var total int64
	count := 0
	for {
		header, err := tr.Next()
		if err == io.EOF {
			break
		}
		if err != nil {
			return err
		}
		name := header.Name
		if strings.ContainsAny(name, "\\\x00") || path.IsAbs(name) || path.Clean(name) != strings.TrimSuffix(name, "/") || strings.Contains(name, ":") || name == ".." || strings.HasPrefix(name, "../") {
			return errors.New("更新包包含不安全路径")
		}
		name = strings.TrimSuffix(name, "/")
		if name != "autoship" && name != "release-version.json" && name != "changelog.json" && name != "web" && !strings.HasPrefix(name, "web/") {
			return errors.New("更新包包含非程序文件")
		}
		if seen[name] || count > 50000 {
			return errors.New("更新包包含重复文件或文件过多")
		}
		seen[name] = true
		count++
		target := filepath.Join(dest, filepath.FromSlash(name))
		if err := safeUpdateDirectories(dest, filepath.Dir(target)); err != nil {
			return err
		}
		switch header.Typeflag {
		case tar.TypeDir:
			if name != "web" && !strings.HasPrefix(name, "web/") {
				return errors.New("程序文件类型无效")
			}
			if err := os.Mkdir(target, 0755); err != nil && !os.IsExist(err) {
				return err
			}
		case tar.TypeReg:
			total += header.Size
			if header.Size < 0 || total > 1<<30 {
				return errors.New("更新包解压大小超限")
			}
			mode := os.FileMode(0644)
			if name == "autoship" {
				mode = 0755
			}
			out, err := os.OpenFile(target, os.O_WRONLY|os.O_CREATE|os.O_EXCL, mode)
			if err != nil {
				return err
			}
			_, copyErr := io.CopyN(out, tr, header.Size)
			syncErr := out.Sync()
			closeErr := out.Close()
			if copyErr != nil {
				return copyErr
			}
			if syncErr != nil {
				return syncErr
			}
			if closeErr != nil {
				return closeErr
			}
		default:
			return errors.New("更新包不允许符号链接、硬链接或特殊文件")
		}
	}
	for _, name := range []string{"autoship", "web/index.html", "release-version.json", "changelog.json"} {
		info, err := os.Lstat(filepath.Join(dest, filepath.FromSlash(name)))
		if err != nil || !info.Mode().IsRegular() {
			return errors.New("更新包缺少必要程序文件")
		}
	}
	var v struct {
		Version string `json:"version"`
		Edition string `json:"edition"`
	}
	raw, err := os.ReadFile(filepath.Join(dest, "release-version.json"))
	if err != nil || len(raw) > 64<<10 || json.Unmarshal(raw, &v) != nil || v.Version != version || v.Edition != "oss" {
		return errors.New("包内版本与签名清单不匹配")
	}
	return nil
}

type serverProgressWriter struct {
	file  *os.File
	state *serverUpdateState
}

func (p serverProgressWriter) Write(b []byte) (int, error) {
	n, err := p.file.Write(b)
	p.state.mu.Lock()
	p.state.status.Downloaded += int64(n)
	p.state.mu.Unlock()
	return n, err
}

func (a *App) downloadServerUpdate(s *serverUpdateState) {
	s.mu.Lock()
	raw := append([]byte(nil), s.envelope...)
	urls := append([]string(nil), s.urls...)
	s.mu.Unlock()
	release, asset, err := verifyServerRelease(raw, distributionUpdateKey, a.serverVersion(), runtime.GOARCH, serverUpdateChannel())
	if err == nil {
		ctx, cancel := context.WithTimeout(context.Background(), 6*time.Second)
		c := a.effectiveServerDistribution(ctx)
		cancel()
		tag := "server-v" + release.Version
		if release.Channel == "beta" && !strings.Contains(release.Version, "-") {
			tag += "-beta"
		}
		urls = distributionURLs("https://github.com/"+c.Repository+"/releases/download/"+tag+"/"+asset.Name, c.Mirrors)
	}
	root := a.updateRoot()
	dir := filepath.Join(root, "staging", release.Version)
	if err == nil {
		err = safeUpdateDirectories(root, filepath.Dir(dir))
	}
	if err == nil {
		if _, statErr := os.Lstat(dir); statErr == nil {
			err = safeUpdateDirectories(root, dir)
			for _, name := range []string{"current", "previous"} {
				active, linkErr := filepath.EvalSymlinks(filepath.Join(root, name))
				if linkErr == nil && (active == dir || strings.HasPrefix(active, dir+string(filepath.Separator))) {
					err = errors.New("不能覆盖正在运行或用于回滚的版本")
				}
			}
			if err == nil {
				err = os.RemoveAll(dir)
			}
		} else if !os.IsNotExist(statErr) {
			err = statErr
		}
	}
	if err == nil {
		err = os.Mkdir(dir, 0700)
	}
	created := err == nil
	if err == nil {
		s.mu.Lock()
		s.status.Total = asset.Size
		s.mu.Unlock()
		err = errors.New("更新下载地址不可用")
		for _, address := range urls {
			parsed, _ := url.Parse(address)
			s.mu.Lock()
			s.status.Source = parsed.Hostname()
			s.mu.Unlock()
			err = func() error {
				ctx, cancel := context.WithTimeout(context.Background(), 20*time.Minute)
				defer cancel()
				req, e := http.NewRequestWithContext(ctx, "GET", address, nil)
				if e != nil {
					return e
				}
				resp, e := distributionHTTPClient.Do(req)
				if e != nil {
					return e
				}
				defer resp.Body.Close()
				if resp.StatusCode != 200 {
					return fmt.Errorf("下载返回 HTTP %d", resp.StatusCode)
				}
				out, e := os.OpenFile(filepath.Join(dir, "package.tar.gz"), os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0600)
				if e != nil {
					return e
				}
				s.mu.Lock()
				s.status.Downloaded = 0
				s.mu.Unlock()
				_, e = io.Copy(serverProgressWriter{out, s}, io.LimitReader(resp.Body, asset.Size+1))
				if e == nil {
					e = out.Sync()
				}
				closeErr := out.Close()
				if e != nil {
					return e
				}
				if closeErr != nil {
					return closeErr
				}
				return verifyServerArchive(filepath.Join(dir, "package.tar.gz"), asset)
			}()
			if err == nil {
				break
			}
		}
		if err == nil {
			err = extractServerArchive(filepath.Join(dir, "package.tar.gz"), filepath.Join(dir, "payload"), release.Version)
		}
		if err == nil {
			err = writeDistributionJSON(filepath.Join(root, "pending.json"), serverUpdatePending{release.Version, raw})
		}
	}
	if err != nil && created {
		_ = os.RemoveAll(dir)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if err != nil {
		s.status.State = "error"
		s.status.Error = err.Error()
	} else {
		s.status.State = "ready"
	}
}

func (a *App) prepareServerApply(s *serverUpdateState) error {
	release, asset, err := verifyServerRelease(s.envelope, distributionUpdateKey, a.serverVersion(), runtime.GOARCH, serverUpdateChannel())
	if err != nil {
		return err
	}
	root := a.updateRoot()
	dir := filepath.Join(root, "staging", release.Version)
	if err = safeUpdateDirectories(root, dir); err != nil {
		return err
	}
	if !regularDownloadPath(root, filepath.Join(dir, "package.tar.gz")) {
		return errors.New("暂存更新包不可读取")
	}
	if err = verifyServerArchive(filepath.Join(dir, "package.tar.gz"), asset); err != nil {
		return err
	}
	// 应用前从已校验包重新解压，避免使用下载后被修改的页面或程序。
	verified := filepath.Join(dir, "verified")
	if err = os.Mkdir(verified, 0700); err != nil {
		return err
	}
	defer os.RemoveAll(verified)
	if err = extractServerArchive(filepath.Join(dir, "package.tar.gz"), verified, release.Version); err != nil {
		return err
	}
	payload := filepath.Join(dir, "payload")
	if err = os.RemoveAll(payload); err != nil {
		return err
	}
	if err = os.Rename(verified, payload); err != nil {
		return err
	}
	marker := filepath.Join(root, "pending-apply.tmp")
	if err = os.WriteFile(marker, []byte(release.Version+"\n"), 0600); err != nil {
		return err
	}
	return os.Rename(marker, filepath.Join(root, "pending-apply"))
}
