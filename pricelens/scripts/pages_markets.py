"""Derive immutable per-market views from an already verified *public* snapshot.

The publisher, relay and existing tabs continue to use the unmodified full file.
Only deployment projects the read-only Pages assets, including data-only runs.
"""
import base64
from collections import Counter, defaultdict
import gzip
import json
import math
import re
from statistics import median

from public_snapshot import _unpack, digest, encoded, inspect_snapshot, require

RECENT_WEEKS = 8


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


def _store(target, data):
    sha = digest(data)
    (target / (sha + '.json')).write_bytes(data)
    return {'sha256': sha, 'size': len(data)}


def _column_catalog(snapshot):
    """Keep sparse or irregular tables untouched. Missing keys and explicit nulls differ."""
    dims, columns = {}, {}
    for name, rows in snapshot['dims'].items():
        if (isinstance(rows, list) and rows and isinstance(rows[0], dict) and rows[0]
                and all(isinstance(r, dict) and r.keys() == rows[0].keys() for r in rows)):
            columns[name] = {k: [r[k] for r in rows] for k in rows[0]}
        else:
            dims[name] = rows
    return dict(snapshot, dims=dims, columns=columns)


def _offset_pack(facts):
    """Only lossless integer references. Never difference prices, rates, dates or text."""
    cols = dict(facts['cols'])
    offsets = {}
    for key in ('rid', 'shot', 'url'):
        if key not in cols:
            continue
        values = cols[key]
        if not all(type(v) is int and 0 <= v < 2**53 for v in values):
            return None
        offsets[key] = values[:1] + [b - a for a, b in zip(values, values[1:])]
        del cols[key]
    raw = encoded(dict(facts, cols=cols, offsets=offsets))
    return base64.b64encode(gzip.compress(raw, compresslevel=9, mtime=0)).decode('ascii')


def _basis(facts, indices, older, products):
    # Only aggregates, never old offers or fact rows. The RRP guard needs the
    # country-wide median even on the first paint. Older-only models must
    # remain selectable while the evidence for those weeks is in flight.
    cols = facts['cols']
    prices = defaultdict(list)
    coverage = defaultdict(list)
    channel_rows = Counter()
    scopes = {}
    for i in indices:
        price = cols['p'][i]
        if price is None:
            continue
        sku = facts['skus'][cols['s'][i]]
        week = facts['weeks'][cols['w'][i]]
        scope = scopes.setdefault(products[sku]['industry'], dict(fromWeek=week, toWeek=week, records=0))
        scope['fromWeek'] = min(scope['fromWeek'], week)
        scope['toWeek'] = max(scope['toWeek'], week)
        scope['records'] += 1
        if price > 0:
            prices[sku].append(price)
    medians = {sku: median(values) for sku, values in prices.items()}
    # Match decodePack's cents and aggregate.implausiblyLowRow before
    # counting older coverage. Weeks can overlap across shops and sellers.
    for i in indices:
        if i not in older or cols['p'][i] is None:
            continue
        channel = facts['channels'][cols['h'][i]]
        channel_rows[channel] += 1
        sku = facts['skus'][cols['s'][i]]
        fx, rrp = cols['fx'][i], cols['rrp'][i]
        usd = math.floor(cols['p'][i] / fx * 100 + 0.5) / 100
        if usd <= 0 or usd < (products[sku].get('ref_price_usd') or 0) * 0.05:
            continue
        if rrp and rrp < medians[sku] * 3 and usd < math.floor(rrp / fx * 100 + 0.5) / 100 * 0.05:
            continue
        seller = facts['dict']['seller'][cols['seller'][i]]
        coverage[sku, channel, seller].append(facts['weeks'][cols['w'][i]])
    return {'medians': medians, 'channelRows': channel_rows, 'scopes': scopes,
            'coverage': [[s, h, seller, weeks] for (s, h, seller), weeks in coverage.items()]}


def _windows(target, cc, start, facts, indices, sales, rows, products):
    # Do not sort the source. A stable merge after download must reproduce the
    # original order even for interleaved imports, ties and corrections.
    earlier = {i for i in indices if facts['weeks'][facts['cols']['w'][i]] < start}
    price_mask = ''.join('1' if i in earlier else '0' for i in indices)

    def period(row):
        value = str(sales['dict']['period'][row[5]]).strip()
        return value[:4] + value[5:] if len(value) == 7 and value[4] == '0' else value

    sales_mask = ''.join('1' if period(r) < start else '0' for r in rows)
    # A newly tracked market can have older volume data but no prices there.
    # Likewise, an inactive market need not download all old offers at boot.
    if not earlier and '1' not in sales_mask:
        return {}

    def part(flag, **extra):
        selected = [i for i, bit in zip(indices, price_mask) if bit == flag]
        sold = [row for row, bit in zip(rows, sales_mask) if bit == flag]
        sliced = _slice(facts, selected)
        payload = dict(country=cc, start=start, factPackB64=_pack(sliced), **extra)
        if sold:
            payload['salesPackB64'] = _pack(dict(sales, rows=sold))
        ref = dict(_store(target, encoded(payload)), rows=len(selected))
        # Older tabs still use the original recent file. New tabs fetch exactly one encoding.
        if flag == '0' and selected:
            compact = _offset_pack(sliced)
            if compact and len(compact) < len(payload['factPackB64']):
                ref['compact'] = _store(target, encoded(dict(payload, factPackB64=compact)))
        return ref

    return dict(start=start, recent=part('0', basis=_basis(facts, indices, earlier, products)),
                history=part('1', priceOrder=price_mask, salesOrder=sales_mask))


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

    # Calendar weeks, not the last eight successful crawls. Keep the complete
    # time dimension for the range controls, including weeks without any facts.
    calendar = sorted(r['week_id'] for r in snapshot['dims']['time'] if r['week_id'] <= stats['week'])
    start = calendar[-RECENT_WEEKS] if len(calendar) > RECENT_WEEKS else None
    products = {r['sku_id']: r for r in snapshot['dims']['product']}
    markets = {}
    windows = {}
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
        markets[cc] = dict(_store(target, payload), rows=check['rows'])
        if start:
            windows[cc] = _windows(target, cc, start, facts, indices, sales, sales_rows[cc], products)

    require(totals == stats['weeks'] and sum(totals.values()) == stats['rows'], '分市场发布缺少价格')
    directory = dict(snapshot=stats['sha256'], markets=markets)
    if any(windows.values()):
        # Also retain the exact pre-window directory for an already open tab.
        # Old readers ignore the extra fields and use the complete market.
        _store(target, encoded(directory))
        directory['catalog'] = _store(target, encoded(snapshot))
        directory['columnCatalog'] = _store(target, encoded(_column_catalog(snapshot)))
        for cc, refs in windows.items():
            markets[cc].update(refs)
    index = encoded(directory)
    require(len(index) <= 64 * 1024 and b'<' not in index, '市场目录无效')
    _store(target, index)
    return index
