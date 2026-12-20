#!/bin/bash
# 作者：Lethe；创建日期：2026-12-10。
# 复用 Go 部署工具的真实路径、备份、签名及原子发布校验，仅更新 Mac 桌面包。
set -euo pipefail
source "$(dirname "$0")/mac-env.sh"
server="${AUTOSHIP_DEPLOY_HOST:-10.0.0.10}"
port="${AUTOSHIP_DEPLOY_PORT:-22}"
ssh_user="${AUTOSHIP_DEPLOY_USER:-deploy}"
directory="${AUTOSHIP_DEPLOY_DIR:-/vol1/opsdeck/backend}"
signed=()
skip_build=false
plan=false
while [[ $# -gt 0 ]]; do
  case "$1" in
    --host|--port|--user|--directory)
      [[ $# -ge 2 && -n "$2" ]] || { echo "$1 缺少参数。" >&2; exit 1; }
      case "$1" in --host) server="$2";; --port) port="$2";; --user) ssh_user="$2";; --directory) directory="$2";; esac
      shift 2 ;;
    --signed) signed=(--signed); shift ;;
    --skip-build) skip_build=true; shift ;;
    --plan) plan=true; shift ;;
    --help)
      echo '用法：一键推送Mac.command [--host 地址] [--port 端口] [--user 账号] [--directory 后端目录] [--skip-build] [--plan] [--signed]'
      echo '默认发布公司内部安装包，无需 Apple 证书；--signed 可选启用 Apple 签名和公证。'
      exit 0 ;;
    *) echo "未知参数：$1" >&2; exit 1 ;;
  esac
done
if [[ "$plan" == true ]]; then
  echo "目标：${ssh_user}@${server}:${port}；后端目录：${directory}"
  echo '只构建并发布 Mac 通用 DMG/ZIP，不构建前后端或 Windows 包，不重启服务。'
  echo '需要原桌面更新私钥；默认内部发布无需 Apple 证书，客户端校验下载后手动覆盖安装。'
  echo '仅显示计划，没有下载工具、构建或连接服务器。'
  exit 0
fi
autoship_node
autoship_go
# 在联网或询问 SSH 密码之前，确认原更新密钥可用，绝不替换客户端信任公钥。
node -e 'require(process.argv[1]).ensureSigningKey()' "$AUTOSHIP_ROOT/scripts/release-tools.cjs"
if [[ "$skip_build" == false ]]; then
  node "$AUTOSHIP_ROOT/scripts/build-mac.cjs" --bundle ${signed[@]+"${signed[@]}"}
fi
archive="$AUTOSHIP_ROOT/dist/autoship-desktop-mac.tar.gz"
[[ -f "$archive" ]] || { echo '缺少 Mac 部署包，请先执行一键推送构建。' >&2; exit 1; }
node -e 'const fs=require("fs"),p=require("path"),c=require("crypto"),root=process.argv[1],r=JSON.parse(fs.readFileSync(p.join(root,".local/mac-bundle.json")));if(r.runtime!=="rust-tauri")throw Error("仅允许发布 Rust Mac 构建包，请重新构建");if(!r.signed&&r.installMode!=="manual")throw Error("旧内部包没有手动安装标记，请重新构建后推送");if(r.sha512!==c.createHash("sha512").update(fs.readFileSync(p.join(root,"dist/autoship-desktop-mac.tar.gz"))).digest("base64"))throw Error("部署包摘要与构建记录不符，请重新构建")' "$AUTOSHIP_ROOT"
echo "目标：$ssh_user@$server:$port"
echo "后端目录：$directory"
echo '范围：仅 Mac 桌面安装包和更新指针，保留 Windows 更新源，不重启业务服务。'
read -r -p '确认目标正确后输入 YES：' answer
[[ "$answer" == YES ]] || { echo '已取消，未连接服务器。'; exit 1; }
autoship_go
mkdir -p "$AUTOSHIP_ROOT/.local/bin"
(cd "$AUTOSHIP_ROOT"; go build -trimpath -o .local/bin/autoship-deploy ./cmd/deploy)
helper="$AUTOSHIP_ROOT/.local/bin/autoship-deploy"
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
trap 'unset AUTOSHIP_DEPLOY_SSH_PASSWORD' EXIT
"$helper" --host "$server" --port "$port" --user "$ssh_user" --fingerprint "$fingerprint" --bundle "$archive" --directory "$directory" --mode desktop --cleanup-images=false
