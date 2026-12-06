# ============================================================
# 通用原始「全量表」智能清洗与实体对齐引擎（2026-12-06）。
# 原则：100% 通用规则——严禁在代码里硬编码任何具体型号、品牌、国家或平台名录，
# 所有国家 / 产品 / 传播名 / 平台识别全部动态读取当前系统表（产品树 / 国家默认平台 / 价格主表）。
# ============================================================
import csv
import difflib
import io
import re
from collections import defaultdict
from datetime import date, timedelta

import tables
import validate as V
import xlsx_io
from tables import INDUSTRIES, TABLES

# 标准模板核心列（33 列，与 store.TABLES['价格主表']['columns'] 同序）
PRICE_STD_COLUMNS = list(TABLES['价格主表']['columns'])
PRICE_TEMPLATE_COLUMNS = PRICE_STD_COLUMNS + ['新增型号', '系列', '新增平台', '新增国家']

# 原始全量表常见双语表头中文主标题签名（只描述字段语义，不含任何业务实体名）
RAW_FULL_SIGNATURES = frozenset({
    '时间周期',
    '型号规格',
    '国家/地区',
    '平台成交价-本币',
    '平台建议零售价-本币',
    '汇率',
    '显示店铺名称',
    '网址链接',
    '截图命名',
})

# 纯通用品类英文/常见同义词 → 系统标准产业代码（仅映射到 tables.INDUSTRIES）
_GENERIC_INDUSTRY_MAP = {
    'smartphone': '手机',
    'smartphones': '手机',
    'phone': '手机',
    'phones': '手机',
    'mobile': '手机',
    'mobilephone': '手机',
    'tablet': '平板',
    'tablets': '平板',
    'pad': '平板',
    'wearable': '穿戴',
    'wearables': '穿戴',
    'watch': '穿戴',
    'smartwatch': '穿戴',
    'smartwatches': '穿戴',
    'band': '穿戴',
    '手表': '穿戴',
    '手环': '穿戴',
    '智能手表': '穿戴',
    'audio': '音频',
    'earphone': '音频',
    'earphones': '音频',
    'earbuds': '音频',
    'headphone': '音频',
    'headphones': '音频',
    'tws': '音频',
    'speaker': '音频',
    '耳机': '音频',
    '音箱': '音频',
    'iot': 'IoT',
    'router': 'IoT',
    'pc': 'PC',
    'laptop': 'PC',
    'laptops': 'PC',
    'notebook': 'PC',
    'desktop': 'PC',
    '笔记本': 'PC',
    '电脑': 'PC',
}

_WEEK_FLEX_RE = re.compile(r'^\s*([0-9]{4})\s*[-_/]?\s*W?\s*([0-9]{1,2})\s*$', re.I)
_TIME_SUFFIX_RE = re.compile(r'(?:[\sT]+[0-9]{1,2}:[0-9]{2}(?::[0-9]{2})?(?:\.[0-9]+)?(?:\s*(?:Z|[+-][0-9]{2}:?[0-9]{2}))?)\s*$', re.I)
_EXCEL_SERIAL_RE = re.compile(r'^[0-9]{5}(?:\.[0-9]+)?$')
_ASCII_INT_RE = re.compile(r'^[0-9]+$')
_MEM_SPEC_RE = re.compile(r'(?<![A-Za-z0-9])([0-9]{1,3}\s*\+\s*[0-9]{1,4}\s*(?:GB|TB)|[0-9]{1,4}\s*(?:GB|TB))(?![A-Za-z0-9])', re.I)
_WATCH_SPEC_RE = re.compile(r'(?<![0-9])([0-9]{2}(?:\.[0-9]+)?\s*mm)(?![A-Za-z0-9])', re.I)
_PCT_STRIP_RE = re.compile(r'%+$')

_MATERIAL_RULES = (
    (re.compile(r'钛金属|钛合金|titanium', re.I), '钛金属'),
    (re.compile(r'不锈钢|stainless(?:\s+steel)?', re.I), '不锈钢'),
    (re.compile(r'铝合金|铝金属|alumin(?:um|ium)', re.I), '铝合金'),
    (re.compile(r'陶瓷|ceramic', re.I), '陶瓷'),
    (re.compile(r'真皮|皮革|leather', re.I), '真皮'),
    (re.compile(r'氟橡胶|硅胶|fluoroelastomer|silicone|rubber', re.I), '氟橡胶'),
)

_TABLET_NET_RULES = (
    (re.compile(r'(?<![A-Za-z0-9])(?:wi-?fi|wlan|无线)(?![A-Za-z0-9])', re.I), 'WiFi'),
    (re.compile(r'(?<![A-Za-z0-9])(?:5g|4g|lte|cellular|蜂窝|插卡)(?![A-Za-z0-9])', re.I), '蜂窝'),
)

_WEARABLE_NET_RULES = (
    (re.compile(r'(?<![A-Za-z0-9])(?:lte|esim|4g|5g|cellular|蜂窝)(?![A-Za-z0-9])', re.I), 'LTE'),
    (re.compile(r'(?<![A-Za-z0-9])(?:bluetooth|bt|蓝牙)(?![A-Za-z0-9])', re.I), '蓝牙'),
)

_GENERIC_NET_RULES = (
    (re.compile(r'(?<![A-Za-z0-9])5g(?![A-Za-z0-9])', re.I), '5G'),
    (re.compile(r'(?<![A-Za-z0-9])4g(?![A-Za-z0-9])', re.I), '4G'),
    (re.compile(r'(?<![A-Za-z0-9])lte(?![A-Za-z0-9])', re.I), 'LTE'),
    (re.compile(r'(?<![A-Za-z0-9])(?:wi-?fi|wlan)(?![A-Za-z0-9])', re.I), 'WiFi'),
    (re.compile(r'(?<![A-Za-z0-9])(?:bluetooth|bt|蓝牙)(?![A-Za-z0-9])', re.I), '蓝牙'),
)


class RawFullTableDetected(ValueError):
    """标准导入检测到原始「全量表」双语 / 未规范化结构时抛出，引导前端切入智能清洗流程。"""

    def __init__(self, sheet=None, matched_columns=(), message=None):
        self.sheet = sheet
        self.matched_columns = list(matched_columns)
        msg = message or '检测到原始「全量表」格式（含双语表头或未拆分规格列），请切换至「原始全量表智能清洗」完成核对后导出或入库'
        super().__init__(msg)


def normalize_raw_header(header):
    """剥离中英文换行表头的第二行英文并收整空白。"""
    text = str(header or '').strip()
    if not text:
        return ''
    first_line = text.splitlines()[0]
    return re.sub(r'\s+', ' ', first_line).strip()


def _decode_csv_text(data):
    encs = ('utf-16', 'utf-8-sig', 'gb18030') if data[:2] in (b'\xff\xfe', b'\xfe\xff') else ('utf-8-sig', 'gb18030')
    for enc in encs:
        try:
            return data.decode(enc)
        except UnicodeDecodeError:
            continue
    return None


def _read_csv_raw(data):
    text = _decode_csv_text(data)
    if text is None:
        raise ValueError('文件既不是 xlsx，也不是 UTF-8 / UTF-16 / GBK 编码的 csv')
    reader = csv.reader(io.StringIO(text))
    it = iter(reader)
    try:
        head = next(it, None)
    except csv.Error as e:
        raise ValueError(f'CSV 格式有误：{e}') from e
    cols = [str(c).strip() for c in head] if head else []
    seen_cols = set()
    dups = []
    for c in cols:
        if c and c in seen_cols and c not in dups:
            dups.append(c)
        if c:
            seen_cols.add(c)
    if dups:
        raise ValueError(f'表头存在重复列名：{"、".join(dups)}')
    last = reader.line_num
    numbered = []
    try:
        for line in it:
            first = last + 1
            last = reader.line_num
            if not any(str(x).strip() for x in line):
                continue
            if len(numbered) >= xlsx_io.MAX_ROWS:
                raise ValueError(f'数据超过上限 {xlsx_io.MAX_ROWS} 行，请拆分后再导入')
            row = {c: (line[i] if i < len(line) else '') for i, c in enumerate(cols) if c}
            numbered.append((first, row))
    except csv.Error as e:
        raise ValueError(f'CSV 格式有误：{e}') from e
    return cols, numbered, {}


def _load_raw_sheet(data):
    """读取上传文件用于检测或清洗：优先匹配「全量数据」页签或首个签名命中的页签。"""
    if xlsx_io.is_xlsx(data):
        sheets = xlsx_io.list_xlsx_sheets(data)
        names = [name for name, _ in sheets]
        ordered = (['全量数据'] if '全量数据' in names else []) + [n for n in names if n != '全量数据']
        fallback = (None, [], [], {})
        for idx, sh in enumerate(ordered):
            cols, numbered, hrefs = xlsx_io.read_xlsx_rows(data, sheet_name=sh)
            if idx == 0:
                fallback = (sh, cols, numbered, hrefs)
            norm_cols = [normalize_raw_header(c) for c in cols]
            hits = [c for c in norm_cols if c in RAW_FULL_SIGNATURES]
            if len(hits) >= 3 and not ('国家编码' in norm_cols and '平台成交价' in norm_cols):
                return sh, cols, numbered, hrefs
        return fallback
    cols, numbered, hrefs = _read_csv_raw(data)
    return None, cols, numbered, hrefs


def detect_raw_full_table(data):
    """检测字节流是否属于原始「全量表」格式。返回 (is_raw, sheet_name, matched_columns)。"""
    try:
        sh, cols, _, _ = _load_raw_sheet(data)
    except Exception:  # noqa: BLE001 —— 检测阶段不阻断正常错误通道
        return False, None, []
    norm_cols = [normalize_raw_header(c) for c in cols]
    if '国家编码' in norm_cols and '平台成交价' in norm_cols:
        return False, None, []
    matched = [c for c in norm_cols if c in RAW_FULL_SIGNATURES]
    if len(matched) >= 3:
        return True, sh, matched
    return False, None, []


def _normalize_industry(raw_ind):
    txt = str(raw_ind or '').strip()
    if not txt:
        return ''
    for ind in INDUSTRIES:
        if txt.lower() == ind.lower():
            return ind
    mapped = _GENERIC_INDUSTRY_MAP.get(txt.lower())
    if mapped:
        return mapped
    return txt


def _normalize_week(raw_week, crawl_date):
    w = str(raw_week or '').strip()
    if w:
        m = _WEEK_FLEX_RE.match(w)
        if m and 'w' in w.lower():
            norm = f'{int(m.group(1)):04d}W{int(m.group(2)):02d}'
            if V.iso_week_bounds(norm) is not None:
                return norm
    if crawl_date:
        iso = V.iso_week_of(crawl_date)
        if iso:
            return iso
    return ''


def _normalize_bundle(raw_val):
    s = str(raw_val or '').strip().lower()
    if s in ('是', 'true', '1', 'y', 'yes', 'combo', 'bundle', '套装', '组合'):
        return '是'
    return '否'


def parse_spec_generic(spec, industry=''):
    """纯正则从合并「型号规格」文本拆解出标准配置列与颜色。零具体型号 / 品牌逻辑。"""
    text = re.sub(r'\s+', ' ', str(spec or '').strip())
    out = {'配置1': '', '配置2': '', '网络制式': '', '材质': '', '颜色': ''}
    if not text:
        return out

    work = text

    def take(pattern):
        nonlocal work
        m = pattern.search(work)
        if not m:
            return ''
        val = m.group(1) if m.lastindex else m.group(0)
        work = (work[:m.start()] + ' ' + work[m.end():]).strip()
        return val.strip()

    mem = take(_MEM_SPEC_RE)
    if mem:
        mem = re.sub(r'\s+', '', mem).upper()

    watch_sz = take(_WATCH_SPEC_RE)
    if watch_sz:
        watch_sz = re.sub(r'\s+', '', watch_sz).lower()

    screen = ''
    for token in ('柔光屏', '纳米玻璃'):
        if token in work:
            screen = token
            work = work.replace(token, ' ', 1).strip()
            break

    net = ''
    net_rules = _TABLET_NET_RULES if industry == '平板' else _WEARABLE_NET_RULES if industry == '穿戴' else _GENERIC_NET_RULES
    for pat, canon in net_rules:
        if pat.search(work):
            net = canon
            work = pat.sub(' ', work).strip()
            break

    material = ''
    for pat, canon in _MATERIAL_RULES:
        if pat.search(work):
            material = canon
            work = pat.sub(' ', work).strip()
            break

    rem = re.sub(r'^[\s\-/,|、·]+|[\s\-/,|、·]+$', '', re.sub(r'[\s/,|]+', ' ', work)).strip()

    if industry == '手机':
        out['配置1'] = mem
        out['网络制式'] = net
        out['材质'] = material
        out['颜色'] = rem
    elif industry == '平板':
        out['配置1'] = mem
        out['配置2'] = screen
        out['网络制式'] = net
        out['材质'] = material
        out['颜色'] = rem
    elif industry == '穿戴':
        out['配置1'] = watch_sz
        out['网络制式'] = net
        out['材质'] = material
        out['颜色'] = rem
    elif industry in ('音频', 'IoT'):
        out['网络制式'] = net
        out['材质'] = material
        out['颜色'] = rem
    elif industry == 'PC':
        # PC 支持 配置1(处理器/规格首段) + 配置2(内存存储)
        out['配置2'] = mem
        if watch_sz:
            out['配置1'] = watch_sz
        elif screen:
            out['配置1'] = screen
        elif rem:
            parts = rem.split(' ')
            if len(parts) >= 2:
                out['配置1'] = ' '.join(parts[:-1])
                rem = parts[-1]
            else:
                out['配置1'] = rem
                rem = ''
        out['网络制式'] = net
        out['材质'] = material
        out['颜色'] = rem
    else:
        out['配置1'] = mem or watch_sz
        out['配置2'] = screen
        out['网络制式'] = net
        out['材质'] = material
        out['颜色'] = rem
    return out


def _country_index(store_tables):
    rows = store_tables.get('国家默认平台') or []
    by_code = {}
    by_name_nk = {}
    by_ccy = defaultdict(list)
    records = []
    for r in rows:
        code = (r.get('国家编码') or '').strip()
        if not code:
            continue
        rec = {
            'code': code,
            'name': (r.get('国家名') or '').strip(),
            'region': (r.get('区域') or '').strip(),
            'currency': (r.get('币种') or '').strip(),
            'defaultPlatform': (r.get('默认平台') or '').strip(),
        }
        records.append(rec)
        by_code[code.upper()] = rec
        if rec['name']:
            by_name_nk[V.nk(rec['name'])] = rec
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
    for r in tree_rows:
        ind = (r.get('产业') or '').strip()
        brand = (r.get('品牌') or '').strip()
        model = (r.get('型号') or '').strip()
        mkt = (r.get('传播名') or '').strip()
        series = (r.get('系列') or '').strip()
        if not model:
            continue
        exact_triple.add((ind, brand, model))
        exact_pair.add((brand, model))
        k = (ind, brand, model)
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
    return exact_triple, exact_pair, list(unique_cands.values())


def _match_similar_product(ind, brand, model, cands):
    """按 型号 nk / 传播名 nk / 同产业同品牌模糊相似度匹配疑似同款，返回去重后的候选列表。"""
    m_nk = V.nk(model)
    bm_nk = V.nk(f'{brand} {model}'.strip())
    if not m_nk:
        return []
    b_low = brand.lower()
    hits = {}

    def add_hit(c, match_type, score):
        key = (c['brand'], c['model'], match_type)
        prev = hits.get(key)
        if prev is None or score > prev['score']:
            hits[key] = {
                'brand': c['brand'],
                'model': c['model'],
                'marketingName': c['marketingName'],
                'series': c['series'],
                'matchType': match_type,
                'score': round(float(score), 3),
            }

    for c in cands:
        same_ind = not ind or not c['industry'] or ind == c['industry']
        if not same_ind:
            continue
        same_brand = not b_low or not c['brand'] or b_low == c['brand'].lower()
        if c['_model_nk'] and m_nk == c['_model_nk'] and same_brand:
            add_hit(c, 'exact_nk', 1.0)
            continue
        if c['_mkt_nk'] and (m_nk == c['_mkt_nk'] or (bm_nk and bm_nk == c['_mkt_nk'])):
            if same_brand or (b_low and b_low in c['_mkt_nk']):
                add_hit(c, 'marketing_name', 0.98)
                continue
        if same_brand:
            best = difflib.SequenceMatcher(None, m_nk, c['_model_nk']).ratio() if c['_model_nk'] else 0.0
            if c['_mkt_nk']:
                best = max(best, difflib.SequenceMatcher(None, m_nk, c['_mkt_nk']).ratio())
            if best >= 0.78:
                add_hit(c, 'fuzzy', best)

    ordered = sorted(hits.values(), key=lambda x: (-x['score'], x['model']))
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


def build_entity_check(table, rows_with_line, store_tables):
    """通用实体核对：检查新增国家、新增产品、疑似同款异名（匹配 产品树.型号 与 产品树.传播名）与新平台。"""
    by_code, by_name_nk, by_ccy, country_recs = _country_index(store_tables)
    exact_triple, exact_pair, prod_cands = _product_index(store_tables)
    known_platforms = {
        ((r.get('国家编码') or '').strip(), (r.get('平台') or '').strip())
        for r in (store_tables.get('价格主表') or [])
        if (r.get('平台') or '').strip()
    }
    for r in (store_tables.get('国家默认平台') or []):
        cc = (r.get('国家编码') or '').strip()
        pf = (r.get('默认平台') or '').strip()
        if cc and pf:
            known_platforms.add((cc, pf))

    new_countries = {}
    similar_products = {}
    new_products = {}
    new_platforms = {}

    for line, row in rows_with_line:
        # 1. 国家核对
        if '国家编码' in row or '国家名' in row or table in ('价格主表', '国家默认平台', '对比品牌配置', '补采任务'):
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

        # 2. 产品核对（精确 → 疑似同款[型号nk / 传播名 / 模糊] → 完全新增产品）
        if table in ('价格主表', '销量表', '对标表', '链接运营表', '补采任务', '产品树'):
            for ind, brand, model in _extract_row_products(table, row):
                is_exact = ((ind, brand, model) in exact_triple) if ind else ((brand, model) in exact_pair)
                if is_exact:
                    continue
                cands = _match_similar_product(ind, brand, model, prod_cands)
                gk = (ind, brand, model)
                if cands:
                    entry = similar_products.setdefault(gk, {
                        'industry': ind,
                        'brand': brand,
                        'rawModel': model,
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
                        'rowCount': 0,
                        'sampleLines': [],
                    })
                    entry['rowCount'] += 1
                    if line is not None and len(entry['sampleLines']) < 5:
                        entry['sampleLines'].append(line)

        # 3. 平台核对
        plat = (row.get('平台') or '').strip()
        if plat and resolved_cc and (resolved_cc, plat) not in known_platforms:
            pk = (resolved_cc, plat)
            entry = new_platforms.setdefault(pk, {'country': resolved_cc, 'platform': plat, 'rowCount': 0})
            entry['rowCount'] += 1

    nc_list = sorted(new_countries.values(), key=lambda x: (-x['rowCount'], x['code'], x['rawName']))
    sp_list = sorted(similar_products.values(), key=lambda x: (-x['rowCount'], x['brand'], x['rawModel']))
    np_list = sorted(new_products.values(), key=lambda x: (-x['rowCount'], x['brand'], x['model']))
    npf_list = sorted(new_platforms.values(), key=lambda x: (-x['rowCount'], x['country'], x['platform']))

    return {
        'newCountries': nc_list,
        'similarProducts': sp_list,
        'newProducts': np_list,
        'newPlatforms': npf_list,
        'summary': {
            'totalRows': len(rows_with_line),
            'newCountryCount': len(nc_list),
            'newProductCount': len(np_list),
            'similarProductCount': len(sp_list),
            'newPlatformCount': len(npf_list),
        },
    }


def _normalize_crawl_date(raw):
    text = str(raw or '').strip()
    if not text:
        return None
    direct = V.normalize_date(text)
    if direct:
        return direct
    stripped = _TIME_SUFFIX_RE.sub('', text).strip()
    if stripped and stripped != text:
        from_prefix = V.normalize_date(stripped)
        if from_prefix:
            return from_prefix
    if _EXCEL_SERIAL_RE.fullmatch(text):
        serial = float(text)
        if 35000 <= serial <= 65000:
            return (date(1899, 12, 30) + timedelta(days=int(serial))).isoformat()
    return None


def _resolve_country_for_raw(raw_country, raw_ccy, by_code, by_name_nk, decisions):
    cmap = (decisions or {}).get('countryMap')
    if cmap is None:
        cmap = {}
    elif not isinstance(cmap, dict):
        raise ValueError('decisions.countryMap 必须是对象')
    raw_text = str(raw_country or '').strip()
    mapped = cmap.get(raw_text) if raw_text else None
    if isinstance(mapped, dict):
        code = str(mapped.get('code') or '').strip()
        if code:
            rec = by_code.get(code.upper()) or {}
            return {
                'code': rec.get('code') or code,
                'name': str(mapped.get('name') or rec.get('name') or raw_text).strip(),
                'region': str(mapped.get('region') or rec.get('region') or '').strip(),
                'currency': str(mapped.get('currency') or rec.get('currency') or raw_ccy or '').strip(),
                'is_new': code.upper() not in by_code,
            }
    if not raw_text:
        return None
    if raw_text.upper() in by_code:
        rec = by_code[raw_text.upper()]
        return {**rec, 'is_new': False}
    rec = by_name_nk.get(V.nk(raw_text))
    if rec:
        return {**rec, 'is_new': False}
    return None


def _clean_discount(raw_val, local_num, rrp_num):
    txt = str(raw_val or '').strip()
    if txt:
        stripped = _PCT_STRIP_RE.sub('', txt).strip()
        num = V.parse_float(stripped)
        if num is not None:
            rate = (num / 100.0) if ('%' in txt or abs(num) > 1.0) else num
            if 0 < rate <= 1.0 and (rrp_num is None or local_num is None or local_num <= rrp_num):
                rate = -rate
            rate = round(rate, 4)
            return '0' if abs(rate) < 1e-9 else f'{rate:g}'
    if local_num is not None and rrp_num is not None and rrp_num > 0 and local_num <= rrp_num:
        rate = round(local_num / rrp_num - 1.0, 4)
        return '0' if abs(rate) < 1e-9 else f'{rate:g}'
    return ''


def clean_raw_upload(data, store_tables, decisions=None):
    """将公司原始「全量表」清洗为标准 价格主表 格式 + 待人工确认清单 + 实体核对摘要。"""
    if decisions is None:
        decisions = {}
    elif not isinstance(decisions, dict):
        raise ValueError('decisions 必须是对象')
    sheet, raw_cols, numbered, hrefs = _load_raw_sheet(data)
    if not raw_cols:
        raise ValueError('上传的文件没有表头，请确认文件不为空')

    by_raw_norm = {}
    column_mapping = []
    for raw_c in raw_cols:
        norm_c = normalize_raw_header(raw_c)
        if norm_c and norm_c not in by_raw_norm:
            by_raw_norm[norm_c] = raw_c

    mapping_pairs = (
        ('时间周期', '周'),
        ('采集时间', '采集日期'),
        ('国家/地区', '国家编码 / 国家名'),
        ('货币', '币种'),
        ('汇率', '汇率(本币/美元)'),
        ('品类', '产业'),
        ('品牌', '品牌'),
        ('型号', '型号'),
        ('型号规格', '配置1 / 配置2 / 网络制式 / 材质 / 颜色'),
        ('平台', '平台'),
        ('显示店铺名称', '店铺'),
        ('平台成交价-本币', '平台成交价'),
        ('平台建议零售价-本币', '平台划线价'),
        ('平台实际折扣率', '折扣率'),
        ('是否组合销售', '是否套装'),
        ('分期付款', '分期'),
        ('促销政策', '促销权益'),
        ('网址链接', '链接'),
        ('截图命名', '截图'),
    )
    for src_norm, dst_label in mapping_pairs:
        if src_norm in by_raw_norm:
            column_mapping.append({'source': src_norm, 'target': dst_label})

    by_code, by_name_nk, _, _ = _country_index(store_tables)
    exact_triple, _, _ = _product_index(store_tables)
    catalogs = V.build_catalogs(store_tables)
    known_platforms = catalogs.get('platforms') or set()

    model_map = decisions.get('modelMap')
    if model_map is None:
        model_map = {}
    elif not isinstance(model_map, dict):
        raise ValueError('decisions.modelMap 必须是对象')
    series_map = decisions.get('seriesMap')
    if series_map is None:
        series_map = {}
    elif not isinstance(series_map, dict):
        raise ValueError('decisions.seriesMap 必须是对象')
    auto_declare_new = bool(decisions.get('autoDeclareNew', False))
    skip_raw = decisions.get('skipLines')
    if skip_raw is None:
        skip_raw = []
    elif not isinstance(skip_raw, (list, tuple, set)):
        raise ValueError('decisions.skipLines 必须是数组')
    skip_lines = {int(str(x).strip()) for x in skip_raw if _ASCII_INT_RE.fullmatch(str(x).strip())}

    def cell(r, norm_name, line_no=None, prefer_href=False):
        raw_c = by_raw_norm.get(norm_name)
        if not raw_c:
            return ''
        if prefer_href and line_no is not None:
            url = (hrefs.get(line_no, {}) or {}).get(raw_c)
            if url:
                return str(url).strip()
        return str(r.get(raw_c) or '').strip()

    cleaned_with_line = []
    review_rows = []
    unresolved_countries = set()
    out_cols = list(PRICE_TEMPLATE_COLUMNS if auto_declare_new else PRICE_STD_COLUMNS)

    for line_no, raw_r in numbered:
        if line_no in skip_lines:
            continue

        crawl_raw = cell(raw_r, '采集时间') or cell(raw_r, '采集日期')
        crawl_date = _normalize_crawl_date(crawl_raw) or ''
        week_raw = cell(raw_r, '时间周期') or cell(raw_r, '周')
        week = _normalize_week(week_raw, crawl_date)

        raw_country = cell(raw_r, '国家/地区') or cell(raw_r, '国家编码')
        raw_ccy = cell(raw_r, '货币') or cell(raw_r, '币种')
        country_info = _resolve_country_for_raw(raw_country, raw_ccy, by_code, by_name_nk, decisions)

        raw_ind = cell(raw_r, '品类') or cell(raw_r, '产业')
        ind = _normalize_industry(raw_ind)
        brand = cell(raw_r, '品牌')
        model = cell(raw_r, '型号')
        series_val = cell(raw_r, '系列')

        # 用户已确认的同款映射（支持 ind|brand|model、brand|model、model 三级查找）
        mapped_model = None
        for mk in (f'{ind}|{brand}|{model}', f'{brand}|{model}', model):
            if mk in model_map:
                mapped_model = model_map[mk]
                break
        if isinstance(mapped_model, dict):
            brand = str(mapped_model.get('brand') or brand).strip()
            model = str(mapped_model.get('model') or model).strip()
        elif isinstance(mapped_model, str) and mapped_model.strip():
            model = mapped_model.strip()

        spec_raw = cell(raw_r, '型号规格')
        parsed_spec = parse_spec_generic(spec_raw, ind)
        if not parsed_spec['颜色']:
            raw_color = cell(raw_r, '颜色')
            if raw_color:
                parsed_spec['颜色'] = raw_color

        platform = cell(raw_r, '平台')
        if platform:
            canon_plat = (catalogs.get('platform_by_nk') or {}).get(V.nk(platform))
            if canon_plat:
                platform = canon_plat
        store_name = cell(raw_r, '显示店铺名称') or cell(raw_r, '店铺名称') or cell(raw_r, '店铺')
        fx_raw = cell(raw_r, '汇率') or cell(raw_r, '汇率(本币/美元)')
        ccy = (country_info['currency'] if country_info and country_info.get('currency') else raw_ccy).strip()
        fx_val = V.parse_float(fx_raw)
        if (fx_val is None or fx_val <= 0) and ccy and ccy in catalogs.get('fx_median', {}):
            fx_val = catalogs['fx_median'][ccy]
        price_raw = cell(raw_r, '平台成交价-本币') or cell(raw_r, '平台成交价')
        price_val = V.parse_float(price_raw)
        rrp_raw = cell(raw_r, '平台建议零售价-本币') or cell(raw_r, '平台划线价')
        rrp_val = V.parse_float(rrp_raw)

        disc_raw = cell(raw_r, '平台实际折扣率') or cell(raw_r, '平台显示折扣率') or cell(raw_r, '折扣率')
        bundle = _normalize_bundle(cell(raw_r, '是否组合销售') or cell(raw_r, '是否套装'))
        installment = cell(raw_r, '分期付款') or cell(raw_r, '分期')
        promo = cell(raw_r, '促销政策') or cell(raw_r, '促销权益')
        url = cell(raw_r, '网址链接', line_no=line_no, prefer_href=True) or cell(raw_r, '链接', line_no=line_no, prefer_href=True)
        if url and not V.URL_RE.match(url):
            url = ''
        screenshot = cell(raw_r, '截图命名') or cell(raw_r, '截图')
        batch = cell(raw_r, '版本') or '1'
        ver_note = cell(raw_r, '版本说明')

        issues = []
        if country_info is None:
            issues.append(f'未识别国家/地区「{raw_country or "空"}」')
            if raw_country:
                unresolved_countries.add(raw_country)
        if not ind or ind not in INDUSTRIES:
            issues.append(f'未识别产业「{raw_ind or "空"}」')
        if not brand or not model:
            issues.append('缺少品牌或型号')
        if ind == 'PC' and not parsed_spec['配置1']:
            issues.append('PC 缺少处理器配置（配置1）')
        if not platform:
            issues.append('缺少平台')
        if not crawl_date:
            issues.append(f'采集日期不可解析「{crawl_raw or "空"}」')
        if not week:
            issues.append(f'周次不可解析「{week_raw or "空"}」')
        if price_val is None or price_val <= 0:
            issues.append(f'平台成交价非正数「{price_raw or "空"}」')
        if fx_val is None or fx_val <= 0:
            issues.append(f'缺少有效汇率「{fx_raw or "空"}」')
        if not ccy:
            issues.append('缺少币种')

        if issues:
            review_rows.append({
                '原始行号': str(line_no),
                '待确认原因': '；'.join(issues),
                '建议处理': '请补齐国家映射、有效正数成交价/汇率或合法日期后重新校验',
                '时间周期': week_raw,
                '采集日期': crawl_raw,
                '国家/地区': raw_country,
                '货币': raw_ccy,
                '品类': raw_ind,
                '品牌': brand,
                '型号': model,
                '型号规格': spec_raw,
                '平台': platform,
                '平台成交价': price_raw,
                '汇率': fx_raw,
            })
            continue

        row_obj = {c: '' for c in out_cols}
        row_obj.update({
            '行ID': '',
            '周': week,
            '版本': batch,
            '版本说明': ver_note,
            '采信': '',
            '采集日期': crawl_date,
            '国家编码': country_info['code'],
            '国家名': country_info.get('name') or raw_country,
            '区域': country_info.get('region') or '',
            '币种': ccy,
            '汇率(本币/美元)': f'{fx_val:g}',
            '产业': ind,
            '品牌': brand,
            '型号': model,
            '配置1': parsed_spec['配置1'],
            '配置2': parsed_spec['配置2'],
            '配置3': '',
            '配置4': '',
            '网络制式': parsed_spec['网络制式'],
            '材质': parsed_spec['材质'],
            '颜色': parsed_spec['颜色'],
            '平台': platform,
            '店铺': store_name,
            '平台成交价': f'{price_val:g}',
            '平台划线价': f'{rrp_val:g}' if (rrp_val is not None and rrp_val > 0) else '',
            '折扣率': _clean_discount(disc_raw, price_val, rrp_val),
            '平台成交价(美元)': f'{price_val / fx_val:.2f}',
            '平台划线价(美元)': f'{rrp_val / fx_val:.2f}' if (rrp_val is not None and rrp_val > 0) else '',
            '是否套装': bundle,
            '分期': installment,
            '促销权益': promo,
            '链接': url,
            '截图': screenshot,
        })
        if auto_declare_new:
            is_new_model = (ind, brand, model) not in exact_triple
            row_obj['新增型号'] = '是' if is_new_model else ''
            row_obj['系列'] = str(series_map.get(f'{ind}|{brand}|{model}') or series_val or (model if is_new_model else '')).strip()
            row_obj['新增平台'] = '是' if platform not in known_platforms else ''
            row_obj['新增国家'] = '是' if country_info.get('is_new') else ''
        cleaned_with_line.append((line_no, row_obj))

    entity_check = build_entity_check('价格主表', cleaned_with_line, store_tables)
    return {
        'sheet': sheet or '全量数据',
        'columns': out_cols,
        'columnMapping': column_mapping,
        'totalRawRows': len(numbered),
        'cleanedCount': len(cleaned_with_line),
        'reviewCount': len(review_rows),
        'cleanedWithLine': cleaned_with_line,
        'reviewRows': review_rows,
        'unresolvedCountries': sorted(unresolved_countries),
        'entityCheck': entity_check,
    }


def export_cleaned_xlsx(cleaned_rows, columns=None):
    cols = list(columns or PRICE_STD_COLUMNS)
    return xlsx_io.write_xlsx(cols, list(cleaned_rows), '价格主表')


def export_review_xlsx(review_rows):
    cols = ['原始行号', '待确认原因', '建议处理', '时间周期', '采集日期', '国家/地区', '货币', '品类', '品牌', '型号', '型号规格', '平台', '平台成交价', '汇率']
    return xlsx_io.write_xlsx(cols, list(review_rows), '待人工确认清单')
