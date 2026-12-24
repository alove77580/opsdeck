<div align="center">

<img src="docs/assets/readme-banner-en.svg" alt="OpsDeck" width="100%" />

# OpsDeck

**An open-source deployment and operations workbench for individual developers and engineering teams**

**English** · [简体中文](README.zh-CN.md)

[![GitHub Release](https://img.shields.io/github/v/release/alove77580/opsdeck?style=flat-square&color=6366f1&label=Release)](https://github.com/alove77580/opsdeck/releases)
[![License](https://img.shields.io/badge/License-MITNC--1.0-2563eb?style=flat-square)](LICENSE)
[![Go](https://img.shields.io/badge/Backend-Go%201.26+-00ADD8?style=flat-square&logo=go&logoColor=white)](go.mod)
[![Vue 3](https://img.shields.io/badge/Frontend-Vue%203%20%2B%20TS-42b883?style=flat-square&logo=vuedotjs&logoColor=white)](frontend/)
[![Rust](https://img.shields.io/badge/Desktop-Rust%20%2F%20Tauri%202-DEA584?style=flat-square&logo=rust&logoColor=white)](desktop-rust/)
[![Docker](https://img.shields.io/badge/Deploy-Docker%20Ready-2496ED?style=flat-square&logo=docker&logoColor=white)](deploy/)

[Website](https://opsdeck.itzkb.cn/) ·
[Downloads](https://github.com/alove77580/opsdeck/releases) ·
[Quick Deploy](#-quick-deploy-docker) ·
[Plugin Ecosystem](#-plugin-ecosystem) ·
[Star History](#-star-history)

</div>

---

## ✨ Core Features

| Capability | Description |
| :--- | :--- |
| 🚀 **Safe Deployment & Rollback** | Deploy ZIP websites, JAR apps, and Docker / Compose services with real-path validation, automatic backups, health checks, and failure rollback scoped strictly to the target service |
| 🖥️ **Server & Container Workbench** | Manage hosts over SSH / SFTP with automatic detection for Nginx, OpenResty, 1Panel, Baota, and Docker, plus a built-in interactive terminal and file manager |
| 🗄️ **Database Workbench** | Supports MySQL, PostgreSQL, and DM8 with daily operations and table backup/restore linked directly to deployment workflows |
| ⏱️ **Scheduled Tasks & Offline Execution** | Release queues and remote scheduled deployments keep running on target servers even after closing the client |
| 🔄 **Self-Hosted Online Updates** | Docker self-hosted deployments check, verify signatures, download from GitHub Releases (with multi-mirror `gh-proxy` acceleration), and swap updates atomically with automatic rollback on failure |
| 🤖 **Desktop App, AI & Plugins** | Native Rust / Tauri 2 desktop client (Windows & macOS) with a built-in AI assistant, memory management, and an extensible signed plugin marketplace |

---

## 🧭 Architecture Overview

```mermaid
flowchart LR
    U["Web Workbench / Rust Desktop"] --> S["OpsDeck Go Engine"]
    S --> SSH["SSH / SFTP · Remote Nodes"]
    SSH --> D["Docker / Nginx / JAR / Database"]
    S -. "Signed Updates + gh-proxy" .-> GH["GitHub Releases"]
    P["Signed Plugins v2"] --> U
```

---

## 🚀 Quick Deploy (Docker)

> Self-hosted Docker deployment is recommended: binaries and frontend assets swap atomically through a writable update directory while keeping `/data` intact.

```bash
# 1. Download the open-source update archive for your architecture (amd64 / arm64)
#    From: https://github.com/alove77580/opsdeck/releases

# 2. Prepare directories and permissions (the container runs as UID/GID 10001)
sudo install -d -m 700 -o 10001 -g 10001 data updates

# 3. Start the service using deploy/docker-compose.private.example.yml as a reference
docker compose -f docker-compose.private.yml up -d
```

Common environment variables:

| Variable | Description |
| :--- | :--- |
| `AUTOSHIP_ADMIN_PASSWORD` | Initial admin password for `admin` (at least 12 characters; can be removed after initialization) |
| `AUTOSHIP_PRIVATE_UPDATES` | Set to `1` to enable web-based update checks, downloads, and restarts |
| `AUTOSHIP_DISTRIBUTION_CONFIG_URL` | Optional: public acceleration config URL for syncing mirror endpoints automatically |
| `GITHUB_RELEASE_REPO` | Optional: custom release repository (defaults to `alove77580/opsdeck`) |

See [`deploy/1panel-proxy.conf.example`](deploy/1panel-proxy.conf.example) for a reverse proxy example.

---

## 💻 Desktop Client & Plugins

Download the latest signed installers and plugins from [GitHub Releases](https://github.com/alove77580/opsdeck/releases):

| Type | Platforms / Contents |
| :--- | :--- |
| **Windows Desktop** | x64 installer (`.exe`) with in-app update checks and in-place upgrades |
| **macOS Desktop** | Universal (Intel / Apple Silicon) `.dmg` / `.zip` |
| **Server Update Bundle** | Linux `amd64` / `arm64` (open-source edition, without commercial admin console) |
| **Official Relay Node** | `opsdeck-relay` Linux `amd64` / `arm64` (see [deployment guide](docs/relay-deployment.md)) |

### 🔌 Plugin Ecosystem

| Plugin | Purpose |
| :--- | :--- |
| **AI Usage** (`ai-usage`) | Model invocation and cost trend tracking |
| **Local Nginx Manager** (`nginx-manager`) | Site configuration, reverse proxies, and fast validation/reload |
| **Log Insight** (`log-insight`) | Multi-source log search and anomaly troubleshooting |
| **Config Diff** (`config-diff`) | Cross-environment configuration comparison |

---

## 📦 Project Structure

| Directory | Description |
| :--- | :--- |
| `cmd/` | Go server and deployment tool entrypoints |
| `internal/` | Core business logic, SSH/SFTP transport, and remote scripts |
| `frontend/` | Vue 3 / TypeScript Web workbench |
| `desktop-rust/` | Rust / Tauri 2 desktop client |
| `plugins-v2/` · `plugin-sdk/` | Standalone v2 plugins and SDK type definitions |
| `deploy/` | Dockerfile, entrypoint swap script, and Compose examples |

<details>
<summary><b>🛠️ Run from Source (Click to Expand)</b></summary>

```bash
# Build frontend
cd frontend && npm ci && npm run build && cd ..

# Start server (requires an initial password of at least 12 characters)
AUTOSHIP_ADMIN_PASSWORD="your-strong-password" go run ./cmd/autoship
```

Access `http://127.0.0.1:8088` by default with username `admin`.

</details>

---

## 📄 License

This project is licensed under [MITNC-1.0](LICENSE) (MIT + NO CLAUDE License, SPDX: `LicenseRef-MITNC-1.0`). Third-party components and assets remain under their original licenses (see [third-party notices](docs/third-party-motion-LICENSE.txt)).

## ⭐ Star History

<a href="https://www.star-history.com/?repos=alove77580%2Fopsdeck&type=date&legend=top-left">
 <picture>
   <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/chart?repos=alove77580/opsdeck&type=date&theme=dark&legend=top-left" />
   <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/chart?repos=alove77580/opsdeck&type=date&legend=top-left" />
   <img alt="Star History Chart" src="https://api.star-history.com/chart?repos=alove77580/opsdeck&type=date&legend=top-left" />
 </picture>
</a>
