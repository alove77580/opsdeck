# 作者：Lethe；创建日期：2026-10-14。
# 由后端拼接到远端脚本；只解析部署资料，不执行项目的 auto.sh。
import copy, http.client, json, os, posixpath, re, shlex, socket, urllib.parse


def runtime_jar(container, run=None):
    cfg = container.get('Config') or {}
    bound = (cfg.get('Labels') or {}).get('io.autoship.image_jar_path', '')
    if isinstance(cfg.get('Entrypoint'), str) or isinstance(cfg.get('Cmd'), str):
        raise RuntimeError('容器启动参数格式不支持')
    tokens = (cfg.get('Entrypoint') or []) + (cfg.get('Cmd') or [])
    if tokens and posixpath.basename(tokens[0]) in ('sh', 'bash', 'dash', 'ash'):
        shell_command = next((i for i, arg in enumerate(tokens) if arg in ('-c', '-lc', '-ec')), None)
        if shell_command is not None and shell_command + 1 < len(tokens):
            tokens = shlex.split(tokens[shell_command + 1])
    values = {tokens[i + 1] for i, token in enumerate(tokens[:-1]) if token == '-jar'}
    if bound:
        values = {bound}
    if len(values) != 1 and run is not None and container.get('State', {}).get('Running'):
        # 启动入口为包装脚本时只读查看实际 Java 进程，且只接受可确定的绝对路径。
        process_values = set()
        for line in run(['docker', 'top', container['Id'], '-eo', 'args']).splitlines():
            process = shlex.split(line)
            if not process or not any(posixpath.basename(token) == 'java' for token in process):
                continue
            process_values.update(process[i + 1] for i, token in enumerate(process[:-1]) if token == '-jar' and process[i + 1].startswith('/'))
        values = process_values
    if len(values) != 1:
        raise RuntimeError('无法识别容器运行的 JAR，请绑定 io.autoship.image_jar_path')
    value = next(iter(values))
    env = dict(item.split('=', 1) for item in cfg.get('Env') or [] if '=' in item)
    value = re.sub(r'\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\$([A-Za-z_][A-Za-z0-9_]*)', lambda m: env.get(m[1] or m[2], m[0]), value)
    if not value.endswith('.jar') or any(ch in value for ch in '$\x00\r\n'):
        raise RuntimeError('容器 JAR 路径无法可靠确定')
    target = posixpath.normpath(posixpath.join(cfg.get('WorkingDir') or '/', value))
    if not target.startswith('/'):
        raise RuntimeError('容器 JAR 目标必须是绝对路径')
    return target


def validate_runtime(container, image_jar):
    host = container.get('HostConfig') or {}
    if (host.get('NetworkMode') or '').startswith('container:') or host.get('AutoRemove'):
        raise RuntimeError('共享其他容器网络或自动删除容器暂不支持自动发布')
    if host.get('VolumesFrom') or host.get('Links'):
        raise RuntimeError('容器依赖 volumes-from 或 links，需要单独适配')
    for mount in container.get('Mounts') or []:
        target = mount.get('Destination', '').rstrip('/') or '/'
        if image_jar == target or image_jar.startswith(target.rstrip('/') + '/'):
            raise RuntimeError('运行的 JAR 位于挂载目录，需单独适配文件挂载发布')
        if mount.get('Type') not in ('bind', 'volume', 'tmpfs'):
            raise RuntimeError('容器包含不支持的挂载类型')
        if any(option in ('z', 'Z') for option in mount.get('Mode', '').split(',')):
            raise RuntimeError('容器使用 SELinux 挂载重标记，需要单独适配')


def engine_connection(run):
    endpoint = os.environ.get('DOCKER_HOST')
    if not endpoint:
        endpoint = json.loads(run(['docker', 'context', 'inspect', '--format', '{{json .Endpoints.docker.Host}}']))
    if not endpoint.startswith('unix://'):
        raise RuntimeError('直接容器发布要求本机 Docker Unix Socket')

    class UnixConnection(http.client.HTTPConnection):
        def connect(self):
            self.sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
            self.sock.settimeout(self.timeout)
            self.sock.connect(endpoint[len('unix://'):])

    return UnixConnection('localhost', timeout=60)


def engine_request(path, body, run):
    conn = engine_connection(run)
    try:
        conn.request('POST', path, json.dumps(body), {'Content-Type': 'application/json'})
        response = conn.getresponse()
        data = response.read()
        if response.status >= 300:
            # Docker 原始错误可能携带业务配置，界面仅回显状态码。
            raise RuntimeError('Docker 容器操作失败，HTTP 状态：' + str(response.status))
        return json.loads(data) if data else {}
    finally:
        conn.close()


def endpoint_config(container):
    # 保留用户设置，排除自动分配的地址和运行时编号。
    return {name: {key: copy.deepcopy(value) for key, value in endpoint.items()
                   if key in ('IPAMConfig', 'Links', 'Aliases', 'DriverOpts', 'MacAddress') and value}
            for name, endpoint in (container.get('NetworkSettings', {}).get('Networks') or {}).items()}


def runtime_payload(container, image, jar, image_jar):
    validate_runtime(container, image_jar)
    cfg = copy.deepcopy(container['Config'])
    cfg['Image'] = image
    if cfg.get('Labels') is None:
        cfg['Labels'] = {}
    cfg['Labels'].update({'io.autoship.jar_path': jar, 'io.autoship.image_jar_path': image_jar, 'io.autoship.deploy_mode': 'runtime'})
    host = copy.deepcopy(container.get('HostConfig') or {})
    # 匿名卷绑定到现有卷，避免重建后出现空数据；端口、资源、日志等配置原样保留。
    mounts = []
    original_mounts = {m['Target']: m for m in host.get('Mounts') or []}
    for mount in container.get('Mounts') or []:
        target, kind = mount['Destination'], mount['Type']
        if kind == 'tmpfs':
            continue
        item = copy.deepcopy(original_mounts.get(target) or {})
        item.update({'Type': kind, 'Source': mount['Name'] if kind == 'volume' else mount['Source'], 'Target': target, 'ReadOnly': not mount.get('RW', True)})
        if kind == 'bind' and mount.get('Propagation'):
            item.setdefault('BindOptions', {})['Propagation'] = mount['Propagation']
        mounts.append(item)
    host['Binds'] = None
    host['Mounts'] = mounts + [copy.deepcopy(m) for m in host.get('Mounts') or [] if m['Type'] == 'tmpfs']
    cfg['HostConfig'] = host
    if host.get('NetworkMode') not in ('host', 'none'):
        cfg['NetworkingConfig'] = {'EndpointsConfig': endpoint_config(container)}
    return cfg


def detach_runtime(container, run):
    if (container.get('HostConfig') or {}).get('NetworkMode') in ('host', 'none'):
        return
    live = json.loads(run(['docker', 'inspect', container['Id']]))[0]
    for network in endpoint_config(live):
        engine_request('/networks/' + urllib.parse.quote(network, safe='') + '/disconnect', {'Container': container['Id'], 'Force': False}, run)


def attach_runtime(container, run):
    if (container.get('HostConfig') or {}).get('NetworkMode') in ('host', 'none'):
        return
    live = json.loads(run(['docker', 'inspect', container['Id']]))[0]
    attached = (live.get('NetworkSettings') or {}).get('Networks') or {}
    for network, config in endpoint_config(container).items():
        if network not in attached:
            engine_request('/networks/' + urllib.parse.quote(network, safe='') + '/connect', {'Container': container['Id'], 'EndpointConfig': config}, run)


def retain_runtime(container, backup_name, run):
    # 全部操作使用已核对的容器编号，保留停止的旧容器用于恢复。
    run(['docker', 'stop', container['Id']])
    run(['docker', 'rename', container['Id'], backup_name])
    detach_runtime(container, run)


def inspect_runtime_optional(identifier, run):
    # 先查询完整编号，区分容器不存在与 Docker 服务故障；不吞掉实际检查失败。
    ids = run(['docker', 'ps', '-aq', '--no-trunc', '--filter', 'id=' + identifier]).split()
    if identifier not in ids:
        return None
    return json.loads(run(['docker', 'inspect', identifier]))[0]


def restore_runtime(original, name, displaced_name, run, directory_mounts=None, jar_path='', fallback_original=False, image_jar=''):
    ids = run(['docker', 'ps', '-aq', '--filter', 'name=^/' + re.escape(name) + '$']).split()
    if ids:
        current = json.loads(run(['docker', 'inspect', ids[0]]))[0]
        if current['Id'] != original['Id']:
            retain_runtime(current, displaced_name, run)
    live = inspect_runtime_optional(original['Id'], run)
    missing = [m for m in directory_mounts or [] if live is None or not any(old.get('Type') == 'bind' and old.get('Destination') == m['target'] and old.get('Source') == m['source'] and (not old.get('RW', True)) == bool(m.get('readOnly')) for old in live.get('Mounts') or [])]
    if live is None or missing:
        # 正常发布后可清理停止的旧容器；恢复时使用已保存的完整配置及不可变镜像编号重建。
        if live is not None and live.get('Name', '').lstrip('/') == name:
            retain_runtime(live, displaced_name + '-original', run)
        jar_target = image_jar or runtime_jar(original, run)
        cfg = runtime_payload(original, original['Image'], jar_path or (original.get('Config', {}).get('Labels') or {}).get('io.autoship.jar_path', ''), jar_target)
        apply_runtime_mounts(cfg, directory_mounts)
        try:
            created = engine_request('/containers/create?name=' + urllib.parse.quote(name, safe=''), cfg, run)
            run(['docker', 'start', created['Id']])
            restored = json.loads(run(['docker', 'inspect', created['Id']]))[0]
            if not restored['State'].get('Running'):
                raise RuntimeError('旧版本重建后尚未运行')
            return
        except Exception:
            if not fallback_original or live is None:
                raise
            # 创建接口故障时仍可启动尚未清理的原容器；失败对象待服务恢复确认后再清理。
            ids = run(['docker', 'ps', '-aq', '--filter', 'name=^/' + re.escape(name) + '$']).split()
            if ids:
                failed = json.loads(run(['docker', 'inspect', ids[0]]))[0]
                if failed['Id'] != original['Id']:
                    retain_runtime(failed, displaced_name + '-mount-failed', run)
            globals().get('emit', lambda message: None)('新增映射未能生效，恢复保留的原容器；持久目录数据保留，请修复后重新发布')
    live = json.loads(run(['docker', 'inspect', original['Id']]))[0]
    if live.get('Name', '').lstrip('/') != name:
        run(['docker', 'rename', original['Id'], name])
    attach_runtime(original, run)
    run(['docker', 'start', original['Id']])
    live = json.loads(run(['docker', 'inspect', original['Id']]))[0]
    if not live['State'].get('Running'):
        raise RuntimeError('旧容器尚未恢复运行')
