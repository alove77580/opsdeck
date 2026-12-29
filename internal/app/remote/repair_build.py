# 作者：Lethe；创建日期：2026-12-03。
# 仅恢复选中容器的固定运行环境配方，不执行原始脚本，不替换或重启容器。
import json, os, re, shutil, subprocess, sys, uuid
from pathlib import Path


def emit(message):
    print(json.dumps({'message': message}, ensure_ascii=False), flush=True)


def run(args, streaming=False):
    result = subprocess.run(args, capture_output=True, text=True, timeout=45)
    if result.returncode:
        raise RuntimeError('Docker 读取或配方核对失败，请检查 SSH 账号权限及本地镜像')
    return result.stdout


def inspect(kind, identifier):
    return json.loads(run(['docker', kind, 'inspect', identifier]))[0]


def history(identifier):
    return [json.loads(row) for row in run(['docker', 'image', 'history', '--no-trunc', '--format', '{{json .}}', identifier]).splitlines() if row.strip()]


def signature(rows):
    return [(row.get('CreatedBy', ''), row.get('Size', '')) for row in rows]


def recover_history(live, image_jar):
    original = inspect('image', live['Image'])
    rows = history(live['Image'])
    anchors = [i for i, row in enumerate(rows) if re.search(r'\bLABEL\b.*\bmaintainer=(["\']?)auto\.sh\1(?=\s|$)', row.get('CreatedBy', ''))]
    if len(anchors) != 1:
        raise RuntimeError('镜像历史无法唯一确定原始应用起点，需要找回原始 Dockerfile 或 auto.sh')
    anchor = anchors[0]
    base_history = signature(rows[anchor + 1:])
    candidates = []
    ids = list(dict.fromkeys(run(['docker', 'image', 'ls', '-q', '--no-trunc']).split()))
    if len(ids) > 300:
        raise RuntimeError('本地镜像数量超过自动核对范围，请提供原始配方')
    for identifier in ids:
        base = inspect('image', identifier)
        labels = (base.get('Config') or {}).get('Labels') or {}
        layers = (base.get('RootFS') or {}).get('Layers') or []
        if not layers or base['Id'] == live['Image'] or labels.get('io.autoship.build_strategy') or labels.get('maintainer') == 'auto.sh' or any(_business_image(tag) for tag in base.get('RepoTags') or []):
            continue
        if (original.get('RootFS') or {}).get('Layers', [])[:len(layers)] != layers:
            continue
        if base_history and signature(history(base['Id'])) == base_history:
            candidates.append(base['Id'])
    if len(set(candidates)) != 1:
        raise RuntimeError('无法在本地找到唯一且历史与镜像层一致的原始运行环境，需要补回原始基础镜像')
    lines = ['FROM ' + candidates[0]]
    copies = 0
    for row in reversed(rows[:anchor + 1]):
        created = row.get('CreatedBy', '').strip()
        created = re.sub(r'\s+# buildkit$', '', created)
        if '#(nop)' in created:
            instruction = created.split('#(nop)', 1)[1].strip()
        elif created.startswith('RUN /bin/sh -c '):
            instruction = 'RUN ' + json.dumps(['/bin/sh', '-c', created[len('RUN /bin/sh -c '):]])
        elif created.startswith('/bin/sh -c '):
            instruction = 'RUN ' + json.dumps(['/bin/sh', '-c', created[len('/bin/sh -c '):]])
        else:
            raise RuntimeError('镜像历史包含无法无损还原的构建步骤，需要原始配方')
        command, _, value = instruction.partition(' ')
        if command in ('COPY', 'ADD'):
            # 只恢复明确的单个 JAR 复制；不猜测额外资源、归属或多阶段依赖。
            match = re.fullmatch(r'(?:file:[0-9a-f]+ in |(?:app\.jar|[\w.-]+\.jar) )(/[^\r\n]+\.jar)\s*', value)
            if not match or match[1] != image_jar or copies:
                raise RuntimeError('镜像包含额外复制、归属参数或多版 JAR 层，无法自动恢复原始配方')
            copies += 1
            instruction = 'COPY ' + json.dumps(['app.jar', image_jar])
        elif command in ('CMD', 'ENTRYPOINT', 'SHELL'):
            # 旧构建器的历史数组不一定是合法 JSON，使用镜像自身的配置还原。
            key = {'CMD': 'Cmd', 'ENTRYPOINT': 'Entrypoint', 'SHELL': 'Shell'}[command]
            value = (original.get('Config') or {}).get(key)
            if not isinstance(value, list) or not all(isinstance(item, str) for item in value):
                raise RuntimeError('镜像启动配置无法完整还原')
            instruction = command + ' ' + json.dumps(value)
        elif command == 'VOLUME':
            volumes = (original.get('Config') or {}).get('Volumes')
            if not isinstance(volumes, dict) or not volumes:
                raise RuntimeError('镜像数据卷配置无法完整还原')
            instruction = 'VOLUME ' + json.dumps(sorted(volumes))
        elif command not in ('RUN', 'LABEL', 'WORKDIR', 'ENV', 'EXPOSE', 'USER', 'STOPSIGNAL'):
            raise RuntimeError('镜像历史包含需要人工核对的指令：' + command)
        lines.append(instruction)
    if copies != 1:
        raise RuntimeError('未找到唯一的业务 JAR 复制步骤')
    return _dockerfile_plan('\n'.join(lines) + '\n', image_jar)


def find_plan(p, live, jar, image_jar):
    labels = (live.get('Config') or {}).get('Labels') or {}
    paths = [labels.get('io.autoship.build_source', ''), labels.get('io.autoship.dockerfile_path', '')] + list(p.get('scriptPaths') or [])
    roots = list(dict.fromkeys([str(Path(jar).parent), labels.get('com.docker.compose.project.working_dir', '')] + list(p.get('jarDirs') or [])))
    checked = 0
    for root in filter(None, roots):
        if not os.path.isabs(root) or os.path.realpath(root) != os.path.abspath(root) or root == '/':
            continue
        for current, directories, files in os.walk(root, followlinks=False):
            checked += 1
            if checked > 2000:
                raise RuntimeError('构建资料搜索超过 2000 个目录，请缩小服务器 JAR 目录范围')
            depth = len(Path(current).relative_to(root).parts)
            directories[:] = [name for name in directories if depth < 3 and not name.startswith('.') and name not in ('node_modules', 'logs', 'backups') and not os.path.islink(os.path.join(current, name))]
            paths.extend(os.path.join(current, name) for name in files if name in ('Dockerfile', 'auto.sh'))
    plans = {}
    for source in dict.fromkeys(filter(None, paths)):
        try:
            plan = resolve_image_build(live, jar, image_jar, source=source)
            # 自动绑定其他项目之前必须核对源 JAR 名称，不能凭目录相邻判断归属。
            if plan['sourceKind'] == 'dockerfile' and posixpath.basename(plan['jarSource']) not in ('app.jar', os.path.basename(jar)):
                continue
            base = inspect('image', plan['base'])
            original = inspect('image', live['Image'])
            layers = (base.get('RootFS') or {}).get('Layers') or []
            if not layers or (original.get('RootFS') or {}).get('Layers', [])[:len(layers)] != layers:
                continue
            plans[json.dumps(plan['instructions'], sort_keys=True)] = plan
        except (RuntimeError, OSError, ValueError):
            continue
    if len(plans) > 1:
        raise RuntimeError('发现多个不同且可用的构建配方，无法自动选择，请核对原始来源')
    if plans:
        plan = next(iter(plans.values()))
        emit('已找到并核对原始配方：' + plan['source'])
        return plan
    emit('未找到可用的原始文件，开始核对当前镜像历史与本地原始运行环境')
    return recover_history(live, image_jar)


def repair(p):
    name, identifier = p['container'], p['expectedContainerId']
    if not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_.-]{0,127}', name) or not re.fullmatch(r'[0-9a-f]{64}', identifier) or '-autoship-' in name:
        raise RuntimeError('容器名称或编号无效，恢复保留的旧容器不能修复')
    live = inspect('container', name)
    if live['Id'] != identifier or live['Name'] != '/' + name:
        raise RuntimeError('选中容器已被替换，请重新发现后操作')
    image_jar = runtime_jar(live, run)
    validate_runtime(live, image_jar)
    labels = (live.get('Config') or {}).get('Labels') or {}
    jar = labels.get('io.autoship.jar_path', '')
    if not jar:
        matches = [os.path.join(directory, name + '.jar') for directory in p.get('jarDirs') or []]
        matches = list(dict.fromkeys(path for path in matches if os.path.isfile(path)))
        if len(matches) != 1:
            raise RuntimeError('未找到唯一的服务 JAR，请先核对服务器 JAR 目录或显式绑定路径')
        jar = matches[0]
    if not os.path.isabs(jar) or not os.path.isfile(jar) or os.path.realpath(jar) != os.path.abspath(jar):
        raise RuntimeError('JAR 不存在或包含软链接，请先修正路径')
    emit('修复范围已核对：容器身份及 JAR 路径有效，开始查找构建配方')
    plan = find_plan(p, live, jar, image_jar)
    # 运行环境必须已在本地，修复不拉取或构建任何镜像。
    inspect('image', plan['base'])
    plan = prepare_image_build(plan, live, run)
    current = inspect('container', name)
    if current['Id'] != identifier or current['Image'] != live['Image']:
        raise RuntimeError('修复期间容器发生变化，未保存配方')
    root = Path(jar).parent / '.opsdeck-recipes'
    directory = root / name
    if root.resolve() != root.absolute() or directory.resolve() != directory.absolute():
        raise RuntimeError('配方保存目录包含软链接，已停止修复')
    backup_root = Path(p['backupDir'])
    if not backup_root.is_absolute() or not backup_root.is_dir() or backup_root.resolve() != backup_root.absolute():
        raise RuntimeError('备份目录不存在或包含软链接，请先检查备份配置')
    backup = backup_root / ('build-repair-' + p['taskId'])
    backup.mkdir(mode=0o700)
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    for filename in ('Dockerfile', 'repair.json'):
        existing = directory / filename
        if existing.is_symlink() or (existing.exists() and not existing.is_file()):
            raise RuntimeError('已有修复资料不是普通文件，已停止修复')
        if existing.exists():
            shutil.copy2(existing, backup / filename)
    raw = plan['dockerfile'].encode('utf-8')
    manifest = {'image': live['Image'], 'container': identifier, 'sha256': hashlib.sha256(raw).hexdigest(), 'source': plan.get('source', 'image-history')}
    # 先写独立临时文件，再替换配方及校验清单；不修改容器标签或其他服务。
    for filename, content in [('Dockerfile', raw), ('repair.json', json.dumps(manifest, ensure_ascii=False).encode('utf-8'))]:
        temporary = directory / ('.repair-' + uuid.uuid4().hex)
        try:
            with os.fdopen(os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600), 'wb') as stream:
                stream.write(content)
                stream.flush()
                os.fsync(stream.fileno())
            os.replace(temporary, directory / filename)
        finally:
            if temporary.exists():
                temporary.unlink()
    (backup / 'result.json').write_text(json.dumps(manifest, ensure_ascii=False), encoding='utf-8')
    emit('构建资料已备份并保存，开始复核配方')
    restored = resolve_image_build(live, jar, image_jar)
    if restored['source'] != str(directory / 'Dockerfile'):
        raise RuntimeError('恢复配方复核失败，请查看备份后人工核对')
    emit('修复成功：' + restored['source'])
    emit('备份及恢复记录：' + str(backup))
    emit('选中容器保持原样运行，重新发现资源后即可核对发布入口')


try:
    repair(json.load(sys.stdin))
    # 与后端事件读取器统一使用 status，避免成功结果被误判为待核对。
    print(json.dumps({'status': 'succeeded'}), flush=True)
except Exception as error:
    emit('修复未完成：' + str(error))
    print(json.dumps({'status': 'failed'}), flush=True)
