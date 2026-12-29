# 作者：Lethe；创建日期：2026-12-01。
import os, sys, json, tarfile, hashlib, subprocess, fcntl, re, shutil, base64
from pathlib import Path

p = json.load(sys.stdin)
base, directory = Path(p['base']), Path(p['directory'])
if str(base.resolve()) != str(base) or str(directory.resolve()) != str(directory) or directory != base / 'releases' / p['id']:
    raise RuntimeError('插件发布目录不在已核实的真实路径内')
if not re.fullmatch(r'[0-9]{8}T[0-9]{6}-[a-f0-9]{16}', p['id']):
    raise RuntimeError('插件发布编号无效')
lock = os.fdopen(os.open(base / '.deploy.lock', os.O_CREAT | os.O_RDWR | getattr(os, 'O_NOFOLLOW', 0), 0o600), 'w')
fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
app = base / 'app'
target = app / 'plugin-market'

def no_links(value):
    if value.is_symlink():
        raise RuntimeError('插件发布路径包含软链接')
    if value.is_dir():
        for child in value.iterdir():
            no_links(child)

def digest(file):
    h = hashlib.sha256()
    with file.open('rb') as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b''):
            h.update(chunk)
    return h.hexdigest()

def verify(file, key):
    if file.stat().st_size > 4 * 1024 * 1024:
        raise RuntimeError('插件签名清单过大')
    envelope = json.loads(file.read_text(encoding='utf-8'))
    payload = base64.b64decode(envelope['payload'], validate=True)
    signature = base64.b64decode(envelope['signature'], validate=True)
    payload_file, signature_file = directory / 'verify-payload.bin', directory / 'verify-signature.bin'
    payload_file.write_bytes(payload)
    signature_file.write_bytes(signature)
    result = subprocess.run(['openssl', 'pkeyutl', '-verify', '-pubin', '-inkey', str(key), '-rawin', '-in', str(payload_file), '-sigfile', str(signature_file)], capture_output=True, timeout=15)
    if result.returncode:
        raise RuntimeError('插件签名验证失败或服务器 OpenSSL 不支持 Ed25519')
    return json.loads(payload)

no_links(app / 'plugin-market')
if app.is_symlink() or not app.is_dir():
    raise RuntimeError('应用根目录无效，请先部署后端')
current = json.loads((base / 'current.json').read_text(encoding='utf-8'))
if current.get('layout') != 'mounted-v1':
    raise RuntimeError('插件发布需要挂载模式，请先升级 OpsDeck 后端')
inspection = subprocess.run(['docker', 'inspect', 'autoship-app'], capture_output=True, text=True, timeout=15)
if inspection.returncode:
    raise RuntimeError('OpsDeck 容器不存在')
container = json.loads(inspection.stdout)[0]
if not container.get('State', {}).get('Running') or container['Config'].get('Image') != current['image'] or container['Config'].get('Labels', {}).get('com.docker.compose.project') != 'autoship':
    raise RuntimeError('当前 OpsDeck 服务与部署记录不一致')
if not any(m.get('Source') == str(app) and m.get('Destination') == '/opt/autoship' for m in container.get('Mounts', [])):
    raise RuntimeError('OpsDeck 应用挂载不匹配')
bundle = directory / 'bundle.tar.gz'
if digest(bundle) != p['sha256']:
    raise RuntimeError('插件传输包摘要校验失败')
with tarfile.open(bundle, 'r:gz') as archive:
    members, seen, total = archive.getmembers(), set(), 0
    if len(members) > 100:
        raise RuntimeError('插件发布文件过多')
    for member in members:
        name = member.name.removeprefix('./')
        if name in ['', '.'] and member.isdir():
            continue
        if name in seen or '\\' in name or name.startswith('/') or any(part in ['', '.', '..'] for part in name.split('/')) or not (member.isfile() or member.isdir()) or not (name == 'bundle.json' or name == 'plugin-market' or name.startswith('plugin-market/')):
            raise RuntimeError('插件发布包路径或文件类型无效')
        seen.add(name)
        total += member.size
        if total > 40 * 1024 * 1024:
            raise RuntimeError('插件发布包超过大小限制')
        destination = directory / name
        if member.isdir():
            destination.mkdir(parents=True, exist_ok=True)
        else:
            destination.parent.mkdir(parents=True, exist_ok=True)
            with archive.extractfile(member) as source, destination.open('xb') as out:
                shutil.copyfileobj(source, out)
metadata = json.loads((directory / 'bundle.json').read_text(encoding='utf-8'))
if metadata.get('mode') != 'plugins' or metadata.get('deploymentLayout') != 'mounted-v1' or metadata.get('channel') not in ['stable', 'beta']:
    raise RuntimeError('插件发布元数据无效')
plugin_id, version = metadata['pluginId'], metadata['version']
if not re.fullmatch(r'[a-z][a-z0-9]*(?:[.-][a-z0-9]+)+', plugin_id) or not re.fullmatch(r'[0-9]+\.[0-9]+\.[0-9]+', version):
    raise RuntimeError('插件编号或版本无效')
source = directory / 'plugin-market'
key = source / 'public-key.pem'
pinned = target / 'public-key.pem'
if pinned.exists() and pinned.read_bytes() != key.read_bytes():
    raise RuntimeError('插件发布公钥与已固定的公钥不一致')
api_version = metadata.get('apiVersion', 1)
if api_version not in (1, 2):
    raise RuntimeError('插件接口版本无效')
catalog_name = (('catalog-v2.json' if metadata['channel'] == 'stable' else 'catalog-v2-beta.json') if api_version == 2 else ('catalog.json' if metadata['channel'] == 'stable' else 'catalog-beta.json'))
catalog = verify(source / catalog_name, key)
release_dir = source / 'plugins' / plugin_id / 'versions' / version
withdraw = metadata.get('operation') == 'withdraw'
if catalog.get('schemaVersion') != 1 or catalog.get('channel') != metadata['channel'] or not isinstance(catalog.get('revision'), int) or not isinstance(catalog.get('plugins'), list):
    raise RuntimeError('插件市场清单格式无效')
item = next((item for item in catalog['plugins'] if item.get('manifest', {}).get('id') == plugin_id), None)
if not item or item['manifest'].get('apiVersion') != api_version or item['manifest']['version'] != version or item['url'] != f'plugins/{plugin_id}/versions/{version}/package.opsp':
    raise RuntimeError('插件包与签名清单不一致')
if withdraw:
    release_dir = target / 'plugins' / plugin_id / 'versions' / version
    if not item.get('revoked'):
        raise RuntimeError('撤回操作必须标记为已撤回')
release = verify(release_dir / 'release.json', key)
expected_release = dict(schemaVersion=1, **item)
expected_release['revoked'] = False
if release != expected_release or digest(release_dir / 'package.opsp') != item['sha256'] or (release_dir / 'package.opsp').stat().st_size != item['size']:
    raise RuntimeError('插件包与签名清单不一致')
pointer = target / catalog_name
if (digest(pointer) if pointer.exists() else None) != metadata.get('parentSHA256'):
    raise RuntimeError('线上插件目录在构建后已变化，请重新执行发布脚本，未覆盖任何指针')
if pointer.exists():
    old_catalog = verify(pointer, pinned)
    if catalog['revision'] < old_catalog['revision'] or (catalog['revision'] == old_catalog['revision'] and pointer.read_bytes() != (source / catalog_name).read_bytes()):
        raise RuntimeError('插件目录版本回退或同版本内容冲突')
    old_entries = {x['manifest']['id']: x for x in old_catalog['plugins'] if x['manifest']['id'] != plugin_id}
    new_entries = {x['manifest']['id']: x for x in catalog['plugins'] if x['manifest']['id'] != plugin_id}
    if old_entries != new_entries:
        raise RuntimeError('单插件发布不能改变其他插件条目')
destination = target / 'plugins' / plugin_id / 'versions' / version
target.mkdir(parents=True, exist_ok=True, mode=0o755)
if destination.exists():
    if sorted(x.name for x in destination.iterdir()) != ['package.opsp', 'release.json'] or any((destination / name).read_bytes() != (release_dir / name).read_bytes() for name in ['package.opsp', 'release.json']):
        raise RuntimeError('相同插件版本文件已存在且内容不同，禁止覆盖')
else:
    destination.parent.mkdir(parents=True, exist_ok=True, mode=0o755)
    staging = destination.with_name(version + '.' + p['id'] + '.tmp')
    shutil.copytree(release_dir, staging)
    os.chmod(staging, 0o755)
    for file in staging.iterdir():
        os.chmod(file, 0o644)
    os.replace(staging, destination)
if not pinned.exists():
    pinned.write_bytes(key.read_bytes())
    os.chmod(pinned, 0o644)
# 先通过实际服务验证版本文件能下载，再发布市场目录；检查失败时旧目录保持不变。
result = subprocess.run(['docker', 'exec', 'autoship-app', 'wget', '-qO-', 'http://127.0.0.1:8088/api/plugin-market'], capture_output=True, timeout=15)
if result.returncode or json.loads(result.stdout).get('apiVersion') != 1:
    raise RuntimeError('当前后端尚未支持插件市场，请先发布后端，市场目录未切换')
if api_version == 2 and 2 not in json.loads(result.stdout).get('apiVersions', []):
    raise RuntimeError('目标后端尚未支持 v2 插件市场，市场目录未切换')
check = subprocess.run(['docker', 'exec', 'autoship-app', 'wget', '-T', '15', '-qO-', 'http://127.0.0.1:8088/plugin-market/' + item['url']], capture_output=True, timeout=30)
if check.returncode or len(check.stdout) != item['size'] or hashlib.sha256(check.stdout).hexdigest() != item['sha256']:
    raise RuntimeError('真实插件下载路由校验失败，市场目录未切换')
if pointer.exists():
    backup = base / 'backups' / p['id']
    backup.mkdir(parents=True, exist_ok=True, mode=0o700)
    shutil.copyfile(pointer, backup / catalog_name)
temporary = target / (catalog_name + '.' + p['id'] + '.tmp')
temporary.write_bytes((source / catalog_name).read_bytes())
os.chmod(temporary, 0o644)
os.replace(temporary, pointer)
print(f'插件发布成功：{plugin_id} {version}，通道 {metadata["channel"]}。OpsDeck 容器未重启。', flush=True)
shutil.rmtree(directory)
