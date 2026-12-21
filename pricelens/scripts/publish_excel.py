"""The operator's Mac launcher. Cloud processing is separate from the workbench."""
import argparse
from contextlib import contextmanager
from datetime import datetime, timezone
import gzip
import io
import json
import os
from pathlib import Path
import ssl
import subprocess
import sys
import tempfile
import time

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'server'))
import cloud_channel as channel  # noqa: E402
import pages_transport as github  # noqa: E402
from public_snapshot import MAX_BYTES, digest, encoded, inspect_snapshot, require  # noqa: E402

HOME = Path.home() / '.local/state/priceagent/administrator-v1'


def applescript(source, *args):
    # Workbook names, validation messages and all untrusted text are arguments, never script.
    cmd = ['/usr/bin/osascript', '-', *args]
    result = subprocess.run(cmd, input=('on run argv\n' + source + '\nend run\n').encode(), capture_output=True)
    if result.returncode and b'(-128)' in result.stderr:
        return ''
    require(result.returncode == 0, '无法打开系统文件选择窗口，请重新打开导入工具')
    return result.stdout.decode().rstrip('\n')


def choose_file():
    return applescript('''
        set chosen to choose file with prompt "选择要导入腾讯云的看板价格表" of type {"xlsx", "org.openxmlformats.spreadsheetml.sheet"}
        return POSIX path of chosen''')


def approve(message):
    result = applescript('''
        set response to display dialog (item 1 of argv) with title "PriceAgent · 腾讯云已校验" buttons {"取消", "发布到 GitHub.io"} default button 2 cancel button 1
        return button returned of response''', message)
    return result == '发布到 GitHub.io'


def notify(message):
    applescript('display dialog (item 1 of argv) with title "PriceAgent" buttons {"好"} default button 1', message)


def _now():
    return datetime.now(timezone.utc).isoformat(timespec='seconds')


def _record(path, state):
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as draft:
        tmp = Path(draft.name)
        draft.write(encoded(state))
        draft.flush()
        os.fsync(draft.fileno())
    try:
        os.replace(tmp, path)
    finally:
        tmp.unlink(missing_ok=True)


@contextmanager
def _exclusive(home):
    import fcntl
    with (home / 'operator.lock').open('a') as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise ValueError('上一批仍在发布，请等待该窗口显示结果') from None
        yield


def exchange(action, sha, payload=b''):
    endpoint = json.loads((HOME / 'endpoint.json').read_bytes())
    address = endpoint['ip'], int(endpoint['port'])
    return channel.exchange(HOME, address, {'action': action, 'version': sha}, payload)


def _assert_current(sha):
    require(github.current()['sha256'] == sha, '有更新的价格已经上线，请重新选择文件并核对差异')


def _fetch(stats):
    info, body = exchange('fetch', stats['sha256'])
    with gzip.GzipFile(fileobj=io.BytesIO(body)) as src:
        content = src.read(MAX_BYTES + 1)
    actual = inspect_snapshot(content, stats['sha256'])
    require(actual == stats == info['stats'], '云端返回的数据与刚确认的版本不一致，未发布')
    return content


def _complete(state, receipt):
    end = time.monotonic() + 45 * 60
    run = state['runId']
    expected = state['stats']['sha256']
    while time.monotonic() < end:
        try:
            record = github.api('actions/runs/%d' % run)
        except github.TransferError:
            time.sleep(7)
            continue
        if record['status'] == 'completed':
            if record['conclusion'] != 'success':
                state.update(phase='failed', checked=_now())
                _record(receipt, state)
                raise ValueError('发布没有通过，请重新检查在线版本后再导入')
            break
        time.sleep(5)
    else:
        raise ValueError('GitHub 仍在处理。重新打开工具可继续核对，无须重新导入。')
    for _ in range(35):
        try:
            live = github.current()
            if live['sha256'] == expected and github.verified(state['stats']):
                state.update(phase='published', checked=_now(), publishedAt=live['publishedAt'])
                _record(receipt, state)
                return f"已核对 GitHub.io，线上共 {live['rows']:,} 条价格。\n{github.SITE}"
            if live['sha256'] not in (state['source'], expected):
                state.update(phase='superseded', checked=_now())
                _record(receipt, state)
                raise github.TransferError('已有一个更新的发布')
        except (github.TransferError, ValueError):
            if state['phase'] == 'superseded':
                raise ValueError('线上已有更新的版本，请重新选择文件并核对差异') from None
        time.sleep(5)
    raise ValueError('GitHub 已完成部署，仍在等待网页同步。重新打开工具可继续核对。')


def _message(summary):
    weeks = summary['weeks']
    period = weeks[0] if len(weeks) == 1 else weeks[0] + ' 至 ' + weeks[-1]
    text = (f"{period}　{len(summary['countries'])} 个国家或地区\n"
            f"新增 {summary['new']:,} 条　更正 {summary['update']:,} 条　已存在 {summary['unchanged']:,} 条")
    if summary['corrections']:
        examples = [f"第 {r['line']} 行 {'、'.join(r['fields'])}" for r in summary['corrections'][:3]]
        text += '\n\n' + '\n'.join(examples)
    return text


def _run(file, dry, receipt, confirm):
    before = github.current()
    sha = before['sha256']
    if file is None:
        info, _ = exchange('status', sha)
        require(all(before.get(k) == v for k, v in info['stats'].items()) and github.verified(info['stats']),
                '云端数据与 GitHub.io 不一致，未发布')
        return f"腾讯云和 GitHub.io 一致，最新 {before['week'][:4]}W{before['week'][4:]}，共 {before['rows']:,} 条价格。"
    require(file.suffix.lower() == '.xlsx' and file.is_file() and not file.name.startswith('~$'),
            '请选择一份看板价格表 .xlsx 文件')
    require(0 < file.stat().st_size <= channel.BODY_LIMIT, '请检查文件大小，单次最多 48 MB')
    workbook = file.read_bytes()
    print('正在腾讯云校验 Excel，原文件不会上传到 GitHub。', flush=True)
    info, _ = exchange('validate' if dry else 'prepare', sha, workbook)
    require(info['source'] == sha and info['workbook'] == digest(workbook), '云端校验对象与所选文件不同')
    stats, summary = info['stats'], info['summary']
    github.prevent_loss(before, stats)
    require(summary['error'] == 0 and stats['rows'] == before['rows'] + summary['new']
            and summary['rows'] == sum(summary[k] for k in ('new', 'update', 'unchanged')),
            '导入条数不一致，已暂停发布')
    message = _message(summary)
    if dry:
        return message + '\n仅校验，未发布。'
    state = dict(info, started=_now(), phase='prepared')
    _record(receipt, state)
    if stats['sha256'] == sha:
        require(not summary['new'] and not summary['update'], '线上版本号没有变化，请核对文件')
        _assert_current(sha)
        require(github.verified(stats), '在线价格校验失败')
        _record(receipt, dict(state, phase='unchanged', checked=_now()))
        return message + '\n线上数据一致，无需再次发布。'
    if not confirm(message + '\n\n发布后，所有能打开原网址的人都能看到这些价格。'):
        _record(receipt, dict(state, phase='cancelled'))
        return '已取消发布，线上版本保持不变。'
    print('已确认。正在核对腾讯云生成的看板并发布到 GitHub.io。', flush=True)
    content = _fetch(stats)
    _assert_current(sha)
    github.upload(content, stats['sha256'])
    _assert_current(sha)
    run = github.dispatch(stats['sha256'], sha)
    state.update(phase='deploying', runId=run)
    _record(receipt, state)
    print(f'发布进度 https://github.com/{github.REPO}/actions/runs/{run}', flush=True)
    return message + '\n' + _complete(state, receipt)


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser(description='PriceAgent 云端导入与发布')
    parser.add_argument('file', type=Path, nargs='?')
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument('--check', action='store_true', help='仅核对线上与云端版本')
    mode.add_argument('--validate', action='store_true', help='仅验证指定工作簿，不保存、不发布')
    args = parser.parse_args()
    quiet = args.check or args.validate
    try:
        require(not args.check or not args.file, '核对版本时无须传文件')
        require(not args.validate or args.file, '需要提供一份工作簿')
        key = HOME / 'operator.key'
        require(HOME.is_dir() and not HOME.is_symlink() and key.is_file() and not key.is_symlink()
                and key.stat().st_uid == os.getuid() and not (key.stat().st_mode & 0o077),
                '请在已配置管理员证书的 Mac 上打开此工具')
        with _exclusive(HOME):
            repo = github.api('')
            require(repo.get('full_name') == github.REPO and repo.get('permissions', {}).get('admin') is True,
                    '需要本机管理员的 GitHub 登录权限')
            history = HOME / 'receipts'
            history.mkdir(mode=0o700, exist_ok=True)
            last = max(history.glob('*.json'), default=None) if not quiet else None
            previous = json.loads(last.read_bytes()) if last else {}
            if previous.get('phase') == 'deploying':
                print('正在核对上一次的发布结果，无须重复导入。', flush=True)
                result = _complete(previous, last)
            else:
                file = args.file
                if not quiet and not file:
                    name = choose_file()
                    if not name:
                        return 0
                    file = Path(name)
                result = _run(file, quiet, history / (str(time.time_ns()) + '.json'), approve)
        print(result, flush=True)
        if not quiet:
            notify(result)
        return 0
    except (OSError, EOFError, ValueError, KeyError, TypeError, github.TransferError) as exc:
        if isinstance(exc, ssl.SSLError):
            message = '没有通过腾讯云的双向身份验证，请检查管理员证书和系统时间。'
        elif isinstance(exc, (OSError, EOFError)):
            message = '无法完整读取文件或连接腾讯云，请检查文件及网络后重试。'
        elif isinstance(exc, (github.TransferError, ValueError)):
            message = str(exc)[:700]
        else:
            message = '发布记录不完整，请核对线上版本。'
        print(message, file=sys.stderr)
        if not quiet:
            notify(message)
        return 1


if __name__ == '__main__':
    raise SystemExit(main())
