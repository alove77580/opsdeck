<div align="center">

<img src="docs/assets/readme-banner.svg" alt="OpsDeck 云舵" width="100%" />

# OpsDeck（云舵）

**面向个人开发者与研发团队的开源部署与运维工作台**

[English](README.md) · **简体中文**

[![GitHub Release](https://img.shields.io/github/v/release/alove77580/opsdeck?style=flat-square&color=6366f1&label=Release)](https://github.com/alove77580/opsdeck/releases)
[![License](https://img.shields.io/badge/License-MITNC--1.0-2563eb?style=flat-square)](LICENSE)
[![Go](https://img.shields.io/badge/Backend-Go%201.26+-00ADD8?style=flat-square&logo=go&logoColor=white)](go.mod)
[![Vue 3](https://img.shields.io/badge/Frontend-Vue%203%20%2B%20TS-42b883?style=flat-square&logo=vuedotjs&logoColor=white)](frontend/)
[![Rust](https://img.shields.io/badge/Desktop-Rust%20%2F%20Tauri%202-DEA584?style=flat-square&logo=rust&logoColor=white)](desktop-rust/)
[![Docker](https://img.shields.io/badge/Deploy-Docker%20Ready-2496ED?style=flat-square&logo=docker&logoColor=white)](deploy/)

[官方网站](https://opsdeck.itzkb.cn/) ·
[下载安装包](https://github.com/alove77580/opsdeck/releases) ·
[快速部署](#-快速部署docker) ·
[插件生态](#-插件生态) ·
[Star History](#-star-history)

</div>

---

## ✨ 核心特性

| 能力 | 说明 |
| :--- | :--- |
| 🚀 **安全发布与回滚** | 支持 ZIP 网站、JAR 与 Docker / Compose 服务发布；真实路径校验、自动备份、健康检查与失败回滚，仅影响目标服务 |
| 🖥️ **服务器与容器工作台** | 通过 SSH / SFTP 统一管理主机，自动探测 Nginx、OpenResty、1Panel、宝塔与 Docker，内置交互式终端与文件管理 |
| 🗄️ **数据库工作台** | 支持 MySQL、PostgreSQL 与 DM8，提供日常操作以及与发布流程联动的表备份与恢复 |
| ⏱️ **定时任务与离线执行** | 支持发布队列与远端定时发布；关闭客户端后，已下发任务仍会按计划在服务器执行 |
| 🔄 **私有部署在线更新** | Docker 私有部署可直接从 GitHub Releases（含多路国内 `gh-proxy` 加速）检查、验签下载并原子切换更新，失败自动回滚 |
| 🤖 **桌面端、AI 与插件** | 原生 Rust / Tauri 2 桌面客户端（Windows & macOS），内置 AI 助手、记忆管理与可扩展插件市场 |

---

## 🧭 架构一览

```mermaid
flowchart LR
    U["Web 工作台 / Rust 桌面端"] --> S["OpsDeck Go 引擎"]
    S --> SSH["SSH / SFTP · 远端节点"]
    SSH --> D["Docker / Nginx / JAR / 数据库"]
    S -. "签名更新 + gh-proxy 加速" .-> GH["GitHub Releases"]
    P["独立签名插件 v2"] --> U
```

---

## 🚀 快速部署（Docker）

> 推荐使用 Docker 私有部署方式，程序与页面通过可写更新目录原子切换，`/data` 数据目录全程保留。

```bash
# 1. 下载对应架构的开源更新包（amd64 / arm64）
#    前往：https://github.com/alove77580/opsdeck/releases

# 2. 准备目录与权限（容器以 UID/GID 10001 运行）
sudo install -d -m 700 -o 10001 -g 10001 data updates

# 3. 参考 deploy/docker-compose.private.example.yml 启动服务
docker compose -f docker-compose.private.yml up -d
```

常用环境变量：

| 变量 | 说明 |
| :--- | :--- |
| `AUTOSHIP_ADMIN_PASSWORD` | 首次启动管理员密码（`admin`，12 位以上；初始化后可移除） |
| `AUTOSHIP_PRIVATE_UPDATES` | 设为 `1` 开启网页版在线检测、下载与重启更新 |
| `AUTOSHIP_DISTRIBUTION_CONFIG_URL` | 可选：云端公开加速配置地址，自动同步国内加速镜像列表 |
| `GITHUB_RELEASE_REPO` | 可选：自定义发布仓库（默认 `alove77580/opsdeck`） |

反向代理示例见 [`deploy/1panel-proxy.conf.example`](deploy/1panel-proxy.conf.example)。

---

## 💻 桌面客户端与插件

前往 [GitHub Releases](https://github.com/alove77580/opsdeck/releases) 下载已签名的最新安装包与插件：

| 类型 | 平台 / 内容 |
| :--- | :--- |
| **Windows 桌面端** | x64 安装包（`.exe`），支持应用内检查与覆盖更新 |
| **macOS 桌面端** | Universal（Intel / Apple 芯片）`.dmg` / `.zip` |
| **服务端更新包** | Linux `amd64` / `arm64`（开源版，无商业后台） |
| **官方中继节点** | `opsdeck-relay` Linux `amd64` / `arm64`（见 [部署指南](docs/relay-deployment.md)） |

### 🔌 插件生态

| 插件 | 用途 |
| :--- | :--- |
| **AI 用量** (`ai-usage`) | 模型调用与费用趋势统计 |
| **本地 Nginx 管理** (`nginx-manager`) | 站点配置、反代与快速校验重载 |
| **日志聚合排障** (`log-insight`) | 多源日志检索与异常定位 |
| **环境配置对比** (`config-diff`) | 多环境配置差异核对 |

---

## 📦 项目结构

| 目录 | 说明 |
| :--- | :--- |
| `cmd/` | Go 服务端与部署工具入口 |
| `internal/` | 核心业务、SSH/SFTP 传输与远端脚本 |
| `frontend/` | Vue 3 / TypeScript Web 工作台 |
| `desktop-rust/` | Rust / Tauri 2 桌面客户端 |
| `plugins-v2/` · `plugin-sdk/` | 独立 v2 插件与 SDK 类型定义 |
| `deploy/` | Dockerfile、入口切换脚本与 Compose 示例 |

<details>
<summary><b>🛠️ 本地源码运行（点击展开）</b></summary>

```bash
# 构建前端
cd frontend && npm ci && npm run build && cd ..

# 启动服务（需设置 12 位以上初始密码）
AUTOSHIP_ADMIN_PASSWORD="your-strong-password" go run ./cmd/autoship
```

默认访问 `http://127.0.0.1:8088`，管理员账号 `admin`。

</details>

---

## 📄 开源协议

本项目采用 [MITNC-1.0](LICENSE)（MIT + NO CLAUDE License，SPDX：`LicenseRef-MITNC-1.0`）协议。第三方组件与素材遵循各自原始许可证（见 [第三方声明](docs/third-party-motion-LICENSE.txt)）。

## ⭐ Star History

<a href="https://www.star-history.com/?repos=alove77580%2Fopsdeck&type=date&legend=top-left">
 <picture>
   <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/chart?repos=alove77580/opsdeck&type=date&theme=dark&legend=top-left" />
   <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/chart?repos=alove77580/opsdeck&type=date&legend=top-left" />
   <img alt="Star History Chart" src="https://api.star-history.com/chart?repos=alove77580/opsdeck&type=date&legend=top-left" />
 </picture>
</a>
