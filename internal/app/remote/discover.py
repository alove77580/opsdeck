# 作者：Lethe；创建日期：2026-10-12。
import os, sys, json, re, subprocess, shutil
from pathlib import Path

p = json.load(sys.stdin)
warnings = []
raw_jar_dirs = p.get('jarDirs')
if raw_jar_dirs is None:
    raw_jar_dirs = [p['jarDir']] if p.get('jarDir') else []
jar_dirs = list(dict.fromkeys(d for d in raw_jar_dirs if d))
for directory in jar_dirs:
    if not os.path.isdir(directory):
        warnings.append('JAR 目录不存在或不可访问：' + directory)

allowed_site_roots = [str(x).strip() for x in (p.get('allowedSiteRoots') or []) if str(x).strip()]
manual_sites = p.get('manualSites') or []
extra_backup_dirs = [str(x).strip() for x in (p.get('extraBackupDirs') or []) if str(x).strip()]

environment, web_bins = probe_environment()


def dockerfile_jars(directory, image_jar):
    recipe = Path(directory) / 'Dockerfile'
    if not image_jar or not recipe.is_file():
        return []
    # 从本地 Dockerfile 的源文件与镜像目标关系识别带版本号的 JAR，不执行构建脚本。
    content = recipe.read_text(errors='replace').replace('\\\n', ' ')
    work, variables, candidates = '/', {}, []
    for line in content.splitlines():
        parts = line.strip().split(None, 1)
        if not parts:
            continue
        instruction, value = parts[0], parts[1] if len(parts) > 1 else ''
        instruction = instruction.upper()
        if instruction == 'ARG' and '=' in value:
            key, default = value.split('=', 1)
            variables[key.strip()] = default.strip().strip('\"\'')
        value = re.sub(r'\$\{(\w+)\}|\$(\w+)', lambda m: variables.get(m[1] or m[2], m[0]), value)
        if instruction == 'WORKDIR' and '$' not in value:
            work = posixpath.normpath(posixpath.join(work, value.strip()))
        if instruction not in ('ADD', 'COPY') or '--from' in value:
            continue
        try:
            # --chown 等参数不改变文件对应关系；多阶段复制不用于推断源 JAR。
            value = re.sub(r'^(?:--[\w-]+=[^\s]+\s+)+', '', value)
            parts = json.loads(value) if value.startswith('[') else shlex.split(value)
        except Exception:
            continue
        if len(parts) != 2 or not parts[0].endswith('.jar') or '$' in value:
            continue
        source, dest = parts
        if dest.endswith('/'):
            dest += posixpath.basename(source)
        if posixpath.normpath(posixpath.join(work, dest)) != image_jar:
            continue
        # 只接受配置目录内的普通源文件，不通过外部路径或通配符猜测。
        if source.startswith('/') or '..' in source.split('/') or any(ch in source for ch in '*?['):
            continue
        candidates.append(os.path.join(directory, source))
    return candidates


def find_jar(labels, name, image_jar=''):
    # 显式绑定优先；同名文件跨项目冲突时禁止猜测，防止发布到错误项目。
    if labels.get('io.autoship.jar_path'):
        return labels['io.autoship.jar_path'], ''
    names = list(dict.fromkeys([name + '.jar'] + ([posixpath.basename(image_jar)] if image_jar else [])))
    candidates = [os.path.join(directory, filename) for directory in jar_dirs for filename in names]
    for directory in jar_dirs:
        candidates.extend(dockerfile_jars(directory, image_jar))
    candidates = list(dict.fromkeys(os.path.normpath(candidate) for candidate in candidates))
    matches = [candidate for candidate in candidates if os.path.isfile(candidate)]
    if len(matches) > 1:
        return '', '多个项目目录存在同名 JAR，请用 io.autoship.jar_path 标签绑定完整路径：' + '、'.join(matches)
    if matches:
        return matches[0], ''
    return '', '未在配置的 JAR 目录找到同名文件：' + name + '.jar'


def run(args):
    r = subprocess.run(args, capture_output=True, text=True, timeout=35)
    if r.returncode:
        raise RuntimeError('无法读取 Docker，请检查账号权限和 Docker 服务')
    return r.stdout


containers, sites, images = [], [], []
all_containers = []
if environment.get('dockerAvailable'):
    try:
        ids = run(['docker', 'ps', '-aq']).split()
        if ids:
            all_containers = json.loads(run(['docker', 'inspect'] + ids))
        for line in run(['docker', 'image', 'ls', '--format', '{{json .}}']).splitlines():
            if not line.strip():
                continue
            x = json.loads(line)
            images.append({k: x.get(k, '') for k in ['ID', 'Repository', 'Tag', 'Size']})
    except Exception as e:
        warnings.append(str(e))
else:
    status = environment.get('dockerStatus')
    if status == 'no_permission':
        warnings.append('检测到 Docker 已安装，但当前账号无访问权限，已跳过容器与镜像发现，继续探测宿主机站点')
    elif status == 'stopped':
        warnings.append('检测到 Docker 已安装但服务未启动，已跳过容器与镜像发现，继续探测宿主机站点')
    else:
        warnings.append('未检测到可用的 Docker 服务或无访问权限，已跳过容器与镜像发现，继续探测宿主机站点')

for x in all_containers:
    cfg = x.get('Config', {})
    labels = cfg.get('Labels') or {}
    name = x['Name'].lstrip('/')
    files = labels.get('com.docker.compose.project.config_files', '').split(',')
    compose = files[0] if len(files) == 1 else ''
    service = labels.get('com.docker.compose.service', '')
    work = labels.get('com.docker.compose.project.working_dir', '')
    image_jar, runtime_problem = '', ''
    try:
        image_jar = runtime_jar(x, run)
        validate_runtime(x, image_jar)
    except Exception as e:
        runtime_problem = str(e)
    jar, jar_problem = find_jar(labels, name, image_jar)
    recipe = labels.get('io.autoship.dockerfile_path', os.path.join(work, service, 'Dockerfile'))
    reason = ''
    mode = 'runtime'
    build_plan = {}
    if jar_problem:
        reason = jar_problem
    elif not os.path.isabs(jar) or not os.path.isfile(jar):
        reason = '绑定的 JAR 路径不是绝对路径，或文件不存在'
    elif os.path.realpath(jar) != os.path.abspath(jar):
        reason = 'JAR 路径含软链接，需先绑定独立发布路径'
    elif runtime_problem:
        reason = runtime_problem
    else:
        try:
            build_plan = resolve_image_build(x, jar, image_jar, recipe, p.get('scriptPaths'))
            # 有完整 Compose 时继续只重建指定服务；脚本配方使用当前容器快照，绝不执行 auto.sh。
            if compose and service and labels.get('com.docker.compose.project') and os.path.isfile(compose) and build_plan['sourceKind'] == 'dockerfile' and labels.get('io.autoship.deploy_mode') != 'runtime':
                mode = 'compose'
            recipe = build_plan['source'] if build_plan['sourceKind'] == 'dockerfile' else ''
        except Exception as error:
            reason = str(error)
    if re.search(r'-autoship-(?:old|failed|before-rollback|rollback-failed)-[0-9a-f]{32}(?:-(?:original|mount-failed))?$', name):
        reason = 'OpsDeck 保留的旧容器，仅用于恢复'
    log_dirs = [m['Source'] for m in x.get('Mounts', []) if m.get('Type') == 'bind' and m.get('Destination', '').rstrip('/').endswith('/logs')]
    containers.append({'id': x['Id'], 'name': name, 'image': cfg.get('Image', ''), 'state': x['State']['Status'], 'health': x['State'].get('Health', {}).get('Status', ''), 'composeFile': compose, 'project': labels.get('com.docker.compose.project', ''), 'service': service, 'jarPath': jar, 'dockerfile': recipe, 'buildSource': build_plan.get('source', ''), 'buildSourceKind': build_plan.get('sourceKind', ''), 'buildSourceSHA256': build_plan.get('sourceSHA256', ''), 'deployMode': mode, 'imageJarPath': image_jar, 'deployable': not bool(reason), 'reason': reason, 'logDirs': log_dirs, 'mounts': [{'source': m.get('Source', m.get('Name', '')), 'target': m.get('Destination', ''), 'type': m.get('Type', ''), 'readOnly': not m.get('RW', True)} for m in x.get('Mounts', [])]})

used_site_ids = set()
container_sites = probe_container_nginx_sites(all_containers, allowed_site_roots, used_site_ids, warnings)
environment['containerWebDetected'] = bool(container_sites) or any(
    any(token in (c.get('Config', {}).get('Image', '') or '').lower() for token in ('nginx', 'openresty', 'caddy', 'traefik'))
    for c in all_containers
)
sites.extend(container_sites)
sites.extend(probe_host_nginx_sites(web_bins, allowed_site_roots, used_site_ids, warnings))
sites.extend(probe_manual_sites(manual_sites, allowed_site_roots, used_site_ids))

for s in sites:
    group = [a for a in sites if a['realPath'] == s['realPath']]
    main = next((a['name'] for a in group if not a['link']), '')
    s['primary'] = main or '外部目录'
    s['shared'] = sorted(a['name'] for a in group)

backups = []
suggested = [p.get('backupDir', '')]
suggested.extend(extra_backup_dirs)
if os.path.isdir('/opt/1panel'):
    suggested.append('/opt/1panel/backups/autoship')
for directory in jar_dirs:
    if os.path.isdir(directory):
        suggested.append(os.path.join(directory, '.autoship-backups'))
suggested.append(os.path.expanduser('~/.local/share/autoship/backups'))
for candidate in suggested:
    if not candidate or not os.path.isabs(candidate):
        continue
    real = os.path.realpath(candidate)
    if real.startswith('/tmp/') or real.startswith('/var/tmp/') or real in ['/', '/tmp', '/var/tmp']:
        continue
    if any(real == s['realPath'] or real.startswith(s['realPath'].rstrip('/') + '/') for s in sites):
        continue
    parent = real
    while not os.path.exists(parent):
        parent = os.path.dirname(parent)
    if not os.path.isdir(parent) or not os.access(parent, os.W_OK | os.X_OK):
        continue
    if real not in [b['path'] for b in backups]:
        backups.append({'path': real, 'free': shutil.disk_usage(parent).free, 'reason': '服务器指定目录' if candidate == p.get('backupDir') else '持久目录、可写且位于网站发布范围之外'})
if not backups:
    warnings.append('未找到合适备份目录，请配置持久化备份位置')
resources = {'cpuCores': os.cpu_count() or 1, 'memoryTotal': 0, 'memoryAvailable': 0}
try:
    memory = {}
    for line in Path('/proc/meminfo').read_text().splitlines():
        key, value = line.split(':', 1)
        memory[key] = int(value.strip().split()[0]) * 1024
    resources['memoryTotal'] = memory.get('MemTotal', 0)
    resources['memoryAvailable'] = memory.get('MemAvailable', 0)
except (OSError, ValueError, IndexError):
    warnings.append('无法读取服务器可用内存，自动 JAR 并发降为 1；可在服务器设置中手动指定')
# SSH 登录脚本可能输出提示，使用边界标记区分完整发现数据与提示文本。
print('AUTOSHIP_DISCOVERY_BEGIN')
print(json.dumps({'environment': environment, 'sites': sites, 'containers': containers, 'images': images, 'backups': backups, 'warnings': warnings, 'resources': resources}, ensure_ascii=False))
print('AUTOSHIP_DISCOVERY_END')
