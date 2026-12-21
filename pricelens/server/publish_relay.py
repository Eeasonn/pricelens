"""Restricted SSH receiver for an already projected PriceAgent dashboard.

Install together with public_snapshot.py. Its unprivileged account needs no
GitHub credentials and no HTTP listener. stdin and stdout carry data, never code.
"""
import gzip
import io
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

from public_snapshot import MAX_BYTES, encoded, inspect_snapshot, require


def accept(payload, folder):
    require(0 < len(payload) <= MAX_BYTES, '发布包大小异常')
    with gzip.GzipFile(fileobj=io.BytesIO(payload)) as compressed:
        data = compressed.read(MAX_BYTES + 1)
    stats = inspect_snapshot(data)
    folder.mkdir(mode=0o700, parents=True, exist_ok=True)
    require(shutil.disk_usage(folder).free >= max(256 * 1024 * 1024, len(payload) * 4), '发布端磁盘空间不足')
    file = folder / (stats['sha256'] + '.json.gz')
    with tempfile.NamedTemporaryFile(dir=folder, delete=False) as draft:
        path = Path(draft.name)
        try:
            draft.write(gzip.compress(data, compresslevel=5, mtime=0))
            draft.flush()
            os.fsync(draft.fileno())
        except Exception:
            path.unlink(missing_ok=True)
            raise
    try:
        os.replace(path, file)
        inspect_snapshot(gzip.decompress(file.read_bytes()), stats['sha256'])
    finally:
        path.unlink(missing_ok=True)
    # Limit only our own validated public staging area.
    own = [x for x in folder.glob('*.json.gz') if len(x.name) == 72
           and all(c in '0123456789abcdef' for c in x.name[:64]) and x.is_file()]
    for old in sorted(own, key=lambda x: x.stat().st_mtime_ns, reverse=True)[12:]:
        if old != file:
            old.unlink(missing_ok=True)
    return stats


def stage_remote(data, stats, private):
    """Pinned OpenSSH host alias defined only on the designated publishing machine."""
    config = private / 'ssh_config'
    require(config.is_file() and not config.is_symlink(), '腾讯云发布通道未配置')
    args = ['ssh', '-T', '-F', str(config), '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15',
            '-o', 'ForwardAgent=no', '-o', 'ClearAllForwardings=yes', '-o', 'IdentitiesOnly=yes',
            '-o', 'StrictHostKeyChecking=yes', '-o', 'PasswordAuthentication=no', 'priceagent-publisher']
    try:
        result = subprocess.run(args, input=gzip.compress(data, compresslevel=5, mtime=0),
                                capture_output=True, timeout=150)
        if result.returncode or len(result.stdout) > 32768 or json.loads(result.stdout) != stats:
            raise ValueError('receipt')
    except (ValueError, OSError, subprocess.TimeoutExpired):
        raise ValueError('腾讯云未返回一致的校验结果，未覆盖线上看板') from None


if __name__ == '__main__':
    os.umask(0o077)
    if len(sys.argv) != 1 or os.getenv('SSH_ORIGINAL_COMMAND'):
        sys.exit(2)
    try:
        receipt = accept(sys.stdin.buffer.read(MAX_BYTES + 1), Path.home() / 'staged')
        sys.stdout.buffer.write(encoded(receipt))
    except Exception:
        sys.exit(1)
