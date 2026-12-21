# ============================================================
# 数据服务（2026-12-01）：10 张表的内存镜像 + 写入流水线 + 打包 + 清洁检查。
# 写入流水线（行编辑、整表导入、清洁检查处理、备份恢复共用）：
#   校验 → 有错默认整批拒（partial 只写通过的行）→ 写前备份 → 各表先写 tmp、全部成功后依次原子替换
#   → 最后才换内存引用 → 增量重打包。
# 落盘中途失败：内存拉回磁盘状态并抛 WriteFailed（说明哪些表已写入 / 未写入）；
# 重打包失败：数据不回退，维持旧包并在包的 meta 里记下错误（2026-12-04 审计 F-06 / F-07）。
# 全部规则通用：没有针对具体型号 / 品牌 / 国家的逻辑。
# ============================================================
import copy
import csv
import gzip
import hashlib
import io
import json
import math
import os
import re
import sys
import threading
import time
import traceback
import uuid
from collections import Counter, defaultdict
from datetime import datetime

import dashboard_publish
import entity_check
import pack_builder
import spec_governance
import taxonomy_governance
import tables as T
import validate as V
from tables import (ALL_STORE_TABLES, CANDIDATE_GROUP_COLS, CONFIG_COLS, column_renames, DASHBOARD_PRICE_COLUMNS,
                    DASHBOARD_PRICE_TABLE, DASHBOARD_SHARED_TABLES, DASHBOARD_TABLES, DATE_COLUMNS, LINK_COLUMNS,
                    LINK_SOURCE_AUTO, LINK_SOURCE_MANUAL, MINOR_COLS, RECRAWL_DONE, RECRAWL_LOCATE_COLS, RECRAWL_OPEN, REJECT_CSV_COLUMNS,
                    TABLES, _effective_slot_val, _unlink_quiet, link_detail_key, alloc_row_ids, candidate_group_key_of, csv_text_safe,
                    dashboard_unit_key_of, effective_minor_of, expand_legacy_brand_order_rows,
                    LEGACY_SPEC_ALIASES, migrate_config_row, migrate_v1_columns_and_rows, normalize_promo_platforms, product_http_url, read_table, recrawl_key_of,
                    replace_file_atomic, row_key_of, schema_of, serialize_table, table_path, write_rejects_csv,
                    write_tmp)
from storage import (CLEAN_LOG_COLS, CsvStorage, TableCommitError,
                     _decode_csv_bytes_to_rows, _needs_row_id_normalization, normalize_table_row_ids)

_INDUSTRY_ZH_BY_CODE = {v: k for k, v in pack_builder.INDUSTRY_CODE.items()}

# 价格表（Raw 价格主表 / 30 列看板价格表）导入模板末尾的声明列（不落表）：新型号 / 新配置 / 新平台 / 新国家声明
EXTRA_PRICE_COLS = ['新增型号', '新增平台', '新增国家', '新增配置']
# 清洁检查默认阈值（可通过 clean-config.json 与管理台「阈值设置」调整并持久化）
DEFAULT_CLEAN = {
    'outlier_factor': 1.8,        # 极值：同国×币种×品牌×型号×配置1-2 本币成交价偏离历史中位 >×1.8 或 <÷1.8
    'mom_ratio': 0.20,            # 环比异常：同平台相邻有价周本币成交价变化 > ±20%
    'cross_platform_ratio': 0.25, # 跨平台偏离：同国同品同配置同周多平台，本币成交价偏离当周中位 > ±25%
    'version_diff_ratio': 0.25,   # 同周候选价差：同周同平台多候选本币成交价（最高/最低 - 1）> 25%
    'rrp_ratio_high': 2.0,        # 划线价 / 成交价 > 2.0
    'rrp_ratio_low': 1.0,         # 划线价 / 成交价 < 1.0
}
CLEAN_KINDS = {
    'outlier': '极值',
    'mom': '环比异常',
    'cross_platform': '跨平台偏离',
    'version_diff': '候选价差',
    'gap': '缺周',
    'rrp_ratio': '划线价比例异常',
    'single_week': '只剩单周',
}
# 单平台时序的序列键列（国家 × 币种 × 平台 × 品牌 × 型号 × 配置 × 次要配置）：缺周问题的 series 字段按它带列名
def _history_spec_key(row):
    # 价格清洗与候选推荐必须比较同一产业、同一完整规格的历史。
    return tuple((row.get(c) or '').strip() for c in ('产业', '国家编码', '币种', '品牌', '型号')) + tuple(
        _effective_slot_val(row, c) for c in CONFIG_COLS
    )


SERIES_COLS = ('国家编码', '币种', '平台', '品牌', '型号', *CONFIG_COLS, *MINOR_COLS)
# 阈值范围（键 → (下限, 上限, 中文名)）：读盘与 set_clean_config 共用这一份校验（2026-12-04 审计 F-19）
CLEAN_BOUNDS = {
    'outlier_factor': (1.05, 20.0, '极值倍率'),
    'mom_ratio': (0.01, 5.0, '环比波动阈值'),
    'cross_platform_ratio': (0.01, 5.0, '跨平台偏离阈值'),
    'version_diff_ratio': (0.01, 5.0, '同周候选价差阈值'),
    'rrp_ratio_low': (0.1, 5.0, '划线价比例下限'),
    'rrp_ratio_high': (1.0, 20.0, '划线价比例上限'),
}


def check_clean_config(values):
    """一份完整阈值的范围校验：每个键落在各自范围内，且划线价比例上限 > 下限。不合法抛 ValueError；返回数值化 dict。"""
    parsed = {}
    for k, (lo, hi, label) in CLEAN_BOUNDS.items():
        v = V.parse_float(values.get(k, DEFAULT_CLEAN[k]))
        if v is None or v < lo or v > hi:
            raise ValueError(f'{label}应在 {lo:g}–{hi:g} 之间')
        parsed[k] = round(v, 4)
    if parsed['rrp_ratio_high'] <= parsed['rrp_ratio_low']:
        raise ValueError('划线价比例上限须大于下限')
    return parsed


class WriteRejected(Exception):
    def __init__(self, results, message='有不通过的行，整批未入库'):
        super().__init__(message)
        self.results = results


class PublishForbiddenError(Exception):
    """纯看板只读实例拒绝执行发布或导出发布包操作（回 403，与操作系统磁盘 PermissionError 严格区分）。"""


class WriteFailed(Exception):
    """落盘阶段失败（磁盘满 / 文件被占用等）。written / not_written = 本次涉及的表里哪些已经换成新内容、哪些没有。
    文案里不带本机路径（原因只用系统错误码对应的文字），接口原样返回给管理台。"""

    def __init__(self, written=(), not_written=(), cause=''):
        self.written = list(written)
        self.not_written = list(not_written)
        why = f'（{cause}）' if cause else ''
        if not self.written:
            msg = f'写入失败{why}：本次修改没有写入任何表，数据与修改前一致'
        else:
            msg = (f'写入中断{why}：已写入 {"、".join(self.written)}；未写入 {"、".join(self.not_written) or "无"}。'
                   f'可从本次写前备份恢复到修改前')
        super().__init__(msg)


class VersionConflict(Exception):
    """乐观并发版本冲突（If-Match tablesVersion 与服务端当前版本不一致）。"""

    def __init__(self, expected, current):
        self.expected = expected
        self.current = current
        self.expected_version = expected
        self.current_version = current
        super().__init__('数据已被其他用户更新，请刷新后重试')


def _link_unit_key(row):
    return (
        (row.get('国家') or row.get('国家编码') or '').strip(),
        (row.get('品牌') or '').strip(),
        (row.get('型号') or '').strip(),
        *(_effective_slot_val(row, c) for c in CONFIG_COLS),
        (row.get('平台') or '').strip(),
        (row.get('产业') or '').strip(),
    )


def sync_links_from_prices(price_rows, existing_link_rows, force_reset_manual=False):
    """按 价格主表 每个监控单元「最新有价周的优胜候选（已采信 > 规则最低价）」同步精简单链接运营表。
    链接来源 == '人工' 的行默认保留（不覆盖人工维护或新品预填链接，除非 force_reset_manual=True）。
    返回 (next_rows, stats={'created', 'updated', 'preservedManual', 'changed'})。"""
    cols = list(TABLES['链接运营表']['columns'])
    by_unit_week = defaultdict(lambda: defaultdict(list))
    for r in price_rows:
        uk = _link_unit_key(r)
        wk = (r.get('周') or '').strip()
        if not uk[0] or not uk[1] or not uk[2] or not uk[8] or not wk:
            continue
        by_unit_week[uk][wk].append(r)

    def _pick_url_in_week(rows_in_week):
        trusted = [r for r in rows_in_week if (r.get('采信') or '').strip() == '是']
        pool = trusted if trusted else rows_in_week
        # 先按 Store._pick_week_row 规则择出优胜候选；若优胜候选无有效链接，再同周次选有链接且价最低候选
        best = Store._pick_week_row(pool)
        if best:
            u = product_http_url(best.get('链接'))
            if u:
                return u, (best.get('产业') or '').strip(), (best.get('店铺') or '').strip()
        with_url = [r for r in pool if product_http_url(r.get('链接'))]
        if not with_url and trusted:
            with_url = [r for r in rows_in_week if product_http_url(r.get('链接'))]
        picked = Store._pick_week_row(with_url) if with_url else None
        return (
            (product_http_url(picked.get('链接')), (picked.get('产业') or '').strip(), (picked.get('店铺') or '').strip())
            if picked else ('', '', '')
        )

    derived = {}
    derived_ind = {}
    derived_shop = {}
    for uk, weeks_map in by_unit_week.items():
        for wk in sorted(weeks_map.keys(), reverse=True):
            url, ind_val, shop_val = _pick_url_in_week(weeks_map[wk])
            if url:
                derived[uk] = url
                derived_ind[uk] = ind_val
                derived_shop[uk] = shop_val if shop_val in ('1P', '3P', '独立站') else ''
                break

    # 旧表允许未填产业的人工预填。仅当候选产业唯一且不存在另一个已分配的同键行时才占用该采集单元。
    derived_by_base = defaultdict(list)
    for key in derived:
        derived_by_base[key[:-1]].append(key)
    existing_by_key = {}
    explicit_keys = {_link_unit_key(r) for r in existing_link_rows if (r.get('产业') or '').strip()}
    # 价格只到公共规格。没有选款和同渠道网址的定位信息时，不能替多个采集目标选一个优胜网址。
    detailed_units = {_link_unit_key(r) for r in existing_link_rows if link_detail_key(r)}
    for r in existing_link_rows:
        uk = _link_unit_key(r)
        if not uk[-1]:
            matches = derived_by_base.get(uk[:-1], ())
            if len(matches) == 1 and matches[0] not in explicit_keys:
                uk = matches[0]
        uk = uk + link_detail_key(r)
        if uk in existing_by_key:
            raise ValueError(f'链接运营表中的 {uk[0]} {uk[1]} {uk[2]} {uk[8]} 存在重复记录，请先核对后再同步')
        existing_by_key[uk] = r

    next_rows = []
    created = 0
    updated = 0
    preserved_manual = 0
    handled = set()
    need_alloc = []

    for uk, old in existing_by_key.items():
        base = _link_unit_key(old)
        if base in detailed_units:
            handled.add(base)
            next_rows.append({c: (old.get(c) or '').strip() for c in cols})
            preserved_manual += int(old.get('链接来源') == LINK_SOURCE_MANUAL)
            continue
        handled.add(uk)
        src = (old.get('链接来源') or '').strip()
        old_url = (old.get('链接') or '').strip()
        old_sales = (old.get('销售状态') or '').strip()
        if (src == LINK_SOURCE_MANUAL or old_sales == '该渠道不售') and not force_reset_manual:
            row = {c: (old.get(c) or '').strip() for c in cols}
            next_rows.append(row)
            preserved_manual += 1
            continue
        auto_url = derived.get(uk, '')
        if not auto_url:
            continue
        row = {
            '行ID': (old.get('行ID') or '').strip(),
            '国家': uk[0],
            '产业': derived_ind.get(uk) or (old.get('产业') or '').strip(),
            '平台': uk[8],
            '品牌': uk[1],
            '型号': uk[2],
            '配置1': uk[3],
            '配置2': uk[4],
            '配置3': uk[5],
            '配置4': uk[6],
            '配置5': uk[7],
            '店铺': (old.get('店铺') or '').strip() or derived_shop.get(uk, ''),
            '链接': auto_url,
            '销售状态': old_sales or '在售',
            '链接来源': LINK_SOURCE_AUTO,
            '备注': (old.get('备注') or '').strip(),
        }
        if not row['行ID']:
            need_alloc.append(row)
        if auto_url != old_url or src != LINK_SOURCE_AUTO:
            updated += 1
        next_rows.append(row)

    for uk in sorted(k for k in derived if k not in handled):
        auto_url = derived[uk]
        row = {
            '行ID': '',
            '国家': uk[0],
            '产业': derived_ind.get(uk, ''),
            '平台': uk[8],
            '品牌': uk[1],
            '型号': uk[2],
            '配置1': uk[3],
            '配置2': uk[4],
            '配置3': uk[5],
            '配置4': uk[6],
            '配置5': uk[7],
            '店铺': derived_shop.get(uk, ''),
            '链接': auto_url,
            '销售状态': '在售',
            '链接来源': LINK_SOURCE_AUTO,
            '备注': '',
        }
        need_alloc.append(row)
        next_rows.append(row)
        created += 1

    if need_alloc:
        for r, rid in zip(need_alloc, alloc_row_ids('链接运营表', existing_link_rows + next_rows, len(need_alloc))):
            r['行ID'] = rid

    changed = len(next_rows) != len(existing_link_rows) or any(
        any((a.get(c) or '').strip() != (b.get(c) or '').strip() for c in cols)
        for a, b in zip(next_rows, existing_link_rows)
    )
    return next_rows, {
        'created': created,
        'updated': updated,
        'preservedManual': preserved_manual,
        'changed': changed,
        'total': len(next_rows),
    }


_CACHE_KEY_RE = re.compile(r'^[0-9a-f]{12,64}$')
_COLOR_SPEC_PREFIX_RE = re.compile(r'^\s*(?:\d+\s*\+\s*\d+\s*(?:gb|tb)?|\d+\s*(?:gb|tb))\s*[-_/·]?\s*', re.I)
MANUAL_DISPLAY_LOCKS_FILE = 'manual-display-locks.json'
_CONFIRMED_NOTE_TOKENS = ('确认实价', '确认无误', '实价无误', '已确认', '已核实', '人工确认')
_EMPTY_LIST_DIGEST = pack_builder.digest([])


def _manual_unit_key_str(row):
    return '\x1f'.join(dashboard_unit_key_of(row))


def _current_manual_lock(key):
    """旧锁沿用旧表的四个配置、网络制式、材质。按表迁移规则还原到五配置键。"""
    parts = key.split('\x1f')
    if len(parts) != 12 or not all(parts[:6]):
        return key
    fields = (*T.DASHBOARD_PRICE_KEY[:10], '网络制式', '材质')
    try:
        row = migrate_config_row(dict(zip(fields, parts)), legacy_pc=True)
    except ValueError:
        return key
    # 信息冲突或需要丢弃未知规格时，原样保留，不能误锁一条粒度更粗的价格。
    if any((row.get(c) or '').strip() != _effective_slot_val(row, c) for c in CONFIG_COLS):
        return key
    return _manual_unit_key_str(row)


def _has_confirmed_adjudication_note(rows):
    for r in (rows or ()):
        nt = (r.get('版本说明') or '').strip()
        if nt and any(tok in nt for tok in _CONFIRMED_NOTE_TOKENS):
            return True
    return False


def _norm_color(raw):
    """归一颜色标识：剥离前置内存/容量前缀（如 '16+512 Dawn Gold' → 'dawn gold'），用于同款颜色连贯性判断。"""
    s = (raw or '').strip()
    if not s:
        return ''
    stripped = _COLOR_SPEC_PREFIX_RE.sub('', s).strip()
    base = stripped if stripped else s
    return re.sub(r'\s+', ' ', base).lower()


class Store:
    def __init__(self, data_dir, storage=None, app_mode='full', dashboard_data_dir=None):
        self.data_dir = data_dir
        # 国家产品清单是独立维护的现行采前需求。历史价格只用于参考，不能恢复已停采的目标。
        self.independent_links = os.path.isfile(os.path.join(data_dir, 'link-catalog.json'))
        self.app_mode = app_mode if app_mode in ('full', 'dashboard', 'datatool') else 'full'
        self.dashboard_data_dir = str(dashboard_data_dir or '').strip()
        self.storage = storage or CsvStorage(data_dir)
        self.lock = threading.RLock()
        self._publish_lock = threading.RLock()
        self._reload_lock = threading.Lock()
        self.builder = pack_builder.PackBuilder()
        self._pub_builder = pack_builder.PackBuilder()
        self.tables = {}
        self.columns = {}
        self._table_digests = {}
        self._table_digest_refs = {}
        self._folded_raw_cache = (None, None, None, None)
        self._work_ver_prefix_memo = (None, None)
        self.pack = None
        self.pack_bytes = None
        self.pack_gzip_bytes = None
        self.published_pack = None
        self.published_pack_bytes = None
        self.published_pack_gzip_bytes = None
        self.last_repack_error = None  # 最近一次重打包失败 {message, at}；下一次打包成功即清空
        self._tables_version = None
        self._work_publish_version = None
        self._publish_meta = None
        self._explicit_dash_source = 'from-raw'
        self._load_rejects = []
        self._line_nos_by_table = {}
        self.last_rejects = []
        self.last_rejects_file = None
        self._last_publish_check = 0.0
        self._last_health_check = 0.0
        self._last_db_err_log_at = 0.0
        self._db_health = {
            'ok': True,
            'storage': self.storage.mode,
            'target': getattr(self.storage, 'target_label', ''),
            'reconnected': False,
            'error': None,
            'hint': None,
            'checkedAt': None,
        }
        self._last_manifest_mtime_ns = None
        self._last_manifest_sig = None
        self._last_published_version = ''
        self._draft_snap = (None, None, None)
        self._published_snap = (None, None, None)
        self._ping_snap = {
            'appMode': self.app_mode,
            'hasPack': False,
            'tablesVersion': None,
            'rebuildError': None,
            'meta': None,
            'draftMeta': None,
            'publishMeta': None,
            'hasUnpublishedChanges': False,
            'dbHealth': dict(self._db_health),
        }
        self._clean_cache = None
        self._clean_cache_all = None
        self._adj_cache = None
        self._raw_commit_cache = None
        self._folded_raw_preview_memo = (None, None)
        self._has_pending_raw_commit = False
        self._pending_raw_preview = None
        self._manual_display_locks = None
        self._raw_dirty_since_display = None
        self._spec_governance_cache = None
        self._spec_governance_mtime_ns = None
        self.pack_path = os.path.join(data_dir, 'latest-pack.json')
        self.log_path = os.path.join(data_dir, 'clean-log.csv')
        self.clean_config_path = os.path.join(data_dir, 'clean-config.json')
        self.raw_aliases_path = os.path.join(data_dir, 'raw-aliases.json')
        self.import_review_path = os.path.join(data_dir, 'import-review-batches.json')
        self.manual_display_locks_path = os.path.join(data_dir, MANUAL_DISPLAY_LOCKS_FILE)
        self._clean_config = self._load_clean_config()
        self.reload()

    # ---------------- 读 ----------------

    def _invalidate_table_digests_locked(self, table_names=None):
        if table_names is None:
            self._table_digests.clear()
            self._table_digest_refs.clear()
            return
        for name in table_names:
            self._table_digests.pop(name, None)
            self._table_digest_refs.pop(name, None)

    def _get_table_digest_locked(self, table_name):
        rows = self.tables.get(table_name)
        if not rows:
            self._table_digests[table_name] = _EMPTY_LIST_DIGEST
            self._table_digest_refs[table_name] = rows
            return _EMPTY_LIST_DIGEST
        hit = self._table_digests.get(table_name)
        if hit is not None and self._table_digest_refs.get(table_name) is rows:
            return hit
        d = pack_builder.digest(rows)
        self._table_digests[table_name] = d
        self._table_digest_refs[table_name] = rows
        return d

    def _folded_raw_rows_locked(self):
        raw_rows = self.tables.get('价格主表') or []
        if not raw_rows:
            empty_stats = {
                'workRows': 0,
                'dashboardRows': 0,
                'collapsedVersions': 0,
                'invalidSkipped': 0,
                'droppedEmptyGroups': 0,
                'trustedUsedCount': 0,
            }
            return [], empty_stats, _EMPTY_LIST_DIGEST
        raw_d = self._get_table_digest_locked('价格主表')
        if self._folded_raw_cache[0] == raw_d and self._folded_raw_cache[1] is not None:
            return self._folded_raw_cache[1], dict(self._folded_raw_cache[2]), self._folded_raw_cache[3]
        clean_rows, stats = pack_builder.pick_dashboard_price_rows(raw_rows)
        clean_d = pack_builder.digest(clean_rows)
        self._folded_raw_cache = (raw_d, clean_rows, dict(stats), clean_d)
        return clean_rows, dict(stats), clean_d

    def _compute_tables_version_locked(self):
        target_tables = DASHBOARD_TABLES if self.app_mode == 'dashboard' else ALL_STORE_TABLES
        return pack_builder.digest([self._get_table_digest_locked(t) for t in target_tables])[:12]

    def _compute_work_publish_version_locked(self, folded_dash_rows=None):
        if not self.has_tables():
            return None
        if self._explicit_dash_source == 'from-raw':
            if folded_dash_rows is not None:
                disp_rows = folded_dash_rows
                raw_d = self._get_table_digest_locked('价格主表')
                if self._folded_raw_cache[0] == raw_d and self._folded_raw_cache[1] is folded_dash_rows:
                    disp_d = self._folded_raw_cache[3]
                else:
                    disp_d = pack_builder.digest(disp_rows)
            else:
                disp_rows, _, disp_d = self._folded_raw_rows_locked()
        else:
            disp_rows = self.tables.get(DASHBOARD_PRICE_TABLE)
            if disp_rows is None:
                disp_rows, _, disp_d = self._folded_raw_rows_locked()
            else:
                disp_d = self._get_table_digest_locked(DASHBOARD_PRICE_TABLE)
        if self._work_ver_prefix_memo[0] == disp_d and self._work_ver_prefix_memo[1] is not None:
            h_prefix = self._work_ver_prefix_memo[1]
        else:
            h_prefix = hashlib.sha256()
            n_items = 1 + len(DASHBOARD_SHARED_TABLES)
            h_prefix.update(f'#1:l{n_items}:['.encode('ascii'))
            pack_builder._feed_digest(h_prefix, disp_rows)
            self._work_ver_prefix_memo = (disp_d, h_prefix)
        h = h_prefix.copy()
        for t in DASHBOARD_SHARED_TABLES:
            pack_builder._feed_digest(h, self.tables.get(t, []))
        h.update(b']')
        return h.hexdigest()[:12]

    def _refresh_versions_locked(self, folded_dash_rows=None):
        self._raw_commit_cache = None
        self._tables_version = self._compute_tables_version_locked()
        self._work_publish_version = self._compute_work_publish_version_locked(folded_dash_rows=folded_dash_rows)

    def _load_display_locks_and_raw_dirty_locked(self):
        if self._manual_display_locks is not None and self._raw_dirty_since_display is not None:
            return self._manual_display_locks, self._raw_dirty_since_display
        keys = set()
        raw_dirty = None
        doc = None
        state_mtimes = []
        kv_get = getattr(self.storage, '_kv_get', None)
        if self.storage.mode == 'mysql' and callable(kv_get):
            try:
                doc = kv_get('manual_display_locks')
            except Exception:
                doc = None
        elif self.storage.mode == 'csv':
            for state_p in (self.manual_display_locks_path, os.path.join(self.data_dir, 'raw-pipeline-state.json')):
                if os.path.exists(state_p):
                    try:
                        state_mtimes.append(os.stat(state_p).st_mtime_ns)
                    except OSError:
                        pass
            if os.path.exists(self.manual_display_locks_path):
                try:
                    with open(self.manual_display_locks_path, 'r', encoding='utf-8') as f:
                        doc = json.load(f)
                except Exception:
                    doc = None
        else:
            doc = getattr(self.storage, '_manual_display_locks_doc', None)
            if doc is None and hasattr(self.storage, '_manual_display_locks'):
                keys = set(getattr(self.storage, '_manual_display_locks', ()) or ())
        if isinstance(doc, dict):
            if isinstance(doc.get('keys'), list):
                keys = {str(x) for x in doc['keys'] if x}
            if 'rawDirty' in doc:
                raw_dirty = bool(doc['rawDirty'])
        if self.storage.mode == 'csv':
            raw_p = table_path(self.data_dir, '价格主表')
            dash_p = table_path(self.data_dir, DASHBOARD_PRICE_TABLE)
            try:
                if os.path.exists(raw_p):
                    raw_mtime = os.stat(raw_p).st_mtime_ns
                    dash_exists = os.path.exists(dash_p)
                    dash_mtime = os.stat(dash_p).st_mtime_ns if dash_exists else None
                    state_mtime = max(state_mtimes) if state_mtimes else None
                    if (
                        (dash_exists or state_mtime is not None)
                        and (not dash_exists or raw_mtime > dash_mtime)
                        and (state_mtime is None or raw_mtime > state_mtime)
                    ):
                        raw_dirty = True
            except OSError:
                pass
        if raw_dirty is None:
            raw_dirty = False
        # 仅读取时兼容，直到下次实际写入或备份才持久化新键。
        self._manual_display_locks = {_current_manual_lock(str(key)) for key in keys}
        self._raw_dirty_since_display = bool(raw_dirty)
        return self._manual_display_locks, self._raw_dirty_since_display

    def _get_manual_display_locks_locked(self):
        keys, _ = self._load_display_locks_and_raw_dirty_locked()
        return keys

    def _is_raw_dirty_since_display_locked(self):
        _, raw_dirty = self._load_display_locks_and_raw_dirty_locked()
        return bool(raw_dirty)

    def _save_manual_display_locks_locked(self, keys=None, raw_dirty=None):
        cur_keys, cur_dirty = self._load_display_locks_and_raw_dirty_locked()
        clean_keys = cur_keys if keys is None else {str(x) for x in (keys or ()) if x}
        eff_dirty = cur_dirty if raw_dirty is None else bool(raw_dirty)
        self._manual_display_locks = clean_keys
        self._raw_dirty_since_display = eff_dirty
        self._raw_commit_cache = None
        self._folded_raw_preview_memo = (None, None)
        doc = {'keys': sorted(clean_keys), 'rawDirty': eff_dirty}
        kv_set = getattr(self.storage, '_kv_set', None)
        if self.storage.mode == 'mysql' and callable(kv_set):
            kv_set('manual_display_locks', doc)
        elif self.storage.mode == 'csv':
            if not clean_keys and not eff_dirty:
                raw_p = table_path(self.data_dir, '价格主表')
                dash_p = table_path(self.data_dir, DASHBOARD_PRICE_TABLE)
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
                    if os.path.exists(self.manual_display_locks_path):
                        _unlink_quiet(self.manual_display_locks_path)
                    return
            os.makedirs(self.data_dir, exist_ok=True)
            raw = json.dumps(doc, ensure_ascii=False, indent=2).encode('utf-8')
            tmp = write_tmp(self.manual_display_locks_path, raw, fsync=False)
            try:
                replace_file_atomic(tmp, self.manual_display_locks_path)
            except BaseException:
                _unlink_quiet(tmp)
                raise
        else:
            setattr(self.storage, '_manual_display_locks', set(clean_keys))
            setattr(self.storage, '_manual_display_locks_doc', dict(doc))

    def _compute_raw_commit_preview_locked(self):
        manual_locks = self._get_manual_display_locks_locked()
        raw_d = self._get_table_digest_locked('价格主表')
        disp_d = self._get_table_digest_locked(DASHBOARD_PRICE_TABLE)
        locks_d = pack_builder.digest(sorted(manual_locks)) if manual_locks else ''
        memo_key = (raw_d, disp_d, locks_d)
        if self._folded_raw_preview_memo[0] == memo_key and self._folded_raw_preview_memo[1] is not None:
            return dict(self._folded_raw_preview_memo[1])
        clean_rows, stats, _ = self._folded_raw_rows_locked()
        display_rows = self.tables.get(DASHBOARD_PRICE_TABLE) or ()
        existing_by_key = {dashboard_unit_key_of(r): r for r in display_rows}
        manual_set = set(manual_locks or ())
        will_insert = 0
        will_update = 0
        unchanged = 0
        protected_manual = 0
        matched_keys = set()
        compare_cols = [c for c in DASHBOARD_PRICE_COLUMNS if c != '行ID']
        for r in clean_rows:
            uk = dashboard_unit_key_of(r)
            uk_str = '\x1f'.join(uk)
            matched_keys.add(uk)
            old = existing_by_key.get(uk)
            if old is None:
                will_insert += 1
            elif any((r.get(c) or '').strip() != (old.get(c) or '').strip() for c in compare_cols):
                if uk_str in manual_set:
                    protected_manual += 1
                    unchanged += 1
                else:
                    will_update += 1
            else:
                unchanged += 1
        untouched = sum(1 for uk in existing_by_key if uk not in matched_keys)
        preview = {
            **stats,
            'displayRowsBefore': len(existing_by_key),
            'willInsert': will_insert,
            'willUpdate': will_update,
            'unchanged': unchanged,
            'protectedManual': protected_manual,
            'willKeepUntouched': untouched,
            'willRemoveOnReplace': untouched,
        }
        self._folded_raw_preview_memo = (memo_key, preview)
        return dict(preview)

    def _set_spec_governance_cache_locked(self, doc):
        self._spec_governance_cache = spec_governance.normalize_governance_doc(doc)
        if self.storage.mode == 'csv':
            gov_path = os.path.join(self.data_dir, spec_governance.GOV_FILENAME)
            try:
                self._spec_governance_mtime_ns = os.stat(gov_path).st_mtime_ns
            except OSError:
                self._spec_governance_mtime_ns = -1

    def _get_spec_governance_locked(self):
        if self.storage.mode == 'csv':
            gov_path = os.path.join(self.data_dir, spec_governance.GOV_FILENAME)
            try:
                mtime_ns = os.stat(gov_path).st_mtime_ns
            except OSError:
                mtime_ns = -1
            if self._spec_governance_cache is not None and mtime_ns == self._spec_governance_mtime_ns:
                return self._spec_governance_cache
            doc = spec_governance.load_store_governance(self)
            self._spec_governance_cache = doc
            self._spec_governance_mtime_ns = mtime_ns
            return doc
        if self._spec_governance_cache is None:
            self._spec_governance_cache = spec_governance.load_store_governance(self)
        return self._spec_governance_cache

    def _create_backup_with_gov_locked(self, table_names, reason, operator, row_counts=None):
        gov_snap = copy.deepcopy(self._get_spec_governance_locked())
        manual_snap = sorted(self._get_manual_display_locks_locked())
        raw_dirty_snap = self._is_raw_dirty_since_display_locked()
        try:
            return self.storage.create_backup(
                table_names, self.tables, reason, operator,
                row_counts=row_counts,
                extra_meta={
                    'specGovernance': gov_snap,
                    'manualDisplayLocks': manual_snap,
                    'rawDirtySinceDisplay': raw_dirty_snap,
                },
            )
        except TypeError:
            return self.storage.create_backup(
                table_names, self.tables, reason, operator, row_counts=row_counts,
            )

    def _prune_load_state_locked(self, table_names):
        names = set(table_names or ())
        if not names:
            return
        self._invalidate_table_digests_locked(names)
        for name in names:
            self._line_nos_by_table.pop(name, None)
        if self._load_rejects:
            self._load_rejects = [r for r in self._load_rejects if r.get('table') not in names]

    def _csv_dashboard_read_dir(self):
        if self.dashboard_data_dir:
            return os.path.abspath(self.dashboard_data_dir)
        if os.path.exists(os.path.join(self.data_dir, 'publish-manifest.json')):
            return self.data_dir
        pub_sub = os.path.join(self.data_dir, 'dashboard')
        if os.path.exists(os.path.join(pub_sub, 'publish-manifest.json')) or os.path.exists(table_path(pub_sub, DASHBOARD_PRICE_TABLE)):
            return pub_sub
        if os.path.exists(table_path(self.data_dir, DASHBOARD_PRICE_TABLE)):
            return self.data_dir
        if os.path.exists(table_path(self.data_dir, '价格主表')):
            return pub_sub
        return self.data_dir

    @staticmethod
    def _stat_manifest_sig(mpath):
        try:
            st = os.stat(mpath)
            return st.st_mtime_ns, (st.st_mtime_ns, st.st_size, st.st_ino)
        except OSError:
            return None, None

    def reload(self):
        with self.lock:
            self._spec_governance_cache = None
            self._spec_governance_mtime_ns = None
            self._manual_display_locks = None
            self._raw_dirty_since_display = None
            self._raw_commit_cache = None
            self._folded_raw_preview_memo = (None, None)
            self._folded_raw_cache = (None, None, None, None)
            self._work_ver_prefix_memo = (None, None)
            self._invalidate_table_digests_locked()
            load_rejects = []
            line_nos_by_table = {}
            folded_for_ver = None
            if self.app_mode == 'dashboard':
                if self.storage.mode == 'mysql':
                    dash_storage = self.storage
                    dash_tbls = dash_storage.load_dashboard_tables()
                    next_mtime_ns = None
                else:
                    dash_dir = self._csv_dashboard_read_dir()
                    dash_storage = self.storage if os.path.abspath(dash_dir) == os.path.abspath(self.data_dir) else CsvStorage(dash_dir)
                    dash_tbls = dash_storage.load_dashboard_tables(rejects=load_rejects, line_nos_by_table=line_nos_by_table)
                    next_mtime_ns, next_sig = self._stat_manifest_sig(os.path.join(dash_dir, 'publish-manifest.json'))
                self.columns = {t: list(DASHBOARD_TABLES[t]['columns']) for t in DASHBOARD_TABLES}
                self.tables = {t: dash_tbls.get(t, []) for t in DASHBOARD_TABLES}
                self._explicit_dash_source = 'direct-maintained'
                self._publish_meta = dash_storage.load_dashboard_publish_meta()
                self._last_manifest_mtime_ns = next_mtime_ns
                self._last_manifest_sig = next_sig if self.storage.mode != 'mysql' else None
                self._last_published_version = (self._publish_meta or {}).get('publishVersion') or ''
                self._last_publish_check = time.monotonic()
            else:
                for t in TABLES:
                    if self.storage.mode == 'csv':
                        lns = []
                        cols, rows = self.storage.load_table(t, rejects=load_rejects, line_nos=lns)
                        line_nos_by_table[t] = lns
                    else:
                        cols, rows = self.storage.load_table(t)
                    self.columns[t] = cols or list(TABLES[t]['columns'])
                    self.tables[t] = rows
                if self.storage.mode == 'mysql':
                    d_cols, d_rows = self.storage.load_table(DASHBOARD_PRICE_TABLE)
                    has_explicit_fn = getattr(self.storage, 'has_work_dashboard_price', None)
                    if callable(has_explicit_fn):
                        has_explicit_dash = bool(has_explicit_fn()) or bool(d_rows)
                    else:
                        pub_meta = self.storage.load_dashboard_publish_meta()
                        if pub_meta and pub_meta.get('dashboardPriceSource') == 'from-raw' and self.tables.get('价格主表'):
                            has_explicit_dash = False
                            d_rows = []
                        else:
                            has_explicit_dash = bool(d_rows)
                elif os.path.exists(table_path(self.data_dir, DASHBOARD_PRICE_TABLE)):
                    # 2026-12-11 Bug 1 修复：仅当工作目录 data/tables/看板价格表.csv 真实存在时才认定为用户直接维护，
                    # 绝不把 data/dashboard/tables/看板价格表.csv（上次发布产物）装回工作层导致发布产物自我续期。
                    d_lns = []
                    d_cols, d_rows = self.storage.load_table(DASHBOARD_PRICE_TABLE, rejects=load_rejects, line_nos=d_lns)
                    line_nos_by_table[DASHBOARD_PRICE_TABLE] = d_lns
                    has_explicit_dash = True
                else:
                    d_cols, d_rows = list(DASHBOARD_PRICE_COLUMNS), []
                    has_explicit_dash = False
                self._explicit_dash_source = 'direct-maintained' if has_explicit_dash else 'from-raw'
                if not has_explicit_dash and self.tables.get('价格主表'):
                    d_rows, d_stats = pack_builder.pick_dashboard_price_rows(
                        self.tables['价格主表'],
                        source_file='价格主表.csv',
                        line_nos=line_nos_by_table.get('价格主表'),
                    )
                    raw_d = self._get_table_digest_locked('价格主表')
                    self._folded_raw_cache = (raw_d, d_rows, dict(d_stats), pack_builder.digest(d_rows))
                if not has_explicit_dash:
                    folded_for_ver = d_rows
                self.columns[DASHBOARD_PRICE_TABLE] = d_cols or list(DASHBOARD_PRICE_COLUMNS)
                self.tables[DASHBOARD_PRICE_TABLE] = d_rows
            self._load_rejects = load_rejects
            self._line_nos_by_table = line_nos_by_table
            self._refresh_versions_locked(folded_dash_rows=folded_for_ver)
            self._repack()
            self._load_published_layer_locked(auto_bootstrap=True)
            self._refresh_read_snapshots_locked()

    @staticmethod
    def _encode_wire_pack(pack):
        if not pack:
            return None, None
        wire_pack = {**pack, 'sales': []} if pack.get('salesPackB64') else pack
        raw = json.dumps(wire_pack, ensure_ascii=False, separators=(',', ':'), allow_nan=False).encode('utf-8')
        gz = gzip.compress(raw, compresslevel=6, mtime=0)
        return raw, gz

    def _refresh_read_snapshots_locked(self):
        ver = self._tables_version or (self.pack.get('tablesVersion') if isinstance(self.pack, dict) else None)
        self._draft_snap = (ver, self.pack_bytes, self.pack_gzip_bytes)
        pub_ver = self.published_pack.get('tablesVersion') if isinstance(self.published_pack, dict) else None
        self._published_snap = (pub_ver, self.published_pack_bytes, self.published_pack_gzip_bytes)
        if self.app_mode == 'dashboard' or not self.has_tables():
            self._has_pending_raw_commit = False
            self._pending_raw_preview = None
        else:
            work_ver = self._work_publish_version
            if work_ver is None:
                work_ver = self._compute_work_publish_version_locked()
                self._work_publish_version = work_ver
            pub_work_ver = (self._publish_meta or {}).get('workTablesVersion') or ''
            work_differs = bool(work_ver and pub_work_ver != work_ver)
            raw_rows = self.tables.get('价格主表') or ()
            preview = self._compute_raw_commit_preview_locked()
            self._pending_raw_preview = preview
            has_diff = bool(raw_rows and (preview.get('willInsert', 0) > 0 or preview.get('willUpdate', 0) > 0))
            if self._explicit_dash_source == 'from-raw':
                self._has_pending_raw_commit = bool(has_diff or work_differs)
            else:
                self._has_pending_raw_commit = bool(self._is_raw_dirty_since_display_locked() and has_diff)
        rebuild_error = dict(self.last_repack_error) if self.last_repack_error else None
        draft_meta = self._meta_summary(self.pack, self.builder)
        pub_meta_summary = self._meta_summary(self.published_pack, self._pub_builder)
        if self.app_mode == 'datatool':
            live_meta = draft_meta
            has_pack = self.pack is not None
        else:
            live_meta = pub_meta_summary
            has_pack = self.published_pack is not None
        self._ping_snap = {
            'appMode': self.app_mode,
            'hasPack': has_pack,
            'tablesVersion': ver,
            'rebuildError': rebuild_error,
            'meta': live_meta,
            'draftMeta': draft_meta if self.app_mode != 'dashboard' else None,
            'publishMeta': dict(self._publish_meta) if isinstance(self._publish_meta, dict) else None,
            'hasPendingRawCommit': self._has_pending_raw_commit,
            'hasUnpublishedChanges': self.has_unpublished_changes(),
            'dbHealth': dict(self._db_health),
        }

    def _mysql_disconnect_hint(self):
        target = getattr(self.storage, 'target_label', 'mysql://127.0.0.1:3306')
        return (
            f'MySQL 数据库（{target}）连接中断，请检查内置 MySQL 是否仍在运行'
            '（查看 mysql-runtime/logs/mysqld.err.log，或重新双击「启动PriceLens（MySQL数据库版）.bat」自动拉起并恢复）。'
        )

    def _note_storage_health(self, ok, *, error=None, reconnected=False):
        now_iso = datetime.now().isoformat(timespec='seconds')
        now_mono = time.monotonic()
        with self.lock:
            was_ok = bool(self._db_health.get('ok', True))
            self._db_health = {
                'ok': bool(ok),
                'storage': self.storage.mode,
                'target': getattr(self.storage, 'target_label', ''),
                'reconnected': bool(reconnected),
                'error': (str(error)[:200] if (not ok and error) else None),
                'hint': (self._mysql_disconnect_hint() if not ok else None),
                'checkedAt': now_iso,
            }
            self._last_health_check = now_mono
            if isinstance(self._ping_snap, dict):
                self._ping_snap = {**self._ping_snap, 'dbHealth': dict(self._db_health)}
            should_log_err = (not ok) and (was_ok or (now_mono - self._last_db_err_log_at) >= 30.0)
            if should_log_err:
                self._last_db_err_log_at = now_mono
        if should_log_err:
            print(
                f'[pricelens-server][警告] MySQL 连接异常（{getattr(self.storage, "target_label", "")}）：{str(error or "")[:200]}\n'
                f'[pricelens-server][提示] {self._mysql_disconnect_hint()}',
                file=sys.stderr,
            )
        elif ok and not was_ok:
            print(
                f'[pricelens-server] MySQL 连接已自动恢复（{getattr(self.storage, "target_label", "")}）。',
                file=sys.stderr,
            )
        return not was_ok and ok

    def check_storage_health(self, force=False):
        """运行期轻量 MySQL 健康检查与自动重连（非阻塞锁保护，绝不拖慢并发 /api/ping）。"""
        if self.storage.mode != 'mysql':
            return dict(self._db_health)
        now = time.monotonic()
        with self.lock:
            cur_ok = bool(self._db_health.get('ok', True))
            last_chk = self._last_health_check
        min_gap = 2.0 if not cur_ok else 5.0
        if not force and (now - last_chk) < min_gap:
            return dict(self._db_health)
        st_lock = getattr(self.storage, '_lock', None)
        if not force and st_lock is not None:
            if not st_lock.acquire(blocking=False):
                return dict(self._db_health)
            st_lock.release()
        hc_fn = getattr(self.storage, 'health_check', None)
        if not callable(hc_fn):
            return dict(self._db_health)
        try:
            res = hc_fn(reconnect=True, timeout=2)
        except Exception as e:
            self._note_storage_health(False, error=e)
            return dict(self._db_health)
        recovered = self._note_storage_health(
            bool(res.get('ok')),
            error=res.get('error'),
            reconnected=bool(res.get('reconnected')),
        )
        if recovered and (self.pack is None or (self.app_mode != 'datatool' and self.published_pack is None)):
            try:
                self.reload()
            except Exception as e:
                self._note_storage_health(False, error=e)
        return dict(self._db_health)

    def _set_published_pack_locked(self, pub_pack, manifest):
        self.published_pack = pub_pack
        self.published_pack_bytes, self.published_pack_gzip_bytes = self._encode_wire_pack(pub_pack)
        self._publish_meta = dict(manifest) if isinstance(manifest, dict) else None
        self._last_published_version = (self._publish_meta or {}).get('publishVersion') or ''
        self._last_publish_check = time.monotonic()
        self._refresh_read_snapshots_locked()

    def _clear_published_pack_locked(self):
        self.published_pack = None
        self.published_pack_bytes = None
        self.published_pack_gzip_bytes = None
        self._publish_meta = None
        self._last_published_version = ''
        self._last_publish_check = time.monotonic()
        self._refresh_read_snapshots_locked()

    def _read_published_meta_from_storage(self):
        if self.storage.mode == 'mysql':
            return self.storage.load_dashboard_publish_meta()
        if self.app_mode == 'dashboard':
            dash_dir = self._csv_dashboard_read_dir()
            if os.path.abspath(dash_dir) == os.path.abspath(self.data_dir):
                return self.storage.load_dashboard_publish_meta()
            return CsvStorage(dash_dir).load_dashboard_publish_meta()
        pub_dir = self._csv_publish_dir()
        return CsvStorage(pub_dir).load_dashboard_publish_meta()

    def _load_published_layer_locked(self, auto_bootstrap=True):
        """加载正式发布看板层（10 张洁净看板表）。工作层写入不触发此方法；仅初始化或显式发布/外部发布变更时刷新。"""
        if self.app_mode == 'dashboard':
            self.published_pack = self.pack
            self.published_pack_bytes = self.pack_bytes
            self.published_pack_gzip_bytes = self.pack_gzip_bytes
            self._last_publish_check = time.monotonic()
            return
        if self.app_mode == 'datatool':
            # 配置工具自身不承载看板浏览，仅同步 publish_meta 用于对比未发布变更
            self._publish_meta = self._read_published_meta_from_storage()
            self._last_publish_check = time.monotonic()
            return

        # 统一模式（app_mode == 'full'）：独立读取/构建正式发布看板包
        if self.storage.mode == 'mysql':
            meta = self.storage.load_dashboard_publish_meta()
            dash_tbls = self.storage.load_dashboard_tables() if meta else None
            has_published = bool(meta is not None and dash_tbls is not None)
        else:
            pub_dir = self._csv_publish_dir()
            pub_storage = CsvStorage(pub_dir)
            meta = pub_storage.load_dashboard_publish_meta()
            dash_exists = os.path.exists(table_path(pub_dir, DASHBOARD_PRICE_TABLE))
            dash_tbls = pub_storage.load_dashboard_tables() if (meta and dash_exists) else None
            has_published = bool(meta is not None and dash_tbls is not None)
            self._last_manifest_mtime_ns, self._last_manifest_sig = self._stat_manifest_sig(
                os.path.join(pub_dir, 'publish-manifest.json')
            )

        if has_published:
            try:
                pub_pack = self._pub_builder.build(dash_tbls, dashboard_mode=True)
                # 兼容旧版 publish-manifest.json（曾按 价格主表 哈希 workTablesVersion）：
                # 若磁盘已发布的 10 张看板表内容与当前 看板价格表 + 9 张共享表完全一致，则视为已同步，避免升级启动误报「有待发布改动」。
                loaded_dash_ver = pack_builder.digest(
                    [dash_tbls.get(DASHBOARD_PRICE_TABLE, [])] + [dash_tbls.get(t, []) for t in DASHBOARD_SHARED_TABLES]
                )[:12]
                cur_work_ver = self.work_publish_version()
                if cur_work_ver and loaded_dash_ver == cur_work_ver and (meta.get('workTablesVersion') or '') != cur_work_ver:
                    meta = {**meta, 'workTablesVersion': cur_work_ver}
                self._set_published_pack_locked(pub_pack, meta)
                return
            except Exception:  # noqa: BLE001
                traceback.print_exc()

        if auto_bootstrap and self.has_tables() and self.pack is not None:
            try:
                snap = {t: [dict(r) for r in (self.tables.get(t) or [])] for t in ALL_STORE_TABLES}
                boot_from_raw = self._explicit_dash_source != 'direct-maintained'
                if self.storage.mode == 'mysql':
                    manifest, pub_pack = dashboard_publish.publish_to_mysql(
                        snap,
                        self.storage,
                        operator='bootstrap',
                        builder=self._pub_builder,
                        from_raw=boot_from_raw,
                        dashboard_source=self._explicit_dash_source,
                    )
                else:
                    pub_dir_boot = self._csv_publish_dir()
                    manifest, pub_pack = dashboard_publish.publish_to_csv_dir(
                        snap,
                        pub_dir_boot,
                        operator='bootstrap',
                        builder=self._pub_builder,
                        from_raw=boot_from_raw,
                        dashboard_source=self._explicit_dash_source,
                    )
                    self._last_manifest_mtime_ns, self._last_manifest_sig = self._stat_manifest_sig(
                        os.path.join(pub_dir_boot, 'publish-manifest.json')
                    )
                self._set_published_pack_locked(pub_pack, manifest)
                return
            except Exception:  # noqa: BLE001
                traceback.print_exc()

        self._clear_published_pack_locked()

    def _sync_live_dashboard_locked(self, operator='system', allow_empty=False, touched_tables=None):
        """方案 I：直接编辑 30 列展示明细（看板价格表）、确认清洗写入展示明细、或直接更新 9 张共享维表后，
        立即同步刷新正式看板发布层。若当前存在尚未确认写入展示明细的 Raw 价格改动，绝不提前折叠泄漏 Raw 价格。"""
        if self.app_mode != 'full' or (not allow_empty and not self.has_tables()):
            return None
        try:
            # 持有 self.lock 期间直接传只读视图引用，避免每次小改深拷贝 30 万行字典
            snap = self.tables
            if self._explicit_dash_source != 'direct-maintained' and self._has_pending_raw_commit and self.tables.get(DASHBOARD_PRICE_TABLE):
                sync_from_raw = False
                dash_src = 'direct-maintained'
            else:
                sync_from_raw = self._explicit_dash_source != 'direct-maintained'
                dash_src = self._explicit_dash_source
            if self.storage.mode == 'mysql':
                manifest, pub_pack = dashboard_publish.publish_to_mysql(
                    snap,
                    self.storage,
                    operator=operator,
                    builder=self._pub_builder,
                    from_raw=sync_from_raw,
                    touched_tables=touched_tables,
                    dashboard_source=dash_src,
                )
            else:
                dest = self._csv_publish_dir()
                manifest, pub_pack = dashboard_publish.publish_to_csv_dir(
                    snap,
                    dest,
                    operator=operator,
                    builder=self._pub_builder,
                    from_raw=sync_from_raw,
                    touched_tables=touched_tables,
                    dashboard_source=dash_src,
                )
                self._last_manifest_mtime_ns, self._last_manifest_sig = self._stat_manifest_sig(
                    os.path.join(dest, 'publish-manifest.json')
                )
            self._set_published_pack_locked(pub_pack, manifest)
            return manifest
        except Exception:  # noqa: BLE001
            traceback.print_exc()
            return None

    def refresh_dashboard_if_published(self, force=False):
        """检测正式看板发布层是否更新（MySQL pl_dashboard_publish_meta 或 data/dashboard/publish-manifest.json），有变化即原子热重载。
        由独立 _reload_lock 串行化重载，读盘、构建 PackBuilder 包与 gzip 压缩均在 self.lock 之外完成，最后仅极短持锁切换内存快照。"""
        if self.app_mode not in ('dashboard', 'full'):
            return False
        now = time.monotonic()
        min_interval = 0.25 if self.app_mode == 'dashboard' else 1.0
        if not force:
            if not self.lock.acquire(blocking=False):
                return False
            try:
                last_check = self._last_publish_check
                last_sig = self._last_manifest_sig
                last_mtime_ns = self._last_manifest_mtime_ns
                has_pub_meta = self._publish_meta is not None
            finally:
                self.lock.release()
        else:
            with self.lock:
                last_check = self._last_publish_check
                last_sig = self._last_manifest_sig
                last_mtime_ns = self._last_manifest_mtime_ns
                has_pub_meta = self._publish_meta is not None
        if self.storage.mode != 'mysql':
            pub_dir = self._csv_dashboard_read_dir() if self.app_mode == 'dashboard' else self._csv_publish_dir()
            mpath = os.path.join(pub_dir, 'publish-manifest.json')
            mtime_ns, sig = self._stat_manifest_sig(mpath)
            if not force:
                if (
                    sig is not None
                    and sig == last_sig
                    and mtime_ns == last_mtime_ns
                    and has_pub_meta
                ):
                    if self.lock.acquire(blocking=False):
                        try:
                            if self._last_manifest_sig == last_sig and self._publish_meta is not None:
                                self._last_publish_check = now
                        finally:
                            self.lock.release()
                    return False
                if sig is None and (now - last_check) < min_interval:
                    return False
        else:
            pub_dir = None
            mpath = None
            if not force and (now - last_check) < min_interval:
                return False

        if not self._reload_lock.acquire(blocking=bool(force)):
            return False
        try:
            now = time.monotonic()
            if not force:
                if not self.lock.acquire(blocking=False):
                    return False
                try:
                    last_check2 = self._last_publish_check
                    last_sig2 = self._last_manifest_sig
                    last_mtime_ns2 = self._last_manifest_mtime_ns
                    pub_meta2 = dict(self._publish_meta) if isinstance(self._publish_meta, dict) else None
                    cur_ver = self._last_published_version or ((pub_meta2 or {}).get('publishVersion') or '')
                finally:
                    self.lock.release()
            else:
                with self.lock:
                    last_check2 = self._last_publish_check
                    last_sig2 = self._last_manifest_sig
                    last_mtime_ns2 = self._last_manifest_mtime_ns
                    pub_meta2 = dict(self._publish_meta) if isinstance(self._publish_meta, dict) else None
                    cur_ver = self._last_published_version or ((pub_meta2 or {}).get('publishVersion') or '')
            if self.storage.mode != 'mysql':
                next_mtime_ns, next_sig = self._stat_manifest_sig(mpath)
                if (
                    not force
                    and next_sig is not None
                    and next_sig == last_sig2
                    and next_mtime_ns == last_mtime_ns2
                    and pub_meta2 is not None
                ):
                    with self.lock:
                        if self._last_manifest_sig == last_sig2 and self._publish_meta is not None:
                            self._last_publish_check = now
                    return False
            else:
                next_mtime_ns = None
                next_sig = None
                if not force and (now - last_check2) < min_interval:
                    return False
                st_lock = getattr(self.storage, '_lock', None)
                if not force and st_lock is not None:
                    if not st_lock.acquire(blocking=False):
                        return False
                    st_lock.release()

            try:
                meta = self._read_published_meta_from_storage()
            except Exception as e:  # noqa: BLE001
                if self.storage.mode == 'mysql':
                    with self.lock:
                        self._last_publish_check = time.monotonic()
                    self._note_storage_health(False, error=e)
                    return False
                raise
            if self.storage.mode == 'mysql':
                recovered = self._note_storage_health(True)
                if recovered and (self.pack is None or self.published_pack is None):
                    try:
                        self.reload()
                        return True
                    except Exception as e:  # noqa: BLE001
                        self._note_storage_health(False, error=e)
                        return False
            new_ver = (meta or {}).get('publishVersion') or ''
            if not new_ver or new_ver == cur_ver:
                with self.lock:
                    self._last_publish_check = time.monotonic()
                    if next_mtime_ns is not None:
                        self._last_manifest_mtime_ns = next_mtime_ns
                        self._last_manifest_sig = next_sig
                    if meta is not None and self._publish_meta is None:
                        self._publish_meta = dict(meta)
                        self._last_published_version = new_ver
                        self._refresh_read_snapshots_locked()
                return False

            if self.app_mode == 'dashboard':
                load_rejects = []
                line_nos_by_table = {}
                if self.storage.mode == 'mysql':
                    try:
                        dash_tbls = self.storage.load_dashboard_tables()
                    except Exception as e:  # noqa: BLE001
                        with self.lock:
                            self._last_publish_check = time.monotonic()
                        self._note_storage_health(False, error=e)
                        return False
                else:
                    dash_storage = self.storage if os.path.abspath(pub_dir) == os.path.abspath(self.data_dir) else CsvStorage(pub_dir)
                    dash_tbls = dash_storage.load_dashboard_tables(rejects=load_rejects, line_nos_by_table=line_nos_by_table)
                new_columns = {t: list(DASHBOARD_TABLES[t]['columns']) for t in DASHBOARD_TABLES}
                new_tables = {t: dash_tbls.get(t, []) for t in DASHBOARD_TABLES}
                new_digests = {t: (_EMPTY_LIST_DIGEST if not new_tables[t] else pack_builder.digest(new_tables[t])) for t in DASHBOARD_TABLES}
                new_tables_ver = pack_builder.digest([new_digests[t] for t in DASHBOARD_TABLES])[:12]
                local_builder = pack_builder.PackBuilder()
                new_pack = None
                new_pack_bytes = None
                new_pack_gzip_bytes = None
                repack_err = None
                combined_rejects = list(load_rejects)
                if new_tables.get(DASHBOARD_PRICE_TABLE):
                    try:
                        p_lns = line_nos_by_table.get(DASHBOARD_PRICE_TABLE)
                        if p_lns is not None and len(p_lns) != len(new_tables[DASHBOARD_PRICE_TABLE]):
                            p_lns = None
                        new_pack = local_builder.build(
                            new_tables,
                            dashboard_mode=True,
                            price_line_nos=p_lns,
                            price_source_file=f'{DASHBOARD_PRICE_TABLE}.csv',
                        )
                        combined_rejects = list(load_rejects) + list(local_builder.last_rejects or ())
                        if combined_rejects:
                            new_pack['meta'] = {
                                **new_pack['meta'],
                                'rejectsCount': len(combined_rejects),
                                'rejectsFile': None,
                            }
                        new_pack_bytes, new_pack_gzip_bytes = self._encode_wire_pack(new_pack)
                    except Exception as e:  # noqa: BLE001
                        repack_err = e

                with self.lock:
                    self.columns = new_columns
                    self.tables = new_tables
                    self._table_digests = new_digests
                    self._table_digest_refs = {t: new_tables[t] for t in DASHBOARD_TABLES}
                    self._explicit_dash_source = 'direct-maintained'
                    self._load_rejects = load_rejects
                    self._line_nos_by_table = line_nos_by_table
                    self.last_rejects = combined_rejects
                    self.last_rejects_file = None
                    self._tables_version = new_tables_ver
                    self._work_publish_version = None
                    self._clean_cache = None
                    self._clean_cache_all = None
                    self._adj_cache = None
                    if repack_err is not None:
                        self._note_repack_failure(repack_err)
                    else:
                        self.builder = local_builder
                        self._pub_builder = local_builder
                        self.pack = new_pack
                        self.pack_bytes = new_pack_bytes
                        self.pack_gzip_bytes = new_pack_gzip_bytes
                        self.published_pack = new_pack
                        self.published_pack_bytes = new_pack_bytes
                        self.published_pack_gzip_bytes = new_pack_gzip_bytes
                        self.last_repack_error = None
                    self._publish_meta = dict(meta) if isinstance(meta, dict) else None
                    self._last_published_version = new_ver
                    if next_mtime_ns is not None:
                        self._last_manifest_mtime_ns = next_mtime_ns
                        self._last_manifest_sig = next_sig
                    self._last_publish_check = time.monotonic()
                    self._refresh_read_snapshots_locked()
                return True

            # app_mode == 'full'：在 self.lock 之外加载并打包正式发布看板层
            if self.storage.mode == 'mysql':
                try:
                    dash_tbls = self.storage.load_dashboard_tables() if meta else None
                except Exception as e:  # noqa: BLE001
                    with self.lock:
                        self._last_publish_check = time.monotonic()
                    self._note_storage_health(False, error=e)
                    return False
            else:
                pub_storage = CsvStorage(pub_dir)
                dash_exists = os.path.exists(table_path(pub_dir, DASHBOARD_PRICE_TABLE))
                dash_tbls = pub_storage.load_dashboard_tables() if (meta and dash_exists) else None
            if dash_tbls is None:
                with self.lock:
                    self._last_publish_check = time.monotonic()
                return False
            local_pub_builder = pack_builder.PackBuilder()
            pub_pack = local_pub_builder.build(dash_tbls, dashboard_mode=True)
            pub_bytes, pub_gz = self._encode_wire_pack(pub_pack)
            with self.lock:
                self._pub_builder = local_pub_builder
                self.published_pack = pub_pack
                self.published_pack_bytes = pub_bytes
                self.published_pack_gzip_bytes = pub_gz
                self._publish_meta = dict(meta) if isinstance(meta, dict) else None
                self._last_published_version = new_ver
                if next_mtime_ns is not None:
                    self._last_manifest_mtime_ns = next_mtime_ns
                    self._last_manifest_sig = next_sig
                self._last_publish_check = time.monotonic()
                self._refresh_read_snapshots_locked()
            return True
        finally:
            self._reload_lock.release()

    maybe_reload_published_if_changed = refresh_dashboard_if_published

    def has_tables(self):
        if self.app_mode == 'dashboard':
            return bool(self.tables.get(DASHBOARD_PRICE_TABLE))
        return bool(self.tables.get(DASHBOARD_PRICE_TABLE) or self.tables.get('价格主表'))

    def _repack(self):
        """从内存里的表重打包。打包抛错（例如 SKU id 冲突）不再让进程退出：维持旧包、在包的 meta 里记下错误、
        完整堆栈打进 stderr（2026-12-04 审计 F-07）。此前启动时这里一抛，服务器就起不来，要手工去 CSV 里删坏行。
        latest-pack.json 只是最近一次成功打包的落盘副本，服务器不读它（F-71）。"""
        self._clean_cache = None
        self._clean_cache_all = None
        self._adj_cache = None
        if not self.has_tables():
            self.pack, self.pack_bytes, self.pack_gzip_bytes = None, None, None
            self._refresh_read_snapshots_locked()
            return
        try:
            if self.app_mode == 'dashboard':
                build_tables = self.tables
                src_tbl = DASHBOARD_PRICE_TABLE
            elif self.tables.get('价格主表'):
                build_tables = {t: self.tables.get(t, []) for t in TABLES}
                src_tbl = '价格主表'
            else:
                build_tables = {t: self.tables.get(t, []) for t in DASHBOARD_TABLES}
                src_tbl = DASHBOARD_PRICE_TABLE
            p_lns = self._line_nos_by_table.get(src_tbl)
            if p_lns is not None and len(p_lns) != len(build_tables.get(src_tbl) or ()):
                p_lns = None
            pack = self.builder.build(
                build_tables,
                dashboard_mode=(self.app_mode == 'dashboard'),
                price_line_nos=p_lns,
                price_source_file=f'{src_tbl}.csv',
            )
            combined_rejects = list(self._load_rejects or ()) + list(self.builder.last_rejects or ())
            self.last_rejects = combined_rejects
            if combined_rejects:
                rel_rej = None
                if self.app_mode != 'dashboard':
                    try:
                        if self.data_dir and os.path.isdir(self.data_dir):
                            rel_rej, _ = write_rejects_csv(self.data_dir, combined_rejects)
                    except OSError:
                        rel_rej = None
                self.last_rejects_file = rel_rej
                pack['meta'] = {
                    **pack['meta'],
                    'rejectsCount': len(combined_rejects),
                    'rejectsFile': rel_rej,
                }
                print(
                    f"[pricelens-server] 校验拒收 {len(combined_rejects)} 行（已排除出包"
                    + (f"，明细落盘：{rel_rej}" if rel_rej else '')
                    + "）：",
                    file=sys.stderr,
                )
                for item in combined_rejects[:10]:
                    loc = f"{item.get('file') or ''} 第 {item.get('line') or '?'} 行".strip()
                    print(
                        f"[pricelens-server]   × {loc} [{item.get('field') or ''}] {item.get('reason') or ''}",
                        file=sys.stderr,
                    )
                if len(combined_rejects) > 10:
                    print(f"[pricelens-server]   … 其余 {len(combined_rejects) - 10} 行见 {rel_rej or '管理台数据质量面板'}", file=sys.stderr)
            else:
                self.last_rejects_file = None
            if pack['meta'].get('droppedEmptyGroups', 0) > 0:
                print(
                    f"[pricelens-server] 提示：有 {pack['meta']['droppedEmptyGroups']} 个周候选组因全部候选无效被整组跳过（droppedEmptyGroups）",
                    file=sys.stderr,
                )
            pack_bytes, pack_gzip_bytes = self._encode_wire_pack(pack)
        except Exception as e:  # noqa: BLE001 —— 打包失败只降级，不上抛
            self._note_repack_failure(e)
            self._refresh_read_snapshots_locked()
            return
        self.pack, self.pack_bytes, self.pack_gzip_bytes = pack, pack_bytes, pack_gzip_bytes
        self.last_repack_error = None
        self._refresh_read_snapshots_locked()
        if self.app_mode == 'dashboard':
            return
        self._write_latest_pack_locked()

    def _write_latest_pack_locked(self):
        if not self.pack_bytes:
            return False
        tmp = None
        try:
            os.makedirs(os.path.dirname(self.pack_path) or '.', exist_ok=True)
            tmp = write_tmp(self.pack_path, self.pack_bytes, fsync=False)
            replace_file_atomic(tmp, self.pack_path)
            return True
        except OSError:
            # 数据包在内存里已经是新的，只是落盘副本写不了（磁盘满等）；下次打包会再写
            try:
                if tmp and os.path.exists(tmp):
                    os.unlink(tmp)
            except OSError:
                pass
            traceback.print_exc()
            return False

    def write_latest_pack(self):
        """显式将当前内存包写入 data/latest-pack.json（供 --rebuild 在全模式下同步刷新缓存，P2-1）。"""
        with self.lock:
            return self._write_latest_pack_locked()

    def _note_repack_failure(self, error):
        """重打包失败后的降级：记下错误、堆栈进 stderr、内存里维持旧包并在 meta 里标注。"""
        self.last_repack_error = {'message': f'{type(error).__name__}: {error}'[:300],
                                  'at': datetime.now().astimezone().isoformat(timespec='seconds')}
        traceback.print_exc()
        if self.pack is not None:
            # generatedAt 不动：前端看门狗拿它比对「包有没有变」，旧包就该继续被认成旧包
            self.pack = {**self.pack, 'meta': {**self.pack.get('meta', {}), 'repackError': self.last_repack_error}}
            wire_pack = {**self.pack, 'sales': []} if self.pack.get('salesPackB64') else self.pack
            self.pack_bytes = json.dumps(wire_pack, ensure_ascii=False, separators=(',', ':')).encode('utf-8')
            self.pack_gzip_bytes = gzip.compress(self.pack_bytes, compresslevel=6, mtime=0)

    def _pack_error(self, prefix):
        """写入 / 恢复已落盘但数据包没生成出来时的如实提示（正常为 None）。"""
        if not self.last_repack_error:
            return None
        return {'message': prefix, 'detail': self.last_repack_error['message'], 'at': self.last_repack_error['at']}

    def tables_version(self):
        with self.lock:
            if self._tables_version:
                return self._tables_version
            return self.pack.get('tablesVersion') if isinstance(self.pack, dict) else None

    def pack_snapshot(self):
        return self._draft_snap

    def publish_meta(self):
        with self.lock:
            return dict(self._publish_meta) if isinstance(self._publish_meta, dict) else None

    def work_publish_version(self):
        with self.lock:
            if not self.has_tables():
                return None
            if self._work_publish_version is None:
                self._work_publish_version = self._compute_work_publish_version_locked()
            return self._work_publish_version

    def has_pending_raw_commit(self):
        with self.lock:
            if self.app_mode == 'dashboard' or not self.has_tables():
                return False
            return bool(self._has_pending_raw_commit)

    def has_unpublished_changes(self):
        with self.lock:
            if self.app_mode == 'dashboard' or not self.has_tables():
                return False
            work_ver = self._work_publish_version
            if work_ver is None:
                work_ver = self._compute_work_publish_version_locked()
                self._work_publish_version = work_ver
            pub_work_ver = (self._publish_meta or {}).get('workTablesVersion') or ''
            return bool(self._has_pending_raw_commit or (work_ver and pub_work_ver != work_ver))

    @staticmethod
    def _meta_summary(pack_obj, builder_obj):
        if not pack_obj:
            return None
        dims = pack_obj['dims']
        return {
            'generatedAt': pack_obj['generatedAt'],
            'tablesVersion': pack_obj['tablesVersion'],
            'weeks': len(dims['time']),
            'skus': len(dims['product']),
            'sales': len(pack_obj['sales']),
            'rebuilt': list(builder_obj.last_rebuilt),
        }

    def published_pack_meta(self):
        with self.lock:
            return self._meta_summary(self.published_pack, self._pub_builder)

    def published_pack_snapshot(self):
        return self._published_snap

    def ping_snapshot(self):
        return dict(self._ping_snap)

    def schema_snapshot(self):
        with self.lock:
            return self.schema(), self.pack_meta(), self.tables_version()

    def _check_expected_version_locked(self, expected_version):
        if not expected_version or expected_version == '*':
            return
        current = self.tables_version()
        if current and str(expected_version).strip() != str(current):
            raise VersionConflict(str(expected_version).strip(), current)

    def pack_meta(self):
        with self.lock:
            if not self.pack:
                return None
            dims = self.pack['dims']
            return {'generatedAt': self.pack['generatedAt'], 'tablesVersion': self.pack['tablesVersion'],
                    'weeks': len(dims['time']), 'skus': len(dims['product']), 'sales': len(self.pack['sales']),
                    'rebuilt': list(self.builder.last_rebuilt)}

    def country_codes(self):
        """国家编码名录（国家默认平台表）。访问统计上报的 country 维度按它校验。"""
        with self.lock:
            return {(r.get('国家编码') or '').strip() for r in (self.tables.get('国家默认平台') or [])} - {''}

    def schema(self):
        with self.lock:
            return [{'name': t, 'prefix': s['prefix'], 'columns': self.columns.get(t) or s['columns'], 'key': s['key'],
                     'required': s['required'], 'rows': len(self.tables.get(t, []))} for t, s in ALL_STORE_TABLES.items()]

    def query(self, table, filters=None, q='', sort=None, desc=False, offset=0, limit=100, week_from=None, week_to=None):
        """筛选（列 = 值，精确）+ 周区间（含两端，按「周」列字符串比较：2026W19 ≤ 周 ≤ 2026W48）
        + 全文（任一列包含，大小写不敏感）+ 排序 + 分页。limit=None = 全部（筛选导出用）。"""
        with self.lock:
            rows = self.tables[table]
            cols = self.columns[table]
            filters = {k: v for k, v in (filters or {}).items() if k in cols}
            if filters:
                rows = [r for r in rows if all((r.get(k) or '') == v for k, v in filters.items())]
            if (week_from or week_to) and '周' in cols:
                lo, hi = week_from or '', week_to or '\uffff'
                rows = [r for r in rows if lo <= (r.get('周') or '') <= hi]
            if q:
                needle = q.lower()
                rows = [r for r in rows if any(needle in (v or '').lower() for v in r.values())]
            if sort and sort in cols:
                def sk(r):
                    v = r.get(sort) or ''
                    n = V.parse_float(v)
                    return (0, n, '') if n is not None else (1, 0, v)
                rows = sorted(rows, key=sk, reverse=desc)
            total = len(rows)
            offset = max(0, offset)
            page = rows[offset:] if limit is None else rows[offset:offset + max(0, limit)]
            # 与页面在同一把锁内取版本。其他表的后台刷新不能替这批草稿认领一个新版本。
            return {'total': total, 'rows': page, 'columns': cols, 'tablesVersion': self.tables_version()}

    # ---------------- 校验 ----------------

    def _scope_cols_of(self, table):
        cols = self.columns.get(table) or ALL_STORE_TABLES.get(table, {}).get('columns') or ()
        cc_col = '国家编码' if '国家编码' in cols else ('国家' if '国家' in cols else None)
        ind_col = '产业' if '产业' in cols else None
        return cc_col, ind_col

    def _infer_benchmark_industry_locked(self, row):
        ind = (row.get('产业') or '').strip()
        if ind:
            return ind
        own_bm = ((row.get('主品牌') or '').strip(), (row.get('主型号') or '').strip())
        comp_bm = ((row.get('竞品品牌') or '').strip(), (row.get('竞品型号') or '').strip())
        own_inds = set()
        comp_inds = set()
        for tr in (self.tables.get('产品树') or ()):
            ti = (tr.get('产业') or '').strip()
            if not ti:
                continue
            bm = ((tr.get('品牌') or '').strip(), (tr.get('型号') or '').strip())
            if own_bm[0] and own_bm[1] and bm == own_bm:
                own_inds.add(ti)
            if comp_bm[0] and comp_bm[1] and bm == comp_bm:
                comp_inds.add(ti)
        if len(own_inds) == 1:
            return next(iter(own_inds))
        if own_inds and comp_inds and len(own_inds & comp_inds) == 1:
            return next(iter(own_inds & comp_inds))
        if len(comp_inds) == 1:
            return next(iter(comp_inds))
        return ''

    @staticmethod
    def _is_global_scope_key(sk):
        return sk == '' or (isinstance(sk, tuple) and len(sk) >= 1 and sk[0] == '')

    def _row_scope_key(self, table, row, cc_col, ind_col):
        if not cc_col and not ind_col:
            return None
        req = set(schema_of(table).get('required') or ())
        norm_row = V.normalize_country_code_in_row(table, row)
        cc_val = (norm_row.get(cc_col) or '').strip().upper() if cc_col else ''
        ind_val = (norm_row.get(ind_col) or '').strip() if ind_col else ''
        has_payload = any((str(v or '').strip()) for k, v in norm_row.items() if k != '行ID')
        if cc_col and cc_col in req and not cc_val:
            if table == '大促表' and (norm_row.get('促销名') or '').strip():
                return ''
            return None
        if ind_col and ind_col in req and not ind_val:
            return None
        if cc_col and ind_col:
            if not cc_val and not ind_val and not has_payload:
                return None
            return (cc_val, ind_val)
        if cc_col:
            if not cc_val and not has_payload:
                return None
            if not cc_val and table == '对标表':
                return ('', self._infer_benchmark_industry_locked(norm_row))
            return cc_val
        if not ind_val and not has_payload:
            return None
        return ind_val

    def scope_coverage(self, table, rows_with_line):
        with self.lock:
            cc_col, ind_col = self._scope_cols_of(table)
            has_scope = bool(cc_col or ind_col)
            existing = self.tables.get(table) or ()
            norm_rows = [
                (ln, V.normalize_country_code_in_row(table, r))
                for ln, r in (rows_with_line or ())
                if isinstance(r, dict)
            ]
            if cc_col:
                file_ccs = sorted({
                    (r.get(cc_col) or '').strip().upper()
                    for _, r in norm_rows
                    if (r.get(cc_col) or '').strip()
                })
                existing_ccs = {
                    (r.get(cc_col) or '').strip().upper()
                    for r in existing
                    if (r.get(cc_col) or '').strip()
                }
                untouched_ccs = len(existing_ccs - set(file_ccs))
            else:
                file_ccs = []
                untouched_ccs = 0
            if ind_col:
                file_inds = sorted({
                    (r.get(ind_col) or '').strip()
                    for _, r in norm_rows
                    if (r.get(ind_col) or '').strip()
                })
                existing_inds = {
                    (r.get(ind_col) or '').strip()
                    for r in existing
                    if (r.get(ind_col) or '').strip()
                }
                untouched_inds = len(existing_inds - set(file_inds))
            else:
                file_inds = []
                untouched_inds = 0
            out = {
                'hasScopeCols': has_scope,
                'fileCountries': file_ccs,
                'untouchedCountriesCount': untouched_ccs,
                'fileIndustries': file_inds,
                'untouchedIndustriesCount': untouched_inds,
            }
            if cc_col:
                req = set(schema_of(table).get('required') or ())
                target_scopes = {
                    sk for _, r in norm_rows
                    if (sk := self._row_scope_key(table, r, cc_col, ind_col)) is not None
                }
                global_target_scopes = {sk for sk in target_scopes if self._is_global_scope_key(sk)}
                existing_global_count = 0
                global_affected = 0
                for er in existing:
                    esk = self._row_scope_key(table, er, cc_col, ind_col)
                    if esk is not None and self._is_global_scope_key(esk):
                        existing_global_count += 1
                        if esk in global_target_scopes:
                            global_affected += 1
                allows_global = (
                    cc_col not in req
                    or table == '大促表'
                    or bool(global_target_scopes)
                    or existing_global_count > 0
                )
                if allows_global:
                    out['includesGlobalScope'] = bool(global_target_scopes)
                    out['globalRowsAffected'] = global_affected
            return out

    def _scoped_existing_ids_locked(self, table, rows_with_line):
        cc_col, ind_col = self._scope_cols_of(table)
        if not cc_col and not ind_col:
            return set()
        target_scopes = set()
        for _, r in (rows_with_line or ()):
            if not isinstance(r, dict):
                continue
            sk = self._row_scope_key(table, r, cc_col, ind_col)
            if sk is not None:
                target_scopes.add(sk)
        if not target_scopes:
            return set()
        matched_ids = set()
        for er in (self.tables.get(table) or ()):
            rid = (er.get('行ID') or '').strip()
            if not rid:
                continue
            esk = self._row_scope_key(table, er, cc_col, ind_col)
            if esk in target_scopes:
                matched_ids.add(rid)
        return matched_ids

    def _catalogs(self, need_price_index=False):
        return V.build_catalogs(self.tables, include_price_index=need_price_index)

    def _val_rows_for(self, table, upserts, replace=False, deletes=(), replace_scope=False):
        known_tree_brands = {
            (tr.get('品牌') or '').strip()
            for tr in (self.tables.get('产品树') or ())
            if (tr.get('品牌') or '').strip()
        }
        tbl_cols = set(ALL_STORE_TABLES[table]['columns'])
        aliases = T.model_aliases(self.tables.get('产品树') or ()) if table == '链接运营表' else {}
        norm_upserts = []
        for line, row in (upserts or ()):
            if isinstance(row, dict) and '配置5' in tbl_cols and LEGACY_SPEC_ALIASES.keys() & row.keys():
                try:
                    row = migrate_config_row(row)
                except ValueError as exc:
                    raise ValueError(f'第 {line} 行，{exc}') from exc
            nr = V.normalize_country_code_in_row(table, row)
            nr = V.normalize_memstore_in_row(table, nr)
            if known_tree_brands and isinstance(nr, dict):
                changed_b = None
                for bcol in ('品牌', '主品牌', '竞品品牌'):
                    if bcol in nr:
                        raw_b = (nr.get(bcol) or '').strip()
                        if raw_b and raw_b not in known_tree_brands:
                            canon_b = entity_check.normalize_brand_alias(raw_b, known_tree_brands)
                            if canon_b in known_tree_brands:
                                if changed_b is None:
                                    changed_b = dict(nr)
                                changed_b[bcol] = canon_b
                if changed_b is not None:
                    nr = changed_b
            if aliases and isinstance(nr, dict):
                model = T.source_model(aliases, nr.get("产业") or "", nr.get("品牌") or "", nr.get("型号") or "")
                if model and model != nr.get("型号"):
                    nr = {**nr, "型号": model}
            norm_upserts.append((line, nr))
        upserts = norm_upserts
        gov = None
        if table in ('价格主表', DASHBOARD_PRICE_TABLE):
            cand_gov = self._get_spec_governance_locked()
            if cand_gov.get('ignoredDims') or cand_gov.get('mergeRules'):
                gov = cand_gov
        if replace or replace_scope:
            if gov is not None:
                return spec_governance.normalize_batch_by_governance(
                    table, upserts, gov, existing_rows=(), replace=True,
                )
            return upserts
        by_id = {(r.get('行ID') or '').strip(): r for r in self.tables[table] if (r.get('行ID') or '').strip()}
        del_set = {str(x).strip() for x in (deletes or ()) if str(x).strip()}
        existing_recrawl_by_rk = None
        reused_recrawl_ids = set()
        if table == '补采任务':
            batch_explicit_ids = {
                (r.get('行ID') or '').strip()
                for _, r in upserts
                if isinstance(r, dict) and (r.get('行ID') or '').strip()
            }
            existing_recrawl_by_rk = {}
            for er in self.tables.get('补采任务') or ():
                er_id = (er.get('行ID') or '').strip()
                if not er_id or er_id in del_set or er_id in batch_explicit_ids:
                    continue
                existing_recrawl_by_rk.setdefault(recrawl_key_of(er), er)
        out = []
        for line, row in upserts:
            rid = (row.get('行ID') or '').strip()
            if not rid and existing_recrawl_by_rk is not None and isinstance(row, dict):
                rk = recrawl_key_of(row)
                hit_er = existing_recrawl_by_rk.get(rk)
                hit_id = (hit_er.get('行ID') or '').strip() if hit_er is not None else ''
                if hit_er is not None and hit_id and hit_id not in reused_recrawl_ids:
                    reused_recrawl_ids.add(hit_id)
                    merged = dict(hit_er)
                    for k_col, v_col in row.items():
                        if k_col != '行ID':
                            merged[k_col] = v_col
                    merged['行ID'] = hit_id
                    merged['状态'] = (row.get('状态') or '').strip() or RECRAWL_OPEN
                    if merged['状态'] == RECRAWL_OPEN and '关联行ID' not in row:
                        merged['关联行ID'] = ''
                    if not (merged.get('创建时间') or '').strip():
                        merged['创建时间'] = datetime.now().strftime('%Y-%m-%d %H:%M:%S')
                    out.append((line, merged))
                    continue
            old = by_id.get(rid)
            merged = {**old, **row} if old is not None else row
            out.append((line, merged))
        if gov is not None:
            active_existing = (
                [r for r in self.tables[table] if (r.get('行ID') or '').strip() not in del_set]
                if del_set else self.tables[table]
            )
            return spec_governance.normalize_batch_by_governance(
                table, out, gov, existing_rows=active_existing, replace=False,
            )
        return out

    def _ignored_ids_for(self, table, upserts, deletes=(), replace=False, replace_scope=False):
        existing_ids = {(r.get('行ID') or '').strip() for r in self.tables[table]} - {''}
        ignored = {str(x).strip() for x in deletes if str(x).strip()}
        if replace:
            incoming_ids = {(row.get('行ID') or '').strip() for _, row in upserts if (row.get('行ID') or '').strip()}
            ignored |= existing_ids - incoming_ids
        elif replace_scope:
            scoped_ids = self._scoped_existing_ids_locked(table, upserts)
            incoming_ids = {(row.get('行ID') or '').strip() for _, row in upserts if (row.get('行ID') or '').strip()}
            ignored |= scoped_ids - incoming_ids
        return ignored

    def _price_index_locked(self):
        disp = self.tables.get(DASHBOARD_PRICE_TABLE) or []
        raw = self.tables.get('价格主表') or []
        return V.build_price_index(list(disp) + list(raw))

    @staticmethod
    def _empty_replace_error_message(replace_scope=False):
        mode_label = '按范围替换（replace_scope）' if replace_scope else '整表替换（replace）'
        return f'{mode_label}不支持导入 0 行空模板文件（为防误清空数据；如需清空全表请使用「清空全表」/ clear_table）'

    def validate(self, table, rows_with_line, replace=False, allow_week_mismatch=False, replace_scope=False, deletes=(),
                 match_display_replays=False):
        with self.lock:
            if replace_scope and not any(self._scope_cols_of(table)):
                raise ValueError(f'表「{table}」不含国家或产业列，不支持按范围替换（replace_scope）')
            eff_replace = bool(replace or replace_scope)
            if eff_replace and not rows_with_line:
                msg = self._empty_replace_error_message(replace_scope=replace_scope)
                return [{'line': 1, 'rowId': '', 'status': 'error', 'reasons': [msg], 'suggestions': []}]
            need_pi = table in ('对标表', '国家产业默认呈现')
            catalogs = self._catalogs(need_price_index=need_pi)
            price_index = catalogs['price_index'] if need_pi else None
            val_rows = self._val_rows_for(table, rows_with_line, replace=replace, deletes=deletes, replace_scope=replace_scope)
            ignored_ids = self._ignored_ids_for(table, val_rows, deletes=deletes, replace=replace, replace_scope=replace_scope)
            results = V.validate_rows(
                table, val_rows, catalogs, self.tables[table], price_index,
                ignored_ids=ignored_ids, replace=eff_replace, allow_week_mismatch=allow_week_mismatch,
                match_display_replays=match_display_replays,
            )
            ok_rows = self._ok_rows(val_rows, results)
            present_ids = {r['rowId'] for r in results if r.get('rowId')}
            existing_ids = {(r.get('行ID') or '').strip() for r in self.tables[table]} - {''}
            explicit_del_ids = {str(x).strip() for x in (deletes or ()) if str(x).strip()} & existing_ids
            if replace:
                delete_ids = explicit_del_ids | (existing_ids - present_ids)
            elif replace_scope:
                delete_ids = explicit_del_ids | (self._scoped_existing_ids_locked(table, val_rows) - present_ids)
            else:
                delete_ids = explicit_del_ids
            if ok_rows:
                plan = self._plan_write(table, ok_rows, delete_ids, eff_replace, catalogs=catalogs)
                for r in results:
                    if r['line'] in plan['conflicts']:
                        r['status'] = 'error'
                        r['reasons'].append(
                            f'更新后行键与表内 {plan["conflicts"][r["line"]]} 重复'
                            f'（增量更新只覆盖文件里出现的列、缺失列保留原值，合并后与它撞键）'
                        )
                    tc = plan['trustConflicts'].get(r['line'])
                    if tc:
                        r['status'] = 'error'
                        r['reasons'].append(tc)
                    rc = plan.get('rankConflicts', {}).get(r['line'])
                    if rc:
                        r['status'] = 'error'
                        r['reasons'].append(rc)
                if table in ('国家默认平台', '产品树'):
                    self._check_referential_integrity_locked(table, plan['rows'], results, raise_error=False)
            elif table in ('国家默认平台', '产品树') and delete_ids:
                surviving = [r for r in self.tables[table] if (r.get('行ID') or '').strip() not in delete_ids]
                self._check_referential_integrity_locked(table, surviving, results, raise_error=False)
            return results

    # ---------------- 写 ----------------

    def _validate_trust_only_patch_locked(self, raw_upserts):
        """仅改 价格主表「采信」列的快速安全校验：只核验 行ID 存在/不重复与 采信 ∈ {'', '是'}，
        避免存量行上与采信无关的历史格式瑕疵阻断整批平滑采信；同组多采信仍由 _merge_rows 严格拦截。"""
        by_id = {(r.get('行ID') or '').strip(): r for r in self.tables['价格主表'] if (r.get('行ID') or '').strip()}
        seen_ids = {}
        results = []
        for line, row in raw_upserts:
            rid = (row.get('行ID') or '').strip()
            if rid in seen_ids:
                results.append({'line': line, 'rowId': rid, 'status': 'error',
                                'reasons': [f'行ID「{rid}」与第 {seen_ids[rid]} 行重复'], 'suggestions': []})
                continue
            seen_ids[rid] = line
            old = by_id.get(rid)
            if old is None:
                results.append({'line': line, 'rowId': rid, 'status': 'error',
                                'reasons': [f'行ID「{rid}」在表里不存在'], 'suggestions': []})
                continue
            trust = (row.get('采信') or '').strip()
            if trust and trust != '是':
                results.append({'line': line, 'rowId': rid, 'status': 'error',
                                'reasons': ['采信应为空或「是」（同组只采信一个候选）'], 'suggestions': []})
                continue
            old_trust = (old.get('采信') or '').strip()
            status = 'unchanged' if trust == old_trust else 'update'
            results.append({'line': line, 'rowId': rid, 'status': status, 'reasons': [], 'suggestions': []})
        return results

    def write_rows(self, table, upserts=(), deletes=(), reason='编辑', operator='system', **kwargs):
        norm_upserts = []
        for idx, item in enumerate(upserts or (), start=1):
            if isinstance(item, tuple) and len(item) == 2 and isinstance(item[1], dict):
                norm_upserts.append((item[0], item[1]))
            elif isinstance(item, dict):
                norm_upserts.append((idx, item))
            else:
                raise ValueError('upserts 里的每一项必须是行字典或 (line, row) 元组')
        return self.apply(table, norm_upserts, deletes=deletes, reason=reason, operator=operator, **kwargs)

    def apply(self, table, upserts, deletes=(), reason='编辑', operator='system', partial=False, replace=False,
              expected_version=None, patch=False, register_new_configs=False, allow_week_mismatch=False,
              replace_scope=False, lock_manual_edits=True, match_display_replays=False):
        """写入流水线。upserts = [(line, row)]；deletes = [行ID]。
        返回 {results, summary, backupId, packVersion, deleted, packError}。有错且非 partial → 抛 WriteRejected；
        版本不匹配 → 抛 VersionConflict（409）；patch=True 时支持仅传改动列（如 {行ID, 采信}）与表内原行合并后校验。
        落盘中途失败 → 抛 WriteFailed（内存已拉回磁盘状态）；重打包失败不抛，由 packError 如实带回。"""
        with self._publish_lock:
            with self.lock:
                self._check_expected_version_locked(expected_version)
                if replace_scope and not any(self._scope_cols_of(table)):
                    raise ValueError(f'表「{table}」不含国家或产业列，不支持按范围替换（replace_scope）')
                eff_replace = bool(replace or replace_scope)
                if eff_replace and not upserts:
                    msg = self._empty_replace_error_message(replace_scope=replace_scope)
                    raise WriteRejected(
                        [{'line': 1, 'rowId': '', 'status': 'error', 'reasons': [msg], 'suggestions': []}],
                        msg,
                    )
                is_trust_only_patch = (
                    table == '价格主表'
                    and not eff_replace
                    and not deletes
                    and bool(upserts)
                    and all(
                        isinstance(r, dict)
                        and set(r.keys()) <= {'行ID', '采信'}
                        and (patch or ('行ID' in r and '采信' in r))
                        and bool((r.get('行ID') or '').strip())
                        for _, r in upserts
                    )
                )
                if is_trust_only_patch:
                    catalogs = None
                    price_index = None
                    val_rows = upserts
                    ignored_ids = set()
                    results = self._validate_trust_only_patch_locked(upserts)
                else:
                    need_pi = table in ('对标表', '国家产业默认呈现')
                    catalogs = self._catalogs(need_price_index=need_pi)
                    price_index = catalogs['price_index'] if need_pi else None
                    val_rows = self._val_rows_for(table, upserts, replace=replace, deletes=deletes, replace_scope=replace_scope)
                    ignored_ids = self._ignored_ids_for(table, val_rows, deletes=deletes, replace=replace, replace_scope=replace_scope)
                    results = V.validate_rows(
                        table, val_rows, catalogs, self.tables[table], price_index,
                        ignored_ids=ignored_ids, replace=eff_replace, allow_week_mismatch=allow_week_mismatch,
                        match_display_replays=match_display_replays,
                    )
                existing_ids = {(r.get('行ID') or '').strip() for r in self.tables[table]}
                upsert_ids = {(row.get('行ID') or '').strip() for _, row in val_rows if (row.get('行ID') or '').strip()}
                both_ids = {rid for rid in deletes if rid in existing_ids and rid in upsert_ids}
                if both_ids:
                    for r in results:
                        if r.get('rowId') in both_ids:
                            r['status'] = 'error'
                            r['reasons'].append('同批写入不能同时更新并删除同一行ID')
                for rid in deletes:
                    if rid not in existing_ids:
                        results.append({'line': None, 'rowId': rid, 'status': 'error', 'reasons': [f'要删除的行ID「{rid}」不存在'],
                                        'suggestions': []})
                    elif rid in both_ids:
                        results.append({'line': None, 'rowId': rid, 'status': 'error',
                                        'reasons': [f'行ID「{rid}」同时出现在更新和删除列表，拒绝处理'], 'suggestions': []})
                errors = [r for r in results if r['status'] == 'error']
                if errors and not partial:
                    raise WriteRejected(results)
                # 出现在本批里的行ID 都算「文件里有这一行」，校验失败的行也算：整表替换 + 只导入通过的行时，
                # 这些行原样保留，不能当成「文件里没出现」删掉（2026-12-04 审计 F-05）
                present_ids = {r['rowId'] for r in results if r['rowId']}
                delete_ids = {rid for rid in deletes if rid in existing_ids and rid not in both_ids}
                ok_rows = self._ok_rows(val_rows, results)
                if replace:
                    delete_ids |= existing_ids - present_ids - {''}
                elif replace_scope:
                    scope_source = ok_rows if partial else val_rows
                    scoped_ids = self._scoped_existing_ids_locked(table, scope_source)
                    if partial and not ok_rows and errors and self._scoped_existing_ids_locked(table, val_rows):
                        raise WriteRejected(results, '按范围替换模式下没有任何通过校验的行，已拒绝清空该范围数据')
                    delete_ids |= scoped_ids - present_ids - {''}
                if replace and partial and not ok_rows and errors and existing_ids and delete_ids >= existing_ids:
                    raise WriteRejected(results, '整表替换模式下没有任何通过校验的行，已拒绝清空表')
                plan = self._plan_write(
                    table, ok_rows, delete_ids, eff_replace,
                    register_new_configs=register_new_configs,
                    catalogs=catalogs,
                    trust_only=is_trust_only_patch,
                )
                if plan['conflicts'] or plan['trustConflicts'] or plan.get('rankConflicts'):
                    # 增量更新的行是「原行 + 输入里出现的列」合并出来的，校验时看的是输入行本身：合并后的行键
                    # 可能撞上表里另一行，或同一候选组出现 ≥2 条采信行，或部分导入时对比品牌排序与未放行行撞号。这里统一兜住。
                    for r in results:
                        if r['line'] in plan['conflicts']:
                            r['status'] = 'error'
                            r['reasons'].append(
                                f'更新后行键与表内 {plan["conflicts"][r["line"]]} 重复'
                                f'（增量更新只覆盖文件里出现的列、缺失列保留原值，合并后与它撞键）')
                        if r['line'] in plan['trustConflicts']:
                            r['status'] = 'error'
                            r['reasons'].append(plan['trustConflicts'][r['line']])
                        if r['line'] in plan.get('rankConflicts', {}):
                            r['status'] = 'error'
                            r['reasons'].append(plan['rankConflicts'][r['line']])
                    if not partial:
                        msg = '同一候选组不能同时采信多条候选，整批未入库' if plan['trustConflicts'] and not plan['conflicts'] else '有不通过的行，整批未入库'
                        raise WriteRejected(results, msg)
                    # partial=True：若有行因碰撞 / 采信冲突被剔除，须对剩余行重跑一遍校验，确保「批内增量声明」依赖链不悬空
                    rejected_map = {r['line']: r for r in results if r['line'] is not None and r['status'] == 'error'}
                    delete_errs = [r for r in results if r['line'] is None]
                    remaining = [(l, r) for l, r in val_rows if l not in rejected_map]
                    if is_trust_only_patch:
                        re_results = self._validate_trust_only_patch_locked(remaining)
                    else:
                        re_results = V.validate_rows(
                            table, remaining, catalogs, self.tables[table], price_index,
                            ignored_ids=ignored_ids, replace=eff_replace, allow_week_mismatch=allow_week_mismatch,
                            match_display_replays=match_display_replays,
                        )
                    results = sorted([*re_results, *rejected_map.values()], key=lambda x: x['line']) + delete_errs
                    ok_rows = self._ok_rows(val_rows, results)
                    if replace:
                        present_ids = {r['rowId'] for r in results if r['rowId']}
                        delete_ids = {rid for rid in deletes if rid in existing_ids and rid not in both_ids} | (existing_ids - present_ids - {''})
                    elif replace_scope:
                        present_ids = {r['rowId'] for r in results if r['rowId']}
                        scoped_ids = self._scoped_existing_ids_locked(table, ok_rows)
                        if not ok_rows and self._scoped_existing_ids_locked(table, val_rows):
                            raise WriteRejected(results, '按范围替换模式下没有任何通过校验的行，已拒绝清空该范围数据')
                        delete_ids = {rid for rid in deletes if rid in existing_ids and rid not in both_ids} | (scoped_ids - present_ids - {''})
                    if replace and partial and not ok_rows and existing_ids and delete_ids >= existing_ids:
                        raise WriteRejected(results, '整表替换模式下没有任何通过校验的行，已拒绝清空表')
                    plan = self._plan_write(
                        table, ok_rows, delete_ids, eff_replace,
                        register_new_configs=register_new_configs,
                        catalogs=catalogs,
                        trust_only=is_trust_only_patch,
                    )
                if table in ('国家默认平台', '产品树'):
                    self._check_referential_integrity_locked(table, plan['rows'], results)
                if not ok_rows and not delete_ids:
                    if table == DASHBOARD_PRICE_TABLE and not lock_manual_edits and (replace or replace_scope):
                        surviving_uks = {
                            _manual_unit_key_str(r)
                            for r in (self.tables.get(DASHBOARD_PRICE_TABLE) or ())
                            if any(dashboard_unit_key_of(r))
                        }
                        if replace:
                            next_locks = set()
                        else:
                            cc_col_s, ind_col_s = self._scope_cols_of(DASHBOARD_PRICE_TABLE)
                            valid_lines = {r['line'] for r in results if r.get('status') != 'error' and r.get('line') is not None}
                            scope_src = [(l, r) for l, r in val_rows if l in valid_lines] if partial else val_rows
                            replaced_scopes = {
                                sk for _, r in (scope_src or ())
                                if isinstance(r, dict) and (sk := self._row_scope_key(DASHBOARD_PRICE_TABLE, r, cc_col_s, ind_col_s)) is not None
                            }
                            next_locks = set()
                            for uk_s in self._get_manual_display_locks_locked():
                                if uk_s not in surviving_uks:
                                    continue
                                parts = uk_s.split('\x1f')
                                uk_scope = (parts[1].strip().upper(), parts[2].strip()) if len(parts) >= 3 else None
                                if uk_scope in replaced_scopes:
                                    continue
                                next_locks.add(uk_s)
                        if next_locks != self._get_manual_display_locks_locked():
                            self._save_manual_display_locks_locked(next_locks)
                    return {'results': results, 'summary': V.summarize(results), 'backupId': None,
                            'tablesVersion': self.tables_version(),
                            'packVersion': self.pack and self.pack['tablesVersion'], 'deleted': 0, 'packError': None}
                link_sync = None
                if not self.independent_links and table in ('价格主表', DASHBOARD_PRICE_TABLE):
                    if table == '价格主表':
                        if self._explicit_dash_source == 'direct-maintained':
                            link_src = list(plan['rows']) + list(self.tables.get(DASHBOARD_PRICE_TABLE) or [])
                        else:
                            link_src = plan['rows']
                    else:
                        link_src = list(self.tables.get('价格主表') or []) + list(plan['rows'])
                    link_rows, link_stats = sync_links_from_prices(
                        link_src, self.tables.get('链接运营表') or [], force_reset_manual=False,
                    )
                    if link_stats.get('changed'):
                        link_sync = (link_rows, link_stats)
                touched = [table]
                for name, flag in (('产品树', 'newModels'), ('国家默认平台', 'newCountries'), ('时间匹配', 'newWeeks'),
                                   ('补采任务', 'recrawlTouch')):
                    if plan[flag]:
                        touched.append(name)
                if link_sync is not None:
                    touched.append('链接运营表')
                row_counts = {t: len(self.tables.get(t, [])) for t in touched}
                old_disp_by_id = (
                    {(r.get('行ID') or '').strip(): r for r in (self.tables.get(DASHBOARD_PRICE_TABLE) or ()) if (r.get('行ID') or '').strip()}
                    if table == DASHBOARD_PRICE_TABLE else None
                )
                backup_id = self._create_backup_with_gov_locked(touched, reason, operator, row_counts=row_counts)
                # 各表的新内容先全部落盘成功，才换内存引用、再重打包：中途任何一步失败都不会留下
                # 「内存是新数据、磁盘还是旧数据」的半状态（2026-12-04 审计 F-06）
                staged = {table: (self.columns[table], plan['rows'])}
                if plan['recrawlTouch']:
                    staged['补采任务'] = (self.columns['补采任务'], plan['recrawlRows'])
                if plan['newModels']:
                    tree_cols = list(TABLES['产品树']['columns'])
                    self.columns['产品树'] = tree_cols
                    staged['产品树'] = (tree_cols, self._add_tree_rows(plan['newModels']))
                if plan['newCountries']:
                    country_cols = list(TABLES['国家默认平台']['columns'])
                    self.columns['国家默认平台'] = country_cols
                    staged['国家默认平台'] = (country_cols, self._add_country_rows(plan['newCountries']))
                if plan['newWeeks']:
                    staged['时间匹配'] = (self.columns['时间匹配'], self._add_time_rows(plan['newWeeks']))
                if link_sync is not None:
                    link_cols = list(TABLES['链接运营表']['columns'])
                    self.columns['链接运营表'] = link_cols
                    staged['链接运营表'] = (link_cols, link_sync[0])
                self._commit(staged)
                for name, payload in staged.items():
                    self.tables[name] = payload[1]
                if DASHBOARD_PRICE_TABLE in staged:
                    self._explicit_dash_source = 'direct-maintained'
                    surviving_uks = {
                        _manual_unit_key_str(r)
                        for r in (plan.get('rows') or ())
                        if any(dashboard_unit_key_of(r))
                    }
                    if lock_manual_edits:
                        next_locks = set(self._get_manual_display_locks_locked())
                        if old_disp_by_id:
                            for rid_del in delete_ids:
                                old_r = old_disp_by_id.get(rid_del)
                                if old_r is not None:
                                    next_locks.discard(_manual_unit_key_str(old_r))
                            for r_upd in (plan.get('updatedRows') or ()):
                                old_r = old_disp_by_id.get((r_upd.get('行ID') or '').strip())
                                if old_r is not None:
                                    next_locks.discard(_manual_unit_key_str(old_r))
                                if any(dashboard_unit_key_of(r_upd)):
                                    next_locks.add(_manual_unit_key_str(r_upd))
                        else:
                            for r_upd in (plan.get('updatedRows') or ()):
                                if any(dashboard_unit_key_of(r_upd)):
                                    next_locks.add(_manual_unit_key_str(r_upd))
                        for r_new in (plan.get('newRows') or ()):
                            if any(dashboard_unit_key_of(r_new)):
                                next_locks.add(_manual_unit_key_str(r_new))
                        next_locks &= surviving_uks
                    elif replace:
                        next_locks = set()
                    elif replace_scope:
                        cc_col_s, ind_col_s = self._scope_cols_of(DASHBOARD_PRICE_TABLE)
                        valid_lines = {r['line'] for r in results if r.get('status') != 'error' and r.get('line') is not None}
                        scope_src = [(l, r) for l, r in val_rows if l in valid_lines] if partial else val_rows
                        replaced_scopes = {
                            sk for _, r in (scope_src or ())
                            if isinstance(r, dict) and (sk := self._row_scope_key(DASHBOARD_PRICE_TABLE, r, cc_col_s, ind_col_s)) is not None
                        }
                        cur_locks = set(self._get_manual_display_locks_locked())
                        if old_disp_by_id:
                            for rid_del in delete_ids:
                                old_r = old_disp_by_id.get(rid_del)
                                if old_r is not None:
                                    cur_locks.discard(_manual_unit_key_str(old_r))
                        next_locks = set()
                        for uk_s in cur_locks:
                            if uk_s not in surviving_uks:
                                continue
                            parts = uk_s.split('\x1f')
                            uk_scope = (parts[1].strip().upper(), parts[2].strip()) if len(parts) >= 3 else None
                            if uk_scope in replaced_scopes:
                                continue
                            next_locks.add(uk_s)
                    else:
                        next_locks = set(self._get_manual_display_locks_locked())
                        if old_disp_by_id:
                            for rid_del in delete_ids:
                                old_r = old_disp_by_id.get(rid_del)
                                if old_r is not None:
                                    next_locks.discard(_manual_unit_key_str(old_r))
                            for r_upd in (plan.get('updatedRows') or ()):
                                old_r = old_disp_by_id.get((r_upd.get('行ID') or '').strip())
                                if old_r is not None:
                                    old_uk = _manual_unit_key_str(old_r)
                                    if old_uk != _manual_unit_key_str(r_upd):
                                        next_locks.discard(old_uk)
                        next_locks &= surviving_uks
                    self._save_manual_display_locks_locked(
                        next_locks,
                        raw_dirty=(False if replace else None),
                    )
                elif '价格主表' in staged:
                    self._save_manual_display_locks_locked(raw_dirty=True)
                self._prune_load_state_locked(staged.keys())
                self._refresh_versions_locked()
                need_repack = bool(
                    self.app_mode == 'dashboard'
                    or not self.tables.get('价格主表')
                    or any(t in pack_builder.PACK_TABLES for t in staged)
                )
                if need_repack:
                    self._repack()
                else:
                    self._refresh_read_snapshots_locked()
                # 方案 I：仅直接写入 30 列展示明细或直接修改 9 张共享维表时同步刷新正式看板；
                # 导入/编辑 价格主表（含连带补充 产品树/国家默认平台/时间匹配）绝不提前自动发布未清洗 Raw 价格
                auto_synced = False
                if table == DASHBOARD_PRICE_TABLE or table in DASHBOARD_SHARED_TABLES:
                    auto_synced = self._sync_live_dashboard_locked(
                        operator=operator, allow_empty=True, touched_tables=set(staged.keys()),
                    ) is not None
                alloc_ids = plan.get('allocatedIds') or {}
                for r in results:
                    if r.get('status') == 'new' and not r.get('rowId') and r.get('line') in alloc_ids:
                        r['rowId'] = alloc_ids[r['line']]
                side_effects = {
                    'addedTreeRows': len(plan['newModels']),
                    'addedModels': sorted({
                        f"{(m.get('品牌') or '').strip()} {(m.get('型号') or '').strip()}".strip()
                        for m in plan['newModels']
                        if (m.get('型号') or '').strip()
                    }),
                    'addedCountries': [((c.get('国家编码') or '').strip()) for c in plan['newCountries'] if (c.get('国家编码') or '').strip()],
                    'addedWeeks': list(plan['newWeeks']),
                }
                return {'results': results, 'summary': V.summarize(results), 'backupId': backup_id,
                        'tablesVersion': self.tables_version(),
                        'packVersion': self.pack and self.pack['tablesVersion'], 'deleted': len(delete_ids),
                        'autoPublished': auto_synced,
                        'sideEffects': side_effects,
                        'packError': self._pack_error('数据已写入，但数据包生成失败（图表可能不是最新，请查看服务器日志）')}

    def clear_table(self, table, reason='清空全表', operator='system', expected_version=None):
        """清空整张表数据（保留表头），清空前自动留存备份并原子落盘，支持在「备份恢复」一键还原。"""
        with self._publish_lock:
            with self.lock:
                self._check_expected_version_locked(expected_version)
                existing = list(self.tables.get(table) or ())
                if not existing:
                    return {
                        'cleared': 0,
                        'backupId': None,
                        'tablesVersion': self.tables_version(),
                        'packVersion': self.pack and self.pack['tablesVersion'],
                        'autoPublished': False,
                        'packError': None,
                    }
                if table in ('国家默认平台', '产品树'):
                    self._check_referential_integrity_locked(table, [], [])
                backup_id = self._create_backup_with_gov_locked([table], reason, operator, row_counts={table: len(existing)})
                cols = list(self.columns.get(table) or ALL_STORE_TABLES[table]['columns'])
                self.columns[table] = cols
                staged = {table: (cols, [])}
                self._commit(staged)
                self.tables[table] = []
                if table == DASHBOARD_PRICE_TABLE:
                    self._explicit_dash_source = 'direct-maintained'
                    self._save_manual_display_locks_locked(set(), raw_dirty=bool(self.tables.get('价格主表')))
                elif table == '价格主表':
                    self._save_manual_display_locks_locked(raw_dirty=False)
                cleared_from_raw_dash = bool(table == '价格主表' and self._explicit_dash_source == 'from-raw')
                pruned_tables = {table}
                if cleared_from_raw_dash:
                    # from-raw 模式下内存中的 看板价格表 只是 价格主表 的派生视图，清空价格主表必须同步清零防幽灵行残留
                    self.tables[DASHBOARD_PRICE_TABLE] = []
                    pruned_tables.add(DASHBOARD_PRICE_TABLE)
                self._prune_load_state_locked(pruned_tables)
                self._refresh_versions_locked()
                need_repack = bool(
                    self.app_mode == 'dashboard'
                    or not self.tables.get('价格主表')
                    or table in pack_builder.PACK_TABLES
                )
                if need_repack:
                    self._repack()
                else:
                    self._refresh_read_snapshots_locked()
                auto_synced = False
                if table == DASHBOARD_PRICE_TABLE or table in DASHBOARD_SHARED_TABLES or cleared_from_raw_dash:
                    sync_touched = {DASHBOARD_PRICE_TABLE} if cleared_from_raw_dash else {table}
                    auto_synced = self._sync_live_dashboard_locked(
                        operator=operator, allow_empty=True, touched_tables=sync_touched,
                    ) is not None
                return {
                    'cleared': len(existing),
                    'backupId': backup_id,
                    'tablesVersion': self.tables_version(),
                    'packVersion': self.pack and self.pack['tablesVersion'],
                    'autoPublished': auto_synced,
                    'packError': self._pack_error('全表已清空，但数据包生成失败（请查看服务器日志）'),
                }

    def _check_referential_integrity_locked(self, table, next_rows, results, raise_error=True):
        """拒绝删除或改名仍被价格主表或展示明细表引用的国家编码（国家默认平台）或 (品牌, 型号)（产品树）（含整表替换与按范围替换）。"""
        raw_price_rows = list(self.tables.get('价格主表') or ())
        disp_price_rows = (
            list(self.tables.get(DASHBOARD_PRICE_TABLE) or ())
            if (self._explicit_dash_source == 'direct-maintained' or not raw_price_rows)
            else []
        )
        if not raw_price_rows and not disp_price_rows:
            return
        if table == '国家默认平台':
            old_by_cc = defaultdict(list)
            for r in (self.tables.get('国家默认平台') or ()):
                cc_v = (r.get('国家编码') or '').strip()
                if cc_v:
                    old_by_cc[cc_v].append((r.get('行ID') or '').strip())
            new_ccs = {(r.get('国家编码') or '').strip() for r in next_rows if (r.get('国家编码') or '').strip()}
            removed_ccs = sorted(set(old_by_cc) - new_ccs)
            if not removed_ccs:
                return
            raw_counts = Counter((r.get('国家编码') or '').strip() for r in raw_price_rows)
            disp_counts = Counter((r.get('国家编码') or '').strip() for r in disp_price_rows)
            blocked_msgs = []
            for cc_v in removed_ccs:
                rc, dc = raw_counts.get(cc_v, 0), disp_counts.get(cc_v, 0)
                if rc <= 0 and dc <= 0:
                    continue
                if rc > 0:
                    msg = f'国家编码「{cc_v}」仍被价格主表中的 {rc} 条记录引用，无法删除或改码；请先迁移或删除对应的价格主表记录'
                else:
                    msg = f'国家编码「{cc_v}」仍被展示明细中的 {dc} 条记录引用，无法删除或改码；请先迁移或删除对应的展示明细记录'
                blocked_msgs.append(msg)
                marked = False
                for res_r in results:
                    if res_r.get('rowId') in old_by_cc[cc_v]:
                        res_r['status'] = 'error'
                        res_r['reasons'].append(msg)
                        marked = True
                if not marked:
                    for rid_ref in old_by_cc[cc_v]:
                        results.append({'line': None, 'rowId': rid_ref, 'status': 'error', 'reasons': [msg], 'suggestions': []})
            if blocked_msgs and raise_error:
                raise WriteRejected(results, '；'.join(blocked_msgs))
            return

        if table == '产品树':
            old_by_ibm = defaultdict(list)
            old_by_bm = defaultdict(list)
            for r in (self.tables.get('产品树') or ()):
                ind_v = (r.get('产业') or '').strip()
                br_v = (r.get('品牌') or '').strip()
                mo_v = (r.get('型号') or '').strip()
                rid_v = (r.get('行ID') or '').strip()
                if br_v and mo_v:
                    old_by_bm[(br_v, mo_v)].append(rid_v)
                    if ind_v:
                        old_by_ibm[(ind_v, br_v, mo_v)].append(rid_v)
            new_bms = {
                ((r.get('品牌') or '').strip(), (r.get('型号') or '').strip())
                for r in next_rows
                if (r.get('品牌') or '').strip() and (r.get('型号') or '').strip()
            }
            new_ibms = {
                ((r.get('产业') or '').strip(), (r.get('品牌') or '').strip(), (r.get('型号') or '').strip())
                for r in next_rows
                if (r.get('产业') or '').strip() and (r.get('品牌') or '').strip() and (r.get('型号') or '').strip()
            }
            removed_ibms = sorted(set(old_by_ibm) - new_ibms)
            removed_bms = sorted(set(old_by_bm) - new_bms)
            if not removed_ibms and not removed_bms:
                return
            raw_ibm = Counter(
                ((r.get('产业') or '').strip(), (r.get('品牌') or '').strip(), (r.get('型号') or '').strip())
                for r in raw_price_rows
            )
            disp_ibm = Counter(
                ((r.get('产业') or '').strip(), (r.get('品牌') or '').strip(), (r.get('型号') or '').strip())
                for r in disp_price_rows
            )
            raw_bm = Counter(((r.get('品牌') or '').strip(), (r.get('型号') or '').strip()) for r in raw_price_rows)
            disp_bm = Counter(((r.get('品牌') or '').strip(), (r.get('型号') or '').strip()) for r in disp_price_rows)
            blocked_msgs = []
            reported_bms = set()
            for ind_v, br_v, mo_v in removed_ibms:
                rc, dc = raw_ibm.get((ind_v, br_v, mo_v), 0), disp_ibm.get((ind_v, br_v, mo_v), 0)
                if rc <= 0 and dc <= 0:
                    continue
                reported_bms.add((br_v, mo_v))
                if rc > 0:
                    msg = f'产品树型号「{br_v} {mo_v}」（{ind_v}）仍被价格主表中的 {rc} 条记录引用，无法删除或改名；请先迁移或删除对应的价格主表记录'
                else:
                    msg = f'产品树型号「{br_v} {mo_v}」（{ind_v}）仍被展示明细中的 {dc} 条记录引用，无法删除或改名；请先迁移或删除对应的展示明细记录'
                blocked_msgs.append(msg)
                marked = False
                for res_r in results:
                    if res_r.get('rowId') in old_by_ibm[(ind_v, br_v, mo_v)]:
                        res_r['status'] = 'error'
                        res_r['reasons'].append(msg)
                        marked = True
                if not marked:
                    for rid_ref in old_by_ibm[(ind_v, br_v, mo_v)]:
                        results.append({'line': None, 'rowId': rid_ref, 'status': 'error', 'reasons': [msg], 'suggestions': []})
            for br_v, mo_v in removed_bms:
                if (br_v, mo_v) in reported_bms:
                    continue
                rc, dc = raw_bm.get((br_v, mo_v), 0), disp_bm.get((br_v, mo_v), 0)
                if rc <= 0 and dc <= 0:
                    continue
                if rc > 0:
                    msg = f'产品树型号「{br_v} {mo_v}」仍被价格主表中的 {rc} 条记录引用，无法删除或改名；请先迁移或删除对应的价格主表记录'
                else:
                    msg = f'产品树型号「{br_v} {mo_v}」仍被展示明细中的 {dc} 条记录引用，无法删除或改名；请先迁移或删除对应的展示明细记录'
                blocked_msgs.append(msg)
                marked = False
                for res_r in results:
                    if res_r.get('rowId') in old_by_bm[(br_v, mo_v)]:
                        res_r['status'] = 'error'
                        res_r['reasons'].append(msg)
                        marked = True
                if not marked:
                    for rid_ref in old_by_bm[(br_v, mo_v)]:
                        results.append({'line': None, 'rowId': rid_ref, 'status': 'error', 'reasons': [msg], 'suggestions': []})
            if blocked_msgs and raise_error:
                raise WriteRejected(results, '；'.join(blocked_msgs))

    @staticmethod
    def _ok_rows(upserts, results):
        ok_lines = {r['line'] for r in results if r['status'] in ('update', 'new') and r['line'] is not None}
        return [(line, row) for line, row in upserts if line in ok_lines]

    def _plan_write(self, table, ok_rows, delete_ids, replace, register_new_configs=False, catalogs=None, trust_only=False):
        """按通过校验的行算出主表的新内容，以及价格主表写入时各联动表要补什么。
        只读现有内存状态、不改任何东西。返回 {rows, newRows, conflicts, newModels, newCountries, newWeeks, recrawlTouch}。"""
        new_models = []
        new_countries = []
        new_weeks = []
        recrawl_rows = None
        if not trust_only and table in ('价格主表', DASHBOARD_PRICE_TABLE):
            existing_ccs = {(r.get('国家编码') or '').strip() for r in (self.tables.get('国家默认平台') or [])} - {''}
            seen_new_ccs = set()
            existing_weeks = {(r.get('周') or '').strip() for r in (self.tables.get('时间匹配') or [])} - {''}
            seen_new_weeks = set()
            existing_tree_keys = {row_key_of('产品树', r) for r in (self.tables.get('产品树') or [])}
            tree_meta_by_model = {}
            for tr in (self.tables.get('产品树') or []):
                km = ((tr.get('产业') or '').strip(), (tr.get('品牌') or '').strip(), (tr.get('型号') or '').strip())
                if not km[2]:
                    continue
                t_ser = (tr.get('系列') or '').strip()
                t_mkt = (tr.get('传播名') or '').strip()
                prev_m = tree_meta_by_model.get(km)
                if prev_m is None:
                    tree_meta_by_model[km] = [t_ser, t_mkt]
                else:
                    if not prev_m[0] and t_ser:
                        prev_m[0] = t_ser
                    if not prev_m[1] and t_mkt:
                        prev_m[1] = t_mkt
            batch_series_by_model = {}
            for _, row in ok_rows:
                key_m = ((row.get('产业') or '').strip(), (row.get('品牌') or '').strip(), (row.get('型号') or '').strip())
                ser = (row.get('系列') or '').strip()
                if (row.get('新增型号') or '').strip() == '是' and key_m not in batch_series_by_model:
                    batch_series_by_model[key_m] = ser
                elif ser and key_m not in batch_series_by_model:
                    batch_series_by_model[key_m] = ser
                probe = {'产业': key_m[0], '品牌': key_m[1], '型号': key_m[2],
                         **{c: (row.get(c) or '').strip() for c in CONFIG_COLS}}
                tree_k = row_key_of('产品树', probe)
                want_new_cfg = (row.get('新增配置') or '').strip() == '是'
                if (row.get('新增型号') or '').strip() == '是':
                    if tree_k not in existing_tree_keys:
                        new_models.append(row)
                        existing_tree_keys.add(tree_k)
                elif key_m in batch_series_by_model:
                    # 同批前面行已声明新增该型号，后续行若带了不同配置也一并补进产品树
                    if tree_k not in existing_tree_keys:
                        existing_tree_keys.add(tree_k)
                        new_models.append({**row, '系列': ser or batch_series_by_model[key_m]})
                elif (register_new_configs or want_new_cfg) and key_m in tree_meta_by_model and tree_k not in existing_tree_keys:
                    # 已有型号本周出现新配置（如新增 16+1TB / 柔光屏），确认后自动登记到产品树并继承既有系列与传播名
                    existing_tree_keys.add(tree_k)
                    t_ser, t_mkt = tree_meta_by_model[key_m]
                    new_models.append({**row, '系列': ser or t_ser, '传播名': t_mkt})
                cc = (row.get('国家编码') or '').strip()
                if cc and cc not in existing_ccs and cc not in seen_new_ccs:
                    seen_new_ccs.add(cc)
                    new_countries.append(row)
                wk = (row.get('周') or '').strip()
                if wk and wk not in existing_weeks and wk not in seen_new_weeks and pack_builder.iso_week_info(wk):
                    seen_new_weeks.add(wk)
                    new_weeks.append(wk)
        rows, new_rows, updated_rows, conflicts, trust_conflicts, rank_conflicts, alloc_by_line = self._merge_rows(
            table, ok_rows, delete_ids, replace, new_countries, catalogs=catalogs, trust_only=trust_only,
        )
        if not trust_only and table in ('价格主表', DASHBOARD_PRICE_TABLE):
            recrawl_rows = self._resolve_recrawl_tasks(new_rows + updated_rows, self.tables.get(table) or ())
        return {'rows': rows, 'newRows': new_rows, 'updatedRows': updated_rows,
                'conflicts': conflicts, 'trustConflicts': trust_conflicts,
                'rankConflicts': rank_conflicts, 'allocatedIds': alloc_by_line,
                'newModels': new_models, 'newCountries': new_countries, 'newWeeks': new_weeks,
                'recrawlTouch': recrawl_rows is not None, 'recrawlRows': recrawl_rows}

    def _merge_rows(self, table, ok_rows, delete_ids, replace, new_countries, catalogs=None, trust_only=False):
        """主表的新内容 = 去掉要删的行，再合入通过校验的行。返回 (rows, newRows, conflicts)，不改现有内存状态。
        - 增量（upsert）模式：行ID 已在表内的行只覆盖输入里出现的列，缺失列保留原值（2026-12-04 审计 F-12）；
        - 整表替换（replace）模式：文件即全表，没出现的列就是空；
        - 新行一律按整行（缺的列 = 空）。
        日期列统一规范化成 YYYY-MM-DD（文件导入与行内编辑同一条路，审计 F-29）。
        conflicts = {line: 表内另一行的行ID}：合并出来的行键撞上了别的行（见 apply）。"""
        cols = self.columns[table]
        rows = [dict(r) for r in self.tables[table] if (r.get('行ID') or '').strip() not in delete_ids]
        pos = {(r.get('行ID') or '').strip(): i for i, r in enumerate(rows)}
        gov = None
        if not trust_only and table in ('价格主表', DASHBOARD_PRICE_TABLE):
            cand_gov = self._get_spec_governance_locked()
            if cand_gov.get('ignoredDims') or cand_gov.get('mergeRules'):
                gov = cand_gov
            if catalogs is None:
                catalogs = self._catalogs(need_price_index=False)
            # 把本批新登记的国家元数据并入 catalogs，供同批后续行 autofill 国家名/区域/币种
            if new_countries:
                cinfo = dict(catalogs['country_info'])
                for r in new_countries:
                    cc = (r.get('国家编码') or '').strip()
                    if cc and cc not in cinfo:
                        cinfo[cc] = {
                            '国家名': (r.get('国家名') or '').strip(),
                            '区域': (r.get('区域') or '').strip(),
                            '币种': (r.get('币种') or '').strip(),
                        }
                catalogs = {**catalogs, 'country_info': cinfo}
        new_rows = []
        updated_rows = []
        new_lines = []
        entries = []  # (line, 合并后的行)：行ID 分配完后用来把撞键的原因写回对应行
        for line, row in ok_rows:
            rid = (row.get('行ID') or '').strip()
            old = rows[pos[rid]] if rid in pos else None
            if trust_only and old is not None:
                clean = dict(old)
                clean['采信'] = (row.get('采信') or '').strip()
                rows[pos[rid]] = clean
                entries.append((line, clean))
                continue
            if old is not None and not replace:
                clean = dict(old)
                for c in cols:
                    if c in row:
                        clean[c] = (row.get(c) or '').strip()
            else:
                clean = {c: (row.get(c) or '').strip() for c in cols}
            for dcol in DATE_COLUMNS:
                if dcol in cols and clean[dcol]:
                    nd = V.normalize_date(clean[dcol])
                    if nd:
                        clean[dcol] = nd
            if table == '大促表':
                clean['关联平台'] = normalize_promo_platforms(clean.get('关联平台'))
            if table in ('价格主表', DASHBOARD_PRICE_TABLE):
                if gov is not None:
                    clean = spec_governance.normalize_row_by_governance(clean, gov)
                if table == '价格主表':
                    clean['版本'] = clean['版本'] or '1'
                clean = V.autofill_price_row(clean, catalogs)
                if old is not None:
                    # 本币价或汇率改了、美元价没跟着改：美元价按 价格 ÷ 汇率 重算
                    cleared_usd = False
                    for usd_col, local_col in (('平台成交价(美元)', '平台成交价'), ('平台划线价(美元)', '平台划线价')):
                        moved = clean[local_col] != old.get(local_col, '') or clean['汇率(本币/美元)'] != old.get('汇率(本币/美元)', '')
                        if moved and clean[usd_col] == (old.get(usd_col) or '').strip():
                            clean[usd_col] = ''
                            cleared_usd = True
                    if cleared_usd:
                        clean = V.autofill_price_row(clean, catalogs)
            if old is not None:
                rows[pos[rid]] = clean
                updated_rows.append(clean)
            else:
                new_rows.append(clean)
                new_lines.append((line, clean))
            entries.append((line, clean))
        need_pairs = [(line, r) for line, r in new_lines if not r.get('行ID')]
        alloc_by_line = {}
        for (line, r), rid in zip(need_pairs, alloc_row_ids(table, list(self.tables[table]) + new_rows, len(need_pairs))):
            r['行ID'] = rid
            if line is not None:
                alloc_by_line[line] = rid
        rows.extend(new_rows)
        # 合并出来的行与校验时看到的输入行不是同一份内容：行键可能撞上表里另一行，这里兜住
        line_of = {(c.get('行ID') or '').strip(): line for line, c in entries}
        dup_before = self._dup_keys(table, self.tables[table])
        owner = {}
        conflicts = {}
        for r in rows:
            rid = (r.get('行ID') or '').strip()
            if not rid:
                continue
            k = row_key_of(table, r)
            hit = owner.get(k)
            if hit is not None and hit != rid and k not in dup_before:
                if rid in line_of:
                    conflicts[line_of[rid]] = hit
                if hit in line_of:
                    conflicts.setdefault(line_of[hit], rid)
            owner.setdefault(k, rid)
        # 服务端强约束（REQ-08）：同一候选组（周×国家×平台×型号×配置×网络制式×材质）在落盘后
        # 只能有 ≤ 1 行「采信 = 是」；同一批内原子切换（原采信行置空 + 新行置「是」）正常通过。
        trust_conflicts = {}
        if table == '价格主表':
            by_group = defaultdict(list)
            for r in rows:
                if (r.get('采信') or '').strip() == '是':
                    by_group[candidate_group_key_of(r)].append(r)
            for gk, trs in by_group.items():
                if len(trs) < 2:
                    continue
                touched_trs = [r for r in trs if (r.get('行ID') or '').strip() in line_of]
                if not touched_trs:
                    continue
                group_label = ' / '.join(x for x in (gk[0], gk[1], gk[2], gk[3], gk[4], gk[5]) if x)
                for r in touched_trs:
                    rid = (r.get('行ID') or '').strip()
                    others = [((x.get('行ID') or '').strip() or '新行') for x in trs if x is not r]
                    trust_conflicts[line_of[rid]] = (
                        f'同一候选组（{group_label}）只能采信 1 条候选，与 {"、".join(others)} 冲突；'
                        f'如需切换采信，请同时取消原采信行'
                    )
        rank_conflicts = {}
        if table == '对比品牌配置':
            rank_owner = {}
            for r in rows:
                rid = (r.get('行ID') or '').strip()
                if not rid or not (r.get('产业') or '').strip() or not V.POS_INT_RE.fullmatch((r.get('排序') or '').strip()):
                    continue
                rk = V.rank_key_of(r)
                hit = rank_owner.get(rk)
                if hit is not None and hit != rid:
                    if rid in line_of:
                        rank_conflicts[line_of[rid]] = f'同一国家、产业的排序「{rk[2]}」与表内 {hit} 重复'
                    if hit in line_of:
                        rank_conflicts.setdefault(line_of[hit], f'同一国家、产业的排序「{rk[2]}」与表内 {rid} 重复')
                rank_owner.setdefault(rk, rid)
        return rows, new_rows, updated_rows, conflicts, trust_conflicts, rank_conflicts, alloc_by_line

    @staticmethod
    def _dup_keys(table, rows):
        """表里原本就被 ≥ 2 个不同行ID 占用的行键（存量问题，不算到本次写入头上）。"""
        owners = defaultdict(set)
        for r in rows:
            rid = (r.get('行ID') or '').strip()
            if rid:
                owners[row_key_of(table, r)].add(rid)
        return {k for k, ids in owners.items() if len(ids) > 1}


    def _add_tree_rows(self, price_rows):
        """按价格行补产品树行（行键 = 去空白后的 产业 × 品牌 × 型号 × 配置）。返回产品树的新内容
        （没有新增 = 原列表）；落盘由 _commit 统一做。"""
        tree = self.tables['产品树']
        keys = {row_key_of('产品树', r) for r in tree}
        tree_cols = list(TABLES['产品树']['columns'])
        mkt_of_model = {}
        series_of_model = {}
        for r in tree:
            br = (r.get('品牌') or '').strip()
            ind = (r.get('产业') or '').strip()
            mod = (r.get('型号') or '').strip()
            if (r.get('传播名') or '').strip():
                mkt_of_model.setdefault((ind, br, mod), (r.get('传播名') or '').strip())
            if (r.get('系列') or '').strip():
                series_of_model.setdefault((ind, br, mod), (r.get('系列') or '').strip())
        add = []
        for p in price_rows:
            ind = (p.get('产业') or '').strip()
            br = (p.get('品牌') or '').strip()
            mod = (p.get('型号') or '').strip()
            row = {c: '' for c in tree_cols}
            row.update({
                '产业': ind,
                '品牌': br,
                '型号': mod,
                '系列': (p.get('系列') or '').strip() or series_of_model.get((ind, br, mod), ''),
                '传播名': (p.get('传播名') or '').strip() or mkt_of_model.get((ind, br, mod), ''),
            })
            for c in CONFIG_COLS:
                row[c] = (p.get(c) or '').strip()
            k = row_key_of('产品树', row)
            if k in keys:
                continue
            keys.add(k)
            add.append(row)
        if not add:
            return tree
        for r, rid in zip(add, alloc_row_ids('产品树', tree, len(add))):
            r['行ID'] = rid
        return [{c: r.get(c, '') for c in tree_cols} for r in (tree + add)]

    def _add_country_rows(self, price_rows):
        """价格行里出现没登记过的国家编码时自动登记。返回国家默认平台的新内容（没有新增 = 原列表）；
        落盘由 _commit 统一做。「默认平台」取本批该国家出现频次最高的平台（并列按首次出现序，确定性不受单条杂项干扰）。"""
        countries = self.tables['国家默认平台']
        existing = {(r.get('国家编码') or '').strip() for r in countries} - {''}
        cols = list(TABLES['国家默认平台']['columns'])
        plat_counts = defaultdict(Counter)
        first_seen = {}
        for p in price_rows:
            cc = (p.get('国家编码') or '').strip()
            if not cc or cc in existing:
                continue
            pf = (p.get('平台') or '').strip()
            if pf:
                plat_counts[cc][pf] += 1
            if cc not in first_seen:
                first_seen[cc] = p
        add = []
        for cc, p in first_seen.items():
            best_pf = ''
            if plat_counts.get(cc):
                best_pf = sorted(plat_counts[cc].items(), key=lambda kv: (-kv[1], kv[0]))[0][0]
            vals = {
                '国家编码': cc,
                '国家名': (p.get('国家名') or '').strip(),
                '区域': (p.get('区域') or '').strip(),
                '币种': (p.get('币种') or '').strip(),
                '默认平台': best_pf or (p.get('平台') or '').strip(),
            }
            row = {c: vals.get(c, '') for c in cols}
            add.append(row)
        if not add:
            return countries
        for r, rid in zip(add, alloc_row_ids('国家默认平台', countries, len(add))):
            if '行ID' in r:
                r['行ID'] = rid
        return [{c: r.get(c, '') for c in cols} for r in (countries + add)]

    def _add_time_rows(self, weeks):
        """价格行里出现没登记过的 ISO 周时自动登记（月 / 季 = 该周周三所在的自然月 / 自然季度）。
        返回时间匹配的新内容（没有新增 = 原列表）；落盘由 _commit 统一做。"""
        time_rows = self.tables['时间匹配']
        existing = {(r.get('周') or '').strip() for r in time_rows} - {''}
        cols = self.columns.get('时间匹配') or list(TABLES['时间匹配']['columns'])
        add = []
        for wk in sorted(weeks):
            if wk in existing:
                continue
            info = pack_builder.iso_week_info(wk)
            if not info:
                continue
            existing.add(wk)
            row = {c: '' for c in cols}
            row.update({
                '周': wk,
                '起始日(周一)': info['start'],
                '结束日(周日)': info['end'],
                '月': info['month'],
                '季': info['quarter'],
            })
            add.append(row)
        if not add:
            return time_rows
        for r, rid in zip(add, alloc_row_ids('时间匹配', time_rows, len(add))):
            r['行ID'] = rid
        return sorted(time_rows + add, key=lambda r: (r.get('周') or '').strip())

    def _resolve_recrawl_tasks(self, new_price_rows, previous_prices=()):
        """只用本次新增或有新价格证据的行结案。没有任务变动时不写表、不产生关联备份。"""
        import xlsx_io
        tasks = self.tables.get('补采任务') or ()
        pending = {recrawl_key_of(t): i for i, t in enumerate(tasks) if t.get('状态') == RECRAWL_OPEN}
        if not pending or not new_price_rows:
            return None
        # 价格表不存选款和链接序号。遇到同规格多网址，用现行清单的唯一地址反查，不能默认首条。
        length = len(RECRAWL_LOCATE_COLS)
        scopes = {k[:length] for k in pending}
        detailed = {_link_unit_key(tasks[i]) for k, i in pending.items() if len(k) > length}
        links = defaultdict(list)
        for link in self.tables.get('链接运营表') or ():
            unit = _link_unit_key(link)
            links[unit].append(link)
            if link_detail_key(link):
                detailed.add(unit)
        old = {r.get('行ID'): r for r in previous_prices}
        out = None
        for r in new_price_rows:
            rid = (r.get('行ID') or '').strip()
            k = recrawl_key_of(r)
            if not rid or k[:length] not in scopes or not self._local_price(r):
                continue
            before = old.get(rid)
            if (before and recrawl_key_of(before) == k and self._local_price(before) == self._local_price(r)
                    and all((before.get(c) or '') == (r.get(c) or '') for c in ('采集日期', '链接', '截图'))):
                continue
            unit = _link_unit_key(r)
            if unit in detailed:
                address = product_http_url(r.get('链接'))
                hits = [link for link in links.get(unit, ()) if address and
                        xlsx_io.same_excel_url(address, product_http_url(link.get('链接')))]
                if len(hits) != 1:
                    continue
                k = k[:length] + link_detail_key(hits[0])
            i = pending.pop(k, None)
            if i is not None:
                if out is None:
                    out = list(tasks)
                out[i] = {**tasks[i], '状态': RECRAWL_DONE, '关联行ID': rid}
                if not pending:
                    break
        return out

    def _commit(self, staged, ops_target_identity=None):
        """把若干张表的新内容与可选运营身份持久化：CSV 失败尽量恢复旧文件；MySQL 在同一事务中原子提交。
        提交前统一规范化缺失/重复的 行ID，保证内存 Store.tables 与 CSV / MySQL 物理落盘完全同构。
        任何一步失败都会把内存拉回持久化状态，并抛 WriteFailed 说明哪些表已写入、哪些没有（2026-12-04 审计 F-06）。"""
        norm_staged = {}
        for name, payload in staged.items():
            if name in ('产品树', '链接运营表'):
                cols, rows = (_decode_csv_bytes_to_rows(name, payload) if isinstance(payload, bytes) else payload)
                if name == '产品树':
                    named = T.name_product_rows(rows)
                    if isinstance(rows, list):
                        rows[:] = named
                    else:
                        rows = named
                    cols = list(TABLES[name]['columns'])
                else:
                    T.require_single_links(rows)
                payload = cols, rows
            if isinstance(payload, bytes):
                cols_b, rows_b = _decode_csv_bytes_to_rows(name, payload)
                if _needs_row_id_normalization(rows_b):
                    norm_staged[name] = (cols_b, normalize_table_row_ids(name, rows_b))
                else:
                    norm_staged[name] = payload
            else:
                cols_p, rows_p = payload
                norm_rows = normalize_table_row_ids(name, rows_p)
                if isinstance(rows_p, list):
                    rows_p[:] = norm_rows
                norm_staged[name] = (cols_p, rows_p if isinstance(rows_p, list) else norm_rows)
        try:
            if ops_target_identity is None:
                self.storage.commit_tables(norm_staged, prev_tables=self.tables)
            else:
                self.storage.commit_tables(
                    norm_staged, prev_tables=self.tables, ops_target_identity=ops_target_identity,
                )
            if DASHBOARD_PRICE_TABLE in norm_staged:
                self._explicit_dash_source = 'direct-maintained'
        except TableCommitError as e:
            if e.reload_needed:
                try:
                    self.reload()
                except Exception:  # noqa: BLE001
                    traceback.print_exc()
            raise WriteFailed(e.written, e.not_written, e.cause) from e
        except BaseException:
            try:
                self.reload()
            except Exception:  # noqa: BLE001
                traceback.print_exc()
            raise

    # ---------------- 导入 / 导出 ----------------

    def template_columns(self, table):
        with self.lock:
            cols = list(self.columns[table])
            if table == '链接运营表':
                cols = [c for c in cols if c not in T.LINK_DETAIL_COLS]
        return cols + EXTRA_PRICE_COLS if table in ('价格主表', DASHBOARD_PRICE_TABLE) else cols

    def export_rows(self, table, rows=None):
        with self.lock:
            return self.template_columns(table), list(self.tables[table] if rows is None else rows)

    def parse_upload(self, table, data):
        """上传文件字节 → [(line, row)]。按魔数判断 xlsx / csv。缺必填列 → ValueError。
        line = 文件里的真实行号：csv 的空行、Excel 省掉的空行都占号（2026-12-04 审计 F-14）；
        坏 xlsx → xlsx_io.XlsxError（ValueError 的子类，接口层同样回 400）。"""
        import xlsx_io
        link_cols = LINK_COLUMNS.get(table, ())
        cols = []
        if xlsx_io.is_xlsx(data):
            cols, numbered, hrefs = xlsx_io.read_xlsx_rows(data)
            numbered = [(line, dict(r)) for line, r in numbered]
            if hrefs:
                # 超链接单元格取目标地址：显示文字是「打开链接」这类占位时，链接只存在于目标里（审计 F-31）。
                # 只对链接列替换，别的列（例如带超链接的促销名）保留显示文字
                for line, r in numbered:
                    for c, target in hrefs.get(line, {}).items():
                        if c in link_cols and c in cols:
                            if table == '链接运营表' and T.product_http_url(r.get(c)) and not xlsx_io.same_excel_url(r[c], target):
                                raise ValueError(f'第 {line} 行网址与实际跳转目标不同，未替换链接')
                            r[c] = target
        else:
            text = None
            encs = ('utf-16', 'utf-8-sig', 'gb18030') if data[:2] in (b'\xff\xfe', b'\xfe\xff') else ('utf-8-sig', 'gb18030')
            for enc in encs:
                try:
                    text = data.decode(enc)
                    break
                except UnicodeDecodeError:
                    continue
            if text is None:
                raise ValueError('文件既不是 xlsx，也不是 UTF-8 / UTF-16 / GBK 编码的 csv')
            # 流式逐条读（不先把整个文件读成一个列表）：空行跳过但占行号，报错行号 = 文件里的真实行号
            # （带换行的单元格占多行，csv.reader.line_num 给的是物理行号）；行数与 xlsx 同一个上限——
            # 64 MB 的空行文件能撑出三千万条记录（审计 F-30 / F-14）
            reader = csv.reader(io.StringIO(text))
            it = iter(reader)
            numbered = []
            last = 0  # 上一条记录结束的物理行号
            try:
                head = next(it, None)
                cols = [c.strip() for c in head] if head else []
                seen_cols = set()
                dup_cols = []
                for c in cols:
                    if c:
                        if c in seen_cols and c not in dup_cols:
                            dup_cols.append(c)
                        seen_cols.add(c)
                if dup_cols:
                    raise ValueError(f'存在重复列名：{"、".join(dup_cols[:10])}（请合并或删除重复列后再导入）')
                last = reader.line_num
                expected_cols = len(cols)
                bad_col_lines = []
                for line in it:
                    first = last + 1  # 这条记录的第一行在文件里的行号
                    last = reader.line_num
                    if first - 1 > xlsx_io.MAX_ROWS:
                        raise ValueError(xlsx_io.row_limit_message())
                    if not any(x.strip() for x in line):
                        continue
                    if len(line) != expected_cols:
                        bad_col_lines.append((first, len(line)))
                        if len(bad_col_lines) >= 5:
                            break
                        continue
                    row_obj = {c: line[i] for i, c in enumerate(cols) if c}
                    numbered.append((first, row_obj))
                if bad_col_lines:
                    locs = '、'.join(f'第 {ln} 行（{cnt} 列）' for ln, cnt in bad_col_lines[:5])
                    raise ValueError(
                        f'csv 字段数与表头（{expected_cols} 列）不一致，疑似存在未加引号的逗号或列错位：{locs}'
                    )
            except csv.Error as e:
                raise ValueError(f'csv 文件读不了（单元格超长或引号没有闭合）：{e}') from e
        rows = [r for _, r in numbered]
        # 兼容 V1 旧格式导入模板（含「网络制式」/「材质」或 PC 旧 配置1/2 槽位）：先无损归一化到 V2 5 槽位
        if table in ALL_STORE_TABLES:
            cols, migrated_rows = migrate_v1_columns_and_rows(
                table, cols, rows, line_numbers=[ln for ln, _ in numbered],
            )
            rows = migrated_rows
            numbered = [(ln, nr) for (ln, _), nr in zip(numbered, rows)]
        # 旧模板的列名别名 → 现名（价格主表「采集批次」→「版本」、链接运营表旧列名→新列名；旧模板照样能导；同时出现两列则拒绝防静默覆盖）
        if table in ('价格主表', DASHBOARD_PRICE_TABLE, '链接运营表', '补采任务'):
            rename = column_renames(table)
            col_set = set(cols)
            for old, new in rename.items():
                if old in col_set and new in col_set:
                    raise ValueError(f'表头不能同时包含「{new}」与旧列名「{old}」')
            cols = [rename.get(c, c) for c in cols]
            for r in rows:
                for k in [k for k in r if k in rename]:
                    r[rename[k]] = r.pop(k)
        # 兼容旧「对比品牌配置」含「品牌顺序」列的导入文件：自动展开成（国家编码, 产业, 排序, 品牌, 备注）
        if table == '对比品牌配置' and '品牌顺序' in cols and '品牌' not in cols:
            expanded_num = []
            for ln, r in numbered:
                ex = expand_legacy_brand_order_rows([{**r, '行ID': ''}])
                for item in ex:
                    item['行ID'] = ''
                    expanded_num.append((ln if len(ex) == 1 else len(expanded_num) + 1, item))
            numbered = expanded_num
            rows = [r for _, r in numbered]
            cols = list(TABLES['对比品牌配置']['columns'])
        # 兼容 Excel 常见斜杠/单数字日期（2026/9/1 → 2026-09-01），落盘统一 ISO 格式；
        # 同时对齐国家编码大小写，以及已知品牌大小写/中英文别名（如 Samsung → SAMSUNG、Honor → HONOR、华为 → HUAWEI），
        # 避免仅因品牌大小写不同导致整批误报「不在产品树 / 仅大小写不同」（2026-12-14）。
        with self.lock:
            known_tree_brands = {
                (tr.get('品牌') or '').strip()
                for tr in (self.tables.get('产品树') or ())
                if (tr.get('品牌') or '').strip()
            }
        brand_cols_present = [c for c in ('品牌', '主品牌', '竞品品牌') if c in cols]
        for idx_num, (ln, r) in enumerate(numbered):
            for dcol in DATE_COLUMNS:
                if dcol in r and r[dcol]:
                    nd = V.normalize_date(r[dcol])
                    if nd:
                        r[dcol] = nd
            norm_cc_r = V.normalize_country_code_in_row(table, r)
            if norm_cc_r is not r:
                r.update(norm_cc_r)
                numbered[idx_num] = (ln, r)
            if known_tree_brands and brand_cols_present:
                for bcol in brand_cols_present:
                    raw_b = (r.get(bcol) or '').strip()
                    if raw_b and raw_b not in known_tree_brands:
                        canon_b = entity_check.normalize_brand_alias(raw_b, known_tree_brands)
                        if canon_b in known_tree_brands:
                            r[bcol] = canon_b
            norm_mem_r = V.normalize_memstore_in_row(table, r)
            if norm_mem_r is not r:
                r.update(norm_mem_r)
                numbered[idx_num] = (ln, r)
        if table in ('价格主表', DASHBOARD_PRICE_TABLE):
            with self.lock:
                cand_gov = self._get_spec_governance_locked()
            if cand_gov.get('ignoredDims') or cand_gov.get('mergeRules'):
                numbered = spec_governance.normalize_batch_by_governance(
                    table, numbered, cand_gov, existing_rows=(), replace=False,
                )
                rows = [r for _, r in numbered]
        known = set(self.template_columns(table))
        if table == '链接运营表':
            # 兼容旧下载表的空列。含非空历史选款、第二地址的数据由行校验拒绝。
            known.update(T.LINK_DETAIL_COLS)
        missing = [c for c in schema_of(table)['required'] if c not in cols]
        unknown = [c for c in cols if c and c not in known]
        if (missing or unknown) and table in ('价格主表', DASHBOARD_PRICE_TABLE):
            is_raw, sheet, matched = entity_check.detect_raw_full_table(data)
            if is_raw:
                raise entity_check.RawFullTableDetected(sheet=sheet, matched_columns=matched)
        if missing:
            raise ValueError(f'缺少必填列：{"、".join(missing)}（模板列见导出文件）')
        if unknown:
            raise ValueError(f'有不认识的列：{"、".join(unknown[:10])}（请用导出的模板）')
        return numbered

    def import_bytes(self, table, data, mode='upsert', partial=False, dry_run=False, echo=False,
                     operator='system', expected_version=None):
        eff_mode = str(mode or 'upsert').strip().lower()
        if eff_mode not in ('upsert', 'replace', 'replace_scope'):
            raise ValueError('mode 只能是 upsert / replace / replace_scope')
        rows = self.parse_upload(table, data)
        scope_cov = self.scope_coverage(table, rows)
        if eff_mode == 'replace_scope' and not scope_cov['hasScopeCols']:
            raise ValueError(f'表「{table}」不含国家或产业列，不支持按范围替换（replace_scope）')
        if dry_run:
            results = self.validate(
                table,
                rows,
                replace=(eff_mode == 'replace'),
                replace_scope=(eff_mode == 'replace_scope'),
                match_display_replays=(eff_mode == 'upsert' and table == DASHBOARD_PRICE_TABLE),
            )
            out = {
                'dryRun': True,
                'results': results,
                'summary': V.summarize(results),
                'rows': len(rows),
                'entityCheck': self.entity_check(table, rows),
                'scopeCoverage': scope_cov,
            }
            if echo:
                out['columns'] = self.template_columns(table)
                if eff_mode in ('replace', 'replace_scope'):
                    out['parsedRows'] = [{'line': line, 'row': r} for line, r in rows]
                else:
                    keep = {r['line'] for r in results if r['status'] != 'unchanged'}
                    out['parsedRows'] = [{'line': line, 'row': r} for line, r in rows if line in keep]
            return out
        out = self.apply(
            table,
            rows,
            (),
            f'导入-{table}',
            operator,
            partial=bool(partial),
            replace=(eff_mode == 'replace'),
            replace_scope=(eff_mode == 'replace_scope'),
            match_display_replays=(eff_mode == 'upsert' and table == DASHBOARD_PRICE_TABLE),
            expected_version=expected_version,
            lock_manual_edits=False,
        )
        return {**out, 'scopeCoverage': scope_cov}

    # ---------------- 备份 ----------------

    def backups(self):
        with self.lock:
            return self.storage.list_backups()

    def backup_meta(self, backup_id):
        bid = str(backup_id or '').strip()
        if not bid:
            return None
        with self.lock:
            for item in (self.storage.list_backups() or ()):
                if str(item.get('id') or '') == bid:
                    return dict(item)
        return None

    def restore(self, backup_id, operator='system', expected_version=None, also_publish=False):
        try:
            return self._restore_with_identity_guard(backup_id, operator, expected_version, also_publish)
        except BaseException:
            clear_pending = getattr(self.storage, 'clear_ops_target_identity_restore', None)
            if callable(clear_pending):
                clear_pending()
            raise

    def _restore_with_identity_guard(self, backup_id, operator='system', expected_version=None, also_publish=False):
        if isinstance(operator, bool):
            also_publish = operator
            if isinstance(expected_version, str) and not _CACHE_KEY_RE.fullmatch(expected_version) and expected_version != '*':
                operator = expected_version
                expected_version = None
            else:
                operator = 'system'
        with self._publish_lock:
            with self.lock:
                self._check_expected_version_locked(expected_version)
                manifest, staged = self.storage.load_backup(backup_id)
                orig_names = [t for t in manifest.get('tables', {}) if t in staged]
                if not orig_names:
                    raise ValueError('该备份里没有可恢复的数据表')
                orig_name_set = set(orig_names)
                names = list(orig_names)
                cur_locks_before = set(self._get_manual_display_locks_locked())
                cur_disp_before = list(self.tables.get(DASHBOARD_PRICE_TABLE) or [])
                was_direct_before = (self._explicit_dash_source == 'direct-maintained')
                restored_price_rows = None
                if '价格主表' in orig_name_set:
                    p_payload = staged['价格主表']
                    if isinstance(p_payload, bytes):
                        _, restored_price_rows = _decode_csv_bytes_to_rows('价格主表', p_payload)
                    else:
                        restored_price_rows = list(p_payload[1])
                if not self.independent_links and restored_price_rows is not None and '链接运营表' not in orig_name_set:
                    cur_links = self.tables.get('链接运营表') or []
                    next_links, link_stats = sync_links_from_prices(
                        restored_price_rows, cur_links, force_reset_manual=False,
                    )
                    if link_stats.get('changed'):
                        names.append('链接运营表')
                        staged['链接运营表'] = (list(TABLES['链接运营表']['columns']), next_links)
                if (
                    also_publish
                    and restored_price_rows is not None
                    and DASHBOARD_PRICE_TABLE not in orig_name_set
                    and (was_direct_before or bool(cur_locks_before))
                ):
                    folded_dash, _ = pack_builder.pick_dashboard_price_rows(restored_price_rows)
                    valid_cur_uks = {
                        _manual_unit_key_str(r) for r in cur_disp_before if any(dashboard_unit_key_of(r))
                    }
                    kept_locks_for_merge = cur_locks_before & valid_cur_uks
                    merged_dash = [dict(r) for r in cur_disp_before]
                    pos_by_key = {dashboard_unit_key_of(r): i for i, r in enumerate(merged_dash)}
                    compare_cols = [c for c in DASHBOARD_PRICE_COLUMNS if c != '行ID']
                    to_append = []
                    for r in folded_dash:
                        uk = dashboard_unit_key_of(r)
                        uk_str = '\x1f'.join(uk)
                        row_out = {c: (r.get(c) or '').strip() for c in DASHBOARD_PRICE_COLUMNS}
                        if uk in pos_by_key:
                            if uk_str in kept_locks_for_merge:
                                continue
                            idx_pos = pos_by_key[uk]
                            old_r = merged_dash[idx_pos]
                            row_out['行ID'] = (old_r.get('行ID') or '').strip()
                            if any(row_out[c] != (old_r.get(c) or '').strip() for c in compare_cols):
                                merged_dash[idx_pos] = row_out
                        else:
                            row_out['行ID'] = ''
                            to_append.append(row_out)
                    if to_append:
                        for r_obj, rid in zip(to_append, alloc_row_ids(DASHBOARD_PRICE_TABLE, merged_dash, len(to_append))):
                            r_obj['行ID'] = rid
                        merged_dash.extend(to_append)
                    names.append(DASHBOARD_PRICE_TABLE)
                    staged[DASHBOARD_PRICE_TABLE] = (list(DASHBOARD_PRICE_COLUMNS), merged_dash)
                ops_target_identity = None
                if '链接运营表' in orig_name_set:
                    backed_up_identity = manifest.get('opsTargetIdentity')
                    if isinstance(backed_up_identity, dict):
                        ops_target_identity = backed_up_identity
                    else:
                        link_payload = staged['链接运营表']
                        if isinstance(link_payload, bytes):
                            link_cols, link_rows = _decode_csv_bytes_to_rows('链接运营表', link_payload)
                        else:
                            link_cols, link_rows = list(link_payload[0]), list(link_payload[1])
                        link_rows = normalize_table_row_ids('链接运营表', link_rows)
                        staged['链接运营表'] = (link_cols, link_rows)
                        import ops_workbench
                        ops_target_identity = ops_workbench._fresh_target_identity_for_links(link_rows)

                row_counts = {t: len(self.tables.get(t, [])) for t in names}
                bid = str(backup_id)
                pre = self._create_backup_with_gov_locked(names, f'恢复前-{bid}'[:40], operator, row_counts=row_counts)
                # 保证同时提交 价格主表 与 看板价格表 时，看板价格表后落盘（防 mtime 倒挂）
                ordered_commit_names = [t for t in names if t != DASHBOARD_PRICE_TABLE]
                if DASHBOARD_PRICE_TABLE in names:
                    ordered_commit_names.append(DASHBOARD_PRICE_TABLE)
                # 备份数据与对应运营身份走统一事务提交；无链接表的恢复不携带身份。
                commit_staged = {t: staged[t] for t in ordered_commit_names}
                if ops_target_identity is None:
                    self._commit(commit_staged)
                else:
                    self._commit(commit_staged, ops_target_identity=ops_target_identity)
                if (
                    bool({'价格主表', DASHBOARD_PRICE_TABLE, '产品树'} & orig_name_set)
                    and 'specGovernance' in manifest
                    and isinstance(manifest['specGovernance'], dict)
                ):
                    norm_sg = spec_governance.normalize_governance_doc(manifest['specGovernance'])
                    save_sg = getattr(self.storage, 'save_spec_governance', None)
                    if callable(save_sg):
                        save_sg(norm_sg)
                    else:
                        spec_governance.save_governance(self.data_dir, norm_sg)
                    self._spec_governance_cache = None
                    self._spec_governance_mtime_ns = None
                if DASHBOARD_PRICE_TABLE in orig_name_set:
                    d_payload = staged[DASHBOARD_PRICE_TABLE]
                    if isinstance(d_payload, bytes):
                        _, restored_dash_rows = _decode_csv_bytes_to_rows(DASHBOARD_PRICE_TABLE, d_payload)
                    else:
                        restored_dash_rows = list(d_payload[1])
                    valid_dash_uks = {
                        _manual_unit_key_str(r) for r in restored_dash_rows if any(dashboard_unit_key_of(r))
                    }
                    if 'manualDisplayLocks' in manifest and isinstance(manifest['manualDisplayLocks'], list):
                        restored_locks = {_current_manual_lock(str(x)) for x in manifest['manualDisplayLocks'] if x} & valid_dash_uks
                    else:
                        # Pre-9d848f9 旧备份无 manualDisplayLocks 字段：恢复看板价格表时清空后置锁防僵尸锁残留
                        restored_locks = set()
                    restored_dirty = (
                        bool(manifest['rawDirtySinceDisplay'])
                        if manifest.get('rawDirtySinceDisplay') is not None
                        else False
                    )
                    self._save_manual_display_locks_locked(restored_locks, raw_dirty=restored_dirty)
                elif '价格主表' in orig_name_set:
                    surviving_disp = (
                        staged[DASHBOARD_PRICE_TABLE][1]
                        if DASHBOARD_PRICE_TABLE in staged
                        else cur_disp_before
                    )
                    valid_cur_uks = {
                        _manual_unit_key_str(r) for r in surviving_disp if any(dashboard_unit_key_of(r))
                    }
                    kept_locks = (
                        (cur_locks_before & valid_cur_uks)
                        if (was_direct_before or DASHBOARD_PRICE_TABLE in staged)
                        else set()
                    )
                    eff_dirty = False if (also_publish and DASHBOARD_PRICE_TABLE in staged) else True
                    self._save_manual_display_locks_locked(kept_locks, raw_dirty=eff_dirty)
                self.reload()
            also_published = False
            if also_publish and self.app_mode == 'full':
                sync_touched = set(names) | ({DASHBOARD_PRICE_TABLE} if '价格主表' in names else set())
                with self.lock:
                    also_published = self._sync_live_dashboard_locked(
                        operator=operator, allow_empty=True, touched_tables=sync_touched,
                    ) is not None
            elif also_publish and self.app_mode != 'dashboard':
                self.publish_dashboard(operator=operator)
                also_published = True
            with self.lock:
                return {
                    'restored': names,
                    'preRestoreBackupId': pre,
                    'alsoPublished': bool(also_published),
                    'hasUnpublishedChanges': self.has_unpublished_changes(),
                    'tablesVersion': self.tables_version(),
                    'packVersion': self.pack and self.pack['tablesVersion'],
                    'packError': self._pack_error('数据已恢复，但数据包生成失败（请查看服务器日志）'),
                }

    restore_backup = restore

    # ---------------- 清洁检查（只提示、不改写；阈值可配置） ----------------

    def _load_clean_config(self):
        cfg = dict(DEFAULT_CLEAN)
        try:
            raw = self.storage.load_clean_config()
            if isinstance(raw, dict):
                cand = dict(DEFAULT_CLEAN)
                cand.update({k: raw[k] for k in DEFAULT_CLEAN if k in raw})
                try:
                    return check_clean_config(cand)  # 与 set_clean_config 同一份范围校验（审计 F-19）
                except ValueError as e:
                    sys.stderr.write(f'[pricelens-server] clean-config 不合法（{e}），改用默认阈值\n')
                    return cfg
        except Exception:
            pass
        return cfg

    def clean_config(self):
        with self.lock:
            return dict(self._clean_config)

    def set_clean_config(self, patch=None, reset=False):
        with self.lock:
            if reset:
                nxt = dict(DEFAULT_CLEAN)
            else:
                if not isinstance(patch, dict):
                    raise ValueError('配置参数应为对象')
                nxt = {**self._clean_config,
                       **{k: patch[k] for k in CLEAN_BOUNDS if k in patch and patch[k] is not None and patch[k] != ''}}
                nxt = check_clean_config(nxt)
            self.storage.save_clean_config(nxt)
            self._clean_config = nxt
            self._clean_cache = None
            self._clean_cache_all = None
            self._adj_cache = None
            return dict(nxt)

    @staticmethod
    def _local_price(r):
        """本币成交价（> 0）。本币价缺失 / 非法时不拿美元价冒充本币价（两者差一个汇率，混在一起比会出错）：
        兜底 = 美元价 × 该行汇率，汇率也没有就返回 None（2026-12-04 审计 F-13）。"""
        v = V.parse_float(r.get('平台成交价'))
        if v is not None and v > 0:
            return v
        u = V.parse_float(r.get('平台成交价(美元)'))
        fx = V.parse_float(r.get('汇率(本币/美元)'))
        if u is not None and u > 0 and fx is not None and fx > 0:
            return u * fx
        return None

    MIN_PLAUSIBLE_PRICE_FRACTION = 0.05
    RRP_UNTRUSTED_MULTIPLE = 3.0
    _ROW_ID_NUM_RE = re.compile(r'^[A-Za-z]?(\d+)$')

    @classmethod
    def _row_id_sort_key(cls, raw_id):
        s = (raw_id or '').strip()
        if not s:
            return (2, 0, '')
        m = cls._ROW_ID_NUM_RE.match(s)
        return (0, int(m.group(1)), s) if m else (1, 0, s)

    @classmethod
    def _is_better_candidate(cls, cand_price, cand_row, best_price, best_row):
        if cand_price != best_price:
            return cand_price < best_price
        cd = (cand_row.get('采集日期') or '').strip()[:10]
        bd = (best_row.get('采集日期') or '').strip()[:10]
        if cd != bd:
            return cd > bd
        return cls._row_id_sort_key(cand_row.get('行ID')) < cls._row_id_sort_key(best_row.get('行ID'))

    @classmethod
    def _implausibly_low(cls, r, price, median_deal=None, ref_price_usd=None):
        if price is None or price <= 0:
            return True
        rrp = V.parse_float(r.get('平台划线价'))
        if rrp is not None and rrp > 0:
            rrp_trusted = median_deal is None or rrp < median_deal * cls.RRP_UNTRUSTED_MULTIPLE
            if rrp_trusted and price < rrp * cls.MIN_PLAUSIBLE_PRICE_FRACTION:
                return True
        if ref_price_usd is not None and ref_price_usd > 0:
            p_usd = V.parse_float(r.get('平台成交价(美元)'))
            if p_usd is not None and p_usd < ref_price_usd * cls.MIN_PLAUSIBLE_PRICE_FRACTION:
                return True
        return False

    @classmethod
    def _pick_week_row(cls, rs, *, median_deal=None, ref_price_usd=None):
        """同一 周 × 产品 × 平台 有多候选时，取哪一行当该周的价格——与前台取价（aggregate.minPriceOfRows）
        及管理台参考（priceReference.pickWeekRow）完全同一口径（REQ-07 共享向量锁死）：
        过滤缺失/非正/超低脏价 → 采信优先 → 裸机优先（全是套装才回退套装）→
        最低价优先 → 同价按采集日期较新优先 → 同日期按行ID 较小优先。"""
        valid = []
        for r in rs:
            p = cls._local_price(r)
            if p is None or p <= 0:
                continue
            if cls._implausibly_low(r, p, median_deal=median_deal, ref_price_usd=ref_price_usd):
                continue
            valid.append((p, r))
        if not valid:
            return None
        trusted = [item for item in valid if (item[1].get('采信') or '').strip() == '是']
        pool = trusted or valid
        bare = [item for item in pool if (item[1].get('是否套装') or '').strip() != '是']
        pool = bare or pool
        best_p, best_r = pool[0]
        for p, r in pool[1:]:
            if cls._is_better_candidate(p, r, best_p, best_r):
                best_p, best_r = p, r
        return best_r

    @staticmethod
    def _fmt_price(v, ccy):
        if v is None:
            return '—'
        num_str = f'{v:,.0f}' if abs(v - round(v)) < 0.005 else f'{v:,.2f}'
        return f'{num_str} {ccy}'.strip() if ccy else num_str

    def _issue(self, kind, key, row_ids, detail, extra=None):
        iid = hashlib.sha1(json.dumps([kind, key, sorted(row_ids)], ensure_ascii=False).encode('utf-8')).hexdigest()[:12]
        issue = {'id': iid, 'kind': kind, 'kindLabel': CLEAN_KINDS[kind], 'key': key, 'rowIds': row_ids, 'detail': detail}
        if extra:
            issue.update(extra)  # 结构化的补充字段（不进行 ID 计算，老问题不会因为加字段而换 ID）
        return issue

    def _model_ref_price_map(self):
        out = {}
        for p in ((self.pack or {}).get('dims') or {}).get('product') or ():
            ref = p.get('ref_price_usd')
            if ref is not None and ref > 0:
                raw_ind = (p.get('industry') or '').strip()
                ind_zh = _INDUSTRY_ZH_BY_CODE.get(raw_ind, raw_ind)
                brand = (p.get('brand') or '').strip()
                model = (p.get('model_name') or '').strip()
                if ind_zh:
                    out.setdefault((ind_zh, brand, model), ref)
                out.setdefault((brand, model), ref)
        return out

    @staticmethod
    def _lookup_ref_usd(ref_map, industry, brand, model):
        ind_s = (industry or '').strip()
        br_s = (brand or '').strip()
        mo_s = (model or '').strip()
        if ind_s:
            return ref_map.get((ind_s, br_s, mo_s))
        return ref_map.get((br_s, mo_s))

    def clean_issues(self, include_historical_single=False):
        with self.lock:
            if include_historical_single and self._clean_cache_all is not None:
                return self._clean_cache_all
            if not include_historical_single and self._clean_cache is not None:
                return self._clean_cache
            cfg = self._clean_config
            rows = self.tables['价格主表']
            ref_by_bm = self._model_ref_price_map()
            weeks = sorted((r.get('周') or '') for r in self.tables['时间匹配'])
            week_idx = {w: idx for idx, w in enumerate(weeks)}
            issues = []
            price_of = self._local_price

            # 按国计算最新周与候选组大小：非最新周且仅单候选的异常不可切换也不可历史补采，默认静默（2026-12-11 Eason）
            latest_week_by_cc = {}
            cand_count_by_gk = Counter()
            for r in rows:
                cc_r = (r.get('国家编码') or '').strip()
                w_r = (r.get('周') or '').strip()
                if cc_r and w_r and w_r > latest_week_by_cc.get(cc_r, ''):
                    latest_week_by_cc[cc_r] = w_r
                p_r = price_of(r)
                if p_r is not None and p_r > 0:
                    cand_count_by_gk[candidate_group_key_of(r)] += 1
            row_actionable = {}
            for r in rows:
                rid_r = (r.get('行ID') or '').strip()
                if not rid_r:
                    continue
                gk_r = candidate_group_key_of(r)
                w_r = gk_r[0]
                cc_r = gk_r[1]
                row_actionable[rid_r] = bool(cand_count_by_gk[gk_r] >= 2 or (w_r and w_r == latest_week_by_cc.get(cc_r, '')))

            # 2. 单平台时序：环比异常（本币）+ 同周多版本价差 + 单周 + 缺周，同时收集每周实际生效取价行供极值检测
            series = defaultdict(list)
            for r in rows:
                ind_zh = (r.get('产业') or '').strip()
                series[(r['国家编码'], r.get('币种') or '', r['平台'], r['品牌'], r['型号'], *[_effective_slot_val(r, c) for c in CONFIG_COLS], ind_zh)].append(r)
            picked_for_outlier = []
            series_issues = []
            for k, rs in series.items():
                ccy = k[1]
                ind_zh = k[-1]
                series_med = V.median([price_of(r) for r in rs])
                ref_usd = self._lookup_ref_usd(ref_by_bm, ind_zh, k[3], k[4])
                by_w_rows = defaultdict(list)
                for r in rs:
                    if price_of(r) is not None:
                        by_w_rows[r['周']].append(r)
                by_week = {}
                label = [x for x in (k[0], *k[2:-1]) if x]
                for w, wrs in sorted(by_w_rows.items()):
                    picked = self._pick_week_row(wrs, median_deal=series_med, ref_price_usd=ref_usd)
                    if picked:
                        by_week[w] = picked
                        picked_for_outlier.append(picked)
                    if len(wrs) >= 2:
                        ordered = sorted(wrs, key=price_of)
                        lo, hi = price_of(ordered[0]), price_of(ordered[-1])
                        if lo and (hi / lo - 1) > cfg['version_diff_ratio']:
                            series_issues.append(self._issue(
                                'version_diff',
                                label + [w],
                                [x['行ID'] for x in ordered],
                                f'{w} 同平台 {len(ordered)} 个候选价差 +{(hi / lo - 1) * 100:.0f}%（最低 {self._fmt_price(lo, ccy)} / 最高 {self._fmt_price(hi, ccy)}）',
                            ))
                ws = sorted(by_week)
                if len(ws) == 1:
                    series_issues.append(self._issue('single_week', label, [by_week[ws[0]]['行ID']], f'只有 {ws[0]} 一周有价'))
                for a, b in zip(ws, ws[1:]):
                    pa, pb = price_of(by_week[a]), price_of(by_week[b])
                    if pa and abs(pb / pa - 1) > cfg['mom_ratio']:
                        skipped = (week_idx[b] - week_idx[a] - 1) if (a in week_idx and b in week_idx) else 0
                        gap_note = f'，隔 {skipped} 缺采周' if skipped > 0 else ''
                        series_issues.append(self._issue(
                            'mom',
                            label + [f'{a}→{b}'],
                            [by_week[a]['行ID'], by_week[b]['行ID']],
                            f'{a} {self._fmt_price(pa, ccy)} → {b} {self._fmt_price(pb, ccy)}（{(pb / pa - 1) * 100:+.0f}%{gap_note}）',
                        ))
                if len(ws) >= 2 and weeks:
                    span = [w for w in weeks if ws[0] <= w <= ws[-1]]
                    gap = [w for w in span if w not in by_week]
                    if gap:
                        before = [w for w in ws if w < gap[0]]
                        after = [w for w in ws if w > gap[-1]]
                        series_issues.append(self._issue(
                            'gap', label, [],
                            f'{ws[0]}–{ws[-1]} 之间缺 {len(gap)} 周：{"、".join(gap[:8])}{"…" if len(gap) > 8 else ""}',
                            extra={
                                # 缺周没有「行」：带列名的序列 + 缺口两侧最近的有价行，前端不用解析中文 detail
                                # 或按 key 的下标猜列（2026-12-04 审计 F-10）
                                'series': dict(zip(SERIES_COLS, k[:len(SERIES_COLS)])),
                                'industry': ind_zh,
                                'missingWeeks': gap,
                                'beforeRowId': by_week[before[-1]]['行ID'] if before else None,
                                'afterRowId': by_week[after[0]]['行ID'] if after else None,
                            },
                        ))

            # 1. 极值（同 产业×国家×币种×品牌×型号×配置1-5 每周实际生效取价行偏离历史中位）
            # 仅对实际生效周代表行判定极值，避免已过滤掉的 <5% 误抓候选（如配件误列）污染「离均值差过大」队列。
            outlier_groups = defaultdict(list)
            for r in picked_for_outlier:
                outlier_groups[_history_spec_key(r)].append(r)
            f = cfg['outlier_factor']
            for k, rs in outlier_groups.items():
                med = V.median([price_of(r) for r in rs])
                if not med:
                    continue
                ccy = k[2]
                for r in rs:
                    v = price_of(r)
                    if v is not None and (v > med * f or v < med / f):
                        issues.append(self._issue(
                            'outlier',
                            [k[1], *k[3:], r['周'], r['平台']],
                            [r['行ID']],
                            f'成交价 {self._fmt_price(v, ccy)}，同国同配置历史中位 {self._fmt_price(med, ccy)}（{v / med:.2f} 倍）',
                        ))
            issues.extend(series_issues)

            # 3. 跨平台偏离（同 国家×币种×周×品牌×型号×配置×有效次级配置×产业，多平台间本币偏离当周中位）
            cp_groups = defaultdict(lambda: defaultdict(list))
            for r in rows:
                if price_of(r) is not None:
                    ind_zh = (r.get('产业') or '').strip()
                    gk = (r['国家编码'], r.get('币种') or '', r['周'], r['品牌'], r['型号'], *[_effective_slot_val(r, c) for c in CONFIG_COLS], ind_zh)
                    cp_groups[gk][r['平台']].append(r)
            for gk, pf_map in cp_groups.items():
                if len(pf_map) < 2:
                    continue
                ccy = gk[1]
                ind_zh = gk[-1]
                ref_usd = self._lookup_ref_usd(ref_by_bm, ind_zh, gk[3], gk[4])
                cp_med = V.median([price_of(r) for wrs in pf_map.values() for r in wrs])
                pf_rep = {pf: self._pick_week_row(wrs, median_deal=cp_med, ref_price_usd=ref_usd) for pf, wrs in pf_map.items()}
                vals = [price_of(r) for r in pf_rep.values() if r]
                med = V.median(vals)
                if not med:
                    continue
                base_label = [x for x in (gk[0], *gk[2:-1]) if x]
                for pf, r in sorted(pf_rep.items()):
                    if not r:
                        continue
                    v = price_of(r)
                    if v is not None and abs(v / med - 1) > cfg['cross_platform_ratio']:
                        issues.append(self._issue(
                            'cross_platform',
                            base_label + [pf],
                            [r['行ID']],
                            f'{pf} {self._fmt_price(v, ccy)}，当周 {len(pf_rep)} 平台中位 {self._fmt_price(med, ccy)}（{(v / med - 1) * 100:+.0f}%）',
                        ))

            # 4. 划线价比例异常
            for r in rows:
                p, rrp = V.parse_float(r.get('平台成交价')), V.parse_float(r.get('平台划线价'))
                if p and rrp:
                    ratio = rrp / p
                    if ratio > cfg['rrp_ratio_high'] or ratio < cfg['rrp_ratio_low']:
                        issues.append(self._issue('rrp_ratio', [r['国家编码'], r['品牌'], r['型号'], r['周'], r['平台']], [r['行ID']],
                                                  f'划线价 {rrp:,.2f} / 成交价 {p:,.2f} = {ratio:.2f}'))
            handled = {e['问题ID'] for e in self.clean_log()}
            all_unhandled = [i for i in issues if i['id'] not in handled]
            self._clean_cache_all = all_unhandled
            self._clean_cache = [
                i for i in all_unhandled
                if not i.get('rowIds') or any(row_actionable.get(rid, True) for rid in i['rowIds'])
            ]
            return self._clean_cache_all if include_historical_single else self._clean_cache

    def clean_log(self):
        with self.lock:
            return self.storage.load_clean_log()

    def _append_log(self, entry):
        self.storage.append_clean_log(entry)

    def ignore_issues(self, issue_ids, note='', operator='system'):
        """批量忽略（2026-12-02 第六轮待办④）：一次算完全部问题，再逐条记日志——
        此前管理台逐条调 resolve_issue，每条都要把全表异常重算一遍（千条级批量要跑很久）。不改价格数据，不触发打包。"""
        with self.lock:
            by_id = {i['id']: i for i in self.clean_issues(include_historical_single=True)}
            now = datetime.now().isoformat(timespec='seconds')
            ignored, missing, entries = 0, [], []
            for iid in issue_ids:
                issue = by_id.get(iid)
                if issue is None:
                    missing.append(iid)
                    continue
                entries.append({
                    '时间': now, '操作者': operator, '问题ID': iid, '类型': issue['kindLabel'], '动作': '忽略',
                    '行ID': issue['rowIds'][0] if issue['rowIds'] else '', '改动': '', '备注': note or '',
                })
                ignored += 1
            if entries:
                if hasattr(self.storage, 'append_clean_logs'):
                    self.storage.append_clean_logs(entries)
                else:
                    for e in entries:
                        self._append_log(e)
            self._clean_cache = None
            self._clean_cache_all = None
            self._adj_cache = None
            return {'ok': True, 'ignored': ignored, 'missing': missing}

    def resolve_issue(self, issue_id, action, row_id, changes=None, note='', operator='system', expected_version=None):
        with self._publish_lock:
            with self.lock:
                self._check_expected_version_locked(expected_version)
                issue = next((i for i in self.clean_issues(include_historical_single=True) if i['id'] == issue_id), None)
                if issue is None:
                    raise KeyError(issue_id)
                if action not in ('edit', 'delete', 'ignore'):
                    raise ValueError('动作只能是 edit / delete / ignore')
                if action != 'ignore' and row_id not in issue['rowIds']:
                    raise ValueError(f'行ID「{row_id}」不属于这条问题（{"、".join(issue["rowIds"]) or "无具体行"}）')
                diff = ''
                out = {'backupId': None}
                if action == 'edit':
                    old = next((r for r in self.tables['价格主表'] if r['行ID'] == row_id), None)
                    changes = {k: ('' if v is None else str(v)) for k, v in (changes or {}).items() if k in self.columns['价格主表'] and k != '行ID'}
                    if old is None or not changes:
                        raise ValueError('没有要改的列')
                    # 改了本币价而没给美元价：美元价按汇率重算
                    if '平台成交价' in changes and '平台成交价(美元)' not in changes:
                        changes['平台成交价(美元)'] = ''
                    if '平台划线价' in changes and '平台划线价(美元)' not in changes:
                        changes['平台划线价(美元)'] = ''
                    diff = '；'.join(f'{k}: {old.get(k, "")} → {v}' for k, v in changes.items())
                    out = self.apply('价格主表', [(1, {**old, **changes})], reason=f'清洁检查-{issue_id}', operator=operator, expected_version=expected_version)
                elif action == 'delete':
                    out = self.apply('价格主表', [], deletes=[row_id], reason=f'清洁检查-{issue_id}', operator=operator, expected_version=expected_version)
                    diff = '整行删除'
                self._append_log({'时间': datetime.now().isoformat(timespec='seconds'), '操作者': operator, '问题ID': issue_id,
                                  '类型': issue['kindLabel'], '动作': {'edit': '改值', 'delete': '删除', 'ignore': '忽略'}[action],
                                  '行ID': row_id or '', '改动': diff, '备注': note or ''})
                self._clean_cache = None
                self._clean_cache_all = None
                self._adj_cache = None
                return {'ok': True, 'backupId': out.get('backupId'), 'tablesVersion': self.tables_version()}

    # ---------------- 价格候选裁决台（2026-12-05：分组聚合 + 同价收起 + 多周走势） ----------------

    @classmethod
    def _sort_candidate_rows(cls, rows):
        return sorted(
            rows,
            key=lambda r: (
                (r.get('采集日期') or '').strip(),
                (r.get('颜色') or '').strip(),
                (r.get('店铺') or '').strip(),
                (r.get('版本说明') or '').strip(),
                cls._row_id_sort_key(r.get('行ID')),
            ),
        )

    @classmethod
    def _solve_series_normal_candidates(cls, priced_entries, group_rows_by_id, implausibly_low_by_gid, out_med, outlier_f, mom_lim):
        """对同一平台×SKU 时序用维特比 DP 求解全局正常候选路径，打破连续异常周互锁并防阶梯伪桥接。"""
        has_work = any(
            len(group_rows_by_id[item['id']]) >= 2 and (('outlier' in item['anomalyKinds']) or ('mom' in item['anomalyKinds']))
            for item, _, _ in priced_entries
        )
        if not has_work or not priced_entries:
            return {}

        states_per_w = []
        for item, pk_row, pk_p in priced_entries:
            gid = item['id']
            low_ids = implausibly_low_by_gid.get(gid) or ()
            pk_id = item['pickedRowId']
            pk_out = 1 if (pk_id in low_ids or (out_med and not ((out_med / outlier_f) <= pk_p <= (out_med * outlier_f)))) else 0
            pk_bundle = 1 if (pk_row.get('是否套装') or '').strip() == '是' else 0
            w_states = [(pk_id, pk_p, True, pk_out, pk_bundle, cls._row_id_sort_key(pk_id), pk_row)]

            seen_kinds = item['anomalyKinds']
            g_rows = group_rows_by_id[gid]
            if len(g_rows) >= 2 and (('outlier' in seen_kinds) or ('mom' in seen_kinds)):
                alt_by_price = {}
                for r in g_rows:
                    rid = (r.get('行ID') or '').strip()
                    rp = cls._local_price(r)
                    if not rid or rid == pk_id or rid in low_ids or rp is None or rp <= 0:
                        continue
                    if abs(rp - pk_p) <= 1e-6:
                        continue
                    if out_med and not ((out_med / outlier_f) <= rp <= (out_med * outlier_f)):
                        continue
                    is_bundle = 1 if (r.get('是否套装') or '').strip() == '是' else 0
                    rk = cls._row_id_sort_key(rid)
                    p_key = round(rp, 6)
                    cand = (rid, rp, False, 0, is_bundle, rk, r)
                    cur_best = alt_by_price.get(p_key)
                    if cur_best is None or (is_bundle, rk) < (cur_best[4], cur_best[5]):
                        alt_by_price[p_key] = cand
                w_states.extend(alt_by_price.values())
            states_per_w.append(w_states)

        def _safe_step_log(a, b):
            r = (a / b) if (b and b > 0) else 0.0
            return abs(math.log(r)) if (math.isfinite(r) and r > 0) else 700.0

        def _safe_is_mom(a, b):
            if not (b and b > 0):
                return False
            r = a / b
            return not math.isfinite(r) or r <= 0 or abs(r - 1.0) > mom_lim

        m = len(states_per_w)
        dp = []
        back = []
        for i in range(m):
            cur_dp = []
            cur_back = []
            for j, st in enumerate(states_per_w[i]):
                _, rp, is_pk, is_out, is_bundle, _, _ = st
                sw = 0 if is_pk else 1
                med_d = _safe_step_log(rp, out_med) if (out_med and out_med > 0) else 0.0
                if i == 0:
                    cur_dp.append((is_out, 0, sw, 0.0, round(med_d, 6), is_bundle, rp))
                    cur_back.append(-1)
                else:
                    best_cost = None
                    best_prev = 0
                    for k, prev_st in enumerate(states_per_w[i - 1]):
                        pc = dp[i - 1][k]
                        pp = prev_st[1]
                        ratio = (rp / pp) if (pp and pp > 0) else 0.0
                        if not math.isfinite(ratio) or ratio <= 0:
                            mom = 1
                            tv = 700.0
                        else:
                            mom = 1 if abs(ratio - 1.0) > mom_lim else 0
                            tv = abs(math.log(ratio))
                        cost = (
                            pc[0] + is_out,
                            pc[1] + mom,
                            pc[2] + sw,
                            round(pc[3] + tv, 6),
                            round(pc[4] + med_d, 6),
                            pc[5] + is_bundle,
                            pc[6] + rp,
                        )
                        if best_cost is None or cost < best_cost:
                            best_cost = cost
                            best_prev = k
                    cur_dp.append(best_cost)
                    cur_back.append(best_prev)
            dp.append(cur_dp)
            back.append(cur_back)

        chosen_idx = [0] * m
        chosen_idx[-1] = min(range(len(dp[-1])), key=lambda j: dp[-1][j])
        for i in range(m - 1, 0, -1):
            chosen_idx[i - 1] = back[i][chosen_idx[i]]

        # 不动点后校验：回退人工阶梯伪桥接，以及切换后并未严格减少极值/环比异常数的候选
        changed = True
        while changed:
            changed = False
            for i in range(m):
                j = chosen_idx[i]
                if j == 0:
                    continue
                pk_st = states_per_w[i][0]
                ch_st = states_per_w[i][j]
                pk_p = pk_st[1]
                ch_p = ch_st[1]
                prev_p = states_per_w[i - 1][chosen_idx[i - 1]][1] if i > 0 else None
                next_p = states_per_w[i + 1][chosen_idx[i + 1]][1] if i + 1 < m else None
                if pk_st[3] == 0 and prev_p and next_p:
                    tv_orig = _safe_step_log(pk_p, prev_p) + _safe_step_log(next_p, pk_p)
                    tv_new = _safe_step_log(ch_p, prev_p) + _safe_step_log(next_p, ch_p)
                    if tv_new >= tv_orig - 0.02:
                        chosen_idx[i] = 0
                        changed = True
                        continue
                orig_mom = (1 if (prev_p and _safe_is_mom(pk_p, prev_p)) else 0) + (
                    1 if (next_p and _safe_is_mom(next_p, pk_p)) else 0
                )
                new_mom = (1 if (prev_p and _safe_is_mom(ch_p, prev_p)) else 0) + (
                    1 if (next_p and _safe_is_mom(next_p, ch_p)) else 0
                )
                if (ch_st[3], new_mom) >= (pk_st[3], orig_mom):
                    chosen_idx[i] = 0
                    changed = True

        return {
            priced_entries[i][0]['id']: states_per_w[i][chosen_idx[i]]
            for i in range(m)
            if chosen_idx[i] != 0
        }

    @classmethod
    def _solve_series_smooth_coherent(cls, priced_entries, group_rows_by_id, implausibly_low_by_gid, out_med, outlier_f, mom_lim):
        """颜色连贯 + 双向防骤降骤升 + 店铺无差别的全局平滑路径维特比求解器（2026-12-11 Eason）。
        覆盖序列中所有多候选周（不限于 >35% 红线），输出每个多候选组的最优平滑候选与颜色分化标记。"""
        has_multi = any(len(group_rows_by_id[item['id']]) >= 2 for item, _, _ in priced_entries)
        if not has_multi or not priced_entries:
            return {}, False

        # 1) 识别序列级参考中位（每周先取非脏裸机中位，防多候选周加倍权重）与颜色频率、系统性颜色价差分化
        week_medians = []
        color_week_sets = defaultdict(set)
        co_color_ratios = defaultdict(list)
        color_prices_all = defaultdict(list)

        for item, _, _ in priced_entries:
            gid = item['id']
            wk = item['week']
            low_ids = implausibly_low_by_gid.get(gid) or ()
            g_rows = group_rows_by_id[gid]
            valid = [
                r for r in g_rows
                if (r.get('行ID') or '').strip()
                and (r.get('行ID') or '').strip() not in low_ids
                and (cls._local_price(r) or 0) > 0
            ]
            bare = [r for r in valid if (r.get('是否套装') or '').strip() != '是']
            pool = bare or valid
            if pool:
                w_ps = [cls._local_price(r) for r in pool if cls._local_price(r)]
                if w_ps:
                    week_medians.append(V.median(w_ps))
                by_col = defaultdict(list)
                for r in pool:
                    nc = _norm_color(r.get('颜色'))
                    rp = cls._local_price(r)
                    if nc and rp and rp > 0:
                        by_col[nc].append(rp)
                        color_week_sets[nc].add(wk)
                        color_prices_all[nc].append(rp)
                if len(by_col) >= 2:
                    cols_sorted = sorted(by_col)
                    for idx_a in range(len(cols_sorted)):
                        for idx_b in range(idx_a + 1, len(cols_sorted)):
                            ca, cb = cols_sorted[idx_a], cols_sorted[idx_b]
                            pa = V.median(by_col[ca])
                            pb = V.median(by_col[cb])
                            if pa and pb and min(pa, pb) > 0:
                                co_color_ratios[(ca, cb)].append(max(pa, pb) / min(pa, pb) - 1.0)

        series_anchor = V.median(week_medians) if week_medians else None
        ref_med = out_med if (out_med and out_med > 0) else series_anchor

        # 系统性颜色分化判定：同一对颜色在 >=2 周同场出现，且周内价差中位 >=12% 或全序列中位价差 >=12%
        color_divergent = False
        for (ca, cb), ratios in co_color_ratios.items():
            if len(ratios) >= 2:
                med_ratio = V.median(ratios) or 0.0
                ma = V.median(color_prices_all[ca])
                mb = V.median(color_prices_all[cb])
                overall_diff = (max(ma, mb) / min(ma, mb) - 1.0) if (ma and mb and min(ma, mb) > 0) else 0.0
                if med_ratio >= 0.12 or overall_diff >= 0.12:
                    color_divergent = True
                    break

        dominant_color = ''
        if color_week_sets:
            dominant_color = max(color_week_sets.items(), key=lambda kv: (len(kv[1]), kv[0]))[0]

        # 2) 为每周构建去重状态集：按 (归一颜色, 成交价四位, 是否套装) 去重——店铺无差别、不入状态键
        states_per_w = []
        for item, pk_row, pk_p in priced_entries:
            gid = item['id']
            pk_id = item['pickedRowId']
            low_ids = implausibly_low_by_gid.get(gid) or ()
            g_rows = group_rows_by_id[gid]
            priced_rows = [
                r for r in g_rows
                if (r.get('行ID') or '').strip() and (cls._local_price(r) or 0) > 0
            ]
            non_low = [r for r in priced_rows if (r.get('行ID') or '').strip() not in low_ids]
            cand_rows = non_low or priced_rows
            if not cand_rows:
                nc_pk = _norm_color(pk_row.get('颜色'))
                raw_pk = (pk_row.get('颜色') or '').strip()
                b_pk = 1 if (pk_row.get('是否套装') or '').strip() == '是' else 0
                out_pk = 1 if (pk_id in low_ids or (ref_med and not ((ref_med / outlier_f) <= pk_p <= (ref_med * outlier_f)))) else 0
                states_per_w.append([(pk_id, pk_p, nc_pk, raw_pk, b_pk, out_pk, 1, pk_row)])
                continue

            dedup = {}
            for r in cand_rows:
                rid = (r.get('行ID') or '').strip()
                rp = cls._local_price(r)
                nc = _norm_color(r.get('颜色'))
                raw_c = (r.get('颜色') or '').strip()
                is_bundle = 1 if (r.get('是否套装') or '').strip() == '是' else 0
                is_out = 1 if (rid in low_ids or (ref_med and not ((ref_med / outlier_f) <= rp <= (ref_med * outlier_f)))) else 0
                is_pk = 1 if rid == pk_id else 0
                dt = (r.get('采集日期') or '')[:10]
                rk = cls._row_id_sort_key(rid)
                # 同 (颜色, 价, 是否套装) 不同店铺间：优先维持当前已选行（防无意义切换），其次最新采集日期，最后行ID升序
                dedup_key = (nc, round(rp, 4), is_bundle)
                cur = dedup.get(dedup_key)
                if cur is None:
                    dedup[dedup_key] = (rid, rp, nc, raw_c, is_bundle, is_out, is_pk, dt, rk, r)
                else:
                    # 比较优胜代表：is_pk 优先 > 采集日期较新 > 行ID 较小
                    cur_is_pk, cur_dt, cur_rk = cur[6], cur[7], cur[8]
                    better = (
                        (is_pk > cur_is_pk)
                        or (is_pk == cur_is_pk and dt > cur_dt)
                        or (is_pk == cur_is_pk and dt == cur_dt and rk < cur_rk)
                    )
                    if better:
                        dedup[dedup_key] = (rid, rp, nc, raw_c, is_bundle, is_out, is_pk, dt, rk, r)

            w_states = [
                (rid, rp, nc, raw_c, is_bundle, is_out, is_pk, r)
                for (rid, rp, nc, raw_c, is_bundle, is_out, is_pk, _dt, _rk, r) in dedup.values()
            ]
            # 稳定排序确保完全确定性
            w_states.sort(key=lambda st: (0 if st[6] else 1, st[5], st[4], st[1], st[2], cls._row_id_sort_key(st[0])))
            states_per_w.append(w_states)

        # 3) 维特比全局动态规划：
        #    0: 双向极值数（< ref/f 或 > ref*f 或 <5% 脏价）
        #    1: 套装行数（裸机严格优先于套装）
        #    2: 连续平滑 + 颜色连贯综合代价（|ln(p_t/p_{t-1})| + 1.5*超阈环比 + 换色惩罚 + 0.15*|ln(p_t/ref)|）
        #    3: 换色次数
        #    4: 偏离主覆盖色周数（同平滑度下优先覆盖周数最多的主色轨道）
        #    5: 相对当前已选的变动次数（完全平手时不动原选择）
        #    6: 价格总和（完全平手时取低裸价）
        color_pen_val = 0.75 if color_divergent else 0.30
        m = len(states_per_w)
        dp = []
        back = []
        for i in range(m):
            cur_dp = []
            cur_back = []
            for st in states_per_w[i]:
                _rid, rp, nc, _raw_c, is_bundle, is_out, is_pk, _row = st
                if ref_med and ref_med > 0:
                    ref_ratio = rp / ref_med
                    anchor_pen = 0.15 * (abs(math.log(ref_ratio)) if (math.isfinite(ref_ratio) and ref_ratio > 0) else 700.0)
                else:
                    anchor_pen = 0.0
                off_dom = 1 if (dominant_color and nc and nc != dominant_color) else 0
                sw = 0 if is_pk else 1
                if i == 0:
                    cur_dp.append((is_out, is_bundle, round(anchor_pen, 5), 0, off_dom, sw, round(rp, 4)))
                    cur_back.append(-1)
                else:
                    best_cost = None
                    best_prev = 0
                    for k, prev_st in enumerate(states_per_w[i - 1]):
                        pc = dp[i - 1][k]
                        pp = prev_st[1]
                        pcol = prev_st[2]
                        ratio = (rp / pp) if (pp and pp > 0) else 0.0
                        if not math.isfinite(ratio) or ratio <= 0:
                            step_log = 700.0
                            mom_excess = 1e6
                        else:
                            step_log = abs(math.log(ratio))
                            mom_excess = max(0.0, abs(ratio - 1.0) - mom_lim)
                        c_sw = 1 if (pcol and nc and nc != pcol) else 0
                        c_pen = color_pen_val if c_sw else 0.0
                        inc_score = step_log + 1.5 * mom_excess + c_pen + anchor_pen
                        cost = (
                            pc[0] + is_out,
                            pc[1] + is_bundle,
                            round(pc[2] + inc_score, 5),
                            pc[3] + c_sw,
                            pc[4] + off_dom,
                            pc[5] + sw,
                            round(pc[6] + rp, 4),
                        )
                        if best_cost is None or cost < best_cost:
                            best_cost = cost
                            best_prev = k
                    cur_dp.append(best_cost)
                    cur_back.append(best_prev)
            dp.append(cur_dp)
            back.append(cur_back)

        chosen_idx = [0] * m
        chosen_idx[-1] = min(range(len(dp[-1])), key=lambda j: dp[-1][j])
        for i in range(m - 1, 0, -1):
            chosen_idx[i - 1] = back[i][chosen_idx[i]]

        # 4) 组装每个多候选组的平滑推荐与可解释理由
        optimal_map = {}
        for i in range(m):
            item, pk_row, pk_p = priced_entries[i]
            gid = item['id']
            if len(group_rows_by_id[gid]) < 2:
                continue
            st = states_per_w[i][chosen_idx[i]]
            opt_rid, opt_p, opt_nc, opt_raw_c, opt_bundle, _opt_out, _opt_pk, opt_row = st
            pk_nc = _norm_color(pk_row.get('颜色'))
            pk_bundle = 1 if (pk_row.get('是否套装') or '').strip() == '是' else 0
            # 计算邻周平滑基线供理由说明
            neigh = []
            if i > 0:
                neigh.append(states_per_w[i - 1][chosen_idx[i - 1]][1])
            if i + 1 < m:
                neigh.append(states_per_w[i + 1][chosen_idx[i + 1]][1])
            n_base = V.median(neigh) if neigh else ref_med
            if pk_bundle and not opt_bundle:
                reason = '优先裸机（避开套装价）'
            elif abs(opt_p - pk_p) <= 1e-6:
                reason = '颜色连贯优先（同价锁定主色轨道）'
            elif n_base and pk_p < n_base * (1.0 - mom_lim):
                reason = '平滑防骤降（避开低价偏离）'
            elif n_base and pk_p > n_base * (1.0 + mom_lim):
                reason = '平滑防骤升（避开高价尖峰）'
            elif color_divergent and opt_nc and pk_nc and opt_nc != pk_nc:
                reason = '颜色连贯优先（避免同款异色交替）'
            elif opt_nc and pk_nc and opt_nc != pk_nc:
                reason = '平滑曲线 + 颜色连贯'
            else:
                reason = '邻周价格更平滑'
            optimal_map[gid] = (opt_rid, opt_p, opt_nc, opt_raw_c, opt_bundle, opt_row, reason)

        return optimal_map, color_divergent

    def _build_adjudication_index(self):
        with self.lock:
            if self._adj_cache is not None:
                return self._adj_cache
            rows = self.tables.get('价格主表') or []
            ref_by_bm = self._model_ref_price_map()
            # 一次计算同时填充全量缓存与过滤缓存：默认静默「非最新周且单候选」异常，同时保留静默条数统计供 UI 提示
            all_raw_issues = self.clean_issues(include_historical_single=True)
            issues = self.clean_issues(include_historical_single=False)
            issues_by_row = defaultdict(list)
            raw_issues_by_row = defaultdict(list)
            gap_issues = []
            for iss in all_raw_issues:
                for rid in iss.get('rowIds') or ():
                    raw_issues_by_row[rid].append(iss)
            for iss in issues:
                if iss['kind'] == 'gap':
                    gap_issues.append(iss)
                for rid in iss.get('rowIds') or ():
                    issues_by_row[rid].append(iss)

            latest_week_by_cc = {}
            for r in rows:
                cc_r = (r.get('国家编码') or '').strip()
                w_r = (r.get('周') or '').strip()
                if cc_r and w_r and w_r > latest_week_by_cc.get(cc_r, ''):
                    latest_week_by_cc[cc_r] = w_r

            country_names = {}
            for r in self.tables.get('国家默认平台') or ():
                cc = (r.get('国家编码') or '').strip()
                nm = (r.get('国家名') or '').strip()
                if cc and nm:
                    country_names[cc] = nm

            marketing_names = {}
            for r in self.tables.get('产品树') or ():
                mk = (r.get('传播名') or '').strip()
                if mk:
                    key = ((r.get('产业') or '').strip(), (r.get('品牌') or '').strip(), (r.get('型号') or '').strip())
                    marketing_names.setdefault(key, mk)

            by_group = defaultdict(list)
            by_series = defaultdict(list)
            by_week_sku = defaultdict(list)
            industry_by_ser = {}
            for r in rows:
                gk = candidate_group_key_of(r)
                by_group[gk].append(r)
                sk = gk[1:]
                by_series[sk].append(r)
                wk_sku = (gk[1], gk[0], *gk[3:])
                by_week_sku[wk_sku].append(r)
                ind = (r.get('产业') or '').strip()
                if ind:
                    industry_by_ser.setdefault((gk[1], gk[2], gk[3], gk[4]), ind)

            groups_by_id = {}
            group_rows_by_id = {}
            group_series_key = {}
            group_week_sku_key = {}
            implausibly_low_by_gid = {}
            picked_by_gid = {}
            fallback_base_by_gid = {}
            all_items = []
            multi_groups = 0
            spread_groups = 0
            same_price_groups = 0
            adopted_groups = 0
            suppressed_historical_single = 0

            # 预计算每条序列与每个取价组的基准参考（周边正常周中位 / 同周它平台中位 / 同款同配置中位）
            series_med_by_sk = {}
            series_picked_by_week = defaultdict(dict)
            peer_picked_by_wk_sku = defaultdict(dict)
            model_picked_prices = defaultdict(list)
            for sk, s_rows in by_series.items():
                s_prices = [p for r in s_rows if (p := self._local_price(r)) is not None and p > 0]
                s_med = V.median(s_prices) if s_prices else None
                series_med_by_sk[sk] = s_med
                cc_s, pf_s, br_s, mo_s = sk[0], sk[1], sk[2], sk[3]
                ref_s = self._lookup_ref_usd(ref_by_bm, sk[-1], br_s, mo_s)
                by_w_s = defaultdict(list)
                for r in s_rows:
                    w = (r.get('周') or '').strip()
                    if w and self._local_price(r) is not None:
                        by_w_s[w].append(r)
                for w, wrs in by_w_s.items():
                    pk = self._pick_week_row(wrs, median_deal=s_med, ref_price_usd=ref_s)
                    pk_p = self._local_price(pk) if pk else None
                    if pk and pk_p is not None and pk_p > 0:
                        series_picked_by_week[sk][w] = pk_p
                        peer_picked_by_wk_sku[(cc_s, w, *sk[2:])][pf_s] = pk_p
                        mk_cfg = _history_spec_key(pk)
                        model_picked_prices[mk_cfg].append((w, pf_s, pk_p))

            cfg = self._clean_config
            outlier_f = float(cfg.get('outlier_factor', 1.8) or 1.8)
            mom_lim = float(cfg.get('mom_ratio', 0.20) or 0.20)

            for gk, g_rows in by_group.items():
                gid = hashlib.sha1(json.dumps(list(gk), ensure_ascii=False).encode('utf-8')).hexdigest()[:12]
                week, cc, platform, brand, model = gk[0], gk[1], gk[2], gk[3], gk[4]
                c1, c2, c3, c4, c5 = gk[5], gk[6], gk[7], gk[8], gk[9]
                first = g_rows[0]
                industry = (first.get('产业') or '').strip()
                currency = (first.get('币种') or '').strip()
                country_name = country_names.get(cc) or (first.get('国家名') or '').strip() or cc
                has_mk = (industry, brand, model) in marketing_names
                display_name = marketing_names.get((industry, brand, model)) or model
                config = ' · '.join(x for x in (c1, c2, c3, c4, c5) if x)

                prices = [p for r in g_rows if (p := self._local_price(r)) is not None and p > 0]
                min_p = min(prices) if prices else None
                max_p = max(prices) if prices else None
                is_multi = len(prices) >= 2
                is_same_price = is_multi and min_p is not None and max_p is not None and abs(max_p - min_p) < 1e-6
                has_spread = is_multi and min_p is not None and max_p is not None and (max_p - min_p) > 1e-6
                spread_pct = round(((max_p - min_p) / min_p) * 100.0, 1) if (has_spread and min_p and min_p > 0) else 0.0

                if is_multi:
                    multi_groups += 1
                if has_spread:
                    spread_groups += 1
                if is_same_price:
                    same_price_groups += 1

                adopted_row = next((r for r in g_rows if (r.get('采信') or '').strip() == '是'), None)
                has_adopted = adopted_row is not None
                if has_adopted:
                    adopted_groups += 1

                sk = gk[1:]
                med = series_med_by_sk.get(sk)
                ref_usd = self._lookup_ref_usd(ref_by_bm, industry, brand, model)
                actual_picked = self._pick_week_row(g_rows, median_deal=med, ref_price_usd=ref_usd)
                rule_picked = self._pick_week_row([{**r, '采信': ''} for r in g_rows], median_deal=med, ref_price_usd=ref_usd)

                is_latest_week = bool(week and week == latest_week_by_cc.get(cc, ''))
                is_historical_single = (not is_latest_week) and (len(prices) < 2)

                seen_kinds = []
                seen_labels = []
                group_issues = []
                seen_issue_ids = set()
                if is_historical_single:
                    # 非最新周且仅单候选：无法切换候选也无补采可能，直接静默异常（不入异常队列），只做统计提示
                    has_raw_iss = any(raw_issues_by_row.get((r.get('行ID') or '').strip()) for r in g_rows)
                    if has_raw_iss:
                        suppressed_historical_single += 1
                else:
                    for r in g_rows:
                        rid = (r.get('行ID') or '').strip()
                        for iss in issues_by_row.get(rid, ()):
                            if iss['id'] not in seen_issue_ids:
                                seen_issue_ids.add(iss['id'])
                                group_issues.append(iss)
                            if iss['kind'] not in seen_kinds:
                                seen_kinds.append(iss['kind'])
                                seen_labels.append(CLEAN_KINDS.get(iss['kind'], iss['kindLabel']))

                # 计算超低脏价集合与正常替代候选（供「全选可切正常项 / 批量切至正常候选」）
                implausibly_low_ids = set()
                for r in g_rows:
                    rid = (r.get('行ID') or '').strip()
                    rp = self._local_price(r)
                    if rid and rp is not None and rp > 0 and self._implausibly_low(r, rp, median_deal=med, ref_price_usd=ref_usd):
                        implausibly_low_ids.add(rid)

                # 初始周边参考（随后按同序列全局 DP 去污染后重算正常基线与正常替代候选）
                w_picked_map = series_picked_by_week.get(sk, {})
                sorted_ws = sorted(w_picked_map)
                before_ws = [w for w in sorted_ws if w < week]
                after_ws = [w for w in sorted_ws if w > week]
                neighbor_vals = [w_picked_map[w] for w in (before_ws[-2:] + after_ws[:2])]

                wk_sku = (cc, week, *gk[3:])
                peer_vals = [p for pf_k, p in peer_picked_by_wk_sku.get(wk_sku, {}).items() if pf_k != platform]
                mk_cfg = _history_spec_key(first)
                other_model_vals = [p for w_k, pf_k, p in model_picked_prices.get(mk_cfg, ()) if not (w_k == week and pf_k == platform)]

                fallback_base = None
                if peer_vals:
                    fallback_base = V.median(peer_vals)
                elif len(other_model_vals) >= 2:
                    fallback_base = V.median(other_model_vals)
                elif med:
                    fallback_base = med

                baseline = V.median(neighbor_vals) if neighbor_vals else fallback_base

                picked_id = (actual_picked.get('行ID') or '') if actual_picked else ''
                picked_p = self._local_price(actual_picked) if actual_picked else None
                mom_delta_pct = (
                    round(((picked_p / baseline) - 1.0) * 100.0, 1)
                    if (picked_p is not None and picked_p > 0 and baseline is not None and baseline > 0)
                    else None
                )
                is_v_spike = False
                if picked_p and before_ws and after_ws:
                    p_prev = w_picked_map.get(before_ws[-1])
                    p_next = w_picked_map.get(after_ws[0])
                    if p_prev and p_next and p_prev > 0 and p_next > 0:
                        if abs(p_next / p_prev - 1.0) <= mom_lim and abs(picked_p / p_prev - 1.0) > mom_lim and abs(picked_p / p_next - 1.0) > mom_lim:
                            is_v_spike = True
                obvious_mom = bool(
                    ('mom' in seen_kinds or 'outlier' in seen_kinds)
                    and (
                        is_v_spike
                        or (mom_delta_pct is not None and abs(mom_delta_pct) >= max(35.0, mom_lim * 150.0))
                    )
                )

                item = {
                    'id': gid,
                    'week': week,
                    'cc': cc,
                    'countryName': country_name,
                    'industry': industry,
                    'brand': brand,
                    'model': model,
                    'displayName': display_name,
                    'hasMarketingName': has_mk,
                    'config': config,
                    'platform': platform,
                    'currency': currency,
                    'candidateCount': len(g_rows),
                    'pricedCount': len(prices),
                    'minPrice': min_p,
                    'maxPrice': max_p,
                    'spreadPct': spread_pct,
                    'isMulti': is_multi,
                    'isSamePrice': is_same_price,
                    'hasSpread': has_spread,
                    'hasAdopted': has_adopted,
                    'hasConfirmedNote': _has_confirmed_adjudication_note(g_rows),
                    'adoptedRowId': (adopted_row.get('行ID') or '') if adopted_row else '',
                    'pickedRowId': picked_id,
                    'rulePickedRowId': (rule_picked.get('行ID') or '') if rule_picked else '',
                    'normalCandidateRowId': '',
                    'normalCandidatePrice': None,
                    'normalCandidateLabel': '',
                    'smoothOptimalRowId': '',
                    'smoothCandidateRowId': '',
                    'smoothCandidatePrice': None,
                    'smoothCandidateColor': '',
                    'smoothCandidateReason': '',
                    'colorDivergent': False,
                    'isLatestWeek': is_latest_week,
                    'isHistoricalSingle': is_historical_single,
                    'baselinePrice': round(baseline, 2) if (baseline and baseline > 0) else None,
                    'momDeltaPct': mom_delta_pct,
                    'obviousMomOutlier': obvious_mom,
                    'anomalyKinds': seen_kinds,
                    'anomalyLabels': seen_labels,
                    'groupFilters': {col: val for col, val in zip(CANDIDATE_GROUP_COLS, gk)},
                }
                all_items.append(item)
                groups_by_id[gid] = (item, group_issues, med, implausibly_low_ids)
                group_rows_by_id[gid] = g_rows
                group_series_key[gid] = sk
                group_week_sku_key[gid] = wk_sku
                implausibly_low_by_gid[gid] = implausibly_low_ids
                picked_by_gid[gid] = (actual_picked, picked_p)
                fallback_base_by_gid[gid] = fallback_base

            # 同国家×币种×型号×配置1-5 历史中位（与 clean_issues 极值口径完全一致）
            outlier_med_by_mk = {
                mk: V.median([p for _, _, p in vals])
                for mk, vals in model_picked_prices.items()
                if vals
            }
            series_items = defaultdict(list)
            for item in all_items:
                gid = item['id']
                pk_row, pk_p = picked_by_gid[gid]
                if pk_row is not None and pk_p is not None and pk_p > 0:
                    series_items[group_series_key[gid]].append((item, pk_row, pk_p))

            for entries in series_items.values():
                entries.sort(key=lambda t: t[0]['week'])
                mk_s = _history_spec_key(entries[0][1])
                out_med = outlier_med_by_mk.get(mk_s)
                solved = self._solve_series_normal_candidates(
                    entries, group_rows_by_id, implausibly_low_by_gid, out_med, outlier_f, mom_lim,
                )
                if solved:
                    clean_p_by_w = {
                        it['week']: (solved[it['id']][1] if it['id'] in solved else pk_p)
                        for it, _, pk_p in entries
                    }
                    sorted_cws = sorted(clean_p_by_w)
                    for it, _, _ in entries:
                        gid = it['id']
                        w = it['week']
                        bws = [wk for wk in sorted_cws if wk < w][-2:]
                        aws = [wk for wk in sorted_cws if wk > w][:2]
                        c_neighbors = [clean_p_by_w[wk] for wk in (bws + aws)]
                        new_base = V.median(c_neighbors) if c_neighbors else fallback_base_by_gid.get(gid)
                        if new_base and new_base > 0:
                            it['baselinePrice'] = round(new_base, 2)
                            pk_cur = picked_by_gid.get(gid, (None, None))[1]
                            if pk_cur and pk_cur > 0:
                                delta_new = round(((pk_cur / new_base) - 1.0) * 100.0, 1)
                                it['momDeltaPct'] = delta_new
                                if ('mom' in it['anomalyKinds'] or 'outlier' in it['anomalyKinds']) and abs(delta_new) >= max(35.0, mom_lim * 150.0):
                                    it['obviousMomOutlier'] = True
                        ch = solved.get(gid)
                        if ch is not None:
                            norm_rid, norm_price, _, _, _, _, norm_row = ch
                            it['normalCandidateRowId'] = norm_rid
                            it['normalCandidatePrice'] = norm_price
                            it['normalCandidateLabel'] = (
                                (norm_row.get('颜色') or '').strip()
                                or (norm_row.get('店铺') or '').strip()
                                or (norm_row.get('版本说明') or '').strip()
                                or norm_rid
                            )

                # 全局颜色连贯 + 双向平滑路径求解（覆盖所有多候选周，与店铺无关）
                smooth_map, is_color_div = self._solve_series_smooth_coherent(
                    entries, group_rows_by_id, implausibly_low_by_gid, out_med, outlier_f, mom_lim,
                )
                if smooth_map or is_color_div:
                    for it, pk_row, pk_p in entries:
                        gid = it['id']
                        it['colorDivergent'] = bool(is_color_div)
                        sm = smooth_map.get(gid)
                        if sm is None:
                            continue
                        opt_rid, opt_p, opt_nc, opt_raw_c, opt_bundle, _opt_row, sm_reason = sm
                        it['smoothOptimalRowId'] = opt_rid
                        pk_id = it['pickedRowId']
                        pk_nc = _norm_color(pk_row.get('颜色'))
                        pk_bundle = 1 if (pk_row.get('是否套装') or '').strip() == '是' else 0
                        # 仅当切换会实际改善成交价、裸机状态或颜色分化轨道时，计为待切换平滑候选（同色同价换店不打扰）
                        meaningful_change = (
                            opt_rid != pk_id
                            and (
                                abs(opt_p - pk_p) > 1e-6
                                or opt_bundle != pk_bundle
                                or (is_color_div and opt_nc and pk_nc and opt_nc != pk_nc)
                            )
                        )
                        if meaningful_change:
                            it['smoothCandidateRowId'] = opt_rid
                            it['smoothCandidatePrice'] = opt_p
                            it['smoothCandidateColor'] = opt_raw_c
                            it['smoothCandidateReason'] = sm_reason

            gids_by_sk = defaultdict(list)
            for gid_k, sk_k in group_series_key.items():
                gids_by_sk[sk_k].append(gid_k)
            series_id_by_sk = {}
            series_gids_by_id = {}
            for sk_k, gids_list in gids_by_sk.items():
                sid = self._series_id_of(sk_k)
                series_id_by_sk[sk_k] = sid
                series_gids_by_id[sid] = (sk_k, gids_list)

            stats = {
                'totalRows': len(rows),
                'totalGroups': len(all_items),
                'multiGroups': multi_groups,
                'spreadGroups': spread_groups,
                'samePriceGroups': same_price_groups,
                'adoptedGroups': adopted_groups,
                'gapIssues': len(gap_issues),
                'suppressedHistoricalSingle': suppressed_historical_single,
            }
            self._adj_cache = {
                'stats': stats,
                'items': all_items,
                'gap_issues': gap_issues,
                'industry_by_ser': industry_by_ser,
                'groups_by_id': groups_by_id,
                'group_rows_by_id': group_rows_by_id,
                'group_series_key': group_series_key,
                'group_week_sku_key': group_week_sku_key,
                'series_id_by_sk': series_id_by_sk,
                'series_gids_by_id': series_gids_by_id,
                'by_series': by_series,
                'by_week_sku': by_week_sku,
            }
            return self._adj_cache

    def adjudication_queue(self, queue='spread', cc='', industry='', brand='', model='', platform='', q='',
                           offset=0, limit=50, only_obvious=False):
        with self.lock:
            idx = self._build_adjudication_index()
            needle = (q or '').strip().lower()

            def match_scope(it):
                if cc and it['cc'] != cc:
                    return False
                if industry and it['industry'] != industry:
                    return False
                if brand and it['brand'] != brand:
                    return False
                if model and it['model'] != model:
                    return False
                if platform and it['platform'] != platform:
                    return False
                if needle:
                    hay = f"{it['week']} {it['countryName']} {it['cc']} {it['platform']} {it['brand']} {it['model']} {it['displayName']} {it['config']}".lower()
                    if needle not in hay:
                        return False
                return True

            # 缺周计数跟随国家 / 产业 / 平台 / 品牌 / 型号 / 搜索条件
            ind_lookup = idx['industry_by_ser']
            def match_gap(iss):
                ser = iss.get('series') or {}
                iss_cc = ser.get('国家编码') or (iss['key'][0] if iss['key'] else '')
                iss_pf = ser.get('平台') or (iss['key'][1] if len(iss['key']) > 1 else '')
                iss_brand = ser.get('品牌') or (iss['key'][2] if len(iss['key']) > 2 else '')
                iss_model = ser.get('型号') or (iss['key'][3] if len(iss['key']) > 3 else '')
                if cc and iss_cc != cc:
                    return False
                iss_ind = iss.get('industry') or ind_lookup.get((iss_cc, iss_pf, iss_brand, iss_model))
                if industry and iss_ind != industry:
                    return False
                if platform and iss_pf != platform:
                    return False
                if brand and iss_brand != brand:
                    return False
                if model and iss_model != model:
                    return False
                if needle:
                    hay = f"{' '.join(iss.get('key') or ())} {iss.get('detail') or ''}".lower()
                    if needle not in hay:
                        return False
                return True

            scoped = [it for it in idx['items'] if match_scope(it)]
            q_counts = {
                'spread': 0,
                'same_price': 0,
                'mom': 0,
                'cross_platform': 0,
                'outlier': 0,
                'rrp_ratio': 0,
                'single_week': 0,
                'version_diff': 0,
                'gap': sum(1 for iss in idx['gap_issues'] if match_gap(iss)),
            }
            for it in scoped:
                if it['hasSpread']:
                    q_counts['spread'] += 1
                elif it['isSamePrice']:
                    q_counts['same_price'] += 1
                for k in it['anomalyKinds']:
                    if k in q_counts:
                        q_counts[k] += 1

            if queue == 'spread':
                picked = [it for it in scoped if it['hasSpread']]
                picked.sort(key=lambda it: (-it['spreadPct'], -int(re.sub(r'\D', '', it['week']) or 0), it['id']))
            elif queue == 'same_price':
                picked = [it for it in scoped if it['isSamePrice']]
                picked.sort(key=lambda it: (-int(re.sub(r'\D', '', it['week']) or 0), -it['candidateCount'], it['id']))
            elif queue in ('mom', 'cross_platform', 'outlier', 'rrp_ratio', 'single_week', 'version_diff'):
                picked = [it for it in scoped if queue in it['anomalyKinds']]
                picked.sort(key=lambda it: (
                    0 if it.get('obviousMomOutlier') else 1,
                    -abs(it.get('momDeltaPct') or 0.0) if queue == 'mom' else -it['spreadPct'],
                    -it['spreadPct'],
                    -int(re.sub(r'\D', '', it['week']) or 0),
                    it['id'],
                ))
            elif queue == 'gap':
                picked = []
            else:
                raise ValueError(f'未知的队列类型：{queue}')

            obvious_mom_ids = [it['id'] for it in picked if it.get('obviousMomOutlier')]
            if only_obvious and queue in ('mom', 'outlier'):
                picked = [it for it in picked if it.get('obviousMomOutlier')]

            switchable_ids = [
                it['id'] for it in picked
                if it.get('normalCandidateRowId')
                and not (it.get('hasAdopted') and it.get('adoptedRowId') == it.get('normalCandidateRowId'))
            ]

            total = len(picked)
            offset = max(0, offset)
            page = picked[offset:] if limit is None else picked[offset:offset + max(0, limit)]
            return {
                'stats': idx['stats'],
                'queueCounts': q_counts,
                'queue': queue,
                'total': total,
                'switchableTotal': len(switchable_ids),
                'switchableGroupIds': switchable_ids,
                'obviousMomTotal': len(obvious_mom_ids),
                'items': page,
                'tablesVersion': self.tables_version(),
            }

    def adjudication_detail(self, group_id):
        with self.lock:
            idx = self._build_adjudication_index()
            entry = idx['groups_by_id'].get(group_id)
            if entry is None:
                raise KeyError(group_id)
            item, group_issues, med, implausibly_low_ids = entry
            g_rows = self._sort_candidate_rows(idx['group_rows_by_id'][group_id])
            return self._build_adjudication_detail_locked(idx, group_id, item, group_issues, med, g_rows, implausibly_low_ids)

    def adjudication_batch_switch_normal(self, group_ids, operator='system', expected_version=None):
        """将选中取价组原子切换并采信各自最接近周边正常周基线的正常候选。"""
        with self._publish_lock:
            return self._adjudication_batch_switch_normal_locked(group_ids, operator=operator, expected_version=expected_version)

    def _adjudication_batch_switch_normal_locked(self, group_ids, operator='system', expected_version=None):
        with self.lock:
            self._check_expected_version_locked(expected_version)
            idx = self._build_adjudication_index()
            unique_ids = []
            seen_gids = set()
            for g in (group_ids or ()):
                gs = str(g or '').strip()
                if gs and gs not in seen_gids:
                    seen_gids.add(gs)
                    unique_ids.append(gs)

            patch_by_rid = {}
            restore_by_rid = {}
            switched_gids = []
            already_normal = 0
            no_normal = 0

            for gid in unique_ids:
                entry = idx['groups_by_id'].get(gid)
                if entry is None:
                    no_normal += 1
                    continue
                item = entry[0]
                target_rid = (item.get('normalCandidateRowId') or '').strip()
                if not target_rid:
                    no_normal += 1
                    continue
                if item.get('hasAdopted') and item.get('adoptedRowId') == target_rid:
                    already_normal += 1
                    continue
                g_rows = idx['group_rows_by_id'].get(gid) or ()
                target_row = next((r for r in g_rows if (r.get('行ID') or '').strip() == target_rid), None)
                if target_row is None:
                    no_normal += 1
                    continue
                switched_gids.append(gid)
                for r in g_rows:
                    rid = (r.get('行ID') or '').strip()
                    if not rid:
                        continue
                    cur_trust = (r.get('采信') or '').strip()
                    if rid == target_rid:
                        if cur_trust != '是':
                            restore_by_rid.setdefault(rid, {'行ID': rid, '采信': cur_trust})
                            patch_by_rid[rid] = {'行ID': rid, '采信': '是'}
                    elif cur_trust == '是':
                        restore_by_rid.setdefault(rid, {'行ID': rid, '采信': cur_trust})
                        patch_by_rid[rid] = {'行ID': rid, '采信': ''}

            upserts = [(i + 1, row) for i, row in enumerate(patch_by_rid.values())]
            if not upserts:
                return {
                    'ok': True,
                    'switched': 0,
                    'alreadyNormal': already_normal,
                    'noNormalCandidate': no_normal,
                    'switchedGroupIds': [],
                    'restoreRows': [],
                    'backupId': None,
                    'tablesVersion': self.tables_version(),
                }
            out = self.apply(
                '价格主表',
                upserts,
                reason=f'批量切至正常候选-{len(switched_gids)}组',
                operator=operator,
                expected_version=expected_version,
                patch=True,
            )
            return {
                'ok': True,
                'switched': len(switched_gids),
                'alreadyNormal': already_normal,
                'noNormalCandidate': no_normal,
                'switchedGroupIds': switched_gids,
                'restoreRows': list(restore_by_rid.values()),
                'backupId': out.get('backupId'),
                'tablesVersion': self.tables_version(),
                'packError': out.get('packError'),
            }

    def adjudication_smooth_preview(self, cc='', industry='', brand='', model='', platform='', q='', limit=120):
        """预览「一键最平滑 + 颜色连贯自动采信」在当前筛选范围内的全部拟调整取价组（不写盘）。"""
        with self.lock:
            idx = self._build_adjudication_index()
            needle = (q or '').strip().lower()
            scoped_multi = []
            for it in idx['items']:
                if not it['isMulti']:
                    continue
                if cc and it['cc'] != cc:
                    continue
                if industry and it['industry'] != industry:
                    continue
                if brand and it['brand'] != brand:
                    continue
                if model and it['model'] != model:
                    continue
                if platform and it['platform'] != platform:
                    continue
                if needle:
                    hay = f"{it['week']} {it['countryName']} {it['cc']} {it['platform']} {it['brand']} {it['model']} {it['displayName']} {it['config']}".lower()
                    if needle not in hay:
                        continue
                scoped_multi.append(it)

            changes = []
            color_div_groups = 0
            for it in scoped_multi:
                if it.get('colorDivergent'):
                    color_div_groups += 1
                sm_rid = (it.get('smoothCandidateRowId') or '').strip()
                if not sm_rid:
                    continue
                g_rows = idx['group_rows_by_id'].get(it['id']) or ()
                cur_row = next((r for r in g_rows if (r.get('行ID') or '').strip() == it['pickedRowId']), None)
                cur_p = self._local_price(cur_row) if cur_row else None
                cur_c = (cur_row.get('颜色') or '').strip() if cur_row else ''
                sm_p = it.get('smoothCandidatePrice')
                delta_pct = (
                    round(((sm_p / cur_p) - 1.0) * 100.0, 1)
                    if (cur_p and cur_p > 0 and sm_p and sm_p > 0)
                    else None
                )
                changes.append({
                    'groupId': it['id'],
                    'week': it['week'],
                    'cc': it['cc'],
                    'countryName': it['countryName'],
                    'industry': it['industry'],
                    'brand': it['brand'],
                    'model': it['model'],
                    'displayName': it['displayName'],
                    'config': it['config'],
                    'platform': it['platform'],
                    'currency': it['currency'],
                    'currentRowId': it['pickedRowId'],
                    'currentPrice': cur_p,
                    'currentColor': cur_c,
                    'smoothRowId': sm_rid,
                    'smoothPrice': sm_p,
                    'smoothColor': it.get('smoothCandidateColor') or '',
                    'baselinePrice': it.get('baselinePrice'),
                    'deltaPct': delta_pct,
                    'reason': it.get('smoothCandidateReason') or '邻周价格更平滑',
                    'colorDivergent': bool(it.get('colorDivergent')),
                    'anomalyLabels': list(it.get('anomalyLabels') or ()),
                })

            changes.sort(key=lambda x: (
                0 if x['colorDivergent'] else 1,
                -abs(x['deltaPct'] or 0.0),
                -int(re.sub(r'\D', '', x['week']) or 0),
                x['groupId'],
            ))
            cap = max(1, min(int(limit or 120), 500))
            return {
                'totalMultiGroups': len(scoped_multi),
                'willChangeCount': len(changes),
                'alreadySmoothCount': max(0, len(scoped_multi) - len(changes)),
                'colorDivergentCount': color_div_groups,
                'colorDivergentChangeCount': sum(1 for x in changes if x['colorDivergent']),
                'suppressedHistoricalSingle': idx['stats'].get('suppressedHistoricalSingle', 0),
                'groupIds': [x['groupId'] for x in changes],
                'previewItems': changes[:cap],
                'tablesVersion': self.tables_version(),
            }

    def adjudication_batch_adopt(self, group_ids, strategy='smooth_coherent', operator='system', expected_version=None, note=''):
        """按策略批量采信所选取价组（支持：smooth_coherent 最平滑+颜色连贯 / normal_first 优先正常候选 / latest_date 最新采集日期 / median_closest 最接近中位或邻周基线 / rule_lowest 默认规则价）。"""
        valid_strategies = ('smooth_coherent', 'normal_first', 'latest_date', 'median_closest', 'rule_lowest')
        if strategy not in valid_strategies:
            raise ValueError(f'不支持的批量采信策略：{strategy}（可选 {", ".join(valid_strategies)}）')
        with self._publish_lock:
            return self._adjudication_batch_adopt_locked(
                group_ids, strategy=strategy, operator=operator, expected_version=expected_version, note=note,
            )

    def _adjudication_batch_adopt_locked(self, group_ids, strategy='smooth_coherent', operator='system', expected_version=None, note=''):
        with self.lock:
            self._check_expected_version_locked(expected_version)
            idx = self._build_adjudication_index()
            unique_ids = []
            seen_gids = set()
            for g in (group_ids or ()):
                gs = str(g or '').strip()
                if gs and gs not in seen_gids:
                    seen_gids.add(gs)
                    unique_ids.append(gs)

            note_str = str(note or '').strip()
            patch_by_rid = {}
            restore_by_rid = {}
            adopted_gids = []
            switched_normal = 0
            already_adopted = 0
            skipped = 0

            for gid in unique_ids:
                entry = idx['groups_by_id'].get(gid)
                if entry is None:
                    skipped += 1
                    continue
                item, _, _, implausibly_low_ids = entry
                g_rows = idx['group_rows_by_id'].get(gid) or ()
                low_set = set(implausibly_low_ids or ())
                valid_cands = [
                    r for r in g_rows
                    if (r.get('行ID') or '').strip()
                    and (r.get('行ID') or '').strip() not in low_set
                    and (self._local_price(r) or 0) > 0
                ]
                bare_cands = [r for r in valid_cands if (r.get('是否套装') or '').strip() != '是']
                pool = bare_cands or valid_cands
                if not pool:
                    skipped += 1
                    continue

                target_rid = ''
                used_normal = False
                if strategy == 'smooth_coherent':
                    sm_rid = (item.get('smoothOptimalRowId') or item.get('smoothCandidateRowId') or '').strip()
                    if sm_rid and any((r.get('行ID') or '').strip() == sm_rid for r in g_rows):
                        target_rid = sm_rid
                        used_normal = bool(item.get('smoothCandidateRowId'))
                    else:
                        norm_rid = (item.get('normalCandidateRowId') or '').strip()
                        if norm_rid and any((r.get('行ID') or '').strip() == norm_rid for r in g_rows):
                            target_rid = norm_rid
                            used_normal = True
                        else:
                            target_rid = (item.get('rulePickedRowId') or item.get('pickedRowId') or '').strip()
                elif strategy == 'normal_first':
                    norm_rid = (item.get('normalCandidateRowId') or '').strip()
                    if norm_rid and any((r.get('行ID') or '').strip() == norm_rid for r in g_rows):
                        target_rid = norm_rid
                        used_normal = True
                    else:
                        target_rid = (item.get('rulePickedRowId') or item.get('pickedRowId') or '').strip()
                elif strategy == 'rule_lowest':
                    target_rid = (item.get('rulePickedRowId') or item.get('pickedRowId') or '').strip()
                elif strategy == 'latest_date':
                    best = max(
                        pool,
                        key=lambda r: (
                            (r.get('采集日期') or '')[:10],
                            -(self._local_price(r) or 0.0),
                            -self._row_id_sort_key(r.get('行ID'))[1],
                        ),
                    )
                    target_rid = (best.get('行ID') or '').strip()
                elif strategy == 'median_closest':
                    ref_p = item.get('baselinePrice')
                    if not (ref_p and ref_p > 0):
                        ref_p = V.median([self._local_price(r) for r in pool])
                    best = min(
                        pool,
                        key=lambda r: (
                            abs((self._local_price(r) or 0.0) - (ref_p or 0.0)),
                            (self._local_price(r) or 0.0),
                            self._row_id_sort_key(r.get('行ID')),
                        ),
                    )
                    target_rid = (best.get('行ID') or '').strip()

                if not target_rid or not any((r.get('行ID') or '').strip() == target_rid for r in g_rows):
                    target_rid = (pool[0].get('行ID') or '').strip()
                if not target_rid:
                    skipped += 1
                    continue
                target_row_cur = next((r for r in g_rows if (r.get('行ID') or '').strip() == target_rid), None)
                cur_note = (target_row_cur.get('版本说明') or '').strip() if target_row_cur else ''
                if item.get('hasAdopted') and item.get('adoptedRowId') == target_rid and (not note_str or cur_note == note_str):
                    already_adopted += 1
                    continue

                adopted_gids.append(gid)
                if used_normal:
                    switched_normal += 1
                for r in g_rows:
                    rid = (r.get('行ID') or '').strip()
                    if not rid:
                        continue
                    cur_trust = (r.get('采信') or '').strip()
                    if rid == target_rid:
                        if note_str and (r.get('版本说明') or '').strip() != note_str:
                            restore_by_rid.setdefault(rid, {'行ID': rid, '采信': cur_trust, '版本说明': (r.get('版本说明') or '').strip()})
                            patch_by_rid[rid] = {'行ID': rid, '采信': '是', '版本说明': note_str}
                        elif cur_trust != '是':
                            restore_by_rid.setdefault(rid, {'行ID': rid, '采信': cur_trust})
                            patch_by_rid[rid] = {'行ID': rid, '采信': '是'}
                    elif cur_trust == '是':
                        restore_by_rid.setdefault(rid, {'行ID': rid, '采信': cur_trust})
                        patch_by_rid[rid] = {'行ID': rid, '采信': ''}

            upserts = [(i + 1, row) for i, row in enumerate(patch_by_rid.values())]
            if not upserts:
                return {
                    'ok': True,
                    'adopted': 0,
                    'switchedNormal': 0,
                    'alreadyAdopted': already_adopted,
                    'skipped': skipped,
                    'adoptedGroupIds': [],
                    'restoreRows': [],
                    'backupId': None,
                    'tablesVersion': self.tables_version(),
                }
            strategy_zh = {
                'smooth_coherent': '最平滑+颜色连贯',
                'normal_first': '优先正常候选',
                'latest_date': '最新采集日期',
                'median_closest': '最接近基线中位',
                'rule_lowest': '默认规则价',
            }[strategy]
            out = self.apply(
                '价格主表',
                upserts,
                reason=f'批量采信({strategy_zh})-{len(adopted_gids)}组',
                operator=operator,
                expected_version=expected_version,
                patch=True,
            )
            return {
                'ok': True,
                'adopted': len(adopted_gids),
                'switchedNormal': switched_normal,
                'alreadyAdopted': already_adopted,
                'skipped': skipped,
                'adoptedGroupIds': adopted_gids,
                'restoreRows': list(restore_by_rid.values()),
                'backupId': out.get('backupId'),
                'tablesVersion': self.tables_version(),
                'packError': out.get('packError'),
            }

    @staticmethod
    def _series_id_of(sk):
        raw = '|'.join(str(x or '') for x in (sk or ()))
        return hashlib.sha1(raw.encode('utf-8')).hexdigest()[:14]

    def adjudication_products(self, queue='all', cc='', industry='', brand='', model='', platform='', q='',
                              offset=0, limit=100):
        """按「国家 × 产品（规格 × 平台）」聚合待清洗队列，供一屏整品采信工作台使用。"""
        with self.lock:
            idx = self._build_adjudication_index()
            needle = (q or '').strip().lower()

            by_sk = {}
            for it in idx['items']:
                if cc and it['cc'] != cc:
                    continue
                if industry and it['industry'] != industry:
                    continue
                if brand and it['brand'] != brand:
                    continue
                if model and it['model'] != model:
                    continue
                if platform and it['platform'] != platform:
                    continue
                if needle:
                    hay = f"{it['countryName']} {it['cc']} {it['platform']} {it['brand']} {it['model']} {it['displayName']} {it['config']}".lower()
                    if needle not in hay:
                        continue
                sk = idx['group_series_key'].get(it['id'])
                if sk is None:
                    continue
                rec = by_sk.setdefault(sk, {
                    'sk': sk,
                    'items': [],
                    'pending': [],
                    'outlierWeeks': 0,
                    'momWeeks': 0,
                    'spreadWeeks': 0,
                    'adoptedWeeks': 0,
                    'colorDivergent': False,
                    'maxSpreadPct': 0.0,
                    'trackCounter': Counter(),
                })
                rec['items'].append(it)
                is_confirmed = bool(it['hasAdopted'] or it.get('hasConfirmedNote'))
                if is_confirmed:
                    rec['adoptedWeeks'] += 1
                if it.get('colorDivergent'):
                    rec['colorDivergent'] = True
                kinds = it.get('anomalyKinds') or ()
                is_pending_out = bool(('outlier' in kinds) and not is_confirmed)
                is_pending_mom = bool(('mom' in kinds) and not is_confirmed)
                is_pending_spr = bool(it['hasSpread'] and not is_confirmed)
                if is_pending_out:
                    rec['outlierWeeks'] += 1
                if is_pending_mom:
                    rec['momWeeks'] += 1
                if is_pending_spr:
                    rec['spreadWeeks'] += 1
                if is_pending_spr or is_pending_out or is_pending_mom:
                    rec['pending'].append(it)
                    if it['spreadPct'] > rec['maxSpreadPct']:
                        rec['maxSpreadPct'] = it['spreadPct']
                    for r in idx['group_rows_by_id'].get(it['id']) or ():
                        if (self._local_price(r) or 0) <= 0:
                            continue
                        tlabel = (r.get('颜色') or '').strip() or (r.get('店铺') or '').strip() or '默认候选'
                        rec['trackCounter'][tlabel] += 1

            all_products = []
            cnt_all = cnt_out = cnt_mom = cnt_spr = total_pending_weeks = 0
            series_id_lookup = idx.get('series_id_by_sk') or {}
            for sk, rec in by_sk.items():
                if not rec['pending']:
                    continue
                cnt_all += 1
                total_pending_weeks += len(rec['pending'])
                if rec['outlierWeeks'] > 0:
                    cnt_out += 1
                if rec['momWeeks'] > 0:
                    cnt_mom += 1
                if rec['spreadWeeks'] > 0:
                    cnt_spr += 1
                sample = rec['items'][0]
                latest_wk = max((x['week'] for x in rec['items']), default='')
                prod_obj = {
                    'seriesId': series_id_lookup.get(sk) or self._series_id_of(sk),
                    'cc': sample['cc'],
                    'countryName': sample['countryName'],
                    'industry': sample['industry'],
                    'brand': sample['brand'],
                    'model': sample['model'],
                    'displayName': sample['displayName'],
                    'config': sample['config'],
                    'platform': sample['platform'],
                    'currency': sample['currency'],
                    'pendingWeekCount': len(rec['pending']),
                    'totalWeekCount': len(rec['items']),
                    'adoptedWeekCount': rec['adoptedWeeks'],
                    'outlierWeeks': rec['outlierWeeks'],
                    'momWeeks': rec['momWeeks'],
                    'spreadWeeks': rec['spreadWeeks'],
                    'colorDivergent': rec['colorDivergent'],
                    'maxSpreadPct': round(rec['maxSpreadPct'], 1),
                    'latestWeek': latest_wk,
                    'groupIds': [x['id'] for x in rec['pending']],
                    'tracks': [{'label': k, 'count': v} for k, v in rec['trackCounter'].most_common(4)],
                }
                all_products.append(prod_obj)

            if queue == 'outlier':
                filtered = [p for p in all_products if p['outlierWeeks'] > 0]
            elif queue == 'mom':
                filtered = [p for p in all_products if p['momWeeks'] > 0]
            elif queue == 'spread':
                filtered = [p for p in all_products if p['spreadWeeks'] > 0]
            elif queue in ('all', ''):
                filtered = all_products
            else:
                raise ValueError(f'未知的产品清洗队列类型：{queue}')

            filtered.sort(key=lambda p: (
                -p['outlierWeeks'],
                -p['pendingWeekCount'],
                -p['maxSpreadPct'],
                p['cc'],
                p['brand'],
                p['model'],
                p['config'],
            ))
            offset = max(0, offset)
            page = filtered[offset:] if limit is None else filtered[offset:offset + max(0, limit)]
            return {
                'stats': idx['stats'],
                'counts': {
                    'all': cnt_all,
                    'outlier': cnt_out,
                    'mom': cnt_mom,
                    'spread': cnt_spr,
                    'totalPendingWeeks': total_pending_weeks,
                },
                'queue': queue or 'all',
                'total': len(filtered),
                'items': page,
                'tablesVersion': self.tables_version(),
            }

    def adjudication_product_detail(self, series_id):
        """返回单个「国家 × 产品（规格 × 平台）」的完整跨周轨道图 + 周×候选矩阵 + 整品一键锁定/最平滑方案。"""
        with self.lock:
            idx = self._build_adjudication_index()
            hit = (idx.get('series_gids_by_id') or {}).get(series_id)
            if hit is not None:
                target_sk, target_gids = hit
            else:
                target_sk = None
                target_gids = []
                for gid_k, sk in idx['group_series_key'].items():
                    if self._series_id_of(sk) == series_id:
                        target_sk = sk
                        target_gids.append(gid_k)
            if target_sk is None or not target_gids:
                raise KeyError(series_id)

            entries = []
            for gid in target_gids:
                entry = idx['groups_by_id'].get(gid)
                if entry is not None:
                    entries.append((gid, entry))
            entries.sort(key=lambda pair: pair[1][0]['week'])
            if not entries:
                raise KeyError(series_id)

            # 预扫描全序列：若任一非空颜色在同序列内对应 >1 个非空店铺，则基础轨道键启用 `颜色 · 店铺` 联合标识
            stores_by_col = defaultdict(set)
            for gid_pre, _entry_pre in entries:
                for r_pre in (idx['group_rows_by_id'].get(gid_pre) or ()):
                    rid_pre = (r_pre.get('行ID') or '').strip()
                    p_pre = self._local_price(r_pre)
                    if not rid_pre or p_pre is None or p_pre <= 0:
                        continue
                    c_pre = (r_pre.get('颜色') or '').strip()
                    s_pre = (r_pre.get('店铺') or '').strip()
                    if c_pre and s_pre:
                        stores_by_col[c_pre].add(s_pre)
            use_both = any(len(st) > 1 for c, st in stores_by_col.items() if c)

            sample = entries[0][1][0]
            weeks_out = []
            track_map = {}
            smooth_picks = {}

            for gid, (item, _issues, _med, low_ids) in entries:
                wk = item['week']
                low_set = set(low_ids or ())
                g_rows = self._sort_candidate_rows(idx['group_rows_by_id'].get(gid) or ())
                kinds = list(item.get('anomalyKinds') or ())
                is_confirmed = bool(item['hasAdopted'] or item.get('hasConfirmedNote'))
                has_conflict = bool(not is_confirmed and (item['hasSpread'] or ('outlier' in kinds) or ('mom' in kinds)))
                picked_rid = item.get('pickedRowId') or ''
                adopted_rid = item.get('adoptedRowId') or ''
                sm_rid = (item.get('smoothOptimalRowId') or item.get('smoothCandidateRowId') or item.get('normalCandidateRowId') or item.get('rulePickedRowId') or picked_rid).strip()

                picked_row = next((r for r in g_rows if (r.get('行ID') or '').strip() == picked_rid), None)
                picked_price = self._local_price(picked_row) if picked_row else None

                if item['isMulti'] and sm_rid and any((r.get('行ID') or '').strip() == sm_rid for r in g_rows):
                    smooth_picks[gid] = sm_rid

                weeks_out.append({
                    'week': wk,
                    'groupId': gid,
                    'hasConflict': has_conflict,
                    'hasSpread': bool(item['hasSpread']),
                    'candidateCount': item['candidateCount'],
                    'anomalyKinds': kinds,
                    'anomalyLabels': list(item.get('anomalyLabels') or ()),
                    'pickedRowId': picked_rid,
                    'pickedPrice': picked_price,
                    'hasAdopted': is_confirmed,
                    'hasConfirmedNote': bool(item.get('hasConfirmedNote')),
                    'adoptedRowId': adopted_rid,
                    'smoothRowId': sm_rid,
                    'baselinePrice': item.get('baselinePrice'),
                })

                # 1) 组装当周候选并按基础轨道键分组
                raw_by_base = defaultdict(list)
                base_order = []
                for r in g_rows:
                    rid = (r.get('行ID') or '').strip()
                    p = self._local_price(r)
                    if not rid or p is None or p <= 0:
                        continue
                    col = (r.get('颜色') or '').strip()
                    store = (r.get('店铺') or '').strip()
                    base_tkey = f"{col} · {store}" if (col and store and use_both) else (col or store or '默认候选')
                    raw_rrp = V.parse_float(r.get('平台划线价'))
                    rrp_val = raw_rrp if (raw_rrp is not None and math.isfinite(raw_rrp) and raw_rrp > 0) else None
                    cell = {
                        'rowId': rid,
                        'groupId': gid,
                        'price': p,
                        'rrp': rrp_val,
                        'color': col,
                        'store': store,
                        'collectedDate': (r.get('采集日期') or '')[:10],
                        'isPicked': rid == picked_rid,
                        'isAdopted': (r.get('采信') or '').strip() == '是',
                        'isDirty': rid in low_set,
                        'isBundle': (r.get('是否套装') or '').strip() == '是',
                        'note': (r.get('版本说明') or '').strip(),
                        'url': (r.get('链接') or '').strip(),
                        'screenshot': (r.get('截图') or '').strip(),
                    }
                    if base_tkey not in raw_by_base:
                        base_order.append(base_tkey)
                    raw_by_base[base_tkey].append(cell)

                # 2) 同周同基础轨道键内：仅在 (成交价, 是否套装) 完全相同且不冲突丢失 picked/adopted/smooth 行时去重；
                #    任何异价、异套装或分别承载 picked vs smooth 的候选均派生次级轨道键，确保矩阵 100% 可见可选
                special_rids = {x for x in (picked_rid, adopted_rid, sm_rid) if x}

                def _dedup_rank(c, _sm=sm_rid):
                    return (
                        c['isAdopted'],
                        c['isPicked'],
                        c['rowId'] == _sm,
                        not c['isDirty'],
                        not c['isBundle'],
                        c['collectedDate'],
                        c['rowId'],
                    )

                def _primary_track_rank(c, _sm=sm_rid):
                    return (
                        not c['isDirty'],
                        not c['isBundle'],
                        c['isAdopted'],
                        c['rowId'] == _sm,
                        c['isPicked'],
                        -c['price'],
                        c['collectedDate'],
                        c['rowId'],
                    )

                surviving_by_base = {}
                for bkey in base_order:
                    buckets = defaultdict(list)
                    bucket_order = []
                    for c in raw_by_base[bkey]:
                        bk = (round(c['price'], 6), c['isBundle'])
                        if bk not in buckets:
                            bucket_order.append(bk)
                        buckets[bk].append(c)
                    dedup_cells = []
                    for bk in bucket_order:
                        b_cells = buckets[bk]
                        specials = [c for c in b_cells if c['rowId'] in special_rids]
                        if len(specials) <= 1:
                            dedup_cells.append(max(b_cells, key=_dedup_rank))
                        else:
                            specials.sort(key=_dedup_rank, reverse=True)
                            dedup_cells.extend(specials)
                    dedup_cells.sort(key=_primary_track_rank, reverse=True)
                    surviving_by_base[bkey] = dedup_cells

                week_seen = {}
                used_tkeys_in_week = set()
                secondary_queue = []
                for bkey in base_order:
                    d_cells = surviving_by_base[bkey]
                    if not d_cells:
                        continue
                    first_cell = d_cells[0]
                    if bkey not in used_tkeys_in_week:
                        used_tkeys_in_week.add(bkey)
                        week_seen[bkey] = first_cell
                        for extra_c in d_cells[1:]:
                            secondary_queue.append((bkey, extra_c))
                    else:
                        for extra_c in d_cells:
                            secondary_queue.append((bkey, extra_c))

                for bkey, c in secondary_queue:
                    store_omitted = bool(c['store'] and not (c['color'] and use_both) and bkey != c['store'])
                    cand_keys = []
                    cur_prefix = bkey
                    if store_omitted:
                        cur_prefix = f"{bkey} · {c['store']}"
                        cand_keys.append(cur_prefix)
                    if c['isBundle']:
                        cand_keys.append(f"{cur_prefix} · 套装")
                        if cur_prefix != bkey:
                            cand_keys.append(f"{bkey} · 套装")
                    if c['note']:
                        cand_keys.append(f"{cur_prefix} · {c['note']}")
                    md = c['collectedDate'][5:10] if len(c['collectedDate']) >= 10 else ''
                    if md:
                        cand_keys.append(f"{cur_prefix} · {md}")
                    chosen_tkey = None
                    for ck in cand_keys:
                        if ck not in used_tkeys_in_week:
                            chosen_tkey = ck
                            break
                    if chosen_tkey is None:
                        seq_n = 2
                        while f"{cur_prefix} #{seq_n}" in used_tkeys_in_week:
                            seq_n += 1
                        chosen_tkey = f"{cur_prefix} #{seq_n}"
                    used_tkeys_in_week.add(chosen_tkey)
                    week_seen[chosen_tkey] = c

                for tkey, cell in week_seen.items():
                    tm = track_map.setdefault(tkey, {
                        'trackKey': tkey,
                        'label': tkey,
                        'color': cell['color'],
                        'store': cell['store'],
                        'prices': [],
                        'cells': {},
                        'lockPicks': {},
                    })
                    if not tm['store'] and cell['store']:
                        tm['store'] = cell['store']
                    tm['cells'][wk] = cell
                    if not cell['isDirty']:
                        tm['prices'].append(cell['price'])
                        if item['isMulti']:
                            tm['lockPicks'][gid] = cell['rowId']

            tracks_out = []
            for tm in track_map.values():
                ps = tm['prices']
                tracks_out.append({
                    'trackKey': tm['trackKey'],
                    'label': tm['label'],
                    'color': tm['color'],
                    'store': tm['store'],
                    'weekCount': len(tm['cells']),
                    'avgPrice': round(sum(ps) / len(ps), 1) if ps else None,
                    'cells': tm['cells'],
                    'lockPicks': tm['lockPicks'],
                })
            tracks_out.sort(key=lambda t: (-t['weekCount'], -(len(t['lockPicks'])), t['avgPrice'] or 0.0, t['label']))

            return {
                'seriesId': series_id,
                'cc': sample['cc'],
                'countryName': sample['countryName'],
                'industry': sample['industry'],
                'brand': sample['brand'],
                'model': sample['model'],
                'displayName': sample['displayName'],
                'config': sample['config'],
                'platform': sample['platform'],
                'currency': sample['currency'],
                'weeks': weeks_out,
                'tracks': tracks_out,
                'smoothPicks': smooth_picks,
                'tablesVersion': self.tables_version(),
            }

    def adjudication_adopt_picks(self, picks, operator='system', expected_version=None, note=''):
        """整品一次性提交多周精确采信选择：picks = [{groupId, rowId[, note]}, ...]，支持单候选极值/环比周确认实价无误，一次原子写盘 + 一次重打包。"""
        with self._publish_lock:
            with self.lock:
                self._check_expected_version_locked(expected_version)
                idx = self._build_adjudication_index()
                default_note = str(note or '').strip()
                patch_by_rid = {}
                restore_by_rid = {}
                adopted_gids = []
                already_adopted = 0
                skipped = 0

                seen_gids = set()
                for pair in (picks or ()):
                    if not isinstance(pair, dict):
                        skipped += 1
                        continue
                    gid = str(pair.get('groupId') or '').strip()
                    target_rid = str(pair.get('rowId') or '').strip()
                    pair_note = str(pair.get('note') if pair.get('note') is not None else default_note).strip()
                    if not gid or gid in seen_gids:
                        continue
                    entry = idx['groups_by_id'].get(gid)
                    if entry is None:
                        seen_gids.add(gid)
                        skipped += 1
                        continue
                    item, _, _, implausibly_low_ids = entry
                    g_rows = idx['group_rows_by_id'].get(gid) or ()
                    if not target_rid:
                        if not item.get('isMulti'):
                            target_rid = (item.get('pickedRowId') or item.get('rulePickedRowId') or '').strip()
                        if not target_rid:
                            continue
                    seen_gids.add(gid)
                    target_row = next((r for r in g_rows if (r.get('行ID') or '').strip() == target_rid), None)
                    if target_row is None:
                        skipped += 1
                        continue
                    target_p = self._local_price(target_row)
                    if target_p is None or target_p <= 0 or target_rid in (implausibly_low_ids or ()):
                        skipped += 1
                        continue
                    cur_note = (target_row.get('版本说明') or '').strip()
                    if item.get('hasAdopted') and item.get('adoptedRowId') == target_rid and (not pair_note or cur_note == pair_note):
                        already_adopted += 1
                        continue
                    adopted_gids.append(gid)
                    for r in g_rows:
                        rid = (r.get('行ID') or '').strip()
                        if not rid:
                            continue
                        cur_trust = (r.get('采信') or '').strip()
                        if rid == target_rid:
                            if pair_note and (r.get('版本说明') or '').strip() != pair_note:
                                restore_by_rid.setdefault(rid, {'行ID': rid, '采信': cur_trust, '版本说明': (r.get('版本说明') or '').strip()})
                                patch_by_rid[rid] = {'行ID': rid, '采信': '是', '版本说明': pair_note}
                            elif cur_trust != '是':
                                restore_by_rid.setdefault(rid, {'行ID': rid, '采信': cur_trust})
                                patch_by_rid[rid] = {'行ID': rid, '采信': '是'}
                        elif cur_trust == '是':
                            restore_by_rid.setdefault(rid, {'行ID': rid, '采信': cur_trust})
                            patch_by_rid[rid] = {'行ID': rid, '采信': ''}

                upserts = [(i + 1, row) for i, row in enumerate(patch_by_rid.values())]
                if not upserts:
                    return {
                        'ok': True,
                        'adopted': 0,
                        'alreadyAdopted': already_adopted,
                        'skipped': skipped,
                        'adoptedGroupIds': [],
                        'restoreRows': [],
                        'backupId': None,
                        'tablesVersion': self.tables_version(),
                    }
                out = self.apply(
                    '价格主表',
                    upserts,
                    reason=f'整品采信-{len(adopted_gids)}周',
                    operator=operator,
                    expected_version=expected_version,
                    patch=True,
                )
                return {
                    'ok': True,
                    'adopted': len(adopted_gids),
                    'alreadyAdopted': already_adopted,
                    'skipped': skipped,
                    'adoptedGroupIds': adopted_gids,
                    'restoreRows': list(restore_by_rid.values()),
                    'backupId': out.get('backupId'),
                    'tablesVersion': self.tables_version(),
                    'packError': out.get('packError'),
                }

    def adopt_candidate(self, group_id, row_id='', note='', operator='system', expected_version=None):
        """单组候选采信 / 单候选极值与环比异常周「确认实价无误」。row_id 留空时对单候选组自动采信该组唯一有效候选。"""
        gid = str(group_id or '').strip()
        rid = str(row_id or '').strip()
        if not gid:
            raise ValueError('groupId 不能为空')
        with self._publish_lock:
            with self.lock:
                self._check_expected_version_locked(expected_version)
                idx = self._build_adjudication_index()
                entry = idx['groups_by_id'].get(gid)
                if entry is None:
                    raise KeyError(gid)
                item, _, _, implausibly_low_ids = entry
                g_rows = idx['group_rows_by_id'].get(gid) or ()
                if not rid:
                    rid = (item.get('pickedRowId') or item.get('rulePickedRowId') or '').strip()
                    if not rid:
                        low_set = set(implausibly_low_ids or ())
                        first_valid = next(
                            (r for r in g_rows if (r.get('行ID') or '').strip() not in low_set and (self._local_price(r) or 0) > 0),
                            None,
                        )
                        if first_valid is not None:
                            rid = (first_valid.get('行ID') or '').strip()
                if not rid:
                    raise ValueError('该取价组没有可采信的有效候选行')
                res = self.adjudication_adopt_picks(
                    [{'groupId': gid, 'rowId': rid, 'note': str(note or '').strip()}],
                    operator=operator,
                    expected_version=expected_version,
                )
                return {**res, 'groupId': gid, 'rowId': rid}

    def batch_adopt_adjudication(self, group_ids=None, *, picks=None, strategy='smooth_coherent', note='',
                                 operator='system', expected_version=None):
        if picks is not None:
            return self.adjudication_adopt_picks(picks, operator=operator, expected_version=expected_version, note=note)
        if isinstance(group_ids, list) and group_ids and isinstance(group_ids[0], dict):
            return self.adjudication_adopt_picks(group_ids, operator=operator, expected_version=expected_version, note=note)
        return self.adjudication_batch_adopt(
            group_ids or (), strategy=strategy, operator=operator, expected_version=expected_version, note=note,
        )

    def spec_fragments_scan(self, cc='', industry='', brand='', q='', include_confirmed=False):
        with self.lock:
            gov = self._get_spec_governance_locked()
            rows = self.tables.get('价格主表') or ()
            res = spec_governance.scan_spec_fragments(
                rows,
                governance=gov,
                cc=cc,
                industry=industry,
                brand=brand,
                q=q,
                include_confirmed=include_confirmed,
            )
            res['tablesVersion'] = self.tables_version()
            return res

    def spec_governance_apply(self, payload, operator='system', expected_version=None):
        return spec_governance.apply_governance_action(
            self,
            payload,
            operator=operator,
            expected_version=expected_version,
        )

    def taxonomy_splits_scan(self, industry='', brand='', q=''):
        with self.lock:
            res = taxonomy_governance.scan_taxonomy_splits(
                self.tables,
                industry=industry,
                brand=brand,
                q=q,
            )
            res['tablesVersion'] = self.tables_version()
            return res

    def taxonomy_governance_apply(self, payload, operator='system', expected_version=None):
        return taxonomy_governance.apply_taxonomy_action(
            self,
            payload,
            operator=operator,
            expected_version=expected_version,
        )

    def _build_adjudication_detail_locked(self, idx, group_id, item, group_issues, med, g_rows, implausibly_low_ids=()):
        picked_id = item['pickedRowId']
        rule_id = item['rulePickedRowId']
        norm_id = item.get('normalCandidateRowId') or ''
        smooth_opt_id = item.get('smoothOptimalRowId') or ''
        min_p = item['minPrice']
        low_set = set(implausibly_low_ids or ())

        candidates = []
        for ordinal, r in enumerate(g_rows, start=1):
            rid = (r.get('行ID') or '').strip()
            price = self._local_price(r)
            rrp = V.parse_float(r.get('平台划线价'))
            p_usd = V.parse_float(r.get('平台成交价(美元)'))
            diff_pct = (
                round(((price - min_p) / min_p) * 100.0, 1)
                if (price is not None and min_p is not None and min_p > 0)
                else None
            )
            candidates.append({
                'ordinal': ordinal,
                'rowId': rid,
                'color': (r.get('颜色') or '').strip(),
                'store': (r.get('店铺') or '').strip(),
                'crawledAt': (r.get('采集日期') or '').strip(),
                'version': (r.get('版本') or '').strip() or '1',
                'note': (r.get('版本说明') or '').strip(),
                'price': price,
                'rrp': rrp,
                'priceUsd': p_usd,
                'currency': (r.get('币种') or '').strip(),
                'bundle': (r.get('是否套装') or '').strip() == '是',
                'trusted': (r.get('采信') or '').strip() == '是',
                'isPicked': bool(picked_id and rid == picked_id),
                'isRulePicked': bool(rule_id and rid == rule_id),
                'isNormalRecommended': bool(norm_id and rid == norm_id),
                'isSmoothRecommended': bool(smooth_opt_id and rid == smooth_opt_id),
                'isImplausiblyLow': rid in low_set,
                'diffFromMinPct': diff_pct,
                'url': (r.get('链接') or '').strip(),
                'screenshot': (r.get('截图') or '').strip(),
                'row': dict(r),
            })

        # 多周候选走势：取同 SKU × 平台在当前周前后的周边有价周（最多 8 周，覆盖缺失中间周）
        sk = idx['group_series_key'][group_id]
        series_rows = idx['by_series'].get(sk) or []
        all_dim_weeks = sorted((r.get('周') or '').strip() for r in (self.tables.get('时间匹配') or []) if (r.get('周') or '').strip())
        cur_w = item['week']
        priced_weeks = sorted({(r.get('周') or '').strip() for r in series_rows if self._local_price(r) is not None and (r.get('周') or '').strip()})
        if cur_w not in priced_weeks and cur_w:
            priced_weeks = sorted(set(priced_weeks) | {cur_w})

        # 选出包含 cur_w 的连续日历窗口（尽量前 2 周 + 后 4 周，最多 7 周）
        if cur_w in all_dim_weeks:
            ci = all_dim_weeks.index(cur_w)
            lo_w = priced_weeks[0] if priced_weeks else cur_w
            hi_w = priced_weeks[-1] if priced_weeks else cur_w
            lo_i = all_dim_weeks.index(lo_w) if lo_w in all_dim_weeks else ci
            hi_i = all_dim_weeks.index(hi_w) if hi_w in all_dim_weeks else ci
            start_i = max(lo_i, ci - 2)
            end_i = min(hi_i, start_i + 6)
            start_i = max(lo_i, end_i - 6)
            window_weeks = all_dim_weeks[start_i:end_i + 1]
        else:
            ci = priced_weeks.index(cur_w) if cur_w in priced_weeks else 0
            start_i = max(0, ci - 2)
            end_i = min(len(priced_weeks) - 1, start_i + 6)
            start_i = max(0, end_i - 6)
            window_weeks = priced_weeks[start_i:end_i + 1]

        # 按候选自然属性给每条序列起稳定身份：优先颜色，其次店铺，其次颜色·店铺，其次版本说明，最后按排号
        colors_in_group = [c['color'] for c in candidates if c['color']]
        stores_in_group = [c['store'] for c in candidates if c['store']]
        use_color = len(set(colors_in_group)) >= 2
        use_store = len(set(stores_in_group)) >= 2

        def cand_key_of(r, fallback_idx=1):
            col = (r.get('颜色') or '').strip()
            st = (r.get('店铺') or '').strip()
            nt = (r.get('版本说明') or '').strip()
            if use_color and use_store:
                parts = [x for x in (col, st) if x]
                return ' · '.join(parts) if parts else f'候选 #{fallback_idx}'
            if use_color and col:
                return col
            if use_store and st:
                return st
            if col and st:
                return f'{col} · {st}'
            if col:
                return col
            if st:
                return st
            if nt:
                return nt
            return f'候选 #{fallback_idx}'

        # 为当前周的每个候选先记录其系列键，同日同店多版本若基础键冲突则按版本说明/版本号/排号消歧
        base_pairs = [(c, cand_key_of(c['row'], c['ordinal'])) for c in candidates]
        base_counts = Counter(b for _, b in base_pairs)
        colliding_bases = {b for b, cnt in base_counts.items() if cnt > 1}
        seen_keys = set()
        for c, base in base_pairs:
            if base not in colliding_bases:
                key = base
            else:
                suffix = (c['note'] or '').strip() or (f"v{c['version']}" if c['version'] else '') or f"#{c['ordinal']}"
                key = f'{base} ({suffix})'
                if key in seen_keys:
                    dt = (c['crawledAt'] or '')[:10]
                    alt = f'{base} ({suffix} · {dt})' if dt else f'{base} (#{c["ordinal"]})'
                    key = alt if alt not in seen_keys else f'{base} (#{c["ordinal"]})'
            seen_keys.add(key)
            c['seriesKey'] = key

        week_set = set(window_weeks)
        by_w_series = defaultdict(list)
        for r in series_rows:
            w = (r.get('周') or '').strip()
            if w in week_set:
                by_w_series[w].append(r)

        def hist_key_of(r, fallback_idx=1):
            base = cand_key_of(r, fallback_idx)
            if base not in colliding_bases:
                return base
            nt = (r.get('版本说明') or '').strip()
            ver = (r.get('版本') or '').strip() or '1'
            suffix = nt or f'v{ver}'
            cand = f'{base} ({suffix})'
            return cand

        series_map = {}
        series_order = []
        cur_key_by_rid = {c['rowId']: c['seriesKey'] for c in candidates if c.get('rowId')}
        # 保证当前周候选的系列排在最前
        for c in candidates:
            k = c['seriesKey']
            if k not in series_map:
                series_map[k] = {}
                series_order.append(k)

        for w in window_weeks:
            w_rows = self._sort_candidate_rows(by_w_series.get(w, ()))
            for i_row, r in enumerate(w_rows, start=1):
                p = self._local_price(r)
                if p is None:
                    continue
                rid = (r.get('行ID') or '').strip()
                k = (cur_key_by_rid.get(rid) if w == cur_w and rid in cur_key_by_rid else None) or hist_key_of(r, i_row)
                if k not in series_map:
                    series_map[k] = {}
                    series_order.append(k)
                # 同周同系列若有多行取较低价
                prev = series_map[k].get(w)
                if prev is None or p < prev['price']:
                    series_map[k][w] = {'week': w, 'price': p, 'rowId': rid}

        history_series = []
        for k in series_order[:8]:
            pts = []
            for w in window_weeks:
                hit = series_map[k].get(w)
                pts.append({'week': w, 'price': hit['price'] if hit else None, 'rowId': hit['rowId'] if hit else ''})
            history_series.append({'key': k, 'label': k, 'points': pts})

        # 同周其它平台参考价（供跨平台偏离参考）
        wk_sku = idx['group_week_sku_key'][group_id]
        peer_rows = idx['by_week_sku'].get(wk_sku) or []
        ref_usd = self._lookup_ref_usd(self._model_ref_price_map(), item['industry'], item['brand'], item['model'])
        by_pf = defaultdict(list)
        for r in peer_rows:
            pf = (r.get('平台') or '').strip()
            if pf and pf != item['platform'] and self._local_price(r) is not None:
                by_pf[pf].append(r)
        other_platforms = []
        for pf, prs in sorted(by_pf.items()):
            peer_sk = (item['cc'], pf, item['brand'], item['model'], *[item['groupFilters'].get(c, '') for c in CONFIG_COLS], *[item['groupFilters'].get(c, '') for c in MINOR_COLS], item['industry'])
            peer_hist = [self._local_price(x) for x in (idx['by_series'].get(peer_sk) or ()) if self._local_price(x) is not None]
            peer_med = V.median(peer_hist) if peer_hist else med
            pk = self._pick_week_row(prs, median_deal=peer_med, ref_price_usd=ref_usd)
            p = self._local_price(pk) if pk else None
            if p is not None:
                other_platforms.append({'platform': pf, 'price': p})

        return {
            'group': item,
            'candidates': candidates,
            'history': {
                'weeks': window_weeks,
                'currentWeek': cur_w,
                'series': history_series,
                'otherPlatforms': other_platforms,
            },
            'issues': group_issues,
            'tablesVersion': self.tables_version(),
        }

    # ---------------- 实体核对、格式识别与 Raw → 展示明细确认清洗 ----------------

    def sync_links(self, force_reset_manual=False, operator='system', expected_version=None):
        """手动或全量按当前价格表（优先 30 列看板价格表，回落价格主表）同步精简单链接运营表（保留 链接来源=人工，除非 force_reset_manual=True）。"""
        with self._publish_lock:
            with self.lock:
                self._check_expected_version_locked(expected_version)
                if self.independent_links:
                    raise ValueError('当前使用独立维护的国家产品清单，请在运营台更新链接')
                cur_links = self.tables.get('链接运营表') or []
                raw_rows = list(self.tables.get('价格主表') or [])
                if self._explicit_dash_source == 'direct-maintained' or not raw_rows:
                    price_src = raw_rows + list(self.tables.get(DASHBOARD_PRICE_TABLE) or [])
                else:
                    price_src = raw_rows
                next_links, stats = sync_links_from_prices(
                    price_src, cur_links, force_reset_manual=force_reset_manual,
                )
                if not stats.get('changed'):
                    return {**stats, 'backupId': None, 'tablesVersion': self.tables_version()}
                backup_id = self._create_backup_with_gov_locked(
                    ['链接运营表'], '同步最新链接', operator,
                    row_counts={'链接运营表': len(cur_links)},
                )
                cols = list(TABLES['链接运营表']['columns'])
                self.columns['链接运营表'] = cols
                self._commit({'链接运营表': (cols, next_links)})
                self.tables['链接运营表'] = next_links
                self._prune_load_state_locked(['链接运营表'])
                self._refresh_versions_locked()
                self._repack()
                return {**stats, 'backupId': backup_id, 'tablesVersion': self.tables_version()}

    def entity_check(self, table, rows_with_line):
        with self.lock:
            return entity_check.build_entity_check(table, rows_with_line, self.tables)

    def detect_price_upload_format(self, data):
        return entity_check.detect_price_upload_format(data)

    def _load_import_review_batches(self):
        return self.storage.load_import_review_batches()

    def list_import_review_batches(self):
        with self.lock:
            return self._load_import_review_batches()

    def dismiss_import_review_batch(self, batch_id):
        with self.lock:
            items = self._load_import_review_batches()
            nxt = [b for b in items if b.get('batchId') != batch_id]
            self.storage.save_import_review_batches(nxt)
            return {'ok': True, 'batches': nxt}

    def raw_commit_status(self):
        """查询 Raw 清洗区（价格主表）与前端展示明细表（30 列看板价格表）的待确认差异状态。"""
        with self.lock:
            ver = self.tables_version()
            dash_src = self._explicit_dash_source
            manual_locks = set(self._get_manual_display_locks_locked())
            raw_dirty = self._is_raw_dirty_since_display_locked()
            work_ver = self._work_publish_version or self._compute_work_publish_version_locked()
            pub_work_ver = (self._publish_meta or {}).get('workTablesVersion') or ''
            work_differs = bool(work_ver and pub_work_ver != work_ver)
            cache_key = (ver, dash_src, work_differs, raw_dirty, tuple(sorted(manual_locks)))
            cached = self._raw_commit_cache
            if cached is not None and cached[0] == cache_key:
                return dict(cached[1])
            raw_count = len(self.tables.get('价格主表') or ())
            disp_count = len(self.tables.get(DASHBOARD_PRICE_TABLE) or ())
            preview = self._compute_raw_commit_preview_locked()
            has_diff = bool(raw_count and (preview.get('willInsert', 0) > 0 or preview.get('willUpdate', 0) > 0))
            has_pending = bool((has_diff or work_differs) if dash_src == 'from-raw' else (raw_dirty and has_diff))
            res = {
                'rawRows': raw_count,
                'displayRows': disp_count,
                'hasPendingRawCommit': has_pending,
                'preview': preview,
                'tablesVersion': ver,
            }
            self._raw_commit_cache = (cache_key, res)
            return dict(res)

    def commit_raw_to_display(self, mode='upsert', operator='system', expected_version=None,
                              force_overwrite_manual=False, _skip_live_sync=False):
        """将 Raw 清洗区（价格主表，含店铺/颜色/采集日期多候选及人工采信标记）按确认结果收敛成
        30 列对齐前端展示的「看板价格表」（1 组 1 价，保留店铺，剥离颜色/版本/版本说明/采信），
        写入「看板价格表」并立即刷新正式看板（方案 A + 方案 I）。
        mode='upsert'（默认）：按 12 列唯一看板键合并更新，保留展示明细中其他组及直接手工修复行（除非 force_overwrite_manual=True）；
        mode='replace'：用 Raw 确认结果全量覆盖展示明细表。"""
        if self.app_mode == 'dashboard':
            raise PublishForbiddenError('纯看板只读实例不支持写入展示明细')
        eff_mode = 'replace' if str(mode or '').strip().lower() == 'replace' else 'upsert'
        with self._publish_lock:
            with self.lock:
                self._check_expected_version_locked(expected_version)
                raw_rows = list(self.tables.get('价格主表') or [])
                cur_display = list(self.tables.get(DASHBOARD_PRICE_TABLE) or [])
                manual_locks = set(self._get_manual_display_locks_locked())
                clean_rows, stats, _ = self._folded_raw_rows_locked()
                if eff_mode == 'replace' and not clean_rows and cur_display:
                    raise ValueError('没有可写入的 Raw 价格，无法覆盖展示明细。如需清空，请使用“清空全表”。')
                existing_by_key = {dashboard_unit_key_of(r): dict(r) for r in cur_display}
                compare_cols = [c for c in DASHBOARD_PRICE_COLUMNS if c != '行ID']

                inserted = 0
                updated = 0
                unchanged = 0
                preserved_manual = 0
                if eff_mode == 'replace':
                    next_rows = []
                    used_ids = set()
                    need_id = []
                    for r in clean_rows:
                        uk = dashboard_unit_key_of(r)
                        old = existing_by_key.get(uk)
                        row_out = {c: (r.get(c) or '').strip() for c in DASHBOARD_PRICE_COLUMNS}
                        if old is not None:
                            old_id = (old.get('行ID') or '').strip()
                            if old_id and old_id not in used_ids:
                                row_out['行ID'] = old_id
                                used_ids.add(old_id)
                            else:
                                row_out['行ID'] = ''
                            if any(row_out[c] != (old.get(c) or '').strip() for c in compare_cols):
                                updated += 1
                            else:
                                unchanged += 1
                        else:
                            row_out['行ID'] = ''
                            inserted += 1
                        if not row_out['行ID']:
                            need_id.append(row_out)
                        next_rows.append(row_out)
                    for r_obj, rid in zip(need_id, alloc_row_ids(DASHBOARD_PRICE_TABLE, cur_display + next_rows, len(need_id))):
                        r_obj['行ID'] = rid
                    removed = max(0, len(cur_display) - (updated + unchanged))
                    next_locks = set()
                else:
                    next_rows = [dict(r) for r in cur_display]
                    pos_by_key = {dashboard_unit_key_of(r): i for i, r in enumerate(next_rows)}
                    to_append = []
                    next_locks = set(manual_locks)
                    for r in clean_rows:
                        uk = dashboard_unit_key_of(r)
                        uk_str = '\x1f'.join(uk)
                        row_out = {c: (r.get(c) or '').strip() for c in DASHBOARD_PRICE_COLUMNS}
                        if uk in pos_by_key:
                            idx_pos = pos_by_key[uk]
                            old = next_rows[idx_pos]
                            row_out['行ID'] = (old.get('行ID') or '').strip()
                            differs = any(row_out[c] != (old.get(c) or '').strip() for c in compare_cols)
                            if not force_overwrite_manual and uk_str in manual_locks:
                                unchanged += 1
                                if differs:
                                    preserved_manual += 1
                                continue
                            if force_overwrite_manual and uk_str in next_locks:
                                next_locks.discard(uk_str)
                            if differs:
                                next_rows[idx_pos] = row_out
                                updated += 1
                            else:
                                unchanged += 1
                        else:
                            row_out['行ID'] = ''
                            to_append.append(row_out)
                            inserted += 1
                    if to_append:
                        for r_obj, rid in zip(to_append, alloc_row_ids(DASHBOARD_PRICE_TABLE, next_rows, len(to_append))):
                            r_obj['行ID'] = rid
                        next_rows.extend(to_append)
                    removed = 0

                if self._explicit_dash_source != 'from-raw' and inserted == 0 and updated == 0 and removed == 0:
                    if self._is_raw_dirty_since_display_locked():
                        self._save_manual_display_locks_locked(next_locks, raw_dirty=False)
                        self._refresh_read_snapshots_locked()
                    return {
                        'ok': True,
                        'mode': eff_mode,
                        'changed': False,
                        'backupId': None,
                        'inserted': 0,
                        'updated': 0,
                        'unchanged': unchanged,
                        'preservedManual': preserved_manual,
                        'removed': 0,
                        'displayRows': len(cur_display),
                        'stats': stats,
                        'tablesVersion': self.tables_version(),
                        'packVersion': self.pack and self.pack['tablesVersion'],
                    }

                touched = [DASHBOARD_PRICE_TABLE]
                link_sync = None
                if not self.independent_links:
                    link_src = list(raw_rows) + list(next_rows)
                    link_rows, link_stats = sync_links_from_prices(
                        link_src, self.tables.get('链接运营表') or [], force_reset_manual=False,
                    )
                    if link_stats.get('changed'):
                        link_sync = (link_rows, link_stats)
                        touched.append('链接运营表')
                tasks_next = self._resolve_recrawl_tasks(next_rows, cur_display)
                tasks_changed = tasks_next is not None
                if tasks_changed:
                    touched.append('补采任务')

                row_counts = {t: len(self.tables.get(t, [])) for t in touched}
                was_unpub = self.has_unpublished_changes()
                backup_id = self._create_backup_with_gov_locked(
                    touched, f'Raw清洗写入展示明细-{eff_mode}', operator, row_counts=row_counts,
                )
                staged = {DASHBOARD_PRICE_TABLE: (list(DASHBOARD_PRICE_COLUMNS), next_rows)}
                if link_sync is not None:
                    link_cols = list(TABLES['链接运营表']['columns'])
                    self.columns['链接运营表'] = link_cols
                    staged['链接运营表'] = (link_cols, link_sync[0])
                if tasks_changed:
                    staged['补采任务'] = (self.columns['补采任务'], tasks_next)

                self._commit(staged)
                for name, payload in staged.items():
                    self.tables[name] = payload[1]
                self.columns[DASHBOARD_PRICE_TABLE] = list(DASHBOARD_PRICE_COLUMNS)
                self._explicit_dash_source = 'direct-maintained'
                if next_locks != manual_locks or self._is_raw_dirty_since_display_locked():
                    self._save_manual_display_locks_locked(next_locks, raw_dirty=False)
                self._prune_load_state_locked(staged.keys())
                self._refresh_versions_locked()
                if not self.tables.get('价格主表'):
                    self._repack()
                else:
                    self._refresh_read_snapshots_locked()
                manifest = None
                if not _skip_live_sync:
                    sync_touched = None if was_unpub else set(staged.keys())
                    manifest = self._sync_live_dashboard_locked(operator=operator, touched_tables=sync_touched)
                return {
                    'ok': True,
                    'mode': eff_mode,
                    'changed': True,
                    'backupId': backup_id,
                    'inserted': inserted,
                    'updated': updated,
                    'unchanged': unchanged,
                    'preservedManual': preserved_manual,
                    'removed': removed,
                    'displayRows': len(next_rows),
                    'stats': stats,
                    'tablesVersion': self.tables_version(),
                    'packVersion': self.pack and self.pack['tablesVersion'],
                    'manifest': manifest,
                }

    # ---------------- 洁净看板物化与发布 ----------------

    def _csv_publish_dir(self, explicit_dir=None):
        if explicit_dir:
            return os.path.abspath(str(explicit_dir))
        if self.dashboard_data_dir:
            return os.path.abspath(self.dashboard_data_dir)
        return os.path.join(self.data_dir, 'dashboard')

    def dashboard_publish_status(self):
        with self.lock:
            raw_count = len(self.tables.get('价格主表') or ())
            disp_count = len(self.tables.get(DASHBOARD_PRICE_TABLE) or ())
            work_ver = self.work_publish_version()
            tables_ver = self.tables_version()
            dash_src = self._explicit_dash_source
            raw_dirty = self._is_raw_dirty_since_display_locked()
            preview = self._compute_raw_commit_preview_locked()
            pub_meta_snap = dict(self._publish_meta) if isinstance(self._publish_meta, dict) else None
            has_tbls = self.has_tables()
        folded_rows = preview.get('dashboardRows', 0)
        last_pub = self._read_published_meta_from_storage()
        if (
            last_pub
            and pub_meta_snap is not None
            and last_pub.get('publishVersion')
            and last_pub.get('publishVersion') == pub_meta_snap.get('publishVersion')
            and (pub_meta_snap.get('workTablesVersion') or '') == work_ver
        ):
            last_pub = pub_meta_snap
        if self.storage.mode == 'mysql':
            target_kind = 'mysql'
            target_label = f'MySQL ({self.storage.target_label})'
        else:
            target_kind = 'csv'
            target_label = os.path.abspath(self._csv_publish_dir())
        has_work_diff = bool(has_tbls and work_ver and ((last_pub or {}).get('workTablesVersion') or '') != work_ver)
        has_raw_diff = bool(raw_count and (preview.get('willInsert', 0) > 0 or preview.get('willUpdate', 0) > 0))
        has_pending_raw = bool(
            self.app_mode != 'dashboard'
            and has_tbls
            and ((has_raw_diff or has_work_diff) if dash_src == 'from-raw' else (raw_dirty and has_raw_diff))
        )
        # 发布弹窗遇到待写入 Raw 时走按组更新。保留只在展示表中的行，计入即将新增的行。
        if has_pending_raw and raw_count:
            preview['dashboardRows'] = disp_count + preview.get('willInsert', 0)
        elif dash_src == 'direct-maintained':
            preview['dashboardRows'] = disp_count
        pending_raw_diff = {
            'rawPriceRows': raw_count,
            'displayPriceRows': disp_count,
            'foldedRows': folded_rows,
            'willInsert': preview.get('willInsert', 0),
            'willUpdate': preview.get('willUpdate', 0),
            'unchanged': preview.get('unchanged', 0),
            'protectedManual': preview.get('protectedManual', 0),
            'willKeepUntouched': preview.get('willKeepUntouched', 0),
            'willRemoveOnReplace': preview.get('willRemoveOnReplace', 0),
        }
        return {
            'appMode': self.app_mode,
            'storageMode': self.storage.mode,
            'targetKind': target_kind,
            'targetLabel': target_label,
            'tablesVersion': tables_ver,
            'workTablesVersion': work_ver,
            'hasPendingRawCommit': has_pending_raw,
            'rawPriceRows': raw_count,
            'displayPriceRows': disp_count,
            'pendingRawDiff': pending_raw_diff,
            'hasUnpublishedChanges': bool(has_pending_raw or has_work_diff),
            'preview': preview,
            'lastPublish': last_pub,
        }

    publish_status = dashboard_publish_status

    def publish_dashboard(self, target='auto', target_dir=None, operator='system', from_raw=None,
                          commit_raw_first=None, force_overwrite_manual=False, expected_version=None):
        if self.app_mode == 'dashboard':
            raise PublishForbiddenError('纯看板只读实例不支持发布操作')
        if target == 'mysql' and self.storage.mode != 'mysql':
            raise ValueError('当前服务未启用 MySQL 存储，无法向 MySQL 发布')
        with self._publish_lock:
            raw_commit_out = None
            did_commit_raw = False
            with self.lock:
                self._check_expected_version_locked(expected_version)
                if from_raw is True and self.tables.get(DASHBOARD_PRICE_TABLE) and not self._folded_raw_rows_locked()[0]:
                    raise ValueError('没有可发布的 Raw 价格，请使用现有展示明细或先导入有效价格')
                has_raw_rows = bool(self.tables.get('价格主表'))
                if commit_raw_first is True:
                    should_commit_raw = has_raw_rows and not target_dir
                elif commit_raw_first is False:
                    should_commit_raw = False
                else:
                    should_commit_raw = bool(
                        has_raw_rows
                        and not target_dir
                        and from_raw is None
                        and self._explicit_dash_source == 'direct-maintained'
                        and self.has_pending_raw_commit()
                    )
            if should_commit_raw:
                raw_commit_out = self.commit_raw_to_display(
                    mode='upsert',
                    operator=operator,
                    force_overwrite_manual=force_overwrite_manual,
                    _skip_live_sync=True,
                )
                did_commit_raw = bool(raw_commit_out.get('changed'))
            with self.lock:
                snap = {t: [dict(r) for r in (self.tables.get(t) or [])] for t in ALL_STORE_TABLES}
                if from_raw is not None:
                    use_from_raw = bool(from_raw)
                elif commit_raw_first is False and self._explicit_dash_source != 'direct-maintained' and snap.get(DASHBOARD_PRICE_TABLE):
                    use_from_raw = False
                else:
                    use_from_raw = self._explicit_dash_source != 'direct-maintained'
                dash_src = 'from-raw' if use_from_raw else 'direct-maintained'
                src_tbl = '价格主表' if use_from_raw else DASHBOARD_PRICE_TABLE
                p_lns = self._line_nos_by_table.get(src_tbl)
                if p_lns is not None and len(p_lns) != len(snap.get(src_tbl) or ()):
                    p_lns = None
            local_builder = pack_builder.PackBuilder()
            pub_rejects = []
            if self.storage.mode == 'mysql' and target in ('auto', 'mysql') and not target_dir:
                manifest, pub_pack = dashboard_publish.publish_to_mysql(
                    snap,
                    self.storage,
                    operator=operator,
                    builder=local_builder,
                    from_raw=use_from_raw,
                    dashboard_source=dash_src,
                    price_line_nos=p_lns,
                    rejects=pub_rejects,
                )
                with self.lock:
                    folded_rows = None
                    if use_from_raw:
                        folded_rows, _, _ = self._folded_raw_rows_locked()
                        if self._explicit_dash_source == 'from-raw':
                            self.tables[DASHBOARD_PRICE_TABLE] = list(folded_rows)
                            self._invalidate_table_digests_locked([DASHBOARD_PRICE_TABLE])
                            if self._is_raw_dirty_since_display_locked():
                                self._save_manual_display_locks_locked(raw_dirty=False)
                            self._refresh_versions_locked(folded_dash_rows=folded_rows)
                    self._verify_publish_manifest_locked(
                        manifest, snap, use_from_raw, csv_dest=None, folded_rows=folded_rows,
                    )
                    if self.app_mode == 'full':
                        self._pub_builder = local_builder
                        self._set_published_pack_locked(pub_pack, manifest)
                    else:
                        self._publish_meta = dict(manifest)
                        self._last_publish_check = time.monotonic()
                        self._refresh_read_snapshots_locked()
                    tables_ver = self.tables_version()
                return {
                    'ok': True,
                    'targetKind': 'mysql',
                    'targetLabel': f'MySQL ({self.storage.target_label})',
                    'tablesVersion': tables_ver,
                    'rawCommitted': did_commit_raw,
                    'rawCommit': raw_commit_out,
                    'manifest': manifest,
                }
            dest = self._csv_publish_dir(target_dir)
            manifest, pub_pack = dashboard_publish.publish_to_csv_dir(
                snap,
                dest,
                operator=operator,
                builder=local_builder,
                from_raw=use_from_raw,
                dashboard_source=dash_src,
                price_line_nos=p_lns,
                rejects=pub_rejects,
            )
            if not target_dir:
                with self.lock:
                    folded_rows = None
                    if use_from_raw:
                        folded_rows, _, _ = self._folded_raw_rows_locked()
                        if self._explicit_dash_source == 'from-raw':
                            self.tables[DASHBOARD_PRICE_TABLE] = list(folded_rows)
                            self._invalidate_table_digests_locked([DASHBOARD_PRICE_TABLE])
                            if self._is_raw_dirty_since_display_locked():
                                self._save_manual_display_locks_locked(raw_dirty=False)
                            self._refresh_versions_locked(folded_dash_rows=folded_rows)
                    self._verify_publish_manifest_locked(
                        manifest, snap, use_from_raw, csv_dest=dest, folded_rows=folded_rows,
                    )
                    if self.app_mode == 'full':
                        self._pub_builder = local_builder
                        self._set_published_pack_locked(pub_pack, manifest)
                        try:
                            self._last_manifest_mtime_ns = os.stat(os.path.join(dest, 'publish-manifest.json')).st_mtime_ns
                        except OSError:
                            pass
                    else:
                        self._publish_meta = dict(manifest)
                        self._last_publish_check = time.monotonic()
                        self._refresh_read_snapshots_locked()
                    tables_ver = self.tables_version()
            else:
                with self.lock:
                    self._verify_publish_manifest_locked(manifest, snap, use_from_raw, csv_dest=dest)
                    tables_ver = self.tables_version()
            return {
                'ok': True,
                'targetKind': 'csv',
                'targetLabel': os.path.abspath(dest),
                'tablesVersion': tables_ver,
                'rawCommitted': did_commit_raw,
                'rawCommit': raw_commit_out,
                'manifest': manifest,
            }

    def _verify_publish_manifest_locked(self, manifest, snap, use_from_raw, csv_dest=None, folded_rows=None):
        """发布后一致性自检（2026-12-11 Bug 1）：比对 manifest 与发布快照行数/版本及落盘看板表，
        把「重建/发布未生效」变成显式失败而非静默放行。"""
        expected_work_rows = len(snap.get('价格主表') or []) if (use_from_raw or snap.get('价格主表')) else len(snap.get(DASHBOARD_PRICE_TABLE) or [])
        actual_work_rows = int(manifest.get('workPriceRows') or 0)
        if actual_work_rows != expected_work_rows:
            raise RuntimeError(
                f'发布自检失败：manifest.workPriceRows({actual_work_rows}) 与当前工作表行数({expected_work_rows})不一致'
            )
        if use_from_raw:
            if folded_rows is None:
                folded_rows, _ = pack_builder.pick_dashboard_price_rows(snap.get('价格主表') or [])
            ver_price_rows = folded_rows
        else:
            ver_price_rows = snap.get(DASHBOARD_PRICE_TABLE) or []
        expected_work_ver = pack_builder.digest(
            [ver_price_rows] + [snap.get(t, []) for t in DASHBOARD_SHARED_TABLES]
        )[:12]
        man_work_ver = manifest.get('workTablesVersion') or ''
        if expected_work_ver and man_work_ver != expected_work_ver:
            raise RuntimeError(
                f'发布自检失败：manifest.workTablesVersion({man_work_ver}) 与当前工作表版本({expected_work_ver})不一致'
            )
        if csv_dest:
            dash_csv = table_path(csv_dest, DASHBOARD_PRICE_TABLE)
            if not os.path.isfile(dash_csv):
                raise RuntimeError(f'发布自检失败：未找到落盘文件 {dash_csv}')
            _, written_rows = read_table(dash_csv)
            man_dash_rows = int(manifest.get('dashboardPriceRows') or 0)
            if len(written_rows) != man_dash_rows:
                raise RuntimeError(
                    f'发布自检失败：看板价格表.csv 实际行数({len(written_rows)}) 与 manifest.dashboardPriceRows({man_dash_rows})不一致'
                )

    @staticmethod
    def _normalize_unresolved_row_ids(tokens, row_by_id):
        """将未解析标记（既可能是纯行ID，也可能是 `行ID:明细` 复合标记）归一并去重为表内真实存在的行ID。"""
        out = []
        seen = set()
        for tok in (tokens or ()):
            s = str(tok or '').strip()
            if not s:
                continue
            if s in row_by_id:
                rid = s
            elif ':' in s:
                head = s.split(':', 1)[0].strip()
                rid = head if head in row_by_id else ''
            else:
                rid = ''
            if rid and rid not in seen:
                seen.add(rid)
                out.append(rid)
        return out

    def data_health(self):
        """2026-12-11 Bug 2 + P2-4/P2-5：返回加载/打包拒收坏行（rejects）、整组失效计数（droppedEmptyGroups）、
        以及国家产业默认呈现/对标表中引用了价格数据中不存在型号的未解析配置明细，供管理台查看与一键清理。"""
        with self.lock:
            active_pack = self.pack if self.app_mode != 'dashboard' else self.published_pack
            meta = (active_pack or {}).get('meta') or {}
            dp_by_id = {(r.get('行ID') or '').strip(): r for r in (self.tables.get('国家产业默认呈现') or ()) if (r.get('行ID') or '').strip()}
            bm_by_id = {(r.get('行ID') or '').strip(): r for r in (self.tables.get('对标表') or ()) if (r.get('行ID') or '').strip()}
            unresolved_dp_ids = self._normalize_unresolved_row_ids(meta.get('unresolvedDefaultPresentation'), dp_by_id)
            unresolved_bm_ids = self._normalize_unresolved_row_ids(meta.get('unresolvedBenchmark'), bm_by_id)

            tree_ind_by_bm = defaultdict(set)
            for tr in (self.tables.get('产品树') or ()):
                tb = (tr.get('品牌') or '').strip()
                tm = (tr.get('型号') or '').strip()
                ti = (tr.get('产业') or '').strip()
                if tb and tm and ti:
                    tree_ind_by_bm[(tb, tm)].add(ti)

            def _dp_item(rid):
                r = dp_by_id.get(rid) or {}
                return {
                    'rowId': rid,
                    'country': r.get('国家编码') or '',
                    'industry': r.get('产业') or '',
                    'brand': r.get('主品牌') or '',
                    'model': r.get('主型号') or '',
                    'config': ' / '.join(
                        v for v in (
                            r.get('主配置1') or '',
                            r.get('主配置2') or '',
                            r.get('主配置3') or '',
                            r.get('主配置4') or '',
                            r.get('主配置5') or '',
                        ) if v
                    ),
                    'sort': r.get('组序') or '',
                }

            def _bm_item(rid):
                r = bm_by_id.get(rid) or {}
                own_brand = r.get('主品牌') or ''
                own_model = r.get('主型号') or ''
                comp_brand = r.get('竞品品牌') or ''
                comp_model = r.get('竞品型号') or ''
                ind = (r.get('产业') or '').strip()
                if not ind:
                    own_inds = tree_ind_by_bm.get((own_brand.strip(), own_model.strip())) or set()
                    comp_inds = tree_ind_by_bm.get((comp_brand.strip(), comp_model.strip())) or set()
                    if len(own_inds) == 1:
                        ind = next(iter(own_inds))
                    elif own_inds and comp_inds and len(own_inds & comp_inds) == 1:
                        ind = next(iter(own_inds & comp_inds))
                    elif len(comp_inds) == 1:
                        ind = next(iter(comp_inds))
                return {
                    'rowId': rid,
                    'country': r.get('国家') or '',
                    'industry': ind,
                    'ownBrand': own_brand,
                    'ownModel': own_model,
                    'compBrand': comp_brand,
                    'compModel': comp_model,
                    'compConfig': ' / '.join(
                        v for v in (
                            r.get('竞品配置1') or '',
                            r.get('竞品配置2') or '',
                            r.get('竞品配置3') or '',
                            r.get('竞品配置4') or '',
                            r.get('竞品配置5') or '',
                        ) if v
                    ),
                }

            rejects = list(self.last_rejects or ())
            return {
                'rejectsCount': len(rejects),
                'rejectsFile': self.last_rejects_file,
                'rejects': rejects[:200],
                'droppedEmptyGroups': int(meta.get('droppedEmptyGroups') or 0),
                'unresolvedDefaultPresentation': [_dp_item(rid) for rid in unresolved_dp_ids],
                'unresolvedBenchmark': [_bm_item(rid) for rid in unresolved_bm_ids],
                'effectiveSalesRows': int(meta.get('salesCount') or 0),
                'rawSalesRows': len(self.tables.get('销量表') or ()),
                'tablesVersion': self.tables_version(),
            }

    def export_rejects_csv_bytes(self):
        with self.lock:
            rejects = list(self.last_rejects or ())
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
        return buf.getvalue().encode('utf-8-sig')

    def cleanup_unresolved(self, table, row_ids=None, operator='admin', expected_version=None):
        """P2-4：一键清理「国家产业默认呈现」或「对标表」中的未解析失效配置行（自动备份 + 实时刷新看板）。"""
        if table not in ('国家产业默认呈现', '对标表'):
            raise ValueError('仅支持清理「国家产业默认呈现」或「对标表」中的未解析配置')
        with self._publish_lock:
            with self.lock:
                self._check_expected_version_locked(expected_version)
                active_pack = self.pack if self.app_mode != 'dashboard' else self.published_pack
                meta = (active_pack or {}).get('meta') or {}
                key = 'unresolvedDefaultPresentation' if table == '国家产业默认呈现' else 'unresolvedBenchmark'
                row_by_id = {
                    (r.get('行ID') or '').strip(): r
                    for r in (self.tables.get(table) or ())
                    if (r.get('行ID') or '').strip()
                }
                allowed = self._normalize_unresolved_row_ids(meta.get(key), row_by_id)
                if row_ids:
                    want = set(self._normalize_unresolved_row_ids(row_ids, row_by_id))
                    targets = [rid for rid in allowed if rid in want]
                else:
                    targets = allowed
                if not targets:
                    return {'ok': True, 'table': table, 'deleted': 0, 'tablesVersion': self.tables_version()}
                res = self.apply(
                    table,
                    [],
                    deletes=targets,
                    reason=f'清理{table}未解析失效配置（{len(targets)}行）',
                    operator=operator,
                    expected_version=expected_version,
                )
                return {
                    'ok': True,
                    'table': table,
                    'deleted': res.get('deleted', len(targets)),
                    'backupId': res.get('backupId'),
                    'tablesVersion': res.get('tablesVersion'),
                }

    def export_dashboard_zip(self, operator='system'):
        if self.app_mode == 'dashboard':
            raise PublishForbiddenError('纯看板只读实例不支持导出发布包')
        with self.lock:
            snap = {t: [dict(r) for r in (self.tables.get(t) or [])] for t in ALL_STORE_TABLES}
            use_from_raw = self._explicit_dash_source != 'direct-maintained'
            dash_src = self._explicit_dash_source
        return dashboard_publish.export_dashboard_zip_bytes(
            snap, operator=operator, from_raw=use_from_raw, dashboard_source=dash_src,
        )
