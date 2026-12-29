# 作者：Lethe；创建日期：2026-10-12。
import os, sys, json, subprocess, shutil, fcntl, time
from pathlib import Path

p = json.load(sys.stdin)
changed = False
previous, kind = '', ''
lock_handles = []
before_image = ''

def emit(message):
    print(json.dumps({'message': message}, ensure_ascii=False), flush=True)

def save(phase):
    dest = os.path.join(p['directory'], 'rollback-result.json')
    with open(dest + '.tmp', 'w') as f:
        json.dump({'phase': phase, 'originalTask': p['originalTask'], 'taskId': p['taskId'], 'serverId': p['serverId'], 'beforeImage': before_image}, f)
        f.flush()
        os.fsync(f.fileno())
    os.chmod(dest + '.tmp', 0o600)
    os.replace(dest + '.tmp', dest)

def check():
    if kind == 'jar':
        emit('持续核对恢复镜像与容器状态，至少观察 60 秒，最长等待 180 秒')
        wait_runtime_ready(m['container']['name'], run, expected_image=original['Image'])

save('prepared')
try:
    original_dir = p['originalDirectory']
    m = json.loads(Path(os.path.join(original_dir, 'manifest.json')).read_text())
    if m.get('serverId') != p['serverId'] or m.get('taskId') != p['originalTask']:
        raise RuntimeError('备份归属不一致，拒绝恢复')
    kind = m['kind']
    target = m['realPath'] if kind == 'site' else m['jarPath']
    parent = os.path.dirname(target)
    name = os.path.basename(target) if kind == 'site' else m['container']['name']
    lock_path = os.path.join(parent, '.' + name + '.autoship.lock' if kind == 'site' else '.' + os.path.basename(target) + '.autoship-deploy.lock')
    lock = os.fdopen(os.open(lock_path, os.O_CREAT | os.O_RDWR | getattr(os, 'O_NOFOLLOW', 0), 0o600), 'w')
    lock_handles.append(lock)
    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    if kind == 'jar':
        container_lock_path = os.path.join(parent, '.' + name + '.autoship-container.lock')
        container_lock = os.fdopen(os.open(container_lock_path, os.O_CREAT | os.O_RDWR | getattr(os, 'O_NOFOLLOW', 0), 0o600), 'w')
        lock_handles.append(container_lock)
        fcntl.flock(container_lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    active = os.path.join(parent, '.' + name + '.autoship-active.json')
    current = json.loads(Path(active).read_text()) if os.path.exists(active) else {}

    def run(args):
        result = subprocess.run(args, capture_output=True, text=True, timeout=600)
        if result.returncode:
            raise RuntimeError('恢复命令失败：' + args[0])
        return result.stdout

    if kind == 'jar':
        # 版本记录可能落后于批量或外部发布，始终核对实际运行镜像及不可变内容编号。
        live = json.loads(run(['docker', 'inspect', m['container']['name']]))[0]
        expected = (m.get('imageBuild') or {}).get('imageID')
        if not expected and m.get('newImage'):
            expected = json.loads(run(['docker', 'image', 'inspect', m['newImage']]))[0]['Id']
        if not expected or live.get('Image') != expected or live.get('Config', {}).get('Image') != m.get('newImage'):
            raise RuntimeError('目标已不是该次发布的版本，拒绝覆盖后续发布')
        original = json.loads(Path(os.path.join(original_dir, 'container-inspect.json')).read_text())
    elif current.get('taskId') != m['taskId']:
        # 中断发生在版本记录落盘之前时，只允许恢复能证明属于该任务的版本。
        if kind == 'site':
            marker = os.path.join(target, '.autoship-release-id')
            owns = os.path.isfile(marker) and Path(marker).read_text().strip() == m['taskId']
        if not owns:
            raise RuntimeError('目标已不是该次发布的版本，拒绝覆盖后续发布')

    emit('核对备份归属完成，开始恢复旧版本')
    if kind == 'site':
        if os.path.realpath(m['logicalPath']) != target:
            raise RuntimeError('网站软链接已变化，拒绝恢复')
        stage = os.path.join(parent, '.' + name + '.autoship-restore-' + p['taskId'])
        previous = stage + '-previous'
        if os.path.lexists(stage) or os.path.lexists(previous):
            raise RuntimeError('恢复暂存目录已存在')
        # 先保存恢复前版本，空间或复制失败时尚未切换在线目录。
        run(['cp', '-a', '--', target, os.path.join(p['directory'], 'before-rollback-site')])
        run(['cp', '-a', '--', os.path.join(original_dir, 'site'), stage])
        save('switching')
        os.replace(target, previous)
        changed = True
        try:
            os.replace(stage, target)
        except BaseException:
            os.replace(previous, target)
            changed = False
            raise
    elif m['container'].get('deployMode') == 'runtime':
        c = m['container']
        # 旧容器清理后可从快照和保留镜像重建；操作在线版本前先校验备份完整性。
        old_live = inspect_runtime_optional(original['Id'], run)
        if old_live is not None and old_live.get('Name', '').lstrip('/') != m.get('retainedContainer'):
            raise RuntimeError('保留的旧容器已变化，拒绝恢复')
        if not snapshot_recreatable(original, m.get('oldImage'), m, run):
            raise RuntimeError('恢复配置或备份镜像不完整，拒绝恢复')
        before_runtime = json.loads(run(['docker', 'inspect', c['name']]))[0]
        before_image = 'autoship-backup/' + c['name'].lower() + ':rollback-' + p['taskId']
        run(['docker', 'tag', before_runtime['Image'], before_image])
        Path(os.path.join(p['directory'], 'before-rollback-container.json')).write_text(json.dumps(before_runtime))
        os.chmod(os.path.join(p['directory'], 'before-rollback-container.json'), 0o600)
        run(['cp', '-a', '--', target, os.path.join(p['directory'], 'before-rollback.jar')])
        staged = target + '.autoship-restore-' + p['taskId']
        run(['cp', '-a', '--', os.path.join(original_dir, 'old.jar'), staged])
        save('switching')
        os.replace(staged, target)
        changed = True
        restore_runtime(original, c['name'], c['name'] + '-autoship-before-rollback-' + p['taskId'], run, m.get('directoryMounts'), m['jarPath'], image_jar=c['imageJarPath'])
    else:
        c = m['container']
        live = json.loads(run(['docker', 'inspect', c['name']]))[0]
        labels = live['Config'].get('Labels') or {}
        files = labels.get('com.docker.compose.project.config_files', '').split(',')
        if len(files) != 1 or not os.path.isfile(files[0]):
            raise RuntimeError('当前部署配置无法保存，拒绝恢复')
        before = json.loads(run(['docker', 'compose', '-p', c['project'], '-f', files[0], 'config', '--format', 'json']))
        keep_image = 'autoship-backup/' + c['name'].lower() + ':rollback-' + p['taskId']
        before_image = keep_image
        before_runtime = live
        run(['docker', 'tag', live['Image'], keep_image])
        before['services'][c['service']]['image'] = keep_image
        before['services'][c['service']].pop('build', None)
        before_file = os.path.join(p['directory'], 'before-rollback-compose.json')
        Path(before_file).write_text(json.dumps(before))
        os.chmod(before_file, 0o600)
        run(['cp', '-a', '--', target, os.path.join(p['directory'], 'before-rollback.jar')])
        staged = target + '.autoship-restore-' + p['taskId']
        run(['cp', '-a', '--', os.path.join(original_dir, 'old.jar'), staged])
        save('switching')
        os.replace(staged, target)
        changed = True
        args = ['docker', 'compose', '-p', c['project'], '-f', os.path.join(original_dir, 'rollback-compose.json'), 'up', '-d', '--no-deps', '--no-build', '--pull', 'never', '--force-recreate', c['service']]
        run(args)

    save('checking')
    if kind == 'jar' and (m.get('directoryMounts') or m.get('uploadDir')):
        mounted = json.loads(run(['docker', 'inspect', m['container']['name']]))[0]
        verify_directory_mounts(mounted, m.get('directoryMounts'), m.get('uploadDir', ''), run)
    check()
    temp = active + '.' + p['taskId'] + '.tmp'
    with open(temp, 'x') as f:
        json.dump(m.get('previousActive', {}), f)
    os.chmod(temp, 0o600)
    os.replace(temp, active)
    save('succeeded')
    if kind == 'jar' and m['container'].get('deployMode') == 'runtime':
        cleanup_runtime_history(p['directory'], p['serverId'], m['container']['name'], run, emit)
    if kind == 'site' and os.path.isdir(previous):
        try:
            shutil.rmtree(previous)
        except Exception:
            emit('恢复成功，旧暂存目录未清理')
    emit('已恢复旧版本，回滚前版本也已保留')
    print(json.dumps({'status': 'succeeded'}), flush=True)
except Exception as e:
    emit(str(e))
    status = 'failed'
    if changed:
        try:
            if kind == 'site' and previous and os.path.isdir(previous):
                if os.path.exists(target):
                    os.replace(target, previous + '-failed')
                os.replace(previous, target)
                status = 'rolled_back'
            elif kind == 'jar':
                run(['cp', '-a', '--', os.path.join(p['directory'], 'before-rollback.jar'), target])
                if m['container'].get('deployMode') == 'runtime':
                    restore_runtime(before_runtime, m['container']['name'], m['container']['name'] + '-autoship-rollback-failed-' + p['taskId'], run, image_jar=m['container']['imageJarPath'])
                else:
                    args[args.index('-f') + 1] = before_file
                    run(args)
                # 两种发布方式的失败恢复都要确认原镜像持续运行，命令成功不能代替服务恢复。
                wait_runtime_ready(m['container']['name'], run, expected_image=before_runtime['Image'])
                status = 'rolled_back'
            else:
                status = 'interrupted'
            if status == 'rolled_back':
                with open(active + '.recover.tmp', 'w') as f:
                    json.dump(current, f)
                os.chmod(active + '.recover.tmp', 0o600)
                os.replace(active + '.recover.tmp', active)
        except Exception:
            status = 'interrupted'
            emit('恢复未确认完成，请保留备份和暂存目录供核对')
    save(status)
    if status == 'rolled_back' and kind == 'jar' and m['container'].get('deployMode') == 'runtime':
        cleanup_runtime_history(p['directory'], p['serverId'], m['container']['name'], run, emit)
    print(json.dumps({'status': status}), flush=True)

finally:
    for handle in reversed(lock_handles):
        handle.close()
