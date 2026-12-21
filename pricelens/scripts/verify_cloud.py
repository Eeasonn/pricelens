"""Read a permitted public release and compare the independent receiver's receipt.

This job runs independently of the UI build. No dependency install, writable
GitHub token, cloud account credential or operational workbook is needed.
"""
import base64
import ipaddress
import json
import os
from pathlib import Path
import re
import sys
import tempfile
import time

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'server'))
import pages_transport as git  # noqa: E402
from public_snapshot import SHA, require  # noqa: E402
from publish_relay import stage_remote  # noqa: E402


def prepare(folder, secret):
    """Accept fixed fields only. Never interpret the environment as SSH config."""
    try:
        config = json.loads(base64.b64decode(secret, validate=True))
        address = ipaddress.IPv4Address(config['address'])
        host_key = config['host_key']
        key = base64.b64decode(config['identity'], validate=True)
        if not (address.is_global and re.fullmatch(r'ssh-ed25519 [a-zA-Z0-9+=/]{68}', host_key)
                and key.startswith(b'-----BEGIN OPENSSH PRIVATE KEY-----\n')
                and key.rstrip().endswith(b'-----END OPENSSH PRIVATE KEY-----')):
            raise ValueError()
    except (KeyError, TypeError, ValueError):
        raise ValueError('Invalid restricted receiver configuration') from None
    for name, data in [('key', key), ('known_hosts', f'{address} {host_key}\n'.encode())]:
        with (folder / name).open('xb') as f:
            os.fchmod(f.fileno(), 0o600)
            f.write(data)
    (folder / 'ssh_config').write_text(
        'Host priceagent-publisher\n'
        f'  HostName {address}\n'
        '  User priceagent-publisher\n'
        f'  IdentityFile "{folder}/key"\n'
        f'  UserKnownHostsFile "{folder}/known_hosts"\n'
        '  GlobalKnownHostsFile /dev/null\n'
        '  HostKeyAlgorithms ssh-ed25519\n'
        '  UpdateHostKeys no\n'
        '  IdentityAgent none\n'
        '  ServerAliveInterval 10\n'
        '  ServerAliveCountMax 3\n'
    )


def verify():
    protected = os.environ.pop('PRICEAGENT_RELAY', '')
    require(os.getenv('GITHUB_REPOSITORY', '').lower() == git.REPO.lower()
            and os.getenv('GITHUB_REF') == 'refs/heads/main'
            and os.getenv('GITHUB_EVENT_NAME') in ('push', 'workflow_dispatch'),
            'Unsupported source')
    next_sha, previous = os.getenv('NEXT_SNAPSHOT', ''), os.getenv('PRIOR_SNAPSHOT', '')
    require(bool(protected), 'Missing restricted receiver configuration')
    require((not next_sha and not previous) or (SHA.fullmatch(next_sha) and SHA.fullmatch(previous)),
            'Invalid requested version')
    live = git.current()
    require(not previous or live['sha256'] in (previous, next_sha), 'A newer version is already online')
    data, stats = git.fetch_snapshot(next_sha or live['sha256'])
    git.prevent_loss(live, stats)
    require(git.api('commits/main')['sha'] == os.environ['GITHUB_SHA'], 'Outdated program version')
    # The child SSH process never receives the workflow token or the environment secret.
    os.environ.pop('GH_TOKEN', None)
    with tempfile.TemporaryDirectory(prefix='priceagent-') as directory:
        folder = Path(directory)
        prepare(folder, protected)
        for attempt in range(3):
            try:
                stage_remote(data, stats, folder)
                print('Remote snapshot verified:', stats['sha256'], stats['weekRows'], stats['rows'])
                return
            except ValueError:
                if attempt == 2:
                    raise
                time.sleep(3 + 3 * attempt)


if __name__ == '__main__':
    os.umask(0o077)
    verify()
