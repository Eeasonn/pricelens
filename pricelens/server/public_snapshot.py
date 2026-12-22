"""The public Pages boundary. No data directory, network access or credentials.

The app, private relay and CI all run the same checks. Only the clean dashboard
has the right schema. Operational tables, notes and real PSI never cross it.
"""
import base64
from collections import Counter
import gzip
import hashlib
import io
import ipaddress
import json
import math
import re
from urllib.parse import parse_qsl, urlsplit

MAX_BYTES = 48 * 1024 * 1024
KIND = 'pricelens-data-pack'
SHA = re.compile(r'[0-9a-f]{64}')
DIMENSIONS = {
    'region': 'core_platforms country_code country_name currency default_own_models default_platform enabled region_code region_name sort',
    'product': ('brand cat1 cat2 cat3 cat4 cat5 color countries eol_date first_week industry is_own last_week launch_date '
                'marketing_name model_id model_name product_name ref_price_usd romram series sku_id tier_by_country tier_code'),
    'channel': 'channel_id country_code display_name platform shops',
    'time': 'month_id quarter_id week_id week_start_date week_wed_date',
    'fx': 'currency month_id per_usd',
    'promo': 'channel_raw country_code end_date platforms promo_id promo_name start_date',
    'benchmark': 'competitor_sku_id country_code own_model_id own_romram sort source',
    'brandOrder': 'brands country_code industry',
    'defaultPresentation': 'competitor_sku_ids country_code industry own_model_id own_romram own_sku_ids sort',
}
FACT_FIELDS = 'w s h rrp p fx dd da b inst promo url shot seller t rid'.split()
DICTIONARIES = 'url shot inst promo seller'.split()
SECRET_PARAMS = {'token', 'access_token', 'api_key', 'apikey', 'authorization', 'auth', 'secret', 'password',
                 'session', 'sessionid', 'x-amz-signature', 'x-cos-signature', 'q-signature', 'signature'}


def require(ok, message):
    if not ok:
        raise ValueError(message)


def encoded(obj):
    return json.dumps(obj, ensure_ascii=False, sort_keys=True, separators=(',', ':'), allow_nan=False).encode()


def digest(data):
    return hashlib.sha256(data).hexdigest()


def _unpack(value):
    require(isinstance(value, str) and 0 < len(value) <= MAX_BYTES, '压缩数据大小异常')
    with gzip.GzipFile(fileobj=io.BytesIO(base64.b64decode(value, validate=True))) as stream:
        raw = stream.read(128 * 1024 * 1024 + 1)
    require(len(raw) <= 128 * 1024 * 1024, '看板数据解压后过大')
    return json.loads(raw)


def _number(v):
    return type(v) in (int, float) and math.isfinite(v)


def check_public_url(url):
    if not url:
        return
    parsed = urlsplit(url)
    host = (parsed.hostname or '').rstrip('.').lower()
    require(parsed.scheme in ('http', 'https') and '.' in host and parsed.username is None
            and not host.endswith(('.local', '.internal', '.localhost')) and '\\' not in parsed.netloc
            and not any(k.lower() in SECRET_PARAMS for k, _ in parse_qsl(parsed.query)),
            '发现非公开或带凭据的价格链接，已停止发布')
    try:
        address = ipaddress.ip_address(host)
    except ValueError:
        return
    require(address.is_global, '价格链接包含内部地址，已停止发布')


def _check_dims(dims):
    require(set(dims) == set(DIMENSIONS) | {'tier'}, '看板维度不完整')
    for name, fields in DIMENSIONS.items():
        allowed = set(fields.split())
        require(isinstance(dims[name], list) and all(isinstance(row, dict) and set(row) <= allowed
                                                     for row in dims[name]), '维度字段异常 ' + name)
    require('ladders' in dims['tier'] and set(dims['tier']) <= {'ladders', 'labels', 'bounds'}, '价格档位异常')
    for name, key in [('product', 'sku_id'), ('region', 'country_code'), ('channel', 'channel_id'), ('time', 'week_id')]:
        values = [row[key] for row in dims[name]]
        require(values and all(isinstance(x, str) and x for x in values) and len(values) == len(set(values)),
                '维度主键缺失或重复 ' + name)
        if name == 'time':
            require(values == sorted(values), '周次顺序异常')
    require(all(_number(r['per_usd']) and r['per_usd'] > 0 for r in dims['fx']), '看板汇率异常')
    require(all(r['model_id'] and r['industry'] and isinstance(r['countries'], list)
                and isinstance(r['tier_by_country'], dict) for r in dims['product']), '产品维度异常')


def _simulated(sales):
    if not sales:
        return False
    require(set(sales) == {'rows', 'dict'} and set(sales['dict']) == {'cc', 'model', 'cat', 'period', 'type'},
            '销量字段异常')
    if sales['dict']['type'] != ['simulated'] or not sales['rows']:
        return False
    require(all(isinstance(row, list) and len(row) in (8, 10) and row[7] == 0
                and all(v is None or _number(v) for v in row) for row in sales['rows']), '模拟销量格式异常')
    return True


def _check_facts(facts, dims):
    require(set(facts) == {'v', 'weeks', 'skus', 'channels', 'dict', 'cols'} and facts['v'] == 2,
            '仅支持正式看板价格')
    cols, dictionary = facts['cols'], facts['dict']
    require(set(cols) == set(FACT_FIELDS) and set(dictionary) == set(DICTIONARIES),
            '检测到候选或非公开字段，已停止发布')
    count = len(cols['w'])
    require(count and all(isinstance(v, list) and len(v) == count for v in cols.values()), '价格为空或列长不一致')
    for key, name, field in [('weeks', 'time', 'week_id'), ('skus', 'product', 'sku_id'), ('channels', 'channel', 'channel_id')]:
        require(set(facts[key]) <= {r[field] for r in dims[name]}, '价格缺少对应维度 ' + name)
    lookups = dict(dictionary, w=facts['weeks'], s=facts['skus'], h=facts['channels'])
    for key, values in lookups.items():
        size = len(values)
        require(all(type(v) is int and 0 <= v < size for v in cols[key]), '价格索引越界 ' + key)
    require(all(_number(v) and v > 0 for v in cols['fx']), '无效价格汇率')
    for key in ['p', 'rrp']:
        require(all(v is None or (_number(v) and v >= 0) for v in cols[key]), '价格异常')
    require(all(isinstance(x, str) or (x is None and k in ('inst', 'promo'))
                for k, values in dictionary.items() for x in values), '公开字典异常')
    for url in dictionary['url']:
        check_public_url(url)
    for path in dictionary['shot']:
        if path.startswith(('http:', 'https:')):
            check_public_url(path)
        else:
            require(not re.search(r'^(?:[a-zA-Z]:|[/\\])|(?:^|[/\\])\.\.(?:[/\\]|$)', path), '取证图片包含本机路径')
    counts = Counter(facts['weeks'][i] for i in cols['w'])
    latest = max(counts)
    require(re.fullmatch(r'\d{6}', latest), '周次格式异常')
    return {'rows': count, 'week': latest, 'weekRows': counts[latest], 'weeks': dict(counts)}


def inspect_snapshot(data, expected=None):
    """Verify bytes before any upload, after transport, and before packaging Pages."""
    require(0 < len(data) <= MAX_BYTES, '发布文件大小异常')
    sha = digest(data)
    require(expected is None or expected == sha, '发布文件校验值不一致')
    obj = json.loads(data)
    required = {'kind', 'v', 'factPackB64', 'dims', 'prevGen'}
    require(required <= set(obj) <= required | {'salesPackB64'} and obj['kind'] == KIND and obj['v'] == 2,
            '公开看板字段异常')
    require(data == encoded(obj), '看板存在额外内容或非标准字段')
    _check_dims(obj['dims'])
    require(all(set(item) == {'m', 'p', 'r'} for item in obj['prevGen']), '代际对照字段异常')
    if 'salesPackB64' in obj:
        require(_simulated(_unpack(obj['salesPackB64'])), '真实销量不能发布到公开看板')
    stats = _check_facts(_unpack(obj['factPackB64']), obj['dims'])
    return dict(stats, sha256=sha, size=len(data))


def project(pack):
    """Project a published v2 dashboard only. Never forward /api/pack wholesale."""
    meta = pack.get('meta') or {}
    require(pack.get('kind') == KIND and pack.get('v') == 2 and meta.get('dashboardClean') is True
            and meta.get('schemaMode') == 'dashboard', '请先生成正式看板，草稿不可上线')
    require(not meta.get('rejectsCount'), '正式看板有未通过校验的行，请先核对导入结果')
    dims = pack['dims']
    view = {}
    for name, fields in DIMENSIONS.items():
        keys = fields.split()
        view[name] = [{key: row[key] for key in keys if key in row} for row in dims[name]]
    view['tier'] = {k: dims['tier'][k] for k in ('ladders', 'labels', 'bounds') if k in dims['tier']}
    public = dict(kind=KIND, v=2, dims=view, factPackB64=pack['factPackB64'], prevGen=pack.get('prevGen') or [])
    if pack.get('salesPackB64') and _simulated(_unpack(pack['salesPackB64'])):
        public['salesPackB64'] = pack['salesPackB64']
    data = encoded(public)
    stats = inspect_snapshot(data)
    require(stats['rows'] == meta.get('factRows'), '正式看板与实际价格条数不一致')
    return data, stats
