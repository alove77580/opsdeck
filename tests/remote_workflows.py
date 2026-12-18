# 作者：Lethe；创建日期：2026-10-13。
# 沙箱只操作本地临时目录，Docker 命令与引擎接口均模拟，不连接任何实际服务器。
import contextlib, copy, hashlib, io, json, os, re, shutil, subprocess, sys, tempfile, types, unittest, zipfile
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]

class Sandbox:
    def __init__(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name).resolve()
        self.sites = self.root / 'sites'
        self.target = self.sites / 'MAIN' / 'index'
        self.target.mkdir(parents=True)
        (self.target / 'index.html').write_text('old-site')
        self.outside = self.sites / 'MAIN' / 'static'
        self.outside.mkdir()
        (self.outside / 'untouched.txt').write_text('keep')
        self.directory = self.root / 'backup' / ('a' * 32)
        self.directory.mkdir(parents=True)
        self.jar = self.root / 'application.jar'
        self.jar.write_bytes(b'old-jar')
        self.recipe = self.root / 'Dockerfile'
        self.recipe.write_text('FROM existing-runtime:test\nWORKDIR /app\nADD ./app.jar ./app.jar\nENTRYPOINT java -jar app.jar\n')
        self.compose = self.root / 'original-compose.json'
        self.config = {'services': {'application': {'image': 'existing:old', 'network_mode': 'host', 'environment': {'VALUE': 'keep'}, 'volumes': [{'type': 'bind', 'source': str(self.outside), 'target': '/logs'}], 'labels': {}}, 'other': {'image': 'other:unchanged'}}}
        self.compose.write_text(json.dumps(self.config))
        self.current = {'Id': 'container-original', 'Image': 'sha256:old', 'Config': {'Image': 'existing:old', 'Cmd': ['java', '-jar', '/app/app.jar'], 'Labels': {'com.docker.compose.project.config_files': str(self.compose)}}, 'State': {'Running': True}, 'RestartCount': 0}
        self.images = {'existing:old': 'sha256:old', 'sha256:old': 'sha256:old', 'existing-runtime:test': 'sha256:base', 'sha256:base': 'sha256:base'}
        self.image_details = {'sha256:base': {'Size': 100, 'RootFS': {'Layers': ['base-layer']}, 'Config': {}}, 'sha256:old': {'Size': 107, 'RootFS': {'Layers': ['base-layer', 'old-jar-layer']}, 'Config': {}}}
        self.build_contexts = []
        self.built_layer_override = None
        self.calls = []
        self.build_fail = False
        self.new_container_unhealthy = False
        self.instances = None
        self.create_fail = False
        self.start_fail = False
        self.engine_bodies = []
        self.old_container_unhealthy = False
        self.old_upload_state = 'missing'
        self.write_probe_fail = False
        self.new_image_write_probe_fail = False
        self.inspect_hook = None
        self.docker_available = True
        self.host_nginx_dump = None
        self.host_nginx_fail = False
        self.container_nginx_dumps = {}
        self.container_nginx_fail = False

    def close(self):
        self.temp.cleanup()

    def run_command(self, args, **kwargs):
        self.calls.append(list(args))
        output = ''
        if args[0] == 'cp':
            src, dst = Path(args[-2]), Path(args[-1])
            if src.is_dir():
                shutil.copytree(src, dst, symlinks=True)
            else:
                shutil.copy2(src, dst)
        elif args[0] == 'du':
            output = str(sum(f.stat().st_size for f in Path(args[-1]).rglob('*') if f.is_file())) + '\t' + args[-1]
        elif args[:2] == ['docker', 'version']:
            if not self.docker_available:
                return subprocess.CompletedProcess(args, 1, '', 'docker unavailable')
            output = '24.0.7\n'
        elif args[:3] == ['docker', 'compose', 'version']:
            if not self.docker_available:
                return subprocess.CompletedProcess(args, 1, '', 'compose unavailable')
            output = 'Docker Compose version v2.24.0\n'
        elif args[:2] == ['sudo', '-n'] or args[:2] == ['systemctl', '--version']:
            return subprocess.CompletedProcess(args, 1, '', '')
        elif len(args) == 2 and args[1] == '-T':
            if self.host_nginx_fail or self.host_nginx_dump is None:
                return subprocess.CompletedProcess(args, 1, '', 'nginx: [emerg] open() "/etc/nginx/nginx.conf" failed (13: Permission denied)')
            output = self.host_nginx_dump
        elif args[:2] == ['docker', 'exec']:
            if len(args) >= 5 and args[4] == '-T':
                cid = args[2]
                if self.container_nginx_fail or cid not in self.container_nginx_dumps:
                    return subprocess.CompletedProcess(args, 1, '', 'permission denied')
                output = self.container_nginx_dumps[cid]
            else:
                output = ('1000' if args[-1] in ('-u', '-g') else self.old_upload_state)
        elif args[:2] == ['docker', 'run']:
            if self.write_probe_fail or self.new_image_write_probe_fail and any(c[:2] == ['docker', 'build'] for c in self.calls):
                return subprocess.CompletedProcess(args, 1, '', '模拟写入权限不足')
        elif args[:2] == ['docker', 'inspect']:
            target = args[2]
            instance = self.current if self.instances is None else next(x for x in self.instances.values() if x['Id'] == target or x.get('Name', '').lstrip('/') == target)
            if self.inspect_hook:
                self.inspect_hook(instance)
            observed = copy.deepcopy(instance)
            if self.new_container_unhealthy and (observed['Image'] != 'sha256:old') or self.old_container_unhealthy and observed['Image'] == 'sha256:old':
                observed['State']['Health'] = {'Status': 'unhealthy'}
            output = json.dumps([observed])
        elif args[:3] == ['docker', 'context', 'inspect']:
            output = json.dumps('unix://' + str(self.root / 'docker.sock'))
        elif args[:2] == ['docker', 'ps']:
            selector = args[args.index('--filter') + 1] if '--filter' in args else 'name=.*'
            field, pattern = selector.split('=', 1)
            output = '\n'.join(x['Id'] for x in self.instances.values() if re.fullmatch(pattern, x['Id'] if field == 'id' else x['Name']))
        elif args[:3] == ['docker', 'image', 'ls']:
            output = ''
        elif args[:3] == ['docker', 'image', 'history']:
            details = self.image_details[self.images[args[-1]]]
            output = '\n'.join(json.dumps(row) for row in details.get('History', []))
        elif args[:2] == ['docker', 'pull']:
            return subprocess.CompletedProcess(args, 1, '', '模拟原始运行环境镜像无法准备')
        elif args[:2] in (['docker', 'stop'], ['docker', 'start'], ['docker', 'rename']):
            instance = self.instances[args[2]]
            if args[1] == 'rename':
                if any(x['Name'] == '/' + args[3] for x in self.instances.values()):
                    raise AssertionError('容器名称已占用')
                instance['Name'] = '/' + args[3]
            else:
                if args[1] == 'start' and self.start_fail and instance['Id'].startswith('native-new'):
                    return subprocess.CompletedProcess(args, 1, '', '模拟启动失败')
                instance['State']['Running'] = args[1] == 'start'
                if args[1] == 'start':
                    self.current = instance
        elif args[:3] == ['docker', 'image', 'inspect']:
            identifier = self.images.get(args[3])
            if identifier is None:
                return subprocess.CompletedProcess(args, 1, '', '模拟镜像不存在')
            details = copy.deepcopy(self.image_details[identifier])
            details.update({'Id': identifier, 'RepoTags': [tag for tag, value in self.images.items() if value == identifier and not tag.startswith('sha256:')]})
            output = json.dumps([details])
        elif args[:2] == ['docker', 'info']:
            output = str(self.root)
        elif args[:2] == ['docker', 'tag']:
            self.images[args[3]] = self.images.get(args[2], args[2])
        elif args[:2] == ['docker', 'build']:
            if self.build_fail:
                return subprocess.CompletedProcess(args, 1, '', '模拟构建失败')
            build = Path(args[-1])
            recipe = (build / 'Dockerfile').read_text()
            source = re.search(r'^FROM (.+)$', recipe, re.M).group(1)
            base = self.image_details[self.images[source]]
            layers = list(base['RootFS']['Layers'])
            jar = (build / 'app.jar').read_bytes()
            for instruction in recipe.splitlines():
                if instruction.startswith(('RUN ', 'WORKDIR ', 'COPY ', 'ADD ')):
                    layers.append(hashlib.sha256(instruction.encode() + (jar if instruction.startswith(('COPY ', 'ADD ')) else b'')).hexdigest())
            labels = dict(args[i + 1].split('=', 1) for i, arg in enumerate(args) if arg == '--label')
            identifier = 'sha256:' + hashlib.sha256(recipe.encode() + jar).hexdigest()
            self.image_details[identifier] = {'Size': base['Size'] + len(jar), 'RootFS': {'Layers': self.built_layer_override or layers}, 'Config': {'Labels': labels}}
            self.images[args[args.index('-t') + 1]] = identifier
            self.images[identifier] = identifier
            self.build_contexts.append({'recipe': recipe, 'files': sorted(str(path.relative_to(build)) for path in build.rglob('*')), 'layers': layers, 'size': base['Size'] + len(jar)})
        elif args[:2] == ['docker', 'compose']:
            filename = args[args.index('-f') + 1]
            if 'config' in args:
                output = Path(filename).read_text()
            elif 'up' in args:
                cfg = json.loads(Path(filename).read_text())
                service = args[-1]
                if '--no-deps' not in args or service != 'application':
                    raise AssertionError('不能启动整个项目或其他服务')
                choice = cfg['services'][service]
                self.current['Config']['Image'] = choice['image']
                self.current['Config']['Labels'].update(choice.get('labels') or {})
                self.current['Config']['Labels']['com.docker.compose.project.config_files'] = filename
                self.current['Image'] = self.images[choice['image']]
                self.current['Mounts'] = [{'Type': m['type'], 'Source': m['source'], 'Destination': m['target'], 'RW': not m.get('read_only', False)} for m in choice.get('volumes', [])]
                self.current['Id'] = 'container-' + choice['image']
                if cfg['services']['other'] != self.config['services']['other']:
                    raise AssertionError('其他服务配置被修改')
            else:
                raise AssertionError(args)
        else:
            raise AssertionError('未预期的命令：' + repr(args))
        return subprocess.CompletedProcess(args, 0, output, '')

    def params(self, kind, entries=None):
        artifact = self.directory / 'artifact'
        if kind == 'site':
            with zipfile.ZipFile(artifact, 'w') as z:
                for name, value in (entries or [('index.html', 'new-site'), ('assets/app.js', 'new-js')]):
                    z.writestr(name, value)
        else:
            artifact.write_bytes(b'new-jar')
        p = {'directory': str(self.directory), 'serverId': 'b' * 32, 'taskId': self.directory.name, 'kind': kind, 'sha256': hashlib.sha256(artifact.read_bytes()).hexdigest(), 'size': artifact.stat().st_size, 'expanded': 1024, 'archiveRoot': ''}
        if kind == 'site':
            p.update({'logicalPath': str(self.target), 'realPath': str(self.target), 'allowedRoot': str(self.sites)})
        else:
            p.update({'jarPath': str(self.jar), 'container': {'id': 'container-original', 'name': 'application', 'service': 'application', 'project': 'sample', 'composeFile': str(self.compose), 'dockerfile': str(self.recipe)}})
        return p

    def execute(self, script, params):
        code = (ROOT / 'internal' / 'app' / 'remote' / script).read_text(encoding='utf-8')
        code = (ROOT / 'internal' / 'app' / 'remote' / 'container_runtime.py').read_text(encoding='utf-8') + '\n' + (ROOT / 'internal' / 'app' / 'remote' / 'directory_mounts.py').read_text(encoding='utf-8') + '\n' + code
        code = (ROOT / 'internal' / 'app' / 'remote' / 'runtime_cleanup.py').read_text(encoding='utf-8') + '\n' + code
        code = (ROOT / 'internal' / 'app' / 'remote' / 'image_build.py').read_text(encoding='utf-8') + '\n' + code
        fake_fcntl = types.SimpleNamespace(LOCK_EX=1, LOCK_NB=2, flock=lambda *args: None)
        stdout = io.StringIO()
        namespace = {'__name__': '__main__'}
        try:
            with patch.dict(sys.modules, {'fcntl': fake_fcntl}), patch('sys.stdin', io.StringIO(json.dumps(params))), contextlib.redirect_stdout(stdout), patch('subprocess.run', self.run_command), patch('http.client.HTTPConnection', self.engine_connection()), patch('time.sleep', lambda _: None), patch.object(os, 'chown', lambda *args: None, create=True):
                exec(compile(code, script, 'exec'), namespace)
        finally:
            for name in ['lock_handle', 'lock']:
                handle = namespace.get(name)
                if handle and hasattr(handle, 'close'):
                    handle.close()
        self.last_output = stdout.getvalue()
        rows = [json.loads(line) for line in stdout.getvalue().splitlines() if line.startswith('{')]
        return next((row['status'] for row in reversed(rows) if 'status' in row), None)

    def native_params(self):
        p = self.params('jar')
        p['container'].update({'deployMode': 'runtime', 'imageJarPath': '/app/application.jar', 'composeFile': '/missing/compose.yaml', 'dockerfile': ''})
        self.recipe.write_text('FROM existing-runtime:test\nWORKDIR /app\nCOPY app.jar application.jar\nENTRYPOINT java -jar application.jar\n')
        self.current.update({'Name': '/application', 'HostConfig': {'NetworkMode': 'host', 'RestartPolicy': {'Name': 'unless-stopped'}, 'PortBindings': {}, 'Memory': 128}, 'Mounts': [], 'NetworkSettings': {'Networks': {}}})
        self.current['Config'].update({'Entrypoint': ['java'], 'Cmd': ['-jar', 'application.jar'], 'WorkingDir': '/app', 'Env': ['VALUE=keep'], 'User': '1000'})
        self.current['State']['Status'] = 'running'
        self.instances = {self.current['Id']: self.current}
        (self.root / 'docker.sock').touch()
        return p

    def next_release(self, previous, content=b'new-jar'):
        # 同一服务连续发布时保留实际运行配置和历史镜像，不重置回初始容器。
        identity = format(int(self.directory.name, 16) + 1, '032x')
        self.directory = self.directory.parent / identity
        self.directory.mkdir()
        (self.directory / 'artifact').write_bytes(content)
        params = copy.deepcopy(previous)
        params.update({'directory': str(self.directory), 'taskId': identity, 'size': len(content), 'sha256': hashlib.sha256(content).hexdigest()})
        params['container']['id'] = self.current['Id']
        return params

    def training_params(self):
        params = self.native_params()
        self.recipe.unlink()
        script = self.root / 'auto.sh'
        shutil.copyfile(ROOT / 'tests' / 'fixtures' / 'training-auto.sh', script)
        self.current['Name'] = '/ruoyi-school'
        self.current['Config'].update({'WorkingDir': '/ruoyi/school', 'Cmd': ['-jar', 'app.jar']})
        self.current['Config']['Labels'].update({'io.autoship.jar_path': str(self.jar), 'com.docker.compose.service': 'ruoyi-school'})
        params['container'].update({'name': 'ruoyi-school', 'imageJarPath': '/ruoyi/school/app.jar'})
        base_id = 'sha256:school-runtime'
        self.images.update({'ruoyi/ruoyi-school-runtime:rocky9-v1': base_id, base_id: base_id})
        history = [{'CreatedBy': 'RUN install fonts and ffmpeg # buildkit', 'Size': '500MB'}, {'CreatedBy': 'RUN install JDK', 'Size': '200MB'}]
        self.image_details[base_id] = {'Size': 700, 'RootFS': {'Layers': ['jdk-layer', 'fonts-ffmpeg-layer']}, 'Config': {'Labels': {'maintainer': 'auto.sh-school-runtime'}}, 'History': history}
        self.image_details['sha256:old'].update({'Size': 7000, 'RootFS': {'Layers': ['jdk-layer', 'fonts-ffmpeg-layer', 'old-jar-1', 'old-jar-2', 'old-jar-3']}, 'History': [{'CreatedBy': 'COPY app.jar /ruoyi/school/app.jar', 'Size': '880MB'}, {'CreatedBy': '/bin/sh -c #(nop) LABEL maintainer=auto.sh', 'Size': '0B'}] + history})
        return params

    def discover(self, directories, extra=None):
        parts = [
            (ROOT / 'internal' / 'app' / 'remote' / 'image_build.py').read_text(encoding='utf-8'),
            (ROOT / 'internal' / 'app' / 'remote' / 'container_runtime.py').read_text(encoding='utf-8'),
            (ROOT / 'internal' / 'app' / 'remote' / 'probe_env.py').read_text(encoding='utf-8'),
            (ROOT / 'internal' / 'app' / 'remote' / 'probe_nginx.py').read_text(encoding='utf-8'),
            (ROOT / 'internal' / 'app' / 'remote' / 'discover.py').read_text(encoding='utf-8'),
        ]
        code = '\n'.join(parts)
        payload = {'jarDirs': directories}
        if extra:
            payload.update(extra)
        output = io.StringIO()
        with patch('sys.stdin', io.StringIO(json.dumps(payload))), contextlib.redirect_stdout(output), patch('subprocess.run', self.run_command):
            exec(compile(code, 'discover.py', 'exec'), {})
        return json.loads(output.getvalue().split('AUTOSHIP_DISCOVERY_BEGIN\n')[1].split('\nAUTOSHIP_DISCOVERY_END')[0])

    def engine_connection(self):
        sandbox = self
        class Connection:
            def __init__(self, *args, **kwargs):
                pass
            def request(self, method, path, body, headers):
                sandbox.engine_bodies.append((path, json.loads(body)))
                self.path, self.body = path, json.loads(body)
            def getresponse(self):
                if sandbox.create_fail:
                    return types.SimpleNamespace(status=500, read=lambda: b'')
                if not self.path.startswith('/containers/create?name='):
                    raise AssertionError(self.path)
                name = self.path.split('=', 1)[1]
                identifier = 'native-new-' + str(len(sandbox.instances))
                config = copy.deepcopy(self.body)
                host = config.pop('HostConfig')
                config.pop('NetworkingConfig', None)
                instance = {'Id': identifier, 'Name': '/' + name, 'Image': sandbox.images[config['Image']], 'Config': config, 'HostConfig': host, 'Mounts': [{'Type': m['Type'], 'Source': m['Source'], 'Destination': m['Target'], 'RW': not m.get('ReadOnly', False)} for m in host.get('Mounts') or []], 'NetworkSettings': {'Networks': {}}, 'State': {'Running': False}, 'RestartCount': 0}
                sandbox.instances[identifier] = instance
                return types.SimpleNamespace(status=201, read=lambda: json.dumps({'Id': identifier}).encode())
            def close(self):
                pass
        return Connection


class RemoteWorkflowTests(unittest.TestCase):
    def setUp(self):
        self.s = Sandbox()

    def tearDown(self):
        self.s.close()

    def test_repeated_releases_do_not_inherit_previous_jar_layers(self):
        for mode in ('compose', 'runtime'):
            with self.subTest(mode=mode):
                self.s.close()
                self.s = Sandbox()
                params = self.s.native_params() if mode == 'runtime' else self.s.params('jar')
                for index in range(4):
                    if index:
                        params = self.s.next_release(params, b'version-' + str(index).encode())
                    self.assertEqual(self.s.execute('release.py', params), 'succeeded', self.s.last_output)
                    manifest = json.loads((self.s.directory / 'manifest.json').read_text())
                    self.assertEqual(manifest['imageBuild']['baseImageID'], 'sha256:base')
                    self.assertNotIn('old-jar-layer', self.s.build_contexts[-1]['layers'])
                    self.assertEqual(self.s.build_contexts[-1]['files'], ['Dockerfile', 'app.jar'])
                contexts = self.s.build_contexts
                self.assertEqual(len({len(item['layers']) for item in contexts}), 1)
                self.assertEqual(contexts[1]['size'], contexts[2]['size'])
                self.assertEqual(contexts[2]['size'], contexts[3]['size'])
                self.assertFalse(any(c[:3] == ['docker', 'image', 'rm'] for c in self.s.calls))

    def test_inflated_school_image_rebuild_keeps_fonts_without_old_jars(self):
        params = self.s.training_params()
        self.assertEqual(self.s.execute('release.py', params), 'succeeded', self.s.last_output)
        built = self.s.build_contexts[-1]
        self.assertEqual(built['layers'][:2], ['jdk-layer', 'fonts-ffmpeg-layer'])
        self.assertFalse(any(layer.startswith('old-jar-') for layer in built['layers']))
        self.assertEqual(built['size'], 700 + len(b'new-jar'))
        self.assertIn('"/ruoyi/school/app.jar"', built['recipe'])
        self.assertEqual(self.s.current['Config']['Env'], ['VALUE=keep'])
        params = self.s.next_release(params, b'nextjar')
        self.assertEqual(self.s.execute('release.py', params), 'succeeded', self.s.last_output)
        self.assertEqual(self.s.build_contexts[-1]['size'], built['size'])

    def test_script_defaults_cannot_drop_custom_runtime_layers(self):
        params = self.s.training_params()
        original = self.s.image_details['sha256:old']
        original['RootFS']['Layers'].insert(2, 'custom-native-library')
        original['History'].insert(2, {'CreatedBy': 'RUN install custom native library', 'Size': '20MB'})
        self.assertEqual(self.s.execute('release.py', params), 'failed', self.s.last_output)
        self.assertIn('无法证明', self.s.last_output)
        self.assertFalse(any(c[:2] in (['docker', 'build'], ['docker', 'stop']) for c in self.s.calls))
        self.assertEqual(self.s.jar.read_bytes(), b'old-jar')

    def test_missing_or_unrecognized_source_never_falls_back_to_live_image(self):
        params = self.s.native_params()
        self.s.recipe.unlink()
        marker = self.s.root / 'must-not-execute'
        (self.s.root / 'auto.sh').write_text('touch ' + str(marker) + '\n')
        self.assertEqual(self.s.execute('release.py', params), 'failed', self.s.last_output)
        self.assertFalse(marker.exists())
        self.assertIn('禁止叠加旧业务镜像', self.s.last_output)
        self.assertFalse(any(c[:2] in (['docker', 'build'], ['docker', 'stop']) for c in self.s.calls))
        container = self.s.discover([str(self.s.root)])['containers'][0]
        self.assertFalse(container['deployable'])

    def test_build_context_excludes_project_backups_logs_and_credentials(self):
        params = self.s.native_params()
        for name in ('old.jar', 'private-key', 'logs/server.log', 'backups/archive.tar'):
            path = self.s.root / name
            path.parent.mkdir(exist_ok=True)
            path.write_text('不得进入镜像')
        self.assertEqual(self.s.execute('release.py', params), 'succeeded', self.s.last_output)
        self.assertEqual(self.s.build_contexts[-1]['files'], ['Dockerfile', 'app.jar'])

    def test_managed_image_alias_cannot_be_used_as_clean_base(self):
        params = self.s.native_params()
        self.s.images['disguised-base:test'] = 'sha256:old'
        self.s.recipe.write_text('FROM disguised-base:test\nCOPY app.jar /app/application.jar\n')
        self.assertEqual(self.s.execute('release.py', params), 'failed', self.s.last_output)
        self.assertIn('基础镜像实际指向业务发布镜像', self.s.last_output)
        self.assertTrue(self.s.current['State']['Running'])
        self.assertFalse(any(c[:2] in (['docker', 'build'], ['docker', 'stop']) for c in self.s.calls))

    def test_source_changes_after_discovery_are_rejected(self):
        params = self.s.native_params()
        container = self.s.discover([str(self.s.root)])['containers'][0]
        params['container'].update({k: container[k] for k in ('buildSource', 'buildSourceKind', 'buildSourceSHA256')})
        self.s.recipe.write_text(self.s.recipe.read_text() + 'RUN echo changed\n')
        self.s.calls.clear()
        self.assertEqual(self.s.execute('release.py', params), 'failed', self.s.last_output)
        self.assertIn('原始构建配方已变化', self.s.last_output)
        self.assertFalse(any(c[:2] in (['docker', 'build'], ['docker', 'stop']) for c in self.s.calls))

    def test_invalid_recipe_or_layers_fail_before_replacing_jar(self):
        recipes = [
            'FROM autoship-backup/application:previous\nCOPY app.jar /app/application.jar\n',
            'FROM existing-runtime:test\nCOPY app.jar /app/application.jar\nCOPY cert.pem /cert.pem\n',
            'FROM existing-runtime:test\nCOPY app.jar /app/other.jar\n',
            'FROM existing-runtime:test AS builder\nCOPY app.jar /app/application.jar\n',
        ]
        for recipe in recipes:
            with self.subTest(recipe=recipe):
                self.s.close()
                self.s = Sandbox()
                params = self.s.native_params()
                self.s.recipe.write_text(recipe)
                self.assertEqual(self.s.execute('release.py', params), 'failed', self.s.last_output)
                self.assertEqual(self.s.jar.read_bytes(), b'old-jar')
                self.assertFalse(any(c[:2] in (['docker', 'build'], ['docker', 'stop']) for c in self.s.calls))

    def test_built_image_with_unexpected_layers_is_rejected_before_stop(self):
        params = self.s.native_params()
        self.s.built_layer_override = ['unexpected-base', 'unexpected-jar']
        self.assertEqual(self.s.execute('release.py', params), 'failed', self.s.last_output)
        self.assertIn('新镜像层与原始配方不一致', self.s.last_output)
        self.assertEqual(self.s.jar.read_bytes(), b'old-jar')
        self.assertTrue(self.s.current['State']['Running'])
        self.assertFalse(any(c[:2] == ['docker', 'stop'] for c in self.s.calls))

    def test_new_image_must_pass_mount_probe_before_stopping_old_container(self):
        params = self.s.native_params()
        uploads = self.s.root / 'uploads'
        uploads.mkdir()
        params.update(directoryMounts=[{'source': str(uploads), 'target': '/opt/upFiles', 'readOnly': False, 'initialize': False}], uploadDir='/opt/upFiles')
        self.s.new_image_write_probe_fail = True
        self.assertEqual(self.s.execute('release.py', params), 'failed', self.s.last_output)
        self.assertTrue(self.s.build_contexts)
        self.assertEqual(self.s.jar.read_bytes(), b'old-jar')
        self.assertFalse(any(c[:2] == ['docker', 'stop'] for c in self.s.calls))

    def test_missing_runtime_never_falls_back_to_previous_business_image(self):
        params = self.s.training_params()
        del self.s.images['ruoyi/ruoyi-school-runtime:rocky9-v1']
        self.assertEqual(self.s.execute('release.py', params), 'failed', self.s.last_output)
        self.assertIn('本地 school 运行环境镜像缺失', self.s.last_output)
        self.assertFalse(any(c[:2] == ['docker', 'pull'] for c in self.s.calls))
        self.assertFalse(any(c[:2] in (['docker', 'build'], ['docker', 'stop']) for c in self.s.calls))
        self.assertEqual(self.s.jar.read_bytes(), b'old-jar')

    def test_external_container_replacement_during_build_blocks_switch(self):
        params = self.s.native_params()

        def replace_after_build(instance):
            if self.s.build_contexts:
                instance['Id'] = 'externally-replaced'

        self.s.inspect_hook = replace_after_build
        self.assertEqual(self.s.execute('release.py', params), 'failed', self.s.last_output)
        self.assertIn('构建期间容器已被替换', self.s.last_output)
        self.assertEqual(self.s.jar.read_bytes(), b'old-jar')
        self.assertFalse(any(c[:2] == ['docker', 'stop'] for c in self.s.calls))

    def test_publish_after_manual_rollback_still_uses_fixed_base(self):
        for mode in ('compose', 'runtime'):
            with self.subTest(mode=mode):
                self.s.close()
                self.s = Sandbox()
                params = self.s.native_params() if mode == 'runtime' else self.s.params('jar')
                self.assertEqual(self.s.execute('release.py', params), 'succeeded', self.s.last_output)
                original_dir = self.s.directory
                restore_dir = original_dir.parent / ('c' * 32)
                restore_dir.mkdir()
                self.assertEqual(self.s.execute('rollback.py', {'originalDirectory': str(original_dir), 'directory': str(restore_dir), 'serverId': 'b' * 32, 'taskId': 'c' * 32, 'originalTask': 'a' * 32}), 'succeeded', self.s.last_output)
                params = self.s.next_release(params, b'retry-jar')
                self.assertEqual(self.s.execute('release.py', params), 'succeeded', self.s.last_output)
                self.assertNotIn('old-jar-layer', self.s.build_contexts[-1]['layers'])

    def test_frontend_backup_publish_and_restore(self):
        self.assertEqual(self.s.execute('release.py', self.s.params('site')), 'succeeded')
        self.assertEqual((self.s.target / 'index.html').read_text(), 'new-site')
        self.assertEqual((self.s.directory / 'site' / 'index.html').read_text(), 'old-site')
        self.assertEqual((self.s.outside / 'untouched.txt').read_text(), 'keep')
        restore_dir = self.s.root / 'backup' / ('c' * 32)
        restore_dir.mkdir()
        self.assertEqual(self.s.execute('rollback.py', {'originalDirectory': str(self.s.directory), 'directory': str(restore_dir), 'serverId': 'b' * 32, 'taskId': 'c' * 32, 'originalTask': 'a' * 32}), 'succeeded')
        self.assertEqual((self.s.target / 'index.html').read_text(), 'old-site')
        self.assertEqual((restore_dir / 'before-rollback-site' / 'index.html').read_text(), 'new-site')

    def test_legacy_backup_probe_is_ignored_during_restore(self):
        # 旧备份中的已废弃字段只作为兼容性样本，恢复不能再访问其中的地址。
        for mode in ('site', 'compose', 'runtime'):
            with self.subTest(mode=mode):
                self.s.close()
                self.s = Sandbox()
                params = self.s.native_params() if mode == 'runtime' else self.s.params('site' if mode == 'site' else 'jar')
                self.assertEqual(self.s.execute('release.py', params), 'succeeded', self.s.last_output)
                manifest_path = self.s.directory / 'manifest.json'
                manifest = json.loads(manifest_path.read_text())
                manifest['healthUrl'] = 'http://removed-probe.invalid/health'
                manifest_path.write_text(json.dumps(manifest))
                restore_dir = self.s.root / 'backup' / ('c' * 32)
                restore_dir.mkdir()
                restore = {'originalDirectory': str(self.s.directory), 'directory': str(restore_dir), 'serverId': 'b' * 32, 'taskId': 'c' * 32, 'originalTask': 'a' * 32}
                with patch('urllib.request.urlopen', side_effect=AssertionError('不能再发起已移除的 HTTP 探测')) as request:
                    self.assertEqual(self.s.execute('rollback.py', restore), 'succeeded', self.s.last_output)
                    request.assert_not_called()
                self.assertEqual((self.s.target / 'index.html').read_text() if mode == 'site' else self.s.jar.read_bytes(), 'old-site' if mode == 'site' else b'old-jar')

    def test_frontend_record_failure_restores_files_but_stays_interrupted(self):
        # 内容切换后的版本记录持续写入失败：恢复原目录，但保留中断状态供核对。
        replace = os.replace
        def fail_active_record(source, destination):
            if str(destination).endswith('.autoship-active.json'):
                raise OSError('模拟版本记录写入失败')
            return replace(source, destination)
        with patch('os.replace', side_effect=fail_active_record):
            self.assertEqual(self.s.execute('release.py', self.s.params('site')), 'interrupted')
        self.assertEqual((self.s.target / 'index.html').read_text(), 'old-site')

    def test_frontend_rejects_traversal_before_switch(self):
        p = self.s.params('site', [('index.html', 'new-site'), ('../escape', 'unsafe')])
        self.assertEqual(self.s.execute('release.py', p), 'failed')
        self.assertEqual((self.s.target / 'index.html').read_text(), 'old-site')
        self.assertFalse((self.s.root / 'escape').exists())

    def test_frontend_rejects_site_root(self):
        p = self.s.params('site')
        p['realPath'] = str(self.s.target.parent)
        p['logicalPath'] = p['realPath']
        self.assertEqual(self.s.execute('release.py', p), 'failed')
        self.assertEqual((self.s.outside / 'untouched.txt').read_text(), 'keep')

    def test_jar_publish_preserves_config_and_other_services(self):
        before = self.s.compose.read_bytes()
        self.assertEqual(self.s.execute('release.py', self.s.params('jar')), 'succeeded')
        self.assertEqual(self.s.jar.read_bytes(), b'new-jar')
        self.assertEqual((self.s.directory / 'old.jar').read_bytes(), b'old-jar')
        config = json.loads((self.s.directory / 'release-compose.json').read_text())
        self.assertEqual(config['services']['application']['environment'], {'VALUE': 'keep'})
        self.assertEqual(config['services']['application']['network_mode'], 'host')
        self.assertEqual(config['services']['application']['volumes'], self.s.config['services']['application']['volumes'])
        self.assertEqual(self.s.compose.read_bytes(), before)
        up_calls = [c for c in self.s.calls if c[:2] == ['docker', 'compose'] and 'up' in c]
        self.assertEqual(len(up_calls), 1)
        self.assertEqual(up_calls[0][-1], 'application')

    def test_release_keeps_original_image_repository(self):
        # 两种发布模式均保留仓库名、私服端口，连续发布不能覆盖原标签。
        for mode in ('compose', 'runtime'):
            for reference, repository in (
                ('ruoyi/ruoyi-system:latest', 'ruoyi/ruoyi-system'),
                ('registry.example:5000/team/ruoyi-system:old', 'registry.example:5000/team/ruoyi-system'),
                ('ruoyi/ruoyi-system@sha256:' + '1' * 64, 'ruoyi/ruoyi-system'),
                ('ruoyi/ruoyi-system', 'ruoyi/ruoyi-system'),
            ):
                with self.subTest(mode=mode, reference=reference):
                    self.s.close()
                    self.s = Sandbox()
                    params = self.s.native_params() if mode == 'runtime' else self.s.params('jar')
                    self.s.current['Config']['Image'] = reference
                    self.s.images[reference] = 'sha256:old'
                    self.assertEqual(self.s.execute('release.py', params), 'succeeded', self.s.last_output)
                    self.assertEqual(self.s.current['Config']['Image'], repository + ':' + params['taskId'])
                    self.assertEqual(self.s.images[reference], 'sha256:old')
                    self.assertEqual(self.s.current['Config']['Labels']['io.autoship.image_repository'], repository)
                    self.s.directory = self.s.directory.parent / ('d' * 32)
                    self.s.directory.mkdir()
                    params = self.s.native_params() if mode == 'runtime' else self.s.params('jar')
                    params['container']['id'] = self.s.current['Id']
                    self.assertEqual(self.s.execute('release.py', params), 'succeeded', self.s.last_output)
                    self.assertEqual(self.s.current['Config']['Image'], repository + ':' + params['taskId'])

    def test_release_recovers_repository_from_legacy_history(self):
        for mode in ('compose', 'runtime'):
            with self.subTest(mode=mode):
                self.s.close()
                self.s = Sandbox()
                params = self.s.native_params() if mode == 'runtime' else self.s.params('jar')
                self.assertEqual(self.s.execute('release.py', params), 'succeeded', self.s.last_output)
                # 模拟旧版发布的镜像前缀和缺少仓库标签的容器。
                self.s.current['Config']['Image'] = 'autoship-release/application:' + params['taskId']
                self.s.current['Config']['Labels'].pop('io.autoship.image_repository')
                self.s.directory = self.s.directory.parent / ('d' * 32)
                self.s.directory.mkdir()
                params = self.s.native_params() if mode == 'runtime' else self.s.params('jar')
                params['container']['id'] = self.s.current['Id']
                self.assertEqual(self.s.execute('release.py', params), 'succeeded', self.s.last_output)
                self.assertEqual(self.s.current['Config']['Image'], 'existing:' + params['taskId'])

    def test_build_failure_does_not_replace_jar(self):
        self.s.build_fail = True
        self.assertEqual(self.s.execute('release.py', self.s.params('jar')), 'failed')
        self.assertEqual(self.s.jar.read_bytes(), b'old-jar')
        self.assertFalse(any('up' in c for c in self.s.calls))

    def test_legacy_image_without_matching_history_fails_before_switch(self):
        for foreign in (False, True):
            with self.subTest(foreign=foreign):
                self.s.close()
                self.s = Sandbox()
                params = self.s.params('jar')
                self.s.current['Config']['Image'] = 'autoship-release/application:previous'
                if foreign:
                    archive = self.s.directory.parent / ('d' * 32)
                    archive.mkdir()
                    record = dict(params, taskId=archive.name, serverId='e' * 32)
                    (archive / 'manifest.json').write_text(json.dumps(record))
                    (archive / 'container-inspect.json').write_text(json.dumps({'Config': {'Image': 'other/service:old'}}))
                    active = self.s.jar.parent / '.application.autoship-active.json'
                    active.write_text(json.dumps({'taskId': archive.name, 'directory': str(archive)}))
                self.assertEqual(self.s.execute('release.py', params), 'failed', self.s.last_output)
                self.assertEqual(self.s.jar.read_bytes(), b'old-jar')
                self.assertFalse(self.s.build_contexts)
                self.assertFalse(any('up' in c for c in self.s.calls))

    def test_manual_jar_restore_preserves_future_deployability(self):
        self.assertEqual(self.s.execute('release.py', self.s.params('jar')), 'succeeded')
        restore_dir = self.s.root / 'backup' / ('c' * 32)
        restore_dir.mkdir()
        self.assertEqual(self.s.execute('rollback.py', {'originalDirectory': str(self.s.directory), 'directory': str(restore_dir), 'serverId': 'b' * 32, 'taskId': 'c' * 32, 'originalTask': 'a' * 32}), 'succeeded')
        self.assertEqual(self.s.jar.read_bytes(), b'old-jar')
        self.assertEqual(self.s.current['Image'], 'sha256:old')
        restored = json.loads((self.s.directory / 'rollback-compose.json').read_text())
        self.assertTrue(Path(restored['services']['application']['labels']['io.autoship.dockerfile_path']).is_file())
        self.s.directory = self.s.directory.parent / ('d' * 32)
        self.s.directory.mkdir()
        params = self.s.params('jar')
        params['container']['id'] = self.s.current['Id']
        self.assertEqual(self.s.execute('release.py', params), 'succeeded', self.s.last_output)
        self.assertEqual(self.s.current['Config']['Image'], 'existing:' + params['taskId'])

    def test_jar_health_failure_recovers_old_image(self):
        self.s.new_container_unhealthy = True
        p = self.s.params('jar')

        self.assertEqual(self.s.execute('release.py', p), 'rolled_back')
        self.assertEqual(self.s.jar.read_bytes(), b'old-jar')
        self.assertEqual(self.s.current['Image'], 'sha256:old')

    def test_automatic_restore_rejects_delayed_container_failures(self):
        # 两种发布模式均需识别恢复后才发生的退出、重启、健康失败和镜像不符。
        for mode in ('compose', 'runtime'):
            for failure in ('exit', 'restart', 'unhealthy', 'image'):
                with self.subTest(mode=mode, failure=failure):
                    self.s.close()
                    self.s = Sandbox()
                    params = self.s.native_params() if mode == 'runtime' else self.s.params('jar')

                    self.s.new_container_unhealthy = True
                    observations = [0]

                    def inspect(instance):
                        if instance['Image'] != 'sha256:old' or not bool(self.s.build_contexts):
                            return
                        recovering = any(c[:2] == ['docker', 'start'] and c[2] == 'container-original' or c[:2] == ['docker', 'compose'] and 'up' in c and any('rollback-compose.json' in arg for arg in c) for c in self.s.calls)
                        if not recovering:
                            return
                        observations[0] += 1
                        if observations[0] == 20 or failure == 'image':
                            if failure == 'exit':
                                instance['State']['Running'] = False
                            elif failure == 'restart':
                                instance['RestartCount'] += 1
                            elif failure == 'unhealthy':
                                instance['State']['Health'] = {'Status': 'unhealthy'}
                            elif failure == 'image':
                                instance['Image'] = 'sha256:wrong'

                    self.s.inspect_hook = inspect
                    self.assertEqual(self.s.execute('release.py', params), 'interrupted', self.s.last_output)
                    manifest = json.loads((self.s.directory / 'manifest.json').read_text())
                    self.assertEqual(manifest['phase'], 'interrupted')
                    self.assertNotIn('已恢复旧版本；', self.s.last_output)
                    self.assertEqual(self.s.jar.read_bytes(), b'old-jar')

    def test_automatic_restore_observes_old_container_for_full_window(self):
        for mode in ('compose', 'runtime'):
            with self.subTest(mode=mode):
                self.s.close()
                self.s = Sandbox()
                params = self.s.native_params() if mode == 'runtime' else self.s.params('jar')

                self.s.new_container_unhealthy = True
                observations = [0]

                def inspect(instance):
                    if instance['Image'] == 'sha256:old' and bool(self.s.build_contexts):
                        observations[0] += 1

                self.s.inspect_hook = inspect
                self.assertEqual(self.s.execute('release.py', params), 'rolled_back', self.s.last_output)
                self.assertGreaterEqual(observations[0], 31)
                self.assertEqual(self.s.current['Image'], 'sha256:old')

    def test_old_release_cannot_override_newer_version(self):
        self.assertEqual(self.s.execute('release.py', self.s.params('site')), 'succeeded')
        marker = self.s.target / '.autoship-release-id'
        marker.write_text('d' * 32)
        active = self.s.target.parent / '.index.autoship-active.json'
        active.write_text(json.dumps({'taskId': 'd' * 32}))
        restore_dir = self.s.root / 'backup' / ('c' * 32)
        restore_dir.mkdir()
        self.assertEqual(self.s.execute('rollback.py', {'originalDirectory': str(self.s.directory), 'directory': str(restore_dir), 'serverId': 'b' * 32, 'taskId': 'c' * 32, 'originalTask': 'a' * 32}), 'failed')
        self.assertEqual((self.s.target / 'index.html').read_text(), 'new-site')

    def test_jar_rollback_checks_live_image_even_with_stale_active_record(self):
        # 其他入口更新容器后，即使本地版本标记未更新，也不能恢复旧任务覆盖后续版本。
        for mode in ('compose', 'runtime'):
            for changed in ('reference', 'content'):
                with self.subTest(mode=mode, changed=changed):
                    self.s.close()
                    self.s = Sandbox()
                    params = self.s.native_params() if mode == 'runtime' else self.s.params('jar')
                    self.assertEqual(self.s.execute('release.py', params), 'succeeded', self.s.last_output)
                    if changed == 'reference':
                        self.s.current['Config']['Image'] = 'later-batch:latest'
                    self.s.current['Image'] = 'sha256:later-batch'
                    self.s.calls.clear()
                    restore_dir = self.s.directory.parent / ('c' * 32)
                    restore_dir.mkdir()
                    status = self.s.execute('rollback.py', {'originalDirectory': str(self.s.directory), 'directory': str(restore_dir), 'serverId': 'b' * 32, 'taskId': 'c' * 32, 'originalTask': 'a' * 32})
                    self.assertEqual(status, 'failed', self.s.last_output)
                    self.assertIn('拒绝覆盖后续发布', self.s.last_output)
                    self.assertEqual(self.s.current['Image'], 'sha256:later-batch')
                    self.assertEqual(self.s.jar.read_bytes(), b'new-jar')
                    self.assertFalse(any(c[0] == 'cp' or c[:2] == ['docker', 'stop'] or 'up' in c for c in self.s.calls))

    def test_jar_rollback_supports_legacy_manifest_with_image_identity_check(self):
        self.assertEqual(self.s.execute('release.py', self.s.params('jar')), 'succeeded')
        filename = self.s.directory / 'manifest.json'
        manifest = json.loads(filename.read_text())
        manifest.pop('imageBuild')
        filename.write_text(json.dumps(manifest))
        restore_dir = self.s.directory.parent / ('c' * 32)
        restore_dir.mkdir()
        self.assertEqual(self.s.execute('rollback.py', {'originalDirectory': str(self.s.directory), 'directory': str(restore_dir), 'serverId': 'b' * 32, 'taskId': 'c' * 32, 'originalTask': 'a' * 32}), 'succeeded', self.s.last_output)
        self.assertEqual(self.s.current['Image'], 'sha256:old')

    def test_new_release_rejects_delayed_failures_and_external_replacement(self):
        for mode in ('compose', 'runtime'):
            for failure in ('exit', 'restart', 'unhealthy', 'identity', 'image', 'started'):
                with self.subTest(mode=mode, failure=failure):
                    self.s.close()
                    self.s = Sandbox()
                    params = self.s.native_params() if mode == 'runtime' else self.s.params('jar')
                    observations = [0]

                    def inspect(instance):
                        if not (instance['Image'] != 'sha256:old'):
                            return
                        observations[0] += 1
                        instance['State']['Health'] = {'Status': 'healthy'}
                        if failure == 'started':
                            instance['State']['StartedAt'] = 'initial' if observations[0] < 20 else 'changed'
                        if observations[0] != 20:
                            return
                        if failure == 'exit': instance['State']['Running'] = False
                        elif failure == 'restart': instance['RestartCount'] = 1
                        elif failure == 'unhealthy': instance['State']['Health']['Status'] = 'unhealthy'
                        elif failure == 'identity':
                            # 原生容器模拟器以编号为索引，返回被替换的编号但不改动索引，保证恢复可核对原对象。
                            if mode == 'runtime': instance['Name'] = '/application'
                            instance['Id'] = 'externally-replaced'
                        elif failure == 'image': instance['Image'] = 'sha256:other'

                    self.s.inspect_hook = inspect
                    status = self.s.execute('release.py', params)
                    self.assertNotEqual(status, 'succeeded', self.s.last_output)
                    self.assertGreaterEqual(observations[0], 20)
                    self.assertEqual(self.s.jar.read_bytes(), b'old-jar')

    def test_new_release_requires_full_stability_window(self):
        for mode in ('compose', 'runtime'):
            for health in ('', 'healthy'):
                with self.subTest(mode=mode, health=health):
                    self.s.close()
                    self.s = Sandbox()
                    params = self.s.native_params() if mode == 'runtime' else self.s.params('jar')
                    observations = [0]

                    def inspect(instance):
                        if (instance['Image'] != 'sha256:old'):
                            observations[0] += 1
                            if health: instance['State']['Health'] = {'Status': health}

                    self.s.inspect_hook = inspect
                    self.assertEqual(self.s.execute('release.py', params), 'succeeded', self.s.last_output)
                    self.assertGreaterEqual(observations[0], 31)
                    if not health: self.assertIn('业务未验证', self.s.last_output)

    def test_manual_compose_recovery_failure_stays_interrupted(self):
        for failure in ('exit', 'delayed-unhealthy', 'image'):
            with self.subTest(failure=failure):
                self.s.close()
                self.s = Sandbox()
                self.assertEqual(self.s.execute('release.py', self.s.params('jar')), 'succeeded')
                self.s.old_container_unhealthy = True
                observations = [0]

                def inspect(instance):
                    recovering = any(c[:2] == ['docker', 'compose'] and 'up' in c and any('before-rollback-compose.json' in arg for arg in c) for c in self.s.calls)
                    if not recovering: return
                    observations[0] += 1
                    if failure == 'exit': instance['State']['Running'] = False
                    elif failure == 'image': instance['Image'] = 'sha256:wrong'
                    elif observations[0] == 20: instance['State']['Health'] = {'Status': 'unhealthy'}

                self.s.inspect_hook = inspect
                restore_dir = self.s.directory.parent / ('c' * 32)
                restore_dir.mkdir()
                status = self.s.execute('rollback.py', {'originalDirectory': str(self.s.directory), 'directory': str(restore_dir), 'serverId': 'b' * 32, 'taskId': 'c' * 32, 'originalTask': 'a' * 32})
                self.assertEqual(status, 'interrupted', self.s.last_output)
                self.assertIn('恢复未确认完成', self.s.last_output)

    def test_manual_compose_recovery_must_stay_on_previous_image(self):
        self.assertEqual(self.s.execute('release.py', self.s.params('jar')), 'succeeded')
        new_image = self.s.current['Image']
        self.s.old_container_unhealthy = True
        restore_dir = self.s.directory.parent / ('c' * 32)
        restore_dir.mkdir()
        self.assertEqual(self.s.execute('rollback.py', {'originalDirectory': str(self.s.directory), 'directory': str(restore_dir), 'serverId': 'b' * 32, 'taskId': 'c' * 32, 'originalTask': 'a' * 32}), 'rolled_back', self.s.last_output)
        self.assertEqual(self.s.current['Image'], new_image)
        self.assertEqual(self.s.jar.read_bytes(), b'new-jar')

    def test_checksum_failure_does_not_touch_target(self):
        p = self.s.params('site')
        p['sha256'] = '0' * 64
        self.assertEqual(self.s.execute('release.py', p), 'failed')
        self.assertEqual((self.s.target / 'index.html').read_text(), 'old-site')

    def test_native_publish_and_manual_restore_without_compose(self):
        params = self.s.native_params()
        self.assertEqual(self.s.execute('release.py', params), 'succeeded')
        self.assertEqual(self.s.jar.read_bytes(), b'new-jar')
        self.assertEqual(self.s.current['Config']['Env'], ['VALUE=keep'])
        self.assertEqual(self.s.current['Config']['Cmd'], ['-jar', 'application.jar'])
        self.assertEqual(self.s.current['Config']['User'], '1000')
        self.assertEqual(self.s.current['HostConfig']['RestartPolicy']['Name'], 'unless-stopped')
        self.assertEqual(self.s.current['HostConfig']['Memory'], 128)
        self.assertFalse(self.s.instances['container-original']['State']['Running'])
        self.assertFalse(any(call[:2] == ['docker', 'compose'] for call in self.s.calls))
        restore_dir = self.s.root / 'backup' / ('c' * 32)
        restore_dir.mkdir()
        restore = {'originalDirectory': str(self.s.directory), 'directory': str(restore_dir), 'serverId': 'b' * 32, 'taskId': 'c' * 32, 'originalTask': 'a' * 32}
        self.assertEqual(self.s.execute('rollback.py', restore), 'succeeded')
        self.assertEqual(self.s.jar.read_bytes(), b'old-jar')
        self.assertEqual(self.s.current['Id'], 'container-original')

    def test_native_create_and_start_failures_restore_old_container(self):
        for failure in ('create_fail', 'start_fail'):
            with self.subTest(failure=failure):
                self.s.close()
                self.s = Sandbox()
                params = self.s.native_params()
                setattr(self.s, failure, True)
                self.assertEqual(self.s.execute('release.py', params), 'rolled_back')
                self.assertEqual(self.s.current['Id'], 'container-original')
                self.assertTrue(self.s.current['State']['Running'])
                self.assertEqual(self.s.jar.read_bytes(), b'old-jar')

    def test_native_container_failure_restores_original(self):
        params = self.s.native_params()

        self.s.new_container_unhealthy = True
        self.assertEqual(self.s.execute('release.py', params), 'rolled_back')
        self.assertEqual(self.s.current['Id'], 'container-original')
        self.assertEqual(self.s.jar.read_bytes(), b'old-jar')

    def test_discovery_finds_native_jar_without_original_compose(self):
        self.s.native_params()
        container = self.s.discover([str(self.s.root)])['containers'][0]
        self.assertTrue(container['deployable'], container['reason'])
        self.assertEqual(container['deployMode'], 'runtime')
        self.assertEqual(container['jarPath'], str(self.s.jar))

    def test_discovery_maps_versioned_dockerfile_jar(self):
        self.s.native_params()
        versioned = self.s.root / 'blox-system-start-3.8.3.jar'
        versioned.write_bytes(b'old-jar')
        self.s.jar.unlink()
        self.s.recipe.write_text('FROM original\nWORKDIR /app\nCOPY blox-system-start-3.8.3.jar app.jar\n')
        self.s.current['Name'] = '/road-service'
        self.s.current['Config']['Cmd'] = ['-jar', 'app.jar']
        container = self.s.discover([str(self.s.root)])['containers'][0]
        self.assertTrue(container['deployable'], container['reason'])
        self.assertEqual(container['jarPath'], str(versioned))
        self.assertEqual(container['imageJarPath'], '/app/app.jar')

    def test_discovery_rejects_ambiguous_jar_and_accepts_explicit_binding(self):
        self.s.native_params()
        second = self.s.root / 'second-project'
        second.mkdir()
        (second / self.s.jar.name).write_bytes(b'other-project')
        dirs = [str(self.s.root), str(second)]
        container = self.s.discover(dirs)['containers'][0]
        self.assertFalse(container['deployable'])
        self.assertIn('同名', container['reason'])
        self.s.current['Config']['Labels']['io.autoship.jar_path'] = str(self.s.jar)
        self.assertTrue(self.s.discover(dirs)['containers'][0]['deployable'])

    def test_native_manual_restore_health_failure_recovers_current_version(self):
        params = self.s.native_params()

        self.assertEqual(self.s.execute('release.py', params), 'succeeded')
        new_id = self.s.current['Id']
        self.s.old_container_unhealthy = True
        restore_dir = self.s.root / 'backup' / ('c' * 32)
        restore_dir.mkdir()
        restore = {'originalDirectory': str(self.s.directory), 'directory': str(restore_dir), 'serverId': 'b' * 32, 'taskId': 'c' * 32, 'originalTask': 'a' * 32}
        self.assertEqual(self.s.execute('rollback.py', restore), 'rolled_back')
        self.assertEqual(self.s.current['Id'], new_id)
        self.assertEqual(self.s.jar.read_bytes(), b'new-jar')

    def test_persistent_mount_added_and_kept_during_native_rollback(self):
        params = self.s.native_params()
        uploads = self.s.root / 'uploads'
        uploads.mkdir()
        params.update(directoryMounts=[{'source': str(uploads), 'target': '/opt/upFiles', 'readOnly': False, 'initialize': False}], uploadDir='/opt/upFiles')
        self.assertEqual(self.s.execute('release.py', params), 'succeeded', self.s.last_output)
        (uploads / 'after-publish.txt').write_text('保留')
        restore_dir = self.s.root / 'backup' / ('c' * 32)
        restore_dir.mkdir()
        self.assertEqual(self.s.execute('rollback.py', {'originalDirectory': str(self.s.directory), 'directory': str(restore_dir), 'serverId': 'b' * 32, 'taskId': 'c' * 32, 'originalTask': 'a' * 32}), 'succeeded', self.s.last_output)
        self.assertEqual(self.s.current['Image'], 'sha256:old')
        self.assertTrue(any(m['Destination'] == '/opt/upFiles' and m['Source'] == str(uploads) and m['RW'] for m in self.s.current['Mounts']))
        self.assertEqual((uploads / 'after-publish.txt').read_text(), '保留')

    def test_persistent_mount_added_to_both_compose_configs(self):
        params = self.s.params('jar')
        uploads = self.s.root / 'uploads'
        uploads.mkdir()
        params.update(directoryMounts=[{'source': str(uploads), 'target': '/opt/upFiles', 'readOnly': False, 'initialize': False}], uploadDir='/opt/upFiles')
        self.assertEqual(self.s.execute('release.py', params), 'succeeded', self.s.last_output)
        for name in ('release-compose.json', 'rollback-compose.json'):
            config = json.loads((self.s.directory / name).read_text())
            mapping = next(m for m in config['services']['application']['volumes'] if m['target'] == '/opt/upFiles')
            self.assertEqual(mapping['source'], str(uploads))
            self.assertFalse(mapping['read_only'])
            self.assertEqual(config['services']['other'], self.s.config['services']['other'])
        restore_dir = self.s.root / 'backup' / ('c' * 32)
        restore_dir.mkdir()
        self.assertEqual(self.s.execute('rollback.py', {'originalDirectory': str(self.s.directory), 'directory': str(restore_dir), 'serverId': 'b' * 32, 'taskId': 'c' * 32, 'originalTask': 'a' * 32}), 'succeeded', self.s.last_output)
        self.assertTrue(any(m['Destination'] == '/opt/upFiles' for m in self.s.current['Mounts']))

    def test_missing_upload_mapping_fails_before_stop_or_build(self):
        params = self.s.native_params()
        params['uploadDir'] = '/opt/upFiles'
        self.assertEqual(self.s.execute('release.py', params), 'failed')
        self.assertIn('尚未持久化映射', self.s.last_output)
        self.assertFalse(any(c[:2] in (['docker', 'stop'], ['docker', 'build']) for c in self.s.calls))
        self.assertEqual(self.s.jar.read_bytes(), b'old-jar')

    def test_upload_old_files_are_not_hidden_by_new_mount(self):
        params = self.s.native_params()
        uploads = self.s.root / 'uploads'
        uploads.mkdir()
        self.s.old_upload_state = 'data'
        params.update(directoryMounts=[{'source': str(uploads), 'target': '/opt/upFiles', 'readOnly': False, 'initialize': True}], uploadDir='/opt/upFiles')
        self.assertEqual(self.s.execute('release.py', params), 'failed')
        self.assertIn('请先停服备份并迁移', self.s.last_output)
        self.assertFalse(any(c[:2] == ['docker', 'stop'] for c in self.s.calls))
        self.assertEqual(list(uploads.iterdir()), [])

    def test_upload_write_probe_failure_does_not_stop_application(self):
        params = self.s.native_params()
        uploads = self.s.root / 'uploads'
        uploads.mkdir()
        self.s.write_probe_fail = True
        params.update(directoryMounts=[{'source': str(uploads), 'target': '/opt/upFiles', 'readOnly': False, 'initialize': False}], uploadDir='/opt/upFiles')
        self.assertEqual(self.s.execute('release.py', params), 'failed')
        self.assertIn('无法写入', self.s.last_output)
        self.assertFalse(any(c[:2] == ['docker', 'stop'] for c in self.s.calls))

    def test_upload_directory_can_be_created_with_explicit_initialization(self):
        params = self.s.native_params()
        uploads = self.s.root / 'new-uploads'
        params.update(directoryMounts=[{'source': str(uploads), 'target': '/opt/upFiles', 'readOnly': False, 'initialize': True}], uploadDir='/opt/upFiles')
        self.assertEqual(self.s.execute('release.py', params), 'succeeded', self.s.last_output)
        self.assertTrue(uploads.is_dir())

    def test_directory_mount_conflicts_and_readonly_uploads_are_rejected(self):
        namespace = {}
        exec((ROOT / 'internal/app/remote/directory_mounts.py').read_text(encoding='utf-8'), namespace)
        existing = [{'type': 'bind', 'source': '/data/original', 'target': '/opt/upFiles', 'readOnly': False}]
        for item in [
            {'source': '/data/new', 'target': '/opt/upFiles', 'readOnly': False},
            {'source': '/data/original', 'target': '/opt', 'readOnly': False},
            {'source': '/data/original', 'target': '/opt/upFiles', 'readOnly': True},
        ]:
            with self.assertRaises(RuntimeError):
                namespace['merge_mounts'](existing, [item])
        before = copy.deepcopy(existing)
        self.assertEqual(namespace['merge_mounts'](existing, [dict(existing[0])]), existing)
        self.assertEqual(existing, before)
        for mapping in [dict(existing[0], readOnly=True), dict(existing[0], type='tmpfs')]:
            with self.assertRaises(RuntimeError):
                namespace['probe_writable']({}, mapping, '/opt/upFiles', lambda args: '')

    def test_directory_mount_cannot_hide_image_jar(self):
        namespace = {}
        exec((ROOT / 'internal/app/remote/directory_mounts.py').read_text(encoding='utf-8'), namespace)
        source = self.s.root / 'uploads'
        source.mkdir()
        with self.assertRaisesRegex(RuntimeError, '遮挡镜像中的 JAR'):
            namespace['check_mapping_paths']({'source': str(source), 'target': '/app'}, str(self.s.jar), '/app/application.jar', str(self.s.directory))

    def test_mount_create_failure_still_restores_retained_original(self):
        for failure in ('create_fail', 'start_fail'):
            with self.subTest(failure=failure):
                self.s.close()
                self.s = Sandbox()
                params = self.s.native_params()
                uploads = self.s.root / 'uploads'
                uploads.mkdir()
                params.update(directoryMounts=[{'source': str(uploads), 'target': '/opt/upFiles', 'readOnly': False, 'initialize': False}], uploadDir='/opt/upFiles')
                setattr(self.s, failure, True)
                self.assertEqual(self.s.execute('release.py', params), 'rolled_back', self.s.last_output)
                self.assertEqual(self.s.current['Id'], 'container-original')
                self.assertTrue(self.s.current['State']['Running'])
                self.assertTrue(uploads.is_dir())
                self.assertIn('新增映射未能生效', self.s.last_output)

    def test_compose_mount_cannot_cover_running_jar(self):
        params = self.s.params('jar')
        uploads = self.s.root / 'uploads'
        uploads.mkdir()
        params.update(directoryMounts=[{'source': str(uploads), 'target': '/app', 'readOnly': False, 'initialize': False}], uploadDir='')
        self.assertEqual(self.s.execute('release.py', params), 'failed')
        self.assertIn('遮挡镜像中的 JAR', self.s.last_output)
        self.assertFalse(any(c[:2] == ['docker', 'stop'] for c in self.s.calls))

    def test_runtime_snapshot_preserves_mounts_and_network_settings(self):
        self.s.native_params()
        namespace = {}
        exec((ROOT / 'internal' / 'app' / 'remote' / 'container_runtime.py').read_text(encoding='utf-8'), namespace)
        source = copy.deepcopy(self.s.current)
        source['HostConfig'].update({'NetworkMode': 'application-network', 'Binds': ['/data:/data:ro'], 'Dns': ['192.0.2.1'], 'CpuQuota': 100000, 'LogConfig': {'Type': 'json-file', 'Config': {'max-size': '10m'}}})
        source['Mounts'] = [{'Type': 'bind', 'Source': '/data', 'Destination': '/data', 'RW': False, 'Propagation': 'rprivate'}, {'Type': 'volume', 'Name': 'existing-anonymous-volume', 'Source': '/docker/volumes/existing-anonymous-volume/_data', 'Destination': '/cache', 'RW': True}]
        source['NetworkSettings'] = {'Networks': {'application-network': {'IPAMConfig': {'IPv4Address': '192.0.2.20'}, 'IPAddress': '192.0.2.20', 'EndpointID': 'generated', 'Aliases': ['application']}}}
        before = copy.deepcopy(source)
        result = namespace['runtime_payload'](source, 'new-image', '/source/application.jar', '/app/application.jar')
        self.assertEqual(source, before)
        self.assertEqual(result['HostConfig']['Dns'], ['192.0.2.1'])
        self.assertEqual(result['HostConfig']['CpuQuota'], 100000)
        self.assertEqual(result['HostConfig']['LogConfig'], source['HostConfig']['LogConfig'])
        self.assertEqual(result['HostConfig']['Mounts'][0]['ReadOnly'], True)
        self.assertEqual(result['HostConfig']['Mounts'][1]['Source'], 'existing-anonymous-volume')
        network = result['NetworkingConfig']['EndpointsConfig']['application-network']
        self.assertEqual(network['IPAMConfig']['IPv4Address'], '192.0.2.20')
        self.assertNotIn('EndpointID', network)
        source['Mounts'][0]['Destination'] = '/app'
        with self.assertRaises(RuntimeError):
            namespace['runtime_payload'](source, 'new-image', '/source/application.jar', '/app/application.jar')

    def test_runtime_jar_handles_shell_variables_and_process_wrapper(self):
        namespace = {}
        exec((ROOT / 'internal' / 'app' / 'remote' / 'container_runtime.py').read_text(encoding='utf-8'), namespace)
        container = {'Id': 'wrapper', 'State': {'Running': True}, 'Config': {'Entrypoint': ['sh', '-c', 'java $JAVA_OPTS -jar ${APP_JAR}'], 'Env': ['APP_JAR=/app/ruoyi-admin.jar']}}
        self.assertEqual(namespace['runtime_jar'](container), '/app/ruoyi-admin.jar')
        container['Config'] = {'Entrypoint': ['/start.sh']}
        self.assertEqual(namespace['runtime_jar'](container, lambda args: 'COMMAND\njava -jar /app/blox-system-start-3.8.3.jar\n'), '/app/blox-system-start-3.8.3.jar')
        with self.assertRaises(RuntimeError):
            namespace['runtime_jar'](container, lambda args: 'COMMAND\njava -jar ambiguous.jar\n')

    def test_1panel_legacy_regression(self):
        # 1Panel 容器场景：确认站点 ID、realPath、allowedRoot、trusted 与老环境完全一致。
        conf_dir = self.s.root / 'openresty' / 'conf.d'
        conf_dir.mkdir(parents=True)
        (conf_dir / 'PXHG.conf').write_text(
            'server {\n    listen 80;\n    server_name p.example.com;\n    root /www/sites/MAIN/index;\n}\n',
            encoding='utf-8',
        )
        openresty = {
            'Id': 'openresty-1panel',
            'Name': '/1Panel-openresty-abc',
            'Config': {'Image': '1panel/openresty:1.21', 'Labels': {}},
            'State': {'Status': 'running', 'Running': True},
            'Mounts': [
                {'Type': 'bind', 'Source': str(conf_dir), 'Destination': '/usr/local/openresty/nginx/conf/conf.d', 'RW': True},
                {'Type': 'bind', 'Source': str(self.s.sites), 'Destination': '/www/sites', 'RW': True},
            ],
        }
        self.s.instances = {openresty['Id']: openresty}
        self.s.container_nginx_dumps[openresty['Id']] = (
            '# configuration file /usr/local/openresty/nginx/conf/conf.d/PXHG.conf:\n'
            'server {\n'
            '    listen 80;\n'
            '    server_name p.example.com;\n'
            '    root /www/sites/MAIN/index;\n'
            '}\n'
        )
        result = self.s.discover([])
        self.assertEqual(len(result['sites']), 1)
        site = result['sites'][0]
        self.assertEqual(site['id'], 'PXHG')
        self.assertEqual(site['name'], 'PXHG')
        self.assertEqual(site['source'], '1panel')
        self.assertEqual(site['trustStatus'], 'trusted')
        self.assertTrue(site['valid'])
        self.assertEqual(site['realPath'], str(self.s.target.resolve()))
        self.assertEqual(site['allowedRoot'], str(self.s.sites.resolve()))

    def test_ubuntu_host_nginx_dump_multi_server_and_proxy_skip(self):
        # 纯 Ubuntu 宿主机 nginx -T：多 server 块同文件、include、纯反代忽略、白名单信任与发布复用。
        web_root = self.s.root / 'srv_web'
        blog = web_root / 'blog'
        admin = web_root / 'admin'
        blog.mkdir(parents=True)
        admin.mkdir(parents=True)
        (blog / 'index.html').write_text('old-blog', encoding='utf-8')
        (admin / 'index.html').write_text('old-admin', encoding='utf-8')

        dump = (
            '# configuration file /etc/nginx/nginx.conf:\n'
            'http {\n    include /etc/nginx/sites-enabled/*.conf;\n}\n'
            '# configuration file /etc/nginx/sites-enabled/multi.conf:\n'
            'server {\n'
            '    listen 80;\n'
            '    server_name blog.example.com;\n'
            f'    root "{blog.as_posix()}";\n'
            '}\n'
            'server {\n'
            '    listen 80;\n'
            '    server_name admin.example.com;\n'
            '    location / {\n'
            f'        root "{admin.as_posix()}";\n'
            '    }\n'
            '}\n'
            'server {\n'
            '    listen 80;\n'
            '    server_name api.example.com;\n'
            '    location / { proxy_pass http://127.0.0.1:8080; }\n'
            '}\n'
            'server {\n'
            '    listen 80;\n'
            '    server_name dyn.example.com;\n'
            '    root /var/www/$host;\n'
            '}\n'
        )
        self.s.docker_available = False
        self.s.host_nginx_dump = dump
        with patch('shutil.which', side_effect=lambda name: '/usr/sbin/nginx' if name == 'nginx' else None):
            untrusted = self.s.discover([])
            self.assertFalse(untrusted['environment']['dockerAvailable'])
            self.assertEqual(len(untrusted['sites']), 2)
            self.assertTrue(all(s['source'] == 'host-nginx' for s in untrusted['sites']))
            self.assertTrue(all(s['trustStatus'] == 'unverified' and not s['valid'] for s in untrusted['sites']))
            self.assertNotEqual(untrusted['sites'][0]['id'], untrusted['sites'][1]['id'])

            trusted = self.s.discover([], extra={'allowedSiteRoots': [str(web_root)]})
            self.assertEqual(len(trusted['sites']), 2)
            self.assertTrue(all(s['trustStatus'] == 'trusted' and s['valid'] for s in trusted['sites']))
            blog_site = next(s for s in trusted['sites'] if 'blog.example.com' in s['domains'])
            self.assertEqual(blog_site['allowedRoot'], str(web_root.resolve()))

        # 验证信任后的深度为 1 的宿主机站点可直接复用 release.py 完成发布。
        params = self.s.params('site')
        params.update({'logicalPath': blog_site['path'], 'realPath': blog_site['realPath'], 'allowedRoot': blog_site['allowedRoot']})
        self.assertEqual(self.s.execute('release.py', params), 'succeeded', self.s.last_output)
        self.assertEqual((blog / 'index.html').read_text(encoding='utf-8'), 'new-site')

    def test_host_nginx_non_root_fallback_scan(self):
        # 非 root 无权执行 nginx -T 时，降级扫描可读配置并在 warnings 中明确提示。
        conf_dir = self.s.root / 'etc_nginx_confd'
        conf_dir.mkdir()
        site_dir = self.s.root / 'www_apps' / 'portal'
        site_dir.mkdir(parents=True)
        (conf_dir / 'portal.conf').write_text(
            f'server {{\n    server_name portal.example.com;\n    root "{site_dir.as_posix()}";\n}}\n',
            encoding='utf-8',
        )
        ns = {}
        exec((ROOT / 'internal/app/remote/probe_nginx.py').read_text(encoding='utf-8'), ns)
        warnings = []
        with patch('subprocess.run', return_value=subprocess.CompletedProcess(['nginx', '-T'], 1, '', 'Permission denied')):
            sites = ns['probe_host_nginx_sites'](
                {'nginx': '/usr/sbin/nginx'},
                [str(self.s.root / 'www_apps')],
                set(),
                warnings,
                fallback_globs=[(str(conf_dir), '*.conf')],
            )
        self.assertEqual(len(sites), 1)
        self.assertEqual(sites[0]['trustStatus'], 'trusted')
        self.assertTrue(any('降级扫描' in w for w in warnings), warnings)

    def test_no_docker_environment_graceful_degradation(self):
        # 无 Docker 环境不阻断站点发现，且未配置 JAR 目录时不报 /ldmc 不存在警告。
        site_dir = self.s.root / 'static_apps' / 'docs'
        site_dir.mkdir(parents=True)
        self.s.docker_available = False
        result = self.s.discover([], extra={
            'allowedSiteRoots': [str(self.s.root / 'static_apps')],
            'manualSites': [{'id': 'docs-site', 'name': '文档站', 'domains': ['docs.example.com'], 'path': str(site_dir)}],
        })
        self.assertFalse(result['environment']['dockerAvailable'])
        self.assertEqual(result['containers'], [])
        self.assertEqual(len(result['sites']), 1)
        self.assertEqual(result['sites'][0]['source'], 'manual')
        self.assertEqual(result['sites'][0]['trustStatus'], 'trusted')
        self.assertTrue(result['sites'][0]['valid'])
        self.assertFalse(any('/ldmc' in w for w in result['warnings']), result['warnings'])
        self.assertTrue(any('Docker' in w for w in result['warnings']), result['warnings'])

    def test_site_security_forbidden_paths_and_symlink_escape(self):
        # 系统禁区、父目录越界、1Panel 深度不足及软链逃逸拦截。
        ns = {}
        exec((ROOT / 'internal/app/remote/probe_nginx.py').read_text(encoding='utf-8'), ns)
        for forbidden in ('/', '/etc', '/etc/nginx', '/usr/share/nginx/html', '/var/www', '/www/wwwroot', '/tmp/site', '/root/web'):
            self.assertTrue(ns['is_forbidden_site_path'](forbidden), forbidden)
        self.assertFalse(ns['is_forbidden_site_path']('/var/www/my-app'))
        self.assertFalse(ns['is_forbidden_site_path']('/www/wwwroot/example.com'))

        # 1Panel 站点指向 /sites/MAIN（深度 1 < 2）应被阻断。
        shallow = ns['evaluate_site_security'](str(self.s.sites / 'MAIN'), '1panel', [])
        self.assertEqual(shallow['trustStatus'], 'blocked')
        self.assertFalse(shallow['valid'])

        # 白名单目录本身（深度 0）不能发布，子目录（深度 1）可以。
        parent_root = self.s.root / 'allowed_parent'
        child = parent_root / 'app1'
        outside = self.s.root / 'outside_app'
        child.mkdir(parents=True)
        outside.mkdir(parents=True)
        self.assertEqual(ns['evaluate_site_security'](str(parent_root), 'host-nginx', [str(parent_root)])['trustStatus'], 'unverified')
        self.assertEqual(ns['evaluate_site_security'](str(child), 'host-nginx', [str(parent_root)])['trustStatus'], 'trusted')
        self.assertEqual(ns['evaluate_site_security'](str(outside), 'host-nginx', [str(parent_root)])['trustStatus'], 'unverified')

        # 模拟软链逃逸到 /etc/nginx。
        with patch.object(Path, 'resolve', return_value=Path('/etc/nginx')), patch('os.path.isdir', return_value=True), patch('os.path.isabs', return_value=True):
            escaped = ns['evaluate_site_security']('/var/www/evil-link', 'host-nginx', ['/var/www'])
            self.assertEqual(escaped['trustStatus'], 'blocked')
            self.assertFalse(escaped['valid'])


if __name__ == '__main__':
    unittest.main(verbosity=2)
