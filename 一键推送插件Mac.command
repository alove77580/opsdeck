#!/bin/bash
# 作者：Lethe；创建日期：2026-12-10。
set -euo pipefail
cd "$(dirname "$0")"
if bash scripts/deploy-plugins-mac.sh "$@"; then
  exit 0
else
  result=$?
  if [[ -t 0 ]]; then read -r -p '推送未完成，按回车关闭窗口…' answer; fi
  exit "$result"
fi
