# 作者：Lethe；创建日期：2026-10-12。
import os, sys, json, re, shutil
p = json.load(sys.stdin)
root = p['backupDir']
if not os.path.isabs(root) or os.path.realpath(root) != root or root in ['/', '/tmp', '/var/tmp'] or root.startswith(('/tmp/', '/var/tmp/', '/proc/', '/sys/', '/dev/')):
    raise RuntimeError('备份路径不安全或包含软链接')
for target in p.get('sitePaths', []):
    if root == target or root.startswith(target.rstrip('/') + '/'):
        raise RuntimeError('备份目录不能位于任何网站内容目录内部')
for field in ['serverId', 'taskId']:
    if not re.fullmatch('[a-f0-9]{32}', p[field]):
        raise RuntimeError('发布编号无效')
parent = root
while not os.path.exists(parent):
    parent = os.path.dirname(parent)
if shutil.disk_usage(parent).free < p['required']:
    raise RuntimeError('备份目录剩余空间不足')
# 仅创建工具专用目录，不改变用户已有父目录的权限。
os.makedirs(root, mode=0o700, exist_ok=True)
directory = os.path.join(root, p['serverId'], p['taskId'])
os.makedirs(os.path.dirname(directory), mode=0o700, exist_ok=True)
if os.path.islink(os.path.dirname(directory)):
    raise RuntimeError('服务器备份命名空间不能是软链接')
os.mkdir(directory, 0o700)
print(directory)
