# ============================================================
# 10 张表 → 前端 v2 数据包（数据重构 2026-12-01，替换旧派生引擎）。
# 形状 = src/data/index.ts 的 PricelensDataPack v2，前端字段名不变。
# 全部映射都是通用规则（ID 生成、配置拼接、中位数、档位归档、众数），
# 没有任何针对具体型号 / 品牌 / 国家的分支。
# 增量重打包：按「部件」缓存，部件的输入表内容没变就复用上一次的结果。
# ============================================================
import base64
import gzip
import hashlib
import json
import math
import re
import unicodedata
from collections import Counter, defaultdict
from datetime import date, datetime, timedelta

from tables import CONFIG_COLS, MINOR_COLS, TABLES, load_table, split_brands

INDUSTRY_CODE = {'手机': 'phone', '平板': 'tablet', '穿戴': 'wearable', '音频': 'audio', 'IoT': 'iot', 'PC': 'pc'}
# 参考价：划线价 ≥ 同 SKU 同国成交价中位 × 该倍数 = 虚高 / 占位，不进参考价（与前端「不可信划线价」同阈值）
INFLATED_RRP_FACTOR = 3
EMPTY = '—'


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
    try:
        v = float(str(s).strip())
    except (TypeError, ValueError):
        return None
    return v if math.isfinite(v) else None


def median(values):
    vals = sorted(v for v in values if v is not None)
    if not vals:
        return None
    n = len(vals)
    return vals[n // 2] if n % 2 else (vals[n // 2 - 1] + vals[n // 2]) / 2


def jr10(x):
    return math.floor(x * 10 + 0.5) / 10


def week_id(week):
    """'2026W48' → '202648'"""
    return str(week or '').replace('W', '')


def iso_week_info(week):
    """'2026W49' → {week_id, start, end, wed, month, quarter}；非法周返回 None。"""
    m = re.match(r'^(\d{4})W(\d{2})$', str(week or '').strip())
    if not m:
        return None
    try:
        mon = date.fromisocalendar(int(m.group(1)), int(m.group(2)), 1)
    except ValueError:
        return None
    sun = mon + timedelta(days=6)
    wed = mon + timedelta(days=2)
    return {
        'week_id': f'{m.group(1)}{m.group(2)}',
        'start': mon.isoformat(),
        'end': sun.isoformat(),
        'wed': wed.isoformat(),
        'month': f'{wed.year}{wed.month:02d}',
        'quarter': f'{wed.year}Q{(wed.month - 1) // 3 + 1}',
    }


def cfg_of(row, prefix=''):
    return tuple((row.get(prefix + c) or '').strip() for c in CONFIG_COLS)


def romram_of(cfg):
    parts = [x for x in cfg if x]
    return ' / '.join(parts) if parts else EMPTY


def minor_of(row, cols=MINOR_COLS):
    return tuple((row.get(c) or '').strip() for c in cols)


def color_of(minor):
    parts = [x for x in minor if x]
    return ' · '.join(parts) if parts else EMPTY


def digest(*objs):
    h = hashlib.sha256()
    for o in objs:
        h.update(json.dumps(o, ensure_ascii=False, sort_keys=True).encode('utf-8'))
    return h.hexdigest()


# ---------------- 档位 ----------------

def parse_ladders(rows):
    """档位阶梯表 → {产业码: {'codes': [...], 'bounds': [...]}}"""
    out = {}
    for r in rows:
        ind = INDUSTRY_CODE.get((r.get('产业') or '').strip())
        if not ind:
            continue
        codes = [x.strip() for x in (r.get('档位') or '').split('/') if x.strip()]
        bounds = [fnum(x) for x in (r.get('分界点(美元)') or '').split('/') if x.strip()]
        if codes and len(codes) == len(bounds) + 1 and all(b is not None for b in bounds):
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


def tier_label(code, is_first, is_last):
    nums = [int(float(x)) for x in re.findall(r'\d+(?:\.\d+)?', code)]
    if is_first and nums:
        return f'入门 · <${nums[0]}'
    if is_last and nums:
        return f'旗舰 · ${nums[0]}+'
    if len(nums) >= 2:
        return f'${nums[0]:,}–${nums[1]:,}'
    return code


def build_dim_tier(ladders):
    out = {'ladders': {}, 'labels': {}}
    for ind, lad in ladders.items():
        codes = lad['codes']
        out['ladders'][ind] = list(codes)
        out['labels'][ind] = {c: tier_label(c, i == 0, i == len(codes) - 1) for i, c in enumerate(codes)}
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
            mid = f"{'own' if self.is_own(key) else 'cmp'}-{slug(brand) or 'x'}-{model_slug(model) or 'x'}"
            if mid in taken:  # 同品牌同 slug 跨产业：加产业码区分（确定性）
                mid = f'{mid}-{INDUSTRY_CODE.get(ind, "x")}'
            taken[mid] = key
            self.model_ids[key] = mid
            self.model_of_name[(brand, model)].append(key)
            self.keys_of_model_name[model].append(key)

    def is_own(self, model_key):
        r = self.tree_by_model.get(model_key)
        return bool(r and (r.get('是否我司') or '').strip() == '是')

    def series_of(self, model_key, cfg):
        r = self.tree_by_key.get((*model_key, cfg)) or self.tree_by_model.get(model_key)
        return ((r or {}).get('系列') or '').strip() or model_key[2]

    def marketing_of(self, model_key):
        """传播名（只管显示；空 = 未维护，前端回落型号）。"""
        return self.marketing_by_model.get(model_key, '')

    def model_key_by_name(self, brand, model):
        keys = self.model_of_name.get((brand, model)) or []
        return keys[0] if len(keys) == 1 else (keys[0] if keys else None)


def build_products_and_facts(price_rows, idx, ladders, time_rows):
    """主表 → dim_product（SKU 级）+ dim_channel + 事实列式包。"""
    wed_of = {}
    for r in time_rows:
        start = (r.get('起始日(周一)') or '').strip()
        try:
            wed_of[week_id(r.get('周'))] = (date.fromisoformat(start) + timedelta(days=2)).isoformat()
        except ValueError:
            pass

    sku_meta = {}
    fact_rows = []
    channels = {}
    channel_rows = Counter()
    for r in price_rows:
        ind = (r.get('产业') or '').strip()
        brand = (r.get('品牌') or '').strip()
        model = (r.get('型号') or '').strip()
        mkey = (ind, brand, model)
        mid = idx.model_ids[mkey]
        cfg = cfg_of(r)
        minor = minor_of(r)
        romram = romram_of(cfg)
        sku_id = f"{mid}__{parts_slug(cfg) or 'std'}__{parts_slug(minor) or 'x'}"
        cc = (r.get('国家编码') or '').strip()
        platform = (r.get('平台') or '').strip()
        ch = f'{cc}:{safe_slug(platform) or "x"}'
        channels.setdefault(ch, (cc, platform))
        channel_rows[ch] += 1
        meta = sku_meta.get(sku_id)
        if meta is None:
            meta = sku_meta[sku_id] = {'mkey': mkey, 'mid': mid, 'cfg': cfg, 'minor': minor, 'weeks': set(), 'ccs': set()}
        elif meta['cfg'] != cfg or meta['minor'] != minor or meta['mkey'] != mkey:
            raise ValueError(f'SKU id 冲突：{sku_id}（{mkey} {cfg} {minor} 与 {meta["mkey"]} {meta["cfg"]} {meta["minor"]}）')
        wk = week_id(r.get('周'))
        meta['weeks'].add(wk)
        meta['ccs'].add(cc)
        price = fnum(r.get('平台成交价'))
        rrp = fnum(r.get('平台划线价'))
        fx = fnum(r.get('汇率(本币/美元)'))
        rid = (r.get('行ID') or '').strip()
        fact_rows.append({
            'w': wk, 's': sku_id, 'h': ch, 'p': price, 'rrp': rrp, 'fx': fx if fx and fx > 0 else 1.0,
            'dd': fnum(r.get('折扣率')),
            'da': (round(price / rrp - 1, 6) if price is not None and rrp else None),
            'b': 1 if (r.get('是否套装') or '').strip() == '是' else 0,
            # 采信（待办 61）：「采信」列非空 = 人工采信版本；前台同组有采信行时只在采信行里取最低
            'tr': 1 if (r.get('采信') or '').strip() else 0,
            'inst': (r.get('分期') or '').strip() or None,
            'promo': (r.get('促销权益') or '').strip() or None,
            'url': (r.get('链接') or '').strip(),
            'shot': (r.get('截图') or '').strip(),
            't': (r.get('采集日期') or '').strip(),
            'rid': int(rid[1:]) if re.match(r'^P\d+$', rid) else 0,
            'cc': cc, 'usd': (price / fx if price is not None and fx else None),
            'rrp_usd': (rrp / fx if rrp is not None and fx else None),
        })

    # ---- 参考价 / 档位（型号级；虚高划线价不进参考价） ----
    ind_of_mid = {m['mid']: INDUSTRY_CODE.get(m['mkey'][0], '') for m in sku_meta.values()}
    sku_cc_prices = defaultdict(list)
    for f in fact_rows:
        sku_cc_prices[(f['s'], f['cc'])].append(f['usd'])
    sku_cc_med = {k: median(v) for k, v in sku_cc_prices.items()}
    rrp_m, prc_m, rrp_cc, prc_cc = defaultdict(list), defaultdict(list), defaultdict(list), defaultdict(list)
    for f in fact_rows:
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
            ref_by_model[mid] = jr10(v)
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
            'series': idx.series_of(m['mkey'], m['cfg']),
            'model_name': model,
            'marketing_name': idx.marketing_of(m['mkey']),
            'romram': romram_of(m['cfg']),
            'color': color_of(m['minor']),
            'tier_code': tier_glob.get(m['mid'], EMPTY),
            'tier_by_country': dict(sorted(tier_cc.get(m['mid'], {}).items())),
            'ref_price_usd': ref_by_model.get(m['mid']),
            'launch_date': wed_of.get(weeks[0], ''),
            'eol_date': None,
            'first_week': weeks[0],
            'last_week': weeks[-1],
            'countries': sorted(m['ccs']),
            'cat1': m['cfg'][0],
            'cat2': m['cfg'][1],
            'cat3': m['cfg'][2],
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
    dicts = {k: [] for k in ('url', 'shot', 'inst', 'promo', 'seller')}
    dpos = {k: {} for k in dicts}

    def didx(kind, val):
        pos = dpos[kind]
        key = '\x00null' if val is None else val
        if key not in pos:
            pos[key] = len(dicts[kind])
            dicts[kind].append(val)
        return pos[key]

    cols = {k: [] for k in ('w', 's', 'h', 'rrp', 'p', 'fx', 'dd', 'da', 'b', 'tr', 'inst', 'promo', 'url', 'shot', 'seller', 't', 'rid')}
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
        cols['tr'].append(f['tr'])
        cols['inst'].append(didx('inst', f['inst']))
        cols['promo'].append(didx('promo', f['promo']))
        cols['url'].append(didx('url', f['url']))
        cols['shot'].append(didx('shot', f['shot']))
        cols['seller'].append(didx('seller', EMPTY))
        cols['t'].append(f['t'])
        cols['rid'].append(f['rid'])
    fact_pack = {'v': 2, 'weeks': weeks, 'skus': skus, 'channels': chs, 'dict': dicts, 'cols': cols}
    raw = json.dumps(fact_pack, ensure_ascii=False, separators=(',', ':')).encode('utf-8')
    fact_b64 = base64.b64encode(gzip.compress(raw, compresslevel=6, mtime=0)).decode('ascii')

    # 给其它部件用的索引：SKU 行数（按国家）、国家 × 平台行数、我司型号成交价
    sku_rows_cc = Counter((f['s'], f['cc']) for f in fact_rows)
    model_usd_cc = defaultdict(list)
    for f in fact_rows:
        model_usd_cc[(sku_meta[f['s']]['mid'], f['cc'])].append(f['usd'])
    return {
        'products': products, 'channels': dim_channel, 'factPackB64': fact_b64,
        'factRows': len(fact_rows),
        'sku_rows_cc': {f'{s}|{cc}': n for (s, cc), n in sku_rows_cc.items()},
        'channel_rows': dict(channel_rows),
        'model_med_usd_cc': {f'{mid}|{cc}': median(v) for (mid, cc), v in model_usd_cc.items()},
        'cfg_by_sku': {s: m['cfg'] for s, m in sku_meta.items()},
    }


def build_time_fx(time_rows, price_rows):
    dim_time = []
    month_of = {}
    for r in sorted(time_rows, key=lambda x: week_id(x.get('周'))):
        wk = week_id(r.get('周'))
        start = (r.get('起始日(周一)') or '').strip()
        try:
            wed = (date.fromisoformat(start) + timedelta(days=2)).isoformat()
        except ValueError:
            continue
        month = (r.get('月') or '').strip()
        month_of[wk] = month
        dim_time.append({'week_id': wk, 'week_wed_date': wed, 'month_id': month,
                         'quarter_id': (r.get('季') or '').strip(), 'week_start_date': start})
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
    return {'time': dim_time, 'fx': dim_fx}


def build_regions(country_rows, price_rows, idx, products_part):
    info = {}
    platform_rows = defaultdict(Counter)
    for r in price_rows:
        cc = (r.get('国家编码') or '').strip()
        platform_rows[cc][(r.get('平台') or '').strip()] += 1
        info.setdefault(cc, r)
    med = products_part['model_med_usd_cc']
    own_models = defaultdict(set)  # (cc, 产业码) → {model_id}
    for p in products_part['products']:
        if p['is_own']:
            for cc in p['countries']:
                own_models[(cc, p['industry'])].add(p['model_id'])
    regions = []
    unresolved = []
    for i, r in enumerate(country_rows):
        cc = (r.get('国家编码') or '').strip()
        src = info.get(cc) or {}
        plats = [pf for pf, _ in sorted(platform_rows.get(cc, {}).items(), key=lambda kv: (-kv[1], kv[0]))]
        default_platform = (r.get('默认平台') or '').strip() or (plats[0] if plats else None)
        defaults = {}
        for zh, ind in INDUSTRY_CODE.items():
            name = (r.get(f'默认主品·{zh}') or '').strip()
            mid = None
            if name:
                # 表里只写型号名：在该产业里找同名型号，优先我司、优先该国在采
                cands = [idx.model_ids[k] for k in idx.keys_of_model_name.get(name, []) if k[0] == zh]
                cands = [m for m in cands if m in own_models.get((cc, ind), set())] or cands
                mid = sorted(cands, key=lambda m: (not m.startswith('own-'), m))[0] if cands else None
                if mid is None:
                    unresolved.append(f'{cc} {zh} {name}')
            if mid is None:
                pool = own_models.get((cc, ind), set())
                if pool:
                    mid = max(sorted(pool), key=lambda m: med.get(f'{m}|{cc}') or 0)
            if mid:
                defaults[ind] = mid
        region_val = (src.get('区域') or r.get('区域') or '').strip() or '其他'
        regions.append({
            'region_code': region_val,
            'region_name': region_val,
            'country_code': cc,
            'country_name': (src.get('国家名') or r.get('国家名') or cc).strip(),
            'enabled': cc in info,
            'sort': i + 1,
            'currency': (src.get('币种') or r.get('币种') or '').strip() or None,
            'core_platforms': plats,
            'default_platform': default_platform,
            'default_own_models': defaults,
        })
    return {'region': regions, 'unresolvedDefaults': unresolved}


def build_brand_order(order_rows, tree_rows):
    """「对比品牌配置」→ dims.brandOrder：[{country_code, industry, brands}]。
    country_code / industry 为 null = 通配；取用时最具体的规则生效（前端 dataModel/brandOrder.ts）。
    只保留产品树里存在的品牌（改名 / 下架后不留悬空名字）；整条规则品牌全空则不进包。"""
    known = {(r.get('品牌') or '').strip() for r in tree_rows} - {''}
    out = []
    for r in sorted(order_rows, key=lambda x: ((x.get('国家编码') or '').strip(), (x.get('产业') or '').strip())):
        zh = (r.get('产业') or '').strip()
        brands = [b for b in split_brands(r.get('品牌顺序')) if b in known]
        if not brands:
            continue
        out.append({'country_code': (r.get('国家编码') or '').strip() or None,
                    'industry': INDUSTRY_CODE.get(zh) if zh else None,
                    'brands': brands})
    return {'brandOrder': out}


def build_benchmark(bench_rows, idx, products_part):
    rows_cc = products_part['sku_rows_cc']
    cfg_by_sku = products_part['cfg_by_sku']
    skus_of_model = defaultdict(list)
    for p in products_part['products']:
        skus_of_model[p['model_id']].append(p)
    out = []
    unresolved = []
    for r in sorted(bench_rows, key=lambda x: ((x.get('国家') or ''), (x.get('主品牌') or ''), (x.get('主型号') or ''),
                                                cfg_of(x, '主'), int(fnum(x.get('对标次序')) or 0), x.get('行ID') or '')):
        cc = (r.get('国家') or '').strip()
        own_key = idx.model_key_by_name((r.get('主品牌') or '').strip(), (r.get('主型号') or '').strip())
        cmp_key = idx.model_key_by_name((r.get('竞品品牌') or '').strip(), (r.get('竞品型号') or '').strip())
        if not own_key or not cmp_key:
            unresolved.append(r.get('行ID'))
            continue
        # 竞品配置写了的列必须相等，没写的列不限（= 该型号任意配置）；全等的优先
        want = cfg_of(r, '竞品')
        all_skus = skus_of_model[idx.model_ids[cmp_key]]
        cands = [p for p in all_skus if all(not w or w == c for w, c in zip(want, cfg_by_sku[p['sku_id']]))]
        cands = [p for p in cands if cfg_by_sku[p['sku_id']] == want] or cands
        if not cands:
            unresolved.append(r.get('行ID'))
            continue
        best = max(cands, key=lambda p: (rows_cc.get(f"{p['sku_id']}|{cc}", 0), [-ord(ch) for ch in p['sku_id']]))
        out.append({'country_code': cc or None, 'own_model_id': idx.model_ids[own_key],
                    'own_romram': romram_of(cfg_of(r, '主')), 'competitor_sku_id': best['sku_id'],
                    'sort': int(fnum(r.get('对标次序')) or 1), 'source': 'matrix'})
    return {'benchmark': out, 'unresolvedBenchmark': unresolved}


def build_promo(promo_rows):
    out = []
    for r in promo_rows:
        plats = [x.strip() for x in (r.get('关联平台') or '').split('、') if x.strip()]
        out.append({'promo_id': (r.get('行ID') or '').strip(), 'country_code': (r.get('国家') or '').strip(),
                    'promo_name': (r.get('促销名') or '').strip(), 'start_date': (r.get('开始') or '').strip(),
                    'end_date': (r.get('结束') or '').strip(), 'platforms': plats or None,
                    'channel_raw': (r.get('关联平台') or '').strip()})
    return {'promo': out}


def build_sales(sales_rows, idx):
    out = []
    unmatched = 0
    for r in sales_rows:
        key = ((r.get('产业') or '').strip(), (r.get('品牌') or '').strip(), (r.get('型号') or '').strip())
        mid = idx.model_ids.get(key)
        qty = fnum(r.get('销量'))
        if not mid or qty is None:
            unmatched += 1
            continue
        src = (r.get('来源') or '').strip()
        out.append({'country': (r.get('国家') or '').strip(), 'product': key[2], 'modelId': mid,
                    'category1': (r.get('配置1') or '').strip(), 'category2': (r.get('配置2') or '').strip(),
                    'category3': (r.get('配置3') or '').strip(), 'periodId': week_id(r.get('周')),
                    'qty': int(qty) if qty == int(qty) else qty,
                    'psiType': 'simulated' if src == '模拟' else (src or None)})
    return {'sales': out, 'salesUnmatched': unmatched}


def build_prev_gen(tree_rows, idx, products_part):
    romrams_of_model = defaultdict(set)
    for p in products_part['products']:
        romrams_of_model[p['model_id']].add(p['romram'])
    groups = {}
    failed = 0
    for r in tree_rows:
        text = (r.get('上一代产品') or '').strip()
        if not text:
            continue
        ind, brand, model = (r.get('产业') or '').strip(), (r.get('品牌') or '').strip(), (r.get('型号') or '').strip()
        mid = idx.model_ids.get((ind, brand, model))
        if not mid:
            failed += 1
            continue
        cur_rom = romram_of(cfg_of(r))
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
            troms = romrams_of_model.get(tmid, set())
            given = romram_of(tuple(parts[1:5]) + ('',) * (4 - len(parts[1:5])))
            if given != EMPTY:
                targets = [given]
            elif cur_rom in troms:
                targets = [cur_rom]
            else:
                targets = sorted(troms) or [EMPTY]
            g = groups.setdefault((mid, cur_rom), {'m': mid, 'r': cur_rom, 'p': []})
            for t in targets:
                if [tmid, t] not in g['p']:
                    g['p'].append([tmid, t])
    return {'prevGen': list(groups.values()), 'prevGenFailed': failed}


# ---------------- 打包器（带增量缓存） ----------------

# 部件 → 输入表（只要这些表的内容没变，部件就复用缓存）。
# 「补采任务」不在这份清单里：它只服务管理台补采流程，不产出数据包的任何部件
# （PACK_TABLES 不含它 → 打包 / 增量缓存 / tablesVersion 都不看它）。
PART_INPUTS = {
    'index': ('产品树', '价格主表'),
    'facts': ('价格主表', '产品树', '档位阶梯', '时间匹配'),
    'timefx': ('时间匹配', '价格主表'),
    'regions': ('国家默认平台', '价格主表', '产品树'),
    'benchmark': ('对标表', '价格主表', '产品树'),
    'promo': ('大促表',),
    'brandOrder': ('对比品牌配置', '产品树'),
    'sales': ('销量表', '产品树', '价格主表'),
    'prevGen': ('产品树', '价格主表'),
}
PACK_TABLES = ('价格主表', '销量表', '对标表', '大促表', '档位阶梯', '时间匹配', '产品树', '国家默认平台', '对比品牌配置')


class PackBuilder:
    def __init__(self):
        self._cache = {}  # part → (input_hash, result)
        self.last_rebuilt = []

    def _part(self, name, hashes, fn):
        h = digest([hashes[t] for t in PART_INPUTS[name]])
        hit = self._cache.get(name)
        if hit and hit[0] == h:
            return hit[1]
        result = fn()
        self._cache[name] = (h, result)
        self.last_rebuilt.append(name)
        return result

    def build(self, tables_rows):
        """tables_rows: {表名: rows}。返回 v2 数据包 dict。"""
        self.last_rebuilt = []
        hashes = {t: digest(tables_rows.get(t, [])) for t in PACK_TABLES}
        T = lambda n: tables_rows.get(n, [])
        idx = self._part('index', hashes, lambda: Index(T('产品树'), T('价格主表')))
        ladders = parse_ladders(T('档位阶梯'))
        facts = self._part('facts', hashes, lambda: build_products_and_facts(T('价格主表'), idx, ladders, T('时间匹配')))
        timefx = self._part('timefx', hashes, lambda: build_time_fx(T('时间匹配'), T('价格主表')))
        regions = self._part('regions', hashes, lambda: build_regions(T('国家默认平台'), T('价格主表'), idx, facts))
        bench = self._part('benchmark', hashes, lambda: build_benchmark(T('对标表'), idx, facts))
        promo = self._part('promo', hashes, lambda: build_promo(T('大促表')))
        brand_order = self._part('brandOrder', hashes, lambda: build_brand_order(T('对比品牌配置'), T('产品树')))
        sales = self._part('sales', hashes, lambda: build_sales(T('销量表'), idx))
        prev = self._part('prevGen', hashes, lambda: build_prev_gen(T('产品树'), idx, facts))
        version = digest([hashes[t] for t in PACK_TABLES])[:12]
        return {
            'kind': 'pricelens-data-pack',
            'v': 2,
            'generatedAt': datetime.now().strftime('%Y-%m-%dT%H:%M:%S.%f')[:-3],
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
            },
            'factPackB64': facts['factPackB64'],
            'monthly': [],
            'sales': sales['sales'],
            'salesProductAliases': {},
            'prevGen': prev['prevGen'],
            'meta': {
                'tablesVersion': version,
                'counts': {t: len(T(t)) for t in TABLES},
                'factRows': facts['factRows'],
                'unresolvedDefaults': regions['unresolvedDefaults'],
                'unresolvedBenchmark': bench['unresolvedBenchmark'],
                'salesUnmatched': sales['salesUnmatched'],
                'prevGenFailed': prev['prevGenFailed'],
            },
        }


def load_all(data_dir):
    """{表名: rows}。表文件不存在（旧数据目录还没有这张表）= 空表，不报错。"""
    import os
    return {t: (load_table(data_dir, t)[1] if os.path.exists(os.path.join(data_dir, 'tables', f'{t}.csv')) else [])
            for t in TABLES}


if __name__ == '__main__':
    import os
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
