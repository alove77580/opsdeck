# 作者：Lethe；创建日期：2026-12-24。
# 独立创建可被 OpsDeck 发现与后续「发布 JAR」管理的容器，不操作任何已有容器或服务。
import collections, fcntl, hashlib, json, os, posixpath, re, shlex, shutil, stat, subprocess, sys, threading, time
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
    if not log:
        r = subprocess.run(args, capture_output=True, text=True, timeout=1800)
        if r.returncode:
            raise RuntimeError('远端命令失败：' + args[0] + '，未回显可能含敏感配置的底层错误')
        return r.stdout
    # 持续排空构建输出，内存仅保留有限尾部；静默构建也定时报告，避免界面长时间无进展。
    tail = collections.deque(maxlen=40)
    with subprocess.Popen(args, stdout=subprocess.PIPE, stderr=subprocess.STDOUT) as proc:
        def drain():
            while True:
                chunk = proc.stdout.readline(4096)
                if not chunk:
                    break
                tail.append(chunk.decode('utf-8', errors='replace').rstrip()[:1000])
        reader = threading.Thread(target=drain, daemon=True)
        reader.start()
        deadline = time.monotonic() + 1800
        try:
            while proc.poll() is None:
                if time.monotonic() >= deadline:
                    raise RuntimeError('镜像构建或拉取超过 30 分钟，已停止本次命令')
                try:
                    proc.wait(timeout=15)
                except subprocess.TimeoutExpired:
                    emit('镜像构建或拉取仍在进行，请稍候')
        finally:
            if proc.poll() is None:
                proc.kill()
            proc.wait()
            reader.join()
        if proc.returncode:
            raise RuntimeError('远端命令失败：' + args[0] + '，未回显可能含敏感配置的构建输出')
    return ''


class CreatePaths:
    # 所有文件写入及失败回收都锚定已打开的父目录，逐级禁止跟随软链接。
    def __init__(self):
        self.handles, self.files, self.directories, self.bindings = [], [], [], []

    def directory(self, value, create=False, mode=0o755):
        if not value.startswith('/') or os.path.normpath(value) != value:
            raise RuntimeError('目录不是规范绝对路径')
        fd = os.open('/', os.O_RDONLY | os.O_DIRECTORY)
        self.handles.append(fd)
        for part in value.strip('/').split('/') if value != '/' else []:
            try:
                child = os.open(part, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=fd)
            except FileNotFoundError:
                if not create:
                    raise
                # 不接受并发创建成功的目录，避免把他人目录记为本次创建。
                os.mkdir(part, mode, dir_fd=fd)
                child = os.open(part, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=fd)
                self.directories.append((fd, part, os.fstat(child)))
            self.handles.append(child)
            fd = child
        self.bindings.append((value, fd))
        return fd

    def lock(self, fd, name):
        handle = os.open(name, os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600, dir_fd=fd)
        self.handles.append(handle)
        if not stat.S_ISREG(os.fstat(handle).st_mode):
            raise RuntimeError('项目锁不是普通文件')
        try:
            fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise RuntimeError('该目录或 JAR 项目正在创建或发布，请稍后重试') from None

    def verify(self):
        for value, fd in self.bindings:
            expected = os.fstat(fd)
            current = os.stat(value, follow_symlinks=False)
            if os.path.realpath(value) != value or (current.st_dev, current.st_ino) != (expected.st_dev, expected.st_ino):
                raise RuntimeError('目录在执行期间被替换，已停止操作：' + value)
        for fd, name, expected in self.files:
            current = os.stat(name, dir_fd=fd, follow_symlinks=False)
            if (current.st_dev, current.st_ino) != (expected.st_dev, expected.st_ino):
                raise RuntimeError('本次文件在执行期间被替换，已停止操作')

    def write(self, fd, name, mode, copy_from=None, data=None):
        handle = os.open(name, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, mode, dir_fd=fd)
        self.files.append((fd, name, os.fstat(handle)))
        with os.fdopen(handle, 'wb') as dst:
            if copy_from is not None:
                with open(os.dup(copy_from) if isinstance(copy_from, int) else copy_from, 'rb') as src:
                    src.seek(0)
                    shutil.copyfileobj(src, dst)
            else:
                dst.write(data)
            dst.flush()
            os.fsync(dst.fileno())

    def rollback(self):
        clean = True
        for fd, name, expected in reversed(self.files):
            try:
                current = os.stat(name, dir_fd=fd, follow_symlinks=False)
                if (current.st_dev, current.st_ino) != (expected.st_dev, expected.st_ino):
                    clean = False
                    continue
                os.unlink(name, dir_fd=fd)
            except FileNotFoundError:
                pass
            except OSError:
                clean = False
        for fd, name, expected in reversed(self.directories):
            try:
                current = os.stat(name, dir_fd=fd, follow_symlinks=False)
                if (current.st_dev, current.st_ino) == (expected.st_dev, expected.st_ino):
                    os.rmdir(name, dir_fd=fd)
            except OSError:
                # 目录内若已有应用数据或项目锁则保留，绝不递归删除。
                pass
        return clean

    def close(self):
        for fd in reversed(self.handles):
            os.close(fd)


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


def verify_sha256(path, expected):
    digest = hashlib.sha256()
    with open(os.dup(path) if isinstance(path, int) else path, 'rb') as stream:
        stream.seek(0)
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
    normalized = re.sub(r'[^a-z0-9]+', '-', name.lower()).strip('-')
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


def stage_location(p):
    if not TASK_ID_RE.fullmatch(p['taskId']) or not TASK_ID_RE.fullmatch(p['serverId']):
        raise RuntimeError('任务或服务器编号无效')
    root = p['stageRoot']
    check_safe_host_dir(root, '暂存根目录')
    check_site_overlap(root, p.get('sitePaths'))
    return os.path.join(root, p['serverId'], 'create-' + p['taskId'])


def prepare_create_stage(p):
    stage = stage_location(p)
    paths = CreatePaths()
    try:
        ancestor = p['stageRoot']
        while not os.path.exists(ancestor):
            ancestor = os.path.dirname(ancestor)
        if shutil.disk_usage(ancestor).free < p['required']:
            raise RuntimeError('暂存目录剩余空间不足')
        parent = paths.directory(os.path.dirname(stage), create=True, mode=0o700)
        os.mkdir(os.path.basename(stage), 0o700, dir_fd=parent)
        identity = os.stat(os.path.basename(stage), dir_fd=parent, follow_symlinks=False)
        print(json.dumps({'directory': stage, 'device': identity.st_dev, 'inode': identity.st_ino}), flush=True)
    finally:
        paths.close()


def cleanup_stage(p, expected=None):
    stage = stage_location(p)
    if p.get('stageDir') != stage:
        raise RuntimeError('暂存目录归属不一致')
    paths = CreatePaths()
    try:
        parent = paths.directory(os.path.dirname(stage))
        current = os.stat(os.path.basename(stage), dir_fd=parent, follow_symlinks=False)
        if not stat.S_ISDIR(current.st_mode) or (current.st_dev, current.st_ino) != (p['stageDevice'], p['stageInode']) or expected and (current.st_dev, current.st_ino) != (expected.st_dev, expected.st_ino):
            raise RuntimeError('暂存目录已被替换，保留供核对')
        if not shutil.rmtree.avoids_symlink_attacks:
            raise RuntimeError('当前系统不支持安全目录删除')
        shutil.rmtree(os.path.basename(stage), dir_fd=parent)
    except FileNotFoundError:
        pass
    finally:
        paths.close()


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
    created_image_id = ''
    stage_identity = None
    paths = CreatePaths()
    cleanup_failed = False
    create_attempted = False
    result_status = 'failed'

    try:
        if not TASK_ID_RE.fullmatch(task_id) or not TASK_ID_RE.fullmatch(server_id):
            raise RuntimeError('任务或服务器编号无效')
        if not CONTAINER_NAME_RE.fullmatch(name) or '-autoship-' in name:
            raise RuntimeError('容器名称无效或包含系统保留标识 -autoship-')
        if not IMAGE_REF_RE.fullmatch(base_image) or base_image == 'scratch' or _business_image(base_image):
            raise RuntimeError('基础镜像无效或命中保留前缀')
        if not image_jar.startswith('/') or not image_jar.endswith('.jar') or posixpath.normpath(image_jar) != image_jar or any(ch in image_jar for ch in ' \t\x00\r\n$"\\\''):
            raise RuntimeError('镜像内 JAR 路径无效')
        if any(ch.isspace() or ord(ch) < 32 or ord(ch) == 127 for ch in image_jar):
            raise RuntimeError('镜像内 JAR 路径不能包含空白或控制字符')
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
            if not isinstance(arg, str) or not arg or arg == '-jar' or any(ch in arg for ch in '\x00\r\n\x0b\x0c\x1c\x1d\x1e\x85\u2028\u2029$`|&;<>'):
                raise RuntimeError('JVM 参数包含不安全字符')

        if stage_dir != stage_location(p) or not os.path.isdir(stage_dir) or os.path.realpath(stage_dir) != stage_dir:
            raise RuntimeError('暂存目录无效或包含软链接')
        stage_fd = paths.directory(stage_dir)
        stage_identity = os.fstat(stage_fd)
        if (stage_identity.st_dev, stage_identity.st_ino) != (p['stageDevice'], p['stageInode']):
            stage_identity = None
            raise RuntimeError('上传暂存目录已被替换，保留现场供核对')
        artifact = os.path.join(stage_dir, 'artifact')
        artifact_fd = os.open('artifact', os.O_RDONLY | os.O_NOFOLLOW, dir_fd=stage_fd)
        paths.handles.append(artifact_fd)
        if not stat.S_ISREG(os.fstat(artifact_fd).st_mode) or os.fstat(artifact_fd).st_size != p['size']:
            raise RuntimeError('未找到已上传的 JAR 安装包')
        verify_sha256(artifact_fd, p['sha256'])
        emit('参数与安装包 SHA-256 校验通过')

        endpoint = os.environ.get('DOCKER_HOST') or json.loads(command(['docker', 'context', 'inspect', '--format', '{{json .Endpoints.docker.Host}}']))
        if not endpoint.startswith('unix://') or not os.access(endpoint[7:], os.R_OK | os.W_OK):
            raise RuntimeError('无法访问本机 Docker Unix Socket，请检查 SSH 账号权限')

        check_container_absent(name)
        check_network(network)
        check_safe_host_dir(deploy_dir, '部署目录')
        check_site_overlap(deploy_dir, site_paths)
        if paths_overlap(deploy_dir, p['stageRoot']):
            raise RuntimeError('部署目录不能与暂存或备份根目录重叠')

        jar_path = os.path.join(deploy_dir, name + '.jar')
        dockerfile_path = os.path.join(deploy_dir, 'Dockerfile')
        if os.path.lexists(jar_path):
            raise RuntimeError('部署目录已存在同名 JAR，请更换容器名或部署目录：' + jar_path)
        if os.path.lexists(dockerfile_path):
            raise RuntimeError('部署目录已存在 Dockerfile，为避免覆盖原有配方已停止：' + dockerfile_path)

        # 校验挂载目录与部署目录、镜像内 JAR 不冲突
        for i, m in enumerate(mounts):
            check_safe_host_dir(m['source'], '宿主挂载目录')
            check_site_overlap(m['source'], site_paths)
            check_mapping_paths(m, jar_path, image_jar, stage_dir)
            if paths_overlap(m['source'], p['stageRoot']):
                raise RuntimeError('宿主挂载目录不能与暂存或备份根目录重叠')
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
        deploy_fd = paths.directory(deploy_dir, create=True)
        paths.lock(deploy_fd, '.' + name + '.jar.autoship-deploy.lock')
        paths.lock(deploy_fd, '.' + name + '.autoship-container.lock')
        if os.path.realpath(deploy_dir) != deploy_dir:
            raise RuntimeError('创建后的部署目录包含软链接')

        paths.write(deploy_fd, os.path.basename(jar_path), 0o644, copy_from=artifact_fd)
        recipe_bytes = recipe.encode('utf-8')
        paths.write(deploy_fd, 'Dockerfile', 0o644, data=recipe_bytes)

        recipe_sha = hashlib.sha256(recipe_bytes).hexdigest()
        plan.update({
            'source': dockerfile_path,
            'sourceKind': 'dockerfile',
            'sourceSHA256': recipe_sha,
            'strategy': BUILD_STRATEGY,
        })
        repo = build_repo_name(name)
        image_tag = repo + ':' + task_id
        if command(['docker', 'image', 'ls', '-q', '--filter', 'reference=' + image_tag]).strip():
            raise RuntimeError('本次镜像标签已存在，禁止覆盖已有镜像')

        build_dir = os.path.join(stage_dir, 'build')
        os.mkdir('build', 0o700, dir_fd=stage_fd)
        build_fd = paths.directory(build_dir)
        paths.write(build_fd, 'Dockerfile', 0o600, data=plan['dockerfile'].encode('utf-8'))
        paths.write(build_fd, 'app.jar', 0o644, copy_from=artifact_fd)

        labels = image_build_labels(plan)
        labels.update({
            'io.autoship.create_task': task_id,
            'io.autoship.create_server': server_id,
            'io.autoship.deploy_mode': 'runtime',
            'io.autoship.jar_path': jar_path,
            'io.autoship.image_jar_path': image_jar,
            'io.autoship.image_repository': repo,
        })
        build_args = ['docker', 'build']
        for key, value in labels.items():
            build_args.extend(['--label', key + '=' + value])
        emit('开始构建镜像：' + image_tag)
        paths.verify()
        created_image_tag = image_tag
        command(build_args + ['-t', image_tag, build_dir], True)
        created_image_id = json.loads(command(['docker', 'image', 'inspect', image_tag]))[0]['Id']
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
            created_source = False
            if not os.path.isdir(source):
                if not initialize:
                    raise RuntimeError('宿主挂载目录不存在，请先创建或勾选允许自动创建：' + source)
                paths.directory(source, create=True, mode=0o700)
                created_source = True
            else:
                paths.directory(source)
            if not read_only:
                # 现有目录的权限保持原样；自动授权仅用于本次独占创建的目录。
                probe_writable(probe_live, {'type': 'bind', 'source': source, 'target': target, 'readOnly': False}, target, command, repair=created_source)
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
            'Image': verified['imageID'],
            'Labels': labels,
            'HostConfig': host_config,
        }
        if network not in ('host', 'none'):
            payload_body['NetworkingConfig'] = {'EndpointsConfig': {network: {}}}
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
        paths.verify()
        create_attempted = True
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
        result_status = 'succeeded'
    except Exception as error:
        emit('创建容器失败：' + str(error))
        # 仅清理本次明确创建的资源，不碰触任何原有容器、镜像标签、数据卷或用户文件。
        if create_attempted and not created_container_id:
            cleanup_failed = True
            emit('未收到创建容器编号，远端可能已创建；保留镜像、JAR 与目录供核对')
        if created_container_id:
            try:
                live = inspect_runtime_optional(created_container_id, command)
                if live is not None and (live['Id'] != created_container_id or live.get('Name', '').lstrip('/') != name):
                    raise RuntimeError('本次容器的编号或名称已变化')
                if live is not None and live['Id'] == created_container_id and live.get('Name', '').lstrip('/') == name:
                    if live.get('State', {}).get('Running'):
                        command(['docker', 'stop', '--timeout', '15', created_container_id])
                    command(['docker', 'rm', '--', created_container_id])
                    emit('已清理本次创建的失败容器：' + created_container_id[:12])
            except Exception as clean_err:
                cleanup_failed = True
                emit('失败容器未能自动清理，请人工核对：' + created_container_id[:12] + '（' + str(clean_err) + '）')
        if created_image_tag and not cleanup_failed:
            try:
                if command(['docker', 'image', 'ls', '-q', '--filter', 'reference=' + created_image_tag]).strip():
                    current = json.loads(command(['docker', 'image', 'inspect', created_image_tag]))[0]
                    owned_labels = (current.get('Config') or {}).get('Labels') or {}
                    if owned_labels.get('io.autoship.create_task') != task_id or owned_labels.get('io.autoship.create_server') != server_id or created_image_id and current['Id'] != created_image_id:
                        raise RuntimeError('镜像标签归属已变化')
                    command(['docker', 'image', 'rm', '--', created_image_tag])
            except Exception:
                cleanup_failed = True
                emit('本次构建的临时镜像标签未能自动清理：' + created_image_tag)
        if not cleanup_failed and not paths.rollback():
            cleanup_failed = True
        result_status = 'interrupted' if cleanup_failed else 'failed'
    finally:
        paths.close()
        if stage_identity is not None:
            try:
                cleanup_stage(p, stage_identity)
            except Exception:
                emit('暂存目录未能安全清理，已保留供核对')
                result_status = 'interrupted'
    print(json.dumps({'status': result_status}), flush=True)


if __name__ == '__main__':
    params = json.load(sys.stdin)
    if params.get('action') == 'prepare':
        prepare_create_stage(params)
    elif params.get('action') == 'cleanup':
        cleanup_stage(params)
    else:
        run_create(params)
