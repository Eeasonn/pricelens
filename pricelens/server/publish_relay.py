"""Restricted SSH receiver for an already projected PriceAgent dashboard.

Install together with public_snapshot.py. Its unprivileged account needs no
GitHub credentials and no HTTP listener. stdin and stdout carry data, never code.
"""
from concurrent.futures import ThreadPoolExecutor
import gzip
import io
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import zlib

from public_snapshot import MAX_BYTES, SHA, digest, encoded, inspect_snapshot, require

PARTS = 6
PART_LIMIT = (MAX_BYTES + PARTS - 1) // PARTS


def _unzip(payload):
    require(0 < len(payload) <= MAX_BYTES, '发布包大小异常')
    with gzip.GzipFile(fileobj=io.BytesIO(payload)) as compressed:
        return compressed.read(MAX_BYTES + 1)


def _replace(file, data):
    folder = file.parent
    require(shutil.disk_usage(folder).free >= 256 * 1024 * 1024, '发布端磁盘空间不足')
    with tempfile.NamedTemporaryFile(dir=folder, delete=False) as draft:
        path = Path(draft.name)
        try:
            draft.write(data)
            draft.flush()
            os.fsync(draft.fileno())
        except Exception:
            path.unlink(missing_ok=True)
            raise
    try:
        os.replace(path, file)
    finally:
        path.unlink(missing_ok=True)


def accept(payload, folder, expected=None):
    data = _unzip(payload)
    stats = inspect_snapshot(data, expected)
    folder.mkdir(mode=0o700, parents=True, exist_ok=True)
    file = folder / (stats['sha256'] + '.json.gz')
    _replace(file, gzip.compress(data, compresslevel=5, mtime=0))
    inspect_snapshot(_unzip(file.read_bytes()), stats['sha256'])
    # Limit only our own validated public staging area.
    own = [x for x in folder.glob('*.json.gz') if len(x.name) == 72
           and all(c in '0123456789abcdef' for c in x.name[:64]) and x.is_file()]
    for old in sorted(own, key=lambda x: x.stat().st_mtime_ns, reverse=True)[12:]:
        if old != file:
            old.unlink(missing_ok=True)
    return stats


def receive(request, folder):
    """Fixed slots for one serialized Pages publisher. Never take a path from stdin."""
    if request.startswith(b'\x1f\x8b'):
        return accept(request, folder)  # Original single-file clients.
    header, sep, body = request.partition(b'\n')
    require(sep and len(header) < 96, '请求头异常')
    protocol, op, sha = header.decode('ascii').split(' ')
    require(protocol == 'PA1' and SHA.fullmatch(sha), '发布请求异常')
    slots = [folder / ('.part-' + str(i)) for i in range(PARTS)]
    if op in map(str, range(PARTS)):
        require(0 < len(body) <= PART_LIMIT and digest(body) == sha, '分片校验失败')
        _replace(slots[int(op)], body)
        return {'received': sha}
    require(not body, '发布请求多余内容')
    if op == 'check':
        file = folder / (sha + '.json.gz')
        if file.is_file() and not file.is_symlink():
            try:
                receipt = inspect_snapshot(_unzip(file.read_bytes()), sha)
            except (ValueError, EOFError, OSError, zlib.error):
                pass  # Damaged copy: request a verified replacement.
            else:
                file.touch()
                return receipt
        return {'parts': [digest(p.read_bytes()) if p.is_file() and not p.is_symlink() else '' for p in slots]}
    require(op == 'finish' and all(p.is_file() and not p.is_symlink() and
            0 < p.stat().st_size <= PART_LIMIT for p in slots), '发布分片不完整')
    # Require the sender's digest of the entire uncompressed dashboard before
    # replacing any archive. Incomplete or mixed parts cannot be promoted.
    receipt = accept(b''.join(p.read_bytes() for p in slots), folder, sha)
    for p in slots:
        p.unlink(missing_ok=True)
    return receipt


def stage_remote(data, stats, private):
    """Pinned OpenSSH host alias defined only on the designated publishing machine."""
    config = private / 'ssh_config'
    require(config.is_file() and not config.is_symlink(), '腾讯云发布通道未配置')
    args = ['ssh', '-T', '-F', str(config), '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15',
            '-o', 'ForwardAgent=no', '-o', 'ClearAllForwardings=yes', '-o', 'IdentitiesOnly=yes',
            '-o', 'StrictHostKeyChecking=yes', '-o', 'PasswordAuthentication=no', 'priceagent-publisher']

    def exchange(op, sha, body=b''):
        request = f'PA1 {op} {sha}\n'.encode('ascii') + body
        result = subprocess.run(args, input=request, capture_output=True, timeout=190 if body else 35)
        require(not result.returncode and len(result.stdout) <= 32768, 'receipt')
        return json.loads(result.stdout)

    try:
        expected = stats['sha256']
        require(digest(data) == expected, 'version')
        current = exchange('check', expected)
        if current == stats:
            return
        parts = current.get('parts') if isinstance(current, dict) else None
        require(isinstance(parts, list) and len(parts) == PARTS, 'parts')
        raw = gzip.compress(data, compresslevel=5, mtime=0)
        size = len(raw)
        require(PARTS <= size <= MAX_BYTES, 'size')

        def send(i):
            body = raw[i * size // PARTS:(i + 1) * size // PARTS]
            sha = digest(body)
            if parts[i] != sha:
                require(exchange(i, sha, body) == {'received': sha}, 'part')

        # map() cancels queued work when an earlier result raises. Drain all
        # independent uploads so a retry only needs the parts that failed.
        with ThreadPoolExecutor(max_workers=PARTS) as pool:
            uploads = [pool.submit(send, i) for i in range(PARTS)]
        for upload in uploads:
            upload.result()
        require(exchange('finish', expected) == stats, 'receipt')
    except (ValueError, OSError, subprocess.TimeoutExpired):
        raise ValueError('腾讯云未返回一致的校验结果，未覆盖线上看板') from None


if __name__ == '__main__':
    os.umask(0o077)
    if len(sys.argv) != 1 or os.getenv('SSH_ORIGINAL_COMMAND'):
        sys.exit(2)
    try:
        receipt = receive(sys.stdin.buffer.read(MAX_BYTES + 1), Path.home() / 'staged')
        sys.stdout.buffer.write(encoded(receipt))
    except Exception:
        sys.exit(1)
