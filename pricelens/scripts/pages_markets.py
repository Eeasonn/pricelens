"""Derive immutable per-market views from an already verified *public* snapshot.

The publisher, relay and existing tabs continue to use the unmodified full file.
Only deployment projects the read-only Pages assets, including data-only runs.
"""
import base64
from collections import Counter, defaultdict
import gzip
import json
import re

from public_snapshot import _unpack, digest, encoded, inspect_snapshot, require


def _pack(value):
    return base64.b64encode(gzip.compress(encoded(value), compresslevel=6, mtime=0)).decode('ascii')


def _slice(facts, indices):
    # Keep global time keys, original row order and every non-indexed field (including rid).
    # Drop unreachable strings, especially evidence URLs, then remap dictionary offsets.
    cols = {k: [column[i] for i in indices] for k, column in facts['cols'].items()}

    def compact(key, values):
        used = sorted(set(cols[key]))
        offsets = {old: new for new, old in enumerate(used)}
        cols[key] = [offsets[i] for i in cols[key]]
        return [values[i] for i in used]

    return dict(facts, cols=cols, skus=compact('s', facts['skus']), channels=compact('h', facts['channels']),
                dict={key: compact(key, values) for key, values in facts['dict'].items()})


def build_market_index(target, data, stats):
    """Write content-addressed files. Never accept a path from the dataset."""
    target.mkdir(exist_ok=True)
    snapshot = json.loads(data)
    facts = _unpack(snapshot.pop('factPackB64'))
    channels = {r['channel_id']: r['country_code'] for r in snapshot['dims']['channel']}
    by_country = defaultdict(list)
    for i, h in enumerate(facts['cols']['h']):
        channel = facts['channels'][h]
        cc = channels[channel]
        # decodePack derives the country from the channel prefix. Both representations must agree.
        require(re.fullmatch('[A-Z]{2}', cc) and channel.split(':', 1)[0] == cc, '发布渠道与市场不一致')
        by_country[cc].append(i)

    sales = _unpack(snapshot.pop('salesPackB64')) if 'salesPackB64' in snapshot else None
    sales_rows = defaultdict(list)
    if sales:
        for row in sales['rows']:
            sales_rows[sales['dict']['cc'][row[0]]].append(row)

    markets = {}
    totals = Counter()
    for cc, indices in by_country.items():
        # Keep the full shared catalog, benchmark matrix and region list for cross-market selection.
        part = dict(snapshot, factPackB64=_pack(_slice(facts, indices)))
        if sales and sales_rows[cc]:
            part['salesPackB64'] = _pack(dict(sales, rows=sales_rows[cc]))
        payload = encoded(part)
        check = inspect_snapshot(payload)
        require(check['rows'] == len(indices), '分市场行数不符')
        totals.update(check['weeks'])
        markets[cc] = {k: check[k] for k in ('sha256', 'size', 'rows')}
        (target / (check['sha256'] + '.json')).write_bytes(payload)

    require(totals == stats['weeks'] and sum(totals.values()) == stats['rows'], '分市场发布缺少价格')
    index = encoded(dict(snapshot=stats['sha256'], markets=markets))
    require(len(index) <= 64 * 1024 and b'<' not in index, '市场目录无效')
    (target / (digest(index) + '.json')).write_bytes(index)
    return index
