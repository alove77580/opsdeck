// 作者：Lethe；创建日期：2026-10-15。
// 仅改写已识别的培训脚本批量入口，保留使用者现有的服务、端口和环境配置。
const originalBatch = "start_all() {\n  local jars\n  mapfile -t jars < <(resolve_jar_targets \"$@\")\n  mkdir -p \"$TMP_ROOT\"\n\n  local jar\n  for jar in \"${jars[@]}\"; do\n    start_one \"$jar\"\n  done\n}"
const optimizedBatch = [
  "start_all() {",
  "  # 先保护旧镜像并完成全部构建，再一次更新所选服务；构建失败时保留旧容器。",
  "  local parallel=__PARALLEL__ resolved jar service image build_dir old_image old_container stamp snapshot_dir pid failed=0",
  "  local -a jars=() services=() images=() build_dirs=() pids=()",
  "  local -A seen=()",
  "  resolved=\"$(resolve_jar_targets \"$@\")\" || fail \"目标解析失败\"",
  "  [[ -n \"$resolved\" ]] || fail \"没有可发布的 JAR\"",
  "  mapfile -t jars <<< \"$resolved\"",
  "  command -v flock >/dev/null 2>&1 || fail \"缺少 flock 命令，不能安全执行批量构建\"",
  "  mkdir -p \"$TMP_ROOT\"",
  "  exec 9>\"$TMP_ROOT/.autoship-batch.lock\"",
  "  flock -n 9 || fail \"已有批量发布正在执行\"",
  "  stamp=\"$(date +%Y%m%d%H%M%S)-$$\"",
  "  [[ ! -L \"$(pwd -P)/.autoship-batch-backups\" ]] || fail \"备份目录不能是软链接\"",
  "  mkdir -p -m 700 \"$(pwd -P)/.autoship-batch-backups\"",
  "  snapshot_dir=\"$(pwd -P)/.autoship-batch-backups/$stamp\"",
  "  mkdir -m 700 \"$snapshot_dir\"",
  "  cp \"$COMPOSE_FILE\" \"$snapshot_dir/compose.yml\"",
  "  chmod 600 \"$snapshot_dir/compose.yml\"",
  "  for jar in \"${jars[@]}\"; do",
  "    service=\"$(normalize_service \"$jar\")\"",
  "    is_known_service \"$service\" || fail \"未知服务: $service\"",
  "    [[ -z \"${seen[$service]:-}\" ]] || continue",
  "    seen[$service]=1",
  "    services+=(\"$service\")",
  "    image=\"$(image_name \"$service\")\"",
  "    images+=(\"$image\")",

  "    old_container=\"$(docker ps -aq --filter \"name=^/$service$\")\" || fail \"无法核对旧容器: $service\"",
  "    if [[ -n \"$old_container\" ]]; then",
  "      old_image=\"$(docker inspect --type container --format '{{.Image}}' \"$old_container\")\" || fail \"旧镜像核对失败: $service\"",
  "      docker tag \"$old_image\" \"autoship-script-backup/$service:$stamp\"",
  "      printf '%s %s\\n' \"$service\" \"$old_image\" >> \"$snapshot_dir/images.txt\"",
  "      chmod 600 \"$snapshot_dir/images.txt\"",
  "    fi",
  "    if [[ \"$service\" == \"ruoyi-school\" ]]; then ensure_school_runtime_image; fi",
  "    build_dir=\"$(prepare_build_context \"$jar\" \"$service\")\"",
  "    build_dirs+=(\"$build_dir\")",
  "    mkdir -p \"$DOCKER_ROOT/$service/logs\" \"$DOCKER_ROOT/skywalking/agent\"",
  "  done",
  "  info \"旧镜像及配置已保留：$snapshot_dir；并行构建数：$parallel\"",
  "  local index",
  "  for ((index=0; index<${#services[@]}; index++)); do",
  "    docker build -t \"${images[$index]}\" \"${build_dirs[$index]}\" &",
  "    pids+=(\"$!\")",
  "    if (( ${#pids[@]} >= parallel )); then",
  "      for pid in \"${pids[@]}\"; do wait \"$pid\" || failed=1; done",
  "      pids=()",
  "      [[ \"$failed\" -eq 0 ]] || fail \"部分镜像构建失败，未切换容器；请核对构建日志\"",
  "    fi",
  "  done",
  "  for pid in \"${pids[@]}\"; do wait \"$pid\" || failed=1; done",
  "  [[ \"$failed\" -eq 0 ]] || fail \"部分镜像构建失败，未切换容器；请核对构建日志\"",
  "  for service in \"${services[@]}\"; do remove_legacy_container \"$service\"; done",
  "  compose_exec up -d --no-deps --force-recreate \"${services[@]}\"",
  "  info \"所选服务批量更新完成；旧镜像保留，自定义脚本不执行自动回滚，请检查业务健康状态\"",
  "}"
].join('\n')
export function canOptimizeTrainingScript(content: string) {
  return content.replace(/\r\n/g, '\n').includes(originalBatch) && ['prepare_build_context() {', 'remove_legacy_container() {', 'ensure_school_runtime_image() {', 'compose_exec() {', 'is_known_service() {'].every(s => content.includes(s))
}
export function optimizeTrainingScript(content: string, parallel: number): string {
  if (!canOptimizeTrainingScript(content) || !Number.isInteger(parallel) || parallel < 1 || parallel > 8) throw new Error('当前内容不是支持的原版培训脚本，或并行数不在 1–8 范围内')
  return content.replace(/\r\n/g, '\n').replace(originalBatch, () => optimizedBatch.replace('__PARALLEL__', String(parallel)))
}
