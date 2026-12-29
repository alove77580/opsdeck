# 作者：Lethe；创建日期：2026-10-26。
# 从原始配方构建独立版本，禁止以前一版业务镜像为基础累积历史 JAR 层。
import hashlib, json, os, posixpath, re, shlex, tempfile
from pathlib import Path


BUILD_STRATEGY = 'fixed-recipe-v1'
_TRAINING_WRITERS = {
    'write_dockerfile': '5b748393f390192e91abac513e714333e250fada1371dc2e9a2559ee30ff3605',
    'prepare_build_context': 'ff5ea5b99fc98ab9502de64875c7083126e65b84b76adbc938ca779dde759be3',
}
_SCHOOL_RUNTIME_WRITER = '2c475c4ba52f1877c509fec14f81908a7929892819ae44369ebffd08e52918d0'


def _business_image(reference):
    return bool(re.search(r'(?:^|/)autoship-(?:release|backup|script-backup)/', reference.lower()))


def _expand_build_value(value, variables):
    result = re.sub(r'\$\{(\w+)\}|\$(\w+)', lambda m: variables.get(m[1] or m[2], m[0]), value)
    if '$' in result or any(c in result for c in '\x00\r\n'):
        raise RuntimeError('构建配方包含无法确定的变量，请提供原始默认构建参数')
    return result


def _dockerfile_plan(content, image_jar):
    # 构建上下文只放入本次 JAR，不复制项目、日志、备份目录或其他未声明文件。
    variables, instructions, bases, copies = {}, [], [], []
    work = '/'
    pending = ''
    for raw in content.replace('\r\n', '\n').splitlines():
        line = raw.strip()
        if not line or line.startswith('#'):
            if re.match(r'#\s*(?:syntax|escape)\s*=', line, re.I):
                raise RuntimeError('暂不支持自定义 Dockerfile 解析指令，请提供标准单阶段配方')
            continue
        if line.endswith('\\'):
            pending += line[:-1] + ' '
            continue
        line, pending = pending + line, ''
        parts = line.split(None, 1)
        instruction, value = parts[0].upper(), parts[1].strip() if len(parts) == 2 else ''
        if not value or instruction not in {'FROM', 'ARG', 'ENV', 'WORKDIR', 'COPY', 'ADD', 'RUN', 'LABEL', 'EXPOSE', 'USER', 'CMD', 'ENTRYPOINT', 'VOLUME', 'STOPSIGNAL', 'HEALTHCHECK', 'SHELL', 'MAINTAINER'}:
            raise RuntimeError('构建配方包含不支持的指令或隐式依赖，请人工核对：' + instruction)
        if instruction == 'FROM':
            if bases or len(shlex.split(value)) != 1:
                raise RuntimeError('暂不支持多阶段或带额外构建参数的配方，请提供已准备的固定运行环境')
            value = _expand_build_value(value, variables)
            if not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._/:@-]*', value):
                raise RuntimeError('基础镜像引用格式无法安全确定')
            if _business_image(value) or value == 'scratch':
                raise RuntimeError('禁止将历史业务镜像作为构建基础，请使用原始 Java 运行环境配方')
            bases.append(value)
        elif instruction == 'ARG':
            name, separator, default = value.partition('=')
            if not re.fullmatch(r'[A-Za-z_][A-Za-z0-9_]*', name) or not separator:
                raise RuntimeError('构建参数必须有可确定的默认值')
            variables[name] = _expand_build_value(default.strip('\"\''), variables)
        elif not bases:
            raise RuntimeError('构建配方必须先声明基础镜像')
        elif instruction == 'ENV':
            parts = shlex.split(value)
            entries = parts if parts and '=' in parts[0] else ['='.join(parts[:2])] if len(parts) == 2 else []
            for entry in entries:
                key, _, item = entry.partition('=')
                # 仅在解析路径时使用可确定的值，运行参数仍完整保留在原始指令中。
                if '$' not in item:
                    variables[key] = item
        elif instruction == 'WORKDIR':
            work = posixpath.normpath(posixpath.join(work, _expand_build_value(value, variables)))
        elif instruction in ('COPY', 'ADD'):
            flags = {}
            while value.startswith('--'):
                match = re.match(r'''^--([a-z]+)=("[^"\r\n]*"|'[^'\r\n]*'|[^\s]+)(?:\s+|$)''', value)
                if not match or match[1] not in ('chown', 'chmod') or match[1] in flags:
                    raise RuntimeError('复制参数只支持唯一的 --chown 和 --chmod，其他参数需单独核对')
                name = match[1]
                option = _expand_build_value(shlex.split(match[2])[0], variables)
                if name == 'chown' and not re.fullmatch(r'[A-Za-z0-9_][A-Za-z0-9_.-]*(?::[A-Za-z0-9_.-]*)?', option):
                    raise RuntimeError('--chown 必须使用明确的用户或用户组名称、编号')
                if name == 'chmod' and not re.fullmatch(r'[0-7]{3,4}', option):
                    raise RuntimeError('--chmod 目前只支持三位或四位八进制权限')
                flags[name] = option
                value = value[match.end():].lstrip()
            parts = json.loads(value) if value.startswith('[') else shlex.split(value)
            if not isinstance(parts, list) or len(parts) != 2 or not all(isinstance(v, str) for v in parts):
                raise RuntimeError('构建配方必须且只能复制一个明确的 JAR 文件')
            source, destination = (_expand_build_value(v, variables) for v in parts)
            if not source.endswith('.jar') or source.startswith('/') or '..' in source.split('/') or any(c in source for c in '*?[\\:'):
                raise RuntimeError('构建配方包含额外文件、通配符或外部路径，需要单独适配')
            destination = posixpath.join(work, destination)
            if destination.endswith('/'):
                destination += posixpath.basename(source)
            destination = posixpath.normpath(destination)
            if destination != image_jar:
                raise RuntimeError('原始构建配方中的 JAR 目标与实际运行路径不一致')
            copies.append(source)
            # 替换源 JAR 时完整保留已核对的归属和权限，避免非 root 用户无法读取文件。
            instruction, value = 'COPY', ''.join('--' + name + '=' + option + ' ' for name, option in flags.items()) + json.dumps(['app.jar', destination])
        elif instruction == 'RUN' and re.search(r'--mount\b|<<', value):
            raise RuntimeError('构建步骤引用额外上下文或内联脚本，需要单独核对')
        instructions.append([instruction, value])
    if pending or len(bases) != 1 or len(copies) != 1:
        raise RuntimeError('缺少完整且唯一的基础镜像与 JAR 构建配方')
    return {'instructions': instructions, 'base': bases[0], 'jarSource': copies[0]}


def _school_runtime_plan(content, variables):
    # 只读取已核对函数中的字面量 Dockerfile，不执行 auto.sh 或其中的 Shell 片段。
    reference = variables['SCHOOL_RUNTIME_IMAGE']
    bodies = re.findall(r'(?ms)^write_school_runtime_dockerfile\(\) \{\n(.*?)^\}', content)
    if not bodies:
        return {'reference': reference, 'dockerfile': ''}
    if len(bodies) != 1:
        raise RuntimeError('auto.sh 包含重复的 school 运行环境构建函数，请核对原始配方')
    normalized = '\n'.join(line.strip() for line in bodies[0].splitlines() if line.strip() and not line.lstrip().startswith('#'))
    if hashlib.sha256(normalized.encode()).hexdigest() != _SCHOOL_RUNTIME_WRITER:
        raise RuntimeError('auto.sh 的 school 运行环境配方已变化，请提供实际 Dockerfile，不能猜测字体和 ffmpeg 依赖')
    blocks = re.findall(r"(?m)^\s*cat <<'EOF'\n([\s\S]*?)^EOF\s*$", bodies[0])
    if len(blocks) != 1:
        raise RuntimeError('无法唯一读取 school 运行环境 Dockerfile')
    upstream = variables['BASE_IMAGE']
    if not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._/:@-]*', upstream) or _business_image(upstream) or upstream in ('scratch', reference):
        raise RuntimeError('school 运行环境必须使用明确且独立的原始 Java 基础镜像')
    dockerfile = 'FROM ' + upstream + '\nLABEL maintainer="auto.sh-school-runtime"\n' + blocks[0]
    return {'reference': reference, 'dockerfile': dockerfile}


def _training_script_plan(content, container, image_jar):
    # 只接受已逐行核对的配方生成函数；不使用 source、eval 或执行任意脚本片段。
    content = content.replace('\r\n', '\n')
    for name, expected in _TRAINING_WRITERS.items():
        bodies = re.findall(r'(?ms)^' + name + r'\(\) \{\n(.*?)^\}', content.replace('\r\n', '\n'))
        if len(bodies) != 1:
            raise RuntimeError('auto.sh 不是已支持的配方模板，请提供生成后的原始 Dockerfile')
        normalized = '\n'.join(line.strip() for line in bodies[0].splitlines() if line.strip() and not line.lstrip().startswith('#'))
        if hashlib.sha256(normalized.encode()).hexdigest() != expected:
            raise RuntimeError('auto.sh 构建函数已变化，请提供生成后的原始 Dockerfile，不能猜测系统依赖')
    variables = {}
    header = re.split(r'(?m)^\w+\(\)\s*\{', content, maxsplit=1)[0]
    for name in ('IMAGE_PREFIX', 'BASE_IMAGE', 'SCHOOL_RUNTIME_VERSION', 'SCHOOL_RUNTIME_IMAGE'):
        matches = re.findall(r'(?m)^' + name + r'="([^\n]*)"\s*$', header)
        if len(matches) != 1:
            raise RuntimeError('auto.sh 缺少唯一的运行环境默认配置：' + name)
        value = matches[0]
        prefix = '${' + name + ':-'
        if value.startswith(prefix) and value.endswith('}'):
            value = value[len(prefix):-1]
        variables[name] = _expand_build_value(value, variables)
    maps = {}
    for name in ('PORTS', 'WORKDIRS', 'LOG_DIRS'):
        arrays = re.findall(r'(?ms)^declare -A ' + name + r'=\(\n(.*?)^\)', header)
        if len(arrays) != 1:
            raise RuntimeError('auto.sh 缺少明确的服务配置：' + name)
        pairs = re.findall(r'\[([\w.-]+)\]="([^"\n]*)"', arrays[0])
        remainder = re.sub(r'\[([\w.-]+)\]="([^"\n]*)"', '', arrays[0])
        if remainder.strip() or len(dict(pairs)) != len(pairs):
            raise RuntimeError('auto.sh 服务配置包含动态表达式或重复服务')
        maps[name] = dict(pairs)
    cfg = container.get('Config') or {}
    labels = cfg.get('Labels') or {}
    service = labels.get('com.docker.compose.service') or container.get('Name', '').lstrip('/')
    if service not in maps['PORTS']:
        raise RuntimeError('auto.sh 未声明当前服务，不能套用其他项目配方')
    work = maps['WORKDIRS'].get(service, '/ruoyi/' + service)
    logs = maps['LOG_DIRS'].get(service, '/ruoyi/' + service + '/logs')
    if cfg.get('WorkingDir') != work or image_jar != posixpath.join(work, 'app.jar'):
        raise RuntimeError('auto.sh 的工作目录与当前容器不一致，请核对原始构建配置')
    for path in (work, logs):
        if not path.startswith('/') or posixpath.normpath(path) != path or any(c in path for c in '$\x00\r\n'):
            raise RuntimeError('auto.sh 的服务目录无法安全确定')
    ports = maps['PORTS'][service].split()
    if not ports or any(not port.isdigit() or not 1 <= int(port) <= 65535 for port in ports):
        raise RuntimeError('auto.sh 的服务端口无法确定')
    base = variables['SCHOOL_RUNTIME_IMAGE' if service == 'ruoyi-school' else 'BASE_IMAGE']
    recipe = 'FROM ' + base + '\nLABEL maintainer="auto.sh"\nRUN ' + json.dumps(['mkdir', '-p', logs, '/ruoyi/skywalking/agent']) + '\nWORKDIR ' + work + '\n'
    recipe += 'ENV TZ=Asia/Shanghai LANG=C.UTF-8 LC_ALL=C.UTF-8 JAVA_OPTS=""\nENV SERVER_PORT=' + ports[0] + '\n'
    if service == 'ruoyi-job':
        recipe += 'ENV SNAIL_PORT=29203\n'
    recipe += ''.join('EXPOSE ' + port + '\n' for port in ports)
    recipe += 'COPY ["app.jar", ' + json.dumps(image_jar) + ']\nSHELL ["/bin/bash", "-c"]\n'
    recipe += 'ENTRYPOINT java -Djava.security.egd=file:/dev/./urandom -Dserver.port=${SERVER_PORT} '
    if service == 'ruoyi-job':
        recipe += '-Dsnail-job.port=${SNAIL_PORT} '
    recipe += '-XX:+HeapDumpOnOutOfMemoryError -XX:+UseZGC ${JAVA_OPTS} -jar app.jar\n'
    plan = _dockerfile_plan(recipe, image_jar)
    plan['requireBaseAncestry'] = True
    if service == 'ruoyi-school':
        plan['localRuntime'] = _school_runtime_plan(content, variables)
    return plan


def resolve_image_build(container, jar, image_jar, recipe='', scripts=None, source='', expected_sha=''):
    labels = (container.get('Config') or {}).get('Labels') or {}
    explicit = source or repaired_build_source(container, jar) or labels.get('io.autoship.build_source', '')
    candidates = [explicit] if explicit else [os.path.join(os.path.dirname(jar), 'auto.sh'), os.path.join(os.path.dirname(jar), 'Dockerfile'), recipe] + list(scripts or [])
    errors = []
    for path in dict.fromkeys(candidate for candidate in candidates if candidate):
        if not os.path.isabs(path) or not os.path.isfile(path) or os.path.realpath(path) != os.path.abspath(path):
            errors.append('构建来源不存在、不是绝对路径或包含软链接')
            continue
        try:
            raw = Path(path).read_bytes()
            if len(raw) > 1024 * 1024:
                raise RuntimeError('构建来源超过大小限制')
            digest = hashlib.sha256(raw).hexdigest()
            if expected_sha and digest != expected_sha:
                raise RuntimeError('发现后原始构建配方已变化，请重新发现并确认')
            text = raw.decode('utf-8-sig')
            kind = 'script' if path.endswith('.sh') else 'dockerfile'
            plan = _training_script_plan(text, container, image_jar) if kind == 'script' else _dockerfile_plan(text, image_jar)
            if not explicit and kind == 'dockerfile' and posixpath.basename(plan['jarSource']) not in ('app.jar', os.path.basename(jar)):
                raise RuntimeError('构建配方引用其他服务的 JAR，不能猜测项目归属')
            plan.update({'source': path, 'sourceKind': kind, 'sourceSHA256': digest, 'strategy': BUILD_STRATEGY})
            return plan
        except (RuntimeError, ValueError) as error:
            errors.append(str(error))
    detail = '；'.join(dict.fromkeys(errors))
    raise RuntimeError('无法确认固定运行环境构建配方，已禁止叠加旧业务镜像发布。' + detail)


def repaired_build_source(container, jar):
    # 恢复资料绑定实际镜像编号；容器被外部重建后不能沿用旧配方。
    directory = Path(jar).parent / '.opsdeck-recipes' / container.get('Name', '').lstrip('/')
    try:
        manifest = directory / 'repair.json'
        recipe = directory / 'Dockerfile'
        if not manifest.is_file() or manifest.resolve() != manifest.absolute() or not recipe.is_file() or recipe.resolve() != recipe.absolute():
            return ''
        data = json.loads(manifest.read_text(encoding='utf-8'))
        if data['image'] == container['Image'] and data['sha256'] == hashlib.sha256(recipe.read_bytes()).hexdigest():
            return str(recipe)
    except (OSError, ValueError, KeyError):
        pass
    return ''


def prepare_image_build(plan, live, run, build_root=None, report=None):
    reference = plan['base']
    if _business_image(reference):
        raise RuntimeError('禁止使用 OpsDeck 历史业务镜像作为构建基础')
    try:
        base = json.loads(run(['docker', 'image', 'inspect', reference]))[0]
    except RuntimeError:
        runtime = plan.get('localRuntime')
        if runtime:
            # school 运行环境是脚本在本机生成的镜像，不能当作公共仓库镜像拉取。
            if runtime['reference'] != reference or not runtime.get('dockerfile'):
                raise RuntimeError('本地 school 运行环境镜像缺失，且 auto.sh 未提供已支持的运行环境构建配方；未拉取自定义镜像，旧容器保持运行')
            if report:
                report('本地 school 运行环境镜像缺失，按原始配方构建字体和 ffmpeg 运行环境：' + reference)
            # 使用任务备份目录中的独立临时上下文，只包含配方，不复制业务 JAR 或其他服务文件。
            with tempfile.TemporaryDirectory(prefix='runtime-build-', dir=build_root) as context:
                Path(context, 'Dockerfile').write_text(runtime['dockerfile'], encoding='utf-8')
                Path(context, '.dockerignore').write_text('*\n', encoding='utf-8')
                run(['docker', 'build', '--pull=false', '-t', reference, context], True)
        else:
            # 普通 Dockerfile 的公开基础镜像仍按原有逻辑准备，失败时旧容器仍然运行。
            run(['docker', 'pull', reference], True)
        base = json.loads(run(['docker', 'image', 'inspect', reference]))[0]
    base_id = base.get('Id')
    labels = (base.get('Config') or {}).get('Labels') or {}
    if not base_id or base_id == live['Image'] or any(_business_image(tag) for tag in base.get('RepoTags') or []) or labels.get('io.autoship.build_strategy') or labels.get('maintainer') == 'auto.sh':
        raise RuntimeError('基础镜像实际指向业务发布镜像，拒绝继续累积 JAR 层')
    if (base.get('Config') or {}).get('OnBuild'):
        raise RuntimeError('基础镜像包含隐式 ONBUILD 指令，需要单独核对')
    layers = (base.get('RootFS') or {}).get('Layers')
    if not isinstance(layers, list) or not layers:
        raise RuntimeError('无法核对基础镜像层，拒绝猜测运行环境')
    if plan.get('requireBaseAncestry'):
        original = json.loads(run(['docker', 'image', 'inspect', live['Image']]))[0]
        if (original.get('RootFS') or {}).get('Layers', [])[:len(layers)] != layers:
            raise RuntimeError('auto.sh 默认运行环境与实际镜像不一致，可能使用过环境变量覆盖，请提供实际配方')
        original_labels = (original.get('Config') or {}).get('Labels') or {}
        if original_labels.get('io.autoship.build_strategy') == BUILD_STRATEGY:
            if original_labels.get('io.autoship.build_base_id') != base_id:
                raise RuntimeError('脚本运行环境与已验证的固定基础镜像不一致，请核对实际构建配方')
        else:
            # 层前缀相同仍可能漏掉自定义运行环境中的字体等附加层，必须核对原始应用起点之前的完整历史。
            def history(identifier):
                rows = [json.loads(row) for row in run(['docker', 'image', 'history', '--no-trunc', '--format', '{{json .}}', identifier]).splitlines() if row.strip()]
                return [(row.get('CreatedBy', ''), row.get('Size', '')) for row in rows]

            actual_history, base_history = history(live['Image']), history(base_id)
            anchors = [i for i, (created, _) in enumerate(actual_history) if re.search(r'\bLABEL\b.*\bmaintainer=([\"\']?)auto\.sh\1(?=\s|$)', created)]
            if len(anchors) != 1 or not base_history or actual_history[anchors[0] + 1:] != base_history:
                raise RuntimeError('无法证明脚本默认镜像就是原始运行环境，可能遗漏自定义系统依赖；请提供实际生成的 Dockerfile')
    # 使用内容编号生成专用固定标签，兼容没有仓库摘要的本地字体、ffmpeg 运行环境。
    fixed = 'autoship-runtime-base/runtime:' + hashlib.sha256(base_id.encode()).hexdigest()
    run(['docker', 'tag', base_id, fixed])
    instructions = [(name, fixed if name == 'FROM' else value) for name, value in plan['instructions']]
    plan.update({'baseImageID': base_id, 'baseLayers': layers, 'baseSize': base.get('Size', 0), 'fixedBase': fixed, 'dockerfile': '\n'.join(name + ' ' + value for name, value in instructions) + '\n'})
    return plan


def verify_image_build(plan, image, run):
    built = json.loads(run(['docker', 'image', 'inspect', image]))[0]
    layers = (built.get('RootFS') or {}).get('Layers') or []
    base_layers = plan['baseLayers']
    maximum = len(base_layers) + sum(name in ('RUN', 'WORKDIR', 'COPY', 'ADD') for name, _ in plan['instructions'])
    if layers[:len(base_layers)] != base_layers or not len(base_layers) < len(layers) <= maximum:
        raise RuntimeError('新镜像层与原始配方不一致，未切换容器，请核对基础镜像是否被替换')
    return {'imageID': built['Id'], 'size': built.get('Size', 0), 'layerCount': len(layers)}


def image_build_labels(plan):
    return {'io.autoship.build_strategy': BUILD_STRATEGY, 'io.autoship.build_source': plan['source'], 'io.autoship.build_source_kind': plan['sourceKind'], 'io.autoship.build_base_id': plan['baseImageID']}
