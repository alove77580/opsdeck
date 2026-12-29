# 作者：Lethe；创建日期：2026-10-26。
# 使用本地临时目录及真实软链接模拟版本切换，Docker 命令全部拦截，不连接服务器。
import contextlib
import base64
import copy
import hashlib
import io
import json
import os
import shutil
import subprocess
import sys
import tarfile
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]


class DeploymentSandbox:
    def __init__(self):
        self.temp = tempfile.TemporaryDirectory()
        self.base = Path(self.temp.name) / 'manager'
        (self.base / 'releases').mkdir(parents=True)
        self.legacy_web = Path(self.temp.name) / 'legacy-web'
        self.legacy_web.mkdir()
        (self.legacy_web / 'index.html').write_text('legacy-page')
        self.current = None
        self.images = {}
        self.calls = []
        self.counter = 0
        self.output = ''
        self.switch_fail = False
        self.update_route_missing = False

    def close(self):
        self.temp.cleanup()

    def record(self):
        return json.loads((self.base / 'current.json').read_text())

    def legacy(self):
        directory = self.base / 'releases' / '20261025T120000-aaaaaaaaaaaaaaaa'
        directory.mkdir()
        data = self.base / 'data'
        data.mkdir()
        (data / 'state.json').write_text(json.dumps({'tasks': [], 'value': 'original-data'}))
        image = 'autoship:legacy'
        self.images[image] = {'Id': 'sha256:legacy', 'Architecture': 'amd64'}
        config = {'services': {'autoship': {'image': image, 'container_name': 'autoship-app', 'volumes': [str(data) + ':/data'], 'ports': ['127.0.0.1:18092:8088'], 'environment': {'CUSTOM_SETTING': 'preserved', 'AUTOSHIP_SECURE_COOKIE': 'true'}, 'read_only': True, 'security_opt': ['no-new-privileges:true']}}}
        compose = directory / 'compose.json'
        compose.write_text(json.dumps(config))
        (self.base / 'current.json').write_text(json.dumps({'id': directory.name, 'image': image, 'compose': str(compose), 'port': 18092}))
        self.activate(config)

    def activate(self, config):
        service = config['services']['autoship']
        mounts = []
        for mount in service['volumes']:
            if isinstance(mount, str):
                source, target = mount.split(':')[:2]
                mounts.append({'Source': source, 'Destination': target, 'RW': True})
            else:
                mounts.append({'Source': mount['source'], 'Destination': mount['target'], 'RW': not mount.get('read_only', False)})
        self.current = {'Id': 'manager-' + str(len(self.calls)), 'Image': self.images[service['image']]['Id'], 'Config': {'Image': service['image'], 'Labels': {'com.docker.compose.project': 'autoship'}}, 'Mounts': mounts, 'State': {'Running': True, 'Health': {'Status': 'healthy'}}, 'RestartCount': 0}
        self.boot()

    def boot(self):
        data = self.base / 'data'
        if not (data / 'state.json').exists():
            (data / 'state.json').write_text(json.dumps({'tasks': [], 'value': 'original-data'}))
        (data / 'bootstrap-password').unlink(missing_ok=True)
        mounted = any(m['Destination'] == '/opt/autoship' for m in self.current['Mounts'])
        if mounted and (self.base / 'app' / 'autoship').read_bytes() == b'bad-backend':
            self.current['State']['Health']['Status'] = 'unhealthy'
            (data / 'state.json').write_text(json.dumps({'tasks': [], 'value': 'failed-data'}))
        else:
            self.current['State']['Health']['Status'] = 'healthy'

    def page(self):
        mounted = any(m['Destination'] == '/opt/autoship' for m in self.current['Mounts'])
        web = self.base / 'app' / 'web' if mounted else self.legacy_web
        html = (web / 'index.html').read_text()
        if html == 'bad-frontend':
            # 前端更新期间后台数据仍可能变化，恢复页面时不能覆盖这些数据。
            (self.base / 'data' / 'state.json').write_text(json.dumps({'tasks': [], 'value': 'concurrent-data'}))
            return 'unexpected-page'
        return html

    def command(self, args, **kwargs):
        self.calls.append(list(args))
        output, code = '', 0
        if args[:2] == ['docker', 'inspect']:
            if self.current:
                output = json.dumps([copy.deepcopy(self.current)])
            else:
                code = 1
        elif args[:2] == ['docker', 'build']:
            self.images[args[args.index('-t') + 1]] = {'Id': 'sha256:runtime-' + str(self.counter), 'Architecture': 'amd64'}
        elif args[:3] == ['docker', 'image', 'inspect']:
            output = json.dumps([self.images[args[3]]])
        elif args[:2] == ['docker', 'compose']:
            if args[-1] != 'autoship' or args[args.index('-p') + 1] != 'autoship':
                raise AssertionError('不能操作其他服务')
            if 'stop' in args:
                self.current['State']['Running'] = False
            elif 'up' in args:
                if '--no-deps' not in args:
                    raise AssertionError('不能重启整个项目')
                self.activate(json.loads(Path(args[args.index('-f') + 1]).read_text()))
            else:
                raise AssertionError(args)
        elif args[:2] == ['docker', 'start']:
            if args[2] != self.current['Id']:
                raise AssertionError('只能启动已核对的工具容器')
            self.current['State']['Running'] = True
            self.boot()
        elif args[:2] == ['docker', 'run']:
            mounts = [args[i + 1] for i, arg in enumerate(args) if arg == '-v']
            source, dest = (Path(m.rsplit(':', 1)[0]) for m in mounts)
            operation = args[-1]
            if operation == 'touch /dest/maintenance.lock':
                (dest / 'maintenance.lock').touch()
            elif operation == 'cat /source/state.json':
                output = (source / 'state.json').read_text()
            elif operation == 'cp -a /source/. /dest/':
                shutil.copytree(source, dest, dirs_exist_ok=True)
            elif operation == 'rm -f /dest/maintenance.lock':
                (dest / 'maintenance.lock').unlink(missing_ok=True)
            elif operation.startswith('if [ -L /source/release-history.json ]'):
                output = (source / 'release-history.json').read_text() if (source / 'release-history.json').exists() else ''
            elif operation.startswith('cp /source/release-history.json /dest/release-history.'):
                shutil.copyfile(source / 'release-history.json', dest / 'release-history.json')
            elif operation != 'chown -R 10001:10001 /dest && chmod 700 /dest':
                raise AssertionError(operation)
        elif args[:2] == ['docker', 'exec']:
            if args[3] == 'wget':
                marker = '/desktop-updates/'
                if marker in args[-1] and not self.update_route_missing:
                    output = (self.base / 'app/desktop-updates' / args[-1].split(marker, 1)[1]).read_text()
                else:
                    output = self.page()
            elif args[3:] == ['cat', '/app/web/index.html']:
                output = (self.legacy_web / 'index.html').read_text()
            else:
                raise AssertionError(args)
        elif args[:2] == ['docker', 'cp']:
            if args[2].endswith(':/app/web'):
                shutil.copytree(self.legacy_web, args[3])
            elif args[2].endswith(':/app/autoship'):
                Path(args[3]).write_bytes(b'legacy-backend')
            else:
                raise AssertionError(args)
        elif args[:2] not in (['docker', 'create'], ['docker', 'rm']):
            raise AssertionError('未预期的命令：' + repr(args))
        return subprocess.CompletedProcess(args, code, output, '')

    def deploy(self, mode='all', backend=b'new-backend', frontend='new-page', rebuild=False, corrupt=False, metadata_layout='mounted-v1', software_version=None, with_desktop=False, desktop_version='0.1.1', corrupt_desktop=False, with_mac=False):
        self.counter += 1
        identity = '20261026T120000-' + format(self.counter, '016x')
        directory = self.base / 'releases' / identity
        directory.mkdir()
        members = {'Dockerfile': (ROOT / 'deploy' / 'Dockerfile').read_bytes(), 'bundle.json': json.dumps({'mode': mode, 'architecture': 'amd64', 'deploymentLayout': metadata_layout}).encode()}
        software_version = software_version or '0.2.' + str(self.counter)
        members['release-version.json'] = json.dumps({'version': software_version, 'buildId': '00000000-0000-0000-0000-' + format(self.counter, '012x')}).encode()
        members['changelog.json'] = json.dumps({'schemaVersion': 1, 'mode': mode, 'entries': [], 'fingerprints': {'backend': hashlib.sha256(backend).hexdigest(), 'frontend': hashlib.sha256(frontend.encode()).hexdigest(), 'deployment': 'a' * 64}}).encode()
        if with_desktop:
            binary = b'local-test-installer'
            name = 'OpsDeck-' + desktop_version + '-win-x64.exe'
            payload = {'schemaVersion': 1, 'platform': 'windows', 'arch': 'x64', 'version': desktop_version, 'files': [{'url': name, 'size': len(binary), 'sha512': base64.b64encode(hashlib.sha512(binary).digest()).decode()}]}
            envelope = json.dumps({'payload': base64.b64encode(json.dumps(payload).encode()).decode(), 'signature': 'fixture-only'}).encode()
            prefix = 'desktop-updates/windows/x64/'
            members[prefix + 'release.json'] = envelope
            members[prefix + 'versions/' + desktop_version + '/release.json'] = envelope
            members[prefix + 'versions/' + desktop_version + '/latest.yml'] = b'fixture'
            members[prefix + 'versions/' + desktop_version + '/' + name] = b'corrupt' if corrupt_desktop else binary
        if with_mac:
            binary = b'local-mac-artifact'
            zip_name = 'OpsDeck-' + desktop_version + '-mac-universal.zip'
            dmg_name = 'OpsDeck-' + desktop_version + '-mac-universal.dmg'
            artifact = lambda name: {'url': name, 'size': len(binary), 'sha512': base64.b64encode(hashlib.sha512(binary).digest()).decode()}
            payload = {'schemaVersion': 1, 'platform': 'mac', 'arch': 'universal', 'version': desktop_version, 'files': [artifact(zip_name)], 'downloads': [artifact(dmg_name)]}
            envelope = json.dumps({'payload': base64.b64encode(json.dumps(payload).encode()).decode(), 'signature': 'fixture-only'}).encode()
            prefix = 'desktop-updates/mac/universal/'
            members[prefix + 'release.json'] = envelope
            members[prefix + 'versions/' + desktop_version + '/release.json'] = envelope
            members[prefix + 'versions/' + desktop_version + '/latest-mac.yml'] = b'fixture'
            members[prefix + 'versions/' + desktop_version + '/' + zip_name] = binary
            members[prefix + 'versions/' + desktop_version + '/' + dmg_name] = binary
        if mode == 'desktop':
            # 仅桌面端部署包只包含范围描述与桌面更新目录。
            members = {name: value for name, value in members.items() if name == 'bundle.json' or name.startswith('desktop-updates/')}
        else:
            if mode != 'frontend':
                members['autoship'] = backend
            if mode != 'backend':
                members['web/index.html'] = frontend.encode()
        bundle = directory / 'bundle.tar.gz'
        with tarfile.open(bundle, 'w:gz') as archive:
            for name, contents in members.items():
                entry = tarfile.TarInfo(name)
                entry.size = len(contents)
                archive.addfile(entry, io.BytesIO(contents))
        params = {'base': str(self.base), 'directory': str(directory), 'id': identity, 'port': 18091, 'bind': '127.0.0.1', 'admin': 'admin', 'adminPassword': 'temporary-test-password', 'secureCookie': False, 'sha256': 'wrong' if corrupt else hashlib.sha256(bundle.read_bytes()).hexdigest(), 'mode': mode, 'rebuildRuntime': rebuild, 'cleanupImages': False}
        namespace = {'__name__': '__main__'}
        output, exit_code = io.StringIO(), 0
        replace = os.replace

        def replace_with_failure(source, target):
            if self.switch_fail and Path(target) == self.base / 'app' / 'web':
                self.switch_fail = False
                raise OSError('模拟前端版本链接切换失败')
            return replace(source, target)

        try:
            with patch('sys.stdin', io.StringIO(json.dumps(params))), patch('subprocess.run', self.command), patch('time.sleep', lambda _: None), patch('os.replace', replace_with_failure), contextlib.redirect_stdout(output):
                try:
                    exec(compile((ROOT / 'cmd' / 'deploy' / 'bootstrap.py').read_text(), 'bootstrap.py', 'exec'), namespace)
                except SystemExit as error:
                    exit_code = error.code
        finally:
            if namespace.get('lock'):
                namespace['lock'].close()
        self.output = output.getvalue()
        return exit_code


@unittest.skipIf(sys.platform == 'win32', '需要 Linux 的真实软链接和目录权限语义，可在本机 WSL 中运行')
class DeploymentWorkflowTests(unittest.TestCase):
    def setUp(self):
        self.s = DeploymentSandbox()

    def tearDown(self):
        self.s.close()

    def test_versions_follow_successful_deployment_and_preserve_unselected_components(self):
        self.assertEqual(self.s.deploy(with_desktop=True), 0, self.s.output)
        version_file = self.s.base / 'app' / 'release-version.json'
        pointer = self.s.base / 'app/desktop-updates/windows/x64/release.json'
        self.assertEqual(json.loads(version_file.read_text())['version'], '0.2.1')
        previous_pointer = pointer.read_bytes()
        self.assertEqual(self.s.deploy('backend'), 0, self.s.output)
        version = json.loads(version_file.read_text())
        self.assertEqual(version['version'], '0.2.2')
        self.assertEqual(version['componentVersions'], {'frontend': '0.2.1', 'backend': '0.2.2'})
        self.assertEqual(pointer.read_bytes(), previous_pointer)
        history = json.loads((self.s.base / 'data/release-history.json').read_text())
        self.assertEqual([release['version'] for release in history['releases']], ['0.2.2', '0.2.1'])

    def test_failed_deployment_never_publishes_new_version_or_desktop_pointer(self):
        self.assertEqual(self.s.deploy(with_desktop=True), 0, self.s.output)
        version_file = self.s.base / 'app/release-version.json'
        pointer = self.s.base / 'app/desktop-updates/windows/x64/release.json'
        previous = version_file.read_bytes(), pointer.read_bytes()
        self.assertEqual(self.s.deploy(backend=b'bad-backend', with_desktop=True, desktop_version='0.1.2'), 1)
        self.assertEqual((version_file.read_bytes(), pointer.read_bytes()), previous)

    def test_older_versions_and_corrupt_desktop_fail_before_stopping_service(self):
        self.assertEqual(self.s.deploy(with_desktop=True), 0, self.s.output)
        before = len(self.s.calls)
        self.assertEqual(self.s.deploy(software_version='0.2.0'), 1)
        self.assertIn('版本', self.s.output)
        self.assertFalse(any('stop' in call for call in self.s.calls[before:]))
        before = len(self.s.calls)
        self.assertEqual(self.s.deploy(with_desktop=True, desktop_version='0.1.2', corrupt_desktop=True), 1)
        self.assertIn('摘要校验失败', self.s.output)
        self.assertFalse(any('stop' in call for call in self.s.calls[before:]))

    def test_missing_update_route_does_not_publish_latest_pointer(self):
        self.s.update_route_missing = True
        self.assertEqual(self.s.deploy(with_desktop=True), 1)
        self.assertIn('HTTP 路由', self.s.output)
        self.assertFalse((self.s.base / 'app/desktop-updates/windows/x64/release.json').exists())

    def test_windows_and_mac_releases_publish_independently(self):
        self.assertEqual(self.s.deploy(with_desktop=True, with_mac=True), 0, self.s.output)
        mac_pointer = self.s.base / 'app/desktop-updates/mac/universal/release.json'
        previous = mac_pointer.read_bytes()
        self.assertEqual(self.s.deploy('frontend', with_desktop=True, desktop_version='0.1.2'), 0, self.s.output)
        self.assertEqual(mac_pointer.read_bytes(), previous)
        windows = json.loads(base64.b64decode(json.loads((self.s.base / 'app/desktop-updates/windows/x64/release.json').read_text())['payload']))
        self.assertEqual(windows['version'], '0.1.2')

    def test_desktop_only_publishes_pointer_without_touching_service(self):
        self.assertEqual(self.s.deploy(with_desktop=True), 0, self.s.output)
        record, identity = self.s.record(), self.s.current['Id']
        version_file = self.s.base / 'app/release-version.json'
        history = self.s.base / 'data/release-history.json'
        before = version_file.read_bytes(), history.read_bytes()
        self.s.calls.clear()
        self.assertEqual(self.s.deploy('desktop', with_desktop=True, desktop_version='0.1.2'), 0, self.s.output)
        pointer = json.loads(base64.b64decode(json.loads((self.s.base / 'app/desktop-updates/windows/x64/release.json').read_text())['payload']))
        self.assertEqual(pointer['version'], '0.1.2')
        self.assertEqual((self.s.record(), self.s.current['Id']), (record, identity))
        self.assertEqual((version_file.read_bytes(), history.read_bytes()), before)
        self.assertFalse(any(c[:2] in (['docker', 'build'], ['docker', 'compose'], ['docker', 'start'], ['docker', 'run']) for c in self.s.calls))
        # 发布成功后删除本次上传的临时目录，只剩首次完整部署的目录。
        self.assertEqual(len(os.listdir(self.s.base / 'releases')), 1)
        # 再发布两个版本后只保留最新与上一版本。
        self.assertEqual(self.s.deploy('desktop', with_desktop=True, desktop_version='0.1.3'), 0, self.s.output)
        self.assertEqual(self.s.deploy('desktop', with_desktop=True, desktop_version='0.1.4'), 0, self.s.output)
        self.assertEqual(sorted(os.listdir(self.s.base / 'app/desktop-updates/windows/x64/versions')), ['0.1.3', '0.1.4'])

    def test_desktop_only_rejects_mixed_bundle_bad_route_and_first_deploy(self):
        self.assertEqual(self.s.deploy('desktop', with_desktop=True), 1)
        self.assertIn('正在运行的 OpsDeck', self.s.output)
        self.assertEqual(self.s.deploy(with_desktop=True), 0, self.s.output)
        pointer = self.s.base / 'app/desktop-updates/windows/x64/release.json'
        previous = pointer.read_bytes()
        self.s.update_route_missing = True
        self.assertEqual(self.s.deploy('desktop', with_desktop=True, desktop_version='0.1.2'), 1)
        self.assertIn('HTTP 路由', self.s.output)
        self.assertEqual(pointer.read_bytes(), previous)
        self.s.update_route_missing = False
        self.assertEqual(self.s.deploy('desktop', with_desktop=True, desktop_version='0.1.0'), 1)
        self.assertIn('落后于线上', self.s.output)
        self.assertEqual(self.s.deploy('desktop'), 1)
        self.assertIn('没有桌面安装包', self.s.output)

    def test_initial_deployment_builds_runtime_and_mounts_code_readonly(self):
        self.assertEqual(self.s.deploy(), 0, self.s.output)
        record = self.s.record()
        self.assertEqual(record['layout'], 'mounted-v1')
        self.assertTrue(any(m['Destination'] == '/opt/autoship' and not m['RW'] for m in self.s.current['Mounts']))
        self.assertEqual(sum(c[:2] == ['docker', 'build'] for c in self.s.calls), 1)
        self.assertFalse((self.s.base / 'app' / 'web' / 'index.html').stat().st_mode & 0o002)

    def test_frontend_updates_without_build_stop_or_restart(self):
        self.assertEqual(self.s.deploy(), 0, self.s.output)
        old, identity = self.s.record(), self.s.current['Id']
        self.s.calls.clear()
        self.assertEqual(self.s.deploy('frontend', frontend='second-page'), 0, self.s.output)
        self.assertEqual(self.s.current['Id'], identity)
        self.assertEqual(self.s.record()['image'], old['image'])
        self.assertEqual(self.s.record()['components']['backend'], old['components']['backend'])
        self.assertEqual(self.s.page(), 'second-page')
        self.assertFalse(any(c[:2] in (['docker', 'build'], ['docker', 'compose'], ['docker', 'start'], ['docker', 'create']) for c in self.s.calls))

    def test_backend_and_combined_updates_reuse_image_and_container(self):
        self.assertEqual(self.s.deploy(), 0, self.s.output)
        for mode in ('backend', 'all'):
            with self.subTest(mode=mode):
                old, identity = self.s.record(), self.s.current['Id']
                self.s.calls.clear()
                self.assertEqual(self.s.deploy(mode, backend=b'next-backend'), 0, self.s.output)
                self.assertEqual(self.s.current['Id'], identity)
                self.assertEqual(self.s.record()['image'], old['image'])
                self.assertEqual((self.s.base / 'app' / 'autoship').read_bytes(), b'next-backend')
                self.assertFalse(any(c[:2] == ['docker', 'build'] or 'up' in c for c in self.s.calls))
                if mode == 'backend':
                    self.assertEqual(self.s.record()['components']['frontend'], old['components']['frontend'])

    def test_legacy_migration_preserves_unselected_component_and_settings(self):
        for mode in ('backend', 'frontend', 'all'):
            with self.subTest(mode=mode):
                self.s.close()
                self.s = DeploymentSandbox()
                self.s.legacy()
                self.s.calls.clear()
                self.assertEqual(self.s.deploy(mode), 0, self.s.output)
                record = self.s.record()
                service = json.loads(Path(record['compose']).read_text())['services']['autoship']
                self.assertEqual(record['image'], 'autoship:legacy')
                self.assertEqual(service['ports'], ['127.0.0.1:18092:8088'])
                self.assertEqual(service['environment']['CUSTOM_SETTING'], 'preserved')
                self.assertEqual(service['environment']['AUTOSHIP_SECURE_COOKIE'], 'true')
                self.assertFalse(any(c[:2] == ['docker', 'build'] for c in self.s.calls))
                if mode == 'backend':
                    self.assertEqual(self.s.page(), 'legacy-page')
                if mode == 'frontend':
                    self.assertEqual((self.s.base / 'app' / 'autoship').read_bytes(), b'legacy-backend')

    def test_explicit_runtime_rebuild_preserves_unselected_backend(self):
        self.assertEqual(self.s.deploy(), 0, self.s.output)
        old = self.s.record()
        self.s.calls.clear()
        self.assertEqual(self.s.deploy('frontend', rebuild=True), 0, self.s.output)
        self.assertNotEqual(self.s.record()['image'], old['image'])
        self.assertEqual(self.s.record()['components']['backend'], old['components']['backend'])
        self.assertTrue(any(c[:2] == ['docker', 'build'] for c in self.s.calls))

    def test_failed_frontend_restores_links_without_data_rollback_or_restart(self):
        self.assertEqual(self.s.deploy(), 0, self.s.output)
        old, identity = self.s.record(), self.s.current['Id']
        self.s.calls.clear()
        self.assertEqual(self.s.deploy('frontend', frontend='bad-frontend'), 1, self.s.output)
        self.assertEqual(self.s.record(), old)
        self.assertEqual(self.s.current['Id'], identity)
        self.assertEqual(self.s.page(), 'new-page')
        self.assertEqual(json.loads((self.s.base / 'data' / 'state.json').read_text())['value'], 'concurrent-data')
        self.assertFalse(any(c[:2] in (['docker', 'compose'], ['docker', 'start']) for c in self.s.calls))
        self.assertIn('已确认恢复原工具版本', self.s.output)

    def test_failed_backend_restores_program_data_and_version_record(self):
        self.assertEqual(self.s.deploy(), 0, self.s.output)
        old = self.s.record()
        self.assertEqual(self.s.deploy('backend', backend=b'bad-backend'), 1, self.s.output)
        self.assertEqual(self.s.record(), old)
        self.assertEqual((self.s.base / 'app' / 'autoship').read_bytes(), b'new-backend')
        self.assertEqual(json.loads((self.s.base / 'data' / 'state.json').read_text())['value'], 'original-data')
        self.assertFalse((self.s.base / 'data' / 'maintenance.lock').exists())
        self.assertIn('已确认恢复原工具版本', self.s.output)

    def test_failed_migration_restores_legacy_container_and_removes_selectors(self):
        self.s.legacy()
        old = self.s.record()
        self.assertEqual(self.s.deploy('backend', backend=b'bad-backend'), 1, self.s.output)
        self.assertEqual(self.s.record(), old)
        self.assertEqual(self.s.page(), 'legacy-page')
        self.assertFalse((self.s.base / 'app' / 'autoship').is_symlink())
        self.assertIn('已确认恢复原工具版本', self.s.output)

    def test_partial_link_switch_failure_restores_both_components(self):
        self.assertEqual(self.s.deploy(), 0, self.s.output)
        old = self.s.record()
        self.s.switch_fail = True
        self.assertEqual(self.s.deploy('all', backend=b'next-backend', frontend='next-page'), 1, self.s.output)
        self.assertEqual(self.s.record(), old)
        self.assertEqual((self.s.base / 'app' / 'autoship').read_bytes(), b'new-backend')
        self.assertEqual(self.s.page(), 'new-page')
        self.assertIn('已确认恢复原工具版本', self.s.output)

    def test_runtime_rebuild_failure_restores_previous_image(self):
        self.assertEqual(self.s.deploy(), 0, self.s.output)
        old = self.s.record()
        self.assertEqual(self.s.deploy('backend', backend=b'bad-backend', rebuild=True), 1, self.s.output)
        self.assertEqual(self.s.record(), old)
        self.assertEqual(self.s.current['Image'], old['imageId'])
        self.assertIn('已确认恢复原工具版本', self.s.output)

    def test_changed_image_tag_and_selector_are_rejected(self):
        self.assertEqual(self.s.deploy(), 0, self.s.output)
        old = self.s.record()
        self.s.images[old['image']]['Id'] = 'sha256:tampered'
        self.s.calls.clear()
        self.assertEqual(self.s.deploy('frontend'), 1, self.s.output)
        self.assertEqual(self.s.record(), old)
        self.assertIn('镜像标签已经变化', self.s.output)
        self.assertFalse(any(c[:2] == ['docker', 'compose'] for c in self.s.calls))
        self.s.images[old['image']]['Id'] = old['imageId']
        web = self.s.base / 'app' / 'web'
        web.unlink()
        web.symlink_to('versions/20261026T120000-ffffffffffffffff/web')
        self.assertEqual(self.s.deploy('frontend'), 1, self.s.output)
        self.assertIn('应用版本链接与当前记录不一致', self.s.output)

    def test_task_in_progress_blocks_switch_and_removes_maintenance_marker(self):
        self.assertEqual(self.s.deploy(), 0, self.s.output)
        old = self.s.record()
        state = self.s.base / 'data' / 'state.json'
        state.write_text(json.dumps({'tasks': [{'status': 'running'}]}))
        self.s.calls.clear()
        self.assertEqual(self.s.deploy('frontend'), 1, self.s.output)
        self.assertEqual(self.s.record(), old)
        self.assertFalse((self.s.base / 'data' / 'maintenance.lock').exists())
        self.assertFalse(any(c[:2] == ['docker', 'compose'] for c in self.s.calls))

    def test_invalid_bundle_is_rejected_before_touching_live_service(self):
        self.assertEqual(self.s.deploy(), 0, self.s.output)
        old = self.s.record()
        for kwargs in ({'corrupt': True}, {'metadata_layout': 'old-layout'}):
            with self.subTest(kwargs=kwargs):
                self.s.calls.clear()
                self.assertEqual(self.s.deploy('frontend', **kwargs), 1, self.s.output)
                self.assertEqual(self.s.record(), old)
                self.assertFalse(any(c[:2] in (['docker', 'build'], ['docker', 'compose']) for c in self.s.calls))


if __name__ == '__main__':
    unittest.main(verbosity=2)
