"""Build-time Pages assembly. Never accepts paths or shell commands from inputs."""
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import re
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'server'))
import pages_transport as git  # noqa: E402
from public_snapshot import SHA, digest, encoded, inspect_snapshot, require  # noqa: E402
from pages_markets import build_market_index  # noqa: E402

DIST = ROOT / 'dist'
SHELL = 'priceagent-web-'


def ready_shell(folder):
    require((folder / 'index.html').is_file() and (folder / 'prd/index.html').is_file()
            and (folder / 'assets').is_dir() and not (folder / 'published').exists()
            and not any(p.is_symlink() for p in folder.rglob('*')), '网页构建产物不完整或混入数据')


def restore():
    """Only use complete main builds of this exact revision. Expiry triggers full CI."""
    head = os.environ['GITHUB_SHA']
    require(re.fullmatch('[0-9a-f]{40}', head), '应用版本异常')
    name = SHELL + head
    for item in git.api('actions/artifacts?name=' + name)['artifacts']:
        run = item.get('workflow_run') or {}
        if item['expired'] or item['name'] != name or run.get('head_sha') != head or run.get('head_branch') != 'main':
            continue
        record = git.api('actions/runs/%d' % run['id'])
        if (record['path'] != '.github/workflows/' + git.WORKFLOW or record['head_sha'] != head
                or record['conclusion'] != 'success' or record['head_repository']['full_name'].lower() != git.REPO.lower()
                or record['event'] not in ('push', 'workflow_dispatch')):
            continue
        subprocess.run(['gh', 'run', 'download', str(run['id']), '--repo', git.REPO, '--name', name, '--dir', str(DIST)],
                       check=True, timeout=180)
        ready_shell(DIST)
        with open(os.environ['GITHUB_OUTPUT'], 'a') as out:
            print('reused=true', file=out)
        print('Reused checked web build', run['id'])
        return
    print('No current web build. Running all checks.')


def stage(directory, data, old_data=None, old_meta=None):
    ready_shell(directory)
    stats = inspect_snapshot(data)
    sha = stats['sha256']
    published = datetime.now(timezone.utc).isoformat(timespec='seconds')
    if old_meta and old_meta['sha256'] == sha:
        published = old_meta['publishedAt']
    version = dict(stats, v=1, publishedAt=published)
    target = directory / 'published'
    target.mkdir()
    markets = target / 'markets'
    if old_data is not None:
        # A reader can have the preceding manifest cached while Pages switches.
        old_sha = old_meta['sha256']
        old_stats = inspect_snapshot(old_data, old_sha)
        if sha != old_sha:
            (target / (old_sha + '.json')).write_bytes(old_data)
            if old_meta.get('marketIndex'):
                build_market_index(markets, old_data, old_stats)
    (target / (sha + '.json')).write_bytes(data)
    # Inline only the tiny hash directory in the final HTML. Keep current.json small
    # for 15 s polling and the original publishing clients. A cached HTML document
    # can retrieve the authoritative directory by hash after any data-only publish.
    index = build_market_index(markets, data, stats)
    version['marketIndex'] = digest(index)
    home = directory / 'index.html'
    hint = b'<script id="priceagent-markets" type="application/json">' + index + b'</script>'
    home.write_bytes(home.read_bytes().replace(b'</head>', hint + b'\n  </head>', 1))
    (target / 'current.json').write_bytes(encoded(version))
    print('Pages dataset', sha, stats['week'], stats['weekRows'], stats['rows'])


def deploy():
    new = os.getenv('NEXT_SNAPSHOT', '')
    prior = os.getenv('PRIOR_SNAPSHOT', '')
    require((not new and not prior) or (SHA.fullmatch(new) and SHA.fullmatch(prior)), '必须同时指定新旧版本')
    current = git.current(missing_ok=not new)
    assets = git.release_assets()
    if current is None:
        # First migration only. A transient 404 must never reset subsequent weeks.
        names = [n for n in assets if re.fullmatch(r'dashboard-[0-9a-f]{64}\.json\.gz', n)]
        require(len(names) == 1 and not new, '无法核对当前在线版本，保留原网页')
        new = names[0][10:74]
    else:
        require(not prior or current['sha256'] in (prior, new), '有更新版本已上线，本次没有覆盖')
        new = new or current['sha256']
    data, stats = git.fetch_snapshot(new, assets)
    old_data = None
    if current and current['sha256'] != new:
        git.prevent_loss(current, stats)
        old_data, _ = git.fetch_snapshot(current['sha256'], assets)
    require(git.api('commits/main')['sha'] == os.environ['GITHUB_SHA'], '应用已更新，停止过期部署')
    stage(DIST, data, old_data, current)


if __name__ == '__main__':
    require(os.environ.get('GITHUB_REF') == 'refs/heads/main'
            and os.getenv('GITHUB_REPOSITORY', '').lower() == git.REPO.lower(), '只接受正式应用的 main 构建')
    if sys.argv[1:] == ['restore']:
        restore()
    elif sys.argv[1:] == ['stage']:
        deploy()
    else:
        sys.exit(2)
