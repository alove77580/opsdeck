# 作者：Lethe；创建日期：2026-11-20。
# 先预览再按完整编号删除，执行前重新核对引用和身份，不强制停止容器或删除挂载数据。
import hashlib, json, os, re, subprocess, sys
from pathlib import Path


class CleanupRejected(RuntimeError):
    pass


def run(args):
    result = subprocess.run(['docker'] + args, capture_output=True, text=True, timeout=120)
    if result.returncode:
        raise RuntimeError('Docker 命令未完成：' + ' '.join(args[:2]))
    return result.stdout


def inspect_many(kind, identifiers):
    rows = []
    for start in range(0, len(identifiers), 100):
        rows.extend(json.loads(run([kind, 'inspect'] + identifiers[start:start + 100])))
    return rows


def backup_references(entries):
    refs = set()
    def collect(value):
        if isinstance(value, str): refs.add(value)
        elif isinstance(value, list):
            for child in value: collect(child)
        elif isinstance(value, dict):
            for key, child in value.items():
                refs.add(key)
                collect(child)
    for entry in entries:
        directory = Path(entry['path'])
        if not directory.is_absolute() or directory.name != entry['taskId'] or directory.is_symlink() or os.path.realpath(directory) != str(directory):
            raise RuntimeError('备份路径无法确认，停止清理预览')
        if not directory.exists(): continue
        # 只读取任务目录顶层的 JSON 快照，不扫描业务目录，不向界面暴露配置内容。
        with os.scandir(directory) as files:
            for entry_info in files:
                if not entry_info.name.endswith('.json'): continue
                filename = Path(entry_info.path)
                if filename.is_symlink() or not filename.is_file():
                    raise RuntimeError('备份快照无法安全读取')
                collect(json.loads(filename.read_text(encoding='utf-8')))
    return refs


def fingerprint(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(',', ':')).encode()).hexdigest()


def inventory(entries, focus=None):
    refs = backup_references(entries)
    def identifiers(kind, args):
        if focus and kind != focus['kind'] and not (kind == 'image' and focus['kind'] == 'dangling'):
            return []
        values = sorted(set(run(args).split()))
        return [value for value in values if value == focus['id']] if focus else values
    # 逐项复核只读取选中资源；镜像、网络和卷仍需核对全部容器引用。
    container_ids = run(['container', 'ls', '-aq', '--no-trunc']).split()
    if focus and focus['kind'] == 'container': container_ids = [value for value in container_ids if value == focus['id']]
    containers = inspect_many('container', container_ids)
    images = inspect_many('image', identifiers('image', ['image', 'ls', '-aq', '--no-trunc']))
    networks = inspect_many('network', identifiers('network', ['network', 'ls', '-q', '--no-trunc']))
    volumes = inspect_many('volume', identifiers('volume', ['volume', 'ls', '-q']))
    used_images, used_volumes, used_networks = set(), set(), set()
    for container in containers:
        used_images.add(container['Image'])
        for mount in container.get('Mounts') or []:
            if mount.get('Type') == 'volume': used_volumes.add(mount['Name'])
        used_networks.update((container.get('NetworkSettings') or {}).get('Networks') or {})
        mode = (container.get('HostConfig') or {}).get('NetworkMode', '')
        used_networks.add(mode)
    rows, warnings = [], []
    def add(kind, identifier, name, size, protected, identity):
        rows.append({'kind': kind, 'id': identifier, 'name': name, 'size': size, 'protected': protected, 'fingerprint': fingerprint(identity)})
    for container in containers:
        state = container.get('State') or {}
        if state.get('Status') not in ('created', 'exited', 'dead') or state.get('Running') or state.get('Restarting') or state.get('Paused'): continue
        name = container.get('Name', '').lstrip('/')
        protected = '发布备份或回滚容器' if container['Id'] in refs or '-autoship-' in name else ''
        identity = [container['Id'], name, state, container.get('RestartCount'), container['Image'], container.get('Mounts'), container.get('Config'), container.get('HostConfig')]
        add('container', container['Id'], name, None, protected, identity)
    for image in images:
        tags = [tag for tag in image.get('RepoTags') or [] if tag != '<none>:<none>']
        digests = image.get('RepoDigests') or []
        if image['Id'] in used_images: continue
        protected = '发布备份或独立发布镜像' if any(value in refs for value in [image['Id']] + tags + digests) or any(tag.startswith(('autoship-backup/', 'autoship-release/', 'autoship-script-backup/')) for tag in tags) else ''
        if ((image.get('Config') or {}).get('Labels') or {}).get('io.autoship.build_strategy'):
            protected = protected or 'OpsDeck 发布构建镜像'
        add('image' if tags or digests else 'dangling', image['Id'], ', '.join(tags or digests) or '<none>', image.get('Size'), protected, [image['Id'], sorted(tags), sorted(digests)])
    for network in networks:
        if network.get('Containers') or network['Name'] in used_networks or network['Id'] in used_networks: continue
        protected = '系统内置网络' if network['Name'] in ('bridge', 'host', 'none') or network.get('Ingress') or network.get('Scope') != 'local' else '发布备份引用的网络' if network['Name'] in refs or network['Id'] in refs else ''
        add('network', network['Id'], network['Name'], None, protected, network)
    for volume in volumes:
        if volume['Name'] in used_volumes: continue
        protected = '发布备份引用的数据卷' if volume['Name'] in refs else ''
        add('volume', volume['Name'], volume['Name'], None, protected, volume)
    # Buildx 不可用时保留其他清理能力；缓存仅限当前构建器且至少 24 小时未使用。
    if not focus or focus['kind'] == 'cache':
        try:
            caches = [json.loads(line) for line in run(['buildx', 'du', '--format=json', '--filter', 'until=24h']).splitlines() if line.strip()]
            for cache in caches:
                if focus and cache.get('ID') != focus['id']: continue
                if cache.get('Reclaimable') is not True or not re.fullmatch(r'[A-Za-z0-9_-]+', cache.get('ID', '')): continue
                add('cache', cache['ID'], '构建缓存 · ' + cache['ID'], int(cache.get('Size') or 0), '', cache)
        except (RuntimeError, ValueError):
            warnings.append('当前构建器不支持缓存预览；镜像、容器、网络和数据卷仍可单独清理。')
    return {'items': rows, 'warnings': warnings}


def emit(message):
    print(json.dumps({'message': message}, ensure_ascii=False), flush=True)


def cleanup(p):
    items = p.get('items') or []
    if not 1 <= len(items) <= 200 or len({(item['kind'], item['id']) for item in items}) != len(items):
        raise CleanupRejected('清理对象数量无效或重复')
    current = {(item['kind'], item['id']): item for item in inventory(p['entries'])['items']}
    # 任意一个对象发生变化时整批拒绝，不能把旧预览扩大成全局 prune。
    for item in items:
        row = current.get((item['kind'], item['id']))
        if not row or row['protected'] or row['fingerprint'] != item['fingerprint']:
            raise CleanupRejected('选中资源已变化、被使用或受保护，请重新预览')
    emit('清理范围与备份引用已核对，共 ' + str(len(items)) + ' 项')
    for item in items:
        emit('已确认清理对象：' + item['kind'] + ' / ' + item['id'])
    deleted, skipped = 0, 0
    for item in items:
        # 每次删除前重新读取引用，容器删除后新增的悬空镜像或闲置卷不会自动加入清理。
        latest = {(row['kind'], row['id']): row for row in inventory(p['entries'], item)['items']}.get((item['kind'], item['id']))
        if not latest or latest['protected'] or latest['fingerprint'] != item['fingerprint']:
            skipped += 1
            emit('资源状态变化，已跳过：' + item['id'])
            continue
        kind, identifier = item['kind'], item['id']
        command = {'dangling': ['image', 'rm', '--no-prune', identifier], 'image': ['image', 'rm', '--no-prune', identifier], 'container': ['container', 'rm', identifier], 'network': ['network', 'rm', identifier], 'volume': ['volume', 'rm', identifier], 'cache': ['buildx', 'prune', '--force', '--filter', 'id=' + identifier, '--filter', 'until=24h']}[kind]
        try:
            run(command)
            checked = inventory(p['entries'], item)
            if kind == 'cache' and checked['warnings']:
                raise RuntimeError('缓存清理结果无法确认')
            remaining = checked['items']
            # 缓存命令成功可能只是未匹配到资源，仍需确认选中编号已消失。
            if any(row['kind'] == kind and row['id'] == identifier for row in remaining):
                raise RuntimeError('资源仍存在')
            deleted += 1
            emit('已清理：' + kind + ' / ' + identifier)
        except RuntimeError:
            skipped += 1
            emit('资源删除未完成或结果未确认，请重新预览核对：' + identifier)
    emit('清理完成：已删除 ' + str(deleted) + ' 项，跳过或失败 ' + str(skipped) + ' 项；数据卷删除不可恢复')
    return 'failed' if skipped else 'succeeded'


def main(p):
    if p['action'] == 'preview':
        print(json.dumps(inventory(p['entries']), ensure_ascii=False))
        return
    try:
        if p['action'] != 'cleanup': raise CleanupRejected('清理操作无效')
        status = cleanup(p)
    except CleanupRejected as error:
        emit(str(error))
        status = 'failed'
    except Exception as error:
        emit(str(error))
        status = 'interrupted'
    print(json.dumps({'status': status}), flush=True)


if __name__ == '__main__':
    main(json.load(sys.stdin))
