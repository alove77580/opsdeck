# 作者：Lethe；创建日期：2026-10-13。
def cleanup_autoship_images(base, current_image, previous_image, keep, run):
    import json, os, re
    from pathlib import Path
    # 兼容早期无归属标签的镜像：只接受本部署目录中可验证的 Compose 版本记录。
    candidates = set()
    releases = Path(base) / 'releases'
    for folder in releases.iterdir():
        if folder.is_symlink() or not folder.is_dir() or not re.fullmatch(r'[0-9]{8}T[0-9]{6}-[a-f0-9]{16}', folder.name):
            continue
        record = folder / 'compose.json'
        if record.is_symlink() or not record.is_file():
            continue
        try:
            service = json.loads(record.read_text())['services']['autoship']
            tag = 'autoship:' + folder.name.lower()
            if service.get('image') == tag and service.get('container_name') == 'autoship-app' and base + '/data:/data' in service.get('volumes', []):
                candidates.add(tag)
        except (ValueError, KeyError, TypeError):
            continue
    # 使用镜像实际编号排除所有容器引用，包括已停止的容器；不依赖“运行中”状态。
    container_ids = run(['docker', 'ps', '-aq']).split()
    used = set()
    if container_ids:
        used = {c['Image'] for c in json.loads(run(['docker', 'inspect', *container_ids]))}
    listed = [json.loads(line) for line in run(['docker', 'image', 'ls', '--no-trunc', '--format', '{{json .}}']).splitlines() if line.strip()]
    tags = {entry['Repository'] + ':' + entry['Tag']: entry['ID'] for entry in listed}
    available = sorted((tag for tag in candidates if tag in tags and tag != current_image), reverse=True)
    retained = []
    if keep and previous_image in available:
        retained.append(previous_image)
    retained.extend(tag for tag in available if tag not in retained)
    retained = set(retained[:keep])
    removed = 0
    for tag in available:
        if tag in retained or tags[tag] in used or tags[tag] == tags.get(current_image):
            continue
        try:
            # 只删除精确版本标签，不强制删除，也不执行全局 prune。
            run(['docker', 'image', 'rm', tag])
            removed += 1
            print('已清理 OpsDeck 历史镜像：' + tag, flush=True)
        except Exception:
            print('镜像仍被引用或删除失败，已保留：' + tag, flush=True)
    # 仅回收带本工具及本部署目录标签的无标签镜像；其他悬空镜像不处理。
    dangling = run(['docker', 'image', 'ls', '--quiet', '--no-trunc', '--filter', 'dangling=true', '--filter', 'label=io.autoship.manager=true', '--filter', 'label=io.autoship.directory=' + base]).split()
    protected_ids = used | {tags[tag] for tag in retained | {current_image} if tag in tags}
    for identifier in set(dangling) - protected_ids:
        try:
            info = json.loads(run(['docker', 'image', 'inspect', identifier]))[0]
            if info.get('RepoTags') or info.get('RepoDigests'):
                continue
            run(['docker', 'image', 'rm', identifier])
            removed += 1
        except Exception:
            print('本工具悬空镜像未能清理，已保留：' + identifier, flush=True)
    print('镜像清理完成，共清理 ' + str(removed) + ' 项；当前镜像、保留版本和容器引用均未删除。', flush=True)
