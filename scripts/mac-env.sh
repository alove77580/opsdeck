#!/bin/bash
# 作者：Lethe；创建日期：2026-12-10。
# 仅在项目 .local 中准备工具，不修改系统或 shell 配置。
set -euo pipefail
AUTOSHIP_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
[[ "$(uname -s)" == Darwin ]] || { echo '此脚本仅支持 macOS。' >&2; exit 1; }
case "$(uname -m)" in
  arm64) AUTOSHIP_ARCH=arm64 ;;
  x86_64) AUTOSHIP_ARCH=x64 ;;
  *) echo '不支持当前处理器。' >&2; exit 1 ;;
esac

autoship_node() {
  local version=24.24.0 archive="node-v24.24.0-darwin-$AUTOSHIP_ARCH.tar.gz"
  local tools="$AUTOSHIP_ROOT/.local/tools" staging
  if ! command -v node >/dev/null || ! node -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>22 || a===22&&b>=12 ? 0:1)' || ! command -v npm >/dev/null; then
    if [[ ! -x "$tools/node-v$version-darwin-$AUTOSHIP_ARCH/bin/node" ]]; then
      mkdir -p "$tools"
      (
      staging="$(mktemp -d "$tools/node-download.XXXXXX")"
      trap 'rm -rf "$staging"' EXIT
      echo "准备项目专用 Node.js ${version}（${AUTOSHIP_ARCH}）…"
      curl --fail --location --retry 3 "https://nodejs.org/dist/v$version/$archive" -o "$staging/$archive"
      curl --fail --location --retry 3 "https://nodejs.org/dist/v$version/SHASUMS256.txt" -o "$staging/SHASUMS256.txt"
      (cd "$staging"; awk -v file="$archive" '$2==file' SHASUMS256.txt > checksum; test -s checksum; shasum -a 256 -c checksum)
      tar -xzf "$staging/$archive" -C "$tools"
      )
    fi
    export PATH="$tools/node-v$version-darwin-$AUTOSHIP_ARCH/bin:$PATH"
  fi
}

autoship_go() {
  # 仅作用于本次构建进程，可由调用者指定其他模块代理；仍校验 go.sum。
  export GOPROXY="${GOPROXY:-https://goproxy.cn,direct}"
  local arch="$AUTOSHIP_ARCH" version=1.26.0 tools="$AUTOSHIP_ROOT/.local/tools" staging archive
  [[ "$arch" != x64 ]] || arch=amd64
  if ! command -v go >/dev/null; then
    if [[ ! -x "$tools/go/bin/go" ]]; then
      mkdir -p "$tools"
      (
      staging="$(mktemp -d "$tools/go-download.XXXXXX")"
      trap 'rm -rf "$staging"' EXIT
      archive="go$version.darwin-$arch.tar.gz"
      curl --fail --location --retry 3 "https://go.dev/dl/$archive" -o "$staging/$archive"
      curl --fail --location --retry 3 'https://go.dev/dl/?mode=json&include=all' -o "$staging/releases.json"
      node -e 'const fs=require("fs"),[json,name,out]=process.argv.slice(1);const item=JSON.parse(fs.readFileSync(json)).flatMap(v=>v.files).find(f=>f.filename===name);if(!item)throw Error("未找到 Go 官方校验值");fs.writeFileSync(out,item.sha256+"  "+name+"\n")' "$staging/releases.json" "$archive" "$staging/checksum"
      (cd "$staging"; shasum -a 256 -c checksum)
      tar -xzf "$staging/$archive" -C "$tools"
      )
    fi
    export PATH="$tools/go/bin:$PATH"
  fi
}
