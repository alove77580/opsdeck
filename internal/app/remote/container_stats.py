# 作者：Lethe；创建日期：2026-10-26。
import json
import re
import subprocess
import time


def byte_size(value):
    match = re.fullmatch(r'\s*([\d.]+)\s*([KMGTPE]?i?B)\s*', value, re.I)
    if not match:
        raise ValueError('无法识别 Docker 用量单位')
    unit = match[2].upper()
    power = 'BKMGTPE'.index(unit[0])
    return float(match[1]) * (1024 if 'I' in unit else 1000) ** power


def sample():
    result = subprocess.run(
        ['docker', 'stats', '--no-stream', '--no-trunc', '--format', '{{json .}}'],
        capture_output=True, text=True, timeout=12, check=True)
    values = {}
    for line in result.stdout.splitlines():
        row = json.loads(line)
        received, sent = row['NetIO'].split('/')
        values[row['ID']] = {
            'id': row['ID'],
            'memory': byte_size(row['MemUsage'].split('/')[0]),
            'cpu': float(row['CPUPerc'].rstrip('%')),
            'received': byte_size(received),
            'sent': byte_size(sent),
        }
    return time.monotonic(), values


def collect():
    # 网络字段是累计流量，必须两次采样求差；不能直接把累计值标成每秒速率。
    before_at, before = sample()
    time.sleep(1)
    after_at, after = sample()
    elapsed = after_at - before_at
    for identifier, row in after.items():
        previous = before.get(identifier)
        for source, target in [('received', 'download'), ('sent', 'upload')]:
            # 容器刚启动或计数器重置时不伪造零速率，下一次采集后恢复显示。
            row[target] = (row[source] - previous[source]) / elapsed if previous and row[source] >= previous[source] else None
            del row[source]
    return list(after.values())


if __name__ == '__main__':
    print(json.dumps(collect(), allow_nan=False))
