# ============================================================
# 通用进料校验（数据重构 2026-12-01）。
# 所有规则与具体型号 / 品牌 / 国家无关：名录来自表自身，格式按产业口径，
# 行键唯一按表 schema。返回逐行结果：
#   {line, rowId, status: 'update'|'new'|'error', reasons: [...], suggestions: [...]}
# 「未变」行（与表内同行ID 的行逐列相同）不重跑规则——历史脏行导出再导入照常通过，
# 存量格式问题的出口是清洁检查，不在这里拦（2026-12-04 审计 F-26，口径待 Eason 定）。
# ============================================================
import math
import re
import unicodedata
from datetime import date, timedelta

import tables
from storage import MYSQL_DASHBOARD_TABLE_MAP, MYSQL_TABLE_MAP
from tables import (ALL_STORE_TABLES, DASHBOARD_PRICE_TABLE, INDUSTRIES, LINK_COLUMNS, LINK_SALES_STATUSES, LINK_SOURCES,
                    POST_ISSUE_TYPES, POST_REVIEW_STATUSES, PROPOSAL_STATUSES, PROPOSAL_TYPES, REGION_CHOICES,
                    RECRAWL_STATUS, ROW_ID_RE, TABLES, is_own_brand, normalize_promo_platforms, parse_number,
                    row_key_of, schema_of, split_brands, valid_row_id)

# 数字一律写 [0-9]：\d 在 Python 里连全角数字也认，而前端 / 文件名 / 字符串比较都只认 ASCII
WEEK_RE = re.compile(r'^([0-9]{4})W([0-9]{2})$')
COUNTRY_CODE_RE = re.compile(r'^[A-Z]{2,4}$')
COUNTRY_CODE_ASCII_RE = re.compile(r'^[A-Za-z]{2,4}$')


def country_col_of(table):
    cols = schema_of(table)['columns']
    if '国家编码' in cols:
        return '国家编码'
    if '国家' in cols:
        return '国家'
    return None


def normalize_country_code_in_row(table, row):
    """将表中的 ASCII 国家编码列（如 sa -> SA、ru -> RU）规范化为大写；空值（全局跨国规则）与非 ASCII 原样保留。"""
    if not isinstance(row, dict):
        return row
    cc_col = country_col_of(table)
    if not cc_col or cc_col not in row:
        return row
    raw_val = (row.get(cc_col) or '').strip()
    if not raw_val:
        return {**row, cc_col: ''} if row.get(cc_col) != '' else row
    if COUNTRY_CODE_ASCII_RE.fullmatch(raw_val):
        up_val = raw_val.upper()
        return {**row, cc_col: up_val} if row.get(cc_col) != up_val else row
    return row
_VARCHAR_RE = re.compile(r'^VARCHAR\(([0-9]+)\)$', re.I)
_TEXT_MAX_UTF8_BYTES = 60_000

_TABLE_COL_MAX_LENS = {}
_TABLE_TEXT_COLS = {}
for _tname, _tspec in {**MYSQL_TABLE_MAP, DASHBOARD_PRICE_TABLE: MYSQL_DASHBOARD_TABLE_MAP[DASHBOARD_PRICE_TABLE]}.items():
    _caps = []
    _texts = []
    for _cn, _sql_c, _ctype in _tspec['columns']:
        _m = _VARCHAR_RE.match(_ctype.strip())
        if _m:
            _caps.append((_cn, int(_m.group(1))))
        elif _ctype.strip().upper() == 'TEXT':
            _texts.append(_cn)
    if _tname in ('价格主表', DASHBOARD_PRICE_TABLE):
        _caps.extend([('新增型号', 64), ('新增平台', 64), ('新增国家', 64), ('新增配置', 64)])
    _TABLE_COL_MAX_LENS[_tname] = tuple(_caps)
    _TABLE_TEXT_COLS[_tname] = tuple(_texts)


def _check_column_lengths(table, row, reasons):
    """按 storage.MYSQL_TABLE_MAP 物理列宽统一校验全部 12 张表的列长边界，确保 CSV 与 MySQL 双模式同回 400。"""
    for col, cap in _TABLE_COL_MAX_LENS.get(table, ()):
        val_len = len((row.get(col) or '').strip())
        if val_len > cap:
            reasons.append(f'列「{col}」长度（{val_len} 字符）超过上限 {cap}')
    for col in _TABLE_TEXT_COLS.get(table, ()):
        raw_val = (row.get(col) or '').strip()
        if raw_val:
            byte_len = len(raw_val.encode('utf-8'))
            if byte_len > _TEXT_MAX_UTF8_BYTES:
                reasons.append(f'列「{col}」长度（{byte_len} 字节）超过上限 {_TEXT_MAX_UTF8_BYTES}')
DATE_RE = re.compile(r'^[0-9]{4}-[0-9]{2}-[0-9]{2}$')
DATE_FLEX_RE = re.compile(r'^([0-9]{4})[-/.]([0-9]{1,2})[-/.]([0-9]{1,2})$')
MEMSTORE_RE = re.compile(r'^[0-9]+\+[0-9]+(GB|TB)$|^[0-9]+(GB|TB)$')
_MEMSTORE_FLEX_PAIR_RE = re.compile(r'^\s*([0-9]+)\s*(?:gb|g)?\s*\+\s*([0-9]+)\s*(g|gb|t|tb)\s*$', re.I)
_MEMSTORE_FLEX_SINGLE_RE = re.compile(r'^\s*([0-9]+)\s*(g|gb|t|tb)\s*$', re.I)
WATCH_SIZE_RE = re.compile(r'^[0-9]+(\.[0-9]+)?mm$')


def normalize_memstore(val):
    """将常见简写存储规格规范化为标准大写 GB/TB：
    - 12+2T / 12+1t -> 12+2TB / 12+1TB
    - 8+256G / 12+512g -> 8+256GB / 12+512GB
    - 1T / 2T -> 1TB / 2TB；64G / 128G / 256G / 512G（>=32）-> 64GB / 128GB / 256GB / 512GB
    （不归一小于 32G 的单值如 12G，避免误把仅写内存的错误放行）。"""
    s = str(val or '').strip()
    if not s:
        return s
    if re.match(r'^[45]\s*G\s*\+', s, re.I):
        return s
    m = _MEMSTORE_FLEX_PAIR_RE.fullmatch(s)
    if m:
        ram, rom, unit = m.group(1), m.group(2), m.group(3).lower()
        return f'{ram}+{rom}{"TB" if unit.startswith("t") else "GB"}'
    m = _MEMSTORE_FLEX_SINGLE_RE.fullmatch(s)
    if m:
        rom, unit = m.group(1), m.group(2).lower()
        if unit.startswith('t'):
            return f'{rom}TB'
        if int(rom) >= 32:
            return f'{rom}GB'
    return s


def normalize_memstore_in_row(table, row):
    """按产业规范化行内的存储配置简写（手机/平板/PC 统一为 配置1）。"""
    if not isinstance(row, dict) or table not in ('价格主表', DASHBOARD_PRICE_TABLE, '产品树', '链接运营表', '销量表', '补采任务', '采后确认表', '产品提议表'):
        return row
    ind = (row.get('产业') or '').strip()
    col = '配置1' if ind in ('手机', '平板', 'PC') else None
    if not col or col not in row:
        return row
    raw_v = (row.get(col) or '').strip()
    if not raw_v:
        return row
    norm_v = normalize_memstore(raw_v)
    if norm_v != row.get(col):
        return {**row, col: norm_v}
    return row
# 版本 / 对标次序：ASCII 正整数、不带前导零、最多 6 位。不能用 isdigit 判——'²'.isdigit() 为真而 int('²') 抛错，
# 会让整批校验被打断（2026-12-04 审计 F-22）
POS_INT_RE = re.compile(r'[1-9][0-9]{0,5}')
MONTH_RE = re.compile(r'^[0-9]{4}(0[1-9]|1[0-2])$')
QUARTER_RE = re.compile(r'^[0-9]{4}Q[1-4]$')

# 变体检查的规范化键：NFKC → 小写 → 去空白与标点；+ 号保留（S25 与 S25+ 是两个型号）
NK_STRIP_RE = re.compile(r'[\s–—/\\()（）\[\]【】"\'“”‘’,，.。·:：;；|、\-_`]+')


_NK_INCH_WORDS_RE = re.compile(r'inches|inch|英寸|吋', re.I)


def nk(s):
    base = _NK_INCH_WORDS_RE.sub('', unicodedata.normalize('NFKC', str(s or '')).lower()).replace("'", '')
    return NK_STRIP_RE.sub('', base)


_TABLET_INCH_RE = re.compile(
    r'(?<![A-Za-z0-9.])([0-9]{1,2}(?:\.[0-9]+)?)(?:[\s\-]*(?:英寸|吋|inch(?:es)?)|\s*(?:″|”|"|′|’|\'))(?![A-Za-z0-9])',
    re.I,
)


def extract_tablet_size(spec_text):
    """从平板型号规格串提取屏幕英寸数（6.0–18.0），规范为 N'（或 N.M'）并从待拆文本中剥离。"""
    text = str(spec_text or '')
    for m in _TABLET_INCH_RE.finditer(text):
        num_str = m.group(1)
        try:
            val = float(num_str)
        except ValueError:
            continue
        if 6.0 <= val <= 18.0:
            clean_num = str(int(val)) if val.is_integer() else num_str.rstrip('0').rstrip('.')
            stripped = re.sub(r'\s+', ' ', (text[:m.start()] + ' ' + text[m.end():])).strip()
            return f"{clean_num}'", stripped
    return '', text


def merge_tablet_size_into_model(model, size_token, brand, ind, exact_triple, tree_by_nk):
    """按价格主表/产品树现网口径把平板屏幕尺寸并入型号名（优先精确命中产品树，已含尺寸则不重复追加）。"""
    m_txt = str(model or '').strip()
    if ind != '平板' or not m_txt or not size_token:
        return m_txt, False
    if _TABLET_INCH_RE.search(m_txt):
        return m_txt, False
    cand = f'{m_txt} {size_token}'
    if exact_triple and (ind, brand, cand) in exact_triple:
        return cand, True
    if tree_by_nk:
        hit = tree_by_nk.get((brand, nk(cand)))
        if hit:
            return hit, True
    if exact_triple and (ind, brand, m_txt) in exact_triple:
        return m_txt, False
    bare = size_token.rstrip("'")
    if bare:
        if '.' in bare and re.search(rf'(?<![A-Za-z0-9.]){re.escape(bare)}(?![0-9.])', m_txt):
            return m_txt, False
        if re.search(rf'(?<![A-Za-z0-9.]){re.escape(bare)}(?:\s+20[0-9]{{2}})?\s*$', m_txt):
            return m_txt, False
    return cand, True


def normalize_date(date_str):
    """兼容 Excel 常见斜杠/单数字日期（2026/9/1、2026-9-1、2026.09.01）→ YYYY-MM-DD；非法返回 None。"""
    raw = (date_str or '').strip()
    m = DATE_FLEX_RE.match(raw)
    if not m:
        return None
    try:
        return date(int(m.group(1)), int(m.group(2)), int(m.group(3))).isoformat()
    except ValueError:
        return None


def iso_week_of(date_str):
    """ISO 周编号 'YYYYWww'；非法日期返回 None。"""
    norm = normalize_date(date_str)
    if not norm:
        return None
    y, m, d = (int(x) for x in norm.split('-'))
    iso = date(y, m, d).isocalendar()
    return f'{iso[0]}W{iso[1]:02d}'


def iso_week_bounds(week):
    """'2026W49' → (周一, 周日, 周三) 三个 date；周格式不对或不是合法 ISO 周（如 2026W54）返回 None。"""
    m = WEEK_RE.fullmatch((week or '').strip())
    if not m:
        return None
    try:
        mon = date.fromisocalendar(int(m.group(1)), int(m.group(2)), 1)
        return mon, mon + timedelta(days=6), mon + timedelta(days=2)
    except (ValueError, OverflowError):
        return None


def parse_float(s):
    """与 pack_builder.fnum 同一实现（tables.parse_number）：非有限数、下划线、非 ASCII 数字一律返回 None。"""
    return parse_number(s)


def median(values):
    vals = sorted(v for v in values if v is not None)
    if not vals:
        return None
    n = len(vals)
    return vals[n // 2] if n % 2 else (vals[n // 2 - 1] + vals[n // 2]) / 2


def _fmt_list(values, limit=10):
    vals = sorted(set(values))[:limit]
    return '、'.join(vals)


# ---------------- 名录（从表现有行归纳） ----------------

_UNSET = object()


class _LazyCatalogs(dict):
    """名录字典：price_index 按需惰性构建并缓存，避免编辑价格主表/大促表等不需要 price_index 的表时重复扫描全量价格行。"""

    def __init__(self, data, price_rows_source=None):
        super().__init__(data)
        self._price_rows_source = price_rows_source

    def _resolve_price_index(self):
        val = dict.__getitem__(self, 'price_index')
        if val is _UNSET:
            src = self._price_rows_source
            val = build_price_index(src) if src is not None else None
            dict.__setitem__(self, 'price_index', val)
            self._price_rows_source = None
        return val

    def __getitem__(self, key):
        if key == 'price_index':
            return self._resolve_price_index()
        return super().__getitem__(key)

    def get(self, key, default=None):
        if key == 'price_index':
            return self._resolve_price_index()
        return super().get(key, default)


def build_catalogs(tables_rows, include_price_index=None):
    """tables_rows: {表名: rows}。名录 = 价格表平台集合、产品树品牌集合、国家默认平台国家集合、
    各币种汇率中位数、产品树型号索引（同时兼顾 看板价格表 与 价格主表）。
    include_price_index=None（默认）时 price_index 惰性计算；False 时置 None；True 时立即构建。"""
    disp_rows = tables_rows.get(DASHBOARD_PRICE_TABLE) or []
    raw_rows = tables_rows.get('价格主表') or []
    price_rows = list(disp_rows) + list(raw_rows)
    tree_rows = tables_rows.get('产品树', [])
    country_rows = tables_rows.get('国家默认平台', [])
    fx_by_ccy = {}
    country_info = {}  # cc → {国家名, 区域, 币种}
    for row in country_rows:
        cc = (row.get('国家编码') or '').strip()
        if cc:
            info = country_info.setdefault(cc, {'国家名': '', '区域': '', '币种': ''})
            for col in ('国家名', '区域', '币种'):
                if not info[col] and (row.get(col) or '').strip():
                    info[col] = (row.get(col) or '').strip()
    for row in price_rows:
        ccy = row.get('币种') or ''
        fx = parse_float(row.get('汇率(本币/美元)'))
        if ccy and fx and fx > 0:
            fx_by_ccy.setdefault(ccy, []).append(fx)
        cc = (row.get('国家编码') or '').strip()
        if cc:
            info = country_info.setdefault(cc, {'国家名': '', '区域': '', '币种': ''})
            for col in ('国家名', '区域', '币种'):
                if not info[col] and (row.get(col) or '').strip():
                    info[col] = (row.get(col) or '').strip()
    # 产品树精确键与规范化键索引
    tree_exact = set()
    tree_models = set()  # (品牌, 型号)
    tree_by_nk = {}  # (品牌, nk(型号)) → 已有型号原文（多个取字典序第一个）
    tree_is_own_by_brand = {}
    tree_series_by_model = {}
    for row in tree_rows:
        brand = row.get('品牌') or ''
        model = row.get('型号') or ''
        ind = row.get('产业') or ''
        series_val = (row.get('系列') or '').strip()
        if brand and model:
            tree_exact.add((ind, brand, model))
            tree_models.add((brand, model))
            if series_val and (ind, brand, model) not in tree_series_by_model:
                tree_series_by_model[(ind, brand, model)] = series_val
            key = (brand, nk(model))
            if key not in tree_by_nk or model < tree_by_nk[key]:
                tree_by_nk[key] = model
        explicit_own = (row.get('是否我司') or '').strip()
        if brand and brand not in tree_is_own_by_brand:
            tree_is_own_by_brand[brand] = explicit_own if explicit_own in ('是', '否') else ('是' if is_own_brand(brand) else '否')
    default_platforms = {(cr.get('默认平台') or '').strip() for cr in country_rows} - {''}
    known_platforms = ({row.get('平台') or '' for row in price_rows} - {''}) | default_platforms
    platform_by_nk = {}
    for pf in sorted(known_platforms):
        platform_by_nk.setdefault(nk(pf), pf)
    promo_platform_by_nk = dict(platform_by_nk)
    promo_platform_by_nk_cc = {}
    for pr in price_rows:
        pcc = (pr.get('国家编码') or '').strip()
        ppf = (pr.get('平台') or '').strip()
        if pcc and ppf:
            promo_platform_by_nk_cc.setdefault(pcc, {}).setdefault(nk(ppf), ppf)
    for cr in country_rows:
        pcc = (cr.get('国家编码') or '').strip()
        ppf = (cr.get('默认平台') or '').strip()
        if ppf:
            promo_platform_by_nk.setdefault(nk(ppf), ppf)
        if pcc and ppf:
            promo_platform_by_nk_cc.setdefault(pcc, {}).setdefault(nk(ppf), ppf)
    has_price_tbl = '价格主表' in tables_rows or DASHBOARD_PRICE_TABLE in tables_rows
    if include_price_index is True:
        pi_val = build_price_index(price_rows) if has_price_tbl else None
        pi_src = None
    elif include_price_index is False:
        pi_val = None
        pi_src = None
    else:
        pi_val = _UNSET if has_price_tbl else None
        pi_src = price_rows if has_price_tbl else None
    return _LazyCatalogs(
        {
            'countries': {row.get('国家编码') or '' for row in country_rows} - {''},
            'platforms': known_platforms,
            'platform_by_nk': platform_by_nk,
            'promo_platform_by_nk': promo_platform_by_nk,
            'promo_platform_by_nk_cc': promo_platform_by_nk_cc,
            'brands': {row.get('品牌') or '' for row in tree_rows} - {''},
            'fx_median': {ccy: median(vals) for ccy, vals in fx_by_ccy.items()},
            'country_info': country_info,
            'tree_exact': tree_exact,
            'tree_models': tree_models,
            'tree_by_nk': tree_by_nk,
            'tree_is_own_by_brand': tree_is_own_by_brand,
            'tree_series_by_model': tree_series_by_model,
            'tree_index': build_tree_index(tree_rows),
            'industries': list(INDUSTRIES),
            'price_index': pi_val,
        },
        price_rows_source=pi_src,
    )


# ---------------- 主表逐行校验 ----------------

def check_links(row, cols, reasons):
    """链接列格式规则：为空，或以 http:// / https:// 开头。javascript: / data: 等伪协议不能进表（2026-12-04 审计 F-20）。
    哪些表启用见 tables.URL_VALIDATED_TABLES。"""
    for col in cols:
        v = (row.get(col) or '').strip()
        if v and not tables.product_http_url(v):
            reasons.append(f'{col}「{v[:40]}」不是链接，请留空或填写完整的 http:// 或 https:// 网址')


def validate_price_row(row, line, catalogs, existing_keys, batch_keys, old_row=None, allow_week_mismatch=False,
                       table='价格主表'):
    """row = 提交行（含模板列；行ID 可空）。existing_keys: {行键: 行ID}（表内已有）。
    batch_keys: {行键: line}（本批已通过校验的行）。
    table = '价格主表'（Raw 候选表）或 '看板价格表'（30 列对齐前端展示的洁净表）。
    old_row = 表内同行ID 的原行（没有 = None）：美元价「没跟着本币价改」与「用户给了一个对不上的值」靠它区分。
    返回结果 dict。"""
    is_display_table = table == DASHBOARD_PRICE_TABLE
    reasons = []
    warnings = []
    suggestions = []
    suggest_fields = []  # 与 suggestions 一一对应：建议值要替换到哪一列（管理台「一键替换」用）

    # 2. 必填与长度边界（对齐 storage 物理列宽，防超长脏文本在 MySQL 严格模式触发 1406 Data too long 整事务回滚）
    for col in schema_of(table)['required']:
        if not (row.get(col) or '').strip():
            reasons.append(f'必填列「{col}」为空')
    _check_column_lengths(table, row, reasons)

    # 4. 格式：周与采集日期（兼容 Excel 自动转换的 2026/9/1 等斜杠日期）
    week = (row.get('周') or '').strip()
    crawl_date = (row.get('采集日期') or '').strip()
    norm_date = normalize_date(crawl_date) if crawl_date else None
    if week:
        if not WEEK_RE.fullmatch(week):
            reasons.append(f'周「{week}」格式应为 2026W48')
        elif iso_week_bounds(week) is None:
            reasons.append(f'周「{week}」不是合法的 ISO 周')
        elif not allow_week_mismatch and norm_date:
            iso = iso_week_of(norm_date)
            if iso and iso != week:
                reasons.append(f'周「{week}」与采集日期「{crawl_date}」的 ISO 周（{iso}）不一致')
    if crawl_date and not norm_date:
        reasons.append(f'采集日期「{crawl_date}」格式应为 YYYY-MM-DD（或 2026/9/1）')

    # 版本：仅 Raw 价格主表存在；30 列看板价格表不含版本/采信
    batch = '1'
    if not is_display_table:
        batch = (row.get('版本') or row.get('采集批次') or '').strip() or '1'
        if not POS_INT_RE.fullmatch(batch):
            reasons.append(f'版本「{batch}」应为正整数（同一周同一产品有几个版本就填 1、2、3；只采一次留空）')

    # 3. 名录
    cc = (row.get('国家编码') or '').strip()
    new_country_flag = (row.get('新增国家') or '').strip() == '是'
    if cc and cc not in catalogs['countries']:
        if new_country_flag:
            if not COUNTRY_CODE_RE.fullmatch(cc):
                reasons.append(f'国家编码「{cc}」格式应为 2–4 位大写字母（如 SA、AE）')
            missing_cc = [c for c in ('国家名', '币种') if not (row.get(c) or '').strip()]
            if missing_cc:
                reasons.append(f'新增国家=是 时「{"、".join(missing_cc)}」必填')
        else:
            reasons.append(
                f'国家编码「{cc}」不在名录（当前已登记 {len(catalogs["countries"])} 国）：'
                f'可在上方核对区映射已有国家或新增国家，无需改原表'
            )
    reg_val = (row.get('区域') or '').strip()
    if reg_val and reg_val not in REGION_CHOICES:
        warnings.append(f'区域「{reg_val}」不在建议列表（{" / ".join(REGION_CHOICES)}）')
    ind = (row.get('产业') or '').strip()
    if ind and ind not in catalogs['industries']:
        reasons.append(f'产业「{ind}」不在名录（{_fmt_list(catalogs["industries"])}）')
    platform = (row.get('平台') or '').strip()
    new_platform_flag = (row.get('新增平台') or '').strip() == '是'
    if platform and platform not in catalogs['platforms']:
        # 2026-12-01：新国家 / 新渠道会带来新平台——名录来自表自身，所以模板里用「新增平台=是」明确声明
        # （与「新增型号」同一套办法）；与已有平台只差大小写 / 空格 / 标点的，提示改用已有写法，声明了也不放行
        variant = catalogs['platform_by_nk'].get(nk(platform))
        if variant:
            reasons.append(f'平台「{platform}」与已有平台「{variant}」只差大小写 / 空格 / 标点，是不是指『{variant}』？')
            suggestions.append(variant)
            suggest_fields.append('平台')
        elif not new_platform_flag:
            reasons.append(f'平台「{platform}」不在现有平台名录（当前已登记 {len(catalogs["platforms"])} 个平台）：可在上方核对区一键确认新增平台，无需改原表')
    brand = (row.get('品牌') or '').strip()
    new_model_flag = (row.get('新增型号') or '').strip() == '是'
    if brand and brand not in catalogs['brands']:
        if not new_model_flag:
            reasons.append(
                f'品牌「{brand}」不在产品树（当前已登记 {len(catalogs["brands"])} 个品牌）：'
                f'可在上方核对区一键确认新增品牌并选系列，无需改原表'
            )

    # 4. 数值
    price = parse_float(row.get('平台成交价'))
    if (row.get('平台成交价') or '').strip():
        if price is None or price <= 0:
            reasons.append('平台成交价应为正数')
    rrp_raw = (row.get('平台划线价') or '').strip()
    if rrp_raw:
        rrp = parse_float(rrp_raw)
        if rrp is None or rrp <= 0:
            reasons.append('平台划线价应为空或正数')
    fx = parse_float(row.get('汇率(本币/美元)'))
    ccy = (row.get('币种') or '').strip()
    if (row.get('汇率(本币/美元)') or '').strip():
        if fx is None or fx <= 0:
            reasons.append('汇率应为正数')
        elif ccy and ccy in catalogs['fx_median']:
            med = catalogs['fx_median'][ccy]
            if med and abs(fx - med) / med > 0.5:
                reasons.append(f'汇率不合理：{fx} 与该币种现有汇率中位数 {med:.4g} 相差超过 ±50%')
                suggestions.append(str(round(med, 4)))
                suggest_fields.append('汇率(本币/美元)')
    bundle = (row.get('是否套装') or '').strip()
    if bundle and bundle not in ('是', '否'):
        reasons.append('是否套装应为 是 / 否')

    # 两个美元价列：填了就得与「本币 ÷ 汇率」对得上（相对误差 ≤ 1%，另留出 2 位小数的舍入余量）。
    # 对不上报错并给「改成计算值」的建议，不静默覆盖用户给的值（2026-12-04 审计 F-24）。
    # 例外：改了本币价 / 汇率而美元价还是原行的旧值 = 没跟着改，写入时按汇率重算，不算用户给错
    for usd_col, local_col in (('平台成交价(美元)', '平台成交价'), ('平台划线价(美元)', '平台划线价')):
        usd_raw = (row.get(usd_col) or '').strip()
        if not usd_raw:
            continue
        usd = parse_float(usd_raw)
        if usd is None or usd <= 0:
            reasons.append(f'{usd_col}应为空或正数')
            continue
        local = parse_float(row.get(local_col))
        rate = parse_float(row.get('汇率(本币/美元)'))
        if local is None or local <= 0 or rate is None or rate <= 0:
            continue  # 本币价 / 汇率自己的错误已在上面报过
        expect = local / rate
        if not math.isfinite(expect):
            reasons.append(f'{local_col} ÷ 汇率 数值溢出，请检查本币价格与汇率数量级')
            continue
        untouched = (old_row is not None and usd_raw == (old_row.get(usd_col) or '').strip()
                     and ((row.get(local_col) or '').strip() != (old_row.get(local_col) or '').strip()
                          or (row.get('汇率(本币/美元)') or '').strip() != (old_row.get('汇率(本币/美元)') or '').strip()))
        if not untouched and abs(usd - expect) > max(expect * 0.01, 0.0051):
            reasons.append(f'{usd_col}「{usd_raw}」与 {local_col} ÷ 汇率（{expect:.2f}）相差超过 1%')
            suggestions.append(f'{expect:.2f}')
            suggest_fields.append(usd_col)

    # 采信：仅 Raw 价格主表存在
    if not is_display_table:
        trust = (row.get('采信') or '').strip()
        if trust and trust not in ('是',):
            reasons.append('采信应为空或「是」（同组只采信一个候选）')

    # 5. 配置口径（按产业，V2.1 五槽位：配置1=ROM+RAM/表盘大小，配置2=前三大产业网络制式/PC CPU·GPU，配置3=平板柔光·纳米玻璃/穿戴材质，配置4=预留，配置5=特殊颜色）
    c1 = (row.get('配置1') or '').strip()
    c2 = (row.get('配置2') or '').strip()
    c3 = (row.get('配置3') or '').strip()
    c4 = (row.get('配置4') or '').strip()
    if ind in INDUSTRIES and c4:
        reasons.append('配置4 当前为预留槽位，应为空')
    if ind in ('手机', '音频', 'IoT', 'PC') and c3:
        reasons.append(f'{ind} 不支持「配置3」（仅平板支持屏幕工艺、穿戴支持材质）')
    if ind == '手机':
        if c1 and not MEMSTORE_RE.match(c1):
            reasons.append(f'手机配置1「{c1}」应为 内存+存储（12+512GB）或仅存储（256GB）')
        if c2 and c2 not in ('4G', '5G'):
            reasons.append(f'手机配置2（网络制式）「{c2}」应为 空 / 4G / 5G')
    elif ind == '平板':
        if c1 and not MEMSTORE_RE.match(c1):
            reasons.append(f'平板配置1「{c1}」应为 内存+存储 格式或空')
        if c2 and c2 not in ('WiFi', '蜂窝'):
            reasons.append(f'平板配置2（网络制式）「{c2}」应为 空 / WiFi / 蜂窝')
        if c3 and c3 not in ('柔光屏', '纳米玻璃'):
            reasons.append(f'平板配置3（屏幕工艺）「{c3}」应为 空 / 柔光屏 / 纳米玻璃')
    elif ind == '穿戴':
        if c1 and not WATCH_SIZE_RE.match(c1):
            reasons.append(f'穿戴配置1「{c1}」应为表盘尺寸（42mm）或空')
        if c2 and c2 not in ('蓝牙', 'LTE'):
            reasons.append(f'穿戴配置2（网络制式）「{c2}」应为 空 / 蓝牙 / LTE')
    elif ind in ('音频', 'IoT'):
        if c1 or c2 or c3 or c4:
            reasons.append(f'{ind} 配置1-4 应全空（特殊颜色可填配置5）')
    elif ind == 'PC':
        if c1 and not MEMSTORE_RE.match(c1):
            reasons.append(f'PC 配置1「{c1}」应为 内存+存储 格式（如 16+512GB）')
        if not c2:
            reasons.append('PC 配置2（CPU/GPU 等处理器）应非空')

    # 7. 变体检查（先于型号存在判定）：同品牌 nk 相同但写法不同 → 报错给建议
    model = (row.get('型号') or '').strip()
    if brand and model and (brand, model) not in catalogs['tree_models']:
        variant = catalogs['tree_by_nk'].get((brand, nk(model)))
        if variant:
            reasons.append(f'型号『{model}』与已有名称『{variant}』只差大小写 / 空格 / 标点，是不是指『{variant}』？')
            suggestions.append(variant)
            suggest_fields.append('型号')

    # 6. 型号必须在产品树（变体检查没报错的前提下仍独立判定；新增型号=是 时允许「系列」留空 = 不指定系列）
    if brand and model and ind and not any('只差大小写' in r for r in reasons):
        if (ind, brand, model) not in catalogs['tree_exact']:
            if new_model_flag:
                pass  # status new，提交时在产品树新增（系列留空 = 不指定系列）
            else:
                reasons.append('型号未在产品树定义：可在上方核对区确认新增并选择所属系列，无需改原表')

    # 链接列：为空，或以 http:// / https:// 开头（javascript: / data: 等伪协议不能进表，审计 F-20）
    # 存量历史占位文本（如「打开链接」）若本行未改动该链接列，不阻塞采信或价格修正
    if table in tables.URL_VALIDATED_TABLES:
        changed_link_cols = [
            col for col in LINK_COLUMNS[table]
            if old_row is None or (row.get(col) or '').strip() != (old_row.get(col) or '').strip()
        ]
        if changed_link_cols:
            check_links(row, changed_link_cols, reasons)

    # 8. 行键唯一
    key = (
        row_key_of(DASHBOARD_PRICE_TABLE, row)
        if is_display_table
        else row_key_of('价格主表', {**row, '版本': batch, '采集日期': norm_date or crawl_date})
    )
    own_id = (row.get('行ID') or '').strip()
    dup_hint = (
        '（前端展示表同一周×国家×平台×型号×配置仅允许 1 条生效价格；若含多店铺/多颜色候选，请使用 Raw 标准表导入并在「Raw 清洗确认」裁决）'
        if is_display_table
        else '（同一周、同一采集日期、同一店铺、同一颜色已有一行；如确实是另一条观测，把『版本』填 2）'
    )
    if key in batch_keys:
        reasons.append(f'行键与第 {batch_keys[key]} 行重复{dup_hint}')
    elif key in existing_keys:
        owners = existing_keys[key]
        other_ids = sorted(x for x in owners if x != own_id)
        if other_ids:
            hit = other_ids[0]
            reasons.append(f'行键与表内 {hit} 重复{dup_hint}')

    # 9. 行ID 状态
    row_id = (row.get('行ID') or '').strip()
    if reasons:
        status = 'error'
    elif row_id:
        status = 'update'
    else:
        status = 'new'
    if not reasons:
        batch_keys.setdefault(key, line)  # 只登记通过校验的行：出错行的键不占坑（审计 F-25）

    out_res = {'line': line, 'rowId': row_id, 'status': status, 'reasons': reasons, 'suggestions': suggestions,
               'suggestFields': suggest_fields}
    if warnings:
        out_res['warnings'] = warnings
    return out_res


# ---------------- 补齐（提交前的通用补全） ----------------

def autofill_price_row(row, catalogs):
    """国家名/区域/币种为空时按该国已有行补齐；系列为空时按产品树补齐；采集日期规范化为 YYYY-MM-DD；
    颜色/SKU/店铺去首尾空白；两个美元价为空时按 价格÷汇率 算（2 位）。返回新 dict（不改原行）。"""
    out = dict(row)
    norm_d = normalize_date(out.get('采集日期'))
    if norm_d:
        out['采集日期'] = norm_d
    for col in ('系列', '颜色', 'SKU', '店铺'):
        if col in out and isinstance(out[col], str):
            out[col] = out[col].strip()
    if '系列' in out and not (out.get('系列') or '').strip():
        series_map = catalogs.get('tree_series_by_model') or {}
        s_val = series_map.get(((out.get('产业') or '').strip(), (out.get('品牌') or '').strip(), (out.get('型号') or '').strip()))
        if s_val:
            out['系列'] = s_val
    cc = (out.get('国家编码') or '').strip()
    info = catalogs['country_info'].get(cc) or {}
    for col in ('国家名', '区域', '币种'):
        if not (out.get(col) or '').strip() and info.get(col):
            out[col] = info[col]
    fx = parse_float(out.get('汇率(本币/美元)'))
    if fx and fx > 0:
        for usd_col, local_col in (('平台成交价(美元)', '平台成交价'), ('平台划线价(美元)', '平台划线价')):
            if not (out.get(usd_col) or '').strip():
                local = parse_float(out.get(local_col))
                if local is not None:
                    usd_val = local / fx
                    if math.isfinite(usd_val):
                        out[usd_col] = f'{usd_val:.2f}'
    return out


# ---------------- 其余 8 张表的通用校验 ----------------

def check_week(row, reasons):
    """「周」列：YYYYWww，且是合法的 ISO 周。"""
    week = (row.get('周') or '').strip()
    if week and not WEEK_RE.fullmatch(week):
        reasons.append(f'周「{week}」格式应为 2026W48')
    elif week and iso_week_bounds(week) is None:
        reasons.append(f'周「{week}」不是合法的 ISO 周')


def check_time_row(row, reasons):
    """时间匹配表：周格式、日期可解析；起始日必须是该 ISO 周的周一（结束日是周日）；
    月 / 季必须等于按该周周三派生的自然月 / 自然季度（与 iso_week_info、自动登记新周同一口径）。
    现网出过 9 行「6 月的周写成 Q3」并进了数据包（2026-12-04 审计 F-27 / F-66）。"""
    week = (row.get('周') or '').strip()
    bounds = iso_week_bounds(week)
    check_week(row, reasons)
    start = (row.get('起始日(周一)') or '').strip()
    end = (row.get('结束日(周日)') or '').strip()
    ns = normalize_date(start) if start else None
    ne = normalize_date(end) if end else None
    for label, val, nv in (('起始日(周一)', start, ns), ('结束日(周日)', end, ne)):
        if val and not nv:
            reasons.append(f'{label}「{val}」格式应为 YYYY-MM-DD（或 2026/11/30）')
    if bounds:
        if ns and ns != bounds[0].isoformat():
            reasons.append(f'起始日(周一)「{start}」不是 {week} 的周一（应为 {bounds[0].isoformat()}）')
        if ne and ne != bounds[1].isoformat():
            reasons.append(f'结束日(周日)「{end}」不是 {week} 的周日（应为 {bounds[1].isoformat()}）')
    wed = bounds[2] if bounds else None
    month = (row.get('月') or '').strip()
    if month and not MONTH_RE.fullmatch(month):
        reasons.append(f'月「{month}」格式应为 YYYYMM（如 202611）')
    elif month and wed and month != f'{wed.year}{wed.month:02d}':
        reasons.append(f'月「{month}」与 {week} 不符：该周周三在 {wed.year} 年 {wed.month} 月，应为 {wed.year}{wed.month:02d}')
    quarter = (row.get('季') or '').strip()
    if quarter and not QUARTER_RE.fullmatch(quarter):
        reasons.append(f'季「{quarter}」格式应为 YYYYQn（如 2026Q4）')
    elif quarter and wed and quarter != f'{wed.year}Q{(wed.month - 1) // 3 + 1}':
        reasons.append(f'季「{quarter}」与 {week} 不符：该周周三在 {wed.year} 年第 {(wed.month - 1) // 3 + 1} 季度，应为 {wed.year}Q{(wed.month - 1) // 3 + 1}')


def check_ladder_row(row, reasons):
    """档位阶梯：产业在名录；档位非空；分界点全是数字、非负且从小到大递增，个数 = 档位个数 − 1（与 parse_ladders 同口径）。"""
    ind = (row.get('产业') or '').strip()
    if ind and ind not in INDUSTRIES:
        reasons.append(f'产业「{ind}」不在名录（{_fmt_list(INDUSTRIES)}）')
    codes = [x.strip() for x in (row.get('档位') or '').split('/') if x.strip()]
    raw = [x.strip() for x in (row.get('分界点(美元)') or '').split('/') if x.strip()]
    if (row.get('档位') or '').strip() and not codes:
        reasons.append('档位不能为空（多个档位用 / 分隔）')
    bounds = [parse_float(x) for x in raw]
    bad = [x for x, b in zip(raw, bounds) if b is None]
    if bad:
        reasons.append(f'分界点(美元)里有不是数字的值：{"、".join(bad[:5])}')
    elif any(b < 0 for b in bounds):
        reasons.append('分界点(美元)不能为负数')
    elif any(later <= earlier for earlier, later in zip(bounds, bounds[1:])):
        reasons.append('分界点(美元)应从小到大递增')
    if codes and not bad and len(bounds) != len(codes) - 1:
        reasons.append(f'分界点应有 {len(codes) - 1} 个（比档位个数少 1），现在是 {len(bounds)} 个')


def _price_cfg_match(want_cfgs, cand_set):
    return any(all(not w or w == c for w, c in zip(want_cfgs, cand)) for cand in cand_set)


def benchmark_brand_key_of(row):
    """对标表严格 1 对 1 唯一键：(国家, 主品牌, 主型号, 主配置1..5, 竞品品牌)。"""
    return (
        (row.get('国家') or '').strip(),
        (row.get('主品牌') or '').strip(),
        (row.get('主型号') or '').strip(),
        *((row.get(f'主配置{i}') or '').strip() for i in range(1, 6)),
        (row.get('竞品品牌') or '').strip(),
    )


def parse_default_competitors(raw):
    """解析「国家产业默认呈现.默认竞品」：空串合法；非空须为 BRAND|MODEL|CFG（多项用 ; 分隔，
    CFG 为 / 连接的 0..5 段配置或留空）。返回 ([(brand, model, cfgs_5tuple), ...], [错误原因, ...])。"""
    text = (raw or '').strip()
    if not text:
        return [], []
    items = []
    errors = []
    for seg in text.split(';'):
        item = seg.strip()
        if not item:
            errors.append('默认竞品里不能有空项（格式：品牌|型号|配置;...）')
            continue
        parts = [p.strip() for p in item.split('|')]
        if len(parts) != 3 or not parts[0] or not parts[1]:
            errors.append(f'默认竞品项「{item}」格式应为 品牌|型号|配置（如 APPLE|iPhone 17|256GB，无配置写 APPLE|AirPods 4|）')
            continue
        brand, model, cfg_str = parts
        if not cfg_str or cfg_str == '—':
            cfgs = ('', '', '', '', '')
        else:
            cfg_parts = [c.strip() for c in cfg_str.split('/')]
            if any(not c for c in cfg_parts) or len(cfg_parts) > 5:
                errors.append(f'默认竞品项「{item}」配置格式应为 / 分隔的 1–5 段')
                continue
            cfgs = tuple(cfg_parts) + ('',) * (5 - len(cfg_parts))
        items.append((brand, model, cfgs))
    return items, errors


def rank_key_of(row):
    """对比品牌配置同组排序唯一键：(国家编码, 产业, 排序正整数字符串)。"""
    cc = (row.get('国家编码') or '').strip()
    ind = (row.get('产业') or '').strip()
    raw_rank = (row.get('排序') or '').strip()
    norm_rank = str(int(raw_rank)) if POS_INT_RE.fullmatch(raw_rank) else raw_rank
    return (cc, ind, norm_rank)


def validate_simple_row(table, row, line, catalogs, existing_keys, batch_keys, price_index=None,
                        existing_brand_keys=None, batch_brand_keys=None,
                        existing_rank_keys=None, batch_rank_keys=None):
    """价格主表以外的各表：必填 + 行键唯一 + 表专属通用规则。
    price_index: build_price_index 的结果，主表价格行索引（对标表两侧存在性检查用）。"""
    schema = ALL_STORE_TABLES[table]
    reasons = []
    if table in tables.LINK_DETAIL_TABLES:
        option, number = tables.link_details(row)
        if table == '链接运营表' and (option or number):
            reasons.append('每个渠道每个规格只维护一个链接，不再接受选款或链接序号')
        if number and not re.fullmatch(r'[2-9]|[1-9][0-9]{1,2}', number):
            reasons.append('链接序号请使用正整数，首条留空')
        if option and (len(option) > 128 or option[0] in '=+-@' or re.search(r'[\x00-\x1f\x7f]', option)):
            reasons.append('选款请填写简短的单行名称')
    if (row.get('产业') or '').strip() in ('手机', '平板', 'PC') and '配置1' in schema['columns']:
        if re.match(r'^[45]\s*G(?:$|\s*[+/])', (row.get('配置1') or '').strip(), re.I):
            reasons.append('配置1 应填写容量，4G 或 5G 网络制式不能作为内存')
    for reserved in ('配置4', '主配置4', '竞品配置4'):
        if reserved in schema['columns'] and (row.get(reserved) or '').strip():
            reasons.append(f'{reserved} 当前为预留槽位，应为空')
    for col in schema['required']:
        if not (row.get(col) or '').strip():
            reasons.append(f'必填列「{col}」为空')
    _check_column_lengths(table, row, reasons)

    if table == '对标表':
        order = (row.get('对标次序') or '').strip()
        if order and not POS_INT_RE.fullmatch(order):
            reasons.append('对标次序应为正整数')
        eff_pi = price_index if price_index is not None else catalogs.get('price_index')
        tree_idx = catalogs.get('tree_index')
        if (eff_pi is not None or tree_idx is not None) and not reasons:
            row_ind = (row.get('产业') or '').strip()
            for side, prefix in (('主品', '主'), ('竞品', '竞品')):
                cc = (row.get('国家') or '').strip()
                brand = (row.get(f'{prefix}品牌') or '').strip()
                model = (row.get(f'{prefix}型号') or '').strip()
                cfgs = tuple((row.get(f'{prefix}配置{i}') or '').strip() for i in range(1, 6))
                p_cands = None
                if eff_pi is not None:
                    p_cands = eff_pi['any'].get((brand, model)) if not cc else eff_pi['cc'].get((cc, brand, model))
                in_price = bool(p_cands and _price_cfg_match(cfgs, p_cands))
                t_cands = None
                if tree_idx is not None:
                    t_cands = tree_idx['by_ind'].get((row_ind, brand, model)) if row_ind else tree_idx['any'].get((brand, model))
                in_tree = bool(t_cands and _price_cfg_match(cfgs, t_cands))
                if not in_price and not in_tree:
                    if not cc:
                        reasons.append(f'{side}侧（品牌+型号+配置）在主表任何国家或产品树都没有匹配的价格行/产品树定义')
                    else:
                        reasons.append(f'{side}侧（国家+品牌+型号+配置）在主表或产品树没有匹配的价格行/产品树定义')
    elif table == '大促表':
        cc = (row.get('国家') or '').strip()
        if cc and cc not in catalogs['countries']:
            reasons.append(f'国家「{cc}」不在名录（{_fmt_list(catalogs["countries"])}）')
        start = (row.get('开始') or '').strip()
        end = (row.get('结束') or '').strip()
        ns = normalize_date(start) if start else None
        ne = normalize_date(end) if end else None
        for label, val, nv in (('开始', start, ns), ('结束', end, ne)):
            if val and not nv:
                reasons.append(f'{label}日期「{val}」格式应为 YYYY-MM-DD（或 2026/9/1）')
        if ns and ne and ns > ne:
            reasons.append('开始日期应不晚于结束日期')
        raw_plats = (row.get('关联平台') or '').strip()
        norm_plats = normalize_promo_platforms(raw_plats)
        if norm_plats:
            plats = split_brands(norm_plats)
            global_plats = catalogs.get('promo_platform_by_nk') or {}
            # 仅校验明确非平台词（如「线下」），同时保留合理平台名（包括已在名录或其他地区在采的电商平台）
            known_non_country_words = {'线下', '全渠道', '门店', '线下门店'}
            for p in plats:
                if p in known_non_country_words:
                    reasons.append(f'关联平台「{p}」不是有效平台名；留空或填 ALL 代表全部平台')
                    continue
                if global_plats and nk(p) not in global_plats and not re.search(r'[A-Za-z]', p):
                    reasons.append(f'关联平台「{p}」不在平台名录（{_fmt_list(catalogs["platforms"])}）；留空代表全部平台')
    elif table == '销量表':
        check_week(row, reasons)
        cc = (row.get('国家') or '').strip()
        if cc and cc not in catalogs['countries']:
            reasons.append(f'国家「{cc}」不在名录（{_fmt_list(catalogs["countries"])}）')
        ind = (row.get('产业') or '').strip()
        if ind and ind not in INDUSTRIES:
            reasons.append(f'产业「{ind}」不在名录（{_fmt_list(INDUSTRIES)}）')
        qty = parse_float(row.get('销量'))
        if (row.get('销量') or '').strip() and (qty is None or qty <= 0):
            reasons.append('销量应为正数')
        src = (row.get('来源') or '').strip()
        if src and src not in ('模拟', 'PSI'):
            reasons.append('来源应为 模拟 / PSI')
    elif table == '对比品牌配置':
        cc = (row.get('国家编码') or '').strip()
        if cc and cc not in catalogs['countries']:
            reasons.append(f'国家编码「{cc}」不在名录（{_fmt_list(catalogs["countries"])}）；留空 = 按产业跨国默认')
        ind = (row.get('产业') or '').strip()
        if ind and ind not in catalogs['industries']:
            reasons.append(f'产业「{ind}」不在名录（{_fmt_list(catalogs["industries"])}）')
        order = (row.get('排序') or '').strip()
        if order and not POS_INT_RE.fullmatch(order):
            reasons.append('排序应为正整数（1、2、3、4…）')
        brand = (row.get('品牌') or '').strip()
        if brand and brand not in catalogs['brands']:
            reasons.append(f'品牌「{brand}」不在产品树（当前已登记 {len(catalogs["brands"])} 个品牌）')
    elif table == '补采任务':
        status = (row.get('状态') or '').strip()
        if status and status not in RECRAWL_STATUS:
            reasons.append(f'状态「{status}」应为 {" / ".join(RECRAWL_STATUS)}')
        ind = (row.get('产业') or '').strip()
        if ind and ind not in INDUSTRIES:
            reasons.append(f'产业「{ind}」不在名录（{_fmt_list(INDUSTRIES)}）')
        check_week(row, reasons)
    elif table == '产品树':
        ind = (row.get('产业') or '').strip()
        if ind and ind not in INDUSTRIES:
            reasons.append(f'产业「{ind}」不在名录（{_fmt_list(INDUSTRIES)}）')
    elif table == '链接运营表':
        cc = (row.get('国家') or '').strip()
        if cc and cc not in catalogs['countries']:
            reasons.append(f'国家「{cc}」不在名录（{_fmt_list(catalogs["countries"])}）')
        ind = (row.get('产业') or '').strip()
        if ind and ind not in INDUSTRIES:
            reasons.append(f'产业「{ind}」不在名录（{_fmt_list(INDUSTRIES)}）')
        sales_st = (row.get('销售状态') or '').strip()
        if sales_st and sales_st not in LINK_SALES_STATUSES:
            reasons.append(f'销售状态「{sales_st}」应为空、在售 或 该渠道不售')
        src = (row.get('链接来源') or '').strip()
        if src and src not in LINK_SOURCES:
            reasons.append(f'链接来源「{src}」应为空、{" 或 ".join(LINK_SOURCES)}')
    elif table == '采后确认表':
        check_week(row, reasons)
        cc = (row.get('国家') or '').strip()
        if cc and cc not in catalogs['countries']:
            reasons.append(f'国家「{cc}」不在名录（{_fmt_list(catalogs["countries"])}）')
        ind = (row.get('产业') or '').strip()
        if ind and ind not in INDUSTRIES:
            reasons.append(f'产业「{ind}」不在名录（{_fmt_list(INDUSTRIES)}）')
        itype = (row.get('问题类型') or '').strip()
        if itype and itype not in POST_ISSUE_TYPES:
            reasons.append(f'问题类型「{itype}」应为 {" / ".join(POST_ISSUE_TYPES)}')
        status = (row.get('状态') or '').strip()
        if status and status not in POST_REVIEW_STATUSES:
            reasons.append(f'状态「{status}」应为 {" / ".join(POST_REVIEW_STATUSES)}')
        crawl_url = (row.get('采集链接') or '').strip()
        if crawl_url and not tables.product_http_url(crawl_url):
            reasons.append(f'采集链接「{crawl_url}」格式应为 http:// 或 https:// 开头')
        new_url = (row.get('新链接') or '').strip()
        if new_url and not tables.product_http_url(new_url):
            reasons.append(f'新链接「{new_url}」格式应为 http:// 或 https:// 开头')
    elif table == '产品提议表':
        cc = (row.get('国家') or '').strip()
        if cc and cc not in catalogs['countries']:
            reasons.append(f'国家「{cc}」不在名录（{_fmt_list(catalogs["countries"])}）')
        ind = (row.get('产业') or '').strip()
        if ind and ind not in INDUSTRIES:
            reasons.append(f'产业「{ind}」不在名录（{_fmt_list(INDUSTRIES)}）')
        ptype = (row.get('提议类型') or '').strip()
        if ptype and ptype not in PROPOSAL_TYPES:
            reasons.append(f'提议类型「{ptype}」应为 {" / ".join(PROPOSAL_TYPES)}')
        status = (row.get('状态') or '').strip()
        if status and status not in PROPOSAL_STATUSES:
            reasons.append(f'状态「{status}」应为 {" / ".join(PROPOSAL_STATUSES)}')
    elif table == '时间匹配':
        check_time_row(row, reasons)
    elif table == '档位阶梯':
        check_ladder_row(row, reasons)
    elif table == '国家默认平台':
        cc = (row.get('国家编码') or '').strip()
        if cc and not COUNTRY_CODE_RE.fullmatch(cc):
            reasons.append(f'国家编码「{cc}」格式应为 2–4 位大写字母（如 SA、AE）')
        for req_col in ('国家名', '默认平台'):
            if not (row.get(req_col) or '').strip():
                reasons.append(f'必填列「{req_col}」为空')
        if ('币种' in schema['columns'] or '币种' in row) and not (row.get('币种') or '').strip():
            reasons.append('必填列「币种」为空')
    elif table == '国家产业默认呈现':
        cc = (row.get('国家编码') or '').strip()
        if cc and cc not in catalogs['countries']:
            reasons.append(f'国家编码「{cc}」不在名录（{_fmt_list(catalogs["countries"])}）；留空 = 按产业跨国默认')
        ind = (row.get('产业') or '').strip()
        if ind and ind not in INDUSTRIES:
            reasons.append(f'产业「{ind}」不在名录（{_fmt_list(INDUSTRIES)}）')
        order = (row.get('组序') or '').strip()
        if order and not POS_INT_RE.fullmatch(order):
            reasons.append('组序应为正整数')
        eff_pi = price_index if price_index is not None else catalogs.get('price_index')
        tree_idx = catalogs.get('tree_index')
        own_brand = (row.get('主品牌') or '').strip()
        own_model = (row.get('主型号') or '').strip()
        own_cfgs = tuple((row.get(f'主配置{i}') or '').strip() for i in range(1, 6))
        if (eff_pi is not None or tree_idx is not None) and own_brand and own_model:
            p_cands = None
            if eff_pi is not None:
                if cc:
                    p_cands = (
                        eff_pi['cc_ind'].get((cc, ind, own_brand, own_model))
                        if (ind and 'cc_ind' in eff_pi)
                        else eff_pi['cc'].get((cc, own_brand, own_model))
                    )
                else:
                    p_cands = (
                        eff_pi['any_ind'].get((ind, own_brand, own_model))
                        if (ind and 'any_ind' in eff_pi)
                        else eff_pi['any'].get((own_brand, own_model))
                    )
            in_price = bool(p_cands and own_cfgs in p_cands)
            t_cands = None
            if tree_idx is not None:
                t_cands = tree_idx['by_ind'].get((ind, own_brand, own_model)) if ind else tree_idx['any'].get((own_brand, own_model))
            in_tree = bool(t_cands and _price_cfg_match(own_cfgs, t_cands))
            if not in_price and not in_tree:
                if cc:
                    reasons.append('主品侧（国家编码+主品牌+主型号+主配置1-5）在主表或产品树没有匹配的价格行/产品树定义')
                else:
                    reasons.append('主品侧（主品牌+主型号+主配置1-5）在主表任何国家或产品树都没有匹配的价格行/产品树定义')

    # 链接列：为空，或以 http:// / https:// 开头（只在启用的表上查，见 tables.URL_VALIDATED_TABLES；审计 F-20）
    if table in tables.URL_VALIDATED_TABLES:
        check_links(row, LINK_COLUMNS.get(table, ()), reasons)

    key_dup = False
    key = row_key_of(table, row)
    own_id = (row.get('行ID') or '').strip()
    if key in batch_keys:
        reasons.append(f'行键与第 {batch_keys[key]} 行重复')
        key_dup = True
    elif key in existing_keys:
        other_ids = sorted(x for x in existing_keys[key] if x != own_id)
        if other_ids:
            reasons.append(f'行键与表内 {other_ids[0]} 重复')
            key_dup = True

    bkey = None
    if table == '对标表':
        bkey = benchmark_brand_key_of(row)
        if not key_dup:
            if batch_brand_keys is not None and bkey in batch_brand_keys:
                reasons.append(
                    f'同一国家、主品规格与竞品品牌「{(row.get("竞品品牌") or "").strip()}」'
                    f'与第 {batch_brand_keys[bkey]} 行重复（对标表同竞品品牌严格 1 对 1）'
                )
            elif existing_brand_keys is not None and bkey in existing_brand_keys:
                other_brand_ids = sorted(x for x in existing_brand_keys[bkey] if x != own_id)
                if other_brand_ids:
                    reasons.append(
                        f'同一国家、主品规格与竞品品牌「{(row.get("竞品品牌") or "").strip()}」'
                        f'与表内 {other_brand_ids[0]} 重复（对标表同竞品品牌严格 1 对 1）'
                    )

    rkey = None
    if table == '对比品牌配置' and (row.get('产业') or '').strip() and POS_INT_RE.fullmatch((row.get('排序') or '').strip()):
        rkey = rank_key_of(row)
        if not key_dup:
            if batch_rank_keys is not None and rkey in batch_rank_keys:
                reasons.append(f'同一国家、产业的排序「{rkey[2]}」与第 {batch_rank_keys[rkey]} 行重复')
            elif existing_rank_keys is not None and rkey in existing_rank_keys:
                other_rank_ids = sorted(x for x in existing_rank_keys[rkey] if x != own_id)
                if other_rank_ids:
                    reasons.append(f'同一国家、产业的排序「{rkey[2]}」与表内 {other_rank_ids[0]} 重复')

    row_id = (row.get('行ID') or '').strip()
    if reasons:
        status = 'error'
    elif row_id:
        status = 'update'
    else:
        status = 'new'
    if not reasons:
        batch_keys.setdefault(key, line)  # 只登记通过校验的行：出错行的键不占坑（审计 F-25）
        if batch_brand_keys is not None and bkey is not None:
            batch_brand_keys.setdefault(bkey, line)
        if batch_rank_keys is not None and rkey is not None:
            batch_rank_keys.setdefault(rkey, line)
    return {'line': line, 'rowId': row_id, 'status': status, 'reasons': reasons, 'suggestions': []}


def validate_rows(table, rows_with_line, catalogs, existing_rows, price_index=None, ignored_ids=None,
                  replace=False, allow_week_mismatch=False, match_display_replays=False):
    """整批校验入口。rows_with_line = [(line_no, row_dict), ...]。
    existing_rows = 表内现有行。ignored_ids = 本批要删除 / 整表替换被覆盖掉的行ID（不参与行键冲突判定）。
    replace=True 时 价格主表 的 fx_median 以「新批次自算 ∪ 旧表补充」计算（P2-2）。"""
    ignored = set(ignored_ids or ())
    columns = schema_of(table)['columns']
    rows_with_line = [(line, normalize_country_code_in_row(table, row)) for line, row in (rows_with_line or ())]
    is_price_table = table in ('价格主表', DASHBOARD_PRICE_TABLE)
    by_id = {(r.get('行ID') or '').strip(): r for r in existing_rows}
    # 对比品牌配置：同一批内修改了内容（如拖序互换 1↔2 或腾出顺位插入新品牌）的现有行，
    # 变更前旧排位将被本批覆盖，不应在 existing_rank_keys 中阻挡同批其他行；新排位冲突仍由 batch_rank_keys 与合表检查兜住。
    changed_rank_ids = set()
    if table == '对比品牌配置':
        for _, row in rows_with_line:
            rid = (row.get('行ID') or '').strip()
            old = by_id.get(rid) if rid else None
            if old is not None and any((row.get(c) or '').strip() != (old.get(c) or '').strip() for c in columns):
                changed_rank_ids.add(rid)
    existing_keys = {}
    existing_brand_keys = {} if table == '对标表' else None
    existing_rank_keys = {} if table == '对比品牌配置' else None
    existing_ids = set()
    for row in existing_rows:
        rid = (row.get('行ID') or '').strip()
        if rid:
            existing_ids.add(rid)
        if rid not in ignored:
            existing_keys.setdefault(row_key_of(table, row), set()).add(rid)
            if existing_brand_keys is not None:
                existing_brand_keys.setdefault(benchmark_brand_key_of(row), set()).add(rid)
            if (
                existing_rank_keys is not None
                and rid not in changed_rank_ids
                and (row.get('产业') or '').strip()
                and POS_INT_RE.fullmatch((row.get('排序') or '').strip())
            ):
                existing_rank_keys.setdefault(rank_key_of(row), set()).add(rid)
    batch_keys = {}
    batch_brand_keys = {} if table == '对标表' else None
    batch_rank_keys = {} if table == '对比品牌配置' else None
    seen_ids = {}
    results = []
    # 批内增量名录副本：同一导入文件里前一行已通过校验并声明了新国家/新平台/新型号时，
    # 同批后续行无需逐行重复填「新增国家=是 / 新增平台=是 / 新增型号=是」，dryRun 也不污染主缓存。
    work_catalogs = catalogs
    if is_price_table:
        eff_fx_median = dict(catalogs.get('fx_median') or {})
        if replace:
            batch_fx_by_ccy = {}
            for _, r in rows_with_line:
                ccy = (r.get('币种') or '').strip()
                fx = parse_float(r.get('汇率(本币/美元)'))
                if ccy and fx is not None and fx > 0:
                    batch_fx_by_ccy.setdefault(ccy, []).append(fx)
            for ccy, vals in batch_fx_by_ccy.items():
                med = median(vals)
                if med is not None and med > 0:
                    eff_fx_median[ccy] = med
        work_catalogs = {
            'promo_platform_by_nk': catalogs['promo_platform_by_nk'],
            'promo_platform_by_nk_cc': catalogs['promo_platform_by_nk_cc'],
            'industries': catalogs['industries'],
            'fx_median': eff_fx_median,
            'countries': set(catalogs['countries']),
            'platforms': set(catalogs['platforms']),
            'platform_by_nk': dict(catalogs['platform_by_nk']),
            'brands': set(catalogs['brands']),
            'country_info': {k: dict(v) for k, v in catalogs['country_info'].items()},
            'tree_exact': set(catalogs['tree_exact']),
            'tree_models': set(catalogs['tree_models']),
            'tree_by_nk': dict(catalogs['tree_by_nk']),
            'tree_is_own_by_brand': dict(catalogs['tree_is_own_by_brand']),
            'tree_series_by_model': dict(catalogs.get('tree_series_by_model') or {}),
            'tree_index': catalogs.get('tree_index'),
            'price_index': None,
        }
    # 重交展示表时，美元等派生字段可能仍为空。仅当按入库规则补齐后逐列相同才算重复。
    # 有行 ID 时还须命中同一行。无 ID 的异价行、替换、手工编辑与 Raw 仍按原规则校验。
    replay = match_display_replays and table == DASHBOARD_PRICE_TABLE and not (replace or ignored)
    for line, row in rows_with_line:
        rid = (row.get('行ID') or '').strip()
        if replay:
            hits = existing_keys.get(row_key_of(table, row), ())
            if len(hits) == 1:
                hit = next(iter(hits))
                source = by_id.get(hit)
                if (hit and source and (not rid or rid == hit) and hit not in seen_ids
                        and not any((v or '').strip() for k, v in row.items() if k not in columns)
                        and all(c in row for c in columns if c != '行ID')
                        and any(all((candidate.get(c) or '').strip() == (source.get(c) or '').strip()
                                    for c in columns if c != '行ID')
                                for candidate in (row, autofill_price_row(row, work_catalogs)))):
                    seen_ids[hit] = line
                    results.append({'line': line, 'rowId': hit, 'status': 'unchanged', 'reasons': [], 'suggestions': []})
                    continue
        if rid and rid in seen_ids:
            results.append({'line': line, 'rowId': rid, 'status': 'error',
                            'reasons': [f'行ID「{rid}」与第 {seen_ids[rid]} 行重复'], 'suggestions': []})
            continue
        if rid:
            seen_ids[rid] = line
        # 原样导回的行（与表内同行ID 的行逐列相同）：不改动、不重新校验；它的行键已在表内索引里，
        # 撞上它的行会报「与表内 <行ID> 重复」
        old = by_id.get(rid) if rid else None
        if old is not None and all((row.get(c) or '').strip() == (old.get(c) or '').strip() for c in columns):
            results.append({'line': line, 'rowId': rid, 'status': 'unchanged', 'reasons': [], 'suggestions': []})
            continue
        # 行ID 非空但表里没有：符合「前缀 + 7 位数字」→ 作为新行并保留该ID；否则报错
        preserve = False
        if rid and rid not in existing_ids:
            if valid_row_id(table, rid):
                preserve = True
            else:
                results.append({'line': line, 'rowId': rid, 'status': 'error',
                                'reasons': [f'行ID「{rid}」在表里不存在，且不符合 {schema_of(table)["prefix"]}+7位数字 的新行格式'],
                                'suggestions': []})
                continue
        if is_price_table:
            res = validate_price_row(row, line, work_catalogs, existing_keys, batch_keys, old_row=old,
                                     allow_week_mismatch=allow_week_mismatch, table=table)
            if res['status'] != 'error':
                cc = (row.get('国家编码') or '').strip()
                if cc and cc not in work_catalogs['countries']:
                    work_catalogs['countries'].add(cc)
                    work_catalogs['country_info'][cc] = {
                        '国家名': (row.get('国家名') or '').strip(),
                        '区域': (row.get('区域') or '').strip(),
                        '币种': (row.get('币种') or '').strip(),
                    }
                pf = (row.get('平台') or '').strip()
                if pf and pf not in work_catalogs['platforms']:
                    work_catalogs['platforms'].add(pf)
                    work_catalogs['platform_by_nk'].setdefault(nk(pf), pf)
                br = (row.get('品牌') or '').strip()
                md = (row.get('型号') or '').strip()
                ind = (row.get('产业') or '').strip()
                if br and br not in work_catalogs['brands']:
                    work_catalogs['brands'].add(br)
                if ind and br and md and (ind, br, md) not in work_catalogs['tree_exact']:
                    work_catalogs['tree_exact'].add((ind, br, md))
                    work_catalogs['tree_models'].add((br, md))
                    work_catalogs['tree_by_nk'].setdefault((br, nk(md)), md)
        else:
            res = validate_simple_row(
                table, row, line, work_catalogs, existing_keys, batch_keys, price_index,
                existing_brand_keys=existing_brand_keys, batch_brand_keys=batch_brand_keys,
                existing_rank_keys=existing_rank_keys, batch_rank_keys=batch_rank_keys,
            )
            if table == '对标表' and res['status'] == 'update' and old is not None and existing_brand_keys is not None:
                old_bkey = benchmark_brand_key_of(old)
                new_bkey = benchmark_brand_key_of(row)
                if old_bkey != new_bkey and rid:
                    existing_brand_keys.get(old_bkey, set()).discard(rid)
            if table == '对比品牌配置' and res['status'] == 'update' and old is not None and existing_rank_keys is not None:
                old_rkey = rank_key_of(old)
                new_rkey = rank_key_of(row)
                if old_rkey != new_rkey and rid:
                    existing_rank_keys.get(old_rkey, set()).discard(rid)
        if preserve and res['status'] != 'error':
            res['status'] = 'new'
        results.append(res)
    return results


def summarize(results):
    out = {'update': 0, 'new': 0, 'unchanged': 0, 'error': 0}
    for r in results:
        out[r['status']] = out.get(r['status'], 0) + 1
    return out


def build_tree_index(tree_rows):
    """产品树 SKU 规格索引（支持未上市 0 价格行新品在竞品对标与国家产业默认呈现中预配置）：
    {'by_ind': {(产业, 品牌, 型号): {(配置1..5)}}, 'any': {(品牌, 型号): {(配置1..5)}}}。"""
    from collections import defaultdict
    by_ind, any_ind = defaultdict(set), defaultdict(set)
    for row in (tree_rows or ()):
        ind = (row.get('产业') or '').strip()
        brand = (row.get('品牌') or '').strip()
        model = (row.get('型号') or '').strip()
        if not brand or not model:
            continue
        cfgs = tuple((row.get(c) or '').strip() for c in tables.CONFIG_COLS)
        if ind:
            by_ind[(ind, brand, model)].add(cfgs)
        any_ind[(brand, model)].add(cfgs)
    return {'by_ind': by_ind, 'any': any_ind}


def build_price_index(price_rows):
    """主表价格行索引（对标表与国家产业默认呈现存在性检查用）：
    {'cc': {(国家, 品牌, 型号): {(配置1..5)}}, 'any': {(品牌, 型号): {(配置1..5)}},
     'cc_ind': {(国家, 产业, 品牌, 型号): {(配置1..5)}}, 'any_ind': {(产业, 品牌, 型号): {(配置1..5)}}}。"""
    from collections import defaultdict
    by_cc, any_cc = defaultdict(set), defaultdict(set)
    by_cc_ind, any_cc_ind = defaultdict(set), defaultdict(set)
    for row in price_rows:
        cc = (row.get('国家编码') or '').strip()
        ind = (row.get('产业') or '').strip()
        bm = ((row.get('品牌') or '').strip(), (row.get('型号') or '').strip())
        cfgs = tuple((row.get(c) or '').strip() for c in tables.CONFIG_COLS)
        by_cc[(cc, *bm)].add(cfgs)
        any_cc[bm].add(cfgs)
        if ind:
            by_cc_ind[(cc, ind, *bm)].add(cfgs)
            any_cc_ind[(ind, *bm)].add(cfgs)
    return {'cc': by_cc, 'any': any_cc, 'cc_ind': by_cc_ind, 'any_ind': any_cc_ind}
