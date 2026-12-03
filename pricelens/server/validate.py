# ============================================================
# 通用进料校验（数据重构 2026-12-01）。
# 所有规则与具体型号 / 品牌 / 国家无关：名录来自表自身，格式按产业口径，
# 行键唯一按表 schema。返回逐行结果：
#   {line, rowId, status: 'update'|'new'|'error', reasons: [...], suggestions: [...]}
# ============================================================
import re
import unicodedata
from datetime import date

from tables import RECRAWL_STATUS, TABLES, INDUSTRIES, ROW_ID_RE, row_key_of, split_brands, valid_row_id

WEEK_RE = re.compile(r'^(\d{4})W(\d{2})$')
DATE_RE = re.compile(r'^\d{4}-\d{2}-\d{2}$')
DATE_FLEX_RE = re.compile(r'^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$')
MEMSTORE_RE = re.compile(r'^\d+\+\d+(GB|TB)$|^\d+(GB|TB)$')
WATCH_SIZE_RE = re.compile(r'^\d+(\.\d+)?mm$')

# 变体检查的规范化键：NFKC → 小写 → 去空白与标点；+ 号保留（S25 与 S25+ 是两个型号）
NK_STRIP_RE = re.compile(r'[\s–—/\\()（）\[\]【】"\'“”‘’,，.。·:：;；|、\-_`]+')


def nk(s):
    return NK_STRIP_RE.sub('', unicodedata.normalize('NFKC', str(s or '')).lower().replace('英寸', '').replace("'", ''))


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


def parse_float(s):
    try:
        return float(str(s).strip())
    except (TypeError, ValueError):
        return None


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

def build_catalogs(tables_rows):
    """tables_rows: {表名: rows}。名录 = 主表平台集合、产品树品牌集合、国家默认平台国家集合、
    各币种汇率中位数、产品树型号索引。"""
    price_rows = tables_rows.get('价格主表', [])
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
    for row in tree_rows:
        brand = row.get('品牌') or ''
        model = row.get('型号') or ''
        ind = row.get('产业') or ''
        if brand and model:
            tree_exact.add((ind, brand, model))
            tree_models.add((brand, model))
            key = (brand, nk(model))
            if key not in tree_by_nk or model < tree_by_nk[key]:
                tree_by_nk[key] = model
        if brand and brand not in tree_is_own_by_brand:
            tree_is_own_by_brand[brand] = row.get('是否我司') or '否'
    platform_by_nk = {}
    for pf in sorted({row.get('平台') or '' for row in price_rows} - {''}):
        platform_by_nk.setdefault(nk(pf), pf)
    return {
        'countries': {row.get('国家编码') or '' for row in country_rows} - {''},
        'platforms': {row.get('平台') or '' for row in price_rows} - {''},
        'platform_by_nk': platform_by_nk,
        'brands': {row.get('品牌') or '' for row in tree_rows} - {''},
        'fx_median': {ccy: median(vals) for ccy, vals in fx_by_ccy.items()},
        'country_info': country_info,
        'tree_exact': tree_exact,
        'tree_models': tree_models,
        'tree_by_nk': tree_by_nk,
        'tree_is_own_by_brand': tree_is_own_by_brand,
        'industries': list(INDUSTRIES),
    }


# ---------------- 主表逐行校验 ----------------

def validate_price_row(row, line, catalogs, existing_keys, batch_keys):
    """row = 提交行（含模板列；行ID 可空）。existing_keys: {行键: 行ID}（表内已有）。
    batch_keys: {行键: line}（本批已见）。返回结果 dict。"""
    reasons = []
    suggestions = []
    suggest_fields = []  # 与 suggestions 一一对应：建议值要替换到哪一列（管理台「一键替换」用）

    # 2. 必填
    for col in TABLES['价格主表']['required']:
        if not (row.get(col) or '').strip():
            reasons.append(f'必填列「{col}」为空')

    # 4. 格式：周与采集日期（兼容 Excel 自动转换的 2026/9/1 等斜杠日期）
    week = (row.get('周') or '').strip()
    crawl_date = (row.get('采集日期') or '').strip()
    norm_date = normalize_date(crawl_date) if crawl_date else None
    if week:
        m = WEEK_RE.match(week)
        if not m:
            reasons.append(f'周「{week}」格式应为 2026W48')
        elif norm_date:
            iso = iso_week_of(norm_date)
            if iso and iso != week:
                reasons.append(f'周「{week}」与采集日期「{crawl_date}」的 ISO 周（{iso}）不一致')
    if crawl_date and not norm_date:
        reasons.append(f'采集日期「{crawl_date}」格式应为 YYYY-MM-DD（或 2026/9/1）')

    # 版本（原「采集批次」，Eason 2026-12-01 深夜 59）：同一周同一产品可以有几个版本——同一天内的补采、或来自不同
    # 店铺（说明写进「版本说明」，不必填）；正整数，缺省 1。前台取哪个版本 = 默认最低价（可采信，见 59 方案）
    batch = (row.get('版本') or row.get('采集批次') or '').strip() or '1'
    if batch and (not batch.isdigit() or int(batch) < 1):
        reasons.append(f'版本「{batch}」应为正整数（同一周同一产品有几个版本就填 1、2、3；只采一次留空）')

    # 3. 名录
    cc = (row.get('国家编码') or '').strip()
    new_country_flag = (row.get('新增国家') or '').strip() == '是'
    if cc and cc not in catalogs['countries']:
        if new_country_flag:
            missing_cc = [c for c in ('国家名', '区域', '币种') if not (row.get(c) or '').strip()]
            if missing_cc:
                reasons.append(f'新增国家=是 时「{"、".join(missing_cc)}」必填')
        else:
            reasons.append(
                f'国家编码「{cc}」不在名录（{_fmt_list(catalogs["countries"])}）；'
                f'如是新国家请在『新增国家』填『是』并补齐国家名/区域/币种，或先在「国家默认平台」登记'
            )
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
            reasons.append(f'平台「{platform}」不在现有平台名录（{_fmt_list(catalogs["platforms"])}）；是新平台请在『新增平台』填『是』')
    brand = (row.get('品牌') or '').strip()
    new_model_flag = (row.get('新增型号') or '').strip() == '是'
    series_val = (row.get('系列') or '').strip()
    if brand and brand not in catalogs['brands']:
        if not (new_model_flag and series_val):
            reasons.append(
                f'品牌「{brand}」不在产品树（{_fmt_list(catalogs["brands"])}）；'
                f'如是新品牌请在『新增型号』填『是』并填写『系列』，或先在「产品树」登记'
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

    # 采信（待办 61）：「是」= 人工采信该版本（前台取价只在采信行里取最低）；空 = 未采信
    trust = (row.get('采信') or '').strip()
    if trust and trust not in ('是',):
        reasons.append('采信应为空或「是」（同组只采信一个版本）')

    # 5. 配置口径（按产业）
    c1 = (row.get('配置1') or '').strip()
    c2 = (row.get('配置2') or '').strip()
    c3 = (row.get('配置3') or '').strip()
    c4 = (row.get('配置4') or '').strip()
    net = (row.get('网络制式') or '').strip()
    if ind == '手机':
        if c1 and not MEMSTORE_RE.match(c1):
            reasons.append(f'手机配置1「{c1}」应为 内存+存储（12+512GB）或仅存储（256GB）')
        if c2 or c3 or c4:
            reasons.append('手机配置2-4 应为空')
    elif ind == '平板':
        if c1 and not MEMSTORE_RE.match(c1):
            reasons.append(f'平板配置1「{c1}」应为 内存+存储 格式或空')
        if c2 and c2 not in ('柔光屏', '纳米玻璃'):
            reasons.append(f'平板配置2「{c2}」应为 空 / 柔光屏 / 纳米玻璃')
        if net and net not in ('WiFi', '蜂窝'):
            reasons.append(f'平板网络制式「{net}」应为 空 / WiFi / 蜂窝')
    elif ind == '穿戴':
        if c1 and not WATCH_SIZE_RE.match(c1):
            reasons.append(f'穿戴配置1「{c1}」应为表盘尺寸（42mm）或空')
        if net and net not in ('蓝牙', 'LTE'):
            reasons.append(f'穿戴网络制式「{net}」应为 空 / 蓝牙 / LTE')
    elif ind in ('音频', 'IoT'):
        if c1 or c2 or c3 or c4:
            reasons.append(f'{ind} 配置1-4 应全空')
    elif ind == 'PC':
        if not c1:
            reasons.append('PC 配置1（处理器）应非空')
        if c2 and not MEMSTORE_RE.match(c2):
            reasons.append(f'PC 配置2「{c2}」应为 内存+存储 格式')

    # 7. 变体检查（先于型号存在判定）：同品牌 nk 相同但写法不同 → 报错给建议
    model = (row.get('型号') or '').strip()
    if brand and model and (brand, model) not in catalogs['tree_models']:
        variant = catalogs['tree_by_nk'].get((brand, nk(model)))
        if variant:
            reasons.append(f'型号『{model}』与已有名称『{variant}』只差大小写 / 空格 / 标点，是不是指『{variant}』？')
            suggestions.append(variant)
            suggest_fields.append('型号')

    # 6. 型号必须在产品树（变体检查没报错的前提下仍独立判定）
    if brand and model and ind and not any('只差大小写' in r for r in reasons):
        if (ind, brand, model) not in catalogs['tree_exact']:
            if new_model_flag and series_val:
                pass  # status new，提交时在产品树新增
            elif new_model_flag and not series_val:
                reasons.append('新增型号=是 时「系列」必填')
            else:
                reasons.append('型号未在产品树定义：如果是新型号，请在『新增型号』填『是』并填写『系列』')

    # 8. 行键唯一
    key = row_key_of('价格主表', {**row, '版本': batch})
    if key in batch_keys and not reasons:
        reasons.append(f'行键与第 {batch_keys[key]} 行重复（周×版本×国家×平台×品牌×型号×配置×次要配置）')
    elif key in existing_keys:
        hit = existing_keys[key]
        own_id = (row.get('行ID') or '').strip()
        if hit != own_id:
            reasons.append(f'行键与表内 {hit} 重复')
    batch_keys.setdefault(key, line)

    # 9. 行ID 状态
    row_id = (row.get('行ID') or '').strip()
    if reasons:
        status = 'error'
    elif row_id:
        status = 'update'
    else:
        status = 'new'

    return {'line': line, 'rowId': row_id, 'status': status, 'reasons': reasons, 'suggestions': suggestions,
            'suggestFields': suggest_fields}


# ---------------- 补齐（提交前的通用补全） ----------------

def autofill_price_row(row, catalogs):
    """国家名/区域/币种为空时按该国已有行补齐；采集日期规范化为 YYYY-MM-DD；
    两个美元价为空时按 价格÷汇率 算（2 位）。返回新 dict（不改原行）。"""
    out = dict(row)
    norm_d = normalize_date(out.get('采集日期'))
    if norm_d:
        out['采集日期'] = norm_d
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
                    out[usd_col] = f'{local / fx:.2f}'
    return out


# ---------------- 其余 8 张表的通用校验 ----------------

def validate_simple_row(table, row, line, catalogs, existing_keys, batch_keys, price_index=None):
    """价格主表以外的各表：必填 + 行键唯一 + 表专属通用规则。
    price_index: { (国家, 品牌, 型号, 配置1, 配置2): True } 主表价格行索引（对标表两侧存在性检查用）。"""
    schema = TABLES[table]
    reasons = []
    for col in schema['required']:
        if not (row.get(col) or '').strip():
            reasons.append(f'必填列「{col}」为空')

    if table == '对标表':
        order = (row.get('对标次序') or '').strip()
        if order and (not order.isdigit() or int(order) < 1):
            reasons.append('对标次序应为正整数')
        if price_index is not None and not reasons:
            for side, cols in (('主品', ('主品牌', '主型号', '主配置1', '主配置2')), ('竞品', ('竞品品牌', '竞品型号', '竞品配置1', '竞品配置2'))):
                cc = (row.get('国家') or '').strip()
                key = (cc, (row.get(cols[0]) or '').strip(), (row.get(cols[1]) or '').strip(),
                       (row.get(cols[2]) or '').strip(), (row.get(cols[3]) or '').strip())
                wildcard_key = ('', *key[1:])
                if key not in price_index and wildcard_key not in price_index:
                    reasons.append(f'{side}侧（国家+品牌+型号+配置1+配置2）在主表没有价格行')
    elif table == '大促表':
        start = (row.get('开始') or '').strip()
        end = (row.get('结束') or '').strip()
        ns = normalize_date(start) if start else None
        ne = normalize_date(end) if end else None
        for label, val, nv in (('开始', start, ns), ('结束', end, ne)):
            if val and not nv:
                reasons.append(f'{label}日期「{val}」格式应为 YYYY-MM-DD（或 2026/9/1）')
        if ns and ne and ns > ne:
            reasons.append('开始日期应不晚于结束日期')
    elif table == '销量表':
        qty = parse_float(row.get('销量'))
        if (row.get('销量') or '').strip() and (qty is None or qty < 0):
            reasons.append('销量应为非负数')
        src = (row.get('来源') or '').strip()
        if src and src not in ('模拟', 'PSI'):
            reasons.append('来源应为 模拟 / PSI')
    elif table == '对比品牌配置':
        cc = (row.get('国家编码') or '').strip()
        if cc and cc not in catalogs['countries']:
            reasons.append(f'国家编码「{cc}」不在名录（{_fmt_list(catalogs["countries"])}）；留空 = 全部国家')
        ind = (row.get('产业') or '').strip()
        if ind and ind not in catalogs['industries']:
            reasons.append(f'产业「{ind}」不在名录（{_fmt_list(catalogs["industries"])}）；留空 = 全部产业')
        raw = (row.get('品牌顺序') or '').strip()
        brands = split_brands(raw)
        if raw and not brands:
            reasons.append('品牌顺序里没有可识别的品牌（多个品牌用「、」分隔）')
        for b in brands:
            if b not in catalogs['brands']:
                reasons.append(f'品牌「{b}」不在产品树（{_fmt_list(catalogs["brands"])}）')
        dup = sorted({b for b in brands if brands.count(b) > 1})
        if dup:
            reasons.append(f'品牌重复：{"、".join(dup)}')
    elif table == '补采任务':
        status = (row.get('状态') or '').strip()
        if status and status not in RECRAWL_STATUS:
            reasons.append(f'状态「{status}」应为 {" / ".join(RECRAWL_STATUS)}')

    key = row_key_of(table, row)
    if key in batch_keys:
        reasons.append(f'行键与第 {batch_keys[key]} 行重复')
    elif key in existing_keys:
        hit = existing_keys[key]
        own_id = (row.get('行ID') or '').strip()
        if hit != own_id:
            reasons.append(f'行键与表内 {hit} 重复')
    batch_keys.setdefault(key, line)

    row_id = (row.get('行ID') or '').strip()
    if reasons:
        status = 'error'
    elif row_id:
        status = 'update'
    else:
        status = 'new'
    return {'line': line, 'rowId': row_id, 'status': status, 'reasons': reasons, 'suggestions': []}


def validate_rows(table, rows_with_line, catalogs, existing_rows, price_index=None):
    """整批校验入口。rows_with_line = [(line_no, row_dict), ...]。
    existing_rows = 表内现有行。返回逐行结果列表。"""
    existing_keys = {}
    existing_ids = set()
    for row in existing_rows:
        rid = (row.get('行ID') or '').strip()
        if rid:
            existing_ids.add(rid)
        existing_keys[row_key_of(table, row)] = rid
    by_id = {(r.get('行ID') or '').strip(): r for r in existing_rows}
    columns = TABLES[table]['columns']
    batch_keys = {}
    seen_ids = {}
    results = []
    # 批内增量名录副本：同一导入文件里前一行已通过校验并声明了新国家/新平台/新型号时，
    # 同批后续行无需逐行重复填「新增国家=是 / 新增平台=是 / 新增型号=是」，dryRun 也不污染主缓存。
    work_catalogs = catalogs
    if table == '价格主表':
        work_catalogs = {
            **catalogs,
            'countries': set(catalogs['countries']),
            'platforms': set(catalogs['platforms']),
            'platform_by_nk': dict(catalogs['platform_by_nk']),
            'brands': set(catalogs['brands']),
            'country_info': {k: dict(v) for k, v in catalogs['country_info'].items()},
            'tree_exact': set(catalogs['tree_exact']),
            'tree_models': set(catalogs['tree_models']),
            'tree_by_nk': dict(catalogs['tree_by_nk']),
            'tree_is_own_by_brand': dict(catalogs['tree_is_own_by_brand']),
        }
    for line, row in rows_with_line:
        rid = (row.get('行ID') or '').strip()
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
                                'reasons': [f'行ID「{rid}」在表里不存在，且不符合 {TABLES[table]["prefix"]}+7位数字 的新行格式'],
                                'suggestions': []})
                continue
        if table == '价格主表':
            res = validate_price_row(row, line, work_catalogs, existing_keys, batch_keys)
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
            res = validate_simple_row(table, row, line, work_catalogs, existing_keys, batch_keys, price_index)
        if preserve and res['status'] != 'error':
            res['status'] = 'new'
        results.append(res)
    return results


def summarize(results):
    out = {'update': 0, 'new': 0, 'unchanged': 0, 'error': 0}
    for r in results:
        out[r['status']] = out.get(r['status'], 0) + 1
    return out


def build_price_index(price_rows):
    """{(国家, 品牌, 型号, 配置1, 配置2)} 主表价格行索引（对标存在性检查用）。"""
    idx = set()
    for row in price_rows:
        idx.add(((row.get('国家编码') or '').strip(), (row.get('品牌') or '').strip(), (row.get('型号') or '').strip(),
                 (row.get('配置1') or '').strip(), (row.get('配置2') or '').strip()))
    return idx
