# ============================================================
# 通用实体核对与上传格式识别模块（2026-12-10 从原 raw_cleaner 精简拆出）。
# 原则：100% 通用规则——严禁在代码里硬编码任何具体型号、国家或平台名录，
# 所有国家 / 产品 / 传播名 / 配置 / 平台 / 周次核对全部动态读取当前系统表。
#
# 职责边界：
# - 识别并拦截误传的原始「全量表」（引导走独立 tools/raw-cleaner/ + Agent）；
# - 自动区分系统支持的两类标准价格导入：
#   1) display      -> 对齐前端展示的 30 列标准表（看板价格表，含店铺，不含 颜色/版本/版本说明/采信）
#   2) raw_standard -> 带 店铺/颜色 等候选字段的标准 Raw 价格表（价格主表）
# - 统一核对导入数据对 维表（产品树 相似型号/全新型号/已有型号新配置、国家默认平台、新平台、时间匹配）的影响。
# ============================================================
import csv
import difflib
import io
import re
import unicodedata
from collections import defaultdict

import pack_builder
import validate as V
import xlsx_io
from tables import (
    COLUMN_ALIASES,
    CONFIG_COLS,
    DASHBOARD_EXCLUDED_PRICE_COLS,
    DASHBOARD_PRICE_COLUMNS,
    DASHBOARD_PRICE_TABLE,
    TABLES,
)

# 原始全量表常见表头签名（仅描述字段语义，不含任何业务实体名）
RAW_FULL_SIGNATURES = frozenset({
    '时间周期',
    '型号规格',
    '国家/地区',
    '平台成交价-本币',
    '平台建议零售价-本币',
    '汇率',
    '店铺名称',
    '显示店铺名称',
    '网址链接',
    '截图命名',
})

_EN_HEADER_ALIASES = {
    'tech date': '时间周期',
    'time period': '时间周期',
    'week': '时间周期',
    'collection time': '采集时间',
    'crawl date': '采集时间',
    'crawl time': '采集时间',
    'country': '国家/地区',
    'country region': '国家/地区',
    'country/region': '国家/地区',
    'country code': '国家编码',
    'country name': '国家名',
    'region': '区域',
    'area': '区域',
    'currency': '货币',
    'exchange rate': '汇率',
    'fx': '汇率',
    'category': '品类',
    'industry': '品类',
    'brand': '品牌',
    'model': '型号',
    'series': '系列',
    'color size': '型号规格',
    'model spec': '型号规格',
    'spec': '型号规格',
    'specs': '型号规格',
    'platform': '平台',
    'shop name': '店铺名称',
    'store name': '店铺名称',
    'seller name': '店铺名称',
    'raw shop name': '店铺名称',
    'original shop': '原始店铺名称',
    'shop name new': '显示店铺名称',
    'displayed store': '显示店铺名称',
    'platform selling price local': '平台成交价-本币',
    'selling price local': '平台成交价-本币',
    'deal price local': '平台成交价-本币',
    'platform rrp local': '平台建议零售价-本币',
    'rrp local': '平台建议零售价-本币',
    'url': '网址链接',
    'link': '网址链接',
    'screenshot': '截图命名',
}

_KNOWN_STD_PRICE_COLS = frozenset(
    list(TABLES['价格主表']['columns'])
    + list(DASHBOARD_PRICE_COLUMNS)
    + ['新增国家', '新增型号', '系列', '新增平台', '新增配置']
    + [old for olds in COLUMN_ALIASES.values() for old in olds]
)

_KNOWN_ZH_RAW_COLS = frozenset(
    RAW_FULL_SIGNATURES
    | set(_EN_HEADER_ALIASES.values())
    | _KNOWN_STD_PRICE_COLS
    | {
        '国家', '地区', '产业', '规格', '配置', '成交价', '折后价',
        '划线价', '建议零售价', '折扣', '是否套装', '分期', '促销', '链接',
        '商品链接', '截图', '原始店铺', '店铺', '店铺名', '周次', '周期',
    }
)

_MODEL_TOKEN_RE = re.compile(r'[a-z0-9+]+(?:\.[0-9]+)?|[\u4e00-\u9fff]+')
_GEN_NUM_RE = re.compile(r'(?<![0-9.])([0-9]+)(?![0-9.]|mm\b|gb\b|tb\b|hz\b|mah\b|w\b)', re.I)

# 通用品牌中英文别名归一化（仅规范品牌词本身）
_BRAND_ALIASES = {
    '华为': 'HUAWEI',
    'huawei': 'HUAWEI',
    '苹果': 'APPLE',
    'apple': 'APPLE',
    '三星': 'SAMSUNG',
    'samsung': 'SAMSUNG',
    '荣耀': 'HONOR',
    'honor': 'HONOR',
    '小米': 'XIAOMI',
    'xiaomi': 'XIAOMI',
}
_BRAND_ALIAS_GROUPS = defaultdict(list)
for _ak, _av in _BRAND_ALIASES.items():
    _BRAND_ALIAS_GROUPS[_av].append(_ak)
    if _av.lower() not in _BRAND_ALIAS_GROUPS[_av]:
        _BRAND_ALIAS_GROUPS[_av].append(_av.lower())


class RawFullTableDetected(ValueError):
    """标准导入检测到原始「全量表」格式时抛出：明确拦截并引导走独立 tools/raw-cleaner/ + Agent。"""

    def __init__(self, sheet=None, matched_columns=(), message=None):
        self.sheet = sheet
        self.matched_columns = list(matched_columns)
        msg = message or (
            '检测到原始「全量表」格式（含型号规格 / 双语采集表头等非标准列）。'
            '主系统数据管理台不再内嵌全量表清洗，请先使用独立清洗工具（tools/raw-cleaner/clean_cli.py）'
            '或配合 Agent 清洗为「Raw 标准价格表（含店铺/颜色）」或「30 列前端展示表（含店铺）」后再导入。'
        )
        super().__init__(msg)


def normalize_brand_alias(raw_brand, known_brands=None):
    s = str(raw_brand or '').strip()
    if not s:
        return ''
    canon = _BRAND_ALIASES.get(s.lower()) or _BRAND_ALIASES.get(V.nk(s))
    if known_brands:
        target = canon or s
        t_low = target.lower()
        t_nk = V.nk(target)
        for kb in known_brands:
            if kb == target or kb.lower() == t_low or (t_nk and V.nk(kb) == t_nk):
                return kb
    return canon or s


def strip_brand_prefix(model_text, *brands):
    txt = re.sub(r'\s+', ' ', str(model_text or '').strip())
    if not txt:
        return ''
    prefixes = []
    seen = set()
    for b in brands:
        bs = str(b or '').strip()
        if not bs:
            continue
        canon = normalize_brand_alias(bs)
        for p in (bs, canon, *_BRAND_ALIAS_GROUPS.get(canon, ())):
            ps = str(p or '').strip()
            if ps and ps.lower() not in seen:
                seen.add(ps.lower())
                prefixes.append(ps)
    if not prefixes:
        return txt
    prefixes.sort(key=len, reverse=True)
    for p in prefixes:
        has_cjk = any('\u4e00' <= ch <= '\u9fff' for ch in p)
        sep = r'[\s\-_/·:：]*' if has_cjk else r'[\s\-_/·:：]+'
        m = re.match(rf'^{re.escape(p)}{sep}(.+)$', txt, re.I)
        if m and m.group(1).strip():
            return m.group(1).strip()
    return txt


def _tokenize_model(text):
    norm = unicodedata.normalize('NFKC', str(text or '')).lower().replace('英寸', '').replace("'", '').replace('"', '')
    return _MODEL_TOKEN_RE.findall(norm)


def _bigram_dice(a, b):
    if not a or not b:
        return 0.0
    if a == b:
        return 1.0
    if len(a) < 2 or len(b) < 2:
        return 1.0 if a == b else 0.0
    ba = defaultdict(int)
    bb = defaultdict(int)
    for i in range(len(a) - 1):
        ba[a[i:i + 2]] += 1
    for i in range(len(b) - 1):
        bb[b[i:i + 2]] += 1
    overlap = sum(min(cnt, bb[g]) for g, cnt in ba.items())
    return (2.0 * overlap) / (len(a) - 1 + len(b) - 1)


def _combined_similarity(a_text, b_text):
    a_nk = V.nk(a_text)
    b_nk = V.nk(b_text)
    if not a_nk or not b_nk:
        return 0.0
    if a_nk == b_nk:
        return 1.0
    char_sim = max(difflib.SequenceMatcher(None, a_nk, b_nk).ratio(), _bigram_dice(a_nk, b_nk))
    ta = _tokenize_model(a_text)
    tb = _tokenize_model(b_text)
    if ta and tb:
        sa, sb = set(ta), set(tb)
        jaccard = len(sa & sb) / len(sa | sb)
        sorted_a = ''.join(sorted(ta))
        sorted_b = ''.join(sorted(tb))
        sorted_char = max(difflib.SequenceMatcher(None, sorted_a, sorted_b).ratio(), _bigram_dice(sorted_a, sorted_b))
        token_sim = 0.5 * jaccard + 0.5 * sorted_char
        return max(char_sim, 0.3 * char_sim + 0.7 * token_sim)
    return char_sim


def _generation_signature(text):
    norm = re.sub(r'\s+', ' ', unicodedata.normalize('NFKC', str(text or '')).lower().strip())
    nums = []

    def _repl(m):
        nums.append(int(m.group(1)))
        return '{N}'

    skel = re.sub(r'\s+', ' ', _GEN_NUM_RE.sub(_repl, norm)).strip()
    return skel, nums


def is_generation_sibling(a_text, b_text):
    skel_a, nums_a = _generation_signature(a_text)
    skel_b, nums_b = _generation_signature(b_text)
    if not skel_a or skel_a != skel_b or not nums_a or len(nums_a) != len(nums_b):
        return False
    diffs = [i for i, (x, y) in enumerate(zip(nums_a, nums_b)) if x != y]
    if len(diffs) != 1 or diffs[0] != len(nums_a) - 1:
        return False
    x, y = nums_a[diffs[0]], nums_b[diffs[0]]
    d = abs(x - y)
    if d == 1 and max(x, y) <= 2100:
        return True
    if d == 10 and x % 10 == 0 and y % 10 == 0 and 10 <= min(x, y) and max(x, y) <= 200:
        return True
    if d == 100 and x % 100 == 0 and y % 100 == 0 and 100 <= min(x, y) and max(x, y) <= 900:
        return True
    return False


def _lookup_en_header(text):
    if not text:
        return ''
    low = re.sub(r'[\s_]+', ' ', str(text).strip().lower()).strip()
    if low in _EN_HEADER_ALIASES:
        return _EN_HEADER_ALIASES[low]
    no_slash = re.sub(r'[\s_/]+', ' ', low).strip()
    return _EN_HEADER_ALIASES.get(no_slash, '')


def normalize_raw_header(header):
    text = str(header or '').strip()
    if not text:
        return ''
    lines = [re.sub(r'\s+', ' ', ln).strip() for ln in text.splitlines() if ln.strip()]
    if not lines:
        return ''
    first = lines[0]
    mapped = _lookup_en_header(first)
    if mapped:
        return mapped
    if first in _KNOWN_ZH_RAW_COLS or not lines[1:]:
        return first
    mapped2 = _lookup_en_header(lines[1])
    return mapped2 or first


def _read_header_only(data):
    """快速仅读取首个（或命中签名的）页签表头，用于格式识别与原始全量表拦截。返回 (sheet_name, cols)。"""
    if isinstance(data, (bytes, bytearray, memoryview)) and bytes(data[:4]) == getattr(xlsx_io, 'OLE2_XLS_MAGIC', b'\xd0\xcf\x11\xe0'):
        raise ValueError('不支持旧版 .xls 二进制格式：请先用 Excel / WPS 另存为 .xlsx 或 .csv 后重新上传')
    if xlsx_io.is_xlsx(data):
        sheets = xlsx_io.list_xlsx_sheets(data)
        names = [name for name, _ in sheets]
        ordered = (['全量数据'] if '全量数据' in names else []) + [n for n in names if n != '全量数据']
        fallback = (None, [])
        for idx, sh in enumerate(ordered):
            cols, _, _ = xlsx_io.read_xlsx_rows(data, sheet_name=sh)
            if idx == 0:
                fallback = (sh, cols)
            norm_cols = [normalize_raw_header(c) for c in cols]
            hits = [c for c in norm_cols if c in RAW_FULL_SIGNATURES]
            if len(hits) >= 3 and not ('国家编码' in norm_cols and '平台成交价' in norm_cols):
                return sh, cols
        return fallback
    encs = ('utf-16', 'utf-8-sig', 'gb18030') if data[:2] in (b'\xff\xfe', b'\xfe\xff') else ('utf-8-sig', 'gb18030')
    text = None
    for enc in encs:
        try:
            text = data.decode(enc)
            break
        except UnicodeDecodeError:
            continue
    if text is None:
        raise ValueError('文件既不是 xlsx，也不是 UTF-8 / UTF-16 / GBK 编码的 csv')
    reader = csv.reader(io.StringIO(text))
    head = next(reader, None) or []
    return None, [str(c).strip() for c in head]


def detect_raw_full_table(data):
    """检测字节流是否属于原始「全量表」格式。返回 (is_raw, sheet_name, matched_columns)。"""
    try:
        sh, cols = _read_header_only(data)
    except Exception:  # noqa: BLE001
        return False, None, []
    norm_cols = [normalize_raw_header(c) for c in cols]
    if '国家编码' in norm_cols and '平台成交价' in norm_cols:
        return False, None, []
    matched = [c for c in norm_cols if c in RAW_FULL_SIGNATURES]
    if len(matched) >= 3:
        return True, sh, matched
    return False, None, []


def detect_price_upload_format(data):
    """自动识别上传的价格文件形态（不修改任何数据）：
    - raw_full_table : 公司原始全量表（含 color_size / 双语非标列）→ 主系统拒绝，提示走独立清洗工具 + Agent
    - raw_standard   : 带 店铺 / 颜色 / 版本 / 采信 等候选字段的标准 Raw 价格表 → 入 Raw 清洗确认区（价格主表）
    - display        : 对齐前端展示的 30 列标准表（含店铺，不含 颜色 / 版本 / 版本说明 / 采信）→ 直接入展示明细（看板价格表）
    - unknown        : 表头缺失核心必填列或存在未知列（交由标准 parse_upload 报具体缺列/未知列错误）
    """
    sh, cols = _read_header_only(data)
    clean_cols = [c.strip() for c in cols if c and c.strip()]
    norm_cols = [normalize_raw_header(c) for c in clean_cols]
    matched_raw_full = [c for c in norm_cols if c in RAW_FULL_SIGNATURES]
    if len(matched_raw_full) >= 3 and not ('国家编码' in norm_cols and '平台成交价' in norm_cols):
        return {
            'kind': 'raw_full_table',
            'sheet': sh,
            'matchedColumns': matched_raw_full,
            'columns': clean_cols,
            'targetTable': None,
        }
    rename = {old: new for new, olds in COLUMN_ALIASES.items() for old in olds}
    mapped = [rename.get(c, c) for c in clean_cols]
    col_set = set(mapped)
    req_ok = all(c in col_set for c in TABLES['价格主表']['required'])
    if not req_ok:
        return {
            'kind': 'unknown',
            'sheet': sh,
            'matchedColumns': [],
            'columns': clean_cols,
            'targetTable': None,
        }
    raw_marker_cols = [c for c in DASHBOARD_EXCLUDED_PRICE_COLS if c in col_set]
    if raw_marker_cols:
        return {
            'kind': 'raw_standard',
            'sheet': sh,
            'matchedColumns': raw_marker_cols,
            'columns': mapped,
            'targetTable': '价格主表',
        }
    return {
        'kind': 'display',
        'sheet': sh,
        'matchedColumns': [],
        'columns': mapped,
        'targetTable': DASHBOARD_PRICE_TABLE,
    }


def _country_index(store_tables):
    rows = store_tables.get('国家默认平台') or []
    price_rows = list(store_tables.get(DASHBOARD_PRICE_TABLE) or []) + list(store_tables.get('价格主表') or [])
    price_meta = {}
    price_names_by_cc = defaultdict(set)
    for pr in price_rows:
        cc = (pr.get('国家编码') or '').strip().upper()
        if not cc:
            continue
        p_name = (pr.get('国家名') or '').strip()
        p_reg = (pr.get('区域') or '').strip()
        p_ccy = (pr.get('币种') or '').strip()
        if p_name:
            price_names_by_cc[cc].add(p_name)
        cur = price_meta.setdefault(cc, {'name': '', 'region': '', 'currency': ''})
        if not cur['name'] and p_name:
            cur['name'] = p_name
        if not cur['region'] and p_reg:
            cur['region'] = p_reg
        if not cur['currency'] and p_ccy:
            cur['currency'] = p_ccy

    by_code = {}
    by_name_nk = {}
    by_ccy = defaultdict(list)
    records = []
    for r in rows:
        code = (r.get('国家编码') or '').strip()
        if not code:
            continue
        pm = price_meta.get(code.upper(), {})
        rec = {
            'code': code,
            'name': (r.get('国家名') or '').strip() or pm.get('name', ''),
            'region': (r.get('区域') or '').strip() or pm.get('region', ''),
            'currency': (r.get('币种') or '').strip() or pm.get('currency', ''),
            'defaultPlatform': (r.get('默认平台') or '').strip(),
        }
        records.append(rec)
        by_code[code.upper()] = rec
        if rec['name']:
            by_name_nk[V.nk(rec['name'])] = rec
        for alias_name in price_names_by_cc.get(code.upper(), ()):
            if alias_name:
                by_name_nk.setdefault(V.nk(alias_name), rec)
        if rec['currency']:
            by_ccy[rec['currency'].upper()].append(rec)
    return by_code, by_name_nk, by_ccy, records


def _suggest_countries(raw_name, raw_code, raw_ccy, records, by_ccy):
    sugg = []
    seen = set()
    if raw_ccy and raw_ccy.upper() in by_ccy and len(by_ccy[raw_ccy.upper()]) == 1:
        r = by_ccy[raw_ccy.upper()][0]
        seen.add(r['code'])
        sugg.append({'code': r['code'], 'name': r['name'], 'score': 0.9})
    q = V.nk(raw_name or raw_code)
    if q:
        scored = []
        for r in records:
            c_nk = V.nk(r['code'])
            n_nk = V.nk(r['name'])
            ratio = max(
                difflib.SequenceMatcher(None, q, c_nk).ratio() if c_nk else 0.0,
                difflib.SequenceMatcher(None, q, n_nk).ratio() if n_nk else 0.0,
            )
            if ratio >= 0.45 and r['code'] not in seen:
                scored.append((ratio, r))
        scored.sort(key=lambda x: (-x[0], x[1]['code']))
        for ratio, r in scored[:5]:
            seen.add(r['code'])
            sugg.append({'code': r['code'], 'name': r['name'], 'score': round(ratio, 3)})
    return sugg[:5]


def _product_index(store_tables):
    tree_rows = store_tables.get('产品树') or []
    exact_triple = set()
    exact_pair = set()
    unique_cands = {}
    configs_by_model = defaultdict(set)
    series_by_model = {}
    for r in tree_rows:
        ind = (r.get('产业') or '').strip()
        brand = (r.get('品牌') or '').strip()
        model = (r.get('型号') or '').strip()
        mkt = (r.get('传播名') or '').strip()
        series = (r.get('系列') or '').strip()
        if not model:
            continue
        k = (ind, brand, model)
        exact_triple.add(k)
        exact_pair.add((brand, model))
        cfg_tuple = tuple((r.get(c) or '').strip() for c in CONFIG_COLS)
        configs_by_model[k].add(cfg_tuple)
        if series and k not in series_by_model:
            series_by_model[k] = series
        if k not in unique_cands:
            unique_cands[k] = {
                'industry': ind,
                'brand': brand,
                'model': model,
                'marketingName': mkt,
                'series': series,
                '_model_nk': V.nk(model),
                '_mkt_nk': V.nk(mkt),
            }
    return exact_triple, exact_pair, list(unique_cands.values()), configs_by_model, series_by_model


def _visualize_spaces(text):
    """将隐藏/多余空白显式标注出来，避免 HTML 空格折叠让用户看不出原值与标准值的差异。"""
    s = str(text or '')
    if not s:
        return s
    s = s.replace('\u00a0', '␣(NBSP)').replace('\u3000', '␣(全角)')
    s = re.sub(r'[\u200b\u200c\u200d\ufeff]', '[零宽]', s)
    s = re.sub(r' {2,}', lambda m: f'␣×{len(m.group(0))}', s)
    if s.startswith(' '):
        s = '␣' + s[1:]
    if s.endswith(' '):
        s = s[:-1] + '␣'
    return s


def _describe_name_diff(raw_brand, raw_model, cand_brand, cand_model, cand_mkt, match_type, score, is_gen_sibling, is_cross_brand):
    """给出明确可读的字符级差异说明，杜绝出现用户肉眼看不出差异的模糊提示。"""
    if is_gen_sibling:
        return '可能为相邻代际新品（非误拼）'
    if is_cross_brand or match_type == 'cross_brand':
        return f'跨品牌相近（{round(score * 100)}%）：库内为 {cand_brand} · {cand_model}'
    if match_type == 'brand_case' or (raw_model == cand_model and raw_brand != cand_brand):
        return f'仅品牌写法不同：「{raw_brand}」→「{cand_brand}」（型号完全一致）'
    if match_type == 'marketing_name':
        if cand_mkt and cand_mkt != cand_model:
            return f'命中传播名「{cand_mkt}」→ 标准型号「{cand_model}」'
        return f'命中已有传播名 → 标准型号「{cand_model}」'
    if match_type == 'exact_nk':
        has_special_ws = bool(
            re.search(r'[\u00a0\u3000\u200b\u200c\u200d\ufeff]| {2,}|^ | $', str(raw_model or ''))
        )
        if has_special_ws or re.sub(r'\s+', ' ', str(raw_model or '').strip()) == cand_model:
            return f'含多余/隐藏空格：「{_visualize_spaces(raw_model)}」→「{_visualize_spaces(cand_model)}」'
        if str(raw_model or '').lower() == str(cand_model or '').lower():
            return f'仅大小写不同：「{raw_model}」→「{cand_model}」'
        stripped = strip_brand_prefix(raw_model, raw_brand, cand_brand)
        if stripped != raw_model and V.nk(stripped) == V.nk(cand_model):
            return f'含品牌前缀：「{raw_model}」→「{cand_model}」'
        return f'空格或符号不同：「{raw_model}」→「{cand_model}」'
    # fuzzy 相似度：补充明显增删词提示
    ta = _tokenize_model(strip_brand_prefix(raw_model, raw_brand, cand_brand))
    tb = _tokenize_model(strip_brand_prefix(cand_model, cand_brand))
    extra_in_raw = [t for t in ta if t not in tb]
    missing_from_raw = [t for t in tb if t not in ta]
    pct = round(score * 100)
    if extra_in_raw and not missing_from_raw and len(extra_in_raw) <= 2:
        return f'名称相近（{pct}%，导入多出「{" ".join(extra_in_raw)}」）'
    if missing_from_raw and not extra_in_raw and len(missing_from_raw) <= 2:
        return f'名称相近（{pct}%，库内多出「{" ".join(missing_from_raw)}」）'
    return f'名称相近（{pct}%）'


def _match_similar_product(ind, brand, model, cands):
    m_nk = V.nk(model)
    if not m_nk:
        return []
    canon_brand = normalize_brand_alias(brand)
    stripped_model = strip_brand_prefix(model, brand, canon_brand)
    ms_nk = V.nk(stripped_model)
    bm_nk = V.nk(f'{brand} {model}'.strip())
    cbm_nk = V.nk(f'{canon_brand} {stripped_model}'.strip()) if canon_brand else ''
    hits = {}

    def add_hit(c, match_type, score, *, is_gen_sibling=False, is_cross_brand=False):
        key = (c['brand'], c['model'])
        sc = round(float(score), 3)
        prev = hits.get(key)
        if prev is None or sc > prev['score'] or (sc == prev['score'] and prev.get('isCrossBrand') and not is_cross_brand):
            diff_detail = _describe_name_diff(
                brand,
                model,
                c['brand'],
                c['model'],
                c['marketingName'],
                match_type,
                sc,
                is_gen_sibling,
                is_cross_brand,
            )
            entry = {
                'brand': c['brand'],
                'model': c['model'],
                'marketingName': c['marketingName'],
                'series': c['series'],
                'matchType': match_type,
                'score': sc,
                'isGenerationSibling': bool(is_gen_sibling),
                'isCrossBrand': bool(is_cross_brand),
                'diffDetail': diff_detail,
            }
            if is_gen_sibling:
                entry['hint'] = '可能为相邻代际新品（非误拼）'
            hits[key] = entry

    for c in cands:
        same_ind = not ind or not c['industry'] or ind == c['industry']
        if not same_ind:
            continue
        c_canon_brand = normalize_brand_alias(c['brand'])
        same_brand = not canon_brand or not c_canon_brand or canon_brand == c_canon_brand
        c_model_stripped = strip_brand_prefix(c['model'], c['brand'], c_canon_brand)
        c_mkt_stripped = strip_brand_prefix(c['marketingName'], c['brand'], c_canon_brand) if c['marketingName'] else ''
        cs_nk = V.nk(c_model_stripped)
        cmkt_s_nk = V.nk(c_mkt_stripped)
        gen_sib = is_generation_sibling(stripped_model, c_model_stripped)

        if same_brand:
            if c['_model_nk'] and m_nk == c['_model_nk']:
                if model == c['model'] and brand == c['brand']:
                    continue
                mtype = 'brand_case' if (model == c['model'] and brand != c['brand']) else 'exact_nk'
                add_hit(c, mtype, 1.0, is_gen_sibling=False, is_cross_brand=False)
                continue
            if c['_mkt_nk'] and (
                m_nk == c['_mkt_nk']
                or (bm_nk and bm_nk == c['_mkt_nk'])
                or (cbm_nk and cbm_nk == c['_mkt_nk'])
                or (ms_nk and cmkt_s_nk and ms_nk == cmkt_s_nk)
            ):
                add_hit(c, 'marketing_name', 0.98, is_gen_sibling=gen_sib, is_cross_brand=False)
                continue
            if ms_nk and cs_nk and ms_nk == cs_nk and not gen_sib:
                add_hit(c, 'exact_nk', 0.96, is_gen_sibling=False, is_cross_brand=False)
                continue
            best = _combined_similarity(stripped_model, c_model_stripped)
            if c_mkt_stripped:
                best = max(best, _combined_similarity(stripped_model, c_mkt_stripped))
            if best >= 0.78:
                add_hit(c, 'fuzzy', best, is_gen_sibling=gen_sib, is_cross_brand=False)
        else:
            raw_cross = strip_brand_prefix(model, brand, canon_brand, c['brand'], c_canon_brand)
            best = _combined_similarity(raw_cross, c_model_stripped)
            if c_mkt_stripped:
                best = max(best, _combined_similarity(raw_cross, c_mkt_stripped))
            if best >= 0.85:
                gen_sib_cross = is_generation_sibling(raw_cross, c_model_stripped)
                add_hit(c, 'cross_brand', min(0.95, best), is_gen_sibling=gen_sib_cross, is_cross_brand=True)

    ordered = sorted(hits.values(), key=lambda x: (-x['score'], 1 if x.get('isCrossBrand') else 0, x['model']))
    return ordered[:5]


def _extract_row_products(table, row):
    if table == '对标表':
        pairs = []
        mb, mm = (row.get('主品牌') or '').strip(), (row.get('主型号') or '').strip()
        if mm:
            pairs.append(('', mb, mm))
        cb, cm = (row.get('竞品品牌') or '').strip(), (row.get('竞品型号') or '').strip()
        if cm:
            pairs.append(('', cb, cm))
        return pairs
    ind = (row.get('产业') or '').strip()
    brand = (row.get('品牌') or '').strip()
    model = (row.get('型号') or '').strip()
    return [(ind, brand, model)] if model else []


def _cfg_label(cfg_tuple):
    parts = [p for p in cfg_tuple if p]
    return ' / '.join(parts) if parts else '（空配置）'


def _build_series_index(store_tables):
    """按「产业|品牌」及「产业|*」汇总产品树中所有已有系列（按型号数倒序），供新增产品下拉选择与智能推断。"""
    counts_ib = {}  # (ind, brand) -> {series: set(models)}
    counts_ind = {}  # ind -> {series: set(models)}
    known_brands = set()
    for r in (store_tables.get('产品树') or []):
        ind = (r.get('产业') or '').strip()
        brand = (r.get('品牌') or '').strip()
        model = (r.get('型号') or '').strip()
        ser = (r.get('系列') or '').strip()
        if brand:
            known_brands.add(brand)
        if not ser:
            continue
        if ind and brand:
            counts_ib.setdefault((ind, brand), {}).setdefault(ser, set()).add(model or ser)
        if ind:
            counts_ind.setdefault(ind, {}).setdefault(ser, set()).add((brand, model or ser))
    series_options = {}
    for (ind, brand), smap in counts_ib.items():
        series_options[f'{ind}|{brand}'] = [
            s for s, _ in sorted(smap.items(), key=lambda kv: (-len(kv[1]), kv[0]))
        ]
    for ind, smap in counts_ind.items():
        series_options[f'{ind}|*'] = [
            s for s, _ in sorted(smap.items(), key=lambda kv: (-len(kv[1]), kv[0]))
        ]
    return series_options, known_brands


def _infer_suggested_series(ind, brand, model, series_options, candidates=()):
    """按产品树内该品牌已有系列做纯数据驱动的系列推荐（兼容带品牌前缀或「系列」后缀的写法），零硬编码型号。"""
    opts = series_options.get(f'{ind}|{brand}') or []
    m_clean = strip_brand_prefix(model, brand).strip()
    m_low = m_clean.lower()
    if opts and m_low:
        # 1. 优先按「去品牌前缀 + 去尾部『系列』」后的核心词做词边界 / 字母+数字前缀匹配
        #    （如 Magic 9 Pro Max -> Magic系列、A6t 5G -> OPPO A / A 系列、V80 -> V 系列、Y21 -> vivo Y）
        scored_opts = []
        for idx, ser in enumerate(opts):
            core = strip_brand_prefix(ser, brand).strip()
            core = re.sub(r'\s*系列$', '', core).strip()
            s_low = core.lower()
            if not s_low:
                continue
            matched = False
            if m_low == s_low:
                matched = True
            elif m_low.startswith(s_low):
                rest = m_low[len(s_low):]
                if not rest or rest[0] in ' -_/' or (s_low[-1].isalpha() and rest[0].isdigit()):
                    matched = True
            if matched:
                # 优先核心词更长的匹配（例如 Galaxy A > A、Magic V > Magic），同长度优先产品树内最常用系列（idx 小）
                scored_opts.append((-len(s_low), idx, ser))
        if scored_opts:
            scored_opts.sort()
            return scored_opts[0][2]
        # 2. 若型号以数字开头（如 600S 5G / 500 Smart），且该品牌已有「数字系列」或「数字」系列，自动命中
        if m_low[0].isdigit():
            for ser in opts:
                if '数字' in ser:
                    return ser
    # 3. 回退到同品牌最高分相似候选的系列
    for c in (candidates or ()):
        if not c.get('isCrossBrand') and (c.get('series') or '').strip():
            return c['series'].strip()
    # 4. 该品牌只有一个已知系列时直接预填
    if len(opts) == 1:
        return opts[0]
    return ''


def build_entity_check(table, rows_with_line, store_tables, confirmed_new_models=None):
    """通用维表影响与实体核对：
    检查新增国家（国家默认平台）、新增品牌、新增产品与疑似同款（产品树）、已有型号的新配置（产品树）、
    新平台、以及新周次（时间匹配），并附带产品树已有系列下拉清单，适用于 看板价格表 / 价格主表 及各维表导入。"""
    by_code, by_name_nk, by_ccy, country_recs = _country_index(store_tables)
    exact_triple, exact_pair, prod_cands, configs_by_model, series_by_model = _product_index(store_tables)
    series_options_by_key, known_tree_brands = _build_series_index(store_tables)
    confirmed_set = {str(x).strip() for x in (confirmed_new_models or ()) if str(x).strip()}
    known_platforms = set()
    for src_t in (DASHBOARD_PRICE_TABLE, '价格主表'):
        for r in (store_tables.get(src_t) or []):
            cc = (r.get('国家编码') or '').strip()
            pf = (r.get('平台') or '').strip()
            if cc and pf:
                known_platforms.add((cc, pf))
    for r in (store_tables.get('国家默认平台') or []):
        cc = (r.get('国家编码') or '').strip()
        pf = (r.get('默认平台') or '').strip()
        if cc and pf:
            known_platforms.add((cc, pf))
    known_weeks = {(r.get('周') or '').strip() for r in (store_tables.get('时间匹配') or [])} - {''}

    is_price_table = table in ('价格主表', DASHBOARD_PRICE_TABLE)

    # V2.1 统一规格基线（存储或表盘、网络或处理器、屏幕工艺或材质、预留、特殊颜色）
    FULL_SPEC_COLS = tuple(CONFIG_COLS)
    known_full_specs = {}
    recent_weeks_by_cc_model = {}
    recent_specs_by_cc_model = {}
    if is_price_table:
        def _wk_int(w):
            m = re.match(r'^(\d{4})W?(\d{2})$', str(w or '').strip(), re.I)
            return int(m.group(1)) * 100 + int(m.group(2)) if m else 0

        wk_spec_map = {}
        for src_t in ('价格主表', DASHBOARD_PRICE_TABLE):
            for r in (store_tables.get(src_t) or ()):
                r_ind = (r.get('产业') or '').strip()
                r_brand = (r.get('品牌') or '').strip()
                r_model = (r.get('型号') or '').strip()
                if not r_ind or not r_brand or not r_model:
                    continue
                fsp = tuple((r.get(c) or '').strip() for c in FULL_SPEC_COLS)
                known_full_specs.setdefault((r_ind, r_brand, r_model), set()).add(fsp)
                r_cc = (r.get('国家编码') or '').strip().upper()
                r_wk = _wk_int(r.get('周'))
                if r_cc and r_wk > 0:
                    cmk = (r_cc, r_ind, r_brand, r_model)
                    wk_spec_map.setdefault(cmk, {}).setdefault(r_wk, set()).add(fsp)
        for cmk, wm in wk_spec_map.items():
            sorted_ws = sorted(wm.keys())
            recent_ws = sorted_ws[-4:]
            recent_weeks_by_cc_model[cmk] = sorted_ws[-1]
            agg_sp = set()
            for rw in recent_ws:
                agg_sp.update(wm[rw])
            recent_specs_by_cc_model[cmk] = agg_sp

    new_countries = {}
    new_brands = {}
    similar_products = {}
    new_products = {}
    new_configs = {}
    new_full_specs = {}
    incoming_specs_by_cc_model = {}
    incoming_max_wk_by_cc_model = {}
    new_platforms = {}
    new_weeks = {}

    for line, row in rows_with_line:
        # 1. 国家核对
        if '国家编码' in row or '国家名' in row or table in ('价格主表', DASHBOARD_PRICE_TABLE, '国家默认平台', '对比品牌配置', '补采任务'):
            raw_cc = (row.get('国家编码') or '').strip()
            raw_name = (row.get('国家名') or '').strip()
            raw_ccy = (row.get('币种') or '').strip()
            cc_key = raw_cc.upper()
            resolved_cc = raw_cc
            if (raw_cc or raw_name) and cc_key not in by_code:
                gk = (raw_cc, raw_name, raw_ccy)
                entry = new_countries.setdefault(gk, {
                    'code': raw_cc,
                    'rawName': raw_name,
                    'region': (row.get('区域') or '').strip(),
                    'currency': raw_ccy,
                    'rowCount': 0,
                    'sampleLines': [],
                    'suggestions': _suggest_countries(raw_name, raw_cc, raw_ccy, country_recs, by_ccy),
                })
                entry['rowCount'] += 1
                if line is not None and len(entry['sampleLines']) < 5:
                    entry['sampleLines'].append(line)
        elif '国家' in row:
            raw_cc = (row.get('国家') or '').strip()
            resolved_cc = raw_cc
            if raw_cc and raw_cc.upper() not in by_code and V.nk(raw_cc) not in by_name_nk:
                gk = (raw_cc, '', '')
                entry = new_countries.setdefault(gk, {
                    'code': raw_cc,
                    'rawName': '',
                    'currency': '',
                    'rowCount': 0,
                    'sampleLines': [],
                    'suggestions': _suggest_countries(raw_cc, raw_cc, '', country_recs, by_ccy),
                })
                entry['rowCount'] += 1
                if line is not None and len(entry['sampleLines']) < 5:
                    entry['sampleLines'].append(line)
        else:
            resolved_cc = ''

        # 2. 产品与品牌核对（精确 → 已有型号新配置 → 疑似同款 → 完全新增产品 / 新增品牌）
        if table in ('价格主表', DASHBOARD_PRICE_TABLE, '销量表', '对标表', '链接运营表', '补采任务', '产品树'):
            for ind, brand, model in _extract_row_products(table, row):
                if brand and brand not in known_tree_brands:
                    bk = (ind, brand)
                    b_confirmed = (row.get('新增型号') or '').strip() == '是'
                    b_entry = new_brands.setdefault(bk, {
                        'industry': ind,
                        'brand': brand,
                        'models': [],
                        '_modelSet': set(),
                        'rowCount': 0,
                        'sampleLines': [],
                        'confirmed': b_confirmed,
                    })
                    if model and model not in b_entry['_modelSet']:
                        b_entry['_modelSet'].add(model)
                        b_entry['models'].append(model)
                    if not b_confirmed:
                        b_entry['confirmed'] = False
                    b_entry['rowCount'] += 1
                    if line is not None and len(b_entry['sampleLines']) < 5:
                        b_entry['sampleLines'].append(line)
                is_exact = ((ind, brand, model) in exact_triple) if ind else ((brand, model) in exact_pair)
                if is_exact:
                    # 已有型号：进一步检查该行的 配置1..5 是否在产品树中缺席
                    if is_price_table and ind:
                        cfg_tuple = tuple((row.get(c) or '').strip() for c in CONFIG_COLS)
                        known_cfgs = configs_by_model.get((ind, brand, model)) or set()
                        if known_cfgs and cfg_tuple not in known_cfgs:
                            ck = (ind, brand, model, cfg_tuple)
                            is_cfg_confirmed = (row.get('新增配置') or '').strip() == '是'
                            c_entry = new_configs.setdefault(ck, {
                                'industry': ind,
                                'brand': brand,
                                'model': model,
                                'cfg1': cfg_tuple[0],
                                'cfg2': cfg_tuple[1],
                                'cfg3': cfg_tuple[2],
                                'cfg4': cfg_tuple[3],
                                'cfg5': cfg_tuple[4] if len(cfg_tuple) > 4 else '',
                                'cfgLabel': _cfg_label(cfg_tuple),
                                'series': series_by_model.get((ind, brand, model), ''),
                                'existingConfigs': sorted(
                                    [
                                        {
                                            'cfg1': ec[0], 'cfg2': ec[1], 'cfg3': ec[2], 'cfg4': ec[3],
                                            'cfg5': ec[4] if len(ec) > 4 else '',
                                            'label': _cfg_label(ec),
                                        }
                                        for ec in known_cfgs
                                    ],
                                    key=lambda x: x['label'],
                                ),
                                'confirmed': is_cfg_confirmed,
                                'rowCount': 0,
                                'sampleLines': [],
                            })
                            if is_cfg_confirmed:
                                c_entry['confirmed'] = True
                            c_entry['rowCount'] += 1
                            if line is not None and len(c_entry['sampleLines']) < 5:
                                c_entry['sampleLines'].append(line)
                        # 2b. 五列全规格核对（配置1..5，捕捉穿戴/平板口径新增或漂移）
                        full_tuple = tuple((row.get(c) or '').strip() for c in FULL_SPEC_COLS)
                        cc_up = (resolved_cc or (row.get('国家编码') or '')).strip().upper()
                        if cc_up:
                            cmk = (cc_up, ind, brand, model)
                            incoming_specs_by_cc_model.setdefault(cmk, set()).add(full_tuple)
                            mw = re.match(r'^(\d{4})W?(\d{2})$', str(row.get('周') or '').strip(), re.I)
                            if mw:
                                wn = int(mw.group(1)) * 100 + int(mw.group(2))
                                if wn > incoming_max_wk_by_cc_model.get(cmk, 0):
                                    incoming_max_wk_by_cc_model[cmk] = wn
                        known_full = known_full_specs.get((ind, brand, model))
                        if known_full and full_tuple not in known_full:
                            fk = (ind, brand, model, full_tuple)
                            if fk not in new_full_specs:
                                filled = [i for i, v in enumerate(full_tuple) if v]
                                has_non_empty_known = any(any(x for x in ks) for ks in known_full)
                                is_subset = bool(filled) and any(
                                    len([i for i, v in enumerate(ks) if v]) > len(filled)
                                    and all(ks[i] == full_tuple[i] for i in filled)
                                    for ks in known_full
                                )
                                same_base2 = any(ks[:2] == full_tuple[:2] and any(ks[:2]) for ks in known_full)
                                if not filled and has_non_empty_known:
                                    reason = '空规格漂移（历史数据均有具体规格，易生成前台「默认」碎片）'
                                elif is_subset:
                                    reason = '残缺子集（漏填部分规格维度）'
                                elif same_base2:
                                    reason = '网络制式 / 材质 / 特殊颜色口径新增或变化'
                                else:
                                    reason = '新增 5 维规格组合'
                                new_full_specs[fk] = {
                                    'industry': ind,
                                    'brand': brand,
                                    'model': model,
                                    'fullSpec': list(full_tuple),
                                    'specLabel': _cfg_label(full_tuple),
                                    'suspectedReason': reason,
                                    'isSuspectedDrift': (not filled and has_non_empty_known) or is_subset or same_base2,
                                    'existingFullSpecs': sorted(
                                        [{'spec': list(ks), 'label': _cfg_label(ks)} for ks in known_full],
                                        key=lambda x: x['label'],
                                    ),
                                    'rowCount': 0,
                                    'sampleLines': [],
                                }
                            f_entry = new_full_specs[fk]
                            f_entry['rowCount'] += 1
                            if line is not None and len(f_entry['sampleLines']) < 5:
                                f_entry['sampleLines'].append(line)
                    continue
                cands = _match_similar_product(ind, brand, model, prod_cands)
                gk = (ind, brand, model)
                is_confirmed_new = (
                    (row.get('新增型号') or '').strip() == '是'
                    or any(k in confirmed_set for k in (f'{ind}|{brand}|{model}', f'{brand}|{model}', model))
                )
                if cands and not is_confirmed_new:
                    entry = similar_products.setdefault(gk, {
                        'industry': ind,
                        'brand': brand,
                        'rawModel': model,
                        'suggestedSeries': _infer_suggested_series(ind, brand, model, series_options_by_key, cands),
                        'rowCount': 0,
                        'sampleLines': [],
                        'candidates': cands,
                    })
                    entry['rowCount'] += 1
                    if line is not None and len(entry['sampleLines']) < 5:
                        entry['sampleLines'].append(line)
                else:
                    entry = new_products.setdefault(gk, {
                        'industry': ind,
                        'brand': brand,
                        'model': model,
                        'series': (row.get('系列') or '').strip(),
                        'suggestedSeries': _infer_suggested_series(ind, brand, model, series_options_by_key, cands),
                        'rowCount': 0,
                        'sampleLines': [],
                        **({'confirmed': True} if is_confirmed_new else {}),
                    })
                    if not entry.get('series') and (row.get('系列') or '').strip():
                        entry['series'] = (row.get('系列') or '').strip()
                    if is_confirmed_new:
                        entry['confirmed'] = True
                    entry['rowCount'] += 1
                    if line is not None and len(entry['sampleLines']) < 5:
                        entry['sampleLines'].append(line)

        # 3. 平台核对
        plat = (row.get('平台') or '').strip()
        if plat and resolved_cc and (resolved_cc, plat) not in known_platforms:
            pk = (resolved_cc, plat)
            entry = new_platforms.setdefault(pk, {
                'country': resolved_cc,
                'platform': plat,
                'confirmed': (row.get('新增平台') or '').strip() == '是',
                'rowCount': 0,
            })
            if (row.get('新增平台') or '').strip() == '是':
                entry['confirmed'] = True
            entry['rowCount'] += 1

        # 4. 新周次核对（时间匹配表）
        if is_price_table:
            wk = (row.get('周') or '').strip()
            if wk and wk not in known_weeks and pack_builder.iso_week_info(wk):
                w_entry = new_weeks.setdefault(wk, {'week': wk, 'rowCount': 0})
                w_entry['rowCount'] += 1

    nc_list = sorted(new_countries.values(), key=lambda x: (-x['rowCount'], x['code'], x['rawName']))
    nb_list = []
    for x in sorted(new_brands.values(), key=lambda item: (-item['rowCount'], item['industry'], item['brand'])):
        nb_list.append({
            'industry': x['industry'],
            'brand': x['brand'],
            'models': sorted(x['models']),
            'rowCount': x['rowCount'],
            'sampleLines': x['sampleLines'],
            'confirmed': x['confirmed'],
        })
    sp_list = sorted(similar_products.values(), key=lambda x: (-x['rowCount'], x['brand'], x['rawModel']))
    np_list = sorted(new_products.values(), key=lambda x: (-x['rowCount'], x['brand'], x['model']))
    ncfg_list = sorted(new_configs.values(), key=lambda x: (-x['rowCount'], x['brand'], x['model'], x['cfgLabel']))
    nfsp_list = sorted(new_full_specs.values(), key=lambda x: (0 if x['isSuspectedDrift'] else 1, -x['rowCount'], x['brand'], x['model'], x['specLabel']))
    npf_list = sorted(new_platforms.values(), key=lambda x: (-x['rowCount'], x['country'], x['platform']))
    nw_list = sorted(new_weeks.values(), key=lambda x: x['week'])

    # 5. 识别本批增量中「在售旧规格消失」（尤其同时出现新规格时，高概率为口径替换漂移）
    missing_active_specs = []
    if is_price_table and incoming_specs_by_cc_model:
        new_full_models = {(x['industry'], x['brand'], x['model']) for x in nfsp_list}
        for cmk, inc_specs in incoming_specs_by_cc_model.items():
            recent_sp = recent_specs_by_cc_model.get(cmk)
            if not recent_sp:
                continue
            dropped = sorted(recent_sp - inc_specs, key=_cfg_label)
            if not dropped:
                continue
            cc_k, ind_k, brand_k, model_k = cmk
            has_replacement = (ind_k, brand_k, model_k) in new_full_models
            inc_wk = incoming_max_wk_by_cc_model.get(cmk, 0)
            prev_wk = recent_weeks_by_cc_model.get(cmk, 0)
            # 仅在「同时冒出新规格」或「导入周 >= 现有最新周且该型号在售规格缺失」时提示，避免单条补录误报
            if has_replacement or (inc_wk >= prev_wk and len(inc_specs) >= 1 and len(recent_sp) >= 2):
                missing_active_specs.append({
                    'cc': cc_k,
                    'industry': ind_k,
                    'brand': brand_k,
                    'model': model_k,
                    'hasDriftReplacement': has_replacement,
                    'missingSpecs': [{'spec': list(sp), 'label': _cfg_label(sp)} for sp in dropped],
                    'incomingSpecs': [{'spec': list(sp), 'label': _cfg_label(sp)} for sp in sorted(inc_specs, key=_cfg_label)],
                })
        missing_active_specs.sort(key=lambda x: (0 if x['hasDriftReplacement'] else 1, x['cc'], x['brand'], x['model']))

    return {
        'newCountries': nc_list,
        'newBrands': nb_list,
        'similarProducts': sp_list,
        'newProducts': np_list,
        'newConfigs': ncfg_list,
        'newFullSpecs': nfsp_list,
        'missingActiveSpecs': missing_active_specs,
        'newPlatforms': npf_list,
        'newWeeks': nw_list,
        'seriesOptionsByKey': series_options_by_key,
        'summary': {
            'totalRows': len(rows_with_line),
            'newCountryCount': len(nc_list),
            'newBrandCount': len(nb_list),
            'newProductCount': len(np_list),
            'similarProductCount': len(sp_list),
            'newConfigCount': len(ncfg_list),
            'newFullSpecCount': len(nfsp_list),
            'missingActiveSpecCount': len(missing_active_specs),
            'newPlatformCount': len(npf_list),
            'newWeekCount': len(nw_list),
        },
    }
