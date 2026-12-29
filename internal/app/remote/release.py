# 作者：Lethe；创建日期：2026-10-12。
import os, sys, json, subprocess, shutil, hashlib, zipfile, stat, time, fcntl, re, posixpath, copy
from pathlib import Path

p = json.load(sys.stdin)
directory = p['directory']
manifest_path = os.path.join(directory, 'manifest.json')
manifest = dict(p)
manifest['phase'] = 'prepared'
lock_handles = []
switched = False
migration_stopped = False
directory_migrations = []

def is_macos_metadata(name):
    # 与上传校验保持一致，忽略 Finder 生成的资源分叉和目录元数据。
    return any(part in ('__MACOSX', '.DS_Store') or part.startswith('._') for part in name.split('/'))

def extract_site_archive(artifact, unpacked):
    total = 0
    seen = set()
    with zipfile.ZipFile(artifact) as z:
        for item in z.infolist():
            name = item.filename
            if '\\' in name or name.startswith('/') or ':' in name or any(v == '..' for v in name.split('/')) or any(v in name for v in ('\x00', '\r', '\n')):
                raise RuntimeError('压缩包包含不安全路径')
            clean = posixpath.normpath(name)
            if clean in seen:
                raise RuntimeError('压缩包包含重复路径')
            seen.add(clean)
            mode = item.external_attr >> 16
            if stat.S_ISLNK(mode) or (stat.S_IFMT(mode) and not stat.S_ISREG(mode) and not stat.S_ISDIR(mode)):
                raise RuntimeError('压缩包包含软链接或特殊文件')
            # 安全校验完成后再过滤，元数据不会落入网站目录或解压暂存目录。
            if is_macos_metadata(clean):
                continue
            dest = os.path.join(unpacked, name)
            if item.is_dir():
                os.makedirs(dest, exist_ok=True)
                continue
            total += item.file_size
            if total > 8 * 1024 ** 3:
                raise RuntimeError('压缩包体积超过限制')
            os.makedirs(os.path.dirname(dest), exist_ok=True)
            with z.open(item) as src, open(dest, 'xb') as dst:
                shutil.copyfileobj(src, dst)

def emit(message):
    print(json.dumps({'message': message}, ensure_ascii=False), flush=True)

def save(phase):
    manifest['phase'] = phase
    if phase == 'backed_up':
        manifest['backupCompletedAt'] = time.time_ns()
    temp = manifest_path + '.tmp'
    with open(temp, 'w') as f:
        json.dump(manifest, f, ensure_ascii=False)
        f.flush()
        os.fsync(f.fileno())
    os.chmod(temp, 0o600)
    os.replace(temp, manifest_path)

def command(args, log=False):
    r = subprocess.run(args, capture_output=True, text=True, timeout=1800)
    if log:
        # 完整构建日志留在受保护的备份目录；界面只显示有限尾部。
        with open(os.path.join(directory, 'build.log'), 'a') as f:
            f.write(r.stdout + r.stderr)
        for line in (r.stdout + r.stderr).splitlines()[-60:]:
            emit(line[:1000])
    if r.returncode:
        raise RuntimeError('远端命令失败：' + args[0] + '；请查看任务记录或受保护的远端日志')
    return r.stdout

def lock(path):
    if os.path.islink(path):
        raise RuntimeError('发布锁不能是软链接')
    fd = os.open(path, os.O_CREAT | os.O_RDWR | getattr(os, 'O_NOFOLLOW', 0), 0o600)
    lock_handle = os.fdopen(fd, 'w')
    lock_handles.append(lock_handle)
    try:
        fcntl.flock(lock_handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        raise RuntimeError('该目录或 JAR 项目正在发布，请稍后重试')

def active_path():
    if p['kind'] == 'site':
        return os.path.join(os.path.dirname(p['realPath']), '.' + os.path.basename(p['realPath']) + '.autoship-active.json')
    return os.path.join(os.path.dirname(p['jarPath']), '.' + p['container']['name'] + '.autoship-active.json')

def set_active(value):
    path = active_path()
    temp = path + '.' + p['taskId'] + '.tmp'
    with open(temp, 'x') as f:
        json.dump(value, f)
        f.flush()
        os.fsync(f.fileno())
    os.chmod(temp, 0o600)
    os.replace(temp, path)

def site_switch(source):
    target = p['realPath']
    if os.path.realpath(p['logicalPath']) != target:
        raise RuntimeError('网站软链接目标已变化，拒绝替换')
    stage = os.path.join(os.path.dirname(target), '.' + os.path.basename(target) + '.autoship-stage-' + p['taskId'])
    previous = stage + '-previous'
    if os.path.lexists(stage) or os.path.lexists(previous):
        raise RuntimeError('发布暂存目录已存在，需先核对中断任务')
    command(['cp', '-a', '--', source, stage])
    manifest['stagePath'], manifest['previousPath'] = stage, previous
    save('switching')
    os.replace(target, previous)
    try:
        os.replace(stage, target)
    except BaseException:
        os.replace(previous, target)
        raise
    return previous

def compose_up(filename):
    c = p['container']
    return command(['docker', 'compose', '-p', c['project'], '-f', filename, 'up', '-d', '--no-deps', '--no-build', '--pull', 'never', '--force-recreate', c['service']], True)

def release_image_repository():
    def repository(snapshot):
        config = snapshot.get('Config') or {}
        reference = (config.get('Labels') or {}).get('io.autoship.image_repository') or config.get('Image', '')
        # 先移除摘要，再移除最后一段的标签，保留私有仓库端口。
        reference = reference.split('@', 1)[0]
        if ':' in reference.rsplit('/', 1)[-1]:
            reference = reference.rsplit(':', 1)[0]
        if not reference or reference == 'sha256' or re.fullmatch(r'[a-f0-9]{64}', reference) or _business_image(reference):
            return ''
        return reference if re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._/:-]*', reference) else ''

    result = repository(live)
    if result:
        return result
    # 兼容旧版已改名的服务，仅沿同一服务的备份链追溯原始镜像仓库。
    previous = manifest.get('previousActive') or {}
    visited = set()
    while previous.get('taskId') and previous['taskId'] not in visited:
        task = previous['taskId']
        visited.add(task)
        if not re.fullmatch(r'[a-f0-9]{32}', task):
            break
        archive = Path(directory).parent / task
        if os.path.realpath(previous.get('directory', '')) != os.path.realpath(archive):
            break
        record = archived_json(archive, 'manifest.json')
        if not isinstance(record, dict) or record.get('serverId') != p['serverId'] or record.get('taskId') != task or record.get('kind') != 'jar' or record.get('container', {}).get('name') != p['container']['name'] or record.get('jarPath') != p['jarPath']:
            break
        snapshot = archived_json(archive, 'container-inspect.json')
        result = repository(snapshot) if isinstance(snapshot, dict) else ''
        if result:
            return result
        previous = record.get('previousActive') or {}
    raise RuntimeError('无法从当前镜像或发布备份确认原始镜像仓库名称，请先恢复原始镜像名称后重新发现')


def build_application_image(build, tag):
    os.mkdir(build, 0o700)
    Path(os.path.join(build, 'Dockerfile')).write_text(build_plan['dockerfile'])
    command(['cp', '--', artifact, os.path.join(build, 'app.jar')])
    os.chmod(os.path.join(build, 'app.jar'), 0o644)
    labels = image_build_labels(build_plan)
    args = ['docker', 'build']
    for key, value in labels.items():
        args.extend(['--label', key + '=' + value])
    command(args + ['-t', tag, build], True)
    verified = verify_image_build(build_plan, tag, command)
    manifest['imageBuild'].update(verified)
    if manifest.get('directoryMounts') or p.get('uploadDir'):
        # 原始配方重建后须用新镜像再做一次隔离写入检查，不能只验证旧镜像的系统依赖和用户。
        probe = copy.deepcopy(live)
        probe['Image'] = verified['imageID']
        prepare_directory_mounts(probe, manifest.get('directoryMounts'), p.get('uploadDir', ''), p['jarPath'], image_jar, directory, command, inspect_original=False)
    emit('独立版本镜像已核对固定基础层，共 ' + str(verified['layerCount']) + ' 层，' + str(round(verified['size'] / 1024 / 1024, 2)) + ' MiB；不继承上一版业务 JAR')


def verify_live_target():
    current = json.loads(command(['docker', 'inspect', p['container']['name']]))[0]
    if current['Id'] != live['Id'] or current['Image'] != live['Image'] or not current['State'].get('Running'):
        raise RuntimeError('构建期间容器已被替换或停止，未切换应用，请重新发现')


def prepare_container_switch():
    global migration_stopped
    verify_live_target()
    if not directory_migrations:
        return
    # 镜像和写入检查全部通过后才停服，迁移失败时仍能直接启动原容器。
    manifest['directoryMigrations'] = directory_migrations
    save('migrating_directories')
    emit('新镜像已构建，停止当前服务并自动备份迁移持久目录，不操作其他服务')
    migration_stopped = True
    command(['docker', 'stop', live['Id']])
    stopped = json.loads(command(['docker', 'inspect', live['Id']]))[0]
    if stopped['Id'] != live['Id'] or stopped['Image'] != live['Image'] or stopped.get('Name') != live.get('Name') or stopped['State'].get('Running'):
        raise RuntimeError('迁移前原容器状态已变化，拒绝读取文件')
    migrate_directory_mounts(stopped, directory_migrations, directory, command, emit)
    current = json.loads(command(['docker', 'inspect', live['Id']]))[0]
    if current['Image'] != stopped['Image'] or current.get('Name') != stopped.get('Name') or current['State'].get('Running') or current['State'].get('StartedAt') != stopped['State'].get('StartedAt'):
        raise RuntimeError('迁移期间原容器被外部操作，备份和文件均保留，未切换应用')
    manifest['directoryMigrationVerified'] = True
    save('directories_migrated')


def recover():
    if p['kind'] == 'site':
        target, previous = p['realPath'], manifest.get('previousPath', '')
        if previous and os.path.isdir(previous):
            failed = previous + '-failed'
            if os.path.exists(target):
                os.replace(target, failed)
            os.replace(previous, target)
            if os.path.isdir(failed):
                shutil.rmtree(failed)
        else:
            raise RuntimeError('缺少可恢复的旧目录，需要人工核对')
    else:
        backup = os.path.join(directory, 'old.jar')
        command(['cp', '-a', '--', backup, p['jarPath']])
        if p['container'].get('deployMode') == 'runtime':
            original = json.loads(Path(os.path.join(directory, 'container-inspect.json')).read_text())
            restore_runtime(original, p['container']['name'], p['container']['name'] + '-autoship-failed-' + p['taskId'], command, manifest.get('directoryMounts'), p['jarPath'], fallback_original=True, image_jar=p['container']['imageJarPath'])
        else:
            compose_up(os.path.join(directory, 'rollback-compose.json'))
        original = json.loads(Path(os.path.join(directory, 'container-inspect.json')).read_text())
        emit('旧版本已切换，正在核对备份镜像并持续检查容器与健康状态')
        wait_runtime_ready(p['container']['name'], command, expected_image=original['Image'])
    set_active(manifest.get('previousActive', {}))

try:
    artifact = os.path.join(directory, 'artifact')
    digest = hashlib.sha256()
    with open(artifact, 'rb') as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b''):
            digest.update(chunk)
    if digest.hexdigest() != p['sha256']:
        raise RuntimeError('上传文件校验不一致')
    if p['kind'] == 'site':
        target = p['realPath']
        allowed = p['allowedRoot']
        min_depth = 2 if os.path.basename(allowed.rstrip('/\\')) == 'sites' else 1
        if not allowed or os.path.commonpath([allowed, target]) != allowed or len(Path(target).relative_to(allowed).parts) < min_depth:
            raise RuntimeError('发布目标超出独立网站内容目录范围')
        if not os.path.isdir(target) or os.path.realpath(p['logicalPath']) != target:
            raise RuntimeError('网站目录或软链接已经变化')
        lock(os.path.join(os.path.dirname(target), '.' + os.path.basename(target) + '.autoship.lock'))
        old_stat = os.stat(target)
        size = int(command(['du', '-sb', '--', target]).split()[0])
        if shutil.disk_usage(os.path.dirname(target)).free < size + p['expanded'] + 64 * 1024 * 1024:
            raise RuntimeError('网站所在磁盘空间不足以暂存和切换')
        if shutil.disk_usage(directory).free < size + p['expanded'] + 64 * 1024 * 1024:
            raise RuntimeError('备份磁盘空间不足')
    else:
        c = p['container']
        if not os.path.isabs(p['jarPath']) or not os.path.isfile(p['jarPath']) or os.path.realpath(p['jarPath']) != os.path.abspath(p['jarPath']):
            raise RuntimeError('JAR 文件不存在或真实路径已变化，请重新发现')
        lock(os.path.join(os.path.dirname(p['jarPath']), '.' + os.path.basename(p['jarPath']) + '.autoship-deploy.lock'))
        lock(os.path.join(os.path.dirname(p['jarPath']), '.' + c['name'] + '.autoship-container.lock'))
        live = json.loads(command(['docker', 'inspect', c['name']]))[0]
        if live['Id'] != c['id'] or not live['State'].get('Running'):
            raise RuntimeError('容器已经变化或当前未运行，请重新发现后发布')
        image_jar = runtime_jar(live, command)
        if c.get('imageJarPath') and image_jar != c['imageJarPath']:
            raise RuntimeError('容器运行的 JAR 路径已变化，请重新发现')
        build_plan = resolve_image_build(live, p['jarPath'], image_jar, c.get('dockerfile', ''), source=c.get('buildSource', ''), expected_sha=c.get('buildSourceSHA256', ''))
        if c.get('deployMode') == 'runtime':
            native_payload = runtime_payload(live, '', p['jarPath'], c['imageJarPath'])
            # 切换前先确认本机 Engine API 可访问，避免停止容器后才发现连接不支持。
            endpoint = os.environ.get('DOCKER_HOST') or json.loads(command(['docker', 'context', 'inspect', '--format', '{{json .Endpoints.docker.Host}}']))
            if not endpoint.startswith('unix://') or not os.access(endpoint[7:], os.R_OK | os.W_OK):
                raise RuntimeError('无法访问本机 Docker Unix Socket')
        bindings = prepare_directory_mounts(live, p.get('directoryMounts'), p.get('uploadDir', ''), p['jarPath'], image_jar, directory, command, migrations=directory_migrations)
        manifest['directoryMounts'] = bindings
        if bindings or p.get('uploadDir'):
            emit('持久目录映射和容器用户写入检查通过')
        if c.get('deployMode') == 'runtime':
            apply_runtime_mounts(native_payload, bindings)
        docker_root = command(['docker', 'info', '--format', '{{.DockerRootDir}}']).strip()
        # 旧镜像只增加标签，不导出到备份目录；不能把已膨胀镜像的完整体积重复计入文件备份。
        margin = 64 * 1024 * 1024
        if shutil.disk_usage(directory).free < os.path.getsize(p['jarPath']) + p['size'] + margin:
            raise RuntimeError('JAR 备份和构建暂存空间不足')
        if shutil.disk_usage(os.path.dirname(p['jarPath'])).free < p['size'] + margin:
            raise RuntimeError('JAR 所在磁盘不足以暂存新版本')
        build_plan = prepare_image_build(build_plan, live, command, directory, emit)
        if shutil.disk_usage(docker_root).free < build_plan['baseSize'] + p['size'] * 3 + margin:
            raise RuntimeError('Docker 镜像存储空间不足')
        manifest['imageBuild'] = {key: build_plan[key] for key in ('strategy', 'source', 'sourceKind', 'sourceSHA256', 'base', 'baseImageID', 'fixedBase')}
        emit('已确认原始构建配方和固定运行环境，历史业务镜像仅用于回滚')
        if c.get('deployMode') == 'runtime':
            native_payload['Labels'].update(image_build_labels(build_plan))
    if os.path.exists(active_path()):
        if os.path.islink(active_path()):
            raise RuntimeError('版本记录不能是软链接')
        manifest['previousActive'] = json.loads(Path(active_path()).read_text())
    if p['kind'] == 'jar':
        manifest['imageRepository'] = release_image_repository()
    save('backing_up')
    emit('开始备份旧版本')
    if p['kind'] == 'site':
        command(['cp', '-a', '--', p['realPath'], os.path.join(directory, 'site')])
        save('backed_up')
        unpacked = os.path.join(directory, 'unpacked')
        os.mkdir(unpacked, 0o700)
        extract_site_archive(artifact, unpacked)
        content = os.path.join(unpacked, p.get('archiveRoot', ''))
        if not os.path.isfile(os.path.join(content, 'index.html')):
            raise RuntimeError('解压内容缺少 index.html')
        for base, dirs, files in os.walk(content):
            os.chmod(base, 0o755)
            os.chown(base, old_stat.st_uid, old_stat.st_gid)
            for f in files:
                path = os.path.join(base, f)
                os.chmod(path, 0o644)
                os.chown(path, old_stat.st_uid, old_stat.st_gid)
        os.chmod(content, stat.S_IMODE(old_stat.st_mode))
        Path(os.path.join(content, '.autoship-release-id')).write_text(p['taskId'])
        emit('备份完成，切换网站内容；保留原有软链接关系')
        site_switch(content)
        switched = True
    elif p['container'].get('deployMode') == 'runtime':
        c = p['container']
        command(['cp', '-a', '--', p['jarPath'], os.path.join(directory, 'old.jar')])
        Path(os.path.join(directory, 'container-inspect.json')).write_text(json.dumps(live))
        os.chmod(os.path.join(directory, 'container-inspect.json'), 0o600)
        old_tag = 'autoship-backup/' + c['name'].lower() + ':' + p['taskId']
        command(['docker', 'tag', live['Image'], old_tag])
        manifest['oldImage'] = old_tag
        build = os.path.join(directory, 'build')
        save('backed_up')
        new_tag = manifest['imageRepository'] + ':' + p['taskId']
        manifest['newImage'] = new_tag
        save('building')
        emit('已备份旧 JAR、镜像和容器配置，按原始配方构建独立版本')
        build_application_image(build, new_tag)
        native_payload['Image'] = new_tag
        native_payload['Labels']['io.autoship.image_repository'] = manifest['imageRepository']
        Path(os.path.join(directory, 'release-container.json')).write_text(json.dumps(native_payload))
        os.chmod(os.path.join(directory, 'release-container.json'), 0o600)
        staged_jar = p['jarPath'] + '.autoship-' + p['taskId']
        command(['cp', '--', artifact, staged_jar])
        old = os.stat(p['jarPath'])
        os.chmod(staged_jar, stat.S_IMODE(old.st_mode))
        os.chown(staged_jar, old.st_uid, old.st_gid)
        manifest['retainedContainer'] = c['name'] + '-autoship-old-' + p['taskId']
        prepare_container_switch()
        save('switching')
        os.replace(staged_jar, p['jarPath'])
        switched = True
        emit('保留旧容器，只重建选中的应用容器')
        retain_runtime(live, manifest['retainedContainer'], command)
        created = engine_request('/containers/create?name=' + urllib.parse.quote(c['name'], safe=''), native_payload, command)
        command(['docker', 'start', created['Id']])
    else:
        c = p['container']
        command(['cp', '-a', '--', p['jarPath'], os.path.join(directory, 'old.jar')])
        with open(os.path.join(directory, 'container-inspect.json'), 'w') as f:
            json.dump(live, f)
        os.chmod(os.path.join(directory, 'container-inspect.json'), 0o600)
        manifest['projectDirectory'] = os.path.dirname(c['composeFile'])
        cfg = json.loads(command(['docker', 'compose', '-p', c['project'], '-f', c['composeFile'], 'config', '--format', 'json']))
        if c['service'] not in cfg.get('services', {}):
            raise RuntimeError('Compose 中已不存在指定服务')
        apply_compose_mounts(cfg['services'][c['service']], manifest.get('directoryMounts', []))
        old_tag = 'autoship-backup/' + c['name'].lower() + ':' + p['taskId']
        command(['docker', 'tag', live['Image'], old_tag])
        manifest['oldImage'] = old_tag
        cfg['services'][c['service']]['image'] = old_tag
        cfg['services'][c['service']].pop('build', None)
        # 恢复后仍保留可识别的发布来源，避免 Compose 标签指向备份目录后失去构建资料。
        cfg['services'][c['service']].setdefault('labels', {}).update(dict(image_build_labels(build_plan), **{'io.autoship.jar_path': p['jarPath'], 'io.autoship.dockerfile_path': build_plan['source']}))
        cfg['services'][c['service']]['labels']['io.autoship.image_repository'] = manifest['imageRepository']
        rollback_config = os.path.join(directory, 'rollback-compose.json')
        Path(rollback_config).write_text(json.dumps(cfg))
        os.chmod(rollback_config, 0o600)
        build = os.path.join(directory, 'build')
        save('backed_up')
        new_tag = manifest['imageRepository'] + ':' + p['taskId']
        manifest['newImage'] = new_tag
        emit('旧 JAR、镜像和容器配置已备份，按原始配方构建独立版本镜像')
        save('building')
        build_application_image(build, new_tag)
        cfg['services'][c['service']]['image'] = new_tag
        labels = cfg['services'][c['service']].setdefault('labels', {})
        labels['io.autoship.image_repository'] = manifest['imageRepository']
        labels.update(dict(image_build_labels(build_plan), **{'io.autoship.jar_path': p['jarPath'], 'io.autoship.dockerfile_path': build_plan['source']}))
        new_config = os.path.join(directory, 'release-compose.json')
        Path(new_config).write_text(json.dumps(cfg))
        os.chmod(new_config, 0o600)
        staged_jar = p['jarPath'] + '.autoship-' + p['taskId']
        command(['cp', '--', artifact, staged_jar])
        old = os.stat(p['jarPath'])
        os.chmod(staged_jar, stat.S_IMODE(old.st_mode))
        os.chown(staged_jar, old.st_uid, old.st_gid)
        prepare_container_switch()
        save('switching')
        os.replace(staged_jar, p['jarPath'])
        switched = True
        emit('仅重建选中服务，不启动或重启其他服务')
        compose_up(new_config)
    save('checking')
    if p['kind'] == 'jar' and (manifest.get('directoryMounts') or p.get('uploadDir')):
        mounted = json.loads(command(['docker', 'inspect', p['container']['name']]))[0]
        verify_directory_mounts(mounted, manifest.get('directoryMounts'), p.get('uploadDir', ''), command)
    if p['kind'] == 'jar':
        emit('持续检查容器运行及 Docker 健康状态，至少观察 60 秒，最长等待 180 秒')
        checked = wait_runtime_ready(p['container']['name'], command, expected_image=manifest['imageBuild']['imageID'], expected_id=created['Id'] if p['container'].get('deployMode') == 'runtime' else '', reject_restarts=True)
        if not (checked['State'].get('Health') or {}).get('Status'):
            emit('未配置 Docker 健康检查：已持续确认容器运行，业务未验证')
    else:
        emit('前端 index.html 已校验，文件发布验证完成')
    set_active({'taskId': p['taskId'], 'directory': directory})
    save('succeeded')
    if p['kind'] == 'jar' and p['container'].get('deployMode') == 'runtime':
        cleanup_runtime_history(directory, p['serverId'], p['container']['name'], command, emit)
    if p['kind'] == 'site' and os.path.isdir(manifest.get('previousPath', '')):
        try:
            shutil.rmtree(manifest['previousPath'])
        except Exception:
            emit('发布已完成，旧暂存目录未清理；备份仍然保留')
    emit('发布成功，旧版本备份已保留')
    print(json.dumps({'status': 'succeeded'}), flush=True)
except Exception as e:
    emit(str(e))
    if switched:
        try:
            emit('发布未通过，开始恢复旧版本')
            recover()
            save('rolled_back')
            if p['kind'] == 'jar' and p['container'].get('deployMode') == 'runtime':
                cleanup_runtime_history(directory, p['serverId'], p['container']['name'], command, emit)
            emit('已恢复旧版本；请检查实际业务状态')
            print(json.dumps({'status': 'rolled_back'}), flush=True)
        except Exception as restore_error:
            emit('自动恢复未完成：' + str(restore_error))
            save('interrupted')
            print(json.dumps({'status': 'interrupted'}), flush=True)
    else:
        status = 'failed'
        if migration_stopped:
            try:
                original = json.loads(command(['docker', 'inspect', live['Id']]))[0]
                if original['Image'] != live['Image'] or original.get('Name') != live.get('Name'):
                    raise RuntimeError('原容器归属发生变化，保留现场供核对')
                command(['docker', 'start', live['Id']])
                wait_runtime_ready(p['container']['name'], command, expected_image=live['Image'], expected_id=live['Id'])
                emit('目录迁移未完成，已自动恢复原容器运行；原文件、宿主文件及迁移备份均保留')
            except Exception as restore_error:
                status = 'interrupted'
                emit('原容器自动恢复未完成：' + str(restore_error))
        save(status)
        print(json.dumps({'status': status}), flush=True)

finally:
    for handle in reversed(lock_handles):
        handle.close()
