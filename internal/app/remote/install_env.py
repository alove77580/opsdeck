# 作者：Lethe；创建日期：2026-12-27。
# 白名单服务器运行环境安装与修复脚本：不接受任意 Shell 字符串，不使用 shell=True，不覆盖已有站点配置，不执行全项目重启。
import json, os, re, shutil, subprocess, sys, tempfile, urllib.request
from pathlib import Path

VALID_ACTIONS = ('docker_start', 'docker_group', 'docker', 'compose', 'nginx', 'openresty')
VALID_MIRRORS = ('official', 'aliyun', 'tuna')
MIN_DOCKER_DISK_BYTES = 2 * 1024 * 1024 * 1024
MIN_WEB_DISK_BYTES = 300 * 1024 * 1024

DOCKER_REPO_BASES = {
    'official': 'https://download.docker.com/linux',
    'aliyun': 'https://mirrors.aliyun.com/docker-ce/linux',
    'tuna': 'https://mirrors.tuna.tsinghua.edu.cn/docker-ce/linux',
}


def emit(message):
    print(json.dumps({'message': message}, ensure_ascii=False), flush=True)


def finish(status):
    print(json.dumps({'status': status}, ensure_ascii=False), flush=True)


def is_root():
    euid_fn = getattr(os, 'geteuid', None)
    return bool(euid_fn() == 0) if euid_fn else False


def sudo_prefix():
    if is_root():
        return []
    if not shutil.which('sudo'):
        raise RuntimeError('当前账号非 root，且系统未安装 sudo，无法自动安装；请改用复制命令人工执行')
    check = subprocess.run(['sudo', '-n', 'true'], capture_output=True, text=True, timeout=10)
    if check.returncode != 0:
        raise RuntimeError('当前账号非 root 且未配置免密 sudo，无法非交互自动安装；请改用复制命令人工执行')
    return ['sudo', '-n']


def read_os_release():
    fields = {}
    os_release = Path('/etc/os-release')
    if os_release.is_file():
        for line in os_release.read_text(errors='replace').splitlines():
            line = line.strip()
            if not line or line.startswith('#') or '=' not in line:
                continue
            key, value = line.split('=', 1)
            fields[key.strip()] = value.strip().strip('"\'')
    return fields


def detect_pkg_manager():
    for binary, name in [('apt-get', 'apt'), ('dnf', 'dnf'), ('yum', 'yum'), ('apk', 'apk'), ('zypper', 'zypper')]:
        if shutil.which(binary):
            return name
    return ''


def detect_panels():
    panels = []
    if os.path.isdir('/opt/1panel') or shutil.which('1pctl'):
        panels.append('1Panel')
    if os.path.isdir('/www/server/panel') or shutil.which('bt'):
        panels.append('宝塔')
    if os.path.isdir('/usr/trim') or os.path.isfile('/etc/fnos-release'):
        panels.append('飞牛')
    return panels


def disk_free_for(path):
    candidate = path
    while not os.path.exists(candidate):
        parent = os.path.dirname(candidate)
        if parent == candidate:
            return 0
        candidate = parent
    return int(shutil.disk_usage(candidate).free)


def port_listening(target_ports):
    found = set()
    for path in ('/proc/net/tcp', '/proc/net/tcp6'):
        if not os.path.isfile(path):
            continue
        try:
            lines = Path(path).read_text(errors='replace').splitlines()[1:]
        except OSError:
            continue
        for line in lines:
            parts = line.split()
            if len(parts) < 4 or parts[3] != '0A' or ':' not in parts[1]:
                continue
            try:
                port = int(parts[1].rsplit(':', 1)[1], 16)
            except ValueError:
                continue
            if port in target_ports:
                found.add(port)
    return found


def find_web_bins():
    found = {}
    candidates = [
        ('openresty', ['openresty', '/usr/local/openresty/bin/openresty', '/usr/local/openresty/nginx/sbin/nginx']),
        ('nginx', ['nginx', '/usr/sbin/nginx', '/usr/local/nginx/sbin/nginx']),
    ]
    for name, paths in candidates:
        for item in paths:
            resolved = shutil.which(item) if not os.path.isabs(item) else (item if os.path.isfile(item) and os.access(item, os.X_OK) else None)
            if resolved:
                found[name] = resolved
                break
    return found


def run_cmd(args, timeout=600, env=None, input_bytes=None):
    merged_env = os.environ.copy()
    merged_env['DEBIAN_FRONTEND'] = 'noninteractive'
    if env:
        merged_env.update(env)
    result = subprocess.run(args, input=input_bytes, capture_output=True, text=(input_bytes is None), timeout=timeout, env=merged_env)
    stdout = result.stdout if isinstance(result.stdout, str) else (result.stdout or b'').decode('utf-8', 'replace')
    stderr = result.stderr if isinstance(result.stderr, str) else (result.stderr or b'').decode('utf-8', 'replace')
    if result.returncode != 0:
        detail = (stderr.strip() or stdout.strip() or f'退出码 {result.returncode}')
        emit('命令执行失败：' + ' '.join(args[:6]) + (' ...' if len(args) > 6 else '') + ' -> ' + detail[-1500:])
        raise RuntimeError('命令执行失败（退出码 ' + str(result.returncode) + '）：' + detail[-600:])
    return stdout


def download_bytes(url, timeout=60):
    req = urllib.request.Request(url, headers={'User-Agent': 'OpsDeck-EnvInstall/1.0'})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        data = resp.read(2 * 1024 * 1024)
    if not data:
        raise RuntimeError('下载内容为空：' + url)
    return data


def write_privileged_file(prefix, target_path, content_bytes, mode=0o644):
    fd, tmp_path = tempfile.mkstemp(prefix='autoship-env-')
    try:
        with os.fdopen(fd, 'wb') as f:
            f.write(content_bytes)
        os.chmod(tmp_path, mode)
        run_cmd(prefix + ['install', '-m', format(mode, 'o'), tmp_path, target_path], timeout=30)
    finally:
        try:
            os.unlink(tmp_path)
        except OSError:
            pass


def start_service(prefix, service_name):
    if os.path.isdir('/run/systemd/system') and shutil.which('systemctl'):
        emit(f'启用并启动服务：{service_name}')
        run_cmd(prefix + ['systemctl', 'enable', '--now', service_name], timeout=90)
        return
    if shutil.which('rc-update') and shutil.which('rc-service'):
        emit(f'通过 OpenRC 启用并启动服务：{service_name}')
        run_cmd(prefix + ['rc-update', 'add', service_name, 'default'], timeout=30)
        run_cmd(prefix + ['rc-service', service_name, 'start'], timeout=60)
        return
    if shutil.which('service'):
        emit(f'通过 service 启动服务：{service_name}')
        run_cmd(prefix + ['service', service_name, 'start'], timeout=60)
        return
    raise RuntimeError(f'未检测到可用的服务管理器（systemd / OpenRC / service），请手动启动 {service_name}')


def docker_apt_distro(os_id, os_like, codename):
    if os_id in ('ubuntu', 'debian'):
        return os_id, codename
    if 'ubuntu' in os_like and codename:
        return 'ubuntu', codename
    if 'debian' in os_like and codename:
        return 'debian', codename
    return '', ''


def docker_rpm_distro(os_id):
    if os_id == 'fedora':
        return 'fedora'
    return 'centos'


def map_arch_deb(machine):
    mapping = {'x86_64': 'amd64', 'amd64': 'amd64', 'aarch64': 'arm64', 'arm64': 'arm64', 'armv7l': 'armhf', 'armhf': 'armhf'}
    return mapping.get(machine, machine)


def verify_docker(prefix):
    check_cmd = ['docker', 'version', '--format', '{{.Server.Version}}']
    result = subprocess.run(check_cmd, capture_output=True, text=True, timeout=15)
    if result.returncode != 0 and prefix:
        result = subprocess.run(prefix + check_cmd, capture_output=True, text=True, timeout=15)
    if result.returncode != 0:
        raise RuntimeError('Docker 安装或启动后无法连接守护进程，请查看服务状态：' + (result.stderr or result.stdout).strip()[-400:])
    version = (result.stdout or '').strip().splitlines()[0].strip() if (result.stdout or '').strip() else '未知'
    comp = subprocess.run(([] if os.access('/var/run/docker.sock', os.R_OK | os.W_OK) else prefix) + ['docker', 'compose', 'version', '--short'], capture_output=True, text=True, timeout=15)
    compose_ver = (comp.stdout or '').strip().splitlines()[0].strip() if comp.returncode == 0 and (comp.stdout or '').strip() else '未检测到'
    emit(f'Docker 自检通过：Engine {version} · Compose {compose_ver}')


def configure_docker_apt_repo(prefix, mirror, os_id, os_like, fields):
    codename = fields.get('VERSION_CODENAME') or fields.get('UBUNTU_CODENAME') or ''
    if not codename and shutil.which('lsb_release'):
        out = subprocess.run(['lsb_release', '-cs'], capture_output=True, text=True, timeout=10)
        codename = (out.stdout or '').strip()
    distro, suite = docker_apt_distro(os_id, os_like, codename)
    if not distro or not suite:
        raise RuntimeError(f'暂不支持自动为 {fields.get("PRETTY_NAME") or os_id} 配置 Docker apt 源，请复制命令人工安装')
    base = DOCKER_REPO_BASES[mirror]
    emit(f'正在更新 apt 索引并安装仓库依赖（镜像源：{mirror}）')
    run_cmd(prefix + ['apt-get', 'update', '-y'], timeout=300)
    run_cmd(prefix + ['apt-get', 'install', '-y', 'ca-certificates', 'curl', 'gnupg'], timeout=300)
    run_cmd(prefix + ['install', '-m', '0755', '-d', '/etc/apt/keyrings'], timeout=30)
    gpg_url = f'{base}/{distro}/gpg'
    emit(f'正在下载 Docker GPG 公钥：{gpg_url}')
    gpg_raw = download_bytes(gpg_url, timeout=60)
    gpg_out = subprocess.run(['gpg', '--dearmor'], input=gpg_raw, capture_output=True, timeout=30)
    if gpg_out.returncode != 0 or not gpg_out.stdout:
        raise RuntimeError('转换 Docker GPG 公钥失败，请检查网络或 gpg 工具')
    write_privileged_file(prefix, '/etc/apt/keyrings/docker.asc', gpg_out.stdout, 0o644)
    machine = os.uname().machine if hasattr(os, 'uname') else 'x86_64'
    arch = map_arch_deb(machine)
    repo_line = f'deb [arch={arch} signed-by=/etc/apt/keyrings/docker.asc] {base}/{distro} {suite} stable\n'
    write_privileged_file(prefix, '/etc/apt/sources.list.d/docker.list', repo_line.encode('utf-8'), 0o644)


def configure_docker_rpm_repo(prefix, pkg, mirror, os_id):
    distro = docker_rpm_distro(os_id)
    base = DOCKER_REPO_BASES[mirror]
    repo_url = f'{base}/{distro}/docker-ce.repo'
    emit(f'正在配置 Docker 软件源：{repo_url}')
    repo_raw = download_bytes(repo_url, timeout=60).decode('utf-8', 'replace')
    # 将仓库中的 download.docker.com/linux 替换为选定镜像源地址。
    if mirror != 'official':
        repo_raw = repo_raw.replace('https://download.docker.com/linux', base)
    write_privileged_file(prefix, '/etc/yum.repos.d/docker-ce.repo', repo_raw.encode('utf-8'), 0o644)
    if pkg == 'dnf':
        run_cmd(prefix + ['dnf', 'makecache', '-y'], timeout=300)
    else:
        run_cmd(prefix + ['yum', 'makecache', '-y'], timeout=300)


def action_install_docker(prefix, pkg, mirror, fields):
    if shutil.which('docker'):
        emit('检测到 Docker 可执行文件已存在，跳过重复安装，直接核对服务状态')
        start_service(prefix, 'docker')
        verify_docker(prefix)
        return
    free_docker = disk_free_for('/var/lib/docker')
    if free_docker and free_docker < MIN_DOCKER_DISK_BYTES:
        raise RuntimeError(f'/var/lib/docker 所在分区剩余空间不足 2 GB（当前约 {free_docker // (1024 * 1024)} MB），已取消安装')
    os_id = fields.get('ID', '').lower()
    os_like = fields.get('ID_LIKE', '').lower()
    if pkg == 'apt':
        configure_docker_apt_repo(prefix, mirror, os_id, os_like, fields)
        run_cmd(prefix + ['apt-get', 'update', '-y'], timeout=300)
        emit('正在安装 Docker Engine 与 Compose 插件')
        run_cmd(prefix + ['apt-get', 'install', '-y', 'docker-ce', 'docker-ce-cli', 'containerd.io', 'docker-buildx-plugin', 'docker-compose-plugin'], timeout=600)
    elif pkg in ('dnf', 'yum'):
        configure_docker_rpm_repo(prefix, pkg, mirror, os_id)
        emit('正在安装 Docker Engine 与 Compose 插件')
        run_cmd(prefix + [pkg, 'install', '-y', 'docker-ce', 'docker-ce-cli', 'containerd.io', 'docker-buildx-plugin', 'docker-compose-plugin'], timeout=600)
    elif pkg == 'apk':
        emit('正在通过 apk 安装 Docker 与 Compose 插件')
        run_cmd(prefix + ['apk', 'update'], timeout=180)
        run_cmd(prefix + ['apk', 'add', 'docker', 'docker-cli-compose'], timeout=300)
    elif pkg == 'zypper':
        emit('正在通过 zypper 安装 Docker 与 Compose')
        run_cmd(prefix + ['zypper', '--non-interactive', 'install', 'docker', 'docker-compose'], timeout=420)
    else:
        raise RuntimeError(f'暂未识别的包管理器（{pkg or "未知"}），请手动安装 Docker')
    start_service(prefix, 'docker')
    verify_docker(prefix)


def action_install_compose(prefix, pkg, mirror, fields):
    check = subprocess.run(['docker', 'compose', 'version'], capture_output=True, text=True, timeout=15)
    if check.returncode == 0:
        emit('检测到 Docker Compose v2 已可用，跳过安装')
        return
    if not shutil.which('docker'):
        raise RuntimeError('尚未安装 Docker，请先选择安装 Docker 与 Compose')
    if pkg == 'apt':
        run_cmd(prefix + ['apt-get', 'update', '-y'], timeout=300)
        try:
            run_cmd(prefix + ['apt-get', 'install', '-y', 'docker-compose-plugin'], timeout=300)
        except RuntimeError:
            emit('当前 apt 源未包含 docker-compose-plugin，尝试配置 Docker 软件源后重试')
            configure_docker_apt_repo(prefix, mirror, fields.get('ID', '').lower(), fields.get('ID_LIKE', '').lower(), fields)
            run_cmd(prefix + ['apt-get', 'update', '-y'], timeout=300)
            run_cmd(prefix + ['apt-get', 'install', '-y', 'docker-compose-plugin'], timeout=300)
    elif pkg in ('dnf', 'yum'):
        try:
            run_cmd(prefix + [pkg, 'install', '-y', 'docker-compose-plugin'], timeout=300)
        except RuntimeError:
            configure_docker_rpm_repo(prefix, pkg, mirror, fields.get('ID', '').lower())
            run_cmd(prefix + [pkg, 'install', '-y', 'docker-compose-plugin'], timeout=300)
    elif pkg == 'apk':
        run_cmd(prefix + ['apk', 'update'], timeout=180)
        run_cmd(prefix + ['apk', 'add', 'docker-cli-compose'], timeout=240)
    elif pkg == 'zypper':
        run_cmd(prefix + ['zypper', '--non-interactive', 'install', 'docker-compose'], timeout=300)
    else:
        raise RuntimeError('当前包管理器不支持自动补装 Compose 插件')
    verify_docker(prefix)


def action_docker_start(prefix):
    if not shutil.which('docker'):
        raise RuntimeError('未检测到 Docker 可执行文件，无法执行启动操作')
    start_service(prefix, 'docker')
    verify_docker(prefix)


def action_docker_group(prefix, target_user):
    if not target_user or target_user == 'root':
        emit('当前账号为 root 或未指定普通用户，跳过 docker 组变更')
        return
    if not re.fullmatch(r'[a-z_][a-z0-9_-]{0,31}', target_user):
        raise RuntimeError('目标用户名格式无效，已拒绝修改系统用户组')
    run_cmd(prefix + ['usermod', '-aG', 'docker', target_user], timeout=30)
    emit(f'已将用户 {target_user} 加入 docker 组；请重新建立 SSH 会话或执行 newgrp docker 后生效')


def finish_web_service(prefix, service_name, binary_path):
    ver = subprocess.run([binary_path, '-v'], capture_output=True, text=True, timeout=10)
    ver_text = ((ver.stderr or '') + (ver.stdout or '')).strip().splitlines()[0] if ((ver.stderr or '') + (ver.stdout or '')).strip() else binary_path
    emit(f'{service_name} 安装完成：{ver_text}')
    busy_ports = port_listening({80, 443})
    if busy_ports:
        port_list = '、'.join(str(x) for x in sorted(busy_ports))
        emit(f'检测到端口 {port_list} 已被现有进程占用，为避免影响线上服务，本次未强制启动 {service_name}；请确认监听端口后再手动启动')
        return
    start_service(prefix, service_name)
    emit(f'{service_name} 服务已启动且未修改任何已有站点配置')


def action_install_nginx(prefix, pkg, panels):
    if panels:
        raise RuntimeError(f'检测到系统已安装管理面板（{"、".join(panels)}），为避免端口与配置冲突，已禁止通过宿主机包管理器自动安装 Nginx；请前往面板安装')
    existing = find_web_bins()
    if existing:
        emit(f'检测到宿主机已安装 {" / ".join(sorted(existing.keys()))}，跳过重复安装')
        return
    if disk_free_for('/') < MIN_WEB_DISK_BYTES:
        raise RuntimeError('根分区剩余空间不足 300 MB，已取消安装 Nginx')
    if pkg == 'apt':
        run_cmd(prefix + ['apt-get', 'update', '-y'], timeout=300)
        run_cmd(prefix + ['apt-get', 'install', '-y', 'nginx'], timeout=300)
    elif pkg in ('dnf', 'yum'):
        run_cmd(prefix + [pkg, 'install', '-y', 'nginx'], timeout=300)
    elif pkg == 'apk':
        run_cmd(prefix + ['apk', 'update'], timeout=180)
        run_cmd(prefix + ['apk', 'add', 'nginx'], timeout=240)
    elif pkg == 'zypper':
        run_cmd(prefix + ['zypper', '--non-interactive', 'install', 'nginx'], timeout=300)
    else:
        raise RuntimeError(f'暂未识别的包管理器（{pkg or "未知"}），请手动安装 Nginx')
    web_bins = find_web_bins()
    if 'nginx' not in web_bins:
        raise RuntimeError('安装结束后未找到 nginx 可执行文件，请检查包管理器输出')
    finish_web_service(prefix, 'nginx', web_bins['nginx'])


def action_install_openresty(prefix, pkg, panels, fields):
    if panels:
        raise RuntimeError(f'检测到系统已安装管理面板（{"、".join(panels)}），为避免端口与配置冲突，已禁止通过宿主机包管理器自动安装 OpenResty；请前往面板安装')
    existing = find_web_bins()
    if existing:
        emit(f'检测到宿主机已安装 {" / ".join(sorted(existing.keys()))}，跳过重复安装')
        return
    if disk_free_for('/') < MIN_WEB_DISK_BYTES:
        raise RuntimeError('根分区剩余空间不足 300 MB，已取消安装 OpenResty')
    os_id = fields.get('ID', '').lower()
    codename = fields.get('VERSION_CODENAME') or fields.get('UBUNTU_CODENAME') or ''
    if pkg == 'apt':
        if os_id not in ('ubuntu', 'debian') or not codename:
            raise RuntimeError(f'暂不支持自动为 {fields.get("PRETTY_NAME") or os_id} 配置 OpenResty 官方 apt 源，建议改用 Nginx 或容器版 OpenResty')
        run_cmd(prefix + ['apt-get', 'update', '-y'], timeout=300)
        run_cmd(prefix + ['apt-get', 'install', '-y', '--no-install-recommends', 'ca-certificates', 'wget', 'gnupg', 'lsb-release'], timeout=300)
        run_cmd(prefix + ['install', '-m', '0755', '-d', '/etc/apt/trusted.gpg.d'], timeout=30)
        emit('正在下载 OpenResty 官方 GPG 公钥')
        key_raw = download_bytes('https://openresty.org/package/pubkey.gpg', timeout=60)
        gpg_out = subprocess.run(['gpg', '--dearmor'], input=key_raw, capture_output=True, timeout=30)
        if gpg_out.returncode != 0 or not gpg_out.stdout:
            raise RuntimeError('转换 OpenResty GPG 公钥失败，请检查网络或 gpg 工具')
        write_privileged_file(prefix, '/etc/apt/trusted.gpg.d/openresty.gpg', gpg_out.stdout, 0o644)
        machine = os.uname().machine if hasattr(os, 'uname') else 'x86_64'
        if os_id == 'ubuntu':
            repo_base = 'https://openresty.org/package/arm64/ubuntu' if machine in ('aarch64', 'arm64') else 'https://openresty.org/package/ubuntu'
        else:
            repo_base = 'https://openresty.org/package/arm64/debian' if machine in ('aarch64', 'arm64') else 'https://openresty.org/package/debian'
        repo_line = f'deb {repo_base} {codename} main\n'
        write_privileged_file(prefix, '/etc/apt/sources.list.d/openresty.list', repo_line.encode('utf-8'), 0o644)
        run_cmd(prefix + ['apt-get', 'update', '-y'], timeout=300)
        emit('正在安装 OpenResty')
        run_cmd(prefix + ['apt-get', 'install', '-y', 'openresty'], timeout=480)
    elif pkg in ('dnf', 'yum'):
        distro_map = {'rocky': 'rocky', 'almalinux': 'almalinux', 'fedora': 'fedora', 'rhel': 'rhel', 'centos': 'centos'}
        repo_distro = distro_map.get(os_id, 'centos')
        repo_url = f'https://openresty.org/package/{repo_distro}/openresty.repo'
        emit(f'正在配置 OpenResty 官方软件源：{repo_url}')
        repo_raw = download_bytes(repo_url, timeout=60)
        write_privileged_file(prefix, '/etc/yum.repos.d/openresty.repo', repo_raw, 0o644)
        emit('正在安装 OpenResty')
        run_cmd(prefix + [pkg, 'install', '-y', 'openresty'], timeout=480)
    else:
        raise RuntimeError(f'暂不支持在 {pkg or "未知"} 包管理器上自动安装 OpenResty，建议改用 Nginx 或容器化部署')
    web_bins = find_web_bins()
    if 'openresty' not in web_bins:
        raise RuntimeError('安装结束后未找到 openresty 可执行文件，请检查包管理器输出')
    finish_web_service(prefix, 'openresty', web_bins['openresty'])


def main():
    changed = False
    try:
        p = json.load(sys.stdin)
        raw_actions = p.get('actions') or []
        actions = []
        for item in raw_actions:
            if not isinstance(item, str) or item not in VALID_ACTIONS:
                raise RuntimeError('存在未授权的环境操作项：' + str(item))
            if item not in actions:
                actions.append(item)
        if not actions:
            raise RuntimeError('未选择任何环境安装或修复项')
        if 'nginx' in actions and 'openresty' in actions:
            raise RuntimeError('Nginx 与 OpenResty 默认监听同一组端口，不能同时自动安装，请二选一')
        mirror = p.get('mirror') or 'official'
        if mirror not in VALID_MIRRORS:
            raise RuntimeError('不支持的镜像源：' + str(mirror))
        target_user = str(p.get('targetUser') or '').strip()

        prefix = sudo_prefix()
        fields = read_os_release()
        pkg = detect_pkg_manager()
        panels = detect_panels()
        emit(f'环境预检通过：系统 {fields.get("PRETTY_NAME") or fields.get("ID") or "Linux"} · 包管理器 {pkg or "未识别"} · 镜像源 {mirror}' + (f' · 检测到面板：{"、".join(panels)}' if panels else ''))

        # 按固定安全顺序执行，确保先装/先启动 Docker 再补 Compose 或改组。
        ordered = [a for a in VALID_ACTIONS if a in actions]
        if 'docker' in ordered and 'compose' in ordered:
            ordered = [a for a in ordered if a != 'compose']
        for action in ordered:
            changed = True
            if action == 'docker_start':
                emit('开始启动已安装的 Docker 服务')
                action_docker_start(prefix)
            elif action == 'docker_group':
                emit('开始将当前账号加入 docker 组')
                action_docker_group(prefix, target_user)
            elif action == 'docker':
                emit('开始安装 Docker Engine 与 Docker Compose 插件')
                action_install_docker(prefix, pkg, mirror, fields)
            elif action == 'compose':
                emit('开始补装 Docker Compose v2 插件')
                action_install_compose(prefix, pkg, mirror, fields)
            elif action == 'nginx':
                emit('开始安装宿主机 Nginx')
                action_install_nginx(prefix, pkg, panels)
            elif action == 'openresty':
                emit('开始安装宿主机 OpenResty')
                action_install_openresty(prefix, pkg, panels, fields)

        emit('全部选中环境操作已完成；建议等待自动重新发现资源以确认最新状态')
        finish('succeeded')
    except Exception as error:
        emit(str(error))
        finish('interrupted' if changed else 'failed')


if __name__ == '__main__':
    main()
