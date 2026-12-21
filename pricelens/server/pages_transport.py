"""PriceAgent public data transfer. Only the machine running gh owns its login."""
import gzip
import http.client
import io
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import time
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from public_snapshot import MAX_BYTES, SHA, digest, encoded, inspect_snapshot, require

REPO = 'Eeasonn/pricelens'
SITE = 'https://eeasonn.github.io/pricelens/'
TAG = 'priceagent-dashboard-v1'
WORKFLOW = 'deploy.yml'


class TransferError(RuntimeError):
    """Only safe messages reach the browser."""


def _command(args, body=None, timeout=70):
    gh = shutil.which('gh') or next((p for p in ('/opt/homebrew/bin/gh', '/usr/local/bin/gh')
                                     if os.path.isfile(p)), None)
    if not gh:
        raise TransferError('本机未安装 GitHub CLI，请检查发布环境')
    env = dict(os.environ, GH_PROMPT_DISABLED='1', GH_HOST='github.com', GH_PAGER='cat', GH_REPO=REPO)
    env.pop('GH_DEBUG', None)
    try:
        r = subprocess.run([gh, *args], input=body or b'', capture_output=True, env=env, timeout=timeout)
    except (OSError, subprocess.TimeoutExpired):
        raise TransferError('连接 GitHub 超时，请稍后重试') from None
    if r.returncode:
        if any(code in r.stderr for code in (b'HTTP 401', b'HTTP 403', b'gh auth login')):
            raise TransferError('请检查本机 GitHub 登录状态及仓库发布权限')
        if b'HTTP 404' in r.stderr:
            raise TransferError('GitHub 中没有找到发布资源，请检查仓库及工作流')
        raise TransferError('GitHub 请求未完成，请稍后重试')
    return r.stdout


def api(path, payload=None, binary=False):
    args = ['api', '--hostname', 'github.com', '-H', 'X-GitHub-Api-Version: 2026-03-10']
    if binary:
        args += ['-H', 'Accept: application/octet-stream']
    if payload is not None:
        args += ['--method', 'POST', '--input', '-']
    args += ['repos/' + REPO + ('/' + path if path else '')]
    # GET is safe to retry. Never repeat a dispatch after an ambiguous response.
    for attempt in range(3):
        try:
            raw = _command(args, None if payload is None else encoded(payload))
            return raw if binary else json.loads(raw)
        except (TransferError, ValueError):
            if attempt == 2 or payload is not None:
                raise
            time.sleep(1 + 2 * attempt)


def read_site(filename, limit, missing_ok=False):
    require(filename == 'current.json' or re.fullmatch('[0-9a-f]{64}\\.json', filename), '发布文件名无效')
    base = SITE + 'published/' + filename
    for attempt in range(3):
        try:
            url = base + '?version=' + str(time.time_ns())
            with urlopen(Request(url, headers={'Cache-Control': 'no-cache', 'Accept-Encoding': 'gzip'}),
                         timeout=45) as response:
                require(response.geturl().split('?')[0] == base, '看板地址发生变化')
                source = gzip.GzipFile(fileobj=response) if response.headers.get('Content-Encoding') == 'gzip' else response
                data = source.read(limit + 1)
                require(0 < len(data) <= limit, '线上文件长度异常')
                return data
        except (OSError, http.client.HTTPException, EOFError) as error:
            if missing_ok and isinstance(error, HTTPError) and error.code == 404:
                return None
            if attempt == 2:
                raise TransferError('暂时无法读取 GitHub.io，请检查网络后重试') from None
            time.sleep(1 + attempt)


def current(missing_ok=False):
    raw = read_site('current.json', 32 * 1024, missing_ok)
    if raw is None:
        return None
    result = json.loads(raw)
    require(result.get('v') == 1 and SHA.fullmatch(result.get('sha256', ''))
            and type(result.get('rows')) is int and result['rows'] > 0
            and isinstance(result.get('weeks'), dict) and sum(result['weeks'].values()) == result['rows']
            and result.get('week') == max(result['weeks']) and result['weekRows'] == result['weeks'][result['week']],
            '线上版本信息异常，已停止覆盖')
    return result


def verified(stats):
    sha = stats['sha256']
    data = read_site(sha + '.json', MAX_BYTES)
    require(len(data) == stats['size'] and digest(data) == sha, '看板数据仍在同步，请稍后重新核对')
    return True


def asset_name(sha):
    require(SHA.fullmatch(sha), '发布编号异常')
    return 'dashboard-' + sha + '.json.gz'


def release_assets():
    rel = api('releases/tags/' + TAG)
    require(rel['tag_name'] == TAG and not rel['draft'], '未找到看板发布区')
    assets = rel['assets']
    if len(assets) >= 30:
        # The release detail endpoint may truncate long lists.
        assets = []
        page = 1
        while True:
            batch = api('releases/%d/assets?per_page=100&page=%d' % (rel['id'], page))
            assets.extend(batch)
            if len(batch) < 100:
                break
            page += 1
    return {a['name']: a for a in assets if a['state'] == 'uploaded'}


def fetch_snapshot(sha, assets=None):
    asset = (release_assets() if assets is None else assets).get(asset_name(sha))
    require(asset and 0 < asset['size'] <= MAX_BYTES, '没有可用的已校验看板文件')
    raw = api('releases/assets/%d' % asset['id'], binary=True)
    with gzip.GzipFile(fileobj=io.BytesIO(raw)) as stream:
        data = stream.read(MAX_BYTES + 1)
    return data, inspect_snapshot(data, sha)


def upload(data, sha):
    inspect_snapshot(data, sha)
    name = asset_name(sha)
    if name in release_assets():
        fetch_snapshot(sha)
        return
    with tempfile.TemporaryDirectory(prefix='priceagent-pages-') as tmp:
        path = Path(tmp) / name
        payload = gzip.compress(data, compresslevel=5, mtime=0)
        path.write_bytes(payload)
        for attempt in range(3):
            try:
                _command(['release', 'upload', TAG, str(path), '--repo', REPO], timeout=150)
            except TransferError:
                if attempt == 2:
                    raise
            info = release_assets().get(name)
            if info:
                if info.get('digest') != 'sha256:' + digest(payload):
                    fetch_snapshot(sha)
                return
            time.sleep(2 + attempt)
    raise TransferError('看板文件未上传成功')


def dispatch(sha, expected):
    require(SHA.fullmatch(sha) and SHA.fullmatch(expected), '版本号无效')
    result = api('actions/workflows/' + WORKFLOW + '/dispatches', {
        'ref': 'main', 'inputs': {'snapshot': sha, 'previous': expected},
    })
    run_id = result.get('workflow_run_id')
    require(type(run_id) is int and run_id > 0, 'GitHub 未返回发布任务编号，请稍后核对')
    return run_id


def prevent_loss(before, after):
    # A routine Excel update is incremental. A rollback or intentional mass
    # reduction requires a separate, explicit offline decision.
    require(after['week'] >= before['week'] and all(after['weeks'].get(week, 0) >= count
            for week, count in before['weeks'].items()),
            '有历史周的价格条数减少，已暂停上线。请核对 Excel 是否为完整增量')
