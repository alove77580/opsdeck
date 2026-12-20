#!/bin/sh
# 作者：Lethe；创建日期：2026-12-20。
set -eu

base=/opt/autoship
root="${AUTOSHIP_DATA_DIR:-/data}/updates"

# 老部署和商业部署保留原来的只读程序挂载方式。
if [ "${AUTOSHIP_PRIVATE_UPDATES:-0}" != 1 ]; then
  exec "$base/autoship"
fi
[ ! -L "$root" ] || { echo '更新目录不允许符号链接' >&2; exit 1; }
mkdir -p "$root/releases" "$root/staging"
export AUTOSHIP_UPDATE_ROOT="$root" AUTOSHIP_UPDATE_MANAGED=1

switch_link() {
  rm -f "$root/$1.next"
  ln -s "$2" "$root/$1.next"
  mv -Tf "$root/$1.next" "$root/$1"
}

# 引导版本先完整复制到独立临时目录，再一次性发布。
if [ ! -L "$root/current" ]; then
  seed="$root/releases/bootstrap-$$"
  mkdir "$seed"
  cp "$base/autoship" "$seed/autoship"
  cp -R "$base/web" "$seed/web"
  for name in release-version.json changelog.json; do
    if [ -f "$base/$name" ]; then cp "$base/$name" "$seed/$name"; fi
  done
  switch_link current "$seed"
fi

rollback() {
  if [ -L "$root/previous" ]; then
    switch_link current "$(readlink "$root/previous")"
  fi
  printf '%s\n' '新版本启动失败，已自动恢复上一版本。请检查容器日志后重新下载。' > "$root/rollback-error"
  rm -f "$root/rollback-required" "$root/pending-apply" "$root/pending.json"
}

# 意外断电或容器在启动验证期间退出，下次启动先恢复完整旧目录。
if [ -f "$root/rollback-required" ]; then rollback; fi
candidate=0
if [ -f "$root/pending-apply" ]; then
  version="$(cat "$root/pending-apply")"
  case "$version" in ''|*[!0-9A-Za-z.-]*|.*|*..*) echo '待应用版本无效' >&2; exit 1;; esac
  next="$root/staging/$version/payload"
  if [ ! -x "$next/autoship" ] || [ ! -f "$next/web/index.html" ]; then
    echo '待应用程序不完整' >&2
    exit 1
  fi
  switch_link previous "$(readlink "$root/current")"
  touch "$root/rollback-required"
  rm -f "$root/pending-apply" "$root/rollback-error"
  switch_link current "$next"
  candidate=1
fi

pid=''
terminate() {
  trap - TERM INT
  if [ -n "$pid" ]; then kill -TERM "$pid" 2>/dev/null || true; wait "$pid" || true; fi
  exit 0
}
trap terminate TERM INT
start() {
  run="$(readlink -f "$root/current")"
  export AUTOSHIP_WEB_DIR="$run/web"
  "$run/autoship" &
  pid=$!
}
start
if [ "$candidate" = 1 ]; then
  attempts=0
  healthy=0
  # 连续十次就绪探测，防止进程刚启动即崩溃；最多等待九十秒。
  while [ "$attempts" -lt 90 ]; do
    if ! kill -0 "$pid" 2>/dev/null; then break; fi
    health="$(wget -q -T 1 -O - "${AUTOSHIP_UPDATE_HEALTH_URL:-http://127.0.0.1:8088/healthz}" 2>/dev/null || true)"
    if printf '%s' "$health" | grep -Fq "\"version\":\"$version\""; then
      healthy=$((healthy + 1))
    else healthy=0
    fi
    if [ "$healthy" -ge 10 ]; then break; fi
    attempts=$((attempts + 1))
    sleep 1
  done
  if [ "$healthy" -lt 10 ]; then
    kill -TERM "$pid" 2>/dev/null || true
    # 限制失败进程停机时间，避免回滚永久等待。
    n=0
    while kill -0 "$pid" 2>/dev/null && [ "$n" -lt 30 ]; do sleep 1; n=$((n + 1)); done
    kill -KILL "$pid" 2>/dev/null || true
    wait "$pid" || true
    rollback
    start
  else
    rm -f "$root/rollback-required" "$root/pending.json"
  fi
fi
set +e
wait "$pid"
code=$?
exit "$code"
