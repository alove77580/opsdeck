# 飞牛 fnOS 原生应用包（.fpk）

作者：Lethe · 创建日期：2026-12-21

本目录包含 OpsDeck（云舵）在飞牛 fnOS 上的 **Native 原生 `.fpk` 应用包**模板，支持同时构建 `x86`（`amd64`）与 `arm`（`arm64`）两个架构。

## 设计说明

- **低权限运行**：`config/privilege` 使用 `run-as: package`（专用用户 `opsdeck`），不使用 `root`。
- **数据持久化**：业务数据位于 `${TRIM_PKGVAR}/data`，监听端口配置位于 `${TRIM_PKGVAR}/port`，升级应用仅替换 `${TRIM_APPDEST}`，数据全程保留。
- **首次向导配置**：安装时通过 `wizard/install` 设置监听端口（默认 `18092`）和 `admin` 初始密码（≥12 位）。引导密码写入一次性文件 `${TRIM_PKGVAR}/data/bootstrap-password`，首次启动成功后由程序自动删除。
- **统一由应用中心升级**：启动脚本显式禁用 Docker 在线自更新环境变量，后续版本统一通过飞牛应用中心升级。
- **桌面入口**：`app/ui/config` 采用 `type: "url"` 在新标签页打开，兼容后端 `X-Frame-Options: DENY` 与 `SameSite=Strict` 会话安全策略，且默认仅管理员可见（`allUsers: false`）。

## 本地构建

1. 从飞牛官方下载 `fnpack`（建议 V1.3.4）：
   - Windows amd64：`https://static2.fnnas.com/fnpack/fnpack-1.3.4-windows-amd64`
   - 放到 `.local/tools/fnpack.exe`（不入库）。
2. 在项目根目录执行：

```bash
node scripts/build-fnos-fpk.cjs
```

常用参数：

- `--arch=amd64,arm64`：指定架构（默认同时打 `x86` 与 `arm`）。
- `--build-frontend`：先重新构建 `frontend/dist`。
- `--out=.local/fnos-fpk`：指定输出目录。
- `--key=<路径> --cert=<路径>`：使用飞牛开发者证书正式签名（默认 `--nosign` 生成本地手动安装包）。

产物：

- `OpsDeck-fnos-<version>-x86.fpk`
- `OpsDeck-fnos-<version>-arm.fpk`
- `checksums.txt`

## 手动安装到飞牛 fnOS

- **桌面端**：打开「应用中心」→ 右上角「设置」→「手动安装应用」，上传对应架构的 `.fpk` 文件。
- **命令行**：
  ```bash
  appcenter-cli install-fpk OpsDeck-fnos-<version>-x86.fpk
  appcenter-cli status opsdeck
  ```
