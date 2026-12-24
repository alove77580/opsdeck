# 作者：Lethe；创建日期：2026-12-24。
# 独立创建可被 OpsDeck 发现与后续「发布 JAR」管理的容器，不操作任何已有容器或服务。
import hashlib, json, os, posixpath, re, shlex, shutil, subprocess, sys
from pathlib import Path


SYSTEM_ROOTS = ('/proc', '/sys', '/dev', '/etc', '/bin', '/sbin', '/usr', '/boot', '/run', '/var/run')
CONTAINER_NAME_RE = re.compile(r'^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$')
IMAGE_REF_RE = re.compile(r'^[A-Za-z0-9][A-Za-z0-9._/:@-]{0,255}$')
NETWORK_NAME_RE = re.compile(r'^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$')
ENV_KEY_RE = re.compile(r'^[A-Za-z_][A-Za-z0-9_]{0,127}$')
TASK_ID_RE = re.compile(r'^[a-f0-9]{32}$')


def emit(message):
    print(json.dumps({'message': message}, ensure_ascii=False), flush=True)


def command(args, log=False):
    r = subprocess.run(args, capture_output=True, text=True, timeout=600)
    if log:
        for line in (r.stdout + r.stderr).splitlines()[-40:]:
            emit(line[:1000])
    if r.returncode:
        detail = (r.stderr or r.stdout or '').strip().splitlines()
        hint = detail[-1][:300] if detail else '未返回具体错误'
        raise RuntimeError('远端命令失败：' + args[0] + '（' + hint + '）')
    return r.stdout


def check_safe_host_dir(value, label, check_exists=False):
    if not isinstance(value, str) or not os.path.isabs(value) or value in ('/', '/tmp', '/var/tmp'):
        raise RuntimeError(label + '必须是安全的绝对路径')
    if os.path.normpath(value) != value or any(ch in value for ch in '\\\x00\r\n:,$'):
        raise RuntimeError(label + '包含非法字符或未规范化路径')
    if value.startswith(('/tmp/', '/var/tmp/')) or any(value == root or value.startswith(root + '/') for root in SYSTEM_ROOTS):
        raise RuntimeError(label + '不能位于系统目录或临时目录')
    # 逐级向上找到第一个已存在祖先，防止在软链接目录下创建文件。
    ancestor = value
    while not os.path.lexists(ancestor):
        parent = os.path.dirname(ancestor)
        if parent == ancestor:
            raise RuntimeError(label + '父目录无效')
        ancestor = parent
    if os.path.islink(ancestor) or os.path.realpath(ancestor) != ancestor:
        raise RuntimeError(label + '或上级目录包含软链接，已拒绝操作')
    if check_exists and not os.path.isdir(value):
        raise RuntimeError(label + '不存在或不是普通目录')
    if os.path.lexists(value) and not os.path.isdir(value):
        raise RuntimeError(label + '已存在但不是普通目录')


def check_site_overlap(target, site_paths):
    for site in site_paths or []:
        if not isinstance(site, str) or not site:
            continue
        clean = os.path.normpath(site)
        if paths_overlap(target, clean):
            raise RuntimeError('部署目录不能与已有网站目录重叠：' + clean)


def write_new_file(path, mode, copy_from=None, data=None):
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, 'O_NOFOLLOW', 0), mode)
    with os.fdopen(fd, 'wb') as dst:
        if copy_from is not None:
            with open(copy_from, 'rb') as src:
                shutil.copyfileobj(src, dst)
        elif data is not None:
            dst.write(data)
        dst.flush()
        os.fsync(dst.fileno())


def verify_sha256(path, expected):
    digest = hashlib.sha256()
    with open(path, 'rb') as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b''):
            digest.update(chunk)
    if digest.hexdigest() != expected:
        raise RuntimeError('上传 JAR 文件校验不一致，已停止创建')


def check_container_absent(name):
    ids = command(['docker', 'ps', '-aq', '--filter', 'name=^/' + re.escape(name) + '$']).split()
    if ids:
        raise RuntimeError('服务器已存在同名容器，请更换容器名称：' + name)


def check_network(network):
    if network.startswith('container:') or not NETWORK_NAME_RE.fullmatch(network):
        raise RuntimeError('网络名称无效或不支持共享其他容器网络')
    try:
        info = json.loads(command(['docker', 'network', 'inspect', network]))
    except RuntimeError:
        raise RuntimeError('指定的 Docker 网络不存在：' + network)
    if not isinstance(info, list) or len(info) != 1:
        raise RuntimeError('无法唯一确认指定的 Docker 网络：' + network)


def build_dockerfile(base_image, image_jar, jvm_args, ports):
    workdir = posixpath.dirname(image_jar) or '/'
    lines = [
        'FROM ' + base_image,
        'WORKDIR ' + workdir,
        'ENV TZ=Asia/Shanghai LANG=C.UTF-8 LC_ALL=C.UTF-8',
        'COPY ["app.jar", ' + json.dumps(image_jar) + ']',
    ]
    seen_ports = set()
    for port in ports or []:
        cport = int(port['containerPort'])
        proto = port.get('protocol', 'tcp')
        key = f'{cport}/{proto}'
        if key not in seen_ports:
            seen_ports.add(key)
            lines.append('EXPOSE ' + key)
    entrypoint = ['java'] + list(jvm_args or []) + ['-jar', image_jar]
    lines.append('ENTRYPOINT ' + json.dumps(entrypoint, ensure_ascii=False))
    return '\n'.join(lines) + '\n'


def build_repo_name(name):
    normalized = re.sub(r'[^a-z0-9._-]+', '-', name.lower()).strip('._-')
    if not normalized:
        normalized = 'jar-app'
    repo = 'local/' + normalized
    if _business_image(repo):
        raise RuntimeError('镜像仓库名命中保留前缀')
    return repo


def ensure_local_or_pull(base_image, pull_missing):
    try:
        command(['docker', 'image', 'inspect', base_image])
        emit('已命中服务器本地基础镜像：' + base_image)
        return
    except RuntimeError:
        if not pull_missing:
            raise RuntimeError('服务器本地未找到基础镜像：' + base_image + '（未开启自动拉取，请先选择本地镜像或开启拉取）')
        emit('服务器本地未找到基础镜像，开始拉取：' + base_image)


def build_port_config(ports, network):
    if network == 'host' or not ports:
        return {}, {}
    exposed = {}
    bindings = {}
    for item in ports:
        cport = int(item['containerPort'])
        hport = int(item['hostPort'])
        proto = item.get('protocol', 'tcp')
        host_ip = str(item.get('hostIp') or '').strip()
        if not (1 <= cport <= 65535 and 1 <= hport <= 65535) or proto not in ('tcp', 'udp'):
            raise RuntimeError('端口映射参数无效')
        key = f'{cport}/{proto}'
        exposed[key] = {}
        bindings.setdefault(key, []).append({'HostIp': host_ip, 'HostPort': str(hport)})
    return exposed, bindings


def cleanup_stage(stage_dir):
    if stage_dir and os.path.isdir(stage_dir) and not os.path.islink(stage_dir):
        shutil.rmtree(stage_dir, ignore_errors=True)


def run_create(p):
    task_id = p['taskId']
    server_id = p['serverId']
    stage_dir = p['stageDir']
    name = p['name']
    base_image = p['baseImage']
    pull_missing = bool(p.get('pullMissing'))
    deploy_dir = p['deployDir']
    image_jar = p['imageJarPath']
    network = p['network']
    ports = p.get('ports') or []
    mounts = p.get('mounts') or []
    env_items = p.get('env') or []
    jvm_args = p.get('jvmArgs') or []
    restart_policy = p.get('restartPolicy') or 'unless-stopped'
    healthcheck = str(p.get('healthcheck') or '').strip()
    site_paths = p.get('sitePaths') or []

    created_container_id = ''
    created_image_tag = ''
    created_files = []
    created_deploy_dir = False
    created_mount_dirs = []
    cleanup_failed = False

    try:
        if not TASK_ID_RE.fullmatch(task_id) or not TASK_ID_RE.fullmatch(server_id):
            raise RuntimeError('任务或服务器编号无效')
        if not CONTAINER_NAME_RE.fullmatch(name) or '-autoship-' in name:
            raise RuntimeError('容器名称无效或包含系统保留标识 -autoship-')
        if not IMAGE_REF_RE.fullmatch(base_image) or base_image == 'scratch' or _business_image(base_image):
            raise RuntimeError('基础镜像无效或命中保留前缀')
        if not image_jar.startswith('/') or not image_jar.endswith('.jar') or posixpath.normpath(image_jar) != image_jar or any(ch in image_jar for ch in ' \t\x00\r\n$"\\\''):
            raise RuntimeError('镜像内 JAR 路径无效')
        if restart_policy not in ('unless-stopped', 'always', 'on-failure', 'no'):
            raise RuntimeError('重启策略无效')
        if any(ch in healthcheck for ch in '\x00\r\n'):
            raise RuntimeError('健康检查命令不能包含换行或空字符')
        for item in env_items:
            key = str(item.get('key') or '')
            val = str(item.get('value') or '')
            if not ENV_KEY_RE.fullmatch(key) or any(ch in val for ch in '\x00\r\n'):
                raise RuntimeError('环境变量名称或取值无效：' + key)
        for arg in jvm_args:
            if not isinstance(arg, str) or not arg or any(ch in arg for ch in '\x00\r\n$`|&;<>'):
                raise RuntimeError('JVM 参数包含不安全字符')

        if not os.path.isabs(stage_dir) or not os.path.isdir(stage_dir) or os.path.realpath(stage_dir) != stage_dir:
            raise RuntimeError('暂存目录无效或包含软链接')
        artifact = os.path.join(stage_dir, 'artifact')
        if not os.path.isfile(artifact) or os.path.islink(artifact):
            raise RuntimeError('未找到已上传的 JAR 安装包')
        verify_sha256(artifact, p['sha256'])
        emit('参数与安装包 SHA-256 校验通过')

        endpoint = os.environ.get('DOCKER_HOST') or json.loads(command(['docker', 'context', 'inspect', '--format', '{{json .Endpoints.docker.Host}}']))
        if not endpoint.startswith('unix://') or not os.access(endpoint[7:], os.R_OK | os.W_OK):
            raise RuntimeError('无法访问本机 Docker Unix Socket，请检查 SSH 账号权限')

        check_container_absent(name)
        check_network(network)
        check_safe_host_dir(deploy_dir, '部署目录')
        check_site_overlap(deploy_dir, site_paths)

        jar_path = os.path.join(deploy_dir, name + '.jar')
        dockerfile_path = os.path.join(deploy_dir, 'Dockerfile')
        if os.path.lexists(jar_path):
            raise RuntimeError('部署目录已存在同名 JAR，请更换容器名或部署目录：' + jar_path)
        if os.path.lexists(dockerfile_path):
            raise RuntimeError('部署目录已存在 Dockerfile，为避免覆盖原有配方已停止：' + dockerfile_path)

        # 校验挂载目录与部署目录、镜像内 JAR 不冲突
        for i, m in enumerate(mounts):
            check_mapping_paths(m, jar_path, image_jar, stage_dir)
            if paths_overlap(m['source'], deploy_dir):
                raise RuntimeError('宿主挂载目录不能与部署目录重叠：' + m['source'])
            if any(paths_overlap(m['target'], old['target']) or paths_overlap(m['source'], old['source']) for old in mounts[:i]):
                raise RuntimeError('目录挂载存在重复或父子覆盖关系')

        # 空间检查：部署目录磁盘与 Docker 根目录
        deploy_parent = deploy_dir
        while not os.path.exists(deploy_parent):
            deploy_parent = os.path.dirname(deploy_parent)
        size = int(p.get('size') or os.path.getsize(artifact))
        margin = 64 * 1024 * 1024
        if shutil.disk_usage(deploy_parent).free < size + margin:
            raise RuntimeError('部署目录所在磁盘剩余空间不足')

        # 先生成标准单阶段 Dockerfile 并用现有 image_build.py 自检
        recipe = build_dockerfile(base_image, image_jar, jvm_args, ports)
        plan = _dockerfile_plan(recipe, image_jar)
        ensure_local_or_pull(base_image, pull_missing)
        plan = prepare_image_build(plan, {'Image': ''}, command, stage_dir, emit)

        docker_root = command(['docker', 'info', '--format', '{{.DockerRootDir}}']).strip()
        if shutil.disk_usage(docker_root).free < plan['baseSize'] + size * 3 + margin:
            raise RuntimeError('Docker 镜像存储空间不足')

        # 写入部署目录中的固定 JAR 与原始 Dockerfile
        if not os.path.exists(deploy_dir):
            os.makedirs(deploy_dir, mode=0o755, exist_ok=True)
            created_deploy_dir = True
        if os.path.realpath(deploy_dir) != deploy_dir:
            raise RuntimeError('创建后的部署目录包含软链接')

        write_new_file(jar_path, 0o644, copy_from=artifact)
        created_files.append(jar_path)
        recipe_bytes = recipe.encode('utf-8')
        write_new_file(dockerfile_path, 0o644, data=recipe_bytes)
        created_files.append(dockerfile_path)

        recipe_sha = hashlib.sha256(recipe_bytes).hexdigest()
        plan.update({
            'source': dockerfile_path,
            'sourceKind': 'dockerfile',
            'sourceSHA256': recipe_sha,
            'strategy': BUILD_STRATEGY,
        })
        repo = build_repo_name(name)
        image_tag = repo + ':' + task_id

        build_dir = os.path.join(stage_dir, 'build')
        os.mkdir(build_dir, 0o700)
        Path(os.path.join(build_dir, 'Dockerfile')).write_text(plan['dockerfile'], encoding='utf-8')
        command(['cp', '--', jar_path, os.path.join(build_dir, 'app.jar')])
        os.chmod(os.path.join(build_dir, 'app.jar'), 0o644)

        labels = image_build_labels(plan)
        labels.update({
            'io.autoship.deploy_mode': 'runtime',
            'io.autoship.jar_path': jar_path,
            'io.autoship.image_jar_path': image_jar,
            'io.autoship.image_repository': repo,
        })
        build_args = ['docker', 'build']
        for key, value in labels.items():
            build_args.extend(['--label', key + '=' + value])
        emit('开始构建镜像：' + image_tag)
        command(build_args + ['-t', image_tag, build_dir], True)
        created_image_tag = image_tag
        verified = verify_image_build(plan, image_tag, command)
        emit('镜像构建并校验通过，共 ' + str(verified['layerCount']) + ' 层，' + str(round(verified['size'] / 1024 / 1024, 2)) + ' MiB')

        # 检查并按需初始化挂载目录（使用新镜像真实运行用户做隔离写入检查）
        mount_specs = []
        probe_live = {'Image': verified['imageID'], 'Config': {}, 'HostConfig': {}}
        for item in mounts:
            source = item['source']
            target = item['target']
            read_only = bool(item.get('readOnly'))
            initialize = bool(item.get('initialize')) and not read_only
            if not os.path.isdir(source):
                if not initialize:
                    raise RuntimeError('宿主挂载目录不存在，请先创建或勾选允许自动创建：' + source)
                parent = os.path.dirname(source)
                os.makedirs(parent, mode=0o755, exist_ok=True)
                if os.path.realpath(parent) != parent:
                    raise RuntimeError('宿主挂载父目录包含软链接：' + parent)
                os.mkdir(source, 0o700)
                created_mount_dirs.append(source)
            if not read_only:
                probe_writable(probe_live, {'type': 'bind', 'source': source, 'target': target, 'readOnly': False}, target, command, repair=initialize)
            mount_specs.append({'Type': 'bind', 'Source': source, 'Target': target, 'ReadOnly': read_only})

        # 构造 Docker Engine 创建容器载荷
        exposed_ports, port_bindings = build_port_config(ports, network)
        restart_cfg = {'Name': restart_policy}
        if restart_policy == 'on-failure':
            restart_cfg['MaximumRetryCount'] = 3

        host_config = {
            'NetworkMode': network,
            'RestartPolicy': restart_cfg,
            'AutoRemove': False,
        }
        if port_bindings:
            host_config['PortBindings'] = port_bindings
        if mount_specs:
            host_config['Mounts'] = mount_specs

        env_list = [f"{item['key']}={item['value']}" for item in env_items]
        payload_body = {
            'Image': image_tag,
            'Labels': labels,
            'HostConfig': host_config,
        }
        if env_list:
            payload_body['Env'] = env_list
        if exposed_ports:
            payload_body['ExposedPorts'] = exposed_ports
        if healthcheck:
            payload_body['Healthcheck'] = {
                'Test': ['CMD-SHELL', healthcheck],
                'Interval': 30 * 10**9,
                'Timeout': 10 * 10**9,
                'Retries': 3,
                'StartPeriod': 30 * 10**9,
            }

        emit('开始创建并启动容器：' + name)
        created = engine_request('/containers/create?name=' + urllib.parse.quote(name, safe=''), payload_body, command)
        created_container_id = created['Id']
        command(['docker', 'start', created_container_id])

        emit('容器已启动，正在持续观察运行状态（至少 60 秒，最长等待 180 秒）')
        checked = wait_runtime_ready(name, command, expected_image=verified['imageID'], expected_id=created_container_id, reject_restarts=True)
        health_status = ((checked.get('State') or {}).get('Health') or {}).get('Status', '')
        if health_status == 'healthy':
            emit('应用就绪检查通过：Docker healthy；创建完成')
        else:
            emit('未配置 Docker 健康检查：容器已持续稳定运行，业务未验证')
        emit('容器创建成功：' + name + '（' + created_container_id[:12] + '）；JAR 路径：' + jar_path + '；后续可直接使用「发布 JAR」更新')
        print(json.dumps({'status': 'succeeded'}), flush=True)
    except Exception as error:
        emit('创建容器失败：' + str(error))
        # 仅清理本次明确创建的资源，不碰触任何原有容器、镜像标签、数据卷或用户文件。
        if created_container_id:
            try:
                live = inspect_runtime_optional(created_container_id, command)
                if live is not None and live['Id'] == created_container_id and live.get('Name', '').lstrip('/') == name:
                    if live.get('State', {}).get('Running'):
                        command(['docker', 'stop', '--timeout', '15', created_container_id])
                    command(['docker', 'rm', '--', created_container_id])
                    emit('已清理本次创建的失败容器：' + created_container_id[:12])
            except Exception as clean_err:
                cleanup_failed = True
                emit('失败容器未能自动清理，请人工核对：' + created_container_id[:12] + '（' + str(clean_err) + '）')
        if created_image_tag:
            try:
                command(['docker', 'image', 'rm', '--', created_image_tag])
            except Exception:
                emit('本次构建的临时镜像标签未能自动清理：' + created_image_tag)
        for path in reversed(created_files):
            try:
                if os.path.lexists(path) and not os.path.islink(path):
                    os.unlink(path)
            except Exception:
                cleanup_failed = True
        if created_deploy_dir and os.path.isdir(deploy_dir) and not os.path.islink(deploy_dir):
            try:
                os.rmdir(deploy_dir)
            except OSError:
                pass
        for path in reversed(created_mount_dirs):
            try:
                if os.path.isdir(path) and not os.path.islink(path):
                    os.rmdir(path)
            except OSError:
                pass
        print(json.dumps({'status': 'interrupted' if cleanup_failed else 'failed'}), flush=True)
    finally:
        cleanup_stage(stage_dir)


run_create(json.load(sys.stdin))
