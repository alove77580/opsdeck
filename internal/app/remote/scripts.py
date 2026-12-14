# 作者：Lethe；创建日期：2026-10-15。
import sys, os, json, hashlib, stat, tempfile, subprocess, fcntl, uuid, signal, threading

LIMIT = 65536

def emit(message):
    print(json.dumps({'message': message}, ensure_ascii=False), flush=True)

def digest(raw):
    return hashlib.sha256(raw).hexdigest()

def main(p):
    filename = p['path']
    if not filename.startswith('/') or not filename.endswith('.sh') or any(c in filename for c in ['\x00', '\r', '\n']):
        raise ValueError('必须指定绝对路径的 .sh 文件')
    resolved = os.path.realpath(filename)
    if p['action'] == 'bind':
        if not os.path.isdir(os.path.dirname(resolved)):
            raise ValueError('脚本父目录不存在')
        if os.path.lexists(resolved) and not os.path.isfile(resolved):
            raise ValueError('目标不是普通文件')
        print(json.dumps({'path': resolved, 'exists': os.path.isfile(resolved)})); return
    if resolved != filename:
        raise ValueError('脚本真实路径已变化，请重新绑定')
    if p['action'] == 'read':
        exists = os.path.lexists(filename)
        info = os.lstat(filename) if exists else None
        if info and (not stat.S_ISREG(info.st_mode) or info.st_size > LIMIT):
            raise ValueError('只支持不超过 64 KiB 的普通脚本文件')
        raw = open(filename, 'rb').read(LIMIT + 1) if exists else b''
        print(json.dumps({'content': raw.decode('utf-8'), 'revision': digest(raw) if exists else 'missing', 'exists': exists, 'path': filename})); return
    parent = os.path.dirname(filename)
    # 锁文件禁止跟随软链接；编辑与执行共用同一把锁。
    lock_path = os.path.join(parent, '.autoship-script-' + digest(filename.encode())[:20] + '.lock')
    fd = os.open(lock_path, os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, 'w') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        exists = os.path.lexists(filename)
        oldstat = os.lstat(filename) if exists else None
        if oldstat and (not stat.S_ISREG(oldstat.st_mode) or oldstat.st_size > LIMIT):
            raise ValueError('只支持不超过 64 KiB 的普通脚本文件')
        raw = open(filename, 'rb').read(LIMIT + 1) if exists else b''
        revision = digest(raw) if exists else 'missing'
        if p['action'] == 'read':
            print(json.dumps({'content': raw.decode('utf-8'), 'revision': revision, 'exists': exists, 'path': filename})); return
        if p.get('revision') != revision:
            raise ValueError('脚本已被修改，请重新读取后再操作')
        if p['action'] == 'save':
            content = p['content'].replace('\r\n', '\n').encode('utf-8')
            if len(content) > LIMIT or b'\x00' in content:
                raise ValueError('脚本不能包含空字符且不能超过 64 KiB')
            pending, tmp = tempfile.mkstemp(prefix='.autoship-edit-', dir=parent)
            try:
                with os.fdopen(pending, 'wb') as f:
                    f.write(content); f.flush(); os.fsync(f.fileno())
                checked = subprocess.run(['bash', '-n', tmp], capture_output=True, timeout=15)
                if checked.returncode:
                    raise ValueError('Bash 语法检查未通过，请检查脚本')
                backup = ''
                if exists:
                    backup = filename + '.autoship-' + uuid.uuid4().hex + '.bak'
                    with open(backup, 'xb') as f:
                        os.chmod(backup, 0o600); f.write(raw)
                    os.chown(tmp, oldstat.st_uid, oldstat.st_gid)
                    os.chmod(tmp, stat.S_IMODE(oldstat.st_mode))
                else:
                    os.chmod(tmp, 0o700)
                os.replace(tmp, filename)
                print(json.dumps({'revision': digest(content), 'backup': backup, 'exists': True})); return
            finally:
                if os.path.exists(tmp): os.unlink(tmp)
        if p['action'] != 'run' or not exists:
            raise ValueError('脚本不存在或操作无效')
        if subprocess.run(['bash', '-n', filename], capture_output=True, timeout=15).returncode:
            raise ValueError('Bash 语法检查未通过')
        # 保留本次执行的脚本快照；工作目录始终使用原脚本所在目录。
        backup = filename + '.autoship-run-' + uuid.uuid4().hex + '.bak'
        with open(backup, 'xb') as f:
            os.chmod(backup, 0o600); f.write(raw)
        emit('执行脚本：' + filename + '；执行快照：' + backup)
        emit('自定义脚本不提供容器或数据自动回滚；脚本退出码仅表示进程结果')
        proc = subprocess.Popen(['bash', filename] + (p.get('args') or []), cwd=parent,
                                stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                text=True, encoding='utf-8', errors='replace', start_new_session=True)
        # 脚本输出作为消息正文封装，避免应用自身的 JSON 日志被误识别成任务协议。
        def copy_output():
            for line in iter(lambda: proc.stdout.readline(8192), ''):
                emit(line.rstrip('\r\n'))
        reader = threading.Thread(target=copy_output, daemon=True)
        reader.start()
        def stop(signum, frame):
            if proc.poll() is None: os.killpg(proc.pid, signal.SIGTERM)
        signal.signal(signal.SIGHUP, stop); signal.signal(signal.SIGTERM, stop)
        try:
            code = proc.wait(timeout=p['timeout'])
        except subprocess.TimeoutExpired:
            stop(None, None)
            try: proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                pass
            # 父 Shell 退出不代表所有子进程都已退出，超时后再次清理原进程组。
            try: os.killpg(proc.pid, signal.SIGKILL)
            except ProcessLookupError: pass
            proc.wait()
            reader.join(timeout=2)
            raise ValueError('执行已超时并终止进程组；已发生的远程变更需要人工核对')
        reader.join(timeout=5)
        if code:
            raise ValueError('脚本执行失败，退出码：' + str(code))
        emit('脚本已正常退出；请结合健康检查确认业务状态')

try:
    main(json.load(sys.stdin))
except Exception as e:
    emit('脚本操作失败：' + str(e)); sys.exit(1)
