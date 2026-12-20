# 云舵官方中继节点（opsdeck-relay）部署指南

> 作者：Lethe；创建日期：2026-12-18。  
> 本文档面向运维人员与 AI 自动化助手，完整说明如何将一台 Linux 服务器接入云舵（OpsDeck）官方多中继池。

## 1. 工作原理与安全边界

- **端到端密文透传（零解密、不落盘）**：`opsdeck-relay` 仅在传输层转发密文字节流，客户端直接与官方源站完成 TLS 握手并校验官方域名证书，中继节点**无法解密、无法篡改、不记录任何业务数据或登录凭据**。
- **SNI 白名单防滥用**：中继解析 TLS ClientHello 中的明文 SNI，仅放行 `-target-sni` 指定的官方域名（默认 `opsdeck.itzkb.cn`）并仅转发至固定的 `-upstream` 源站地址，拒绝其他一切目标，不能被利用为开放代理。
- **无需域名与备案**：直接绑定公网 IP 与高位端口（默认 `18443/tcp`，避开 `80/443`），无需为中继机申请 SSL 证书或域名。
- **流量保护（90% 自动排空）**：支持配置月度流量上限与每月重置日（1-28 日），流量统计本地持久化至 `/var/lib/opsdeck-relay/state.json`；当月流量达到配额 **90%** 时自动进入 `draining` 排空状态，停止接收新连接并通知控制面下线，防止超额扣费。
- **极低资源占用**：纯 Go 标准库单文件静态二进制（约 6 MB），支持 `linux/amd64` 与 `linux/arm64`。

## 2. 服务器环境要求

- 操作系统：任意支持 `systemd` 的 Linux（Ubuntu / Debian / CentOS / Rocky / Alpine 等）。
- 处理器架构：`x86_64 (amd64)` 或 `aarch64 (arm64)`。
- 网络与防火墙：
  - 具备公网 IP；
  - 放行中继监听端口的 **TCP 入站**（默认 `18443/tcp`）；
  - 能出站访问控制面（`https://opsdeck.itzkb.cn`）及上游源站 `443/tcp`。
- 权限：需要 `root` 或 `sudo` 权限以安装 `/usr/local/bin/opsdeck-relay` 与 `systemd` 服务。

---

## 3. 快速部署（推荐：一键脚本）

### 第 1 步：在控制面登记节点

1. 使用超级管理员账号登录云舵官方管理后台 `/admin`，切换到 **「官方中继池」** 页签。
2. 填写：
   - **地区与线路名称**（如 `香港 · CMI`、`上海 · 电信`、`东京 · IIJ`）
   - **监听端口**（默认 `18443`，需在 `1024-65535` 之间）
   - **每月流量上限（GB）**（`0` 表示不限；填写上限后达到 `90%` 自动排空）
   - **每月流量重置日**（`1-28`）
3. 点击 **「生成一键安装命令」**，复制生成的完整命令（令牌仅创建时展示一次，如遗忘可在列表中点击「重置命令」）。

### 第 2 步：在目标 Linux 服务器执行安装命令

```bash
curl -fsSL https://raw.githubusercontent.com/alove77580/opsdeck/main/scripts/install-relay.sh \
  | sudo bash -s -- \
  --control https://opsdeck.itzkb.cn \
  --node-id <YOUR_NODE_ID> \
  --token <YOUR_NODE_TOKEN> \
  --host <RELAY_PUBLIC_IPV4> \
  --port 18443 \
  --target-sni opsdeck.itzkb.cn \
  --upstream <ORIGIN_HOST_OR_IP>:443 \
  --quota-gb 200 \
  --reset-day 1
```

> **重要提示（官网套 CDN / EdgeOne 时必看）**：  
> 当官网域名 `opsdeck.itzkb.cn` 前面挂了 CDN / EdgeOne 时，控制面直接看到的请求源 IP 会是轮换的 CDN 边缘节点 IP，而不是中继服务器真实 IP。因此：
> - **强烈建议显式传入 `--host <中继服务器真实公网IPv4>`**，将公网 IP 固化到 `/etc/opsdeck-relay.env` 的 `OPSDECK_RELAY_HOST`；
> - 若未传 `--host`，新版 `install-relay.sh` 和 `opsdeck-relay` 启动时也会自动探测本机公网 IPv4 上报；
> - 若已部署节点在后台看到 IP 漂移成 CDN 节点 IP，只需修改 `/etc/opsdeck-relay.env` 中的 `OPSDECK_RELAY_HOST=<真实公网IP>` 并执行 `sudo systemctl restart opsdeck-relay` 即可立即恢复。

> 说明：一键脚本默认优先通过 `https://gh-proxy.com/` 下载 GitHub Releases 中 `relay-latest` 标签的对应架构二进制，失败时自动回退直连 GitHub。

#### 参数说明

| 参数 | 必填 | 默认值 | 说明 |
| :--- | :---: | :--- | :--- |
| `--node-id` | 是 | - | 控制面分配的节点 ID（如 `rly_xxxxxxxxxxxx`） |
| `--token` | 是 | - | 控制面签发的节点认证令牌 |
| `--control` | 否 | `https://opsdeck.itzkb.cn` | 控制面地址（用于心跳上报） |
| `--host` | 推荐 | 自动探测 | 中继服务器真实公网 IPv4（官网套 CDN/EdgeOne 时务必固定，避免上报成 CDN 边缘 IP） |
| `--port` | 否 | `18443` | 中继监听 TCP 端口（`1024-65535`） |
| `--target-sni` | 否 | `opsdeck.itzkb.cn` | 唯一允许透传的 TLS SNI 域名 |
| `--upstream` | 否 | `opsdeck.itzkb.cn:443` | 固定上游源站地址（若官网域名套了 CDN，应填源站真实 `IP:443`） |
| `--quota-gb` | 否 | `0` | 月度流量上限（GB，`0` 为不限，90% 自动排空） |
| `--reset-day` | 否 | `1` | 每月流量重置日（`1-28`） |

### 第 3 步：放行防火墙并验证上线

在云厂商安全组和本机防火墙放行中继端口（以 `18443/tcp` 为例）：

```bash
# UFW（Ubuntu/Debian）
sudo ufw allow 18443/tcp

# 或 firewalld（CentOS/Rocky）
sudo firewall-cmd --permanent --add-port=18443/tcp && sudo firewall-cmd --reload
```

执行以下 3 条命令验证部署结果：

```bash
# 1. 检查 systemd 服务状态
sudo systemctl status opsdeck-relay --no-pager

# 2. 检查本机探活接口（应返回 {"ok":true,...}）
curl -fsS http://127.0.0.1:18443/relay/ping

# 3. 检查控制面公开节点发现列表（几十秒内应出现新节点）
curl -fsS https://opsdeck.itzkb.cn/api/relay/nodes
```

---

## 4. 手动安装与源码编译

### 4.1 直接下载预编译二进制

预编译产物随每次更新自动发布至 GitHub Releases 专属标签 `relay-latest`：

- `https://github.com/alove77580/opsdeck/releases/download/relay-latest/opsdeck-relay-linux-amd64`
- `https://github.com/alove77580/opsdeck/releases/download/relay-latest/opsdeck-relay-linux-arm64`
- `https://github.com/alove77580/opsdeck/releases/download/relay-latest/opsdeck-relay-SHA256SUMS.txt`

### 4.2 从源码自行编译

```bash
CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -trimpath -ldflags='-s -w' \
  -o opsdeck-relay ./cmd/opsdeck-relay
```

---

## 5. 给 AI Agent 的标准执行清单

如果你是正在协助用户部署中继节点的 AI 助手，请严格按以下顺序执行：

1. **确认必要凭证与公网 IP**：向用户索取控制面生成的 `--node-id`、`--token`（或整条一键安装命令），并在目标机器确认真实公网 IPv4 传入 `--host`（写入 `/etc/opsdeck-relay.env` 的 `OPSDECK_RELAY_HOST`），**不要自行编造令牌，也不要在日志或仓库中持久化保存令牌**。
2. **确认不干扰已有服务**：检查目标端口（默认 `18443`）未被占用（`ss -tlnp | grep :18443`），不得重启服务器上的其他业务服务。
3. **执行一键脚本**：使用 `scripts/install-relay.sh` 安装并启动 `opsdeck-relay.service`。
4. **放行端口**：如本机启用了 `ufw` 或 `firewalld`，仅放行中继 TCP 端口；并提醒用户在云厂商控制台安全组放行同一端口。
5. **三步验收**：
   - `systemctl is-active opsdeck-relay` 返回 `active`；
   - `curl -fsS http://127.0.0.1:<PORT>/relay/ping` 返回 `"ok":true`；
   - `curl -fsS https://opsdeck.itzkb.cn/api/relay/nodes` 的 `nodes` 数组中包含目标 `nodeId`。

---

## 6. 常用运维与卸载命令

```bash
# 查看实时运行日志
sudo journalctl -u opsdeck-relay -f

# 查看当前周期已用流量统计
sudo cat /var/lib/opsdeck-relay/state.json

# 升级到最新二进制（保留配置与流量统计）
sudo systemctl stop opsdeck-relay
sudo rm -f /usr/local/bin/opsdeck-relay
# 重新执行原一键安装命令即可拉取最新版并启动

# 彻底卸载中继节点
sudo systemctl disable --now opsdeck-relay
sudo rm -f /etc/systemd/system/opsdeck-relay.service /etc/opsdeck-relay.env /usr/local/bin/opsdeck-relay
sudo rm -rf /var/lib/opsdeck-relay
sudo systemctl daemon-reload
```
