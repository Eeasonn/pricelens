# ============================================================
# 国家运营工作台域引擎（2026-12-17 加固版）：
# - 采前维护（产品与链接）：围绕「链接运营表」提供按 国家 × 产业 的树形（品牌 → 系列 → 型号 → 平台）视图、
#   自然业务列映射（严禁对运营暴露 配置1~5 与底层行ID）、公共产品树加品、提议新增型号/粒度、一国一表导入导出。
# - 采后确认（独立解耦页）：围绕「采后确认表」承接周度采集异常（需换链 / 缺货 / 异常价），
#   与采前链接表按精确 SKU 1:1 匹配「上周采后提示」；回填新链 / 标为不售时在同一事务内原子同步「链接运营表」。
# - 并发与性能：全读写在 store.lock / _publish_lock 下执行，支持 If-Match 乐观并发锁，
#   产品元信息与国家平台索引按表摘要缓存（热读 <5ms）；全模块纯标准库，CSV 与 MySQL 双引擎共用事务提交。
# ============================================================
import csv
import hashlib
import io
import json
import os
import re
import uuid
import zipfile
from collections import Counter, defaultdict
from datetime import date, datetime, timedelta
from decimal import Decimal, InvalidOperation
from urllib.parse import urlsplit

import iso_countries
import maintenance_reconcile as reconciliation
import pack_builder
import tables as T
import validate as V
import xlsx_io
from store import WriteRejected

BARE_URL_RE = re.compile(r'^(?:www\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)+/\S+$', re.I)
WEEK_EXTRACT_RE = re.compile(r'(?<![0-9])(20[0-9]{2})[-_]?W([0-9]{1,2})(?![0-9])', re.I)
DATE_YMD_RE = re.compile(r'(?<![0-9])(20[0-9]{2})[-/.]([0-9]{1,2})[-/.]([0-9]{1,2})(?![0-9])')
# 4G / 5G 是网络标识。4GB+128GB 中的 4GB 则是内存。先识别整对，再取独立存储。
_MEM_PAIR = (
    r'(?![45]\s*G\s*\+)(?:RAM\s*)?[0-9]{1,2}\s*(?:GB?)?\s*(?:RAM\s*)?\+\s*(?:ROM\s*)?[0-9]{1,4}\s*(?:[GT]B?)?(?:\s*ROM)?'
    r'|(?:RAM\s*)?[0-9]{1,2}\s*GB\s*(?:RAM\s*)?/\s*(?:ROM\s*)?[0-9]{1,4}\s*[GT]B(?:\s*ROM)?'
    r'|ROM\s*[0-9]{1,4}\s*[GT]B?\s*\+\s*RAM\s*[0-9]{1,2}\s*GB?'
)
_MEM_SINGLE = r'(?:[0-9]{2,4}\s*GB?|[0-9]{1,2}\s*TB?)'
MEMSTORE_TOKEN_RE = re.compile(r'(?<![a-z0-9.])(' + _MEM_PAIR + '|' + _MEM_SINGLE + r')(?![a-z0-9])', re.I)
_NETWORK_TOKEN_RE = re.compile(r'(?<![a-z0-9])([45]g|lte|e-?sim|sim|cellular)(?![a-z0-9])', re.I)
DIAL_TOKEN_RE = re.compile(r'\b([345][0-9]\s*mm)\b', re.I)
NA_CELL_TOKENS = frozenset({'无售', '不售', '该渠道无售', '该渠道不售', '国家不需要', 'dne', '0', '无'})

# 业务自然列定义（底表固定写入 V2.1 配置1..配置5，运营前端只看到自然列名）
INDUSTRY_COLUMN_SPECS = {
    '手机': [
        {'slot': '配置1', 'key': 'c1', 'label': 'ROM+RAM', 'required': True, 'freeText': False,
         'presets': ['4+64GB', '4+128GB', '6+128GB', '8+128GB', '8+256GB', '8+512GB', '12+256GB', '12+512GB', '16+512GB', '16+1TB']},
        {'slot': '配置2', 'key': 'c2', 'label': '网络制式', 'required': False, 'freeText': False,
         'presets': ['4G', '5G']},
        {'slot': '配置5', 'key': 'c5', 'label': '颜色', 'required': False, 'freeText': True, 'presets': []},
    ],
    '平板': [
        {'slot': '配置1', 'key': 'c1', 'label': 'ROM+RAM', 'required': True, 'freeText': False,
         'presets': ['4+64GB', '4+128GB', '6+128GB', '8+128GB', '8+256GB', '12+256GB', '12+512GB', '16+512GB', '16+1TB']},
        {'slot': '配置2', 'key': 'c2', 'label': '网络制式', 'required': False, 'freeText': False,
         'presets': ['WiFi', '蜂窝']},
        {'slot': '配置3', 'key': 'c3', 'label': '屏幕工艺', 'required': False, 'freeText': False,
         'presets': ['柔光屏', '纳米玻璃']},
        {'slot': '配置5', 'key': 'c5', 'label': '颜色', 'required': False, 'freeText': True, 'presets': []},
    ],
    '穿戴': [
        {'slot': '配置1', 'key': 'c1', 'label': '表盘大小', 'required': False, 'freeText': False,
         'presets': ['38mm', '40mm', '41mm', '42mm', '43mm', '44mm', '45mm', '46mm', '47mm', '48mm', '49mm']},
        {'slot': '配置2', 'key': 'c2', 'label': '网络制式', 'required': False, 'freeText': False,
         'presets': ['蓝牙', 'LTE']},
        {'slot': '配置3', 'key': 'c3', 'label': '材质', 'required': False, 'freeText': False,
         'presets': ['aluminium', 'titanium', 'stainless steel', 'ceramic', 'polymer', 'silicone', '氟橡胶']},
        {'slot': '配置5', 'key': 'c5', 'label': '颜色', 'required': False, 'freeText': True, 'presets': []},
    ],
    '音频': [
        {'slot': '配置5', 'key': 'c5', 'label': '颜色', 'required': False, 'freeText': True, 'presets': []},
    ],
    'PC': [
        {'slot': '配置1', 'key': 'c1', 'label': 'ROM+RAM', 'required': True, 'freeText': False,
         'presets': ['8+256GB', '8+512GB', '16+256GB', '16+512GB', '16+1TB', '24+1TB', '32+1TB', '32+2TB']},
        {'slot': '配置2', 'key': 'c2', 'label': 'CPU/GPU', 'required': True, 'freeText': True, 'presets': []},
        {'slot': '配置5', 'key': 'c5', 'label': '颜色', 'required': False, 'freeText': True, 'presets': []},
    ],
    'IoT': [
        {'slot': '配置5', 'key': 'c5', 'label': '颜色', 'required': False, 'freeText': True, 'presets': []},
    ],
}

SHOP_OPTIONS = ('', '1P', '3P', '独立站')

_CATEGORY_ALIASES = {
    'phone': '手机', 'phones': '手机', 'smartphone': '手机', 'smartphones': '手机', 'mobile': '手机', '手机': '手机', '手机清单': '手机',
    'tablet': '平板', 'tablets': '平板', 'pad': '平板', '平板': '平板', '平板清单': '平板',
    'wearable': '穿戴', 'wearables': '穿戴', 'watch': '穿戴', 'band': '穿戴', 'smartwatch': '穿戴', '穿戴': '穿戴', '穿戴清单': '穿戴',
    'audio': '音频', 'earbuds': '音频', 'tws': '音频', 'headphone': '音频', 'headphones': '音频', '音频': '音频', '音频清单': '音频',
    'pc': 'PC', 'laptop': 'PC', 'laptops': 'PC', 'notebook': 'PC', 'computer': 'PC', '电脑': 'PC', '笔记本': 'PC', 'pc清单': 'PC',
    'iot': 'IoT', 'router': 'IoT', 'routers': 'IoT', 'wifi': 'IoT', 'iot清单': 'IoT',
}

_COUNTRY_EXTRA_NAMES = {
    'russia': 'RU', 'r国': 'RU', '俄罗斯': 'RU',
    'malaysia': 'MY', '马来西亚': 'MY',
    'saudi arabia': 'SA', 'saudi': 'SA', 'ksa': 'SA', '沙特': 'SA', '沙特阿拉伯': 'SA',
    'uae': 'AE', 'united arab emirates': 'AE', '阿联酋': 'AE',
    'brazil': 'BR', '巴西': 'BR',
    'argentina': 'AR', '阿根廷': 'AR',
    'chile': 'CL', '智利': 'CL',
    'colombia': 'CO', '哥伦比亚': 'CO',
    'peru': 'PE', '秘鲁': 'PE',
    'mexico': 'MX', '墨西哥': 'MX',
    'south africa': 'ZA', '南非': 'ZA',
    'indonesia': 'ID', '印尼': 'ID', '印度尼西亚': 'ID',
    'thailand': 'TH', '泰国': 'TH',
    'philippines': 'PH', '菲律宾': 'PH',
    'vietnam': 'VN', '越南': 'VN',
    'singapore': 'SG', '新加坡': 'SG',
    'japan': 'JP', '日本': 'JP',
    'poland': 'PL', '波兰': 'PL',
    'germany': 'DE', '德国': 'DE',
    'france': 'FR', '法国': 'FR',
    'spain': 'ES', '西班牙': 'ES',
    'italy': 'IT', '意大利': 'IT',
    'uk': 'GB', 'united kingdom': 'GB', '英国': 'GB',
    'turkey': 'TR', 'turkiye': 'TR', 'türkiye': 'TR', '土耳其': 'TR',
    'egypt': 'EG', '埃及': 'EG',
    'china': 'CN', '中国': 'CN',
}

_TECH_SKIP_ISSUES = (
    'missing_screenshot',
    'missing screenshot',
    'phase1补采截图',
    'screenshot_missing',
)

_BRAND_PRIORITY = {'HUAWEI': 0, 'APPLE': 1, 'SAMSUNG': 2, 'HONOR': 3, 'XIAOMI': 4, 'OPPO': 5, 'VIVO': 6}


def _now_str():
    return datetime.now().strftime('%Y-%m-%d %H:%M:%S')


def _norm_tok(s):
    return str(s or '').strip().lower()


def _brand_sort_key(brand):
    u = str(brand or '').strip().upper()
    return (_BRAND_PRIORITY.get(u, 99), u)


def _safe_http_url(raw):
    """仅保留合法 http:// 或 https:// 链接（兼容漏写协议头的常见域名 URL），杜绝 javascript: 等非法协议入库。"""
    s = str(raw or '').strip()
    if not s:
        return ''
    return T.product_http_url(f'https://{s}' if BARE_URL_RE.fullmatch(s) else s)


def _normalize_memstore_token(raw):
    s = re.sub(r'\s+', '', str(raw or '').strip()).upper()
    if re.match(r'^[45]G[+/]', s):
        return s  # 4G、5G 不能当成内存，组合文本交给原始规格解析。
    reverse = re.fullmatch(r'ROM(\d{1,4}[GT]B?)\+RAM(\d{1,2})GB?', s)
    if reverse:
        return V.normalize_memstore(f'{reverse[2]}+{reverse[1]}')
    pair = re.fullmatch(r'(?:RAM)?(\d{1,2})(?:GB?)?(?:RAM)?[+/](?:ROM)?(\d{1,4})([GT]B?)?(?:ROM)?', s)
    if pair and (pair[3] or int(pair[2]) >= 32):
        return V.normalize_memstore(f'{pair[1]}+{pair[2]}{pair[3] or "GB"}')
    return V.normalize_memstore(s)


def _memstore_match(text):
    # 机型、屏幕尺寸、网络和少量独立 RAM 都不能挤掉后面完整的容量对。
    single = None
    for match in MEMSTORE_TOKEN_RE.finditer(text):
        spec = _normalize_memstore_token(match[1])
        if not V.MEMSTORE_RE.fullmatch(spec):
            continue
        if '+' in spec:
            return match
        if single is None and (spec.endswith('TB') or int(spec[:-2]) >= 32):
            single = match
    return single


def _extract_memstore(text):
    match = _memstore_match(str(text or ''))
    return _normalize_memstore_token(match[1]) if match else ''


def _slot_label_map(industry):
    specs = INDUSTRY_COLUMN_SPECS.get(industry) or []
    mp = {sp['slot']: sp['label'] for sp in specs}
    for c in T.CONFIG_COLS:
        mp.setdefault(c, '规格字段')
    return mp


def _humanize_reason(reason, industry, row=None):
    """将底层校验文案中的 配置1..5 与行ID 翻译为运营自然语言（严禁向运营暴露底层字段名与行ID）。"""
    text = str(reason or '')
    slot_map = _slot_label_map(industry)
    for slot, label in slot_map.items():
        text = text.replace(f'「{slot}」', f'「{label}」').replace(slot, label)
    if '行键' in text and '重复' in text:
        if row:
            md = (row.get('型号') or '').strip()
            plat = (row.get('平台') or '').strip()
            spec = format_spec_text(industry, row)
            return f'「{md} · {spec} · {plat}」已存在，请直接编辑原行或先删除重复行'
        return '该产品规格与平台组合已存在，请直接编辑原行或先删除重复行'
    return re.sub(r'[A-Z][0-9]{7,12}', '已有记录', text)


def normalize_industry(raw, fallback=''):
    s = str(raw or '').strip()
    if not s:
        return fallback
    if s in T.INDUSTRIES:
        return s
    hit = _CATEGORY_ALIASES.get(s.lower())
    if hit:
        return hit
    low = s.lower()
    for k, v in _CATEGORY_ALIASES.items():
        if k in low:
            return v
    return fallback


def normalize_country(raw, store, fallback=''):
    s = str(raw or '').strip()
    if not s:
        return fallback
    up = s.upper()
    for r in (store.tables.get('国家默认平台') or ()):
        cc = (r.get('国家编码') or '').strip().upper()
        cn = (r.get('国家名') or '').strip()
        if cc == up or cn == s:
            return cc
    hit = _COUNTRY_EXTRA_NAMES.get(s.lower())
    if hit:
        return hit
    rec = iso_countries.resolve_iso_country(s)
    if rec:
        return rec['code']
    if re.fullmatch(r'[A-Z]{2,4}', up):
        return up
    return fallback


def normalize_week(raw, fallback=''):
    s = str(raw or '').strip()
    if not s:
        return fallback
    m = WEEK_EXTRACT_RE.search(s) or re.fullmatch(r'(20[0-9]{2})([0-9]{2})', s)
    if m:
        week = f'{m[1]}W{int(m[2]):02d}'
        return week if V.iso_week_bounds(week) else ''
    dm = DATE_YMD_RE.search(s)
    if dm:
        try:
            d = date(int(dm.group(1)), int(dm.group(2)), int(dm.group(3)))
            iy, iw, _ = d.isocalendar()
            return f'{iy:04d}W{iw:02d}'
        except ValueError:
            pass
    return ''


def format_spec_text(industry, row):
    """按产业自然列拼接人类可读规格串（严禁暴露 配置1..5）。"""
    specs = INDUSTRY_COLUMN_SPECS.get(industry) or []
    parts = []
    for sp in specs:
        v = (row.get(sp['slot']) or '').strip()
        if v:
            parts.append(v)
    if not parts:
        for c in T.CONFIG_COLS:
            v = (row.get(c) or '').strip()
            if v:
                parts.append(v)
    option, number = T.link_details(row)
    if option:
        parts.append(option)
    if number:
        parts.append(f'链接 {number}')
    return ' / '.join(parts) if parts else '默认规格'


_NON_COLOR_TOKENS = {
    '4g', '5g', 'lte', 'wifi', 'wi-fi', 'wlan', 'cellular', 'sim', 'esim', 'e-sim', 'gps', 'bt', 'bluetooth',
    '蜂窝', '蓝牙', '柔光屏', '柔光', '纳米玻璃', 'papermatte', 'nano', 'nanotexture', 'nano-texture',
    'global', 'edition', 'standard', 'aluminium', 'aluminum', 'titanium', 'stainless steel', 'stainless',
    'ceramic', 'polymer', 'silicone', 'fluoroelastomer', '氟橡胶', '钛', '陶瓷', '不锈钢', '铝',
}
_PC_CHIP_RE = re.compile(
    r'\b(rtx|gtx|radeon|iris|uhd|arc|geforce|quadro|core|ultra\s*[579]|ryzen|intel|amd|snapdragon|apple\s*m\d|m[1-5]\s*(pro|max|ultra)?|i[3579][-\s]?\d|celeron|pentium|athlon|xeon|cpu|gpu|ddr\d|ssd|oled|fhd|qhd)\b',
    re.I,
)


def _is_export_color_segment(seg):
    s = (seg or '').strip()
    if not s or len(s) > 24 or s in ('—', '-', '默认规格'):
        return False
    low = s.lower()
    if low in _NON_COLOR_TOKENS:
        return False
    if MEMSTORE_TOKEN_RE.fullmatch(s) or DIAL_TOKEN_RE.fullmatch(s):
        return False
    if any(tok in low for tok in ('papermatte', 'cellular', 'nanotexture', 'nano-texture', 'wifi', 'wi-fi', 'bluetooth', 'esim', 'e-sim', 'fluoroelastomer')):
        return False
    if _PC_CHIP_RE.search(s):
        return False
    return True


_PC_LABELED = re.compile(
    r'([^|]+?)\s*\|\s*RAM\s*[:：]\s*([1-9]\d?)\s*(?:GB)?\s*\|\s*'
    r'STO\s*[:：]\s*([1-9]\d{0,3})\s*(GB|TB)?', re.I)


def _pc_unlabeled_slots(s):
    m = _memstore_match(s)
    if not m:
        return '', s
    return _normalize_memstore_token(m[1]), (s[:m.start()] + ' ' + s[m.end():]).strip(' /|,·-')


def parse_sku_into_slots(industry, raw_sku, from_export=False):
    """把采集/一国一表/导出规格串拆入 V2.1 配置1..5（爬虫原始串与导出无损回环严格解耦，P1-4）。
    V2.1 槽位：手机 c1=ROM+RAM, c2=网络制式, c5=颜色；平板 c1=ROM+RAM, c2=网络制式, c3=屏幕工艺, c5=颜色；
    穿戴 c1=表盘大小, c2=网络制式, c3=材质, c5=颜色；PC c1=ROM+RAM, c2=CPU/GPU, c5=颜色；音频/IoT c5=颜色；c4=预留。"""
    out = {'配置1': '', '配置2': '', '配置3': '', '配置4': '', '配置5': ''}
    s = str(raw_sku or '').strip()
    if not s or s.lower() in ('-', '—', 'none', 'null', 'n/a', 'na', '默认', 'default', '默认规格'):
        return out

    if from_export:
        segs = [seg.strip() for seg in s.split(' / ') if seg.strip() and seg.strip() not in ('—', '默认规格')]
        if not segs:
            return out
        if industry == '手机':
            rest = []
            for seg in segs:
                low = seg.lower()
                if not out['配置1'] and MEMSTORE_TOKEN_RE.fullmatch(seg):
                    out['配置1'] = _normalize_memstore_token(seg)
                elif not out['配置2'] and low in ('5g', '4g', 'lte'):
                    out['配置2'] = '5G' if low == '5g' else '4G'
                else:
                    rest.append(seg)
            if rest and _is_export_color_segment(rest[-1]):
                out['配置5'] = rest[-1]
            return out
        if industry == '平板':
            rest = []
            for seg in segs:
                low = seg.lower()
                if not out['配置1'] and MEMSTORE_TOKEN_RE.fullmatch(seg):
                    out['配置1'] = _normalize_memstore_token(seg)
                elif not out['配置2'] and low in ('wifi', 'wi-fi', 'wlan', '蜂窝', 'cellular', '4g', '5g', 'lte'):
                    out['配置2'] = 'WiFi' if low in ('wifi', 'wi-fi', 'wlan') else '蜂窝'
                elif not out['配置3'] and ('柔光' in seg or 'papermatte' in low or '纳米' in seg or 'nano' in low):
                    out['配置3'] = '柔光屏' if ('柔光' in seg or 'papermatte' in low) else '纳米玻璃'
                else:
                    rest.append(seg)
            if rest and _is_export_color_segment(rest[-1]):
                out['配置5'] = rest[-1]
            return out
        if industry == '穿戴':
            rest = []
            for seg in segs:
                low = seg.lower()
                dm = DIAL_TOKEN_RE.fullmatch(seg)
                if not out['配置1'] and dm:
                    out['配置1'] = re.sub(r'\s+', '', dm.group(1).lower())
                    continue
                if not out['配置2'] and low in ('lte', 'esim', 'e-sim', 'cellular', '4g', '5g', '蜂窝', 'gps', 'bt', 'bluetooth', '蓝牙', 'wifi'):
                    out['配置2'] = 'LTE' if low in ('lte', 'esim', 'e-sim', 'cellular', '4g', '5g', '蜂窝') else '蓝牙'
                    continue
                mat_hit = None
                for mat_tok, mat_val in (
                    ('titanium', 'titanium'), ('钛', 'titanium'),
                    ('ceramic', 'ceramic'), ('陶瓷', 'ceramic'),
                    ('stainless', 'stainless steel'), ('不锈钢', 'stainless steel'),
                    ('aluminium', 'aluminium'), ('aluminum', 'aluminium'), ('铝', 'aluminium'),
                    ('polymer', 'polymer'), ('silicone', 'silicone'), ('fluoroelastomer', '氟橡胶'), ('氟橡胶', '氟橡胶'),
                ):
                    if mat_tok in low:
                        mat_hit = mat_val
                        break
                if not out['配置3'] and mat_hit:
                    out['配置3'] = mat_hit
                    continue
                rest.append(seg)
            if rest and _is_export_color_segment(rest[-1]):
                out['配置5'] = rest[-1]
            return out
        if industry == 'PC':
            rem = []
            for seg in segs:
                if not out['配置1'] and MEMSTORE_TOKEN_RE.fullmatch(seg):
                    out['配置1'] = _normalize_memstore_token(seg)
                else:
                    rem.append(seg)
            if len(rem) >= 2 and _is_export_color_segment(rem[-1]):
                out['配置2'] = ' / '.join(rem[:-1])
                out['配置5'] = rem[-1]
            elif rem:
                out['配置2'] = ' / '.join(rem)
            return out
        if industry in ('音频', 'IoT'):
            if _is_export_color_segment(s):
                out['配置5'] = s
            return out
        return out

    # 爬虫原始串模式：只提炼高置信度规格字段，绝不把 PaperMatte / Cellular / GPU 型号误判进颜色槽位
    if industry in ('手机', '平板'):
        match = _memstore_match(s)
        if match:
            out['配置1'] = _normalize_memstore_token(match[1])
            s = s[:match.start()] + ' ' + s[match.end():]
        low = s.lower()
        networks = set(_NETWORK_TOKEN_RE.findall(low))
        if industry == '手机':
            if '5g' in networks and not networks.intersection(('4g', 'lte')):
                out['配置2'] = '5G'
            elif '5g' not in networks and networks.intersection(('4g', 'lte')):
                out['配置2'] = '4G'
        else:
            if networks or '蜂窝' in s:
                out['配置2'] = '蜂窝'
            elif re.search(r'wi[ -]?fi|wlan', low):
                out['配置2'] = 'WiFi'
            if '柔光' in s or 'papermatte' in low:
                out['配置3'] = '柔光屏'
            elif '纳米' in s or 'nano' in low:
                out['配置3'] = '纳米玻璃'
    elif industry == '穿戴':
        dm = DIAL_TOKEN_RE.search(s)
        if dm:
            out['配置1'] = re.sub(r'\s+', '', dm.group(1).lower())
        low = s.lower()
        if _NETWORK_TOKEN_RE.search(low) or '蜂窝' in s:
            out['配置2'] = 'LTE'
        elif any(tok in low for tok in ('gps', 'bt', 'bluetooth', '蓝牙', 'wifi')):
            out['配置2'] = '蓝牙'
        for mat_tok, mat_val in (
            ('titanium', 'titanium'), ('钛', 'titanium'),
            ('ceramic', 'ceramic'), ('陶瓷', 'ceramic'),
            ('stainless', 'stainless steel'), ('不锈钢', 'stainless steel'),
            ('aluminium', 'aluminium'), ('aluminum', 'aluminium'), ('铝', 'aluminium'),
            ('polymer', 'polymer'), ('silicone', 'silicone'), ('fluoroelastomer', '氟橡胶'), ('氟橡胶', '氟橡胶'),
        ):
            if mat_tok in low:
                out['配置3'] = mat_val
                break
    elif industry == 'PC':
        # 部分采集表将 CPU、内存与存储分列后拼为文本。裸数字只在有明确标签时解释。
        labeled = _PC_LABELED.fullmatch(s)
        if labeled and (labeled[4] or int(labeled[3]) >= 32):
            out['配置1'] = _normalize_memstore_token(f'{labeled[2]}+{labeled[3]}{labeled[4] or "GB"}')
            out['配置2'] = labeled[1].strip()
            return out
        out['配置1'], out['配置2'] = _pc_unlabeled_slots(s)
    return out


# ---------------- 摘要缓存（P1-9：避免每次读取全表扫描 23 万行价格表） ----------------

def _build_product_meta_index_locked(store):
    """按表摘要缓存 (industry, brand_lower, model_lower) → {series, displayName}，热读 O(1)。"""
    sig = (
        store._get_table_digest_locked('产品树'),
        store._get_table_digest_locked(T.DASHBOARD_PRICE_TABLE),
        store._get_table_digest_locked('价格主表'),
    )
    cached = getattr(store, '_ops_product_meta_cache', None)
    if cached is not None and cached[0] == sig:
        return cached[1]
    meta = {}
    for r in (store.tables.get('产品树') or ()):
        ind = (r.get('产业') or '').strip()
        br = (r.get('品牌') or '').strip()
        md = (r.get('型号') or '').strip()
        if not (ind and br and md):
            continue
        k = (ind, br.lower(), md.lower())
        cur = meta.get(k)
        ser = (r.get('系列') or '').strip()
        disp = (r.get('产品名称') or r.get('传播名') or '').strip()
        if cur is None:
            meta[k] = {'series': ser, 'displayName': disp}
        else:
            if not cur['series'] and ser:
                cur['series'] = ser
            if not cur['displayName'] and disp:
                cur['displayName'] = disp
    for tbl in (T.DASHBOARD_PRICE_TABLE, '价格主表'):
        for r in (store.tables.get(tbl) or ()):
            ind = (r.get('产业') or '').strip()
            br = (r.get('品牌') or '').strip()
            md = (r.get('型号') or '').strip()
            ser = (r.get('系列') or '').strip()
            if not (ind and br and md and ser):
                continue
            k = (ind, br.lower(), md.lower())
            if k not in meta:
                meta[k] = {'series': ser, 'displayName': ''}
            elif not meta[k]['series']:
                meta[k]['series'] = ser
    setattr(store, '_ops_product_meta_cache', (sig, meta))
    return meta


def _platforms_by_country_index_locked(store):
    """按表摘要缓存各国家平台频次排序列表，热读 O(1)。"""
    sig = (
        store._get_table_digest_locked('国家默认平台'),
        store._get_table_digest_locked('链接运营表'),
        store._get_table_digest_locked(T.DASHBOARD_PRICE_TABLE),
        store._get_table_digest_locked('价格主表'),
    )
    cached = getattr(store, '_ops_country_plats_cache', None)
    if cached is not None and cached[0] == sig:
        return cached[1]

    defaults = {}
    counts_by_cc = defaultdict(Counter)
    for r in (store.tables.get('国家默认平台') or ()):
        cc = (r.get('国家编码') or '').strip().upper()
        dp = (r.get('默认平台') or '').strip()
        if cc:
            defaults[cc] = dp
            if dp:
                counts_by_cc[cc][dp] += 1
    for r in (store.tables.get('链接运营表') or ()):
        cc = (r.get('国家') or '').strip().upper()
        p = (r.get('平台') or '').strip()
        if cc and p:
            counts_by_cc[cc][p] += 3
    for r in (store.tables.get(T.DASHBOARD_PRICE_TABLE) or store.tables.get('价格主表') or ()):
        cc = (r.get('国家编码') or '').strip().upper()
        p = (r.get('平台') or '').strip()
        if cc and p:
            counts_by_cc[cc][p] += 1

    index = {}
    for cc in set(defaults.keys()) | set(counts_by_cc.keys()):
        dp = defaults.get(cc, '')
        cnts = counts_by_cc.get(cc) or Counter()
        index[cc] = sorted(cnts.keys(), key=lambda p: (0 if p == dp else 1, -cnts[p], p.lower()))
    setattr(store, '_ops_country_plats_cache', (sig, index))
    return index


def _countries_catalog_locked(store):
    out = []
    seen = set()
    for r in (store.tables.get('国家默认平台') or ()):
        cc = (r.get('国家编码') or '').strip().upper()
        if not cc or cc in seen:
            continue
        seen.add(cc)
        out.append({
            'code': cc,
            'name': (r.get('国家名') or '').strip() or cc,
            'defaultPlatform': (r.get('默认平台') or '').strip(),
        })
    out.sort(key=lambda x: x['code'])
    return out


def _platforms_for_country_locked(store, cc):
    cc_u = (cc or '').strip().upper()
    return list(_platforms_by_country_index_locked(store).get(cc_u) or ())


# ---------------- 国家 × 产业平台列配置（data/ops-platforms.json） ----------------

def _ops_platforms_path(data_dir):
    return os.path.join(data_dir, 'ops-platforms.json')


def _load_ops_platforms(data_dir):
    path = _ops_platforms_path(data_dir)
    if not os.path.isfile(path):
        return {}
    try:
        with open(path, 'r', encoding='utf-8') as f:
            raw = json.load(f)
        if not isinstance(raw, dict):
            return {}
        out = {}
        for cc, inds in raw.items():
            if not isinstance(inds, dict):
                continue
            cc_u = str(cc or '').strip().upper()
            if not cc_u:
                continue
            out[cc_u] = {}
            for ind, plist in inds.items():
                if isinstance(plist, list):
                    cleaned = []
                    seen = set()
                    for p in plist:
                        ps = str(p or '').strip()
                        if ps and ps.lower() not in seen:
                            seen.add(ps.lower())
                            cleaned.append(ps)
                    if cleaned:
                        out[cc_u][str(ind).strip()] = cleaned
        return out
    except Exception:
        return {}


def _save_ops_platforms(data_dir, cfg):
    os.makedirs(data_dir, exist_ok=True)
    path = _ops_platforms_path(data_dir)
    tmp = f'{path}.tmp.{os.getpid()}'
    with open(tmp, 'w', encoding='utf-8') as f:
        json.dump(cfg, f, ensure_ascii=False, indent=2)
    os.replace(tmp, path)


def _register_ops_platforms_locked(store, cc, industry, platforms_to_add):
    cc_u = (cc or '').strip().upper()
    ind = (industry or '').strip()
    if not (cc_u and ind and platforms_to_add):
        return []
    cfg = _load_ops_platforms(store.data_dir)
    cur = list((cfg.get(cc_u) or {}).get(ind) or ())
    seen = {p.lower() for p in cur}
    changed = False
    for p in platforms_to_add:
        ps = str(p or '').strip()
        if ps and ps.lower() not in seen:
            seen.add(ps.lower())
            cur.append(ps)
            changed = True
    if changed:
        cfg.setdefault(cc_u, {})[ind] = cur
        _save_ops_platforms(store.data_dir, cfg)
    return cur


def _platforms_for_country_industry_locked(store, cc, industry):
    """按 国家 × 产业 返回有序平台列：优先 ops-platforms.json 配置 + 该国家该产业链接表实际平台；均为空时回退国家默认平台。"""
    cc_u = (cc or '').strip().upper()
    ind = (industry or '').strip()
    cfg = _load_ops_platforms(store.data_dir)
    configured = list((cfg.get(cc_u) or {}).get(ind) or ())
    out = []
    seen = set()
    for p in configured:
        if p and p.lower() not in seen:
            seen.add(p.lower())
            out.append(p)
    # 合并当前国家×产业链接运营表里实际出现过的平台（防止漏列）
    link_counts = Counter()
    for r in (store.tables.get('链接运营表') or ()):
        if (r.get('国家') or '').strip().upper() == cc_u and (r.get('产业') or '').strip() == ind:
            p = (r.get('平台') or '').strip()
            if p:
                link_counts[p] += 1
    for p, _ in link_counts.most_common():
        if p.lower() not in seen:
            seen.add(p.lower())
            out.append(p)
    if out:
        return out
    # 没有任何配置或链接时回退国家默认平台
    fallback = _platforms_for_country_locked(store, cc_u)
    return fallback[:1] if fallback else []


def add_ops_platform(store, payload):
    """为指定国家 × 产业新增一个平台列并持久化至 ops-platforms.json。"""
    cc_u = str(payload.get('cc') or '').strip().upper()
    ind = str(payload.get('industry') or '').strip()
    plat = str(payload.get('platform') or '').strip()
    if not cc_u:
        raise ValueError('请先选择目标国家')
    if ind not in T.INDUSTRIES:
        raise ValueError(f'未知产业：{ind}')
    if not plat or len(plat) > 40:
        raise ValueError('请填写有效的平台名称（1~40 字）')
    with store.lock:
        # 先把当前已展示的平台列固化，再追加新平台，确保列序稳定
        existing = _platforms_for_country_industry_locked(store, cc_u, ind)
        if (_is_meta_or_junk_col(plat) or re.search(r'[\r\n\t]', plat)
                or re.fullmatch(r'.+\s*·\s*(?:[2-9]|[1-9]\d+)', plat)
                or (plat.endswith(' 2') and plat[:-2].casefold() in {p.casefold() for p in existing})):
            raise ValueError('请填写实际渠道名称，每个规格只维护一个链接')
        merged = _register_ops_platforms_locked(store, cc_u, ind, existing + [plat])
        return {
            'ok': True,
            'cc': cc_u,
            'industry': ind,
            'platform': plat,
            'platforms': merged or _platforms_for_country_industry_locked(store, cc_u, ind),
        }


# ---------------- 精确 SKU 匹配键（P0-1：严禁跨型号 / 跨规格误匹配） ----------------

def _norm_slot_val(ind, slot, val):
    s = (val or '').strip()
    if slot == '配置1' and ind in ('手机', '平板', 'PC') and s:
        s = V.normalize_memstore(s)
    return s.lower()


def _unit_match_key(cc, ind, plat, brand, model, row):
    return (
        (cc or '').strip().upper(),
        (ind or '').strip(),
        _norm_tok(plat),
        _norm_tok(brand),
        _norm_tok(model),
        _norm_slot_val(ind, '配置1', row.get('配置1')),
        _norm_slot_val(ind, '配置2', row.get('配置2')),
        _norm_slot_val(ind, '配置3', row.get('配置3')),
        _norm_slot_val(ind, '配置4', row.get('配置4')),
        _norm_slot_val(ind, '配置5', row.get('配置5')),
        *T.link_detail_key(row),
    )


def _model_plat_key(cc, ind, plat, brand, model):
    return (
        (cc or '').strip().upper(),
        (ind or '').strip(),
        _norm_tok(plat),
        _norm_tok(brand),
        _norm_tok(model),
    )


def _norm_url_key(url):
    return xlsx_io.excel_url_key((url or '').strip())


def _empty_target_identity():
    return {'version': 1, 'targets': {}, 'snapshots': {}}


def _load_target_identity_locked(store):
    loader = getattr(store.storage, 'load_ops_target_identity', None)
    raw = loader() if callable(loader) else None
    doc = dict(raw) if isinstance(raw, dict) else _empty_target_identity()
    doc['version'] = 1
    doc['targets'] = dict(doc.get('targets') or {}) if isinstance(doc.get('targets'), dict) else {}
    doc['snapshots'] = dict(doc.get('snapshots') or {}) if isinstance(doc.get('snapshots'), dict) else {}
    return doc


def _save_target_identity_locked(store, doc):
    saver = getattr(store.storage, 'save_ops_target_identity', None)
    if not callable(saver):
        raise RuntimeError('当前存储不支持运营目标身份持久化')
    saver(doc)


def _target_key_from_row(row):
    option, number = T.link_details(row)
    return {
        **({'option': option} if option else {}),
        **({'linkNo': number} if number else {}),
        'cc': (row.get('国家') or row.get('cc') or '').strip().upper(),
        'industry': (row.get('产业') or row.get('industry') or '').strip(),
        'platform': (row.get('平台') or row.get('platform') or '').strip(),
        'brand': (row.get('品牌') or row.get('brand') or '').strip(),
        'model': (row.get('型号') or row.get('model') or '').strip(),
        **{f'c{i}': (row.get(f'配置{i}') or row.get(f'c{i}') or '').strip() for i in range(1, 6)},
    }


def _clean_target_key(raw):
    key = raw if isinstance(raw, dict) else {}
    out = _target_key_from_row(key)
    return {k: T.csv_text_safe(v)[:191] for k, v in out.items()}


def _target_keys_equal(left, right, exact_slots=True):
    a = _target_key_from_row(left)
    b = _target_key_from_row(right)
    if T.link_detail_key(a) != T.link_detail_key(b):
        return False
    for field in ('cc', 'industry', 'platform', 'brand', 'model'):
        if _norm_tok(a[field]) != _norm_tok(b[field]):
            return False
    for slot in range(1, 6):
        av = _norm_slot_val(a['industry'], f'配置{slot}', a[f'c{slot}'])
        bv = _norm_slot_val(b['industry'], f'配置{slot}', b[f'c{slot}'])
        if exact_slots and av != bv:
            return False
        if not exact_slots and av and bv and av != bv:
            return False
    return True


def _source_text(value, cap=400):
    text = re.sub(r'[\x00-\x08\x0b\x0c\x0e-\x1f]', '', str(value or '').strip())
    return T.csv_text_safe(text)[:cap]


def _source_key_text(value):
    return T.csv_text_safe(str(value or '').strip(' \t\r\n'))[:240]


def _source_ref(sheet, line, row_key, screenshot, batch_id, snapshot_id='', target_id='', *, url='', summary='', sku=''):
    try:
        line_no = max(0, int(line or 0))
    except (TypeError, ValueError):
        line_no = 0
    out = {
        'sheet': _source_text(sheet, 120),
        'line': line_no,
        'row_key': _source_key_text(row_key),
        'screenshot': _source_text(screenshot, 400),
        'batch_id': _source_text(batch_id, 128),
    }
    if snapshot_id:
        out['snapshot_id'] = _source_text(snapshot_id, 128)
    if target_id:
        out['target_id'] = _source_text(target_id, 128)
    address = _safe_http_url(url)
    if address:
        out['url'] = address
    if summary:
        out['summary'] = _source_text(summary, 2000)
    if sku:
        out['sku'] = _source_text(sku, 1000)
    return out


def _clean_resolution(raw):
    if not isinstance(raw, dict):
        return None
    status = str(raw.get('status') or '').strip()
    if status not in ('matched', 'unmatched', 'ambiguous', 'conflict'):
        return None
    out = {'status': status, 'reason': _source_text(raw.get('reason'), 120)}
    if raw.get('source_row_key'):
        out['source_row_key'] = _source_key_text(raw.get('source_row_key'))
    keys = raw.get('candidate_keys')
    if isinstance(keys, list):
        out['candidate_keys'] = [_clean_target_key(k) for k in keys[:100] if isinstance(k, dict)]
    return out


def _parse_source_evidence(raw):
    if isinstance(raw, dict):
        obj = raw
    else:
        text = str(raw or '').strip()
        if not text:
            return {'version': 1, 'sources': []}
        try:
            obj = json.loads(text)
        except (TypeError, ValueError):
            return {'version': 1, 'sources': [], 'error': 'invalid_source_evidence'}
    if not isinstance(obj, dict) or not isinstance(obj.get('sources'), list):
        return {'version': 1, 'sources': [], 'error': 'invalid_source_evidence'}
    sources = []
    seen = {}
    for item in obj['sources']:
        if not isinstance(item, dict):
            continue
        ref = _source_ref(
            item.get('sheet'), item.get('line'), item.get('row_key'), item.get('screenshot'),
            item.get('batch_id'), item.get('snapshot_id'), item.get('target_id'),
            url=item.get('url'), summary=item.get('summary'), sku=item.get('sku'),
        )
        legacy_id = str(item.get('legacy_post_id') or '')
        if re.fullmatch(r'Q[0-9]{1,18}', legacy_id):
            ref['legacy_post_id'] = legacy_id
        # 老库每张截图只带位置。重导同一批次补齐原始网址和说明，不重复计入证据。
        marker = tuple(ref.get(k, '') for k in ('sheet', 'line', 'row_key', 'screenshot', 'batch_id', 'snapshot_id', 'target_id'))
        addresses = seen.setdefault(marker, {})
        address = ref.get('url', '')
        previous = addresses.get(address)
        if previous is None and address and '' in addresses:
            previous = addresses[address] = addresses.pop('')
        elif not address and len(addresses) == 1:
            previous = next(iter(addresses.values()))
        if previous is not None:
            for name in ('url', 'summary', 'sku', 'legacy_post_id'):
                if ref.get(name):
                    previous.setdefault(name, ref[name])
            continue
        addresses[address] = ref
        sources.append(ref)
    out = {'version': 1, 'sources': sources}
    resolution = _clean_resolution(obj.get('resolution'))
    if resolution:
        out['resolution'] = resolution
    return out


def _encode_source_evidence(sources, resolution=None):
    payload = {'version': 1, 'sources': sources, **({'resolution': resolution} if resolution else {})}
    return json.dumps(_parse_source_evidence(payload), ensure_ascii=False, separators=(',', ':'), sort_keys=True)


def _merge_source_evidence(*raw_values):
    if not any(raw_values):
        return ''
    merged = []
    seen = set()
    resolutions = []
    for raw in raw_values:
        parsed = _parse_source_evidence(raw)
        for ref in parsed['sources']:
            marker = json.dumps(ref, ensure_ascii=False, sort_keys=True)
            if marker not in seen:
                seen.add(marker)
                merged.append(ref)
        if parsed.get('resolution'):
            resolutions.append(parsed['resolution'])
    resolution = None
    if resolutions:
        resolution = resolutions[0]
        if any(r.get('status') in ('ambiguous', 'conflict', 'unmatched') for r in resolutions):
            resolution = next(r for r in resolutions if r.get('status') in ('ambiguous', 'conflict', 'unmatched'))
    return _encode_source_evidence(merged, resolution)


def _merge_import_identity(existing, incoming):
    result = dict(incoming)
    ex_snapshot = (existing.get('清单快照') or '').strip()
    ex_batch = (existing.get('采集批次') or '').strip()
    ex_target = (existing.get('目标ID') or '').strip()
    in_snapshot = (incoming.get('清单快照') or '').strip()
    in_batch = (incoming.get('采集批次') or '').strip()
    in_target = (incoming.get('目标ID') or '').strip()
    conflict = ''
    if not in_snapshot and not in_target:
        result['清单快照'] = ex_snapshot
        result['采集批次'] = ex_batch if (ex_snapshot or ex_target or ex_batch) else in_batch
        result['目标ID'] = ex_target
        return result
    if not in_snapshot or not in_target:
        conflict = 'identity_incomplete'
    else:
        if (ex_snapshot and ex_snapshot != in_snapshot) or (ex_target and ex_target != in_target):
            conflict = 'identity_conflict'
        if (ex_snapshot or ex_target) and ex_batch and in_batch and ex_batch != in_batch:
            conflict = 'identity_conflict'
        result['清单快照'] = ex_snapshot or in_snapshot
        result['目标ID'] = ex_target or in_target
        result['采集批次'] = (ex_batch if (ex_snapshot or ex_target) else '') or in_batch
    if conflict:
        result['清单快照'] = ex_snapshot
        result['采集批次'] = ex_batch
        result['目标ID'] = ex_target
        sources = _parse_source_evidence(incoming.get('来源引用'))['sources']
        previous_resolution = _parse_source_evidence(existing.get('来源引用')).get('resolution') or {}
        result['来源引用'] = _encode_source_evidence(sources, {
            'status': 'conflict', 'reason': conflict,
            'candidate_keys': previous_resolution.get('candidate_keys') or [],
        })
    return result


def _new_target_for_link(row, now):
    row_id = (row.get('行ID') or '').strip()
    target_id = f'tgt_{uuid.uuid4().hex}'
    return target_id, {
        'target_id': target_id,
        'source_row_id': row_id,
        'key': _target_key_from_row(row),
        'status': 'active',
        'created_at': now,
    }


def _fresh_target_identity_for_links(rows):
    doc = _empty_target_identity()
    now = _now_str()
    for row in rows:
        if not (row.get('行ID') or '').strip():
            continue
        target_id, target = _new_target_for_link(row, now)
        target['source_row_key'] = T.row_key_of('链接运营表', row)
        target['url'] = _safe_http_url(row.get('链接'))
        target['sales_status'] = (row.get('销售状态') or '').strip() or T.LINK_SALES_ACTIVE
        doc['targets'][target_id] = target
    return doc


def _sync_target_identities_for_rows(doc, rows, scopes):
    scopes = {((cc or '').strip().upper(), (ind or '').strip()) for cc, ind in scopes if cc and ind}
    if not scopes:
        return doc, False
    targets = doc['targets']
    current_rows = [
        r for r in rows
        if ((r.get('国家') or '').strip().upper(), (r.get('产业') or '').strip()) in scopes
    ]
    by_id = {(r.get('行ID') or '').strip(): r for r in current_rows if (r.get('行ID') or '').strip()}
    changed = False
    now = _now_str()
    for target_id, target in targets.items():
        key = _target_key_from_row(target.get('key'))
        if (key['cc'], key['industry']) not in scopes or target.get('status') == 'deleted':
            continue
        current = by_id.get(str(target.get('source_row_id') or ''))
        if current is None or not _target_keys_equal(key, _target_key_from_row(current)):
            target['status'] = 'deleted'
            target['deleted_at'] = now
            changed = True
    active_by_row = {
        str(t.get('source_row_id') or ''): t
        for t in targets.values() if t.get('status') != 'deleted' and t.get('source_row_id')
    }
    for row in current_rows:
        row_id = (row.get('行ID') or '').strip()
        if not row_id:
            continue
        key = _target_key_from_row(row)
        target = active_by_row.get(row_id)
        if target is None:
            target_id, target = _new_target_for_link(row, now)
            targets[target_id] = target
            active_by_row[row_id] = target
            changed = True
        source_key = T.row_key_of('链接运营表', row)
        # 同一目标旧批次已带有九列来源键。目标行和完整键均未变时仍接受原回传标识。
        legacy_key = source_key.rsplit('\x1f', 1)[0]
        if not T.link_detail_key(row) and target.get('source_row_key') == legacy_key:
            source_key = legacy_key
        desired = {
            'key': key,
            'source_row_key': source_key,
            'url': _safe_http_url(row.get('链接')),
            'sales_status': (row.get('销售状态') or '').strip() or T.LINK_SALES_ACTIVE,
        }
        for field, value in desired.items():
            if target.get(field) != value:
                target[field] = value
                changed = True
    return doc, changed


def _sync_target_identities_locked(store, scopes):
    doc = _load_target_identity_locked(store)
    doc, changed = _sync_target_identities_for_rows(doc, store.tables.get('链接运营表') or (), scopes)
    if changed:
        _save_target_identity_locked(store, doc)
    return doc


def _legacy_page_identity(cc, address):
    """只在已验证的站点比较采集页。保留原网址、商家、变体和未知参数。"""
    if not address:
        return None
    try:
        parsed = urlsplit(address)
    except ValueError:
        return None
    if parsed.scheme != 'https' or parsed.fragment:
        return None
    host = parsed.netloc.lower()
    if cc == 'IT' and host in ('www.amazon.it', 'amazon.it'):
        product = re.fullmatch(r'/(?:[^/]+/)*dp/([A-Z0-9]{10})(?:/ref=sr_[\d_]+)?/?', parsed.path)
        if not product:
            return None
        # 仅忽略搜索页导航参数。不同 ASIN、店铺、规格或未知参数不互认。
        nav = {'crid', 'dib', 'dib_tag', 'keywords', 'qid', 's', 'sprefix', 'sr', '__mk_it_IT'}
        identity = product[1]
    elif cc == 'MY' and host == 'shopee.com.my':
        product = re.fullmatch(r'/(?:product/(\d+)/(\d+)|[^/]+-i\.(\d+)\.(\d+))/?', parsed.path)
        if not product:
            return None
        nav = {'image_ids'}
        # 商品标题可能变化，商家 ID、商品 ID 和选中款式的参数必须保留。
        identity = (product[1] or product[3], product[2] or product[4])
    else:
        return None
    query = tuple(part for part in parsed.query.split('&') if part.partition('=')[0] not in nav and part)
    return host, identity, query


def _legacy_model_key(row):
    """仅用于有原网址的旧回传。原型号、五个配置、选款和网址均保持原样。"""
    cc, ind = row.get('国家'), row.get('产业')
    model = (row.get('型号') or '').strip()
    brand = (row.get('品牌') or '').strip()
    if brand and model.casefold().startswith(brand.casefold() + ' '):
        model = model[len(brand):].strip()
    network = row.get('配置2') or ''
    if ind == '手机':
        suffix = re.search(r'\s+([45]G)$', model, re.I)
        if suffix:
            if network and _norm_tok(network) != suffix[1].lower():
                return None
            network = suffix[1]
            model = model[:suffix.start()]
    elif ind == 'PC':
        model = re.sub(r"""(?:\s+[（(]?|[（(])\s*(\d{1,2}(?:\.\d+)?)\s*["“”′″']\s*[）)]?$""", r" \1'", model)
    return _collection_key(cc, {**row, '型号': model, '配置2': network})


def _tablet_family(row):
    size, base = V.extract_tablet_size(row.get('型号'))
    return (_norm_tok(row.get('品牌')), re.sub(r'\s+', '', _norm_tok(base))), size


class _PreTargetIndex:
    """仅在当前读锁内复用，避免每条回传记录都扫描所有国家的链接和快照。"""

    def __init__(self, store, identity_doc=None):
        self.doc = identity_doc or _load_target_identity_locked(store)
        self.by_id = {}
        self.by_model = defaultdict(list)
        self.by_address = defaultdict(list)
        self.by_product_page = defaultdict(list)
        self._tablet_sizes = None
        self._product_tree = store.tables.get('产品树') or ()
        self.target_ids = {}
        self._snapshots = {}
        for link in store.tables.get('链接运营表') or ():
            self.by_id[(link.get('行ID') or '').strip()] = link
            self.by_model[self._group(link)].append(link)
            if link.get('链接'):
                self.by_address[(link['国家'], _norm_url_key(link['链接']))].append(link)
                identity = _legacy_page_identity(link['国家'], link['链接'])
                if identity:
                    self.by_product_page[(link['国家'], identity)].append(link)
        for tid, target in self.doc['targets'].items():
            if target.get('status') != 'deleted':
                self.target_ids.setdefault(str(target.get('source_row_id') or ''), tid)

    @staticmethod
    def _group(row):
        return _model_plat_key(row.get('国家') or row.get('cc'), row.get('产业') or row.get('industry'),
                               row.get('平台') or row.get('platform'), row.get('品牌') or row.get('brand'),
                               row.get('型号') or row.get('model'))

    def links_for(self, row):
        return self.by_model.get(self._group(row), ())

    def _legacy_owners(self, row, address):
        cc = (row.get('国家') or '').strip().upper()
        candidates = self.by_address.get((cc, _norm_url_key(address)), ())
        identity = _legacy_page_identity(cc, address)
        if not identity:
            return candidates
        return self.by_product_page.get((cc, identity), candidates)

    def _same_tablet(self, left, right):
        if left.get('产业') != '平板' or right.get('产业') != '平板':
            return False
        family, ls = _tablet_family(left)
        other, rs = _tablet_family(right)
        if family != other or not family[1] or bool(ls) == bool(rs):
            return False
        if self._tablet_sizes is None:
            self._tablet_sizes = defaultdict(set)
            for rows in (self._product_tree, self.by_id.values()):
                for item in rows:
                    if item.get('产业') == '平板':
                        f, size = _tablet_family(item)
                        if size:
                            self._tablet_sizes[f].add(size)
        if self._tablet_sizes[family] != {ls or rs}:
            return False
        # 屏幕尺寸有唯一证据，网络、容量和屏幕工艺仍须逐列相等。
        return _legacy_model_key({**left, '型号': right['型号']}) == _legacy_model_key(right)

    def legacy_matches(self, row, address):
        key = _legacy_model_key(row)
        if not key or not address:
            return []
        return [r for r in self._legacy_owners(row, address)
                if _legacy_model_key(r) == key or self._same_tablet(row, r)]

    def candidate(self, link):
        row_id = (link.get('行ID') or '').strip()
        return {'targetId': self.target_ids.get(row_id, ''), 'preLinkId': row_id, 'key': _target_key_from_row(link)}

    def snapshot_target(self, snapshot_id, target_id):
        if snapshot_id not in self._snapshots:
            targets = {}
            for item in self.doc['snapshots'][snapshot_id].get('targets') or ():
                if isinstance(item, dict):
                    targets.setdefault(str(item.get('target_id') or ''), item)
            self._snapshots[snapshot_id] = targets
        return self._snapshots[snapshot_id].get(target_id)


def _resolve_pre_target_locked(store, post_row, identity_doc=None, *, index=None):
    index = index or _PreTargetIndex(store, identity_doc)
    doc = index.doc
    evidence = _parse_source_evidence(post_row.get('来源引用'))
    source_resolution = evidence.get('resolution')
    if source_resolution and source_resolution.get('status') in ('unmatched', 'ambiguous', 'conflict'):
        candidates = []
        for key in source_resolution.get('candidate_keys') or ():
            hit = next((r for r in index.links_for(key) if _target_keys_equal(r, key)), None)
            if hit is not None:
                candidate = index.candidate(hit)
            else:
                candidate = {'targetId': '', 'preLinkId': '', 'key': key}
            if not any(_target_keys_equal(c['key'], candidate['key']) for c in candidates):
                candidates.append(candidate)
        return {
            'status': source_resolution['status'],
            'targetId': '',
            'preLinkId': '',
            'candidates': candidates,
            'reason': source_resolution.get('reason') or 'evidence_conflict',
        }

    target_id = (post_row.get('目标ID') or '').strip()
    snapshot_id = (post_row.get('清单快照') or '').strip()
    batch_id = (post_row.get('采集批次') or '').strip()
    if target_id:
        if not snapshot_id:
            return {'status': 'conflict', 'targetId': '', 'preLinkId': '', 'candidates': [], 'reason': 'snapshot_required'}
        snapshot = doc['snapshots'].get(snapshot_id)
        if not isinstance(snapshot, dict):
            return {'status': 'conflict', 'targetId': '', 'preLinkId': '', 'candidates': [], 'reason': 'snapshot_expired'}
        if not batch_id:
            return {'status': 'conflict', 'targetId': '', 'preLinkId': '', 'candidates': [], 'reason': 'batch_required'}
        if batch_id != (snapshot.get('batch_id') or snapshot_id):
            return {'status': 'conflict', 'targetId': '', 'preLinkId': '', 'candidates': [], 'reason': 'batch_mismatch'}
        target = doc['targets'].get(target_id)
        if not isinstance(target, dict):
            return {'status': 'conflict', 'targetId': '', 'preLinkId': '', 'candidates': [], 'reason': 'target_not_found'}
        snapshot_target = index.snapshot_target(snapshot_id, target_id)
        if snapshot_target is None:
            return {'status': 'conflict', 'targetId': '', 'preLinkId': '', 'candidates': [], 'reason': 'snapshot_target_mismatch'}
        row_id = str(target.get('source_row_id') or '')
        link = index.by_id.get(row_id)
        candidate = {'targetId': target_id, 'preLinkId': row_id, 'key': _target_key_from_row(target.get('key'))}
        mapping_key = (source_resolution or {}).get('candidate_keys') or []
        mapping_key = mapping_key[0] if mapping_key else None
        mapping_source_key = (source_resolution or {}).get('source_row_key') or ''
        if (source_resolution or {}).get('status') != 'matched' or not mapping_key or not mapping_source_key:
            return {'status': 'conflict', 'targetId': '', 'preLinkId': '', 'candidates': [candidate], 'reason': 'identity_mapping_required'}
        target_key = _target_key_from_row(target.get('key'))
        if not _target_keys_equal(mapping_key, target_key):
            return {'status': 'conflict', 'targetId': '', 'preLinkId': '', 'candidates': [candidate], 'reason': 'mapping_key_mismatch'}
        if not _target_keys_equal(mapping_key, _target_key_from_row(snapshot_target.get('key'))):
            return {'status': 'conflict', 'targetId': '', 'preLinkId': '', 'candidates': [candidate], 'reason': 'snapshot_key_mismatch'}
        if mapping_source_key != str(target.get('source_row_key') or '') or mapping_source_key != str(snapshot_target.get('source_row_key') or ''):
            return {'status': 'conflict', 'targetId': '', 'preLinkId': '', 'candidates': [candidate], 'reason': 'source_key_mismatch'}
        if not any(
            ref.get('target_id') == target_id and ref.get('snapshot_id') == snapshot_id
            and ref.get('row_key') == mapping_source_key
            for ref in evidence['sources']
        ):
            return {'status': 'conflict', 'targetId': '', 'preLinkId': '', 'candidates': [candidate], 'reason': 'source_key_mismatch'}
        if target.get('status') == 'deleted' or link is None:
            return {'status': 'conflict', 'targetId': '', 'preLinkId': '', 'candidates': [candidate], 'reason': 'target_deleted'}
        if not _target_keys_equal(_target_key_from_row(link), target_key):
            return {'status': 'conflict', 'targetId': '', 'preLinkId': '', 'candidates': [candidate], 'reason': 'identity_key_mismatch'}
        if not _target_keys_equal(_target_key_from_row(post_row), mapping_key):
            return {'status': 'conflict', 'targetId': '', 'preLinkId': '', 'candidates': [candidate], 'reason': 'identity_key_mismatch'}
        return {
            'status': 'matched', 'targetId': target_id, 'preLinkId': row_id,
            'candidates': [candidate], 'reason': 'opaque_target_match',
        }

    scoped = index.links_for(post_row)
    collected = _safe_http_url(post_row.get('采集链接'))
    # 已回填的记录重新打开时，使用存下来的新址。原采集网址仍完整保留供复核。
    address = _safe_http_url(post_row.get('新链接')) or collected
    cc = (post_row.get('国家') or '').strip().upper()
    owners = index.by_address.get((cc, _norm_url_key(address)), ()) if address else ()
    if collected and not any(_target_keys_equal(r, post_row) for r in scoped):
        # 旧表可能把网络写在型号里，也可能同时有不同写法的停采行。只考虑同页的完整规格。
        aliases = [r for r in index.legacy_matches(post_row, address)
                   if T.link_detail_key(r) == T.link_detail_key(post_row)]
        if len(aliases) == 1:
            candidate = index.candidate(aliases[0])
            return {'status': 'matched', 'targetId': candidate['targetId'], 'preLinkId': candidate['preLinkId'],
                    'candidates': [candidate], 'reason': 'verified_alias'}
        if aliases:
            return {'status': 'ambiguous', 'targetId': '', 'preLinkId': '',
                    'candidates': [index.candidate(r) for r in aliases], 'reason': 'multiple_spec_candidates'}
    compatible = []
    conflicted = []
    detail = T.link_detail_key(post_row)
    for link in scoped:
        conflicts = bool(detail and detail != T.link_detail_key(link))
        for slot in T.CONFIG_COLS:
            left = _norm_slot_val(post_row.get('产业'), slot, post_row.get(slot))
            right = _norm_slot_val(link.get('产业'), slot, link.get(slot))
            if left and right and left != right:
                conflicts = True
                break
        (conflicted if conflicts else compatible).append(link)
    # 历史回传未带链接序号。多个候选中只允许完整规格与唯一现行网址一起命中。
    if len(compatible) > 1 and address:
        by_url = [r for r in compatible if xlsx_io.same_excel_url(address, _safe_http_url(r.get('链接')))]
        exact = [r for r in by_url if _target_keys_equal(r, post_row)]
        # 同一个页面同时有汇总行和指定材质等细分行。只用明确提供的规格排除汇总行，
        # 不反向推定空白规格，也不把未指定的选款或第二个网址合并到首行。
        if len(exact) == 1 and all(
            T.link_detail_key(r) == detail and all(not r.get(c) or post_row.get(c) for c in T.CONFIG_COLS)
            for r in by_url
        ):
            compatible = exact
    if len(compatible) == 1:
        link = compatible[0]
        candidate = index.candidate(link)
        complete_exact = detail == T.link_detail_key(link) and all(
            _norm_slot_val(post_row.get('产业'), slot, post_row.get(slot))
            == _norm_slot_val(link.get('产业'), slot, link.get(slot))
            for slot in T.CONFIG_COLS
        )
        if complete_exact:
            # “需换链”本来就可能来自错品页，允许按完整规格纠正，绝不按错网址改另一个商品。
            if owners and link not in owners and post_row.get('问题类型') != '需换链':
                return {'status': 'conflict', 'targetId': '', 'preLinkId': '',
                        'candidates': [candidate], 'reason': 'source_url_other_target'}
            addresses = {s['url'] for s in evidence['sources'] if s.get('url')}
            if address:
                addresses.add(address)
            if len(addresses) > 1 and (not address or not xlsx_io.same_excel_url(address, _safe_http_url(link.get('链接')))):
                return {'status': 'conflict', 'targetId': '', 'preLinkId': '',
                        'candidates': [candidate], 'reason': 'multiple_source_urls'}
            return {
                'status': 'matched', 'targetId': candidate['targetId'], 'preLinkId': candidate['preLinkId'],
                'candidates': [candidate], 'reason': 'full_key_match',
            }
        return {
            'status': 'unmatched', 'targetId': '', 'preLinkId': '',
            'candidates': [candidate], 'reason': 'insufficient_spec_evidence',
        }
    candidates = [index.candidate(r) for r in (compatible or conflicted or scoped)]
    if len(compatible) > 1:
        status, reason = 'ambiguous', 'multiple_spec_candidates'
    elif conflicted:
        status, reason = 'conflict', 'spec_conflict'
    else:
        status, reason = 'unmatched', 'target_not_found'
    return {'status': status, 'targetId': '', 'preLinkId': '', 'candidates': candidates, 'reason': reason}


def _previous_collection_week(today=None):
    year, week, _ = ((today or date.today()) - timedelta(days=7)).isocalendar()
    return f'{year}W{week:02d}'


def _collection_key(cc, row):
    """Match the channel and all five slots, including empty slots. A URL alone can cover several SKUs."""
    platform = _norm_tok(row.get('平台'))
    aliases = {
        ('IT', 'amazon.it'): 'amazon', ('PL', 'rtv euro agd'): 'euro',
        ('ES', 'el corte inglés'): 'elcorteingles', ('TR', 'vatan'): 'vantan',
    }
    platform = aliases.get((cc, platform), platform)
    if platform == 'mercadolibre':
        platform = 'mercado libre'
    model = _norm_tok(row.get('型号'))
    brand, industry = _norm_tok(row.get('品牌')), row.get('产业')
    if brand == 'samsung' and industry == '手机':
        model = re.sub(r'^galaxy\s+(?=(?:[as]\d|z\s*(?:flip|fold)))', '', model)
    if brand == 'huawei' and industry == '手机' and model in ('x6', 'x7', 'xt', 'xts'):
        model = 'mate ' + model
    # Keep all generation numbers, plus signs, edition suffixes and network variants.
    model = re.sub(r'\s+', '', model)
    # 价格事实只有五列配置。对同一个价格规格的多个网址需要再按采集网址分辨。
    return _unit_match_key(cc, industry, platform, brand, model, row)[:10]


def _tablet_page_key(key, row):
    """Some price model names end with inches. Require the exact product page as extra evidence."""
    url = _safe_http_url(row.get('链接'))
    if not url or key[1] != '平板':
        return None, None
    name = (row.get('型号') or '').strip()
    match = re.search(r"\s+(\d{1,2}(?:\.\d+)?)\s*(?:['\"′″]|英寸|吋|inch)$", name, re.I)
    if not match:
        return (*key, url), ''
    base = re.sub(r'\s+', '', _norm_tok(name[:match.start()]))
    return (*key[:4], base, *key[5:], url), match[1]


def _weekly_option(price):
    """旧价格表在 SKU 或颜色描述里保留了部分选款。空白和互相矛盾的证据要分开处理。"""
    ind = price.get('产业')
    explicit = set()
    for col in ('选款', 'SKU', '颜色'):
        raw = _norm_tok(price.get(col))
        if not raw:
            continue
        if ind == '音频':
            option = reconciliation.option_for_spec(ind, price.get('型号') or '', raw)
            if option:
                explicit.add(option.casefold())
        elif ind == '穿戴' and _norm_tok(price.get('品牌')) == 'garmin':
            # “Music Black MUSIC” 是一个选款。不能把 Non Music 当成 Music 的子串来命中。
            if re.search(r'\b(?:not|no|without)\s+music\b', raw):
                return None
            for match in re.finditer(r'\b(non[ -])?music\b', raw):
                explicit.add('non music' if match[1] else 'music')
    return next(iter(explicit), '') if len(explicit) <= 1 else None


def _weekly_quote_targets(cc, price, targets, destinations):
    option = _weekly_option(price)
    if option is None:
        return ()
    if not targets and option and price.get('产业') == '音频':
        # 价格表可能已将明确的选款写入型号。如 “MC1 Pro Ear Clip” 对应 “MC1 Ear Clip / MC1 Pro”。
        # 只在同页另有完整选款字段时允许这个写法，不做通用的 Pro / Plus 后缀裁剪。
        name = _norm_tok(price.get('型号'))
        if ' ' in option and name.startswith(option + ' '):
            base = option.split()[0] + name[len(option):]
            targets = destinations.get(_collection_key(cc, {**price, '型号': base}), ())
            targets = [t for t in targets if _norm_tok(t.get('选款')) == option]
    if len(targets) > 1 or (targets and T.link_detail_key(targets[0])):
        url = _safe_http_url(price.get('链接'))
        if option and any(r.get('选款') for r in targets):
            targets = [r for r in targets if _norm_tok(r.get('选款')) == option]
        targets = [r for r in targets if url and _safe_http_url(r.get('链接')) == url]
    return targets


def _weekly_quotes_locked(store, cc, ind, week, links):
    """Observed local prices for the previous week, independent of the current link and sale state."""
    destinations = defaultdict(list)
    tablet_pages = defaultdict(list)
    for row in links:
        key = _collection_key(cc, row)
        destinations[key].append(row)
        if ind == '平板':
            page, size = _tablet_page_key(key, row)
            if page and not size:
                tablet_pages[page].append(row)
    if not destinations:
        return {}
    observations = defaultdict(list)
    sizes = defaultdict(set)
    candidates = []
    for price in store.tables.get('价格主表') or ():
        if (price.get('周') != week or price.get('产业') != ind
                or (price.get('国家编码') or '').strip().upper() != cc):
            continue
        key = _collection_key(cc, price)
        targets = destinations.get(key, ())
        if tablet_pages:
            page, size = _tablet_page_key(key, price)
            if page in tablet_pages and size:
                sizes[page].add(size)
                if not targets:
                    candidates.append((page, price, tablet_pages[page]))
                    continue
        candidates.append((None, price, targets))
    for page, price, targets in candidates:
        targets = _weekly_quote_targets(cc, price, targets, destinations)
        if len(targets) != 1 or (page and len(sizes[page]) != 1):
            continue
        currency = (price.get('币种') or '').strip().upper()
        if not re.fullmatch('[A-Z]{3}', currency):
            continue
        try:
            value = Decimal(str(price.get('平台成交价') or ''))
        except (InvalidOperation, ValueError):
            continue
        if not value.is_finite() or value <= 0 or value.adjusted() not in range(-6, 16):
            continue
        rid = targets[0].get('行ID')
        observations[rid].append((price.get('采信') == '是', currency, value))
    results = {}
    for rid, quotes in observations.items():
        # Honor an explicit selection. Without one, display the observed range, never an invented average.
        selected = [q for q in quotes if q[0]] or quotes
        currencies = {q[1] for q in selected}
        if len(currencies) != 1:
            continue
        prices = [q[2] for q in selected]
        results[rid] = {
            'currency': selected[0][1],
            'low': format(min(prices), 'f'), 'high': format(max(prices), 'f'),
        }
    return results


def _latest_open_post_hints_locked(store, cc=None, industry=None, collection_week=None):
    by_pre_id = defaultdict(list)
    outcomes = defaultdict(list)
    index = _PreTargetIndex(store)
    cc_u = (cc or '').strip().upper()
    for row in store.tables.get('采后确认表') or ():
        is_open = (row.get('状态') or '').strip() == T.POST_REVIEW_OPEN
        is_previous = bool(collection_week) and row.get('周') == collection_week
        if not is_open and not is_previous:
            continue
        if industry and row.get('产业') != industry:
            continue
        if cc_u and (row.get('国家') or '').strip().upper() != cc_u:
            continue
        resolved = _resolve_pre_target_locked(store, row, index=index)
        if resolved['status'] == 'matched' and resolved['preLinkId']:
            if is_open:
                by_pre_id[resolved['preLinkId']].append(row)
            if is_previous:
                outcomes[resolved['preLinkId']].append(row)
    for rows in by_pre_id.values():
        rows.sort(key=lambda r: ((r.get('周') or '').strip(), (r.get('行ID') or '').strip()), reverse=True)
    return by_pre_id, outcomes


def _hint_payload(post_row):
    if not post_row:
        return None
    return {
        'postId': (post_row.get('行ID') or '').strip(),
        'week': (post_row.get('周') or '').strip(),
        'issueType': (post_row.get('问题类型') or '').strip(),
        'summary': (post_row.get('采集情况') or '').strip(),
        'url': _safe_http_url(post_row.get('采集链接')),
    }


def _attr_options_for_industry_locked(store, industry):
    specs = INDUSTRY_COLUMN_SPECS.get(industry) or []
    seen = {sp['slot']: list(sp['presets']) for sp in specs}
    seen_low = {slot: {v.lower() for v in vals} for slot, vals in seen.items()}
    for tbl in ('产品树', '链接运营表'):
        for r in (store.tables.get(tbl) or ()):
            if (r.get('产业') or '').strip() != industry:
                continue
            for sp in specs:
                slot = sp['slot']
                v = (r.get(slot) or '').strip()
                if v and v.lower() not in seen_low[slot]:
                    seen[slot].append(v)
                    seen_low[slot].add(v.lower())
    return {sp['key']: seen[sp['slot']] for sp in specs}


def _public_tree_models_locked(store, industry, existing_country_keys):
    grouped = {}
    for r in (store.tables.get('产品树') or ()):
        if (r.get('产业') or '').strip() != industry:
            continue
        br = (r.get('品牌') or '').strip()
        md = (r.get('型号') or '').strip()
        if not (br and md):
            continue
        ser = (r.get('系列') or '').strip()
        disp = (r.get('产品名称') or r.get('传播名') or '').strip()
        k = (br.lower(), md.lower())
        ent = grouped.get(k)
        if ent is None:
            ent = {
                'brand': br,
                'series': ser,
                'model': md,
                'displayName': disp,
                'configs': [],
                '_cfgSeen': set(),
            }
            grouped[k] = ent
        else:
            if not ent['series'] and ser:
                ent['series'] = ser
            if not ent['displayName'] and disp:
                ent['displayName'] = disp
        cfg = {f'c{i}': (r.get(f'配置{i}') or '').strip() for i in range(1, 6)}
        cfg_t = tuple(v.lower() for v in cfg.values())
        if cfg_t not in ent['_cfgSeen']:
            ent['_cfgSeen'].add(cfg_t)
            ent['configs'].append(cfg)

    out = []
    for ent in grouped.values():
        k = (ent['brand'].lower(), ent['model'].lower())
        cfgs = ent['configs']
        default_cfg = cfgs[0] if cfgs else {'c1': '', 'c2': '', 'c3': '', 'c4': '', 'c5': ''}
        out.append({
            'brand': ent['brand'],
            'series': ent['series'],
            'model': ent['model'],
            'displayName': ent['displayName'],
            'configs': cfgs,
            'defaultConfig': default_cfg,
            'existingCount': existing_country_keys.get(k, 0),
        })
    out.sort(key=lambda x: (_brand_sort_key(x['brand']), (x['series'] or 'zzz').lower(), x['model'].lower()))
    return out


# ---------------- 原子多表提交原语（P0-4：锁内全校验 + 单备份 + 原子落盘） ----------------

def _atomic_apply_ops_locked(store, table_ops, reason, operator, expected_version=None, humanize_industry='',
                             identity_scopes=None, post_key_moves=None, recovered_links=None):
    """在已持有 store._publish_lock + store.lock 下原子提交多张业务表变更。
    table_ops: list of (table_name, [(line_no, row_dict), ...], [delete_row_id, ...])。
    任何一张表校验不通过则整体拒绝、零落盘；全部通过后单次备份 + 单次 store._commit(staged)（MySQL 同事务）。
    identity_scopes 涉及链接表时，身份按 staged 行计算并随同一次提交落盘。
    """
    store._check_expected_version_locked(expected_version)
    catalogs = store._catalogs(need_price_index=False)

    plans = {}
    results_by_table = {}
    staged = {}
    touched = []

    for table, upserts, deletes in table_ops:
        if not upserts and not deletes:
            continue
        val_rows = store._val_rows_for(table, upserts, replace=False, deletes=deletes)
        ignored_ids = store._ignored_ids_for(table, val_rows, deletes=deletes)
        if table == '采后确认表' and post_key_moves:
            # 仅释放本事务中已凭原始采集证据对齐的旧键。新键仍经过批内和最终合表冲突检查。
            for _, row in val_rows:
                rid = row.get('行ID')
                if rid and post_key_moves.get(rid) == T.row_key_of(table, row):
                    ignored_ids.add(rid)
        results = V.validate_rows(
            table, val_rows, catalogs, store.tables[table], None,
            ignored_ids=ignored_ids, replace=False,
        )
        existing_ids = {(r.get('行ID') or '').strip() for r in store.tables[table]}
        upsert_ids = {(row.get('行ID') or '').strip() for _, row in val_rows if (row.get('行ID') or '').strip()}
        both_ids = {rid for rid in deletes if rid in existing_ids and rid in upsert_ids}
        if both_ids:
            for r in results:
                if r.get('rowId') in both_ids:
                    r['status'] = 'error'
                    r['reasons'].append('同批写入不能同时更新并删除同一记录')
        for rid in deletes:
            if rid not in existing_ids:
                results.append({'line': None, 'rowId': rid, 'status': 'error', 'reasons': ['要删除的记录不存在或已被删除'], 'suggestions': []})
            elif rid in both_ids:
                results.append({'line': None, 'rowId': rid, 'status': 'error', 'reasons': ['同一记录不能同时更新和删除'], 'suggestions': []})

        row_by_line = {ln: rw for ln, rw in val_rows}
        errors = [r for r in results if r['status'] == 'error']
        if errors:
            sanitized_errors = []
            for er in errors:
                rw = row_by_line.get(er.get('line'))
                ind_ctx = (rw.get('产业') or '').strip() if isinstance(rw, dict) else humanize_industry
                reasons = [_humanize_reason(msg, ind_ctx, rw) for msg in er.get('reasons') or ()]
                er['rowId'] = ''
                er['reasons'] = reasons
                sanitized_errors.append({**er, 'rowId': '', 'reasons': reasons})
            first_msg = sanitized_errors[0]['reasons'][0] if sanitized_errors[0].get('reasons') else '数据校验未通过'
            # P1-1：单条错误不回传重复 results，多条错误剥离内部行ID，避免前端 Toast 重复拼接或泄漏 L000xxxx
            raise WriteRejected([] if len(sanitized_errors) == 1 else sanitized_errors, first_msg)

        delete_ids = {rid for rid in deletes if rid in existing_ids and rid not in both_ids}
        ok_rows = store._ok_rows(val_rows, results)
        plan = store._plan_write(table, ok_rows, delete_ids, False, catalogs=catalogs)
        if plan['conflicts']:
            conflict_errors = []
            for r in results:
                if r['line'] in plan['conflicts']:
                    r['status'] = 'error'
                    r['rowId'] = ''
                    rw = row_by_line.get(r['line'])
                    ind_ctx = (rw.get('产业') or '').strip() if isinstance(rw, dict) else humanize_industry
                    msg = _humanize_reason('更新后行键重复', ind_ctx, rw)
                    r['reasons'] = [msg]
                    conflict_errors.append({**r, 'rowId': '', 'reasons': [msg]})
            first_err = conflict_errors[0]['reasons'][0] if conflict_errors else '存在重复记录'
            raise WriteRejected([] if len(conflict_errors) == 1 else conflict_errors, first_err)
        if table == '产品树':
            store._check_referential_integrity_locked(table, plan['rows'], results)

        if ok_rows or delete_ids:
            cols = list(T.TABLES[table]['columns'])
            store.columns[table] = cols
            staged[table] = (cols, plan['rows'])
            touched.append(table)
            plans[table] = plan
        results_by_table[table] = results

    if not staged:
        return {
            'resultsByTable': results_by_table,
            'backupId': None,
            'tablesVersion': store._compute_tables_version_locked(),
        }

    ops_target_identity = None
    if identity_scopes is not None and '链接运营表' in staged:
        identity_doc = _load_target_identity_locked(store)
        identity_doc, identity_changed = _sync_target_identities_for_rows(
            identity_doc, staged['链接运营表'][1], identity_scopes,
        )
        if recovered_links:
            # 同一旧空址只允许补一次。即使同事日后清空而未改备注，也不能重传旧表自动恢复。
            identity_doc.setdefault('recovered_links', {}).update(recovered_links)
            identity_changed = True
        if identity_changed:
            ops_target_identity = identity_doc

    row_counts = {t: len(store.tables.get(t, [])) for t in touched}
    backup_id = store._create_backup_with_gov_locked(touched, reason, operator, row_counts=row_counts)
    if ops_target_identity is None:
        store._commit(staged)
    else:
        store._commit(staged, ops_target_identity=ops_target_identity)
    for name, payload in staged.items():
        store.tables[name] = payload[1]
    store._prune_load_state_locked(staged.keys())
    store._refresh_versions_locked()
    need_repack = any(t in pack_builder.PACK_TABLES for t in staged)
    if need_repack:
        store._repack()
        if any(t in T.DASHBOARD_SHARED_TABLES for t in staged):
            store._sync_live_dashboard_locked(operator=operator, allow_empty=True, touched_tables=set(staged.keys()))
    else:
        store._refresh_read_snapshots_locked()

    for table, plan in plans.items():
        alloc_ids = plan.get('allocatedIds') or {}
        for r in results_by_table.get(table, ()):
            if r.get('status') == 'new' and not r.get('rowId') and r.get('line') in alloc_ids:
                r['rowId'] = alloc_ids[r['line']]

    return {
        'resultsByTable': results_by_table,
        'backupId': backup_id,
        'tablesVersion': store._compute_tables_version_locked(),
    }


def _count_post_open_total_locked(store):
    return sum(1 for r in (store.tables.get('采后确认表') or ()) if (r.get('状态') or '').strip() == T.POST_REVIEW_OPEN)


# ---------------- 1. 运营工作台汇总 ----------------

def build_ops_summary(store, role, cc=None):
    with store.lock:
        countries = _countries_catalog_locked(store)
        cc_u = (cc or '').strip().upper()
        post_rows = store.tables.get('采后确认表') or ()
        post_open_total = _count_post_open_total_locked(store)
        post_open_cc = sum(
            1 for r in post_rows
            if (r.get('状态') or '').strip() == T.POST_REVIEW_OPEN
            and (not cc_u or (r.get('国家') or '').strip().upper() == cc_u)
        )
        prop_rows = store.tables.get('产品提议表') or ()
        prop_pending = sum(
            1 for r in prop_rows
            if (r.get('状态') or '').strip() == T.PROPOSAL_PENDING
            and (role == 'admin' or not cc_u or (r.get('国家') or '').strip().upper() == cc_u)
        )
        return {
            'countries': countries,
            'industries': list(T.INDUSTRIES),
            'industryColumns': INDUSTRY_COLUMN_SPECS,
            'postOpenTotal': post_open_total,
            'postOpenForCountry': post_open_cc,
            'pendingProposalCount': prop_pending,
            'tablesVersion': store._compute_tables_version_locked(),
        }


# ---------------- 2. 采前：产品与链接 ----------------

def _pre_spec_order(value):
    """Use the same storage then RAM order as the product picker, including TB sizes."""
    match = re.fullmatch(r'(?:(\d+)\+)?(\d+)(GB|TB)', str(value).replace(' ', ''), re.I)
    if not match:
        return (0, 0, value)
    storage = int(match[2]) * (1024 if match[3].upper() == 'TB' else 1)
    return (storage, int(match[1] or 0), value)


def build_pre_links_view(store, role, cc, industry, *, with_results=True):
    cc_u = (cc or '').strip().upper()
    ind = (industry or '').strip() or '手机'
    if ind not in T.INDUSTRIES:
        raise ValueError(f'未知产业：{ind}')
    with store.lock:
        countries = _countries_catalog_locked(store)
        if not cc_u and countries:
            cc_u = countries[0]['code']
        meta_idx = _build_product_meta_index_locked(store)
        collection_week = _previous_collection_week()
        hints_by_pre_id, outcomes = (
            _latest_open_post_hints_locked(store, cc_u, ind, collection_week) if with_results else ({}, {})
        )
        platforms = _platforms_for_country_industry_locked(store, cc_u, ind)

        scoped_raw = []
        for r in (store.tables.get('链接运营表') or ()):
            if (r.get('国家') or '').strip().upper() != cc_u:
                continue
            if (r.get('产业') or '').strip() != ind:
                continue
            scoped_raw.append(r)

        T.require_single_links(scoped_raw)
        receipts = (reconciliation.archived_results(store.data_dir, collection_week, cc_u, scoped_raw)
                    if with_results else {})
        quotes = (_weekly_quotes_locked(store, cc_u, ind, collection_week, scoped_raw)
                  if with_results and len(receipts) < len(scoped_raw) else {})
        rows_out = []
        model_link_counts = Counter()
        for r in scoped_raw:
            br = (r.get('品牌') or '').strip()
            md = (r.get('型号') or '').strip()
            plat = (r.get('平台') or '').strip()
            url = _safe_http_url(r.get('链接'))
            sales_st = (r.get('销售状态') or '').strip() or T.LINK_SALES_ACTIVE
            pm = meta_idx.get((ind, br.lower(), md.lower())) or {}

            rid = (r.get('行ID') or '').strip()
            hint_rows = hints_by_pre_id.get(rid, [])
            issues = list(dict.fromkeys(
                row['问题类型'] for row in outcomes.get(rid, ()) if row.get('问题类型') in T.POST_ISSUE_TYPES
            ))
            price, observed = receipts.get(rid, (quotes.get(rid), []))
            issues = list(dict.fromkeys([*observed, *issues]))
            model_link_counts[(br.lower(), md.lower())] += 1
            rows_out.append({
                'rowId': (r.get('行ID') or '').strip(),
                'cc': cc_u,
                'industry': ind,
                'brand': br,
                'series': pm.get('series') or '',
                'model': md,
                'displayName': pm.get('displayName') or '',
                'c1': (r.get('配置1') or '').strip(),
                'c2': (r.get('配置2') or '').strip(),
                'c3': (r.get('配置3') or '').strip(),
                'c4': (r.get('配置4') or '').strip(),
                'c5': (r.get('配置5') or '').strip(),
                'platform': plat,
                'shop': (r.get('店铺') or '').strip(),
                'url': url,
                'salesStatus': sales_st,
                'linkSource': (r.get('链接来源') or '').strip(),
                'note': (r.get('备注') or '').strip(),
                'weekPrice': price,
                'weekIssues': issues,
                'postHint': _hint_payload(hint_rows[0]) if hint_rows else None,
                'postHints': [_hint_payload(hint) for hint in hint_rows],
                'postHintCount': len(hint_rows),
            })

        rows_out.sort(key=lambda x: (
            _brand_sort_key(x['brand']),
            (x['series'] or 'zzz').lower(),
            x['model'].lower(),
            _pre_spec_order(x['c1']) if with_results else x['c1'],
            x['c2'], x['c3'], x['c4'], x['c5'],
            platforms.index(x['platform']) if x['platform'] in platforms else 999,
            x['platform'].lower(),
        ))

        attr_options = _attr_options_for_industry_locked(store, ind)
        public_tree = _public_tree_models_locked(store, ind, model_link_counts)
        post_open_total = _count_post_open_total_locked(store)
        prop_pending = sum(
            1 for r in (store.tables.get('产品提议表') or ())
            if (r.get('状态') or '').strip() == T.PROPOSAL_PENDING
            and (role == 'admin' or (r.get('国家') or '').strip().upper() == cc_u)
        )
        return {
            'cc': cc_u,
            'industry': ind,
            'countries': countries,
            'platforms': platforms,
            'collectionWeek': collection_week,
            'columns': INDUSTRY_COLUMN_SPECS.get(ind) or [],
            'attrOptions': attr_options,
            'rows': rows_out,
            'publicTree': public_tree,
            'postOpenCount': post_open_total,
            'pendingProposalCount': prop_pending,
            'tablesVersion': store._compute_tables_version_locked(),
        }


def _prepare_proposal_upsert_locked(store, proposal_in, operator):
    """在持有 store.lock 下构造待写入的 产品提议表 行（若产品树已有或同国同提议仍待审则返回 None）。"""
    ind = str(proposal_in.get('industry') or '').strip()
    br = str(proposal_in.get('brand') or '').strip()
    ser = str(proposal_in.get('series') or '').strip()
    md = str(proposal_in.get('model') or '').strip()
    cc = str(proposal_in.get('cc') or '').strip().upper()
    if not (ind and br and md and cc):
        return None
    c_vals = [str(proposal_in.get(f'c{i}') or proposal_in.get(f'配置{i}') or '').strip() for i in range(1, 6)]
    if ind in ('手机', '平板', 'PC') and c_vals[0]:
        c_vals[0] = V.normalize_memstore(c_vals[0])

    tree_rows = store.tables.get('产品树') or ()
    model_exists = False
    for tr in tree_rows:
        if (tr.get('产业') or '').strip() != ind:
            continue
        if _norm_tok(tr.get('品牌')) != br.lower() or _norm_tok(tr.get('型号')) != md.lower():
            continue
        model_exists = True
        if all(_norm_slot_val(ind, f'配置{i + 1}', tr.get(f'配置{i + 1}')) == _norm_slot_val(ind, f'配置{i + 1}', c_vals[i]) for i in range(5)):
            return None

    ptype = str(proposal_in.get('proposalType') or '').strip()
    if ptype not in T.PROPOSAL_TYPES:
        ptype = '新增粒度' if model_exists else '新增型号'

    row = {
        '行ID': '',
        '创建时间': _now_str(),
        '国家': cc,
        '产业': ind,
        '品牌': br,
        '系列': ser,
        '型号': md,
        '配置1': c_vals[0],
        '配置2': c_vals[1],
        '配置3': c_vals[2],
        '配置4': c_vals[3],
        '配置5': c_vals[4],
        '提议类型': ptype,
        '提议人': operator,
        '状态': T.PROPOSAL_PENDING,
        '审批人': '',
        '审批时间': '',
        '备注': str(proposal_in.get('note') or '').strip(),
    }
    rk = T.row_key_of('产品提议表', row)
    for ex in (store.tables.get('产品提议表') or ()):
        if T.row_key_of('产品提议表', ex) == rk:
            if (ex.get('状态') or '').strip() == T.PROPOSAL_PENDING:
                return None
            row['行ID'] = ex.get('行ID', '')
            break
    return row


def save_pre_links(store, payload, operator, expected_version=None):
    """采前维护原子写入：支持单行/批量 upsert、skipExisting（防产品树加品覆盖已有链接）、删除、直接同步新产品入树。"""
    upserts_in = payload.get('upserts') or []
    deletes_in = payload.get('deletes') or []
    proposal_in = payload.get('proposal')
    add_tree_in = payload.get('addToProductTree')
    skip_existing = payload.get('skipExisting') is True
    reason = str(payload.get('reason') or '运营工作台维护链接').strip()[:180] or '运营工作台维护链接'

    if not isinstance(upserts_in, list) or not isinstance(deletes_in, list):
        raise ValueError('upserts / deletes 必须是数组')

    with store._publish_lock:
        with store.lock:
            existing_links = store.tables.get('链接运营表') or ()
            existing_by_id = {(ex.get('行ID') or '').strip(): ex for ex in existing_links if (ex.get('行ID') or '').strip()}
            existing_by_rk = {T.row_key_of('链接运营表', ex): ex for ex in existing_links}
            existing_by_uk = {
                _unit_match_key(ex.get('国家'), ex.get('产业'), ex.get('平台'), ex.get('品牌'), ex.get('型号'), ex): ex
                for ex in existing_links
            }

            link_upserts = []
            aliases = T.model_aliases(store.tables.get('产品树') or ())
            pending = set()
            pending_ids = set()
            skipped_existing = 0
            hint_ind = ''
            for idx, item in enumerate(upserts_in, start=1):
                if not isinstance(item, dict):
                    raise ValueError('upserts 中的每一项必须是对象')
                url = str(item.get('url') if 'url' in item else item.get('链接') or '').strip()
                sales_st = str(item.get('salesStatus') if 'salesStatus' in item else item.get('销售状态') or '').strip()
                if not sales_st:
                    sales_st = T.LINK_SALES_ACTIVE
                if url:
                    url = T.product_http_url(url)
                    if not url:
                        raise ValueError(f'第 {idx} 行请填写完整的 http:// 或 https:// 商品网址')
                shop = str(item.get('shop') if 'shop' in item else item.get('店铺') or '').strip()
                ind = str(item.get('industry') if 'industry' in item else item.get('产业') or '').strip()
                hint_ind = hint_ind or ind
                row = {
                    '行ID': str(item.get('rowId') if 'rowId' in item else item.get('行ID') or '').strip(),
                    '国家': str(item.get('cc') if 'cc' in item else item.get('国家') or '').strip().upper(),
                    '产业': ind,
                    '平台': str(item.get('platform') if 'platform' in item else item.get('平台') or '').strip(),
                    '品牌': str(item.get('brand') if 'brand' in item else item.get('品牌') or '').strip(),
                    '型号': str(item.get('model') if 'model' in item else item.get('型号') or '').strip(),
                    '配置1': str(item.get('c1') if 'c1' in item else item.get('配置1') or '').strip(),
                    '配置2': str(item.get('c2') if 'c2' in item else item.get('配置2') or '').strip(),
                    '配置3': str(item.get('c3') if 'c3' in item else item.get('配置3') or '').strip(),
                    '配置4': str(item.get('c4') if 'c4' in item else item.get('配置4') or '').strip(),
                    '配置5': str(item.get('c5') if 'c5' in item else item.get('配置5') or '').strip(),
                    '店铺': shop,
                    '链接': url,
                    '销售状态': sales_st,
                    '链接来源': T.LINK_SOURCE_MANUAL,
                    '备注': str(item.get('note') if 'note' in item else item.get('备注') or '').strip(),
                }
                row = V.normalize_country_code_in_row('链接运营表', V.normalize_memstore_in_row('链接运营表', row))
                has_row_id = bool(row['行ID'])
                prior = existing_by_id.get(row['行ID'], {})
                if item.get('newAddress') or any(item.get(k) not in (None, '') for k in ('option', '选款', 'linkNo', '链接序号')):
                    raise ValueError('每个规格在同一渠道只能维护一个链接，请用配置1至配置5区分规格')
                if prior and prior.get('国家') != row['国家']:
                    raise ValueError('不能将已有网址移到其他国家')
                row['型号'] = T.source_model(aliases, ind, row['品牌'], row['型号'])
                explicit_link_edit = item.get('linkIntent') == 'edit'
                rk = T.row_key_of('链接运营表', row)
                uk = _unit_match_key(row['国家'], row['产业'], row['平台'], row['品牌'], row['型号'], row)
                ex = existing_by_id.get(row['行ID']) if has_row_id else (existing_by_rk.get(rk) or existing_by_uk.get(uk))
                if ex is not None:
                    if skip_existing:
                        # P0-2：从产品树批量加品时跳过已有平台行，绝不覆盖已保存的链接/店铺/不售状态
                        skipped_existing += 1
                        continue
                    row['行ID'] = ex.get('行ID', '')
                    retain_values = row['销售状态'] == T.LINK_SALES_NA and not explicit_link_edit
                    if not row['链接'] and (retain_values or not has_row_id):
                        row['链接'] = (ex.get('链接') or '').strip()
                    if not row['店铺'] and (retain_values or not has_row_id):
                        row['店铺'] = (ex.get('店铺') or '').strip()
                    if not row['备注'] and not has_row_id:
                        row['备注'] = (ex.get('备注') or '').strip()
                if uk in pending or (row['行ID'] and row['行ID'] in pending_ids):
                    raise ValueError(f'第 {idx} 行重复，同一国家、渠道、产品及五项配置只能有一条记录')
                pending.add(uk)
                pending_ids.add(row['行ID'])
                link_upserts.append((idx, row))

            deletes = [str(x).strip() for x in deletes_in if str(x).strip()]
            table_ops = []
            if link_upserts or deletes:
                table_ops.append(('链接运营表', link_upserts, deletes))

            # 直接新增产品/规格入公共产品树（无需审核流）
            added_to_tree = False
            if isinstance(add_tree_in, dict) and (add_tree_in.get('model') or '').strip():
                t_ind = str(add_tree_in.get('industry') or hint_ind or '').strip()
                t_br = str(add_tree_in.get('brand') or '').strip()
                t_md = T.source_model(aliases, t_ind, t_br, str(add_tree_in.get('model') or '').strip())
                if t_ind in T.INDUSTRIES and t_br and t_md:
                    t_c1 = str(add_tree_in.get('c1') or add_tree_in.get('配置1') or '').strip()
                    if t_ind in ('手机', '平板', 'PC') and t_c1:
                        t_c1 = _normalize_memstore_token(t_c1)
                    tree_row = {
                        '行ID': '',
                        '产业': t_ind,
                        '品牌': t_br,
                        '型号': t_md,
                        '系列': str(add_tree_in.get('series') or '').strip(),
                        '传播名': '',
                        '配置1': t_c1,
                        '配置2': str(add_tree_in.get('c2') or add_tree_in.get('配置2') or '').strip(),
                        '配置3': str(add_tree_in.get('c3') or add_tree_in.get('配置3') or '').strip(),
                        '配置4': '',
                        '配置5': str(add_tree_in.get('c5') or add_tree_in.get('配置5') or '').strip(),
                        '上一代产品': '',
                    }
                    trk = T.row_key_of('产品树', tree_row)
                    tree_exists = any(T.row_key_of('产品树', x) == trk for x in (store.tables.get('产品树') or ()))
                    if not tree_exists:
                        table_ops.append(('产品树', [(1, tree_row)], []))
                        added_to_tree = True

            prop_row = None
            if isinstance(proposal_in, dict) and (proposal_in.get('model') or '').strip():
                prop_row = _prepare_proposal_upsert_locked(store, proposal_in, operator)
                if prop_row is not None:
                    table_ops.append(('产品提议表', [(1, prop_row)], []))

            identity_scopes = {(rw.get('国家'), rw.get('产业')) for _, rw in link_upserts}
            for rid in deletes:
                old = existing_by_id.get(rid)
                if old:
                    identity_scopes.add((old.get('国家'), old.get('产业')))
            commit_res = _atomic_apply_ops_locked(
                store, table_ops, reason, operator,
                expected_version=expected_version, humanize_industry=hint_ind,
                identity_scopes=identity_scopes,
            )
            # 同步把新增平台注册进 ops-platforms.json
            plats_by_scope = defaultdict(list)
            for _, rw in link_upserts:
                if rw.get('国家') and rw.get('产业') and rw.get('平台'):
                    plats_by_scope[(rw['国家'], rw['产业'])].append(rw['平台'])
            for (p_cc, p_ind), p_list in plats_by_scope.items():
                cur_plats = _platforms_for_country_industry_locked(store, p_cc, p_ind)
                _register_ops_platforms_locked(store, p_cc, p_ind, cur_plats + p_list)

            link_results = commit_res['resultsByTable'].get('链接运营表') or []
            return {
                'ok': True,
                'savedLinks': len(link_upserts),
                'skippedExisting': skipped_existing,
                'deletedLinks': len(deletes),
                'addedToTree': added_to_tree,
                'proposalCreated': prop_row is not None,
                'summary': V.summarize(link_results) if link_results else None,
                'tablesVersion': commit_res['tablesVersion'],
            }


# ---------------- 3. 采后确认：独立树形表与原子回填 ----------------

def build_post_review_view(store, role, cc=None, week=None, status=None):
    cc_u = (cc or '').strip().upper()
    if cc_u == 'ALL' and role != 'admin':
        cc_u = ''
    want_status = (status or '').strip() or T.POST_REVIEW_OPEN
    want_week = (week or '').strip()
    with store.lock:
        countries = _countries_catalog_locked(store)
        if not cc_u and role != 'admin' and countries:
            cc_u = countries[0]['code']
        meta_idx = _build_product_meta_index_locked(store)
        all_rows = list(store.tables.get('采后确认表') or ())

        country_rows = [
            r for r in all_rows
            if not cc_u or cc_u == 'ALL' or (r.get('国家') or '').strip().upper() == cc_u
        ]
        weeks = sorted({(r.get('周') or '').strip() for r in country_rows if (r.get('周') or '').strip()}, reverse=True)
        if not want_week and weeks:
            open_weeks = sorted({
                (r.get('周') or '').strip() for r in country_rows
                if (r.get('状态') or '').strip() == T.POST_REVIEW_OPEN and (r.get('周') or '').strip()
            }, reverse=True)
            want_week = open_weeks[0] if open_weeks else weeks[0]

        index = _PreTargetIndex(store)
        scoped = []
        counts_by_type = {'all': 0, '需换链': 0, '缺货': 0, '异常价': 0}
        open_total = 0
        done_total = 0
        for r in country_rows:
            rw = (r.get('周') or '').strip()
            if want_week and want_week != 'ALL' and rw != want_week:
                continue
            st = (r.get('状态') or '').strip() or T.POST_REVIEW_OPEN
            if st == T.POST_REVIEW_OPEN:
                open_total += 1
            else:
                done_total += 1
            if want_status != 'ALL' and st != want_status:
                continue
            itype = (r.get('问题类型') or '').strip()
            counts_by_type['all'] += 1
            if itype in counts_by_type:
                counts_by_type[itype] += 1

            rcc = (r.get('国家') or '').strip().upper()
            ind = (r.get('产业') or '').strip()
            plat = (r.get('平台') or '').strip()
            br = (r.get('品牌') or '').strip()
            md = (r.get('型号') or '').strip()
            pm = meta_idx.get((ind, br.lower(), md.lower())) or {}

            resolved = _resolve_pre_target_locked(store, r, index=index)
            pre_row = index.by_id.get(resolved['preLinkId']) if resolved['status'] == 'matched' else None
            scoped.append({
                'rowId': (r.get('行ID') or '').strip(),
                'week': rw,
                'cc': rcc,
                'industry': ind,
                'platform': plat,
                'brand': br,
                'series': pm.get('series') or '',
                'model': md,
                'displayName': pm.get('displayName') or '',
                'c1': (r.get('配置1') or '').strip(),
                'c2': (r.get('配置2') or '').strip(),
                'c3': (r.get('配置3') or '').strip(),
                'c4': (r.get('配置4') or '').strip(),
                'c5': (r.get('配置5') or '').strip(),
                'specText': format_spec_text(ind, r),
                'option': T.link_details(r)[0], 'linkNo': T.link_details(r)[1],
                'issueType': itype,
                'summary': (r.get('采集情况') or '').strip(),
                'url': _safe_http_url(r.get('采集链接')),
                'screenshot': (r.get('截图') or '').strip(),
                'status': st,
                'resolution': (r.get('处理结果') or '').strip(),
                'newUrl': _safe_http_url(r.get('新链接')),
                'resolvedBy': (r.get('处理人') or '').strip(),
                'resolvedAt': (r.get('处理时间') or '').strip(),
                'note': (r.get('备注') or '').strip(),
                'preLinkId': resolved['preLinkId'] if resolved['status'] == 'matched' else '',
                'preLinkUrl': _safe_http_url(pre_row.get('链接')) if pre_row else '',
                'preLinkShop': (pre_row.get('店铺') or '').strip() if pre_row else '',
                'preSalesStatus': (pre_row.get('销售状态') or '').strip() if pre_row else '',
                'targetId': resolved['targetId'],
                'snapshotId': (r.get('清单快照') or '').strip(),
                'batchId': (r.get('采集批次') or '').strip(),
                'sourceEvidence': _parse_source_evidence(r.get('来源引用')),
                'matchStatus': resolved['status'],
                'matchReason': resolved['reason'],
                'matchCandidates': resolved['candidates'],
            })

        scoped.sort(key=lambda x: (
            _brand_sort_key(x['brand']),
            (x['series'] or 'zzz').lower(),
            x['model'].lower(),
            x['platform'].lower(),
            x['rowId'],
        ))

        return {
            'cc': cc_u or 'ALL',
            'week': want_week or 'ALL',
            'weeks': weeks,
            'status': want_status,
            'countries': countries,
            'counts': counts_by_type,
            'openTotal': open_total,
            'doneTotal': done_total,
            'badgeCount': _count_post_open_total_locked(store),
            'items': scoped,
            'tablesVersion': store._compute_tables_version_locked(),
        }


def resolve_post_review(store, payload, operator, expected_version=None):
    """采后单条原子处理：采后确认表 + 链接运营表（+ 可选补采任务）在同一锁与同一事务内原子落盘（P0-1 / P0-4）。"""
    row_id = str(payload.get('rowId') or '').strip()
    action = str(payload.get('action') or '').strip().lower()
    new_url = str(payload.get('newUrl') or '').strip()
    shop = str(payload.get('shop') or '').strip()
    note = str(payload.get('note') or '').strip()

    if not row_id:
        raise ValueError('缺少待处理行ID')
    allowed_actions = ('backfill_url', 'mark_na', 'confirm_oos', 'confirm_price_ok', 'keep_url', 'create_recrawl', 'reopen')
    if action not in allowed_actions:
        raise ValueError(f'不支持的处理动作：{action}')

    with store._publish_lock:
        with store.lock:
            store._check_expected_version_locked(expected_version)
            target = next((r for r in (store.tables.get('采后确认表') or ()) if (r.get('行ID') or '').strip() == row_id), None)
            if target is None:
                raise ValueError('找不到该采后确认记录，请刷新后重试')
            done = (target.get('状态') or '').strip() == T.POST_REVIEW_DONE
            if done and action != 'reopen':
                raise ValueError('该记录已处理。如需调整，请先重新打开。')
            if not done and action == 'reopen':
                raise ValueError('该记录已在待确认列表中。')

            updated = dict(target)
            now = _now_str()
            sync_link_mode = None
            create_recrawl = False
            open_recrawl_id = ''

            if action == 'reopen':
                updated['状态'] = T.POST_REVIEW_OPEN
                updated['处理结果'] = ''
                updated['处理人'] = ''
                updated['处理时间'] = ''
            else:
                updated['状态'] = T.POST_REVIEW_DONE
                updated['处理人'] = operator
                updated['处理时间'] = now
                if note:
                    updated['备注'] = note
                if action == 'backfill_url':
                    new_url = T.product_http_url(new_url)
                    if not new_url:
                        raise ValueError('请填写以 http:// 或 https:// 开头的新商品链接')
                    updated['处理结果'] = '已回填新链'
                    updated['新链接'] = new_url
                    sync_link_mode = 'url'
                elif action == 'mark_na':
                    updated['处理结果'] = '标为该渠道不售'
                    updated['新链接'] = ''
                    sync_link_mode = 'na'
                elif action == 'confirm_oos':
                    updated['处理结果'] = '确认当前缺货'
                elif action == 'confirm_price_ok':
                    updated['处理结果'] = '确认价格有效'
                elif action == 'keep_url':
                    updated['处理结果'] = '维持原链'
                elif action == 'create_recrawl':
                    updated['处理结果'] = '已转补采'
                    create_recrawl = True

            table_ops = [('采后确认表', [(1, updated)], [])]
            ind_ctx = (updated.get('产业') or '').strip()

            if sync_link_mode is not None:
                # 本次输入的「新链接」不能替自身证明目标身份。
                resolved = _resolve_pre_target_locked(store, target)
                if resolved['status'] != 'matched' or not resolved['preLinkId']:
                    reason_text = {
                        'screenshot_price_conflict': '截图价格冲突',
                        'screenshot_url_conflict': '截图网址冲突',
                        'screenshot_spec_conflict': '截图规格冲突',
                        'identity_key_mismatch': '完整身份键不一致',
                        'snapshot_expired': '清单快照不存在或已过期',
                        'target_deleted': '目标已删除',
                        'target_not_found': '目标不存在',
                        'multiple_spec_candidates': '存在多个规格候选',
                        'multiple_source_urls': '同一规格有多个采集网址，当前链接和采集时不一致',
                        'source_url_other_target': '采集网址现在属于清单中的其他商品、规格或渠道',
                        'same_price_multiple_candidates': '同价多候选',
                        'spec_conflict': '规格冲突',
                    }.get(resolved['reason'], '目标证据不足或存在冲突')
                    raise ValueError(f'无法写回：{reason_text}，请人工核查目标')
                existing_link = next(
                    (r for r in store.tables.get('链接运营表') or ()
                     if (r.get('行ID') or '').strip() == resolved['preLinkId']),
                    None,
                )
                if existing_link is None:
                    raise ValueError('无法写回：目标已删除，请人工核查')
                if (sync_link_mode == 'url' and target.get('问题类型') == '需换链'
                        and xlsx_io.same_excel_url(new_url, target.get('采集链接') or '')
                        and not xlsx_io.same_excel_url(new_url, existing_link.get('链接') or '')
                        and any(r.get('国家') == target.get('国家') and xlsx_io.same_excel_url(new_url, r.get('链接') or '')
                                for r in store.tables.get('链接运营表') or ())):
                    raise ValueError('这条采集网址已对应其他商品或规格，请填写已更正的链接')
                link_row = {
                    **existing_link,
                    '店铺': shop or (existing_link.get('店铺') or '').strip(),
                    '链接': new_url if sync_link_mode == 'url' else (existing_link.get('链接') or '').strip(),
                    '销售状态': T.LINK_SALES_ACTIVE if sync_link_mode == 'url' else T.LINK_SALES_NA,
                    '链接来源': T.LINK_SOURCE_MANUAL,
                }
                link_ops = [(1, link_row)]
                table_ops.append(('链接运营表', link_ops, []))

            if create_recrawl:
                cc_u = (updated.get('国家') or '').strip().upper()
                cn_name = next((c['name'] for c in _countries_catalog_locked(store) if c['code'] == cc_u), cc_u)
                task_row = {
                    '行ID': '',
                    '创建时间': now,
                    '国家编码': cc_u,
                    '国家名': cn_name,
                    '产业': ind_ctx,
                    '品牌': (updated.get('品牌') or '').strip(),
                    '型号': (updated.get('型号') or '').strip(),
                    '配置1': (updated.get('配置1') or '').strip(),
                    '配置2': (updated.get('配置2') or '').strip(),
                    '配置3': (updated.get('配置3') or '').strip(),
                    '配置4': (updated.get('配置4') or '').strip(),
                    '配置5': (updated.get('配置5') or '').strip(),
                    '平台': (updated.get('平台') or '').strip(),
                    '周': (updated.get('周') or '').strip(),
                    '原因': (updated.get('采集情况') or '').strip() or '采后确认转补采',
                    '状态': T.RECRAWL_OPEN,
                    '关联行ID': row_id,
                    '选款': T.link_details(updated)[0], '链接序号': T.link_details(updated)[1],
                    '备注': note or f'来自采后确认 {row_id}',
                }
                rk_t = T.row_key_of('补采任务', task_row)
                ex_task = next((t for t in (store.tables.get('补采任务') or ()) if T.row_key_of('补采任务', t) == rk_t), None)
                if ex_task is not None and ex_task.get('状态') == T.RECRAWL_OPEN:
                    # 已排入本周补采的任务沿用原创建时间、人工备注与关联记录。
                    open_recrawl_id = ex_task['行ID']
                else:
                    if ex_task is not None:
                        task_row['行ID'] = ex_task.get('行ID', '')
                    table_ops.append(('补采任务', [(1, task_row)], []))

            commit_res = _atomic_apply_ops_locked(
                store, table_ops, f'采后确认：{updated["处理结果"] or "重新打开"}', operator,
                expected_version=expected_version, humanize_industry=ind_ctx,
                identity_scopes=({(updated.get('国家'), updated.get('产业'))} if sync_link_mode is not None else None),
            )
            link_res = commit_res['resultsByTable'].get('链接运营表') or []
            rec_res = commit_res['resultsByTable'].get('补采任务') or []
            return {
                'ok': True,
                'rowId': row_id,
                'status': updated['状态'],
                'resolution': updated['处理结果'],
                'syncedLinkId': link_res[0].get('rowId') if link_res else '',
                'recrawlId': rec_res[0].get('rowId') if rec_res else open_recrawl_id,
                'tablesVersion': commit_res['tablesVersion'],
            }


# ---------------- 4. 采后 Excel 导入（爬虫异常页签 + 标准表/导出表无损重入） ----------------

_POST_CRAWLER_SHEETS = frozenset({
    '未入全量_具体原因', '不可采_没货', '高折扣加强复核',
    'WRONG_PRODUCT', 'WRONG_URL', 'OUT_OF_STOCK', 'PRICE_NOT_VISIBLE',
})


def _first_field(row, *candidates):
    for key in candidates:
        if key in row and (row[key] or '').strip():
            return str(row[key]).strip()
    low_map = {}
    for k, v in row.items():
        if v is None or not str(v).strip():
            continue
        lines = [seg.strip().lower() for seg in str(k).splitlines() if seg.strip()]
        for seg in lines:
            low_map.setdefault(seg, str(v).strip())
        low_map.setdefault(str(k).strip().lower(), str(v).strip())
    for key in candidates:
        hit = low_map.get(key.lower())
        if hit:
            return hit
    return ''


def _is_technical_retry_only(issue_type, reason, next_step):
    blob = f'{issue_type} {reason} {next_step}'.lower()
    return any(tok in blob for tok in _TECH_SKIP_ISSUES)


def _crawler_issue(sheet, row):
    """异常页签可混放错品、缺货和无报价。先看行级原因，页签名仅兜底。"""
    kind = _first_field(row, 'issue_type', '问题类型', '异常类型', 'Phase3状态', 'stock_status')
    state = _first_field(row, '最终状态', 'status')
    reason = _first_field(row, '具体原因', 'reason', '具体阻断点', 'blocker', '阻断点',
                          '未入全量_具体原因', 'visual_notes', '原因', 'notes')
    code = (kind or state or sheet).upper()
    summary = reason or kind or state
    # 同一终态下既有截图任务失败，也有采集器明确记录的源网址失效。
    if state.upper() == 'MISSING_SCREENSHOT' and code == 'PHASE1_TERMINAL_FAILURE':
        if reason.casefold().startswith('source_url_dead:'):
            return '需换链', summary
        return None
    if (reason.casefold().startswith('platform_rate_limit_pending') or reason.startswith('点选目标规格超时')
            or ('年龄验证' in reason and '拦截页' in reason)
            or (code == 'SUMMARY' and '占位' in reason and '未加载' in reason)):
        return None
    if code in ('RETRY', 'TIMEOUT', 'CAPTCHA', 'DUPLICATE_EVIDENCE') or _is_technical_retry_only(
            code, reason, _first_field(row, '下一步')):
        return None
    # 商品已对上但报价或卖家不可核实，保留原址进入价格复核。
    # 特别是 PRICE_CONFLICT 不能被下方的规格冲突规则吞掉。
    if code in ('PRICE_NOT_VISIBLE', 'PRICE_NOT_CONFIRMED', 'PRICE_MISSING', 'NO_VALID_PRICE',
                'PRICE_RANGE', 'PRICE_RANGE_OVER_20USD', 'PRICE_SUSPECT', 'PRICE_CONFLICT',
                'SELLER_NOT_VISIBLE', '卖家不可见', '价格不可见', '异常价'):
        return '异常价', summary or '请复核目标规格的成交价及卖家'
    if code in ('WRONG_PRODUCT', 'WRONG_PRODUCT_LINK', 'WRONG_URL', 'DEAD_OR_REDIRECT_URL',
                'NOT_PRODUCT_PAGE', 'IDENTITY_MISMATCH', 'REFURBISHED_LISTING', 'SKU_MISMATCH',
                '错型号/错商品', '需换链接', '需换链') or code.endswith('_CONFLICT'):
        return '需换链', summary or '商品或规格与目标不符'
    if code in ('OUT_OF_STOCK', 'OUT_OF_STOCK_PRICE_MISSING', 'OUT_OF_STOCK_NO_VALID_PRICE', '缺货'):
        return '缺货', summary or '目标规格页面显示无库存'
    if any(t in reason.lower() for t in ('无库存', '缺货', 'out_of_stock', 'currently unavailable', 'indispon')):
        return '缺货', summary
    if code == 'OUT_OF_STOCK_OR_NO_PRICE':
        return '异常价', summary or '请核实库存和报价'
    if sheet == '不可采_没货' or sheet == 'OUT_OF_STOCK':
        return '缺货', summary or '目标规格页面显示无库存'
    if sheet in ('PRICE_NOT_VISIBLE', '待复核'):
        return '异常价', summary or '请复核目标规格的成交价'
    return '需换链', summary or '链接与目标规格/型号不符'


def _format_discount_summary(sell_local, rrp_local, discount, flag):
    parts = []
    if sell_local:
        parts.append(f'实抓价 {sell_local}')
    if rrp_local:
        parts.append(f'划线价 {rrp_local}')
    if discount:
        try:
            d = float(discount)
            pct = f'{d * 100:.0f}%' if abs(d) <= 1.5 else f'{d:.0f}%'
            parts.append(f'折扣 {pct}')
        except ValueError:
            parts.append(f'折扣 {discount}')
    if flag:
        parts.append(flag)
    return ' · '.join(parts) if parts else '高折扣待复核'


def _read_csv_rows(raw_bytes):
    text = None
    for enc in ('utf-8-sig', 'gb18030'):
        try:
            text = raw_bytes.decode(enc)
            break
        except UnicodeDecodeError:
            continue
    if text is None:
        text = raw_bytes.decode('utf-8-sig', errors='replace')
    rd = csv.DictReader(io.StringIO(text))
    cols = [c.strip() for c in (rd.fieldnames or ()) if c and c.strip()]
    if len(cols) != len(set(cols)):
        raise ValueError('文件有重复列名，请先合并同名列')
    rows = []
    for r in rd:
        if None in r or any(v is None for v in r.values()):
            raise ValueError(f'第 {rd.line_num} 行的列数与表头不一致，请检查逗号和引号')
        rows.append((rd.line_num, {k.strip(): (v or '').strip() for k, v in r.items() if k}))
    return cols, rows


def _tablet_catalog(store):
    exact = set()
    variants = defaultdict(set)
    by_base = defaultdict(set)
    for row in store.tables.get('产品树') or ():
        if row.get('产业') != '平板':
            continue
        brand, model = row['品牌'].strip().upper(), row['型号'].strip()
        exact.add(('平板', brand, model))
        variants[brand, V.nk(model)].add(model)
        size, base = V.extract_tablet_size(model)
        if size:
            by_base[brand, V.nk(base)].add(size)
    unique = {key: next(iter(items)) for key, items in variants.items() if len(items) == 1}
    return exact, unique, by_base


def _tablet_model(catalog, ind, brand, model, sku, *, preserve_unsized=False):
    """与原始清洗共用英寸规则。不同屏幕尺寸是不同型号，配置3只存屏幕工艺。"""
    if ind != '平板':
        return model
    exact, unique, by_base = catalog
    size, _ = V.extract_tablet_size(sku)
    existing, base = V.extract_tablet_size(model)
    brand = brand.upper()
    if not size:
        # 部分采集表省略英寸符号。只接受“尺寸 + 网络 / RAM+ROM”且产品树已列出的尺寸。
        short = re.match(r'^\s*(\d{1,2}(?:\.\d+)?)\s+(?:wi[- ]?fi|cellular|蜂窝|[45]g|lte)'
                         r'\s*/\s*\d+\s*\+\s*\d+\s*[gt]b\b', sku or '', re.I)
        if short:
            candidate, _ = V.extract_tablet_size(short[1] + "'")
            if candidate and candidate in by_base.get((brand, V.nk(base)), ()):
                size = candidate
    if size and existing and size != existing:
        raise ValueError('型号与规格的屏幕尺寸不同，请核对')
    if (not preserve_unsized and not size and not existing and ('平板', brand, model) not in exact
            and len(by_base[brand, V.nk(model)]) > 1):
        raise ValueError('产品树中有多个屏幕尺寸，请补充尺寸')
    return V.merge_tablet_size_into_model(model, size, brand, ind, exact, unique)[0]


def _extract_post_slots(ind, sr):
    """标准/导出表重入时：优先读自然列与 V2.1 配置1..5，全空时自动解析「规格 / 型号规格 / sku」（P1-4 / P1-8 无损回环）。"""
    # 先解读有位置的列，明细表的普通“颜色”不覆盖同表中的特殊颜色。无独立列时才拆规格串。
    raw = _first_field(sr, '型号规格', 'sku')
    export = _first_field(sr, '规格')
    values = {k: sr[k] for k in (*T.CONFIG_COLS, *T.LEGACY_SPEC_ALIASES) if k in sr}
    structured = T.migrate_config_row({'产业': ind, **values}, legacy_pc='配置5' not in sr)
    slots = {key: (structured.get(key) or '').strip() for key in T.CONFIG_COLS}
    for field in INDUSTRY_COLUMN_SPECS.get(ind, ()):
        key, label = field['slot'], field['label']
        if key == '配置5' and (raw or any(c in sr for c in T.CONFIG_COLS) or '特殊颜色' in sr):
            label = '特殊颜色'
        value = _first_field(sr, label)
        if key == '配置1' and ind in ('手机', '平板', 'PC'):
            slots[key] = _normalize_memstore_token(slots[key])
            value = _normalize_memstore_token(value)
        if value and slots[key] and value.casefold() != slots[key].casefold():
            raise ValueError(f'{label}存在两个不同的值（{slots[key]} / {value}）')
        slots[key] = slots[key] or value
    if slots['配置4']:
        raise ValueError('预留列须留空，请将材质或屏幕工艺填至对应列')
    if ind in ('手机', '平板', 'PC') and re.match(r'^[45]G(?:$|[+/])', slots['配置1']):
        raise ValueError('请将网络和存储分列填写，4G 或 5G 不能作为内存')
    # 有结构化列时，空白可能是有意保留的粗粒度。仅在缺少对应列的情况下用原规格补全。
    if raw or export:
        parsed = parse_sku_into_slots(ind, raw or export, from_export=not raw)
        if not raw and ind in ('手机', '平板', '穿戴') and not any(parsed[c] for c in T.CONFIG_COLS[:3]):
            inferred = parse_sku_into_slots(ind, export)
            if any(inferred.values()):
                parsed = inferred
        structured_values = any(slots.values())
        for key in T.CONFIG_COLS:
            if not slots[key] and (not structured_values or key not in structured):
                slots[key] = parsed[key]
    return slots


def _price_key(raw):
    try:
        price = Decimal(str(raw or '').strip())
        if not price.is_finite() or price <= 0 or price.adjusted() not in range(-6, 16):
            return ''
        return str(price.normalize())
    except (InvalidOperation, ValueError):
        return ''


_RETURN_COUNTRY = ('国家', '国家编码', '国家/地区', 'country_region', 'country')
_RETURN_WEEK = ('周', '周次', 'period', '时间周期', '采集周期', 'week')
_RETURN_URL = ('采集链接', 'URL', '网址链接', '链接')
_POST_EXPORT_FIELDS = ('截图', '清单快照', '采集批次', '目标ID', '来源引用')


def _export_source_columns(rows):
    """长来源可能通过数据库的字节数校验，却超过 Excel 单格的 32767 个 UTF-16 单元。"""
    hidden = list(_POST_EXPORT_FIELDS)
    for row in rows:
        value = row.get('来源引用') or ''
        if len(value.encode('utf-16-le')) <= 32767 * 2:
            continue
        # 每个 Unicode 字符最多两个 UTF-16 单元。正常短记录仍使用原列。
        parts = [value[i:i + 16000] for i in range(0, len(value), 16000)]
        row['来源引用'] = f'parts:{len(parts)}:{hashlib.sha256(value.encode()).hexdigest()}'
        for index, part in enumerate(parts, 1):
            col = f'来源引用分段{index}'
            if col not in hidden:
                hidden.append(col)
            row[col] = part
    return hidden


def _read_post_source(row, line):
    value = _first_field(row, '来源引用')
    if value.startswith('parts:'):
        marker = re.fullmatch(r'parts:([0-9]{1,5}):([0-9a-f]{64})', value)
        if marker and 1 <= int(marker[1]) <= len(row):
            # 分段首尾可能落在原始文字的空格中，不能逐格 strip。
            restored = ''.join(row.get(f'来源引用分段{i}', '') for i in range(1, int(marker[1]) + 1))
            if hashlib.sha256(restored.encode()).hexdigest() == marker[2]:
                return restored
        raise ValueError(f'第 {line} 行采集来源不完整，请使用未损坏的采后确认导出表')
    return value


def _return_scope(store, row, default_cc='', default_week=''):
    """筛选值只能补空白，不能替换文件里无法识别的国家或周次。"""
    cc = _first_field(row, *_RETURN_COUNTRY)
    wk = _first_field(row, *_RETURN_WEEK)
    return (normalize_country(cc, store, '') if cc else default_cc,
            normalize_week(wk) if wk else default_week)


def _return_defaults(store, full_rows, stats, cc, week):
    """缺国家或周次的异常页仅继承文件内唯一值。多国、多周和相互矛盾的证据不猜。"""
    countries, weeks = set(), set()
    for _, row in full_rows:
        country = _first_field(row, *_RETURN_COUNTRY)
        period = _first_field(row, *_RETURN_WEEK)
        if country:
            countries.add(normalize_country(country, store))
        if period:
            weeks.add(normalize_week(period))
    for _, row in stats:
        fields = [str(v).strip() for v in row.values() if str(v or '').strip()]
        if len(fields) < 2:
            continue
        label, value = fields[:2]
        if label.casefold() in _RETURN_COUNTRY:
            countries.add(normalize_country(value, store))
        elif label.casefold() in _RETURN_WEEK or re.match(r'^(?:数据|采集|时间)?周期(?:\s|[（(]|$)', label):
            weeks.add(normalize_week(value))
    # 集合为空时文件未声明范围，才可使用页面上指定的国家/周次。
    def unique(values, fallback):
        if not values:
            return fallback
        return next(iter(values)) if len(values) == 1 else ''
    return unique(countries, cc), unique(weeks, week)


def _return_url(row, hrefs, *fields):
    # 显示文字为“打开”时取同一列的实际超链接，不借用截图等其他列的链接。
    shown = _safe_http_url(_first_field(row, *fields))
    target = _safe_http_url(_first_field(hrefs, *fields))
    if shown and target and not xlsx_io.same_excel_url(shown, target):
        raise ValueError('采后清单中的网址与超链接目标不同，请检查对应链接列')
    return shown or target


def _full_data_candidate(store, fr, line_no, hrefs, stat_cc, stat_wk):
    raw_url = _return_url(fr, hrefs.get(line_no, {}), *_RETURN_URL)
    ind = normalize_industry(_first_field(fr, 'category', '品类', '产业'), '')
    cc, week = _return_scope(store, fr, stat_cc, stat_wk)
    sku = _first_field(fr, 'sku', '型号规格')
    return {
        'line': line_no,
        'week': week,
        'country': cc,
        'industry': ind,
        'platform': _first_field(fr, 'platform', '平台'),
        'brand': _first_field(fr, 'brand', '品牌'),
        'model': _first_field(fr, 'model', '型号', '产品名称'),
        'sku': sku,
        'slots': _extract_post_slots(ind, fr),
        'price': _first_field(fr, 'Platform selling_price_local', '平台成交价-本币', 'sell_local'),
        'rrp': _first_field(fr, 'Platform RRP_local', '平台建议零售价-本币', '平台划线价', 'rrp_local'),
        'url': _safe_http_url(raw_url),
        'screenshot': _first_field(fr, 'screenshot_name', 'screenshot', '截图命名', '截图名称', '截图'),
    }


def _discount_source_industry(scoped, row, shot, url, sell, rrp):
    """仅在回传明确已入全量、同国同周同渠道的唯一截图、原址与两项价格一致时补空产业。"""
    if not shot or not url or _first_field(row, 'in_full').upper() != 'Y':
        return ''
    if not _price_key(sell) or not _price_key(rrp):
        return ''
    hits = [c for c in scoped if c['screenshot'] == shot]
    if len(hits) != 1:
        return ''
    hit = hits[0]
    if (not hit['url'] or not xlsx_io.same_excel_url(url, hit['url'])
            or _price_key(sell) != _price_key(hit['price']) or _price_key(rrp) != _price_key(hit['rrp'])):
        return ''
    return hit['industry']


def _candidate_key(candidate):
    return {
        'cc': candidate['country'], 'industry': candidate['industry'], 'platform': candidate['platform'],
        'brand': candidate['brand'], 'model': candidate['model'],
        **{f'c{i}': candidate['slots'].get(f'配置{i}', '') for i in range(1, 6)},
    }


def _discount_resolution(status, reason, candidates):
    return {
        'status': status,
        'reason': reason,
        'candidate_keys': [_candidate_key(c) for c in candidates],
    }


def _candidate_missing_evidence(candidate, *, allow_empty_sku=False):
    for field, reason in (
        ('price', 'candidate_missing_price'),
        ('url', 'candidate_missing_url'),
        ('sku', 'candidate_missing_sku'),
        ('brand', 'candidate_missing_brand'),
        ('model', 'candidate_missing_model'),
    ):
        if field == 'sku' and allow_empty_sku:
            continue
        value = candidate.get(field)
        if not str(value or '').strip() or (field == 'price' and not _price_key(value)):
            return reason
    return ''


def _resolve_discount_candidate(store, sr, scoped, cc, ind, plat, *, verified_full=False):
    shot = _first_field(sr, 'screenshot_name', 'screenshot', '截图命名', '截图名称', '截图')
    url = _safe_http_url(_first_field(sr, *_RETURN_URL))
    sell = _first_field(sr, 'sell_local', 'Platform selling_price_local')
    br = _first_field(sr, 'brand', '品牌')
    md = _first_field(sr, 'model', '型号', '产品名称')
    sku = _first_field(sr, 'sku', '型号规格', '规格')
    if shot:
        pool = [c for c in scoped if c['screenshot'] and c['screenshot'] == shot]
        if not pool:
            return None, _discount_resolution('unmatched', 'screenshot_not_found', []), []
        if len(pool) > 1:
            return None, _discount_resolution('ambiguous', 'screenshot_multiple_candidates', pool), pool
        hit = pool[0]
        # 可选规格两边都为空才保留粗粒度。穿戴和 IoT 还须全量截图、网址、成交价、划线价全部一致。
        optional = ind == '音频' or (verified_full and ind in ('穿戴', 'IoT'))
        no_spec = (optional and not sku and not hit['sku'] and not any(hit['slots'].values())
                   and not any(_extract_post_slots(ind, sr).values()) and url and _price_key(sell)
                   and xlsx_io.same_excel_url(url, hit['url']) and _price_key(sell) == _price_key(hit['price']))
        reason = _candidate_missing_evidence(hit, allow_empty_sku=no_spec)
        if reason:
            return hit, _discount_resolution('conflict', reason, pool), pool
        if sell and hit['price'] and _price_key(sell) != _price_key(hit['price']):
            reason = 'screenshot_price_conflict'
        elif url and hit['url'] and _norm_url_key(url) != _norm_url_key(hit['url']):
            reason = 'screenshot_url_conflict'
        elif br and hit['brand'] and _norm_tok(br) != _norm_tok(hit['brand']):
            reason = 'screenshot_brand_conflict'
        elif md and hit['model'] and _norm_tok(md) != _norm_tok(hit['model']):
            reason = 'screenshot_model_conflict'
        else:
            incoming_slots = _extract_post_slots(ind, sr)
            if any(
                incoming_slots[c] and hit['slots'][c]
                and _norm_slot_val(ind, c, incoming_slots[c]) != _norm_slot_val(ind, c, hit['slots'][c])
                for c in T.CONFIG_COLS
            ):
                reason = 'screenshot_spec_conflict'
        if reason:
            return hit, _discount_resolution('conflict', reason, pool), pool
        return hit, _discount_resolution('matched', 'unique_screenshot_candidate', pool), pool

    incoming_slots = _extract_post_slots(ind, sr)
    pool = []
    for candidate in scoped:
        if url and _norm_url_key(url) != _norm_url_key(candidate['url']):
            continue
        if sell and _price_key(sell) != _price_key(candidate['price']):
            continue
        if br and _norm_tok(br) != _norm_tok(candidate['brand']):
            continue
        if md and _norm_tok(md) != _norm_tok(candidate['model']):
            continue
        if any(
            incoming_slots[c] and candidate['slots'][c]
            and _norm_slot_val(ind, c, incoming_slots[c]) != _norm_slot_val(ind, c, candidate['slots'][c])
            for c in T.CONFIG_COLS
        ):
            continue
        pool.append(candidate)
    complete = all((url, sell, br, md, sku))
    if complete and len(pool) == 1:
        missing = _candidate_missing_evidence(pool[0])
        if missing:
            return pool[0], _discount_resolution('conflict', missing, pool), pool
        return pool[0], _discount_resolution('matched', 'unique_combined_evidence', pool), pool
    if len(pool) > 1:
        return pool[0], _discount_resolution('ambiguous', 'same_price_multiple_candidates', pool), pool
    if pool:
        return pool[0], _discount_resolution('unmatched', 'insufficient_combined_evidence', pool), pool
    return None, _discount_resolution('unmatched', 'combined_evidence_not_found', []), []


def _read_target_mapping(raw_bytes, sheets):
    if '_采集目标映射' not in sheets:
        return {}, {}
    _, rows, _ = xlsx_io.read_xlsx_rows(raw_bytes, '_采集目标映射')
    out = {}
    errors = {}
    seen_source_keys = {}
    required_fields = {'cc', 'industry', 'platform', 'brand', 'model', 'c1', 'c2', 'c3', 'c4', 'c5'}
    for line_no, row in rows:
        encoded_source_key = _first_field(row, 'source_row_key')
        source_row_key = encoded_source_key
        if encoded_source_key.startswith('"'):
            try:
                source_row_key = json.loads(encoded_source_key)
            except ValueError:
                source_row_key = None
        target_id = _first_field(row, 'target_id', '目标ID')
        snapshot_id = _first_field(row, 'snapshot_id', '清单快照')
        batch_id = _first_field(row, 'batch_id', '采集批次')
        error_key = encoded_source_key or '*'
        if not isinstance(source_row_key, str) or not source_row_key or not target_id:
            errors[error_key] = {'status': 'conflict', 'reason': 'invalid_target_mapping', 'candidate_keys': []}
            continue
        if source_row_key in seen_source_keys:
            previous_key = seen_source_keys[source_row_key]
            out.pop(previous_key, None)
            errors[previous_key] = {'status': 'conflict', 'reason': 'duplicate_source_row_key', 'candidate_keys': []}
            errors[error_key] = {'status': 'conflict', 'reason': 'duplicate_source_row_key', 'candidate_keys': []}
            continue
        seen_source_keys[source_row_key] = error_key
        if not snapshot_id:
            errors[error_key] = {'status': 'conflict', 'reason': 'snapshot_required', 'candidate_keys': []}
            continue
        if not batch_id:
            errors[error_key] = {'status': 'conflict', 'reason': 'batch_required', 'candidate_keys': []}
            continue
        if batch_id != snapshot_id:
            errors[error_key] = {'status': 'conflict', 'reason': 'batch_mismatch', 'candidate_keys': []}
            continue
        try:
            full_key = json.loads(_first_field(row, '完整键'))
        except (TypeError, ValueError):
            full_key = None
        if (
            not isinstance(full_key, dict) or not required_fields <= set(full_key) <= required_fields | {'option', 'linkNo'}
            or any(not isinstance(value, str) for value in full_key.values())
            or ('linkNo' in full_key and not re.fullmatch(r'[2-9]|[1-9][0-9]{1,2}', full_key['linkNo']))
            or ('option' in full_key and not full_key['option'].strip())
            or any(not full_key.get(field, '').strip() for field in ('cc', 'industry', 'platform', 'brand', 'model'))
        ):
            errors[error_key] = {'status': 'conflict', 'reason': 'invalid_mapping_key', 'candidate_keys': []}
            continue
        out[encoded_source_key] = {
            'source_row_key': source_row_key,
            'target_id': target_id,
            'snapshot_id': snapshot_id,
            'batch_id': batch_id,
            'key': _clean_target_key(full_key),
            'line': line_no,
        }
    return out, errors


def _align_legacy_discount_capacity(existing_by_key, incoming, verified_lines):
    """旧采后表曾把同页其他容量写到异常价记录。仅凭重新核明的完整证据找回原行 ID。"""
    if not verified_lines:
        return {}
    fields = tuple(k for k in T.TABLES['采后确认表']['key'] if k != '配置1') + (
        '截图', '采集链接', '采集情况', '备注',
    )

    def evidence(row):
        return tuple(row.get(k, '') for k in fields)

    def shot_key(row):
        return tuple(row.get(k, '') for k in ('周', '国家', '产业', '平台', '截图'))

    previous = defaultdict(list)
    for old_key, old in existing_by_key.items():
        if old.get('问题类型') == '异常价' and old.get('产业') == '手机':
            previous[shot_key(old)].append((old_key, old))

    # 同一规格可能有多张颜色截图。只有作为该规格主记录的截图能决定行 ID。
    first = {}
    counts = Counter()
    for line, row in incoming:
        first.setdefault(T.row_key_of('采后确认表', row), (line, row))
        counts[shot_key(row)] += 1
    moves = []
    for key, (line, row) in first.items():
        if line not in verified_lines or key in existing_by_key:
            continue
        token = shot_key(row)
        if counts[token] != 1 or len(previous[token]) != 1:
            continue
        old_key, old = previous[token][0]
        if not _untouched_legacy_post(old) or evidence(old) != evidence(row):
            continue
        moves.append((old_key, key, old))
    # 只调整本批查找表。旧容量有独立采价时仍可在同一次事务中新增。
    for old_key, key, old in moves:
        del existing_by_key[old_key]
        existing_by_key[key] = old
    return {old['行ID']: key for _, key, old in moves}


def _untouched_legacy_post(row):
    return (row.get('行ID') and row.get('状态') == T.POST_REVIEW_OPEN
            and not any(row.get(k) for k in ('处理结果', '新链接', '处理人', '处理时间',
                                              '来源引用', '目标ID', '清单快照', '采集批次')))


def _legacy_post_refinement(old, new, *, linked, verified_discount, explicit_issue):
    """只允许旧解析器确实丢过的维度，不能拿同址、相似型号或新周的规格猜旧规格。"""
    diff = {k for k in T.TABLES['采后确认表']['key'] if (old.get(k) or '') != (new.get(k) or '')}
    if diff == {'问题类型'}:
        return explicit_issue and old['问题类型'] == '缺货' and new['问题类型'] == '需换链'
    if diff and diff <= set(T.LINK_DETAIL_COLS):
        return linked and not T.link_detail_key(old)
    if verified_discount and new['问题类型'] == '异常价':
        # 旧折扣表也可能取到同址的另一款。只有同批另有原规格且两行各自命中唯一实拍截图才可改挂。
        if new['产业'] == '穿戴' and diff == {'配置3'}:
            return not old.get('配置3') and bool(new.get('配置3'))
        if new['产业'] == '手机' and diff == {'型号', '配置1'}:
            return bool(new.get('配置1'))
    size, base = V.extract_tablet_size(new['型号'])
    if new['产业'] == '平板' and size and base == old['型号']:
        if diff == {'型号'}:
            return True
        # 旧折扣表曾取到同页另一版本。须有完整截图、同网址同价的唯一全量行。
        return (verified_discount and diff <= {'型号', '配置1', '配置2'}
                and not old.get('配置1') and bool(new.get('配置1')) and bool(new.get('配置2')))
    if new['产业'] != '手机' or diff != {'配置1'}:
        return False
    capacity = re.fullmatch(r'(\d{1,2})\+(\d+(?:GB|TB))', new.get('配置1', ''))
    return bool(capacity and (old.get('配置1') or '') in ('', capacity[1] + 'GB', capacity[2]))


def _align_legacy_post_rows(existing, incoming, linked, verified_discounts, explicit_issues):
    """用旧导入器保存的页签和原始行键找回未处理任务。仅用于无快照的原始爬虫表。"""
    def token(r):
        return tuple(r.get(k) for k in ('周', '国家', '产业', '平台', '品牌', '备注'))

    def key(r):
        return T.row_key_of('采后确认表', r)

    old_by_ref = defaultdict(list)
    for old in existing.values():
        old_by_ref[token(old)].append(old)
    counts = Counter(token(row) for _, row in incoming)
    key_counts = Counter(key(row) for _, row in incoming)
    verified = {}
    for line, row in incoming:
        ref = token(row)
        if counts[ref] != 1 or len(old_by_ref[ref]) != 1 or not row.get('采集情况'):
            continue
        old = old_by_ref[ref][0]
        if not _untouched_legacy_post(old) or any((row.get(k) or '') != (old.get(k) or '')
                                                for k in ('截图', '采集情况', '采集链接')):
            continue
        doc = _parse_source_evidence(row.get('来源引用'))
        if len(doc['sources']) != 1 or doc.get('resolution', {}).get('status', 'matched') != 'matched':
            continue
        source = doc['sources'][0]
        if (not source['row_key'] or row.get('备注') != source['sheet'] + ' · ' + source['row_key']
                or row.get('目标ID') or row.get('清单快照')):
            continue
        verified[line] = (row, old, doc)

    discount_keys = {key(row): row for line, row in incoming if line in verified_discounts}
    old_at_dest = {key(row): (line, row) for line, (row, old, _) in verified.items() if key(old) == key(row)}
    moves, folded = {}, []
    for line, (row, old, doc) in verified.items():
        src, dest = key(old), key(row)
        if src == dest:
            continue
        if src in key_counts:
            peer = discount_keys.get(src)
            if (line not in verified_discounts or not peer or key_counts[src] != 1 or dest in existing
                    or peer['截图'] == row['截图'] or peer['采集链接'] != row['采集链接']):
                continue
        elif old['问题类型'] == '异常价' and row['产业'] in ('穿戴', '手机'):
            continue
        if not _legacy_post_refinement(old, row, linked=line in linked, verified_discount=line in verified_discounts,
                                       explicit_issue=line in explicit_issues):
            continue
        if dest not in existing and key_counts[dest] == 1:
            del existing[src]
            existing[dest] = old
            moves[old['行ID']] = dest
            continue
        # 两个原始颜色行指向同一现役链接和同一完整规格。仅合并两份均可独立验证的未处理记录。
        if (dest not in old_at_dest or key_counts[dest] != 2 or line not in linked
                or old.get('配置1') or row['产业'] != '手机' or row['问题类型'] != '缺货'
                or not re.fullmatch(r'Q[0-9]+', old['行ID'])):
            continue
        peer_line, peer = old_at_dest[dest]
        if (peer_line not in linked or not row['截图'] or not peer['截图'] or row['截图'] == peer['截图']
                or not row['采集链接'] or row['采集链接'] != peer['采集链接']
                or row['采集情况'] != peer['采集情况'] or row['采集批次'] != peer['采集批次']):
            continue
        doc['sources'][0]['legacy_post_id'] = old['行ID']
        row['来源引用'] = _encode_source_evidence(doc['sources'], doc.get('resolution'))
        folded.append(old['行ID'])
    return moves, folded


def _upgrade_raw_sku_keys(existing, incoming, batch_id):
    """精确重放旧导入时丢失的 PC 标签和明示选款，只接受同文件、原行、原图、原址及原说明。"""
    def key(row):
        return T.row_key_of('采后确认表', row)

    def marker(ref):
        return tuple(ref.get(k, '') for k in
                     ('batch_id', 'sheet', 'line', 'row_key', 'screenshot', 'url', 'summary'))

    def correction(old, new):
        diff = {k for k in T.TABLES['采后确认表']['key'] if old.get(k) != new.get(k)}
        sku = _parse_source_evidence(new['来源引用'])['sources'][0].get('sku', '')
        if diff == {'选款'} and not T.link_detail_key(old):
            choice = reconciliation.option_for_spec(new['产业'], new['型号'], sku)
            return bool(choice and choice == new['选款'])
        if new['产业'] != 'PC' or not diff or not diff <= {'配置1', '配置2'}:
            return False
        # 旧版先取第一个独立的存储数，再把其余内容整个当作处理器。
        if not _PC_LABELED.fullmatch(sku):
            return False
        previous = _pc_unlabeled_slots(sku)
        return (old['配置1'], old['配置2']) == previous

    # 旧 CSV 可能把批次列误认成价格表的「版本」。只允许用每个来源内的同批文件标识补证。
    eligible = [r for r in existing.values() if (r.get('采集批次') or batch_id) == batch_id
                and r.get('来源引用') and not (r.get('清单快照') or r.get('目标ID'))]
    if not eligible:
        return {}, set()
    pending = {}
    for line, row in incoming:
        doc = _parse_source_evidence(row.get('来源引用'))
        if len(doc['sources']) != 1 or doc.get('resolution', {}).get('status', 'matched') != 'matched':
            continue
        ref = doc['sources'][0]
        if not ref.get('sku') or ref.get('batch_id') != batch_id or not all(marker(ref)):
            continue
        pending[marker(ref)] = (line, row, ref['sku'])

    moves, protected = {}, set()
    for old in eligible:
        doc = _parse_source_evidence(old['来源引用'])
        parts = doc['sources']
        if not parts or doc.get('resolution', {}).get('status', 'matched') != 'matched':
            continue
        matches = [pending[marker(s)] for s in parts if marker(s) in pending]
        if not matches or not all(correction(old, r) for _, r, _ in matches):
            continue
        # 人工结论、混合批次和目标冲突一律保留，不重复建立同一份证据的待办。
        primary = [r for _, r, _ in matches if all(
            old.get(k) == r.get(k) for k in ('备注', '截图', '采集链接', '采集情况'))]
        if (len(matches) != len(parts) or len(primary) != 1
                or old.get('状态') != T.POST_REVIEW_OPEN
                or any(old.get(k) for k in ('处理结果', '新链接', '处理人', '处理时间'))
                or any(s.get('legacy_post_id') or s.get('target_id') or s.get('snapshot_id')
                       or s.get('sku') and s['sku'] != pending[marker(s)][2] for s in parts)
                or any(key(r) in existing for _, r, _ in matches)):
            protected.update(line for line, _, _ in matches)
            continue
        # 全部原证据已经逐条复验。按新键再次归组，旧 ID 只跟随主截图，其他选款有自己的行。
        dest = key(primary[0])
        del existing[key(old)]
        existing[dest] = {**old, '来源引用': ''}
        moves[old['行ID']] = dest
    return moves, protected


def _receipt_digest(row):
    raw = json.dumps(row, sort_keys=True, ensure_ascii=False, separators=(',', ':'))
    return hashlib.sha256(raw.encode('utf-8')).hexdigest()


def _superseded_post_sources(store, rows, workbook_sha):
    """离线合并回传时已核实的旧异常。仅原件、原行和后续报价均未改变时生效。"""
    path = os.path.join(store.data_dir, 'ops-superseded-receipts.json')
    try:
        with open(path, encoding='utf-8') as f:
            doc = json.load(f)
    except (OSError, ValueError):
        return set()
    if not isinstance(doc, dict) or doc.get('version') != 1 or not isinstance(doc.get('files'), dict):
        return set()
    proofs = doc['files'].get(workbook_sha)
    if not isinstance(proofs, dict) or not proofs:
        return set()
    ids = {p['priceId'] for p in proofs.values() if isinstance(p, dict) and isinstance(p.get('priceId'), str)}
    prices = {p['行ID']: p for p in store.tables.get('价格主表', ()) if p.get('行ID') in ids}
    skipped = set()
    for line, row in rows:
        evidence = _parse_source_evidence(row.get('来源引用'))
        if len(evidence['sources']) != 1 or evidence.get('resolution'):
            continue
        ref = evidence['sources'][0]
        proof = proofs.get(_receipt_digest(ref))
        if not isinstance(proof, dict) or not isinstance(proof.get('priceId'), str):
            continue
        price = prices.get(proof['priceId'])
        if not price or proof.get('priceDigest') != _receipt_digest(price):
            continue
        try:
            earlier = date.fromisoformat(proof['observedDate'])
            later = date.fromisoformat(price['采集日期'])
        except (KeyError, TypeError, ValueError):
            continue
        if (earlier < later and normalize_week(earlier.isoformat()) == row['周'] == price['周']
                and normalize_week(later.isoformat()) == row['周'] and row['国家'] == price['国家编码']
                and all(_norm_tok(row[c]) == _norm_tok(price[c]) for c in ('平台', '产业', '品牌'))
                and ref.get('url') and ref['url'] == price['链接'] and _price_key(price['平台成交价'])
                and price.get('截图')):
            skipped.add(line)
    return skipped


def _replayed_post_sources(existing, incoming, batch_id, moved):
    """同一回传原行重放时，保留已清洗的业务键、主截图及人工结论。不同文件不得按网址去重。"""
    def identity(row, ref):
        if (ref.get('batch_id') != batch_id or not ref.get('sheet') or not ref.get('line')
                or not ref.get('url') or ref.get('target_id') or ref.get('snapshot_id')):
            return None
        # legacy_post_id 是归并时附加的本地旧行号，不属于采集方原始证据。
        return row['周'], row['国家'], tuple(sorted((k, v) for k, v in ref.items() if k != 'legacy_post_id'))

    seen = defaultdict(set)
    for key, old in existing.items():
        if (old.get('行ID') in moved or old.get('清单快照') or old.get('目标ID')
                or batch_id not in (old.get('来源引用') or '')):
            continue
        for ref in _parse_source_evidence(old['来源引用'])['sources']:
            token = identity(old, ref)
            if token:
                seen[token].add(key)
    replayed = {}
    if seen:
        for line, row in incoming:
            doc = _parse_source_evidence(row.get('来源引用'))
            if len(doc['sources']) != 1 or doc.get('resolution', {}).get('status', 'matched') != 'matched':
                continue
            keys = seen.get(identity(row, doc['sources'][0]))
            if keys and len(keys) == 1:
                replayed[line] = next(iter(keys))
    return replayed


def _match_legacy_post_urls(store, normalized):
    """先按原表的明确选款分行，再由同页、同规格的唯一采前目标补全链接序号。"""
    index = _PreTargetIndex(store)
    matched_lines = set()
    for line, row in normalized:
        address = row.get('采集链接')
        if not address or row.get('清单快照') or row.get('目标ID'):
            continue
        candidates = index.legacy_matches(row, address)
        # 表带等附属描述只用于排除不符的同页候选，不能据此合并不同商家或地址的回传。
        source = _parse_source_evidence(row.get('来源引用'))['sources']
        if len(source) == 1:
            declared = reconciliation.option_for_spec(row['产业'], row['型号'], source[0].get('sku', ''))
            if declared:
                candidates = [r for r in candidates if T.link_details(r)[0].casefold() == declared.casefold()]
        detail = T.link_detail_key(row)
        if detail:
            candidates = [r for r in candidates if T.link_detail_key(r) == detail]
        if len(candidates) == 1:
            row['选款'], row['链接序号'] = T.link_details(candidates[0])
            matched_lines.add(line)
    return matched_lines


def import_post_review_workbook(store, raw_bytes, default_cc='', default_week='', operator='admin', filename='', expected_version=None):
    """导入爬虫周度采后结果或导出表重入（全部 URL 经 _safe_http_url 严格清洗，P0-3 / P1-8）。"""
    if not raw_bytes:
        raise ValueError('上传文件为空')

    with store.lock:
        tablet_catalog = _tablet_catalog(store)
        aliases = T.model_aliases(store.tables.get('产品树') or ())
        cc_fallback = '' if _norm_tok(default_cc) == 'all' else normalize_country(default_cc, store)
        wk_fallback = normalize_week(filename) or normalize_week(default_week)

    parsed_rows = []
    verified_discount_lines = set()
    explicit_issue_lines = set()
    skipped_technical = 0
    skipped_incomplete = 0
    skipped_placeholders = 0
    detected_sheets = []
    manual_review = []
    workbook_sha = hashlib.sha256(raw_bytes).hexdigest()
    workbook_batch = f'batch_{workbook_sha[:24]}'

    standard = None
    if xlsx_io.is_xlsx(raw_bytes):
        sheets = [nm for nm, _ in xlsx_io.list_xlsx_sheets(raw_bytes)]
        crawler_sheets = [nm for nm in sheets if nm in _POST_CRAWLER_SHEETS
                          or (nm == '待复核' and '全量数据' in sheets)]
        # 不能把成功采集的全量数据当作缺少「问题类型」的标准确认表逐行登记为需换链。
        if not crawler_sheets and '全量数据' in sheets:
            raise ValueError('这份采集表只有全量数据或未识别出异常页签，请导入采后异常清单')
        if crawler_sheets:
            stats = xlsx_io.read_xlsx_rows(raw_bytes, '统计')[1] if '统计' in sheets else []
            f_rows, f_hrefs = [], {}
            if '全量数据' in sheets:
                _, f_rows, f_hrefs = xlsx_io.read_xlsx_rows(raw_bytes, '全量数据')
            with store.lock:
                stat_cc, stat_wk = _return_defaults(store, f_rows, stats, cc_fallback, wk_fallback)
            full_candidates = []
            if '高折扣加强复核' in crawler_sheets:
                for line_no, fr in f_rows:
                    full_candidates.append(_full_data_candidate(store, fr, line_no, f_hrefs, stat_cc, stat_wk))
            target_mapping, target_mapping_errors = _read_target_mapping(raw_bytes, sheets)
            has_target_mapping = '_采集目标映射' in sheets

            for sname in crawler_sheets:
                detected_sheets.append(sname)
                _, s_rows, s_hrefs = xlsx_io.read_xlsx_rows(raw_bytes, sname)
                with store.lock:
                    for line_no, sr in s_rows:
                        url = _return_url(sr, s_hrefs.get(line_no, {}), *_RETURN_URL)
                        plat = _first_field(sr, 'platform', '平台')
                        ind = normalize_industry(_first_field(sr, 'category', '品类', '产业'), '')
                        cc, wk = _return_scope(store, sr, stat_cc, stat_wk)
                        br = _first_field(sr, 'brand', '品牌')
                        md = _first_field(sr, 'model', '型号', '产品名称')
                        sku = _first_field(sr, 'sku', '型号规格')
                        shot = _first_field(sr, 'screenshot_name', 'screenshot', '截图命名', '截图名称', '截图')
                        rk_raw = _first_field(sr, 'row_key', 'task_id', '任务键', '任务ID')
                        mapped = target_mapping.get(rk_raw)
                        mapping_error = target_mapping_errors.get(rk_raw) or target_mapping_errors.get('*')
                        snapshot_id = (mapped or {}).get('snapshot_id', '')
                        target_id = (mapped or {}).get('target_id', '')
                        batch_id = (mapped or {}).get('batch_id', '') or workbook_batch
                        identity_source_key = (mapped or {}).get('source_row_key', '') or rk_raw
                        resolution = mapping_error
                        hit = None
                        if has_target_mapping and mapped is None and resolution is None:
                            resolution = _discount_resolution('conflict', 'source_identity_not_found', [])
                        if mapped is not None and resolution is None:
                            resolution = {
                                'status': 'matched', 'reason': 'opaque_target_match',
                                'candidate_keys': [mapped['key']], 'source_row_key': identity_source_key,
                            }

                        if sname != '高折扣加强复核':
                            # 空模板格没有采集对象。不能只看「WRONG_URL」就让运营人员换链接。
                            if (not url and not _first_field(sr, *_RETURN_URL)
                                    and _first_field(sr, 'issue_type', '问题类型', '异常类型').upper() == 'URL_EMPTY'):
                                skipped_placeholders += 1
                                continue
                            issue = _crawler_issue(sname, sr)
                            if issue is None:
                                skipped_technical += 1
                                continue
                            issue_type, summary = issue
                            # 只针对采集器明确报告的源表缺列，不能用当前运营表的链接替代当周证据。
                            if ((not sku and '源表该行型号规格为空' in summary)
                                    or (not url and not mapped and summary.casefold().startswith(
                                        ('source_table_defect', 'delisted_404:', 'delisted_404：')))):
                                skipped_incomplete += 1
                                continue
                        else:
                            issue_type = '异常价'
                            sell_v = _first_field(sr, 'sell_local', 'Platform selling_price_local')
                            rrp_v = _first_field(sr, 'rrp_local', 'Platform RRP_local')
                            disc_v = _first_field(sr, 'discount')
                            flag_v = _first_field(sr, 'flag')
                            by_channel = [
                                c for c in full_candidates
                                if c['country'] == cc
                                and _norm_tok(c['platform']) == _norm_tok(plat)
                                and c['week'] == wk
                            ]
                            inferred = ''
                            if cc and wk and plat and not _first_field(sr, 'category', '品类', '产业'):
                                inferred = _discount_source_industry(by_channel, sr, shot, url, sell_v, rrp_v)
                                ind = inferred
                            scoped_candidates = [c for c in by_channel if ind and c['industry'] == ind]
                            if not (resolution and resolution.get('status') == 'conflict'):
                                hit, resolution, _ = _resolve_discount_candidate(
                                    store, {**sr, '采集链接': url}, scoped_candidates, cc, ind, plat,
                                    verified_full=bool(inferred))
                                if mapped is not None and resolution.get('status') == 'matched':
                                    resolution['candidate_keys'] = [mapped['key']]
                                    resolution['source_row_key'] = identity_source_key
                            if hit is not None:
                                br = hit['brand'] or br
                                md = hit['model'] or md
                                sku = hit['sku'] or sku
                                cc = hit['country'] or cc
                            summary = _format_discount_summary(sell_v, rrp_v, disc_v, flag_v)

                        if not (cc and wk and ind and plat and br and md):
                            skipped_incomplete += 1
                            if resolution:
                                manual_review.append({'sheet': sname, 'line': line_no, 'rowKey': rk_raw, **resolution})
                            continue
                        try:
                            slots = _extract_post_slots(ind, {**sr, 'sku': sku})
                            if hit is not None and resolution.get('status') == 'matched':
                                for col in T.CONFIG_COLS:
                                    slots[col] = slots[col] or hit['slots'][col]
                            md = T.source_model(aliases, ind, br, md)
                            if not all(k in sr for k in T.CONFIG_COLS):
                                md = _tablet_model(tablet_catalog, ind, br, md, sku)
                        except ValueError as exc:
                            manual_review.append({'sheet': sname, 'line': line_no, 'rowKey': rk_raw,
                                                  'status': 'conflict', 'reason': str(exc)})
                            continue
                        # 采集方回传的快照定位选款和同渠道的第几个网址，不能再按粗规格合并。
                        option, number = T.link_details(sr)
                        if not has_target_mapping and not option:
                            # 只读取规格串明示的选款。先分开同页 MC1 与 MC1 Pro 等，再按业务键去重。
                            declared = reconciliation.option_for_spec(ind, md, sku)
                            if declared and (ind == '音频' or declared in ('Music', 'Non Music')):
                                option = declared
                        if mapped:
                            expected_detail = T.link_details(mapped['key'])
                            if (option and option.casefold() != expected_detail[0].casefold()) or (
                                    (sr.get('链接序号') or sr.get('linkNo')) and number != expected_detail[1]):
                                resolution = _discount_resolution('conflict', 'spec_conflict', [])
                            option, number = expected_detail
                        source = _source_ref(sname, line_no, identity_source_key, shot, batch_id, snapshot_id, target_id,
                                             url=url, summary=summary, sku=sku)
                        if _first_field(sr, 'issue_type', '问题类型') in ('需换链接', '需换链', 'WRONG_PRODUCT'):
                            explicit_issue_lines.add(len(parsed_rows) + 1)
                        if (sname == '高折扣加强复核' and ind in ('手机', '平板', '穿戴') and not has_target_mapping
                                and hit and resolution.get('reason') == 'unique_screenshot_candidate'
                                and rk_raw and shot and url and url == hit['url'] and _price_key(sell_v)
                                and all(slots[k] == hit['slots'][k] for k in T.CONFIG_COLS)
                                and (ind == '穿戴' or re.fullmatch(r'\d{1,2}\+\d+(?:GB|TB)', slots['配置1']))):
                            verified_discount_lines.add(len(parsed_rows) + 1)
                        parsed_rows.append({
                            '行ID': '',
                            '周': wk,
                            '国家': cc,
                            '产业': ind,
                            '平台': plat,
                            '品牌': br,
                            '型号': md,
                            '配置1': slots['配置1'],
                            '配置2': slots['配置2'],
                            '配置3': slots['配置3'],
                            '配置4': slots['配置4'],
                            '配置5': slots['配置5'],
                            '选款': option, '链接序号': number,
                            '问题类型': issue_type,
                            '采集情况': summary[:400],
                            '采集链接': url,
                            '截图': shot,
                            '状态': T.POST_REVIEW_OPEN,
                            '处理结果': '',
                            '新链接': '',
                            '处理人': '',
                            '处理时间': '',
                            '备注': f'{sname}' + (f' · {rk_raw}' if rk_raw else ''),
                            '清单快照': snapshot_id,
                            '采集批次': batch_id,
                            '目标ID': target_id,
                            '来源引用': _encode_source_evidence([source], resolution),
                        })
        else:
            detected_sheets.append(sheets[0] if sheets else 'Sheet1')
            standard = xlsx_io.read_xlsx_rows(raw_bytes)
    else:
        detected_sheets.append('CSV')
        cols, rows = _read_csv_rows(raw_bytes)
        standard = cols, rows, {}

    if standard is not None:
        cols, s_rows, s_hrefs = standard
        is_reentry = detected_sheets[0] == '采后确认清单' and set(_POST_EXPORT_FIELDS).issubset(cols)
        if '问题类型' not in cols:
            raise ValueError('未找到「问题类型」列，请导入采后异常清单或采后确认导出表')
        with store.lock:
            for line_no, sr in s_rows:
                cc, wk = _return_scope(store, sr, cc_fallback, wk_fallback)
                ind = normalize_industry(_first_field(sr, '产业', '品类'), '')
                plat = _first_field(sr, '平台')
                br = _first_field(sr, '品牌')
                md = T.source_model(aliases, ind, br, _first_field(sr, '型号', '产品名称'))
                itype = _first_field(sr, '问题类型')
                if not (cc and wk and ind and plat and br and md and itype):
                    skipped_incomplete += 1
                    continue
                if itype not in T.POST_ISSUE_TYPES:
                    raise ValueError(f'第 {line_no} 行问题类型「{itype}」无法识别，请填写需换链、缺货或异常价')
                slots = _extract_post_slots(ind, sr)
                # 旧记录可能早于产品树的尺寸细分。仅本系统导出表允许按原型号回读，不推定尺寸。
                md = _tablet_model(tablet_catalog, ind, br, md, _first_field(sr, '规格', '型号规格', 'sku'),
                                   preserve_unsized=is_reentry)
                option, number = T.link_details(sr)
                shot = _first_field(sr, '截图', '截图命名', '截图名称')
                links = s_hrefs.get(line_no, {})
                address = _return_url(sr, links, *_RETURN_URL)
                reason = _first_field(sr, '采集情况', '原因', '具体原因')
                snapshot = _first_field(sr, '清单快照')
                target = _first_field(sr, '目标ID')
                batch = _first_field(sr, '采集批次')
                evidence = _read_post_source(sr, line_no) if is_reentry else _first_field(sr, '来源引用')
                if is_reentry:
                    # 导出表的排序、行号、工作簿哈希都不是新的采集证据。
                    if _parse_source_evidence(evidence).get('error'):
                        raise ValueError(f'第 {line_no} 行采集来源不完整，请使用未损坏的采后确认导出表')
                    evidence = _merge_source_evidence(evidence)
                else:
                    batch = batch or workbook_batch
                    ref = _source_ref(detected_sheets[0], line_no, _first_field(sr, 'row_key'), shot, batch, snapshot, target,
                                      url=address, summary=reason)
                    evidence = _merge_source_evidence(evidence, _encode_source_evidence([ref]))
                parsed_rows.append({
                    # 本地行号只能由下方业务键匹配取得。不同文件可以有相同的行号。
                    '行ID': '',
                    '周': wk,
                    '国家': cc,
                    '产业': ind,
                    '平台': plat,
                    '品牌': br,
                    '型号': md,
                    **slots,
                    '选款': option, '链接序号': number,
                    '问题类型': itype,
                    '采集情况': reason,
                    '采集链接': address,
                    '截图': shot,
                    '状态': _first_field(sr, '状态') if _first_field(sr, '状态') in T.POST_REVIEW_STATUSES else T.POST_REVIEW_OPEN,
                    '处理结果': _first_field(sr, '处理结果'),
                    '新链接': _return_url(sr, links, '新链接'),
                    '处理人': _first_field(sr, '处理人'),
                    '处理时间': _first_field(sr, '处理时间'),
                    '备注': _first_field(sr, '备注'),
                    '清单快照': snapshot,
                    '采集批次': batch,
                    '目标ID': target,
                    '来源引用': evidence,
                })

    if not parsed_rows:
        if not skipped_placeholders or skipped_incomplete or manual_review:
            raise ValueError(f'未解析出可入库的采后确认记录（跳过纯技术重试 {skipped_technical} 条、信息不全 {skipped_incomplete} 条）')

    with store._publish_lock:
        with store.lock:
            existing_by_key = {T.row_key_of('采后确认表', r): r for r in (store.tables.get('采后确认表') or ())}
            dedup = {}
            # 先按落库口径归一品牌、国家和容量再构键。这里只取输入行的校验副本，
            # 不按上传的行 ID 合并旧值，后面仍按业务键增量写入并保留已处理记录。
            normalized = store._val_rows_for('采后确认表', enumerate(parsed_rows, 1), replace=True)
            superseded = set()
            if standard is None and not has_target_mapping:
                superseded = _superseded_post_sources(store, normalized, workbook_sha)
                if superseded:
                    normalized = [(i, r) for i, r in normalized if i not in superseded]
            matched_lines = (_match_legacy_post_urls(store, normalized)
                             if standard is None and not has_target_mapping else set())
            verified_phones = {line for line, row in normalized if line in verified_discount_lines and row['产业'] == '手机'}
            key_moves = _align_legacy_discount_capacity(existing_by_key, normalized, verified_phones)
            folded = []
            preserved = set()
            replayed = {}
            if standard is None and not has_target_mapping:
                moved, preserved = _upgrade_raw_sku_keys(existing_by_key, normalized, workbook_batch)
                key_moves.update(moved)
                if preserved:
                    normalized = [(i, r) for i, r in normalized if i not in preserved]
                refined, folded = _align_legacy_post_rows(existing_by_key, normalized, matched_lines,
                                                          verified_discount_lines, explicit_issue_lines)
                key_moves.update(refined)
                replayed = _replayed_post_sources(existing_by_key, normalized, workbook_batch, key_moves)
            for line, row in normalized:
                if line in replayed:
                    continue
                rk = T.row_key_of('采后确认表', row)
                previous = dedup.get(rk)
                if previous is not None:
                    identity_row = _merge_import_identity(previous, row)
                    merged = dict(previous)
                    if line in matched_lines or (not previous.get('采集链接') and row.get('采集链接')):
                        for field in ('采集链接', '截图', '采集情况'):
                            merged[field] = row.get(field, '')
                        if previous.get('状态') != T.POST_REVIEW_DONE:
                            merged['备注'] = row.get('备注', '')
                    for field in ('清单快照', '采集批次', '目标ID'):
                        merged[field] = identity_row.get(field, '')
                    merged['来源引用'] = _merge_source_evidence(previous.get('来源引用'), identity_row.get('来源引用'))
                    if (previous.get('状态') or '').strip() != T.POST_REVIEW_DONE and (row.get('状态') or '').strip() == T.POST_REVIEW_DONE:
                        for field in ('状态', '处理结果', '新链接', '处理人', '处理时间', '备注'):
                            merged[field] = row.get(field, '')
                    row = merged
                ex = existing_by_key.get(rk)
                if ex is not None:
                    row['行ID'] = ex.get('行ID', '')
                    row = _merge_import_identity(ex, row)
                    if (ex.get('状态') or '').strip() == T.POST_REVIEW_DONE:
                        closed = dict(ex)
                        for field in ('清单快照', '采集批次', '目标ID'):
                            closed[field] = row.get(field, '')
                        closed['来源引用'] = _merge_source_evidence(ex.get('来源引用'), row.get('来源引用'))
                        row = closed
                    else:
                        row['来源引用'] = _merge_source_evidence(ex.get('来源引用'), row.get('来源引用'))
                        if not row.get('截图') and ex.get('截图') and standard is not None:
                            row['截图'] = ex['截图']
                        for field in ('处理结果', '新链接', '处理人', '处理时间', '备注'):
                            if not ex.get(field):
                                continue
                            if field == '备注' and standard is None and any(
                                    e['row_key'] and ex[field] == e['sheet'] + ' · ' + e['row_key']
                                    and e['screenshot'] == ex.get('截图', '')
                                    for e in _parse_source_evidence(row['来源引用'])['sources']):
                                # 旧的自动行号跟随主截图。人工备注仍然原样保留。
                                continue
                            row[field] = ex[field]
                dedup[rk] = row

            for key in replayed.values():
                dedup.setdefault(key, existing_by_key[key])
            upserts = [(i + 1, r) for i, r in enumerate(dedup.values())]
            commit_res = _atomic_apply_ops_locked(
                store, [('采后确认表', upserts, folded)] if upserts else [],
                f'导入采后确认清单（{", ".join(detected_sheets)}）' + (f'，归并重复任务 {len(folded)} 条' if folded else ''), operator,
                expected_version=expected_version, post_key_moves=key_moves,
            )
            post_res = commit_res['resultsByTable'].get('采后确认表') or []
            return {
                'ok': True,
                'sheets': detected_sheets,
                'mergedLegacy': len(folded),
                'preservedSources': len(preserved),
                'imported': len(upserts),
                'countries': sorted({row['国家'] for _, row in upserts}),
                'weeks': sorted({row['周'] for _, row in upserts}, reverse=True),
                'skippedTechnical': skipped_technical,
                'skippedPlaceholders': skipped_placeholders,
                'skippedSuperseded': len(superseded),
                'skippedIncomplete': skipped_incomplete,
                'manualReview': manual_review,
                'summary': V.summarize(post_res) if post_res else {'new': 0, 'update': 0, 'unchanged': 0, 'error': 0},
                'tablesVersion': commit_res['tablesVersion'],
            }


# ---------------- 5. 采前：一国一表 / 标准链接表导入 ----------------

_MATRIX_META_COLS = frozenset({
    '序号', 'no', '#', '行id', '品牌', 'brand', '系列', 'series', '型号', '产品名称', '产品名', 'model', '传播名',
    '型号规格', '规格', 'sku', '来源', '原表位置', '匹配说明', '备注', 'note',
    '国家新增', '国家', '国家编码', '国家名', '产业', '品类',
    'rom+ram', '网络制式', '屏幕工艺', '表盘大小', '材质', '颜色', 'cpu/gpu',
    '店铺', '销售状态', '上周采后提示', '链接来源', '国家关注', '关注规格', '产品编号', '特殊颜色',
    *T.CONFIG_COLS, *T.LEGACY_SPEC_ALIASES,
})


def _is_meta_or_junk_col(col):
    c = str(col or '').strip()
    if not c:
        return True
    low = c.lower()
    if low in _MATRIX_META_COLS or c in T.LINK_DETAIL_COLS:
        return True
    if low.startswith('未命名') or '说明列' in c or c.startswith('Unnamed:'):
        return True
    return False


def _is_na_cell(val):
    return str(val or '').strip().lower() in NA_CELL_TOKENS


_PRE_NA_LABELS = frozenset({'无售', '不售', '该渠道无售', '该渠道不售'})
_PRE_NEW_SOURCES = frozenset({'分国家清单', '国家产品清单'})


def _maintenance_country_rows(data, sheets, store, cc, review=None):
    """多国离线维护表只读所选国家。按公共编号回查，避免使用 Excel 过期公式缓存。"""
    matches = [name for name in sheets if name not in ('目录', '公共产品树')
               and normalize_country(name, store, '') == cc]
    if len(matches) != 1:
        raise ValueError(f'请检查维护表中 {cc} 的国家页签，应当只有一张')
    name = matches[0]
    tree_cols, tree, _ = xlsx_io.read_xlsx_rows(data, '公共产品树', header_line=7)
    cols, rows, hrefs = xlsx_io.read_xlsx_rows(data, name, header_line=7)
    if not {'产品编号', '品类', '品牌', '型号', '关注规格'} <= set(tree_cols) or not {'产品编号', '国家关注'} <= set(cols):
        raise ValueError('无法识别公共产品树或国家页的第 7 行表头，请使用原维护模板')
    platforms = [c[:-3] for c in cols if c.endswith(' 网址') and c[:-3] + ' 状态' in cols]
    if not platforms:
        raise ValueError(f'「{name}」缺少成对的渠道状态和网址列')
    by_code = {}
    for line, tr in tree:
        code = tr['产品编号'].strip().upper()
        if not code:
            continue
        if code in by_code:
            raise ValueError(f'公共产品树第 {line} 行的编号 {code} 重复')
        by_code[code] = tr
    output = []
    ignored = 0
    seen = set()
    if review is None:
        review = []
    for line, sr in rows:
        code = sr['产品编号'].strip().upper()
        original = sr.get('原编号', '').strip().upper()
        focus = sr['国家关注'].strip()
        if focus in ('', '待确认'):
            ignored += int(bool(code))
            continue
        source = {'页签': name, '行号': str(line), '产品编号': code or original}
        if not code or (original and original != code):
            review.append({**source, '原值': code, '原因': f'产品编号缺失或与原编号 {original} 不同，请在新增行填写新产品'})
            continue
        if focus != '关注':
            # 已隔离的历史编号没有可写渠道。与「不关注但填有在售网址」分开处理。
            if focus == '不关注' and all(
                not sr[p + ' 网址'].strip() and not hrefs.get(line, {}).get(p + ' 网址')
                and sr[p + ' 状态'].strip() in ('', '未核实', '暂停', '不采') for p in platforms
            ):
                ignored += 1
                continue
            review.append({**source, '原值': focus, '原因': '国家关注与渠道在售分开处理，此行未改变运营台的渠道状态'})
            continue
        tr = by_code.get(code)
        if not tr or not all(tr.get(k, '').strip() for k in ('品类', '品牌', '型号')):
            raise ValueError(f'「{name}」第 {line} 行的编号 {code} 在公共产品树中未填写完整')
        if code in seen:
            raise ValueError(f'「{name}」第 {line} 行的编号 {code} 重复，请先核对两行的渠道和链接')
        seen.add(code)
        notice = sr.get('原表提示（导入时）', '')
        for plat in platforms:
            status = sr[plat + ' 状态'].strip()
            if status in ('', '未核实'):
                continue
            if status not in ('在售', '不售', '该渠道不售'):
                review.append({**source, '品牌': tr['品牌'], '型号': tr['型号'], '产业': tr['品类'],
                               '规格': tr['关注规格'], '平台': plat, '原值': sr[plat + ' 网址'],
                               '原因': f'「{status}」不等于渠道不售，运营台保留原状态，请核对是否继续采集'})
                continue
            hint = re.search(r'(?:^|，)\s*' + re.escape(plat) + r'\s*·\s*([^，]+)', notice)
            spec = tr['关注规格'].strip()
            row = {
                '产业': tr['品类'], '品牌': tr['品牌'], '型号': tr['型号'], '平台': plat,
                '销售状态': status, '链接': sr[plat + ' 网址'].strip(), '产品编号': code,
                '型号规格': '' if spec in ('按型号', '默认规格') else spec,
                '_跳转地址': hrefs.get(line, {}).get(plat + ' 网址', ''),
                '_原表提示': hint[1].strip() if hint else '',
            }
            # 模板中用“容量 / 颜色”区分单独跟踪的手机版本。普通采集表的颜色仍留在候选明细。
            if tr['品类'] == '手机' and ' / ' in spec:
                color = parse_sku_into_slots('手机', spec, from_export=True)['配置5']
                if color:
                    row['特殊颜色'] = color
            for field in (*T.CONFIG_COLS, '特殊颜色'):
                if tr.get(field):
                    row[field] = tr[field]
            # 新表维护备注属于国家产品，不能抹去各店铺的独立备注。
            output.append((line, row))
    return name, ['产业', '品牌', '型号', '平台', '销售状态', '链接', '产品编号', '型号规格'], output, ignored


def _check_export_country(data, names, store, cc):
    """导出的宽表没有可见国家列，优先核对隐藏采集映射或原合并说明。"""
    if '_采集目标映射' in names:
        _, mappings, _ = xlsx_io.read_xlsx_rows(data, '_采集目标映射')
        for line, row in mappings:
            try:
                key = json.loads(row.get('完整键') or '{}')
            except ValueError:
                raise ValueError(f'导出的映射表第 {line} 行已损坏，请重新导出') from None
            actual = key.get('cc') if isinstance(key, dict) else ''
            if not isinstance(actual, str) or actual.strip().upper() != cc:
                raise ValueError(f'文件中的国家与当前国家 {cc} 不一致，请切换国家后再导入')
    if '合并说明' in names:
        cols, _, _ = xlsx_io.read_xlsx_rows(data, '合并说明')
        if cols:
            declared = re.split('[：:]', cols[0], 1)[0].strip()
            country = normalize_country(declared, store, '')
            if country and country != cc:
                raise ValueError(f'合并表属于 {declared}，请切换国家后再导入')


def _old_link_keys(row, raw_spec):
    """仅回查旧清单曾丢失的平板英寸与内存后的存储，保留制式、材质、颜色等全部其他条件。"""
    if row['产业'] not in ('平板', '手机'):
        return
    names = [row['型号']]
    if row['产业'] == '平板':
        size, base = V.extract_tablet_size(row['型号'])
        if size and base:
            names.append(base)
    capacities = [row['配置1']]
    pair = re.fullmatch(r'(\d{1,2})\+\d+(?:GB|TB)', row['配置1'])
    if pair:
        capacities.append(pair[1] + 'GB')
        # 早期平板导入会先截到制式里的 5G/4G，写成 5GB/4GB。仅在原格明确含制式和完整容量时回查。
        if row['产业'] == '平板' and row['配置2'] == '蜂窝':
            network = re.search(r'(?<![a-z0-9])([45])g(?![a-z0-9])', raw_spec, re.I)
            if network and network[1] + 'GB' not in capacities:
                capacities.append(network[1] + 'GB')
    for name in names:
        for capacity in capacities:
            if (name, capacity) != (row['型号'], row['配置1']):
                yield T.row_key_of('链接运营表', {**row, '型号': name, '配置1': capacity}).lower()


def _match_historical_links(incoming, existing, historical_sheets):
    """历史合并表只能凭同一产品、同一渠道和相同原址补齐旧规格。多个匹配交给运营确认。"""
    nearby, by_id = {}, defaultdict(set)
    for key, group in incoming.items():
        row, origin, *_ = group[0]
        if origin['页签'] not in historical_sheets or existing.get(key) or not row['链接'] or row['销售状态'] != T.LINK_SALES_ACTIVE:
            continue
        candidates = [old for k in _old_link_keys(row, origin.get('规格', '')) for old in existing.get(k, ())]
        if not candidates:
            continue
        nearby[key] = candidates
        for old in candidates:
            if row['链接'] and old.get('链接') == row['链接']:
                by_id[old['行ID']].add(key)
    matched, unresolved = {}, {}
    for key, candidates in nearby.items():
        if len(candidates) != 1:
            continue
        old = candidates[0]
        if by_id[old['行ID']] != {key} or T.row_key_of('链接运营表', old).lower() in incoming:
            continue
        if (old.get('销售状态') or T.LINK_SALES_ACTIVE) != T.LINK_SALES_ACTIVE:
            continue
        if len({(r['链接'], r['销售状态'], r['店铺'], r['备注']) for r, *_ in incoming[key]}) != 1:
            continue
        matched[key] = old
    # 有明确不同的地址和完整规格时，原行已分配给另一规格的其余新产品可单独新增。
    used = {r['行ID'] for r in matched.values()}
    for key, candidates in nearby.items():
        if key not in matched and any(old['行ID'] not in used for old in candidates):
            unresolved[key] = candidates
    return matched, unresolved


def _maintenance_key(row):
    # 仅忽略型号的排版空格。不得丢失 +、小数点、版本数字或配置中的空位。
    model = re.sub(r'\s+', '', row['型号'])
    return T.row_key_of('链接运营表', {**row, '型号': model}).lower()


def _url_edit_key(row):
    """Keep all five slots and channel. Normalize only spacing and known product aliases."""
    name = row['型号'].casefold()
    brand, ind = row['品牌'].casefold(), row['产业']
    if ind == '手机' and brand == 'huawei':
        name = {'x6': 'mate x6', 'x7': 'mate x7', 'xt': 'mate xt | ultimate design'}.get(name, name)
    if ind == '手机' and brand == 'vivo':
        name = re.sub(r'^vivo\s+(?=[xyv]\d)', '', name)
    return _unit_match_key(row['国家'], ind, row['平台'], brand, re.sub(r'\s+', '', name), row)


def _edit_peer_matches(row, model, spec):
    """Could a second product on the sheet be represented by this incomplete record?"""
    if row['产业'] == '平板':
        _, base = V.extract_tablet_size(model)
        model = base or model
    old = _url_edit_key(row)
    peer = _url_edit_key({**row, '型号': model, **parse_sku_into_slots(row['产业'], spec)})
    if old[4] != peer[4]:
        return False
    # Distinct network, capacity or display types can use one seller page.
    # A missing field on either side must never serve as disambiguation.
    for i in range(5, len(old)):
        if not old[i] or not peer[i] or old[i] == peer[i]:
            continue
        if i == 5 and old[i] == peer[i].split('+')[0] + 'gb':
            continue
        return False
    return True


def _can_append_url(row, origin, exact, channels):
    """新增必须来自原表空位或追加行，且同款在该国仍有可复核的原链接。"""
    cc, code = row['国家'], origin['产品编号']
    if not row.get('链接') or origin['_基准'] != reconciliation.sheet_digest(cc, code, origin['_原栏'], ''):
        return False
    if row['平台'] not in channels:
        return False
    primary = {**row, '链接序号': ''}
    siblings = channels[row['平台']].get(_url_edit_key(primary), ())
    if any(r.get('销售状态') == T.LINK_SALES_NA or r.get('链接') == row['链接'] for r in siblings):
        return False
    if row.get('链接序号') and not any(r.get('链接') for r in siblings):
        return False
    for platform, number, column, source in origin['_同款']:
        peer = {**row, '平台': platform, '链接序号': number}
        found = exact.get(_url_edit_key(peer), ())
        if len(found) == 1 and found[0].get('链接') and found[0].get('销售状态') != T.LINK_SALES_NA:
            if reconciliation.sheet_digest(cc, code, column, found[0]['链接']) == source:
                return True
    return False


def _url_edit_matches(incoming, existing, sheet_links):
    """Resolve one live row per edit. The replacement URL never selects an identity."""
    exact, by_key, claims = defaultdict(list), defaultdict(list), defaultdict(list)
    channels = defaultdict(lambda: defaultdict(list))
    for old in existing:
        channels[old['平台']][_url_edit_key({**old, '链接序号': ''})].append(old)
        exact[_url_edit_key(old)].append(old)
        by_key[T.row_key_of('链接运营表', old).lower()].append(old)
    aligned, conflicts = {}, {}
    for key, group in incoming.items():
        row, origin, *_ = group[0]
        matches = exact.get(_url_edit_key(row), ())
        partial = not matches
        if partial:
            # Legacy data sometimes lacks the tablet diagonal or the storage half of a RAM pair.
            matches = [old for k in _old_link_keys(row, origin['规格']) for old in by_key.get(k, ())]
        if not matches and _can_append_url(row, origin, exact, channels):
            # A new URL is the only event that materializes an empty country cell.
            aligned[key] = None
            continue
        if len(matches) != 1:
            conflicts[key] = (matches, '无法唯一对应现有产品和渠道，已保留原记录')
            continue
        old = matches[0]
        peers = sheet_links.get((row['产业'], row['品牌'].casefold(), row['平台']), ())
        # 普通款仍可能指向旧表唯一的混合行。只有每一个相邻选款都有自己的行，才准改普通款。
        if row['产业'] == '穿戴' and not row.get('选款') and not origin.get('_结构化'):
            ambiguous = False
            for code, _, model, spec in peers:
                if code == origin['产品编号']:
                    continue
                option = reconciliation.option_for_spec('穿戴', model, spec)
                if not option:
                    continue
                other = {**row, '型号': model, **parse_sku_into_slots('穿戴', spec)}
                if _url_edit_key(other) == _url_edit_key(row) and len(
                        exact.get(_url_edit_key({**other, '选款': option}), ())) != 1:
                    ambiguous = True
                    break
            if ambiguous:
                conflicts[key] = (matches, '同一规格有多个选款，已保留各版本网址')
                continue
        if partial or origin.get('_补充规格'):
            url = old.get('链接') or ''
            if not url or any(
                code != origin['产品编号'] and stored == reconciliation.sheet_digest(
                    row['国家'], code, row['平台'], url,
                ) and _edit_peer_matches(old, model, spec) for code, stored, model, spec in peers
            ):
                conflicts[key] = (matches, '原清单不能唯一对应旧规格，已保留原记录')
                continue
        aligned[key] = old
        claims[old['行ID']].append(key)
    for keys in claims.values():
        if len(keys) > 1:
            for key in keys:
                conflicts[key] = ([aligned[key]], '多个规格指向同一条原记录，已保留原网址')
    return aligned, conflicts


def _maintenance_page(row):
    return (row['国家'], row['平台'].lower(), row['链接'])


def _maintenance_matches(incoming, existing, historical, unresolved):
    """新版维护表与现存型号的空格写法可能不同。相同网址本身不能证明型号或规格相同。"""
    by_key, by_page, submitted = defaultdict(list), defaultdict(list), Counter()
    # 用本批已唯一确认的最终型号比较同一商品页的其他规格，避免第一次补尺寸、第二次才新增容量。
    refined = {old['行ID']: incoming[key][0][0]['型号'] for key, old in historical.items()}
    for old in existing:
        by_key[_maintenance_key(old)].append(old)
        if old.get('链接'):
            projected = {**old, '型号': refined[old['行ID']]} if old['行ID'] in refined else old
            by_page[_maintenance_page(old)].append(projected)
    for group in incoming.values():
        submitted[_maintenance_key(group[0][0])] += 1

    aligned, conflicts = {}, {}
    for key, group in incoming.items():
        row = group[0][0]
        if key in historical or key in unresolved:
            continue
        compact = _maintenance_key(row)
        matches = by_key.get(compact, ())
        if len(matches) > 1 or submitted[compact] > 1:
            conflicts[key] = (matches, '忽略型号空格后有多条相同规格，请先核对')
            continue
        if matches:
            old = matches[0]
            same_key = T.row_key_of('链接运营表', old).lower() == key
            link_changed = row['链接'] != old.get('链接', '')
            resuming = old.get('销售状态') == T.LINK_SALES_NA and row['销售状态'] == T.LINK_SALES_ACTIVE
            hint = next((where['原表提示'] for _, where, *_ in group if where.get('原表提示')), '')
            if not same_key and link_changed:
                conflicts[key] = (matches, '型号仅差空格，但网址不同，请核对原记录')
            elif hint and row['销售状态'] == T.LINK_SALES_ACTIVE and (link_changed or resuming):
                conflicts[key] = (matches, f'原表提示「{hint}」，与现有网址或状态不同，请核实后在运营台更新')
            else:
                aligned[key] = old
            continue
        others = by_page.get(_maintenance_page(row), ())
        if others and not any(
            r['产业'] == row['产业'] and r['品牌'].lower() == row['品牌'].lower()
            and re.sub(r'\s+', '', r['型号']).lower() == re.sub(r'\s+', '', row['型号']).lower()
            for r in others
        ):
            conflicts[key] = (others, '该渠道的同一网址已关联其他型号，请核实产品编号和规格')
    return aligned, conflicts


def import_pre_links_workbook(store, raw_bytes, cc, default_industry='', operator='admin', expected_version=None, mode='merge'):
    """只把明确的链接、渠道状态作为更新。同一键的不同网址全部留给运营核对。"""
    with store.lock:
        cc_u = normalize_country(cc, store, '')
        tablet_catalog = _tablet_catalog(store)
        tree = tuple(store.tables.get('产品树') or ())
        aliases = T.model_aliases(tree)
    if not cc_u:
        raise ValueError('请先选择目标国家')
    if not raw_bytes:
        raise ValueError('上传文件为空')
    if mode not in ('merge', 'replace'):
        raise ValueError('请使用增量更新或按表格覆盖')
    replace_mode = mode == 'replace'
    parsed = []
    sheets_used = []
    keep_blanks = set()
    historical_sheets = set()
    detected_platforms = defaultdict(list)
    review = []
    counts = Counter()
    names = [name for name, _ in xlsx_io.list_xlsx_sheets(raw_bytes)] if xlsx_io.is_xlsx(raw_bytes) else []
    maintenance = '公共产品树' in names and ('目录' in names or len(names) == 2)
    simple_links = False
    sheet_links = {}
    references = reconciliation.lookup(raw_bytes, names, cc_u) if maintenance else {}

    def _issue(origin, reason):
        review.append({**{k: v for k, v in origin.items() if not k.startswith('_')}, '原因': reason})

    def _parse_single_sheet(sname, cols, rows, hrefs, fallback):
        sheet_ind = normalize_industry(sname, fallback)
        col_low = {c.lower(): c for c in cols}
        long_form = any(k in col_low for k in ('平台', 'platform', '商品链接', '链接', 'url'))
        has_shop_col = '店铺' in col_low
        has_note_col = any(k in col_low for k in ('备注', 'note'))
        is_merged = '来源' in cols and ('合并说明' in names or any(
            sr.get('来源', '').strip() in _PRE_NEW_SOURCES | {'一国一表'} for _, sr in rows
        ))
        if is_merged:
            historical_sheets.add(sname)
        plat_cols = [] if long_form else [c for c in cols if not _is_meta_or_junk_col(c)]
        if not long_form and not plat_cols:
            return
        if not long_form and not is_merged and not any(
            c.lower() in ('rom+ram', '网络制式', '屏幕工艺', '表盘大小', '材质', '颜色', 'cpu/gpu', *T.CONFIG_COLS)
            for c in cols
        ):
            plat_cols = [p for p in plat_cols if any(
                _safe_http_url((hrefs.get(ln) or {}).get(p)) or _safe_http_url(sr.get(p)) or _is_na_cell(sr.get(p))
                for ln, sr in rows
            )]
        if not long_form and not plat_cols:
            return
        for line_no, sr in rows:
            if is_merged and sr.get('来源', '').strip() not in _PRE_NEW_SOURCES:
                counts['skippedHistorical'] += 1
                continue
            br = _first_field(sr, '品牌', 'brand')
            md = _first_field(sr, '产品名称', '产品名', '型号', 'model')
            src_ind = _first_field(sr, '产业', '品类')
            ind = normalize_industry(src_ind, '') if src_ind else sheet_ind
            md = T.source_model(aliases, ind, br, md)
            origin = {'页签': sname, '行号': str(line_no), '品牌': br, '型号': md, '产品编号': sr.get('产品编号', '')}
            if long_form:
                origin.update({'平台': _first_field(sr, '平台', 'platform'), '原值': _first_field(sr, '商品链接', '链接', 'url')})
            if maintenance and sr.get('_原表提示'):
                origin['原表提示'] = sr['_原表提示']
            if simple_links:
                origin['_基准'] = sr['_基准']
                origin['_原栏'] = sr.get('_原栏') or origin['平台']
                origin['_结构化'] = '配置1' in sr
                origin['_同款'] = sr.get('_同款', ())
            if maintenance and origin['平台'].endswith(' 备选'):
                _issue(origin, '备选网址保留在维护表中，选定主网址后请填回原渠道')
                continue
            for field in ('国家', '国家编码', '国家名'):
                if sr.get(field) and normalize_country(sr[field], store, '') != cc_u:
                    raise ValueError(f'「{sname}」第 {line_no} 行的国家与当前国家 {cc_u} 不一致，请核对后再导入')
            if not br or not md or ind not in T.INDUSTRIES:
                if any(_safe_http_url(v) for v in sr.values()) or hrefs.get(line_no):
                    _issue(origin, '缺少有效的品牌、型号或产业')
                continue
            try:
                slots = _extract_post_slots(ind, sr)
            except ValueError as exc:
                _issue(origin, _humanize_reason(str(exc), ind))
                continue
            raw_spec = _first_field(sr, '型号规格', 'sku', '规格')
            origin.update({'产业': ind, '规格': raw_spec or format_spec_text(ind, slots)})
            if not long_form and not any(sr.get(p) or hrefs.get(line_no, {}).get(p) for p in plat_cols) and not replace_mode:
                counts['skippedBlank'] += 1
                continue
            try:
                if not all(k in sr for k in T.CONFIG_COLS):
                    md = _tablet_model(tablet_catalog, ind, br, md, raw_spec)
            except ValueError as exc:
                for p in ([_first_field(sr, '平台', 'platform')] if long_form else plat_cols):
                    val = _first_field(sr, '链接', '商品链接', 'url') if long_form else sr.get(p)
                    href = hrefs.get(line_no, {}).get('链接' if long_form else p)
                    if val or href:
                        _issue({**origin, '平台': p, '原值': val or '', '跳转地址': href or ''}, str(exc))
                continue
            option, number = T.link_details(sr)
            if maintenance:
                ref = references.get((origin['产品编号'].upper(), origin['平台']), {})
                action = ref.get('处理方式')
                if action in ('分版本采集', '待验商品'):
                    _issue(origin, reconciliation.REVIEW_ONLY[action])
                    continue
                if raw_spec:
                    variant = ''
                    if ind == '穿戴' and not any(slots.values()):
                        variant = reconciliation.wear_model(tree, br, md, raw_spec)
                        if raw_spec == 'Square Design' and action == '外观说明':
                            variant = md  # 写入前还须与原型号、完整网址和原记录校验串逐一匹配。
                    if simple_links and not variant:
                        option = reconciliation.option_for_spec(ind, md, raw_spec)
                    if variant:
                        md = variant
                    elif option:
                        pass  # 选款是采集维度。型号、材质、颜色仍然保留原值。
                    elif simple_links and ind == '穿戴' and (
                        raw_spec.casefold() in ('square design', 'screenless band')
                        or (br.casefold() == 'garmin' and re.fullmatch(r'\d{2}mm AMOLED', raw_spec, re.I)
                            and slots['配置1'] == raw_spec.split()[0].lower())
                    ):
                        # A display description can follow the exact original page, only if no
                        # other version claims it. Never write it to a colour or material field.
                        origin['_补充规格'] = True
                    elif not any(slots.values()) or (ind == '穿戴' and re.search(
                            r'loop|milanese|amoled|hyrox|\bnfc\b|\bmusic\b', raw_spec, re.I)):
                        _issue(origin, '关注规格无法安全对应到产品规格，请先核对')
                        continue
            if ind == '手机' and re.search(r'\b5G\b', raw_spec, re.I) and re.search(r'\b(?:4G|LTE)\b', raw_spec, re.I):
                _issue(origin, '同一格含两种网络制式，请拆分')
                continue
            if option or number:
                _issue(origin, '请使用配置1至配置5区分规格，同一渠道只能有一个链接')
                continue
            common = {
                '行ID': '', '国家': cc_u, '产业': ind, '品牌': br, '型号': md, **slots,
                '选款': option, '链接序号': number,
                '店铺': _first_field(sr, '店铺'), '备注': _first_field(sr, '备注', 'note'),
                '链接来源': T.LINK_SOURCE_MANUAL,
            }
            if long_form:
                platform = _first_field(sr, '平台', 'platform')
                url_cols = [col_low[k] for k in ('商品链接', '链接', 'url') if k in col_low]
                if not platform:
                    _issue(origin, '缺少平台')
                    continue
                populated = [c for c in url_cols if sr.get(c) or hrefs.get(line_no, {}).get(c)]
                if len({(sr.get(c, ''), hrefs.get(line_no, {}).get(c, '')) for c in populated}) > 1:
                    _issue({**origin, '原值': '\n'.join(sr.get(c, '') for c in populated),
                            '跳转地址': '\n'.join(hrefs.get(line_no, {}).get(c, '') for c in populated)},
                           '同一行有多个不同的链接列，请确认本次维护的网址')
                    continue
                cells = [(platform, populated[0] if populated else '')]
            else:
                cells = [(p, p) for p in plat_cols]
            emitted = False
            for platform, col in cells:
                cell_v = (sr.get(col) or '').strip()
                href = (sr.get('_跳转地址', '') if maintenance else hrefs.get(line_no, {}).get(col, '')).strip()
                status = _first_field(sr, '销售状态') if long_form else ''
                is_na = status in _PRE_NA_LABELS or cell_v in _PRE_NA_LABELS
                shown, target = _safe_http_url(cell_v), _safe_http_url(href)
                # 将超链接单元格改成“无售”时，Excel 仍可能残留旧的跳转关系。
                url = '' if cell_v in _PRE_NA_LABELS else shown or target
                where = {**origin, '平台': platform, '原值': cell_v, '跳转地址': href}
                if status and status != T.LINK_SALES_ACTIVE and status not in _PRE_NA_LABELS:
                    _issue(where, '销售状态未确认，保留原记录')
                    continue
                if len(cell_v.splitlines()) > 1 and 'http' in cell_v.lower():
                    _issue(where, '每个渠道格只能填写一个商品网址')
                    continue
                if shown and target and not xlsx_io.same_excel_url(shown, target):
                    _issue(where, '单元格显示网址与实际跳转不同')
                    continue
                if not is_na and not url and not (simple_links and sr.get('_明确清空')):
                    if cell_v or href:
                        _issue(where, '只有备注、历史标志或无效网址，请核对渠道状态')
                    elif status == T.LINK_SALES_ACTIVE:
                        _issue(where, '明确在售但缺链接，请补充网址')
                    elif replace_mode:
                        # 维护表中的空白不是删链接指令，覆盖只删除本次明确移除的记录。
                        keep_blanks.add(T.row_key_of('链接运营表', {**common, '平台': platform}).lower())
                    continue
                emitted = True
                row = {
                    **common, '平台': platform,
                    '链接': url,
                    '销售状态': T.LINK_SALES_NA if is_na else T.LINK_SALES_ACTIVE,
                }
                parsed.append((row, where, has_shop_col, has_note_col))
                platforms = detected_platforms[(cc_u, ind)]
                for p in ([platform] if long_form else plat_cols):
                    if p not in platforms:
                        platforms.append(p)
            if not emitted and not long_form and not any(sr.get(p) or hrefs.get(line_no, {}).get(p) for p in plat_cols):
                counts['skippedBlank'] += 1

    if maintenance:
        if replace_mode:
            raise ValueError('多国维护模板只支持增量更新，空白单元格不会删除已有链接')
        matches = [name for name in names if name not in ('目录', '公共产品树')
                   and normalize_country(name, store, '') == cc_u]
        if len(matches) != 1:
            raise ValueError(f'请检查维护表中 {cc_u} 的国家页签，应当只有一张')
        name = matches[0]
        rows = reconciliation.link_changes(raw_bytes, name, cc_u, sheet_links)
        simple_links = rows is not None
        if simple_links:
            references = {}
            cols = ['产业', '品牌', '型号', '平台', '链接', '产品编号', '型号规格']
            for _, sr in rows:
                if sr['产业'] == '手机' and ' / ' in sr['型号规格']:
                    sr['特殊颜色'] = parse_sku_into_slots('手机', sr['型号规格'], from_export=True)['配置5']
        else:
            name, cols, rows, ignored = _maintenance_country_rows(raw_bytes, names, store, cc_u, review)
            counts['skippedFocus'] = ignored
            if not rows and not review:
                raise ValueError(f'「{name}」没有已确认的渠道。请先将国家关注设为“关注”，再填写在售或不售')
        _parse_single_sheet(name, cols, rows, {}, '')
        sheets_used.append(name)
    elif names:
        _check_export_country(raw_bytes, names, store, cc_u)
        candidates = [name for name in names if '说明' not in name and '统计' not in name
                      and name not in ('目录', '公共产品树', '_采集目标映射')]
        for sname in candidates:
            cols, rows, hrefs = xlsx_io.read_xlsx_rows(raw_bytes, sname)
            if not cols or not rows:
                continue
            before = len(parsed)
            _parse_single_sheet(sname, cols, rows, hrefs, default_industry if len(candidates) == 1 else '')
            if len(parsed) > before:
                sheets_used.append(sname)
    else:
        cols, rows = _read_csv_rows(raw_bytes)
        _parse_single_sheet('CSV', cols, rows, {}, default_industry)
        if parsed:
            sheets_used.append('CSV')

    if not parsed and not review and not simple_links:
        raise ValueError('未识别到有效链接或明确的无售标记，空白不会创建在售记录')

    with store._publish_lock:
        with store.lock:
            existing_rows = list(store.tables.get('链接运营表') or ())
            canon_brand = {}
            for collection in (store.tables.get('产品树') or (), existing_rows):
                for tr in collection:
                    brand = (tr.get('品牌') or '').strip()
                    if brand:
                        canon_brand.setdefault(brand.lower(), brand)
            existing_by_key = defaultdict(list)
            for ex in existing_rows:
                existing_by_key[T.row_key_of('链接运营表', ex).lower()].append(ex)
            incoming = defaultdict(list)
            for row, origin, has_shop, has_note in parsed:
                row['品牌'] = canon_brand.get(row['品牌'].lower(), row['品牌'])
                row = V.normalize_memstore_in_row('链接运营表', row)
                rk = T.row_key_of('链接运营表', row).lower()
                incoming[rk].append((row, origin, has_shop, has_note))

            # 用户已确认的多国维护表允许正常编辑原行，遇到旧版残缺规格时与合并表使用同一套回查。
            lookup_sheets = set(sheets_used) if maintenance else historical_sheets
            historical, unresolved, aligned, conflicts = {}, {}, {}, {}
            country_rows = (r for r in existing_rows if r['国家'] == cc_u)
            if simple_links:
                aligned, conflicts = _url_edit_matches(incoming, country_rows, sheet_links)
            else:
                historical, unresolved = _match_historical_links(incoming, existing_by_key, lookup_sheets)
                if maintenance:
                    aligned, conflicts = _maintenance_matches(incoming, country_rows, historical, unresolved)
            approved = reconciliation.reconcile(
                references, incoming, existing_by_key, historical, unresolved, aligned, conflicts,
            )
            recovered_links = {}
            prior_recoveries = (_load_target_identity_locked(store).get('recovered_links') or {}
                                if any(not historical[k].get('链接') for k in approved) else {})
            dedup = {}
            for rk, group in incoming.items():
                payloads = {(r['链接'], r['销售状态'], r['店铺'], r['备注']) for r, *_ in group}
                if len(payloads) != 1 or len(existing_by_key[rk]) > 1:
                    counts['skippedConflicts'] += 1
                    for _, origin, _, _ in group:
                        _issue(origin, '同一规格和平台存在不同记录，请核对网址、状态、店铺和备注')
                    continue
                row, origin, has_shop, has_note = group[0]
                if rk in conflicts:
                    matches, reason = conflicts[rk]
                    counts['skippedConflicts'] += 1
                    for _, where, *_ in group:
                        _issue({**where, '原行ID': '、'.join(r['行ID'] for r in matches),
                                '原有链接': '\n'.join(r.get('链接', '') for r in matches)}, reason)
                    continue
                if simple_links:
                    # Excel holds no authority to change sale, identity or country. Do not let a stale
                    # sheet overwrite a newer link, or let two versions collapse to a single edit.
                    current = aligned.get(rk)
                    if len(group) == 1 and rk in aligned and current is None and not existing_by_key[rk]:
                        dedup[rk] = row
                        continue
                    if len(group) > 1 or not current:
                        for _, where, *_ in group:
                            _issue(where, '无法唯一对应现有产品和渠道，保留原记录')
                        continue
                    if current.get('链接') == row['链接']:
                        counts['unchanged'] += 1
                        continue
                    digest = reconciliation.sheet_digest(
                        cc_u, origin['产品编号'], origin['_原栏'], current.get('链接') or '',
                    )
                    if digest != origin['_基准']:
                        _issue(origin, '运营台链接与导出时不同，已保留运营台的版本')
                        continue
                    if (current.get('销售状态') or T.LINK_SALES_ACTIVE) != T.LINK_SALES_ACTIVE:
                        _issue(origin, '该渠道已标记不售，保留原记录')
                        continue
                    row = {**current, '链接': row['链接'], '链接来源': T.LINK_SOURCE_MANUAL}
                elif rk in approved:
                    original = historical[rk]
                    if not original.get('链接'):
                        fingerprint = reconciliation.fingerprint(original)
                        if prior_recoveries.get(original['行ID']) == fingerprint:
                            _issue(origin, '原网址在补回后又被清空，本次保留空址')
                            continue
                        recovered_links[original['行ID']] = fingerprint
                    row = {**original, '型号': row['型号'], '配置1': row['配置1'],
                           '配置2': row['配置2'], '链接': row['链接']}
                    if row['链接'] != original.get('链接'):
                        row['链接来源'] = T.LINK_SOURCE_MANUAL
                    if T.row_key_of('链接运营表', original).lower() != rk:
                        counts['refined'] += 1
                elif origin['页签'] in historical_sheets or rk in historical or rk in unresolved:
                    matches = existing_by_key[rk]
                    previous = historical.get(rk)
                    reason = ''
                    if rk in unresolved:
                        matches = unresolved[rk]
                        reason = '与旧规格的关联不唯一或网址不同，请核对尺寸和容量'
                    elif matches:
                        old = matches[0]
                        if (old.get('销售状态') or T.LINK_SALES_ACTIVE) != row['销售状态']:
                            reason = '旧合并表不能直接修改当前销售状态'
                        elif old.get('链接', '') != row['链接']:
                            reason = '原链接为空或已更换，请确认后在国家清单维护'
                        elif not replace_mode:
                            counts['duplicates'] += len(group) - 1
                            counts['unchanged'] += 1
                            continue
                        else:
                            row = dict(old)
                    elif previous:
                        row = {**previous, '型号': row['型号'], '配置1': row['配置1']}
                        keep_blanks.add(T.row_key_of('链接运营表', previous).lower())
                        counts['refined'] += 1
                    if reason:
                        for _, where, *_ in group:
                            _issue({**where, '原行ID': '、'.join(r['行ID'] for r in matches),
                                    '原有链接': '\n'.join(r.get('链接', '') for r in matches)}, reason)
                        continue
                counts['duplicates'] += len(group) - 1
                if rk in aligned or existing_by_key[rk]:
                    ex = aligned.get(rk) or existing_by_key[rk][0]
                    if rk in aligned:
                        # 匹配同一现存记录后保留产品树的拼写和大小写，渠道只维护状态与网址。
                        row.update({c: ex.get(c, '') for c in T.TABLES['链接运营表']['key']})
                    row['行ID'] = ex.get('行ID', '')
                    if row['销售状态'] == T.LINK_SALES_NA:
                        previous_url = (ex.get('链接') or '').strip()
                        if previous_url and row['链接'] and previous_url != row['链接']:
                            _issue(origin, '标为不售时填写了另一条网址，保留原记录，请先核实')
                            continue
                        row['链接'] = previous_url or row['链接']
                    if not has_shop:
                        row['店铺'] = (ex.get('店铺') or '').strip()
                    if not has_note:
                        row['备注'] = (ex.get('备注') or '').strip()
                    if all(row[k] == ex.get(k, '') for k in ('链接', '销售状态')):
                        row['链接来源'] = ex.get('链接来源', '') or row['链接来源']
                dedup[rk] = row

            if replace_mode and review:
                first = review[0]
                raise ValueError(
                    f'未覆盖任何数据。共 {len(review)} 处需要核对，首处为「{first["页签"]}」第 {first["行号"]} 行'
                    f' {first.get("平台", "")}，{first["原因"]}。可用增量更新处理其他记录并下载明细'
                )
            touched_scopes = {(row['国家'], row['产业']) for row in dedup.values()}
            deletes = []
            if replace_mode:
                for ex in existing_rows:
                    sc = ((ex.get('国家') or '').strip().upper(), (ex.get('产业') or '').strip())
                    rk = T.row_key_of('链接运营表', ex).lower()
                    if sc in touched_scopes and rk not in dedup and rk not in keep_blanks:
                        if T.link_detail_key(ex):
                            raise ValueError('覆盖会丢失已有选款或同渠道的其他网址，请使用增量更新')
                        rid = (ex.get('行ID') or '').strip()
                        if rid:
                            deletes.append(rid)

            upserts = list(enumerate(dedup.values(), 1))
            commit_res = _atomic_apply_ops_locked(
                store, [('链接运营表', upserts, deletes)] if upserts or deletes else [],
                f'运营工作台{"整表替换" if replace_mode else "导入"}链接清单（{cc_u}）', operator,
                expected_version=expected_version, humanize_industry=default_industry,
                identity_scopes=touched_scopes, recovered_links=recovered_links,
            )
            for p_cc, p_ind in touched_scopes:
                p_list = detected_platforms[p_cc, p_ind]
                if replace_mode:
                    cfg = _load_ops_platforms(store.data_dir)
                    cfg.setdefault(p_cc, {})[p_ind] = list(p_list)
                    _save_ops_platforms(store.data_dir, cfg)
                else:
                    cur = _platforms_for_country_industry_locked(store, p_cc, p_ind)
                    _register_ops_platforms_locked(store, p_cc, p_ind, cur + p_list)

            # 历史合并表会提前跳过未变行，其余表在校验时识别。按实际新增和更新计数，
            # 保留覆盖模式中的未变行参与范围计算，避免将它们当成删除。
            summary = V.summarize(commit_res['resultsByTable'].get('链接运营表') or [])
            summary['unchanged'] += counts['unchanged']
            return {
                'ok': True, 'mode': mode, 'sheets': sheets_used,
                'linksOnly': simple_links,
                'imported': summary['new'] + summary['update'], 'deleted': len(deletes),
                'skippedBlank': counts['skippedBlank'], 'skippedHistorical': counts['skippedHistorical'],
                'skippedFocus': counts['skippedFocus'], 'skippedConflicts': counts['skippedConflicts'],
                'duplicates': counts['duplicates'], 'issues': review,
                'refined': counts['refined'], 'unchanged': summary['unchanged'],
                'summary': summary,
                'tablesVersion': commit_res['tablesVersion'],
            }



# ---------------- 6. 公共产品树提议审核 ----------------

def list_proposals(store, role, cc=None):
    cc_u = (cc or '').strip().upper()
    with store.lock:
        rows = []
        for r in (store.tables.get('产品提议表') or ()):
            rcc = (r.get('国家') or '').strip().upper()
            if role != 'admin' and cc_u and rcc != cc_u:
                continue
            ind = (r.get('产业') or '').strip()
            rows.append({
                'rowId': (r.get('行ID') or '').strip(),
                'createdAt': (r.get('创建时间') or '').strip(),
                'cc': rcc,
                'industry': ind,
                'brand': (r.get('品牌') or '').strip(),
                'series': (r.get('系列') or '').strip(),
                'model': (r.get('型号') or '').strip(),
                'c1': (r.get('配置1') or '').strip(),
                'c2': (r.get('配置2') or '').strip(),
                'c3': (r.get('配置3') or '').strip(),
                'c4': (r.get('配置4') or '').strip(),
                'c5': (r.get('配置5') or '').strip(),
                'specText': format_spec_text(ind, r),
                'proposalType': (r.get('提议类型') or '').strip(),
                'proposedBy': (r.get('提议人') or '').strip(),
                'status': (r.get('状态') or '').strip(),
                'decidedBy': (r.get('审批人') or '').strip(),
                'decidedAt': (r.get('审批时间') or '').strip(),
                'note': (r.get('备注') or '').strip(),
            })
        # P2-6：待审核置顶，组内按创建时间最新优先
        rows.sort(key=lambda x: x['createdAt'], reverse=True)
        rows.sort(key=lambda x: 0 if x['status'] == T.PROPOSAL_PENDING else 1)
        return {
            'items': rows,
            'pendingCount': sum(1 for x in rows if x['status'] == T.PROPOSAL_PENDING),
            'tablesVersion': store._compute_tables_version_locked(),
        }


def decide_proposal(store, payload, operator, expected_version=None):
    """管理员审批产品/粒度提议：仅允许审批待审核项，通过时原子写入「产品树」+「产品提议表」（P0-4）。"""
    row_id = str(payload.get('rowId') or '').strip()
    decision = str(payload.get('decision') or '').strip().lower()
    note = str(payload.get('note') or '').strip()
    series_override = payload.get('series')
    if not row_id or decision not in ('approve', 'reject'):
        raise ValueError('请提供有效的提议记录与审批结果（approve / reject）')

    with store._publish_lock:
        with store.lock:
            target = next((r for r in (store.tables.get('产品提议表') or ()) if (r.get('行ID') or '').strip() == row_id), None)
            if target is None:
                raise ValueError('找不到该提议记录，请刷新后重试')
            if (target.get('状态') or '').strip() != T.PROPOSAL_PENDING:
                raise ValueError(f'该提议已处理（当前状态：{target.get("状态")}），无需重复审批')

            updated = dict(target)
            if series_override is not None:
                updated['系列'] = str(series_override).strip()
            updated['状态'] = T.PROPOSAL_APPROVED if decision == 'approve' else T.PROPOSAL_REJECTED
            updated['审批人'] = operator
            updated['审批时间'] = _now_str()
            if note:
                updated['备注'] = note

            table_ops = []
            added_to_tree = False
            if decision == 'approve':
                tree_row = {
                    '行ID': '',
                    '产业': (updated.get('产业') or '').strip(),
                    '品牌': (updated.get('品牌') or '').strip(),
                    '型号': (updated.get('型号') or '').strip(),
                    '系列': (updated.get('系列') or '').strip(),
                    '传播名': '',
                    '配置1': (updated.get('配置1') or '').strip(),
                    '配置2': (updated.get('配置2') or '').strip(),
                    '配置3': (updated.get('配置3') or '').strip(),
                    '配置4': (updated.get('配置4') or '').strip(),
                    '配置5': (updated.get('配置5') or '').strip(),
                    '上一代产品': '',
                }
                rk = T.row_key_of('产品树', tree_row)
                exists = any(T.row_key_of('产品树', x) == rk for x in (store.tables.get('产品树') or ()))
                if not exists:
                    table_ops.append(('产品树', [(1, tree_row)], []))
                    added_to_tree = True

            table_ops.append(('产品提议表', [(1, updated)], []))
            commit_res = _atomic_apply_ops_locked(
                store, table_ops, f'审批产品提议（{updated["状态"]}）', operator,
                expected_version=expected_version, humanize_industry=(updated.get('产业') or '').strip(),
            )
            return {
                'ok': True,
                'rowId': row_id,
                'status': updated['状态'],
                'addedToTree': added_to_tree,
                'tablesVersion': commit_res['tablesVersion'],
            }


# ---------------- 7. 平台列宽表 Excel 导出（直接交付采集方 + 离线 Excel 回环编辑） ----------------

def _matrix_key(row):
    """表格和快照均按品牌、型号和五个配置字段定位。"""
    return tuple(row[c].casefold() for c in ('brand', 'model', 'c1', 'c2', 'c3', 'c4', 'c5'))


def _build_pre_links_matrix_sheet(store, cc, industry):
    view = build_pre_links_view(store, 'admin', cc, industry, with_results=False)
    platforms = list(view['platforms'])
    for r in view['rows']:
        if r['platform'] and r['platform'] not in platforms:
            platforms.append(r['platform'])
    cols = ['品牌', '产品名称', *T.CONFIG_COLS, *platforms]
    if len(set(cols)) != len(cols):
        raise ValueError('平台名称和产品列重复，请核对名称')

    # 按 SKU 聚合为宽表行（每平台占一列）
    sku_order = []
    sku_map = {}
    for r in view['rows']:
        sk = _matrix_key(r)
        entry = sku_map.get(sk)
        if entry is None:
            entry = {
                '品牌': r['brand'],
                '产品名称': r['displayName'] or r['model'],
                **{slot: r[f'c{i}'] for i, slot in enumerate(T.CONFIG_COLS, 1)},
                **{p: '' for p in platforms},
            }
            sku_map[sk] = entry
            sku_order.append(sk)
        p = r['platform']
        if p in entry:
            if entry[p]:
                raise ValueError('同一规格和渠道有多个链接，已停止导出')
            if r['salesStatus'] == T.LINK_SALES_NA:
                entry[p] = '无售'
            elif r['url']:
                entry[p] = r['url']
    rows = [sku_map[sk] for sk in sku_order]
    return industry, cols, rows


def _pre_export_sheets_locked(store, cc, industries, scope):
    industries = [ind for ind in industries if ind in T.INDUSTRIES]
    doc = _sync_target_identities_locked(store, {(cc, ind) for ind in industries})
    snapshot_id = f'snp_{uuid.uuid4().hex}'
    targets_by_row = {
        str(t.get('source_row_id') or ''): (tid, t)
        for tid, t in doc['targets'].items() if t.get('status') != 'deleted'
    }
    sheets = []
    mapping_rows = []
    snapshot_targets = []
    for ind in industries:
        sname, cols, rows = _build_pre_links_matrix_sheet(store, cc, ind)
        if not rows and scope == 'all' and len(industries) > 1:
            continue
        sheets.append((sname, cols, rows))
        view = build_pre_links_view(store, 'admin', cc, ind, with_results=False)
        sku_lines = {}
        for r in view['rows']:
            sk = _matrix_key(r)
            if sk not in sku_lines:
                sku_lines[sk] = len(sku_lines) + 2
        for r in view['rows']:
            # 可维护的格子不一定是采集任务。无售的保留地址、空链都不进入下发快照。
            if r['salesStatus'] == T.LINK_SALES_NA or not _safe_http_url(r['url']):
                continue
            found = targets_by_row.get(r['rowId'])
            if not found:
                continue
            target_id, target = found
            key = _clean_target_key(_target_key_from_row(r))
            sk = _matrix_key(r)
            source_row_key = target.get('source_row_key') or T.row_key_of('链接运营表', {
                '国家': key['cc'], '产业': key['industry'], '平台': key['platform'],
                '品牌': key['brand'], '型号': key['model'],
                **{f'配置{i}': key[f'c{i}'] for i in range(1, 6)},
            })
            mapping_rows.append({
                'snapshot_id': snapshot_id,
                'target_id': target_id,
                'source_row_key': json.dumps(source_row_key, ensure_ascii=False),
                '完整键': json.dumps(key, ensure_ascii=False, separators=(',', ':'), sort_keys=True),
                'batch_id': snapshot_id,
            })
            snapshot_targets.append({
                'snapshot_id': snapshot_id,
                'target_id': target_id,
                'source_row_key': source_row_key,
                'key': key,
                'sheet': ind,
                'line': sku_lines[sk],
                'url': _safe_http_url(r['url']),
                'sales_status': r['salesStatus'],
            })
    if not sheets:
        ind = industries[0] if industries else '手机'
        sheets.append(_build_pre_links_matrix_sheet(store, cc, ind))
    doc['snapshots'][snapshot_id] = {
        'snapshot_id': snapshot_id,
        'batch_id': snapshot_id,
        'created_at': _now_str(),
        'cc': (cc or '').strip().upper(),
        'industries': industries,
        'scope': scope,
        'targets': snapshot_targets,
    }
    _save_target_identity_locked(store, doc)
    sheets.append((
        '_采集目标映射',
        ['snapshot_id', 'target_id', 'source_row_key', '完整键', 'batch_id'],
        mapping_rows,
        {'veryHidden': True},
    ))
    return sheets


def export_link_catalog(store):
    """Read the four country-list categories in one version without issuing crawl targets."""
    with store.lock:
        countries = {r['code']: r['name'] for r in _countries_catalog_locked(store)}
        by_cc = defaultdict(set)
        for r in store.tables.get('链接运营表') or ():
            if (r.get('产业') in reconciliation.CATALOG_INDUSTRIES and r.get('国家')
                    and r.get('链接') and r.get('销售状态') != T.LINK_SALES_NA):
                by_cc[r['国家']].add(r['产业'])
        views = []
        for country, kinds in sorted(by_cc.items()):
            combined = dict(cc=country, name=countries.get(country, country), industry='国家产品清单',
                            platforms=[], rows=[], collectionWeek=_previous_collection_week())
            for kind in reconciliation.CATALOG_INDUSTRIES:
                if kind not in kinds:
                    continue
                view = build_pre_links_view(store, 'admin', country, kind)
                combined['platforms'].extend(view['platforms'])
                combined['rows'].extend(view['rows'])
            views.append(combined)
    return reconciliation.catalog_workbook(store.data_dir, views)


def export_pre_links_xlsx(store, cc, industry=None, scope='single'):
    scope = str(scope or 'single').strip().lower()
    industries = list(T.INDUSTRIES) if scope == 'all' else [(industry or '').strip() or '手机']
    if scope == 'maintenance':
        if not (cc or '').strip():
            raise ValueError('请先选择国家')
        return reconciliation.link_workbook(build_pre_links_view(store, 'admin', cc, industries[0]))
    with store._publish_lock:
        with store.lock:
            return xlsx_io.write_xlsx_sheets(_pre_export_sheets_locked(store, cc, industries, scope))


def export_post_review_xlsx(store, role, cc=None, week=None, status='ALL'):
    with store.lock:
        view = build_post_review_view(store, role, cc, week, status)
        # 只导出原回传记录持有的身份，不把视图按规则推定出的目标固化成采集方回传的 ID。
        originals = {(r.get('行ID') or '').strip(): r for r in store.tables.get('采后确认表') or ()}
        evidence = {it['rowId']: {c: originals[it['rowId']].get(c, '') for c in _POST_EXPORT_FIELDS}
                    for it in view['items']}
    cols = ['周', '国家', '产业', '品牌', '系列', '型号', '规格', '平台', '问题类型', '采集情况', '采集链接', '状态', '处理结果', '新链接', '处理人', '处理时间', '备注']
    rows = [{
        '周': it['week'],
        '国家': it['cc'],
        '产业': it['industry'],
        '品牌': it['brand'],
        '系列': it['series'],
        '型号': it['model'],
        '规格': format_spec_text(it['industry'], {c: it.get('c' + str(i)) for i, c in enumerate(T.CONFIG_COLS, 1)}),
        '选款': it['option'], '链接序号': it['linkNo'],
        '平台': it['platform'],
        '问题类型': it['issueType'],
        '采集情况': it['summary'],
        '采集链接': it['url'],
        '状态': it['status'],
        '处理结果': it['resolution'],
        '新链接': it['newUrl'],
        '处理人': it['resolvedBy'],
        '处理时间': it['resolvedAt'],
        '备注': it['note'],
        **evidence[it['rowId']],
    } for it in view['items']]
    for field in T.LINK_DETAIL_COLS:
        if any(row[field] for row in rows):
            cols.append(field)
    # 所有文本由 xlsx_io 写为 inlineStr，排序时隐藏字段跟随同一业务行。
    hidden = _export_source_columns(rows)
    return xlsx_io.write_xlsx_sheets([('采后确认清单', [*cols, *hidden], rows, {
        'hiddenColumns': hidden, 'filter': True,
    })])


def safe_screenshot_path(data_dir, filename):
    """仅允许读取 data/screenshots/ 下的单层安全图片文件名，防路径穿越。"""
    base = os.path.basename(str(filename or '').strip())
    if not base or base != str(filename or '').strip() or '..' in base:
        return None
    ext = os.path.splitext(base)[1].lower()
    if ext not in ('.png', '.jpg', '.jpeg', '.webp'):
        return None
    root = os.path.realpath(os.path.join(data_dir, 'screenshots'))
    target = os.path.realpath(os.path.join(root, base))
    try:
        if os.path.commonpath([root, target]) != root or not os.path.isfile(target):
            return None
    except ValueError:
        return None
    return target


def locate_embed_extension_dir():
    """定位离线浏览器预览助手扩展目录（兼容源码仓 pricelens/embed-helper-extension 与打包服务器目录 embed-helper-extension）。"""
    here = os.path.dirname(os.path.abspath(__file__))
    candidates = [
        os.path.join(here, 'embed-helper-extension'),
        os.path.join(os.path.dirname(here), 'embed-helper-extension'),
    ]
    for path in candidates:
        if os.path.isfile(os.path.join(path, 'manifest.json')):
            return path
    return None


def build_embed_extension_zip():
    """在内存中打包 PriceAgent 侧栏网页预览助手 Chrome/Edge 扩展（完全离线可用）。"""
    ext_dir = locate_embed_extension_dir()
    if not ext_dir:
        raise FileNotFoundError('当前部署目录未包含侧栏网页预览助手扩展文件')
    manifest_path = os.path.join(ext_dir, 'manifest.json')
    with open(manifest_path, 'r', encoding='utf-8') as f:
        manifest = json.load(f)
    version = str(manifest.get('version') or '1.0.0').strip()
    allowed_files = sorted(
        name for name in os.listdir(ext_dir)
        if not name.startswith('.') and os.path.isfile(os.path.join(ext_dir, name))
    )
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, 'w', compression=zipfile.ZIP_DEFLATED) as zf:
        for name in allowed_files:
            full_path = os.path.join(ext_dir, name)
            zf.write(full_path, arcname=f'pricelens-embed-helper/{name}')
    return buf.getvalue(), version
