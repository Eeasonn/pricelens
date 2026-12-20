# ============================================================
# 12 张系统表的 schema 与读写（数据重构 2026-12-01；12-01 下午加「对比品牌配置」；12-07 拆出「国家产业默认呈现」）。
# 原则：系统里只有通用规则，没有任何针对具体型号 / 品牌 / 国家的逻辑。
# - 表落盘为 utf-8-sig csv（读出写回字节级一致，空字符串保持空）；读时兼容 gb18030。
# - 行ID 由系统分配（该表现有最大号 +1，不复用）；前缀按表固定。
# - 写前备份：将要动的表复制进 data/backups/<时间戳>-<原因>/，目录内写 manifest.json。
# ============================================================
import csv
import hashlib
import io
import json
import math
import os
import re
import shutil
import tempfile
import time
from datetime import datetime
from urllib.parse import unquote, urlsplit

# ---------------- schema ----------------

# 行键列（唯一约束）：行内这些列合起来构成行键
# 行ID 前缀：P 价格主表 / S 销量 / B 对标 / H 大促 / G 档位 / W 时间 / T 产品树 / L 链接运营 / C 国家默认平台 / V 国家产业默认呈现 / D 对标品牌配置 / R 补采任务

# 列的旧名别名（读盘 / 导入时自动改成现名）：价格主表「采集批次」2026-12-01 深夜改名「版本」
# （Eason 59：不再引入店铺，一周下面可以有几个版本——同一天内的补采、或来自不同店铺，说明写进「版本说明」）。
# 旧格式的表文件 / 备份 / 同事手里的旧模板照常能读；下一次写盘自动换成新表头。
COLUMN_ALIASES = {'版本': ('采集批次',)}

TABLE_COLUMN_ALIASES = {
    '价格主表': COLUMN_ALIASES,
    '链接运营表': {
        '链接': ('链接1',),
    },
}

DEFAULT_OWN_BRAND = 'HUAWEI'
REGION_CHOICES = ('中国区', '中东非', '拉美', '欧洲', '亚太', '欧亚')
# 旧快照、采后回传和补采证据可以保留旧字段。现行采前清单不以选款或网址序号分行。
LINK_DETAIL_COLS = ('选款', '链接序号')
LINK_DETAIL_TABLES = ('链接运营表', '采后确认表', '补采任务')


def link_details(row):
    """Blank means the original, first link. Keep old keys byte-for-byte until a detail is present."""
    option = str(row.get('选款') or row.get('option') or '').strip()
    number = str(row.get('链接序号') or row.get('linkNo') or '').strip()
    return option, ('' if number == '1' else number)


def link_detail_key(row):
    option, number = link_details(row)
    return (option.casefold(), number) if option or number else ()


def product_name(row):
    """产品名与源型号分开存储，改名不改变价格和销量的历史外键。"""
    return (row.get('传播名') or '').strip() or (row.get('型号') or '').strip()


def name_product_rows(rows):
    """把同型号的传播名落实到每个配置行，兼容未存产品名称的早期文件。"""
    def identity(r):
        return tuple((r.get(k) or '').strip() for k in ('产业', '品牌', '型号'))

    names = {}
    for row in rows:
        if (row.get('传播名') or '').strip():
            names.setdefault(identity(row), product_name(row))
    return [{**row, '产品名称': names.get(identity(row)) or product_name(row)} for row in rows]


def model_aliases(rows):
    """按原产业和品牌精确反查产品名称。有歧义的名称绝不静默选第一条。"""
    index = {}
    for row in rows:
        model = (row.get('型号') or '').strip()
        for name in {model, product_name(row), (row.get('产品名称') or '').strip()}:
            if name and model:
                k = ((row.get('产业') or '').strip(), (row.get('品牌') or '').strip().casefold(), name.casefold())
                index.setdefault(k, set()).add(model)
    return index


def source_model(index, industry, brand, name):
    names = index.get((industry, brand.strip().casefold(), name.strip().casefold()), ())
    if name in names or not names:
        return name
    if len(names) != 1:
        raise ValueError('该产品名称对应多个型号，请先在公共产品树中区分')
    return next(iter(names))


def require_single_links(rows):
    """最终写入保护，适用于工作台、历史导入、通用表编辑和自动同步。"""
    seen = set()
    for row in rows:
        if row.get('链接') and not product_http_url(row.get('链接')):
            raise ValueError('每个渠道格只能填写一个完整的商品网址')
        if link_detail_key(row):
            raise ValueError('同一规格每个渠道只能维护一个链接，请用配置1至配置5区分不同规格')
        channel = (row.get('平台') or '').strip()
        if re.fullmatch(r'.+\s*·\s*(?:[2-9]|[1-9]\d+)', channel):
            raise ValueError('请直接使用原渠道名称，每个规格只维护一个链接')
        key = tuple((row.get(c) or '').strip().casefold() for c in TABLES['链接运营表']['key'])
        if key in seen:
            raise ValueError('同一国家、渠道、产品和五项配置只能有一条记录')
        seen.add(key)


LINK_SOURCE_AUTO = '自动'
LINK_SOURCE_MANUAL = '人工'
LINK_SOURCES = (LINK_SOURCE_AUTO, LINK_SOURCE_MANUAL)
LINK_SALES_ACTIVE = '在售'
LINK_SALES_NA = '该渠道不售'
LINK_SALES_STATUSES = ('', LINK_SALES_ACTIVE, LINK_SALES_NA)
POST_ISSUE_TYPES = ('需换链', '缺货', '异常价')
POST_REVIEW_OPEN = '待确认'
POST_REVIEW_DONE = '已处理'
POST_REVIEW_STATUSES = (POST_REVIEW_OPEN, POST_REVIEW_DONE)
PROPOSAL_TYPES = ('新增型号', '新增粒度')
PROPOSAL_PENDING = '待审核'
PROPOSAL_APPROVED = '已通过'
PROPOSAL_REJECTED = '已驳回'
PROPOSAL_STATUSES = (PROPOSAL_PENDING, PROPOSAL_APPROVED, PROPOSAL_REJECTED)
PROMO_ALL_TOKENS = frozenset({'all', '全部', '全平台', '全部平台', '不限', '*'})
INVALID_OFFER_TOKENS = frozenset({
    '无', '没有', '暂无', '不适用',
    'not_displayed', 'not displayed', 'false', 'none', 'null', 'n/a', 'na', 'nan',
    '#n/a', '#div/0!', '#value!', '#ref!', '#name?', '#num!', '#null!', '#getting_data', '#spill!', '#calc!',
    '-', '--', '---', '—', '–', '/',
})


def clean_offer_text(raw):
    """清洗分期 / 促销权益字段：去除两端空白，将无意义的占位符归一为空串。"""
    s = str(raw or '').strip()
    if not s or s.lower() in INVALID_OFFER_TOKENS:
        return ''
    return s


def own_brand_name():
    return (os.environ.get('PRICLENS_OWN_BRAND') or DEFAULT_OWN_BRAND).strip() or DEFAULT_OWN_BRAND


def is_own_brand(brand):
    b = str(brand or '').strip()
    if not b:
        return False
    return b.upper() == own_brand_name().upper()


def column_renames(table):
    """别名仅在所属表生效。采后确认表的「采集批次」是有效列，不能改成价格版本。"""
    aliases = TABLE_COLUMN_ALIASES.get(table, {}) if table else COLUMN_ALIASES
    return {old: new for new, olds in aliases.items() for old in olds}


def normalize_header(columns, table=None):
    """按表解析旧表头，保留原列序。"""
    rename = column_renames(table)
    return [rename.get(c, c) for c in columns]

CONFIG_COLS = ['配置1', '配置2', '配置3', '配置4', '配置5']
MINOR_COLS = []
MINOR_COLS_BY_INDUSTRY = {}
CANONICAL_DASHBOARD_STORE_TYPES = frozenset({'1p', '3p', '独立站', '官方自营', '官方旗舰店'})
_LEGACY_MEMSTORE_CHECK_RE = re.compile(r'^\s*[0-9]+\s*(?:gb|g)?\s*\+\s*[0-9]+\s*(?:g|gb|t|tb)\s*$|^\s*[0-9]+\s*(?:g|gb|t|tb)\s*$', re.I)


def effective_minor_of(row):
    """V2.1 表结构已将网络制式迁入配置2、平板屏幕工艺与穿戴材质迁入配置3、配置4预留、特殊颜色迁入配置5，不再保留独立次级列。"""
    return ('', '')


LEGACY_SPEC_ALIASES = {
    '网络制式': '配置2', '次要配置·网络制式': '配置2',
    '材质': '配置3', '次要配置·材质': '配置3',
}
_TABLET_SCREENS = ('柔光屏', '纳米玻璃')
_WATCH_MATERIALS = ('titanium', 'aluminium', 'aluminum', 'ceramic', 'stainless steel',
                    'polymer', 'silicone', '氟橡胶', '钛', '铝', '陶瓷', '不锈钢', '钛金属', '铝合金')
_LEGACY_NETWORKS = {
    '手机': ('4G', '5G'), '平板': ('WiFi', '蜂窝'), '穿戴': ('蓝牙', 'LTE'),
    '': ('4G', '5G', 'WiFi', '蜂窝', '蓝牙', 'LTE'),  # 对标表无产业列
}


def migrate_config_row(row, *, legacy_pc=False, prefixes=('',)):
    """识别 V1 独立列、V2 旧位置。仅移动有确切含义的值，增量补丁不补齐缺列。"""
    industry = (row.get('产业') or '').strip()
    nr = dict(row)
    for prefix in prefixes:
        k1, k2, k3, k4 = (prefix + c for c in CONFIG_COLS[:4])
        v1, v2, v3, v4 = ((nr.get(k) or '').strip() for k in (k1, k2, k3, k4))
        # 缺少配置5也可能只是增量模板，不能据此把现行 PC 的内存和处理器互换。
        if legacy_pc and industry in ('PC', '') and (
            (v2 and _LEGACY_MEMSTORE_CHECK_RE.fullmatch(v2) and not _LEGACY_MEMSTORE_CHECK_RE.fullmatch(v1))
            or (industry == 'PC' and v1 and not v2 and not _LEGACY_MEMSTORE_CHECK_RE.fullmatch(v1))
        ):
            nr[k1], nr[k2] = v2, v1
            continue
        screen = industry in ('平板', '') and v2 in _TABLET_SCREENS
        network = v3 in _LEGACY_NETWORKS.get(industry, ())
        material = industry in ('穿戴', '') and v4 and v4.lower() in _WATCH_MATERIALS
        if network and v2 and not screen and v2 != v3:
            raise ValueError(f'「{k2}」与「{k3}」中的网络制式冲突（{v2} / {v3}）')
        if (screen or material) and v3 and not network and v3 != (v2 if screen else v4):
            raise ValueError(f'「{k3}」与旧屏幕或材质列冲突（{v3} / {v2 if screen else v4}）')
        if screen and material:
            raise ValueError('请核实同一规格中的平板屏幕和穿戴材质')
        if screen or network:
            nr[k2] = v3 if network else ''
            nr[k3] = v2 if screen else ''
        if material:
            nr[k3], nr[k4] = v4, ''
    for old, target in LEGACY_SPEC_ALIASES.items():
        if old not in nr:
            continue
        value = (nr.pop(old) or '').strip()
        current = (nr.get(target) or '').strip()
        if value and current and value != current:
            raise ValueError(f'表头同时包含「{target}」与旧列「{old}」且同行的取值冲突（{current!r} vs {value!r}）')
        nr[target] = current or value
    return nr


def migrate_v1_columns_and_rows(table, columns, rows, *, existing=False, line_numbers=None):
    """文件、备份、行编辑和治理规则共用同一份 V2.1 位置定义。"""
    cols = list(columns or ())
    if table not in ALL_STORE_TABLES:
        return cols, rows
    schema = ALL_STORE_TABLES[table]['columns']
    prefixes = tuple(p for p in ('', '主', '竞品') if p + '配置5' in schema)
    if not prefixes:
        return cols, rows
    aliases = LEGACY_SPEC_ALIASES if '' in prefixes else {}
    legacy = any(c in aliases for c in cols)
    legacy_pc = not any(p + '配置5' in cols for p in prefixes)
    next_cols = [c for c in cols if c not in aliases]
    for old in cols:
        if old in aliases and aliases[old] not in next_cols:
            next_cols.append(aliases[old])
    migrated = []
    for offset, row in enumerate(rows, 2):
        # 大表中绝大多数行已是 V2.1，不复制整张价格表。
        if not legacy_pc and not legacy and prefixes == ('',) and (
            not row.get('配置4') and row.get('配置2') not in _TABLET_SCREENS
            and row.get('配置3') not in _LEGACY_NETWORKS['']
        ):
            migrated.append(row)
            continue
        try:
            nr = migrate_config_row(row, legacy_pc=legacy_pc, prefixes=prefixes)
        except ValueError as exc:
            if existing and not legacy:
                # 已落盘的早期扩展配置可能占用同一位置。保留原值供治理，不能覆盖或阻断服务启动。
                migrated.append(row)
                continue
            line = line_numbers[offset - 2] if line_numbers else offset
            raise ValueError(f'第 {line} 行，{exc}') from exc
        for p in prefixes:
            for c in CONFIG_COLS[:4]:
                if p + c in nr and p + c not in next_cols:
                    next_cols.append(p + c)
        migrated.append(nr)
    return next_cols, migrated


# 日期列（全部表）：写入口径统一规范化成 YYYY-MM-DD（文件导入与行内编辑同一条路，见 store.Store._merge_rows）
DATE_COLUMNS = ('采集日期', '开始', '结束', '起始日(周一)', '结束日(周日)')

# 链接列：值应当是 http(s) URL（入库校验与 xlsx 超链接读取共用这一份；「截图」列是文件名，不在此列）
LINK_COLUMNS = {
    '价格主表': ['链接'],
    '看板价格表': ['链接'],
    '链接运营表': ['链接'],
    '采后确认表': ['采集链接', '新链接'],
}
URL_VALIDATED_TABLES = ('价格主表', '看板价格表', '链接运营表')


def product_http_url(raw):
    """价格、运营与采后共用。保留原有参数、大小写、百分号编码和片段，不重组网址。"""
    url = str(raw or '').strip()
    if not re.match(r'^https?://[^/?#\s]', url, re.I) or re.search(r'[\x00-\x1f\x7f]|[\s,，;；|、]https?://', url, re.I):
        return ''
    # 个别旧表把完整 JSON 查询值结尾的转义符一并抄入。仅在确为完整对象时去掉末尾反斜杠。
    if url.endswith('\\'):
        last_value = re.search(r'[?&][^=&#]+=([^&#]+)\\$', url)
        if not last_value or '#' in url:
            return ''
        try:
            if not isinstance(json.loads(unquote(last_value[1])), dict):
                return ''
        except (ValueError, RecursionError):
            return ''
        url = url[:-1]
    if '\\' in url:
        return ''
    try:
        parts = urlsplit(url)
        if not parts.hostname or not parts.hostname.strip('.') or parts.port == 0:
            return ''
    except ValueError:
        return ''
    if re.search(r'\s', parts.netloc + parts.query + parts.fragment):
        return ''
    if ' ' in parts.path:
        path = re.sub(r' +/$', '/', parts.path).replace(' ', '%20')
        url = url.replace(parts.path, path, 1)
    return '' if re.search(r'\s', url) else url


def parse_number(s):
    """数值解析（校验的 parse_float 与打包的 fnum 共用这一口径）：float 认、且是有限数才返回，否则 None。
    下划线分隔（1_000）与非 ASCII 字符（全角数字１２３、全角负号）一律不认——Python 的 float() 认，
    前端的 Number() 不认，两边会对同一个值算出不同的结果（2026-12-04 审计 F-22）。"""
    if s is None:
        return None
    try:
        text = str(s).strip()
    except Exception:  # noqa: BLE001 —— str() 都转不了的对象一律当不是数字
        return None
    if not text or '_' in text or not text.isascii():
        return None
    try:
        v = float(text)
    except ValueError:
        return None
    return v if math.isfinite(v) else None

# 「对比品牌配置」里多个品牌的分隔符（管理台多选框写入、打包与校验读取，同一口径）
BRAND_SEP = '、'
_BRAND_SPLIT_RE = re.compile(r'[、,，;；/|]+')


def split_brands(text):
    """'APPLE、SAMSUNG' → ['APPLE', 'SAMSUNG']；容忍英文逗号 / 分号 / 斜杠 / 竖线，去空白、去空项。"""
    return [x.strip() for x in _BRAND_SPLIT_RE.split(text or '') if x.strip()]


def normalize_promo_platforms(raw):
    """大促关联平台归一化：空 / ALL / 全部 → ''（全平台）；否则去重保留顺序并用「、」连接。"""
    tokens = [x.strip() for x in _BRAND_SPLIT_RE.split(str(raw or '')) if x.strip()]
    if not tokens:
        return ''
    if any(t.lower() in PROMO_ALL_TOKENS for t in tokens):
        return ''
    seen = set()
    ordered = []
    for t in tokens:
        k = t.lower()
        if k in seen:
            continue
        seen.add(k)
        ordered.append(t)
    return BRAND_SEP.join(ordered)


def expand_legacy_brand_order_rows(rows):
    """将旧格式「品牌顺序」行展开为 (国家编码, 产业, 排序, 品牌, 备注)；已为新格式则原样返回。"""
    out = []
    seq = 0
    for row in rows:
        if '品牌' in row and '排序' in row and not (row.get('品牌顺序') or '').strip():
            out.append(row)
            continue
        if '品牌顺序' not in row and '品牌' in row:
            out.append(row)
            continue
        cc = (row.get('国家编码') or '').strip()
        ind = (row.get('产业') or '').strip()
        note = (row.get('备注') or '').strip()
        if not ind:
            # 2026-12-07 规范：不能有国家、产业都缺省的配置；只支持国家留空、产业必填
            continue
        brands = split_brands(row.get('品牌顺序'))
        for idx, brand in enumerate(brands, start=1):
            seq += 1
            out.append({
                '行ID': f'D{seq:07d}',
                '国家编码': cc,
                '产业': ind,
                '排序': str(idx),
                '品牌': brand,
                '备注': note,
            })
    return out

TABLES = {
    '价格主表': {
        'prefix': 'P',
        # 一周内多版本来源（并行过渡期 Raw 候选加工/采信口径）：主要由「颜色 / 店铺 / 采集日期」区分同组多版本观测，
        # 「版本」仅作同天同店铺同颜色下的兜底序号（正整数，缺省 1），「版本说明」为可选自由文本；
        # V2.1 配置依次为存储或表盘、网络或处理器、屏幕工艺或材质、预留、特殊颜色。
        # 发布到固化看板表（看板价格表 / pl_dashboard_price）时去掉 版本/版本说明/采信/颜色，保留 系列/配置1..5/SKU/店铺(1P·3P·独立站预留)。
        'columns': ['行ID', '周', '版本', '版本说明', '采信', '采集日期', '国家编码', '国家名', '区域', '币种', '汇率(本币/美元)',
                    '产业', '品牌', '型号', '系列', '配置1', '配置2', '配置3', '配置4', '配置5', '颜色', 'SKU',
                    '平台', '店铺', '平台成交价', '平台划线价', '折扣率', '平台成交价(美元)', '平台划线价(美元)',
                    '是否套装', '分期', '促销权益', '链接', '截图'],
        'required': ['周', '采集日期', '国家编码', '产业', '品牌', '型号', '平台', '平台成交价', '币种', '汇率(本币/美元)'],
        'key': ['周', '版本', '采集日期', '国家编码', '产业', '平台', '店铺', '品牌', '型号',
                '配置1', '配置2', '配置3', '配置4', '配置5', '颜色'],
    },
    '销量表': {
        'prefix': 'S',
        'columns': ['行ID', '周', '国家', '产业', '品牌', '型号', '配置1', '配置2', '配置3', '配置4', '配置5', '销量', '来源'],
        'required': ['周', '国家', '产业', '品牌', '型号', '销量'],
        'key': ['周', '国家', '产业', '品牌', '型号', '配置1', '配置2', '配置3', '配置4', '配置5'],
    },
    '对标表': {
        'prefix': 'B',
        'columns': ['行ID', '国家', '主品牌', '主型号', '主配置1', '主配置2', '主配置3', '主配置4', '主配置5', '对标次序',
                    '竞品品牌', '竞品型号', '竞品配置1', '竞品配置2', '竞品配置3', '竞品配置4', '竞品配置5'],
        'required': ['主品牌', '主型号', '对标次序', '竞品品牌', '竞品型号'],
        'key': ['国家', '主品牌', '主型号', '主配置1', '主配置2', '主配置3', '主配置4', '主配置5',
                '竞品品牌', '竞品型号', '竞品配置1', '竞品配置2', '竞品配置3', '竞品配置4', '竞品配置5'],
    },
    '大促表': {
        'prefix': 'H',
        'columns': ['行ID', '国家', '促销名', '开始', '结束', '关联平台'],
        'required': ['国家', '促销名', '开始', '结束'],
        'key': ['国家', '促销名', '开始'],
    },
    '档位阶梯': {
        'prefix': 'G',
        'columns': ['行ID', '产业', '档位', '分界点(美元)'],
        'required': ['产业', '档位', '分界点(美元)'],
        'key': ['产业'],
    },
    '时间匹配': {
        'prefix': 'W',
        'columns': ['行ID', '周', '起始日(周一)', '结束日(周日)', '月', '季'],
        'required': ['周', '起始日(周一)', '结束日(周日)', '月', '季'],
        'key': ['周'],
    },
    '产品树': {
        'prefix': 'T',
        # 产品名称是当前运营与对外清单使用的名称。源型号继续关联既有价格、对标及销量。
        # V2.1 配置依次为存储或表盘、网络或处理器、屏幕工艺或材质、预留、特殊颜色。
        'columns': ['行ID', '产业', '品牌', '型号', '系列', '传播名', '配置1', '配置2', '配置3', '配置4', '配置5', '上一代产品', '产品名称'],
        'required': ['产业', '品牌', '型号'],
        'key': ['产业', '品牌', '型号', '配置1', '配置2', '配置3', '配置4', '配置5'],
    },
    '链接运营表': {
        'prefix': 'L',
        # 五个配置位置参与唯一键。两个旧字段只用于读取旧文件并阻止错误回写。
        # 店铺 = 1P / 3P / 独立站 / 空；销售状态 = 空或「在售」/「该渠道不售」；
        # 链接来源 = 自动（跟随价格表最新优胜候选） / 人工（手改、采后回填或新品预填，不被自动同步覆盖）。
        'columns': ['行ID', '国家', '产业', '平台', '品牌', '型号', '配置1', '配置2', '配置3', '配置4', '配置5',
                    '店铺', '链接', '销售状态', '链接来源', '备注', *LINK_DETAIL_COLS],
        'required': ['国家', '平台', '品牌', '型号'],
        # 产业追加在末尾，便于兼容历史快照的九列来源键。
        'key': ['国家', '平台', '品牌', '型号', '配置1', '配置2', '配置3', '配置4', '配置5', '产业'],
    },
    '国家默认平台': {
        'prefix': 'C',
        # 2026-12-07：国家默认平台仅保留国家识别与默认平台；区域与币种随价格主表沉淀并动态汇总。
        'columns': ['行ID', '国家编码', '国家名', '默认平台'],
        'required': ['国家编码'],
        'key': ['国家编码'],
    },
    # 国家产业默认呈现（2026-12-07；2026-12-16 扩展主配置5）：国家编码可留空（表示该产业跨国默认呈现）。
    '国家产业默认呈现': {
        'prefix': 'V',
        'columns': ['行ID', '国家编码', '产业', '组序', '主品牌', '主型号',
                    '主配置1', '主配置2', '主配置3', '主配置4', '主配置5', '备注'],
        'required': ['产业', '组序', '主品牌', '主型号'],
        'key': ['国家编码', '产业', '主品牌', '主型号', '主配置1', '主配置2', '主配置3', '主配置4', '主配置5'],
    },
    # 对比品牌配置（2026-12-07）：拆为两列「排序」（1、2、3、4…）与「品牌」；产业必填，国家编码可留空作产业兜底；
    # 表中未配置的品牌在前端排在配置品牌之后按首字母升序呈现。
    '对比品牌配置': {
        'prefix': 'D',
        'columns': ['行ID', '国家编码', '产业', '排序', '品牌', '备注'],
        'required': ['产业', '排序', '品牌'],
        'key': ['国家编码', '产业', '品牌'],
    },
    # 补采任务（2026-12-02 Eason：价格明细页「重新采集并补录」生成）：一行 = 一个待补采的
    # 周 × 产品 × 平台。数据管理台可导出待补采清单给采集同学；同一 周 × 产品 × 平台 出现
    # 新的价格行时，对应「待补采」任务由写入流水线自动置为「已补录」（通用规则，见 store.apply）。
    # 状态 = 待补采 / 已补录 / 已取消；关联行ID = 自动补录时命中的价格行。
    '补采任务': {
        'prefix': 'R',
        'columns': ['行ID', '创建时间', '国家编码', '国家名', '产业', '品牌', '型号', '配置1', '配置2', '配置3', '配置4', '配置5',
                    '平台', '周', '原因', '状态', '关联行ID', '备注', *LINK_DETAIL_COLS],
        'required': ['创建时间', '国家编码', '产业', '品牌', '型号', '平台', '周', '原因', '状态'],
        'key': ['国家编码', '产业', '品牌', '型号', '配置1', '配置2', '配置3', '配置4', '配置5', '平台', '周', *LINK_DETAIL_COLS],
    },
    # 采后确认表（2026-12-17 国家运营工作台）：承接周度采集异常（需换链 / 缺货 / 异常价），
    # 与采前「链接运营表」解耦存储；采前页按平台行 1:1 匹配展示「上周采后提示」，采后回填新链时同步更新链接运营表。
    '采后确认表': {
        'prefix': 'Q',
        'columns': ['行ID', '周', '国家', '产业', '平台', '品牌', '型号', '配置1', '配置2', '配置3', '配置4', '配置5',
                    '问题类型', '采集情况', '采集链接', '截图', '状态', '处理结果', '新链接', '处理人', '处理时间', '备注',
                    '清单快照', '采集批次', '目标ID', '来源引用', *LINK_DETAIL_COLS],
        'required': ['周', '国家', '产业', '平台', '品牌', '型号', '问题类型', '状态'],
        'key': ['周', '国家', '产业', '平台', '品牌', '型号', '配置1', '配置2', '配置3', '配置4', '配置5', '问题类型', *LINK_DETAIL_COLS],
    },
    # 产品提议表（2026-12-17 国家运营工作台）：国家运营提议新增型号或细分配置粒度（如 4G/5G、特殊颜色），
    # 提议即刻允许在国家链接表落地不阻塞采集，同时入本表供管理员一键审批并入公共「产品树」。
    '产品提议表': {
        'prefix': 'U',
        'columns': ['行ID', '创建时间', '国家', '产业', '品牌', '系列', '型号', '配置1', '配置2', '配置3', '配置4', '配置5',
                    '提议类型', '提议人', '状态', '审批人', '审批时间', '备注'],
        'required': ['创建时间', '国家', '产业', '品牌', '型号', '提议类型', '状态'],
        'key': ['国家', '产业', '品牌', '型号', '配置1', '配置2', '配置3', '配置4', '配置5', '提议类型'],
    },
}

INDUSTRIES = ['手机', '平板', '穿戴', '音频', 'IoT', 'PC']

DASHBOARD_PRICE_TABLE = '看板价格表'
# 2026-12-16 V2 固化看板价格表（30 列）：保留 系列、配置1..5、SKU（预留）、店铺（1P/3P/独立站预留），仅排除 Raw 候选列
DASHBOARD_EXCLUDED_PRICE_COLS = ('版本', '版本说明', '采信', '颜色')
DASHBOARD_PRICE_COLUMNS = [
    c for c in TABLES['价格主表']['columns'] if c not in DASHBOARD_EXCLUDED_PRICE_COLS
]
DASHBOARD_PRICE_KEY = (
    '周', '国家编码', '产业', '平台', '品牌', '型号',
    '配置1', '配置2', '配置3', '配置4', '配置5',
)
DASHBOARD_SHARED_TABLES = (
    '销量表', '对标表', '大促表', '档位阶梯', '时间匹配',
    '产品树', '国家默认平台', '国家产业默认呈现', '对比品牌配置',
)
DASHBOARD_TABLES = {
    DASHBOARD_PRICE_TABLE: {
        'prefix': 'P',
        'columns': list(DASHBOARD_PRICE_COLUMNS),
        'required': list(TABLES['价格主表']['required']),
        'key': list(DASHBOARD_PRICE_KEY),
    },
    **{name: TABLES[name] for name in DASHBOARD_SHARED_TABLES},
}

# 服务端全量可管理表集合：12 张工作表 + 30 列前端展示明细表（看板价格表）
ALL_STORE_TABLES = {
    **TABLES,
    DASHBOARD_PRICE_TABLE: DASHBOARD_TABLES[DASHBOARD_PRICE_TABLE],
}


def _effective_slot_val(row, col):
    val = (row.get(col) or '').strip()
    ind = (row.get('产业') or '').strip()
    if col == '配置2' and not val and ind != 'PC':
        val = (row.get('网络制式') or row.get('次要配置·网络制式') or '').strip()
    elif col == '配置3' and not val and ind == '穿戴':
        val = (row.get('材质') or row.get('次要配置·材质') or '').strip()
    if col == '配置2' and ind in ('音频', 'IoT'):
        return ''
    if col == '配置3' and ind in ('手机', '音频', 'IoT', 'PC'):
        return ''
    if col == '配置4':
        return ''
    return val


def dashboard_unit_key_of(row):
    """洁净看板价格表的自然唯一键（周 × 国 × 产业 × 平台 × 品牌 × 型号 × 配置1-5）。"""
    return tuple(_effective_slot_val(row, c) for c in DASHBOARD_PRICE_KEY)


def dashboard_unit_hash(row):
    """洁净看板价格表 64 位 SHA-256 业务主键哈希。"""
    return hashlib.sha256('\x1f'.join(dashboard_unit_key_of(row)).encode('utf-8')).hexdigest()


def schema_of(table):
    return TABLES.get(table) or DASHBOARD_TABLES[table]


# 同一 周 × 国家 × 平台 × SKU × 产业 的候选组键（同组内只能采信 1 条候选；不按具体候选颜色/店铺/版本/采集日期拆分）
CANDIDATE_GROUP_COLS = (
    '周', '国家编码', '平台', '品牌', '型号', '配置1', '配置2', '配置3', '配置4', '配置5', '产业',
)

_SLASH_DATE_RE = re.compile(r'^([0-9]{4})[-/.]([0-9]{1,2})[-/.]([0-9]{1,2})$')


def _norm_key_date(raw):
    s = (raw or '').strip()
    m = _SLASH_DATE_RE.match(s)
    if not m:
        return s
    return f'{int(m.group(1)):04d}-{int(m.group(2)):02d}-{int(m.group(3)):02d}'


def candidate_group_key_of(row):
    """价格主表候选组键（周 × 国家 × 平台 × 品牌 × 型号 × 配置1–5 × 产业）。"""
    return tuple(_effective_slot_val(row, c) for c in CANDIDATE_GROUP_COLS)


def preferred_merged_link(previous, incoming, *, prefer_incoming=False, independent=False):
    """治理合并遇到不同人工地址或不一致的销售状态时拒绝，避免任取一条丢掉另一条。"""
    def state(row):
        return (row.get('销售状态') or '').strip() or LINK_SALES_ACTIVE

    old_manual = (previous.get('链接来源') or '').strip() == LINK_SOURCE_MANUAL
    new_manual = (incoming.get('链接来源') or '').strip() == LINK_SOURCE_MANUAL
    old_url, new_url = ((r.get('链接') or '').strip() for r in (previous, incoming))
    if independent and old_url != new_url:
        raise ValueError(f"链接运营表的 {previous.get('行ID')} 与 {incoming.get('行ID')} 地址不同，请先确定同一配置的唯一网址")
    if state(previous) != state(incoming) or (old_manual and new_manual and old_url and new_url and old_url != new_url):
        raise ValueError(f"链接运营表的 {previous.get('行ID')} 与 {incoming.get('行ID')} 有不同的人工网址或销售状态，请核对后再合并")
    if old_manual != new_manual:
        return incoming if new_manual else previous
    if bool(old_url) != bool(new_url):
        return incoming if new_url else previous
    return incoming if prefer_incoming else previous


def row_key_of(table, row):
    """行键 = 行键列值去首尾空白后的拼接（空 = 空串）。通用规则，对任何表同一口径。
    价格主表的「版本」空值按 '1'、全部表的日期列斜杠/点号写法规范成 YYYY-MM-DD 后再拼键，
    避免 2026/9/1 / 2026.9.1 与 2026-09-01 或留空版本与 '1' 绕过唯一键。
    看板价格表按 12 列唯一业务键（含按产业收敛的次级配置）拼键，保证严格 1 组 1 价。
    校验、落盘、产品树键比较三处都用这一个函数：键列只差首尾空白的两行 = 同一行键（2026-12-04 审计 F-18 / F-23）。"""
    if table == DASHBOARD_PRICE_TABLE:
        return '\x1f'.join(dashboard_unit_key_of(row))
    key_cols = schema_of(table)['key']
    detail = ()
    if table in LINK_DETAIL_TABLES and table != '链接运营表':
        key_cols = key_cols[:-len(LINK_DETAIL_COLS)]
        detail = link_detail_key(row)
    parts = []
    for c in key_cols:
        if table == '价格主表' and c == '版本':
            parts.append((row.get('版本') or row.get('采集批次') or '').strip() or '1')
        elif c in DATE_COLUMNS:
            parts.append(_norm_key_date(row.get(c)))
        else:
            parts.append((row.get(c) or '').strip())
    return '\x1f'.join((*parts, *detail))


# 补采任务的状态取值（通用，不按型号 / 品牌 / 国家分支）
RECRAWL_OPEN = '待补采'
RECRAWL_DONE = '已补录'
RECRAWL_CANCELLED = '已取消'
RECRAWL_STATUS = (RECRAWL_OPEN, RECRAWL_DONE, RECRAWL_CANCELLED)

# 补采任务与价格主表共有的定位列（去掉「版本」后的同一口径）：
# 同一 周 × 产品 × 平台 出现新的价格行 → 对应「待补采」任务自动已补录
RECRAWL_LOCATE_COLS = ('国家编码', '产业', '品牌', '型号', '配置1', '配置2', '配置3', '配置4', '配置5', '平台', '周')


def recrawl_key_of(row):
    """补采任务 / 价格主表行的补采定位键（RECRAWL_LOCATE_COLS 原样拼接元组）。"""
    return tuple(_effective_slot_val(row, c) for c in RECRAWL_LOCATE_COLS) + link_detail_key(row)


# ---------------- 读写 ----------------

def _read_text(path):
    with open(path, 'rb') as f:
        raw = f.read()
    encs = ('utf-16', 'utf-8-sig', 'gb18030') if raw[:2] in (b'\xff\xfe', b'\xfe\xff') else ('utf-8-sig', 'gb18030')
    for enc in encs:
        try:
            return raw.decode(enc)
        except UnicodeDecodeError:
            continue
    return raw.decode('utf-8-sig', errors='replace')


_CSV_FORMULA_PREFIXES = ('=', '+', '-', '@', '\t', '\r')


def csv_text_safe(val):
    """CSV 文本单元格防公式注入：以 = / + / - / @ / \\t / \\r 开头时加前导 '。"""
    s = '' if val is None else str(val)
    return f"'{s}" if s.startswith(_CSV_FORMULA_PREFIXES) else s


class SchemaMismatchError(ValueError):
    """CSV 列数与表头严重错位超过阈值时抛出，明确携带文件名与错位行号。"""

    def __init__(self, message, *, file='', table='', rejected_count=0, total_rows=0, samples=None):
        super().__init__(message)
        self.file = file
        self.table = table
        self.rejected_count = rejected_count
        self.total_rows = total_rows
        self.samples = list(samples or ())


REJECT_CSV_COLUMNS = ['阶段', '文件', '表名', '行号', '行ID', '字段', '原因', '原值', '行预览']


def write_rejects_csv(data_dir, rejects, cap=30):
    """将校验/列数错位拒收明细落盘到 data/rejects/<YYYYMMDD-HHMMSS>.csv（UTF-8 BOM），并保留最近 cap 份。"""
    if not data_dir or not rejects:
        return None, None
    root = os.path.join(data_dir, 'rejects')
    os.makedirs(root, exist_ok=True)
    ts = datetime.now().strftime('%Y%m%d-%H%M%S')
    base = f'{ts}.csv'
    dest = os.path.join(root, base)
    n = 1
    while os.path.exists(dest):
        n += 1
        base = f'{ts}-{n}.csv'
        dest = os.path.join(root, base)
    buf = io.StringIO()
    w = csv.writer(buf, lineterminator='\n')
    w.writerow(REJECT_CSV_COLUMNS)
    for item in rejects:
        w.writerow([
            csv_text_safe(item.get('stage') or ''),
            csv_text_safe(item.get('file') or ''),
            csv_text_safe(item.get('table') or ''),
            '' if item.get('line') in (None, '') else str(item.get('line')),
            csv_text_safe(item.get('rowId') or ''),
            csv_text_safe(item.get('field') or ''),
            csv_text_safe(item.get('reason') or ''),
            csv_text_safe(item.get('value') or ''),
            csv_text_safe(item.get('preview') or ''),
        ])
    tmp = write_tmp(dest, buf.getvalue().encode('utf-8-sig'), fsync=False)
    try:
        replace_file_atomic(tmp, dest)
    except BaseException:
        _unlink_quiet(tmp)
        raise
    try:
        files = sorted(
            [f for f in os.listdir(root) if f.endswith('.csv') and os.path.isfile(os.path.join(root, f))],
            reverse=True,
        )
        for stale in files[cap:]:
            _unlink_quiet(os.path.join(root, stale))
    except OSError:
        pass
    return f'data/rejects/{base}', dest


def read_table(
    path,
    *,
    rejects=None,
    table_name=None,
    line_nos=None,
    abort_ratio=0.001,
    abort_max_rows=10,
    abort_min_rows=None,
    strict_abort=False,
):
    """读 csv → (columns, rows)。rows = list[dict]，全部字符串、空保持空。
    表头出现重复列名时抛 ValueError（2026-12-04 审计 F-04）。
    2026-12-11 / 2026-12-14 错位行治理：不再把多余列静默拼进最后一列——任何字段数 != 表头列数的行均拒收并记录
    精确文件名与 1-based 行号；错位超过阈值（全部错位、绝对行数 > abort_max_rows（默认 10 行）、
    大表（>=1000 行）比例 > abort_ratio（默认 0.1%）、小表 >=5 行且占比 >20%、或 strict_abort=True）时
    抛 SchemaMismatchError 拒绝整次加载。"""
    if abort_min_rows is not None and abort_max_rows == 10:
        abort_max_rows = max(1, int(abort_min_rows) - 1)
    fname = os.path.basename(path)
    tname = table_name or os.path.splitext(fname)[0]
    text = _read_text(path)
    reader = csv.reader(io.StringIO(text))
    try:
        columns = next(reader)
    except StopIteration:
        return [], []
    except csv.Error as e:
        raise SchemaMismatchError(
            f'{fname} 表头 CSV 解析失败（单元格超长或引号未闭合）：{e}',
            file=fname,
            table=tname,
        ) from e
    dup = sorted({c for c in columns if columns.count(c) > 1})
    if dup:
        raise ValueError(f'表头有重复的列名：{"、".join(dup)}（{os.path.basename(path)}）')
    expected = len(columns)
    out = []
    local_rejects = []
    while True:
        start_line = reader.line_num + 1
        try:
            line = next(reader)
        except StopIteration:
            break
        except csv.Error as e:
            raise SchemaMismatchError(
                f'{fname} 第 {start_line} 行附近 CSV 解析失败（单元格超长或引号未闭合）：{e}',
                file=fname,
                table=tname,
            ) from e
        if not any(cell.strip() for cell in line):
            continue
        if len(line) != expected:
            rec = {
                'stage': 'csv_read',
                'file': fname,
                'table': tname,
                'line': start_line,
                'rowId': (line[0].strip() if line else ''),
                'field': '<列数错位>',
                'reason': f'字段数与表头不一致（表头 {expected} 列，本行 {len(line)} 列）',
                'value': f'{len(line)} 列',
                'preview': ','.join(line[:6])[:160],
            }
            local_rejects.append(rec)
            if rejects is not None:
                rejects.append(rec)
            continue
        row = {col: line[i] for i, col in enumerate(columns)}
        out.append(row)
        if line_nos is not None:
            line_nos.append(start_line)
    total_non_empty = len(out) + len(local_rejects)
    if local_rejects:
        ratio = len(local_rejects) / max(1, total_non_empty)
        too_many = (
            strict_abort
            or (total_non_empty > 0 and len(local_rejects) == total_non_empty)
            or (abort_max_rows is not None and len(local_rejects) > abort_max_rows)
            or (total_non_empty >= 1000 and ratio > abort_ratio)
            or (len(local_rejects) >= 5 and ratio > 0.20)
        )
        if too_many:
            sample_locs = '、'.join(f'第 {r["line"]} 行' for r in local_rejects[:5])
            raise SchemaMismatchError(
                f'{fname} 存在 {len(local_rejects)}/{total_non_empty} 行字段数与表头({expected}列)不一致（占比 {ratio * 100:.2f}%），拒绝整次加载。示例位置：{sample_locs}',
                file=fname,
                table=tname,
                rejected_count=len(local_rejects),
                total_rows=total_non_empty,
                samples=local_rejects[:10],
            )
    return columns, out


def serialize_table(columns, rows):
    """rows → csv 文本（utf-8-sig 写盘由 write_table 负责）。空字符串保持空。"""
    buf = io.StringIO()
    writer = csv.writer(buf, lineterminator='\n')
    writer.writerow(columns)
    if '产品名称' in columns and '传播名' in columns:
        rows = name_product_rows(list(rows))
    use_legacy_fallback = ('配置2' in columns or '配置3' in columns) and ('网络制式' not in columns and '材质' not in columns)
    for row in rows:
        if use_legacy_fallback and ('网络制式' in row or '材质' in row or '次要配置·网络制式' in row or '次要配置·材质' in row):
            writer.writerow([
                (_effective_slot_val(row, c) if c in ('配置2', '配置3') else row.get(c, ''))
                for c in columns
            ])
        else:
            writer.writerow([row.get(c, '') for c in columns])
    return buf.getvalue()


def _unlink_quiet(path):
    try:
        os.unlink(path)
    except OSError:
        pass


def write_tmp(path, data, fsync=True):
    """原子写的第一步：数据写进同目录的 tmp 文件并落盘（flush + 可选 fsync），返回 tmp 路径；失败时清掉 tmp 再抛。
    多表写入先各自写 tmp、全部成功后再依次 os.replace（见 store.Store._commit）。"""
    fd, tmp = tempfile.mkstemp(dir=os.path.dirname(path), suffix='.tmp')
    try:
        with os.fdopen(fd, 'wb') as f:
            f.write(data)
            f.flush()
            if fsync:
                os.fsync(f.fileno())  # 掉电 / 强杀时 tmp 里已经是完整内容，不会换上去半个文件
        # mkstemp 建出来的文件是 0600；表文件按常规 0644 落盘，换一个系统用户启动服务器也读得了
        os.chmod(tmp, 0o644)
    except BaseException:
        _unlink_quiet(tmp)
        raise
    return tmp


def replace_file_atomic(tmp, dst, retries=8, base_delay=0.025):
    """跨平台原子文件替换：Windows NTFS 下遇到杀软/并发读短暂占用（WinError 5 / 32）时带退避重试。"""
    last_err = None
    for attempt in range(max(1, int(retries))):
        try:
            os.replace(tmp, dst)
            return
        except PermissionError as e:
            last_err = e
            if os.name != 'nt' or attempt + 1 >= retries:
                raise
            time.sleep(base_delay * (1.6 ** attempt))
        except OSError as e:
            last_err = e
            winerr = getattr(e, 'winerror', None)
            if os.name != 'nt' or winerr not in (5, 32) or attempt + 1 >= retries:
                raise
            time.sleep(base_delay * (1.6 ** attempt))
    if last_err is not None:
        raise last_err


def write_table(path, columns, rows):
    """原子写：tmp + rename。utf-8-sig。"""
    tmp = write_tmp(path, serialize_table(columns, rows).encode('utf-8-sig'))
    try:
        replace_file_atomic(tmp, path)
    except BaseException:
        _unlink_quiet(tmp)
        raise


def roundtrip_lossless(path):
    """校验：读出写回字节级一致。"""
    with open(path, 'rb') as f:
        before = f.read()
    columns, rows = read_table(path)
    text = serialize_table(columns, rows)
    return before == text.encode('utf-8-sig')


# ---------------- 行ID ----------------

ROW_ID_RE = re.compile(r'^([A-Z])([0-9]{7,12})$')


def next_row_id(table, rows):
    """该表现有最大号 +1，不复用。rows 里没有合法行ID 时从 1 起。"""
    prefix = ALL_STORE_TABLES[table]['prefix']
    max_n = 0
    for row in rows:
        m = ROW_ID_RE.match(row.get('行ID') or '')
        if m and m.group(1) == prefix:
            max_n = max(max_n, int(m.group(2)))
    return f'{prefix}{max_n + 1:07d}'


def alloc_row_ids(table, rows, count):
    """连续分配 count 个行ID（不与现有冲突）。"""
    prefix = ALL_STORE_TABLES[table]['prefix']
    max_n = 0
    for row in rows:
        m = ROW_ID_RE.match(row.get('行ID') or '')
        if m and m.group(1) == prefix:
            max_n = max(max_n, int(m.group(2)))
    return [f'{prefix}{max_n + i + 1:07d}' for i in range(count)]


def valid_row_id(table, row_id):
    m = ROW_ID_RE.match(row_id or '')
    return bool(m and m.group(1) == ALL_STORE_TABLES[table]['prefix'])


# ---------------- 备份 ----------------

def backup_tables(data_dir, table_names, reason, operator='system', row_counts=None, current_tables=None):
    """把指定表复制进 data/backups/<时间戳>-<原因>/，写 manifest.json。返回 backupId（目录名）。"""
    ts = datetime.now().strftime('%Y%m%d-%H%M%S')
    safe_reason = re.sub(r'[\\/:*?"<>|\s]+', '-', reason)[:40] or 'backup'
    base = f'{ts}-{safe_reason}'
    root = os.path.join(data_dir, 'backups')
    dest = os.path.join(root, base)
    # 目录名是秒级时间戳：同一秒、同一原因再来一次时追加序号，两次备份各占一个目录
    # （此前 exist_ok=True 会落进同一个目录，后一份把前一份盖掉，第一次写入前的状态找不回来）
    n = 1
    while True:
        try:
            os.makedirs(dest, exist_ok=False)
            break
        except FileExistsError:
            n += 1
            dest = os.path.join(root, f'{base}-{n}')
    backup_id = os.path.basename(dest)
    tables_dir = os.path.join(data_dir, 'tables')
    manifest = {'reason': reason, 'operator': operator, 'time': datetime.now().isoformat(timespec='seconds'),
                'tables': {}}
    for name in table_names:
        if name not in ALL_STORE_TABLES:
            continue
        src = os.path.join(tables_dir, f'{name}.csv')
        dst = os.path.join(dest, f'{name}.csv')
        if not os.path.exists(src):
            mem_rows = list((current_tables or {}).get(name) or [])
            write_table(dst, list(schema_of(name)['columns']), mem_rows)
            manifest['tables'][name] = int(row_counts[name]) if (row_counts is not None and name in row_counts) else len(mem_rows)
            continue
        # 同盘零拷贝硬链接备份：后续写入走 mkstemp + os.replace 替换目录项，绝不改写原 inode，
        # 45MB 价格主表备份从数秒降至 <1ms（跨盘/文件系统不支持时自动退回 copy2）。
        try:
            os.link(src, dst)
        except OSError:
            shutil.copy2(src, dst)
        if row_counts is not None and name in row_counts:
            manifest['tables'][name] = int(row_counts[name])
        else:
            _, rows = read_table(src)
            manifest['tables'][name] = len(rows)
    manifest_path = os.path.join(dest, 'manifest.json')
    data = json.dumps(manifest, ensure_ascii=False, indent=1).encode('utf-8')
    fd, tmp = tempfile.mkstemp(dir=dest, suffix='.tmp')
    try:
        with os.fdopen(fd, 'wb') as f:
            f.write(data)
            f.flush()
        os.chmod(tmp, 0o644)
        replace_file_atomic(tmp, manifest_path)
    except BaseException:
        _unlink_quiet(tmp)
        raise
    _prune_csv_backups(root)
    return backup_id


def _prune_csv_backups(root):
    """按保留上限自动清理最老的 CSV 备份目录（默认保留最近 40 份，防长期单行编辑撑满磁盘）。"""
    try:
        cap = max(5, int((os.environ.get('PRICLENS_MAX_BACKUPS') or os.environ.get('PRICELENS_MAX_BACKUPS') or '40').strip()))
    except ValueError:
        cap = 40
    if not os.path.isdir(root):
        return
    try:
        dirs = [
            name for name in sorted(os.listdir(root), reverse=True)
            if os.path.isfile(os.path.join(root, name, 'manifest.json'))
        ]
        for stale in dirs[cap:]:
            shutil.rmtree(os.path.join(root, stale), ignore_errors=True)
    except OSError:
        pass


def list_backups(data_dir):
    root = os.path.join(data_dir, 'backups')
    if not os.path.isdir(root):
        return []
    out = []
    for name in sorted(os.listdir(root), reverse=True):
        manifest_path = os.path.join(root, name, 'manifest.json')
        if not os.path.isfile(manifest_path):
            continue
        try:
            with open(manifest_path, encoding='utf-8') as f:
                manifest = json.load(f)
        except (OSError, json.JSONDecodeError):
            continue
        out.append({'id': name, **manifest})
    return out


def table_path(data_dir, table):
    return os.path.join(data_dir, 'tables', f'{table}.csv')


def load_table(data_dir, table, *, rejects=None, line_nos=None, strict_abort=False, tables_dir=None):
    """读系统表 → (schema 列, rows)：表头别名改成现名、缺的 schema 列补空（旧格式文件 / 旧备份照常读，
    下一次 save_table 写成新表头）。支持传入 rejects / line_nos 收集列数错位与原始行号。"""
    path = os.path.join(tables_dir, f'{table}.csv') if tables_dir else table_path(data_dir, table)
    if not os.path.exists(path):
        return [], []
    raw_line_nos = [] if line_nos is not None else None
    columns, rows = read_table(
        path,
        rejects=rejects,
        table_name=table,
        line_nos=raw_line_nos,
        strict_abort=strict_abort,
    )
    schema = list(schema_of(table)['columns'])
    if table == '对比品牌配置' and '品牌顺序' in columns and '品牌' not in columns:
        rows = expand_legacy_brand_order_rows(rows)
        raw_line_nos = None
    columns, rows = migrate_v1_columns_and_rows(table, columns, rows, existing=True)
    rename = column_renames(table)
    fixed = []
    for idx_r, row in enumerate(rows):
        r = {c: '' for c in schema}
        for k, v in row.items():
            mapped = rename.get(k, k)
            if mapped in r:
                r[mapped] = v
        if table == '链接运营表':
            url = (r.get('链接') or '').strip()
            if url and not url.lower().startswith(('http://', 'https://')):
                # 旧格式兜底：若链接1 是「打开链接」占位文本，从链接2..12 中找首个有效 URL
                picked = ''
                for i in range(2, 13):
                    cand = (row.get(f'链接{i}') or '').strip()
                    if cand.lower().startswith(('http://', 'https://')):
                        picked = cand
                        break
                r['链接'] = picked
            if r.get('链接') and not (r.get('链接来源') or '').strip():
                r['链接来源'] = LINK_SOURCE_MANUAL
        fixed.append(r)
        if line_nos is not None:
            line_nos.append(raw_line_nos[idx_r] if raw_line_nos is not None and idx_r < len(raw_line_nos) else idx_r + 2)
    return schema, name_product_rows(fixed) if table == '产品树' else fixed


def save_table(data_dir, table, columns, rows):
    write_table(table_path(data_dir, table), columns, rows)
