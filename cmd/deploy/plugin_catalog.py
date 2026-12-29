# 作者：Lethe；创建日期：2026-12-03。
import json
import os
import stat
import subprocess
import sys
from pathlib import Path

p = json.load(sys.stdin)
base = Path(p['base'])
channel = p['channel']
api_version = p.get('apiVersion', 1)
if api_version not in (1, 2):
    raise RuntimeError('插件接口版本无效')
if channel not in ('stable', 'beta'):
    raise RuntimeError('插件通道无效')
if not str(base).startswith('/vol1/') or str(base.resolve()) != str(base) or str(base) in ('/vol1/example-share', '/vol1/example-work'):
    raise RuntimeError('插件查询位置必须是已核实的独立部署目录')
app = base / 'app'
market = app / 'plugin-market'
for path in (base / 'current.json', app, market):
    if path.is_symlink() or str(path.resolve()) != str(path):
        raise RuntimeError('插件查询路径包含软链接')
current = json.loads((base / 'current.json').read_text(encoding='utf-8'))
if current.get('layout') != 'mounted-v1' or not app.is_dir():
    raise RuntimeError('插件市场需要挂载模式，请先升级目标后端')
inspection = subprocess.run(['docker', 'inspect', 'autoship-app'], capture_output=True, text=True, timeout=15)
if inspection.returncode:
    raise RuntimeError('目标服务器没有运行 OpsDeck 容器')
container = json.loads(inspection.stdout)[0]
if not container.get('State', {}).get('Running') or container['Config'].get('Image') != current.get('image') or container['Config'].get('Labels', {}).get('com.docker.compose.project') != 'autoship':
    raise RuntimeError('目标服务与部署记录不一致')
if not any(m.get('Source') == str(app) and m.get('Destination') == '/opt/autoship' for m in container.get('Mounts', [])):
    raise RuntimeError('目标应用的实际挂载与查询目录不一致')
health = subprocess.run(['docker', 'exec', 'autoship-app', 'wget', '-q', '-O', '-', 'http://127.0.0.1:8088/api/plugin-market'], capture_output=True, text=True, timeout=15)
if health.returncode or json.loads(health.stdout).get('apiVersion') != 1:
    raise RuntimeError('目标后端尚未支持插件市场，请先升级后端')
if api_version == 2 and 2 not in json.loads(health.stdout).get('apiVersions', []):
    raise RuntimeError('目标后端尚未支持 v2 插件市场，请先升级后端')
catalog = None
pointer = market / (('catalog-v2.json' if channel == 'stable' else 'catalog-v2-beta.json') if api_version == 2 else ('catalog.json' if channel == 'stable' else 'catalog-beta.json'))
try:
    fd = os.open(pointer, os.O_RDONLY | os.O_NOFOLLOW)
except FileNotFoundError:
    pass
else:
    with os.fdopen(fd, 'rb') as stream:
        info = os.fstat(stream.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_size > 4 * 1024 * 1024:
            raise RuntimeError('目标插件目录文件类型或大小无效')
        raw = stream.read(4 * 1024 * 1024 + 1)
        if len(raw) > 4 * 1024 * 1024:
            raise RuntimeError('目标插件目录过大')
        catalog = raw.decode('utf-8')
# 只返回所选服务器的原始签名目录，由本机受信任公钥继续验签。
print(json.dumps({'channel': channel, 'apiVersion': api_version, 'catalog': catalog}, ensure_ascii=False))
