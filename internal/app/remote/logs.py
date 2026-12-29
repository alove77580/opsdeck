# 作者：Lethe；创建日期：2026-10-12。
import os, sys, json, subprocess
p = json.load(sys.stdin)
x = json.loads(subprocess.check_output(['docker', 'inspect', p['container']], text=True))[0]
once = str(p.get('once') or '') == '1'
try:
    tail = str(max(1, min(1000, int(p.get('tail') or 150))))
except Exception:
    tail = '150'
print('【日志来源】容器：' + x.get('Name', '').lstrip('/') + '；编号：' + x['Id'][:12] + '；启动时间：' + x.get('State', {}).get('StartedAt', '未知'), flush=True)
if p.get('file'):
    roots = [m['Source'] for m in x.get('Mounts', []) if m.get('Type') == 'bind' and m.get('Destination', '').rstrip('/').endswith('/logs')]
    chosen = os.path.realpath(p['file'])
    if not any(chosen.startswith(os.path.realpath(r).rstrip('/') + '/') for r in roots) or not os.path.isfile(chosen) or chosen.endswith('.gz'):
        raise RuntimeError('仅允许读取该容器日志挂载目录中的文本文件')
    cmd = ['tail', '-n', tail, '--', chosen] if once else ['tail', '-n', tail, '-F', '--', chosen]
    os.execvp('tail', cmd)
else:
    # 单次连接固定到已核对的编号；断线重连后按名称重新发现，避免显示来源与输出不一致。
    cmd = ['docker', 'logs', '--tail', tail, '--timestamps', x['Id']] if once else ['docker', 'logs', '--tail', tail, '--timestamps', '--follow', x['Id']]
    os.execvp('docker', cmd)
