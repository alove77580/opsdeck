#!/bin/bash
# 作者：Lethe；创建日期：2026-12-10。
# 复用现有插件签名和 Go 部署器，仅更新目标服务器的插件市场。
set -euo pipefail
source "$(dirname "$0")/mac-env.sh"
server="${AUTOSHIP_DEPLOY_HOST:-10.0.0.10}"
port="${AUTOSHIP_DEPLOY_PORT:-22}"
ssh_user="${AUTOSHIP_DEPLOY_USER:-deploy}"
directory="${AUTOSHIP_DEPLOY_DIR:-/vol1/opsdeck/backend}"
plugin=auto
channel=stable
withdraw=false
plan=false
while [[ $# -gt 0 ]]; do
  case "$1" in
    --host|--port|--user|--directory|--plugin|--channel)
      [[ $# -ge 2 && -n "$2" ]] || { echo "$1 缺少参数。" >&2; exit 1; }
      case "$1" in
        --host) server="$2";; --port) port="$2";; --user) ssh_user="$2";;
        --directory) directory="$2";; --plugin) plugin="$2";; --channel) channel="$2";;
      esac
      shift 2 ;;
    --withdraw) withdraw=true; shift ;;
    --plan) plan=true; shift ;;
    --help)
      echo '用法：一键推送插件Mac.command [--plugin 插件目录名] [--channel stable|beta] [--host 地址] [--port 端口] [--user 账号] [--directory 后端目录] [--withdraw] [--plan]'
      echo '默认列出目标服务器的插件差异，可选择编号或推送全部推荐项；--plugin 可直接指定插件。'
      echo '复用原插件签名私钥；SSH 密码只在本次进程使用，不保存。'
      exit 0 ;;
    *) echo "未知参数：$1" >&2; exit 1 ;;
  esac
done
[[ "$plugin" =~ ^[a-z][a-z0-9.-]{0,99}$ ]] || { echo '插件目录名无效。' >&2; exit 1; }
[[ "$channel" == stable || "$channel" == beta ]] || { echo '发布通道必须为 stable 或 beta。' >&2; exit 1; }
[[ "$port" =~ ^[0-9]{1,5}$ ]] && (( 10#$port >= 1 && 10#$port <= 65535 )) || { echo 'SSH 端口无效。' >&2; exit 1; }
[[ "$withdraw" == false || "$plugin" != auto ]] || { echo '撤回时必须通过 --plugin 指定一个插件。' >&2; exit 1; }
[[ -n "$server" && -n "$ssh_user" && "$directory" == /vol1/* ]] || { echo '请填写 SSH 地址、账号及 /vol1 下的独立后端目录。' >&2; exit 1; }
echo "目标：${ssh_user}@${server}:${port}；后端目录：${directory}"
echo "插件：${plugin}；通道：${channel}；撤回：${withdraw}"
echo '仅推送插件市场；对比目标目录并验签，内容变化时递增插件补丁版本，一致则跳过。'
echo '不构建桌面安装包、前后端，不重启服务。'
if [[ "$plan" == true ]]; then
  echo '仅显示计划，没有下载工具、构建、读取密码或连接服务器。'
  exit 0
fi
autoship_node
node -e 'require(process.argv[1]).keys()' "$AUTOSHIP_ROOT/scripts/plugin-tools-v2.cjs"
read -r -p '确认目标正确后输入 YES：' answer
[[ "$answer" == YES ]] || { echo '已取消，未连接服务器。'; exit 1; }
mkdir -p "$AUTOSHIP_ROOT/.local"
lock="$AUTOSHIP_ROOT/.local/mac-plugin-push.lock"
mkdir "$lock" 2>/dev/null || { echo '已有 Mac 插件推送正在进行；如上次被强制终止，请核对后移除 .local/mac-plugin-push.lock 空目录。' >&2; exit 1; }
temporary=''
cleanup() {
  unset AUTOSHIP_DEPLOY_SSH_PASSWORD
  if [[ -n "$temporary" && "$temporary" == "$AUTOSHIP_ROOT/.local/plugin-push."* && ! -L "$temporary" ]]; then rm -rf "$temporary"; fi
  rmdir "$lock"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
temporary="$(mktemp -d "$AUTOSHIP_ROOT/.local/plugin-push.XXXXXX")"
autoship_go
go_arch="$AUTOSHIP_ARCH"
[[ "$go_arch" != x64 ]] || go_arch=amd64
(cd "$AUTOSHIP_ROOT"; GOOS=darwin GOARCH="$go_arch" go build -trimpath -o "$temporary/autoship-deploy" ./cmd/deploy)
helper="$temporary/autoship-deploy"
fingerprint="$("$helper" --host "$server" --port "$port" --probe)"
identity="$(printf '%s:%s' "$server" "$port" | shasum -a 256 | awk '{print $1}')"
mkdir -p "$AUTOSHIP_ROOT/.local/mac-hosts"
known="$AUTOSHIP_ROOT/.local/mac-hosts/$identity"
if [[ -f "$known" ]]; then
  [[ "$(cat "$known")" == "$fingerprint" ]] || { echo 'SSH 主机指纹发生变化，停止认证和推送。' >&2; exit 1; }
else
  echo "SSH 主机指纹：$fingerprint"
  read -r -p '与管理员核对后输入 YES 保存并继续：' answer
  [[ "$answer" == YES ]] || exit 1
  (umask 077; printf '%s\n' "$fingerprint" > "$known")
fi
if [[ -z "${AUTOSHIP_DEPLOY_SSH_PASSWORD:-}" ]]; then
  read -r -s -p '请输入飞牛 SSH 密码（不保存）：' AUTOSHIP_DEPLOY_SSH_PASSWORD
  printf '\n'
fi
[[ -n "$AUTOSHIP_DEPLOY_SSH_PASSWORD" ]] || { echo 'SSH 密码不能为空。' >&2; exit 1; }
export AUTOSHIP_DEPLOY_SSH_PASSWORD
node "$AUTOSHIP_ROOT/scripts/mac-plugins.cjs" "$helper" "$temporary" "$server" "$port" "$ssh_user" "$directory" "$fingerprint" "$plugin" "$channel" "$withdraw"
