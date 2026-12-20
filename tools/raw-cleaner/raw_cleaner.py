# ============================================================
# 通用原始「全量表」智能清洗与实体对齐引擎（2026-12-06）。
# 原则：100% 通用规则——严禁在代码里硬编码任何具体型号、品牌、国家或平台名录，
# 所有国家 / 产品 / 传播名 / 平台识别全部动态读取当前系统表（产品树 / 国家默认平台 / 价格主表）。
# ============================================================
import csv
from decimal import Decimal, InvalidOperation
import difflib
import hashlib
import io
import math
import re
import threading
import time
import unicodedata
import zipfile
from collections import Counter, OrderedDict, defaultdict
from datetime import date, timedelta

import iso_countries
import tables
import validate as V
import xlsx_io
from tables import INDUSTRIES, TABLES, clean_offer_text

# 标准模板核心列（34 列，与 store.TABLES['价格主表']['columns'] 同序）
PRICE_STD_COLUMNS = list(TABLES['价格主表']['columns'])
PRICE_TEMPLATE_COLUMNS = PRICE_STD_COLUMNS + [c for c in ('新增型号', '系列', '新增平台', '新增国家') if c not in PRICE_STD_COLUMNS]

# 原始全量表常见表头主标题签名（只描述字段语义，不含任何业务实体名）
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

# 通用英文/双语别名 → 标准中文清洗列（小写去多余空白、连字符与下划线归一后查表）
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
    'config1': '配置1',
    'config2': '配置2',
    'config3': '配置3',
    'config4': '配置4',
    'config5': '配置5',
    'sku': 'SKU',
    'network': '配置2',
    'network type': '配置2',
    'material': '配置3',
    'color': '颜色',
    'colour': '颜色',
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
    'platform selling price usd': '平台成交价-美元',
    'selling price usd': '平台成交价-美元',
    'deal price usd': '平台成交价-美元',
    'platform rrp local': '平台建议零售价-本币',
    'rrp local': '平台建议零售价-本币',
    'platform rrp usd': '平台建议零售价-美元',
    'rrp usd': '平台建议零售价-美元',
    'platform real discount rate': '平台实际折扣率',
    'real discount rate': '平台实际折扣率',
    'actual discount': '平台实际折扣率',
    'platform display discount rate': '平台显示折扣率',
    'display discount rate': '平台显示折扣率',
    'discount rate': '平台实际折扣率',
    'is bundle': '是否组合销售',
    'bundle': '是否组合销售',
    'installment': '分期付款',
    'promotion details': '促销政策',
    'promo policy': '促销政策',
    'promotion': '促销政策',
    'url': '网址链接',
    'link': '网址链接',
    'screenshot': '截图命名',
}

_VALID_WEEK_BASES = ('crawl', 'explicit')
_VALID_DUP_POLICIES = ('last', 'first', 'review')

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
_WEEK_ZH_RE = re.compile(r'^\s*([0-9]{4})\s*年?\s*第?\s*([0-9]{1,2})\s*周\s*$')
_WEEK_SHORT_RE = re.compile(r'^\s*W\s*([0-9]{1,2})\s*$', re.I)
_WEEK_6DIG_RE = re.compile(r'^\s*([0-9]{4})([0-9]{2})\s*$')
_TIME_SUFFIX_RE = re.compile(r'(?:[\sT]+[0-9]{1,2}:[0-9]{2}(?::[0-9]{2})?(?:\.[0-9]+)?(?:\s*(?:Z|[+-][0-9]{2}:?[0-9]{2}))?)\s*$', re.I)
_EXCEL_SERIAL_RE = re.compile(r'^[0-9]{5}(?:\.[0-9]+)?$')
_ASCII_INT_RE = re.compile(r'^[0-9]+$')
_THOUSAND_NUM_RE = re.compile(r'^[+-]?[0-9]{1,3}(?:,[0-9]{3})+(?:\.[0-9]+)?$')
_EXCEL_ERR_SET = frozenset({
    '#N/A', '#DIV/0!', '#VALUE!', '#REF!', '#NAME?', '#NUM!', '#NULL!', '#GETTING_DATA', '#SPILL!', '#CALC!',
})
_VALID_RAM_SIZES = frozenset({1, 2, 3, 4, 6, 8, 10, 12, 16, 18, 20, 24, 32, 36, 48, 64, 96, 128})
_MEM_COMBO_PLUS_RE = re.compile(
    r'(?<![A-Za-z0-9])(?![45]\s*G\s*\+)([0-9]{1,3})\s*(?:GB?|GO)?\s*(?:\+|\s+RAM\s*[/+]?\s*)\s*([0-9]{1,4})\s*(GB|TB|GO|TO|G|T)(?:\s*ROM)?(?![A-Za-z0-9])',
    re.I,
)
_MEM_COMBO_SLASH_RE = re.compile(
    r'(?<![A-Za-z0-9./])([0-9]{1,3})\s*(?:GB?|GO)?\s*/\s*([0-9]{1,4})\s*(GB|TB|GO|TO|G|T)(?![A-Za-z0-9])',
    re.I,
)
_MEM_SINGLE_RE = re.compile(r'(?<![A-Za-z0-9.])([0-9]{1,4})\s*(GB|TB|GO|TO|G|T)(?![A-Za-z0-9])', re.I)
_WATCH_SPEC_RE = re.compile(r'(?<![0-9])([0-9]{2}(?:\.[0-9]+)?\s*mm)(?![A-Za-z0-9])', re.I)
_TABLET_INCH_RE = V._TABLET_INCH_RE
_SUSPICIOUS_COLOR_RE = re.compile(r'[/+]|\d+\s*(?:GB|TB|mm|英寸|吋|"|\')', re.I)
_PCT_STRIP_RE = re.compile(r'%+$')
_MODEL_TOKEN_RE = re.compile(r'[a-z0-9+]+(?:\.[0-9]+)?|[\u4e00-\u9fff]+')
_GEN_NUM_RE = re.compile(r'(?<![0-9.])([0-9]+)(?![0-9.]|mm\b|gb\b|tb\b|hz\b|mah\b|w\b)', re.I)
_NUMERIC_PRICE_COLS = frozenset({
    '汇率(本币/美元)', '平台成交价', '平台划线价', '折扣率', '平台成交价(美元)', '平台划线价(美元)',
})
_VALID_UPDATE_MODES = ('incremental', 'append_only', 'replace')

# 通用品牌中英文别名归一化（只规范品牌词本身，不含任何具体型号/国家/平台名录）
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
for _alias_k, _alias_v in _BRAND_ALIASES.items():
    _BRAND_ALIAS_GROUPS[_alias_v].append(_alias_k)
    if _alias_v.lower() not in _BRAND_ALIAS_GROUPS[_alias_v]:
        _BRAND_ALIAS_GROUPS[_alias_v].append(_alias_v.lower())


def normalize_brand_alias(raw_brand, known_brands=None):
    """品牌别名归一化（如中文/大小写写法 -> 标准品牌码）；未知品牌保持原值去空白。"""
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
    """剥离型号开头的重复品牌前缀（支持品牌及其已知别名），若剥离后为空则保留原值。"""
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
        cands = [bs, canon, *_BRAND_ALIAS_GROUPS.get(canon, ())]
        for p in cands:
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
    """组合字符序列相似度（SequenceMatcher / Bigram Dice）与有序词集合 Jaccard，覆盖词序调换与空白差异。"""
    a_nk = V.nk(a_text)
    b_nk = V.nk(b_text)
    if not a_nk or not b_nk:
        return 0.0
    if a_nk == b_nk:
        return 1.0
    seq_sim = difflib.SequenceMatcher(None, a_nk, b_nk).ratio()
    dice_sim = _bigram_dice(a_nk, b_nk)
    char_sim = max(seq_sim, dice_sim)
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
    """相邻代际守卫：检测是否仅末尾代际整数相差一个代际步长（如 17 vs 18、6 vs 7、70 vs 80）。"""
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

_CURRENCY_ALIASES = {
    'rmb': 'CNY',
    'cny': 'CNY',
    '人民币': 'CNY',
    '元': 'CNY',
    '¥': 'CNY',
    '￥': 'CNY',
    'usd': 'USD',
    '美元': 'USD',
    '美金': 'USD',
    '$': 'USD',
    'eur': 'EUR',
    '欧元': 'EUR',
    '€': 'EUR',
    'gbp': 'GBP',
    '英镑': 'GBP',
    '£': 'GBP',
    'jpy': 'JPY',
    '日元': 'JPY',
    'hkd': 'HKD',
    '港币': 'HKD',
    'rub': 'RUB',
    '卢布': 'RUB',
    'aed': 'AED',
    'sar': 'SAR',
}


def _normalize_currency(raw_ccy):
    s = str(raw_ccy or '').strip()
    if not s:
        return ''
    hit = _CURRENCY_ALIASES.get(s.lower()) or _CURRENCY_ALIASES.get(s)
    return hit if hit else s.upper()


_MATERIAL_RULES = (
    (re.compile(r'(?:钛金属|钛合金|钛表壳|titanium)(?:表壳|材质)?', re.I), '钛金属'),
    (re.compile(r'(?:不锈钢|精钢|stainless(?:\s+steel)?)(?:表壳|材质)?', re.I), '不锈钢'),
    (re.compile(r'(?:铝合金|铝金属|铝壳|alumin(?:um|ium))(?:表壳|材质)?', re.I), '铝合金'),
    (re.compile(r'(?:陶瓷|ceramic)(?:表壳|材质)?', re.I), '陶瓷'),
    (re.compile(r'(?:真皮|皮革|素皮|leather)(?:表带|材质)?', re.I), '真皮'),
    (re.compile(r'(?:氟橡胶|硅胶|fluoroelastomer|silicone|rubber)(?:表带|材质)?', re.I), '氟橡胶'),
    (re.compile(r'(?:聚合物|polymer)(?:表壳|材质)?', re.I), '聚合物'),
)

_MATERIAL_SYNONYMS = {
    '钛金属': frozenset({'钛金属', '钛合金', '钛表壳', 'titanium'}),
    '不锈钢': frozenset({'不锈钢', '精钢', 'stainless', 'stainlesssteel'}),
    '铝合金': frozenset({'铝合金', '铝金属', '铝壳', 'aluminum', 'aluminium'}),
    '陶瓷': frozenset({'陶瓷', 'ceramic'}),
    '真皮': frozenset({'真皮', '皮革', '素皮', 'leather'}),
    '氟橡胶': frozenset({'氟橡胶', '硅胶', 'fluoroelastomer', 'silicone', 'rubber'}),
    '聚合物': frozenset({'聚合物', 'polymer'}),
}

_TABLET_NET_RULES = (
    (re.compile(r'(?<![A-Za-z0-9])(?:(?:wi-?fi|wlan)\s*[+/&]\s*)?(?:5g|4g|lte|cellular|蜂窝网络|蜂窝|插卡|全网通)(?:版|网络)?(?![A-Za-z0-9])', re.I), '蜂窝'),
    (re.compile(r'(?<![A-Za-z0-9])(?:wi-?fi|wlan|无线)(?:版|网络)?(?![A-Za-z0-9])', re.I), 'WiFi'),
)

_TABLET_SCREEN_RULES = (
    (re.compile(r'柔光屏|柔光版|papermatte(?:\s+edition)?', re.I), '柔光屏'),
    (re.compile(r'纳米玻璃|nano[\s-]*texture(?:\s+glass)?', re.I), '纳米玻璃'),
)

_WEARABLE_NET_RULES = (
    (re.compile(r'(?<![A-Za-z0-9])(?:(?:gps|bt|bluetooth|蓝牙)\s*[+/&]\s*)?(?:lte|esim|4g|5g|cellular|蜂窝网络|蜂窝|全网通)(?:独立通信|独立通话|版|网络)?(?![A-Za-z0-9])', re.I), 'LTE'),
    (re.compile(r'(?<![A-Za-z0-9])(?:bluetooth|bt|gps|蓝牙)(?:版|款)?(?![A-Za-z0-9])', re.I), '蓝牙'),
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


class RawHeaderMismatchError(ValueError):
    """原始全量表表头命中率不足，无法完成列映射时抛出（回 400 明确提示缺失列）。"""

    def __init__(self, missing_columns=(), matched_count=0, total_signatures=0, message=None):
        self.missing_columns = list(missing_columns)
        self.matched_count = int(matched_count)
        self.total_signatures = int(total_signatures)
        miss_txt = '、'.join(self.missing_columns[:8]) if self.missing_columns else '核心字段'
        msg = message or (
            f'表头与原始全量表规范不匹配（命中 {self.matched_count}/{self.total_signatures or len(RAW_FULL_SIGNATURES)}），'
            f'缺少列：{miss_txt}'
        )
        super().__init__(msg)


def _lookup_en_header(text):
    if not text:
        return ''
    low = re.sub(r'[\s_]+', ' ', str(text).strip().lower()).strip()
    if low in _EN_HEADER_ALIASES:
        return _EN_HEADER_ALIASES[low]
    no_slash = re.sub(r'[\s_/]+', ' ', low).strip()
    return _EN_HEADER_ALIASES.get(no_slash, '')


_KNOWN_ZH_RAW_COLS = frozenset(
    RAW_FULL_SIGNATURES
    | set(_EN_HEADER_ALIASES.values())
    | set(PRICE_TEMPLATE_COLUMNS)
    | {
        '国家', '地区', '国家名', '产业', '规格', '配置', '成交价', '折后价',
        '划线价', '建议零售价', '折扣', '是否套装', '分期', '促销', '链接',
        '商品链接', '截图', '原始店铺', '店铺', '店铺名', '周次', '周期',
    }
)


def _clean_cell_val(val):
    s = re.sub(r'[\r\n\t]+', ' ', str(val or '')).strip()
    if not s or s.upper() in _EXCEL_ERR_SET:
        return ''
    return s


def _parse_raw_float(val):
    s = _clean_cell_val(val)
    if not s:
        return None
    if _THOUSAND_NUM_RE.match(s):
        s = s.replace(',', '')
    return V.parse_float(s)


def _fmt_price_num(val):
    if val is None or not math.isfinite(val):
        return ''
    if abs(val - round(val)) < 1e-9 and abs(val) < 1e15:
        return str(int(round(val)))
    try:
        d = Decimal(str(round(val, 6)))
        s = format(d.normalize(), 'f')
        return s.rstrip('0').rstrip('.') if '.' in s else s
    except (InvalidOperation, ValueError):
        return f'{val:.4f}'.rstrip('0').rstrip('.')


def _fmt_fx_num(val):
    if val is None or not math.isfinite(val) or val <= 0:
        return ''
    if abs(val - round(val)) < 1e-9 and abs(val) < 1e15:
        return str(int(round(val)))
    try:
        prec = 10 if abs(val) < 1.0 else 6
        d = Decimal(str(round(val, prec)))
        s = format(d.normalize(), 'f')
        return s.rstrip('0').rstrip('.') if '.' in s else s
    except (InvalidOperation, ValueError):
        return f'{val:.8f}'.rstrip('0').rstrip('.')


def normalize_raw_header(header):
    """剥离中英文换行表头的第二行并统一空白，支持纯英文或英文在前的双语表头映射为标准中文语义列。"""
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


def _decode_csv_text(data):
    encs = ('utf-16', 'utf-8-sig', 'gb18030') if data[:2] in (b'\xff\xfe', b'\xfe\xff') else ('utf-8-sig', 'gb18030')
    for enc in encs:
        try:
            return data.decode(enc)
        except UnicodeDecodeError:
            continue
    return None


def _read_csv_raw(data):
    if isinstance(data, (bytes, bytearray, memoryview)) and bytes(data[:4]) == getattr(xlsx_io, 'OLE2_XLS_MAGIC', b'\xd0\xcf\x11\xe0'):
        raise ValueError('不支持旧版 .xls 二进制格式：请先用 Excel / WPS 另存为 .xlsx 或 .csv 后重新上传')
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


_PARSED_SHEET_CACHE = OrderedDict()
_PARSED_SHEET_CACHE_LOCK = threading.Lock()
_PARSED_SHEET_CACHE_MAX = 2
_PARSED_SHEET_CACHE_TTL_SEC = 1800.0


def clear_parsed_sheet_cache():
    """清空原始全量表解析缓存（供测试或主动释放内存）。"""
    with _PARSED_SHEET_CACHE_LOCK:
        _PARSED_SHEET_CACHE.clear()


def _load_raw_sheet_ex(data):
    """读取上传文件：优先匹配「全量数据」页签或首个签名命中的页签，并返回 sheetFallback。
    2026-12-10：按文件字节指纹缓存解析结果（最多 2 份、30 分钟过期），同一 40MB 全量表批量确认
    处理后统一重跑清洗时直接复用已解析行，跳过重复的 xlsx 解压与 XML 解析。"""
    cache_key = None
    now = time.monotonic()
    if isinstance(data, (bytes, bytearray)) and len(data) > 0:
        cache_key = (len(data), hashlib.sha256(data).digest())
        with _PARSED_SHEET_CACHE_LOCK:
            hit = _PARSED_SHEET_CACHE.get(cache_key)
            if hit is not None:
                ts, cached = hit
                if now - ts <= _PARSED_SHEET_CACHE_TTL_SEC:
                    _PARSED_SHEET_CACHE.move_to_end(cache_key)
                    return cached
                _PARSED_SHEET_CACHE.pop(cache_key, None)

    result = None
    if xlsx_io.is_xlsx(data):
        sheets = xlsx_io.list_xlsx_sheets(data)
        names = [name for name, _ in sheets]
        ordered = (['全量数据'] if '全量数据' in names else []) + [n for n in names if n != '全量数据']
        fallback = (None, [], [], {}, bool(names))
        for idx, sh in enumerate(ordered):
            cols, numbered, hrefs = xlsx_io.read_xlsx_rows(data, sheet_name=sh)
            if idx == 0:
                fallback = (sh, cols, numbered, hrefs, True)
            norm_cols = [normalize_raw_header(c) for c in cols]
            hits = [c for c in norm_cols if c in RAW_FULL_SIGNATURES]
            if len(hits) >= 3 and not ('国家编码' in norm_cols and '平台成交价' in norm_cols):
                result = (sh, cols, numbered, hrefs, False)
                break
        if result is None:
            result = fallback
    else:
        cols, numbered, hrefs = _read_csv_raw(data)
        result = (None, cols, numbered, hrefs, False)

    if cache_key is not None:
        with _PARSED_SHEET_CACHE_LOCK:
            _PARSED_SHEET_CACHE[cache_key] = (time.monotonic(), result)
            _PARSED_SHEET_CACHE.move_to_end(cache_key)
            while len(_PARSED_SHEET_CACHE) > _PARSED_SHEET_CACHE_MAX:
                _PARSED_SHEET_CACHE.popitem(last=False)
    return result


def _load_raw_sheet(data):
    """读取上传文件用于检测或清洗：返回 (sheet_name, cols, numbered, hrefs)。"""
    sh, cols, numbered, hrefs, _ = _load_raw_sheet_ex(data)
    return sh, cols, numbered, hrefs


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
        for pat in (_WEEK_FLEX_RE, _WEEK_ZH_RE, _WEEK_6DIG_RE):
            m = pat.match(w)
            if m and ('w' in w.lower() or '周' in w or pat is _WEEK_6DIG_RE):
                wk_num = int(m.group(2))
                if 1 <= wk_num <= 53:
                    norm = f'{int(m.group(1)):04d}W{wk_num:02d}'
                    if V.iso_week_bounds(norm) is not None:
                        return norm
        ms = _WEEK_SHORT_RE.match(w)
        if ms and crawl_date and len(crawl_date) >= 4 and crawl_date[:4].isdigit():
            norm = f'{crawl_date[:4]}W{int(ms.group(1)):02d}'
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


def _live_spec_vocab(store_tables):
    """从现有 价格主表 + 产品树 动态归纳各产业的材质/网络制式口径及 PC 处理器名录（零硬编码实体）。"""
    industries_seen = set()
    ind_uses_mat = set()
    ind_uses_net = set()
    phone_net_models = set()
    mat_counts = defaultdict(Counter)
    net_counts = defaultdict(Counter)
    pc_cpus_bm = defaultdict(set)
    pc_cpus_all = set()

    for table_name in ('价格主表', '产品树'):
        for r in (store_tables.get(table_name) or ()):
            ind = (r.get('产业') or '').strip()
            if not ind:
                continue
            industries_seen.add(ind)
            br = (r.get('品牌') or '').strip()
            mo = (r.get('型号') or '').strip()
            mat = ((r.get('配置3') if ind == '穿戴' else '') or r.get('材质') or '').strip()
            net = ((r.get('配置2') if ind in ('手机', '平板', '穿戴') else '') or r.get('网络制式') or '').strip()
            if mat:
                ind_uses_mat.add(ind)
                mat_counts[ind][mat] += 1
            if net:
                ind_uses_net.add(ind)
                net_counts[ind][net] += 1
                if ind == '手机' and net in ('4G', '5G') and br and mo:
                    phone_net_models.add((br.upper(), V.nk(mo)))
            if ind == 'PC':
                cpu_val = (r.get('配置2') or '').strip()
                c1_legacy = (r.get('配置1') or '').strip()
                if not cpu_val and c1_legacy and not V.MEMSTORE_RE.match(V.normalize_memstore(c1_legacy)):
                    cpu_val = c1_legacy
                if cpu_val and not V.MEMSTORE_RE.match(V.normalize_memstore(cpu_val)):
                    pc_cpus_all.add(cpu_val)
                    if br and mo:
                        pc_cpus_bm[(br, mo)].add(cpu_val)

    mat_canon_by_ind = {}
    raw_mats_by_ind = {}
    for ind, cnt in mat_counts.items():
        canon_map = {}
        raw_list = []
        for val, _ in cnt.most_common():
            vnk = V.nk(val)
            raw_list.append(val)
            for zh_key, syns in _MATERIAL_SYNONYMS.items():
                if val in syns or vnk in syns:
                    canon_map.setdefault(zh_key, val)
        mat_canon_by_ind[ind] = canon_map
        raw_mats_by_ind[ind] = sorted(set(raw_list), key=len, reverse=True)

    return {
        'industries_seen': industries_seen,
        'ind_uses_mat': ind_uses_mat,
        'ind_uses_net': ind_uses_net,
        'phone_net_models': phone_net_models,
        'mat_canon_by_ind': mat_canon_by_ind,
        'raw_mats_by_ind': raw_mats_by_ind,
        'net_counts': net_counts,
        'pc_cpus_bm': {k: sorted(v, key=len, reverse=True) for k, v in pc_cpus_bm.items()},
        'pc_cpus_all': sorted(pc_cpus_all, key=len, reverse=True),
    }


_extract_tablet_size = V.extract_tablet_size
_merge_tablet_size_into_model = V.merge_tablet_size_into_model


def _norm_storage_unit(u):
    u_up = str(u or '').strip().upper()
    return 'TB' if u_up.startswith('T') else 'GB'


def _extract_mem_spec(work):
    """提取内存+存储或纯存储规格并归一为 <RAM>+<ROM><GB|TB> 或 <ROM><GB|TB>；严防 5G/4G 误判或 16GB+1TB 截断。"""
    reversed_pair = re.search(r'\bROM\s*(\d{1,4})\s*([GT]B?)\s*\+\s*RAM\s*(\d{1,2})\s*GB?\b', work, re.I)
    if reversed_pair:
        remainder = (work[:reversed_pair.start()] + ' ' + work[reversed_pair.end():]).strip()
        return f'{reversed_pair[3]}+{reversed_pair[1]}{_norm_storage_unit(reversed_pair[2])}', remainder
    m = _MEM_COMBO_PLUS_RE.search(work)
    if m:
        ram_n, rom_n, unit = int(m.group(1)), int(m.group(2)), _norm_storage_unit(m.group(3))
        if ram_n in _VALID_RAM_SIZES and (unit == 'TB' or rom_n >= 8):
            rest = (work[:m.start()] + ' ' + work[m.end():]).strip()
            return f'{ram_n}+{rom_n}{unit}', rest
    for ms in _MEM_COMBO_SLASH_RE.finditer(work):
        if re.match(r'[45]\s*G\s*/', ms.group(0), re.I):
            # 4G/128GB 表示网络和存储，只有显式 4GB/128GB 才是内存与存储对。
            continue
        ram_n, rom_n, unit = int(ms.group(1)), int(ms.group(2)), _norm_storage_unit(ms.group(3))
        if ram_n in _VALID_RAM_SIZES and (unit == 'TB' or rom_n >= 16):
            rest = (work[:ms.start()] + ' ' + work[ms.end():]).strip()
            return f'{ram_n}+{rom_n}{unit}', rest
    for ms in _MEM_SINGLE_RE.finditer(work):
        rom_n = int(ms.group(1))
        raw_u = ms.group(2).upper()
        if raw_u in ('G', 'GB', 'GO') and rom_n < 16:
            continue
        if raw_u == 'T' and rom_n not in (1, 2, 4, 8):
            continue
        unit = _norm_storage_unit(raw_u)
        rest = (work[:ms.start()] + ' ' + work[ms.end():]).strip()
        return f'{rom_n}{unit}', rest
    return '', work


def parse_spec_generic(spec, industry='', live_vocab=None, brand='', model=''):
    """纯正则从合并「型号规格（color_size）」文本拆解出标准配置1~5与颜色（同时保留网络制式/材质辅助键供兼容调用，零具体型号/品牌逻辑）。"""
    text = re.sub(r'\s+', ' ', str(spec or '').strip())
    out = {'配置1': '', '配置2': '', '配置3': '', '配置4': '', '配置5': '', '网络制式': '', '材质': '', '颜色': ''}
    if not text:
        return out

    work = text

    if industry == '平板':
        _, work = _extract_tablet_size(work)

    def take(pattern):
        nonlocal work
        m = pattern.search(work)
        if not m:
            return ''
        val = m.group(1) if m.lastindex else m.group(0)
        work = (work[:m.start()] + ' ' + work[m.end():]).strip()
        return val.strip()

    mem, work = _extract_mem_spec(work)

    watch_sz = take(_WATCH_SPEC_RE)
    if watch_sz:
        watch_sz = re.sub(r'\s+', '', watch_sz).lower()

    screen = ''
    for pat, canon in _TABLET_SCREEN_RULES:
        if pat.search(work):
            screen = canon
            work = pat.sub(' ', work, count=1).strip()
            break

    phone_uses_net = (
        industry == '手机'
        and live_vocab is not None
        and (str(brand or '').strip().upper(), V.nk(model)) in (live_vocab.get('phone_net_models') or set())
    )
    allow_net = True if live_vocab is None else (industry in ('穿戴', '平板') or phone_uses_net)
    net = ''
    if allow_net:
        net_rules = _TABLET_NET_RULES if industry == '平板' else _WEARABLE_NET_RULES if industry == '穿戴' else _GENERIC_NET_RULES
        for pat, canon in net_rules:
            if pat.search(work):
                net = canon
                work = pat.sub(' ', work).strip()
                break

    allow_mat = True if live_vocab is None else (industry == '穿戴')
    material = ''
    if allow_mat:
        for pat, canon in _MATERIAL_RULES:
            if pat.search(work):
                if live_vocab is not None:
                    canon_map = live_vocab['mat_canon_by_ind'].get(industry) or {}
                    material = canon_map.get(canon, canon)
                else:
                    material = canon
                work = pat.sub(' ', work).strip()
                break
        if not material and live_vocab is not None:
            for raw_m in (live_vocab['raw_mats_by_ind'].get(industry) or ()):
                m_pat = re.compile(rf'(?<![A-Za-z0-9]){re.escape(raw_m)}(?![A-Za-z0-9])', re.I)
                if m_pat.search(work):
                    material = raw_m
                    work = m_pat.sub(' ', work).strip()
                    break

    def _clean_rem(s):
        return re.sub(r'^[\s\-/,|、·]+|[\s\-/,|、·]+$', '', re.sub(r'[\s/,|]+', ' ', s)).strip()

    rem = _clean_rem(work)

    if industry == '手机':
        out['配置1'] = mem
        if net in ('4G', '5G'):
            out['配置2'] = net
        out['网络制式'] = net
        out['材质'] = material
        out['颜色'] = rem
    elif industry == '平板':
        out['配置1'] = mem
        out['配置2'] = net
        out['配置3'] = screen
        out['网络制式'] = net
        out['材质'] = material
        out['颜色'] = rem
    elif industry == '穿戴':
        out['配置1'] = watch_sz
        out['配置2'] = net
        out['配置3'] = material
        out['网络制式'] = net
        out['材质'] = material
        out['颜色'] = rem
    elif industry in ('音频', 'IoT'):
        out['网络制式'] = net
        out['材质'] = material
        out['颜色'] = rem
    elif industry == 'PC':
        # PC V2：配置1 = 内存存储，配置2 = 处理器/规格首段
        out['配置1'] = mem
        matched_cpu = ''
        if live_vocab is not None and work:
            cpu_cands = list(live_vocab['pc_cpus_bm'].get((brand, model)) or ()) + list(live_vocab['pc_cpus_all'] or ())
            seen_cpu = set()
            for cpu in cpu_cands:
                if not cpu or cpu in seen_cpu:
                    continue
                seen_cpu.add(cpu)
                pat_c = re.compile(rf'(?<![A-Za-z0-9]){re.escape(cpu)}(?![A-Za-z0-9])', re.I)
                if pat_c.search(work):
                    matched_cpu = cpu
                    work = pat_c.sub(' ', work, count=1).strip()
                    rem = _clean_rem(work)
                    break
        if matched_cpu:
            out['配置2'] = matched_cpu
        elif watch_sz:
            out['配置2'] = watch_sz
        elif screen:
            out['配置2'] = screen
        elif rem:
            parts = rem.split(' ')
            if len(parts) >= 2:
                out['配置2'] = ' '.join(parts[:-1])
                rem = parts[-1]
            else:
                out['配置2'] = rem
                rem = ''
        out['网络制式'] = net
        out['材质'] = material
        out['颜色'] = rem
    else:
        out['配置1'] = mem or watch_sz
        out['配置2'] = net
        out['配置3'] = screen or material
        out['网络制式'] = net
        out['材质'] = material
        out['颜色'] = rem
    return out


def _country_index(store_tables):
    rows = store_tables.get('国家默认平台') or []
    price_rows = store_tables.get('价格主表') or []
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
    """按 型号 nk / 传播名 nk / 剥离品牌前缀 / 组合模糊相似度 / 同产业跨品牌 匹配疑似同款，并标记相邻代际新品。"""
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
            entry = {
                'brand': c['brand'],
                'model': c['model'],
                'marketingName': c['marketingName'],
                'series': c['series'],
                'matchType': match_type,
                'score': sc,
                'isGenerationSibling': bool(is_gen_sibling),
                'isCrossBrand': bool(is_cross_brand),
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
                add_hit(c, 'exact_nk', 1.0, is_gen_sibling=False, is_cross_brand=False)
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
            # 同产业跨品牌相近匹配（score >= 0.85），用于捕获品牌归属录入偏差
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


def build_entity_check(table, rows_with_line, store_tables, confirmed_new_models=None):
    """通用实体核对：检查新增国家、新增产品、疑似同款异名（匹配 产品树.型号 与 产品树.传播名）与新平台。"""
    by_code, by_name_nk, by_ccy, country_recs = _country_index(store_tables)
    exact_triple, exact_pair, prod_cands = _product_index(store_tables)
    confirmed_set = {str(x).strip() for x in (confirmed_new_models or ()) if str(x).strip()}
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

        # 2. 产品核对（精确 → 疑似同款[型号nk / 传播名 / 模糊] → 完全新增产品）
        if table in ('价格主表', '销量表', '对标表', '链接运营表', '补采任务', '产品树'):
            for ind, brand, model in _extract_row_products(table, row):
                is_exact = ((ind, brand, model) in exact_triple) if ind else ((brand, model) in exact_pair)
                if is_exact:
                    continue
                cands = _match_similar_product(ind, brand, model, prod_cands)
                gk = (ind, brand, model)
                is_confirmed_new = any(k in confirmed_set for k in (f'{ind}|{brand}|{model}', f'{brand}|{model}', model))
                if cands and not is_confirmed_new:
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
                        **({'confirmed': True} if is_confirmed_new else {}),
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


def _lookup_country_decision(dmap, raw_text, iso_rec=None):
    if not dmap or not raw_text:
        return None
    cands = [raw_text, raw_text.upper()]
    if iso_rec:
        if iso_rec.get('code'):
            cands.extend([iso_rec['code'], iso_rec['code'].upper()])
        if iso_rec.get('name_zh'):
            cands.append(iso_rec['name_zh'])
        if iso_rec.get('name_en'):
            cands.append(iso_rec['name_en'])
    cand_nks = {V.nk(x) for x in cands if x and V.nk(x)}
    for c in cands:
        if c and c in dmap and isinstance(dmap[c], dict):
            return dmap[c]
    for k, v in dmap.items():
        if isinstance(v, dict) and V.nk(k) in cand_nks:
            return v
    return None


def _resolve_country_for_raw(raw_country, raw_ccy, by_code, by_name_nk, decisions):
    new_countries = (decisions or {}).get('newCountries')
    if new_countries is None:
        new_countries = {}
    elif not isinstance(new_countries, dict):
        raise ValueError('decisions.newCountries 必须是对象')
    cmap = (decisions or {}).get('countryMap')
    if cmap is None:
        cmap = {}
    elif not isinstance(cmap, dict):
        raise ValueError('decisions.countryMap 必须是对象')
    raw_text = _clean_cell_val(raw_country)
    iso_pre = iso_countries.resolve_iso_country(raw_text) if raw_text else None
    declared_new = _lookup_country_decision(new_countries, raw_text, iso_pre) if raw_text else None
    if isinstance(declared_new, dict):
        code = str(declared_new.get('code') or (iso_pre or {}).get('code') or '').strip().upper()
        if code:
            rec = by_code.get(code) or {}
            return {
                'code': rec.get('code') or code,
                'name': str(declared_new.get('name') or rec.get('name') or (iso_pre or {}).get('name_zh') or raw_text).strip(),
                'region': str(declared_new.get('region') or rec.get('region') or '').strip(),
                'currency': str(declared_new.get('currency') or rec.get('currency') or raw_ccy or (iso_pre or {}).get('currency') or '').strip(),
                'is_new': code not in by_code,
                'explicitConfirmed': True,
            }
    mapped = _lookup_country_decision(cmap, raw_text, iso_pre) if raw_text else None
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
                'explicitConfirmed': code.upper() not in by_code,
            }
    if not raw_text:
        return None
    if raw_text.upper() in by_code:
        rec = by_code[raw_text.upper()]
        return {**rec, 'is_new': False}
    rec = by_name_nk.get(V.nk(raw_text))
    if rec:
        return {**rec, 'is_new': False}
    # P2-5: ISO 3166-1 alpha-2/3 与英文全名 / 中文国名对照
    iso = iso_pre
    if iso:
        code = iso['code'].upper()
        if code in by_code:
            return {**by_code[code], 'is_new': False}
        zh_rec = by_name_nk.get(V.nk(iso.get('name_zh')))
        if zh_rec:
            return {**zh_rec, 'is_new': False}
        return {
            'code': iso['code'],
            'name': iso.get('name_zh') or raw_text,
            'region': iso.get('region') or '',
            'currency': _normalize_currency(raw_ccy or iso.get('currency') or ''),
            'is_new': True,
            'isoMatched': True,
        }
    return None


def _price_rows_equal(new_row, old_row):
    """比较清洗后的价格主表行与表内已有同业务键行是否在可变字段上完全一致（忽略 行ID 与 采信）。"""
    for col in PRICE_STD_COLUMNS:
        if col in ('行ID', '采信'):
            continue
        nv = (new_row.get(col) or '').strip()
        ov = (old_row.get(col) or '').strip()
        if col in _NUMERIC_PRICE_COLS:
            if not nv and not ov:
                continue
            fn = V.parse_float(nv)
            fo = V.parse_float(ov)
            if fn is not None and fo is not None:
                if abs(fn - fo) <= 1e-6 * max(1.0, abs(fn), abs(fo)):
                    continue
                return False
            if nv != ov:
                return False
        elif col == '采集日期':
            dn = V.normalize_date(nv) or nv
            do = V.normalize_date(ov) or ov
            if dn != do:
                return False
        elif col == '版本':
            if (nv or '1') != (ov or '1'):
                return False
        elif col == '是否套装':
            if (nv or '否') != (ov or '否'):
                return False
        elif col in ('系列', 'SKU'):
            if not nv or not ov:
                continue
            if nv != ov:
                return False
        elif nv != ov:
            return False
    return True


def _clean_discount(raw_val, local_num, rrp_num):
    txt = _clean_cell_val(raw_val)
    if txt:
        stripped = _PCT_STRIP_RE.sub('', txt).strip()
        num = _parse_raw_float(stripped)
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


def clean_raw_upload(data, store_tables, decisions=None, progress_cb=None):
    """将公司原始「全量表」清洗为标准 价格主表 格式 + 待人工确认清单 + 实体核对摘要。"""
    if decisions is None:
        decisions = {}
    elif not isinstance(decisions, dict):
        raise ValueError('decisions 必须是对象')

    def _report(stage, frac, message=''):
        if callable(progress_cb):
            progress_cb(stage, max(0.0, min(1.0, float(frac))), message)

    t0 = time.monotonic()
    _report('parse', 0.05, '正在解析上传文件…')
    sheet, raw_cols, numbered, hrefs, sheet_fallback = _load_raw_sheet_ex(data)
    if not raw_cols:
        raise ValueError('上传的文件没有表头，请确认文件不为空')
    t_parse = time.monotonic() - t0
    _report('parse', 0.25, f'文件解析完成（{len(numbered):,} 行，用时 {t_parse:.1f}s）')

    by_raw_norm = {}
    column_mapping = []
    for raw_c in raw_cols:
        norm_c = normalize_raw_header(raw_c)
        if norm_c and norm_c not in by_raw_norm:
            by_raw_norm[norm_c] = raw_c

    shop_pair = (
        ('原始店铺名称', '店铺') if '原始店铺名称' in by_raw_norm
        else (('店铺名称', '店铺') if '店铺名称' in by_raw_norm
              else (('店铺', '店铺') if '店铺' in by_raw_norm else ('显示店铺名称', '店铺')))
    )
    mapping_pairs = (
        ('时间周期', '周'),
        ('采集时间', '采集日期'),
        ('国家/地区', '国家编码 / 国家名'),
        ('货币', '币种'),
        ('汇率', '汇率(本币/美元)'),
        ('品类', '产业'),
        ('品牌', '品牌'),
        ('型号', '型号'),
        ('型号规格', '配置1 / 配置2 / 配置3 / 配置4 / 配置5 / 颜色'),
        ('平台', '平台'),
        shop_pair,
        ('平台成交价-本币', '平台成交价'),
        ('平台成交价-美元', '平台成交价(美元)'),
        ('平台建议零售价-本币', '平台划线价'),
        ('平台建议零售价-美元', '平台划线价(美元)'),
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

    core_required_sigs = ('时间周期', '国家/地区', '品类', '品牌', '型号', '型号规格', '平台', '平台成交价-本币', '网址链接')
    sig_hits = [c for c in by_raw_norm if c in RAW_FULL_SIGNATURES or c in _GENERIC_INDUSTRY_MAP]
    raw_sig_count = sum(1 for c in by_raw_norm if c in RAW_FULL_SIGNATURES)
    std_header_present = ('国家编码' in by_raw_norm and '平台成交价' in by_raw_norm)
    if not column_mapping or (raw_sig_count < 3 and not std_header_present):
        missing = [c for c in core_required_sigs if c not in by_raw_norm]
        raise RawHeaderMismatchError(
            missing_columns=missing,
            matched_count=raw_sig_count,
            total_signatures=len(core_required_sigs),
        )

    by_code, by_name_nk, _, _ = _country_index(store_tables)
    exact_triple, exact_pair, prod_cands = _product_index(store_tables)
    live_vocab = _live_spec_vocab(store_tables)
    catalogs = V.build_catalogs(store_tables)
    known_platforms = catalogs.get('platforms') or set()

    model_map = decisions.get('modelMap')
    if model_map is None:
        model_map = {}
    elif not isinstance(model_map, dict):
        raise ValueError('decisions.modelMap 必须是对象')
    spec_map = decisions.get('specMap')
    if spec_map is None:
        spec_map = {}
    elif not isinstance(spec_map, dict):
        raise ValueError('decisions.specMap 必须是对象')
    series_map = decisions.get('seriesMap')
    if series_map is None:
        series_map = {}
    elif not isinstance(series_map, dict):
        raise ValueError('decisions.seriesMap 必须是对象')
    new_countries_map = decisions.get('newCountries')
    if new_countries_map is None:
        new_countries_map = {}
    elif not isinstance(new_countries_map, dict):
        raise ValueError('decisions.newCountries 必须是对象')
    confirmed_new_raw = decisions.get('confirmedNewProducts')
    if confirmed_new_raw is None:
        confirmed_new_raw = []
    elif not isinstance(confirmed_new_raw, (list, tuple, set)):
        raise ValueError('decisions.confirmedNewProducts 必须是数组')
    confirmed_new_set = {str(x).strip() for x in confirmed_new_raw if str(x).strip()}
    confirmed_plat_raw = decisions.get('confirmedNewPlatforms')
    if confirmed_plat_raw is None:
        confirmed_plat_raw = []
    elif not isinstance(confirmed_plat_raw, (list, tuple, set)):
        raise ValueError('decisions.confirmedNewPlatforms 必须是数组')
    confirmed_plat_set = {str(x).strip() for x in confirmed_plat_raw if str(x).strip()}
    update_mode = decisions.get('updateMode')
    if update_mode is None:
        update_mode = 'incremental'
    elif not isinstance(update_mode, str) or update_mode not in _VALID_UPDATE_MODES:
        raise ValueError('decisions.updateMode 只能是 incremental / append_only / replace')
    auto_declare_new = bool(decisions.get('autoDeclareNew', False))
    auto_fix_variants = bool(decisions.get('autoFixVariants', False))
    week_basis_raw = decisions.get('weekBasis')
    if week_basis_raw is None:
        week_basis = 'crawl'
    elif not isinstance(week_basis_raw, str) or week_basis_raw not in _VALID_WEEK_BASES:
        raise ValueError('decisions.weekBasis 只能是 crawl / explicit')
    else:
        week_basis = week_basis_raw
    dup_policy_raw = decisions.get('duplicatePolicy')
    if dup_policy_raw is None:
        dup_policy = 'last'
    elif not isinstance(dup_policy_raw, str) or dup_policy_raw not in _VALID_DUP_POLICIES:
        raise ValueError('decisions.duplicatePolicy 只能是 last / first / review')
    else:
        dup_policy = dup_policy_raw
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
                return _clean_cell_val(url)
        return _clean_cell_val(r.get(raw_c))

    cleaned_with_line = []
    review_rows = []
    unresolved_countries = set()
    need_extra_cols = (
        auto_declare_new
        or bool(confirmed_new_set)
        or bool(new_countries_map)
        or bool(decisions.get('countryMap'))
        or bool(series_map)
        or bool(confirmed_plat_set)
    )
    known_brands = catalogs.get('brands') or set()
    tree_by_nk_early = catalogs.get('tree_by_nk') or {}

    def _upper_brand_key(key_str):
        parts = str(key_str or '').strip().split('|')
        if len(parts) >= 2:
            if parts[0] in INDUSTRIES and len(parts) >= 3:
                parts[1] = parts[1].strip().upper()
            else:
                parts[0] = parts[0].strip().upper()
        return '|'.join(parts)

    norm_model_map = {}
    for mk, mv in model_map.items():
        mks = str(mk or '').strip()
        if mks:
            norm_model_map[mks] = mv
            norm_model_map.setdefault(_upper_brand_key(mks), mv)

    norm_series_map = {}
    for srk, srv in series_map.items():
        srks = str(srk or '').strip()
        if srks and str(srv or '').strip():
            norm_series_map[srks] = str(srv).strip()
            norm_series_map.setdefault(_upper_brand_key(srks), str(srv).strip())

    norm_confirmed_new = set(confirmed_new_set)
    for cnk in list(confirmed_new_set):
        norm_confirmed_new.add(_upper_brand_key(cnk))

    norm_spec_map = {}
    for sk, sv in spec_map.items():
        if isinstance(sv, dict):
            ks = str(sk or '').strip()
            if ks:
                norm_spec_map[ks] = sv
                norm_spec_map.setdefault(_upper_brand_key(ks), sv)
                parts = ks.split('|')
                if len(parts) >= 2:
                    parts[-1] = re.sub(r'\s+', ' ', parts[-1].strip())
                    joined = '|'.join(parts)
                    norm_spec_map.setdefault(joined, sv)
                    norm_spec_map.setdefault(_upper_brand_key(joined), sv)

    def _lookup_spec_override(ind_v, brand_v, raw_b, model_v, raw_m, spec_v):
        if not norm_spec_map:
            return None
        s_clean = re.sub(r'\s+', ' ', str(spec_v or '').strip())
        b_cands = []
        for x in (brand_v, raw_b, str(brand_v or '').upper(), str(raw_b or '').upper()):
            if x and x not in b_cands:
                b_cands.append(x)
        for bv in b_cands:
            for mv in (raw_m, model_v):
                if not mv:
                    continue
                for sv in (spec_v, s_clean):
                    for k in (f'{ind_v}|{bv}|{mv}|{sv}', f'{bv}|{mv}|{sv}'):
                        if k in norm_spec_map:
                            return norm_spec_map[k]
        return None

    def _lookup_model_override(ind_v, brand_v, raw_b, m_cand):
        if not norm_model_map or not m_cand:
            return None
        for bv in (brand_v, raw_b, str(brand_v or '').upper(), str(raw_b or '').upper()):
            if bv:
                for mk in (f'{ind_v}|{bv}|{m_cand}', f'{bv}|{m_cand}'):
                    if mk in norm_model_map:
                        return norm_model_map[mk]
        return norm_model_map.get(m_cand)

    # P0-2 / P0-3：首轮预扫描 ①从本币价÷美元价反推按币种的基准汇率中位数（完全覆盖源汇率列方向混杂），
    # ②平板从 color_size 提取屏幕尺寸并归入型号名，再扫描型号 nk 变体供 autoFixVariants 一键规范。
    _report('clean', 0.3, '正在计算汇率基准与型号变体…')
    derived_fx_by_ccy = defaultdict(list)
    batch_variant_counts = defaultdict(Counter)
    batch_ind_by_bnk = {}
    parsed_cache = []
    for line_no, raw_r in numbered:
        if line_no in skip_lines:
            continue
        raw_country = (
            cell(raw_r, '国家/地区')
            or cell(raw_r, '国家编码')
            or cell(raw_r, '国家')
            or cell(raw_r, '地区')
            or cell(raw_r, '国家名')
        )
        raw_ccy = _normalize_currency(cell(raw_r, '货币') or cell(raw_r, '币种'))
        country_info = _resolve_country_for_raw(raw_country, raw_ccy, by_code, by_name_nk, decisions)
        raw_ind = cell(raw_r, '品类') or cell(raw_r, '产业')
        ind = _normalize_industry(raw_ind)
        raw_brand = cell(raw_r, '品牌')
        brand = normalize_brand_alias(raw_brand, known_brands)
        raw_model = cell(raw_r, '型号')
        spec_raw = cell(raw_r, '型号规格') or cell(raw_r, '规格') or cell(raw_r, '配置')
        model = raw_model
        tablet_size_merged = False

        spec_override = _lookup_spec_override(ind, brand, raw_brand, model, raw_model, spec_raw)
        has_explicit_spec_model = False
        if spec_override:
            ov_b = str(spec_override.get('brand') or '').strip()
            ov_m = str(spec_override.get('model') or '').strip()
            if ov_b:
                brand = normalize_brand_alias(ov_b, known_brands)
            if ov_m:
                model = ov_m
                has_explicit_spec_model = True

        pre_mapped = None if has_explicit_spec_model else _lookup_model_override(ind, brand, raw_brand, raw_model)
        if isinstance(pre_mapped, dict):
            brand = normalize_brand_alias(str(pre_mapped.get('brand') or brand).strip(), known_brands)
            model = str(pre_mapped.get('model') or model).strip()
        elif isinstance(pre_mapped, str) and pre_mapped.strip():
            model = pre_mapped.strip()

        if not has_explicit_spec_model and ind == '平板' and spec_raw:
            tablet_sz, _ = _extract_tablet_size(spec_raw)
            if tablet_sz:
                model, tablet_size_merged = _merge_tablet_size_into_model(
                    model, tablet_sz, brand, ind, exact_triple, tree_by_nk_early,
                )

        if not has_explicit_spec_model and pre_mapped is None and model != raw_model:
            post_mapped = _lookup_model_override(ind, brand, raw_brand, model)
            if isinstance(post_mapped, dict):
                brand = normalize_brand_alias(str(post_mapped.get('brand') or brand).strip(), known_brands)
                model = str(post_mapped.get('model') or model).strip()
            elif isinstance(post_mapped, str) and post_mapped.strip():
                model = post_mapped.strip()

        cat_cinfo = (catalogs.get('country_info') or {}).get(country_info['code']) if country_info else {}
        ccy = (
            (country_info.get('currency') if country_info else '')
            or (cat_cinfo or {}).get('币种')
            or raw_ccy
        ).strip()

        price_raw = cell(raw_r, '平台成交价-本币') or cell(raw_r, '平台成交价') or cell(raw_r, '成交价') or cell(raw_r, '折后价')
        price_val = _parse_raw_float(price_raw)
        price_usd_raw = cell(raw_r, '平台成交价-美元') or cell(raw_r, '平台成交价(美元)')
        price_usd_val = _parse_raw_float(price_usd_raw)
        rrp_raw = cell(raw_r, '平台建议零售价-本币') or cell(raw_r, '平台划线价') or cell(raw_r, '划线价') or cell(raw_r, '建议零售价')
        rrp_val = _parse_raw_float(rrp_raw)
        rrp_usd_raw = cell(raw_r, '平台建议零售价-美元') or cell(raw_r, '平台划线价(美元)')
        rrp_usd_val = _parse_raw_float(rrp_usd_raw)
        fx_raw = cell(raw_r, '汇率') or cell(raw_r, '汇率(本币/美元)')
        src_fx = _parse_raw_float(fx_raw)

        derived_fx = None
        if price_val is not None and price_val > 0 and price_usd_val is not None and price_usd_val > 0:
            derived_fx = price_val / price_usd_val
        elif rrp_val is not None and rrp_val > 0 and rrp_usd_val is not None and rrp_usd_val > 0:
            derived_fx = rrp_val / rrp_usd_val
        if ccy and derived_fx is not None and derived_fx > 0:
            derived_fx_by_ccy[ccy].append(derived_fx)

        if brand and model and (brand, model) not in exact_pair:
            bnk = (brand, V.nk(model))
            if bnk[1] and bnk not in tree_by_nk_early:
                batch_variant_counts[bnk][model] += 1
                if ind and bnk not in batch_ind_by_bnk:
                    batch_ind_by_bnk[bnk] = ind

        parsed_cache.append((
            line_no, raw_r, raw_country, raw_ccy, country_info, cat_cinfo, ccy,
            raw_ind, ind, raw_brand, brand, raw_model, model,
            price_raw, price_val, rrp_raw, rrp_val, fx_raw, src_fx, derived_fx,
            spec_raw, tablet_size_merged, spec_override,
        ))

    file_fx_median = {ccy: V.median(vals) for ccy, vals in derived_fx_by_ccy.items() if vals}
    cat_fx_median = catalogs.get('fx_median') or {}

    # 汇总批内自冲突多数拼写（>=2 种写法且均不在产品树里）
    batch_canon_by_bnk = {}
    for bnk, counts in batch_variant_counts.items():
        if len(counts) > 1:
            # 最多行数优先；同票按字面稳妥序
            best_spelling = sorted(counts.items(), key=lambda kv: (-kv[1], kv[0]))[0][0]
            batch_canon_by_bnk[bnk] = best_spelling

    # 构建所有可自动修正的变体候选清单（无论是否开启 autoFixVariants，均回传给前端一键采纳用）
    variant_cand_map = {}  # (brand, fromModel) -> {'industry', 'brand', 'fromModel', 'toModel', 'count', 'source'}
    tree_by_nk = catalogs.get('tree_by_nk') or {}
    for item in parsed_cache:
        _, _, _, _, _, _, _, _, ind, _, brand, _, model, *_ = item
        if not brand or not model or (brand, model) in exact_pair:
            continue
        bnk = (brand, V.nk(model))
        target = None
        src_kind = None
        if bnk in tree_by_nk:
            target = tree_by_nk[bnk]
            src_kind = 'tree'
        elif bnk in batch_canon_by_bnk and batch_canon_by_bnk[bnk] != model:
            target = batch_canon_by_bnk[bnk]
            src_kind = 'batch'
        if target and target != model:
            vk = (ind or batch_ind_by_bnk.get(bnk, ''), brand, model)
            ent = variant_cand_map.setdefault(vk, {
                'industry': vk[0],
                'brand': brand,
                'fromModel': model,
                'toModel': target,
                'count': 0,
                'source': src_kind,
            })
            ent['count'] += 1
    variant_candidates = sorted(variant_cand_map.values(), key=lambda x: (-x['count'], x['brand'], x['fromModel']))
    variants_fixed = list(variant_candidates) if auto_fix_variants else []
    variant_lookup = {(v['brand'], v['fromModel']): v['toModel'] for v in variant_candidates} if auto_fix_variants else {}

    out_cols = list(PRICE_TEMPLATE_COLUMNS if (need_extra_cols or bool(new_countries_map) or auto_declare_new or any(ci and ci.get('is_new') for _, _, _, _, ci, *_ in parsed_cache)) else PRICE_STD_COLUMNS)
    # 兼容原有 out_cols 条件：只在有实体声明或 iso 新国家配合 autoDeclareNew 时附带新增列
    has_iso_new_auto = auto_declare_new and any(ci and ci.get('is_new') for _, _, _, _, ci, *_ in parsed_cache)
    if not (need_extra_cols or has_iso_new_auto):
        out_cols = list(PRICE_STD_COLUMNS)

    week_aligned_count = 0
    week_conflict_count = 0
    week_conflict_samples = []
    fx_derived_count = 0
    fx_inverted_count = 0
    trace_by_line = {}

    def _compact_dict(d):
        return {k: v for k, v in d.items() if v is not None and v != ''}

    total_items = max(1, len(parsed_cache))
    for idx_item, item in enumerate(parsed_cache):
        if idx_item and idx_item % 20000 == 0:
            _report('clean', 0.35 + 0.45 * (idx_item / total_items), f'已清洗 {idx_item:,} / {total_items:,} 行…')
        (
            line_no, raw_r, raw_country, raw_ccy, country_info, cat_cinfo, ccy,
            raw_ind, ind, raw_brand, brand, raw_model, model,
            price_raw, price_val, rrp_raw, rrp_val, fx_raw, src_fx, derived_fx,
            spec_raw, tablet_size_merged, spec_override,
        ) = item

        if auto_fix_variants and (brand, model) in variant_lookup:
            model = variant_lookup[(brand, model)]

        crawl_raw = cell(raw_r, '采集时间') or cell(raw_r, '采集日期')
        crawl_date = _normalize_crawl_date(crawl_raw) or ''
        week_raw = cell(raw_r, '时间周期') or cell(raw_r, '周') or cell(raw_r, '周次') or cell(raw_r, '周期')
        week_explicit = _normalize_week(week_raw, '') if week_raw else ''
        week_from_date = V.iso_week_of(crawl_date) if crawl_date else ''
        if week_explicit and week_from_date and week_explicit != week_from_date:
            if week_basis == 'explicit':
                week = week_explicit
                week_conflict_count += 1
                if len(week_conflict_samples) < 20:
                    week_conflict_samples.append({
                        'line': line_no, 'explicitWeek': week_explicit,
                        'crawlDate': crawl_date, 'crawlWeek': week_from_date,
                    })
            else:
                week = week_from_date
                week_aligned_count += 1
        else:
            week = _normalize_week(week_raw, crawl_date)

        series_val = cell(raw_r, '系列')
        sku_val = cell(raw_r, 'SKU')
        parsed_spec = parse_spec_generic(spec_raw, ind, live_vocab=live_vocab, brand=brand, model=model)
        # 对齐模板导入和历史清洗。新旧列不一致的行只送人工核对，不能静默覆盖。
        spec_issue = ''
        explicit = {k: cell(raw_r, k) for k in tables.CONFIG_COLS if k in by_raw_norm}
        if ind in ('手机', '平板', '穿戴'):
            explicit.update({k: cell(raw_r, k) for k in tables.LEGACY_SPEC_ALIASES
                             if k in by_raw_norm and (ind == '穿戴' or '材质' not in k)})
        if explicit:
            try:
                resolved = tables.migrate_config_row({'产业': ind, **explicit}, legacy_pc='配置5' not in explicit)
                for col in tables.CONFIG_COLS:
                    if resolved.get(col):
                        parsed_spec[col] = resolved[col]
            except ValueError as exc:
                spec_issue = str(exc)
        raw_color = cell(raw_r, '颜色')
        if raw_color:
            parsed_spec['颜色'] = raw_color
        if spec_override:
            for fk, col_k in (
                ('config1', '配置1'),
                ('config2', '配置2'),
                ('config3', '配置3'),
                ('config4', '配置4'),
                ('config5', '配置5'),
                ('net', '配置2'),
                ('mat', '配置3'),
                ('color', '颜色'),
            ):
                if fk in spec_override:
                    ov = str(spec_override.get(fk) or '').strip()
                    if ov in ('-', '(清空)'):
                        parsed_spec[col_k] = ''
                    elif ov:
                        parsed_spec[col_k] = ov

        raw_platform_val = cell(raw_r, '平台')
        platform = raw_platform_val
        if platform:
            canon_plat = (catalogs.get('platform_by_nk') or {}).get(V.nk(platform))
            if canon_plat:
                platform = canon_plat
        # 第 1 项（2026-12-07）：店铺优先取原始店铺列，其次才兜底「显示店铺名称」（平台分类字段）
        raw_store_primary = (
            cell(raw_r, '原始店铺名称')
            or cell(raw_r, '店铺名称')
            or cell(raw_r, '原始店铺')
            or cell(raw_r, '店铺')
            or cell(raw_r, '店铺名')
        )
        raw_store_display = cell(raw_r, '显示店铺名称')
        store_name = raw_store_primary or raw_store_display

        # P0-2：汇率优先从本币价 ÷ 美元价推导（若推导汇率偏离基准 >50% 且源汇率在 ±35% 内，说明源美元价填错，回退源汇率）
        ref_med = cat_fx_median.get(ccy) or file_fx_median.get(ccy)
        fx_val = None
        fx_derived_row = False
        fx_fixed_row = False
        use_derived = derived_fx is not None and derived_fx > 0
        if use_derived and ref_med and ref_med > 0 and abs(derived_fx - ref_med) / ref_med > 0.5 and src_fx is not None and src_fx > 0:
            if abs(src_fx - ref_med) / ref_med <= 0.35 or abs((1.0 / src_fx) - ref_med) / ref_med <= 0.35:
                use_derived = False
        if use_derived:
            fx_val = derived_fx
            fx_derived_count += 1
            fx_derived_row = True
        elif src_fx is not None and src_fx > 0:
            if ref_med and ref_med > 0:
                if abs(src_fx - ref_med) / ref_med > 0.5:
                    inv = 1.0 / src_fx
                    if abs(inv - ref_med) / ref_med <= 0.35:
                        fx_val = inv
                        fx_inverted_count += 1
                        fx_fixed_row = True
                    else:
                        fx_val = src_fx
                else:
                    fx_val = src_fx
            else:
                fx_val = src_fx
        elif ref_med and ref_med > 0:
            fx_val = ref_med
            fx_fixed_row = True

        disc_raw = cell(raw_r, '平台实际折扣率') or cell(raw_r, '平台显示折扣率') or cell(raw_r, '折扣率') or cell(raw_r, '折扣')
        bundle = _normalize_bundle(cell(raw_r, '是否组合销售') or cell(raw_r, '是否套装'))
        installment_raw = cell(raw_r, '分期付款') or cell(raw_r, '分期')
        installment = clean_offer_text(installment_raw)
        promo_raw = cell(raw_r, '促销政策') or cell(raw_r, '促销权益') or cell(raw_r, '促销')
        promo = clean_offer_text(promo_raw)
        raw_url_text = cell(raw_r, '网址链接') or cell(raw_r, '链接') or cell(raw_r, '商品链接')
        url = (
            cell(raw_r, '网址链接', line_no=line_no, prefer_href=True)
            or cell(raw_r, '链接', line_no=line_no, prefer_href=True)
            or cell(raw_r, '商品链接', line_no=line_no, prefer_href=True)
        )
        url = tables.product_http_url(url)
        screenshot = cell(raw_r, '截图命名') or cell(raw_r, '截图')
        batch = cell(raw_r, '版本') or '1'
        ver_note = cell(raw_r, '版本说明')

        price_usd_raw = cell(raw_r, '平台成交价-美元') or cell(raw_r, '平台成交价(美元)')
        disc_cleaned = _clean_discount(disc_raw, price_val, rrp_val) if (price_val is not None and price_val > 0) else ''
        price_usd_cleaned = f'{price_val / fx_val:.2f}' if (price_val is not None and price_val > 0 and fx_val is not None and fx_val > 0) else ''
        fx_cleaned = _fmt_fx_num(fx_val) if (fx_val is not None and fx_val > 0) else ''

        row_transforms = []
        spec_parts_count = sum(1 for k in ('配置1', '配置2', '配置3', '配置4', '配置5', '颜色') if parsed_spec[k])
        if spec_raw and (spec_parts_count > 1 or (parsed_spec['配置1'] and parsed_spec['配置1'] != spec_raw) or any(parsed_spec[k] for k in ('配置2', '配置3', '配置4', '配置5', '颜色'))):
            row_transforms.append('规格拆分')
        if (brand and raw_brand and brand != raw_brand) or (model and raw_model and model != raw_model):
            row_transforms.append('型号统一')
        if tablet_size_merged:
            row_transforms.append('平板尺寸归入型号')
        if spec_override:
            row_transforms.append('确认映射命中')
        if country_info is not None and (country_info['code'] != raw_country or (raw_ccy and ccy and raw_ccy != ccy)):
            row_transforms.append('国家映射')
        if week and week != week_raw:
            row_transforms.append('周次对齐')
        if fx_derived_row:
            row_transforms.append('汇率推算')
        if fx_fixed_row:
            row_transforms.append('汇率纠偏')
        if disc_cleaned and disc_cleaned != disc_raw:
            row_transforms.append('折扣补算')
        if price_usd_cleaned and price_usd_cleaned != price_usd_raw:
            row_transforms.append('美元折算')
        if url and url != raw_url_text:
            row_transforms.append('链接提取')
        if store_name and ((raw_store_display and store_name != raw_store_display) or (raw_store_primary and raw_store_primary != cell(raw_r, '店铺'))):
            row_transforms.append('店铺识别')

        before_snap = _compact_dict({
            '时间周期': week_raw,
            '采集日期': crawl_raw,
            '国家/地区': raw_country,
            '货币': raw_ccy,
            '汇率': fx_raw,
            '品类': raw_ind,
            '品牌': raw_brand,
            '型号': raw_model,
            '型号规格': spec_raw,
            '平台': raw_platform_val,
            '店铺': raw_store_primary or raw_store_display,
            '显示店铺': raw_store_display if (raw_store_display and raw_store_display != store_name) else '',
            '平台成交价': price_raw,
            '平台划线价': rrp_raw,
            '折扣率': disc_raw,
            '分期': installment_raw,
            '促销': promo_raw,
            '链接': raw_url_text,
        })

        issues = [spec_issue] if spec_issue else []
        if parsed_spec['配置4']:
            issues.append('配置4为预留列，请留空')
        if country_info is None:
            issues.append(f'未识别国家/地区「{raw_country or "空"}」')
            if raw_country:
                unresolved_countries.add(raw_country)
        if not ind or ind not in INDUSTRIES:
            issues.append(f'未识别产业「{raw_ind or "空"}」')
        if not brand or not model:
            issues.append('缺少品牌或型号')
        if ind == 'PC' and not parsed_spec['配置2']:
            issues.append('PC 缺少处理器配置（配置2）')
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
                '规范产业': ind,
                '品牌': brand,
                '型号': model,
                '原始型号': raw_model,
                '型号规格': spec_raw,
                '平台': platform,
                '平台成交价': price_raw,
                '汇率': fx_raw,
            })
            trace_by_line[line_no] = {
                'line': line_no,
                'outcome': 'review',
                'action': 'review',
                'before': before_snap,
                'after': _compact_dict({
                    '周': week,
                    '采集日期': crawl_date,
                    '国家编码': country_info['code'] if country_info else '',
                    '币种': ccy,
                    '汇率(本币/美元)': fx_cleaned,
                    '产业': ind,
                    '品牌': brand,
                    '型号': model,
                    '配置1': parsed_spec['配置1'],
                    '配置2': parsed_spec['配置2'],
                    '配置3': parsed_spec['配置3'],
                    '配置4': parsed_spec['配置4'],
                    '配置5': parsed_spec['配置5'],
                    '颜色': parsed_spec['颜色'],
                    '平台': platform,
                    '店铺': store_name,
                    '平台成交价': _fmt_price_num(price_val) if (price_val is not None and price_val > 0) else '',
                    '链接': url,
                }),
                'transforms': row_transforms,
                'issues': list(issues),
                'suggestions': [],
            }
            continue

        raw_region_val = cell(raw_r, '区域') or cell(raw_r, '大区')
        row_obj = {c: '' for c in out_cols}
        row_obj.update({
            '行ID': '',
            '周': week,
            '版本': batch,
            '版本说明': ver_note,
            '采信': '',
            '采集日期': crawl_date,
            '国家编码': country_info['code'],
            '国家名': country_info.get('name') or (cat_cinfo or {}).get('国家名') or raw_country,
            '区域': raw_region_val or country_info.get('region') or (cat_cinfo or {}).get('区域') or '',
            '币种': ccy,
            '汇率(本币/美元)': fx_cleaned,
            '产业': ind,
            '品牌': brand,
            '型号': model,
            '系列': series_val,
            '配置1': parsed_spec['配置1'],
            '配置2': parsed_spec['配置2'],
            '配置3': parsed_spec['配置3'],
            '配置4': parsed_spec['配置4'],
            '配置5': parsed_spec['配置5'],
            '颜色': parsed_spec['颜色'],
            'SKU': sku_val,
            '平台': platform,
            '店铺': store_name,
            '平台成交价': _fmt_price_num(price_val),
            '平台划线价': _fmt_price_num(rrp_val) if (rrp_val is not None and rrp_val > 0) else '',
            '折扣率': disc_cleaned,
            '平台成交价(美元)': price_usd_cleaned,
            '平台划线价(美元)': f'{rrp_val / fx_val:.2f}' if (rrp_val is not None and rrp_val > 0) else '',
            '是否套装': bundle,
            '分期': installment,
            '促销权益': promo,
            '链接': url,
            '截图': screenshot,
        })
        if need_extra_cols or has_iso_new_auto or country_info.get('explicitConfirmed'):
            is_new_model = (ind, brand, model) not in exact_triple
            b_up = brand.upper()
            rb_up = raw_brand.upper()
            model_keys = []
            for m_k in (model, raw_model):
                if not m_k:
                    continue
                for b_k in (brand, b_up, raw_brand, rb_up):
                    if b_k:
                        model_keys.append(f'{ind}|{b_k}|{m_k}')
                        model_keys.append(f'{b_k}|{m_k}')
                model_keys.append(m_k)
            series_override = next((norm_series_map[k] for k in model_keys if k in norm_series_map), '')
            is_confirmed_model = any(k in norm_confirmed_new for k in model_keys)
            if auto_declare_new or is_confirmed_model or bool(series_override):
                row_obj['新增型号'] = '是' if is_new_model else ''
                row_obj['系列'] = (series_override or series_val or (model if is_new_model else '')).strip()
            is_confirmed_plat = (
                f'{country_info["code"]}|{platform}' in confirmed_plat_set
                or platform in confirmed_plat_set
            )
            if auto_declare_new or is_confirmed_plat:
                row_obj['新增平台'] = '是' if platform not in known_platforms else ''
            if auto_declare_new or country_info.get('explicitConfirmed') or (country_info.get('is_new') and not country_info.get('isoMatched')):
                row_obj['新增国家'] = '是' if country_info.get('is_new') else ''
        cleaned_with_line.append((line_no, row_obj))
        trace_by_line[line_no] = {
            'line': line_no,
            'outcome': 'clean',
            'action': 'new',
            'before': before_snap,
            'after': _compact_dict({
                '周': row_obj['周'],
                '采集日期': row_obj['采集日期'],
                '国家编码': row_obj['国家编码'],
                '国家名': row_obj['国家名'],
                '币种': row_obj['币种'],
                '汇率(本币/美元)': row_obj['汇率(本币/美元)'],
                '产业': row_obj['产业'],
                '品牌': row_obj['品牌'],
                '型号': row_obj['型号'],
                '配置1': row_obj['配置1'],
                '配置2': row_obj['配置2'],
                '配置3': row_obj['配置3'],
                '配置4': row_obj['配置4'],
                '配置5': row_obj['配置5'],
                '颜色': row_obj['颜色'],
                '平台': row_obj['平台'],
                '店铺': row_obj['店铺'],
                '平台成交价': row_obj['平台成交价'],
                '平台划线价': row_obj['平台划线价'],
                '折扣率': row_obj['折扣率'],
                '平台成交价(美元)': row_obj['平台成交价(美元)'],
                '是否套装': row_obj['是否套装'],
                '分期': row_obj['分期'],
                '促销权益': row_obj['促销权益'],
                '链接': row_obj['链接'],
            }),
            'transforms': row_transforms,
            'issues': [],
            'suggestions': [],
        }

    # P2-4：文件内按业务键去重（支持 last / first / review；价同与价异分开统计并保留冲突样例）
    dedup_groups = defaultdict(list)
    for line_no, row_obj in cleaned_with_line:
        dedup_groups[tables.row_key_of('价格主表', row_obj)].append((line_no, row_obj))

    deduped_with_line = []
    duplicate_in_file = 0
    duplicate_same_price = 0
    duplicate_diff_price = 0
    duplicate_samples = []
    for _, grp in dedup_groups.items():
        if len(grp) == 1:
            deduped_with_line.append(grp[0])
            continue
        prices = [r.get('平台成交价', '') for _, r in grp]
        all_same_price = len(set(prices)) <= 1
        collisions = len(grp) - 1
        duplicate_in_file += collisions
        if all_same_price:
            duplicate_same_price += collisions
        else:
            duplicate_diff_price += collisions
        if dup_policy == 'review' and not all_same_price:
            summary_txt = '、'.join(f'第{ln}行={r.get("平台成交价", "")}' for ln, r in grp)
            for ln, r in grp:
                review_rows.append({
                    '原始行号': str(ln),
                    '待确认原因': f'文件内业务键重复且成交价不一致（{summary_txt}）',
                    '建议处理': '请保留准确一条并删除重复行，或调整「版本」为 2',
                    '时间周期': r.get('周', ''),
                    '采集日期': r.get('采集日期', ''),
                    '国家/地区': r.get('国家编码', ''),
                    '货币': r.get('币种', ''),
                    '品类': r.get('产业', ''),
                    '品牌': r.get('品牌', ''),
                    '型号': r.get('型号', ''),
                    '型号规格': ' '.join(x for x in (r.get('配置1'), r.get('配置2'), r.get('配置3'), r.get('配置4'), r.get('配置5'), r.get('颜色')) if x),
                    '平台': r.get('平台', ''),
                    '平台成交价': r.get('平台成交价', ''),
                    '汇率': r.get('汇率(本币/美元)', ''),
                })
                if ln in trace_by_line:
                    trace_by_line[ln]['outcome'] = 'review'
                    trace_by_line[ln]['action'] = 'review'
                    trace_by_line[ln]['issues'] = [f'文件内业务键重复且成交价不一致（{summary_txt}）']
            if len(duplicate_samples) < 20:
                duplicate_samples.append({
                    'lines': [x[0] for x in grp[:6]],
                    'keptLine': None,
                    'country': grp[0][1].get('国家编码', ''),
                    'platform': grp[0][1].get('平台', ''),
                    'model': grp[0][1].get('型号', ''),
                    'prices': prices[:6],
                    'samePrice': False,
                    'policy': dup_policy,
                })
            continue
        kept = grp[0] if dup_policy == 'first' else grp[-1]
        deduped_with_line.append(kept)
        for ln, _ in grp:
            if ln != kept[0] and ln in trace_by_line:
                trace_by_line[ln]['outcome'] = 'duplicate_dropped'
                trace_by_line[ln]['action'] = 'dedup'
                trace_by_line[ln]['issues'] = [f'同业务键重复（保留第 {kept[0]} 行）']
        if not all_same_price and len(duplicate_samples) < 20:
            duplicate_samples.append({
                'lines': [x[0] for x in grp[:6]],
                'keptLine': kept[0],
                'country': kept[1].get('国家编码', ''),
                'platform': kept[1].get('平台', ''),
                'model': kept[1].get('型号', ''),
                'prices': prices[:6],
                'samePrice': False,
                'policy': dup_policy,
            })
    deduped_with_line.sort(key=lambda x: x[0])

    # 与现有 价格主表 按业务键比对，决定增量 / 仅追加 / 整表替换的入库批次
    existing_by_key = {}
    for ex in (store_tables.get('价格主表') or []):
        ek = tables.row_key_of('价格主表', ex)
        if ek and ek not in existing_by_key:
            existing_by_key[ek] = ex

    inserted_new = 0
    updated_existing = 0
    unchanged_existing = 0
    skipped_existing = 0
    upsert_with_line = []
    all_cleaned_with_line = []
    replace_trusted_groups = set()

    for line_no, row_obj in deduped_with_line:
        ek = tables.row_key_of('价格主表', row_obj)
        ex = existing_by_key.get(ek)
        row_copy = dict(row_obj)
        if update_mode == 'replace':
            if ex is None:
                inserted_new += 1
                row_action = 'new'
            elif _price_rows_equal(row_copy, ex):
                unchanged_existing += 1
                row_action = 'unchanged'
            else:
                updated_existing += 1
                row_action = 'update'
            row_copy['行ID'] = ''
            if ex is not None and (ex.get('采信') or '').strip() == '是':
                cgk = tables.candidate_group_key_of(row_copy)
                if cgk not in replace_trusted_groups:
                    row_copy['采信'] = '是'
                    replace_trusted_groups.add(cgk)
            all_cleaned_with_line.append((line_no, row_copy))
            upsert_with_line.append((line_no, row_copy))
        elif update_mode == 'append_only':
            if ex is not None:
                skipped_existing += 1
                row_action = 'skip'
                row_copy['行ID'] = (ex.get('行ID') or '').strip()
                row_copy['采信'] = (ex.get('采信') or '').strip()
                all_cleaned_with_line.append((line_no, row_copy))
            else:
                inserted_new += 1
                row_action = 'new'
                row_copy['行ID'] = ''
                all_cleaned_with_line.append((line_no, row_copy))
                upsert_with_line.append((line_no, row_copy))
        else:  # 'incremental'
            if ex is None:
                inserted_new += 1
                row_action = 'new'
                row_copy['行ID'] = ''
                all_cleaned_with_line.append((line_no, row_copy))
                upsert_with_line.append((line_no, row_copy))
            elif _price_rows_equal(row_copy, ex):
                unchanged_existing += 1
                row_action = 'unchanged'
                row_copy['行ID'] = (ex.get('行ID') or '').strip()
                row_copy['采信'] = (ex.get('采信') or '').strip()
                all_cleaned_with_line.append((line_no, row_copy))
            else:
                updated_existing += 1
                row_action = 'update'
                row_copy['行ID'] = (ex.get('行ID') or '').strip()
                row_copy['采信'] = (ex.get('采信') or '').strip()
                all_cleaned_with_line.append((line_no, row_copy))
                upsert_with_line.append((line_no, row_copy))
        if line_no in trace_by_line:
            trace_by_line[line_no]['action'] = row_action

    incremental_summary = {
        'totalCleaned': len(all_cleaned_with_line),
        'insertedNew': inserted_new,
        'updatedExisting': updated_existing,
        'unchangedExisting': unchanged_existing,
        'skippedExisting': skipped_existing,
        'duplicateInFile': duplicate_in_file,
        'duplicateSamePrice': duplicate_same_price,
        'duplicateDiffPrice': duplicate_diff_price,
        'duplicatePolicy': dup_policy,
        'weekAlignedCount': week_aligned_count,
        'weekConflictCount': week_conflict_count,
        'weekBasis': week_basis,
        'fxDerivedCount': fx_derived_count,
        'fxInvertedCount': fx_inverted_count,
    }
    _report('clean', 0.85, '正在核对实体关系…')
    entity_check = build_entity_check(
        '价格主表',
        all_cleaned_with_line,
        store_tables,
        confirmed_new_models=confirmed_new_set,
    )
    raw_by_line = {
        item[0]: {'rawModel': item[11], 'rawSpec': item[20]}
        for item in parsed_cache
    }
    spec_anomalies = collect_spec_anomalies(all_cleaned_with_line, raw_by_line, entity_check)
    dimension_audit = build_dimension_audit(all_cleaned_with_line, store_tables, update_mode=update_mode)
    t_clean = time.monotonic() - t0 - t_parse
    comparison_rows = [trace_by_line[ln] for ln in sorted(trace_by_line)]
    transform_stats = Counter()
    for tr in comparison_rows:
        for tag in tr.get('transforms') or ():
            transform_stats[tag] += 1
    comparison_summary = {
        'totalRows': len(comparison_rows),
        'cleanCount': sum(1 for r in comparison_rows if r['outcome'] == 'clean'),
        'errorCount': 0,
        'reviewCount': sum(1 for r in comparison_rows if r['outcome'] == 'review'),
        'duplicateDroppedCount': sum(1 for r in comparison_rows if r['outcome'] == 'duplicate_dropped'),
        'transformedCount': sum(1 for r in comparison_rows if r.get('transforms')),
    }
    return {
        'sheet': sheet or '全量数据',
        'sheetFallback': sheet_fallback,
        'columns': out_cols,
        'columnMapping': column_mapping,
        'totalRawRows': len(numbered),
        'cleanedCount': len(all_cleaned_with_line),
        'reviewCount': len(review_rows),
        'cleanedWithLine': all_cleaned_with_line,
        'upsertWithLine': upsert_with_line,
        'reviewRows': review_rows,
        'comparisonRows': comparison_rows,
        'transformStats': dict(transform_stats),
        'comparisonSummary': comparison_summary,
        'unresolvedCountries': sorted(unresolved_countries),
        'entityCheck': entity_check,
        'specAnomalies': spec_anomalies,
        'dimensionAudit': dimension_audit,
        'updateMode': update_mode,
        'weekBasis': week_basis,
        'duplicatePolicy': dup_policy,
        'duplicateSamples': duplicate_samples,
        'weekConflictSamples': week_conflict_samples,
        'variantCandidates': variant_candidates,
        'variantsFixed': variants_fixed,
        'incrementalSummary': incremental_summary,
        'timing': {'parseSec': round(t_parse, 2), 'cleanSec': round(t_clean, 2)},
    }


def export_cleaned_xlsx(cleaned_rows, columns=None):
    cols = list(columns or PRICE_STD_COLUMNS)
    return xlsx_io.write_xlsx(cols, list(cleaned_rows), '价格主表')


def export_review_xlsx(review_rows):
    cols = ['原始行号', '待确认原因', '建议处理', '时间周期', '采集日期', '国家/地区', '货币', '品类', '品牌', '型号', '型号规格', '平台', '平台成交价', '汇率']
    return xlsx_io.write_xlsx(cols, list(review_rows), '待人工确认清单')


def export_errors_xlsx(error_rows, data_cols=None):
    base_cols = list(data_cols or PRICE_STD_COLUMNS)
    cols = ['原始行号', '错误原因', '建议值', '建议字段'] + [c for c in base_cols if c not in ('原始行号', '错误原因', '建议值', '建议字段')]
    return xlsx_io.write_xlsx(cols, list(error_rows), '校验未通过行清单')


AGENT_MAPPING_COLUMNS = [
    '产业', '品牌', '原始型号', '原始型号规格',
    '标准品牌', '标准型号', '系列',
    *tables.CONFIG_COLS, '颜色',
    '确认新增型号', '备注',
]


def collect_spec_anomalies(cleaned_with_line, raw_by_line, entity_check):
    """按 (产业, 品牌, 原始型号, 原始型号规格) 去重归类疑似拆解不完全或待确认型号样本，供人审与 Agent 导出。"""
    sim_models = {
        (x.get('industry', ''), x.get('brand', ''), x.get('rawModel', '')): [
            c.get('model', '') for c in (x.get('candidates') or [])[:3] if c.get('model')
        ]
        for x in (entity_check.get('similarProducts') or ())
    }
    new_models = {
        (x.get('industry', ''), x.get('brand', ''), x.get('model', ''))
        for x in (entity_check.get('newProducts') or ())
    }
    grouped = {}
    for line_no, row in cleaned_with_line:
        raw_info = raw_by_line.get(line_no) or {}
        ind = (row.get('产业') or '').strip()
        brand = (row.get('品牌') or '').strip()
        parsed_model = (row.get('型号') or '').strip()
        raw_model = str(raw_info.get('rawModel') or parsed_model).strip()
        raw_spec = str(raw_info.get('rawSpec') or '').strip()
        c1 = (row.get('配置1') or '').strip()
        c2 = (row.get('配置2') or '').strip()
        net = (row.get('配置2') or '').strip() if ind in ('手机', '平板', '穿戴') else ''
        mat = (row.get('配置3') or '').strip() if ind == '穿戴' else ''
        color = (row.get('颜色') or '').strip()

        reasons = []
        cand_models = []
        mk = (ind, brand, parsed_model)
        if mk in sim_models:
            reasons.append('疑似同款需确认标准名')
            cand_models = sim_models[mk]
        elif mk in new_models:
            reasons.append('产品树未收录该型号')
        if color and (_SUSPICIOUS_COLOR_RE.search(color) or len(color) > 24):
            reasons.append('颜色含未拆尽规格字符')
        if raw_spec and not c1 and ind in ('手机', '平板'):
            reasons.append('未提取出主配置(配置1)')
        if ind == 'PC' and not c2:
            reasons.append('PC 缺少配置2')
        if not reasons:
            continue

        gk = (ind, brand, raw_model, raw_spec)
        ent = grouped.get(gk)
        if ent is None:
            ent = {
                'industry': ind,
                'brand': brand,
                'rawModel': raw_model,
                'rawSpec': raw_spec,
                'parsedModel': parsed_model,
                'config1': c1,
                'config2': c2,
                'config3': (row.get('配置3') or '').strip(),
                'config4': (row.get('配置4') or '').strip(),
                'config5': (row.get('配置5') or '').strip(),
                'net': net,
                'mat': mat,
                'color': color,
                'rowCount': 0,
                'reasons': list(reasons),
                'candidateModels': list(cand_models),
            }
            grouped[gk] = ent
        else:
            for rsn in reasons:
                if rsn not in ent['reasons']:
                    ent['reasons'].append(rsn)
            for cm in cand_models:
                if cm and cm not in ent['candidateModels']:
                    ent['candidateModels'].append(cm)
        ent['rowCount'] += 1

    return sorted(
        grouped.values(),
        key=lambda x: (-x['rowCount'], x['industry'], x['brand'], x['rawModel'], x['rawSpec']),
    )


def build_dimension_audit(cleaned_with_line, store_tables, update_mode='incremental'):
    """以入库后生效的 价格主表 视角反向体检所有保留维表（产品树 / 对标表 / 默认呈现 / 国家平台 / 时间 / 销量 / 品牌顺序）。"""
    incoming_rows = [r for _, r in cleaned_with_line]
    existing_rows = store_tables.get('价格主表') or []
    eff_rows = incoming_rows if update_mode == 'replace' else (list(existing_rows) + incoming_rows)

    eff_models_3 = set()
    eff_models_2 = set()
    eff_by_cc_model = set()
    eff_by_cc_ind_model = set()
    eff_by_cc_ind_model_cfg = set()
    eff_ind_model_cfg = set()
    eff_countries = set()
    eff_country_plats = set()
    eff_weeks = set()
    eff_country_ind_brands = defaultdict(set)

    for r in eff_rows:
        wk = (r.get('周') or '').strip()
        cc = (r.get('国家编码') or '').strip()
        ind = (r.get('产业') or '').strip()
        brand = (r.get('品牌') or '').strip()
        model = (r.get('型号') or '').strip()
        c1 = (r.get('配置1') or '').strip()
        c2 = (r.get('配置2') or '').strip()
        c3 = (r.get('配置3') or '').strip()
        c4 = (r.get('配置4') or '').strip()
        c5 = (r.get('配置5') or '').strip()
        pf = (r.get('平台') or '').strip()
        if wk:
            eff_weeks.add(wk)
        if cc:
            eff_countries.add(cc)
            if pf:
                eff_country_plats.add((cc, pf))
            if ind and brand:
                eff_country_ind_brands[(cc, ind)].add(brand)
        if brand and model:
            eff_models_3.add((ind, brand, model))
            eff_models_2.add((brand, model))
            eff_ind_model_cfg.add((ind, brand, model, c1, c2, c3, c4, c5))
            if cc:
                eff_by_cc_model.add((cc, brand, model))
                eff_by_cc_ind_model.add((cc, ind, brand, model))
                eff_by_cc_ind_model_cfg.add((cc, ind, brand, model, c1, c2, c3, c4, c5))

    tree_rows = store_tables.get('产品树') or []
    tree_models = set()
    tree_configs = set()
    for r in tree_rows:
        ind = (r.get('产业') or '').strip()
        brand = (r.get('品牌') or '').strip()
        model = (r.get('型号') or '').strip()
        config = tuple((r.get(c) or '').strip() for c in tables.CONFIG_COLS)
        if brand and model:
            tree_models.add((ind, brand, model))
            tree_configs.add((ind, brand, model, *config))

    missing_models_map = {}
    missing_configs_map = {}
    for r in incoming_rows:
        ind = (r.get('产业') or '').strip()
        brand = (r.get('品牌') or '').strip()
        model = (r.get('型号') or '').strip()
        cc = (r.get('国家编码') or '').strip()
        config = tuple((r.get(c) or '').strip() for c in tables.CONFIG_COLS)
        if not brand or not model:
            continue
        mk = (ind, brand, model)
        if mk not in tree_models:
            ent = missing_models_map.setdefault(mk, {
                'industry': ind, 'brand': brand, 'model': model, 'rowCount': 0, 'countries': set(),
            })
            ent['rowCount'] += 1
            if cc:
                ent['countries'].add(cc)
        elif any(config) and (ind, brand, model, *config) not in tree_configs:
            ck = (ind, brand, model, *config)
            ent = missing_configs_map.setdefault(ck, {
                'industry': ind, 'brand': brand, 'model': model, **{f'config{n}': v for n, v in enumerate(config, 1)}, 'rowCount': 0,
            })
            ent['rowCount'] += 1

    missing_models_list = [
        {**v, 'countries': sorted(v['countries'])[:8]}
        for v in sorted(missing_models_map.values(), key=lambda x: (-x['rowCount'], x['industry'], x['brand'], x['model']))
    ]
    missing_configs_list = sorted(
        missing_configs_map.values(),
        key=lambda x: (-x['rowCount'], x['industry'], x['brand'], x['model'], x['config1']),
    )

    orphan_tree_list = []
    if update_mode == 'replace':
        seen_orphan = set()
        for r in tree_rows:
            ind = (r.get('产业') or '').strip()
            brand = (r.get('品牌') or '').strip()
            model = (r.get('型号') or '').strip()
            if not brand or not model:
                continue
            mk = (ind, brand, model)
            if mk in seen_orphan:
                continue
            if mk not in eff_models_3:
                seen_orphan.add(mk)
                orphan_tree_list.append({'industry': ind, 'brand': brand, 'model': model})
        orphan_tree_list.sort(key=lambda x: (x['industry'], x['brand'], x['model']))

    eff_by_cc_model_cfgs = defaultdict(set)
    eff_any_model_cfgs = defaultdict(set)
    for r in eff_rows:
        cc = (r.get('国家编码') or '').strip()
        brand = (r.get('品牌') or '').strip()
        model = (r.get('型号') or '').strip()
        if brand and model:
            cfgs = tuple((r.get(c) or '').strip() for c in tables.CONFIG_COLS)
            eff_any_model_cfgs[(brand, model)].add(cfgs)
            if cc:
                eff_by_cc_model_cfgs[(cc, brand, model)].add(cfgs)

    broken_benchmarks = []
    for r in (store_tables.get('对标表') or []):
        cc = (r.get('国家') or '').strip()
        mb = (r.get('主品牌') or '').strip()
        mm = (r.get('主型号') or '').strip()
        m_cfgs = tuple((r.get('主' + c) or '').strip() for c in tables.CONFIG_COLS)
        cb = (r.get('竞品品牌') or '').strip()
        cm = (r.get('竞品型号') or '').strip()
        c_cfgs = tuple((r.get('竞品' + c) or '').strip() for c in tables.CONFIG_COLS)
        miss_sides = []
        if mb and mm:
            cands = eff_by_cc_model_cfgs.get((cc, mb, mm)) if cc else eff_any_model_cfgs.get((mb, mm))
            if not cands:
                miss_sides.append('主品缺失')
            elif not V._price_cfg_match(m_cfgs, cands):
                miss_sides.append('主品配置缺失')
        if cb and cm:
            cands = eff_by_cc_model_cfgs.get((cc, cb, cm)) if cc else eff_any_model_cfgs.get((cb, cm))
            if not cands:
                miss_sides.append('竞品缺失')
            elif not V._price_cfg_match(c_cfgs, cands):
                miss_sides.append('竞品配置缺失')
        if miss_sides:
            broken_benchmarks.append({
                'country': cc,
                'mainBrand': mb,
                'mainModel': mm,
                'compBrand': cb,
                'compModel': cm,
                'reason': '、'.join(miss_sides),
            })

    broken_pres = []
    for r in (store_tables.get('国家产业默认呈现') or []):
        cc = (r.get('国家编码') or '').strip()
        ind = (r.get('产业') or '').strip()
        mb = (r.get('主品牌') or '').strip()
        mm = (r.get('主型号') or '').strip()
        main_config = tuple((r.get('主' + c) or '').strip() for c in tables.CONFIG_COLS)
        if not mb or not mm:
            continue
        has_cfg = any(main_config)
        if cc:
            model_ok = (cc, ind, mb, mm) in eff_by_cc_ind_model
            cfg_ok = ((cc, ind, mb, mm, *main_config) in eff_by_cc_ind_model_cfg) if has_cfg else model_ok
        else:
            model_ok = (ind, mb, mm) in eff_models_3
            cfg_ok = ((ind, mb, mm, *main_config) in eff_ind_model_cfg) if has_cfg else model_ok
        if not model_ok:
            broken_pres.append({
                'country': cc, 'industry': ind, 'brand': mb, 'model': mm,
                'config': '/'.join(x for x in main_config if x),
                'reason': '生效价格主表中无该型号',
            })
        elif not cfg_ok:
            broken_pres.append({
                'country': cc, 'industry': ind, 'brand': mb, 'model': mm,
                'config': '/'.join(x for x in main_config if x),
                'reason': '默认呈现配置在价格主表中无数据',
            })

    reg_by_cc = {
        (r.get('国家编码') or '').strip().upper(): r
        for r in (store_tables.get('国家默认平台') or [])
        if (r.get('国家编码') or '').strip()
    }
    broken_plats = []
    for cc in sorted(eff_countries):
        reg = reg_by_cc.get(cc.upper())
        if not reg:
            broken_plats.append({'country': cc, 'platform': '', 'reason': '国家默认平台表未登记该国家'})
            continue
        dp = (reg.get('默认平台') or '').strip()
        if not dp:
            broken_plats.append({'country': cc, 'platform': '', 'reason': '默认平台为空'})
        elif (cc, dp) not in eff_country_plats:
            broken_plats.append({'country': cc, 'platform': dp, 'reason': '默认平台在生效价格主表中无数据'})

    known_weeks = {
        (r.get('周') or '').strip()
        for r in (store_tables.get('时间匹配') or [])
        if (r.get('周') or '').strip()
    }
    missing_weeks = sorted(w for w in eff_weeks if w and w not in known_weeks)

    sales_unmatched_map = {}
    for r in (store_tables.get('销量表') or []):
        cc = (r.get('国家') or '').strip()
        ind = (r.get('产业') or '').strip()
        brand = (r.get('品牌') or '').strip()
        model = (r.get('型号') or '').strip()
        if not cc or not brand or not model:
            continue
        if (cc, brand, model) not in eff_by_cc_model:
            ent = sales_unmatched_map.setdefault((cc, ind, brand, model), {
                'country': cc, 'industry': ind, 'brand': brand, 'model': model, 'rowCount': 0,
            })
            ent['rowCount'] += 1
    unmatched_sales = sorted(
        sales_unmatched_map.values(),
        key=lambda x: (-x['rowCount'], x['country'], x['brand'], x['model']),
    )

    configured_brands_by_key = defaultdict(set)
    for r in (store_tables.get('对比品牌配置') or []):
        cc = (r.get('国家编码') or '').strip()
        ind = (r.get('产业') or '').strip()
        for b in tables.split_brands(r.get('品牌') or ''):
            if b:
                configured_brands_by_key[(cc, ind)].add(b.upper())
    unconfigured_brands = []
    for (cc, ind), brands in sorted(eff_country_ind_brands.items()):
        allowed = configured_brands_by_key.get((cc, ind)) or configured_brands_by_key.get(('', ind)) or set()
        for b in sorted(brands):
            if tables.is_own_brand(b):
                continue
            if b.upper() not in allowed:
                unconfigured_brands.append({'country': cc, 'industry': ind, 'brand': b})

    summary = {
        'missingModelsInTree': len(missing_models_list),
        'missingConfigsInTree': len(missing_configs_list),
        'orphanModelsInTree': len(orphan_tree_list),
        'brokenBenchmarks': len(broken_benchmarks),
        'brokenDefaultPresentations': len(broken_pres),
        'brokenDefaultPlatforms': len(broken_plats),
        'missingWeeksInTime': len(missing_weeks),
        'unmatchedSalesModels': len(unmatched_sales),
        'unconfiguredBrands': len(unconfigured_brands),
    }
    summary['totalIssues'] = sum(summary.values())
    return {
        'compatible': summary['totalIssues'] == 0,
        'updateMode': update_mode,
        'summary': summary,
        'missingModelsInTree': missing_models_list[:50],
        'missingConfigsInTree': missing_configs_list[:50],
        'orphanModelsInTree': orphan_tree_list[:50],
        'brokenBenchmarks': broken_benchmarks[:50],
        'brokenDefaultPresentations': broken_pres[:50],
        'brokenDefaultPlatforms': broken_plats[:50],
        'missingWeeksInTime': missing_weeks[:50],
        'unmatchedSalesModels': unmatched_sales[:50],
        'unconfiguredBrands': unconfigured_brands[:50],
    }


def _rows_to_utf8_csv_bytes(columns, rows):
    buf = io.StringIO()
    writer = csv.writer(buf, lineterminator='\r\n')
    writer.writerow(columns)
    for r in rows:
        writer.writerow([str(r.get(c, '') or '') for c in columns])
    return buf.getvalue().encode('utf-8-sig')


def build_agent_cleaning_pack_zip(cleaned, store_tables, val_errors=None):
    """产出可发给外部 Agent 的轻量化清洗任务包（提示词 + 去重异常样本 + 跨表体检 + 参考字典）。"""
    anomalies = cleaned.get('specAnomalies') or []
    dim_audit = cleaned.get('dimensionAudit') or {}
    dim_summary = dim_audit.get('summary') or {}
    inc = cleaned.get('incrementalSummary') or {}
    update_mode = cleaned.get('updateMode') or 'incremental'

    sample_cols = [
        '产业', '品牌', '原始型号', '原始型号规格', '命中行数', '问题原因', '系统候选建议',
        '当前拆解型号', '当前配置1', '当前配置2', '当前配置3', '当前配置4', '当前配置5', '当前颜色',
    ]
    sample_rows = [
        {
            '产业': a.get('industry', ''),
            '品牌': a.get('brand', ''),
            '原始型号': a.get('rawModel', ''),
            '原始型号规格': a.get('rawSpec', ''),
            '命中行数': str(a.get('rowCount', 0)),
            '问题原因': '；'.join(a.get('reasons') or ()),
            '系统候选建议': ' | '.join(a.get('candidateModels') or ()),
            '当前拆解型号': a.get('parsedModel', ''),
            '当前配置1': a.get('config1', ''),
            '当前配置2': a.get('config2', ''),
            '当前配置3': a.get('config3', ''),
            '当前配置4': a.get('config4', ''),
            '当前配置5': a.get('config5', ''),
            '当前颜色': a.get('color', ''),
        }
        for a in anomalies
    ]

    seen_review_keys = {
        (a.get('industry', ''), a.get('brand', ''), a.get('rawModel', ''), a.get('rawSpec', ''))
        for a in anomalies
    }
    for rv in (cleaned.get('reviewRows') or ()):
        rv_ind = rv.get('规范产业') or _normalize_industry(rv.get('品类', ''))
        rv_raw_m = rv.get('原始型号') or rv.get('型号', '')
        k = (rv_ind, rv.get('品牌', ''), rv_raw_m, rv.get('型号规格', ''))
        if k in seen_review_keys:
            continue
        seen_review_keys.add(k)
        sample_rows.append({
            '产业': rv_ind,
            '品牌': rv.get('品牌', ''),
            '原始型号': rv_raw_m,
            '原始型号规格': rv.get('型号规格', ''),
            '命中行数': '1+',
            '问题原因': rv.get('待确认原因', '待人工确认'),
            '系统候选建议': rv.get('建议处理', ''),
            '当前拆解型号': rv.get('型号', ''),
            '当前配置1': '',
            '当前配置2': '',
            '当前配置3': '',
            '当前配置4': '',
            '当前配置5': '',
            '当前颜色': '',
        })
        if len(sample_rows) >= 500:
            break

    audit_cols = ['检查维度', '国家', '产业', '品牌', '型号', '细节与原因']
    audit_rows = []
    for item in (dim_audit.get('missingModelsInTree') or ()):
        audit_rows.append({
            '检查维度': '产品树缺失型号',
            '国家': '、'.join(item.get('countries') or ()),
            '产业': item.get('industry', ''),
            '品牌': item.get('brand', ''),
            '型号': item.get('model', ''),
            '细节与原因': f'价格主表命中 {item.get("rowCount", 0)} 行，产品树尚未收录',
        })
    for item in (dim_audit.get('missingConfigsInTree') or ()):
        audit_rows.append({
            '检查维度': '产品树缺失配置',
            '国家': '',
            '产业': item.get('industry', ''),
            '品牌': item.get('brand', ''),
            '型号': item.get('model', ''),
            '细节与原因': ' / '.join(f'配置{i}={item.get(f"config{i}")}' for i in range(1, 6) if item.get(f'config{i}')) + f'（{item.get("rowCount", 0)} 行）',
        })
    for item in (dim_audit.get('orphanModelsInTree') or ()):
        audit_rows.append({
            '检查维度': '产品树多余型号(replace下无价格行)',
            '国家': '',
            '产业': item.get('industry', ''),
            '品牌': item.get('brand', ''),
            '型号': item.get('model', ''),
            '细节与原因': '新替换后的价格主表中无该型号价格行',
        })
    for item in (dim_audit.get('brokenBenchmarks') or ()):
        audit_rows.append({
            '检查维度': '对标表断链',
            '国家': item.get('country', ''),
            '产业': '',
            '品牌': f'{item.get("mainBrand", "")} vs {item.get("compBrand", "")}',
            '型号': f'{item.get("mainModel", "")} vs {item.get("compModel", "")}',
            '细节与原因': item.get('reason', ''),
        })
    for item in (dim_audit.get('brokenDefaultPresentations') or ()):
        audit_rows.append({
            '检查维度': '国家产业默认呈现断链',
            '国家': item.get('country', '') or '(跨国默认)',
            '产业': item.get('industry', ''),
            '品牌': item.get('brand', ''),
            '型号': item.get('model', ''),
            '细节与原因': f'{item.get("reason", "")} {item.get("config", "")}'.strip(),
        })
    for item in (dim_audit.get('brokenDefaultPlatforms') or ()):
        audit_rows.append({
            '检查维度': '国家默认平台缺口',
            '国家': item.get('country', ''),
            '产业': '',
            '品牌': '',
            '型号': '',
            '细节与原因': f'{item.get("reason", "")} {item.get("platform", "")}'.strip(),
        })
    for wk in (dim_audit.get('missingWeeksInTime') or ()):
        audit_rows.append({
            '检查维度': '时间匹配缺失周次',
            '国家': '',
            '产业': '',
            '品牌': '',
            '型号': '',
            '细节与原因': f'周次 {wk} 未在 时间匹配 中登记',
        })
    for item in (dim_audit.get('unmatchedSalesModels') or ()):
        audit_rows.append({
            '检查维度': '销量表未匹配价格主表',
            '国家': item.get('country', ''),
            '产业': item.get('industry', ''),
            '品牌': item.get('brand', ''),
            '型号': item.get('model', ''),
            '细节与原因': f'销量表 {item.get("rowCount", 0)} 行在该国新价格主表中无对应型号',
        })
    for item in (dim_audit.get('unconfiguredBrands') or ()):
        audit_rows.append({
            '检查维度': '对比品牌配置未收录',
            '国家': item.get('country', ''),
            '产业': item.get('industry', ''),
            '品牌': item.get('brand', ''),
            '型号': '',
            '细节与原因': '该国该产业竞品品牌未加入 对比品牌配置（前端将按字母序后置展示）',
        })

    tree_cols = ['产业', '品牌', '型号', '系列', '传播名', *tables.CONFIG_COLS]
    tree_ref_rows = [
        {c: (r.get(c) or '').strip() for c in tree_cols}
        for r in (store_tables.get('产品树') or ())
    ]
    country_cols = ['国家编码', '国家名', '默认平台']
    country_ref_rows = [
        {c: (r.get(c) or '').strip() for c in country_cols}
        for r in (store_tables.get('国家默认平台') or ())
    ]

    prompt_md = '\n'.join([
        '# PriceAgent 全量表清洗与主数据核对任务包',
        '',
        '## 一、当前业务背景与目标',
        f'- 写入模式：`{update_mode}`（以最新全量表清洗写入 `价格主表`，其余维表默认保留，仅在发现不兼容或缺失时补充/修正）',
        f'- 本批次统计：原始 `{cleaned.get("totalRawRows", 0):,}` 行，已清洗 `{inc.get("totalCleaned", 0):,}` 行，待核验样本 `{len(sample_rows):,}` 组，跨表维表差异 `{dim_summary.get("totalIssues", 0):,}` 项。',
        '- 请基于本压缩包内 `01`~`04` 四个去重文件进行分析（严禁编造数据），最终向用户输出两部分成果：',
        '  1. **人审确认清单**（简明列出每个需要调整的标准型号/规格拆分/跨表维表调整建议与原因，待用户拍板）；',
        '  2. **可直接回导入工具的《确认映射表.csv》**（UTF-8 BOM，严格使用下方固定表头）。',
        '',
        '## 二、价格主表的型号和五项配置',
        '1. 六个产业共用配置1至5，配置4预留。只在需要独立跟踪颜色时填配置5，采集到的普通颜色填颜色列。',
        '2. 手机在配置1填写内存与存储，配置2可填 4G 或 5G。未注明网络时留空。',
        '3. 平板的英寸尺寸计入型号，配置1为内存与存储，配置2为 WiFi 或蜂窝，配置3可填柔光屏或纳米玻璃。',
        '4. 穿戴在配置1填表盘尺寸，配置2填蓝牙或 LTE，配置3填材质。',
        '5. PC 的配置1为内存与存储，配置2为处理器。音频和 IoT 的配置1至4留空。',
        '6. **中国区京东口径**：国家编码 `CN`、国家名 `中国`、区域 `中国区`、币种 `CNY`（自动兼容源表 `RMB/人民币/¥`）、平台 `京东`（或 `JD`），支持增量更新或整表替换一键自动登记。',
        '',
        '## 三、压缩包文件说明',
        '- `01-待处理型号与规格样本.csv`：已按 `(产业, 品牌, 原始型号, 原始型号规格)` 去重后的待确认与疑难拆解样本；',
        '- `02-跨表维表差异体检.csv`：用新价格主表与现网 `产品树 / 对标表 / 国家产业默认呈现 / 国家默认平台 / 时间匹配 / 销量表 / 对比品牌配置` 交叉核对发现的缺口/断链；',
        '- `03-现网产品树参考.csv`：当前系统的产品树标准型号、系列、传播名和配置1至5；',
        '- `04-国家与默认平台参考.csv`：当前系统的国家编码与默认平台名录。',
        '',
        '## 四、输出要求：《确认映射表.csv》表头与填写规范',
        f'- 必须包含以下 {len(AGENT_MAPPING_COLUMNS)} 列（顺位可任意，列名精确匹配）：`{", ".join(AGENT_MAPPING_COLUMNS)}`',
        '- 按行填写说明：',
        '  - **只针对具体 `(原始型号, 原始型号规格)` 指定拆分结果**：填写 `产业 / 品牌 / 原始型号 / 原始型号规格`，并填入修正后的 `标准品牌 / 标准型号 / 系列 / 配置1 / 配置2 / 配置3 / 配置4 / 配置5 / 颜色`；若要把某字段显式置空（例如清掉误拆进颜色里的字样），请填写 `-`（留空则表示沿用系统自动拆解值）；',
        '  - **全规格统一改型号名**：把 `原始型号规格` 留空，只填 `原始型号` + `标准型号`；',
        '  - **确认新入库型号**：把 `确认新增型号` 填为 `是`，并尽量补全 `系列`。',
        '',
    ])

    buf = io.BytesIO()
    with zipfile.ZipFile(buf, 'w', compression=zipfile.ZIP_DEFLATED, compresslevel=6) as zf:
        zf.writestr('PROMPT-给Agent的清洗指令.md', prompt_md.encode('utf-8-sig'))
        zf.writestr('01-待处理型号与规格样本.csv', _rows_to_utf8_csv_bytes(sample_cols, sample_rows))
        zf.writestr('02-跨表维表差异体检.csv', _rows_to_utf8_csv_bytes(audit_cols, audit_rows))
        zf.writestr('03-现网产品树参考.csv', _rows_to_utf8_csv_bytes(tree_cols, tree_ref_rows))
        zf.writestr('04-国家与默认平台参考.csv', _rows_to_utf8_csv_bytes(country_cols, country_ref_rows))
    return buf.getvalue()


_MAPPING_HEADER_ALIASES = {
    '产业': '产业', '规范产业': '产业', '品类': '产业', 'industry': '产业',
    '品牌': '品牌', '规范品牌': '品牌', '原始品牌': '品牌', 'brand': '品牌',
    '原始型号': '原始型号', '型号': '原始型号', 'rawmodel': '原始型号', 'model': '原始型号',
    '原始型号规格': '原始型号规格', '型号规格': '原始型号规格', '规格': '原始型号规格', 'rawspec': '原始型号规格', 'colorsize': '原始型号规格',
    '标准品牌': '标准品牌', '目标品牌': '标准品牌', 'standardbrand': '标准品牌',
    '标准型号': '标准型号', '目标型号': '标准型号', 'standardmodel': '标准型号',
    '系列': '系列', '所属系列': '系列', '产品系列': '系列', 'series': '系列',
    '配置1': '配置1', 'config1': '配置1',
    '配置2': '配置2', 'config2': '配置2',
    '配置3': '配置3', 'config3': '配置3',
    '配置4': '配置4', 'config4': '配置4',
    '配置5': '配置5', 'config5': '配置5', '特殊颜色': '配置5',
    '网络制式': '网络制式', 'net': '网络制式', 'network': '网络制式',
    '材质': '材质', 'mat': '材质',
    '颜色': '颜色', 'color': '颜色',
    '确认新增型号': '确认新增型号', '确认新增产品': '确认新增型号', '新增型号': '确认新增型号', '新增产品': '确认新增型号', 'isnew': '确认新增型号', 'confirmnew': '确认新增型号',
}


def parse_confirmation_mapping(raw_bytes, known_brands=None):
    """解析人审/Agent 返回的《确认映射表》（CSV/XLSX）为可并入 RawCleanDecisions 的结构。"""
    if xlsx_io.is_xlsx(raw_bytes):
        cols, rows = xlsx_io.read_xlsx(raw_bytes)
    else:
        cols, numbered, _ = _read_csv_raw(raw_bytes)
        rows = [r for _, r in numbered]
    if not cols:
        raise ValueError('确认映射表为空或缺少表头')

    col_lookup = {}
    for c in cols:
        sc = str(c or '').strip()
        if not sc:
            continue
        nk_c = re.sub(r'[\s_\-]+', '', sc.lower())
        canonical = _MAPPING_HEADER_ALIASES.get(sc) or _MAPPING_HEADER_ALIASES.get(nk_c)
        if canonical and canonical not in col_lookup:
            col_lookup[canonical] = sc

    if '原始型号' not in col_lookup and '标准型号' not in col_lookup:
        raise ValueError('表头至少需要包含「原始型号」或「标准型号」列')

    def g(r, canon):
        src = col_lookup.get(canon)
        return _clean_cell_val(r.get(src)) if src else ''

    model_map = {}
    spec_map = {}
    series_map = {}
    confirmed_new = []
    seen_new = set()
    warnings = []
    applied_rows = 0

    for idx, r in enumerate(rows, start=2):
        ind = _normalize_industry(g(r, '产业'))
        brand = normalize_brand_alias(g(r, '品牌'), known_brands)
        raw_model = g(r, '原始型号')
        raw_spec = g(r, '原始型号规格')
        explicit_std_brand = normalize_brand_alias(g(r, '标准品牌'), known_brands)
        std_brand = explicit_std_brand or brand
        explicit_std_model = g(r, '标准型号')
        std_model = explicit_std_model or raw_model
        series = g(r, '系列')
        explicit = {key: g(r, key) for key in (*tables.CONFIG_COLS, *tables.LEGACY_SPEC_ALIASES) if key in col_lookup}
        try:
            cfg = tables.migrate_config_row({'产业': ind, **explicit}, legacy_pc='配置5' not in col_lookup)
        except ValueError as exc:
            raise ValueError(f'确认映射表第 {idx} 行，{exc}') from exc
        if cfg.get('配置4') not in (None, '', '-', '(清空)'):
            raise ValueError(f'确认映射表第 {idx} 行，配置4为预留列，请留空')
        color = g(r, '颜色')
        confirm_new_raw = g(r, '确认新增型号').lower()
        is_new = confirm_new_raw in ('是', '1', 'true', 'yes', 'y')

        if not raw_model and not explicit_std_model:
            continue
        if not brand and not std_brand:
            warnings.append(f'第 {idx} 行缺少品牌，已跳过')
            continue

        row_applied = False
        has_spec_fields = bool(color or any(cfg.get(c) for c in tables.CONFIG_COLS))
        has_model_rename = bool(raw_model and explicit_std_model and (explicit_std_model != raw_model or std_brand != brand))
        if raw_spec and (has_spec_fields or has_model_rename or bool(explicit_std_brand and explicit_std_brand != brand)):
            s_key = f'{ind}|{brand}|{raw_model}|{raw_spec}' if ind else f'{brand}|{raw_model}|{raw_spec}'
            entry = {}
            if explicit_std_brand:
                entry['brand'] = explicit_std_brand
            if explicit_std_model:
                entry['model'] = explicit_std_model
            for n, col in enumerate(tables.CONFIG_COLS, 1):
                if cfg.get(col):
                    entry[f'config{n}'] = cfg[col]
            if color:
                entry['color'] = color
            if entry:
                spec_map[s_key] = entry
                row_applied = True
        elif has_model_rename or (raw_model and explicit_std_brand and explicit_std_brand != brand):
            m_key = f'{ind}|{brand}|{raw_model}' if ind else f'{brand}|{raw_model}'
            model_map[m_key] = {'brand': std_brand, 'model': std_model}
            row_applied = True

        target_model = std_model or raw_model
        target_brand = std_brand or brand
        if series and target_model:
            sr_key = f'{ind}|{target_brand}|{target_model}' if ind else f'{target_brand}|{target_model}'
            series_map[sr_key] = series
            row_applied = True
        if is_new and target_model:
            nk_new = f'{ind}|{target_brand}|{target_model}' if ind else f'{target_brand}|{target_model}'
            if nk_new not in seen_new:
                seen_new.add(nk_new)
                confirmed_new.append(nk_new)
            row_applied = True
        if row_applied:
            applied_rows += 1

    return {
        'modelMap': model_map,
        'specMap': spec_map,
        'seriesMap': series_map,
        'confirmedNewProducts': confirmed_new,
        'rowCount': len(rows),
        'appliedRows': applied_rows,
        'warnings': warnings[:30],
    }
