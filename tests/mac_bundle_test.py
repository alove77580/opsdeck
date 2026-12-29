# 作者：Lethe；创建日期：2026-12-10。
"""使用真实 macOS 扩展属性，验证产物符合服务器归档路径与类型要求。"""
from pathlib import Path
import shutil
import subprocess
import tarfile
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
NODE = shutil.which('node') or next((ROOT / '.local/tools').glob('node-*/bin/node'))


class MacBundleTest(unittest.TestCase):
    def test_plugin_archive_has_only_plugin_market_and_no_mac_metadata(self):
        with tempfile.TemporaryDirectory() as temporary:
            staging = Path(temporary) / 'staging'
            payload = staging / 'plugin-market/plugins/example/versions/1.0.0/package.opsp'
            payload.parent.mkdir(parents=True)
            payload.write_bytes(b'plugin fixture')
            (staging / 'bundle.json').write_text('{"mode":"plugins"}')
            subprocess.run(['xattr', '-w', 'com.apple.metadata:opsdeck-test', 'test', str(payload)], check=True)
            archive = Path(temporary) / 'bundle.tar.gz'
            command = [str(NODE), '-e', "require('./scripts/mac-bundle.cjs').createMacBundle(process.argv[1], process.argv[2], 'plugin-market')", str(staging), str(archive)]
            subprocess.run(command, cwd=ROOT, check=True)
            with tarfile.open(archive) as bundle:
                names = []
                for member in bundle.getmembers():
                    name = member.name.removeprefix('./')
                    self.assertTrue(name in ['bundle.json', 'plugin-market'] or name.startswith('plugin-market/'))
                    self.assertTrue(member.isfile() or member.isdir())
                    self.assertFalse(any(part.startswith('._') for part in name.split('/')))
                    self.assertNotIn(name, names)
                    names.append(name)
                self.assertIn('plugin-market/plugins/example/versions/1.0.0/package.opsp', names)
            (payload.parent / 'link').symlink_to(payload)
            self.assertNotEqual(subprocess.run(command, cwd=ROOT, capture_output=True).returncode, 0)

    def test_metadata_free_archive_and_reject_links(self):
        with tempfile.TemporaryDirectory() as temporary:
            staging = Path(temporary) / 'staging'
            staging.mkdir()
            (staging / 'bundle.json').write_text('{}')
            updates = staging / 'desktop-updates/mac/universal'
            updates.mkdir(parents=True)
            payload = updates / 'release.json'
            payload.write_text('{}')
            subprocess.run(['xattr', '-w', 'com.apple.metadata:opsdeck-test', 'test', str(payload)], check=True)
            archive = Path(temporary) / 'bundle.tar.gz'
            command = [str(NODE), '-e', "require('./scripts/mac-bundle.cjs').createMacBundle(process.argv[1], process.argv[2])", str(staging), str(archive)]
            subprocess.run(command, cwd=ROOT, check=True)
            with tarfile.open(archive) as bundle:
                names = set()
                for member in bundle.getmembers():
                    name = member.name.removeprefix('./')
                    self.assertFalse(name.startswith('/') or '..' in name.split('/') or '\\' in name)
                    self.assertTrue(member.isfile() or member.isdir())
                    self.assertTrue(name in ['bundle.json', 'desktop-updates'] or name.startswith('desktop-updates/'))
                    self.assertFalse(any(part.startswith('._') for part in name.split('/')))
                    self.assertNotIn(name, names)
                    names.add(name)
                self.assertIn('desktop-updates/mac/universal/release.json', names)
            (updates / 'link').symlink_to(payload)
            self.assertNotEqual(subprocess.run(command, cwd=ROOT, capture_output=True).returncode, 0)
            (updates / 'link').unlink()
            (updates / '._release.json').write_text('metadata')
            self.assertNotEqual(subprocess.run(command, cwd=ROOT, capture_output=True).returncode, 0)


if __name__ == '__main__':
    unittest.main()
