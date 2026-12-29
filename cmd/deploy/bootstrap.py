# 作者：Lethe；创建日期：2026-10-13。
import os, sys, json, tarfile, hashlib, subprocess, time, fcntl, re, copy, shutil
from pathlib import Path

p = json.load(sys.stdin)
base, directory = p['base'], p['directory']
current_file = os.path.join(base, 'current.json')
old = json.loads(Path(current_file).read_text()) if os.path.isfile(current_file) else None
data = os.path.join(base, 'data')
backup = os.path.join(base, 'backups', p['id'])
image = 'autoship:' + p['id'].lower()
app_root = os.path.join(base, 'app')
versions = os.path.join(app_root, 'versions')
version = os.path.join(versions, p['id'])
mounted = bool(old and old.get('layout') == 'mounted-v1')
rebuild = bool(p.get('rebuildRuntime'))
frontend_only = mounted and p.get('mode') == 'frontend' and not rebuild
previous_components = {}
components = {}
container = 'autoship-app'
compose = os.path.join(directory, 'compose.json')
lock = os.fdopen(os.open(os.path.join(base, '.deploy.lock'), os.O_CREAT | os.O_RDWR | getattr(os, 'O_NOFOLLOW', 0), 0o600), 'w')
fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)

def run(args, show=False, timeout=1800):
    result = subprocess.run(args, capture_output=True, text=True, timeout=timeout)
    if show:
        # 构建输出不包含初始化密码；仅输出有限尾部。
        print('\n'.join((result.stdout + result.stderr).splitlines()[-35:]), flush=True)
    if result.returncode:
        raise RuntimeError('命令失败：' + args[0])
    return result.stdout

def up(filename):
    run(['docker', 'compose', '-p', 'autoship', '-f', filename, 'up', '-d', '--no-deps', '--force-recreate', 'autoship'], True)


def configure_document_mount(service, existing, only_frontend):
    # 仅在包含后端的部署中接入共享目录，不创建目录、不修改原文档及其权限。
    source = '/opt/opsdeck/documents'
    if only_frontend or service['environment'].get('AUTOSHIP_DOCUMENTS_DIR', source) != source:
        return False
    if not os.path.isdir(source):
        print('共享文档目录尚不存在，本次保留文档中心未接入状态。', flush=True)
        return False
    volumes = service.setdefault('volumes', [])
    matches = []
    for i, mount in enumerate(volumes):
        target = mount.split(':')[1] if isinstance(mount, str) else mount.get('target', '')
        if target == source:
            origin = mount.split(':')[0] if isinstance(mount, str) else mount.get('source', '')
            if origin != source:
                raise RuntimeError('已有文档目录挂载与共享目录冲突，请先核对')
            matches.append(i)
    if len(matches) > 1:
        raise RuntimeError('文档目录有重复挂载，请先核对')
    binding = {'type': 'bind', 'source': source, 'target': source, 'read_only': True, 'bind': {'create_host_path': False}}
    if matches:
        volumes[matches[0]] = binding
    else:
        volumes.append(binding)
    # 显式写入 AUTOSHIP_DOCUMENTS_DIR，防止开源自动更新把默认路径改写为 /opt/opsdeck/documents 后找不到挂载目录。
    env_changed = service['environment'].get('AUTOSHIP_DOCUMENTS_DIR') != source
    service['environment']['AUTOSHIP_DOCUMENTS_DIR'] = source
    prev_env = dict(item.split('=', 1) for item in existing['Config'].get('Env', []) if '=' in item) if existing else {}
    return env_changed or prev_env.get('AUTOSHIP_DOCUMENTS_DIR') != source or not existing or not any(m.get('Source') == source and m.get('Destination') == source and not m.get('RW', True) for m in existing.get('Mounts', []))


def helper(source, dest, operation):
    return run(['docker', 'run', '--rm', '--user', '0', '--entrypoint', '/bin/sh', '-v', source + ':/source', '-v', dest + ':/dest', image, '-c', operation])

def state():
    result = subprocess.run(['docker', 'inspect', container], capture_output=True, text=True, timeout=20)
    return json.loads(result.stdout)[0] if result.returncode == 0 else None

def selection(component):
    return os.path.join(app_root, 'autoship' if component == 'backend' else 'web')


def validate_component(component, relative):
    leaf = 'autoship' if component == 'backend' else 'web'
    if not re.fullmatch(r'versions/[0-9]{8}T[0-9]{6}-[a-f0-9]{16}/' + leaf, relative or ''):
        raise RuntimeError('应用版本记录格式不正确')
    path = os.path.join(app_root, relative)
    if os.path.realpath(path) != path or not (os.path.isfile(path) if component == 'backend' else os.path.isfile(os.path.join(path, 'index.html'))):
        raise RuntimeError('应用版本路径发生变化或文件缺失')
    return path


def switch_components(values):
    # 只替换挂载目录内的版本链接，不能替换挂载目录本身，否则运行中容器仍会读取旧目录。
    for component, relative in values.items():
        validate_component(component, relative)
        target = selection(component)
        temporary = target + '.' + p['id'] + '.tmp'
        os.symlink(relative, temporary)
        try:
            os.replace(temporary, target)
        finally:
            if os.path.islink(temporary):
                os.unlink(temporary)


def restore_components():
    if previous_components:
        switch_components(previous_components)
    else:
        for component in components:
            target = selection(component)
            if os.path.islink(target) and os.readlink(target) == components[component]:
                os.unlink(target)


def check(expected_image, expected_html):
    identity, previous_restarts, stable = None, None, 0
    # 不把启动命令成功当作业务恢复成功，容器及 HTTP 页面需连续通过检查。
    for _ in range(60):
        live = state()
        if not live or live.get('Image') != expected_image:
            raise RuntimeError('工具容器不存在或运行镜像不符')
        status = live.get('State') or {}
        restarts = live.get('RestartCount', 0)
        if not status.get('Running') or status.get('Restarting') or status.get('Health', {}).get('Status') == 'unhealthy':
            raise RuntimeError('工具容器未稳定运行')
        if identity is not None and (identity != live['Id'] or restarts > previous_restarts):
            raise RuntimeError('工具容器在检查期间被替换或自动重启')
        identity, previous_restarts = live['Id'], restarts
        ready = status.get('Health', {}).get('Status') == 'healthy'
        if ready:
            try:
                html = run(['docker', 'exec', container, 'wget', '-T', '5', '-q', '-O', '-', 'http://127.0.0.1:8088/'], timeout=15)
                # 私有工作台注入运行时入口标记；构建产物仍与官网共用，比较时仅去掉该固定标记。
                ready = html.replace('<meta name="opsdeck-workspace-only" content="true">', '') == expected_html
            except Exception:
                ready = False
        stable = stable + 1 if ready else 0
        if stable >= 6:
            return
        time.sleep(2)
    raise RuntimeError('工具健康检查或前端页面检查未持续通过')


def changelog_manifest():
    filename = Path(directory, 'changelog.json')
    if not filename.is_file() or filename.is_symlink() or filename.stat().st_size > 2 * 1024 * 1024:
        raise RuntimeError('部署包缺少有效的独立更新日志，请重新构建')
    value = json.loads(filename.read_text(encoding='utf-8'))
    if value.get('schemaVersion') != 1 or value.get('mode') != mode or not isinstance(value.get('entries'), list) or len(value['entries']) > 300:
        raise RuntimeError('更新日志格式或部署范围不匹配')
    for scope in ('frontend', 'backend', 'deployment'):
        if not re.fullmatch(r'[a-f0-9]{64}', (value.get('fingerprints') or {}).get(scope, '')):
            raise RuntimeError('更新日志缺少可核对的组件内容标识')
    for entry in value['entries']:
        if not isinstance(entry, dict) or not re.fullmatch(r'[A-Za-z0-9_.-]{1,128}', entry.get('id', '')) or not isinstance(entry.get('scopes'), list) or not entry['scopes'] or any(scope not in ('frontend', 'backend', 'deployment') for scope in entry['scopes']):
            raise RuntimeError('更新条目编号或涉及范围无效')
        if not isinstance(entry.get('title'), str) or not isinstance(entry.get('description'), str) or len(entry['title']) > 500 or len(entry['description']) > 4000:
            raise RuntimeError('更新条目内容无效或过长')
    return value


def version_tuple(value):
    if not isinstance(value, str) or not re.fullmatch(r'[0-9]+\.[0-9]+\.[0-9]+', value):
        raise RuntimeError('软件版本必须为三段数字')
    return tuple(int(part) for part in value.split('.'))


def prepare_release_version():
    filename = Path(directory, 'release-version.json')
    if not filename.exists():
        return None
    value = json.loads(filename.read_text(encoding='utf-8'))
    version_tuple(value.get('version'))
    if not re.fullmatch(r'[a-f0-9-]{36}', value.get('buildId', '')):
        raise RuntimeError('构建标识无效')
    published_file = Path(app_root, 'release-version.json')
    if published_file.is_symlink():
        raise RuntimeError('发布版本记录不能是软链接')
    if published_file.exists():
        published = json.loads(published_file.read_text(encoding='utf-8'))
        order = (version_tuple(value['version']) > version_tuple(published['version'])) - (version_tuple(value['version']) < version_tuple(published['version']))
        if order < 0 or (order == 0 and (value['buildId'] != published.get('buildId') or published.get('bundleSHA256', p['sha256']) != p['sha256'])):
            raise RuntimeError('部署包版本不高于线上版本，请重新构建；同版本禁止替换不同内容')
    return value


def desktop_pointer(payload):
    return 'release-beta.json' if payload.get('channel', 'stable') == 'beta' else 'release.json'


def desktop_release(platform='windows', arch='x64'):
    relative = 'desktop-updates/' + platform + '/' + arch
    source = Path(directory, relative)
    if not source.exists():
        return None
    pointers = [name for name in ['release.json', 'release-beta.json'] if (source / name).is_file()]
    if len(pointers) != 1:
        raise RuntimeError('每个平台必须且只能发布一个桌面通道')
    pointer_name = pointers[0]
    envelope = json.loads((source / pointer_name).read_text(encoding='utf-8'))
    import base64
    payload = json.loads(base64.b64decode(envelope['payload'], validate=True))
    if payload.get('schemaVersion') != 1 or payload.get('platform') != platform or payload.get('arch') != arch:
        raise RuntimeError('桌面更新平台或格式无效')
    if payload.get('channel', 'stable') not in ['stable', 'beta'] or desktop_pointer(payload) != pointer_name or (platform != 'windows' and payload.get('channel', 'stable') != 'stable'):
        raise RuntimeError('桌面签名清单与发布通道不匹配')
    version_tuple(payload.get('version'))
    files = payload.get('files')
    if not isinstance(files, list) or len(files) != 1:
        raise RuntimeError('桌面更新文件清单无效')
    file = files[0]
    suffix = '-win-x64.exe' if platform == 'windows' else '-mac-universal.zip'
    if file.get('url') != 'OpsDeck-' + payload['version'] + suffix:
        raise RuntimeError('桌面安装包文件名与版本不匹配')
    version_dir = source / 'versions' / payload['version']
    downloads = payload.get('downloads', [])
    if not isinstance(downloads, list) or len(downloads) > 1 or (platform == 'windows' and downloads):
        raise RuntimeError('桌面下载清单无效')
    for download in downloads:
        if download.get('url') != 'OpsDeck-' + payload['version'] + '-mac-universal.dmg':
            raise RuntimeError('Mac 下载包文件名无效')
    for artifact in files + downloads:
        binary = version_dir / artifact['url']
        digest = hashlib.sha512()
        with binary.open('rb') as stream:
            for chunk in iter(lambda: stream.read(1024 * 1024), b''):
                digest.update(chunk)
        if binary.stat().st_size != artifact.get('size') or base64.b64encode(digest.digest()).decode() != artifact.get('sha512'):
            raise RuntimeError('桌面安装包长度或摘要校验失败')
    metadata_file = 'latest.yml' if platform == 'windows' else 'latest-mac.yml'
    if (version_dir / 'release.json').read_bytes() != (source / desktop_pointer(payload)).read_bytes() or not (version_dir / metadata_file).is_file():
        raise RuntimeError('桌面更新描述文件不完整')
    target = Path(app_root, relative)
    if any(item.is_symlink() for item in [Path(app_root, 'desktop-updates'), target.parent, target, target / 'versions']):
        raise RuntimeError('桌面更新目录不能是软链接')
    pointer = target / desktop_pointer(payload)
    if pointer.is_symlink():
        raise RuntimeError('桌面更新指针不能是软链接')
    if pointer.exists():
        old_payload = json.loads(base64.b64decode(json.loads(pointer.read_text())['payload']))
        if version_tuple(payload['version']) < version_tuple(old_payload['version']):
            raise RuntimeError('桌面更新版本落后于线上，请同步版本后重新构建')
    destination = target / 'versions' / payload['version']
    if destination.exists():
        expected = sorted(item.name for item in version_dir.iterdir())
        if destination.is_symlink() or sorted(item.name for item in destination.iterdir()) != expected or any((destination / name).is_symlink() or (destination / name).read_bytes() != (version_dir / name).read_bytes() for name in expected):
            raise RuntimeError('同版本桌面包已存在且内容不一致，拒绝覆盖')
    else:
        target.mkdir(parents=True, exist_ok=True, mode=0o755)
        (target / 'versions').mkdir(exist_ok=True, mode=0o755)
        staging = target / 'versions' / (payload['version'] + '.' + p['id'] + '.tmp')
        shutil.copytree(version_dir, staging)
        for root, dirs, names in os.walk(staging):
            os.chmod(root, 0o755)
            for name in names:
                os.chmod(os.path.join(root, name), 0o644)
        os.replace(staging, destination)
    return source, target, payload


def publish_release_metadata():
    for source, target, payload in desktop_packages:
        # 通过实际容器 HTTP 核对更新路由，防止旧后端把更新请求回退为网页首页。
        address = 'http://127.0.0.1:8088/desktop-updates/' + payload['platform'] + '/' + payload['arch'] + '/versions/' + payload['version'] + '/release.json'
        response = run(['docker', 'exec', container, 'wget', '-T', '10', '-q', '-O', '-', address], timeout=20)
        if response != (source / desktop_pointer(payload)).read_text(encoding='utf-8'):
            raise RuntimeError('桌面更新 HTTP 路由未通过检查；首次启用请部署前后端一起，未切换更新指针')
    if release_version:
        component_versions = dict((old or {}).get('componentVersions', {}))
        for scope in (['frontend', 'backend'] if mode == 'all' else [mode]):
            component_versions[scope] = release_version['version']
        value = dict(release_version, componentVersions=component_versions, mode=mode, bundleSHA256=p['sha256'], deployedAt=time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()))
        target = Path(app_root, 'release-version.json')
        temp = target.with_name('release-version.' + p['id'] + '.tmp')
        temp.write_text(json.dumps(value), encoding='utf-8')
        os.chmod(temp, 0o644)
        os.replace(temp, target)
    for source, target, payload in desktop_packages:
        temporary = target / (desktop_pointer(payload) + '.' + p['id'] + '.tmp')
        shutil.copyfile(source / desktop_pointer(payload), temporary)
        os.chmod(temporary, 0o644)
        os.replace(temporary, target / desktop_pointer(payload))
        print('桌面更新已发布：' + payload['platform'] + ' ' + payload.get('channel', 'stable') + ' ' + payload['version'] + '；客户端下载完成后将要求重启升级。', flush=True)
        try:
            prune_desktop_versions(target, payload['version'])
        except Exception as prune_error:
            print('桌面更新已发布，但旧安装包清理未完成：' + str(prune_error), flush=True)


def prune_desktop_versions(target, current, keep=2):
    # 客户端只下载指针指向的版本；额外保留上一版本，防止发布瞬间正在下载的客户端失败。
    versions_dir = target / 'versions'
    if versions_dir.is_symlink():
        raise RuntimeError('桌面版本目录不能是软链接')
    candidates = []
    for item in versions_dir.iterdir():
        if re.fullmatch(r'[0-9]+\.[0-9]+\.[0-9]+', item.name) and item.is_dir() and not item.is_symlink():
            candidates.append(item)
    candidates.sort(key=lambda item: version_tuple(item.name), reverse=True)
    kept = [item for item in candidates if item.name == current]
    # 两个通道各保留当前及上一版本，防止抢先版发布清掉稳定版安装包。
    import base64
    for pointer_name in ['release.json', 'release-beta.json']:
        pointer = target / pointer_name
        if pointer.is_symlink():
            raise RuntimeError('桌面更新指针不能是软链接')
        if pointer.is_file():
            active = json.loads(base64.b64decode(json.loads(pointer.read_text())['payload']))
            channel_versions = []
            for item in candidates:
                if version_tuple(item.name) <= version_tuple(active['version']):
                    manifest = json.loads(base64.b64decode(json.loads((item / 'release.json').read_text())['payload']))
                    if manifest.get('channel', 'stable') == active.get('channel', 'stable'):
                        channel_versions.append(item)
            kept.extend(channel_versions[:keep])
    for item in candidates:
        if item not in kept and version_tuple(item.name) < version_tuple(current):
            shutil.rmtree(item)
            print('已清理服务器旧桌面安装包：' + target.parent.name + ' ' + item.name, flush=True)


def deploy_desktop_only():
    # 仅发布桌面安装包：只核对并切换更新指针，不停止、不重启 OpsDeck，也不改变前后端版本与数据。
    global desktop_packages, release_version
    release_version = None
    if os.path.realpath(base) != base or os.path.realpath(directory) != directory or directory != os.path.join(base, 'releases', p['id']):
        raise RuntimeError('部署目录包含软链接或不在指定范围内')
    if not re.fullmatch(r'[0-9]{8}T[0-9]{6}-[a-f0-9]{16}', p['id']):
        raise RuntimeError('发布编号无效')
    for path in [current_file, app_root]:
        if os.path.islink(path):
            raise RuntimeError('工具版本目录和记录不能是软链接')
    existing = state()
    if not mounted or not existing or not existing.get('State', {}).get('Running'):
        raise RuntimeError('仅桌面端发布需要正在运行的 OpsDeck；首次部署请选择前后端一起')
    if existing['Config'].get('Labels', {}).get('com.docker.compose.project') != 'autoship' or existing['Config'].get('Image') != old['image']:
        raise RuntimeError('当前工具容器与版本记录不一致，请先核对')
    if not any(m.get('Destination') == '/opt/autoship' and m.get('Source') == app_root for m in existing.get('Mounts', [])):
        raise RuntimeError('当前应用目录不是预期的挂载，请先核对')
    bundle = os.path.join(directory, 'bundle.tar.gz')
    digest = hashlib.sha256()
    with open(bundle, 'rb') as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b''):
            digest.update(chunk)
    if digest.hexdigest() != p['sha256']:
        raise RuntimeError('部署包校验失败')
    with tarfile.open(bundle, 'r:gz') as t:
        seen = set()
        for member in t.getmembers():
            name = member.name.removeprefix('./')
            if name in ['', '.'] and member.isdir():
                continue
            if name.startswith('/') or '..' in name.split('/') or '\\' in name or not (member.isfile() or member.isdir()) or not (name in ['bundle.json', 'desktop-updates'] or name.startswith('desktop-updates/')):
                raise RuntimeError('仅桌面端部署包包含不允许的路径或文件类型')
            if name in seen or (member.isdir() and name == 'bundle.json'):
                raise RuntimeError('部署包包含重复路径或错误文件类型')
            seen.add(name)
            target = os.path.join(directory, name)
            if member.isdir():
                os.makedirs(target, exist_ok=True)
                os.chmod(target, 0o755)
            else:
                os.makedirs(os.path.dirname(target), exist_ok=True)
                with t.extractfile(member) as src, open(target, 'xb') as dst:
                    shutil.copyfileobj(src, dst)
                os.chmod(target, 0o644)
    metadata = json.loads(Path(directory, 'bundle.json').read_text())
    if metadata.get('mode') != 'desktop' or metadata.get('deploymentLayout') != 'mounted-v1':
        raise RuntimeError('部署包范围或布局不匹配，请使用新版脚本重新构建')
    desktop_packages = [item for item in [desktop_release(), desktop_release('mac', 'universal')] if item]
    if not desktop_packages:
        raise RuntimeError('部署包中没有桌面安装包')
    unchanged = all((target / desktop_pointer(payload)).is_file() and (target / desktop_pointer(payload)).read_bytes() == (source / desktop_pointer(payload)).read_bytes() for source, target, payload in desktop_packages)
    publish_release_metadata()
    print('线上桌面端已是该版本，本次仅重新核对。' if unchanged else '仅桌面端发布完成，OpsDeck 未停止或重启，前后端版本保持不变。', flush=True)
    # 安装包已复制到更新目录，本次上传的临时包不再需要。
    shutil.rmtree(directory, ignore_errors=True)


if p.get('mode') == 'desktop':
    mode = 'desktop'
    try:
        deploy_desktop_only()
    except Exception as e:
        print('桌面端发布未完成：' + str(e) + '；线上更新指针保持原样。', flush=True)
        sys.exit(1)
    sys.exit(0)


def record_successful_release(manifest):
    # 独立文件不进入应用状态写锁；只在健康检查及当前版本记录成功后发布，不在打包时伪造上线。
    current = json.loads(Path(current_file).read_text(encoding='utf-8'))
    if current.get('id') != p['id'] or current.get('imageId') != image_id or current.get('mode') != mode or current.get('components') != components:
        raise RuntimeError('当前版本记录与本次成功检查的部署范围不一致')
    # 再次核对容器镜像、连续健康和前端响应，确认日志只记录实际上线的版本。
    check(image_id, expected_html)
    raw = helper(data, data, 'if [ -L /source/release-history.json ]; then exit 1; fi; if [ -f /source/release-history.json ]; then cat /source/release-history.json; fi')
    if len(raw) > 16 * 1024 * 1024:
        raise RuntimeError('已有部署日志超过大小限制，请人工归档后重试')
    history = json.loads(raw) if raw.strip() else {'schemaVersion': 1, 'components': {}, 'releases': []}
    if history.get('schemaVersion') != 1 or not isinstance(history.get('components'), dict) or not isinstance(history.get('releases'), list):
        raise RuntimeError('已有部署日志格式异常，未覆盖')
    applied = ['deployment'] + (['frontend', 'backend'] if mode == 'all' else [mode])
    previous = history['components']
    updated = copy.deepcopy(previous)
    changed_scopes = []
    for scope in applied:
        fingerprint = manifest['fingerprints'][scope]
        if (previous.get(scope) or {}).get('fingerprint') != fingerprint:
            changed_scopes.append(scope)
        entries = {}
        for entry in manifest['entries']:
            if scope in entry['scopes']:
                entries[entry['id']] = hashlib.sha256(json.dumps(entry, ensure_ascii=False, sort_keys=True).encode()).hexdigest()
        updated[scope] = {'fingerprint': fingerprint, 'entries': entries}
    identity = hashlib.sha256(json.dumps([[(scope, manifest['fingerprints'][scope]) for scope in sorted(applied)], release_version]).encode()).hexdigest()
    if (changed_scopes or release_version) and not any(release.get('id') == identity for release in history['releases']):
        entries = []
        for original in manifest['entries']:
            signature = hashlib.sha256(json.dumps(original, ensure_ascii=False, sort_keys=True).encode()).hexdigest()
            # 组件更新不代表其全部历史功能再次更新，只记录此次实际应用且说明发生变化的条目。
            if not any(scope in applied and ((previous.get(scope) or {}).get('entries') or {}).get(original['id']) != signature for scope in original['scopes']):
                continue
            entry = copy.deepcopy(original)
            pending = [scope for scope in original['scopes'] if ((updated.get(scope) or {}).get('entries') or {}).get(original['id']) != signature]
            if pending:
                entry['pendingScopes'] = pending
            entries.append(entry)
        deployed_at = time.strftime('%Y-%m-%dT%H:%M:%S', time.gmtime(time.time() + 8 * 3600)) + '+08:00'
        history['releases'].insert(0, {'id': identity, 'version': release_version['version'] if release_version else '更新 ' + deployed_at[:19].replace('T', ' '), 'commit': manifest.get('commit', ''), 'builtAt': manifest.get('builtAt', ''), 'deployedAt': deployed_at, 'mode': mode, 'entries': entries})
        history['releases'] = history['releases'][:100]
    history['components'] = updated
    staged = Path(directory, 'release-history.json')
    if staged.is_symlink():
        raise RuntimeError('更新日志暂存文件不能是软链接')
    staged.write_text(json.dumps(history, ensure_ascii=False), encoding='utf-8')
    temporary = 'release-history.' + p['id'] + '.tmp'
    helper(directory, data, 'cp /source/release-history.json /dest/' + temporary + ' && chown 10001:10001 /dest/' + temporary + ' && chmod 600 /dest/' + temporary + ' && mv /dest/' + temporary + ' /dest/release-history.json')
    print('更新日志已按实际部署范围保存；相同内容的重复部署不会新增记录。', flush=True)


changed = False
paused = False
maintenance = False
backup_complete = False
mode = p.get('mode', 'all')
try:
    if mode not in ['all', 'backend', 'frontend']:
        raise RuntimeError('部署范围无效')
    if os.path.realpath(base) != base or os.path.realpath(directory) != directory or directory != os.path.join(base, 'releases', p['id']):
        raise RuntimeError('部署目录包含软链接或不在指定范围内')
    if not re.fullmatch(r'[0-9]{8}T[0-9]{6}-[a-f0-9]{16}', p['id']) or any(c in base for c in ':\r\n\x00'):
        raise RuntimeError('部署目录或版本编号包含不允许的字符')
    for path in [data, os.path.join(base, 'backups'), current_file, app_root, versions]:
        if os.path.islink(path):
            raise RuntimeError('工具的数据、版本目录和记录不能是软链接')
    if not re.fullmatch(r'[a-zA-Z0-9_-]{3,40}', p['admin']):
        raise RuntimeError('管理员用户名格式无效')
    existing = state()
    if old and not existing:
        raise RuntimeError('已有版本记录但工具容器不存在，请先人工核对')
    if mode != 'all' and (not old or not existing):
        raise RuntimeError('单独部署需要已有可验证的工具容器；首次部署请选择前后端一起')
    old_config = None
    if existing:
        if not old or existing['Config'].get('Labels', {}).get('com.docker.compose.project') != 'autoship':
            raise RuntimeError('已有同名容器不是当前工具部署，拒绝覆盖')
        if not any(m.get('Destination') == '/data' and m.get('Source') == data for m in existing.get('Mounts', [])):
            raise RuntimeError('同名容器的数据目录不属于此次部署位置')
        if existing['Config'].get('Image') != old['image'] or old.get('imageId', existing['Image']) != existing['Image']:
            raise RuntimeError('当前容器镜像与工具版本记录不一致，请先核对')
        old_compose = old['compose']
        if os.path.realpath(old_compose) != old_compose or os.path.commonpath([os.path.join(base, 'releases'), old_compose]) != os.path.join(base, 'releases'):
            raise RuntimeError('原 Compose 配置不属于当前部署目录')
        old_config = json.loads(Path(old_compose).read_text())
        if set(old_config.get('services', {})) != {'autoship'} or old_config['services']['autoship'].get('image') != old['image']:
            raise RuntimeError('原部署配置不是独立 OpsDeck 服务或镜像不一致，拒绝升级')
    if mounted:
        previous_components = dict(old['components'])
        if set(previous_components) != {'backend', 'frontend'}:
            raise RuntimeError('当前应用版本记录不完整')
        for component, relative in previous_components.items():
            validate_component(component, relative)
            if not os.path.islink(selection(component)) or os.readlink(selection(component)) != relative:
                raise RuntimeError('应用版本链接与当前记录不一致，请先核对')
        if not any(m.get('Destination') == '/opt/autoship' and m.get('Source') == app_root and not m.get('RW', True) for m in existing.get('Mounts', [])):
            raise RuntimeError('当前应用目录不是预期的只读挂载，请先核对')
        components.update(previous_components)
    elif any(os.path.lexists(selection(c)) for c in ('backend', 'frontend')):
        raise RuntimeError('迁移目录已有应用版本链接，请先核对中断部署')
    bundle = os.path.join(directory, 'bundle.tar.gz')
    digest = hashlib.sha256()
    with open(bundle, 'rb') as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b''):
            digest.update(chunk)
    if digest.hexdigest() != p['sha256']:
        raise RuntimeError('部署包校验失败')
    with tarfile.open(bundle, 'r:gz') as t:
        seen = set()
        for member in t.getmembers():
            name = member.name.removeprefix('./')
            if name in ['', '.'] and member.isdir():
                continue
            if name.startswith('/') or '..' in name.split('/') or '\\' in name or not (member.isfile() or member.isdir()) or not (name in ['autoship', 'Dockerfile', 'entrypoint.sh', 'bundle.json', 'changelog.json', 'release-version.json', 'web', 'desktop-updates'] or name.startswith('web/') or name.startswith('desktop-updates/')):
                raise RuntimeError('部署包包含不允许的路径或文件类型')
            if name in seen or (member.isdir() and name in ['autoship', 'Dockerfile', 'entrypoint.sh', 'bundle.json', 'changelog.json', 'release-version.json']):
                raise RuntimeError('部署包包含重复路径或错误文件类型')
            seen.add(name)
            if (mode == 'backend' and (name == 'web' or name.startswith('web/'))) or (mode == 'frontend' and name == 'autoship'):
                raise RuntimeError('部署包包含未选择范围的内容，拒绝混用部署包')
            target = os.path.join(directory, name)
            if member.isdir():
                os.makedirs(target, exist_ok=True)
                os.chmod(target, 0o755)
            else:
                os.makedirs(os.path.dirname(target), exist_ok=True)
                with t.extractfile(member) as src, open(target, 'xb') as dst:
                    shutil.copyfileobj(src, dst)
                os.chmod(target, 0o755 if name == 'autoship' else 0o644)
    metadata = json.loads(Path(directory, 'bundle.json').read_text())
    if metadata.get('mode') != mode or metadata.get('deploymentLayout') != 'mounted-v1':
        raise RuntimeError('部署包范围或布局不匹配，请使用新版脚本重新构建')
    release_manifest = changelog_manifest()
    release_version = prepare_release_version()
    if not mounted and mode != 'all':
        # 旧版首次迁移从已核对的不可变镜像提取未修改部分；不能从新镜像或本地残留文件猜测。
        temporary = 'autoship-preserve-' + p['id'].lower()
        created = False
        try:
            run(['docker', 'create', '--name', temporary, existing['Image']])
            created = True
            component = 'web' if mode == 'backend' else 'autoship'
            run(['docker', 'cp', temporary + ':/app/' + component, os.path.join(directory, component)])
        finally:
            if created:
                run(['docker', 'rm', temporary])
    os.makedirs(versions, mode=0o755, exist_ok=True)
    os.chmod(app_root, 0o755)
    os.chmod(versions, 0o755)
    desktop_packages = [item for item in [desktop_release(), desktop_release('mac', 'universal')] if item]
    os.mkdir(version, 0o755)
    os.chmod(version, 0o755)
    for component, leaf in [('backend', 'autoship'), ('frontend', 'web')]:
        if mounted and ((mode == 'backend' and component == 'frontend') or (mode == 'frontend' and component == 'backend')):
            continue
        source, dest = os.path.join(directory, leaf), os.path.join(version, leaf)
        if component == 'frontend':
            if not os.path.isfile(os.path.join(source, 'index.html')):
                raise RuntimeError('部署包缺少前端页面')
            shutil.copytree(source, dest, symlinks=False)
            for root, dirs, files in os.walk(dest):
                os.chmod(root, 0o755)
                for name in files:
                    os.chmod(os.path.join(root, name), 0o644)
        else:
            shutil.copyfile(source, dest)
            os.chmod(dest, 0o555)
        components[component] = 'versions/' + p['id'] + '/' + leaf
    expected_html = Path(validate_component('frontend', components['frontend']), 'index.html').read_text(encoding='utf-8')
    if not old or rebuild:
        print('构建运行环境镜像，程序文件不写入镜像…', flush=True)
        base_image = p.get('baseImage', 'docker.m.daocloud.io/library/alpine:3.23')
        if not re.fullmatch(r'[a-zA-Z0-9][a-zA-Z0-9._/:@-]*', base_image):
            raise RuntimeError('基础镜像名称无效')
        run(['docker', 'build', '--label', 'io.autoship.manager=true', '--label', 'io.autoship.directory=' + base, '--build-arg', 'AUTOSHIP_BASE_IMAGE=' + base_image, '-t', image, directory], True)
    else:
        image = old['image']
        print('复用当前运行环境镜像，不执行镜像构建。', flush=True)
    image_info = json.loads(run(['docker', 'image', 'inspect', image]))[0]
    image_id = image_info['Id']
    if old and not rebuild and image_id != existing['Image']:
        raise RuntimeError('当前镜像标签已经变化，拒绝使用其他镜像')
    if image_info.get('Architecture') != metadata.get('architecture'):
        raise RuntimeError('部署包架构与运行环境镜像不一致，请重新选择架构构建')
    os.makedirs(data, mode=0o700, exist_ok=True)
    os.makedirs(backup, mode=0o700, exist_ok=True)
    if old:
        helper(data, data, 'touch /dest/maintenance.lock')
        maintenance = True
        raw = helper(data, data, 'cat /source/state.json')
        if any(t.get('status') in ['running', 'queued', 'interrupted'] for t in (json.loads(raw).get('tasks') or [])):
            raise RuntimeError('工具存在运行或待核对任务，请先处理再升级')
        Path(os.path.join(backup, 'previous.json')).write_text(json.dumps(old))
        if not frontend_only:
            run(['docker', 'compose', '-p', 'autoship', '-f', old['compose'], 'stop', 'autoship'])
            paused = True
            print('备份工具持久数据和部署配置…', flush=True)
            backup_data = os.path.join(backup, 'data')
            os.mkdir(backup_data, 0o700)
            helper(data, backup_data, 'cp -a /source/. /dest/')
            backup_complete = True
        else:
            print('仅切换前端文件，保留后端进程与数据；已备份前一版本记录。', flush=True)
    if not old and not os.path.isfile(os.path.join(data, 'state.json')):
        if len(p['adminPassword']) < 12 or len(p['adminPassword'].encode()) > 72:
            raise RuntimeError('首次管理员密码需 12–72 字节')
        with open(os.path.join(data, 'bootstrap-password'), 'x') as f:
            f.write(p['adminPassword'])
        os.chmod(os.path.join(data, 'bootstrap-password'), 0o600)
    if not frontend_only:
        helper(data, data, 'chown -R 10001:10001 /dest && chmod 700 /dest')
    config = {'services': {'autoship': {'image': image, 'container_name': container, 'restart': 'unless-stopped', 'read_only': True, 'cap_drop': ['ALL'], 'security_opt': ['no-new-privileges:true'], 'tmpfs': ['/tmp'], 'ports': [str(p['bind']) + ':' + str(p['port']) + ':8088'], 'volumes': [data + ':/data'], 'environment': {'AUTOSHIP_ADMIN_USER': p['admin'], 'AUTOSHIP_ADMIN_PASSWORD_FILE': '/data/bootstrap-password', 'AUTOSHIP_SECURE_COOKIE': 'true' if p['secureCookie'] else 'false'}, 'healthcheck': {'test': ['CMD', 'wget', '-q', '-O', '-', 'http://127.0.0.1:8088/healthz'], 'interval': '10s', 'timeout': '5s', 'retries': 3, 'start_period': '5s'}}}}
    if old:
        config = copy.deepcopy(old_config)
    service = config['services']['autoship']
    service['image'] = image
    volumes = service.setdefault('volumes', [])
    if not mounted:
        for mount in volumes:
            target = mount.split(':')[1] if isinstance(mount, str) else mount.get('target', '')
            if target == '/opt/autoship' or target.startswith('/opt/autoship/'):
                raise RuntimeError('原配置已有冲突的应用目录挂载，拒绝迁移')
        volumes.append({'type': 'bind', 'source': app_root, 'target': '/opt/autoship', 'read_only': True, 'bind': {'create_host_path': False}})
    service['entrypoint'] = ['/opt/autoship/autoship']
    service['working_dir'] = '/opt/autoship'
    environment = service.get('environment') or {}
    if isinstance(environment, list):
        environment = dict(item.split('=', 1) if '=' in item else (item, None) for item in environment)
    environment['AUTOSHIP_WEB_DIR'] = '/opt/autoship/web'
    # 飞牛只提供公司工作台，旧更新入口从 GitHub 签名目录转接；业务数据仍使用原挂载。
    environment['AUTOSHIP_WORKSPACE_ONLY'] = 'true'
    environment['AUTOSHIP_DISTRIBUTION_ENABLED'] = 'true'
    previous_environment = dict(item.split('=', 1) for item in existing['Config'].get('Env', []) if '=' in item) if existing else {}
    environment_changed = any(previous_environment.get(key) != value for key, value in environment.items())
    if frontend_only and environment_changed:
        raise RuntimeError('首次启用公司工作台及统一更新源需要前后端一起部署')
    service['environment'] = environment
    documents_changed = configure_document_mount(service, existing, mode == 'frontend')
    Path(compose).write_text(json.dumps(config, ensure_ascii=False))
    os.chmod(compose, 0o600)
    # 切换前再核对容器编号，避免检查后被其他管理工具替换。
    if old and state()['Id'] != existing['Id']:
        raise RuntimeError('部署期间工具容器已被替换，拒绝切换')
    changed = True
    switch_components(components)
    if frontend_only:
        print('前端版本已切换，无需重启容器。', flush=True)
    elif mounted and not rebuild and not documents_changed and not environment_changed:
        print('后端版本已切换，仅启动原 OpsDeck 容器。', flush=True)
        # 上方已停止并备份数据，重新启动同一容器即可加载新的程序链接。
        run(['docker', 'start', existing['Id']])
    else:
        print('配置只读应用挂载并启动 OpsDeck 容器…', flush=True)
        up(compose)
    check(image_id, expected_html)
    if maintenance:
        helper(data, data, 'rm -f /dest/maintenance.lock')
        maintenance = False
    next_version = current_file + '.' + p['id'] + '.tmp'
    component_versions = dict((old or {}).get('componentVersions', {}))
    if release_version:
        for scope in (['frontend', 'backend'] if mode == 'all' else [mode]):
            component_versions[scope] = release_version['version']
    Path(next_version).write_text(json.dumps({'id': p['id'], 'image': image, 'imageId': image_id, 'compose': compose, 'backup': backup, 'port': old.get('port', p['port']) if old else p['port'], 'mode': mode, 'layout': 'mounted-v1', 'components': components, 'componentVersions': component_versions}))
    os.replace(next_version, current_file)
    print({'all': '前后端', 'backend': '后端', 'frontend': '前端'}[mode] + '部署已完成，程序版本和备份均已保留。', flush=True)
except Exception as e:
    print(str(e), flush=True)
    if changed and old:
        try:
            if not frontend_only:
                run(['docker', 'compose', '-p', 'autoship', '-f', compose, 'stop', 'autoship'])
            restore_components()
            if not frontend_only:
                if not backup_complete:
                    raise RuntimeError('数据备份未完成，拒绝覆盖当前数据')
                failed_data = os.path.join(base, 'data.failed.' + p['id'])
                os.rename(data, failed_data)
                os.mkdir(data, 0o700)
                helper(os.path.join(backup, 'data'), data, 'cp -a /source/. /dest/')
                helper(data, data, 'rm -f /dest/maintenance.lock')
                up(old['compose'])
            else:
                helper(data, data, 'rm -f /dest/maintenance.lock')
            maintenance = False
            if mounted:
                previous_html = Path(validate_component('frontend', previous_components['frontend']), 'index.html').read_text(encoding='utf-8')
            else:
                previous_html = run(['docker', 'exec', container, 'cat', '/app/web/index.html'])
            check(existing['Image'], previous_html)
            print('已确认恢复原工具版本；前端单独更新失败不会回退工具数据。', flush=True)
        except Exception as restore_error:
            print('原工具恢复未确认完成：' + str(restore_error) + '；请保留备份和版本目录供检查。', flush=True)
    elif paused and old:
        try:
            helper(data, data, 'rm -f /dest/maintenance.lock')
            up(old['compose'])
        except Exception:
            print('原工具重新启动未确认完成，请保留备份供检查。', flush=True)
    elif maintenance:
        try:
            helper(data, data, 'rm -f /dest/maintenance.lock')
        except Exception:
            print('维护标记未移除，请核对工具状态。', flush=True)
    elif changed:
        print('首次部署未确认完成，请保留数据与版本目录供检查。', flush=True)
    sys.exit(1)

try:
    publish_release_metadata()
except Exception as publish_error:
    print('应用已部署，但版本或桌面更新发布失败：' + str(publish_error) + '；原桌面更新入口未确认变更，请使用原部署包重试。', flush=True)
    sys.exit(1)

try:
    record_successful_release(release_manifest)
except Exception as log_error:
    # 应用已经通过健康检查，日志写入失败不能再回退健康版本或冒充记录成功。
    print('程序部署成功，但更新日志未能保存：' + str(log_error) + '；请保留本次部署目录中的 changelog.json 供补记。', flush=True)

# 清理只处理镜像，不删除仍被版本链接引用的程序目录；失败不回滚已健康运行的版本。
if p.get('cleanupImages', True):
    try:
        cleanup_autoship_images(base, image, old['image'] if old else None, p.get('keepImages', 1), run)
    except Exception:
        print('部署成功，但历史镜像清理未完成；镜像已保留，可稍后重试。', flush=True)
