# 作者：Lethe；创建日期：2026-12-14。
# 远端离线定时发布（remote_schedule.py）沙箱自动化测试，仅操作本地临时目录，不连接任何实际服务器。
import hashlib
import importlib.util
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
import zipfile
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
REMOTE_DIR = ROOT / 'internal' / 'app' / 'remote'


def load_remote_schedule_module():
    spec = importlib.util.spec_from_file_location('remote_schedule_mod', REMOTE_DIR / 'remote_schedule.py')
    mod = importlib.util.module_from_spec(spec)
    assert spec.loader is not None
    spec.loader.exec_module(mod)
    return mod


def build_sandbox_release_bundle():
    """拼装完整的 release_bundle.py，并在 Windows 沙箱环境中注入 cp/du/chown/fcntl 兼容垫片以真实跑通网站发布。"""
    parts = []
    for name in ('container_runtime.py', 'directory_mounts.py', 'runtime_cleanup.py', 'image_build.py', 'release.py'):
        parts.append((REMOTE_DIR / name).read_text(encoding='utf-8'))
    bundle = '\n'.join(parts)
    if os.name == 'nt':
        shim = '''
import sys, types, os, shutil, subprocess
if 'fcntl' not in sys.modules:
    _fcntl = types.ModuleType('fcntl')
    _fcntl.LOCK_EX = 2
    _fcntl.LOCK_NB = 4
    _fcntl.LOCK_UN = 8
    _fcntl.flock = lambda *a, **k: None
    sys.modules['fcntl'] = _fcntl
if not hasattr(os, 'chown'):
    os.chown = lambda *a, **k: None
_orig_run = subprocess.run
def _sandbox_run(args, *a, **k):
    if isinstance(args, (list, tuple)) and args:
        if args[0] == 'cp':
            src, dst = args[-2], args[-1]
            if os.path.isdir(src):
                shutil.copytree(src, dst, symlinks=True)
            else:
                shutil.copy2(src, dst)
            return subprocess.CompletedProcess(args, 0, '', '')
        if args[0] == 'du':
            target = args[-1]
            total = 0
            for base, _, files in os.walk(target):
                for fn in files:
                    total += os.path.getsize(os.path.join(base, fn))
            return subprocess.CompletedProcess(args, 0, f'{total}\\t{target}\\n', '')
    return _orig_run(args, *a, **k)
subprocess.run = _sandbox_run
'''
        bundle = shim + '\n' + bundle
    return bundle


def create_site_zip(dest: Path, html_content: str):
    with zipfile.ZipFile(dest, 'w', compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr('index.html', html_content.encode('utf-8'))
    data = dest.read_bytes()
    return hashlib.sha256(data).hexdigest(), len(data), len(html_content.encode('utf-8'))


class RemoteScheduleWorkflowTests(unittest.TestCase):
    def setUp(self):
        self.mod = load_remote_schedule_module()
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name).resolve()
        self.task_id = 'a' * 32
        self.server_id = 'b' * 32
        self.backup_dir = self.root / 'backups' / self.server_id / self.task_id
        self.backup_dir.mkdir(parents=True)
        self.future = (datetime.now(timezone.utc) + timedelta(minutes=15)).strftime('%Y-%m-%dT%H:%M:%SZ')
        self.future2 = (datetime.now(timezone.utc) + timedelta(minutes=30)).strftime('%Y-%m-%dT%H:%M:%SZ')

    def tearDown(self):
        self.tmp.cleanup()

    def _base_stage_payload(self, bundle='print("ok")'):
        return {
            'action': 'stage',
            'taskId': self.task_id,
            'directory': str(self.backup_dir),
            'triggerAt': self.future,
            'plan': {'taskId': self.task_id, 'kind': 'site'},
            'releaseBundle': bundle,
        }

    def test_systemd_stage_reschedule_cancel(self):
        active_units = set()
        calls = []

        def fake_which(cmd):
            if cmd in ('systemd-run', 'systemctl', 'python3'):
                return '/usr/bin/' + cmd
            return None

        def fake_run(args, **kwargs):
            calls.append(list(args))
            if args[:2] == ['systemctl', 'is-system-running'] or args[:3] == ['systemctl', '--user', 'is-system-running']:
                return subprocess.CompletedProcess(args, 0, 'running\n', '')
            if args[0] == 'systemd-run':
                unit = next(a.split('=', 1)[1] for a in args if a.startswith('--unit='))
                active_units.add(unit + '.timer')
                return subprocess.CompletedProcess(args, 0, '', '')
            if 'is-active' in args:
                unit = args[-1]
                return subprocess.CompletedProcess(args, 0 if unit in active_units else 3, 'active\n' if unit in active_units else 'inactive\n', '')
            if 'stop' in args:
                active_units.discard(args[-1])
                return subprocess.CompletedProcess(args, 0, '', '')
            return subprocess.CompletedProcess(args, 0, '', '')

        with patch.object(self.mod.shutil, 'which', side_effect=fake_which), patch.object(self.mod.subprocess, 'run', side_effect=fake_run):
            staged = self.mod.action_stage(self._base_stage_payload())
            self.assertTrue(staged['ok'])
            self.assertEqual(staged['scheduler'], 'systemd')
            self.assertEqual(staged['unitName'], 'autoship-sched-' + self.task_id)
            self.assertTrue((self.backup_dir / 'plan.json').is_file())
            self.assertTrue((self.backup_dir / 'release_bundle.py').is_file())
            self.assertTrue((self.backup_dir / 'runner.py').is_file())

            synced = self.mod.action_sync({'taskId': self.task_id, 'directory': str(self.backup_dir)})
            self.assertEqual(synced['status'], 'scheduled')
            self.assertTrue(synced['timerActive'])

            rescheduled = self.mod.action_reschedule({'taskId': self.task_id, 'directory': str(self.backup_dir), 'triggerAt': self.future2})
            self.assertTrue(rescheduled['ok'])
            self.assertEqual(rescheduled['triggerAt'], self.future2)

            cancelled = self.mod.action_cancel({'taskId': self.task_id, 'directory': str(self.backup_dir)})
            self.assertTrue(cancelled['ok'])
            self.assertFalse(self.backup_dir.exists())
            self.assertEqual(len(active_units), 0)

    def test_at_stage_reschedule_cancel(self):
        jobs = {}
        seq = [100]

        def fake_which(cmd):
            if cmd in ('at', 'atq', 'atrm', 'python3'):
                return '/usr/bin/' + cmd
            return None

        def fake_run(args, **kwargs):
            if args[0] == 'at':
                seq[0] += 1
                jid = str(seq[0])
                jobs[jid] = kwargs.get('input', '')
                return subprocess.CompletedProcess(args, 0, '', f'job {jid} at Mon Dec 14 15:30:00 2026\n')
            if args[0] == 'atq':
                out = '\n'.join(f'{jid}\tMon Dec 14 15:30:00 2026 a root' for jid in jobs)
                return subprocess.CompletedProcess(args, 0, out, '')
            if args[0] == 'atrm':
                jobs.pop(args[1], None)
                return subprocess.CompletedProcess(args, 0, '', '')
            return subprocess.CompletedProcess(args, 1, '', '')

        with patch.object(self.mod.shutil, 'which', side_effect=fake_which), patch.object(self.mod.subprocess, 'run', side_effect=fake_run):
            staged = self.mod.action_stage(self._base_stage_payload())
            self.assertEqual(staged['scheduler'], 'at')
            self.assertEqual(staged['unitName'], 'at-101')
            self.assertIn('101', jobs)

            synced = self.mod.action_sync({'taskId': self.task_id, 'directory': str(self.backup_dir)})
            self.assertEqual(synced['status'], 'scheduled')
            self.assertTrue(synced['timerActive'])

            rescheduled = self.mod.action_reschedule({'taskId': self.task_id, 'directory': str(self.backup_dir), 'triggerAt': self.future2})
            self.assertEqual(rescheduled['unitName'], 'at-102')
            self.assertNotIn('101', jobs)
            self.assertIn('102', jobs)

            cancelled = self.mod.action_cancel({'taskId': self.task_id, 'directory': str(self.backup_dir)})
            self.assertTrue(cancelled['ok'])
            self.assertEqual(len(jobs), 0)
            self.assertFalse(self.backup_dir.exists())

    def test_cron_stage_self_cleanup_and_year_guard(self):
        crontab_state = {'text': '0 3 * * * /usr/bin/echo keep-existing\n'}

        def fake_which(cmd):
            if cmd in ('crontab', 'python3'):
                return '/usr/bin/' + cmd
            return None

        def fake_run(args, **kwargs):
            if args == ['crontab', '-l']:
                return subprocess.CompletedProcess(args, 0, crontab_state['text'], '')
            if args == ['crontab', '-']:
                crontab_state['text'] = kwargs.get('input', '')
                return subprocess.CompletedProcess(args, 0, '', '')
            return subprocess.CompletedProcess(args, 1, '', '')

        with patch.object(self.mod.shutil, 'which', side_effect=fake_which), patch.object(self.mod.subprocess, 'run', side_effect=fake_run):
            staged = self.mod.action_stage(self._base_stage_payload())
            self.assertEqual(staged['scheduler'], 'cron')
            marker = '# autoship-sched:' + self.task_id
            self.assertIn(marker, crontab_state['text'])
            self.assertIn('keep-existing', crontab_state['text'])

            # 验证 cron_entry.py 跨年时自删 cron 行且绝不执行 runner.py。
            entry_path = self.backup_dir / 'cron_entry.py'
            self.assertTrue(entry_path.is_file())
            spec = importlib.util.spec_from_file_location('cron_entry_test', entry_path)
            entry_mod = importlib.util.module_from_spec(spec)
            assert spec.loader is not None
            spec.loader.exec_module(entry_mod)

            runner_called = []

            def entry_fake_run(args, **kwargs):
                if args == ['crontab', '-l'] or args == ['crontab', '-']:
                    return fake_run(args, **kwargs)
                runner_called.append(args)
                return subprocess.CompletedProcess(args, 0, '', '')

            # 强制将 TARGET_YEAR 改为过去年份，模拟次年误触发。
            entry_mod.TARGET_YEAR = datetime.now().year - 1
            with patch.object(entry_mod.subprocess, 'run', side_effect=entry_fake_run):
                rc = entry_mod.main()
            self.assertEqual(rc, 0)
            self.assertNotIn(marker, crontab_state['text'])
            self.assertIn('keep-existing', crontab_state['text'])
            self.assertEqual(len(runner_called), 0)

    def test_runner_end_to_end_sandbox_site_release_and_conflict(self):
        # 构造真实沙箱站点目录与安装包，端到端执行 runner.py -> release_bundle.py。
        sites_root = self.root / 'sites'
        site_dir = sites_root / 'MAIN' / 'index'
        site_dir.mkdir(parents=True)
        (site_dir / 'index.html').write_text('old-site-v1', encoding='utf-8')

        artifact_path = self.backup_dir / 'artifact'
        sha256, size, expanded = create_site_zip(artifact_path, 'new-offline-site-v2')

        plan = {
            'directory': str(self.backup_dir),
            'serverId': self.server_id,
            'taskId': self.task_id,
            'kind': 'site',
            'sha256': sha256,
            'size': size,
            'expanded': expanded,
            'archiveRoot': '',
            'logicalPath': str(site_dir),
            'realPath': str(site_dir),
            'allowedRoot': str(sites_root),
        }

        crontab_state = {'text': ''}

        def fake_which(cmd):
            if cmd in ('crontab', 'python3'):
                return '/usr/bin/' + cmd
            return None

        def fake_run(args, **kwargs):
            if args == ['crontab', '-l']:
                return subprocess.CompletedProcess(args, 0, crontab_state['text'], '')
            if args == ['crontab', '-']:
                crontab_state['text'] = kwargs.get('input', '')
                return subprocess.CompletedProcess(args, 0, '', '')
            return subprocess.CompletedProcess(args, 1, '', '')

        with patch.object(self.mod.shutil, 'which', side_effect=fake_which), patch.object(self.mod.subprocess, 'run', side_effect=fake_run):
            staged = self.mod.action_stage({
                'action': 'stage',
                'taskId': self.task_id,
                'directory': str(self.backup_dir),
                'triggerAt': self.future,
                'plan': plan,
                'releaseBundle': build_sandbox_release_bundle(),
            })
            self.assertTrue(staged['ok'])

        # 真实子进程运行 runner.py（模拟桌面端彻底退出后由服务器定时器拉起）。
        res = subprocess.run([sys.executable, '-u', str(self.backup_dir / 'runner.py')], capture_output=True, text=True)
        self.assertEqual(res.returncode, 0, f'runner.py 执行失败：stdout={res.stdout} stderr={res.stderr}')

        # 1. 验证目标网站内容已更新，且旧版完整备份保留在 backup_dir/site 可一键回滚。
        self.assertEqual((site_dir / 'index.html').read_text(encoding='utf-8'), 'new-offline-site-v2')
        self.assertEqual((self.backup_dir / 'site' / 'index.html').read_text(encoding='utf-8'), 'old-site-v1')

        # 2. 验证 events.jsonl 与 result.json 落盘完整。
        result_data = json.loads((self.backup_dir / 'result.json').read_text(encoding='utf-8'))
        self.assertEqual(result_data['status'], 'succeeded')
        self.assertEqual(result_data['backupPath'], str(self.backup_dir))
        self.assertTrue(result_data['finishedAt'].endswith('Z'))

        # 3. 验证 sync 能完整拉取事件日志、终态与备份路径。
        with patch.object(self.mod.shutil, 'which', side_effect=fake_which), patch.object(self.mod.subprocess, 'run', side_effect=fake_run):
            synced = self.mod.action_sync({'taskId': self.task_id, 'directory': str(self.backup_dir)})
            self.assertEqual(synced['status'], 'succeeded')
            self.assertEqual(synced['backupPath'], str(self.backup_dir))
            self.assertGreaterEqual(len(synced['events']), 3)
            messages = [ev['message'] for ev in synced['events']]
            self.assertTrue(any('开始离线执行发布' in m for m in messages))
            self.assertTrue(any('发布成功' in m for m in messages))

            # 4. 验证已完成任务拒绝 reschedule 与 cancel（返回 conflict: True）。
            r_conflict = self.mod.action_reschedule({'taskId': self.task_id, 'directory': str(self.backup_dir), 'triggerAt': self.future2})
            self.assertFalse(r_conflict['ok'])
            self.assertTrue(r_conflict['conflict'])

            c_conflict = self.mod.action_cancel({'taskId': self.task_id, 'directory': str(self.backup_dir)})
            self.assertFalse(c_conflict['ok'])
            self.assertTrue(c_conflict['conflict'])

        # 5. 验证再次调用 runner.py 幂等退出，不覆盖 result.json 或重复追加日志。
        before_events = (self.backup_dir / 'events.jsonl').read_text(encoding='utf-8')
        res2 = subprocess.run([sys.executable, '-u', str(self.backup_dir / 'runner.py')], capture_output=True, text=True)
        self.assertEqual(res2.returncode, 0)
        self.assertEqual((self.backup_dir / 'events.jsonl').read_text(encoding='utf-8'), before_events)


if __name__ == '__main__':
    unittest.main()
