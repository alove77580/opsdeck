# 作者：Lethe；创建日期：2026-11-20。
# 使用本地临时文件、模拟 Docker 及虚拟时钟验证批量发布，不连接实际服务器。
import contextlib, copy, io, json, os, subprocess, sys, tempfile, types, unittest
from pathlib import Path
from unittest.mock import patch

SOURCE = (Path(__file__).resolve().parents[1] / 'internal/app/remote/compose_release.py').read_text(encoding='utf-8')


class ComposeSandbox:
    def __init__(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name).resolve()
        self.filename = self.root / 'compose.json'
        self.config = {'services': {'app': {'image': 'sample-app:latest', 'build': {'context': str(self.root)}}, 'other': {'image': 'other:untouched'}}}
        self.filename.write_text(json.dumps(self.config))
        self.phase, self.elapsed = 'before', 0
        self.calls, self.samples = [], {'new': 0, 'restored': 0}
        self.build_fail = self.up_fail = self.restore_fail = False
        self.new_failure = self.restore_failure = ''
        self.health = 'healthy'
        self.replaced_during_build = False
        self.build_done = False

    def close(self):
        self.temp.cleanup()

    def command(self, args, **kwargs):
        self.calls.append(list(args))
        output, code = '', 0
        if args[:2] == ['docker', 'tag']:
            pass
        elif args[:3] == ['docker', 'image', 'inspect']:
            output = json.dumps([{'Id': 'sha256:new'}])
        elif args[:2] == ['docker', 'inspect']:
            before = self.phase == 'before'
            row = {'Id': 'old-container' if before else self.phase + '-container', 'Image': 'sha256:old' if before or self.phase == 'restored' else 'sha256:new', 'State': {'Running': True, 'StartedAt': 'started'}, 'RestartCount': 0, 'Config': {'Labels': {'com.docker.compose.project': 'sample', 'com.docker.compose.service': 'app'}}}
            if not before:
                self.samples[self.phase] += 1
                failure = self.new_failure if self.phase == 'new' else self.restore_failure
                if self.health: row['State']['Health'] = {'Status': self.health}
                if failure == 'exit': row['State']['Running'] = False
                if failure == 'image': row['Image'] = 'sha256:wrong'
                if failure == 'restart': row['RestartCount'] = 1
                if failure == 'delayed-unhealthy' and self.samples[self.phase] == 15:
                    row['State']['Health'] = {'Status': 'unhealthy'}
            output = json.dumps([row])
        elif args[:2] == ['docker', 'compose']:
            if 'config' in args:
                output = json.dumps(self.config)
            elif 'ps' in args:
                identifier = 'old-container' if self.phase == 'before' else self.phase + '-container'
                if self.replaced_during_build and self.build_done: identifier = 'external-container'
                output = identifier
            elif 'build' in args:
                self.assert_selected(args)
                code = int(self.build_fail)
                self.build_done = not self.build_fail
            elif 'up' in args:
                self.assert_selected(args)
                if '--no-deps' not in args or '--no-build' not in args or args[args.index('--pull') + 1] != 'never':
                    raise AssertionError('只能更新选中服务并使用已准备的本地镜像')
                restoring = any(arg.endswith('restore.json') for arg in args)
                self.phase = 'restored' if restoring else 'new'
                code = int(self.restore_fail if restoring else self.up_fail)
            else:
                raise AssertionError('未预期的 Compose 命令：' + repr(args))
        else:
            raise AssertionError('未预期的命令：' + repr(args))
        return types.SimpleNamespace(returncode=code, communicate=lambda timeout=None: (output.encode() if kwargs.get('stdout') == subprocess.PIPE else None, b''))

    @staticmethod
    def assert_selected(args):
        if args[-1] != 'app' or 'other' in args:
            raise AssertionError('未选中服务不能参与构建或切换')

    def execute(self):
        data = {'file': str(self.filename), 'project': 'sample', 'services': ['app'], 'parallel': 2, 'backupDir': str(self.root / 'backups'), 'taskId': 'a' * 32}
        output, before_cwd = io.StringIO(), os.getcwd()
        def sleep(seconds):
            self.elapsed += seconds
        fake_lock = types.SimpleNamespace(LOCK_EX=1, LOCK_NB=2, flock=lambda *args: None)
        try:
            with patch.dict(sys.modules, {'fcntl': fake_lock}), patch.object(os, 'O_NOFOLLOW', getattr(os, 'O_NOFOLLOW', 0), create=True), patch('subprocess.Popen', self.command), patch('sys.stdin', io.StringIO(json.dumps(data))), patch('time.sleep', sleep), patch('time.monotonic', lambda: self.elapsed), contextlib.redirect_stdout(output):
                exec(compile(SOURCE, '<compose-release>', 'exec'), {})
        finally:
            os.chdir(before_cwd)
        rows = [json.loads(line) for line in output.getvalue().splitlines()]
        self.output = output.getvalue()
        return rows[-1]['status']


class ComposeReleaseTests(unittest.TestCase):
    def setUp(self):
        self.s = ComposeSandbox()

    def tearDown(self):
        self.s.close()

    def test_success_observes_new_image_for_full_window(self):
        before = copy.deepcopy(self.s.config)
        self.assertEqual(self.s.execute(), 'succeeded', self.s.output)
        self.assertGreaterEqual(self.s.elapsed, 60)
        self.assertGreaterEqual(self.s.samples['new'], 21)
        self.assertEqual(json.loads(self.s.filename.read_text()), before)

    def test_no_healthcheck_is_observed_but_business_unverified(self):
        self.s.health = ''
        self.assertEqual(self.s.execute(), 'succeeded', self.s.output)
        self.assertGreaterEqual(self.s.elapsed, 60)
        self.assertIn('未配置 Docker 健康检查', self.s.output)

    def test_build_failure_never_switches_containers(self):
        self.s.build_fail = True
        self.assertEqual(self.s.execute(), 'failed', self.s.output)
        self.assertFalse(any('up' in c for c in self.s.calls))

    def test_restore_after_failed_update_requires_stable_old_image(self):
        self.s.up_fail = True
        self.assertEqual(self.s.execute(), 'rolled_back', self.s.output)
        self.assertGreaterEqual(self.s.samples['restored'], 21)

    def test_failed_restore_is_interrupted(self):
        self.s.up_fail = self.s.restore_fail = True
        self.assertEqual(self.s.execute(), 'interrupted', self.s.output)
        self.assertIn('自动恢复失败', self.s.output)

    def test_delayed_failure_cannot_be_reported_success(self):
        self.s.new_failure = 'delayed-unhealthy'
        self.assertEqual(self.s.execute(), 'rolled_back', self.s.output)
        self.assertEqual(self.s.samples['new'], 15)

    def test_restored_container_failure_is_not_reported_as_recovered(self):
        for failure in ('exit', 'image', 'restart', 'delayed-unhealthy'):
            with self.subTest(failure=failure):
                self.s.close()
                self.s = ComposeSandbox()
                self.s.up_fail = True
                self.s.restore_failure = failure
                self.assertEqual(self.s.execute(), 'interrupted', self.s.output)

    def test_wrong_image_during_update_triggers_restore(self):
        self.s.new_failure = 'image'
        self.assertEqual(self.s.execute(), 'rolled_back', self.s.output)

    def test_external_replacement_before_switch_is_rejected(self):
        self.s.replaced_during_build = True
        self.assertEqual(self.s.execute(), 'failed', self.s.output)
        self.assertFalse(any('up' in c for c in self.s.calls))


if __name__ == '__main__':
    unittest.main(verbosity=2)
