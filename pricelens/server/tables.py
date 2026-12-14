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

# ---------------- schema ----------------

# 行键列（唯一约束）：行内这些列合起来构成行键
# 行ID 前缀：P 价格主表 / S 销量 / B 对标 / H 大促 / G 档位 / W 时间 / T 产品树 / L 链接运营 / C 国家默认平台 / V 国家产业默认呈现 / D 对标品牌配置 / R 补采任务

# 列的旧名别名（读盘 / 导入时自动改成现名）：价格主表「采集批次」2026-12-01 深夜改名「版本」
# （Eason 59：不再引入店铺，一周下面可以有几个版本——同一天内的补采、或来自不同店铺，说明写进「版本说明」）。
# 旧格式的表文件 / 备份 / 同事手里的旧模板照常能读；下一次写盘自动换成新表头。
COLUMN_ALIASES = {'版本': ('采集批次',)}

TABLE_COLUMN_ALIASES = {
    '链接运营表': {
        '网络制式': ('次要配置·网络制式',),
        '材质': ('次要配置·材质',),
        '链接': ('链接1',),
    },
}

DEFAULT_OWN_BRAND = 'HUAWEI'
REGION_CHOICES = ('中国区', '中东非', '拉美', '欧洲', '亚太', '欧亚')
LINK_SOURCE_AUTO = '自动'
LINK_SOURCE_MANUAL = '人工'
LINK_SOURCES = (LINK_SOURCE_AUTO, LINK_SOURCE_MANUAL)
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


def normalize_header(columns, table=None):
    """表头别名 → 现名（保持列序；旧名出现、现名缺席时改名）。"""
    rename = {old: new for new, olds in COLUMN_ALIASES.items() for old in olds}
    if table and table in TABLE_COLUMN_ALIASES:
        for new, olds in TABLE_COLUMN_ALIASES[table].items():
            for old in olds:
                rename[old] = new
    return [rename.get(c, c) for c in columns]

CONFIG_COLS = ['配置1', '配置2', '配置3', '配置4']
MINOR_COLS = ['网络制式', '材质']
MINOR_COLS_BY_INDUSTRY = {
    '穿戴': ('网络制式', '材质'),
    '平板': ('网络制式',),
}


def effective_minor_of(row):
    """按产业收敛次级配置（穿戴：网络制式 + 材质；平板：仅网络制式；其余产业无次级配置）。"""
    ind = (row.get('产业') or '').strip()
    net = (row.get('网络制式') or '').strip()
    mat = (row.get('材质') or '').strip()
    if ind == '穿戴':
        return (net, mat)
    if ind == '平板':
        return (net, '')
    return ('', '')

# 日期列（全部表）：写入口径统一规范化成 YYYY-MM-DD（文件导入与行内编辑同一条路，见 store.Store._merge_rows）
DATE_COLUMNS = ('采集日期', '开始', '结束', '起始日(周一)', '结束日(周日)')

# 链接列：值应当是 http(s) URL（入库校验与 xlsx 超链接读取共用这一份；「截图」列是文件名，不在此列）
LINK_COLUMNS = {
    '价格主表': ['链接'],
    '看板价格表': ['链接'],
    '链接运营表': ['链接'],
}
URL_VALIDATED_TABLES = ('价格主表', '看板价格表', '链接运营表')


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
        # 一周内多版本来源（数据加工/采信口径）：主要由「颜色 / 店铺 / 采集日期」区分同组多版本观测，
        # 「版本」仅作同天同店铺同颜色下的兜底序号（正整数，缺省 1），「版本说明」为可选自由文本；
        # 「采信」=「是」表示该候选被人工采信——同组（周×国家×平台×型号×配置×网络制式×材质）里有采信行时，
        # 看板取价只在采信行里取最低；同组由服务端强制最多一行采信。
        # 发布到洁净看板表（看板价格表 / pl_dashboard_price）时自动去掉 版本/版本说明/采信/颜色/店铺，仅保留采集日期与最终生效价格。
        'columns': ['行ID', '周', '版本', '版本说明', '采信', '采集日期', '国家编码', '国家名', '区域', '币种', '汇率(本币/美元)',
                    '产业', '品牌', '型号', '配置1', '配置2', '配置3', '配置4', '网络制式', '材质', '颜色',
                    '平台', '店铺', '平台成交价', '平台划线价', '折扣率', '平台成交价(美元)', '平台划线价(美元)',
                    '是否套装', '分期', '促销权益', '链接', '截图'],
        'required': ['周', '采集日期', '国家编码', '产业', '品牌', '型号', '平台', '平台成交价', '币种', '汇率(本币/美元)'],
        'key': ['周', '版本', '采集日期', '国家编码', '产业', '平台', '店铺', '品牌', '型号', '配置1', '配置2', '配置3', '配置4',
                '网络制式', '材质', '颜色'],
    },
    '销量表': {
        'prefix': 'S',
        'columns': ['行ID', '周', '国家', '产业', '品牌', '型号', '配置1', '配置2', '配置3', '配置4', '销量', '来源'],
        'required': ['周', '国家', '产业', '品牌', '型号', '销量'],
        'key': ['周', '国家', '产业', '品牌', '型号', '配置1', '配置2', '配置3', '配置4'],
    },
    '对标表': {
        'prefix': 'B',
        'columns': ['行ID', '国家', '主品牌', '主型号', '主配置1', '主配置2', '主配置3', '主配置4', '对标次序',
                    '竞品品牌', '竞品型号', '竞品配置1', '竞品配置2', '竞品配置3', '竞品配置4'],
        'required': ['主品牌', '主型号', '对标次序', '竞品品牌', '竞品型号'],
        'key': ['国家', '主品牌', '主型号', '主配置1', '主配置2', '主配置3', '主配置4',
                '竞品品牌', '竞品型号', '竞品配置1', '竞品配置2', '竞品配置3', '竞品配置4'],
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
        # 传播名（Eason 2026-12-02）：型号级、可选——修正脱离品牌看不懂的型号名（如「17」→「Xiaomi 17」）；
        # 只影响全站显示（小药丸 / 悬停卡 / 选品器 / 明细表），不进行键、不参与匹配；
        # 2026-12-07：价格行数 / 是否我司 / 在采国家 不再落表，由后端打包与前端实时加工。
        'columns': ['行ID', '产业', '品牌', '型号', '系列', '传播名', '配置1', '配置2', '配置3', '配置4', '上一代产品'],
        'required': ['产业', '品牌', '型号'],
        'key': ['产业', '品牌', '型号', '配置1', '配置2', '配置3', '配置4'],
    },
    '链接运营表': {
        'prefix': 'L',
        # 2026-12-07：每个监控单元（国家 × 产业 × 平台 × 产品配置 × 网络制式 × 材质）仅保留最新时点 1 条有效链接；
        # 链接来源 = 自动（跟随价格主表最新优胜候选） / 人工（手改或新品预填，不被自动同步覆盖）。
        'columns': ['行ID', '国家', '产业', '平台', '品牌', '型号', '配置1', '配置2', '配置3', '配置4',
                    '网络制式', '材质', '链接', '链接来源', '备注'],
        'required': ['国家', '平台', '品牌', '型号'],
        'key': ['国家', '平台', '品牌', '型号', '配置1', '配置2', '配置3', '配置4', '网络制式', '材质'],
    },
    '国家默认平台': {
        'prefix': 'C',
        # 2026-12-07：国家默认平台仅保留国家识别与默认平台；区域与币种随价格主表沉淀并动态汇总。
        'columns': ['行ID', '国家编码', '国家名', '默认平台'],
        'required': ['国家编码'],
        'key': ['国家编码'],
    },
    # 国家产业默认呈现（2026-12-07）：国家编码可留空（表示该产业跨国默认呈现）；竞品由前端按对比品牌配置自动带出。
    '国家产业默认呈现': {
        'prefix': 'V',
        'columns': ['行ID', '国家编码', '产业', '组序', '主品牌', '主型号',
                    '主配置1', '主配置2', '主配置3', '主配置4', '备注'],
        'required': ['产业', '组序', '主品牌', '主型号'],
        'key': ['国家编码', '产业', '主品牌', '主型号', '主配置1', '主配置2', '主配置3', '主配置4'],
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
        'columns': ['行ID', '创建时间', '国家编码', '国家名', '产业', '品牌', '型号', '配置1', '配置2', '配置3', '配置4',
                    '网络制式', '材质', '平台', '周', '原因', '状态', '关联行ID', '备注'],
        'required': ['创建时间', '国家编码', '产业', '品牌', '型号', '平台', '周', '原因', '状态'],
        'key': ['国家编码', '产业', '品牌', '型号', '配置1', '配置2', '配置3', '配置4', '网络制式', '材质', '平台', '周'],
    },
}

INDUSTRIES = ['手机', '平板', '穿戴', '音频', 'IoT', 'PC']

DASHBOARD_PRICE_TABLE = '看板价格表'
DASHBOARD_EXCLUDED_PRICE_COLS = ('版本', '版本说明', '采信', '颜色', '店铺')
DASHBOARD_PRICE_COLUMNS = [
    c for c in TABLES['价格主表']['columns'] if c not in DASHBOARD_EXCLUDED_PRICE_COLS
]
DASHBOARD_PRICE_KEY = (
    '周', '国家编码', '产业', '平台', '品牌', '型号',
    '配置1', '配置2', '配置3', '配置4', '网络制式', '材质',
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

# 服务端全量可管理表集合：12 张工作表 + 28 列前端展示明细表（看板价格表）
ALL_STORE_TABLES = {
    **TABLES,
    DASHBOARD_PRICE_TABLE: DASHBOARD_TABLES[DASHBOARD_PRICE_TABLE],
}


def dashboard_unit_key_of(row):
    """洁净看板价格表的自然唯一键（周 × 国 × 产业 × 平台 × 型号 × 配置1-4 × 有效次级配置）。"""
    net, mat = effective_minor_of(row)
    parts = []
    for c in DASHBOARD_PRICE_KEY:
        if c == '网络制式':
            parts.append(net)
        elif c == '材质':
            parts.append(mat)
        else:
            parts.append((row.get(c) or '').strip())
    return tuple(parts)


def dashboard_unit_hash(row):
    """洁净看板价格表 64 位 SHA-256 业务主键哈希。"""
    return hashlib.sha256('\x1f'.join(dashboard_unit_key_of(row)).encode('utf-8')).hexdigest()


def schema_of(table):
    return TABLES.get(table) or DASHBOARD_TABLES[table]


# 同一 周 × 国家 × 平台 × SKU × 产业 的候选组键（同组内只能采信 1 条候选；不按具体颜色/店铺/版本/采集日期拆分）
CANDIDATE_GROUP_COLS = (
    '周', '国家编码', '平台', '品牌', '型号', '配置1', '配置2', '配置3', '配置4', '网络制式', '材质', '产业',
)

_SLASH_DATE_RE = re.compile(r'^([0-9]{4})[-/.]([0-9]{1,2})[-/.]([0-9]{1,2})$')


def _norm_key_date(raw):
    s = (raw or '').strip()
    m = _SLASH_DATE_RE.match(s)
    if not m:
        return s
    return f'{int(m.group(1)):04d}-{int(m.group(2)):02d}-{int(m.group(3)):02d}'


def candidate_group_key_of(row):
    """价格主表候选组键（周 × 国家 × 平台 × 型号 × 配置1–4 × 有效次级配置 × 产业）。"""
    net, mat = effective_minor_of(row)
    parts = []
    for c in CANDIDATE_GROUP_COLS:
        if c == '网络制式':
            parts.append(net)
        elif c == '材质':
            parts.append(mat)
        else:
            parts.append((row.get(c) or '').strip())
    return tuple(parts)


def row_key_of(table, row):
    """行键 = 行键列值去首尾空白后的拼接（空 = 空串）。通用规则，对任何表同一口径。
    价格主表的「版本」空值按 '1'、全部表的日期列斜杠/点号写法规范成 YYYY-MM-DD 后再拼键，
    避免 2026/9/1 / 2026.9.1 与 2026-09-01 或留空版本与 '1' 绕过唯一键。
    看板价格表按 12 列唯一业务键（含按产业收敛的次级配置）拼键，保证严格 1 组 1 价。
    校验、落盘、产品树键比较三处都用这一个函数：键列只差首尾空白的两行 = 同一行键（2026-12-04 审计 F-18 / F-23）。"""
    if table == DASHBOARD_PRICE_TABLE:
        return '\x1f'.join(dashboard_unit_key_of(row))
    key_cols = schema_of(table)['key']
    parts = []
    for c in key_cols:
        if table == '价格主表' and c == '版本':
            parts.append((row.get('版本') or row.get('采集批次') or '').strip() or '1')
        elif c in DATE_COLUMNS:
            parts.append(_norm_key_date(row.get(c)))
        else:
            parts.append((row.get(c) or '').strip())
    return '\x1f'.join(parts)


# 补采任务的状态取值（通用，不按型号 / 品牌 / 国家分支）
RECRAWL_OPEN = '待补采'
RECRAWL_DONE = '已补录'
RECRAWL_CANCELLED = '已取消'
RECRAWL_STATUS = (RECRAWL_OPEN, RECRAWL_DONE, RECRAWL_CANCELLED)

# 补采任务与价格主表共有的定位列（去掉「版本」后的同一口径）：
# 同一 周 × 产品 × 平台 出现新的价格行 → 对应「待补采」任务自动已补录
RECRAWL_LOCATE_COLS = ('国家编码', '产业', '品牌', '型号', '配置1', '配置2', '配置3', '配置4',
                       '网络制式', '材质', '平台', '周')


def recrawl_key_of(row):
    """补采任务 / 价格主表行的补采定位键（RECRAWL_LOCATE_COLS 原样拼接元组）。"""
    return tuple((row.get(c) or '').strip() for c in RECRAWL_LOCATE_COLS)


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
    for row in rows:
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
    rename = {old: new for new, olds in COLUMN_ALIASES.items() for old in olds}
    for new, olds in TABLE_COLUMN_ALIASES.get(table, {}).items():
        for old in olds:
            rename[old] = new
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
    return schema, fixed


def save_table(data_dir, table, columns, rows):
    write_table(table_path(data_dir, table), columns, rows)
