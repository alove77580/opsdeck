# 作者：Lethe；创建日期：2026-12-14。
import json
import os
import re
import shlex
import shutil
import subprocess
import sys
from datetime import datetime, timezone

try:
    import fcntl
except ImportError:
    fcntl = None

TASK_ID_RE = re.compile(r'^[a-f0-9]{32}$')
SAFE_MODES = ('succeeded', 'failed', 'rolled_back', 'interrupted')

RUNNER_TEMPLATE = r'''#!/usr/bin/env python3
# 作者：Lethe；创建日期：2026-12-14。
import json
import os
import subprocess
import sys
from datetime import datetime, timezone

try:
    import fcntl
except ImportError:
    fcntl = None

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
PLAN_PATH = os.path.join(BASE_DIR, 'plan.json')
BUNDLE_PATH = os.path.join(BASE_DIR, 'release_bundle.py')
EVENTS_PATH = os.path.join(BASE_DIR, 'events.jsonl')
RESULT_PATH = os.path.join(BASE_DIR, 'result.json')
MANIFEST_PATH = os.path.join(BASE_DIR, 'manifest.json')
LOCK_PATH = os.path.join(BASE_DIR, 'runner.lock')


def now_rfc3339():
    return datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%S.%fZ')


def atomic_write_json(path, data, mode=0o600):
    if os.path.islink(path):
        raise RuntimeError('目标文件不能是软链接：' + path)
    tmp = path + '.tmp'
    with open(tmp, 'w', encoding='utf-8') as f:
        json.dump(data, f, ensure_ascii=False)
        f.flush()
        os.fsync(f.fileno())
    try:
        os.chmod(tmp, mode)
    except OSError:
        pass
    os.replace(tmp, path)


def append_event(message):
    text = (message or '').strip()
    if not text:
        return
    if len(text) > 2000:
        text = text[:2000]
    record = json.dumps({'at': now_rfc3339(), 'message': text}, ensure_ascii=False)
    flags = os.O_WRONLY | os.O_CREAT | os.O_APPEND | getattr(os, 'O_NOFOLLOW', 0)
    fd = os.open(EVENTS_PATH, flags, 0o600)
    with os.fdopen(fd, 'a', encoding='utf-8') as f:
        f.write(record + '\n')
        f.flush()


def read_manifest():
    if not os.path.isfile(MANIFEST_PATH) or os.path.islink(MANIFEST_PATH):
        return {}
    try:
        with open(MANIFEST_PATH, 'r', encoding='utf-8') as f:
            data = json.load(f)
            return data if isinstance(data, dict) else {}
    except Exception:
        return {}


def main():
    if os.path.islink(LOCK_PATH):
        raise RuntimeError('运行锁不能是软链接')
    fd = os.open(LOCK_PATH, os.O_CREAT | os.O_RDWR | getattr(os, 'O_NOFOLLOW', 0), 0o600)
    lock_file = os.fdopen(fd, 'w', encoding='utf-8')
    try:
        if fcntl is not None:
            try:
                fcntl.flock(lock_file, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                return 0
        # 幂等保护：若已存在最终结果文件，不再重复执行发布。
        if os.path.exists(RESULT_PATH):
            return 0
        started_at = now_rfc3339()
        with open(PLAN_PATH, 'r', encoding='utf-8') as f:
            plan_raw = f.read()
        plan = json.loads(plan_raw)
        task_id = plan.get('taskId', '')
        append_event('远端定时任务已到点，开始离线执行发布')
        final_status = ''
        error_msg = ''
        exit_code = -1
        try:
            proc = subprocess.Popen(
                [sys.executable, '-u', BUNDLE_PATH],
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                text=True,
                encoding='utf-8',
                errors='replace',
            )
            assert proc.stdin is not None and proc.stdout is not None
            try:
                proc.stdin.write(plan_raw)
                proc.stdin.close()
            except BrokenPipeError:
                pass
            for raw_line in proc.stdout:
                line = raw_line.rstrip('\r\n')
                if not line.strip():
                    continue
                try:
                    obj = json.loads(line)
                    if isinstance(obj, dict):
                        if obj.get('status'):
                            final_status = str(obj['status'])
                        if obj.get('message'):
                            append_event(str(obj['message']))
                        continue
                except Exception:
                    pass
                append_event(line)
            exit_code = proc.wait()
        except Exception as exc:
            error_msg = str(exc)
            append_event('远端离线执行异常：' + error_msg)

        manifest = read_manifest()
        phase = str(manifest.get('phase', ''))
        if final_status in ('succeeded', 'failed', 'rolled_back', 'interrupted'):
            status = final_status
        elif phase in ('succeeded', 'failed', 'rolled_back', 'interrupted'):
            status = phase
        elif phase in ('switching', 'migrating_directories', 'checking'):
            status = 'interrupted'
            if not error_msg:
                error_msg = '发布在切换或检查阶段意外中断，请人工核对远端状态'
        elif exit_code == 0:
            status = 'interrupted'
            if not error_msg:
                error_msg = '发布脚本未返回明确终态，请人工核对远端状态'
        else:
            status = 'failed'
            if not error_msg:
                error_msg = '远端发布进程异常退出（退出码：' + str(exit_code) + '）'

        result = {
            'taskId': task_id,
            'status': status,
            'startedAt': started_at,
            'finishedAt': now_rfc3339(),
            'backupPath': BASE_DIR,
            'exitCode': exit_code,
            'error': error_msg,
        }
        atomic_write_json(RESULT_PATH, result, 0o600)
        return 0 if status == 'succeeded' else 1
    finally:
        lock_file.close()


if __name__ == '__main__':
    sys.exit(main())
'''

CRON_ENTRY_TEMPLATE = r'''#!/usr/bin/env python3
# 作者：Lethe；创建日期：2026-12-14。
import os
import subprocess
import sys
from datetime import datetime

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
TARGET_YEAR = __TARGET_YEAR__
MARKER = __MARKER__
RUNNER_PATH = os.path.join(BASE_DIR, 'runner.py')


def remove_self_from_crontab():
    try:
        res = subprocess.run(['crontab', '-l'], capture_output=True, text=True)
        if res.returncode != 0:
            return
        lines = [line for line in res.stdout.splitlines() if MARKER not in line]
        content = '\n'.join(lines).rstrip('\n')
        if content:
            content += '\n'
        subprocess.run(['crontab', '-'], input=content, text=True, capture_output=True)
    except Exception:
        pass


def main():
    remove_self_from_crontab()
    # 核对年份，避免跨年后重复触发执行。
    if datetime.now().year != TARGET_YEAR:
        return 0
    res = subprocess.run([sys.executable, '-u', RUNNER_PATH])
    return res.returncode


if __name__ == '__main__':
    sys.exit(main())
'''


def now_utc():
    return datetime.now(timezone.utc)


def now_rfc3339():
    return now_utc().strftime('%Y-%m-%dT%H:%M:%S.%fZ')


def parse_rfc3339(text):
    if not isinstance(text, str) or not text.strip():
        raise RuntimeError('计划时间不能为空')
    raw = text.strip()
    if raw.endswith('Z'):
        raw = raw[:-1] + '+00:00'
    dt = datetime.fromisoformat(raw)
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt


def validate_task_id(task_id):
    if not isinstance(task_id, str) or not TASK_ID_RE.fullmatch(task_id):
        raise RuntimeError('任务编号格式无效')


def validate_directory(directory, must_exist=True):
    if not isinstance(directory, str) or not directory or not os.path.isabs(directory):
        raise RuntimeError('远端任务目录必须是绝对路径')
    norm = os.path.normpath(directory)
    if norm in ('/', '/tmp', '/var/tmp') or norm.startswith(('/tmp/', '/var/tmp/', '/proc/', '/sys/', '/dev/')):
        raise RuntimeError('远端任务目录位于不安全路径')
    if os.path.islink(norm):
        raise RuntimeError('远端任务目录不能是软链接')
    if must_exist:
        if not os.path.isdir(norm):
            raise RuntimeError('远端任务目录不存在')
        if os.path.realpath(norm) != os.path.realpath(os.path.dirname(norm)) + os.sep + os.path.basename(norm):
            # 再核对一次完整真实路径，防止父级软链穿越。
            if os.path.realpath(norm) != norm:
                raise RuntimeError('远端任务目录包含软链接')
        try:
            os.chmod(norm, 0o700)
        except OSError:
            pass
    return norm


def atomic_write_text(path, content, mode=0o600):
    if os.path.islink(path):
        raise RuntimeError('目标文件不能是软链接：' + path)
    tmp = path + '.tmp'
    with open(tmp, 'w', encoding='utf-8', newline='\n') as f:
        f.write(content)
        f.flush()
        os.fsync(f.fileno())
    try:
        os.chmod(tmp, mode)
    except OSError:
        pass
    os.replace(tmp, path)


def atomic_write_json(path, data, mode=0o600):
    atomic_write_text(path, json.dumps(data, ensure_ascii=False), mode)


def read_json_file(path):
    if not os.path.isfile(path) or os.path.islink(path):
        return None
    try:
        with open(path, 'r', encoding='utf-8') as f:
            data = json.load(f)
            return data if isinstance(data, dict) else None
    except Exception:
        return None


def is_lock_held(lock_path):
    if not os.path.isfile(lock_path) or os.path.islink(lock_path):
        return False
    if fcntl is None:
        return False
    try:
        fd = os.open(lock_path, os.O_RDWR | getattr(os, 'O_NOFOLLOW', 0))
    except OSError:
        return False
    try:
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            fcntl.flock(fd, fcntl.LOCK_UN)
            return False
        except BlockingIOError:
            return True
    finally:
        os.close(fd)


def task_started_or_finished(directory):
    if os.path.exists(os.path.join(directory, 'result.json')):
        return True
    if is_lock_held(os.path.join(directory, 'runner.lock')):
        return True
    manifest = read_json_file(os.path.join(directory, 'manifest.json'))
    if manifest and manifest.get('phase') not in (None, '', 'scheduled'):
        return True
    return False


def python_executable():
    return shutil.which('python3') or sys.executable or 'python3'


def detect_systemd_scope():
    if not shutil.which('systemd-run') or not shutil.which('systemctl'):
        return ''
    is_root = hasattr(os, 'geteuid') and os.geteuid() == 0
    if is_root:
        res = subprocess.run(['systemctl', 'is-system-running'], capture_output=True, text=True)
        out = (res.stdout or '').strip()
        if res.returncode == 0 or out in ('running', 'degraded', 'starting'):
            return 'system'
    res = subprocess.run(['systemctl', '--user', 'is-system-running'], capture_output=True, text=True)
    out = (res.stdout or '').strip()
    if res.returncode == 0 or out in ('running', 'degraded', 'starting'):
        return 'user'
    if not is_root:
        # 部分环境非 root 但具备 systemd-run 系统级权限或测试模拟。
        res = subprocess.run(['systemctl', 'is-system-running'], capture_output=True, text=True)
        out = (res.stdout or '').strip()
        if res.returncode == 0 or out in ('running', 'degraded', 'starting'):
            return 'system'
    return ''


def register_systemd(directory, task_id, trigger_dt):
    scope = detect_systemd_scope()
    if not scope:
        return None
    unit_name = 'autoship-sched-' + task_id
    runner_path = os.path.join(directory, 'runner.py')
    calendar = trigger_dt.astimezone(timezone.utc).strftime('%Y-%m-%d %H:%M:%S UTC')
    cmd = ['systemd-run']
    if scope == 'user':
        cmd.append('--user')
    cmd.extend([
        '--unit=' + unit_name,
        '--on-calendar=' + calendar,
        '--timer-property=AccuracySec=1s',
        '--description=AutoShip scheduled release ' + task_id,
        '--',
        python_executable(),
        '-u',
        runner_path,
    ])
    res = subprocess.run(cmd, capture_output=True, text=True)
    if res.returncode != 0:
        return None
    return {
        'scheduler': 'systemd',
        'unitName': unit_name,
        'systemdScope': scope,
    }


def register_at(directory, task_id, trigger_dt):
    if not shutil.which('at'):
        return None
    runner_path = os.path.join(directory, 'runner.py')
    local_dt = trigger_dt.astimezone()
    cmd_body = shlex.quote(python_executable()) + ' -u ' + shlex.quote(runner_path) + '\n'
    res = subprocess.run(
        ['at', '-t', local_dt.strftime('%Y%m%d%H%M.%S')],
        input=cmd_body,
        capture_output=True,
        text=True,
    )
    if res.returncode != 0:
        res = subprocess.run(
            ['at', '-t', local_dt.strftime('%Y%m%d%H%M')],
            input=cmd_body,
            capture_output=True,
            text=True,
        )
    if res.returncode != 0:
        return None
    combined = (res.stderr or '') + '\n' + (res.stdout or '')
    match = re.search(r'\bjob\s+(\d+)\b', combined)
    if not match:
        return None
    job_id = match.group(1)
    return {
        'scheduler': 'at',
        'unitName': 'at-' + job_id,
        'atJobId': job_id,
    }


def write_cron_entry(directory, task_id, target_year):
    marker = '# autoship-sched:' + task_id
    script = CRON_ENTRY_TEMPLATE.replace('__TARGET_YEAR__', str(target_year)).replace('__MARKER__', repr(marker))
    entry_path = os.path.join(directory, 'cron_entry.py')
    atomic_write_text(entry_path, script, 0o700)
    return entry_path, marker


def register_cron(directory, task_id, trigger_dt):
    if not shutil.which('crontab'):
        return None
    local_dt = trigger_dt.astimezone()
    entry_path, marker = write_cron_entry(directory, task_id, local_dt.year)
    res = subprocess.run(['crontab', '-l'], capture_output=True, text=True)
    existing = []
    if res.returncode == 0 and res.stdout:
        existing = [line for line in res.stdout.splitlines() if marker not in line]
    line = '{minute} {hour} {day} {month} * {py} -u {entry} >/dev/null 2>&1 {marker}'.format(
        minute=local_dt.minute,
        hour=local_dt.hour,
        day=local_dt.day,
        month=local_dt.month,
        py=shlex.quote(python_executable()),
        entry=shlex.quote(entry_path),
        marker=marker,
    )
    existing.append(line)
    content = '\n'.join(existing).rstrip('\n') + '\n'
    put = subprocess.run(['crontab', '-'], input=content, capture_output=True, text=True)
    if put.returncode != 0:
        return None
    return {
        'scheduler': 'cron',
        'unitName': 'autoship-sched:' + task_id,
        'marker': marker,
    }


def register_timer(directory, task_id, trigger_dt, hint=''):
    order = ['systemd', 'at', 'cron']
    if hint in order:
        order = [hint] + [x for x in order if x != hint]
    for name in order:
        if name == 'systemd':
            info = register_systemd(directory, task_id, trigger_dt)
        elif name == 'at':
            info = register_at(directory, task_id, trigger_dt)
        else:
            info = register_cron(directory, task_id, trigger_dt)
        if info:
            return info
    raise RuntimeError('目标服务器未找到可用的定时调度器（systemd-run / at / crontab），无法预置离线定时发布')


def unregister_timer(meta):
    if not isinstance(meta, dict):
        return
    scheduler = meta.get('scheduler', '')
    if scheduler == 'systemd':
        unit = meta.get('unitName', '')
        if not unit:
            return
        base = ['systemctl']
        if meta.get('systemdScope') == 'user':
            base.append('--user')
        subprocess.run(base + ['stop', unit + '.timer'], capture_output=True, text=True)
        subprocess.run(base + ['reset-failed', unit + '.timer', unit + '.service'], capture_output=True, text=True)
    elif scheduler == 'at':
        job_id = str(meta.get('atJobId', '')).strip()
        if job_id and shutil.which('atrm'):
            subprocess.run(['atrm', job_id], capture_output=True, text=True)
    elif scheduler == 'cron':
        marker = meta.get('marker', '')
        if marker and shutil.which('crontab'):
            res = subprocess.run(['crontab', '-l'], capture_output=True, text=True)
            if res.returncode == 0:
                lines = [line for line in res.stdout.splitlines() if marker not in line]
                content = '\n'.join(lines).rstrip('\n')
                if content:
                    content += '\n'
                subprocess.run(['crontab', '-'], input=content, capture_output=True, text=True)


def check_timer_active(meta):
    if not isinstance(meta, dict):
        return False
    scheduler = meta.get('scheduler', '')
    if scheduler == 'systemd':
        unit = meta.get('unitName', '')
        if not unit or not shutil.which('systemctl'):
            return False
        base = ['systemctl']
        if meta.get('systemdScope') == 'user':
            base.append('--user')
        res = subprocess.run(base + ['is-active', unit + '.timer'], capture_output=True, text=True)
        state = (res.stdout or '').strip()
        return res.returncode == 0 or state in ('active', 'waiting')
    if scheduler == 'at':
        job_id = str(meta.get('atJobId', '')).strip()
        if not job_id or not shutil.which('atq'):
            return False
        res = subprocess.run(['atq'], capture_output=True, text=True)
        if res.returncode != 0:
            return False
        for line in res.stdout.splitlines():
            parts = line.split()
            if parts and parts[0] == job_id:
                return True
        return False
    if scheduler == 'cron':
        marker = meta.get('marker', '')
        if not marker or not shutil.which('crontab'):
            return False
        res = subprocess.run(['crontab', '-l'], capture_output=True, text=True)
        return res.returncode == 0 and marker in (res.stdout or '')
    return False


def action_stage(p):
    task_id = p.get('taskId', '')
    validate_task_id(task_id)
    directory = validate_directory(p.get('directory', ''), must_exist=True)
    trigger_dt = parse_rfc3339(p.get('triggerAt', ''))
    plan = p.get('plan')
    bundle = p.get('releaseBundle', '')
    if not isinstance(plan, dict) or not isinstance(bundle, str) or not bundle.strip():
        raise RuntimeError('缺少发布计划或远端执行脚本')

    atomic_write_json(os.path.join(directory, 'plan.json'), plan, 0o600)
    atomic_write_text(os.path.join(directory, 'release_bundle.py'), bundle, 0o600)
    atomic_write_text(os.path.join(directory, 'runner.py'), RUNNER_TEMPLATE, 0o700)

    timer = register_timer(directory, task_id, trigger_dt, hint=str(p.get('schedulerHint', '') or ''))
    meta = {
        'taskId': task_id,
        'scheduler': timer['scheduler'],
        'unitName': timer['unitName'],
        'systemdScope': timer.get('systemdScope', ''),
        'atJobId': timer.get('atJobId', ''),
        'marker': timer.get('marker', ''),
        'triggerAt': trigger_dt.astimezone(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ'),
        'stagedAt': now_rfc3339(),
    }
    atomic_write_json(os.path.join(directory, 'schedule_meta.json'), meta, 0o600)
    return {
        'ok': True,
        'scheduler': meta['scheduler'],
        'unitName': meta['unitName'],
        'remoteDir': directory,
        'triggerAt': meta['triggerAt'],
    }


def action_reschedule(p):
    task_id = p.get('taskId', '')
    validate_task_id(task_id)
    directory = validate_directory(p.get('directory', ''), must_exist=True)
    trigger_dt = parse_rfc3339(p.get('triggerAt', ''))
    if task_started_or_finished(directory):
        return {'ok': False, 'conflict': True, 'error': '任务已开始执行或已完成，无法修改计划时间'}
    meta_path = os.path.join(directory, 'schedule_meta.json')
    old_meta = read_json_file(meta_path) or {}
    unregister_timer(old_meta)
    hint = str(p.get('schedulerHint', '') or old_meta.get('scheduler', ''))
    timer = register_timer(directory, task_id, trigger_dt, hint=hint)
    meta = {
        'taskId': task_id,
        'scheduler': timer['scheduler'],
        'unitName': timer['unitName'],
        'systemdScope': timer.get('systemdScope', ''),
        'atJobId': timer.get('atJobId', ''),
        'marker': timer.get('marker', ''),
        'triggerAt': trigger_dt.astimezone(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ'),
        'stagedAt': old_meta.get('stagedAt', now_rfc3339()),
        'rescheduledAt': now_rfc3339(),
    }
    atomic_write_json(meta_path, meta, 0o600)
    return {
        'ok': True,
        'scheduler': meta['scheduler'],
        'unitName': meta['unitName'],
        'remoteDir': directory,
        'triggerAt': meta['triggerAt'],
    }


def action_cancel(p):
    task_id = p.get('taskId', '')
    validate_task_id(task_id)
    directory = validate_directory(p.get('directory', ''), must_exist=False)
    if not os.path.exists(directory):
        return {'ok': True, 'cancelled': True, 'alreadyRemoved': True}
    directory = validate_directory(directory, must_exist=True)
    if task_started_or_finished(directory):
        return {'ok': False, 'conflict': True, 'error': '任务已开始执行或已完成，无法取消'}
    old_meta = read_json_file(os.path.join(directory, 'schedule_meta.json')) or {}
    unregister_timer(old_meta)
    # 仅清理属于该 taskId 的受保护目录，避免误删。
    if os.path.basename(directory) != task_id:
        raise RuntimeError('远端目录与任务编号不匹配，拒绝清理')
    shutil.rmtree(directory)
    return {'ok': True, 'cancelled': True}


def read_events(directory):
    path = os.path.join(directory, 'events.jsonl')
    if not os.path.isfile(path) or os.path.islink(path):
        return []
    events = []
    with open(path, 'r', encoding='utf-8', errors='replace') as f:
        for line in f:
            line = line.strip()
            if not line:
                continue
            try:
                obj = json.loads(line)
                if isinstance(obj, dict) and obj.get('message'):
                    events.append({'at': str(obj.get('at', '')), 'message': str(obj['message'])})
            except Exception:
                continue
    return events


def action_sync(p):
    task_id = p.get('taskId', '')
    validate_task_id(task_id)
    directory = validate_directory(p.get('directory', ''), must_exist=False)
    if not os.path.exists(directory):
        return {
            'ok': True,
            'status': 'needs_reconcile',
            'events': [],
            'startedAt': '',
            'finishedAt': '',
            'backupPath': '',
            'timerActive': False,
            'error': '远端任务目录不存在，可能已被手动清理',
        }
    directory = validate_directory(directory, must_exist=True)
    events = read_events(directory)
    result = read_json_file(os.path.join(directory, 'result.json'))
    manifest = read_json_file(os.path.join(directory, 'manifest.json'))
    meta = read_json_file(os.path.join(directory, 'schedule_meta.json'))
    timer_active = check_timer_active(meta)
    running = is_lock_held(os.path.join(directory, 'runner.lock'))

    started_at = ''
    finished_at = ''
    backup_path = directory
    error_msg = ''

    if result:
        raw_status = str(result.get('status', ''))
        if raw_status in ('succeeded', 'failed', 'rolled_back'):
            status = raw_status
        else:
            status = 'needs_reconcile'
        started_at = str(result.get('startedAt', '') or '')
        finished_at = str(result.get('finishedAt', '') or '')
        backup_path = str(result.get('backupPath', '') or directory)
        error_msg = str(result.get('error', '') or '')
    elif running:
        status = 'running'
        if events:
            started_at = events[0].get('at', '')
    elif manifest:
        phase = str(manifest.get('phase', ''))
        if phase in ('succeeded', 'failed', 'rolled_back'):
            status = phase
        else:
            status = 'needs_reconcile'
            error_msg = '远端任务在阶段 ' + phase + ' 中断，未生成结果文件'
    elif timer_active:
        status = 'scheduled'
    else:
        trigger_str = (meta or {}).get('triggerAt', '')
        overdue = False
        if trigger_str:
            try:
                overdue = (now_utc() - parse_rfc3339(trigger_str)).total_seconds() > 60
            except Exception:
                overdue = True
        if overdue:
            status = 'needs_reconcile'
            error_msg = '远端定时器已不再等待且未找到执行结果，请人工核对远端状态'
        else:
            status = 'scheduled'

    return {
        'ok': True,
        'status': status,
        'events': events,
        'startedAt': started_at,
        'finishedAt': finished_at,
        'backupPath': backup_path,
        'timerActive': timer_active,
        'error': error_msg,
    }


def main():
    p = json.load(sys.stdin)
    action = p.get('action', '')
    if action == 'stage':
        out = action_stage(p)
    elif action == 'reschedule':
        out = action_reschedule(p)
    elif action == 'cancel':
        out = action_cancel(p)
    elif action == 'sync':
        out = action_sync(p)
    else:
        raise RuntimeError('未知操作：' + str(action))
    print(json.dumps(out, ensure_ascii=False), flush=True)


if __name__ == '__main__':
    main()
