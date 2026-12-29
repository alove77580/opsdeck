# 作者：Lethe；创建日期：2026-11-20。
# 全部 Docker 调用均为本地模拟，不连接服务器或删除真实资源。
import importlib.util, json, sys, tempfile, unittest
from pathlib import Path
from unittest.mock import patch

SOURCE = Path(__file__).resolve().parents[1] / 'internal/app/remote/docker_cleanup.py'
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location('docker_cleanup', SOURCE)
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class DockerCleanupTests(unittest.TestCase):
    def setUp(self):
        self.calls = []
        self.containers = [{'Id': 'a' * 64, 'Name': '/online', 'Image': 'sha256:' + '1' * 64, 'State': {'Status': 'running', 'Running': True}, 'Mounts': [{'Type': 'volume', 'Name': 'used-data'}], 'NetworkSettings': {'Networks': {'used-net': {}}}}, {'Id': 'b' * 64, 'Name': '/idle', 'Image': 'sha256:' + '2' * 64, 'State': {'Status': 'exited'}, 'Mounts': []}]
        self.images = [{'Id': 'sha256:' + c * 64, 'RepoTags': tags, 'Config': {'Labels': None}, 'Size': 1024} for c, tags in [('1', ['online:latest']), ('2', ['idle:old']), ('3', []), ('4', ['registry.example:5000/test:old']), ('5', ['autoship-backup/app:old'])]]
        self.networks = [{'Id': 'c' * 64, 'Name': 'idle-net', 'Scope': 'local', 'Containers': {}}, {'Id': 'd' * 64, 'Name': 'bridge', 'Scope': 'local', 'Containers': {}}, {'Id': 'e' * 64, 'Name': 'used-net', 'Scope': 'local', 'Containers': {}}]
        self.volumes = [{'Name': 'used-data'}, {'Name': 'old-data'}]
        self.caches = [{'ID': 'cache123', 'Reclaimable': True, 'Size': '20', 'LastUsedAt': '2026-11-01T00:00:00Z'}]
        self.fail_remove = False
        self.cache_supported = True
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.patcher = patch.object(module, 'run', self.docker_run)
        self.patcher.start()
        self.addCleanup(self.patcher.stop)

    def docker_run(self, args):
        self.calls.append(args)
        resources = {'container': self.containers, 'image': self.images, 'network': self.networks, 'volume': self.volumes}
        if args[:2] == ['buildx', 'du']:
            if not self.cache_supported: raise RuntimeError('模拟 Buildx 不可用')
            return '\n'.join(json.dumps(row) for row in self.caches)
        if args[:2] == ['buildx', 'prune']:
            identifier = next(arg.split('=', 1)[1] for arg in args if arg.startswith('id='))
            self.caches[:] = [row for row in self.caches if row['ID'] != identifier]
            return ''
        kind, action = args[:2]
        rows = resources[kind]
        if action == 'ls': return '\n'.join(row.get('Id', row.get('Name')) for row in rows)
        if action == 'inspect': return json.dumps([row for row in rows if row.get('Id', row.get('Name')) in args[2:]])
        if action == 'rm':
            self.assertNotIn('--force', args)
            self.assertNotIn('-v', args)
            if self.fail_remove: raise RuntimeError('模拟资源被占用')
            rows[:] = [row for row in rows if row.get('Id', row.get('Name')) != args[-1]]
            return ''
        raise AssertionError(args)

    def select(self, kind):
        row = next(row for row in module.inventory([])['items'] if row['kind'] == kind and not row['protected'])
        return {key: row[key] for key in ('kind', 'id', 'fingerprint')}

    def test_preview_excludes_all_container_references_and_protects_backups(self):
        rows = module.inventory([])['items']
        ids = {row['id'] for row in rows}
        self.assertNotIn('sha256:' + '1' * 64, ids)
        self.assertNotIn('sha256:' + '2' * 64, ids)
        self.assertNotIn('used-data', ids)
        self.assertNotIn('e' * 64, ids)
        self.assertTrue(next(row for row in rows if row['id'] == 'sha256:' + '5' * 64)['protected'])
        self.assertFalse(any('rm' in args or 'prune' in args for args in self.calls))

    def test_each_selected_resource_is_deleted_without_global_prune(self):
        for kind in ('dangling', 'image', 'container', 'network', 'volume', 'cache'):
            with self.subTest(kind=kind):
                item = self.select(kind)
                self.assertEqual(module.cleanup({'items': [item], 'entries': []}), 'succeeded')
        self.assertEqual(len([args for args in self.calls if 'rm' in args or 'prune' in args]), 6)
        self.assertIn('old-data', next(args for args in self.calls if args[:2] == ['volume', 'rm']))
        self.assertTrue(any('id=cache123' in args and 'until=24h' in args for args in self.calls))

    def test_restart_or_tag_change_after_preview_blocks_entire_batch(self):
        for change in ('restart', 'tag'):
            with self.subTest(change=change):
                container = self.select('container')
                image = self.select('image')
                if change == 'restart': self.containers[1]['State'] = {'Status': 'running', 'Running': True}
                else: self.images[3]['RepoTags'] = ['different:tag']
                with self.assertRaises(RuntimeError): module.cleanup({'items': [image, container], 'entries': []})
                self.assertFalse(any('rm' in args for args in self.calls))
                self.containers[1]['State'] = {'Status': 'exited'}

    def test_backup_snapshots_protect_untagged_image_volumes_networks_and_container(self):
        directory = Path(self.temp.name).resolve() / ('f' * 32)
        directory.mkdir()
        snapshot = {'Image': 'sha256:' + '3' * 64, 'Id': 'b' * 64, 'Mounts': [{'Name': 'old-data'}], 'NetworkSettings': {'Networks': {'idle-net': {}}}}
        (directory / 'container-inspect.json').write_text(json.dumps(snapshot))
        rows = module.inventory([{'path': str(directory), 'taskId': directory.name}])['items']
        for identifier in ('sha256:' + '3' * 64, 'old-data', 'c' * 64, 'b' * 64):
            self.assertTrue(next(row for row in rows if row['id'] == identifier)['protected'])

    def test_unreadable_backup_or_protected_resource_never_deletes(self):
        directory = Path(self.temp.name).resolve() / ('f' * 32)
        directory.mkdir()
        (directory / 'manifest.json').write_text('{invalid')
        with self.assertRaises(ValueError): module.inventory([{'path': str(directory), 'taskId': directory.name}])
        row = next(row for row in module.inventory([])['items'] if row['protected'])
        with self.assertRaises(RuntimeError): module.cleanup({'items': [row], 'entries': []})
        self.assertFalse(any('rm' in args for args in self.calls))

    def test_busy_resource_is_reported_as_failure_and_kept(self):
        item = self.select('dangling')
        self.fail_remove = True
        self.assertEqual(module.cleanup({'items': [item], 'entries': []}), 'failed')
        self.assertIn(item['id'], {row['Id'] for row in self.images})

    def test_buildx_unavailable_keeps_other_cleanup_available(self):
        self.cache_supported = False
        result = module.inventory([])
        self.assertTrue(result['warnings'])
        self.assertTrue(any(row['kind'] == 'dangling' for row in result['items']))


if __name__ == '__main__':
    unittest.main(verbosity=2)
