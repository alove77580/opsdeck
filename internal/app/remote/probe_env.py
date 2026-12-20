# 作者：Lethe；创建日期：2026-12-14。
import getpass, os, shutil, subprocess, sys
from pathlib import Path


def _read_os_name():
    os_release = Path('/etc/os-release')
    if os_release.is_file():
        try:
            fields = {}
            for line in os_release.read_text(errors='replace').splitlines():
                line = line.strip()
                if not line or line.startswith('#') or '=' not in line:
                    continue
                key, value = line.split('=', 1)
                fields[key.strip()] = value.strip().strip('"\'')
            if fields.get('PRETTY_NAME'):
                return fields['PRETTY_NAME']
            if fields.get('NAME'):
                return (fields['NAME'] + ' ' + fields.get('VERSION_ID', '')).strip()
        except OSError:
            pass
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


def _probe_docker():
    available = False
    version = ''
    compose_available = False
    try:
        result = subprocess.run(['docker', 'version', '--format', '{{.Server.Version}}'], capture_output=True, text=True, timeout=10)
        if result.returncode == 0:
            available = True
            version = (result.stdout or '').strip().splitlines()[0].strip() if (result.stdout or '').strip() else ''
    except Exception:
        available = False
    if available:
        try:
            comp = subprocess.run(['docker', 'compose', 'version'], capture_output=True, text=True, timeout=10)
            compose_available = comp.returncode == 0
        except Exception:
            compose_available = False
    return available, version, compose_available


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
    user, is_root = _current_user_and_root()
    docker_ok, docker_ver, compose_ok = _probe_docker()
    web_bins = _find_host_web_bins()
    return {
        'os': _read_os_name(),
        'arch': _read_arch(),
        'user': user,
        'isRoot': is_root,
        'canSudo': _probe_can_sudo(is_root),
        'dockerAvailable': docker_ok,
        'dockerVersion': docker_ver,
        'composeAvailable': compose_ok,
        'webServers': sorted(web_bins.keys()),
        'systemdAvailable': _probe_systemd(),
        'panels': _probe_panels(),
    }, web_bins
