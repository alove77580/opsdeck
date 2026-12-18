# OpsDeck（云舵）

**[访问云舵官网 → https://opsdeck.itzkb.cn/](https://opsdeck.itzkb.cn/)**

首次使用推荐从官网开始：体验云端工作台、下载桌面客户端、浏览插件市场和查看套餐。本仓库提供完整源码、开发与自托管说明。

作者：Lethe。面向个人开发者与研发团队的部署和运维工作台，使用 Go、Vue 3 / TypeScript 与 Rust / Tauri 2。

本软件全面开源：本仓库包含 Go 后端、Web 工作台、Rust 桌面客户端、四个独立插件，以及构建、打包和部署脚本。桌面端仅支持 Rust / Tauri 2，旧 Electron 实现已移除。桌面端和插件源码均可查看、修改和自行构建，不再区分社区开源版与闭源商业版。

项目代码采用 **AGPL-3.0**，详见 [LICENSE](LICENSE)。第三方依赖、模型、图片、音频和运行库遵循各自许可证，原始声明保留在资源目录；不得将项目许可证视为对第三方素材的重新授权。动态效果依赖声明见 [第三方声明](docs/third-party-motion-LICENSE.txt)。

## 主要功能

- 通过 SSH / SFTP 管理服务器，支持 Nginx、OpenResty、1Panel、宝塔与 Docker 环境探测。
- ZIP 网站发布、JAR / Docker 服务发布、Compose 服务更新；校验真实路径、备份、健康检查和失败回滚，操作限制到选中的网站或服务。
- 发布队列、离线定时发布、发布记录与日志；关闭客户端后，已下发的远端定时任务仍可执行。
- 数据库工作台，支持 MySQL、PostgreSQL 和 DM8，以及发布联动的表备份与恢复。
- 交互式 SSH 终端、远程文件管理、容器日志、权限管理、通知与审计。
- Rust 桌面端、本机 Go 引擎、AI 助手和记忆管理；AI 功能需要自行配置模型服务。
- 四个独立 v2 插件：AI 用量、本地 Nginx 管理器、日志聚合排障、环境配置对比。

源码公开不代表默认连接官方服务；模型服务、服务器和部署目标需要自行配置。

## 环境要求

- Go 1.26 或更高版本，以 `go.mod` 为准。
- 推荐 Node.js 24 与 npm，使用各模块的 `package-lock.json` 安装依赖。
- Rust 桌面端需要 Rust 稳定工具链和对应系统的原生构建工具；Windows 需要 MSVC C++ 构建工具与 WebView2，macOS 需要 Xcode Command Line Tools。
- 远端脚本使用 Python 3；本地离线沙箱验证也需要 Python 3。

## 启动 Web 工作台

在仓库根目录构建前端：

```bash
cd frontend
npm ci
npm run build
cd ..
```

在终端中为首次启动设置 `AUTOSHIP_ADMIN_PASSWORD` 环境变量，值由自己选择，至少 12 位、最多 72 字节，再运行：

```bash
go run ./cmd/autoship
```

访问 `http://127.0.0.1:8088`，默认管理员用户名为 `admin`。密码初始化后可以移除该环境变量。Windows 也可以双击根目录 `本地启动.cmd`，按提示输入初始密码。

前后端分开开发时，在 `frontend` 中运行 `npm run dev`，后端保持运行。凭据和运行数据保存在本机数据目录中，不应提交到仓库。

## Docker 部署

先按上一节构建 `frontend/dist`。以下命令适用于 Linux / Bash，编译 Linux amd64 服务并准备容器运行账号可写的数据目录；ARM64 主机需同时调整 Go 架构和 Compose 中的程序文件名：

```bash
GOOS=linux GOARCH=amd64 CGO_ENABLED=0 go build -trimpath -o dist/autoship-linux-amd64 ./cmd/autoship
sudo install -d -m 700 -o 10001 -g 10001 data
```

再设置自己选择的 `OPSDECK_ADMIN_PASSWORD` 环境变量，并运行：

```bash
docker compose up -d --build
```

公开仓库提供 `docker-compose.yml`，默认仅映射本机 `127.0.0.1:8088`。反向代理和上传配置参考 `deploy/1panel-proxy.conf.example`。部署脚本会修改目标服务器，运行前必须配置并核对自己的目标地址、目录与备份位置。

## Rust 桌面端

桌面端完整源码位于 `desktop-rust/`。先在仓库根目录编译本机引擎，再构建桌面界面和原生程序：

```bash
# Windows 将输出文件名改为 dist/autoship-engine.exe
# 编译出的引擎必须与运行桌面端的操作系统和处理器架构一致
go build -trimpath -o dist/autoship-engine ./cmd/autoship
cd desktop-rust
npm ci
npm run build
cd src-tauri
cargo build --release --locked
```

构建后主程序为 `desktop-rust/src-tauri/target/release/yunduo`（Windows 为 `yunduo.exe`）。保持仓库目录结构运行，或通过 `OPSDECK_LOCAL_ENGINE_BIN` 指定本机引擎绝对路径。以上命令编译可执行程序，不会生成包含所有资源的安装包。

### Windows 与 macOS 安装包

在对应系统的仓库根目录运行：

```bash
node scripts/build-rust-desktop.cjs
```

此入口自动安装桌面前端依赖、构建本机 Go 引擎并打包 Rust 客户端。Windows 输出 x64 EXE 至 `.local/desktop-windows/`；macOS 输出同时包含 Intel 和 Apple 芯片架构的 DMG / ZIP 至 `.local/desktop-macos/`。Mac 构建机需预先安装 Rust，构建入口会准备两个 Rust 目标架构；本地也可以双击 `一键构建Mac.command`。

GitHub Actions 的 **Rust 桌面端安装包**工作流分别在标准 Windows 和 macOS 构建机运行同一入口，可以手动触发，也可以推送 `desktop-v*` 标签触发。产物保留 7 天，可在对应 Actions 运行记录的 Artifacts 中下载。只构建时不需要官方私钥。手动勾选 `publish` 或推送 `desktop-v版本号`（抢先版追加 `-beta`）标签时，会在双平台构建成功后签名并发布 Releases；仓库 Actions Secrets 必须配置与内置公钥匹配的 `OPSDECK_UPDATE_SIGNING_KEY`。流程不会部署服务器。

默认 Mac 构建使用临时本地签名，未进行 Apple Developer ID 签名或公证。自行正式分发需要配置自己的证书、签名和公证流程；`--signed` 选择 `APPLE_SIGNING_IDENTITY` 指定的系统钥匙串证书。

已有成功构建时，可运行 **发布已构建的 Rust 安装包**工作流并填写原构建编号；它核对本仓库 main 分支的双平台成功结果，复用原提交和产物签名发布，无需重新编译。

旧服务器兼容更新包的生成入口位于 `desktop-rust/scripts/pack-windows-update.cjs`、`scripts/release-tools.cjs` 和 `scripts/Build.ps1`，需要与客户端公钥匹配的更新签名私钥。公开仓库不包含官方私钥。自行发行时必须使用自己的密钥与更新服务，不能直接生成受官方客户端信任的更新包。Rust Mac 当前安装包采用手动安装，未实现应用内静默更新。

### GitHub 统一分发

官网云端模式默认启用 GitHub 发布目录（自托管可设置 `AUTOSHIP_DISTRIBUTION_ENABLED=true`），每 5 分钟同步已验签的元数据并缓存到数据目录，失败保留上次成功目录。仓库默认 `alove77580/opsdeck`，可用 `GITHUB_RELEASE_REPO` 配置；加速前缀用 `GITHUB_PROXY_MIRRORS` 逗号分隔，默认 `https://gh-proxy.com/`。管理员可在 `/admin` 的「发布与下载」中修改线路并刷新目录。安装包与插件包从加速线路直接下载，最后回退 GitHub 直连，官方服务器不转发大文件。

桌面端更新和插件优先使用官方分发服务，公司原服务器保留为兜底。迁移版本不修改业务服务器连接、登录会话或插件数据；公司旧客户端需要先通过原更新源接收一次迁移版。部署公司过渡版须单独执行，不会随 GitHub 发版自动部署飞牛。Windows 保持覆盖安装，Mac 下载并验签后打开 DMG 手动替换应用。

本地可将两个平台的构建产物放在同一目录（可含子目录），准备后发布：

```bash
node scripts/publish-github-release.cjs prepare-desktop .local/github-artifacts .local/release-desktop stable
node scripts/publish-github-release.cjs publish .local/release-desktop
node scripts/publish-github-release.cjs prepare-plugins .local/release-plugins stable
node scripts/publish-github-release.cjs publish .local/release-plugins
```

暂存目录必须是 `.local/` 下尚不存在的目录。签名使用本地原有私钥或 `OPSDECK_UPDATE_SIGNING_KEY`、`OPSDECK_PLUGIN_SIGNING_KEY` 环境变量；发布使用 `GITHUB_TOKEN` 或已登录的 GitHub CLI。禁止用新的密钥替换现有客户端信任密钥。插件也可运行 **开源插件签名发布**工作流，需配置 `OPSDECK_PLUGIN_SIGNING_KEY` Secret。发布先上传完整草稿、核对附件再公开；版本附件不可覆盖，稳定版与抢先版分别同步。

个人控制台位于 `/console`，管理后台位于 `/admin`；普通用户无法访问管理接口。暂不展示或配置月度 AI 额度。

### 官方多中继池（opsdeck-relay）

当官网使用 CDN 防护时，可部署多台轻量 `opsdeck-relay` 节点作为端到端 TLS 密文透传中继（仅放行官方域名 SNI，不解密、不落盘，支持无需域名/备案与 90% 流量上限自动排空），客户端自动并发测速并直连延迟最低的在线节点。预编译 Linux `amd64/arm64` 二进制自动发布于 GitHub Releases 的 `relay-latest` 标签，完整部署与 AI 助手操作指南见 [官方中继节点部署指南](docs/relay-deployment.md)。

## 插件开发

四个插件的完整源码位于 `plugins-v2/`。以环境配置对比插件为例：

```bash
cd plugins-v2/config-diff
npm ci
npm run build
```

其余插件使用相同命令。插件清单位于各自的 `plugin.json`；SDK 类型定义位于 `plugin-sdk/plugin-api.d.ts`，脚手架和打包协议位于 `scripts/static-plugin-scaffold.cjs`、`scripts/plugin-format-v2.cjs` 与 `scripts/plugin-tools-v2.cjs`。

编译插件前端不需要官方签名私钥。签名、安装和发布插件时，需要使用与自己客户端信任配置一致的密钥；源码公开不会关闭现有签名校验。

## 验证

```bash
go vet ./...
go test ./...
python3 tests/remote_schedule_workflows.py
```

前端与插件各自执行 `npm ci`、`npm run build`。仓库内已有的测试随源码保留；测试是否需要真实环境，以对应测试的实际逻辑为准，不要对未授权的生产服务器运行部署测试。

## 目录

| 路径 | 内容 |
| --- | --- |
| `cmd/` | Go 服务与部署工具入口 |
| `internal/` | 业务、SSH / SFTP 传输与远端 Python 脚本 |
| `frontend/` | Vue 3 / TypeScript Web 工作台及公共资源 |
| `desktop-rust/` | Rust / Tauri 2 桌面端完整源码 |
| `plugin-sdk/` | 插件 SDK 类型定义 |
| `plugins-v2/` | 四个独立插件完整源码 |
| `scripts/` | 本地启动、构建、打包、签名与部署工具 |
| `deploy/` | Dockerfile 与反向代理示例 |
| `.github/workflows/` | 代码检查与 Rust 双平台安装包构建流程 |
| `tests/` | 已有验证脚本与测试资源 |

公开同步仅排除本地凭据、私钥、运行数据、构建缓存、内部同步工具和私有 Git 历史。公开副本的部署示例地址已脱敏，使用部署脚本前请替换为自己的配置。

## Star History

<a href="https://www.star-history.com/?repos=alove77580%2Fopsdeck&type=date&legend=top-left">
 <picture>
   <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/chart?repos=alove77580/opsdeck&type=date&theme=dark&legend=top-left" />
   <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/chart?repos=alove77580/opsdeck&type=date&legend=top-left" />
   <img alt="Star History Chart" src="https://api.star-history.com/chart?repos=alove77580/opsdeck&type=date&legend=top-left" />
 </picture>
</a>
