# ============================================================
# 存储抽象层（2026-12-09 方案 A）：支持 CSV/JSON 默认模式与 MySQL 8.0+ / 5.7+ 模式。
# - 默认 CSV 模式保持纯 Python 标准库零第三方依赖：绝不在顶层 import pymysql。
# - MySQL 模式通过 --db-url / --env-file 或 PRICLENS_DB_URL / PRICELENS_STORAGE=mysql 启用，
#   并将 12 张业务表拆为物理建表的 12 张表 + 6 张系统治理表；Store / Auth / Analytics 语义与内存镜像不变。
# ============================================================
import csv
import gzip
import io
import json
import os
import re
import sys
import threading
from datetime import datetime
from urllib.parse import parse_qs, unquote, urlparse

import tables as T

HERE = os.path.dirname(os.path.abspath(__file__))

SCHEMA_VERSION = '2'


def _ensure_local_libs():
    libs_dir = os.path.join(HERE, 'libs')
    if os.path.isdir(libs_dir) and libs_dir not in sys.path:
        # Windows 优先加载包内预置 win_amd64 libs/；POSIX 追加至队尾避免 Windows 扩展遮蔽本机原生 cryptography
        if os.name == 'nt':
            sys.path.insert(0, libs_dir)
        else:
            sys.path.append(libs_dir)


def _import_pymysql():
    _ensure_local_libs()
    try:
        import pymysql  # type: ignore
        return pymysql
    except ImportError as e:
        raise RuntimeError(
            '当前为 MySQL 模式，但未检测到 PyMySQL 驱动。请运行 pip install PyMySQL，或执行包内「安装MySQL离线依赖.bat」'
        ) from e


def _wrap_mysql_error(err):
    msg = str(err or '')
    low = msg.lower()
    if 'cryptography' in low or 'caching_sha2_password' in low or 'sha256_password' in low:
        return RuntimeError(
            'MySQL 账号使用 caching_sha2_password / sha256_password 认证，需要安装 cryptography 包'
            '（请运行 pip install cryptography 或「安装MySQL离线依赖.bat」），或在 MySQL 中启用 SSL / 改用 mysql_native_password'
        )
    return err


def load_env_file(path, override=False):
    """读取 KEY=VALUE 配置文件（跳过空行与 # 注释行，支持单双引号包裹以保留密码里的特殊字符；兼容 UTF-8 / GB18030）。"""
    if not path or not os.path.isfile(path):
        raise FileNotFoundError(f'找不到环境配置文件：{path}')
    with open(path, 'rb') as f:
        raw_bytes = f.read()
    text = None
    for enc in ('utf-8-sig', 'gb18030'):
        try:
            text = raw_bytes.decode(enc)
            break
        except UnicodeDecodeError:
            continue
    if text is None:
        text = raw_bytes.decode('utf-8-sig', errors='replace')
    lines = text.splitlines()
    loaded = {}
    for raw_line in lines:
        line = raw_line.strip()
        if not line or line.startswith('#'):
            continue
        if line.startswith('export '):
            line = line[7:].strip()
        if '=' not in line:
            continue
        key, val = line.split('=', 1)
        key = key.strip()
        val = val.strip()
        if not key:
            continue
        if len(val) >= 2 and ((val[0] == '"' and val[-1] == '"') or (val[0] == "'" and val[-1] == "'")):
            val = val[1:-1]
        else:
            val = re.sub(r'\s+#.*$', '', val).strip()
        loaded[key] = val
        if override or not os.environ.get(key):
            os.environ[key] = val
    return loaded


def _first_env(env, *names):
    for name in names:
        val = env.get(name)
        if val is not None and str(val).strip() != '':
            return str(val).strip()
    return ''


def _parse_bool(raw):
    return str(raw or '').strip().lower() in ('1', 'true', 'yes', 'on', 'required')


def _safe_ident(ident, label='identifier'):
    s = str(ident or '').strip()
    if not s or not re.fullmatch(r'[A-Za-z0-9_$-]{1,64}', s):
        raise ValueError(f'MySQL {label} 包含不支持的字符：{s!r}')
    return f'`{s}`'


def parse_db_url(db_url):
    """解析 mysql://user:pass@host:port/database?charset=utf8mb4&ssl=1&unix_socket=... 连接串。"""
    raw = str(db_url or '').strip()
    if not raw:
        return None
    parts = urlparse(raw)
    scheme = (parts.scheme or '').lower()
    if scheme not in ('mysql', 'mysql+pymysql'):
        raise ValueError(f'不支持的数据库协议：{scheme or "空"}（仅支持 mysql:// 或 mysql+pymysql://）')
    qs = {k: v[-1] for k, v in parse_qs(parts.query).items()}
    host = unquote(parts.hostname or '127.0.0.1')
    try:
        port = int(parts.port or 3306)
    except ValueError as e:
        raise ValueError('MySQL 连接串端口号格式无效（若密码含 # / @ / : 等特殊字符，请做 URL 编码或改用 mysql-config.env）') from e
    user = unquote(parts.username) if parts.username is not None else 'root'
    password = unquote(parts.password) if parts.password is not None else ''
    database = unquote((parts.path or '').lstrip('/'))
    if not database:
        raise ValueError('MySQL 连接串必须指定数据库名，例如 mysql://user:pass@127.0.0.1:3306/pricelens')
    _safe_ident(database, '数据库名')
    return {
        'host': host,
        'port': port,
        'user': user,
        'password': password,
        'database': database,
        'charset': (qs.get('charset') or 'utf8mb4').strip() or 'utf8mb4',
        'ssl': _parse_bool(qs.get('ssl')),
        'unix_socket': (qs.get('unix_socket') or '').strip() or None,
    }


def resolve_mysql_config(db_url=None, env=None):
    """解析是否启用 MySQL 模式。返回配置 dict 或 None（默认 CSV 模式）。"""
    env = os.environ if env is None else env
    raw_url = str(db_url or '').strip() or _first_env(env, 'PRICLENS_DB_URL', 'PRICELENS_DB_URL')
    if raw_url:
        return parse_db_url(raw_url)
    mode = _first_env(env, 'PRICLENS_STORAGE', 'PRICELENS_STORAGE').lower()
    if mode not in ('mysql', 'mysql+pymysql'):
        return None
    host = _first_env(env, 'PRICLENS_MYSQL_HOST', 'PRICELENS_MYSQL_HOST') or '127.0.0.1'
    port_raw = _first_env(env, 'PRICLENS_MYSQL_PORT', 'PRICELENS_MYSQL_PORT') or '3306'
    try:
        port = int(port_raw)
    except ValueError as e:
        raise ValueError(f'MySQL 端口环境变量无效：{port_raw}') from e
    user = _first_env(env, 'PRICLENS_MYSQL_USER', 'PRICELENS_MYSQL_USER') or 'root'
    password = env.get('PRICLENS_MYSQL_PASSWORD')
    if password is None:
        password = env.get('PRICELENS_MYSQL_PASSWORD')
    password = '' if password is None else str(password)
    database = _first_env(env, 'PRICLENS_MYSQL_DATABASE', 'PRICELENS_MYSQL_DATABASE') or 'pricelens'
    _safe_ident(database, '数据库名')
    charset = _first_env(env, 'PRICLENS_MYSQL_CHARSET', 'PRICELENS_MYSQL_CHARSET') or 'utf8mb4'
    ssl = _parse_bool(_first_env(env, 'PRICLENS_MYSQL_SSL', 'PRICELENS_MYSQL_SSL'))
    unix_socket = _first_env(env, 'PRICLENS_MYSQL_SOCKET', 'PRICELENS_MYSQL_SOCKET') or None
    return {
        'host': host,
        'port': port,
        'user': user,
        'password': password,
        'database': database,
        'charset': charset,
        'ssl': ssl,
        'unix_socket': unix_socket,
    }


def mask_db_url(cfg):
    """带脱敏口令的展示串（仅可用于终端日志）。"""
    user = cfg.get('user') or 'root'
    auth_part = f'{user}:***@' if cfg.get('password') else f'{user}@'
    if cfg.get('unix_socket'):
        return f"mysql://{auth_part}{cfg.get('host', 'localhost')}:{cfg.get('port', 3306)}/{cfg['database']}?unix_socket={cfg['unix_socket']}"
    return f"mysql://{auth_part}{cfg.get('host', '127.0.0.1')}:{cfg.get('port', 3306)}/{cfg['database']}"


def public_target(cfg):
    """不含用户名密码的展示地址（可用于 /api/server-info）。"""
    return f"mysql://{cfg.get('host', '127.0.0.1')}:{cfg.get('port', 3306)}/{cfg['database']}"


# ---------------- 12 张业务表 MySQL 物理映射 ----------------
# 约定：
# - VARCHAR(64) NOT NULL DEFAULT ''：编码 / 日期 / 周号 / 标记 / 数值串
# - VARCHAR(191) NOT NULL DEFAULT ''：品牌 / 型号 / 配置 / 国家名 / 平台 / 店铺（兼容 InnoDB 3072B 索引上限）
# - TEXT：长文本（版本说明 / 分期 / 促销权益 / 链接 / 截图 / 备注 / 关联平台 / 原因 / 档位 / 分界点），不带 DEFAULT 子句兼容 MySQL 5.7/8.0+
MYSQL_TABLE_MAP = {
    '价格主表': {
        'table': 'pl_price_main',
        'columns': [
            ('行ID', 'row_id', 'VARCHAR(32)'),
            ('周', 'week_code', 'VARCHAR(64)'),
            ('版本', 'version_no', 'VARCHAR(64)'),
            ('版本说明', 'version_note', 'TEXT'),
            ('采信', 'trusted_flag', 'VARCHAR(64)'),
            ('采集日期', 'crawl_date', 'VARCHAR(64)'),
            ('国家编码', 'country_code', 'VARCHAR(64)'),
            ('国家名', 'country_name', 'VARCHAR(191)'),
            ('区域', 'region', 'VARCHAR(64)'),
            ('币种', 'currency', 'VARCHAR(64)'),
            ('汇率(本币/美元)', 'fx_rate', 'VARCHAR(64)'),
            ('产业', 'industry', 'VARCHAR(64)'),
            ('品牌', 'brand', 'VARCHAR(191)'),
            ('型号', 'model', 'VARCHAR(191)'),
            ('系列', 'series', 'VARCHAR(191)'),
            ('配置1', 'config_1', 'VARCHAR(191)'),
            ('配置2', 'config_2', 'VARCHAR(191)'),
            ('配置3', 'config_3', 'VARCHAR(191)'),
            ('配置4', 'config_4', 'VARCHAR(191)'),
            ('配置5', 'config_5', 'VARCHAR(191)'),
            ('颜色', 'color', 'VARCHAR(512)'),
            ('SKU', 'sku_code', 'VARCHAR(191)'),
            ('平台', 'platform', 'VARCHAR(191)'),
            ('店铺', 'shop', 'VARCHAR(512)'),
            ('平台成交价', 'deal_price', 'VARCHAR(64)'),
            ('平台划线价', 'rrp_price', 'VARCHAR(64)'),
            ('折扣率', 'discount_rate', 'VARCHAR(64)'),
            ('平台成交价(美元)', 'deal_price_usd', 'VARCHAR(64)'),
            ('平台划线价(美元)', 'rrp_price_usd', 'VARCHAR(64)'),
            ('是否套装', 'is_bundle', 'VARCHAR(64)'),
            ('分期', 'installment_text', 'TEXT'),
            ('促销权益', 'promo_benefit', 'TEXT'),
            ('链接', 'url', 'TEXT'),
            ('截图', 'screenshot', 'TEXT'),
        ],
        'indexes': [
            'KEY idx_row_order (row_order)',
            'KEY idx_week_cc (week_code, country_code)',
            'KEY idx_sku (industry, brand(64), model(64))',
        ],
    },
    '销量表': {
        'table': 'pl_sales',
        'columns': [
            ('行ID', 'row_id', 'VARCHAR(32)'),
            ('周', 'week_code', 'VARCHAR(64)'),
            ('国家', 'country_code', 'VARCHAR(64)'),
            ('产业', 'industry', 'VARCHAR(64)'),
            ('品牌', 'brand', 'VARCHAR(191)'),
            ('型号', 'model', 'VARCHAR(191)'),
            ('配置1', 'config_1', 'VARCHAR(191)'),
            ('配置2', 'config_2', 'VARCHAR(191)'),
            ('配置3', 'config_3', 'VARCHAR(191)'),
            ('配置4', 'config_4', 'VARCHAR(191)'),
            ('配置5', 'config_5', 'VARCHAR(191)'),
            ('销量', 'sales_volume', 'VARCHAR(64)'),
            ('来源', 'source_text', 'VARCHAR(191)'),
        ],
        'indexes': [
            'KEY idx_row_order (row_order)',
            'KEY idx_week_cc (week_code, country_code)',
        ],
    },
    '对标表': {
        'table': 'pl_benchmark',
        'columns': [
            ('行ID', 'row_id', 'VARCHAR(32)'),
            ('国家', 'country_code', 'VARCHAR(64)'),
            ('主品牌', 'main_brand', 'VARCHAR(191)'),
            ('主型号', 'main_model', 'VARCHAR(191)'),
            ('主配置1', 'main_config_1', 'VARCHAR(191)'),
            ('主配置2', 'main_config_2', 'VARCHAR(191)'),
            ('主配置3', 'main_config_3', 'VARCHAR(191)'),
            ('主配置4', 'main_config_4', 'VARCHAR(191)'),
            ('主配置5', 'main_config_5', 'VARCHAR(191)'),
            ('对标次序', 'bench_order', 'VARCHAR(64)'),
            ('竞品品牌', 'comp_brand', 'VARCHAR(191)'),
            ('竞品型号', 'comp_model', 'VARCHAR(191)'),
            ('竞品配置1', 'comp_config_1', 'VARCHAR(191)'),
            ('竞品配置2', 'comp_config_2', 'VARCHAR(191)'),
            ('竞品配置3', 'comp_config_3', 'VARCHAR(191)'),
            ('竞品配置4', 'comp_config_4', 'VARCHAR(191)'),
            ('竞品配置5', 'comp_config_5', 'VARCHAR(191)'),
        ],
        'indexes': [
            'KEY idx_row_order (row_order)',
            'KEY idx_main (country_code, main_brand(64), main_model(64))',
        ],
    },
    '大促表': {
        'table': 'pl_promo',
        'columns': [
            ('行ID', 'row_id', 'VARCHAR(32)'),
            ('国家', 'country_code', 'VARCHAR(64)'),
            ('促销名', 'promo_name', 'VARCHAR(191)'),
            ('开始', 'start_date', 'VARCHAR(64)'),
            ('结束', 'end_date', 'VARCHAR(64)'),
            ('关联平台', 'platforms', 'TEXT'),
        ],
        'indexes': [
            'KEY idx_row_order (row_order)',
            'KEY idx_cc_start (country_code, start_date)',
        ],
    },
    '档位阶梯': {
        'table': 'pl_tier',
        'columns': [
            ('行ID', 'row_id', 'VARCHAR(32)'),
            ('产业', 'industry', 'VARCHAR(64)'),
            ('档位', 'tier_labels', 'TEXT'),
            ('分界点(美元)', 'cutoffs_usd', 'TEXT'),
        ],
        'indexes': [
            'KEY idx_row_order (row_order)',
        ],
    },
    '时间匹配': {
        'table': 'pl_time',
        'columns': [
            ('行ID', 'row_id', 'VARCHAR(32)'),
            ('周', 'week_code', 'VARCHAR(64)'),
            ('起始日(周一)', 'week_start', 'VARCHAR(64)'),
            ('结束日(周日)', 'week_end', 'VARCHAR(64)'),
            ('月', 'month_label', 'VARCHAR(64)'),
            ('季', 'quarter_label', 'VARCHAR(64)'),
        ],
        'indexes': [
            'KEY idx_row_order (row_order)',
            'KEY idx_week (week_code)',
        ],
    },
    '产品树': {
        'table': 'pl_product_tree',
        'columns': [
            ('行ID', 'row_id', 'VARCHAR(32)'),
            ('产业', 'industry', 'VARCHAR(64)'),
            ('品牌', 'brand', 'VARCHAR(191)'),
            ('型号', 'model', 'VARCHAR(191)'),
            ('系列', 'series', 'VARCHAR(191)'),
            ('传播名', 'marketing_name', 'VARCHAR(191)'),
            ('配置1', 'config_1', 'VARCHAR(191)'),
            ('配置2', 'config_2', 'VARCHAR(191)'),
            ('配置3', 'config_3', 'VARCHAR(191)'),
            ('配置4', 'config_4', 'VARCHAR(191)'),
            ('配置5', 'config_5', 'VARCHAR(191)'),
            ('上一代产品', 'prev_generation', 'VARCHAR(512)'),
            ('产品名称', 'product_name', 'VARCHAR(191)'),
        ],
        'indexes': [
            'KEY idx_row_order (row_order)',
            'KEY idx_sku (industry, brand(64), model(64))',
        ],
    },
    '链接运营表': {
        'table': 'pl_links',
        'columns': [
            ('行ID', 'row_id', 'VARCHAR(32)'),
            ('国家', 'country_code', 'VARCHAR(64)'),
            ('产业', 'industry', 'VARCHAR(64)'),
            ('平台', 'platform', 'VARCHAR(191)'),
            ('品牌', 'brand', 'VARCHAR(191)'),
            ('型号', 'model', 'VARCHAR(191)'),
            ('配置1', 'config_1', 'VARCHAR(191)'),
            ('配置2', 'config_2', 'VARCHAR(191)'),
            ('配置3', 'config_3', 'VARCHAR(191)'),
            ('配置4', 'config_4', 'VARCHAR(191)'),
            ('配置5', 'config_5', 'VARCHAR(191)'),
            ('店铺', 'shop_type', 'VARCHAR(64)'),
            ('链接', 'url', 'TEXT'),
            ('销售状态', 'sales_status', 'VARCHAR(64)'),
            ('链接来源', 'link_source', 'VARCHAR(64)'),
            ('备注', 'note', 'TEXT'),
            ('选款', 'product_option', 'VARCHAR(128)'),
            ('链接序号', 'link_no', 'VARCHAR(16)'),
        ],
        'indexes': [
            'KEY idx_row_order (row_order)',
            'KEY idx_unit (country_code, industry, platform(64), brand(64), model(64))',
        ],
    },
    '国家默认平台': {
        'table': 'pl_country_default',
        'columns': [
            ('行ID', 'row_id', 'VARCHAR(32)'),
            ('国家编码', 'country_code', 'VARCHAR(64)'),
            ('国家名', 'country_name', 'VARCHAR(191)'),
            ('默认平台', 'default_platform', 'VARCHAR(191)'),
        ],
        'indexes': [
            'KEY idx_row_order (row_order)',
            'KEY idx_cc (country_code)',
        ],
    },
    '国家产业默认呈现': {
        'table': 'pl_default_presentation',
        'columns': [
            ('行ID', 'row_id', 'VARCHAR(32)'),
            ('国家编码', 'country_code', 'VARCHAR(64)'),
            ('产业', 'industry', 'VARCHAR(64)'),
            ('组序', 'group_order', 'VARCHAR(64)'),
            ('主品牌', 'main_brand', 'VARCHAR(191)'),
            ('主型号', 'main_model', 'VARCHAR(191)'),
            ('主配置1', 'main_config_1', 'VARCHAR(191)'),
            ('主配置2', 'main_config_2', 'VARCHAR(191)'),
            ('主配置3', 'main_config_3', 'VARCHAR(191)'),
            ('主配置4', 'main_config_4', 'VARCHAR(191)'),
            ('主配置5', 'main_config_5', 'VARCHAR(191)'),
            ('备注', 'note', 'TEXT'),
        ],
        'indexes': [
            'KEY idx_row_order (row_order)',
            'KEY idx_cc_ind (country_code, industry)',
        ],
    },
    '对比品牌配置': {
        'table': 'pl_brand_order',
        'columns': [
            ('行ID', 'row_id', 'VARCHAR(32)'),
            ('国家编码', 'country_code', 'VARCHAR(64)'),
            ('产业', 'industry', 'VARCHAR(64)'),
            ('排序', 'sort_order', 'VARCHAR(64)'),
            ('品牌', 'brand', 'VARCHAR(191)'),
            ('备注', 'note', 'TEXT'),
        ],
        'indexes': [
            'KEY idx_row_order (row_order)',
            'KEY idx_cc_ind (country_code, industry)',
        ],
    },
    '补采任务': {
        'table': 'pl_recrawl_tasks',
        'columns': [
            ('行ID', 'row_id', 'VARCHAR(32)'),
            ('创建时间', 'created_at', 'VARCHAR(64)'),
            ('国家编码', 'country_code', 'VARCHAR(64)'),
            ('国家名', 'country_name', 'VARCHAR(191)'),
            ('产业', 'industry', 'VARCHAR(64)'),
            ('品牌', 'brand', 'VARCHAR(191)'),
            ('型号', 'model', 'VARCHAR(191)'),
            ('配置1', 'config_1', 'VARCHAR(191)'),
            ('配置2', 'config_2', 'VARCHAR(191)'),
            ('配置3', 'config_3', 'VARCHAR(191)'),
            ('配置4', 'config_4', 'VARCHAR(191)'),
            ('配置5', 'config_5', 'VARCHAR(191)'),
            ('平台', 'platform', 'VARCHAR(191)'),
            ('周', 'week_code', 'VARCHAR(64)'),
            ('原因', 'reason', 'TEXT'),
            ('状态', 'status', 'VARCHAR(64)'),
            ('关联行ID', 'related_row_id', 'VARCHAR(64)'),
            ('备注', 'note', 'TEXT'),
            ('选款', 'product_option', 'VARCHAR(128)'),
            ('链接序号', 'link_no', 'VARCHAR(16)'),
        ],
        'indexes': [
            'KEY idx_row_order (row_order)',
            'KEY idx_status_week (status, week_code)',
        ],
    },
    '采后确认表': {
        'table': 'pl_post_crawl_review',
        'columns': [
            ('行ID', 'row_id', 'VARCHAR(32)'),
            ('周', 'week_code', 'VARCHAR(64)'),
            ('国家', 'country_code', 'VARCHAR(64)'),
            ('产业', 'industry', 'VARCHAR(64)'),
            ('平台', 'platform', 'VARCHAR(191)'),
            ('品牌', 'brand', 'VARCHAR(191)'),
            ('型号', 'model', 'VARCHAR(191)'),
            ('配置1', 'config_1', 'VARCHAR(191)'),
            ('配置2', 'config_2', 'VARCHAR(191)'),
            ('配置3', 'config_3', 'VARCHAR(191)'),
            ('配置4', 'config_4', 'VARCHAR(191)'),
            ('配置5', 'config_5', 'VARCHAR(191)'),
            ('问题类型', 'issue_type', 'VARCHAR(64)'),
            ('采集情况', 'crawl_summary', 'TEXT'),
            ('采集链接', 'crawl_url', 'TEXT'),
            ('截图', 'screenshot', 'TEXT'),
            ('状态', 'status', 'VARCHAR(64)'),
            ('处理结果', 'resolution', 'VARCHAR(191)'),
            ('新链接', 'new_url', 'TEXT'),
            ('处理人', 'resolved_by', 'VARCHAR(191)'),
            ('处理时间', 'resolved_at', 'VARCHAR(64)'),
            ('备注', 'note', 'TEXT'),
            ('清单快照', 'snapshot_id', 'VARCHAR(128)'),
            ('采集批次', 'batch_id', 'VARCHAR(128)'),
            ('目标ID', 'target_id', 'VARCHAR(128)'),
            ('来源引用', 'source_refs', 'TEXT'),
            ('选款', 'product_option', 'VARCHAR(128)'),
            ('链接序号', 'link_no', 'VARCHAR(16)'),
        ],
        'indexes': [
            'KEY idx_row_order (row_order)',
            'KEY idx_cc_week_status (country_code, week_code, status)',
            'KEY idx_unit (country_code, industry, platform(64), brand(64), model(64))',
            'KEY idx_target_snapshot (target_id, snapshot_id)',
        ],
    },
    '产品提议表': {
        'table': 'pl_product_proposals',
        'columns': [
            ('行ID', 'row_id', 'VARCHAR(32)'),
            ('创建时间', 'created_at', 'VARCHAR(64)'),
            ('国家', 'country_code', 'VARCHAR(64)'),
            ('产业', 'industry', 'VARCHAR(64)'),
            ('品牌', 'brand', 'VARCHAR(191)'),
            ('系列', 'series', 'VARCHAR(191)'),
            ('型号', 'model', 'VARCHAR(191)'),
            ('配置1', 'config_1', 'VARCHAR(191)'),
            ('配置2', 'config_2', 'VARCHAR(191)'),
            ('配置3', 'config_3', 'VARCHAR(191)'),
            ('配置4', 'config_4', 'VARCHAR(191)'),
            ('配置5', 'config_5', 'VARCHAR(191)'),
            ('提议类型', 'proposal_type', 'VARCHAR(64)'),
            ('提议人', 'proposed_by', 'VARCHAR(191)'),
            ('状态', 'status', 'VARCHAR(64)'),
            ('审批人', 'decided_by', 'VARCHAR(191)'),
            ('审批时间', 'decided_at', 'VARCHAR(64)'),
            ('备注', 'note', 'TEXT'),
        ],
        'indexes': [
            'KEY idx_row_order (row_order)',
            'KEY idx_status_ind (status, industry)',
        ],
    },
}

# 启动自检：确保 12 张表与所有列名和 tables.TABLES 1-to-1 严丝合缝
assert set(MYSQL_TABLE_MAP.keys()) == set(T.TABLES.keys()), 'MYSQL_TABLE_MAP 表集合与 tables.TABLES 不一致'
for _tname, _spec in T.TABLES.items():
    _mapped_cols = [cn for cn, _, _ in MYSQL_TABLE_MAP[_tname]['columns']]
    assert _mapped_cols == list(_spec['columns']), f'{_tname} 映射列与 tables.TABLES 不一致'

# ---------------- 面向独立看板的 10 张洁净物理表（pl_dashboard_*） ----------------
MYSQL_DASHBOARD_TABLE_MAP = {
    T.DASHBOARD_PRICE_TABLE: {
        'table': 'pl_dashboard_price',
        'columns': [
            spec for spec in MYSQL_TABLE_MAP['价格主表']['columns']
            if spec[0] not in T.DASHBOARD_EXCLUDED_PRICE_COLS
        ],
        'has_unit_key': True,
        'indexes': [
            'KEY idx_row_order (row_order)',
            'UNIQUE KEY uq_unit_key (unit_key)',
            'KEY idx_week_cc (week_code, country_code)',
            'KEY idx_sku (industry, brand(64), model(64))',
        ],
    },
    '销量表': {**MYSQL_TABLE_MAP['销量表'], 'table': 'pl_dashboard_sales'},
    '对标表': {**MYSQL_TABLE_MAP['对标表'], 'table': 'pl_dashboard_benchmark'},
    '大促表': {**MYSQL_TABLE_MAP['大促表'], 'table': 'pl_dashboard_promo'},
    '档位阶梯': {**MYSQL_TABLE_MAP['档位阶梯'], 'table': 'pl_dashboard_tier'},
    '时间匹配': {**MYSQL_TABLE_MAP['时间匹配'], 'table': 'pl_dashboard_time'},
    '产品树': {**MYSQL_TABLE_MAP['产品树'], 'table': 'pl_dashboard_product_tree'},
    '国家默认平台': {**MYSQL_TABLE_MAP['国家默认平台'], 'table': 'pl_dashboard_country_default'},
    '国家产业默认呈现': {**MYSQL_TABLE_MAP['国家产业默认呈现'], 'table': 'pl_dashboard_default_presentation'},
    '对比品牌配置': {**MYSQL_TABLE_MAP['对比品牌配置'], 'table': 'pl_dashboard_brand_order'},
}

assert set(MYSQL_DASHBOARD_TABLE_MAP.keys()) == set(T.DASHBOARD_TABLES.keys()), 'MYSQL_DASHBOARD_TABLE_MAP 与 DASHBOARD_TABLES 不一致'
for _dtname, _dspec in T.DASHBOARD_TABLES.items():
    _dmapped_cols = [cn for cn, _, _ in MYSQL_DASHBOARD_TABLE_MAP[_dtname]['columns']]
    assert _dmapped_cols == list(_dspec['columns']), f'{_dtname} 看板映射列与 DASHBOARD_TABLES 不一致'

# 工作层直维 28 列展示明细表（pl_work_dashboard_price）：结构与 pl_dashboard_price 完全同构，
# 与正式看板发布层 pl_dashboard_price 物理隔离，避免编辑/恢复工作层直接污染线上已发布看板。
MYSQL_WORK_DASHBOARD_PRICE_SPEC = {
    **MYSQL_DASHBOARD_TABLE_MAP[T.DASHBOARD_PRICE_TABLE],
    'table': 'pl_work_dashboard_price',
}


def _work_table_spec(table_name):
    if table_name == T.DASHBOARD_PRICE_TABLE:
        return MYSQL_WORK_DASHBOARD_PRICE_SPEC
    return MYSQL_TABLE_MAP[table_name]


def _mysql_is_disconnect(err):
    code = err.args[0] if getattr(err, 'args', None) and isinstance(err.args[0], int) else None
    return code in (2006, 2013)


def _sql_comment(text):
    return str(text or '').replace("'", "''")


def _ddl_from_spec(table_label, spec):
    sql_tbl = spec['table']
    col_defs = []
    for cn_name, sql_col, col_type in spec['columns']:
        cmt = _sql_comment(cn_name)
        if sql_col == 'row_id':
            col_defs.append(f"  `row_id` {col_type} NOT NULL COMMENT '{cmt}'")
        elif col_type.upper() in ('TEXT', 'MEDIUMTEXT', 'LONGTEXT'):
            col_defs.append(f"  `{sql_col}` {col_type} NULL COMMENT '{cmt}'")
        else:
            col_defs.append(f"  `{sql_col}` {col_type} NOT NULL DEFAULT '' COMMENT '{cmt}'")
    if spec.get('has_unit_key'):
        col_defs.append("  `unit_key` CHAR(64) NOT NULL DEFAULT '' COMMENT '唯一看板单元业务键哈希'")
    col_defs.append("  `row_order` INT NOT NULL DEFAULT 0 COMMENT '行顺序'")
    col_defs.append('  PRIMARY KEY (`row_id`)')
    for idx in spec['indexes']:
        col_defs.append(f'  {idx}')
    return (
        f"-- {table_label}\n"
        f"CREATE TABLE IF NOT EXISTS `{sql_tbl}` (\n"
        + ',\n'.join(col_defs)
        + f"\n) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci ROW_FORMAT=DYNAMIC COMMENT='{_sql_comment(table_label)}';"
    )


def _business_table_ddl(table_name):
    return _ddl_from_spec(table_name, MYSQL_TABLE_MAP[table_name])


def _dashboard_table_ddl(table_name):
    return _ddl_from_spec(table_name, MYSQL_DASHBOARD_TABLE_MAP[table_name])


SYSTEM_TABLE_DDLS = [
    """-- 账号表（三层 RBAC）
CREATE TABLE IF NOT EXISTS `pl_accounts` (
  `username` VARCHAR(64) NOT NULL,
  `salt` VARCHAR(64) NOT NULL,
  `password_hash` VARCHAR(128) NOT NULL,
  `role` VARCHAR(32) NOT NULL,
  `display_name` VARCHAR(191) NOT NULL DEFAULT '',
  `disabled` TINYINT(1) NOT NULL DEFAULT 0,
  `must_change_password` TINYINT(1) NOT NULL DEFAULT 0,
  `created_at` VARCHAR(32) NOT NULL DEFAULT '',
  `last_login_at` VARCHAR(32) NULL,
  `sort_order` INT NOT NULL DEFAULT 0,
  PRIMARY KEY (`username`),
  KEY `idx_sort` (`sort_order`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='账号与权限';""",
    """-- 访问运营与操作流水
CREATE TABLE IF NOT EXISTS `pl_analytics_events` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `ts` VARCHAR(32) NOT NULL,
  `event_type` VARCHAR(32) NOT NULL,
  `username` VARCHAR(64) NOT NULL DEFAULT '',
  `role` VARCHAR(32) NOT NULL DEFAULT '',
  `ip` VARCHAR(64) NOT NULL DEFAULT '',
  `page` VARCHAR(64) NOT NULL DEFAULT '',
  `section` VARCHAR(64) NOT NULL DEFAULT '',
  `country` VARCHAR(32) NOT NULL DEFAULT '',
  `industry` VARCHAR(32) NOT NULL DEFAULT '',
  `detail` TEXT NULL,
  `ua` VARCHAR(255) NOT NULL DEFAULT '',
  PRIMARY KEY (`id`),
  KEY `idx_ts` (`ts`),
  KEY `idx_type` (`event_type`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='访问运营事件';""",
    """-- 数据清洁检查处理记录
CREATE TABLE IF NOT EXISTS `pl_clean_log` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `logged_at` VARCHAR(32) NOT NULL,
  `operator` VARCHAR(64) NOT NULL DEFAULT '',
  `issue_id` VARCHAR(128) NOT NULL DEFAULT '',
  `issue_type` VARCHAR(64) NOT NULL DEFAULT '',
  `action` VARCHAR(32) NOT NULL DEFAULT '',
  `row_id` VARCHAR(32) NOT NULL DEFAULT '',
  `changes_text` TEXT NULL,
  `note` TEXT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_logged_at` (`logged_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='清洁检查处理日志';""",
    """-- 备份清单头表
CREATE TABLE IF NOT EXISTS `pl_backups` (
  `backup_id` VARCHAR(128) NOT NULL,
  `reason` VARCHAR(255) NOT NULL DEFAULT '',
  `operator` VARCHAR(64) NOT NULL DEFAULT '',
  `created_at` VARCHAR(32) NOT NULL DEFAULT '',
  `tables_json` MEDIUMTEXT NULL,
  PRIMARY KEY (`backup_id`),
  KEY `idx_created_at` (`created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='写前备份清单';""",
    """-- 备份快照表（gzip 压缩 CSV 按 1MB 分块存储，兼容 MySQL 5.7 默认 4MB max_allowed_packet）
CREATE TABLE IF NOT EXISTS `pl_backup_blobs` (
  `backup_id` VARCHAR(128) NOT NULL,
  `table_name` VARCHAR(64) NOT NULL,
  `part_no` INT NOT NULL DEFAULT 0,
  `csv_gzip` LONGBLOB NOT NULL,
  PRIMARY KEY (`backup_id`, `table_name`, `part_no`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='写前备份数据块';""",
    """-- 服务端运行参数 KV 存储（清洁阈值 / 清洗别名映射 / 复核批次）
CREATE TABLE IF NOT EXISTS `pl_kv_store` (
  `k` VARCHAR(128) NOT NULL,
  `v` MEDIUMTEXT NULL,
  `updated_at` VARCHAR(32) NOT NULL DEFAULT '',
  PRIMARY KEY (`k`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='系统配置 KV';""",
]

DASHBOARD_META_DDL = """-- 独立看板最新发布元数据（只读看板热刷新与溯源）
CREATE TABLE IF NOT EXISTS `pl_dashboard_publish_meta` (
  `id` TINYINT NOT NULL,
  `publish_version` VARCHAR(64) NOT NULL DEFAULT '',
  `published_at` VARCHAR(64) NOT NULL DEFAULT '',
  `operator` VARCHAR(64) NOT NULL DEFAULT '',
  `work_tables_version` VARCHAR(32) NOT NULL DEFAULT '',
  `dashboard_tables_version` VARCHAR(32) NOT NULL DEFAULT '',
  `stats_json` MEDIUMTEXT NULL,
  PRIMARY KEY (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='看板发布状态元数据';"""


def generate_dashboard_ddl_statements():
    stmts = [_dashboard_table_ddl(t) for t in T.DASHBOARD_TABLES]
    stmts.append(DASHBOARD_META_DDL)
    # 独立看板版保留账号认证与访问统计两张基础系统表
    stmts.extend(SYSTEM_TABLE_DDLS[:2])
    return stmts


def generate_dashboard_ddl(database=None):
    header = [
        '-- PriceAgent Pure Dashboard MySQL Schema (Clean 10 Tables)',
        f'-- Schema Version: {SCHEMA_VERSION}',
        '-- 10 Clean Dashboard Tables + Publish Meta + Auth + Analytics (NO version/trusted/color/shop columns)',
        '',
    ]
    if database:
        qdb = _safe_ident(database, '数据库名')
        header.append(f'CREATE DATABASE IF NOT EXISTS {qdb} DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;')
        header.append(f'USE {qdb};')
        header.append('')
    return '\n'.join(header) + '\n\n'.join(generate_dashboard_ddl_statements()) + '\n'


def generate_ddl_statements(include_dashboard=True):
    stmts = [_business_table_ddl(t) for t in T.TABLES]
    stmts.append(_ddl_from_spec(f'{T.DASHBOARD_PRICE_TABLE}（工作层）', MYSQL_WORK_DASHBOARD_PRICE_SPEC))
    stmts.extend(SYSTEM_TABLE_DDLS)
    if include_dashboard:
        stmts.extend([_dashboard_table_ddl(t) for t in T.DASHBOARD_TABLES])
        stmts.append(DASHBOARD_META_DDL)
    return stmts


def generate_ddl(database=None, include_dashboard=True):
    header = [
        '-- PriceLens / PriceAgent MySQL Schema (Scheme A + Clean Dashboard Tables)',
        f'-- Schema Version: {SCHEMA_VERSION}',
        '-- 12 Work Tables + 6 Governance Tables' + (' + 10 Clean Dashboard Tables' if include_dashboard else '') + ' (utf8mb4 / InnoDB)',
        '',
    ]
    if database:
        qdb = _safe_ident(database, '数据库名')
        header.append(f'CREATE DATABASE IF NOT EXISTS {qdb} DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;')
        header.append(f'USE {qdb};')
        header.append('')
    return '\n'.join(header) + '\n\n'.join(generate_ddl_statements(include_dashboard=include_dashboard)) + '\n'


class TableCommitError(Exception):
    """存储层提交多表时失败，供 Store._commit 转为 WriteFailed 并刷新内存。"""

    def __init__(self, written=(), not_written=(), cause='写入失败', reload_needed=True):
        self.written = list(written)
        self.not_written = list(not_written)
        self.cause = cause
        self.reload_needed = bool(reload_needed)
        super().__init__(cause)


# ---------------- CSV/JSON 默认存储（纯 stdlib） ----------------

CLEAN_LOG_COLS = ['时间', '操作者', '问题ID', '类型', '动作', '行ID', '改动', '备注']
_NO_OPS_IDENTITY_RESTORE = object()


class CsvStorage:
    mode = 'csv'

    def __init__(self, data_dir):
        self.data_dir = data_dir
        self.tables_dir = os.path.join(data_dir, 'tables')
        self.accounts_path = os.path.join(data_dir, 'accounts.json')
        self.analytics_path = os.path.join(data_dir, 'analytics-events.jsonl')
        self.log_path = os.path.join(data_dir, 'clean-log.csv')
        self.clean_config_path = os.path.join(data_dir, 'clean-config.json')
        self.raw_aliases_path = os.path.join(data_dir, 'raw-aliases.json')
        self.import_review_path = os.path.join(data_dir, 'import-review-batches.json')
        self.spec_governance_path = os.path.join(data_dir, 'spec-governance.json')
        self.manual_display_locks_path = os.path.join(data_dir, 'manual-display-locks.json')
        self.ops_target_identity_path = os.path.join(data_dir, 'ops-target-identity.json')
        self._pending_ops_identity_restore = _NO_OPS_IDENTITY_RESTORE
        self._analytics_line_count = self._count_analytics_lines()

    @property
    def target_label(self):
        return 'data/tables'

    def ensure_ready(self):
        os.makedirs(self.tables_dir, exist_ok=True)

    def close(self):
        pass

    # ---- 业务表 ----
    def load_table(self, table, *, rejects=None, line_nos=None, strict_abort=False):
        path = T.table_path(self.data_dir, table)
        if os.path.exists(path):
            cols, rows = T.load_table(
                self.data_dir,
                table,
                rejects=rejects,
                line_nos=line_nos,
                strict_abort=strict_abort,
            )
        else:
            cols, rows = list(T.schema_of(table)['columns']), []
        return cols or list(T.schema_of(table)['columns']), rows

    def clear_dashboard_tables(self):
        """清空 CSV 洁净看板目录（publish-manifest.json、latest-pack.json 与 10 张看板表 CSV）。"""
        for fname in ('publish-manifest.json', 'latest-pack.json'):
            T._unlink_quiet(os.path.join(self.data_dir, fname))
        for tname in T.DASHBOARD_TABLES:
            T._unlink_quiet(T.table_path(self.data_dir, tname))

    def health_check(self, *, reconnect=False, timeout=2):
        return {
            'ok': True,
            'storage': 'csv',
            'target': self.target_label,
            'reconnected': False,
            'error': None,
            'checkedAt': datetime.now().isoformat(timespec='seconds'),
        }

    def load_dashboard_publish_meta(self):
        mpath = os.path.join(self.data_dir, 'publish-manifest.json')
        if not os.path.isfile(mpath):
            return None
        try:
            with open(mpath, 'r', encoding='utf-8') as f:
                raw = json.load(f)
            return raw if isinstance(raw, dict) else None
        except (OSError, ValueError):
            return None

    def load_dashboard_tables(self, *, rejects=None, line_nos_by_table=None):
        """读取 10 张洁净看板表；看板价格表缺失时置空列表，绝不回退读取或折叠未发布的 价格主表.csv。"""
        out = {}
        dash_price_path = T.table_path(self.data_dir, T.DASHBOARD_PRICE_TABLE)
        if os.path.exists(dash_price_path):
            lns = [] if line_nos_by_table is not None else None
            _, out[T.DASHBOARD_PRICE_TABLE] = self.load_table(T.DASHBOARD_PRICE_TABLE, rejects=rejects, line_nos=lns)
            if line_nos_by_table is not None:
                line_nos_by_table[T.DASHBOARD_PRICE_TABLE] = lns
        else:
            out[T.DASHBOARD_PRICE_TABLE] = []
        for name in T.DASHBOARD_SHARED_TABLES:
            _, out[name] = self.load_table(name, rejects=rejects)
        return out

    def load_ops_target_identity(self):
        if not os.path.isfile(self.ops_target_identity_path):
            return None
        try:
            with open(self.ops_target_identity_path, encoding='utf-8') as f:
                doc = json.load(f)
            return doc if isinstance(doc, dict) else None
        except (OSError, ValueError):
            return None

    def save_ops_target_identity(self, doc):
        if not isinstance(doc, dict):
            raise ValueError('运营目标身份必须是 JSON 对象')
        os.makedirs(self.data_dir, exist_ok=True)
        payload = json.dumps(doc, ensure_ascii=False, indent=2, sort_keys=True).encode('utf-8')
        tmp = T.write_tmp(self.ops_target_identity_path, payload)
        try:
            T.replace_file_atomic(tmp, self.ops_target_identity_path)
        except BaseException:
            T._unlink_quiet(tmp)
            raise

    def clear_ops_target_identity_restore(self):
        self._pending_ops_identity_restore = _NO_OPS_IDENTITY_RESTORE

    def commit_tables(self, staged, prev_tables=None, ops_target_identity=None):
        """表与可选身份先写 tmp，再替换；替换失败尽量恢复全部旧文件并清 pending。"""
        if ops_target_identity is not None and not isinstance(ops_target_identity, dict):
            raise ValueError('运营目标身份必须是 JSON 对象')
        identity_doc = (
            ops_target_identity if ops_target_identity is not None
            else self._pending_ops_identity_restore
        )
        affected = [(T.table_path(self.data_dir, name), name) for name in staged]
        if identity_doc is not _NO_OPS_IDENTITY_RESTORE:
            affected.append((self.ops_target_identity_path, None))
        old_files = {}
        prepared = []
        remaining = []
        written = []
        replace_attempted = False
        try:
            for path, _ in affected:
                if os.path.exists(path):
                    with open(path, 'rb') as f:
                        old_files[path] = f.read()
                else:
                    old_files[path] = None
            for name, payload in staged.items():
                path = T.table_path(self.data_dir, name)
                if isinstance(payload, bytes):
                    cols_b, rows_b = _decode_csv_bytes_to_rows(name, payload)
                    if _needs_row_id_normalization(rows_b):
                        norm_rows = normalize_table_row_ids(name, rows_b)
                        data = T.serialize_table(cols_b, norm_rows).encode('utf-8-sig')
                    else:
                        data = payload
                else:
                    cols_p, rows_p = payload
                    if _needs_row_id_normalization(rows_p):
                        norm_rows = normalize_table_row_ids(name, rows_p)
                        rows_p[:] = norm_rows
                    data = T.serialize_table(cols_p, rows_p).encode('utf-8-sig')
                prepared.append((T.write_tmp(path, data), path, name))
            if identity_doc is not _NO_OPS_IDENTITY_RESTORE:
                payload = json.dumps(identity_doc, ensure_ascii=False, indent=2, sort_keys=True).encode('utf-8')
                prepared.append((T.write_tmp(self.ops_target_identity_path, payload), self.ops_target_identity_path, None))
            remaining = list(prepared)
            while remaining:
                tmp, path, name = remaining[0]
                replace_attempted = True
                T.replace_file_atomic(tmp, path)
                remaining.pop(0)
                if name is not None:
                    written.append(name)
            self._pending_ops_identity_restore = _NO_OPS_IDENTITY_RESTORE
        except BaseException as e:
            self._pending_ops_identity_restore = _NO_OPS_IDENTITY_RESTORE
            for tmp, _, _ in prepared:
                T._unlink_quiet(tmp)
            rollback_ok = True
            if replace_attempted:
                for path, _ in affected:
                    try:
                        if os.path.exists(path):
                            with open(path, 'rb') as f:
                                current = f.read()
                        else:
                            current = None
                        if current == old_files[path]:
                            continue
                        previous = old_files[path]
                        if previous is None:
                            os.unlink(path)
                        else:
                            rollback_tmp = T.write_tmp(path, previous)
                            try:
                                T.replace_file_atomic(rollback_tmp, path)
                            except BaseException:
                                T._unlink_quiet(rollback_tmp)
                                raise
                    except BaseException:
                        rollback_ok = False
            if isinstance(e, OSError):
                final_written = [] if rollback_ok else written
                not_written = list(staged) if rollback_ok else [n for n in staged if n not in written]
                cause = e.strerror or str(e) or '写入失败'
                if not rollback_ok:
                    cause = f'{cause}；部分旧文件恢复失败'
                raise TableCommitError(final_written, not_written, cause, reload_needed=not rollback_ok) from e
            raise

    # ---- 备份 ----
    def create_backup(self, table_names, current_tables, reason, operator='system', row_counts=None, extra_meta=None):
        bid = T.backup_tables(
            self.data_dir, table_names, reason, operator, row_counts=row_counts, current_tables=current_tables,
        )
        combined_meta = dict(extra_meta) if isinstance(extra_meta, dict) else {}
        if '链接运营表' in table_names:
            identity_doc = self.load_ops_target_identity()
            if isinstance(identity_doc, dict):
                combined_meta.setdefault('opsTargetIdentity', identity_doc)
        else:
            combined_meta.pop('opsTargetIdentity', None)
        if combined_meta:
            dest = os.path.join(self.data_dir, 'backups', bid)
            manifest_path = os.path.join(dest, 'manifest.json')
            if os.path.isfile(manifest_path):
                with open(manifest_path, encoding='utf-8') as f:
                    manifest = json.load(f)
                for k, v in combined_meta.items():
                    if k not in ('id', 'reason', 'operator', 'time', 'tables'):
                        manifest[k] = v
                raw = json.dumps(manifest, ensure_ascii=False, indent=1).encode('utf-8')
                tmp = T.write_tmp(manifest_path, raw, fsync=False)
                try:
                    T.replace_file_atomic(tmp, manifest_path)
                except BaseException:
                    T._unlink_quiet(tmp)
                    raise
        return bid

    def list_backups(self):
        return T.list_backups(self.data_dir)

    def load_backup(self, backup_id):
        self._pending_ops_identity_restore = _NO_OPS_IDENTITY_RESTORE
        try:
            bid = '' if backup_id is None else str(backup_id)
            if not bid or bid in ('.', '..') or '/' in bid or '\\' in bid:
                raise KeyError(backup_id)
            src = os.path.join(self.data_dir, 'backups', bid)
            manifest_path = os.path.join(src, 'manifest.json')
            if not os.path.isfile(manifest_path):
                raise KeyError(backup_id)
            with open(manifest_path, encoding='utf-8') as f:
                manifest = json.load(f)
            names = [t for t in manifest.get('tables', {}) if t in T.ALL_STORE_TABLES and os.path.exists(os.path.join(src, f'{t}.csv'))]
            if not names:
                raise ValueError('该备份里没有可恢复的数据表')
            staged = {}
            for t in names:
                with open(os.path.join(src, f'{t}.csv'), 'rb') as f:
                    staged[t] = f.read()
            if not staged:
                raise ValueError('该备份里没有可恢复的数据表')
            identity_doc = manifest.get('opsTargetIdentity')
            self._pending_ops_identity_restore = (
                identity_doc if '链接运营表' in staged and isinstance(identity_doc, dict) else _NO_OPS_IDENTITY_RESTORE
            )
            return manifest, staged
        except BaseException:
            self._pending_ops_identity_restore = _NO_OPS_IDENTITY_RESTORE
            raise

    # ---- 运行配置 / 清洁日志 ----
    def load_clean_config(self):
        if not os.path.exists(self.clean_config_path):
            return None
        with open(self.clean_config_path, encoding='utf-8') as f:
            return json.load(f)

    def save_clean_config(self, cfg):
        os.makedirs(self.data_dir, exist_ok=True)
        tmp = T.write_tmp(self.clean_config_path, json.dumps(cfg, ensure_ascii=False, indent=2).encode('utf-8'))
        try:
            T.replace_file_atomic(tmp, self.clean_config_path)
        except BaseException:
            T._unlink_quiet(tmp)
            raise

    def load_clean_log(self):
        if not os.path.exists(self.log_path):
            return []
        with open(self.log_path, encoding='utf-8-sig', newline='') as f:
            return list(csv.DictReader(f))

    def append_clean_log(self, entry):
        self.append_clean_logs([entry])

    def append_clean_logs(self, entries):
        if not entries:
            return
        os.makedirs(self.data_dir, exist_ok=True)
        new = not os.path.exists(self.log_path) or os.path.getsize(self.log_path) == 0
        with open(self.log_path, 'a', encoding='utf-8-sig' if new else 'utf-8', newline='') as f:
            w = csv.DictWriter(f, fieldnames=CLEAN_LOG_COLS)
            if new:
                w.writeheader()
            for entry in entries:
                w.writerow({c: entry.get(c, '') for c in CLEAN_LOG_COLS})

    def replace_clean_log(self, entries):
        os.makedirs(self.data_dir, exist_ok=True)
        buf = io.StringIO()
        w = csv.DictWriter(buf, fieldnames=CLEAN_LOG_COLS, lineterminator='\n')
        w.writeheader()
        for e in entries:
            w.writerow({c: e.get(c, '') for c in CLEAN_LOG_COLS})
        tmp = T.write_tmp(self.log_path, buf.getvalue().encode('utf-8-sig'))
        try:
            T.replace_file_atomic(tmp, self.log_path)
        except BaseException:
            T._unlink_quiet(tmp)
            raise

    def load_raw_aliases(self):
        if not os.path.exists(self.raw_aliases_path):
            return None
        try:
            with open(self.raw_aliases_path, encoding='utf-8') as f:
                return json.load(f)
        except (OSError, ValueError):
            return None

    def save_raw_aliases(self, cur):
        os.makedirs(self.data_dir, exist_ok=True)
        tmp = T.write_tmp(self.raw_aliases_path, json.dumps(cur, ensure_ascii=False, indent=2).encode('utf-8'))
        try:
            T.replace_file_atomic(tmp, self.raw_aliases_path)
        except BaseException:
            T._unlink_quiet(tmp)
            raise

    def load_import_review_batches(self):
        try:
            with open(self.import_review_path, encoding='utf-8') as f:
                raw = json.load(f)
            return list(raw) if isinstance(raw, list) else []
        except (OSError, ValueError):
            return []

    def save_import_review_batches(self, items):
        os.makedirs(self.data_dir, exist_ok=True)
        tmp = T.write_tmp(self.import_review_path, json.dumps(items, ensure_ascii=False, indent=1).encode('utf-8'))
        try:
            T.replace_file_atomic(tmp, self.import_review_path)
        except BaseException:
            T._unlink_quiet(tmp)
            raise

    def load_spec_governance(self):
        if not os.path.exists(self.spec_governance_path):
            return None
        try:
            with open(self.spec_governance_path, encoding='utf-8') as f:
                raw = json.load(f)
            return raw if isinstance(raw, dict) else None
        except (OSError, ValueError):
            return None

    def save_spec_governance(self, doc):
        os.makedirs(self.data_dir, exist_ok=True)
        tmp = T.write_tmp(self.spec_governance_path, json.dumps(doc, ensure_ascii=False, indent=2).encode('utf-8'))
        try:
            T.replace_file_atomic(tmp, self.spec_governance_path)
        except BaseException:
            T._unlink_quiet(tmp)
            raise

    def load_manual_display_locks(self):
        if not os.path.exists(self.manual_display_locks_path):
            return None
        try:
            with open(self.manual_display_locks_path, encoding='utf-8') as f:
                raw = json.load(f)
            if not isinstance(raw, dict):
                return None
            keys = sorted({str(x) for x in (raw.get('keys') or ()) if x}) if isinstance(raw.get('keys'), list) else []
            out = {'keys': keys}
            if 'rawDirty' in raw:
                out['rawDirty'] = bool(raw['rawDirty'])
            return out
        except (OSError, ValueError):
            return None

    def save_manual_display_locks(self, doc):
        if not isinstance(doc, dict):
            T._unlink_quiet(self.manual_display_locks_path)
            return
        clean_keys = sorted({str(x) for x in (doc.get('keys') or ()) if x})
        eff_dirty = bool(doc.get('rawDirty', False))
        if not clean_keys and not eff_dirty:
            raw_p = T.table_path(self.data_dir, '价格主表')
            dash_p = T.table_path(self.data_dir, T.DASHBOARD_PRICE_TABLE)
            need_marker = False
            try:
                need_marker = (
                    os.path.exists(raw_p)
                    and os.path.exists(dash_p)
                    and os.stat(raw_p).st_mtime_ns > os.stat(dash_p).st_mtime_ns
                )
            except OSError:
                need_marker = False
            if not need_marker:
                T._unlink_quiet(self.manual_display_locks_path)
                return
        os.makedirs(self.data_dir, exist_ok=True)
        payload = json.dumps({'keys': clean_keys, 'rawDirty': eff_dirty}, ensure_ascii=False, indent=2).encode('utf-8')
        tmp = T.write_tmp(self.manual_display_locks_path, payload, fsync=False)
        try:
            T.replace_file_atomic(tmp, self.manual_display_locks_path)
        except BaseException:
            T._unlink_quiet(tmp)
            raise

    # ---- 账号 ----
    def has_accounts(self):
        return os.path.exists(self.accounts_path)

    def load_accounts(self, strict=False):
        if not os.path.exists(self.accounts_path):
            return []
        try:
            with open(self.accounts_path, encoding='utf-8') as f:
                rows = json.load(f)
        except (OSError, ValueError) as e:
            if strict:
                raise ValueError('accounts_corrupt:账号配置文件损坏或不可读，拒绝覆盖写入') from e
            return []
        if not isinstance(rows, list):
            if strict:
                raise ValueError('accounts_corrupt:账号配置文件格式异常，拒绝覆盖写入')
            return []
        return rows

    def save_accounts(self, accounts):
        import tempfile
        parent = os.path.dirname(self.accounts_path) or '.'
        os.makedirs(parent, exist_ok=True)
        fd, tmp = tempfile.mkstemp(dir=parent, suffix='.tmp')
        try:
            with os.fdopen(fd, 'w', encoding='utf-8') as f:
                json.dump(accounts, f, ensure_ascii=False, indent=1)
                f.flush()
                os.fsync(f.fileno())
            os.chmod(tmp, 0o600)
            T.replace_file_atomic(tmp, self.accounts_path)
        except BaseException:
            T._unlink_quiet(tmp)
            raise

    # ---- 访问运营统计 ----
    def _count_analytics_lines(self):
        if not os.path.exists(self.analytics_path):
            return 0
        try:
            with open(self.analytics_path, 'rb') as f:
                return sum(1 for _ in f)
        except OSError:
            return 0

    def count_analytics_events(self):
        return self._analytics_line_count

    def append_analytics_event(self, row, max_lines=50_000, keep_lines=40_000):
        line = json.dumps(row, ensure_ascii=False) + '\n'
        os.makedirs(os.path.dirname(self.analytics_path) or '.', exist_ok=True)
        with open(self.analytics_path, 'a', encoding='utf-8') as f:
            f.write(line)
        self._analytics_line_count += 1
        if self._analytics_line_count > max_lines:
            try:
                with open(self.analytics_path, 'r', encoding='utf-8') as f:
                    lines = f.readlines()
            except OSError:
                return self._analytics_line_count
            if len(lines) <= max_lines:
                self._analytics_line_count = len(lines)
                return self._analytics_line_count
            kept = lines[-keep_lines:]
            tmp = T.write_tmp(self.analytics_path, ''.join(kept).encode('utf-8'), fsync=False)
            try:
                T.replace_file_atomic(tmp, self.analytics_path)
            except BaseException:
                T._unlink_quiet(tmp)
                raise
            self._analytics_line_count = len(kept)
        return self._analytics_line_count

    def replace_analytics_events(self, events):
        os.makedirs(os.path.dirname(self.analytics_path) or '.', exist_ok=True)
        payload = ''.join(json.dumps(ev, ensure_ascii=False) + '\n' for ev in events).encode('utf-8')
        tmp = T.write_tmp(self.analytics_path, payload)
        try:
            T.replace_file_atomic(tmp, self.analytics_path)
        except BaseException:
            T._unlink_quiet(tmp)
            raise
        self._analytics_line_count = len(events)

    def load_analytics_events(self):
        if not os.path.exists(self.analytics_path):
            return []
        try:
            with open(self.analytics_path, 'r', encoding='utf-8') as f:
                lines = f.readlines()
        except OSError:
            return []
        events = []
        for line in lines:
            line = line.strip()
            if not line:
                continue
            try:
                obj = json.loads(line)
            except ValueError:
                continue
            if isinstance(obj, dict) and obj.get('ts') and obj.get('type'):
                events.append(obj)
        return events


# ---------------- MySQL 存储（Scheme A） ----------------

_MYSQL_CONNECT_KW = ('host', 'port', 'user', 'password', 'charset', 'unix_socket')


def _needs_row_id_normalization(rows):
    seen = set()
    for r in (rows or ()):
        raw_id = r.get('行ID') or ''
        rid = raw_id.strip()
        if not rid or rid != raw_id or rid in seen:
            return True
        seen.add(rid)
    return False


def normalize_table_row_ids(table, rows):
    """确保表内每行的 行ID 非空、无首尾空白且表内唯一；缺失或重复时按最大号+1 统一补齐。"""
    seen_ids = set()
    missing_indices = []
    out = []
    for idx, r in enumerate(rows or ()):
        rc = dict(r)
        raw_id = rc.get('行ID') or ''
        rid = raw_id.strip()
        if rid != raw_id:
            rc['行ID'] = rid
        if not rid or rid in seen_ids:
            missing_indices.append(idx)
        else:
            seen_ids.add(rid)
        out.append(rc)
    if missing_indices:
        allocs = T.alloc_row_ids(table, out, len(missing_indices))
        for idx, rid in zip(missing_indices, allocs):
            out[idx]['行ID'] = rid
    return out


def _decode_csv_bytes_to_rows(table, data):
    """还原备份 CSV 字节为与 load_table 完全同口径的 (cols, rows)。"""
    text = None
    encs = ('utf-16', 'utf-8-sig', 'gb18030') if data[:2] in (b'\xff\xfe', b'\xfe\xff') else ('utf-8-sig', 'gb18030')
    for enc in encs:
        try:
            text = data.decode(enc)
            break
        except UnicodeDecodeError:
            continue
    if text is None:
        text = data.decode('utf-8-sig', errors='replace')
    reader = csv.reader(io.StringIO(text))
    raw_rows = list(reader)
    schema = list(T.schema_of(table)['columns'])
    if not raw_rows:
        return schema, []
    raw_header = list(raw_rows[0])
    raw_dicts = []
    for line in raw_rows[1:]:
        if not any(cell.strip() for cell in line):
            continue
        raw = {}
        for i, c in enumerate(raw_header):
            raw[c] = line[i] if i < len(line) else ''
        if len(line) > len(raw_header) and raw_header:
            raw[raw_header[-1]] = raw.get(raw_header[-1], '') + ',' + ','.join(line[len(raw_header):])
        raw_dicts.append(raw)
    if table == '对比品牌配置' and '品牌顺序' in raw_header and '品牌' not in raw_header:
        raw_dicts = T.expand_legacy_brand_order_rows(raw_dicts)
    rename = T.column_renames(table)
    out = []
    for row in raw_dicts:
        norm = {c: '' for c in schema}
        for k, v in row.items():
            mapped = rename.get(k, k)
            if mapped in norm:
                norm[mapped] = v
        if table == '链接运营表':
            url = (norm.get('链接') or '').strip()
            if url and not url.lower().startswith(('http://', 'https://')):
                picked = ''
                for i in range(2, 13):
                    cand = (row.get(f'链接{i}') or '').strip()
                    if cand.lower().startswith(('http://', 'https://')):
                        picked = cand
                        break
                norm['链接'] = picked
            if norm.get('链接') and not (norm.get('链接来源') or '').strip():
                norm['链接来源'] = T.LINK_SOURCE_MANUAL
        out.append(norm)
    return schema, out


class MySqlStorage:
    mode = 'mysql'

    def __init__(self, config, data_dir=None, pymysql_mod=None, ensure_schema_on_init=True, dashboard_only=False):
        self.config = dict(config)
        self.data_dir = data_dir or os.path.join(HERE, 'data')
        self._pymysql = pymysql_mod
        self._lock = threading.RLock()
        self._conn = None
        self._schema_ready = False
        self._dashboard_only = bool(dashboard_only)
        self._row_orders = {}
        self._analytics_known_count = None
        self._pending_ops_identity_restore = _NO_OPS_IDENTITY_RESTORE
        self._last_health = {
            'ok': True,
            'storage': 'mysql',
            'target': public_target(self.config),
            'reconnected': False,
            'error': None,
            'checkedAt': None,
        }
        if ensure_schema_on_init:
            self.ensure_ready()

    @property
    def target_label(self):
        return public_target(self.config)

    @property
    def masked_url(self):
        return mask_db_url(self.config)

    def _driver(self):
        if self._pymysql is None:
            self._pymysql = _import_pymysql()
        return self._pymysql

    def _connect_params(self, include_db=True, connect_timeout=None):
        params = {
            'host': self.config.get('host') or '127.0.0.1',
            'port': int(self.config.get('port') or 3306),
            'user': self.config.get('user') or 'root',
            'password': self.config.get('password') or '',
            'charset': self.config.get('charset') or 'utf8mb4',
            'autocommit': False,
            'connect_timeout': int(connect_timeout) if connect_timeout is not None else 10,
            'read_timeout': 120,
            'write_timeout': 120,
        }
        if include_db:
            params['database'] = self.config['database']
        if self.config.get('unix_socket'):
            params['unix_socket'] = self.config['unix_socket']
        if self.config.get('ssl'):
            params['ssl'] = {}
        return params

    def _raw_connect(self, include_db=True, connect_timeout=None):
        drv = self._driver()
        try:
            return drv.connect(**self._connect_params(include_db=include_db, connect_timeout=connect_timeout))
        except Exception as e:
            raise _wrap_mysql_error(e) from e

    def last_health(self):
        return dict(self._last_health)

    def health_check(self, *, reconnect=True, timeout=3):
        """轻量健康检查（ping + SELECT 1）；断连时按需尝试自动重连并记录脱敏状态。"""
        now_iso = datetime.now().isoformat(timespec='seconds')
        with self._lock:
            reconnected = False
            conn = self._conn
            if conn is not None:
                try:
                    conn.ping(reconnect=False)
                    with conn.cursor() as cur:
                        cur.execute('SELECT 1')
                        cur.fetchone()
                    conn.commit()
                    self._last_health = {
                        'ok': True,
                        'storage': 'mysql',
                        'target': self.target_label,
                        'reconnected': False,
                        'error': None,
                        'checkedAt': now_iso,
                    }
                    return dict(self._last_health)
                except Exception as first_err:
                    try:
                        conn.close()
                    except Exception:
                        pass
                    self._conn = None
                    if not reconnect:
                        err_msg = str(_wrap_mysql_error(first_err))[:200]
                        self._last_health = {
                            'ok': False,
                            'storage': 'mysql',
                            'target': self.target_label,
                            'reconnected': False,
                            'error': err_msg,
                            'checkedAt': now_iso,
                        }
                        return dict(self._last_health)
                    reconnected = True
            elif not reconnect:
                self._last_health = {
                    'ok': False,
                    'storage': 'mysql',
                    'target': self.target_label,
                    'reconnected': False,
                    'error': 'MySQL 连接未建立',
                    'checkedAt': now_iso,
                }
                return dict(self._last_health)

            try:
                new_conn = self._raw_connect(include_db=True, connect_timeout=timeout)
                with new_conn.cursor() as cur:
                    cur.execute('SELECT 1')
                    cur.fetchone()
                new_conn.commit()
                self._conn = new_conn
                self._last_health = {
                    'ok': True,
                    'storage': 'mysql',
                    'target': self.target_label,
                    'reconnected': reconnected,
                    'error': None,
                    'checkedAt': now_iso,
                }
                return dict(self._last_health)
            except Exception as e:
                err_msg = str(_wrap_mysql_error(e))[:200]
                self._last_health = {
                    'ok': False,
                    'storage': 'mysql',
                    'target': self.target_label,
                    'reconnected': False,
                    'error': err_msg,
                    'checkedAt': now_iso,
                }
                return dict(self._last_health)

    def _get_conn_locked(self):
        if self._conn is not None:
            try:
                self._conn.ping(reconnect=False)
                return self._conn
            except Exception:
                try:
                    self._conn.close()
                except Exception:
                    pass
                self._conn = None
        self._conn = self._raw_connect(include_db=True)
        return self._conn

    def close(self):
        with self._lock:
            if self._conn is not None:
                try:
                    self._conn.close()
                except Exception:
                    pass
                self._conn = None

    def ensure_database(self):
        """确保目标数据库存在（UTF8MB4）。迁移 init / cli 可调用。"""
        qdb = _safe_ident(self.config['database'], '数据库名')
        conn = self._raw_connect(include_db=False)
        try:
            with conn.cursor() as cur:
                cur.execute(
                    f'CREATE DATABASE IF NOT EXISTS {qdb} DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci'
                )
            conn.commit()
        finally:
            conn.close()

    def _upgrade_table_columns_v2_locked(self, cur, specs):
        """平滑升级存量 V1 MySQL 表结构至 V2（自动补齐新增列、迁移 network_mode/material、互换 PC 配置1/2）。"""
        for spec in specs:
            sql_tbl = spec['table']
            cur.execute(f'SHOW COLUMNS FROM `{sql_tbl}`')
            existing = {row[0] for row in cur.fetchall()}
            was_v1 = ('config_5' not in existing) and ('main_config_5' not in existing)
            prev_sql_col = None
            for cn_name, sql_col, col_type in spec['columns']:
                if sql_col not in existing:
                    cmt = _sql_comment(cn_name)
                    if col_type.upper() in ('TEXT', 'MEDIUMTEXT', 'LONGTEXT'):
                        cdef = f"`{sql_col}` {col_type} NULL COMMENT '{cmt}'"
                    else:
                        cdef = f"`{sql_col}` {col_type} NOT NULL DEFAULT '' COMMENT '{cmt}'"
                    pos = f' AFTER `{prev_sql_col}`' if prev_sql_col and prev_sql_col in existing else ''
                    cur.execute(f'ALTER TABLE `{sql_tbl}` ADD COLUMN {cdef}{pos}')
                    existing.add(sql_col)
                prev_sql_col = sql_col
            if 'network_mode' in existing and 'config_3' in existing:
                cur.execute(
                    f"UPDATE `{sql_tbl}` SET `config_3` = `network_mode` "
                    f"WHERE `config_3` = '' AND `network_mode` <> ''"
                )
                cur.execute(f'ALTER TABLE `{sql_tbl}` DROP COLUMN `network_mode`')
                existing.discard('network_mode')
            if 'material' in existing and 'config_4' in existing:
                cur.execute(
                    f"UPDATE `{sql_tbl}` SET `config_4` = `material` "
                    f"WHERE `config_4` = '' AND `material` <> ''"
                )
                cur.execute(f'ALTER TABLE `{sql_tbl}` DROP COLUMN `material`')
                existing.discard('material')
            if was_v1 and 'industry' in existing:
                for pfx in ('', 'main_', 'comp_'):
                    c1, c2 = f'{pfx}config_1', f'{pfx}config_2'
                    if c1 in existing and c2 in existing:
                        cur.execute(
                            f"UPDATE `{sql_tbl}` "
                            f"SET `{c1}` = (@tmp := `{c1}`), `{c1}` = `{c2}`, `{c2}` = @tmp "
                            f"WHERE `industry` = 'PC' AND (`{c1}` <> '' OR `{c2}` <> '')"
                        )

    def ensure_schema(self):
        """幂等创建 12 张业务表、6 张系统表与 10 张洁净看板表（dashboard_only 时只建洁净看板表+账号/访问表）。"""
        with self._lock:
            conn = self._get_conn_locked()
            try:
                with conn.cursor() as cur:
                    if self._dashboard_only:
                        for stmt in generate_dashboard_ddl_statements():
                            cur.execute(stmt)
                        self._upgrade_table_columns_v2_locked(cur, list(MYSQL_DASHBOARD_TABLE_MAP.values()))
                    else:
                        for stmt in generate_ddl_statements(include_dashboard=True):
                            cur.execute(stmt)
                        all_specs = (
                            list(MYSQL_TABLE_MAP.values())
                            + [MYSQL_WORK_DASHBOARD_PRICE_SPEC]
                            + list(MYSQL_DASHBOARD_TABLE_MAP.values())
                        )
                        self._upgrade_table_columns_v2_locked(cur, all_specs)
                        # 平滑升级旧版 pl_backup_blobs（无 part_no 列时补加并重建联合主键）
                        cur.execute("SHOW COLUMNS FROM `pl_backup_blobs` LIKE 'part_no'")
                        if cur.fetchone() is None:
                            cur.execute(
                                'ALTER TABLE `pl_backup_blobs` '
                                'ADD COLUMN `part_no` INT NOT NULL DEFAULT 0 AFTER `table_name`, '
                                'DROP PRIMARY KEY, '
                                'ADD PRIMARY KEY (`backup_id`, `table_name`, `part_no`)'
                            )
                        now = datetime.now().isoformat(timespec='seconds')
                        cur.execute(
                            'INSERT INTO `pl_kv_store` (`k`, `v`, `updated_at`) VALUES (%s, %s, %s) '
                            'ON DUPLICATE KEY UPDATE `v` = VALUES(`v`), `updated_at` = VALUES(`updated_at`)',
                            ('schema_version', SCHEMA_VERSION, now),
                        )
                conn.commit()
                self._schema_ready = True
            except BaseException:
                try:
                    conn.rollback()
                except Exception:
                    pass
                raise

    def ensure_dashboard_schema(self):
        """确保 10 张洁净看板物理表及发布元数据表存在。"""
        with self._lock:
            conn = self._get_conn_locked()
            try:
                with conn.cursor() as cur:
                    for stmt in generate_dashboard_ddl_statements():
                        cur.execute(stmt)
                    self._upgrade_table_columns_v2_locked(cur, list(MYSQL_DASHBOARD_TABLE_MAP.values()))
                conn.commit()
            except BaseException:
                try:
                    conn.rollback()
                except Exception:
                    pass
                raise

    def ensure_ready(self):
        with self._lock:
            if self._schema_ready:
                return
            self.ensure_schema()

    def _begin_tx_locked(self):
        """开启事务：仅在 BEGIN 之前遇到 MySQL 断连（2006/2013）时丢弃死连接并重连一次；绝不在事务中途盲重试。"""
        for attempt in range(2):
            conn = self._get_conn_locked()
            try:
                conn.begin()
                return conn
            except Exception as e:
                if _mysql_is_disconnect(e):
                    self.close()
                    if attempt == 0:
                        continue
                raise
        return self._get_conn_locked()

    def _abort_tx_locked(self, conn, err):
        """事务失败收尾：断连错误直接关闭死连接防脏 socket 残留，其余错误执行 rollback；返回 rollback 是否成功。"""
        if _mysql_is_disconnect(err):
            self.close()
            return False
        try:
            conn.rollback()
            return True
        except Exception:
            self.close()
            return False

    def _run_read(self, fn):
        with self._lock:
            self.ensure_ready()
            last_err = None
            for attempt in range(2):
                conn = self._get_conn_locked()
                try:
                    res = fn(conn)
                    conn.commit()  # 结束只读事务快照，确保后续读可见最新已提交数据
                    return res
                except Exception as e:
                    last_err = _wrap_mysql_error(e)
                    if attempt == 0 and _mysql_is_disconnect(e):
                        self.close()
                        continue
                    if _mysql_is_disconnect(e):
                        self.close()
                    raise last_err from e
            raise last_err

    # ---- 业务表 ----

    def has_work_dashboard_price(self):
        """判断工作层是否存在直接维护的 28 列「看板价格表」（与正式发布层 pl_dashboard_price 完全隔离）。"""
        flag = self._kv_get('work_dashboard_explicit')
        if flag is True:
            return True
        if flag is False:
            return False

        def _do(conn):
            with conn.cursor() as cur:
                cur.execute('SELECT 1 FROM `pl_work_dashboard_price` LIMIT 1')
                return cur.fetchone() is not None

        return bool(self._run_read(_do))

    def clear_work_dashboard_price(self):
        """清空工作层 pl_work_dashboard_price 并将 work_dashboard_explicit 复位为 False（回归 from-raw 模式）。"""
        now = datetime.now().isoformat(timespec='seconds')
        with self._lock:
            self.ensure_ready()
            conn = self._begin_tx_locked()
            try:
                with conn.cursor() as cur:
                    cur.execute('DELETE FROM `pl_work_dashboard_price`')
                    cur.execute(
                        'INSERT INTO `pl_kv_store` (`k`, `v`, `updated_at`) VALUES (%s, %s, %s) '
                        'ON DUPLICATE KEY UPDATE `v` = VALUES(`v`), `updated_at` = VALUES(`updated_at`)',
                        ('work_dashboard_explicit', 'false', now),
                    )
                conn.commit()
                self._row_orders.pop(T.DASHBOARD_PRICE_TABLE, None)
            except BaseException as e:
                self._abort_tx_locked(conn, e)
                raise

    def load_table(self, table, *, rejects=None, line_nos=None, strict_abort=False):
        spec = _work_table_spec(table)
        sql_tbl = spec['table']
        cols = list(T.schema_of(table)['columns'])
        sql_cols = [sql_c for _, sql_c, _ in spec['columns']]
        select_cols = ', '.join(f'`{c}`' for c in sql_cols)

        def _do(conn):
            with conn.cursor() as cur:
                cur.execute(f'SELECT {select_cols}, `row_order` FROM `{sql_tbl}` ORDER BY `row_order` ASC, `row_id` ASC')
                db_rows = cur.fetchall()
            rows = []
            order_map = {}
            for rec in db_rows:
                row = {}
                for i, cn in enumerate(cols):
                    v = rec[i]
                    row[cn] = '' if v is None else str(v)
                rid = row.get('行ID') or ''
                if rid:
                    order_map[rid] = int(rec[-1] or 0)
                rows.append(row)
            self._row_orders[table] = order_map
            return cols, T.name_product_rows(rows) if table == '产品树' else rows

        return self._run_read(_do)

    @staticmethod
    def _row_tuple(spec, cols, row, order_val):
        vals = []
        for cn, sql_c, _ in spec['columns']:
            v = row.get(cn, '')
            vals.append('' if v is None else str(v))
        if spec.get('has_unit_key'):
            vals.append(T.dashboard_unit_hash(row))
        vals.append(int(order_val))
        return tuple(vals)

    @staticmethod
    def _row_differs(cols, a, b):
        for c in cols:
            if (a.get(c) or '') != (b.get(c) or ''):
                return True
        return False

    def _can_smart_diff(self, table, old_rows, new_rows):
        if _work_table_spec(table).get('has_unit_key'):
            return False
        if old_rows is None or len(old_rows) <= 2000 or not new_rows:
            return False
        old_ids = [(r.get('行ID') or '').strip() for r in old_rows]
        new_ids = [(r.get('行ID') or '').strip() for r in new_rows]
        if any(not x for x in old_ids) or any(not x for x in new_ids):
            return False
        if len(set(old_ids)) != len(old_ids) or len(set(new_ids)) != len(new_ids):
            return False
        old_set = set(old_ids)
        new_set = set(new_ids)
        # 确保保留下来的旧行顺序未被重排，且所有新增行严格位于末尾（防止备份恢复中间插入行时 row_order 被错放到末尾）
        surviving_old = [x for x in old_ids if x in new_set]
        surviving_new = [x for x in new_ids if x in old_set]
        if surviving_old != surviving_new:
            return False
        if new_ids[:len(surviving_new)] != surviving_new:
            return False
        # 必须知道每个保留旧行的 row_order
        order_map = self._row_orders.get(table) or {}
        if any(x not in order_map for x in surviving_old):
            return False
        return True

    def commit_tables(self, staged, prev_tables=None, ops_target_identity=None):
        """将 staged 中的所有表与可选运营身份在同一个 MySQL ACID 事务内原子提交。"""
        if ops_target_identity is not None and not isinstance(ops_target_identity, dict):
            raise ValueError('运营目标身份必须是 JSON 对象')
        identity_doc = (
            ops_target_identity if ops_target_identity is not None
            else self._pending_ops_identity_restore
        )
        normalized = {}
        for name, payload in staged.items():
            if isinstance(payload, bytes):
                cols, rows = _decode_csv_bytes_to_rows(name, payload)
                rows = normalize_table_row_ids(name, rows)
            else:
                cols = list(payload[0])
                src_list = payload[1]
                rows = normalize_table_row_ids(name, src_list)
                if isinstance(src_list, list) and _needs_row_id_normalization(src_list):
                    src_list[:] = [dict(r) for r in rows]
            normalized[name] = (cols, rows)

        with self._lock:
            self.ensure_ready()
            conn = self._begin_tx_locked()
            new_order_maps = {}
            try:
                with conn.cursor() as cur:
                    for name, (cols, rows) in normalized.items():
                        spec = _work_table_spec(name)
                        sql_tbl = spec['table']
                        schema_cols = [cn for cn, _, _ in spec['columns']]
                        sql_cols = [sql_c for _, sql_c, _ in spec['columns']]
                        if spec.get('has_unit_key'):
                            sql_cols.append('unit_key')
                        sql_cols.append('row_order')
                        col_list_sql = ', '.join(f'`{c}`' for c in sql_cols)
                        placeholders = ', '.join(['%s'] * len(sql_cols))
                        insert_sql = f'INSERT INTO `{sql_tbl}` ({col_list_sql}) VALUES ({placeholders})'

                        old_rows = prev_tables.get(name) if isinstance(prev_tables, dict) else None
                        used_diff = False
                        if self._can_smart_diff(name, old_rows, rows):
                            old_by_id = {r['行ID'].strip(): r for r in old_rows}
                            new_by_id = {r['行ID'].strip(): r for r in rows}
                            deleted_ids = [rid for rid in old_by_id if rid not in new_by_id]
                            added_rows = [r for r in rows if r['行ID'].strip() not in old_by_id]
                            modified_rows = [
                                r for r in rows
                                if r['行ID'].strip() in old_by_id
                                and self._row_differs(schema_cols, r, old_by_id[r['行ID'].strip()])
                            ]
                            ratio = (len(deleted_ids) + len(added_rows) + len(modified_rows)) / max(len(old_rows), 1)
                            if ratio <= 0.30:
                                used_diff = True
                                order_map = dict(self._row_orders.get(name) or {})
                                max_order = max(order_map.values(), default=-1)
                                # 1) 删除
                                for off in range(0, len(deleted_ids), 1000):
                                    chunk = deleted_ids[off:off + 1000]
                                    ph = ', '.join(['%s'] * len(chunk))
                                    cur.execute(f'DELETE FROM `{sql_tbl}` WHERE `row_id` IN ({ph})', chunk)
                                    for rid in chunk:
                                        order_map.pop(rid, None)
                                # 2) 插入 / 更新变更行（保证顺序不变）
                                upsert_sql = (
                                    insert_sql + ' ON DUPLICATE KEY UPDATE '
                                    + ', '.join(f'`{c}` = VALUES(`{c}`)' for c in sql_cols if c != 'row_id')
                                )
                                params = []
                                for r in modified_rows:
                                    rid = r['行ID'].strip()
                                    params.append(self._row_tuple(spec, schema_cols, r, order_map[rid]))
                                for r in added_rows:
                                    rid = r['行ID'].strip()
                                    max_order += 1
                                    order_map[rid] = max_order
                                    params.append(self._row_tuple(spec, schema_cols, r, max_order))
                                for off in range(0, len(params), 1000):
                                    cur.executemany(upsert_sql, params[off:off + 1000])
                                new_order_maps[name] = order_map

                        if not used_diff:
                            # 严格禁止 TRUNCATE TABLE（会隐式提交破坏跨表事务原子性）
                            cur.execute(f'DELETE FROM `{sql_tbl}`')
                            order_map = {}
                            batch = []
                            for idx, r in enumerate(rows):
                                rid = (r.get('行ID') or '').strip()
                                if rid:
                                    order_map[rid] = idx
                                batch.append(self._row_tuple(spec, schema_cols, r, idx))
                                if len(batch) >= 1000:
                                    cur.executemany(insert_sql, batch)
                                    batch.clear()
                            if batch:
                                cur.executemany(insert_sql, batch)
                            new_order_maps[name] = order_map
                    if T.DASHBOARD_PRICE_TABLE in normalized:
                        now_kv = datetime.now().isoformat(timespec='seconds')
                        cur.execute(
                            'INSERT INTO `pl_kv_store` (`k`, `v`, `updated_at`) VALUES (%s, %s, %s) '
                            'ON DUPLICATE KEY UPDATE `v` = VALUES(`v`), `updated_at` = VALUES(`updated_at`)',
                            ('work_dashboard_explicit', 'true', now_kv),
                        )
                    if identity_doc is not _NO_OPS_IDENTITY_RESTORE:
                        now_kv = datetime.now().isoformat(timespec='seconds')
                        cur.execute(
                            'INSERT INTO `pl_kv_store` (`k`, `v`, `updated_at`) VALUES (%s, %s, %s) '
                            'ON DUPLICATE KEY UPDATE `v` = VALUES(`v`), `updated_at` = VALUES(`updated_at`)',
                            ('ops_target_identity', json.dumps(identity_doc, ensure_ascii=False), now_kv),
                        )
                conn.commit()
                self._pending_ops_identity_restore = _NO_OPS_IDENTITY_RESTORE
                self._row_orders.update(new_order_maps)
            except BaseException as e:
                self._pending_ops_identity_restore = _NO_OPS_IDENTITY_RESTORE
                rollback_ok = self._abort_tx_locked(conn, e)
                if not isinstance(e, Exception):
                    raise
                e = _wrap_mysql_error(e)
                cause = f'MySQL {type(e).__name__}: {str(e)[:140]}'
                raise TableCommitError([], list(staged.keys()), cause, reload_needed=(not rollback_ok)) from e

    def commit_dashboard_tables(self, dashboard_tables, manifest, skip_tables=None):
        """单 ACID 事务写入 10 张洁净看板表（pl_dashboard_*）与发布元数据表（pl_dashboard_publish_meta）。"""
        skip_set = set(skip_tables or ())
        with self._lock:
            self.ensure_dashboard_schema()
            conn = self._begin_tx_locked()
            try:
                with conn.cursor() as cur:
                    for name, spec in MYSQL_DASHBOARD_TABLE_MAP.items():
                        if name in skip_set:
                            continue
                        sql_tbl = spec['table']
                        rows = normalize_table_row_ids(name, list((dashboard_tables or {}).get(name) or []))
                        sql_cols = [sql_c for _, sql_c, _ in spec['columns']]
                        if spec.get('has_unit_key'):
                            sql_cols.append('unit_key')
                        sql_cols.append('row_order')
                        col_list_sql = ', '.join(f'`{c}`' for c in sql_cols)
                        placeholders = ', '.join(['%s'] * len(sql_cols))
                        insert_sql = f'INSERT INTO `{sql_tbl}` ({col_list_sql}) VALUES ({placeholders})'

                        cur.execute(f'DELETE FROM `{sql_tbl}`')
                        batch = []
                        for idx, row_copy in enumerate(rows):
                            vals = ['' if row_copy.get(cn) is None else str(row_copy.get(cn)) for cn, _, _ in spec['columns']]
                            if spec.get('has_unit_key'):
                                vals.append(T.dashboard_unit_hash(row_copy))
                            vals.append(idx)
                            batch.append(tuple(vals))
                            if len(batch) >= 1000:
                                cur.executemany(insert_sql, batch)
                                batch.clear()
                        if batch:
                            cur.executemany(insert_sql, batch)

                    cur.execute(
                        'INSERT INTO `pl_dashboard_publish_meta` '
                        '(`id`, `publish_version`, `published_at`, `operator`, `work_tables_version`, `dashboard_tables_version`, `stats_json`) '
                        'VALUES (1, %s, %s, %s, %s, %s, %s) '
                        'ON DUPLICATE KEY UPDATE '
                        '`publish_version` = VALUES(`publish_version`), '
                        '`published_at` = VALUES(`published_at`), '
                        '`operator` = VALUES(`operator`), '
                        '`work_tables_version` = VALUES(`work_tables_version`), '
                        '`dashboard_tables_version` = VALUES(`dashboard_tables_version`), '
                        '`stats_json` = VALUES(`stats_json`)',
                        (
                            str(manifest.get('publishVersion') or ''),
                            str(manifest.get('publishedAt') or ''),
                            str(manifest.get('operator') or 'system'),
                            str(manifest.get('workTablesVersion') or ''),
                            str(manifest.get('dashboardTablesVersion') or ''),
                            json.dumps(manifest, ensure_ascii=False),
                        ),
                    )
                conn.commit()
            except BaseException as e:
                self._abort_tx_locked(conn, e)
                if not isinstance(e, Exception):
                    raise
                e = _wrap_mysql_error(e)
                raise TableCommitError([], list(MYSQL_DASHBOARD_TABLE_MAP.keys()), f'MySQL 发布看板表失败：{e}', reload_needed=False) from e

    def clear_dashboard_tables(self):
        """单 ACID 事务清空 10 张洁净看板表（pl_dashboard_*）与发布元数据表（pl_dashboard_publish_meta）。"""
        with self._lock:
            self.ensure_dashboard_schema()
            conn = self._begin_tx_locked()
            try:
                with conn.cursor() as cur:
                    for spec in MYSQL_DASHBOARD_TABLE_MAP.values():
                        cur.execute(f"DELETE FROM `{spec['table']}`")
                    cur.execute('DELETE FROM `pl_dashboard_publish_meta`')
                conn.commit()
            except BaseException as e:
                self._abort_tx_locked(conn, e)
                if not isinstance(e, Exception):
                    raise
                e = _wrap_mysql_error(e)
                raise TableCommitError([], list(MYSQL_DASHBOARD_TABLE_MAP.keys()), f'MySQL 清空看板发布层失败：{e}', reload_needed=False) from e

    def load_dashboard_publish_meta(self):
        def _do(conn):
            with conn.cursor() as cur:
                cur.execute(
                    'SELECT `publish_version`, `published_at`, `operator`, `work_tables_version`, `dashboard_tables_version`, `stats_json` '
                    'FROM `pl_dashboard_publish_meta` WHERE `id` = 1'
                )
                return cur.fetchone()

        row = self._run_read(_do)
        if not row:
            return None
        if row[5]:
            try:
                parsed = json.loads(row[5])
                if isinstance(parsed, dict):
                    return parsed
            except ValueError:
                pass
        return {
            'schemaMode': 'dashboard',
            'publishVersion': row[0] or '',
            'publishedAt': row[1] or '',
            'operator': row[2] or '',
            'workTablesVersion': row[3] or '',
            'dashboardTablesVersion': row[4] or '',
        }

    def load_dashboard_tables(self, *, rejects=None, line_nos_by_table=None):
        """读取 pl_dashboard_* 10 张洁净看板表；未发布时返回空表，绝不回退读取或折叠工作层 pl_price_main / pl_work_*。"""
        out = {}
        for name, spec in MYSQL_DASHBOARD_TABLE_MAP.items():
            sql_tbl = spec['table']
            cols = [cn for cn, _, _ in spec['columns']]
            select_cols = ', '.join(f'`{sql_c}`' for _, sql_c, _ in spec['columns'])

            def _do(conn, tbl=sql_tbl, sel=select_cols, cn_list=cols):
                with conn.cursor() as cur:
                    cur.execute(f'SELECT {sel} FROM `{tbl}` ORDER BY `row_order` ASC, `row_id` ASC')
                    db_rows = cur.fetchall()
                return [{cn: ('' if rec[i] is None else str(rec[i])) for i, cn in enumerate(cn_list)} for rec in db_rows]

            out[name] = self._run_read(_do)
        return out

    # ---- 备份 ----

    def create_backup(self, table_names, current_tables, reason, operator='system', row_counts=None, extra_meta=None):
        ts = datetime.now().strftime('%Y%m%d-%H%M%S')
        safe_reason = re.sub(r'[\\/:*?"<>|\s]+', '-', str(reason or ''))[:40] or 'backup'
        base = f'{ts}-{safe_reason}'
        now_iso = datetime.now().isoformat(timespec='seconds')
        manifest_tables = {}
        blobs = []
        chunk_size = 1024 * 1024  # 1 MB/块，单语句完全处于 MySQL 5.7 默认 4MB max_allowed_packet 安全水位内
        for name in table_names:
            if name not in T.ALL_STORE_TABLES:
                continue
            rows = (current_tables or {}).get(name) or []
            cols = list(T.schema_of(name)['columns'])
            csv_bytes = T.serialize_table(cols, rows).encode('utf-8-sig')
            gz = gzip.compress(csv_bytes, compresslevel=6)
            cnt = int(row_counts[name]) if (row_counts is not None and name in row_counts) else len(rows)
            manifest_tables[name] = cnt
            parts = [gz[i:i + chunk_size] for i in range(0, len(gz), chunk_size)] or [b'']
            for p_idx, chunk in enumerate(parts):
                blobs.append((name, p_idx, chunk))

        clean_extra = {}
        if extra_meta and isinstance(extra_meta, dict):
            clean_extra = {k: v for k, v in extra_meta.items() if k not in ('id', 'reason', 'operator', 'time', 'tables')}
        if '链接运营表' in table_names:
            identity_doc = self.load_ops_target_identity()
            if isinstance(identity_doc, dict):
                clean_extra.setdefault('opsTargetIdentity', identity_doc)
        else:
            clean_extra.pop('opsTargetIdentity', None)

        try:
            max_backups = max(5, int((os.environ.get('PRICLENS_MAX_BACKUPS') or os.environ.get('PRICELENS_MAX_BACKUPS') or '40').strip()))
        except ValueError:
            max_backups = 40

        with self._lock:
            self.ensure_ready()
            conn = self._begin_tx_locked()
            try:
                with conn.cursor() as cur:
                    n = 1
                    backup_id = base
                    while True:
                        cur.execute('SELECT 1 FROM `pl_backups` WHERE `backup_id` = %s', (backup_id,))
                        if cur.fetchone() is None:
                            break
                        n += 1
                        backup_id = f'{base}-{n}'
                    cur.execute(
                        'INSERT INTO `pl_backups` (`backup_id`, `reason`, `operator`, `created_at`, `tables_json`) '
                        'VALUES (%s, %s, %s, %s, %s)',
                        (backup_id, str(reason or '')[:250], str(operator or 'system')[:60], now_iso,
                         json.dumps(manifest_tables, ensure_ascii=False)),
                    )
                    for tname, p_idx, chunk in blobs:
                        cur.execute(
                            'INSERT INTO `pl_backup_blobs` (`backup_id`, `table_name`, `part_no`, `csv_gzip`) '
                            'VALUES (%s, %s, %s, %s)',
                            (backup_id, tname, p_idx, chunk),
                        )
                    if clean_extra:
                        cur.execute(
                            'INSERT INTO `pl_kv_store` (`k`, `v`, `updated_at`) VALUES (%s, %s, %s) '
                            'ON DUPLICATE KEY UPDATE `v` = VALUES(`v`), `updated_at` = VALUES(`updated_at`)',
                            (f'backup_meta:{backup_id}', json.dumps(clean_extra, ensure_ascii=False), now_iso),
                        )
                    cur.execute('SELECT `backup_id` FROM `pl_backups` ORDER BY `backup_id` DESC')
                    all_bids = [r[0] for r in cur.fetchall()]
                    if len(all_bids) > max_backups:
                        stale_bids = all_bids[max_backups:]
                        ph = ', '.join(['%s'] * len(stale_bids))
                        cur.execute(f'DELETE FROM `pl_backup_blobs` WHERE `backup_id` IN ({ph})', stale_bids)
                        cur.execute(f'DELETE FROM `pl_backups` WHERE `backup_id` IN ({ph})', stale_bids)
                        cur.execute(f'DELETE FROM `pl_kv_store` WHERE `k` IN ({ph})', [f'backup_meta:{b}' for b in stale_bids])
                conn.commit()
                return backup_id
            except BaseException as e:
                self._abort_tx_locked(conn, e)
                raise

    def list_backups(self):
        def _do(conn):
            with conn.cursor() as cur:
                cur.execute(
                    'SELECT `backup_id`, `reason`, `operator`, `created_at`, `tables_json` '
                    'FROM `pl_backups` ORDER BY `backup_id` DESC'
                )
                rows = cur.fetchall()
            out = []
            for bid, reason, op, created_at, tables_json in rows:
                try:
                    tbls = json.loads(tables_json) if tables_json else {}
                except ValueError:
                    tbls = {}
                out.append({
                    'id': bid,
                    'reason': reason or '',
                    'operator': op or '',
                    'time': created_at or '',
                    'tables': tbls,
                })
            return out

        return self._run_read(_do)

    def load_backup(self, backup_id):
        self._pending_ops_identity_restore = _NO_OPS_IDENTITY_RESTORE
        try:
            bid = '' if backup_id is None else str(backup_id)
            if not bid or bid in ('.', '..') or '/' in bid or '\\' in bid:
                raise KeyError(backup_id)

            def _do(conn):
                with conn.cursor() as cur:
                    cur.execute(
                        'SELECT `reason`, `operator`, `created_at`, `tables_json` FROM `pl_backups` WHERE `backup_id` = %s',
                        (bid,),
                    )
                    head = cur.fetchone()
                    if head is None:
                        raise KeyError(backup_id)
                    cur.execute(
                        'SELECT `table_name`, `csv_gzip` FROM `pl_backup_blobs` '
                        'WHERE `backup_id` = %s ORDER BY `table_name` ASC, `part_no` ASC',
                        (bid,),
                    )
                    blob_rows = cur.fetchall()
                    cur.execute('SELECT `v` FROM `pl_kv_store` WHERE `k` = %s', (f'backup_meta:{bid}',))
                    meta_row = cur.fetchone()
                return head, blob_rows, (meta_row[0] if meta_row else None)

            head, blob_rows, extra_raw = self._run_read(_do)
            try:
                tbl_meta = json.loads(head[3]) if head[3] else {}
            except ValueError:
                tbl_meta = {}
            manifest = {'reason': head[0] or '', 'operator': head[1] or '', 'time': head[2] or '', 'tables': tbl_meta}
            if extra_raw:
                try:
                    parsed_extra = json.loads(extra_raw)
                    if isinstance(parsed_extra, dict):
                        for k, v in parsed_extra.items():
                            if k not in ('id', 'reason', 'operator', 'time', 'tables'):
                                manifest[k] = v
                except ValueError:
                    pass
            grouped_chunks = {}
            for tname, gz_chunk in blob_rows:
                if tname in T.ALL_STORE_TABLES and gz_chunk is not None:
                    grouped_chunks.setdefault(tname, []).append(bytes(gz_chunk))
            staged = {tname: gzip.decompress(b''.join(parts)) for tname, parts in grouped_chunks.items()}
            if not staged:
                raise ValueError('该备份里没有可恢复的数据表')
            identity_doc = manifest.get('opsTargetIdentity')
            self._pending_ops_identity_restore = (
                identity_doc if '链接运营表' in staged and isinstance(identity_doc, dict) else _NO_OPS_IDENTITY_RESTORE
            )
            return manifest, staged
        except BaseException:
            self._pending_ops_identity_restore = _NO_OPS_IDENTITY_RESTORE
            raise

    # ---- KV 与 清洁日志 ----

    def _kv_get(self, key):
        def _do(conn):
            with conn.cursor() as cur:
                cur.execute('SELECT `v` FROM `pl_kv_store` WHERE `k` = %s', (key,))
                row = cur.fetchone()
            return row[0] if row else None

        raw = self._run_read(_do)
        if raw is None or raw == '':
            return None
        try:
            return json.loads(raw)
        except ValueError:
            return None

    def _kv_set(self, key, obj):
        payload = json.dumps(obj, ensure_ascii=False)
        now = datetime.now().isoformat(timespec='seconds')
        with self._lock:
            self.ensure_ready()
            conn = self._begin_tx_locked()
            try:
                with conn.cursor() as cur:
                    cur.execute(
                        'INSERT INTO `pl_kv_store` (`k`, `v`, `updated_at`) VALUES (%s, %s, %s) '
                        'ON DUPLICATE KEY UPDATE `v` = VALUES(`v`), `updated_at` = VALUES(`updated_at`)',
                        (key, payload, now),
                    )
                conn.commit()
            except BaseException as e:
                self._abort_tx_locked(conn, e)
                if not isinstance(e, Exception):
                    raise
                raise _wrap_mysql_error(e) from e

    def load_ops_target_identity(self):
        doc = self._kv_get('ops_target_identity')
        return doc if isinstance(doc, dict) else None

    def save_ops_target_identity(self, doc):
        if not isinstance(doc, dict):
            raise ValueError('运营目标身份必须是 JSON 对象')
        self._kv_set('ops_target_identity', doc)

    def clear_ops_target_identity_restore(self):
        self._pending_ops_identity_restore = _NO_OPS_IDENTITY_RESTORE

    def load_clean_config(self):
        return self._kv_get('clean_config')

    def save_clean_config(self, cfg):
        self._kv_set('clean_config', cfg)

    def load_raw_aliases(self):
        return self._kv_get('raw_aliases')

    def save_raw_aliases(self, cur):
        self._kv_set('raw_aliases', cur)

    def load_import_review_batches(self):
        val = self._kv_get('import_review_batches')
        return list(val) if isinstance(val, list) else []

    def save_import_review_batches(self, items):
        self._kv_set('import_review_batches', list(items))

    def load_spec_governance(self):
        val = self._kv_get('spec_governance')
        return val if isinstance(val, dict) else None

    def save_spec_governance(self, doc):
        self._kv_set('spec_governance', doc)

    def load_manual_display_locks(self):
        val = self._kv_get('manual_display_locks')
        if not isinstance(val, dict):
            return None
        keys = sorted({str(x) for x in (val.get('keys') or ()) if x}) if isinstance(val.get('keys'), list) else []
        out = {'keys': keys}
        if 'rawDirty' in val:
            out['rawDirty'] = bool(val['rawDirty'])
        return out

    def save_manual_display_locks(self, doc):
        clean_keys = sorted({str(x) for x in ((doc or {}).get('keys') or ()) if x}) if isinstance(doc, dict) else []
        eff_dirty = bool((doc or {}).get('rawDirty', False)) if isinstance(doc, dict) else False
        self._kv_set('manual_display_locks', {'keys': clean_keys, 'rawDirty': eff_dirty})

    def load_clean_log(self):
        def _do(conn):
            with conn.cursor() as cur:
                cur.execute(
                    'SELECT `logged_at`, `operator`, `issue_id`, `issue_type`, `action`, `row_id`, `changes_text`, `note` '
                    'FROM `pl_clean_log` ORDER BY `id` ASC'
                )
                rows = cur.fetchall()
            out = []
            for r in rows:
                out.append({
                    '时间': r[0] or '',
                    '操作者': r[1] or '',
                    '问题ID': r[2] or '',
                    '类型': r[3] or '',
                    '动作': r[4] or '',
                    '行ID': r[5] or '',
                    '改动': r[6] or '',
                    '备注': r[7] or '',
                })
            return out

        return self._run_read(_do)

    def append_clean_log(self, entry):
        self.append_clean_logs([entry])

    def append_clean_logs(self, entries):
        if not entries:
            return
        with self._lock:
            self.ensure_ready()
            conn = self._begin_tx_locked()
            try:
                rows = [
                    (
                        str(entry.get('时间') or '')[:32],
                        str(entry.get('操作者') or '')[:64],
                        str(entry.get('问题ID') or '')[:128],
                        str(entry.get('类型') or '')[:64],
                        str(entry.get('动作') or '')[:32],
                        str(entry.get('行ID') or '')[:32],
                        str(entry.get('改动') or ''),
                        str(entry.get('备注') or ''),
                    )
                    for entry in entries
                ]
                with conn.cursor() as cur:
                    for off in range(0, len(rows), 1000):
                        cur.executemany(
                            'INSERT INTO `pl_clean_log` '
                            '(`logged_at`, `operator`, `issue_id`, `issue_type`, `action`, `row_id`, `changes_text`, `note`) '
                            'VALUES (%s, %s, %s, %s, %s, %s, %s, %s)',
                            rows[off:off + 1000],
                        )
                conn.commit()
            except BaseException as e:
                self._abort_tx_locked(conn, e)
                raise

    def replace_clean_log(self, entries):
        with self._lock:
            self.ensure_ready()
            conn = self._begin_tx_locked()
            try:
                with conn.cursor() as cur:
                    cur.execute('DELETE FROM `pl_clean_log`')
                    if entries:
                        rows = [
                            (
                                str(e.get('时间') or '')[:32],
                                str(e.get('操作者') or '')[:64],
                                str(e.get('问题ID') or '')[:128],
                                str(e.get('类型') or '')[:64],
                                str(e.get('动作') or '')[:32],
                                str(e.get('行ID') or '')[:32],
                                str(e.get('改动') or ''),
                                str(e.get('备注') or ''),
                            )
                            for e in entries
                        ]
                        for off in range(0, len(rows), 1000):
                            cur.executemany(
                                'INSERT INTO `pl_clean_log` '
                                '(`logged_at`, `operator`, `issue_id`, `issue_type`, `action`, `row_id`, `changes_text`, `note`) '
                                'VALUES (%s, %s, %s, %s, %s, %s, %s, %s)',
                                rows[off:off + 1000],
                            )
                conn.commit()
            except BaseException as e:
                self._abort_tx_locked(conn, e)
                raise

    # ---- 账号 ----

    def has_accounts(self):
        def _do(conn):
            with conn.cursor() as cur:
                cur.execute('SELECT COUNT(*) FROM `pl_accounts`')
                return int(cur.fetchone()[0]) > 0

        return self._run_read(_do)

    def load_accounts(self, strict=False):
        def _do(conn):
            with conn.cursor() as cur:
                cur.execute(
                    'SELECT `username`, `salt`, `password_hash`, `role`, `display_name`, '
                    '`disabled`, `must_change_password`, `created_at`, `last_login_at` '
                    'FROM `pl_accounts` ORDER BY `sort_order` ASC, `username` ASC'
                )
                return cur.fetchall()

        rows = self._run_read(_do)
        return [
            {
                'username': r[0],
                'salt': r[1],
                'hash': r[2],
                'role': r[3],
                'displayName': r[4] or '',
                'disabled': bool(r[5]),
                'mustChangePassword': bool(r[6]),
                'createdAt': r[7] or '',
                'lastLoginAt': r[8] if r[8] else None,
            }
            for r in rows
        ]

    def save_accounts(self, accounts):
        with self._lock:
            self.ensure_ready()
            conn = self._begin_tx_locked()
            try:
                with conn.cursor() as cur:
                    cur.execute('DELETE FROM `pl_accounts`')
                    if accounts:
                        cur.executemany(
                            'INSERT INTO `pl_accounts` '
                            '(`username`, `salt`, `password_hash`, `role`, `display_name`, '
                            '`disabled`, `must_change_password`, `created_at`, `last_login_at`, `sort_order`) '
                            'VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s)',
                            [
                                (
                                    a['username'],
                                    a['salt'],
                                    a['hash'],
                                    a['role'],
                                    a.get('displayName') or '',
                                    1 if a.get('disabled') else 0,
                                    1 if a.get('mustChangePassword') else 0,
                                    a.get('createdAt') or '',
                                    a.get('lastLoginAt') or None,
                                    idx,
                                )
                                for idx, a in enumerate(accounts)
                            ],
                        )
                conn.commit()
            except BaseException as e:
                self._abort_tx_locked(conn, e)
                raise

    # ---- 访问运营统计 ----

    def count_analytics_events(self):
        def _do(conn):
            with conn.cursor() as cur:
                cur.execute('SELECT COUNT(*) FROM `pl_analytics_events`')
                row_cnt = cur.fetchone()
                return int(row_cnt[0]) if row_cnt else 0

        cnt = self._run_read(_do)
        self._analytics_known_count = cnt
        return cnt

    def append_analytics_event(self, row, max_lines=50_000, keep_lines=40_000):
        with self._lock:
            self.ensure_ready()
            conn = self._begin_tx_locked()
            try:
                with conn.cursor() as cur:
                    cur.execute(
                        'INSERT INTO `pl_analytics_events` '
                        '(`ts`, `event_type`, `username`, `role`, `ip`, `page`, `section`, `country`, `industry`, `detail`, `ua`) '
                        'VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)',
                        (
                            str(row.get('ts') or '')[:32],
                            str(row.get('type') or '')[:32],
                            str(row.get('user') or '')[:64],
                            str(row.get('role') or '')[:32],
                            str(row.get('ip') or '')[:64],
                            str(row.get('page') or '')[:64],
                            str(row.get('section') or '')[:64],
                            str(row.get('country') or '')[:32],
                            str(row.get('industry') or '')[:32],
                            str(row.get('detail') or ''),
                            str(row.get('ua') or '')[:250],
                        ),
                    )
                    known = getattr(self, '_analytics_known_count', None)
                    if isinstance(known, int):
                        known += 1
                        self._analytics_known_count = known
                    writes = getattr(self, '_analytics_writes_since_trim', 0) + 1
                    self._analytics_writes_since_trim = writes
                    if known is None or known > max_lines or writes >= 200:
                        self._analytics_writes_since_trim = 0
                        cur.execute('SELECT COUNT(*) FROM `pl_analytics_events`')
                        row_cnt = cur.fetchone()
                        cnt = int(row_cnt[0]) if row_cnt else 0
                        if cnt > max_lines:
                            to_del = max(0, cnt - keep_lines)
                            if to_del > 0:
                                cur.execute('DELETE FROM `pl_analytics_events` ORDER BY `id` ASC LIMIT %s', (to_del,))
                                rc = getattr(cur, 'rowcount', None)
                                deleted = rc if (isinstance(rc, int) and rc >= 0) else to_del
                                cnt = max(0, cnt - deleted)
                        self._analytics_known_count = cnt
                conn.commit()
                return self._analytics_known_count
            except BaseException as e:
                self._analytics_known_count = None
                self._abort_tx_locked(conn, e)
                raise

    def replace_analytics_events(self, events):
        with self._lock:
            self.ensure_ready()
            conn = self._begin_tx_locked()
            try:
                with conn.cursor() as cur:
                    cur.execute('DELETE FROM `pl_analytics_events`')
                    if events:
                        rows = [
                            (
                                str(r.get('ts') or '')[:32],
                                str(r.get('type') or '')[:32],
                                str(r.get('user') or '')[:64],
                                str(r.get('role') or '')[:32],
                                str(r.get('ip') or '')[:64],
                                str(r.get('page') or '')[:64],
                                str(r.get('section') or '')[:64],
                                str(r.get('country') or '')[:32],
                                str(r.get('industry') or '')[:32],
                                str(r.get('detail') or ''),
                                str(r.get('ua') or '')[:250],
                            )
                            for r in events
                        ]
                        for off in range(0, len(rows), 1000):
                            cur.executemany(
                                'INSERT INTO `pl_analytics_events` '
                                '(`ts`, `event_type`, `username`, `role`, `ip`, `page`, `section`, `country`, `industry`, `detail`, `ua`) '
                                'VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)',
                                rows[off:off + 1000],
                            )
                conn.commit()
                self._analytics_known_count = len(events or ())
                self._analytics_writes_since_trim = 0
            except BaseException as e:
                self._analytics_known_count = None
                self._abort_tx_locked(conn, e)
                raise

    def load_analytics_events(self):
        def _do(conn):
            with conn.cursor() as cur:
                cur.execute(
                    'SELECT `ts`, `event_type`, `username`, `role`, `ip`, `page`, `section`, `country`, `industry`, `detail`, `ua` '
                    'FROM `pl_analytics_events` ORDER BY `id` ASC'
                )
                return cur.fetchall()

        rows = self._run_read(_do)
        return [
            {
                'ts': r[0] or '',
                'type': r[1] or '',
                'user': r[2] or '',
                'role': r[3] or '',
                'ip': r[4] or '',
                'page': r[5] or '',
                'section': r[6] or '',
                'country': r[7] or '',
                'industry': r[8] or '',
                'detail': r[9] or '',
                'ua': r[10] or '',
            }
            for r in rows
        ]


def create_storage(data_dir, db_url=None, env=None, dashboard_only=False):
    """根据配置创建存储后端（未显式配置 MySQL 时固定返回纯标准库 CsvStorage）。"""
    cfg = resolve_mysql_config(db_url=db_url, env=env)
    if cfg is None:
        return CsvStorage(data_dir)
    return MySqlStorage(cfg, data_dir=data_dir, dashboard_only=dashboard_only)
