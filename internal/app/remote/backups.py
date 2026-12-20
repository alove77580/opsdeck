# 作者：Lethe；创建日期：2026-10-15。
import json
import os
import re
import shutil
import stat
import sys
import time
import subprocess

p = json.load(sys.stdin)
if p['action'] not in ('list', 'delete') or not re.fullmatch('[a-f0-9]{32}', p['serverId']):
    raise RuntimeError('备份管理参数无效')

def validate(entry):
    task = entry['taskId']
    directory = entry['path']
    if not re.fullmatch('[a-f0-9]{32}', task) or not os.path.isabs(directory):
        raise RuntimeError('备份编号或路径无效')
    namespace = os.path.dirname(directory)
    root = os.path.dirname(namespace)
    if os.path.basename(directory) != task or os.path.basename(namespace) != p['serverId']:
        raise RuntimeError('备份不属于当前服务器和任务')
    if directory != os.path.normpath(directory) or os.path.realpath(directory) != directory:
        raise RuntimeError('备份路径包含软链接或非规范路径')
    if root in ('/', '/tmp', '/var/tmp') or root.startswith(('/tmp/', '/var/tmp/', '/proc/', '/sys/', '/dev/')):
        raise RuntimeError('备份根目录不安全')
    if os.path.lexists(directory) and not stat.S_ISDIR(os.lstat(directory).st_mode):
        raise RuntimeError('备份路径不是普通目录')
    manifest = os.path.join(directory, 'manifest.json')
    if os.path.lexists(manifest):
        if not stat.S_ISREG(os.lstat(manifest).st_mode):
            raise RuntimeError('备份清单不是普通文件')
        with open(manifest, encoding='utf-8') as f:
            m = json.load(f)
        if m.get('serverId') != p['serverId'] or m.get('taskId') != task:
            raise RuntimeError('备份清单归属不一致')
        # 只采用完整备份的时间，旧清单沿用服务端提供的任务时间。
        if 'backupCompletedAt' in m:
            seconds, nanos = divmod(m['backupCompletedAt'], 1000000000)
            entry['created'] = time.strftime('%Y-%m-%dT%H:%M:%S', time.gmtime(seconds)) + f'.{nanos:09d}Z'
    return directory

def size_of(directory):
    total = 0
    def walk_error(error):
        raise error
    for root, dirs, files in os.walk(directory, followlinks=False, onerror=walk_error):
        for name in dirs + files:
            info = os.lstat(os.path.join(root, name))
            if not stat.S_ISDIR(info.st_mode):
                total += info.st_size
    return total

# 当前容器（包括停止的容器）可能直接使用备份目录中的部署配置，必须保留。
references = []
reference_error = False
try:
    ids = subprocess.run(['docker', 'ps', '-aq'], capture_output=True, text=True, timeout=30, check=True).stdout.split()
    for start in range(0, len(ids), 100):
        containers = json.loads(subprocess.run(['docker', 'inspect'] + ids[start:start + 100], capture_output=True, text=True, timeout=30, check=True).stdout)
        for container in containers:
            labels = container.get('Config', {}).get('Labels') or {}
            references.extend(labels.get('com.docker.compose.project.config_files', '').split(','))
            references.append(labels.get('io.autoship.dockerfile_path', ''))
            references.extend(mount.get('Source', '') for mount in container.get('Mounts', []))
except FileNotFoundError:
    pass
except Exception:
    reference_error = True
references = [os.path.realpath(path) for path in references if os.path.isabs(path)]

result = []
for entry in p['entries']:
    entry.update(size=0, exists=True, problem='', protected='')
    try:
        directory = validate(entry)
        entry['exists'] = os.path.isdir(directory)
        if entry['exists']:
            if reference_error:
                entry['protected'] = '无法核对 Docker 容器引用，暂时禁止清理'
            elif any(path == directory or path.startswith(directory + os.sep) for path in references):
                entry['protected'] = '现存容器仍引用此目录中的配置或挂载文件'
            if p['action'] == 'delete':
                # 只删除任务目录本身；内部软链接不会被递归跟随。
                if entry['protected']:
                    raise RuntimeError('备份仍受保护')
                if not shutil.rmtree.avoids_symlink_attacks:
                    raise RuntimeError('当前系统不支持安全目录删除')
                shutil.rmtree(directory)
                entry['exists'] = False
            else:
                entry['size'] = size_of(directory)
    except Exception:
        # 不回传文件内容和底层连接信息，具体异常仅以目录校验失败呈现。
        entry['problem'] = '备份路径、归属或文件权限校验失败，未确认完成操作'
    result.append(entry)
print(json.dumps(result, ensure_ascii=False))
