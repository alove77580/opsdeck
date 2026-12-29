# 作者：Lethe；创建日期：2026-10-28。
# 仅操作请求中明确指定的容器编号，不调用 Compose，不操作关联服务。
import json, re, subprocess, sys, time


def emit(message):
    print(json.dumps({'message': message}, ensure_ascii=False), flush=True)


def inspect(identifier):
    result = subprocess.run(['docker', 'container', 'inspect', identifier], capture_output=True, text=True, timeout=20)
    if result.returncode:
        raise RuntimeError('无法读取选中容器，请重新发现资源后重试')
    return json.loads(result.stdout)[0]


def identity(live, name, identifier):
    if live.get('Id') != identifier or live.get('Name') != '/' + name:
        raise RuntimeError('容器已被替换或改名，请重新发现资源并人工核对')


def wait_ready(current, name, identifier):
    started = current['State'].get('StartedAt')
    restarts = current.get('RestartCount', 0)
    configured = (current.get('Config', {}).get('Healthcheck') or {}).get('Test') or []
    if not configured or configured[0] == 'NONE':
        emit('未配置 Docker 健康检查：容器已启动，业务未验证')
        return False
    emit('应用启动中：等待 Docker 健康检查通过，最长等待 180 秒')
    deadline = time.monotonic() + 180
    while True:
        identity(current, name, identifier)
        state = current['State']
        if state.get('Status') != 'running' or state.get('Paused') or state.get('Restarting') or state.get('StartedAt') != started or current.get('RestartCount', 0) != restarts:
            raise RuntimeError('就绪检查期间容器退出或再次重启，请人工核对；未自动重试')
        health = (state.get('Health') or {}).get('Status', '')
        if time.monotonic() >= deadline:
            raise RuntimeError('等待应用就绪超时（180 秒），最后健康状态：' + (health or '未知') + '；未自动重复重启')
        if health == 'healthy':
            emit('应用就绪检查通过：Docker healthy；确认时间：' + time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()))
            return True
        if health == 'unhealthy':
            raise RuntimeError('Docker 健康检查未通过：unhealthy；容器已启动，但应用未就绪')
        time.sleep(2)
        current = inspect(identifier)


changed = False
try:
    p = json.load(sys.stdin)
    action, name, identifier = p['action'], p['container'], p['expectedContainerId']
    labels = {'start': '启动', 'restart': '重启', 'stop': '停止'}
    if action not in labels or not re.fullmatch(r'[a-f0-9]{64}', identifier) or not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_.-]{0,127}', name):
        raise RuntimeError('容器操作参数无效')
    live = inspect(name)
    identity(live, name, identifier)
    if re.search(r'-autoship-(?:old|failed|before-rollback|rollback-failed)-[a-f0-9]{32}(?:-(?:original|mount-failed))?$', name):
        raise RuntimeError('这是发布恢复保留的旧容器，禁止直接启动、重启或停止')
    state = live['State']
    allowed = {'start': {'created', 'exited'}, 'restart': {'running'}, 'stop': {'running'}}
    if state.get('Paused') or state.get('Status') not in allowed[action]:
        raise RuntimeError('容器当前状态不允许' + labels[action] + '，未执行操作；请重新发现资源')
    emit('容器身份及状态已核对，仅操作：' + name + '（' + identifier[:12] + '）')
    emit('操作前启动时间：' + str(state.get('StartedAt', '未知')) + '；进程编号：' + str(state.get('Pid', '未知')))
    args = ['docker', 'container', action]
    if action != 'start':
        args += ['--timeout', '30']
    changed = True
    emit('开始容器操作：' + labels[action] + ' ' + name)
    result = subprocess.run(args + [identifier], capture_output=True, text=True, timeout=90)
    if result.returncode:
        emit('Docker 容器操作失败：' + (result.stderr.strip()[:1500] or '未返回具体错误'))
        raise RuntimeError('Docker 未确认操作成功，请重新发现并核对容器状态')
    current = inspect(identifier)
    identity(current, name, identifier)
    target_state = 'exited' if action == 'stop' else 'running'
    if current['State'].get('Status') != target_state or current['State'].get('Paused') or current['State'].get('Restarting'):
        raise RuntimeError('操作后的容器状态与预期不一致，请人工核对')
    emit('操作后启动时间：' + str(current['State'].get('StartedAt', '未知')) + '；进程编号：' + str(current['State'].get('Pid', '未知')))
    readiness = ''
    if action != 'stop':
        started = current['State'].get('StartedAt', '')
        if not started or started.startswith('0001-') or started == state.get('StartedAt'):
            raise RuntimeError('启动时间未更新，无法确认容器确实' + labels[action] + '；请人工核对，未自动重试')
        emit('容器启动已验证：启动时间已更新')
        ready = wait_ready(current, name, identifier)
        readiness = '；Docker 健康检查通过' if ready else '；业务未验证'
    else:
        emit('容器停止已验证：当前状态 exited')
    emit('容器操作完成：' + labels[action] + ' ' + name + '；当前状态：' + target_state + readiness)
    print(json.dumps({'status': 'succeeded'}), flush=True)
except Exception as error:
    emit(str(error))
    # 命令发送后的异常不能等同于未执行，保留待核对状态，禁止自动重试。
    print(json.dumps({'status': 'interrupted' if changed else 'failed'}), flush=True)
