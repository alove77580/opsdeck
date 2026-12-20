# 作者：Lethe；创建日期：2026-11-05。
# 全部 Docker、时钟与等待均模拟，不连接服务器、不执行真实容器操作。
import contextlib, io, json, unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

SOURCE = (Path(__file__).resolve().parents[1] / 'internal/app/remote/container_control.py').read_text(encoding='utf-8')
IDENTIFIER = 'a' * 64


def snapshot(started='2026-11-05T01:32:00Z', health=None):
    row = {'Id': IDENTIFIER, 'Name': '/application', 'State': {'Status': 'running', 'StartedAt': started, 'Pid': 42}, 'Config': {}, 'RestartCount': 0}
    if health is not None:
        row['Config']['Healthcheck'] = {'Test': ['CMD', '/health']}
        row['State']['Health'] = {'Status': health}
    return row


class ContainerControlTests(unittest.TestCase):
    def run_script(self, after=None, action='restart', before=None, command_error=False, inspect_error=False):
        rows = [before or snapshot('2026-11-04T00:00:00Z')] + (after or [snapshot()])
        calls, output, clock = [], io.StringIO(), [0]

        def run(args, **kwargs):
            calls.append(args)
            if args[1:3] == ['container', 'inspect']:
                if inspect_error and len(calls) > 2:
                    return SimpleNamespace(returncode=1, stdout='', stderr='missing container')
                value = rows.pop(0) if len(rows) > 1 else rows[0]
                return SimpleNamespace(returncode=0, stdout=json.dumps([value]), stderr='')
            return SimpleNamespace(returncode=int(command_error), stdout='', stderr='simulated Docker failure' if command_error else '')

        def sleep(seconds):
            clock[0] += seconds

        data = {'action': action, 'container': 'application', 'expectedContainerId': IDENTIFIER}
        with patch('subprocess.run', run), patch('sys.stdin', io.StringIO(json.dumps(data))), patch('time.sleep', sleep), patch('time.monotonic', lambda: clock[0]), contextlib.redirect_stdout(output):
            exec(compile(SOURCE, '<container-control>', 'exec'), {})
        events = [json.loads(line) for line in output.getvalue().splitlines()]
        self.assertLessEqual(sum(call[2] == action for call in calls), 1, '异常不能自动重复操作')
        return events[-1]['status'], '\n'.join(event.get('message', '') for event in events), calls

    def test_unchanged_started_at_is_not_success(self):
        status, text, _ = self.run_script([snapshot('2026-11-04T00:00:00Z')])
        self.assertEqual(status, 'interrupted')
        self.assertIn('启动时间未更新', text)

    def test_missing_started_at_is_not_success(self):
        self.assertEqual(self.run_script([snapshot('')])[0], 'interrupted')

    def test_no_healthcheck_is_explicitly_unverified(self):
        status, text, _ = self.run_script()
        self.assertEqual(status, 'succeeded')
        self.assertIn('业务未验证', text)
        self.assertIn('操作前启动时间', text)
        self.assertIn('操作后启动时间', text)
        self.assertNotIn('应用就绪检查通过', text)

    def test_disabled_healthcheck_is_unverified(self):
        row = snapshot()
        row['Config']['Healthcheck'] = {'Test': ['NONE']}
        self.assertIn('业务未验证', self.run_script([row])[1])

    def test_waits_for_health_then_records_ready(self):
        status, text, calls = self.run_script([snapshot(health='starting'), snapshot(health='starting'), snapshot(health='healthy')])
        self.assertEqual(status, 'succeeded')
        self.assertIn('应用启动中', text)
        self.assertIn('确认时间：', text)
        self.assertLess(text.index('应用就绪检查通过'), text.index('容器操作完成'))
        self.assertEqual(sum(call[2] == 'inspect' for call in calls), 4)

    def test_unhealthy_never_reports_success(self):
        status, text, _ = self.run_script([snapshot(health='starting'), snapshot(health='unhealthy')])
        self.assertEqual(status, 'interrupted')
        self.assertIn('unhealthy', text)
        self.assertNotIn('容器操作完成', text)

    def test_readiness_timeout_does_not_repeat_restart(self):
        status, text, _ = self.run_script([snapshot(health='starting')])
        self.assertEqual(status, 'interrupted')
        self.assertIn('等待应用就绪超时', text)

    def test_container_replaced_or_renamed_is_rejected(self):
        for field, value in [('Id', 'b' * 64), ('Name', '/renamed')]:
            with self.subTest(field=field):
                changed = snapshot(health='healthy')
                changed[field] = value
                self.assertEqual(self.run_script([snapshot(health='starting'), changed])[0], 'interrupted')

    def test_exit_or_another_restart_during_readiness_is_rejected(self):
        for change in ('exit', 'started', 'restartcount'):
            with self.subTest(change=change):
                changed = snapshot(health='healthy')
                if change == 'exit':
                    changed['State']['Status'] = 'exited'
                elif change == 'started':
                    changed['State']['StartedAt'] = '2026-11-05T01:32:10Z'
                else:
                    changed['RestartCount'] = 1
                self.assertEqual(self.run_script([snapshot(health='starting'), changed])[0], 'interrupted')

    def test_start_and_stop_keep_distinct_semantics(self):
        before = snapshot('0001-01-01T00:00:00Z')
        before['State']['Status'] = 'exited'
        self.assertEqual(self.run_script(action='start', before=before)[0], 'succeeded')
        after = snapshot('2026-11-04T00:00:00Z', health='unhealthy')
        after['State']['Status'] = 'exited'
        status, text, _ = self.run_script([after], action='stop')
        self.assertEqual(status, 'succeeded')
        self.assertIn('容器停止已验证', text)
        self.assertNotIn('应用启动中', text)

    def test_errors_preserve_unknown_remote_result(self):
        status, text, _ = self.run_script(command_error=True)
        self.assertEqual(status, 'interrupted')
        self.assertIn('simulated Docker failure', text)
        self.assertEqual(self.run_script(inspect_error=True)[0], 'interrupted')

    def test_identity_changed_before_command_never_executes(self):
        before = snapshot()
        before['Id'] = 'b' * 64
        status, _, calls = self.run_script(before=before)
        self.assertEqual(status, 'failed')
        self.assertTrue(all(call[2] == 'inspect' for call in calls))

    def test_log_reconnect_resolves_new_id_and_pins_source(self):
        source = (Path(__file__).resolve().parents[1] / 'internal/app/remote/logs.py').read_text(encoding='utf-8')
        for identifier in (IDENTIFIER, 'b' * 64):
            with self.subTest(identifier=identifier):
                row = snapshot()
                row['Id'] = identifier
                output = io.StringIO()
                with patch('subprocess.check_output', return_value=json.dumps([row])), patch('os.execvp') as execute, patch('sys.stdin', io.StringIO('{"container":"application","file":""}')), contextlib.redirect_stdout(output):
                    exec(compile(source, '<container-logs>', 'exec'), {})
                self.assertIn(identifier[:12], output.getvalue())
                self.assertIn(row['State']['StartedAt'], output.getvalue())
                self.assertEqual(execute.call_args.args[1][-1], identifier)


if __name__ == '__main__':
    unittest.main()
