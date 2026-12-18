# OpsDeck（云舵）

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

GitHub Actions 的 **Rust 桌面端安装包**工作流分别在标准 Windows 和 macOS 构建机运行同一入口，可以手动触发，也可以推送 `desktop-v*` 标签触发。产物保留 7 天，可在对应 Actions 运行记录的 Artifacts 中下载。该流程不依赖官方私钥，不自动推送服务器，也不自动发布更新。

默认 Mac 构建使用临时本地签名，未进行 Apple Developer ID 签名或公证。自行正式分发需要配置自己的证书、签名和公证流程；`--signed` 选择 `APPLE_SIGNING_IDENTITY` 指定的系统钥匙串证书。

Windows 官方更新发布入口仍位于 `desktop-rust/scripts/pack-windows-update.cjs`、`scripts/release-tools.cjs` 和 `scripts/Build.ps1`，需要与客户端公钥匹配的更新签名私钥。公开仓库不包含官方私钥。自行发行时必须使用自己的密钥与更新服务，不能直接生成受官方客户端信任的更新包。Rust Mac 当前安装包采用手动安装，未实现应用内静默更新。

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
