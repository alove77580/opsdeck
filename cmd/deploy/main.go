// 作者：Lethe；创建日期：2026-10-13。
package main

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"embed"
	"encoding/hex"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"os"
	"strings"
	"time"

	"autoship/internal/transport"
)

//go:embed bootstrap.py cleanup_images.py plugin_publish.py plugin_catalog.py
var embedded embed.FS

func quote(value string) string { return "'" + strings.ReplaceAll(value, "'", "'\"'\"'") + "'" }
func main() {
	if err := run(); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
func run() error {
	host := flag.String("host", "", "飞牛 SSH 地址")
	port := flag.Int("port", 22, "SSH 端口")
	username := flag.String("user", "", "SSH 用户名")
	fingerprint := flag.String("fingerprint", "", "已确认的 SSH 主机指纹")
	bundle := flag.String("bundle", "", "本地部署压缩包")
	base := flag.String("directory", "/vol1/opsdeck/backend", "工具部署目录")
	httpPort := flag.Int("http-port", 18091, "网页访问端口")
	bind := flag.String("bind", "0.0.0.0", "宿主机绑定地址")
	admin := flag.String("admin", "admin", "首次管理员用户名")
	secure := flag.Bool("secure-cookie", false, "仅通过 HTTPS 使用会话 Cookie")
	baseImage := flag.String("base-image", "docker.m.daocloud.io/library/alpine:3.23", "工具基础镜像，可指定可用镜像源或本地镜像")
	rebuildRuntime := flag.Bool("rebuild-runtime", false, "重新构建运行环境镜像；日常前后端更新默认复用当前镜像")
	probe := flag.Bool("probe", false, "仅探测指纹，不认证或部署")
	pluginCatalog := flag.Bool("plugin-catalog", false, "只读查询选定服务器的插件目录，不上传或部署")
	pluginChannel := flag.String("plugin-channel", "stable", "只读查询的插件通道：stable 或 beta")
	pluginAPI := flag.Int("plugin-api", 2, "插件接口版本：1 或 2，默认新版静态插件")
	mode := flag.String("mode", "all", "部署范围：all 前后端、backend 后端、frontend 前端、desktop 仅桌面安装包、plugins 仅插件")
	cleanup := flag.Bool("cleanup-images", true, "健康检查通过后清理本工具未使用的历史镜像")
	keep := flag.Int("keep-images", 1, "保留的历史镜像数量，不包含当前镜像；0 表示不保留")
	flag.Parse()
	if (*mode != "all" && *mode != "backend" && *mode != "frontend" && *mode != "desktop" && *mode != "plugins") || *keep < 0 || *keep > 100 {
		return fmt.Errorf("部署范围或历史镜像保留数量无效")
	}
	if *host == "" || *port < 1 || *port > 65535 {
		return fmt.Errorf("SSH 地址或端口无效")
	}
	ctx, cancel := context.WithTimeout(context.Background(), time.Hour)
	defer cancel()
	if *probe {
		fp, err := transport.Probe(ctx, *host, *port)
		if err != nil {
			return err
		}
		fmt.Println(fp)
		return nil
	}
	if *httpPort < 1 || *httpPort > 65535 || *username == "" || (*bundle == "" && !*pluginCatalog) {
		return fmt.Errorf("缺少账号、部署包或有效网页端口")
	}
	password := os.Getenv("AUTOSHIP_DEPLOY_SSH_PASSWORD")
	adminPassword := os.Getenv("AUTOSHIP_DEPLOY_ADMIN_PASSWORD")
	client, err := transport.Connect(ctx, transport.Config{Host: *host, Port: *port, Username: *username, Password: password, Fingerprint: *fingerprint})
	if err != nil {
		return fmt.Errorf("SSH 连接失败，请检查账号与指纹")
	}
	defer client.Close()
	if *pluginCatalog {
		if (*pluginChannel != "stable" && *pluginChannel != "beta") || (*pluginAPI != 1 && *pluginAPI != 2) {
			return fmt.Errorf("插件通道无效")
		}
		code, _ := embedded.ReadFile("plugin_catalog.py")
		raw, _ := json.Marshal(map[string]any{"base": *base, "channel": *pluginChannel, "apiVersion": *pluginAPI})
		result, err := transport.Run(ctx, client, "python3 -c "+quote(string(code)), string(raw), nil)
		if err != nil {
			return fmt.Errorf("无法读取目标服务器的插件市场：%w", err)
		}
		fmt.Print(result)
		return nil
	}
	var random [8]byte
	if _, err = rand.Read(random[:]); err != nil {
		return err
	}
	id := time.Now().UTC().Format("20060102T150405") + "-" + hex.EncodeToString(random[:])
	// 远端目录由 Python 参数处理，中文路径和特殊字符不参与 shell 插值。
	prepare := `import sys,json,os,re
p=json.load(sys.stdin)
b=p['base']
if not os.path.isabs(b) or os.path.realpath(b)!=b or b in ['/','/vol1','/vol1/example-share','/vol1/example-work'] or not b.startswith('/vol1/'):
 raise RuntimeError('部署位置必须是飞牛持久存储中的独立目录，不能使用根目录或共享目录本身')
if not re.fullmatch('[0-9]{8}T[0-9]{6}-[a-f0-9]{16}',p['id']): raise RuntimeError('发布编号无效')
os.makedirs(os.path.join(b,'releases'),mode=0o700,exist_ok=True)
if os.path.islink(os.path.join(b,'releases')): raise RuntimeError('发布目录不能是软链接')
d=os.path.join(b,'releases',p['id'])
os.mkdir(d,0o700)
print(d)`
	raw, _ := json.Marshal(map[string]string{"base": *base, "id": id})
	text, err := transport.Run(ctx, client, "python3 -c "+quote(prepare), string(raw), nil)
	if err != nil {
		return fmt.Errorf("无法准备独立部署目录，请检查目录权限和 Python 3")
	}
	dir := strings.TrimSpace(text)
	if dir != strings.TrimRight(*base, "/")+"/releases/"+id {
		return fmt.Errorf("远端部署目录校验失败")
	}
	f, err := os.Open(*bundle)
	if err != nil {
		return err
	}
	h := sha256.New()
	_, err = io.Copy(h, f)
	f.Close()
	if err != nil {
		return err
	}
	fmt.Println("传输选定范围的部署包…")
	if err = transport.Upload(client, *bundle, dir+"/bundle.tar.gz"); err != nil {
		return fmt.Errorf("部署包传输失败")
	}
	params := map[string]any{"base": *base, "directory": dir, "id": id, "port": *httpPort, "bind": *bind, "admin": *admin, "adminPassword": adminPassword, "secureCookie": *secure, "sha256": hex.EncodeToString(h.Sum(nil)), "baseImage": *baseImage}
	params["mode"], params["cleanupImages"], params["keepImages"] = *mode, *cleanup, *keep
	params["rebuildRuntime"] = *rebuildRuntime
	raw, _ = json.Marshal(params)
	code, _ := embedded.ReadFile("bootstrap.py")
	cleanupCode, _ := embedded.ReadFile("cleanup_images.py")
	code = append(append(cleanupCode, '\n'), code...)
	if *mode == "plugins" {
		code, _ = embedded.ReadFile("plugin_publish.py")
	}
	_, err = transport.Run(ctx, client, "python3 -u -c "+quote(string(code)), string(raw), os.Stdout)
	if err != nil {
		return fmt.Errorf("部署未完成，请检查上方结果；不会执行全项目重启")
	}
	if *mode == "plugins" {
		fmt.Println("插件已独立推送，客户端可刷新插件中心下载安装，无需重启业务服务。")
		return nil
	}
	if *mode == "desktop" {
		fmt.Println("桌面安装包已推送；已打开的客户端会在 30 分钟内检测到新版并要求升级，重启客户端可立即检测。")
		return nil
	}
	fmt.Println("升级时保留原端口和访问配置；首次部署使用本次指定的绑定地址与端口。")
	if *bind == "127.0.0.1" {
		fmt.Printf("部署完成，后端仅在服务器本机 http://127.0.0.1:%d 提供服务，请通过反向代理网站访问；管理员用户名：%s\n", *httpPort, *admin)
	} else {
		fmt.Printf("部署完成，访问 http://%s:%d；管理员用户名：%s\n", *host, *httpPort, *admin)
	}
	return nil
}
