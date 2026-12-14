# OpsDeck（云舵）

> 安全可回滚的云端部署与运维工作台 · Go 后端 + Vue 3 / TypeScript 前端 + 零 Agent SSH 远端脚本

[![License: AGPL v3](https://img.shields.io/badge/License-AGPL_v3-blue.svg)](LICENSE)
[![Go](https://img.shields.io/badge/Go-1.25+-00ADD8?logo=go&logoColor=white)](https://go.dev)
[![Vue 3](https://img.shields.io/badge/Vue-3.x-4FC08D?logo=vue.js&logoColor=white)](https://vuejs.org)

由 **Lethe** 维护。**OpsDeck（云舵）** 面向个人开发者与研发团队，提供**零 Agent、先校验再备份、失败自动回滚**的网站与容器发布能力，覆盖纯宿主机 Nginx、1Panel、宝塔与 Docker 环境。

---

## 核心亮点

- **通用环境探测（不止于面板）**
  - 自动探测宿主机原生 Nginx（`nginx -T` 块级解析 + 非 root 无权限降级扫描）、Docker 容器版 Nginx/OpenResty、1Panel、宝塔及无 Docker 服务器优雅降级。
- **三层安全门禁（绝不误删系统目录）**
  - 硬编码系统禁区拦截（禁止替换 `/`、`/etc`、`/var/www` 等目录）+ 白名单目录信任机制 + 发布前真实路径与软链接校验。
- **可回滚安全发布与并行队列**
  - 前端 ZIP 自动校验路径越界与软链接，保留 SSL/日志并原子切换；
  - 后端 Docker/JAR 独立版本镜像构建、60 秒健康观察、失败自动恢复与手动一键回滚；
  - 无数据库变更的前端发布与后端 JAR 发布独立并发、互不阻塞。
- **离线定时发布（关机也能准点发版）**
  - 本机直连模式下可提前将安装包与计划下发至目标服务器受保护目录，自动按优先级注册一次性 `systemd-run` / `at` / 自清理 `crontab` 触发器，退出客户端或关机后仍准点执行并完整回传日志与备份链。
- **100% 透明的远端执行脚本**
  - 目标服务器上运行的每一行 Python 脚本（`internal/app/remote/`）均完整开源可审计，零黑盒操作。
- **内置运维工作台**
  - 交互式 SSH 终端与远程文件管理、实时容器/应用彩色日志、数据库工作台（含发布联动自动表备份与回滚）、推送通知与权限管理。

---

## 快速开始

### 方式一：本地源码启动（开发 / 体验）

环境要求：**Go 1.25+**、**Node.js 20+**。

```bash
# 1. 构建前端
cd frontend
npm ci
npm run build
cd ..

# 2. 设置首次管理员密码（至少 12 位）并启动
export AUTOSHIP_ADMIN_PASSWORD="ChangeMeToAStrongPassword123"
go run ./cmd/autoship
```

启动后访问 `http://127.0.0.1:8088`（默认管理员账号 `admin`）。

### 方式二：Docker Compose 一键部署

```bash
# 先构建前端产物至 frontend/dist，再通过 Docker Compose 启动
cd frontend && npm ci && npm run build && cd ..
OPSDECK_ADMIN_PASSWORD="ChangeMeToAStrongPassword123" docker compose up -d --build
```

反向代理（Nginx / 1Panel）上传体积与实时日志禁缓冲配置参考 `deploy/1panel-proxy.conf.example`。

---

## 运行验证测试

```bash
# Go 静态检查与单元测试
go vet ./...
go test ./...

# 离线沙箱验证（纯本地临时目录运行，不连接真实服务器）
python3 tests/remote_schedule_workflows.py
```

---

## 目录结构

```text
cmd/autoship/          # Go 主服务入口（支持常规部署与本机 Sidecar 模式）
internal/app/          # 核心业务、发布队列、权限、安全校验与远程脚本编排
internal/app/remote/   # 远端探测、安全发布、备份、回滚与离线定时脚本（Python 3）
internal/transport/    # SSH / SFTP 加密传输层
frontend/              # Vue 3 + TypeScript 社区版 Web 工作台
plugin-sdk/            # OpsDeck v2 插件类型定义（plugin-api.d.ts）与脚手架
tests/                 # 离线沙箱验证测试
deploy/                # Dockerfile 与反向代理配置示例
```

---

## 社区开源版 vs 商业发行版

| 能力 | 社区开源版（本仓库 · AGPL-3.0） | 商业发行版（云舵桌面端 / 企业版） |
|---|---|---|
| 核心 Go 引擎 + 远端安全脚本 + Web 工作台 | 全部开源、支持自托管 | 同源内核、透明可审计 |
| 通用纯 Nginx / Docker 安全发布与回滚 | 完整支持 | 完整支持 |
| 插件开发 SDK 与规范（`plugin-sdk/`） | 全部公开 | 支持签名插件生态 |
| 高颜值液态玻璃 Rust 桌面客户端 + 本机直连加速 | — | 官方签名发行版（Windows / macOS） |
| 官方高级插件（Nginx 可视化、日志洞察、配置对比） | — | Pro / Team 订阅解锁 |
| 云端免配置 AI 运维网关、多端脱敏同步、企业私有化技术支持 | — | Pro / Team / Enterprise |

---

## 开源协议

本仓库基于 **GNU Affero General Public License v3.0 (AGPL-3.0)** 开源，详见 [LICENSE](LICENSE)。第三方组件声明见 [THIRD-PARTY-LICENSES.txt](THIRD-PARTY-LICENSES.txt)。
