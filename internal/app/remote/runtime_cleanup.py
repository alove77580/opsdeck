# 作者：Lethe；创建日期：2026-10-15。
# 仅处理已由任务备份证明归属的停止容器，不清理镜像、数据卷或其他服务。
import json, os, re, time
from pathlib import Path


def wait_runtime_ready(name, run, expected_image='', expected_id='', reject_restarts=False):
    previous_restarts, container_id, started_at = None, None, None
    stable_samples = 0
    # 发布和恢复均至少连续观察一分钟，不能将启动瞬间或一次健康检查成功当作完成。
    for _ in range(90):
        live = json.loads(run(['docker', 'inspect', name]))[0]
        state = live.get('State') or {}
        health = state.get('Health', {}).get('Status', '')
        restarts = live.get('RestartCount', 0)
        if expected_image and live.get('Image') != expected_image:
            raise RuntimeError('容器镜像与本次预期版本不一致，保留现场供核对')
        if expected_id and live.get('Id') != expected_id:
            raise RuntimeError('容器编号与本次创建结果不一致，保留现场供核对')
        if container_id is not None and live['Id'] != container_id:
            raise RuntimeError('观察期间容器发生变化，保留现场供核对')
        container_id = live['Id']
        if not state.get('Running') or state.get('Paused') or state.get('Restarting') or health == 'unhealthy' or reject_restarts and restarts > 0 or previous_restarts is not None and restarts > previous_restarts:
            raise RuntimeError('容器未稳定运行，保留历史容器供核对')
        if started_at is not None and state.get('StartedAt') != started_at:
            raise RuntimeError('观察期间容器启动时间变化，保留现场供核对')
        started_at = state.get('StartedAt')
        previous_restarts = restarts
        configured = ((live.get('Config') or {}).get('Healthcheck') or {}).get('Test') or []
        needs_health = bool(configured and configured[0] != 'NONE')
        ready = health == 'healthy' or not health and not needs_health
        stable_samples = stable_samples + 1 if ready else 0
        if stable_samples >= 31:
            return live
        time.sleep(2)
    raise RuntimeError('容器运行状态或 Docker 健康状态未持续通过，保留历史容器供核对')


def archived_json(directory, name):
    filename = directory / name
    if directory.is_symlink() or filename.is_symlink() or not filename.is_file():
        return None
    try:
        return json.loads(filename.read_text())
    except (OSError, ValueError):
        return None


def same_release(manifest, task, server, service):
    return isinstance(manifest, dict) and manifest.get('serverId') == server and manifest.get('taskId') == task and manifest.get('kind') == 'jar' and manifest.get('container', {}).get('name') == service and manifest.get('container', {}).get('deployMode') == 'runtime'


def pinned_image(tag, expected, run):
    if not tag or not expected:
        return False
    images = json.loads(run(['docker', 'image', 'inspect', tag]))
    return len(images) == 1 and images[0].get('Id') == expected


def snapshot_recreatable(snapshot, tag, manifest, run):
    if not isinstance(snapshot, dict) or not snapshot.get('Id') or not snapshot.get('Image') or not isinstance(snapshot.get('Config'), dict):
        return False
    image_jar = manifest.get('container', {}).get('imageJarPath')
    if not image_jar or not pinned_image(tag, snapshot['Image'], run):
        return False
    # 实际构造一次恢复参数，验证端口、网络、匿名卷和文件挂载均能从快照还原。
    runtime_payload(snapshot, snapshot['Image'], manifest.get('jarPath', ''), image_jar)
    return True


def owned_retired_container(candidate, role, task, suffix, namespace, server, service, run):
    directory = namespace / task
    manifest = archived_json(directory, 'manifest.json')
    if role in ('old', 'failed'):
        if not same_release(manifest, task, server, service) or manifest.get('phase') not in ('succeeded', 'rolled_back', 'failed'):
            return False
        snapshot = archived_json(directory, 'container-inspect.json')
        if role == 'old' or suffix == 'original':
            return isinstance(snapshot, dict) and snapshot.get('Id') == candidate['Id'] and snapshot.get('Image') == candidate.get('Image') and snapshot_recreatable(snapshot, manifest.get('oldImage'), manifest, run)
        if manifest.get('phase') not in ('rolled_back', 'failed'):
            return False
        labels = (candidate.get('Config') or {}).get('Labels') or {}
        if labels.get('io.autoship.deploy_mode') != 'runtime' or labels.get('io.autoship.jar_path') != manifest.get('jarPath'):
            return False
        tag = manifest.get('oldImage') if suffix == 'mount-failed' else manifest.get('newImage')
        return pinned_image(tag, candidate.get('Image'), run)
    result = archived_json(directory, 'rollback-result.json')
    if not isinstance(result, dict) or result.get('serverId') != server or result.get('taskId') != task or result.get('phase') not in ('succeeded', 'rolled_back'):
        return False
    original_task = result.get('originalTask', '')
    if not re.fullmatch('[a-f0-9]{32}', original_task):
        return False
    original = archived_json(namespace / original_task, 'manifest.json')
    if not same_release(original, original_task, server, service):
        return False
    if role == 'before-rollback':
        snapshot = archived_json(directory, 'before-rollback-container.json')
        return isinstance(snapshot, dict) and snapshot.get('Id') == candidate['Id'] and snapshot.get('Image') == candidate.get('Image') and snapshot_recreatable(snapshot, result.get('beforeImage'), original, run)
    labels = (candidate.get('Config') or {}).get('Labels') or {}
    return labels.get('io.autoship.deploy_mode') == 'runtime' and labels.get('io.autoship.jar_path') == original.get('jarPath') and pinned_image(original.get('oldImage'), candidate.get('Image'), run)


def cleanup_runtime_history(directory, server, service, run, emit):
    # 清理失败不改变已经确认的发布结果；下次该服务完成发布或恢复时再次检查。
    removed, protected = 0, 0
    try:
        namespace = Path(directory).parent
        if namespace.name != server or namespace.is_symlink() or os.path.realpath(str(namespace)) != str(namespace):
            raise RuntimeError('备份命名空间不一致')
        active = json.loads(run(['docker', 'inspect', service]))[0]
        state = active.get('State') or {}
        if not state.get('Running') or state.get('Restarting') or state.get('Health', {}).get('Status') in ('starting', 'unhealthy'):
            raise RuntimeError('当前服务未通过容器状态检查')
        pattern = re.compile(re.escape(service) + r'-autoship-(old|failed|before-rollback|rollback-failed)-([a-f0-9]{32})(?:-(original|mount-failed))?')
        ids = run(['docker', 'ps', '-aq', '--no-trunc', '--filter', 'name=^/' + re.escape(service) + '-autoship-']).split()
        for identifier in ids:
            try:
                candidate = json.loads(run(['docker', 'inspect', identifier]))[0]
                match = pattern.fullmatch(candidate.get('Name', '').lstrip('/'))
                if not match or candidate['Id'] == active['Id'] or candidate.get('State', {}).get('Running'):
                    protected += 1
                    continue
                if not owned_retired_container(candidate, *match.groups(), namespace, server, service, run):
                    protected += 1
                    continue
                # 删除前再次核对编号和停止状态；不使用强制删除，也不删除任何数据卷。
                latest = json.loads(run(['docker', 'inspect', identifier]))[0]
                if latest['Id'] != candidate['Id'] or latest.get('Name') != candidate.get('Name') or latest.get('Image') != candidate.get('Image') or latest.get('State', {}).get('Running'):
                    raise RuntimeError('历史容器状态发生变化')
                run(['docker', 'rm', '--', identifier])
                removed += 1
            except Exception:
                protected += 1
                emit('历史容器未满足安全清理条件或删除失败，已保留供核对：' + identifier[:12])
        if removed:
            emit('已清理 ' + str(removed) + ' 个历史或失败容器，恢复配置、镜像和数据卷仍保留')
        if protected:
            emit(str(protected) + ' 个历史容器因归属、备份或恢复状态未确认而保留')
    except Exception as error:
        emit('历史容器清理未完成，不影响已确认的服务状态：' + str(error))
    return removed
