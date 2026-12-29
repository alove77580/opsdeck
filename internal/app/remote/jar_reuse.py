# 作者：Lethe；创建日期：2026-10-28。
# 仅检查已登记的任务目录，复用时为新任务创建独立入口，不复用旧版本备份。
import hashlib, json, os, re, shutil, stat, subprocess, sys
from pathlib import Path


class Unavailable(RuntimeError):
    pass


def validate(candidate):
    for key in ('serverId', 'taskId'):
        if not re.fullmatch(r'[a-f0-9]{32}', candidate[key]):
            raise Unavailable('任务来源编号无效')
    directory = candidate['backupPath']
    if not os.path.isabs(directory) or os.path.realpath(directory) != directory or not directory.endswith('/' + candidate['serverId'] + '/' + candidate['taskId']):
        raise Unavailable('原任务备份目录无效或包含软链接')
    if not os.path.isdir(directory):
        raise Unavailable('原任务暂存及备份目录已不存在')
    filename = os.path.join(directory, 'artifact')
    info = os.lstat(filename)
    if not stat.S_ISREG(info.st_mode) or info.st_size != candidate['size']:
        raise Unavailable('远端包不完整或大小已变化')
    digest = hashlib.sha256()
    with open(filename, 'rb') as source:
        for chunk in iter(lambda: source.read(1024 * 1024), b''):
            digest.update(chunk)
    if digest.hexdigest() != candidate['sha256']:
        raise Unavailable('远端包 SHA-256 不匹配')
    # 历史任务可能在写 manifest 之前因空间或镜像失败；路径归属由本地任务登记和内容摘要共同确认。
    manifest = Path(directory, 'manifest.json')
    if manifest.exists():
        if manifest.is_symlink():
            raise Unavailable('任务清单不能是软链接')
        record = json.loads(manifest.read_text())
        if record.get('serverId') != candidate['serverId'] or record.get('taskId') != candidate['taskId'] or record.get('kind') != 'jar' or (record.get('container') or {}).get('name') != candidate['target']:
            raise Unavailable('原任务清单与选中容器不一致')
    result = subprocess.run(['docker', 'container', 'inspect', candidate['target']], capture_output=True, text=True, timeout=20)
    if result.returncode:
        raise RuntimeError('无法检查容器状态，请确认 Docker 可用后重试')
    if json.loads(result.stdout)[0].get('Id') != candidate['expectedContainerId']:
        raise RuntimeError('容器已变化，请重新发现资源')
    return filename


p = json.load(sys.stdin)
if p['action'] == 'check':
    matches, selected = [], set()
    for candidate in p['candidates']:
        if candidate['target'] in selected:
            continue
        try:
            validate(candidate)
            matches.append(candidate)
            selected.add(candidate['target'])
        except (Unavailable, FileNotFoundError):
            continue
    print(json.dumps({'matches': matches}, ensure_ascii=False))
elif p['action'] == 'reuse':
    candidate = p['candidate']
    source = validate(candidate)
    destination = p['directory']
    if os.path.realpath(destination) != destination or not os.path.isdir(destination) or not destination.endswith('/' + candidate['serverId'] + '/' + p['newTaskId']) or not re.fullmatch(r'[a-f0-9]{32}', p['newTaskId']):
        raise Unavailable('新任务目录无效')
    target = os.path.join(destination, 'artifact')
    # 同一文件系统使用硬链接，节省传输和磁盘；不同文件系统才执行本地复制。
    try:
        os.link(source, target)
    except OSError as error:
        if error.errno != 18:
            raise
        if shutil.disk_usage(destination).free < candidate['size'] + 64 * 1024 * 1024:
            raise Unavailable('跨文件系统复用所需的磁盘空间不足，未重新传输')
        with open(source, 'rb') as original, open(target, 'xb') as copied:
            shutil.copyfileobj(original, copied)
    if not stat.S_ISREG(os.lstat(target).st_mode):
        raise Unavailable('复用过程中来源文件发生变化，未执行发布')
    print('远端包已复用，本次发布将独立备份当前版本')
else:
    raise Unavailable('不支持的远端包操作')
