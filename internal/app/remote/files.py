# 作者：Lethe；创建日期：2026-10-15。
# SSH 账户权限决定可操作范围；本脚本不提权、不修复权限。
import ctypes
import base64
import hashlib
import contextlib
import datetime
import errno
import json
import os
import re
import signal
import stat
import sys
import uuid
import fcntl


class RequestError(ValueError):
    """可直接返回给调用方的中文业务错误。"""


MAX_INPUT = 16 * 1024 * 1024
MAX_OUTPUT = 16 * 1024 * 1024
MAX_TEXT = 1024 * 1024
MAX_UPLOAD = 8 * 1024 * 1024
MAX_LARGE_UPLOAD = 50 * 1024 ** 3
MAX_CHUNK = 4 * 1024 * 1024
MAX_ENTRIES = 5000
MAX_ITEMS = 20000
MAX_BYTES = 10 * 1024 ** 3
MAX_DEPTH = 128
DIR_FLAGS = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC
STOP_SIGNALS = (signal.SIGHUP, signal.SIGTERM)


def request_stop(signum, frame):
    # 首次信号转为业务异常；忽略重复通知，避免异常展开和临时项清理被打断。
    for item in STOP_SIGNALS:
        signal.signal(item, signal.SIG_IGN)
    raise RequestError('收到断连或终止信号（{}），作业已中断'.format(signum))


@contextlib.contextmanager
def defer_stop():
    # 创建临时项及清理期间延迟信号，保证先登记清理责任再处理中断。
    previous = signal.pthread_sigmask(signal.SIG_BLOCK, STOP_SIGNALS)
    try:
        yield
    finally:
        signal.pthread_sigmask(signal.SIG_SETMASK, previous)


def check_device(parent, info):
    if info.st_dev != os.fstat(parent).st_dev:
        raise RequestError('拒绝跨挂载设备的递归操作，请直接选择挂载内的具体项目')


def valid_text(value):
    if not isinstance(value, str) or any(c in value for c in '\x00\r\n'):
        raise RequestError('路径必须是字符串且不能包含空字符或换行')
    return value


def operation_path(value):
    value = valid_text(value)
    if not os.path.isabs(value):
        raise RequestError('操作路径必须是绝对路径')
    # 保留最终链接本身；先解析父目录，再进行同项和子目录检查。
    value = value.rstrip('/')
    if not value or os.path.basename(value) in ('.', '..'):
        raise RequestError('禁止操作根目录或以点目录结尾的路径')
    parent = os.path.realpath(os.path.dirname(value), strict=True)
    path = os.path.join(parent, os.path.basename(value))
    if path == '/':
        raise RequestError('禁止操作根目录')
    return path


def open_directory(path):
    # 逐层打开真实父目录，拒绝解析完成后被替换的中间软链接。
    fd = os.open('/', DIR_FLAGS)
    try:
        for part in path.split('/'):
            if part:
                child = os.open(part, DIR_FLAGS, dir_fd=fd)
                os.close(fd)
                fd = child
        return fd
    except BaseException:
        os.close(fd)
        raise


def identity(info):
    return info.st_dev, info.st_ino, stat.S_IFMT(info.st_mode)


def checked_open(parent, name, info, directory=False):
    flags = DIR_FLAGS if directory else os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC
    fd = os.open(name, flags, dir_fd=parent)
    if identity(os.fstat(fd)) != identity(info):
        os.close(fd)
        raise RequestError('文件在操作期间发生变化，请刷新后重试')
    return fd


def inspect_tree(parent, name, budget, depth=0):
    if depth > MAX_DEPTH:
        raise RequestError('目录层级超过 128 层限制')
    info = os.stat(name, dir_fd=parent, follow_symlinks=False)
    check_device(parent, info)
    if not (stat.S_ISREG(info.st_mode) or stat.S_ISDIR(info.st_mode) or stat.S_ISLNK(info.st_mode)):
        raise RequestError('拒绝操作特殊文件（设备、管道或套接字等）')
    budget[0] += 1
    budget[1] += info.st_size if stat.S_ISREG(info.st_mode) else 0
    if budget[0] > MAX_ITEMS or budget[1] > MAX_BYTES:
        raise RequestError('作业超过 20000 项或 10 GiB 限制')
    if stat.S_ISDIR(info.st_mode):
        fd = checked_open(parent, name, info, directory=True)
        try:
            with os.scandir(fd) as entries:
                for entry in entries:
                    inspect_tree(fd, entry.name, budget, depth + 1)
        finally:
            os.close(fd)
    return info


def copy_tree(src_fd, src, dst_fd, dst, budget, depth=0):
    if depth > MAX_DEPTH:
        raise RequestError('目录层级超过 128 层限制')
    info = os.stat(src, dir_fd=src_fd, follow_symlinks=False)
    # 执行阶段再次检查，拒绝预检后新出现的跨设备挂载。
    check_device(src_fd, info)
    budget[0] += 1
    if budget[0] > MAX_ITEMS:
        raise RequestError('作业超过 20000 项限制')
    if stat.S_ISLNK(info.st_mode):
        os.symlink(os.readlink(src, dir_fd=src_fd), dst, dir_fd=dst_fd)
    elif stat.S_ISDIR(info.st_mode):
        source = checked_open(src_fd, src, info, directory=True)
        try:
            os.mkdir(dst, 0o700, dir_fd=dst_fd)
            target = os.open(dst, DIR_FLAGS, dir_fd=dst_fd)
            try:
                with os.scandir(source) as entries:
                    for entry in entries:
                        copy_tree(source, entry.name, target, entry.name, budget, depth + 1)
                os.fchmod(target, stat.S_IMODE(info.st_mode))
                os.utime(target, ns=(info.st_atime_ns, info.st_mtime_ns))
            finally:
                os.close(target)
        finally:
            os.close(source)
    elif stat.S_ISREG(info.st_mode):
        source = checked_open(src_fd, src, info)
        try:
            target = os.open(dst, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=dst_fd)
            try:
                while True:
                    data = os.read(source, 1024 * 1024)
                    if not data:
                        break
                    budget[1] += len(data)
                    if budget[1] > MAX_BYTES:
                        raise RequestError('作业超过 10 GiB 限制')
                    view = memoryview(data)
                    while view:
                        written = os.write(target, view)
                        if written <= 0:
                            raise OSError('写入文件失败')
                        view = view[written:]
                os.fchmod(target, stat.S_IMODE(info.st_mode))
                os.utime(target, ns=(info.st_atime_ns, info.st_mtime_ns))
                os.fsync(target)
            finally:
                os.close(target)
        finally:
            os.close(source)
    else:
        raise RequestError('拒绝复制特殊文件')


def remove_tree(parent, name, budget=None, depth=0, cleanup=False):
    info = os.stat(name, dir_fd=parent, follow_symlinks=False)
    check_device(parent, info)
    if not cleanup:
        if depth > MAX_DEPTH or budget[0] >= MAX_ITEMS:
            raise RequestError('删除作业超过项数或层级限制，部分项目可能已删除')
        budget[0] += 1
        budget[1] += info.st_size if stat.S_ISREG(info.st_mode) else 0
        if budget[1] > MAX_BYTES:
            raise RequestError('删除作业超过 10 GiB 限制，部分项目可能已删除')
    if stat.S_ISDIR(info.st_mode):
        if cleanup:
            # 复制可能已经恢复了源目录的只读权限，清理前恢复私有临时项权限。
            os.chmod(name, 0o700, dir_fd=parent, follow_symlinks=False)
        fd = checked_open(parent, name, info, directory=True)
        try:
            if cleanup:
                # 仅清理本次创建的临时目录，恢复其可遍历权限以保证失败清理。
                os.fchmod(fd, 0o700)
            with os.scandir(fd) as entries:
                for entry in entries:
                    remove_tree(fd, entry.name, budget, depth + 1, cleanup)
            if identity(os.stat(name, dir_fd=parent, follow_symlinks=False)) != identity(info):
                raise RequestError('删除目标发生变化，请刷新后重试')
            os.rmdir(name, dir_fd=parent)
        finally:
            os.close(fd)
    elif stat.S_ISREG(info.st_mode) or stat.S_ISLNK(info.st_mode):
        os.unlink(name, dir_fd=parent)
    else:
        raise RequestError('拒绝删除特殊文件')


def rename_no_replace(src_fd, src, dst_fd, dst):
    # 不降级为会覆盖目标的 rename，也不在跨文件系统时复制后删除。
    libc = ctypes.CDLL(None, use_errno=True)
    rename = getattr(libc, 'renameat2', None)
    if rename is None:
        raise RequestError('系统缺少 renameat2，无法保证目标不被覆盖')
    rename.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint]
    rename.restype = ctypes.c_int
    if rename(src_fd, os.fsencode(src), dst_fd, os.fsencode(dst), 1) != 0:
        code = ctypes.get_errno()
        if code == errno.EXDEV:
            raise RequestError('不支持跨文件系统移动，请显式复制并确认后删除源文件')
        if code in (errno.ENOSYS, errno.EINVAL, errno.EOPNOTSUPP):
            raise RequestError('系统或文件系统不支持无覆盖发布')
        raise OSError(code, os.strerror(code))


def list_directory(value):
    value = valid_text(value)
    home = os.path.expanduser('~')
    if value == '~':
        value = home
    elif value.startswith('~/'):
        value = os.path.join(home, value[2:])
    elif not os.path.isabs(value):
        value = os.path.join(home, value)
    path = os.path.realpath(value, strict=True)
    fd = open_directory(path)
    result = []
    try:
        with os.scandir(fd) as entries:
            for entry in entries:
                if len(result) >= MAX_ENTRIES:
                    raise RequestError('目录超过 5000 项，请选择更小的目录')
                info = entry.stat(follow_symlinks=False)
                directory = stat.S_ISDIR(info.st_mode)
                if stat.S_ISLNK(info.st_mode):
                    try:
                        directory = entry.is_dir(follow_symlinks=True)
                    except OSError:
                        directory = False
                result.append({'name': entry.name, 'path': os.path.join(path, entry.name),
                               'directory': directory, 'symlink': stat.S_ISLNK(info.st_mode),
                               'size': info.st_size,
                               'modified': datetime.datetime.fromtimestamp(info.st_mtime, datetime.timezone.utc).isoformat(),
                               'mode': format(stat.S_IMODE(info.st_mode), '04o'),
                               'uid': info.st_uid, 'gid': info.st_gid})
    finally:
        os.close(fd)
    result.sort(key=lambda item: (not item['directory'], item['name']))
    return {'path': path, 'parent': os.path.dirname(path), 'entries': result}


def file_revision(info, data):
    return '{}:{}:{}:{}:{}'.format(info.st_dev, info.st_ino, info.st_mtime_ns, info.st_ctime_ns, hashlib.sha256(data).hexdigest())


def text_content(parent, name):
    info = os.stat(name, dir_fd=parent, follow_symlinks=False)
    if not stat.S_ISREG(info.st_mode):
        raise RequestError('仅支持查看和编辑普通文件，符号链接及特殊文件不可编辑')
    if info.st_size > MAX_TEXT:
        raise RequestError('仅支持查看和编辑不超过 1 MiB 的 UTF-8 文本文件')
    fd = checked_open(parent, name, info)
    with os.fdopen(fd, 'rb') as stream:
        data = stream.read(MAX_TEXT + 1)
        latest = os.fstat(stream.fileno())
    if len(data) > MAX_TEXT or file_revision(info, data) != file_revision(latest, data):
        raise RequestError('文件过大或读取期间发生变化，请重试')
    try:
        text = data.decode('utf-8')
    except UnicodeError:
        raise RequestError('文件不是 UTF-8 文本，无法查看或编辑') from None
    if any(ord(char) < 32 and char not in '\t\r\n' for char in text):
        raise RequestError('文件包含二进制控制字符，无法查看或编辑')
    return info, data, text


def content_operation(request):
    action = request['action']
    path = operation_path(request.get('path'))
    parent = open_directory(os.path.dirname(path))
    name = os.path.basename(path)
    temporary = '.autoship-file-' + uuid.uuid4().hex
    created = False
    try:
        if action in ('read', 'write'):
            info, original, text = text_content(parent, name)
            revision = file_revision(info, original)
            if action == 'read':
                return {'path': path, 'content': text, 'revision': revision}
            if request.get('revision') != revision:
                raise RequestError('文件已被外部修改，请重新打开后再保存；编辑内容仍保留在窗口中')
        content = request.get('content', '')
        if not isinstance(content, str):
            raise RequestError('文件内容必须是字符串')
        if action == 'upload':
            try:
                data = base64.b64decode(content, validate=True)
            except ValueError:
                raise RequestError('上传内容不是有效的 Base64 数据') from None
            if len(data) > MAX_UPLOAD:
                raise RequestError('上传文件不能超过 8 MiB')
        else:
            data = content.encode('utf-8')
            if len(data) > MAX_TEXT or any(ord(c) < 32 and c not in '\t\r\n' for c in content):
                raise RequestError('文件内容必须为不超过 1 MiB 的 UTF-8 文本')
        # 先写入私有临时文件，完成后发布；新建与上传始终禁止覆盖。
        with defer_stop():
            fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=parent)
            created = True
        with os.fdopen(fd, 'wb') as stream:
            stream.write(data)
            stream.flush()
            if action == 'write':
                target_info = os.fstat(stream.fileno())
                if (target_info.st_uid, target_info.st_gid) != (info.st_uid, info.st_gid):
                    os.fchown(stream.fileno(), info.st_uid, info.st_gid)
                os.fchmod(stream.fileno(), stat.S_IMODE(info.st_mode))
            os.fsync(stream.fileno())
        backup = None
        if action == 'write':
            latest, latest_data, _ = text_content(parent, name)
            if file_revision(latest, latest_data) != revision:
                raise RequestError('文件已被外部修改，请重新打开后再保存')
            backup = '.' + name + '.autoship-backup-' + uuid.uuid4().hex
            # 使用已核对的原始字节备份，备份不放宽原文件的访问权限。
            backup_fd = os.open(backup, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=parent)
            with os.fdopen(backup_fd, 'wb') as stream:
                stream.write(original)
                stream.flush()
                os.fsync(stream.fileno())
            latest, latest_data, _ = text_content(parent, name)
            if file_revision(latest, latest_data) != revision:
                raise RequestError('文件已被外部修改，已停止保存')
            os.replace(temporary, name, src_dir_fd=parent, dst_dir_fd=parent)
        else:
            rename_no_replace(parent, temporary, parent, name)
        created = False
        return {'path': path, 'backup': os.path.join(os.path.dirname(path), backup) if backup else None}
    finally:
        with defer_stop():
            if created:
                os.unlink(temporary, dir_fd=parent)
            os.close(parent)


def upload_revision(info):
    # 大文件使用文件身份及纳秒时间核对版本，避免为了预检读取整个文件。
    return '{}:{}:{}:{}:{}'.format(info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns)


def upload_target(parent, name):
    try:
        info = os.stat(name, dir_fd=parent, follow_symlinks=False)
    except FileNotFoundError:
        return None
    if not stat.S_ISREG(info.st_mode):
        raise RequestError('同名目标为目录、符号链接或特殊文件，不能覆盖')
    return info


def chunk_upload(request):
    action = request['action']
    path = operation_path(request.get('path'))
    parent = open_directory(os.path.dirname(path))
    upload_id = request.get('uploadId', '')
    size, offset = request.get('size'), request.get('offset', 0)
    staging = None
    target_name = os.path.basename(path)
    backup = None
    try:
        if type(size) is not int or not 0 <= size <= MAX_LARGE_UPLOAD:
            raise RequestError('单个文件不能超过 50 GiB')
        if type(offset) is not int or not 0 <= offset <= size:
            raise RequestError('上传位置无效')
        if action == 'upload-start':
            target = upload_target(parent, target_name)
            revision = upload_revision(target) if target else ''
            if target and request.get('overwrite') is not True:
                return {'conflict': True, 'revision': revision}
            if request.get('overwrite') is True and (not target or request.get('revision') != revision):
                raise RequestError('目标文件在确认期间发生变化，请重新上传并确认覆盖')
            space = os.fstatvfs(parent)
            if space.f_bavail * space.f_frsize < size:
                raise RequestError('目标磁盘剩余空间不足')
            upload_id = uuid.uuid4().hex
        if not re.fullmatch(r'[0-9a-f]{32}', upload_id):
            raise RequestError('上传编号无效')
        name = '.autoship-upload-' + upload_id
        if action == 'upload-start':
            os.mkdir(name, 0o700, dir_fd=parent)
        staging = os.open(name, DIR_FLAGS, dir_fd=parent)
        if action == 'upload-start':
            with os.fdopen(os.open('meta', os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=staging), 'w') as stream:
                json.dump({'path': path, 'size': size, 'revision': revision}, stream)
            os.close(os.open('data', os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=staging))
            return {'uploadId': upload_id}
        # 元数据锁覆盖定位、写入及提交，重复或乱序分块必须失败。
        with os.fdopen(os.open('meta', os.O_RDONLY | os.O_NOFOLLOW, dir_fd=staging), 'r') as meta:
            fcntl.flock(meta, fcntl.LOCK_EX)
            metadata = json.load(meta)
            if metadata.get('path') != path or metadata.get('size') != size:
                raise RequestError('上传目标或文件大小与开始时不一致')
            if action == 'upload-abort':
                os.unlink('data', dir_fd=staging)
            else:
                with os.fdopen(os.open('data', os.O_RDWR | os.O_NOFOLLOW, dir_fd=staging), 'r+b') as stream:
                    info = os.fstat(stream.fileno())
                    if not stat.S_ISREG(info.st_mode) or info.st_size != offset:
                        raise RequestError('分块位置不一致，请重新上传')
                    if action == 'upload-chunk':
                        data = base64.b64decode(request.get('content', ''), validate=True)
                        if not data or len(data) > MAX_CHUNK or offset + len(data) > size:
                            raise RequestError('上传分块无效或超过 4 MiB')
                        stream.seek(offset)
                        stream.write(data)
                        return {'offset': offset + len(data)}
                    if offset != size:
                        raise RequestError('文件尚未完整上传，不能提交')
                    revision = metadata.get('revision', '')
                    if revision:
                        target = upload_target(parent, target_name)
                        if not target or upload_revision(target) != revision:
                            raise RequestError('原文件在上传期间发生变化，已停止覆盖，请重新确认')
                        if (info.st_uid, info.st_gid) != (target.st_uid, target.st_gid):
                            os.fchown(stream.fileno(), target.st_uid, target.st_gid)
                        os.fchmod(stream.fileno(), stat.S_IMODE(target.st_mode))
                    os.fsync(stream.fileno())
                if revision:
                    latest = upload_target(parent, target_name)
                    if not latest or upload_revision(latest) != revision:
                        raise RequestError('原文件在上传期间发生变化，已停止覆盖')
                    # 同目录硬链接保留旧内容，不额外复制整份大文件。
                    backup = '.autoship-backup-' + uuid.uuid4().hex
                    os.link(target_name, backup, src_dir_fd=parent, dst_dir_fd=parent, follow_symlinks=False)
                    saved = upload_target(parent, backup)
                    current = upload_target(parent, target_name)
                    if not saved or not current or (saved.st_dev, saved.st_ino, saved.st_size, saved.st_mtime_ns) != (target.st_dev, target.st_ino, target.st_size, target.st_mtime_ns) or upload_revision(current) != upload_revision(saved):
                        raise RequestError('备份期间原文件发生变化，已停止覆盖')
                    os.replace('data', target_name, src_dir_fd=staging, dst_dir_fd=parent)
                else:
                    rename_no_replace(staging, 'data', parent, target_name)
            os.unlink('meta', dir_fd=staging)
            os.rmdir(name, dir_fd=parent)
            return {'path': path, 'backup': os.path.join(os.path.dirname(path), backup) if backup else None}
    finally:
        if staging is not None:
            os.close(staging)
        os.close(parent)


def main(request):
    if not isinstance(request, dict):
        raise RequestError('输入必须是 JSON 对象')
    action = request.get('action')
    if action in ('upload-start', 'upload-chunk', 'upload-finish', 'upload-abort'):
        return chunk_upload(request)
    if action in ('read', 'write', 'create', 'upload'):
        return content_operation(request)
    if action == 'list':
        return list_directory(request.get('path', ''))
    if action == 'cwd':
        pid = request.get('pid')
        if isinstance(pid, bool) or not isinstance(pid, int) or pid <= 0 or pid > 2147483647:
            raise RequestError('pid 必须是后端提供的终端 Shell 正整数 PID')
        path = os.readlink('/proc/{}/cwd'.format(pid))
        if not os.path.isabs(path) or path.endswith(' (deleted)'):
            raise RequestError('终端当前目录已删除或不可用')
        return {'path': os.path.realpath(path, strict=True)}
    if action not in ('copy', 'move', 'rename', 'delete', 'chmod', 'mkdir'):
        raise RequestError('不支持的文件管理操作')
    paired = action in ('copy', 'move', 'rename')
    path = operation_path(request.get('source') if paired else request.get('path'))
    destination = operation_path(request.get('destination')) if paired else None
    mode = None
    if action == 'chmod':
        mode = request.get('mode')
        if not isinstance(mode, str) or not re.fullmatch(r'[0-7]{3,4}', mode):
            raise RequestError('mode 必须是三位或四位八进制字符串')
        mode = int(mode, 8)
    parent = open_directory(os.path.dirname(path))
    target_parent = None
    name = os.path.basename(path)
    try:
        if action == 'mkdir':
            os.mkdir(name, 0o777, dir_fd=parent)
        elif action == 'chmod':
            info = os.stat(name, dir_fd=parent, follow_symlinks=False)
            if not (stat.S_ISREG(info.st_mode) or stat.S_ISDIR(info.st_mode)):
                raise RequestError('chmod 拒绝符号链接及特殊文件')
            # O_PATH 无需目标读取权限，允许账户所有者修改 mode 000 项。
            fd = os.open(name, os.O_PATH | os.O_NOFOLLOW | os.O_CLOEXEC, dir_fd=parent)
            try:
                if identity(os.fstat(fd)) != identity(info):
                    raise RequestError('文件在操作期间发生变化，请刷新后重试')
                # 此处有意跟随内核描述符链接，固定已核对的 inode，不重新解析原路径。
                os.chmod('/proc/self/fd/{}'.format(fd), mode)
            finally:
                os.close(fd)
        elif action == 'delete':
            inspect_tree(parent, name, [0, 0])
            remove_tree(parent, name, [0, 0])
        else:
            info = inspect_tree(parent, name, [0, 0])
            if path == destination or (stat.S_ISDIR(info.st_mode) and destination.startswith(path + '/')):
                raise RequestError('禁止复制或移动到自身及其子目录')
            target_parent = open_directory(os.path.dirname(destination))
            target = os.path.basename(destination)
            try:
                existing = os.stat(target, dir_fd=target_parent, follow_symlinks=False)
            except FileNotFoundError:
                existing = None
            if existing is not None:
                raise RequestError('目标已存在，禁止覆盖')
            if action == 'copy':
                # 临时目录紧邻目标，私有权限防止他人替换其中的发布项。
                temporary = '.autoship-copy-' + uuid.uuid4().hex
                temporary_fd = None
                temporary_created = False
                try:
                    with defer_stop():
                        os.mkdir(temporary, 0o700, dir_fd=target_parent)
                        temporary_created = True
                        temporary_fd = os.open(temporary, DIR_FLAGS, dir_fd=target_parent)
                    copy_tree(parent, name, temporary_fd, 'payload', [0, 0])
                    rename_no_replace(temporary_fd, 'payload', target_parent, target)
                finally:
                    with defer_stop():
                        try:
                            if temporary_fd is not None:
                                # 目录可能已按源权限设为不可读，只对私有临时项恢复权限。
                                try:
                                    pending = os.stat('payload', dir_fd=temporary_fd, follow_symlinks=False)
                                except FileNotFoundError:
                                    pending = None
                                if pending is not None:
                                    if stat.S_ISDIR(pending.st_mode):
                                        os.chmod('payload', 0o700, dir_fd=temporary_fd, follow_symlinks=False)
                                    remove_tree(temporary_fd, 'payload', cleanup=True)
                        finally:
                            if temporary_fd is not None:
                                os.close(temporary_fd)
                            if temporary_created:
                                os.rmdir(temporary, dir_fd=target_parent)
            else:
                if identity(os.stat(name, dir_fd=parent, follow_symlinks=False)) != identity(info):
                    raise RequestError('源文件发生变化，请刷新后重试')
                rename_no_replace(parent, name, target_parent, target)
        result = {'path': destination or path}
        if action == 'chmod':
            result['mode'] = format(mode, '04o')
        return result
    finally:
        if target_parent is not None:
            os.close(target_parent)
        os.close(parent)


def error_message(exc):
    if isinstance(exc, PermissionError):
        return '权限不足，请检查 SSH 账户权限；未执行提权或自动修复'
    if isinstance(exc, FileNotFoundError):
        return '路径或终端进程不存在'
    if isinstance(exc, FileExistsError):
        return '目标已存在，禁止覆盖'
    if isinstance(exc, NotADirectoryError):
        return '父路径或浏览路径不是目录'
    if isinstance(exc, RequestError):
        return str(exc)
    if isinstance(exc, RecursionError):
        return '目录层级过深'
    if isinstance(exc, (ValueError, UnicodeError)):
        return '文件属性或输入参数无效，请刷新后重试'
    if isinstance(exc, OSError):
        return '文件操作失败（系统错误码 {}），操作可能未全部完成'.format(exc.errno)
    return '文件操作失败，请检查输入及文件状态'


def run():
    status = 0
    try:
        for item in STOP_SIGNALS:
            signal.signal(item, request_stop)
        raw = sys.stdin.buffer.read(MAX_INPUT + 1)
        if len(raw) > MAX_INPUT:
            raise RequestError('输入超过 16 MiB 限制')
        try:
            request = json.loads(raw.decode('utf-8'))
        except (ValueError, UnicodeError):
            raise RequestError('输入不是有效的 UTF-8 JSON') from None
        response = main(request)
        output = json.dumps(response, ensure_ascii=True, separators=(',', ':')).encode('ascii')
        if len(output) > MAX_OUTPUT:
            raise RequestError('响应超过 16 MiB 限制，请选择更小的目录')
    except Exception as exc:
        status = 1
        output = json.dumps({'error': error_message(exc)}, ensure_ascii=True).encode('ascii')
    sys.stdout.buffer.write(output + b'\n')
    sys.stdout.buffer.flush()
    return status


if __name__ == '__main__':
    sys.exit(run())
