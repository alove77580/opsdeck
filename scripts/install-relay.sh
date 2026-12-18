#!/usr/bin/env bash
# 作者：Lethe；创建日期：2026-12-18。
# 云舵官方中继节点一键安装脚本（支持 Linux x86_64 / ARM64 + systemd）。
set -euo pipefail

CONTROL="https://opsdeck.itzkb.cn"
NODE_ID=""
TOKEN=""
HOST=""
PORT="18443"
TARGET_SNI="opsdeck.itzkb.cn"
UPSTREAM="opsdeck.itzkb.cn:443"
QUOTA_GB="0"
RESET_DAY="1"
BIN_PATH="/usr/local/bin/opsdeck-relay"
STATE_DIR="/var/lib/opsdeck-relay"
SERVICE_FILE="/etc/systemd/system/opsdeck-relay.service"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --control) CONTROL="$2"; shift 2 ;;
    --node-id) NODE_ID="$2"; shift 2 ;;
    --token) TOKEN="$2"; shift 2 ;;
    --host) HOST="$2"; shift 2 ;;
    --port) PORT="$2"; shift 2 ;;
    --target-sni) TARGET_SNI="$2"; shift 2 ;;
    --upstream) UPSTREAM="$2"; shift 2 ;;
    --quota-gb) QUOTA_GB="$2"; shift 2 ;;
    --reset-day) RESET_DAY="$2"; shift 2 ;;
    *) echo "未知参数：$1" >&2; exit 1 ;;
  esac
done

if [[ -z "$NODE_ID" || -z "$TOKEN" ]]; then
  echo "缺少必要参数 --node-id 或 --token" >&2
  exit 1
fi

ARCH="$(uname -m)"
case "$ARCH" in
  x86_64|amd64) GOARCH="amd64" ;;
  aarch64|arm64) GOARCH="arm64" ;;
  *) echo "暂不支持的架构：$ARCH" >&2; exit 1 ;;
esac

mkdir -p "$STATE_DIR"

if [[ ! -x "$BIN_PATH" ]]; then
  echo "正在准备 opsdeck-relay（linux/${GOARCH}）..."
  DOWNLOAD_URL="https://github.com/alove77580/opsdeck/releases/download/relay-latest/opsdeck-relay-linux-${GOARCH}"
  PROXY_URL="https://gh-proxy.com/${DOWNLOAD_URL}"
  if ! curl -fsSL "$PROXY_URL" -o "${BIN_PATH}.tmp" 2>/dev/null; then
    curl -fsSL "$DOWNLOAD_URL" -o "${BIN_PATH}.tmp"
  fi
  chmod +x "${BIN_PATH}.tmp"
  mv "${BIN_PATH}.tmp" "$BIN_PATH"
fi

cat > /etc/opsdeck-relay.env <<EOF
OPSDECK_RELAY_CONTROL=${CONTROL}
OPSDECK_RELAY_NODE_ID=${NODE_ID}
OPSDECK_RELAY_TOKEN=${TOKEN}
OPSDECK_RELAY_HOST=${HOST}
EOF
chmod 600 /etc/opsdeck-relay.env

cat > "$SERVICE_FILE" <<EOF
[Unit]
Description=OpsDeck Official TLS Passthrough Relay
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
EnvironmentFile=/etc/opsdeck-relay.env
ExecStart=${BIN_PATH} -port ${PORT} -target-sni ${TARGET_SNI} -upstream ${UPSTREAM} -quota-gb ${QUOTA_GB} -reset-day ${RESET_DAY} -state-file ${STATE_DIR}/state.json
Restart=always
RestartSec=3
LimitNOFILE=65535

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable --now opsdeck-relay
echo "云舵中继节点（${NODE_ID}）已启动，监听端口 ${PORT}（仅透传 SNI=${TARGET_SNI}）。"
