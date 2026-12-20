# ============================================================
# PACK_TABLES 里的 10 张表 → 前端 v2 数据包（数据重构 2026-12-01，替换旧派生引擎）。
# 形状 = src/data/index.ts 的 PricelensDataPack v2，前端字段名不变。
# 全部映射都是通用规则（ID 生成、配置拼接、中位数、档位归档、众数），
# 没有任何针对具体型号 / 品牌 / 国家的分支。
# 增量重打包：按「部件」缓存，部件的输入表内容没变就复用上一次的结果。
# 2026-12-04 审计后的口径：时间维（月 / 季 / 周三）按 ISO 周历派生；链接入包只认 http(s)；
# 「采信」只认「是」；档位阶梯 / 时间匹配里用不了或填错的行记进 meta（ladderErrors / timeTableErrors）。
# ============================================================
import base64
import gzip
import hashlib
import json
import math
import os
import re
import unicodedata
from collections import Counter, defaultdict
from datetime import date, datetime, timedelta

from tables import (CANONICAL_DASHBOARD_STORE_TYPES, CONFIG_COLS, DASHBOARD_PRICE_COLUMNS, DASHBOARD_PRICE_TABLE,
                    DASHBOARD_TABLES, MINOR_COLS, ROW_ID_RE, TABLES, _effective_slot_val, clean_offer_text,
                    dashboard_unit_key_of, effective_minor_of, expand_legacy_brand_order_rows, is_own_brand,
                    load_table, normalize_promo_platforms, parse_number, product_http_url, split_brands)

INDUSTRY_CODE = {'手机': 'phone', '平板': 'tablet', '穿戴': 'wearable', '音频': 'audio', 'IoT': 'iot', 'PC': 'pc'}
# 参考价：划线价 ≥ 同 SKU 同国成交价中位 × 该倍数 = 虚高 / 占位，不进参考价（与前端「不可信划线价」同阈值）
INFLATED_RRP_FACTOR = 3
EMPTY = '—'
WEEK_ID_RE = re.compile(r'^([0-9]{4})([0-9]{2})$')


# ---------------- 通用小工具 ----------------

def fold(s):
    return ''.join(c for c in unicodedata.normalize('NFKD', str(s or '')) if not unicodedata.combining(c))


def slug(s):
    """id slug：NFKD 去音标 → 小写 → 非 [0-9a-z] 变 - → 收边压平；空 = ''。"""
    out = re.sub(r'[^0-9a-z]+', '-', fold(s).lower())
    return re.sub(r'-{2,}', '-', out).strip('-')


def safe_slug(s):
    """无损 slug：slug 会丢掉的字符（非 ASCII，如中文配置「纳米玻璃」）存在时，追加原文的短哈希，
    保证不同原文不会落成同一个 id。纯 ASCII 原文与 slug 相同。"""
    s = str(s or '').strip()
    base = slug(s)
    if not s or all(ord(c) < 128 for c in fold(s)):
        return base
    tag = hashlib.sha1(s.encode('utf-8')).hexdigest()[:6]
    return f'{base}-{tag}' if base else tag


def model_slug(name):
    """型号 slug：`+` 是型号的一部分（S25 与 S25+ 是两个型号），先写成 plus 再 slug。"""
    return safe_slug(str(name or '').replace('+', ' plus '))


def parts_slug(parts):
    return '-'.join(x for x in (safe_slug(p) for p in parts if p) if x)


def fnum(s):
    """数值解析，与校验的 parse_float 同一实现（tables.parse_number）：非有限数、下划线、非 ASCII 数字 → None。"""
    return parse_number(s)


def median(values):
    vals = sorted(v for v in values if v is not None)
    if not vals:
        return None
    n = len(vals)
    return vals[n // 2] if n % 2 else (vals[n // 2 - 1] + vals[n // 2]) / 2


def _finite_pos_div(num, den):
    if num is None or num <= 0 or not den or den <= 0:
        return None
    q = num / den
    return q if (math.isfinite(q) and q > 0) else None


def jr10(x):
    if x is None or not math.isfinite(x):
        return None
    scaled = x * 10 + 0.5
    if not math.isfinite(scaled):
        return None
    return math.floor(scaled) / 10


def week_id(week):
    """'2026W48' → '202648'"""
    return str(week or '').replace('W', '')


def week_label(wk):
    """'202648' → '2026W48'（week_id → 周）；不是这个格式返回 ''。"""
    m = WEEK_ID_RE.fullmatch(str(wk or ''))
    return f'{m.group(1)}W{m.group(2)}' if m else ''


def iso_week_info(week):
    """'2026W49' → {week_id, start, end, wed, month, quarter}；非法周返回 None。
    月 / 季 = 该周周三所在的月 / 季度（跨年的周也按周三算，与进料校验、自动登记新周同一口径）。
    只认 ASCII 数字：\\d 和 int() 都认全角数字（2026-12-04 审计 F-22 同理）。"""
    m = re.match(r'^([0-9]{4})W([0-9]{2})$', str(week or '').strip())
    if not m:
        return None
    try:
        mon = date.fromisocalendar(int(m.group(1)), int(m.group(2)), 1)
        sun = mon + timedelta(days=6)
        wed = mon + timedelta(days=2)
    except (ValueError, OverflowError):
        return None
    return {
        'week_id': f'{m.group(1)}{m.group(2)}',
        'start': mon.isoformat(),
        'end': sun.isoformat(),
        'wed': wed.isoformat(),
        'month': f'{wed.year}{wed.month:02d}',
        'quarter': f'{wed.year}Q{(wed.month - 1) // 3 + 1}',
    }


def cfg_of(row, prefix=''):
    if not prefix:
        return tuple(_effective_slot_val(row, c) for c in CONFIG_COLS)
    return tuple((row.get(prefix + c) or '').strip() for c in CONFIG_COLS)


def romram_of(cfg):
    parts = [x for x in cfg if x]
    return ' / '.join(parts) if parts else EMPTY


def display_romram_of(industry_zh, cfg, minor=()):
    """前端筛选器末层主配置展示串（2026-12-17 V2.1 统一 5 槽位拼接）：
    - 配置1=ROM+RAM/表盘大小，配置2=前三大产业网络制式/PC CPU·GPU，配置3=平板柔光·纳米玻璃/穿戴材质，配置4=预留，配置5=特殊颜色；
    - 兼容旧单测传入的 minor 元组，所有有效非空项按顺序以 ' / ' 拼接。"""
    parts = []
    for idx_c, raw_x in enumerate(cfg or ()):
        val = (raw_x or '').strip()
        if not val:
            continue
        if idx_c == 1 and industry_zh in ('音频', 'IoT'):
            continue
        if idx_c == 2 and industry_zh in ('手机', '音频', 'IoT', 'PC'):
            continue
        if idx_c == 3:
            continue
        if val not in parts:
            parts.append(val)
    if industry_zh == '穿戴':
        for extra in (minor or ())[:2]:
            val = (extra or '').strip()
            if val and val not in parts:
                parts.append(val)
    elif industry_zh == '平板':
        net = (minor[0] if minor else '').strip()
        if net and net not in parts:
            parts.append(net)
    return ' / '.join(parts) if parts else EMPTY


def minor_of(row, cols=MINOR_COLS):
    return tuple((row.get(c) or '').strip() for c in cols)


def color_of(minor):
    parts = [x for x in minor if x]
    return ' · '.join(parts) if parts else EMPTY


def display_color_of(industry_zh, minor):
    """前端次级配置（ColorFlyout）展示串：
    2026-12-10 拍板：穿戴材质与平板网络制式统一拼入主配置末层，不再展示独立次级胶囊（恒返回 '—'）。"""
    return EMPTY


def _feed_digest(h, obj):
    """流式规范化写入 hashlib.sha256：零整表 json.dumps 内存分配，类型标签+长度前缀保障确定性与无碰撞。"""
    t = type(obj)
    if t is str:
        h.update(f's{len(obj)}:{obj};'.encode('utf-8'))
        return
    if t is list or t is tuple:
        h.update(f'l{len(obj)}:['.encode('ascii'))
        if obj and type(obj[0]) is dict:
            cached_keys = None
            cached_key_set = None
            cached_key_tokens = None
            buf = []
            buf_len = 0
            for item in obj:
                if type(item) is dict:
                    cur_keys = item.keys()
                    if cached_keys is None or cur_keys != cached_key_set:
                        if all(type(k) is str for k in cur_keys):
                            cached_keys = sorted(cur_keys)
                            cached_key_set = set(cached_keys)
                            cached_key_tokens = tuple(f's{len(k)}:{k};=' for k in cached_keys)
                        else:
                            if buf:
                                h.update(''.join(buf).encode('utf-8'))
                                buf.clear()
                                buf_len = 0
                            _feed_digest(h, item)
                            continue
                    all_str = True
                    parts = [f'd{len(cached_keys)}:']
                    for k, kt in zip(cached_keys, cached_key_tokens):
                        v = item[k]
                        if type(v) is str:
                            parts.append(kt)
                            parts.append(f's{len(v)}:{v};')
                        else:
                            all_str = False
                            break
                    if all_str:
                        parts.append('}')
                        chunk = ''.join(parts)
                        buf.append(chunk)
                        buf_len += len(chunk)
                        if buf_len >= 65536:
                            h.update(''.join(buf).encode('utf-8'))
                            buf.clear()
                            buf_len = 0
                    else:
                        if buf:
                            h.update(''.join(buf).encode('utf-8'))
                            buf.clear()
                            buf_len = 0
                        _feed_digest(h, item)
                else:
                    if buf:
                        h.update(''.join(buf).encode('utf-8'))
                        buf.clear()
                        buf_len = 0
                    _feed_digest(h, item)
            if buf:
                h.update(''.join(buf).encode('utf-8'))
        else:
            for item in obj:
                _feed_digest(h, item)
        h.update(b']')
        return
    if t is dict:
        keys = sorted(obj.keys(), key=lambda x: (type(x).__name__, str(x)))
        h.update(f'd{len(keys)}:'.encode('ascii'))
        for k in keys:
            _feed_digest(h, k)
            h.update(b'=')
            _feed_digest(h, obj[k])
        h.update(b'}')
        return
    if obj is None:
        h.update(b'n;')
        return
    if t is bool:
        h.update(b'b1;' if obj else b'b0;')
        return
    if t is int or t is float:
        h.update(f'{"i" if t is int else "f"}{repr(obj)};'.encode('ascii'))
        return
    b = json.dumps(obj, ensure_ascii=False, sort_keys=True).encode('utf-8')
    h.update(f'j{len(b)}:'.encode('ascii'))
    h.update(b)
    h.update(b';')


def digest(*objs):
    h = hashlib.sha256()
    h.update(f'#{len(objs)}:'.encode('ascii'))
    for o in objs:
        _feed_digest(h, o)
    return h.hexdigest()


# ---------------- 档位 ----------------

def parse_ladders(rows, errors=None):
    """档位阶梯表 → {产业码: {'codes': [...], 'bounds': [...]}}。
    用不了的行（产业不在名录 / 档位为空 / 分界点不是数字 / 分界点个数 ≠ 档位个数 − 1）整行跳过——该产业全部产品
    落成「—」。以前是静默丢弃；传了 errors（list）就把每一行的原因记进去，进 meta.ladderErrors（审计 F-38）。
    分界点不是从小到大时照常入包（不改现有取价结果），但也记一笔。口径与进料校验 check_ladder_row 一致。"""
    out = {}
    for r in rows:
        ind_zh = (r.get('产业') or '').strip()
        ind = INDUSTRY_CODE.get(ind_zh)
        codes = [x.strip() for x in (r.get('档位') or '').split('/') if x.strip()]
        raw = [x.strip() for x in (r.get('分界点(美元)') or '').split('/') if x.strip()]
        bounds = [fnum(x) for x in raw]
        reasons = []
        if not ind:
            reasons.append(f'产业「{ind_zh}」不在名录')
        if not codes:
            reasons.append('档位为空')
        bad = [x for x, b in zip(raw, bounds) if b is None]
        if bad:
            reasons.append(f'分界点(美元)里有不是数字的值：{"、".join(bad[:5])}')
        elif codes and len(bounds) != len(codes) - 1:
            reasons.append(f'分界点应有 {len(codes) - 1} 个（比档位个数少 1），现在是 {len(bounds)} 个')
        usable = ind and codes and not bad and len(bounds) == len(codes) - 1
        if not usable:
            if errors is not None:
                errors.append({'rowId': (r.get('行ID') or '').strip(), 'industry': ind_zh, 'reasons': reasons})
            continue
        if any(later <= earlier for earlier, later in zip(bounds, bounds[1:])):
            reasons.append('分界点(美元)应从小到大递增（这一行照常入包）')
        if reasons and errors is not None:
            errors.append({'rowId': (r.get('行ID') or '').strip(), 'industry': ind_zh, 'reasons': reasons})
        out[ind] = {'codes': codes, 'bounds': bounds}
    return out


def tier_code_of(price, ladder):
    if not ladder:
        return EMPTY
    v = price if price is not None else 0
    for i, hi in enumerate(ladder['bounds']):
        if v < hi:
            return ladder['codes'][i]
    return ladder['codes'][-1]


_NUMERIC_TIER_CODE_RE = re.compile(r'^[\s$<>≤≥=~+\-–—0-9,.]+$')


def _fmt_tier_num(val):
    iv = int(round(val))
    if abs(val - iv) < 1e-6:
        return f'{iv:,}'
    return f'{val:,.2f}'.rstrip('0').rstrip('.')


def tier_label(code, is_first, is_last, lo_bound=None, hi_bound=None):
    clean_code = (code or '').replace(',', '')
    raw_nums = [float(x) for x in re.findall(r'\d+(?:\.\d+)?', clean_code)]
    nums = [int(x) for x in raw_nums]
    stripped = (code or '').strip()
    is_pure_numeric_range = bool(raw_nums and _NUMERIC_TIER_CODE_RE.fullmatch(stripped))
    if is_pure_numeric_range and (lo_bound is not None or hi_bound is not None):
        if is_first and not is_last and hi_bound is not None:
            if len(raw_nums) != 1 or abs(raw_nums[0] - hi_bound) > 1e-6:
                return f'入门 · <${_fmt_tier_num(hi_bound)}'
        elif is_last and not is_first and lo_bound is not None:
            if len(raw_nums) != 1 or abs(raw_nums[0] - lo_bound) > 1e-6:
                lo_txt = _fmt_tier_num(lo_bound)
                if stripped.startswith(('>=', '≥', '>')):
                    return f'旗舰 · ≥${lo_txt}'
                return f'旗舰 · ${lo_txt}+'
        elif lo_bound is not None and hi_bound is not None:
            if len(raw_nums) < 2 or abs(raw_nums[0] - lo_bound) > 1e-6 or abs(raw_nums[1] - hi_bound) > 1e-6:
                return f'${_fmt_tier_num(lo_bound)}–${_fmt_tier_num(hi_bound)}'
    if is_first and nums:
        return f'入门 · <${nums[0]}'
    if is_last and nums:
        if stripped.startswith(('>=', '≥')):
            return f'旗舰 · ≥${nums[0]:,}'
        return f'旗舰 · ${nums[0]}+'
    if len(nums) >= 2:
        return f'${nums[0]:,}–${nums[1]:,}'
    return code


def build_dim_tier(ladders):
    out = {'ladders': {}, 'labels': {}, 'bounds': {}}
    for ind, lad in ladders.items():
        codes = lad['codes']
        bounds = lad['bounds']
        n = len(codes)
        labels = {}
        for i, c in enumerate(codes):
            lo_b = bounds[i - 1] if (i > 0 and i - 1 < len(bounds)) else None
            hi_b = bounds[i] if i < len(bounds) else None
            labels[c] = tier_label(c, i == 0, i == n - 1, lo_bound=lo_b, hi_bound=hi_b)
        out['ladders'][ind] = list(codes)
        out['labels'][ind] = labels
        out['bounds'][ind] = list(bounds)
    return out


# ---------------- 部件 ----------------

class Index:
    """产品树 + 主表 → 型号 / SKU 身份（多个部件共用）。"""

    def __init__(self, tree_rows, price_rows):
        self.tree_by_key = {}
        self.tree_by_model = {}
        for r in tree_rows:
            ind, brand, model = (r.get('产业') or '').strip(), (r.get('品牌') or '').strip(), (r.get('型号') or '').strip()
            self.tree_by_key.setdefault((ind, brand, model, cfg_of(r)), r)
            self.tree_by_model.setdefault((ind, brand, model), r)
        self.model_ids = {}
        self.model_of_name = defaultdict(list)  # (品牌, 型号) → [(产业, 品牌, 型号)]
        self.keys_of_model_name = defaultdict(list)  # 型号 → [(产业, 品牌, 型号)]
        # 传播名（Eason 2026-12-02）：型号级——同型号多配置行取首个非空值；全空 = ''
        self.marketing_by_model = {}
        for r in tree_rows:
            key = ((r.get('产业') or '').strip(), (r.get('品牌') or '').strip(), (r.get('型号') or '').strip())
            name = (r.get('传播名') or '').strip()
            if name and key not in self.marketing_by_model:
                self.marketing_by_model[key] = name
        taken = {}
        models = set(self.tree_by_model)
        for r in price_rows:
            models.add(((r.get('产业') or '').strip(), (r.get('品牌') or '').strip(), (r.get('型号') or '').strip()))
        for key in sorted(models):
            ind, brand, model = key
            base_mid = f"{'own' if self.is_own(key) else 'cmp'}-{safe_slug(brand) or 'x'}-{model_slug(model) or 'x'}"
            mid = base_mid
            if mid in taken:  # 同品牌同 slug 跨产业：加产业码区分（确定性）
                mid = f'{base_mid}-{INDUSTRY_CODE.get(ind, "x")}'
            if mid in taken:
                tag = hashlib.sha1(repr(key).encode('utf-8')).hexdigest()[:6]
                mid = f'{mid}-{tag}'
            taken[mid] = key
            self.model_ids[key] = mid
            self.model_of_name[(brand, model)].append(key)
            self.keys_of_model_name[model].append(key)

    def is_own(self, model_key):
        r = self.tree_by_model.get(model_key)
        explicit = (r.get('是否我司') or '').strip() if r else ''
        if explicit in ('是', '否'):
            return explicit == '是'
        return is_own_brand(model_key[1])

    def series_of(self, model_key, cfg):
        r = self.tree_by_key.get((*model_key, cfg)) or self.tree_by_model.get(model_key)
        return ((r or {}).get('系列') or '').strip()

    def marketing_of(self, model_key):
        """传播名（只管显示；空 = 未维护，前端回落型号）。"""
        return self.marketing_by_model.get(model_key, '')

    def model_key_by_name(self, brand, model, industry=None):
        """(品牌, 型号) → 型号键 (产业, 品牌, 型号)。
        同名型号出现在多个产业时：给了 industry 就取该产业下的那个；没给且有歧义 → None。
        以前一律取排序在前的产业，对标行落错产业且不留记录（2026-12-04 审计 F-40）。"""
        keys = self.model_of_name.get((brand, model)) or []
        if industry is not None:
            keys = [k for k in keys if k[0] == industry]
        return keys[0] if keys and (industry is not None or len(keys) == 1) else None


def _candidate_rank_better(cur, best):
    """同组多候选优胜比较：成交价越低越优 → 同价采集日期越新越优 → 同日行ID数字越小越优。"""
    if cur['p'] != best['p']:
        return cur['p'] < best['p']
    ct = (cur.get('t') or '')[:10]
    bt = (best.get('t') or '')[:10]
    if ct != bt:
        return ct > bt
    cr = (0, cur['rid']) if cur.get('rid') else (1, 0)
    br = (0, best['rid']) if best.get('rid') else (1, 0)
    return cr < br


def _pick_fact_group(rs, median_deal_local=None, ref_price_usd=None):
    candidates = []
    for x in rs:
        p = x['p']
        if p is None or p <= 0 or x['usd'] is None or x['usd'] <= 0:
            continue
        if x['rrp'] is not None and x['rrp'] > 0:
            rrp_trusted = median_deal_local is None or x['rrp'] < median_deal_local * INFLATED_RRP_FACTOR
            if rrp_trusted and p < x['rrp'] * 0.05:
                continue
        if ref_price_usd is not None and ref_price_usd > 0 and x['usd'] < ref_price_usd * 0.05:
            continue
        candidates.append(x)
    if not candidates:
        return None
    trusted = [x for x in candidates if x['tr'] == 1]
    pool = trusted or candidates
    bare = [x for x in pool if x['b'] == 0]
    pool = bare or pool
    best = pool[0]
    for cur in pool[1:]:
        if _candidate_rank_better(cur, best):
            best = cur
    return best


VALID_WEEK_RE = re.compile(r'^([0-9]{4})W([0-9]{2})$')


def validate_price_row_for_pack(row, *, source_file='价格主表.csv', line_no=None, table_name='价格主表'):
    """打包前关键列校验（2026-12-11 Bug 2）：
    周 ^[0-9]{4}W[0-9]{2}$ 且为合法 ISO 周、平台成交价可解析且 >0、汇率 >0、国家编码/品牌/型号/平台非空、产业在枚举内。
    校验通过返回 None；失败返回结构化 reject 记录（含文件、行号、行ID、字段、原因、原值、预览）。"""
    rid = (row.get('行ID') or '').strip()
    wk_raw = (row.get('周') or '').strip()
    cc = (row.get('国家编码') or '').strip()
    ind = (row.get('产业') or '').strip()
    brand = (row.get('品牌') or '').strip()
    model = (row.get('型号') or '').strip()
    platform = (row.get('平台') or '').strip()
    p_raw = (row.get('平台成交价') or '').strip()
    fx_raw = (row.get('汇率(本币/美元)') or '').strip()
    preview = ','.join(
        str(row.get(k) or '').strip()
        for k in ('行ID', '周', '国家编码', '产业', '品牌', '型号')
    )[:160]

    def _err(field, reason, value):
        return {
            'stage': 'pack_build',
            'file': source_file,
            'table': table_name,
            'line': '' if line_no is None else line_no,
            'rowId': rid,
            'field': field,
            'reason': reason,
            'value': str(value or '')[:80],
            'preview': preview,
        }

    if not VALID_WEEK_RE.fullmatch(wk_raw) or iso_week_info(wk_raw) is None:
        return _err('周', '周为空或不是合法 ISO 周（须为 YYYYWww，如 2026W48）', wk_raw)
    p = fnum(p_raw)
    if p is None or p <= 0:
        return _err('平台成交价', '平台成交价为空、非数字或非正数', p_raw)
    fx = fnum(fx_raw)
    if fx is None or fx <= 0:
        return _err('汇率(本币/美元)', '汇率为空、非数字或非正数', fx_raw)
    if not cc:
        return _err('国家编码', '国家编码为空', cc)
    if ind not in INDUSTRY_CODE:
        return _err('产业', f'产业「{ind or "空"}」不在允许枚举（{"/".join(INDUSTRY_CODE.keys())}）内', ind)
    if not brand:
        return _err('品牌', '品牌为空', brand)
    if not model:
        return _err('型号', '型号为空', model)
    if not platform:
        return _err('平台', '平台为空', platform)
    return None


def pick_dashboard_price_rows(price_rows, *, source_file='价格主表.csv', line_nos=None, rejects=None):
    """将工作端「价格主表」（含颜色/店铺/采集日期/版本/采信多版本候选）按唯一看板单元收敛为「看板价格表」行：
    - 打包前先校验 4 项关键列（周/平台成交价/国家编码/产业），非法行记入 rejects 且不进看板；
    - 每组（周 × 国家 × 产业 × 平台 × 品牌 × 型号 × 配置1–5）仅保留 1 条最终生效价格；
    - 优先级严格对齐 _pick_fact_group / Store._pick_week_row：有效正价（过行内 RRP 与跨国参考价 <5% 脏价守卫）
      → 人工采信=是 → 非套装裸机 → 最低价 → 最新采集日期 → 最小行ID；
    - 额外统计 droppedEmptyGroups（整组候选全部无效导致整周组消失的组数，2026-12-11 P2-5）；
    - 输出仅保留 DASHBOARD_PRICE_COLUMNS（保留 采集日期 与 行ID，移除 版本/版本说明/采信/颜色/店铺）。"""
    by_sku_cc_prices = defaultdict(list)
    by_sku_cc_usd = defaultdict(list)
    prepped = []
    schema_invalid = 0
    tname = os.path.splitext(os.path.basename(source_file))[0] if source_file else '价格主表'
    rows_list = list(price_rows or ())
    for idx_r, r in enumerate(rows_list):
        ln = line_nos[idx_r] if (line_nos is not None and idx_r < len(line_nos)) else None
        rej = validate_price_row_for_pack(r, source_file=source_file, line_no=ln, table_name=tname)
        if rej is not None:
            schema_invalid += 1
            if rejects is not None:
                rejects.append(rej)
            continue
        p = fnum(r.get('平台成交价'))
        fx = fnum(r.get('汇率(本币/美元)'))
        rrp = fnum(r.get('平台划线价'))
        if rrp is not None and rrp <= 0:
            rrp = None
        rid = (r.get('行ID') or '').strip()
        m_rid = ROW_ID_RE.match(rid)
        rid_num = int(m_rid.group(2)) if m_rid else 0
        ind = (r.get('产业') or '').strip()
        brand = (r.get('品牌') or '').strip()
        model = (r.get('型号') or '').strip()
        mkey = (ind, brand, model)
        cfg = cfg_of(r)
        cc = (r.get('国家编码') or '').strip()
        sku_cc_key = (ind, brand, model, cfg, cc)
        sku_ch_key = (*sku_cc_key, (r.get('平台') or '').strip())
        usd = _finite_pos_div(p, fx)
        rrp_usd = _finite_pos_div(rrp, fx)
        if p is not None and p > 0:
            by_sku_cc_prices[sku_ch_key].append(p)
        if usd is not None and usd > 0:
            by_sku_cc_usd[sku_cc_key].append(usd)
        prepped.append({
            'row': r,
            'mkey': mkey,
            'cfg': cfg,
            'sku_cc_key': sku_cc_key,
            'sku_ch_key': sku_ch_key,
            'unit_key': dashboard_unit_key_of(r),
            'p': p,
            'rrp': rrp,
            'usd': usd,
            'rrp_usd': rrp_usd,
            'b': 1 if (r.get('是否套装') or '').strip() == '是' else 0,
            'tr': 1 if (r.get('采信') or '').strip() == '是' else 0,
            't': (r.get('采集日期') or '').strip(),
            'rid': rid_num,
        })

    med_by_sku_ch = {k: median(v) for k, v in by_sku_cc_prices.items()}
    sku_cc_med_usd = {k: median(v) for k, v in by_sku_cc_usd.items()}
    grouped = defaultdict(list)
    for item in prepped:
        grouped[item['unit_key']].append(item)
    rrp_m_usd = defaultdict(list)
    prc_m_usd = defaultdict(list)
    for _, grp in grouped.items():
        pre_pick = _pick_fact_group(grp, med_by_sku_ch.get(grp[0]['sku_ch_key']))
        if pre_pick is None:
            continue
        mk = pre_pick['mkey']
        if pre_pick['usd'] is not None:
            prc_m_usd[mk].append(pre_pick['usd'])
        if pre_pick['rrp_usd'] is not None:
            m_u = sku_cc_med_usd.get(pre_pick['sku_cc_key'])
            if m_u is None or m_u <= 0 or pre_pick['rrp_usd'] < INFLATED_RRP_FACTOR * m_u:
                rrp_m_usd[mk].append(pre_pick['rrp_usd'])
    ref_usd_by_model = {}
    for mk, p_list in prc_m_usd.items():
        v = median(rrp_m_usd[mk]) if rrp_m_usd.get(mk) else median(p_list)
        if v is not None and v > 0:
            jv = jr10(v)
            if jv is not None:
                ref_usd_by_model[mk] = jv

    clean_rows = []
    trusted_groups = 0
    invalid_skipped = schema_invalid
    dropped_empty_groups = 0
    for _, grp in grouped.items():
        best = _pick_fact_group(
            grp,
            med_by_sku_ch.get(grp[0]['sku_ch_key']),
            ref_price_usd=ref_usd_by_model.get(grp[0]['mkey']),
        )
        if best is None:
            invalid_skipped += len(grp)
            dropped_empty_groups += 1
            continue
        if best['tr'] == 1:
            trusted_groups += 1
        src = best['row']
        clean = {col: (src.get(col) or '') for col in DASHBOARD_PRICE_COLUMNS}
        for ci, ccol in enumerate(CONFIG_COLS):
            clean[ccol] = best['cfg'][ci]
        if tname != DASHBOARD_PRICE_TABLE:
            raw_shop = (src.get('店铺') or '').strip()
            clean['店铺'] = raw_shop if raw_shop.lower() in CANONICAL_DASHBOARD_STORE_TYPES else ''
        clean_rows.append((best['rid'], clean))

    clean_rows.sort(key=lambda pair: (pair[0], (pair[1].get('行ID') or '').strip(), pair[1].get('周') or '', pair[1].get('国家编码') or ''))
    clean_rows = [row for _, row in clean_rows]
    stats = {
        'workRows': len(rows_list),
        'dashboardRows': len(clean_rows),
        'collapsedVersions': max(0, len(rows_list) - len(clean_rows) - invalid_skipped),
        'invalidSkipped': invalid_skipped,
        'droppedEmptyGroups': dropped_empty_groups,
        'trustedUsedCount': trusted_groups,
    }
    return clean_rows, stats


def build_products_and_facts(price_rows, idx, ladders, *, dashboard_mode=False):
    """主表 → dim_product（SKU 级）+ dim_channel + 事实列式包。"""
    sku_meta = {}
    fact_rows = []
    channels = {}
    channel_rows = Counter()
    invalid_urls = []
    bad_fx = []
    valid_entries = []
    unique_specs = set()
    for r in price_rows:
        ind = (r.get('产业') or '').strip()
        brand = (r.get('品牌') or '').strip()
        model = (r.get('型号') or '').strip()
        mkey = (ind, brand, model)
        mid = idx.model_ids[mkey]
        cfg = cfg_of(r)
        minor = ()
        price = fnum(r.get('平台成交价'))
        rrp = fnum(r.get('平台划线价'))
        if rrp is not None and rrp <= 0:
            rrp = None
        fx = fnum(r.get('汇率(本币/美元)'))
        rid = (r.get('行ID') or '').strip()
        # 有价但汇率缺失 / 非正，或非正成交价的行进不了包（不在 dim_product / dim_channel 留幽灵条目）
        if price is not None and price <= 0:
            continue
        if price is not None and not (fx and fx > 0):
            bad_fx.append(rid)
            continue
        spec_key = (mid, mkey, cfg, minor)
        unique_specs.add(spec_key)
        valid_entries.append((r, mkey, mid, cfg, minor, spec_key, price, rrp, fx, rid))

    # 确定性分配 sku_id：不同 (model_id, 配置1-5) 若在 parts_slug 上碰撞（如 Core Ultra 7 vs Core Ultra 7+），
    # 按排序后的确定性顺序追加原始规格签名的 6 位 SHA-1 短哈希后缀，与输入行序无关且绝不静默合并或抛错中断打包。
    sku_id_of_spec = {}
    taken_sku_ids = {}
    for spec_key in sorted(unique_specs):
        mid_s, mkey_s, cfg_s, minor_s = spec_key
        base_sid = f"{mid_s}__{parts_slug(cfg_s) or 'std'}__{parts_slug(minor_s) or 'x'}"
        sid = base_sid
        if sid in taken_sku_ids:
            raw_spec_sig = '\x1f'.join((mid_s, *mkey_s, *cfg_s, *minor_s))
            sid = f"{base_sid}-{hashlib.sha1(raw_spec_sig.encode('utf-8')).hexdigest()[:6]}"
            salt = 1
            while sid in taken_sku_ids:
                sid = f"{base_sid}-{hashlib.sha1(f'{raw_spec_sig}#{salt}'.encode('utf-8')).hexdigest()[:6]}"
                salt += 1
        taken_sku_ids[sid] = spec_key
        sku_id_of_spec[spec_key] = sid

    for r, mkey, mid, cfg, minor, spec_key, price, rrp, fx, rid in valid_entries:
        sku_id = sku_id_of_spec[spec_key]
        cc = (r.get('国家编码') or '').strip()
        platform = (r.get('平台') or '').strip()
        ch = f'{cc}:{safe_slug(platform) or "x"}'
        wk = week_id(r.get('周'))
        # 链接白名单：不是 http(s) 的（javascript: / data: / 占位文字）置空，行 ID 记进 meta.invalidUrls（审计 F-34）
        raw_url = (r.get('链接') or '').strip()
        url = product_http_url(raw_url)
        if raw_url and not url:
            invalid_urls.append(rid)
        channels.setdefault(ch, (cc, platform))
        channel_rows[ch] += 1
        meta = sku_meta.get(sku_id)
        if meta is None:
            meta = sku_meta[sku_id] = {
                'mkey': mkey, 'mid': mid, 'cfg': cfg, 'minor': minor,
                'row_series': '', 'weeks': set(), 'ccs': set(),
            }
        if not meta['row_series']:
            rs = (r.get('系列') or '').strip()
            if rs:
                meta['row_series'] = rs
        meta['weeks'].add(wk)
        meta['ccs'].add(cc)
        da_raw = (price / rrp - 1) if (price is not None and rrp and rrp > 0) else None
        da_val = round(da_raw, 6) if (da_raw is not None and math.isfinite(da_raw)) else None
        fact_rows.append({
            'w': wk, 's': sku_id, 'h': ch, 'p': price, 'rrp': rrp, 'fx': fx if fx and fx > 0 else 1.0,
            'dd': fnum(r.get('折扣率')),
            'da': da_val,
            'b': 1 if (r.get('是否套装') or '').strip() == '是' else 0,
            # 采信（待办 61）：只认「是」，与异常检测的取价同一口径（审计 F-35）；看板独立包不再携带版本/采信/颜色/店铺
            'tr': 0 if dashboard_mode else (1 if (r.get('采信') or '').strip() == '是' else 0),
            'inst': clean_offer_text(r.get('分期')) or None,
            'promo': clean_offer_text(r.get('促销权益')) or None,
            'url': url,
            'shot': (r.get('截图') or '').strip(),
            'cand_color': '' if dashboard_mode else (r.get('颜色') or '').strip(),
            'cand_store': '' if dashboard_mode else (r.get('店铺') or '').strip(),
            't': (r.get('采集日期') or '').strip(),
            'rid': int(rid[1:]) if re.match(r'^P[0-9]+$', rid) else 0,
            'cc': cc, 'usd': _finite_pos_div(price, fx),
            'rrp_usd': _finite_pos_div(rrp, fx),
        })

    # ---- 参考价 / 档位（型号级；每 周 × SKU × 渠道 组只投 1 票，避免同组多颜色候选拉偏中位数与档位） ----
    by_sh_local = defaultdict(list)
    for f in fact_rows:
        if f['p'] is not None and f['p'] > 0:
            by_sh_local[(f['s'], f['h'])].append(f['p'])
    sh_med_local = {k: median(v) for k, v in by_sh_local.items()}
    by_wsh = defaultdict(list)
    for f in fact_rows:
        by_wsh[(f['w'], f['s'], f['h'])].append(f)
    picked_facts = []
    dropped_empty_groups = 0
    for (w, s, h), rs in by_wsh.items():
        p = _pick_fact_group(rs, sh_med_local.get((s, h)))
        if p is None:
            dropped_empty_groups += 1
        else:
            picked_facts.append(p)

    ind_of_mid = {m['mid']: INDUSTRY_CODE.get(m['mkey'][0], '') for m in sku_meta.values()}
    sku_cc_prices = defaultdict(list)
    for f in picked_facts:
        sku_cc_prices[(f['s'], f['cc'])].append(f['usd'])
    sku_cc_med = {k: median(v) for k, v in sku_cc_prices.items()}
    rrp_m, prc_m, rrp_cc, prc_cc = defaultdict(list), defaultdict(list), defaultdict(list), defaultdict(list)
    for f in picked_facts:
        mid = sku_meta[f['s']]['mid']
        if f['usd'] is not None:
            prc_m[mid].append(f['usd'])
            prc_cc[(mid, f['cc'])].append(f['usd'])
        if f['rrp_usd'] is not None:
            m = sku_cc_med.get((f['s'], f['cc']))
            if m is None or m <= 0 or f['rrp_usd'] < INFLATED_RRP_FACTOR * m:
                rrp_m[mid].append(f['rrp_usd'])
                rrp_cc[(mid, f['cc'])].append(f['rrp_usd'])
    ref_by_model = {}
    for mid in prc_m:
        v = median(rrp_m[mid]) if rrp_m.get(mid) else median(prc_m[mid])
        if v is not None:
            jv = jr10(v)
            if jv is not None:
                ref_by_model[mid] = jv
    tier_cc = defaultdict(dict)
    for (mid, cc), prices in prc_cc.items():
        v = median(rrp_cc[(mid, cc)]) if rrp_cc.get((mid, cc)) else median(prices)
        tier_cc[mid][cc] = tier_code_of(v, ladders.get(ind_of_mid[mid]))
    tier_glob = {}
    for mid, per in tier_cc.items():
        codes = (ladders.get(ind_of_mid[mid]) or {}).get('codes') or []
        counts = Counter(per.values())
        # 众数；并列取更高档
        tier_glob[mid] = max(counts, key=lambda c: (counts[c], codes.index(c) if c in codes else -1))

    # launch_date 字段名沿用（前端在用），实际含义是「该 SKU 首个有价周的周三」：按 ISO 周历派生，
    # 不是上市日期，也不取时间匹配表里手填的起始日（审计 F-59）。周不是合法 ISO 周时留空。
    launch_of = {}
    for m in sku_meta.values():
        wk = min(m['weeks'])
        if wk not in launch_of:
            info = iso_week_info(week_label(wk))
            launch_of[wk] = info['wed'] if info else ''

    products = []
    for sku_id in sorted(sku_meta):
        m = sku_meta[sku_id]
        ind, brand, model = m['mkey']
        weeks = sorted(m['weeks'])
        products.append({
            'sku_id': sku_id,
            'model_id': m['mid'],
            'industry': INDUSTRY_CODE.get(ind, ind),
            'brand': brand,
            'is_own': idx.is_own(m['mkey']),
            'series': idx.series_of(m['mkey'], m['cfg']) or m.get('row_series', ''),
            'model_name': model,
            'product_name': idx.marketing_of(m['mkey']) or model,
            'marketing_name': idx.marketing_of(m['mkey']),
            'romram': display_romram_of(ind, m['cfg'], m['minor']),
            'color': display_color_of(ind, m['minor']),
            'tier_code': tier_glob.get(m['mid'], EMPTY),
            'tier_by_country': dict(sorted(tier_cc.get(m['mid'], {}).items())),
            'ref_price_usd': ref_by_model.get(m['mid']),
            'launch_date': launch_of.get(weeks[0], ''),
            'eol_date': None,
            'first_week': weeks[0],
            'last_week': weeks[-1],
            'countries': sorted(m['ccs']),
            'cat1': m['cfg'][0],
            'cat2': m['cfg'][1],
            'cat3': m['cfg'][2],
            'cat4': m['cfg'][3],
            'cat5': m['cfg'][4],
        })

    dim_channel = [{'channel_id': ch, 'country_code': cc, 'platform': pf, 'display_name': pf, 'shops': 1}
                   for ch, (cc, pf) in sorted(channels.items())]

    # ---- 事实列式包（与前端 decodePack 对称） ----
    weeks = sorted({f['w'] for f in fact_rows})
    skus = sorted(sku_meta)
    chs = sorted(channels)
    wi = {w: i for i, w in enumerate(weeks)}
    si = {s: i for i, s in enumerate(skus)}
    hi = {c: i for i, c in enumerate(chs)}
    dicts = {k: [] for k in (('url', 'shot', 'inst', 'promo', 'seller') if dashboard_mode else ('url', 'shot', 'inst', 'promo', 'seller', 'candColor', 'candStore'))}
    dpos = {k: {} for k in dicts}

    def didx(kind, val):
        pos = dpos[kind]
        key = '\x00null' if val is None else val
        if key not in pos:
            pos[key] = len(dicts[kind])
            dicts[kind].append(val)
        return pos[key]

    col_names = (
        ('w', 's', 'h', 'rrp', 'p', 'fx', 'dd', 'da', 'b', 'inst', 'promo', 'url', 'shot', 'seller', 't', 'rid')
        if dashboard_mode
        else ('w', 's', 'h', 'rrp', 'p', 'fx', 'dd', 'da', 'b', 'tr', 'inst', 'promo', 'url', 'shot', 'seller', 'ccol', 'cstore', 't', 'rid')
    )
    cols = {k: [] for k in col_names}
    for f in fact_rows:
        cols['w'].append(wi[f['w']])
        cols['s'].append(si[f['s']])
        cols['h'].append(hi[f['h']])
        cols['rrp'].append(f['rrp'])
        cols['p'].append(f['p'])
        cols['fx'].append(f['fx'])
        cols['dd'].append(f['dd'])
        cols['da'].append(f['da'])
        cols['b'].append(f['b'])
        if not dashboard_mode:
            cols['tr'].append(f['tr'])
        cols['inst'].append(didx('inst', f['inst']))
        cols['promo'].append(didx('promo', f['promo']))
        cols['url'].append(didx('url', f['url']))
        cols['shot'].append(didx('shot', f['shot']))
        cols['seller'].append(didx('seller', EMPTY))
        if not dashboard_mode:
            cols['ccol'].append(didx('candColor', f['cand_color']))
            cols['cstore'].append(didx('candStore', f['cand_store']))
        cols['t'].append(f['t'])
        cols['rid'].append(f['rid'])
    fact_pack = {'v': 2, 'weeks': weeks, 'skus': skus, 'channels': chs, 'dict': dicts, 'cols': cols}
    raw = json.dumps(fact_pack, ensure_ascii=False, separators=(',', ':'), allow_nan=False).encode('utf-8')
    fact_b64 = base64.b64encode(gzip.compress(raw, compresslevel=6, mtime=0)).decode('ascii')

    # 给其它部件用的索引：SKU 行数（按国家）、国家 × 平台行数、我司型号成交价（按组取价中位数）
    sku_rows_cc = Counter((f['s'], f['cc']) for f in fact_rows)
    model_usd_cc = defaultdict(list)
    for f in picked_facts:
        model_usd_cc[(sku_meta[f['s']]['mid'], f['cc'])].append(f['usd'])
    return {
        'products': products, 'channels': dim_channel, 'factPackB64': fact_b64,
        'factRows': len(fact_rows),
        'invalidUrls': invalid_urls,
        'badFxRows': bad_fx,
        'droppedEmptyGroups': dropped_empty_groups,
        'sku_rows_cc': {f'{s}|{cc}': n for (s, cc), n in sku_rows_cc.items()},
        'channel_rows': dict(channel_rows),
        'model_med_usd_cc': {f'{mid}|{cc}': median(v) for (mid, cc), v in model_usd_cc.items()},
        'cfg_by_sku': {s: m['cfg'] for s, m in sku_meta.items()},
    }


def build_time_fx(time_rows, price_rows):
    """时间匹配表 + 价格主表 → {time, fx, errors}。
    时间维的周一 / 周日 / 周三 / 月 / 季一律按该周的 ISO 周历派生（月 / 季 = 周三所在的月 / 季度），不信表里手填的
    值；表里填的对不上就以派生为准，并记进 errors（→ meta.timeTableErrors）。现网出过 9 行「6 月的周写成 Q3」
    并进了数据包，就是因为以前直接拿表里的值（2026-12-04 审计 F-66 / F-59 / F-38）。
    周本身不是合法的 ISO 周时派生不了：表里的起始日能解析就照它进包（保持原行为），同样记一笔；都解析不了才丢弃。"""
    dim_time = []
    month_of = {}
    errors = []
    for r in sorted(time_rows, key=lambda x: week_id(x.get('周'))):
        raw_wk = (r.get('周') or '').strip()
        wk = week_id(raw_wk)
        rid = (r.get('行ID') or '').strip()
        info = iso_week_info(raw_wk)
        start = (r.get('起始日(周一)') or '').strip()
        month = (r.get('月') or '').strip()
        quarter = (r.get('季') or '').strip()
        reasons = []
        if info:
            try:
                date.fromisoformat(start)
                parsed = True
            except ValueError:
                parsed = False
            if not parsed:
                reasons.append(f'起始日(周一)「{start}」无法解析，已按 ISO 周历取 {info["start"]}')
            elif start != info['start']:
                reasons.append(f'起始日(周一)「{start}」不是 {raw_wk} 的周一，已按 ISO 周历取 {info["start"]}')
            if month != info['month']:
                reasons.append(f'月「{month}」与 {raw_wk} 不符，已按周三所在的月取 {info["month"]}')
            if quarter != info['quarter']:
                reasons.append(f'季「{quarter}」与 {raw_wk} 不符，已按周三所在的季度取 {info["quarter"]}')
            start, month, quarter, wed = info['start'], info['month'], info['quarter'], info['wed']
        else:
            reasons.append(f'周「{raw_wk}」不是合法的 ISO 周（格式 2026W48），没法按周历核对月 / 季')
            try:
                wed_dt = date.fromisoformat(start) + timedelta(days=2)
                wed = wed_dt.isoformat()
            except ValueError:
                reasons.append(f'起始日(周一)「{start}」无法解析，这一行没有进包')
                errors.append({'rowId': rid, 'week': raw_wk, 'reasons': reasons})
                continue
            if not month:
                month = wed_dt.strftime('%Y%m')
            if not quarter:
                quarter = f'{wed_dt.year}Q{(wed_dt.month - 1) // 3 + 1}'
        if reasons:
            errors.append({'rowId': rid, 'week': raw_wk, 'reasons': reasons})
        month_of[wk] = month
        dim_time.append({'week_id': wk, 'week_wed_date': wed, 'month_id': month,
                         'quarter_id': quarter, 'week_start_date': start})
    # 价格主表出现时间匹配表尚未登记的合法 ISO 周时自动派生，避免 dim_time / dim_fx 静默漏周或漏币种
    for r in price_rows:
        raw_wk = (r.get('周') or '').strip()
        wk = week_id(raw_wk)
        if not wk or wk in month_of:
            continue
        info = iso_week_info(raw_wk)
        if not info:
            continue
        month_of[wk] = info['month']
        dim_time.append({'week_id': wk, 'week_wed_date': info['wed'], 'month_id': info['month'],
                         'quarter_id': info['quarter'], 'week_start_date': info['start']})
    dim_time.sort(key=lambda x: x['week_id'])
    fx = defaultdict(list)
    for r in price_rows:
        ccy = (r.get('币种') or '').strip()
        v = fnum(r.get('汇率(本币/美元)'))
        month = month_of.get(week_id(r.get('周')))
        if ccy and v and v > 0 and month:
            fx[(ccy, month)].append(v)
    dim_fx = [{'currency': c, 'month_id': m, 'per_usd': round(median(v), 6)} for (c, m), v in sorted(fx.items())]
    return {'time': dim_time, 'fx': dim_fx, 'errors': errors}


def build_regions(country_rows, price_rows, idx, products_part, default_pres=None):
    info = {}
    platform_rows = defaultdict(Counter)
    for r in price_rows:
        p_val = fnum(r.get('平台成交价'))
        fx_val = fnum(r.get('汇率(本币/美元)'))
        if p_val is not None and (p_val <= 0 or not (fx_val and fx_val > 0)):
            continue
        cc = (r.get('国家编码') or '').strip()
        if not cc:
            continue
        pf = (r.get('平台') or '').strip()
        if pf:
            platform_rows[cc][pf] += 1
        cur_info = info.get(cc)
        if cur_info is None:
            info[cc] = {
                '国家名': (r.get('国家名') or '').strip(),
                '区域': (r.get('区域') or '').strip(),
                '币种': (r.get('币种') or '').strip(),
            }
        else:
            for col in ('国家名', '区域', '币种'):
                if not cur_info[col] and (r.get(col) or '').strip():
                    cur_info[col] = (r.get(col) or '').strip()
    med = products_part['model_med_usd_cc']
    own_models = defaultdict(set)  # (cc, 产业码) → {model_id}
    for p in products_part['products']:
        if p['is_own']:
            for cc in p['countries']:
                own_models[(cc, p['industry'])].add(p['model_id'])
    pres_default_own = {}
    pres_default_ind = defaultdict(list)
    for item in (default_pres or ()):
        cc_item = (item.get('country_code') or '').strip()
        ind_item = item.get('industry') or ''
        mid = item.get('own_model_id') or ''
        if not mid or not ind_item:
            continue
        if cc_item:
            key = (cc_item, ind_item)
            if key not in pres_default_own and mid in own_models.get(key, set()):
                pres_default_own[key] = mid
        else:
            pres_default_ind[ind_item].append(mid)
    regions = []
    unresolved = []
    for i, r in enumerate(country_rows):
        cc = (r.get('国家编码') or '').strip()
        src = info.get(cc) or {}
        plats = [pf for pf, _ in sorted(platform_rows.get(cc, {}).items(), key=lambda kv: (-kv[1], kv[0]))]
        raw_dp = (r.get('默认平台') or '').strip()
        if plats:
            default_platform = raw_dp if (raw_dp and raw_dp in plats) else plats[0]
            if raw_dp and raw_dp not in plats:
                unresolved.append(f'{cc} 默认平台 {raw_dp}')
        else:
            default_platform = raw_dp or None
        defaults = {}
        for zh, ind in INDUSTRY_CODE.items():
            mid = pres_default_own.get((cc, ind))
            if mid is None and ind in pres_default_ind:
                pool = own_models.get((cc, ind), set())
                mid = next((m for m in pres_default_ind[ind] if m in pool), None)
            if mid is None:
                name = (r.get(f'默认主品·{zh}') or '').strip()
                if name:
                    # 旧格式兼容：表里只写型号名时在该产业里找同名型号，优先我司、优先该国在采
                    cands = [idx.model_ids[k] for k in idx.keys_of_model_name.get(name, []) if k[0] == zh]
                    cands = [m for m in cands if m in own_models.get((cc, ind), set())]
                    mid = sorted(cands, key=lambda m: (not m.startswith('own-'), m))[0] if cands else None
                    if mid is None:
                        unresolved.append(f'{cc} {zh} {name}')
            if mid is None:
                pool = own_models.get((cc, ind), set())
                if pool:
                    mid = max(sorted(pool), key=lambda m: med.get(f'{m}|{cc}') or 0)
            if mid:
                defaults[ind] = mid
        region_val = (r.get('区域') or src.get('区域') or '').strip() or '其他'
        regions.append({
            'region_code': region_val,
            'region_name': region_val,
            'country_code': cc,
            'country_name': (r.get('国家名') or src.get('国家名') or cc).strip(),
            'enabled': cc in info,
            'sort': i + 1,
            'currency': (r.get('币种') or src.get('币种') or '').strip() or None,
            'core_platforms': plats,
            'default_platform': default_platform,
            'default_own_models': defaults,
        })
    return {'region': regions, 'unresolvedDefaults': unresolved}


def build_brand_order(order_rows, tree_rows):
    """「对比品牌配置」→ dims.brandOrder：[{country_code, industry, brands}]。
    只保留有具体产业的规则（不允许国家与产业双空；country_code 为 null = 该产业跨国默认）；
    按「排序」正整数升序聚合同一 (国家编码, 产业) 的品牌；未配置品牌由前端排在后面按字母升序。"""
    known = {(r.get('品牌') or '').strip() for r in tree_rows} - {''}
    norm_rows = expand_legacy_brand_order_rows(order_rows)
    grouped = defaultdict(list)
    for seq, r in enumerate(norm_rows):
        zh = (r.get('产业') or '').strip()
        if not zh or zh not in INDUSTRY_CODE:
            continue
        cc = (r.get('国家编码') or '').strip()
        brand = (r.get('品牌') or '').strip()
        if not brand or brand not in known:
            continue
        rank_num = parse_number(r.get('排序'))
        rank = int(rank_num) if rank_num is not None and rank_num > 0 else 999999
        grouped[(cc, zh)].append((rank, (r.get('行ID') or '').strip(), seq, brand))
    out = []
    for cc, zh in sorted(grouped):
        seen = set()
        brands = []
        for _, _, _, brand in sorted(grouped[(cc, zh)]):
            if brand in seen:
                continue
            seen.add(brand)
            brands.append(brand)
        if brands:
            out.append({'country_code': cc or None, 'industry': INDUSTRY_CODE[zh], 'brands': brands})
    return {'brandOrder': out}


def _sku_lookup_maps(products_part):
    rows_cc = products_part['sku_rows_cc']
    cfg_by_sku = products_part['cfg_by_sku']
    skus_of_model = defaultdict(list)
    for p in products_part['products']:
        skus_of_model[p['model_id']].append(p)
    rows_by_sku = defaultdict(int)
    for k, cnt in rows_cc.items():
        sku_part = k.split('|', 1)[0]
        rows_by_sku[sku_part] += cnt
    return rows_cc, cfg_by_sku, skus_of_model, rows_by_sku


def _resolve_sku(skus_of_model, cfg_by_sku, rows_cc, rows_by_sku, model_id, want_cfg, cc, require_country=False):
    all_skus = skus_of_model.get(model_id, ())
    cands = [
        p for p in all_skus
        if (not require_country or not cc or cc in p['countries'])
        and all(not w or w == c for w, c in zip(want_cfg, cfg_by_sku[p['sku_id']]))
    ]
    cands = [p for p in cands if cfg_by_sku[p['sku_id']] == want_cfg] or cands
    if not cands:
        return None
    return max(cands, key=lambda p: (
        rows_cc.get(f"{p['sku_id']}|{cc}", 0) if cc else rows_by_sku.get(p['sku_id'], 0),
        [-ord(ch) for ch in p['sku_id']],
    ))


def build_benchmark(bench_rows, idx, products_part):
    rows_cc, cfg_by_sku, skus_of_model, rows_by_sku = _sku_lookup_maps(products_part)
    out = []
    unresolved = []
    for r in sorted(bench_rows, key=lambda x: ((x.get('国家') or ''), (x.get('主品牌') or ''), (x.get('主型号') or ''),
                                                cfg_of(x, '主'), int(fnum(x.get('对标次序')) or 0), x.get('行ID') or '')):
        cc = (r.get('国家') or '').strip()
        row_ind = (r.get('产业') or '').strip() or None
        own_key = idx.model_key_by_name((r.get('主品牌') or '').strip(), (r.get('主型号') or '').strip(), industry=row_ind)
        # 竞品型号按显式产业或主型号所在的产业解析：同名型号跨产业时不落错产业（审计 F-40 / Batch 2）
        cmp_key = idx.model_key_by_name((r.get('竞品品牌') or '').strip(), (r.get('竞品型号') or '').strip(),
                                        industry=row_ind or (own_key[0] if own_key else None))
        if not own_key or not cmp_key:
            unresolved.append(r.get('行ID'))
            continue
        # 竞品配置写了的列必须相等，没写的列不限（= 该型号任意配置）；全等的优先
        want = cfg_of(r, '竞品')
        best = _resolve_sku(
            skus_of_model, cfg_by_sku, rows_cc, rows_by_sku,
            idx.model_ids[cmp_key], want, cc, require_country=bool(cc),
        )
        if not best:
            unresolved.append(r.get('行ID'))
            continue
        out.append({'country_code': cc or None, 'own_model_id': idx.model_ids[own_key],
                    'own_romram': romram_of(cfg_of(r, '主')), 'competitor_sku_id': best['sku_id'],
                    'sort': int(fnum(r.get('对标次序')) or 1), 'source': 'matrix'})
    return {'benchmark': out, 'unresolvedBenchmark': unresolved}


def build_default_presentation(pres_rows, idx, products_part):
    """「国家产业默认呈现」→ dims.defaultPresentation：
    解析 (own_model_id, own_romram, own_sku_ids, competitor_sku_ids)，与 build_benchmark 共用同一 SKU 解析规则。"""
    if not pres_rows:
        return {'defaultPresentation': [], 'unresolvedDefaultPresentation': []}
    rows_cc, cfg_by_sku, skus_of_model, rows_by_sku = _sku_lookup_maps(products_part)
    out = []
    unresolved = []
    sorted_rows = sorted(
        pres_rows,
        key=lambda x: ((x.get('国家编码') or '').strip(), (x.get('产业') or '').strip(),
                       int(fnum(x.get('组序')) or 0), (x.get('行ID') or '').strip()),
    )
    for r in sorted_rows:
        rid = (r.get('行ID') or '').strip()
        cc = (r.get('国家编码') or '').strip()
        ind_zh = (r.get('产业') or '').strip()
        own_brand = (r.get('主品牌') or '').strip()
        own_model = (r.get('主型号') or '').strip()
        own_cfg = cfg_of(r, '主')
        own_key = idx.model_key_by_name(own_brand, own_model, industry=ind_zh or None)
        if not own_key:
            unresolved.append(rid or f'{cc}:{ind_zh}:{own_model}')
            continue
        own_model_id = idx.model_ids[own_key]
        best_own = _resolve_sku(skus_of_model, cfg_by_sku, rows_cc, rows_by_sku, own_model_id, own_cfg, cc,
                                require_country=bool(cc))
        if not best_own:
            unresolved.append(rid or f'{cc}:{ind_zh}:{own_model}')
            continue
        comp_sku_ids = []
        comp_raw = (r.get('默认竞品') or '').strip()
        if comp_raw:
            for seg in comp_raw.split(';'):
                item = seg.strip()
                if not item:
                    unresolved.append(f'{rid}:empty-comp')
                    continue
                parts = [p.strip() for p in item.split('|')]
                if len(parts) != 3 or not parts[0] or not parts[1]:
                    unresolved.append(f'{rid}:{item}')
                    continue
                cb, cm, cfg_str = parts
                if not cfg_str or cfg_str == EMPTY:
                    want_cfg = ('',) * len(CONFIG_COLS)
                else:
                    cfg_parts = [c.strip() for c in cfg_str.split('/')]
                    if any(not c for c in cfg_parts) or len(cfg_parts) > len(CONFIG_COLS):
                        unresolved.append(f'{rid}:{item}')
                        continue
                    want_cfg = tuple(cfg_parts) + ('',) * (len(CONFIG_COLS) - len(cfg_parts))
                cmp_key = idx.model_key_by_name(cb, cm, industry=ind_zh or own_key[0])
                best_cmp = (
                    _resolve_sku(skus_of_model, cfg_by_sku, rows_cc, rows_by_sku, idx.model_ids[cmp_key], want_cfg, cc,
                                 require_country=bool(cc))
                    if cmp_key else None
                )
                if not best_cmp:
                    unresolved.append(f'{rid}:{item}')
                    continue
                if best_cmp['sku_id'] not in comp_sku_ids:
                    comp_sku_ids.append(best_cmp['sku_id'])
        note = (r.get('备注') or '').strip()
        entry = {
            'country_code': cc or None,
            'industry': INDUSTRY_CODE.get(ind_zh, ind_zh),
            'sort': int(fnum(r.get('组序')) or 1),
            'own_model_id': own_model_id,
            'own_romram': best_own['romram'],
            'own_sku_ids': [best_own['sku_id']],
            'competitor_sku_ids': comp_sku_ids,
        }
        if note:
            entry['note'] = note
        out.append(entry)
    return {'defaultPresentation': out, 'unresolvedDefaultPresentation': unresolved}


def build_promo(promo_rows):
    out = []
    for r in promo_rows:
        norm = normalize_promo_platforms(r.get('关联平台'))
        plats = split_brands(norm) if norm else []
        out.append({'promo_id': (r.get('行ID') or '').strip(), 'country_code': (r.get('国家') or '').strip(),
                    'promo_name': (r.get('促销名') or '').strip(), 'start_date': (r.get('开始') or '').strip(),
                    'end_date': (r.get('结束') or '').strip(), 'platforms': plats or None,
                    'channel_raw': norm})
    return {'promo': out}


def build_sales(sales_rows, idx, live_model_ids=None):
    out = []
    unmatched = 0
    for r in sales_rows:
        key = ((r.get('产业') or '').strip(), (r.get('品牌') or '').strip(), (r.get('型号') or '').strip())
        mid = idx.model_ids.get(key)
        qty = fnum(r.get('销量'))
        if not mid or (live_model_ids is not None and mid not in live_model_ids) or qty is None or qty <= 0:
            unmatched += 1
            continue
        src = (r.get('来源') or '').strip()
        out.append({'country': (r.get('国家') or '').strip(), 'product': key[2], 'modelId': mid,
                    'category1': (r.get('配置1') or '').strip(), 'category2': (r.get('配置2') or '').strip(),
                    'category3': (r.get('配置3') or '').strip(), 'category4': (r.get('配置4') or '').strip(),
                    'category5': (r.get('配置5') or '').strip(), 'periodId': week_id(r.get('周')),
                    'qty': int(qty) if qty == int(qty) else qty,
                    'psiType': 'simulated' if src == '模拟' else (src or None)})
    return {'sales': out, 'salesUnmatched': unmatched}


def build_prev_gen(tree_rows, idx, products_part):
    romrams_of_model = defaultdict(set)
    for p in products_part['products']:
        romrams_of_model[p['model_id']].add(p['romram'])
    live_model_ids = set(romrams_of_model)
    groups = {}
    failed = 0
    for r in tree_rows:
        text = (r.get('上一代产品') or '').strip()
        if not text:
            continue
        ind, brand, model = (r.get('产业') or '').strip(), (r.get('品牌') or '').strip(), (r.get('型号') or '').strip()
        mid = idx.model_ids.get((ind, brand, model))
        if not mid or mid not in live_model_ids:
            failed += 1
            continue
        cur_rom = romram_of(cfg_of(r))
        if ind == '穿戴':
            cur_roms = sorted(
                rm for rm in romrams_of_model.get(mid, ())
                if cur_rom == EMPTY or rm == cur_rom or rm.startswith(f'{cur_rom} / ')
            ) or [cur_rom]
        else:
            cur_roms = [cur_rom]
        for item in re.split(r'[；;]', text):
            parts = [x.strip() for x in item.split('|')]
            name = parts[0] if parts else ''
            if not name:
                continue
            tkeys = [k for k in idx.model_of_name.get((brand, name), []) if k[0] == ind] or idx.model_of_name.get((brand, name), [])
            if not tkeys:
                all_keys = [k for (b, n), ks in idx.model_of_name.items() if n == name for k in ks]
                tkeys = all_keys if len(all_keys) == 1 else []
            if not tkeys:
                failed += 1
                continue
            tmid = idx.model_ids[tkeys[0]]
            if tmid not in live_model_ids:
                failed += 1
                continue
            troms = romrams_of_model.get(tmid, set())
            given = romram_of(tuple(parts[1:1 + len(CONFIG_COLS)]) + ('',) * (len(CONFIG_COLS) - len(parts[1:1 + len(CONFIG_COLS)])))
            for c_rom in cur_roms:
                if given != EMPTY:
                    if ind == '穿戴' and given not in troms:
                        targets = sorted(rm for rm in troms if rm == given or rm.startswith(f'{given} / ')) or [given]
                    else:
                        targets = [given]
                elif c_rom in troms:
                    targets = [c_rom]
                else:
                    targets = sorted(troms) or [EMPTY]
                g = groups.setdefault((mid, c_rom), {'m': mid, 'r': c_rom, 'p': []})
                for t in targets:
                    if [tmid, t] not in g['p']:
                        g['p'].append([tmid, t])
    return {'prevGen': list(groups.values()), 'prevGenFailed': failed}


# ---------------- 打包器（带增量缓存） ----------------

# 部件 → 输入表（只要这些表的内容没变，部件就复用缓存）。
# 「补采任务」不在这份清单里：它只服务管理台补采流程，不产出数据包的任何部件
# （PACK_TABLES 不含它 → 打包 / 增量缓存 / tablesVersion 都不看它）。
# 产品 / 事实部件不再依赖「时间匹配」：launch_date 按 ISO 周历派生（F-59），时间表只进时间维。
PART_INPUTS = {
    'index': ('产品树', '价格主表'),
    'facts': ('价格主表', '产品树', '档位阶梯'),
    'timefx': ('时间匹配', '价格主表'),
    'defaultPresentation': ('国家产业默认呈现', '价格主表', '产品树'),
    'regions': ('国家默认平台', '国家产业默认呈现', '价格主表', '产品树'),
    'benchmark': ('对标表', '价格主表', '产品树'),
    'promo': ('大促表',),
    'brandOrder': ('对比品牌配置', '产品树'),
    'sales': ('销量表', '产品树', '价格主表'),
    'prevGen': ('产品树', '价格主表'),
}
PACK_TABLES = ('价格主表', '销量表', '对标表', '大促表', '档位阶梯', '时间匹配', '产品树', '国家默认平台', '国家产业默认呈现', '对比品牌配置')


def columnar_sales(rows):
    """SalesSourceRow[] → {dict:{...}, rows:[[cc, model, c1, c2, c3, period, qty, type, ?c4, ?c5], ...]}。"""
    keys = ('cc', 'model', 'cat', 'period', 'type')
    dicts = {k: [] for k in keys}
    pos = {k: {} for k in keys}

    def _idx(kind, v):
        v = '' if v is None else v
        if v not in pos[kind]:
            pos[kind][v] = len(dicts[kind])
            dicts[kind].append(v)
        return pos[kind][v]

    out = []
    for r in rows:
        out.append([
            _idx('cc', r['country']),
            _idx('model', r['modelId']),
            _idx('cat', r['category1']),
            _idx('cat', r['category2']),
            _idx('cat', r['category3']),
            _idx('period', r['periodId']),
            r['qty'],
            _idx('type', r['psiType']),
        ])
        # 旧包的前八列位置不变，只有确实细分的销量才追加末两项。
        if r.get('category4') or r.get('category5'):
            out[-1].extend((_idx('cat', r.get('category4')), _idx('cat', r.get('category5'))))
    return {'dict': dicts, 'rows': out}


def encode_sales_pack_b64(rows):
    """列式销量 → gzip → base64（与静态包 sales_prevgen 同构，减少服务端 /api/pack 传输体积）。"""
    raw = json.dumps(columnar_sales(rows), ensure_ascii=False, separators=(',', ':'), allow_nan=False).encode('utf-8')
    return base64.b64encode(gzip.compress(raw, compresslevel=6, mtime=0)).decode('ascii')


class PackBuilder:
    def __init__(self):
        self._cache = {}  # part → (input_hash, result)
        self.last_rebuilt = []
        self.last_rejects = []

    def _part(self, name, hashes, fn, extra_key=''):
        h = digest([hashes[t] for t in PART_INPUTS[name]], extra_key)
        hit = self._cache.get(name)
        if hit and hit[0] == h:
            return hit[1]
        result = fn()
        self._cache[name] = (h, result)
        self.last_rebuilt.append(name)
        return result

    def build(self, tables_rows, dashboard_mode=False, *, price_line_nos=None, price_source_file=None):
        """tables_rows: {表名: rows}。返回 v2 数据包 dict。
        dashboard_mode=True 时面向洁净看板结构打包：读取 看板价格表/价格主表 但不向事实包写版本/采信/颜色/店铺列。
        2026-12-11 Bug 2：打包前对价格表执行关键列校验（周/平台成交价/国家编码/产业），非法行记入 self.last_rejects 且不进包。"""
        self.last_rebuilt = []
        has_dash_price = bool(tables_rows.get(DASHBOARD_PRICE_TABLE)) or (
            DASHBOARD_PRICE_TABLE in tables_rows and not tables_rows.get('价格主表')
        )
        raw_price_src = tables_rows.get(DASHBOARD_PRICE_TABLE, []) if has_dash_price else tables_rows.get('价格主表', [])
        eff_dash = bool(dashboard_mode or has_dash_price)
        src_fname = price_source_file or (f'{DASHBOARD_PRICE_TABLE}.csv' if has_dash_price else '价格主表.csv')
        src_tname = DASHBOARD_PRICE_TABLE if has_dash_price else '价格主表'
        price_src = []
        build_rejects = []
        for idx_r, row in enumerate(raw_price_src):
            ln = price_line_nos[idx_r] if (price_line_nos is not None and idx_r < len(price_line_nos)) else None
            rej = validate_price_row_for_pack(row, source_file=src_fname, line_no=ln, table_name=src_tname)
            if rej is not None:
                build_rejects.append(rej)
                continue
            price_src.append(row)
        self.last_rejects = build_rejects
        eff_tables = {**tables_rows, '价格主表': price_src}
        mode_tag = 'dashboard' if eff_dash else 'full'
        hashes = {t: digest(eff_tables.get(t, [])) for t in PACK_TABLES}
        model_set_hash = digest(sorted({
            ((r.get('产业') or '').strip(), (r.get('品牌') or '').strip(), (r.get('型号') or '').strip())
            for r in price_src
        }))
        T = lambda n: eff_tables.get(n, [])
        idx = self._part('index', {**hashes, '价格主表': model_set_hash}, lambda: Index(T('产品树'), T('价格主表')))
        ladder_errors = []
        ladders = parse_ladders(T('档位阶梯'), ladder_errors)
        facts = self._part('facts', hashes, lambda: build_products_and_facts(T('价格主表'), idx, ladders, dashboard_mode=eff_dash), mode_tag)
        timefx = self._part('timefx', hashes, lambda: build_time_fx(T('时间匹配'), T('价格主表')))
        pres = self._part('defaultPresentation', hashes, lambda: build_default_presentation(T('国家产业默认呈现'), idx, facts))
        regions = self._part('regions', hashes, lambda: build_regions(T('国家默认平台'), T('价格主表'), idx, facts, pres['defaultPresentation']))
        bench = self._part('benchmark', hashes, lambda: build_benchmark(T('对标表'), idx, facts))
        promo = self._part('promo', hashes, lambda: build_promo(T('大促表')))
        brand_order = self._part('brandOrder', hashes, lambda: build_brand_order(T('对比品牌配置'), T('产品树')))
        def _build_sales_part():
            res = build_sales(T('销量表'), idx, {p['model_id'] for p in facts['products']})
            return {**res, 'salesPackB64': encode_sales_pack_b64(res['sales'])}

        sales_hashes = {**hashes, '价格主表': model_set_hash}
        romram_sig_hash = digest(model_set_hash, [(p['model_id'], p['romram']) for p in facts['products']])
        prev_hashes = {**hashes, '价格主表': romram_sig_hash}
        sales = self._part('sales', sales_hashes, _build_sales_part)
        prev = self._part('prevGen', prev_hashes, lambda: build_prev_gen(T('产品树'), idx, facts))
        version = digest([hashes[t] for t in PACK_TABLES], mode_tag)[:12]
        count_tables = DASHBOARD_TABLES if eff_dash else TABLES
        bad_fx_from_rejects = [r['rowId'] for r in build_rejects if r.get('field') == '汇率(本币/美元)' and r.get('rowId')]
        all_bad_fx = list(dict.fromkeys([*facts['badFxRows'], *bad_fx_from_rejects]))
        return {
            'kind': 'pricelens-data-pack',
            'v': 2,
            # 带时区偏移的 ISO 时间：浏览器在别的时区也能算对「数据生成时间」（审计 F-36）
            'generatedAt': datetime.now().astimezone().isoformat(timespec='milliseconds'),
            'tablesVersion': version,
            'dims': {
                'region': regions['region'],
                'product': facts['products'],
                'channel': facts['channels'],
                'time': timefx['time'],
                'fx': timefx['fx'],
                'promo': promo['promo'],
                'benchmark': bench['benchmark'],
                'tier': build_dim_tier(ladders),
                'brandOrder': brand_order['brandOrder'],
                'defaultPresentation': pres['defaultPresentation'],
            },
            'factPackB64': facts['factPackB64'],
            'salesPackB64': sales['salesPackB64'],
            'monthly': [],
            'sales': sales['sales'],
            'salesProductAliases': {},
            'prevGen': prev['prevGen'],
            'meta': {
                'tablesVersion': version,
                'counts': {
                    t: len(tables_rows.get(t, []) if t != DASHBOARD_PRICE_TABLE else price_src)
                    for t in count_tables
                },
                'factRows': facts['factRows'],
                'salesCount': len(sales['sales']),
                'dashboardClean': eff_dash,
                'schemaMode': mode_tag,
                'unresolvedDefaults': regions['unresolvedDefaults'],
                'unresolvedDefaultPresentation': pres['unresolvedDefaultPresentation'],
                'unresolvedBenchmark': bench['unresolvedBenchmark'],
                'salesUnmatched': sales['salesUnmatched'],
                'prevGenFailed': prev['prevGenFailed'],
                # 2026-12-04 审计：三个「数据里有问题但不影响出包」的清单，恒在（没有就是空列表），供管理台展示
                'invalidUrls': facts['invalidUrls'],          # 链接不是 http(s)、已置空的价格行 ID（F-34）
                'badFxRows': all_bad_fx,                      # 有价但汇率缺失 / 非正、没进包的价格行 ID（F-40）
                'ladderErrors': ladder_errors,                # 档位阶梯里用不了 / 填错的行（F-38）
                'timeTableErrors': timefx['errors'],          # 时间匹配里与 ISO 周历对不上的行（F-66 / F-38）
                # 2026-12-11 Bug 2 & P2-5：打包拒收坏行计数与整组失效消失计数
                'rejectsCount': len(build_rejects),
                'droppedEmptyGroups': facts['droppedEmptyGroups'],
            },
        }


def load_all(data_dir):
    """{表名: rows}。表文件不存在（旧数据目录还没有这张表）= 空表，不报错。"""
    return {t: (load_table(data_dir, t)[1] if os.path.exists(os.path.join(data_dir, 'tables', f'{t}.csv')) else [])
            for t in TABLES}


if __name__ == '__main__':
    import sys
    import time
    data_dir = sys.argv[1] if len(sys.argv) > 1 else os.path.join(os.path.dirname(os.path.abspath(__file__)), 'data')
    out = sys.argv[2] if len(sys.argv) > 2 else os.path.join(data_dir, 'latest-pack.json')
    t0 = time.time()
    b = PackBuilder()
    pack = b.build(load_all(data_dir))
    with open(out, 'w', encoding='utf-8') as f:
        json.dump(pack, f, ensure_ascii=False, separators=(',', ':'))
    print(f'打包完成 {time.time() - t0:.1f}s → {out}', json.dumps(pack['meta'], ensure_ascii=False)[:800])
