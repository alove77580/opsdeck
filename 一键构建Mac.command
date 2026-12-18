#!/bin/bash
# 作者：Lethe；创建日期：2026-12-10。
set -euo pipefail
cd "$(dirname "$0")"
source scripts/mac-env.sh
autoship_node
autoship_go
node scripts/build-mac.cjs "$@"
