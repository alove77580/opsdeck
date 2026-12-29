# 作者：Lethe；创建日期：2026-10-26。
# 仅用于只读解析测试，不执行任何部署命令。
#!/usr/bin/env bash
set -Eeuo pipefail

APP_VERSION="${APP_VERSION:-2.5.3}"
IMAGE_PREFIX="${IMAGE_PREFIX:-ruoyi}"
DOCKER_ROOT="${DOCKER_ROOT:-/docker}"
JAVA_OPTS="${JAVA_OPTS:-}"

BASE_IMAGE="${BASE_IMAGE:-bellsoft/liberica-openjdk-rocky:17.0.16-cds}"
SCHOOL_RUNTIME_VERSION="${SCHOOL_RUNTIME_VERSION:-rocky9-v1}"
SCHOOL_RUNTIME_IMAGE="${SCHOOL_RUNTIME_IMAGE:-${IMAGE_PREFIX}/ruoyi-school-runtime:${SCHOOL_RUNTIME_VERSION}}"
TMP_ROOT="${TMPDIR:-/tmp}/ruoyi-auto-deploy"
COMPOSE_PROJECT="${COMPOSE_PROJECT:-ruoyi}"
COMPOSE_FILE="$TMP_ROOT/docker-compose.yml"
COMPOSE_CMD=()

declare -A PORTS=(
  [ruoyi-gateway]="8181"
  [ruoyi-auth]="9210"
  [ruoyi-system]="9201"
  [ruoyi-admin]="9202"
  [ruoyi-school]="9203"
  [ruoyi-resource]="9204"
  [ruoyi-workflow]="9205"
  [ruoyi-job]="9206"
  [ruoyi-gen]="8202"
  [ruoyi-monitor]="9100"
  [ruoyi-snailjob-server]="8810 17898"
  [ruoyi-seata-server]="7091 8091"
)

declare -A WORKDIRS=(
  [ruoyi-gateway]="/ruoyi/gateway"
  [ruoyi-auth]="/ruoyi/auth"
  [ruoyi-system]="/ruoyi/system"
  [ruoyi-admin]="/ruoyi/admin"
  [ruoyi-school]="/ruoyi/school"
  [ruoyi-resource]="/ruoyi/resource"
  [ruoyi-workflow]="/ruoyi/workflow"
  [ruoyi-job]="/ruoyi/job"
  [ruoyi-gen]="/ruoyi/gen"
  [ruoyi-monitor]="/ruoyi/monitor"
  [ruoyi-snailjob-server]="/ruoyi/snailjob"
  [ruoyi-seata-server]="/ruoyi/seata-server"
)

declare -A LOG_DIRS=(
  [ruoyi-gateway]="/ruoyi/gateway/logs"
  [ruoyi-auth]="/ruoyi/auth/logs"
  [ruoyi-system]="/ruoyi/system/logs"
  [ruoyi-admin]="/ruoyi/admin/logs"
  [ruoyi-school]="/ruoyi/school/logs"
  [ruoyi-resource]="/ruoyi/resource/logs"
  [ruoyi-workflow]="/ruoyi/workflow/logs"
  [ruoyi-job]="/ruoyi/job/logs"
  [ruoyi-gen]="/ruoyi/gen/logs"
  [ruoyi-monitor]="/ruoyi/monitor/logs"
  [ruoyi-snailjob-server]="/ruoyi/snailjob/logs"
  [ruoyi-seata-server]="/ruoyi/seata-server/logs"
)

write_dockerfile() {
  local service="$1"
  local build_dir="$2"
  local workdir log_dir port_list first_port base_image

  workdir="$(container_workdir "$service")"
  log_dir="$(container_log_dir "$service")"
  port_list="${PORTS[$service]:-}"
  first_port="${port_list%% *}"
  base_image="$BASE_IMAGE"
  if [[ "$service" == "ruoyi-school" ]]; then
    base_image="$SCHOOL_RUNTIME_IMAGE"
  fi

  {
    printf 'FROM %s\n' "$base_image"
    printf 'LABEL maintainer="auto.sh"\n'
    printf 'RUN mkdir -p %s /ruoyi/skywalking/agent\n' "$log_dir"
    printf 'WORKDIR %s\n' "$workdir"
    printf 'ENV TZ=Asia/Shanghai LANG=C.UTF-8 LC_ALL=C.UTF-8 JAVA_OPTS=""\n'
    if [[ -n "$first_port" ]]; then
      printf 'ENV SERVER_PORT=%s\n' "$first_port"
    fi
    if [[ "$service" == "ruoyi-job" ]]; then
      printf 'ENV SNAIL_PORT=29203\n'
    fi
    local port
    for port in $port_list; do
      printf 'EXPOSE %s\n' "$port"
    done
    printf 'ADD ./app.jar ./app.jar\n'
    printf 'SHELL ["/bin/bash", "-c"]\n'
    if [[ -n "$first_port" ]]; then
      printf 'ENTRYPOINT java -Djava.security.egd=file:/dev/./urandom -Dserver.port=${SERVER_PORT} '
      if [[ "$service" == "ruoyi-job" ]]; then
        printf '%s' '-Dsnail-job.port=${SNAIL_PORT} '
      fi
      printf '%s\n' '-XX:+HeapDumpOnOutOfMemoryError -XX:+UseZGC ${JAVA_OPTS} -jar app.jar'
    else
      printf 'ENTRYPOINT java -Djava.security.egd=file:/dev/./urandom ${JAVA_OPTS} -jar app.jar\n'
    fi
  } > "$build_dir/Dockerfile"
}

prepare_build_context() {
  local jar="$1"
  local service="$2"
  local build_dir="$TMP_ROOT/$service"

  rm -rf "$build_dir"
  mkdir -p "$build_dir"
  cp "$jar" "$build_dir/app.jar"
  write_dockerfile "$service" "$build_dir"

  printf '%s\n' "$build_dir"
}
