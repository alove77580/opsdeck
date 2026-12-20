# 作者：Lethe；创建日期：2026-12-14。
import hashlib, os, re, subprocess
from pathlib import Path

# 精确禁区：这些目录本身绝对不允许作为站点发布目标，但其下合规子目录可在授权后使用。
EXACT_FORBIDDEN_SITE_PATHS = {
    '/', '/var', '/var/www', '/www', '/www/wwwroot', '/opt', '/home', '/srv', '/mnt', '/media',
}

# 整棵禁区子树：目录本身及任意子目录一律禁止发布。
SUBTREE_FORBIDDEN_SITE_PATHS = (
    '/etc', '/usr', '/root', '/tmp', '/var/tmp', '/bin', '/sbin',
    '/proc', '/sys', '/dev', '/boot', '/lib', '/lib64', '/run',
)

# 宿主机降级扫描时检查的常见 Nginx 配置目录。
DEFAULT_HOST_NGINX_GLOBS = (
    ('/etc/nginx/sites-enabled', '*'),
    ('/etc/nginx/conf.d', '*.conf'),
    ('/www/server/panel/vhost/nginx', '*.conf'),
)


def _norm_slash_path(value):
    text = str(value or '').strip().replace('\\', '/')
    if not text:
        return ''
    while '//' in text:
        text = text.replace('//', '/')
    if len(text) > 1:
        text = text.rstrip('/')
    return text


def is_forbidden_site_path(path_value):
    norm = _norm_slash_path(path_value)
    if not norm:
        return True
    if norm in EXACT_FORBIDDEN_SITE_PATHS:
        return True
    for prefix in SUBTREE_FORBIDDEN_SITE_PATHS:
        if norm == prefix or norm.startswith(prefix + '/'):
            return True
    return False


def is_forbidden_allowed_root(path_value):
    norm = _norm_slash_path(path_value)
    if not norm or norm in {'/', '/var', '/www', '/opt', '/home', '/mnt', '/media'}:
        return True
    for prefix in SUBTREE_FORBIDDEN_SITE_PATHS:
        if norm == prefix or norm.startswith(prefix + '/'):
            return True
    return False


def _within_root(root_path, target_path, min_depth=1):
    try:
        if os.path.commonpath([root_path, target_path]) != root_path:
            return False
        return len(Path(target_path).relative_to(root_path).parts) >= min_depth
    except Exception:
        return False


def evaluate_site_security(logical, source, allowed_site_roots=None):
    allowed_site_roots = allowed_site_roots or []
    logical = str(logical or '').strip()
    if not logical or not os.path.isabs(logical):
        return {
            'realPath': logical,
            'allowedRoot': '',
            'link': False,
            'linkTarget': '',
            'valid': False,
            'trustStatus': 'blocked',
            'problem': '站点路径不是绝对路径',
        }

    # 解析真实路径，防御断链、循环软链与软链逃逸。
    try:
        real = str(Path(logical).resolve(strict=True))
    except Exception:
        trust = 'blocked' if is_forbidden_site_path(logical) else 'unverified'
        return {
            'realPath': os.path.realpath(logical),
            'allowedRoot': '',
            'link': os.path.islink(logical),
            'linkTarget': os.readlink(logical) if os.path.islink(logical) else '',
            'valid': False,
            'trustStatus': trust,
            'problem': '目录不存在、软链接断开或存在循环',
        }

    link = os.path.islink(logical) or os.path.abspath(logical) != real
    link_target = os.readlink(logical) if os.path.islink(logical) else ''
    if not os.path.isdir(real):
        return {
            'realPath': real,
            'allowedRoot': '',
            'link': link,
            'linkTarget': link_target,
            'valid': False,
            'trustStatus': 'blocked',
            'problem': '目标不是目录',
        }

    # 第一层：硬编码系统禁区黑名单，一律阻断。
    if is_forbidden_site_path(real):
        return {
            'realPath': real,
            'allowedRoot': '',
            'link': link,
            'linkTarget': link_target,
            'valid': False,
            'trustStatus': 'blocked',
            'problem': '目标目录位于系统禁区，禁止发布',
        }

    # 归一化管理员配置的白名单根目录。
    normalized_roots = []
    for item in allowed_site_roots:
        raw_root = str(item or '').strip()
        if not raw_root or not os.path.isabs(raw_root) or is_forbidden_allowed_root(raw_root):
            continue
        real_root = os.path.realpath(raw_root)
        if is_forbidden_allowed_root(real_root):
            continue
        normalized_roots.append(real_root)
    normalized_roots = sorted(set(normalized_roots), key=len, reverse=True)

    # 第二层 (a)：1Panel 标准目录（含 /sites/ 结构）。
    logical_parts = re.split(r'[/\\]sites[/\\]', logical, maxsplit=1)
    if len(logical_parts) == 2:
        onepanel_root = os.path.realpath(os.path.join(logical_parts[0], 'sites'))
        if _within_root(onepanel_root, real, min_depth=2):
            return {
                'realPath': real,
                'allowedRoot': onepanel_root,
                'link': link,
                'linkTarget': link_target,
                'valid': True,
                'trustStatus': 'trusted',
                'problem': '',
            }
        # 若软链跳出 /sites/ 或指向站点根目录，检查是否命中管理员白名单；未命中则沿用严格阻断。
        for root_real in normalized_roots:
            if _within_root(root_real, real, min_depth=1):
                return {
                    'realPath': real,
                    'allowedRoot': root_real,
                    'link': link,
                    'linkTarget': link_target,
                    'valid': True,
                    'trustStatus': 'trusted',
                    'problem': '',
                }
        return {
            'realPath': real,
            'allowedRoot': onepanel_root,
            'link': link,
            'linkTarget': link_target,
            'valid': False,
            'trustStatus': 'blocked',
            'problem': '真实目录超出网站内容范围，或指向网站根目录，需专门绑定',
        }

    # 第二层 (b)：宝塔标准目录（/www/wwwroot/<site>）。
    bt_root = os.path.realpath('/www/wwwroot') if os.path.exists('/www/wwwroot') else '/www/wwwroot'
    if _within_root(bt_root, real, min_depth=1):
        return {
            'realPath': real,
            'allowedRoot': bt_root,
            'link': link,
            'linkTarget': link_target,
            'valid': True,
            'trustStatus': 'trusted',
            'problem': '',
        }

    # 第二层 (c)：管理员配置的 allowedSiteRoots 子目录（深度 >= 1）。
    for root_real in normalized_roots:
        if _within_root(root_real, real, min_depth=1):
            return {
                'realPath': real,
                'allowedRoot': root_real,
                'link': link,
                'linkTarget': link_target,
                'valid': True,
                'trustStatus': 'trusted',
                'problem': '',
            }

    # 第三层：未命中禁区也未命中可信白名单，只读可见，需管理员信任目录后才能发布。
    return {
        'realPath': real,
        'allowedRoot': '',
        'link': link,
        'linkTarget': link_target,
        'valid': False,
        'trustStatus': 'unverified',
        'problem': '需管理员信任目录后才能发布',
    }


def _strip_nginx_comments(text):
    # 逐字符剥离非引号内的 # 注释，保留换行以便指令切分。
    out = []
    in_single = False
    in_double = False
    escaped = False
    in_comment = False
    for ch in text:
        if in_comment:
            if ch == '\n':
                in_comment = False
                out.append(ch)
            continue
        if escaped:
            out.append(ch)
            escaped = False
            continue
        if ch == '\\' and (in_single or in_double):
            out.append(ch)
            escaped = True
            continue
        if ch == "'" and not in_double:
            in_single = not in_single
            out.append(ch)
            continue
        if ch == '"' and not in_single:
            in_double = not in_double
            out.append(ch)
            continue
        if ch == '#' and not in_single and not in_double:
            in_comment = True
            continue
        out.append(ch)
    return ''.join(out)


def _tokenize_nginx(text):
    tokens = []
    buf = []
    in_single = False
    in_double = False
    escaped = False
    for ch in text:
        if escaped:
            buf.append(ch)
            escaped = False
            continue
        if ch == '\\' and (in_single or in_double):
            escaped = True
            continue
        if ch == "'" and not in_double:
            in_single = not in_single
            continue
        if ch == '"' and not in_single:
            in_double = not in_double
            continue
        if not in_single and not in_double:
            if ch in '{};':
                if buf:
                    tokens.append(''.join(buf))
                    buf = []
                tokens.append(ch)
                continue
            if ch.isspace():
                if buf:
                    tokens.append(''.join(buf))
                    buf = []
                continue
        buf.append(ch)
    if buf:
        tokens.append(''.join(buf))
    return tokens


def parse_nginx_server_blocks(content):
    """用花括号层级状态机解析单个配置文本中的所有 server { ... } 块。"""
    cleaned = _strip_nginx_comments(content)
    tokens = _tokenize_nginx(cleaned)
    blocks = []
    stack = []  # 保存各层块头，例如 ['http'], ['server'], ['location', '/']
    stmt = []
    current_server = None

    def flush_statement():
        nonlocal stmt
        if not stmt:
            return
        if current_server is not None:
            in_server_top = (len(stack) > 0 and stack[-1] == ('server',))
            in_root_location = (
                len(stack) >= 2
                and stack[-2] == ('server',)
                and stack[-1][0] == 'location'
                and stack[-1][1] in ('/', '=/')
            )
            directive = stmt[0]
            args = stmt[1:]
            if in_server_top and directive == 'server_name' and args:
                current_server['domains'].extend(args)
            elif directive == 'root' and len(args) >= 1:
                root_val = args[0].strip()
                if root_val and '$' not in root_val:
                    if in_server_top:
                        current_server['top_roots'].append(root_val)
                    elif in_root_location:
                        current_server['loc_roots'].append(root_val)
        stmt = []

    for tok in tokens:
        if tok == ';':
            flush_statement()
        elif tok == '{':
            header = tuple(stmt)
            stmt = []
            if header == ('server',):
                stack.append(('server',))
                current_server = {'domains': [], 'top_roots': [], 'loc_roots': []}
            elif header and header[0] == 'location':
                loc_target = ''.join(header[1:])
                stack.append(('location', loc_target))
            else:
                stack.append(header or ('block',))
        elif tok == '}':
            flush_statement()
            if stack:
                popped = stack.pop()
                if popped == ('server',) and current_server is not None:
                    roots = current_server['top_roots'] or current_server['loc_roots']
                    unique_roots = list(dict.fromkeys(roots))
                    if unique_roots:
                        domains = list(dict.fromkeys(d for d in current_server['domains'] if d and d != '_'))
                        blocks.append({
                            'domains': domains,
                            'roots': unique_roots,
                        })
                    current_server = None
        else:
            stmt.append(tok)
    return blocks


def parse_nginx_dump(dump_text):
    """按 `# configuration file <path>:` 拆分 `nginx -T` 输出，返回 [(config_file, server_blocks), ...]。"""
    sections = []
    current_file = ''
    current_lines = []
    marker = re.compile(r'^#\s*configuration file\s+(.+):\s*$')
    for line in dump_text.splitlines():
        m = marker.match(line)
        if m:
            if current_file and current_lines:
                sections.append((current_file, '\n'.join(current_lines)))
            current_file = m.group(1).strip()
            current_lines = []
        else:
            current_lines.append(line)
    if current_file and current_lines:
        sections.append((current_file, '\n'.join(current_lines)))

    results = []
    for cfg_file, content in sections:
        blocks = parse_nginx_server_blocks(content)
        if blocks:
            results.append((cfg_file, blocks))
    return results


def _safe_site_id(value):
    cleaned = re.sub(r'[^A-Za-z0-9._-]+', '-', str(value or '').strip()).strip('-')
    return cleaned or 'site'


def _allocate_site_id(base_id, config_file, root_path, used_ids, prefer_exact=False):
    if prefer_exact and base_id not in used_ids:
        used_ids.add(base_id)
        return base_id
    candidate = _safe_site_id(base_id)
    if candidate not in used_ids:
        used_ids.add(candidate)
        return candidate
    suffix = hashlib.sha1((str(config_file) + '|' + str(root_path)).encode('utf-8', errors='replace')).hexdigest()[:6]
    candidate = f'{candidate}-{suffix}'
    index = 2
    while candidate in used_ids:
        candidate = f'{_safe_site_id(base_id)}-{suffix}-{index}'
        index += 1
    used_ids.add(candidate)
    return candidate


def _collect_blocks_to_sites(cfg_file, blocks, source, allowed_site_roots, used_ids, warnings, container_id='', mounts=None):
    sites = []
    stem = Path(cfg_file).stem or Path(cfg_file).name
    # 将同一配置文件内按有效 root 合并，兼容 1Panel 一个 conf 内同时有 80 和 443 server 块的常见结构。
    grouped = {}
    order = []
    for block in blocks:
        raw_roots = block['roots']
        mapped_roots = []
        for r in raw_roots:
            if mounts is not None:
                host_path = _translate_container_path(r, mounts)
                if host_path:
                    mapped_roots.append(host_path)
            else:
                mapped_roots.append(r)
        mapped_roots = list(dict.fromkeys(mapped_roots))
        if len(mapped_roots) != 1:
            if mapped_roots:
                warnings.append('网站 ' + stem + ' 存在多个静态目录，已跳过自动发布')
            continue
        logical = mapped_roots[0]
        if logical not in grouped:
            grouped[logical] = []
            order.append(logical)
        for d in block['domains']:
            if d not in grouped[logical]:
                grouped[logical].append(d)

    for idx, logical in enumerate(order):
        domains = grouped[logical]
        actual_source = source
        if '/sites/' in logical.replace('\\', '/') and source in ('docker-nginx', '1panel'):
            actual_source = '1panel'
        elif _norm_slash_path(cfg_file).startswith('/www/server/panel/') or _norm_slash_path(logical).startswith('/www/wwwroot/'):
            actual_source = 'bt'

        sec = evaluate_site_security(logical, actual_source, allowed_site_roots)
        single_root = len(order) == 1
        if single_root:
            site_id = _allocate_site_id(stem, cfg_file, logical, used_ids, prefer_exact=(actual_source == '1panel'))
            site_name = stem
        else:
            label = domains[0] if domains else f'{stem}-{idx + 1}'
            site_id = _allocate_site_id(f'{stem}-{label}', cfg_file, logical, used_ids, prefer_exact=False)
            site_name = domains[0] if domains else f'{stem} #{idx + 1}'

        item = {
            'id': site_id,
            'name': site_name,
            'domains': domains,
            'path': logical,
            'realPath': sec['realPath'],
            'allowedRoot': sec['allowedRoot'],
            'link': sec['link'],
            'linkTarget': sec['linkTarget'],
            'primary': '',
            'shared': [],
            'valid': sec['valid'],
            'problem': sec['problem'],
            'source': actual_source,
            'configFile': cfg_file,
            'trustStatus': sec['trustStatus'],
        }
        if container_id:
            item['containerId'] = container_id
        sites.append(item)
    return sites


def _translate_container_path(value, mounts):
    for m in sorted(mounts, key=lambda x: len(x.get('Destination', '')), reverse=True):
        dest = m.get('Destination', '').rstrip('/')
        if dest and (value == dest or value.startswith(dest + '/')):
            return m['Source'] + value[len(dest):]
    return ''


def _scan_conf_files(directories_and_globs, source, allowed_site_roots, used_ids, warnings, container_id='', mounts=None):
    sites = []
    seen_files = set()
    for base_dir, pattern in directories_and_globs:
        if not os.path.isdir(base_dir):
            continue
        try:
            entries = sorted(Path(base_dir).glob(pattern))
        except OSError:
            continue
        for conf in entries:
            if not conf.is_file():
                continue
            real_conf = os.path.realpath(str(conf))
            if real_conf in seen_files:
                continue
            seen_files.add(real_conf)
            try:
                content = conf.read_text(errors='replace')
            except OSError:
                continue
            blocks = parse_nginx_server_blocks(content)
            if not blocks:
                continue
            sites.extend(_collect_blocks_to_sites(str(conf), blocks, source, allowed_site_roots, used_ids, warnings, container_id=container_id, mounts=mounts))
    return sites


def probe_container_nginx_sites(all_containers, allowed_site_roots, used_ids, warnings):
    sites = []
    for x in all_containers:
        cfg = x.get('Config', {}) or {}
        name = x.get('Name', '').lstrip('/')
        image = cfg.get('Image', '')
        combined = (name + ' ' + image).lower()
        if 'openresty' not in combined and 'nginx' not in combined:
            continue
        mounts = x.get('Mounts', []) or []
        running = (x.get('State') or {}).get('Status') == 'running' or bool((x.get('State') or {}).get('Running'))
        dump_ok = False
        if running:
            for cmd_bin in ('nginx', 'openresty'):
                try:
                    res = subprocess.run(['docker', 'exec', x['Id'], cmd_bin, '-T'], capture_output=True, text=True, timeout=20)
                    if res.returncode == 0 and res.stdout:
                        sections = parse_nginx_dump(res.stdout)
                        for cfg_file, blocks in sections:
                            sites.extend(_collect_blocks_to_sites(cfg_file, blocks, 'docker-nginx', allowed_site_roots, used_ids, warnings, container_id=x['Id'], mounts=mounts))
                        dump_ok = True
                        break
                except Exception:
                    continue
            if not dump_ok:
                warnings.append(f'容器 {name} 执行 nginx -T 失败或无权限，已降级扫描挂载配置目录')
        else:
            warnings.append(f'容器 {name} 当前未运行，已降级扫描挂载配置目录')

        if not dump_ok:
            scan_dirs = []
            for m in mounts:
                dest = m.get('Destination', '').rstrip('/')
                src = m.get('Source', '')
                if not src or not os.path.isdir(src):
                    continue
                if dest.endswith('/conf.d') or dest.endswith('/vhost') or dest.endswith('/vhosts'):
                    scan_dirs.append((src, '*.conf'))
                elif dest.endswith('/sites-enabled'):
                    scan_dirs.append((src, '*'))
            sites.extend(_scan_conf_files(scan_dirs, 'docker-nginx', allowed_site_roots, used_ids, warnings, container_id=x['Id'], mounts=mounts))
    return sites


def probe_host_nginx_sites(web_bins, allowed_site_roots, used_ids, warnings, fallback_globs=None):
    sites = []
    globs = fallback_globs if fallback_globs is not None else DEFAULT_HOST_NGINX_GLOBS
    dump_ok = False
    dump_error = ''
    for name in ('nginx', 'openresty'):
        binary = (web_bins or {}).get(name)
        if not binary:
            continue
        try:
            res = subprocess.run([binary, '-T'], capture_output=True, text=True, timeout=20)
            if res.returncode == 0 and res.stdout:
                sections = parse_nginx_dump(res.stdout)
                for cfg_file, blocks in sections:
                    sites.extend(_collect_blocks_to_sites(cfg_file, blocks, 'host-nginx', allowed_site_roots, used_ids, warnings))
                dump_ok = True
                break
            dump_error = (res.stderr or res.stdout or f'退出码 {res.returncode}').strip().splitlines()[-1] if (res.stderr or res.stdout) else f'退出码 {res.returncode}'
        except Exception as exc:
            dump_error = str(exc)

    if not dump_ok:
        if web_bins:
            reason = f'（{dump_error[:120]}）' if dump_error else ''
            warnings.append(f'宿主机无法执行 nginx -T{reason}，已降级扫描可读配置文件')
        scanned = _scan_conf_files(globs, 'host-nginx', allowed_site_roots, used_ids, warnings)
        sites.extend(scanned)
    return sites


def probe_manual_sites(manual_sites, allowed_site_roots, used_ids):
    sites = []
    for item in manual_sites or []:
        if not isinstance(item, dict):
            continue
        logical = str(item.get('path') or '').strip()
        if not logical:
            continue
        raw_id = str(item.get('id') or '').strip()
        name = str(item.get('name') or '').strip() or Path(logical).name or 'manual-site'
        domains = [str(d).strip() for d in (item.get('domains') or []) if str(d).strip()]
        sec = evaluate_site_security(logical, 'manual', allowed_site_roots)
        site_id = _allocate_site_id(raw_id or ('manual-' + name), 'manual', logical, used_ids, prefer_exact=bool(raw_id))
        sites.append({
            'id': site_id,
            'name': name,
            'domains': domains,
            'path': logical,
            'realPath': sec['realPath'],
            'allowedRoot': sec['allowedRoot'],
            'link': sec['link'],
            'linkTarget': sec['linkTarget'],
            'primary': '',
            'shared': [],
            'valid': sec['valid'],
            'problem': sec['problem'],
            'source': 'manual',
            'configFile': '',
            'trustStatus': sec['trustStatus'],
        })
    return sites
