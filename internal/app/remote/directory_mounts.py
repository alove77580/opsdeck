# 作者：Lethe；创建日期：2026-10-15。
# 发布和恢复共用持久目录处理，仅修改明确选中的目录与服务。
import base64, copy, hashlib, json, os, posixpath, re, shutil, tarfile, tempfile, urllib.parse, uuid
from pathlib import Path


def paths_overlap(a, b):
    return a == b or a.startswith(b.rstrip('/') + '/') or b.startswith(a.rstrip('/') + '/')


def effective_mounts(live):
    return [{'type': m['Type'], 'source': m.get('Name') if m['Type'] == 'volume' else m.get('Source', ''), 'target': m['Destination'].rstrip('/') or '/', 'readOnly': not m.get('RW', True)} for m in live.get('Mounts') or [] if m.get('Type') in ('bind', 'volume', 'tmpfs')]


def merge_mounts(existing, configured):
    result = copy.deepcopy(existing)
    for item in configured or []:
        matches = [m for m in result if paths_overlap(m['target'], item['target'])]
        if matches:
            if len(matches) != 1 or matches[0]['target'] != item['target'] or matches[0]['type'] != 'bind' or matches[0]['source'] != item['source'] or bool(matches[0].get('readOnly')) != bool(item.get('readOnly')):
                raise RuntimeError('目录映射与现有挂载冲突，禁止覆盖原有数据：' + item['target'])
        else:
            result.append(dict(item, type='bind'))
    return result


def apply_runtime_mounts(payload, configured):
    host = payload['HostConfig']
    existing = [{'type': m['Type'], 'source': m.get('Source', ''), 'target': m['Target'], 'readOnly': m.get('ReadOnly', False)} for m in host.get('Mounts') or []]
    merged = merge_mounts(existing, configured)
    original = {m['Target']: m for m in host.get('Mounts') or []}
    host['Mounts'] = [copy.deepcopy(original[m['target']]) if m['target'] in original else {'Type': 'bind', 'Source': m['source'], 'Target': m['target'], 'ReadOnly': m.get('readOnly', False)} for m in merged]
    return payload


def apply_compose_mounts(service, configured):
    volumes = service.setdefault('volumes', [])
    for item in configured or []:
        for old in volumes:
            if not isinstance(old, dict):
                raise RuntimeError('Compose 挂载尚未标准化，拒绝修改')
            if paths_overlap(old['target'], item['target']):
                if old['target'] != item['target'] or old.get('type') != 'bind' or old.get('source') != item['source'] or bool(old.get('read_only')) != bool(item.get('readOnly')):
                    raise RuntimeError('Compose 目录映射与持久配置冲突：' + item['target'])
                break
        else:
            volumes.append({'type': 'bind', 'source': item['source'], 'target': item['target'], 'read_only': item.get('readOnly', False), 'bind': {'create_host_path': False}})


def check_mapping_paths(mapping, jar_path, image_jar, backup):
    source, target = mapping['source'], mapping['target']
    if not os.path.isabs(source) or os.path.normpath(source) != source or os.path.realpath(source) != source or not target.startswith('/') or posixpath.normpath(target) != target:
        raise RuntimeError('映射目录不是规范绝对路径或包含软链接')
    for value in (source, target):
        if value == '/' or any(ch in value for ch in ',\x00\r\n$') or ('\\' in value and (value == target or os.sep == '/')) or any(value == root or value.startswith(root + '/') for root in ('/proc', '/sys', '/dev', '/etc', '/bin', '/sbin', '/usr', '/boot', '/run', '/var/run')):
            raise RuntimeError('目录映射不能指向系统目录或包含特殊字符')
    if image_jar and (image_jar == target or image_jar.startswith(target + '/')):
        raise RuntimeError('目录映射会遮挡镜像中的 JAR')
    if jar_path == source or jar_path.startswith(source + os.sep) or paths_overlap(source, backup):
        raise RuntimeError('宿主映射目录不能包含 JAR 或备份目录')
    if os.path.lexists(source) and not os.path.isdir(source):
        raise RuntimeError('宿主映射路径不是普通目录')


def initialize_mapping(live, item, run):
    source, target = item['source'], item['target']
    # 首次增加映射只检查原目录；文件在构建成功并停止当前服务后统一备份迁移。
    script = 'p=$1; while [ "$p" != / ]; do if [ -L "$p" ]; then echo invalid; exit; fi; p=${p%/*}; [ -n "$p" ] || p=/; done; if [ -d "$1" ]; then entries=$(ls -A -- "$1") || exit 1; if [ -n "$entries" ]; then echo data; else echo empty; fi; elif [ -e "$1" ]; then echo invalid; else echo missing; fi'
    state = run(['docker', 'exec', '--user', '0', live['Id'], '/bin/sh', '-ec', script, 'autoship', target]).strip()
    if state not in ('data', 'empty', 'missing'):
        raise RuntimeError('无法确认容器原目录状态，拒绝覆盖：' + target)
    if os.path.isdir(source):
        return
    if not item.get('initialize'):
        raise RuntimeError('宿主目录不存在，请创建或明确启用首次创建：' + source)
    parent = os.path.dirname(source)
    os.makedirs(parent, mode=0o755, exist_ok=True)
    if os.path.realpath(parent) != parent:
        raise RuntimeError('宿主目录父级包含软链接')
    # 先限制新目录访问范围，随后通过同镜像的实际用户检查并按需授权。
    os.mkdir(source, 0o700)


def mount_probe_args(live, mount, as_root=False):
    args = ['docker', 'run', '--rm', '--network', 'none', '--read-only', '--security-opt', 'no-new-privileges']
    cfg = live.get('Config') or {}
    userns = (live.get('HostConfig') or {}).get('UsernsMode')
    if userns:
        args += ['--userns', userns]
    if as_root:
        # 只授权修改这一个挂载目录的属主及权限，不使用特权容器。
        args += ['--user', '0:0', '--cap-drop', 'ALL', '--cap-add', 'CHOWN', '--cap-add', 'FOWNER', '--cap-add', 'DAC_OVERRIDE']
    else:
        if cfg.get('User'):
            args += ['--user', cfg['User']]
        for group in (live.get('HostConfig') or {}).get('GroupAdd') or []:
            args += ['--group-add', str(group)]
    args += ['--mount', 'type=' + mount['type'] + ',source=' + mount['source'] + ',target=' + mount['target'], '--entrypoint', '/bin/sh', live['Image']]
    return args


def repair_mapping_permissions(live, mount, run):
    # 与写入探针使用相同镜像、运行用户和用户命名空间，避免直接拿容器 UID 修改宿主属主。
    try:
        identity = run(mount_probe_args(live, mount) + ['-ec', 'command -v mktemp >/dev/null; command -v rmdir >/dev/null; id -u; id -g']).split()
        if len(identity) != 2 or not all(value.isascii() and value.isdigit() for value in identity):
            raise ValueError('运行用户编号无效')
    except Exception:
        raise RuntimeError('无法执行目录写入检查，请检查镜像是否包含 /bin/sh、id、mktemp 和 rmdir：' + mount['target']) from None
    # 仅修复选中目录本身；属主设为容器用户并使用 0700，不递归修改父目录和内部文件。
    script = 'test ! -L "$1"; test -d "$1"; chown "$2:$3" "$1"; chmod 0700 "$1"'
    try:
        run(mount_probe_args(live, mount, as_root=True) + ['-ec', script, 'autoship', mount['target'], *identity])
    except Exception:
        raise RuntimeError('自动设置目录属主或权限失败，请检查 Docker 授权、NAS ACL 或文件系统是否只读：' + mount['source']) from None
    globals().get('emit', lambda message: None)('已自动设置持久目录属主及 0700 权限（UID:GID=' + ':'.join(identity) + '），未递归修改文件：' + mount['source'])


def probe_writable(live, mount, target, run, repair=False):
    if mount['type'] not in ('bind', 'volume') or mount.get('readOnly'):
        raise RuntimeError('上传目录必须使用可写的持久挂载：' + target)
    if any(ch in mount['source'] + mount['target'] for ch in ',\r\n\x00'):
        raise RuntimeError('挂载路径无法安全执行写入检查')
    args = mount_probe_args(live, mount) + ['-ec', 'test -d "$1"; d=$(mktemp -d "$1/.autoship-write-XXXXXX"); rmdir -- "$d"', 'autoship', target]
    try:
        run(args)
    except Exception:
        if not repair:
            raise RuntimeError('容器运行用户无法写入持久目录，可勾选“允许创建宿主目录并自动修复权限”后重试；镜像需支持 /bin/sh：' + target) from None
        repair_mapping_permissions(live, mount, run)
        try:
            run(args)
        except Exception:
            raise RuntimeError('自动设置权限后仍无法写入持久目录，请检查 NAS ACL、用户命名空间及镜像工具支持：' + target) from None


def prepare_directory_mounts(live, configured, upload_dir, jar_path, image_jar, backup, run, migrations=None, inspect_original=True):
    existing = effective_mounts(live)
    configured = configured or []
    for i, item in enumerate(configured):
        check_mapping_paths(item, jar_path, image_jar, backup)
        if any(paths_overlap(item['target'], old['target']) or paths_overlap(item['source'], old['source']) for old in configured[:i]):
            raise RuntimeError('新增目录映射存在重复或父子覆盖关系')
    merged = merge_mounts(existing, configured)
    covered = [m for m in merged if upload_dir and (upload_dir == m['target'] or upload_dir.startswith(m['target'].rstrip('/') + '/'))]
    if upload_dir and not covered:
        raise RuntimeError('上传目录尚未持久化映射，请在发布窗口配置：' + upload_dir)
    for item in configured:
        if inspect_original and not any(m['target'] == item['target'] for m in existing):
            initialize_mapping(live, item, run)
            if migrations is not None:
                # 即使此刻目录为空，也要在停服后重新读取，覆盖构建期间新增的文件。
                migrations.append(dict(item))
    # 以新镜像相同的运行用户真实创建并删除一个空探针目录，不修改已有文件。
    for item in configured:
        if not item.get('readOnly'):
            probe_writable(live, dict(item, type='bind'), item['target'], run, repair=bool(item.get('initialize')))
    if upload_dir:
        probe_writable(live, max(covered, key=lambda m: len(m['target'])), upload_dir, run)
    return configured


def migration_file_digest(path):
    digest = hashlib.sha256()
    with open(path, 'rb') as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b''):
            digest.update(chunk)
    return digest.hexdigest()


def stage_migration_files(helper, stage, saved, entries, identity, run):
    # 通过 Engine 写入同一用户命名空间的挂载，SSH 账号不必拥有应用 UID 的文件权限。
    with tempfile.TemporaryFile(dir=saved) as stream:
        with tarfile.open(fileobj=stream, mode='w') as archive:
            for entry in entries:
                member = tarfile.TarInfo(entry['path'])
                member.uid, member.gid = map(int, identity)
                member.mtime = entry['mtime']
                if entry.get('directory'):
                    member.type, member.mode = tarfile.DIRTYPE, 0o700
                    archive.addfile(member)
                else:
                    member.size, member.mode = entry['size'], 0o600 | (entry['mode'] & 0o100)
                    with open(os.path.join(saved, 'files', *entry['path'].split('/')), 'rb') as source:
                        archive.addfile(member, source)
        size = stream.tell()
        stream.seek(0)
        conn = engine_connection(run)
        try:
            path = '/containers/' + urllib.parse.quote(helper, safe='') + '/archive?path=' + urllib.parse.quote(stage, safe='')
            conn.request('PUT', path, stream, {'Content-Type': 'application/x-tar', 'Content-Length': str(size)})
            response = conn.getresponse()
            response.read()
            if response.status != 200:
                raise RuntimeError('迁移暂存文件传输失败，HTTP 状态：' + str(response.status))
        finally:
            conn.close()


def check_migration_batch(helper, stage, target, entries, identity, run, commit=False):
    # 所有路径作为位置参数传递，不拼接业务文件名为 Shell 代码。
    script = '''root=$1; stage=$2; uid=$3; gid=$4; action=$5; shift 5
fail() { echo "$1"; exit 0; }
check_parents() {
    p=$1
    while [ "$p" != "$root" ]; do
        case "$p" in "$root"/*) ;; *) fail invalid_path ;; esac
        [ ! -L "$p" ] || fail symlink
        if [ -e "$p" ] && [ ! -d "$p" ]; then fail conflict; fi
        p=${p%/*}
    done
}
ensure_dir() {
    if [ "$1" = "$root" ]; then return; fi
    [ ! -L "$1" ] || fail symlink
    if [ -e "$1" ]; then [ -d "$1" ] || fail conflict; return; fi
    ensure_dir "${1%/*}"
    mkdir -- "$1"; chown "$uid:$gid" "$1"; chmod 0700 "$1"
}
verify_file() {
    [ ! -L "$1" ] && [ -f "$1" ] || fail conflict
    actual=$(sha256sum -- "$1") || fail checksum
    [ "${actual%% *}" = "$2" ] || fail conflict
}
while [ "$#" -gt 0 ]; do
    kind=$1; relative=$2; hash=$3; shift 3
    dest=$root/$relative
    check_parents "${dest%/*}"
    [ ! -L "$dest" ] || fail symlink
    if [ "$kind" = directory ]; then
        if [ -e "$dest" ] && [ ! -d "$dest" ]; then fail conflict; fi
        if [ "$action" = commit ]; then ensure_dir "$dest"; fi
    else
        if [ -e "$dest" ]; then verify_file "$dest" "$hash"
        elif [ "$action" = commit ]; then
            ensure_dir "${dest%/*}"
            verify_file "$stage/$relative" "$hash"
            chown "$uid:$gid" "$stage/$relative"
            ln -- "$stage/$relative" "$dest"
        fi
        if [ "$action" = commit ]; then verify_file "$dest" "$hash"; fi
    fi
done'''
    for offset in range(0, len(entries), 100):
        args = []
        for entry in entries[offset:offset + 100]:
            args += ['directory' if entry.get('directory') else 'file', entry['path'], entry.get('sha256', '-')]
        result = run(['docker', 'exec', '--user', '0', helper, '/bin/sh', '-ec', script, 'autoship', target, stage, *identity, 'commit' if commit else 'check', *args]).strip()
        if result:
            raise RuntimeError('迁移发现同名不同内容、链接或文件校验异常；原文件、宿主文件和备份均保留：' + target)


def backup_container_directory(live, target, destination, run):
    # 停止后的容器不能执行 exec；通过 Engine 逐级检查链接，再流式备份普通文件。
    conn = engine_connection(run)
    resource = '/containers/' + urllib.parse.quote(live['Id'], safe='') + '/archive?path='
    try:
        parts = target.strip('/').split('/')
        for index in range(len(parts)):
            path = '/' + '/'.join(parts[:index + 1])
            conn.request('HEAD', resource + urllib.parse.quote(path, safe=''))
            response = conn.getresponse()
            response.read()
            if response.status == 404:
                return []
            if response.status != 200:
                raise RuntimeError('无法读取容器目录状态，HTTP 状态：' + str(response.status))
            metadata = json.loads(base64.b64decode(response.getheader('X-Docker-Container-Path-Stat', ''), validate=True))
            if metadata.get('linkTarget') or not int(metadata.get('mode', 0)) & (1 << 31):
                raise RuntimeError('容器迁移目录包含软链接或不是目录：' + path)
        conn.request('GET', resource + urllib.parse.quote(target, safe=''))
        response = conn.getresponse()
        if response.status != 200:
            raise RuntimeError('容器目录备份失败，HTTP 状态：' + str(response.status))
        os.mkdir(destination, 0o700)
        entries, seen = [], set()
        with tarfile.open(fileobj=response, mode='r|*') as archive:
            for member in archive:
                name = member.name.rstrip('/')
                if name.startswith('/') or '\\' in name or any(ch in name for ch in ':\x00\r\n') or any(part in ('', '.', '..') for part in name.split('/')):
                    raise RuntimeError('容器目录备份包含不安全路径')
                prefix, _, relative = name.partition('/')
                if prefix != parts[-1] or name in seen or not (member.isdir() or member.isfile()):
                    raise RuntimeError('容器目录备份包含重复路径、软链接或特殊文件')
                seen.add(name)
                if not relative:
                    if not member.isdir():
                        raise RuntimeError('容器迁移目标不是目录')
                    continue
                output = os.path.join(destination, *relative.split('/'))
                # 不使用解压器的路径或权限恢复功能，不跟随链接，不释放设备或可执行权限。
                if member.isdir():
                    os.makedirs(output, mode=0o700, exist_ok=True)
                    entries.append({'path': relative, 'directory': True, 'mtime': member.mtime, 'mode': member.mode, 'uid': member.uid, 'gid': member.gid})
                else:
                    os.makedirs(os.path.dirname(output), mode=0o700, exist_ok=True)
                    if shutil.disk_usage(destination).free < member.size + 64 * 1024 * 1024:
                        raise RuntimeError('迁移备份磁盘空间不足，原容器文件未修改')
                    with archive.extractfile(member) as source, open(output, 'xb') as dest:
                        os.chmod(output, 0o600)
                        shutil.copyfileobj(source, dest)
                        dest.flush()
                        os.fsync(dest.fileno())
                    if os.path.getsize(output) != member.size:
                        raise RuntimeError('容器目录备份文件长度不一致')
                    os.utime(output, (member.mtime, member.mtime))
                    entries.append({'path': relative, 'size': member.size, 'sha256': migration_file_digest(output), 'mtime': member.mtime, 'mode': member.mode, 'uid': member.uid, 'gid': member.gid})
        # 读到响应结束，避免归档截断或 HTTP 传输失败被误认为备份完成。
        response.read()
        return entries
    finally:
        conn.close()


def migrate_directory_mounts(live, configured, backup, run, report):
    root = os.path.join(backup, 'directory-migrations')
    os.mkdir(root, 0o700)
    for index, item in enumerate(configured):
        source, target = item['source'], item['target']
        if os.path.realpath(source) != source or not os.path.isdir(source):
            raise RuntimeError('迁移宿主目录已变化，原容器文件未修改：' + source)
        saved = os.path.join(root, str(index))
        os.mkdir(saved, 0o700)
        report('开始备份容器原目录，原文件保持不变：' + target)
        entries = backup_container_directory(live, target, os.path.join(saved, 'files'), run)
        record = {'source': source, 'target': target, 'containerId': live['Id'], 'entries': entries}
        Path(os.path.join(saved, 'index.json')).write_text(json.dumps(record, ensure_ascii=False), encoding='utf-8')
        os.chmod(os.path.join(saved, 'index.json'), 0o600)
        if not entries:
            Path(os.path.join(saved, 'verified')).write_text('原目录不存在或为空，无需迁移\n', encoding='utf-8')
            report('停服后已确认原目录不存在或为空，无需迁移：' + target)
            continue
        total = sum(entry.get('size', 0) for entry in entries)
        if shutil.disk_usage(source).free < total + 64 * 1024 * 1024:
            raise RuntimeError('迁移宿主磁盘空间不足，备份和原容器文件均保留')
        if shutil.disk_usage(saved).free < total + 64 * 1024 * 1024:
            raise RuntimeError('迁移归档暂存空间不足，备份和原容器文件均保留')
        mount = dict(item, type='bind')
        identity = run(mount_probe_args(live, mount) + ['-ec', 'id -u; id -g']).split()
        if len(identity) != 2 or not all(value.isascii() and value.isdigit() for value in identity):
            raise RuntimeError('无法确定迁移文件的容器运行用户')
        args = mount_probe_args(live, mount, as_root=True)
        args.insert(2, '--detach')
        for group in (live.get('HostConfig') or {}).get('GroupAdd') or []:
            args[2:2] = ['--group-add', str(group)]
        # 临时容器仅挂载选中的目录，禁用网络和可写根目录；超时退出后自动删除。
        helper = run(args + ['-ec', 'command -v sha256sum >/dev/null; command -v ln >/dev/null; exec sleep 1800']).strip()
        if not re.fullmatch(r'[a-f0-9]{12,64}', helper):
            raise RuntimeError('无法确认迁移临时容器编号')
        stage = target + '/.autoship-migration-' + uuid.uuid4().hex
        try:
            # 先核对全部冲突，再创建暂存目录；仅新增文件通过硬链接原子落盘，绝不覆盖已有路径。
            check_migration_batch(helper, stage, target, entries, identity, run)
            run(['docker', 'exec', '--user', '0', helper, '/bin/sh', '-ec', 'mkdir -- "$1"; chmod 0700 "$1"', 'autoship', stage])
            stage_migration_files(helper, stage, saved, entries, identity, run)
            check_migration_batch(helper, stage, target, entries, identity, run, commit=True)
            # 同名同内容的宿主文件不修改权限，但必须确认应用用户实际可以读取。
            for offset in range(0, len(entries), 100):
                paths = [target + '/' + entry['path'] for entry in entries[offset:offset + 100]]
                try:
                    run(['docker', 'exec', '--user', ':'.join(identity), helper, '/bin/sh', '-ec', 'for p do test -r "$p"; if [ -d "$p" ]; then test -x "$p"; fi; done', 'autoship', *paths])
                except Exception:
                    raise RuntimeError('容器运行用户无法读取迁移文件，宿主已有文件权限保持不变，备份和原文件均保留：' + target) from None
            Path(os.path.join(saved, 'verified')).write_text('SHA-256 校验通过\n', encoding='utf-8')
            report('持久目录自动迁移完成，已核对 ' + str(sum(not entry.get('directory') for entry in entries)) + ' 个文件；备份保留：' + saved)
        finally:
            # 清理失败不影响业务数据，随机暂存目录和备份均可留待核对。
            try:
                run(['docker', 'exec', '--user', '0', helper, '/bin/sh', '-ec', 'test ! -L "$1"; rm -rf -- "$1"', 'autoship', stage])
            except Exception:
                report('迁移临时目录未能清理，原数据和备份保留：' + stage)
            try:
                run(['docker', 'stop', helper])
            except Exception:
                report('迁移临时容器未能立即退出，将在超时后自动退出')


def verify_directory_mounts(live, configured, upload_dir, run):
    actual = effective_mounts(live)
    for item in configured or []:
        if not any(m['type'] == 'bind' and m['source'] == item['source'] and m['target'] == item['target'] and bool(m.get('readOnly')) == bool(item.get('readOnly')) for m in actual):
            raise RuntimeError('新容器未按配置挂载持久目录：' + item['target'])
    targets = {m['target'] for m in configured or [] if not m.get('readOnly')}
    if upload_dir:
        targets.add(upload_dir)
    for target in targets:
        covered = [m for m in actual if target == m['target'] or target.startswith(m['target'].rstrip('/') + '/')]
        if not covered:
            raise RuntimeError('新容器上传目录没有持久挂载：' + target)
        probe_writable(live, max(covered, key=lambda m: len(m['target'])), target, run)
