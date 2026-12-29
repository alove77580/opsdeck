# 作者：Lethe；创建日期：2026-10-15。
import os, sys, json, subprocess, time, fcntl, stat, hashlib, signal

def emit(message):
    print(json.dumps({'message': message}, ensure_ascii=False), flush=True)

def run(args, capture=False, timeout=3600):
    # 子进程使用独立进程组，超时后终止本次命令，避免构建仍在后台继续。
    proc = subprocess.Popen(args, stdout=subprocess.PIPE if capture else None,
                            stderr=subprocess.PIPE if capture else None, start_new_session=True)
    try:
        out, err = proc.communicate(timeout=timeout)
    except subprocess.TimeoutExpired:
        os.killpg(proc.pid, signal.SIGTERM)
        try: proc.communicate(timeout=5)
        except subprocess.TimeoutExpired:
            os.killpg(proc.pid, signal.SIGKILL); proc.communicate()
        raise RuntimeError('远程命令执行超时')
    if proc.returncode:
        raise RuntimeError('命令执行失败：' + ' '.join(args[:4]))
    return out.decode('utf-8') if capture else ''

def private_json(filename, value):
    fd = os.open(filename, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, 'w') as f: json.dump(value, f, ensure_ascii=False, indent=2)

def wait_services(cmd, services, expected_images, timeout=180):
    deadline = time.monotonic() + timeout
    observed, stable_samples = {}, 0
    while True:
        ready = True
        unprobed = []
        for service in services:
            ids = run(cmd + ['ps', '-a', '-q', service], True, 30).split()
            if len(ids) != 1:
                ready = False; continue
            info = json.loads(run(['docker', 'inspect', ids[0]], True, 30))[0]
            state = info['State']
            identity = (info['Id'], state.get('StartedAt'), info.get('RestartCount', 0))
            if info.get('Image') != expected_images[service]:
                raise RuntimeError(service + ' 的实际镜像与本次预期版本不一致')
            if service in observed and identity != observed[service]:
                raise RuntimeError(service + ' 在观察期间被替换或再次启动')
            observed[service] = identity
            if not state.get('Running') or state.get('Restarting') or state.get('Paused') or info.get('RestartCount', 0):
                raise RuntimeError(service + ' 未稳定运行')
            health = state.get('Health', {}).get('Status')
            if health == 'unhealthy': raise RuntimeError(service + ' 的 Docker 健康检查失败')
            if health and health != 'healthy': ready = False
            configured = ((info.get('Config') or {}).get('Healthcheck') or {}).get('Test') or []
            if not health:
                if configured and configured[0] != 'NONE': ready = False
                else: unprobed.append(service)
        stable_samples = stable_samples + 1 if ready else 0
        if stable_samples >= 21:
            if unprobed:
                emit('以下服务仅确认容器运行，未配置 Docker 健康检查：' + '、'.join(unprobed))
            return
        if time.monotonic() >= deadline: raise RuntimeError('所选服务未在限定时间内通过容器状态检查')
        time.sleep(3)

def main(p):
    filename = p['file']
    if os.path.realpath(filename) != filename or not stat.S_ISREG(os.lstat(filename).st_mode):
        raise ValueError('Compose 必须使用真实路径的普通文件')
    os.chdir(os.path.dirname(filename))
    lock_path = '.autoship-compose-' + hashlib.sha256(p['project'].encode()).hexdigest()[:16] + '.lock'
    lock_fd = os.open(lock_path, os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
    with os.fdopen(lock_fd, 'w') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        cmd = ['docker', 'compose', '--parallel', str(p['parallel']), '-p', p['project'], '-f', filename]
        config = json.loads(run(cmd + ['config', '--format', 'json'], True, 30))
        services = p['services']
        if any(name not in config.get('services', {}) for name in services):
            raise ValueError('所选服务不在该 Compose 文件内')
        # 要求已有单实例服务，避免首次部署、扩缩容或项目名错误扩大操作范围。
        before = {}
        for name in services:
            ids = run(cmd + ['ps', '-a', '-q', name], True, 30).split()
            if len(ids) != 1: raise ValueError(name + ' 必须是已有的单实例服务')
            info = json.loads(run(['docker', 'inspect', ids[0]], True, 30))[0]
            labels = info.get('Config', {}).get('Labels') or {}
            if not info['State'].get('Running') or labels.get('com.docker.compose.project') != p['project'] or labels.get('com.docker.compose.service') != name:
                raise ValueError(name + ' 的运行状态或 Compose 归属不匹配')
            if not config['services'][name].get('build'):
                raise ValueError(name + ' 未配置 build，请使用镜像发布流程')
            before[name] = {'image': info['Image'], 'container': info['Id']}
        base = p.get('backupDir') or os.path.join(os.path.dirname(filename), '.autoship-batch-backups')
        if os.path.realpath(base) != base: raise ValueError('备份目录必须使用真实路径')
        os.makedirs(base, mode=0o700, exist_ok=True)
        directory = os.path.join(base, 'compose-' + p['taskId'])
        os.mkdir(directory, 0o700)
        override = {'services': {}}
        for name, old in before.items():
            tag = 'autoship-backup/' + p['taskId'] + ':' + hashlib.sha256(name.encode()).hexdigest()[:16]
            run(['docker', 'tag', old['image'], tag], timeout=30)
            old['backupImage'] = tag
            override['services'][name] = {'image': tag, 'pull_policy': 'never'}
        private_json(os.path.join(directory, 'before.json'), before)
        private_json(os.path.join(directory, 'compose-resolved.json'), config)
        restore_file = os.path.join(directory, 'restore.json')
        private_json(restore_file, override)
        # 后续构建、切换和恢复统一使用本次冻结的配置，避免过程中配置被改写。
        cmd = ['docker', 'compose', '--parallel', str(p['parallel']), '--project-directory', os.path.dirname(filename), '-p', p['project'], '-f', os.path.join(directory, 'compose-resolved.json')]
        emit('已核对真实路径与所选服务：' + '、'.join(services))
        emit('已保护旧镜像并保存部署配置：' + directory)
        emit('恢复范围为旧镜像与本次冻结配置；容器之前的环境变量和挂载数据不自动恢复')
        emit('开始限制并发构建，最大并行数：' + str(p['parallel']))
        # 先完成全部构建再切换，构建失败时旧容器保持运行。
        run(cmd + ['build'] + services, timeout=6000)
        expected_images = {}
        for name in services:
            reference = config['services'][name].get('image') or p['project'] + '-' + name
            expected_images[name] = json.loads(run(['docker', 'image', 'inspect', reference], True, 30))[0]['Id']
            # 构建期间容器可能被外部更新，切换前再次核对最初确认的单实例。
            ids = run(cmd + ['ps', '-a', '-q', name], True, 30).split()
            if ids != [before[name]['container']]: raise RuntimeError(name + ' 在构建期间已被替换，未切换应用')
            live = json.loads(run(['docker', 'inspect', ids[0]], True, 30))[0]
            if live.get('Image') != before[name]['image'] or not live['State'].get('Running'):
                raise RuntimeError(name + ' 在构建期间已变化，未切换应用')
        emit('全部镜像构建完成，仅更新所选服务')
        try:
            run(cmd + ['up', '-d', '--no-deps', '--no-build', '--pull', 'never'] + services, timeout=300)
            emit('持续核对所选服务的镜像与状态，至少观察 60 秒')
            wait_services(cmd, services, expected_images)
        except Exception:
            emit('更新未通过，尝试使用受保护旧镜像恢复所选服务')
            restore_cmd = cmd + ['-f', restore_file]
            try:
                run(restore_cmd + ['up', '-d', '--no-deps', '--no-build', '--pull', 'never'] + services, timeout=300)
                wait_services(restore_cmd, services, {name: old['image'] for name, old in before.items()})
                emit('已恢复所选服务的旧镜像；本次发布记为失败，请核对业务状态')
            except Exception:
                emit('自动恢复失败，请人工检查。恢复资料：' + directory)
                return 'interrupted'
            return 'rolled_back'
        emit('批量更新完成；旧镜像与配置已保留，挂载数据不在自动恢复范围内')
        return 'succeeded'

try:
    status = main(json.load(sys.stdin))
except Exception as e:
    emit('批量发布失败：' + str(e))
    status = 'failed'
print(json.dumps({'status': status}), flush=True)
