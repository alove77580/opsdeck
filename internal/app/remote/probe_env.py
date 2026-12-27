# 作者：Lethe；创建日期：2026-12-14。
from concurrent.futures import ThreadPoolExecutor
import getpass, os, shutil, subprocess, sys, time, urllib.error, urllib.request
from pathlib import Path


def _read_os_release_fields():
    os_release = Path('/etc/os-release')
    fields = {}
    if os_release.is_file():
        try:
            for line in os_release.read_text(errors='replace').splitlines():
                line = line.strip()
                if not line or line.startswith('#') or '=' not in line:
                    continue
                key, value = line.split('=', 1)
                fields[key.strip()] = value.strip().strip('"\'')
        except OSError:
            pass
    return fields


def _read_os_name(fields=None):
    fields = fields if fields is not None else _read_os_release_fields()
    if fields.get('PRETTY_NAME'):
        return fields['PRETTY_NAME']
    if fields.get('NAME'):
        return (fields['NAME'] + ' ' + fields.get('VERSION_ID', '')).strip()
    uname_fn = getattr(os, 'uname', None)
    if uname_fn:
        info = uname_fn()
        return (info.sysname + ' ' + info.release).strip()
    return sys.platform or 'Unknown'


def _read_arch():
    uname_fn = getattr(os, 'uname', None)
    if uname_fn:
        return uname_fn().machine or 'unknown'
    return os.environ.get('PROCESSOR_ARCHITECTURE') or 'unknown'


def _current_user_and_root():
    euid_fn = getattr(os, 'geteuid', None)
    is_root = bool(euid_fn() == 0) if euid_fn else False
    user = ''
    try:
        user = getpass.getuser()
    except Exception:
        user = os.environ.get('USER') or os.environ.get('USERNAME') or ''
    return user, is_root


def _probe_can_sudo(is_root):
    if is_root:
        return True
    if not shutil.which('sudo'):
        return False
    try:
        result = subprocess.run(['sudo', '-n', 'true'], capture_output=True, text=True, timeout=5)
        return result.returncode == 0
    except Exception:
        return False


def _probe_package_manager():
    for binary, name in [('apt-get', 'apt'), ('dnf', 'dnf'), ('yum', 'yum'), ('apk', 'apk'), ('zypper', 'zypper')]:
        if shutil.which(binary):
            return name
    return ''


def _find_docker_binary():
    found = shutil.which('docker')
    if found:
        return found
    for candidate in ['/usr/bin/docker', '/usr/local/bin/docker']:
        if os.path.isfile(candidate) and os.access(candidate, os.X_OK):
            return candidate
    return ''


def _probe_in_docker_group(user, is_root):
    if is_root:
        return True
    try:
        import grp
        entry = grp.getgrnam('docker')
    except Exception:
        return False
    try:
        if entry.gr_gid in os.getgroups():
            return True
    except Exception:
        pass
    return bool(user and user in entry.gr_mem)


def _probe_docker():
    docker_bin = _find_docker_binary()
    available = False
    version = ''
    compose_available = False
    status = 'missing'
    if docker_bin:
        try:
            result = subprocess.run([docker_bin, 'version', '--format', '{{.Server.Version}}'], capture_output=True, text=True, timeout=10)
            if result.returncode == 0:
                available = True
                status = 'ready'
                version = (result.stdout or '').strip().splitlines()[0].strip() if (result.stdout or '').strip() else ''
            else:
                detail = ((result.stderr or '') + '\n' + (result.stdout or '')).lower()
                if 'permission denied' in detail or 'got permission denied' in detail:
                    status = 'no_permission'
                else:
                    status = 'stopped'
        except PermissionError:
            status = 'no_permission'
        except Exception:
            status = 'stopped'
    if available:
        try:
            comp = subprocess.run([docker_bin, 'compose', 'version'], capture_output=True, text=True, timeout=10)
            compose_available = comp.returncode == 0
        except Exception:
            compose_available = False
    return available, version, compose_available, status, docker_bin


def _find_host_web_bins():
    # 查找宿主机已安装的 Nginx / OpenResty 可执行文件。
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


def _probe_listening_ports(target_ports):
    # 只读解析 /proc/net/tcp 与 tcp6 监听端口，避免依赖 ss/netstat 命令。
    listening = set()
    for path in ('/proc/net/tcp', '/proc/net/tcp6'):
        if not os.path.isfile(path):
            continue
        try:
            lines = Path(path).read_text(errors='replace').splitlines()[1:]
        except OSError:
            continue
        for line in lines:
            parts = line.split()
            if len(parts) < 4 or parts[3] != '0A':
                continue
            local_addr = parts[1]
            if ':' not in local_addr:
                continue
            try:
                port = int(local_addr.rsplit(':', 1)[1], 16)
            except ValueError:
                continue
            if port in target_ports:
                listening.add(port)
    return listening


def _disk_free_for(path):
    candidate = path
    try:
        while not os.path.exists(candidate):
            parent = os.path.dirname(candidate)
            if parent == candidate:
                return 0
            candidate = parent
        return int(shutil.disk_usage(candidate).free)
    except Exception:
        return 0


def _detect_cn_timezone():
    hints = []
    tz_env = os.environ.get('TZ', '').strip()
    if tz_env:
        hints.append(tz_env)
    tz_file = Path('/etc/timezone')
    if tz_file.is_file():
        try:
            hints.append(tz_file.read_text(errors='replace').strip())
        except OSError:
            pass
    if os.path.islink('/etc/localtime'):
        try:
            hints.append(os.readlink('/etc/localtime'))
        except OSError:
            pass
    cn_markers = ('asia/shanghai', 'asia/chongqing', 'asia/harbin', 'asia/urumqi', 'asia/beijing', 'prc', 'cst-8')
    joined = ' '.join(hints).lower()
    return any(marker in joined for marker in cn_markers), (hints[0] if hints else '')


def _probe_mirror_latency(url):
    started = time.monotonic()
    req = urllib.request.Request(url, method='HEAD', headers={'User-Agent': 'OpsDeck-EnvProbe/1.0'})
    try:
        with urllib.request.urlopen(req, timeout=2.5) as resp:
            status = getattr(resp, 'status', 200)
            if 200 <= status < 500:
                return int((time.monotonic() - started) * 1000)
    except urllib.error.HTTPError as err:
        # 只要源站正常返回 HTTP 响应（如 403/404 目录页限制），说明网络可达且 TLS 正常。
        if 200 <= err.code < 500:
            return int((time.monotonic() - started) * 1000)
    except Exception:
        return None
    return None


def _probe_region_and_mirror():
    is_cn_tz, tz_label = _detect_cn_timezone()
    if os.environ.get('AUTOSHIP_SKIP_NETWORK_PROBE') == '1':
        if is_cn_tz:
            return 'cn', 'aliyun', '已跳过公网探测；依据时区 ' + (tz_label or 'Asia/Shanghai') + ' 默认推荐阿里云国内镜像源'
        return 'unknown', 'official', '已跳过公网探测；默认推荐官方源，可按需手动切换'

    targets = {
        'aliyun': 'https://mirrors.aliyun.com/docker-ce/linux/',
        'tuna': 'https://mirrors.tuna.tsinghua.edu.cn/docker-ce/linux/',
        'official': 'https://download.docker.com/linux/',
    }
    latencies = {}
    try:
        with ThreadPoolExecutor(max_workers=3) as pool:
            futures = {name: pool.submit(_probe_mirror_latency, url) for name, url in targets.items()}
            for name, fut in futures.items():
                try:
                    val = fut.result(timeout=3.5)
                    if val is not None:
                        latencies[name] = val
                except Exception:
                    pass
    except Exception:
        latencies = {}

    cn_items = sorted([(ms, name) for name, ms in latencies.items() if name in ('aliyun', 'tuna')])
    best_cn_ms, best_cn_name = cn_items[0] if cn_items else (None, '')
    official_ms = latencies.get('official')
    label_map = {'aliyun': '阿里云镜像源', 'tuna': '清华镜像源', 'official': '官方源'}

    if best_cn_ms is not None and official_ms is None:
        return 'cn', best_cn_name, f'检测到国内镜像可达（{label_map[best_cn_name]} {best_cn_ms} ms），官方源不可达或超时，默认推荐{label_map[best_cn_name]}'
    if official_ms is not None and best_cn_ms is None:
        return 'global', 'official', f'检测到官方源可达（{official_ms} ms），国内镜像不可达，默认推荐官方源'
    if best_cn_ms is not None and official_ms is not None:
        if best_cn_ms < official_ms * 0.75 or (official_ms - best_cn_ms) >= 80:
            return 'cn', best_cn_name, f'检测到国内镜像更快（{label_map[best_cn_name]} {best_cn_ms} ms vs 官方源 {official_ms} ms），默认推荐{label_map[best_cn_name]}'
        if is_cn_tz and best_cn_ms <= 500 and (best_cn_ms - official_ms) <= 120:
            return 'cn', best_cn_name, f'依据时区 {tz_label or "Asia/Shanghai"} 且国内镜像响应良好（{label_map[best_cn_name]} {best_cn_ms} ms），默认推荐{label_map[best_cn_name]}'
        if official_ms <= best_cn_ms:
            return 'global', 'official', f'检测到官方源更快（官方源 {official_ms} ms vs {label_map[best_cn_name]} {best_cn_ms} ms），默认推荐官方源'
        return 'cn', best_cn_name, f'检测到国内镜像响应略快（{label_map[best_cn_name]} {best_cn_ms} ms vs 官方源 {official_ms} ms），默认推荐{label_map[best_cn_name]}'

    if is_cn_tz:
        return 'cn', 'aliyun', f'公网探测未连通，依据时区 {tz_label or "Asia/Shanghai"} 默认推荐阿里云国内镜像源；请确认服务器出网能力'
    return 'unknown', 'official', '公网探测未连通，默认推荐官方源；请确认服务器出网能力或手动切换镜像源'


def _probe_systemd():
    if os.path.isdir('/run/systemd/system'):
        return True
    if not shutil.which('systemctl'):
        return False
    try:
        result = subprocess.run(['systemctl', '--version'], capture_output=True, text=True, timeout=5)
        return result.returncode == 0
    except Exception:
        return False


def _probe_panels():
    panels = []
    if os.path.isdir('/opt/1panel') or shutil.which('1pctl'):
        panels.append('1Panel')
    if os.path.isdir('/www/server/panel') or shutil.which('bt'):
        panels.append('宝塔')
    if os.path.isdir('/usr/trim') or os.path.isfile('/etc/fnos-release'):
        panels.append('飞牛')
    if not panels:
        panels.append('原生 Linux')
    return panels


def probe_environment():
    fields = _read_os_release_fields()
    user, is_root = _current_user_and_root()
    docker_ok, docker_ver, compose_ok, docker_status, docker_bin = _probe_docker()
    web_bins = _find_host_web_bins()
    ports = _probe_listening_ports({80, 443})
    region, rec_mirror, region_reason = _probe_region_and_mirror()
    return {
        'os': _read_os_name(fields),
        'osId': fields.get('ID', '').lower(),
        'osVersionId': fields.get('VERSION_ID', ''),
        'osLike': fields.get('ID_LIKE', '').lower(),
        'arch': _read_arch(),
        'packageManager': _probe_package_manager(),
        'hasCurl': bool(shutil.which('curl')),
        'hasWget': bool(shutil.which('wget')),
        'user': user,
        'isRoot': is_root,
        'canSudo': _probe_can_sudo(is_root),
        'inDockerGroup': _probe_in_docker_group(user, is_root),
        'dockerAvailable': docker_ok,
        'dockerStatus': docker_status,
        'dockerBinary': docker_bin,
        'dockerVersion': docker_ver,
        'composeAvailable': compose_ok,
        'webServers': sorted(web_bins.keys()),
        'containerWebDetected': False,
        'port80InUse': 80 in ports,
        'port443InUse': 443 in ports,
        'diskRootFree': _disk_free_for('/'),
        'diskDockerFree': _disk_free_for('/var/lib/docker'),
        'systemdAvailable': _probe_systemd(),
        'panels': _probe_panels(),
        'region': region,
        'recommendedMirror': rec_mirror,
        'regionReason': region_reason,
    }, web_bins
