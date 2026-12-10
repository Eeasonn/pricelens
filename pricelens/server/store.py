# ============================================================
# 数据服务（2026-12-01）：10 张表的内存镜像 + 写入流水线 + 打包 + 清洁检查。
# 写入流水线（行编辑、整表导入、清洁检查处理、备份恢复共用）：
#   校验 → 有错默认整批拒（partial 只写通过的行）→ 写前备份 → 各表先写 tmp、全部成功后依次原子替换
#   → 最后才换内存引用 → 增量重打包。
# 落盘中途失败：内存拉回磁盘状态并抛 WriteFailed（说明哪些表已写入 / 未写入）；
# 重打包失败：数据不回退，维持旧包并在包的 meta 里记下错误（2026-12-04 审计 F-06 / F-07）。
# 全部规则通用：没有针对具体型号 / 品牌 / 国家的逻辑。
# ============================================================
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
import pack_builder
import raw_cleaner
import validate as V
from tables import (CANDIDATE_GROUP_COLS, COLUMN_ALIASES, CONFIG_COLS, DASHBOARD_PRICE_TABLE, DASHBOARD_TABLES,
                    DATE_COLUMNS, LINK_COLUMNS, LINK_SOURCE_AUTO, LINK_SOURCE_MANUAL, MINOR_COLS, RECRAWL_DONE,
                    RECRAWL_OPEN, TABLES, _unlink_quiet, alloc_row_ids, candidate_group_key_of, effective_minor_of,
                    expand_legacy_brand_order_rows, normalize_promo_platforms, recrawl_key_of, replace_file_atomic,
                    row_key_of, serialize_table, table_path, write_tmp)
from storage import (CLEAN_LOG_COLS, CsvStorage, TableCommitError,
                     _decode_csv_bytes_to_rows, _needs_row_id_normalization, normalize_table_row_ids)

_INDUSTRY_ZH_BY_CODE = {v: k for k, v in pack_builder.INDUSTRY_CODE.items()}

# 价格主表导入模板末尾的四列（不落表）：新型号 / 新平台 / 新国家声明
EXTRA_PRICE_COLS = ['新增型号', '系列', '新增平台', '新增国家']
# 清洁检查默认阈值（可通过 clean-config.json 与管理台「阈值设置」调整并持久化）
DEFAULT_CLEAN = {
    'outlier_factor': 1.8,        # 极值：同国×币种×品牌×型号×配置1-2 本币成交价偏离历史中位 >×1.8 或 <÷1.8
    'mom_ratio': 0.20,            # 环比异常：同平台相邻有价周本币成交价变化 > ±20%
    'cross_platform_ratio': 0.25, # 跨平台偏离：同国同品同配置同周多平台，本币成交价偏离当周中位 > ±25%
    'version_diff_ratio': 0.25,   # 同周候选价差：同周同平台多候选本币成交价（最高/最低 - 1）> 25%
    'rrp_ratio_high': 2.0,        # 划线价 / 成交价 > 2.0
    'rrp_ratio_low': 1.0,         # 划线价 / 成交价 < 1.0
}
CLEAN = DEFAULT_CLEAN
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


_URL_OK_RE = re.compile(r'^https?://', re.I)
_ERR_PARAM_RE = re.compile(r'([0-9]+(?:\.[0-9]+)?|「[^」]{1,60}」|『[^』]{1,60}』|[A-Z]{2,6}\d{0,7})')


def _link_unit_key(row):
    ind = (row.get('产业') or '').strip()
    minor = effective_minor_of(row) if ind else (
        (row.get('网络制式') or '').strip(),
        (row.get('材质') or '').strip(),
    )
    return (
        (row.get('国家') or row.get('国家编码') or '').strip(),
        (row.get('品牌') or '').strip(),
        (row.get('型号') or '').strip(),
        *((row.get(c) or '').strip() for c in CONFIG_COLS),
        (row.get('平台') or '').strip(),
        minor,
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
        if not uk[0] or not uk[1] or not uk[2] or not uk[7] or not wk:
            continue
        by_unit_week[uk][wk].append(r)

    def _pick_url_in_week(rows_in_week):
        trusted = [r for r in rows_in_week if (r.get('采信') or '').strip() == '是']
        pool = trusted if trusted else rows_in_week
        # 先按 Store._pick_week_row 规则择出优胜候选；若优胜候选无有效链接，再同周次选有链接且价最低候选
        best = Store._pick_week_row(pool)
        if best:
            u = (best.get('链接') or '').strip()
            if u and _URL_OK_RE.match(u):
                return u, (best.get('产业') or '').strip()
        with_url = [r for r in pool if _URL_OK_RE.match((r.get('链接') or '').strip())]
        if not with_url and trusted:
            with_url = [r for r in rows_in_week if _URL_OK_RE.match((r.get('链接') or '').strip())]
        picked = Store._pick_week_row(with_url) if with_url else None
        return ((picked.get('链接') or '').strip(), (picked.get('产业') or '').strip()) if picked else ('', '')

    derived = {}
    derived_ind = {}
    for uk, weeks_map in by_unit_week.items():
        for wk in sorted(weeks_map.keys(), reverse=True):
            url, ind_val = _pick_url_in_week(weeks_map[wk])
            if url:
                derived[uk] = url
                derived_ind[uk] = ind_val
                break

    existing_by_key = {}
    ordered_existing_keys = []
    for r in existing_link_rows:
        uk = _link_unit_key(r)
        if uk not in existing_by_key:
            existing_by_key[uk] = r
            ordered_existing_keys.append(uk)

    next_rows = []
    created = 0
    updated = 0
    preserved_manual = 0
    handled = set()
    need_alloc = []

    for uk in ordered_existing_keys:
        handled.add(uk)
        old = existing_by_key[uk]
        src = (old.get('链接来源') or '').strip()
        old_url = (old.get('链接') or '').strip()
        if src == LINK_SOURCE_MANUAL and not force_reset_manual:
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
            '平台': uk[7],
            '品牌': uk[1],
            '型号': uk[2],
            '配置1': uk[3],
            '配置2': uk[4],
            '配置3': uk[5],
            '配置4': uk[6],
            '网络制式': uk[8][0],
            '材质': uk[8][1],
            '链接': auto_url,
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
            '平台': uk[7],
            '品牌': uk[1],
            '型号': uk[2],
            '配置1': uk[3],
            '配置2': uk[4],
            '配置3': uk[5],
            '配置4': uk[6],
            '网络制式': uk[8][0],
            '材质': uk[8][1],
            '链接': auto_url,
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


def _normalize_err_pattern(reason):
    msg = str(reason or '').strip()
    if not msg:
        return '未知错误'
    if '与该币种现有汇率中位数' in msg:
        return '汇率不合理（与中位数相差超过 ±50%）'
    if '只差大小写 / 空格 / 标点' in msg:
        return '型号/平台名称仅差大小写、空格或标点变体'
    if '不在名录' in msg and '国家编码' in msg:
        return '国家编码未登记'
    if '不在现有平台名录' in msg:
        return '平台未登记'
    if '型号未在产品树定义' in msg:
        return '型号未在产品树定义'
    if '行键与' in msg:
        return '行键与已有行或文件内其他行重复'
    if '相差超过 1%' in msg:
        return '美元价与本币价 ÷ 汇率偏差超过 1%'
    return _ERR_PARAM_RE.sub('*', msg)[:80]


def build_error_groups(val_errors):
    """P0-5：按归一化原因聚合校验错误，并生成每组代表性样本与前 20 组汇总。"""
    groups = {}
    for err in val_errors:
        reasons = err.get('reasons') or []
        first_reason = reasons[0] if reasons else '校验不通过'
        key = _normalize_err_pattern(first_reason)
        g = groups.get(key)
        sugg = (err.get('suggestions') or [''])[0]
        sfield = (err.get('suggestFields') or [''])[0]
        if g is None:
            g = {
                'key': key,
                'reason': key,
                'count': 0,
                'sampleLines': [],
                'sampleDetails': [],
                'suggestion': sugg,
                'suggestField': sfield,
                '_rep': err,
            }
            groups[key] = g
        g['count'] += 1
        ln = err.get('line')
        if ln is not None and len(g['sampleLines']) < 5:
            g['sampleLines'].append(ln)
            g['sampleDetails'].append({'line': ln, 'message': first_reason, 'suggestion': sugg, 'suggestField': sfield})
        if not g['suggestion'] and sugg:
            g['suggestion'] = sugg
            g['suggestField'] = sfield

    ordered = sorted(groups.values(), key=lambda x: (-x['count'], x['key']))
    rep_errors = [g['_rep'] for g in ordered[:50]]
    seen_lines = {e.get('line') for e in rep_errors}
    for err in val_errors:
        if len(rep_errors) >= 50:
            break
        if err.get('line') not in seen_lines:
            seen_lines.add(err.get('line'))
            rep_errors.append(err)
    public_groups = [{k: v for k, v in g.items() if k != '_rep'} for g in ordered[:20]]
    return public_groups, rep_errors


_CACHE_KEY_RE = re.compile(r'^[0-9a-f]{12,64}$')
_COMPARE_PRIORITY = {'error': 0, 'review': 1, 'duplicate_dropped': 2, 'clean': 3}


def _compare_sort_key(row):
    return (
        _COMPARE_PRIORITY.get(row.get('outcome'), 9),
        0 if row.get('transforms') else 1,
        int(row.get('line') or 0),
    )


def _enrich_comparison_with_errors(cleaned, val_errors):
    comp_rows = cleaned.get('comparisonRows') or []
    err_by_line = {e.get('line'): e for e in val_errors if e.get('line') is not None}
    for row in comp_rows:
        err = err_by_line.get(row.get('line'))
        if err:
            row['outcome'] = 'error'
            row['action'] = 'error'
            row['issues'] = list(err.get('reasons') or [])
            row['suggestions'] = list(err.get('suggestions') or [])
    summary = {
        'totalRows': len(comp_rows),
        'cleanCount': sum(1 for r in comp_rows if r.get('outcome') == 'clean'),
        'errorCount': sum(1 for r in comp_rows if r.get('outcome') == 'error'),
        'reviewCount': sum(1 for r in comp_rows if r.get('outcome') == 'review'),
        'duplicateDroppedCount': sum(1 for r in comp_rows if r.get('outcome') == 'duplicate_dropped'),
        'transformedCount': sum(1 for r in comp_rows if r.get('transforms')),
    }
    cleaned['comparisonSummary'] = summary
    sorted_rows = sorted(comp_rows, key=_compare_sort_key)
    return summary, sorted_rows[:100]


def _filter_comparison_rows(comp_rows, outcome='all', transform='', q=''):
    out_filter = (outcome or 'all').strip()
    tf_filter = (transform or '').strip()
    needle = (q or '').strip().lower()
    matched = []
    for row in comp_rows:
        if out_filter and out_filter != 'all':
            if out_filter == 'transformed':
                if not row.get('transforms'):
                    continue
            elif out_filter in ('new', 'update', 'unchanged', 'skip'):
                if row.get('action') != out_filter:
                    continue
            elif row.get('outcome') != out_filter:
                continue
        if tf_filter and tf_filter not in (row.get('transforms') or ()):
            continue
        if needle:
            hay = [str(row.get('line') or '')]
            hay.extend(str(x) for x in (row.get('issues') or ()))
            hay.extend(str(x) for x in (row.get('transforms') or ()))
            hay.extend(str(v) for v in (row.get('before') or {}).values())
            hay.extend(str(v) for v in (row.get('after') or {}).values())
            if not any(needle in h.lower() for h in hay if h):
                continue
        matched.append(row)
    matched.sort(key=_compare_sort_key)
    return matched


class Store:
    def __init__(self, data_dir, storage=None, app_mode='full', dashboard_data_dir=None):
        self.data_dir = data_dir
        self.app_mode = app_mode if app_mode in ('full', 'dashboard', 'datatool') else 'full'
        self.dashboard_data_dir = str(dashboard_data_dir or '').strip()
        self.storage = storage or CsvStorage(data_dir)
        self.lock = threading.RLock()
        self._publish_lock = threading.Lock()
        self._job_sem = threading.Semaphore(1)
        self._compare_lru_lock = threading.Lock()
        self._compare_lru = (None, None, None, None)
        self.builder = pack_builder.PackBuilder()
        self._pub_builder = pack_builder.PackBuilder()
        self.tables = {}
        self.columns = {}
        self.pack = None
        self.pack_bytes = None
        self.pack_gzip_bytes = None
        self.published_pack = None
        self.published_pack_bytes = None
        self.published_pack_gzip_bytes = None
        self.last_repack_error = None  # 最近一次重打包失败 {message, at}；下一次打包成功即清空
        self._tables_version = None
        self._publish_meta = None
        self._last_publish_check = 0.0
        self._last_manifest_mtime_ns = None
        self._draft_snap = (None, None, None)
        self._published_snap = (None, None, None)
        self._ping_snap = {
            'appMode': self.app_mode,
            'hasPack': False,
            'rebuildError': None,
            'meta': None,
            'draftMeta': None,
            'publishMeta': None,
            'hasUnpublishedChanges': False,
        }
        self._clean_cache = None
        self._adj_cache = None
        self.pack_path = os.path.join(data_dir, 'latest-pack.json')
        self.log_path = os.path.join(data_dir, 'clean-log.csv')
        self.clean_config_path = os.path.join(data_dir, 'clean-config.json')
        self.raw_aliases_path = os.path.join(data_dir, 'raw-aliases.json')
        self.import_review_path = os.path.join(data_dir, 'import-review-batches.json')
        self.raw_cache_dir = os.path.join(data_dir, 'tmp', 'raw-clean-cache')
        self.raw_upload_dir = os.path.join(data_dir, 'tmp', 'raw-uploads')
        self._jobs_lock = threading.Lock()
        self._raw_jobs = {}
        self._clean_config = self._load_clean_config()
        self.reload()

    # ---------------- 读 ----------------

    def _compute_tables_version_locked(self):
        if self.app_mode == 'dashboard':
            return pack_builder.digest([self.tables.get(t, []) for t in DASHBOARD_TABLES])[:12]
        return pack_builder.digest([self.tables.get(t, []) for t in TABLES])[:12]

    def _csv_dashboard_read_dir(self):
        if self.dashboard_data_dir:
            return os.path.abspath(self.dashboard_data_dir)
        if os.path.exists(table_path(self.data_dir, DASHBOARD_PRICE_TABLE)):
            return self.data_dir
        pub_sub = os.path.join(self.data_dir, 'dashboard')
        if os.path.exists(table_path(pub_sub, DASHBOARD_PRICE_TABLE)):
            return pub_sub
        return self.data_dir

    def reload(self):
        with self.lock:
            if self.app_mode == 'dashboard':
                if self.storage.mode == 'mysql':
                    dash_storage = self.storage
                else:
                    dash_dir = self._csv_dashboard_read_dir()
                    dash_storage = self.storage if os.path.abspath(dash_dir) == os.path.abspath(self.data_dir) else CsvStorage(dash_dir)
                dash_tbls = dash_storage.load_dashboard_tables()
                self.columns = {t: list(DASHBOARD_TABLES[t]['columns']) for t in DASHBOARD_TABLES}
                self.tables = {t: dash_tbls.get(t, []) for t in DASHBOARD_TABLES}
                self._publish_meta = dash_storage.load_dashboard_publish_meta()
                self._last_publish_check = time.monotonic()
            else:
                for t in TABLES:
                    cols, rows = self.storage.load_table(t)
                    self.columns[t] = cols or list(TABLES[t]['columns'])
                    self.tables[t] = rows
            self._tables_version = self._compute_tables_version_locked()
            self._repack()
            self._load_published_layer_locked(auto_bootstrap=True)
            self._refresh_read_snapshots_locked()

    @staticmethod
    def _encode_wire_pack(pack):
        if not pack:
            return None, None
        wire_pack = {**pack, 'sales': []} if pack.get('salesPackB64') else pack
        raw = json.dumps(wire_pack, ensure_ascii=False, separators=(',', ':')).encode('utf-8')
        gz = gzip.compress(raw, compresslevel=6, mtime=0)
        return raw, gz

    def _refresh_read_snapshots_locked(self):
        ver = self._tables_version or (self.pack.get('tablesVersion') if isinstance(self.pack, dict) else None)
        self._draft_snap = (ver, self.pack_bytes, self.pack_gzip_bytes)
        pub_ver = self.published_pack.get('tablesVersion') if isinstance(self.published_pack, dict) else None
        self._published_snap = (pub_ver, self.published_pack_bytes, self.published_pack_gzip_bytes)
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
            'rebuildError': rebuild_error,
            'meta': live_meta,
            'draftMeta': draft_meta if self.app_mode != 'dashboard' else None,
            'publishMeta': dict(self._publish_meta) if isinstance(self._publish_meta, dict) else None,
            'hasUnpublishedChanges': self.has_unpublished_changes(),
        }

    def _set_published_pack_locked(self, pub_pack, manifest):
        self.published_pack = pub_pack
        self.published_pack_bytes, self.published_pack_gzip_bytes = self._encode_wire_pack(pub_pack)
        self._publish_meta = dict(manifest) if isinstance(manifest, dict) else None
        self._last_publish_check = time.monotonic()
        self._refresh_read_snapshots_locked()

    def _clear_published_pack_locked(self):
        self.published_pack = None
        self.published_pack_bytes = None
        self.published_pack_gzip_bytes = None
        self._publish_meta = None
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
            try:
                self._last_manifest_mtime_ns = os.stat(os.path.join(pub_dir, 'publish-manifest.json')).st_mtime_ns
            except OSError:
                self._last_manifest_mtime_ns = None

        if has_published:
            try:
                pub_pack = self._pub_builder.build(dash_tbls, dashboard_mode=True)
                self._set_published_pack_locked(pub_pack, meta)
                return
            except Exception:  # noqa: BLE001
                traceback.print_exc()

        if auto_bootstrap and self.has_tables() and self.pack is not None:
            try:
                snap = {t: [dict(r) for r in (self.tables.get(t) or [])] for t in TABLES}
                if self.storage.mode == 'mysql':
                    manifest, pub_pack = dashboard_publish.publish_to_mysql(
                        snap, self.storage, operator='bootstrap', builder=self._pub_builder,
                    )
                else:
                    manifest, pub_pack = dashboard_publish.publish_to_csv_dir(
                        snap, self._csv_publish_dir(), operator='bootstrap', builder=self._pub_builder,
                    )
                self._set_published_pack_locked(pub_pack, manifest)
                return
            except Exception:  # noqa: BLE001
                traceback.print_exc()

        self._clear_published_pack_locked()

    def refresh_dashboard_if_published(self, force=False):
        """检测正式看板发布层是否更新（MySQL pl_dashboard_publish_meta 或 data/dashboard/publish-manifest.json），有变化即原子热重载。
        写入大事务持锁期间不阻塞只读访客读取内存快照。"""
        if self.app_mode not in ('dashboard', 'full'):
            return False
        now = time.monotonic()
        min_interval = 0.25 if self.app_mode == 'dashboard' else 1.0
        if not force and (now - self._last_publish_check) < min_interval:
            return False
        if self.storage.mode != 'mysql':
            pub_dir = self._csv_dashboard_read_dir() if self.app_mode == 'dashboard' else self._csv_publish_dir()
            mpath = os.path.join(pub_dir, 'publish-manifest.json')
            try:
                mtime_ns = os.stat(mpath).st_mtime_ns
            except OSError:
                mtime_ns = None
            if mtime_ns is not None and mtime_ns == self._last_manifest_mtime_ns and self._publish_meta is not None:
                self._last_publish_check = now
                return False
            next_mtime_ns = mtime_ns
        else:
            next_mtime_ns = None
            st_lock = getattr(self.storage, '_lock', None)
            if not force and st_lock is not None:
                if not st_lock.acquire(blocking=False):
                    return False
                st_lock.release()
        if not force and not self.lock.acquire(blocking=False):
            return False
        if not force:
            self.lock.release()
        meta = self._read_published_meta_from_storage()
        with self.lock:
            self._last_publish_check = time.monotonic()
            if next_mtime_ns is not None:
                self._last_manifest_mtime_ns = next_mtime_ns
            new_ver = (meta or {}).get('publishVersion') or ''
            cur_ver = (self._publish_meta or {}).get('publishVersion') or ''
            if new_ver and new_ver != cur_ver:
                if self.app_mode == 'dashboard':
                    self.reload()
                else:
                    self._load_published_layer_locked(auto_bootstrap=False)
                return True
            if meta is not None and self._publish_meta is None:
                self._publish_meta = dict(meta)
                self._refresh_read_snapshots_locked()
        return False

    def has_tables(self):
        if self.app_mode == 'dashboard':
            return bool(self.tables.get(DASHBOARD_PRICE_TABLE))
        return bool(self.tables.get('价格主表'))

    def _repack(self):
        """从内存里的表重打包。打包抛错（例如 SKU id 冲突）不再让进程退出：维持旧包、在包的 meta 里记下错误、
        完整堆栈打进 stderr（2026-12-04 审计 F-07）。此前启动时这里一抛，服务器就起不来，要手工去 CSV 里删坏行。
        latest-pack.json 只是最近一次成功打包的落盘副本，服务器不读它（F-71）。"""
        self._clean_cache = None
        self._adj_cache = None
        with self._compare_lru_lock:
            self._compare_lru = (None, None, None, None)
        if not self.has_tables():
            self.pack, self.pack_bytes, self.pack_gzip_bytes = None, None, None
            self._refresh_read_snapshots_locked()
            return
        try:
            pack = self.builder.build(self.tables, dashboard_mode=(self.app_mode == 'dashboard'))
            wire_pack = {**pack, 'sales': []} if pack.get('salesPackB64') else pack
            pack_bytes = json.dumps(wire_pack, ensure_ascii=False, separators=(',', ':')).encode('utf-8')
            pack_gzip_bytes = gzip.compress(pack_bytes, compresslevel=6, mtime=0)
        except Exception as e:  # noqa: BLE001 —— 打包失败只降级，不上抛
            self._note_repack_failure(e)
            self._refresh_read_snapshots_locked()
            return
        self.pack, self.pack_bytes, self.pack_gzip_bytes = pack, pack_bytes, pack_gzip_bytes
        self.last_repack_error = None
        self._refresh_read_snapshots_locked()
        if self.app_mode == 'dashboard':
            return
        tmp = None
        try:
            os.makedirs(os.path.dirname(self.pack_path) or '.', exist_ok=True)
            tmp = write_tmp(self.pack_path, self.pack_bytes)
            replace_file_atomic(tmp, self.pack_path)
        except OSError:
            # 数据包在内存里已经是新的，只是落盘副本写不了（磁盘满等）；下次打包会再写
            try:
                if tmp and os.path.exists(tmp):
                    os.unlink(tmp)
            except OSError:
                pass
            traceback.print_exc()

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
        if self.lock.acquire(blocking=False):
            try:
                self._refresh_read_snapshots_locked()
                return self._draft_snap
            finally:
                self.lock.release()
        return self._draft_snap

    def publish_meta(self):
        with self.lock:
            return dict(self._publish_meta) if isinstance(self._publish_meta, dict) else None

    def work_publish_version(self):
        with self.lock:
            if not self.has_tables():
                return None
            return pack_builder.digest([self.tables.get(t, []) for t in pack_builder.PACK_TABLES])[:12]

    def has_unpublished_changes(self):
        with self.lock:
            if self.app_mode == 'dashboard' or not self.has_tables():
                return False
            work_ver = self.work_publish_version()
            pub_work_ver = (self._publish_meta or {}).get('workTablesVersion') or ''
            return bool(work_ver and pub_work_ver != work_ver)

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
        if self.lock.acquire(blocking=False):
            try:
                self._refresh_read_snapshots_locked()
                return self._published_snap
            finally:
                self.lock.release()
        return self._published_snap

    def ping_snapshot(self):
        if self.lock.acquire(blocking=False):
            try:
                self._refresh_read_snapshots_locked()
                return dict(self._ping_snap)
            finally:
                self.lock.release()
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
                     'required': s['required'], 'rows': len(self.tables.get(t, []))} for t, s in TABLES.items()]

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
            return {'total': total, 'rows': page, 'columns': cols}

    # ---------------- 校验 ----------------

    def _catalogs(self):
        return V.build_catalogs(self.tables)

    def _val_rows_for(self, table, upserts, replace=False):
        if replace:
            return upserts
        by_id = {(r.get('行ID') or '').strip(): r for r in self.tables[table] if (r.get('行ID') or '').strip()}
        out = []
        for line, row in upserts:
            rid = (row.get('行ID') or '').strip()
            old = by_id.get(rid)
            out.append((line, {**old, **row} if old is not None else row))
        return out

    def _ignored_ids_for(self, table, upserts, deletes=(), replace=False):
        existing_ids = {(r.get('行ID') or '').strip() for r in self.tables[table]} - {''}
        ignored = {str(x).strip() for x in deletes if str(x).strip()}
        if replace:
            incoming_ids = {(row.get('行ID') or '').strip() for _, row in upserts if (row.get('行ID') or '').strip()}
            ignored |= existing_ids - incoming_ids
        return ignored

    def validate(self, table, rows_with_line, replace=False, allow_week_mismatch=False):
        with self.lock:
            catalogs = self._catalogs()
            price_index = V.build_price_index(self.tables['价格主表']) if table in ('对标表', '国家产业默认呈现') else None
            val_rows = self._val_rows_for(table, rows_with_line, replace=replace)
            ignored_ids = self._ignored_ids_for(table, val_rows, replace=replace)
            results = V.validate_rows(
                table, val_rows, catalogs, self.tables[table], price_index,
                ignored_ids=ignored_ids, replace=replace, allow_week_mismatch=allow_week_mismatch,
            )
            ok_rows = self._ok_rows(val_rows, results)
            if ok_rows:
                present_ids = {r['rowId'] for r in results if r.get('rowId')}
                existing_ids = {(r.get('行ID') or '').strip() for r in self.tables[table]} - {''}
                delete_ids = (existing_ids - present_ids) if replace else set()
                plan = self._plan_write(table, ok_rows, delete_ids, replace)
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
            return results

    # ---------------- 写 ----------------

    def apply(self, table, upserts, deletes=(), reason='编辑', operator='system', partial=False, replace=False,
              expected_version=None, patch=False, register_new_configs=False, allow_week_mismatch=False):
        """写入流水线。upserts = [(line, row)]；deletes = [行ID]。
        返回 {results, summary, backupId, packVersion, deleted, packError}。有错且非 partial → 抛 WriteRejected；
        版本不匹配 → 抛 VersionConflict（409）；patch=True 时支持仅传改动列（如 {行ID, 采信}）与表内原行合并后校验。
        落盘中途失败 → 抛 WriteFailed（内存已拉回磁盘状态）；重打包失败不抛，由 packError 如实带回。"""
        with self.lock:
            self._check_expected_version_locked(expected_version)
            if patch and not replace:
                upserts = self._val_rows_for(table, upserts, replace=False)
            catalogs = self._catalogs()
            price_index = V.build_price_index(self.tables['价格主表']) if table in ('对标表', '国家产业默认呈现') else None
            val_rows = self._val_rows_for(table, upserts, replace=replace)
            ignored_ids = self._ignored_ids_for(table, val_rows, deletes=deletes, replace=replace)
            results = V.validate_rows(
                table, val_rows, catalogs, self.tables[table], price_index,
                ignored_ids=ignored_ids, replace=replace, allow_week_mismatch=allow_week_mismatch,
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
            if replace:
                delete_ids |= existing_ids - present_ids - {''}
            ok_rows = self._ok_rows(val_rows, results)
            if replace and partial and not ok_rows and errors and existing_ids and delete_ids >= existing_ids:
                raise WriteRejected(results, '整表替换模式下没有任何通过校验的行，已拒绝清空表')
            plan = self._plan_write(table, ok_rows, delete_ids, replace, register_new_configs=register_new_configs)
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
                re_results = V.validate_rows(
                    table, remaining, catalogs, self.tables[table], price_index,
                    ignored_ids=ignored_ids, replace=replace, allow_week_mismatch=allow_week_mismatch,
                )
                results = sorted([*re_results, *rejected_map.values()], key=lambda x: x['line']) + delete_errs
                if replace:
                    present_ids = {r['rowId'] for r in results if r['rowId']}
                    delete_ids = {rid for rid in deletes if rid in existing_ids and rid not in both_ids} | (existing_ids - present_ids - {''})
                ok_rows = self._ok_rows(val_rows, results)
                if replace and partial and not ok_rows and existing_ids and delete_ids >= existing_ids:
                    raise WriteRejected(results, '整表替换模式下没有任何通过校验的行，已拒绝清空表')
                plan = self._plan_write(table, ok_rows, delete_ids, replace, register_new_configs=register_new_configs)
            if not replace and table in ('国家默认平台', '产品树'):
                self._check_referential_integrity_locked(table, plan['rows'], results)
            if not ok_rows and not delete_ids:
                return {'results': results, 'summary': V.summarize(results), 'backupId': None,
                        'tablesVersion': self.tables_version(),
                        'packVersion': self.pack and self.pack['tablesVersion'], 'deleted': 0, 'packError': None}
            link_sync = None
            if table == '价格主表':
                link_rows, link_stats = sync_links_from_prices(
                    plan['rows'], self.tables.get('链接运营表') or [], force_reset_manual=False,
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
            backup_id = self.storage.create_backup(touched, self.tables, reason, operator, row_counts=row_counts)
            # 各表的新内容先全部落盘成功，才换内存引用、再重打包：中途任何一步失败都不会留下
            # 「内存是新数据、磁盘还是旧数据」的半状态（2026-12-04 审计 F-06）
            staged = {table: (self.columns[table], plan['rows'])}
            if plan['recrawlTouch'] and plan['newRows']:
                tasks = self._resolve_recrawl_tasks(plan['newRows'])
                if tasks is not self.tables.get('补采任务'):
                    staged['补采任务'] = (self.columns['补采任务'], tasks)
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
            self._tables_version = self._compute_tables_version_locked()
            self._repack()
            alloc_ids = plan.get('allocatedIds') or {}
            for r in results:
                if r.get('status') == 'new' and not r.get('rowId') and r.get('line') in alloc_ids:
                    r['rowId'] = alloc_ids[r['line']]
            return {'results': results, 'summary': V.summarize(results), 'backupId': backup_id,
                    'tablesVersion': self.tables_version(),
                    'packVersion': self.pack and self.pack['tablesVersion'], 'deleted': len(delete_ids),
                    'packError': self._pack_error('数据已写入，但数据包生成失败（图表可能不是最新，请查看服务器日志）')}

    def _check_referential_integrity_locked(self, table, next_rows, results):
        """非整表替换模式下，拒绝删除或改名仍被「价格主表」引用的国家编码（国家默认平台）或 (品牌, 型号)（产品树）。"""
        price_rows = self.tables.get('价格主表') or ()
        if not price_rows:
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
            ref_counts = Counter((r.get('国家编码') or '').strip() for r in price_rows)
            blocked_msgs = []
            for cc_v in removed_ccs:
                cnt = ref_counts.get(cc_v, 0)
                if cnt <= 0:
                    continue
                msg = f'国家编码「{cc_v}」仍被价格主表中的 {cnt} 条记录引用，无法删除或改码；请先迁移或删除对应的价格主表记录'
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
            if blocked_msgs:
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
            ref_ibm_counts = Counter(
                ((r.get('产业') or '').strip(), (r.get('品牌') or '').strip(), (r.get('型号') or '').strip())
                for r in price_rows
            )
            ref_bm_counts = Counter(
                ((r.get('品牌') or '').strip(), (r.get('型号') or '').strip())
                for r in price_rows
            )
            blocked_msgs = []
            reported_bms = set()
            for ind_v, br_v, mo_v in removed_ibms:
                cnt = ref_ibm_counts.get((ind_v, br_v, mo_v), 0)
                if cnt <= 0:
                    continue
                reported_bms.add((br_v, mo_v))
                msg = f'产品树型号「{br_v} {mo_v}」（{ind_v}）仍被价格主表中的 {cnt} 条记录引用，无法删除或改名；请先迁移或删除对应的价格主表记录'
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
                cnt = ref_bm_counts.get((br_v, mo_v), 0)
                if cnt <= 0:
                    continue
                msg = f'产品树型号「{br_v} {mo_v}」仍被价格主表中的 {cnt} 条记录引用，无法删除或改名；请先迁移或删除对应的价格主表记录'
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
            if blocked_msgs:
                raise WriteRejected(results, '；'.join(blocked_msgs))

    @staticmethod
    def _ok_rows(upserts, results):
        ok_lines = {r['line'] for r in results if r['status'] in ('update', 'new') and r['line'] is not None}
        return [(line, row) for line, row in upserts if line in ok_lines]

    def _plan_write(self, table, ok_rows, delete_ids, replace, register_new_configs=False):
        """按通过校验的行算出主表的新内容，以及价格主表写入时各联动表要补什么。
        只读现有内存状态、不改任何东西。返回 {rows, newRows, conflicts, newModels, newCountries, newWeeks, recrawlTouch}。"""
        new_models = []
        new_countries = []
        new_weeks = []
        recrawl_touch = False
        if table == '价格主表':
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
                if ser and key_m not in batch_series_by_model:
                    batch_series_by_model[key_m] = ser
                probe = {'产业': key_m[0], '品牌': key_m[1], '型号': key_m[2],
                         **{c: (row.get(c) or '').strip() for c in CONFIG_COLS}}
                tree_k = row_key_of('产品树', probe)
                if (row.get('新增型号') or '').strip() == '是':
                    new_models.append(row)
                    existing_tree_keys.add(tree_k)
                elif key_m in batch_series_by_model:
                    # 同批前面行已声明新增该型号，后续行若带了不同配置也一并补进产品树
                    if tree_k not in existing_tree_keys:
                        existing_tree_keys.add(tree_k)
                        new_models.append({**row, '系列': ser or batch_series_by_model[key_m]})
                elif register_new_configs and key_m in tree_meta_by_model and tree_k not in existing_tree_keys:
                    # 已有型号本周出现新配置（如新增 16+1TB），自动登记到产品树并继承既有系列与传播名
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
            # 新价格行（新插入，行ID 原不在表内）命中「待补采」任务的定位键时，
            # 补采任务表随本次写入一起备份并自动置「已补录」（通用规则）
            open_keys = {recrawl_key_of(t) for t in (self.tables.get('补采任务') or [])
                         if (t.get('状态') or '').strip() == RECRAWL_OPEN}
            if open_keys:
                existing_before = {(r.get('行ID') or '').strip() for r in self.tables[table]}
                recrawl_touch = any(
                    (row.get('行ID') or '').strip() not in existing_before and recrawl_key_of(row) in open_keys
                    for _, row in ok_rows
                )
        rows, new_rows, conflicts, trust_conflicts, rank_conflicts, alloc_by_line = self._merge_rows(table, ok_rows, delete_ids, replace, new_countries)
        return {'rows': rows, 'newRows': new_rows, 'conflicts': conflicts, 'trustConflicts': trust_conflicts,
                'rankConflicts': rank_conflicts, 'allocatedIds': alloc_by_line,
                'newModels': new_models, 'newCountries': new_countries, 'newWeeks': new_weeks, 'recrawlTouch': recrawl_touch}

    def _merge_rows(self, table, ok_rows, delete_ids, replace, new_countries):
        """主表的新内容 = 去掉要删的行，再合入通过校验的行。返回 (rows, newRows, conflicts)，不改现有内存状态。
        - 增量（upsert）模式：行ID 已在表内的行只覆盖输入里出现的列，缺失列保留原值（2026-12-04 审计 F-12）；
        - 整表替换（replace）模式：文件即全表，没出现的列就是空；
        - 新行一律按整行（缺的列 = 空）。
        日期列统一规范化成 YYYY-MM-DD（文件导入与行内编辑同一条路，审计 F-29）。
        conflicts = {line: 表内另一行的行ID}：合并出来的行键撞上了别的行（见 apply）。"""
        cols = self.columns[table]
        rows = [dict(r) for r in self.tables[table] if (r.get('行ID') or '').strip() not in delete_ids]
        pos = {(r.get('行ID') or '').strip(): i for i, r in enumerate(rows)}
        catalogs = self._catalogs()
        # 把本批新登记的国家元数据并入 catalogs，供同批后续行 autofill 国家名/区域/币种
        if table == '价格主表' and new_countries:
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
        new_lines = []
        entries = []  # (line, 合并后的行)：行ID 分配完后用来把撞键的原因写回对应行
        for line, row in ok_rows:
            rid = (row.get('行ID') or '').strip()
            old = rows[pos[rid]] if rid in pos else None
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
            if table == '价格主表':
                clean['版本'] = clean['版本'] or '1'
                clean = V.autofill_price_row(clean, catalogs)
                if old is not None:
                    # 本币价或汇率改了、美元价没跟着改：美元价按 价格 ÷ 汇率 重算
                    for usd_col, local_col in (('平台成交价(美元)', '平台成交价'), ('平台划线价(美元)', '平台划线价')):
                        moved = clean[local_col] != old.get(local_col, '') or clean['汇率(本币/美元)'] != old.get('汇率(本币/美元)', '')
                        if moved and clean[usd_col] == (old.get(usd_col) or '').strip():
                            clean[usd_col] = ''
                    clean = V.autofill_price_row(clean, catalogs)
            if old is not None:
                rows[pos[rid]] = clean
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
        return rows, new_rows, conflicts, trust_conflicts, rank_conflicts, alloc_by_line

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

    def _resolve_recrawl_tasks(self, new_price_rows):
        """通用规则（2026-12-02 待办 61）：同一 周 × 产品 × 平台 出现新的价格行时，
        对应「待补采」任务自动置为「已补录」，关联行ID 记下命中的价格行。只按补采定位键
        （国家 × 产业 × 品牌 × 型号 × 配置 × 次要配置 × 平台 × 周）匹配，不按具体
        型号 / 品牌 / 国家分支。返回补采任务表的新内容（没有变化 = 原列表）；落盘由 _commit 统一做。"""
        tasks = self.tables.get('补采任务') or []
        if not tasks:
            return tasks
        hit_ids = {}
        for r in new_price_rows:
            rid = (r.get('行ID') or '').strip()
            k = recrawl_key_of(r)
            if rid and k not in hit_ids:
                hit_ids[k] = rid
        if not hit_ids:
            return tasks
        out = list(tasks)
        changed = False
        for i, t in enumerate(out):
            if (t.get('状态') or '').strip() != RECRAWL_OPEN:
                continue
            if recrawl_key_of(t) in hit_ids:
                out[i] = {**t, '状态': RECRAWL_DONE, '关联行ID': hit_ids[recrawl_key_of(t)]}
                changed = True
        return out if changed else tasks

    def _commit(self, staged):
        """把若干张表的新内容持久化：CSV 模式下先写 tmp+fsync 再依次 os.replace；MySQL 模式下在同一事务中原子提交。
        提交前统一规范化缺失/重复的 行ID，保证内存 Store.tables 与 CSV / MySQL 物理落盘完全同构。
        任何一步失败都会把内存拉回持久化状态，并抛 WriteFailed 说明哪些表已写入、哪些没有（2026-12-04 审计 F-06）。"""
        norm_staged = {}
        for name, payload in staged.items():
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
            self.storage.commit_tables(norm_staged, prev_tables=self.tables)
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
        return cols + EXTRA_PRICE_COLS if table == '价格主表' else cols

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
                last_named_col = next((c for c in reversed(cols) if c), '')
                for line in it:
                    first = last + 1  # 这条记录的第一行在文件里的行号
                    last = reader.line_num
                    if first - 1 > xlsx_io.MAX_ROWS:
                        raise ValueError(xlsx_io.row_limit_message())
                    if not any(x.strip() for x in line):
                        continue
                    row_obj = {c: (line[i] if i < len(line) else '') for i, c in enumerate(cols) if c}
                    if len(line) > len(cols) and last_named_col:
                        row_obj[last_named_col] = row_obj.get(last_named_col, '') + ',' + ','.join(line[len(cols):])
                    numbered.append((first, row_obj))
            except csv.Error as e:
                raise ValueError(f'csv 文件读不了（单元格超长或引号没有闭合）：{e}') from e
        rows = [r for _, r in numbered]
        # 旧模板的列名别名 → 现名（价格主表「采集批次」→「版本」、链接运营表旧列名→新列名；旧模板照样能导；同时出现两列则拒绝防静默覆盖）
        if table in ('价格主表', '链接运营表'):
            from tables import TABLE_COLUMN_ALIASES
            rename = {old: new for new, olds in COLUMN_ALIASES.items() for old in olds}
            for new, olds in TABLE_COLUMN_ALIASES.get(table, {}).items():
                for old in olds:
                    rename[old] = new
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
        # 兼容 Excel 常见斜杠/单数字日期（2026/9/1 → 2026-09-01），落盘统一 ISO 格式。
        # 按列名匹配全部日期列，含时间匹配表的「起始日(周一)」「结束日(周日)」（审计 F-14 / F-33）
        for r in rows:
            for dcol in DATE_COLUMNS:
                if dcol in r and r[dcol]:
                    nd = V.normalize_date(r[dcol])
                    if nd:
                        r[dcol] = nd
        known = set(self.template_columns(table))
        missing = [c for c in TABLES[table]['required'] if c not in cols]
        unknown = [c for c in cols if c and c not in known]
        if (missing or unknown) and table == '价格主表':
            is_raw, sheet, matched = raw_cleaner.detect_raw_full_table(data)
            if is_raw:
                raise raw_cleaner.RawFullTableDetected(sheet=sheet, matched_columns=matched)
        if missing:
            raise ValueError(f'缺少必填列：{"、".join(missing)}（模板列见导出文件）')
        if unknown:
            raise ValueError(f'有不认识的列：{"、".join(unknown[:10])}（请用导出的模板）')
        return numbered

    # ---------------- 备份 ----------------

    def backups(self):
        with self.lock:
            return self.storage.list_backups()

    def restore(self, backup_id, operator='system', expected_version=None, also_publish=False):
        if isinstance(operator, bool):
            also_publish = operator
            if isinstance(expected_version, str) and not _CACHE_KEY_RE.fullmatch(expected_version) and expected_version != '*':
                operator = expected_version
                expected_version = None
            else:
                operator = 'system'
        with self.lock:
            self._check_expected_version_locked(expected_version)
            manifest, staged = self.storage.load_backup(backup_id)
            names = [t for t in manifest.get('tables', {}) if t in staged]
            if not names:
                raise ValueError('该备份里没有可恢复的数据表')
            if '价格主表' in staged and '链接运营表' not in staged:
                p_payload = staged['价格主表']
                if isinstance(p_payload, bytes):
                    _, restored_price_rows = _decode_csv_bytes_to_rows('价格主表', p_payload)
                else:
                    restored_price_rows = list(p_payload[1])
                cur_links = self.tables.get('链接运营表') or []
                next_links, link_stats = sync_links_from_prices(
                    restored_price_rows, cur_links, force_reset_manual=False,
                )
                if link_stats.get('changed'):
                    names.append('链接运营表')
                    staged['链接运营表'] = (list(TABLES['链接运营表']['columns']), next_links)
            row_counts = {t: len(self.tables.get(t, [])) for t in names}
            bid = str(backup_id)
            pre = self.storage.create_backup(names, self.tables, f'恢复前-{bid}'[:40], operator, row_counts=row_counts)
            # 备份数据走统一事务提交；CSV 模式保留原字节写入与逐表 tmp+replace（审计 F-08）
            self._commit({t: staged[t] for t in names})
            self.reload()
        also_published = False
        if also_publish and self.app_mode != 'dashboard':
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

    def clean_issues(self):
        with self.lock:
            if self._clean_cache is not None:
                return self._clean_cache
            cfg = self._clean_config
            rows = self.tables['价格主表']
            ref_by_bm = self._model_ref_price_map()
            weeks = sorted((r.get('周') or '') for r in self.tables['时间匹配'])
            week_idx = {w: idx for idx, w in enumerate(weeks)}
            issues = []
            price_of = self._local_price

            # 2. 单平台时序：环比异常（本币）+ 同周多版本价差 + 单周 + 缺周，同时收集每周实际生效取价行供极值检测
            series = defaultdict(list)
            for r in rows:
                net, mat = effective_minor_of(r)
                ind_zh = (r.get('产业') or '').strip()
                series[(r['国家编码'], r.get('币种') or '', r['平台'], r['品牌'], r['型号'], *[r[c] for c in CONFIG_COLS], net, mat, ind_zh)].append(r)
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

            # 1. 极值（同 产业×国家×币种×品牌×型号×配置1-2 每周实际生效取价行偏离历史中位）
            # 仅对实际生效周代表行判定极值，避免已过滤掉的 <5% 误抓候选（如配件误列）污染「离均值差过大」队列。
            outlier_groups = defaultdict(list)
            for r in picked_for_outlier:
                outlier_groups[((r.get('产业') or '').strip(), r['国家编码'], r.get('币种') or '', r['品牌'], r['型号'], r['配置1'], r['配置2'])].append(r)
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
                            [k[1], k[3], k[4], k[5], k[6], r['周'], r['平台']],
                            [r['行ID']],
                            f'成交价 {self._fmt_price(v, ccy)}，同国同配置历史中位 {self._fmt_price(med, ccy)}（{v / med:.2f} 倍）',
                        ))
            issues.extend(series_issues)

            # 3. 跨平台偏离（同 国家×币种×周×品牌×型号×配置×有效次级配置×产业，多平台间本币偏离当周中位）
            cp_groups = defaultdict(lambda: defaultdict(list))
            for r in rows:
                if price_of(r) is not None:
                    net, mat = effective_minor_of(r)
                    ind_zh = (r.get('产业') or '').strip()
                    gk = (r['国家编码'], r.get('币种') or '', r['周'], r['品牌'], r['型号'], *[r[c] for c in CONFIG_COLS], net, mat, ind_zh)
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
            self._clean_cache = [i for i in issues if i['id'] not in handled]
            return self._clean_cache

    def clean_log(self):
        with self.lock:
            return self.storage.load_clean_log()

    def _append_log(self, entry):
        self.storage.append_clean_log(entry)

    def ignore_issues(self, issue_ids, note='', operator='system'):
        """批量忽略（2026-12-02 第六轮待办④）：一次算完全部问题，再逐条记日志——
        此前管理台逐条调 resolve_issue，每条都要把全表异常重算一遍（千条级批量要跑很久）。不改价格数据，不触发打包。"""
        with self.lock:
            by_id = {i['id']: i for i in self.clean_issues()}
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
            self._adj_cache = None
            return {'ok': True, 'ignored': ignored, 'missing': missing}

    def resolve_issue(self, issue_id, action, row_id, changes=None, note='', operator='system', expected_version=None):
        with self.lock:
            self._check_expected_version_locked(expected_version)
            issue = next((i for i in self.clean_issues() if i['id'] == issue_id), None)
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

        m = len(states_per_w)
        dp = []
        back = []
        for i in range(m):
            cur_dp = []
            cur_back = []
            for j, st in enumerate(states_per_w[i]):
                _, rp, is_pk, is_out, is_bundle, _, _ = st
                sw = 0 if is_pk else 1
                med_d = abs(math.log(rp / out_med)) if (out_med and out_med > 0) else 0.0
                if i == 0:
                    cur_dp.append((is_out, 0, sw, 0.0, round(med_d, 6), is_bundle, rp))
                    cur_back.append(-1)
                else:
                    best_cost = None
                    best_prev = 0
                    for k, prev_st in enumerate(states_per_w[i - 1]):
                        pc = dp[i - 1][k]
                        pp = prev_st[1]
                        mom = 1 if abs(rp / pp - 1.0) > mom_lim else 0
                        tv = abs(math.log(rp / pp))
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
                    tv_orig = abs(math.log(pk_p / prev_p)) + abs(math.log(next_p / pk_p))
                    tv_new = abs(math.log(ch_p / prev_p)) + abs(math.log(next_p / ch_p))
                    if tv_new >= tv_orig - 0.02:
                        chosen_idx[i] = 0
                        changed = True
                        continue
                orig_mom = (1 if (prev_p and abs(pk_p / prev_p - 1.0) > mom_lim) else 0) + (
                    1 if (next_p and abs(next_p / pk_p - 1.0) > mom_lim) else 0
                )
                new_mom = (1 if (prev_p and abs(ch_p / prev_p - 1.0) > mom_lim) else 0) + (
                    1 if (next_p and abs(next_p / ch_p - 1.0) > mom_lim) else 0
                )
                if (ch_st[3], new_mom) >= (pk_st[3], orig_mom):
                    chosen_idx[i] = 0
                    changed = True

        return {
            priced_entries[i][0]['id']: states_per_w[i][chosen_idx[i]]
            for i in range(m)
            if chosen_idx[i] != 0
        }

    def _build_adjudication_index(self):
        with self.lock:
            if self._adj_cache is not None:
                return self._adj_cache
            rows = self.tables.get('价格主表') or []
            ref_by_bm = self._model_ref_price_map()
            issues = self.clean_issues()
            issues_by_row = defaultdict(list)
            gap_issues = []
            for iss in issues:
                if iss['kind'] == 'gap':
                    gap_issues.append(iss)
                for rid in iss.get('rowIds') or ():
                    issues_by_row[rid].append(iss)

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
                        mk_cfg = (cc_s, (pk.get('币种') or '').strip(), br_s, mo_s, (pk.get('配置1') or '').strip(), (pk.get('配置2') or '').strip())
                        model_picked_prices[mk_cfg].append((w, pf_s, pk_p))

            cfg = self._clean_config
            outlier_f = float(cfg.get('outlier_factor', 1.8) or 1.8)
            mom_lim = float(cfg.get('mom_ratio', 0.20) or 0.20)

            for gk, g_rows in by_group.items():
                gid = hashlib.sha1(json.dumps(list(gk), ensure_ascii=False).encode('utf-8')).hexdigest()[:12]
                week, cc, platform, brand, model = gk[0], gk[1], gk[2], gk[3], gk[4]
                c1, c2, c3, c4, net, mat = gk[5], gk[6], gk[7], gk[8], gk[9], gk[10]
                first = g_rows[0]
                industry = (first.get('产业') or '').strip()
                currency = (first.get('币种') or '').strip()
                country_name = country_names.get(cc) or (first.get('国家名') or '').strip() or cc
                has_mk = (industry, brand, model) in marketing_names
                display_name = marketing_names.get((industry, brand, model)) or model
                config = ' · '.join(x for x in (c1, c2, c3, c4, net, mat) if x)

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

                seen_kinds = []
                seen_labels = []
                group_issues = []
                seen_issue_ids = set()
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
                mk_cfg = (cc, currency, brand, model, c1, c2)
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
                    'adoptedRowId': (adopted_row.get('行ID') or '') if adopted_row else '',
                    'pickedRowId': picked_id,
                    'rulePickedRowId': (rule_picked.get('行ID') or '') if rule_picked else '',
                    'normalCandidateRowId': '',
                    'normalCandidatePrice': None,
                    'normalCandidateLabel': '',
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

            # 同国家×币种×型号×配置1-2 历史中位（与 clean_issues 极值口径完全一致）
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
                sample_it = entries[0][0]
                sample_gf = sample_it['groupFilters']
                mk_s = (
                    sample_it['cc'],
                    sample_it['currency'],
                    sample_it['brand'],
                    sample_it['model'],
                    sample_gf['配置1'],
                    sample_gf['配置2'],
                )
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

            stats = {
                'totalRows': len(rows),
                'totalGroups': len(all_items),
                'multiGroups': multi_groups,
                'spreadGroups': spread_groups,
                'samePriceGroups': same_price_groups,
                'adoptedGroups': adopted_groups,
                'gapIssues': len(gap_issues),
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

    def adjudication_batch_adopt(self, group_ids, strategy='normal_first', operator='system', expected_version=None):
        """按策略批量采信所选取价组（支持：normal_first 优先正常候选 / latest_date 最新采集日期 / median_closest 最接近中位或邻周基线 / rule_lowest 默认规则价）。"""
        valid_strategies = ('normal_first', 'latest_date', 'median_closest', 'rule_lowest')
        if strategy not in valid_strategies:
            raise ValueError(f'不支持的批量采信策略：{strategy}（可选 {", ".join(valid_strategies)}）')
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
                if strategy == 'normal_first':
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
                    skipped += 1
                    continue
                if item.get('hasAdopted') and item.get('adoptedRowId') == target_rid:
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

    def _build_adjudication_detail_locked(self, idx, group_id, item, group_issues, med, g_rows, implausibly_low_ids=()):
        picked_id = item['pickedRowId']
        rule_id = item['rulePickedRowId']
        norm_id = item.get('normalCandidateRowId') or ''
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

    # ---------------- 实体核对与原始「全量表」智能清洗 ----------------

    def _load_raw_aliases(self):
        empty = {'countryMap': {}, 'modelMap': {}, 'seriesMap': {}, 'specMap': {}}
        try:
            raw = self.storage.load_raw_aliases()
            if not isinstance(raw, dict):
                return empty
            return {
                'countryMap': dict(raw.get('countryMap')) if isinstance(raw.get('countryMap'), dict) else {},
                'modelMap': dict(raw.get('modelMap')) if isinstance(raw.get('modelMap'), dict) else {},
                'seriesMap': dict(raw.get('seriesMap')) if isinstance(raw.get('seriesMap'), dict) else {},
                'specMap': dict(raw.get('specMap')) if isinstance(raw.get('specMap'), dict) else {},
            }
        except Exception:
            return empty

    def _merge_raw_decisions_with_saved(self, decisions):
        req = dict(decisions or {}) if isinstance(decisions, dict) else {}
        if decisions is not None and not isinstance(decisions, dict):
            return decisions, 0
        if req.get('resetSavedAliases'):
            return req, 0
        saved = self._load_raw_aliases()
        applied = 0
        for field in ('countryMap', 'modelMap', 'seriesMap', 'specMap'):
            s_dict = saved.get(field) or {}
            r_dict = req.get(field)
            if r_dict is not None and not isinstance(r_dict, dict):
                continue
            r_dict = dict(r_dict or {})
            merged = {}
            for k, v in s_dict.items():
                ks = str(k or '').strip()
                if not ks or not v:
                    continue
                if ks in r_dict and (r_dict[ks] is None or r_dict[ks] == ''):
                    continue
                merged[ks] = v
                if ks not in r_dict:
                    applied += 1
            for k, v in r_dict.items():
                if v is None or v == '':
                    merged.pop(str(k or '').strip(), None)
                else:
                    merged[k] = v
            if merged:
                req[field] = merged
        return req, applied

    def clear_raw_aliases(self):
        empty = {'countryMap': {}, 'modelMap': {}, 'seriesMap': {}, 'specMap': {}}
        with self.lock:
            self.storage.save_raw_aliases(empty)
        with self._compare_lru_lock:
            self._compare_lru = (None, None, None, None)
        try:
            if os.path.isdir(self.raw_cache_dir):
                for fn in os.listdir(self.raw_cache_dir):
                    if fn.endswith('.json.gz'):
                        _unlink_quiet(os.path.join(self.raw_cache_dir, fn))
        except OSError:
            pass
        return {'ok': True}

    def _save_raw_aliases(self, decisions):
        if not isinstance(decisions, dict):
            return
        cur = {'countryMap': {}, 'modelMap': {}, 'seriesMap': {}, 'specMap': {}} if decisions.get('resetSavedAliases') else self._load_raw_aliases()
        changed = bool(decisions.get('resetSavedAliases'))
        for field in ('countryMap', 'modelMap', 'seriesMap', 'specMap'):
            incoming = decisions.get(field)
            if not isinstance(incoming, dict) or not incoming:
                continue
            target = cur[field]
            for k, v in incoming.items():
                ks = str(k or '').strip()
                if not ks:
                    continue
                if v is None or v == '':
                    if ks in target:
                        target.pop(ks, None)
                        changed = True
                    continue
                if isinstance(v, dict) and not any(str(val or '').strip() for val in v.values()):
                    if ks in target:
                        target.pop(ks, None)
                        changed = True
                    continue
                if target.get(ks) != v:
                    target[ks] = v
                    changed = True
        if not changed:
            return
        try:
            self.storage.save_raw_aliases(cur)
        except Exception:
            traceback.print_exc()

    def sync_links(self, force_reset_manual=False, operator='system', expected_version=None):
        """手动或全量按 价格主表 同步精简单链接运营表（保留 链接来源=人工，除非 force_reset_manual=True）。"""
        with self.lock:
            self._check_expected_version_locked(expected_version)
            cur_links = self.tables.get('链接运营表') or []
            next_links, stats = sync_links_from_prices(
                self.tables.get('价格主表') or [], cur_links, force_reset_manual=force_reset_manual,
            )
            if not stats.get('changed'):
                return {**stats, 'backupId': None, 'tablesVersion': self.tables_version()}
            backup_id = self.storage.create_backup(
                ['链接运营表'], self.tables, '同步最新链接', operator,
                row_counts={'链接运营表': len(cur_links)},
            )
            cols = list(TABLES['链接运营表']['columns'])
            self.columns['链接运营表'] = cols
            self._commit({'链接运营表': (cols, next_links)})
            self.tables['链接运营表'] = next_links
            self._tables_version = self._compute_tables_version_locked()
            self._repack()
            return {**stats, 'backupId': backup_id, 'tablesVersion': self.tables_version()}

    def entity_check(self, table, rows_with_line):
        with self.lock:
            return raw_cleaner.build_entity_check(table, rows_with_line, self.tables)

    @staticmethod
    def _decisions_canon_json(eff_decisions):
        canon_dec = {k: v for k, v in (eff_decisions or {}).items() if k not in ('cacheKey', 'uploadKey')}
        return json.dumps(canon_dec, ensure_ascii=False, sort_keys=True, separators=(',', ':'))

    def _raw_cache_key(self, data, eff_decisions, tables_version):
        file_hash = hashlib.sha256(data).hexdigest()
        dec_json = self._decisions_canon_json(eff_decisions)
        raw = f'{file_hash}|{tables_version}|{dec_json}'.encode('utf-8')
        return hashlib.sha256(raw).hexdigest()[:24], file_hash, dec_json

    def save_raw_upload_bytes(self, data):
        uk = hashlib.sha256(data).hexdigest()[:24]
        try:
            os.makedirs(self.raw_upload_dir, exist_ok=True)
            now = time.time()
            entries = []
            for fn in os.listdir(self.raw_upload_dir):
                if not fn.endswith('.bin'):
                    continue
                fp = os.path.join(self.raw_upload_dir, fn)
                try:
                    st = os.stat(fp)
                except OSError:
                    continue
                if now - st.st_mtime > 1800:
                    _unlink_quiet(fp)
                elif fn != f'{uk}.bin':
                    entries.append((st.st_mtime, fp))
            entries.sort(reverse=True)
            for _, fp in entries[2:]:
                _unlink_quiet(fp)
            dst = os.path.join(self.raw_upload_dir, f'{uk}.bin')
            if os.path.isfile(dst):
                os.utime(dst, None)
            else:
                tmp = write_tmp(dst, data)
                try:
                    replace_file_atomic(tmp, dst)
                except BaseException:
                    _unlink_quiet(tmp)
        except OSError:
            pass
        return uk

    def load_raw_upload_bytes(self, upload_key):
        uk = str(upload_key or '').strip()
        if not _CACHE_KEY_RE.fullmatch(uk):
            raise ValueError('uploadKey 格式无效')
        path = os.path.join(self.raw_upload_dir, f'{uk}.bin')
        if not os.path.isfile(path):
            raise KeyError('上传文件缓存不存在或已过期，请重新上传文件')
        try:
            if time.time() - os.path.getmtime(path) > 1800:
                _unlink_quiet(path)
                raise KeyError('上传文件缓存已过期，请重新上传文件')
            os.utime(path, None)
            with open(path, 'rb') as f:
                return f.read()
        except KeyError:
            raise
        except OSError as e:
            raise KeyError('上传文件缓存读取失败，请重新上传文件') from e

    def _prune_raw_cache(self, max_files=10, max_bytes=512 * 1024 * 1024, ttl_sec=1800):
        try:
            if not os.path.isdir(self.raw_cache_dir):
                return
            now = time.time()
            entries = []
            for fn in os.listdir(self.raw_cache_dir):
                if not fn.endswith('.json.gz'):
                    continue
                fp = os.path.join(self.raw_cache_dir, fn)
                try:
                    st = os.stat(fp)
                except OSError:
                    continue
                if now - st.st_mtime > ttl_sec:
                    _unlink_quiet(fp)
                    continue
                entries.append((st.st_mtime, st.st_size, fp))
            entries.sort(reverse=True)
            total = 0
            for idx, (_, sz, fp) in enumerate(entries):
                total += sz
                if idx >= max_files or total > max_bytes:
                    _unlink_quiet(fp)
        except OSError:
            pass

    def _save_raw_cache(self, key, file_hash, dec_json, tables_version, cleaned, populate_lru=True):
        try:
            os.makedirs(self.raw_cache_dir, exist_ok=True)
            self._prune_raw_cache()
            payload = {
                'key': key,
                'fileHash': file_hash,
                'uploadKey': (file_hash or '')[:24],
                'decisionsCanon': dec_json,
                'tablesVersion': tables_version,
                'cleaned': cleaned,
            }
            path = os.path.join(self.raw_cache_dir, f'{key}.json.gz')
            raw = gzip.compress(json.dumps(payload, ensure_ascii=False, separators=(',', ':')).encode('utf-8'), compresslevel=4)
            tmp = write_tmp(path, raw)
            try:
                replace_file_atomic(tmp, path)
            except BaseException:
                _unlink_quiet(tmp)
            if populate_lru:
                with self._compare_lru_lock:
                    self._compare_lru = (
                        key,
                        tables_version,
                        cleaned.get('comparisonRows') or [],
                        (cleaned.get('transformStats') or {}, cleaned.get('comparisonSummary')),
                    )
        except OSError:
            pass

    def _load_raw_cache(self, key, file_hash, dec_json, tables_version):
        path = os.path.join(self.raw_cache_dir, f'{key}.json.gz')
        if not os.path.isfile(path):
            return None
        try:
            if time.time() - os.path.getmtime(path) > 1800:
                _unlink_quiet(path)
                return None
            with gzip.open(path, 'rb') as f:
                payload = json.load(f)
            if (payload.get('fileHash') != file_hash
                    or payload.get('tablesVersion') != tables_version
                    or payload.get('decisionsCanon') != dec_json):
                return None
            cleaned = payload.get('cleaned')
            if isinstance(cleaned, dict) and 'cleanedWithLine' in cleaned:
                cleaned['cleanedWithLine'] = [(ln, r) for ln, r in cleaned['cleanedWithLine']]
                cleaned['upsertWithLine'] = [(ln, r) for ln, r in cleaned.get('upsertWithLine', ())]
                return cleaned
        except Exception:  # noqa: BLE001
            pass
        return None

    def _validate_price_snapshot(self, snap_tables, upsert_rows, replace=False, allow_week_mismatch=False):
        if not upsert_rows:
            return []
        existing = snap_tables.get('价格主表') or []
        catalogs = V.build_catalogs(snap_tables)
        if replace:
            val_rows = upsert_rows
        else:
            by_id = {(r.get('行ID') or '').strip(): r for r in existing if (r.get('行ID') or '').strip()}
            val_rows = [
                (ln, {**by_id[(r.get('行ID') or '').strip()], **r} if (r.get('行ID') or '').strip() in by_id else r)
                for ln, r in upsert_rows
            ]
        existing_ids = {(r.get('行ID') or '').strip() for r in existing} - {''}
        incoming_ids = {(r.get('行ID') or '').strip() for _, r in val_rows if (r.get('行ID') or '').strip()}
        ignored_ids = (existing_ids - incoming_ids) if replace else set()
        return V.validate_rows(
            '价格主表', val_rows, catalogs, existing,
            ignored_ids=ignored_ids, replace=replace, allow_week_mismatch=allow_week_mismatch,
        )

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

    def _record_import_review_batch(self, record):
        with self.lock:
            items = self._load_import_review_batches()
            items = [record, *[b for b in items if b.get('batchId') != record.get('batchId')]][:30]
            try:
                self.storage.save_import_review_batches(items)
            except Exception:
                traceback.print_exc()

    def preview_raw_upload(self, data, decisions=None, progress_cb=None, upload_key=None):
        t_start = time.monotonic()
        if not data:
            data = self.load_raw_upload_bytes(upload_key or (decisions or {}).get('uploadKey'))
        saved_upload_key = self.save_raw_upload_bytes(data)
        with self.lock:
            snap_tables = {k: list(v) for k, v in self.tables.items()}
            ver_before = self.tables_version()
            merged_decisions, saved_applied = self._merge_raw_decisions_with_saved(decisions)
        cleaned = raw_cleaner.clean_raw_upload(data, snap_tables, merged_decisions, progress_cb=progress_cb)
        cleaned_rows = cleaned['cleanedWithLine']
        upsert_rows = cleaned.get('upsertWithLine') if 'upsertWithLine' in cleaned else cleaned_rows
        is_replace = cleaned.get('updateMode') == 'replace'
        week_basis = cleaned.get('weekBasis') or 'crawl'
        if callable(progress_cb):
            progress_cb('validate', 0.90, f'正在校验 {len(upsert_rows):,} 行…')
        t_val0 = time.monotonic()
        val_results = self._validate_price_snapshot(
            snap_tables, upsert_rows, replace=is_replace, allow_week_mismatch=(week_basis == 'explicit'),
        )
        t_val = time.monotonic() - t_val0
        val_errors = [
            {
                'line': r.get('line'),
                'rowId': r.get('rowId') or '',
                'reasons': r.get('reasons') or [],
                'suggestions': r.get('suggestions') or [],
                'suggestFields': r.get('suggestFields') or [],
            }
            for r in val_results
            if r.get('status') == 'error'
        ]
        error_groups, rep_errors = build_error_groups(val_errors)
        comp_summary, comp_sample = _enrich_comparison_with_errors(cleaned, val_errors)
        cache_key, file_hash, dec_json = self._raw_cache_key(data, merged_decisions, ver_before)
        cur_ver = self.tables_version()
        stale_preview = bool(cur_ver != ver_before)
        if not stale_preview:
            self._save_raw_cache(cache_key, file_hash, dec_json, ver_before, cleaned, populate_lru=True)
        timing = {**(cleaned.get('timing') or {}), 'validateSec': round(t_val, 2), 'totalSec': round(time.monotonic() - t_start, 2)}
        sys.stderr.write(
            f"[raw-clean preview] rows={cleaned['totalRawRows']} cleaned={cleaned['cleanedCount']} "
            f"err={len(val_errors)} parse={timing.get('parseSec', 0)}s clean={timing.get('cleanSec', 0)}s "
            f"validate={timing['validateSec']}s total={timing['totalSec']}s\n"
        )
        return {
            'sheet': cleaned['sheet'],
            'sheetFallback': cleaned.get('sheetFallback', False),
            'columns': cleaned['columns'],
            'columnMapping': cleaned['columnMapping'],
            'totalRawRows': cleaned['totalRawRows'],
            'cleanedCount': cleaned['cleanedCount'],
            'reviewCount': cleaned['reviewCount'],
            'entityCheck': cleaned['entityCheck'],
            'specAnomalies': (cleaned.get('specAnomalies') or [])[:200],
            'dimensionAudit': cleaned.get('dimensionAudit'),
            'updateMode': cleaned.get('updateMode') or 'incremental',
            'weekBasis': week_basis,
            'duplicatePolicy': cleaned.get('duplicatePolicy') or 'last',
            'duplicateSamples': cleaned.get('duplicateSamples') or [],
            'weekConflictSamples': cleaned.get('weekConflictSamples') or [],
            'variantCandidates': cleaned.get('variantCandidates') or [],
            'variantsFixed': cleaned.get('variantsFixed') or [],
            'incrementalSummary': cleaned.get('incrementalSummary'),
            'savedAliasesApplied': saved_applied,
            'validationSummary': V.summarize(val_results),
            'validationErrors': rep_errors,
            'errorLines': [r['line'] for r in val_errors if r.get('line') is not None],
            'errorGroups': error_groups,
            'transformStats': cleaned.get('transformStats') or {},
            'comparisonSummary': comp_summary,
            'comparisonSample': comp_sample,
            'cleanedSample': [r for _, r in cleaned_rows[:50]],
            'reviewSample': cleaned['reviewRows'][:100],
            'unresolvedCountries': cleaned.get('unresolvedCountries') or [],
            'cacheKey': cache_key,
            'uploadKey': saved_upload_key,
            'timing': timing,
            'tablesVersion': cur_ver,
            'stalePreview': stale_preview,
        }

    def query_raw_clean_compare(self, cache_key, outcome='all', transform='', q='', offset=0, limit=50, lines=None):
        ck = str(cache_key or '').strip()
        if not _CACHE_KEY_RE.fullmatch(ck):
            raise ValueError('cacheKey 格式无效')
        line_set = None
        if lines is not None:
            if not isinstance(lines, (list, tuple, set)):
                raise ValueError('lines 必须是行号数组')
            line_set = set()
            for item in lines:
                if isinstance(item, bool):
                    raise ValueError('lines 元素必须是正整数行号')
                if isinstance(item, int):
                    if item > 0:
                        line_set.add(item)
                    else:
                        raise ValueError('lines 元素必须是正整数行号')
                else:
                    s = str(item or '').strip()
                    if s.isdigit() and int(s) > 0:
                        line_set.add(int(s))
                    elif s:
                        raise ValueError('lines 元素必须是正整数行号')
        cur_ver = self.tables_version()
        comp_rows = None
        t_stats = None
        c_summary = None
        with self._compare_lru_lock:
            lru_ck, lru_ver, lru_rows, lru_meta = self._compare_lru
            if lru_ck == ck and lru_rows is not None:
                if lru_ver == cur_ver:
                    comp_rows = lru_rows
                    t_stats, c_summary = lru_meta
                else:
                    self._compare_lru = (None, None, None, None)
        if comp_rows is None:
            path = os.path.join(self.raw_cache_dir, f'{ck}.json.gz')
            if not os.path.isfile(path):
                raise KeyError('清洗预览缓存不存在或已过期，请重新上传解析')
            if time.time() - os.path.getmtime(path) > 1800:
                _unlink_quiet(path)
                raise KeyError('清洗预览缓存已过期，请重新上传解析')
            try:
                with gzip.open(path, 'rb') as f:
                    payload = json.load(f)
            except Exception as e:
                raise KeyError('清洗预览缓存读取失败，请重新上传解析') from e
            if payload.get('tablesVersion') != cur_ver:
                _unlink_quiet(path)
                raise KeyError('底表数据已更新，清洗预览缓存已过期，请重新上传解析')
            cleaned = payload.get('cleaned') or {}
            comp_rows = cleaned.get('comparisonRows') or []
            t_stats = cleaned.get('transformStats') or {}
            c_summary = cleaned.get('comparisonSummary')
            with self._compare_lru_lock:
                self._compare_lru = (ck, cur_ver, comp_rows, (t_stats, c_summary))
        work_rows = [r for r in comp_rows if r.get('line') in line_set] if line_set is not None else comp_rows
        filtered = _filter_comparison_rows(work_rows, outcome=outcome, transform=transform, q=q)
        off = max(0, int(offset or 0))
        max_cap = 500 if line_set is not None else 200
        if limit is None:
            default_lim = min(max_cap, max(50, len(line_set))) if (line_set is not None and line_set) else 50
            lim = default_lim
        else:
            lim = min(max_cap, max(1, int(limit or 50)))
        return {
            'total': len(filtered),
            'offset': off,
            'limit': lim,
            'items': filtered[off:off + lim],
            'transformStats': t_stats or {},
            'comparisonSummary': c_summary or {
                'totalRows': len(comp_rows),
                'cleanCount': 0,
                'errorCount': 0,
                'reviewCount': 0,
                'duplicateDroppedCount': 0,
                'transformedCount': 0,
            },
        }

    def apply_raw_clean(self, data, decisions=None, mode='upsert', partial=False, operator='system',
                        expected_version=None, progress_cb=None, upload_key=None):
        t_start = time.monotonic()
        if decisions is not None and not isinstance(decisions, dict):
            raise ValueError('decisions 必须是对象')
        if not data:
            data = self.load_raw_upload_bytes(upload_key or (decisions or {}).get('uploadKey'))
        with self.lock:
            self._check_expected_version_locked(expected_version)
            snap_tables = {k: list(v) for k, v in self.tables.items()}
            ver_snap = self.tables_version()
            merged_decisions, _ = self._merge_raw_decisions_with_saved(decisions)

        eff_decisions = dict(merged_decisions or {})
        if mode == 'replace' and not eff_decisions.get('updateMode'):
            eff_decisions['updateMode'] = 'replace'

        auto_key, file_hash, dec_json = self._raw_cache_key(data, eff_decisions, ver_snap)
        req_key = str((eff_decisions.get('cacheKey') or auto_key)).strip()
        cleaned = self._load_raw_cache(req_key, file_hash, dec_json, ver_snap)
        reused_preview = cleaned is not None
        if not reused_preview:
            cleaned = raw_cleaner.clean_raw_upload(data, snap_tables, eff_decisions, progress_cb=progress_cb)
        elif callable(progress_cb):
            progress_cb('clean', 0.65, '已命中预览缓存，跳过重复清洗…')

        upsert_rows = cleaned.get('upsertWithLine') if 'upsertWithLine' in cleaned else cleaned['cleanedWithLine']
        is_replace = (mode == 'replace') or (cleaned.get('updateMode') == 'replace')
        week_basis = cleaned.get('weekBasis') or 'crawl'
        allow_partial_replace = bool(eff_decisions.get('allowPartialReplace', False))
        if is_replace and not upsert_rows:
            raise ValueError('整表替换模式下没有可入库的标准行，已拒绝清空表')

        if callable(progress_cb):
            progress_cb('commit', 0.85, f'正在校验并写入 {len(upsert_rows):,} 行（同步重建数据包）…')
        t_commit0 = time.monotonic()
        with self.lock:
            self._check_expected_version_locked(expected_version)
            if self.tables_version() != ver_snap:
                # 并发写入使表状态已变：禁止复用旧快照/旧清洗缓存，按当前表状态重洗
                merged_decisions, _ = self._merge_raw_decisions_with_saved(decisions)
                eff_decisions = dict(merged_decisions or {})
                if mode == 'replace' and not eff_decisions.get('updateMode'):
                    eff_decisions['updateMode'] = 'replace'
                cleaned = raw_cleaner.clean_raw_upload(data, self.tables, eff_decisions, progress_cb=progress_cb)
                upsert_rows = cleaned.get('upsertWithLine') if 'upsertWithLine' in cleaned else cleaned['cleanedWithLine']
                reused_preview = False
            eff_partial = (partial or allow_partial_replace) if is_replace else partial
            reason_tag = '原始全量表清洗导入'
            if is_replace and cleaned['reviewCount']:
                reason_tag = f'原始全量表清洗导入(复核{cleaned["reviewCount"]})'
            out = self.apply(
                '价格主表',
                upsert_rows,
                (),
                reason_tag,
                operator,
                partial=eff_partial,
                replace=is_replace,
                expected_version=expected_version,
                register_new_configs=True,
                allow_week_mismatch=(week_basis == 'explicit'),
            )
            self._save_raw_aliases(decisions)

        t_commit = time.monotonic() - t_commit0
        err_results = [r for r in (out.get('results') or ()) if r.get('status') == 'error']
        out['results'] = err_results[:200]
        skipped_groups, _ = build_error_groups(err_results)
        by_line = {ln: r for ln, r in upsert_rows}
        skipped_sample = []
        for er in err_results[:50]:
            ln = er.get('line')
            row_src = by_line.get(ln) or {}
            skipped_sample.append({
                'line': ln,
                'reasons': er.get('reasons') or [],
                'suggestions': er.get('suggestions') or [],
                'suggestFields': er.get('suggestFields') or [],
                'country': row_src.get('国家编码', ''),
                'platform': row_src.get('平台', ''),
                'brand': row_src.get('品牌', ''),
                'model': row_src.get('型号', ''),
                'price': row_src.get('平台成交价', ''),
            })

        out['reviewCount'] = cleaned['reviewCount']
        out['droppedReview'] = cleaned['reviewCount'] if is_replace else 0
        out['reviewRows'] = (cleaned.get('reviewRows') or [])[:200]
        out['reviewDownloadable'] = cleaned['reviewCount'] > 0
        out['skippedRows'] = {'total': len(err_results), 'groups': skipped_groups, 'rowsSample': skipped_sample}
        out['errorGroups'] = skipped_groups
        out['entityCheck'] = cleaned['entityCheck']
        out['variantsFixed'] = cleaned.get('variantsFixed') or []
        out['sheet'] = cleaned['sheet']
        out['sheetFallback'] = cleaned.get('sheetFallback', False)
        out['updateMode'] = cleaned.get('updateMode') or ('replace' if is_replace else 'incremental')
        out['weekBasis'] = week_basis
        out['reusedPreview'] = reused_preview
        out['incrementalSummary'] = cleaned.get('incrementalSummary')
        out['timing'] = {
            **(cleaned.get('timing') or {}),
            'commitAndRepackSec': round(t_commit, 2),
            'totalSec': round(time.monotonic() - t_start, 2),
        }
        sys.stderr.write(
            f"[raw-clean apply] mode={out['updateMode']} reused={reused_preview} "
            f"summary={out.get('summary')} skipped={len(err_results)} review={cleaned['reviewCount']} "
            f"commit={out['timing']['commitAndRepackSec']}s total={out['timing']['totalSec']}s\n"
        )
        ec = cleaned.get('entityCheck') or {}
        if out.get('backupId') or ec.get('newProducts') or ec.get('newCountries') or ec.get('newPlatforms') or ec.get('similarProducts') or out['variantsFixed']:
            self._record_import_review_batch({
                'batchId': out.get('backupId') or uuid.uuid4().hex[:10],
                'createdAt': datetime.now().isoformat(timespec='seconds'),
                'operator': operator,
                'sheet': out['sheet'],
                'updateMode': out['updateMode'],
                'summary': out.get('summary'),
                'skippedCount': len(err_results),
                'droppedReview': out['droppedReview'],
                'entityCheck': ec,
                'variantsFixed': out['variantsFixed'],
            })
        return out

    def parse_raw_clean_mapping(self, raw_bytes):
        with self.lock:
            known_brands = {
                (r.get('品牌') or '').strip()
                for r in (self.tables.get('产品树') or ())
                if (r.get('品牌') or '').strip()
            }
        return raw_cleaner.parse_confirmation_mapping(raw_bytes, known_brands=known_brands)

    def _load_cached_cleaned_by_key(self, cache_key, expected_tables_version=None, expected_update_mode=None,
                                    expected_decisions_canon=None):
        ck = str(cache_key or '').strip()
        if not _CACHE_KEY_RE.fullmatch(ck):
            return None, None
        path = os.path.join(self.raw_cache_dir, f'{ck}.json.gz')
        if not os.path.isfile(path):
            return None, None
        try:
            if time.time() - os.path.getmtime(path) > 1800:
                _unlink_quiet(path)
                return None, None
            with gzip.open(path, 'rb') as f:
                payload = json.load(f)
            cached_uk = payload.get('uploadKey') or (payload.get('fileHash') or '')[:24] or None
            if expected_tables_version and payload.get('tablesVersion') != expected_tables_version:
                return None, cached_uk
            if expected_decisions_canon is not None and payload.get('decisionsCanon') != expected_decisions_canon:
                return None, cached_uk
            cleaned = payload.get('cleaned')
            if isinstance(cleaned, dict) and 'cleanedWithLine' in cleaned:
                if expected_update_mode and cleaned.get('updateMode') and cleaned.get('updateMode') != expected_update_mode:
                    return None, cached_uk
                cleaned['cleanedWithLine'] = [(ln, r) for ln, r in cleaned['cleanedWithLine']]
                cleaned['upsertWithLine'] = [(ln, r) for ln, r in cleaned.get('upsertWithLine', ())]
                return cleaned, cached_uk
            return None, cached_uk
        except Exception:  # noqa: BLE001
            return None, None

    def export_raw_clean(self, data=None, decisions=None, kind='cleaned', fmt='xlsx', cache_key=None, upload_key=None):
        if decisions is not None and not isinstance(decisions, dict):
            raise ValueError('decisions 必须是对象')
        with self.lock:
            snap_tables = {k: list(v) for k, v in self.tables.items()}
            ver_now = self.tables_version()
            merged_decisions, _ = self._merge_raw_decisions_with_saved(decisions)
        req_um = (decisions or {}).get('updateMode') if isinstance(decisions, dict) else None
        eff_ck = cache_key or ((decisions or {}).get('cacheKey') if isinstance(decisions, dict) else None)
        expected_dec_canon = self._decisions_canon_json(merged_decisions) if decisions is not None else None
        cleaned, cached_uk = (
            self._load_cached_cleaned_by_key(
                eff_ck,
                expected_tables_version=ver_now,
                expected_update_mode=req_um,
                expected_decisions_canon=expected_dec_canon,
            )
            if eff_ck
            else (None, None)
        )
        if cleaned is None:
            if not data:
                uk = (
                    upload_key
                    or ((decisions or {}).get('uploadKey') if isinstance(decisions, dict) else None)
                    or cached_uk
                )
                if uk:
                    data = self.load_raw_upload_bytes(uk)
            if not data:
                raise KeyError('清洗预览缓存不存在或已过期，请重新上传解析')
            cleaned = raw_cleaner.clean_raw_upload(data, snap_tables, merged_decisions)
        if kind == 'agent_pack':
            zbytes = raw_cleaner.build_agent_cleaning_pack_zip(cleaned, snap_tables)
            fname = f'PriceAgent-Agent清洗任务包-{datetime.now().strftime("%Y%m%d")}.zip'
            return zbytes, fname
        if kind == 'review':
            rows = cleaned['reviewRows']
            if fmt == 'csv':
                cols = ['原始行号', '待确认原因', '建议处理', '时间周期', '采集日期', '国家/地区', '货币', '品类', '品牌', '型号', '型号规格', '平台', '平台成交价', '汇率']
                return serialize_table(cols, rows).encode('utf-8-sig'), '待人工确认清单.csv'
            return raw_cleaner.export_review_xlsx(rows), '待人工确认清单.xlsx'
        if kind == 'errors':
            upsert_rows = cleaned.get('upsertWithLine') if 'upsertWithLine' in cleaned else cleaned['cleanedWithLine']
            is_replace = cleaned.get('updateMode') == 'replace'
            week_basis = cleaned.get('weekBasis') or 'crawl'
            val_results = self._validate_price_snapshot(
                snap_tables, upsert_rows, replace=is_replace, allow_week_mismatch=(week_basis == 'explicit'),
            )
            by_line = {ln: r for ln, r in upsert_rows}
            err_rows = []
            for vr in val_results:
                if vr.get('status') != 'error':
                    continue
                ln = vr.get('line')
                base = dict(by_line.get(ln) or {})
                base['原始行号'] = str(ln or '')
                base['错误原因'] = '；'.join(vr.get('reasons') or [])
                base['建议值'] = '；'.join(vr.get('suggestions') or [])
                base['建议字段'] = '；'.join(vr.get('suggestFields') or [])
                err_rows.append(base)
            if fmt == 'csv':
                cols = ['原始行号', '错误原因', '建议值', '建议字段'] + [c for c in cleaned['columns'] if c not in ('原始行号', '错误原因', '建议值', '建议字段')]
                return serialize_table(cols, err_rows).encode('utf-8-sig'), '校验未通过行清单.csv'
            return raw_cleaner.export_errors_xlsx(err_rows, cleaned['columns']), '校验未通过行清单.xlsx'
        cleaned_rows = [r for _, r in cleaned['cleanedWithLine']]
        if fmt == 'csv':
            return serialize_table(cleaned['columns'], cleaned_rows).encode('utf-8-sig'), '价格主表-清洗标准版.csv'
        return (
            raw_cleaner.export_cleaned_xlsx(cleaned_rows, cleaned['columns']),
            '价格主表-清洗标准版.xlsx',
        )

    def start_raw_clean_job(self, kind, data, decisions=None, mode='upsert', partial=False, operator='system',
                            expected_version=None, upload_key=None, on_done=None):
        if kind not in ('preview', 'apply'):
            raise ValueError('job kind 只能是 preview / apply')
        if decisions is not None and not isinstance(decisions, dict):
            raise ValueError('decisions 必须是对象')
        if not data:
            data = self.load_raw_upload_bytes(upload_key or (decisions or {}).get('uploadKey'))
        if kind == 'apply':
            with self.lock:
                self._check_expected_version_locked(expected_version)

        job_id = uuid.uuid4().hex[:12]
        t_started = time.monotonic()
        job = {
            'jobId': job_id,
            'kind': kind,
            'status': 'running',
            'stage': 'parse',
            'progress': 0.02,
            'etaSeconds': None,
            'message': '正在启动清洗任务…',
            'stages': {'parse': 'running', 'clean': 'pending', 'validate': 'pending', 'commit': 'pending' if kind == 'apply' else 'skipped'},
            'result': None,
            'error': None,
            'errorCode': None,
            'missingColumns': None,
            'results': None,
            'summary': None,
            'createdAt': time.time(),
        }
        with self._jobs_lock:
            now = time.time()
            stale = [jid for jid, j in self._raw_jobs.items() if now - j.get('createdAt', now) > 1800]
            for jid in stale:
                self._raw_jobs.pop(jid, None)
            finished = sorted(
                ((j.get('createdAt', 0), jid) for jid, j in self._raw_jobs.items() if j.get('status') in ('done', 'error')),
                reverse=True,
            )
            for _, old_jid in finished[5:]:
                self._raw_jobs.pop(old_jid, None)
            self._raw_jobs[job_id] = job

        def _update(stage, frac, msg=''):
            elapsed = max(0.01, time.monotonic() - t_started)
            p = max(0.02, min(0.99, float(frac)))
            eta = round(elapsed * (1.0 - p) / p, 1) if p > 0.06 and p < 0.99 else None
            order = ('parse', 'clean', 'validate', 'commit')
            cur_idx = order.index(stage) if stage in order else 0
            with self._jobs_lock:
                j = self._raw_jobs.get(job_id)
                if not j or j['status'] != 'running':
                    return
                j['stage'] = stage
                j['progress'] = round(p, 3)
                j['etaSeconds'] = eta
                j['message'] = msg
                for i_s, st_name in enumerate(order):
                    if st_name == 'commit' and kind != 'apply':
                        j['stages'][st_name] = 'skipped'
                    elif i_s < cur_idx:
                        j['stages'][st_name] = 'done'
                    elif i_s == cur_idx:
                        j['stages'][st_name] = 'running'
                    else:
                        j['stages'][st_name] = 'pending'

        raw_payload = [data]

        def _run():
            try:
                with self._job_sem:
                    local_data = raw_payload[0]
                    raw_payload[0] = None
                    if kind == 'preview':
                        res = self.preview_raw_upload(local_data, decisions=decisions, progress_cb=_update)
                    else:
                        res = self.apply_raw_clean(
                            local_data, decisions=decisions, mode=mode, partial=partial,
                            operator=operator, expected_version=expected_version, progress_cb=_update,
                        )
                    del local_data
                with self._jobs_lock:
                    j = self._raw_jobs.get(job_id)
                    if j:
                        j['status'] = 'done'
                        j['stage'] = 'done'
                        j['progress'] = 1.0
                        j['etaSeconds'] = 0
                        j['message'] = '已完成'
                        for k_s in list(j['stages']):
                            if j['stages'][k_s] in ('running', 'pending'):
                                j['stages'][k_s] = 'done'
                        j['result'] = res
                if callable(on_done):
                    try:
                        on_done(res)
                    except Exception:  # noqa: BLE001
                        pass
            except raw_cleaner.RawHeaderMismatchError as e:
                with self._jobs_lock:
                    j = self._raw_jobs.get(job_id)
                    if j:
                        j['status'] = 'error'
                        j['error'] = str(e)
                        j['errorCode'] = 'raw_header_mismatch'
                        j['missingColumns'] = e.missing_columns
            except VersionConflict as e:
                with self._jobs_lock:
                    j = self._raw_jobs.get(job_id)
                    if j:
                        j['status'] = 'error'
                        j['error'] = str(e)
                        j['errorCode'] = 'version_conflict'
                        j['expectedVersion'] = e.expected
                        j['currentVersion'] = e.current_version
            except WriteRejected as e:
                with self._jobs_lock:
                    j = self._raw_jobs.get(job_id)
                    if j:
                        j['status'] = 'error'
                        j['error'] = str(e)
                        j['errorCode'] = 'write_rejected'
                        j['results'] = [r for r in (e.results or ()) if r.get('status') == 'error'][:200]
                        j['summary'] = V.summarize(e.results)
            except Exception as e:  # noqa: BLE001
                if not isinstance(e, ValueError):
                    traceback.print_exc()
                with self._jobs_lock:
                    j = self._raw_jobs.get(job_id)
                    if j:
                        j['status'] = 'error'
                        j['error'] = str(e) if isinstance(e, ValueError) else '后台任务处理失败，请查看服务器日志'
                        j['errorCode'] = 'bad_request' if isinstance(e, ValueError) else 'internal_error'

        th = threading.Thread(target=_run, daemon=True)
        th.start()
        return {'jobId': job_id, 'status': 'running', 'stage': 'parse', 'progress': 0.02}

    def get_raw_clean_job(self, job_id):
        with self._jobs_lock:
            j = self._raw_jobs.get(str(job_id or '').strip())
            if not j:
                return None
            return {k: (dict(v) if k == 'stages' else v) for k, v in j.items()}

    # ---------------- 洁净看板物化与发布 ----------------

    def _csv_publish_dir(self, explicit_dir=None):
        if explicit_dir:
            return os.path.abspath(str(explicit_dir))
        if self.dashboard_data_dir:
            return os.path.abspath(self.dashboard_data_dir)
        return os.path.join(self.data_dir, 'dashboard')

    def _display_csv_publish_label(self, dest_abs):
        try:
            rel = os.path.relpath(dest_abs, self.data_dir)
            if not rel.startswith('..'):
                return f'data/{rel}'.replace('\\', '/') if rel != '.' else 'data'
            parent_base = os.path.basename(os.path.dirname(dest_abs))
            leaf = os.path.basename(dest_abs)
            if parent_base:
                return f'../{parent_base}/{leaf}'
        except ValueError:
            pass
        return os.path.basename(dest_abs) or 'dashboard'

    def dashboard_publish_status(self):
        with self.lock:
            snap = {t: list(self.tables.get(t) or []) for t in TABLES}
            work_ver = self.work_publish_version()
        preview = dashboard_publish.preview_dashboard_stats(snap)
        last_pub = self._read_published_meta_from_storage()
        if self.storage.mode == 'mysql':
            target_kind = 'mysql'
            target_label = f'MySQL ({self.storage.target_label})'
        else:
            target_kind = 'csv'
            target_label = os.path.abspath(self._csv_publish_dir())
        has_unpub = bool(self.has_tables() and work_ver and ((last_pub or {}).get('workTablesVersion') or '') != work_ver)
        return {
            'appMode': self.app_mode,
            'storageMode': self.storage.mode,
            'targetKind': target_kind,
            'targetLabel': target_label,
            'workTablesVersion': work_ver,
            'hasUnpublishedChanges': has_unpub,
            'preview': preview,
            'lastPublish': last_pub,
        }

    def publish_dashboard(self, target='auto', target_dir=None, operator='system'):
        if self.app_mode == 'dashboard':
            raise PublishForbiddenError('纯看板只读实例不支持发布操作')
        if target == 'mysql' and self.storage.mode != 'mysql':
            raise ValueError('当前服务未启用 MySQL 存储，无法向 MySQL 发布')
        with self._publish_lock:
            with self.lock:
                snap = {t: [dict(r) for r in (self.tables.get(t) or [])] for t in TABLES}
            local_builder = pack_builder.PackBuilder()
            if self.storage.mode == 'mysql' and target in ('auto', 'mysql') and not target_dir:
                manifest, pub_pack = dashboard_publish.publish_to_mysql(
                    snap, self.storage, operator=operator, builder=local_builder,
                )
                with self.lock:
                    if self.app_mode == 'full':
                        self._pub_builder = local_builder
                        self._set_published_pack_locked(pub_pack, manifest)
                    else:
                        self._publish_meta = dict(manifest)
                        self._last_publish_check = time.monotonic()
                        self._refresh_read_snapshots_locked()
                return {
                    'ok': True,
                    'targetKind': 'mysql',
                    'targetLabel': f'MySQL ({self.storage.target_label})',
                    'manifest': manifest,
                }
            dest = self._csv_publish_dir(target_dir)
            manifest, pub_pack = dashboard_publish.publish_to_csv_dir(
                snap, dest, operator=operator, builder=local_builder,
            )
            if not target_dir:
                with self.lock:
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
            return {
                'ok': True,
                'targetKind': 'csv',
                'targetLabel': os.path.abspath(dest),
                'manifest': manifest,
            }

    def export_dashboard_zip(self, operator='system'):
        if self.app_mode == 'dashboard':
            raise PublishForbiddenError('纯看板只读实例不支持导出发布包')
        with self.lock:
            snap = {t: [dict(r) for r in (self.tables.get(t) or [])] for t in TABLES}
        return dashboard_publish.export_dashboard_zip_bytes(snap, operator=operator)
