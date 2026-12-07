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
import traceback
from collections import Counter, defaultdict
from datetime import datetime

import pack_builder
import raw_cleaner
import validate as V
from tables import (CANDIDATE_GROUP_COLS, COLUMN_ALIASES, CONFIG_COLS, DATE_COLUMNS, LINK_COLUMNS, MINOR_COLS, RECRAWL_DONE,
                    RECRAWL_OPEN, TABLES, _unlink_quiet, alloc_row_ids, backup_tables, candidate_group_key_of, list_backups,
                    load_table, recrawl_key_of, row_key_of, serialize_table, table_path, write_tmp)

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
CLEAN_LOG_COLS = ['时间', '操作者', '问题ID', '类型', '动作', '行ID', '改动', '备注']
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
        super().__init__('数据已被其他用户更新，请刷新后重试')


class Store:
    def __init__(self, data_dir):
        self.data_dir = data_dir
        self.lock = threading.RLock()
        self.builder = pack_builder.PackBuilder()
        self.tables = {}
        self.columns = {}
        self.pack = None
        self.pack_bytes = None
        self.pack_gzip_bytes = None
        self.last_repack_error = None  # 最近一次重打包失败 {message, at}；下一次打包成功即清空
        self._tables_version = None
        self._clean_cache = None
        self._adj_cache = None
        self.pack_path = os.path.join(data_dir, 'latest-pack.json')
        self.log_path = os.path.join(data_dir, 'clean-log.csv')
        self.clean_config_path = os.path.join(data_dir, 'clean-config.json')
        self.raw_aliases_path = os.path.join(data_dir, 'raw-aliases.json')
        self._clean_config = self._load_clean_config()
        self.reload()

    # ---------------- 读 ----------------

    def _compute_tables_version_locked(self):
        return pack_builder.digest([self.tables.get(t, []) for t in TABLES])[:12]

    def reload(self):
        with self.lock:
            for t in TABLES:
                path = table_path(self.data_dir, t)
                if os.path.exists(path):
                    cols, rows = load_table(self.data_dir, t)
                else:
                    cols, rows = list(TABLES[t]['columns']), []
                self.columns[t] = cols or list(TABLES[t]['columns'])
                self.tables[t] = rows
            self._tables_version = self._compute_tables_version_locked()
            self._repack()

    def has_tables(self):
        return bool(self.tables.get('价格主表'))

    def _repack(self):
        """从内存里的表重打包。打包抛错（例如 SKU id 冲突）不再让进程退出：维持旧包、在包的 meta 里记下错误、
        完整堆栈打进 stderr（2026-12-04 审计 F-07）。此前启动时这里一抛，服务器就起不来，要手工去 CSV 里删坏行。
        latest-pack.json 只是最近一次成功打包的落盘副本，服务器不读它（F-71）。"""
        self._clean_cache = None
        self._adj_cache = None
        if not self.has_tables():
            self.pack, self.pack_bytes, self.pack_gzip_bytes = None, None, None
            return
        try:
            pack = self.builder.build(self.tables)
            wire_pack = {**pack, 'sales': []} if pack.get('salesPackB64') else pack
            pack_bytes = json.dumps(wire_pack, ensure_ascii=False, separators=(',', ':')).encode('utf-8')
            pack_gzip_bytes = gzip.compress(pack_bytes, compresslevel=6, mtime=0)
        except Exception as e:  # noqa: BLE001 —— 打包失败只降级，不上抛
            self._note_repack_failure(e)
            return
        self.pack, self.pack_bytes, self.pack_gzip_bytes = pack, pack_bytes, pack_gzip_bytes
        self.last_repack_error = None
        tmp = None
        try:
            tmp = write_tmp(self.pack_path, self.pack_bytes)
            os.replace(tmp, self.pack_path)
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
        with self.lock:
            return self.tables_version(), self.pack_bytes, self.pack_gzip_bytes

    def ping_snapshot(self):
        with self.lock:
            rebuild_error = dict(self.last_repack_error) if self.last_repack_error else None
            return {
                'hasPack': self.pack is not None,
                'rebuildError': rebuild_error,
                'meta': self.pack_meta(),
            }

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

    def validate(self, table, rows_with_line, replace=False):
        with self.lock:
            catalogs = self._catalogs()
            price_index = V.build_price_index(self.tables['价格主表']) if table == '对标表' else None
            val_rows = self._val_rows_for(table, rows_with_line, replace=replace)
            ignored_ids = self._ignored_ids_for(table, val_rows, replace=replace)
            results = V.validate_rows(table, val_rows, catalogs, self.tables[table], price_index, ignored_ids=ignored_ids)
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
            return results

    # ---------------- 写 ----------------

    def apply(self, table, upserts, deletes=(), reason='编辑', operator='system', partial=False, replace=False, expected_version=None, patch=False, register_new_configs=False):
        """写入流水线。upserts = [(line, row)]；deletes = [行ID]。
        返回 {results, summary, backupId, packVersion, deleted, packError}。有错且非 partial → 抛 WriteRejected；
        版本不匹配 → 抛 VersionConflict（409）；patch=True 时支持仅传改动列（如 {行ID, 采信}）与表内原行合并后校验。
        落盘中途失败 → 抛 WriteFailed（内存已拉回磁盘状态）；重打包失败不抛，由 packError 如实带回。"""
        with self.lock:
            self._check_expected_version_locked(expected_version)
            if patch and not replace:
                upserts = self._val_rows_for(table, upserts, replace=False)
            catalogs = self._catalogs()
            price_index = V.build_price_index(self.tables['价格主表']) if table == '对标表' else None
            val_rows = self._val_rows_for(table, upserts, replace=replace)
            ignored_ids = self._ignored_ids_for(table, val_rows, deletes=deletes, replace=replace)
            results = V.validate_rows(table, val_rows, catalogs, self.tables[table], price_index, ignored_ids=ignored_ids)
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
            plan = self._plan_write(table, ok_rows, delete_ids, replace, register_new_configs=register_new_configs)
            if plan['conflicts'] or plan['trustConflicts']:
                # 增量更新的行是「原行 + 输入里出现的列」合并出来的，校验时看的是输入行本身：合并后的行键
                # 可能撞上表里另一行，或同一候选组出现 ≥2 条采信行。这里统一兜住。
                for r in results:
                    if r['line'] in plan['conflicts']:
                        r['status'] = 'error'
                        r['reasons'].append(
                            f'更新后行键与表内 {plan["conflicts"][r["line"]]} 重复'
                            f'（增量更新只覆盖文件里出现的列、缺失列保留原值，合并后与它撞键）')
                    if r['line'] in plan['trustConflicts']:
                        r['status'] = 'error'
                        r['reasons'].append(plan['trustConflicts'][r['line']])
                if not partial:
                    msg = '同一候选组不能同时采信多条候选，整批未入库' if plan['trustConflicts'] and not plan['conflicts'] else '有不通过的行，整批未入库'
                    raise WriteRejected(results, msg)
                # partial=True：若有行因碰撞 / 采信冲突被剔除，须对剩余行重跑一遍校验，确保「批内增量声明」依赖链不悬空
                rejected_map = {r['line']: r for r in results if r['line'] is not None and r['status'] == 'error'}
                delete_errs = [r for r in results if r['line'] is None]
                remaining = [(l, r) for l, r in val_rows if l not in rejected_map]
                re_results = V.validate_rows(table, remaining, catalogs, self.tables[table], price_index, ignored_ids=ignored_ids)
                results = sorted([*re_results, *rejected_map.values()], key=lambda x: x['line']) + delete_errs
                if replace:
                    present_ids = {r['rowId'] for r in results if r['rowId']}
                    delete_ids = {rid for rid in deletes if rid in existing_ids and rid not in both_ids} | (existing_ids - present_ids - {''})
                ok_rows = self._ok_rows(val_rows, results)
                plan = self._plan_write(table, ok_rows, delete_ids, replace, register_new_configs=register_new_configs)
            if not ok_rows and not delete_ids:
                return {'results': results, 'summary': V.summarize(results), 'backupId': None,
                        'tablesVersion': self.tables_version(),
                        'packVersion': self.pack and self.pack['tablesVersion'], 'deleted': 0, 'packError': None}
            touched = [table]
            for name, flag in (('产品树', 'newModels'), ('国家默认平台', 'newCountries'), ('时间匹配', 'newWeeks'),
                               ('补采任务', 'recrawlTouch')):
                if plan[flag]:
                    touched.append(name)
            row_counts = {t: len(self.tables.get(t, [])) for t in touched}
            backup_id = backup_tables(self.data_dir, touched, reason, operator, row_counts=row_counts)
            # 各表的新内容先全部落盘成功，才换内存引用、再重打包：中途任何一步失败都不会留下
            # 「内存是新数据、磁盘还是旧数据」的半状态（2026-12-04 审计 F-06）
            staged = {table: (self.columns[table], plan['rows'])}
            if plan['recrawlTouch'] and plan['newRows']:
                tasks = self._resolve_recrawl_tasks(plan['newRows'])
                if tasks is not self.tables.get('补采任务'):
                    staged['补采任务'] = (self.columns['补采任务'], tasks)
            if plan['newModels']:
                staged['产品树'] = (self.columns['产品树'], self._add_tree_rows(plan['newModels']))
            if plan['newCountries']:
                country_cols = list(TABLES['国家默认平台']['columns'])
                self.columns['国家默认平台'] = country_cols
                staged['国家默认平台'] = (country_cols, self._add_country_rows(plan['newCountries']))
            if plan['newWeeks']:
                staged['时间匹配'] = (self.columns['时间匹配'], self._add_time_rows(plan['newWeeks']))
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
        rows, new_rows, conflicts, trust_conflicts, alloc_by_line = self._merge_rows(table, ok_rows, delete_ids, replace, new_countries)
        return {'rows': rows, 'newRows': new_rows, 'conflicts': conflicts, 'trustConflicts': trust_conflicts,
                'allocatedIds': alloc_by_line,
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
        return rows, new_rows, conflicts, trust_conflicts, alloc_by_line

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
        own_of_brand = {}
        mkt_of_model = {}
        series_of_model = {}
        for r in tree:
            br = (r.get('品牌') or '').strip()
            ind = (r.get('产业') or '').strip()
            mod = (r.get('型号') or '').strip()
            own_of_brand.setdefault(br, r.get('是否我司') or '否')
            if (r.get('传播名') or '').strip():
                mkt_of_model.setdefault((ind, br, mod), (r.get('传播名') or '').strip())
            if (r.get('系列') or '').strip():
                series_of_model.setdefault((ind, br, mod), (r.get('系列') or '').strip())
        add = []
        for p in price_rows:
            ind = (p.get('产业') or '').strip()
            br = (p.get('品牌') or '').strip()
            mod = (p.get('型号') or '').strip()
            row = {c: '' for c in self.columns['产品树']}
            row.update({
                '产业': ind,
                '品牌': br,
                '型号': mod,
                '系列': (p.get('系列') or '').strip() or series_of_model.get((ind, br, mod), ''),
                '传播名': (p.get('传播名') or '').strip() or mkt_of_model.get((ind, br, mod), ''),
                '是否我司': own_of_brand.get(br, '否'),
            })
            for c in CONFIG_COLS:
                row[c] = (p.get(c) or '').strip()
            k = row_key_of('产品树', row)
            if k in keys:
                continue
            keys.add(k)
            add.append(row)
        for r, rid in zip(add, alloc_row_ids('产品树', tree, len(add))):
            r['行ID'] = rid
        return tree + add if add else tree

    def _add_country_rows(self, price_rows):
        """价格行里出现没登记过的国家编码时自动登记。返回国家默认平台的新内容（没有新增 = 原列表）；
        落盘由 _commit 统一做。「默认平台」取本批第一条该国家行的平台——行序决定结果，口径待 Eason 定（审计 F-53）。"""
        countries = self.tables['国家默认平台']
        existing = {(r.get('国家编码') or '').strip() for r in countries} - {''}
        cols = list(TABLES['国家默认平台']['columns'])
        add = []
        for p in price_rows:
            cc = (p.get('国家编码') or '').strip()
            if not cc or cc in existing:
                continue
            existing.add(cc)
            vals = {
                '国家编码': cc,
                '国家名': (p.get('国家名') or '').strip(),
                '区域': (p.get('区域') or '').strip(),
                '币种': (p.get('币种') or '').strip(),
                '默认平台': (p.get('平台') or '').strip(),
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
        """把若干张表的新内容落盘：先各自写成 tmp，全部成功后依次 os.replace；调用方在成功后才换内存引用。
        staged = {表名: (columns, rows) 或 文件字节}。任何一步失败都清掉 tmp、把内存拉回磁盘状态，
        并抛 WriteFailed 说明哪些表已写入、哪些没有（2026-12-04 审计 F-06）。"""
        tmps = []
        written = []
        try:
            for name, payload in staged.items():
                path = table_path(self.data_dir, name)
                data = payload if isinstance(payload, bytes) else serialize_table(*payload).encode('utf-8-sig')
                tmps.append((write_tmp(path, data), name))
            while tmps:
                tmp, name = tmps[0]
                os.replace(tmp, table_path(self.data_dir, name))
                tmps.pop(0)
                written.append(name)
        except BaseException as e:
            for tmp, _ in tmps:
                _unlink_quiet(tmp)
            try:
                self.reload()  # 内存拉回磁盘状态：换到一半的表也如实反映出来
            except Exception:  # noqa: BLE001
                traceback.print_exc()
            if not isinstance(e, OSError):
                raise
            raise WriteFailed(written, [n for n in staged if n not in written], e.strerror or '写入失败') from e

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
        # 旧模板的列名别名 → 现名（价格主表「采集批次」→「版本」；旧模板照样能导；同时出现两列则拒绝防静默覆盖）
        if table == '价格主表':
            rename = {old: new for new, olds in COLUMN_ALIASES.items() for old in olds}
            col_set = set(cols)
            for old, new in rename.items():
                if old in col_set and new in col_set:
                    raise ValueError(f'表头不能同时包含「{new}」与旧列名「{old}」')
            cols = [rename.get(c, c) for c in cols]
            for r in rows:
                for k in [k for k in r if k in rename]:
                    r[rename[k]] = r.pop(k)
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
            return list_backups(self.data_dir)

    def restore(self, backup_id, operator='system', expected_version=None):
        with self.lock:
            self._check_expected_version_locked(expected_version)
            bid = '' if backup_id is None else str(backup_id)
            if not bid or bid in ('.', '..') or '/' in bid or '\\' in bid:
                raise KeyError(backup_id)
            src = os.path.join(self.data_dir, 'backups', bid)
            manifest_path = os.path.join(src, 'manifest.json')
            if not os.path.isfile(manifest_path):
                raise KeyError(backup_id)
            with open(manifest_path, encoding='utf-8') as f:
                manifest = json.load(f)
            names = [t for t in manifest.get('tables', {}) if t in TABLES and os.path.exists(os.path.join(src, f'{t}.csv'))]
            if not names:
                raise ValueError('该备份里没有可恢复的数据表')
            row_counts = {t: len(self.tables.get(t, [])) for t in names}
            pre = backup_tables(self.data_dir, names, f'恢复前-{bid}'[:40], operator, row_counts=row_counts)
            staged = {}
            for t in names:
                with open(os.path.join(src, f'{t}.csv'), 'rb') as f:
                    staged[t] = f.read()
            # 备份文件原样写回（字节级一致），走 tmp + 原子替换，不再 copy2 直写在线表文件；
            # 多张表先全部写好 tmp 再依次替换（2026-12-04 审计 F-08）
            self._commit(staged)
            self.reload()
            return {'restored': names, 'preRestoreBackupId': pre,
                    'tablesVersion': self.tables_version(),
                    'packVersion': self.pack and self.pack['tablesVersion'],
                    'packError': self._pack_error('数据已恢复，但数据包生成失败（请查看服务器日志）')}

    # ---------------- 清洁检查（只提示、不改写；阈值可配置） ----------------

    def _load_clean_config(self):
        cfg = dict(DEFAULT_CLEAN)
        if not os.path.exists(self.clean_config_path):
            return cfg
        try:
            with open(self.clean_config_path, encoding='utf-8') as f:
                raw = json.load(f)
            if isinstance(raw, dict):
                cand = dict(DEFAULT_CLEAN)
                cand.update({k: raw[k] for k in DEFAULT_CLEAN if k in raw})
                try:
                    return check_clean_config(cand)  # 与 set_clean_config 同一份范围校验（审计 F-19）
                except ValueError as e:
                    sys.stderr.write(f'[pricelens-server] clean-config.json 不合法（{e}），改用默认阈值\n')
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
            os.makedirs(self.data_dir, exist_ok=True)
            tmp = write_tmp(self.clean_config_path, json.dumps(nxt, ensure_ascii=False, indent=2).encode('utf-8'))
            try:
                os.replace(tmp, self.clean_config_path)
            except BaseException:
                try:
                    if os.path.exists(tmp):
                        os.unlink(tmp)
                except OSError:
                    pass
                raise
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
                key = ((p.get('brand') or '').strip(), (p.get('model_name') or '').strip())
                out.setdefault(key, ref)
        return out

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
                series[(r['国家编码'], r.get('币种') or '', r['平台'], r['品牌'], r['型号'], *[r[c] for c in CONFIG_COLS], *[r[c] for c in MINOR_COLS])].append(r)
            picked_for_outlier = []
            series_issues = []
            for k, rs in series.items():
                ccy = k[1]
                series_med = V.median([price_of(r) for r in rs])
                ref_usd = ref_by_bm.get((k[3], k[4]))
                by_w_rows = defaultdict(list)
                for r in rs:
                    if price_of(r) is not None:
                        by_w_rows[r['周']].append(r)
                by_week = {}
                label = [x for x in (k[0], *k[2:]) if x]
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
                                'series': dict(zip(SERIES_COLS, k)),
                                'missingWeeks': gap,
                                'beforeRowId': by_week[before[-1]]['行ID'] if before else None,
                                'afterRowId': by_week[after[0]]['行ID'] if after else None,
                            },
                        ))

            # 1. 极值（同 国家×币种×品牌×型号×配置1-2 每周实际生效取价行偏离历史中位）
            # 仅对实际生效周代表行判定极值，避免已过滤掉的 <5% 误抓候选（如配件误列）污染「离均值差过大」队列。
            outlier_groups = defaultdict(list)
            for r in picked_for_outlier:
                outlier_groups[(r['国家编码'], r.get('币种') or '', r['品牌'], r['型号'], r['配置1'], r['配置2'])].append(r)
            f = cfg['outlier_factor']
            for k, rs in outlier_groups.items():
                med = V.median([price_of(r) for r in rs])
                if not med:
                    continue
                ccy = k[1]
                for r in rs:
                    v = price_of(r)
                    if v is not None and (v > med * f or v < med / f):
                        issues.append(self._issue(
                            'outlier',
                            [k[0], k[2], k[3], k[4], k[5], r['周'], r['平台']],
                            [r['行ID']],
                            f'成交价 {self._fmt_price(v, ccy)}，同国同配置历史中位 {self._fmt_price(med, ccy)}（{v / med:.2f} 倍）',
                        ))
            issues.extend(series_issues)

            # 3. 跨平台偏离（同 国家×币种×周×品牌×型号×配置×次要配置，多平台间本币偏离当周中位）
            cp_groups = defaultdict(lambda: defaultdict(list))
            for r in rows:
                if price_of(r) is not None:
                    gk = (r['国家编码'], r.get('币种') or '', r['周'], r['品牌'], r['型号'], *[r[c] for c in CONFIG_COLS], *[r[c] for c in MINOR_COLS])
                    cp_groups[gk][r['平台']].append(r)
            for gk, pf_map in cp_groups.items():
                if len(pf_map) < 2:
                    continue
                ccy = gk[1]
                ref_usd = ref_by_bm.get((gk[3], gk[4]))
                cp_med = V.median([price_of(r) for wrs in pf_map.values() for r in wrs])
                pf_rep = {pf: self._pick_week_row(wrs, median_deal=cp_med, ref_price_usd=ref_usd) for pf, wrs in pf_map.items()}
                vals = [price_of(r) for r in pf_rep.values() if r]
                med = V.median(vals)
                if not med:
                    continue
                base_label = [x for x in (gk[0], *gk[2:]) if x]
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
            if not os.path.exists(self.log_path):
                return []
            with open(self.log_path, encoding='utf-8-sig', newline='') as f:
                return list(csv.DictReader(f))

    def _append_log(self, entry):
        new = not os.path.exists(self.log_path) or os.path.getsize(self.log_path) == 0
        with open(self.log_path, 'a', encoding='utf-8-sig' if new else 'utf-8', newline='') as f:
            w = csv.DictWriter(f, fieldnames=CLEAN_LOG_COLS)
            if new:
                w.writeheader()
            w.writerow(entry)

    def ignore_issues(self, issue_ids, note='', operator='system'):
        """批量忽略（2026-12-02 第六轮待办④）：一次算完全部问题，再逐条记日志——
        此前管理台逐条调 resolve_issue，每条都要把全表异常重算一遍（千条级批量要跑很久）。不改价格数据，不触发打包。"""
        with self.lock:
            by_id = {i['id']: i for i in self.clean_issues()}
            now = datetime.now().isoformat(timespec='seconds')
            ignored, missing = 0, []
            for iid in issue_ids:
                issue = by_id.get(iid)
                if issue is None:
                    missing.append(iid)
                    continue
                self._append_log({'时间': now, '操作者': operator, '问题ID': iid, '类型': issue['kindLabel'], '动作': '忽略',
                                  '行ID': issue['rowIds'][0] if issue['rowIds'] else '', '改动': '', '备注': note or ''})
                ignored += 1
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
                ref_s = ref_by_bm.get((br_s, mo_s))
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
                ref_usd = ref_by_bm.get((brand, model))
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

    def adjudication_queue(self, queue='spread', cc='', industry='', brand='', model='', platform='', q='', offset=0, limit=50):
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
                if industry and ind_lookup.get((iss_cc, iss_pf, iss_brand, iss_model)) != industry:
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
                picked.sort(key=lambda it: (-it['spreadPct'], -int(re.sub(r'\D', '', it['week']) or 0), it['id']))
            elif queue == 'gap':
                picked = []
            else:
                raise ValueError(f'未知的队列类型：{queue}')

            total = len(picked)
            offset = max(0, offset)
            page = picked[offset:] if limit is None else picked[offset:offset + max(0, limit)]
            return {
                'stats': idx['stats'],
                'queueCounts': q_counts,
                'queue': queue,
                'total': total,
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
        ref_usd = self._model_ref_price_map().get((item['brand'], item['model']))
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
        empty = {'countryMap': {}, 'modelMap': {}, 'seriesMap': {}}
        try:
            with open(self.raw_aliases_path, encoding='utf-8') as f:
                raw = json.load(f)
            if not isinstance(raw, dict):
                return empty
            return {
                'countryMap': dict(raw.get('countryMap')) if isinstance(raw.get('countryMap'), dict) else {},
                'modelMap': dict(raw.get('modelMap')) if isinstance(raw.get('modelMap'), dict) else {},
                'seriesMap': dict(raw.get('seriesMap')) if isinstance(raw.get('seriesMap'), dict) else {},
            }
        except (OSError, ValueError):
            return empty

    def _merge_raw_decisions_with_saved(self, decisions):
        req = dict(decisions or {}) if isinstance(decisions, dict) else {}
        if decisions is not None and not isinstance(decisions, dict):
            return decisions, 0
        saved = self._load_raw_aliases()
        applied = 0
        for field in ('countryMap', 'modelMap', 'seriesMap'):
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
                merged[ks] = v
                if ks not in r_dict:
                    applied += 1
            for k, v in r_dict.items():
                merged[k] = v
            if merged:
                req[field] = merged
        return req, applied

    def _save_raw_aliases(self, decisions):
        if not isinstance(decisions, dict):
            return
        cur = self._load_raw_aliases()
        changed = False
        for field in ('countryMap', 'modelMap', 'seriesMap'):
            incoming = decisions.get(field)
            if not isinstance(incoming, dict) or not incoming:
                continue
            target = cur[field]
            for k, v in incoming.items():
                ks = str(k or '').strip()
                if not ks or not v:
                    continue
                if isinstance(v, dict) and not any(str(val or '').strip() for val in v.values()):
                    continue
                if target.get(ks) != v:
                    target[ks] = v
                    changed = True
        if not changed:
            return
        tmp = None
        try:
            tmp = write_tmp(self.raw_aliases_path, json.dumps(cur, ensure_ascii=False, indent=2).encode('utf-8'))
            os.replace(tmp, self.raw_aliases_path)
        except OSError:
            try:
                if tmp and os.path.exists(tmp):
                    _unlink_quiet(tmp)
            except OSError:
                pass
            traceback.print_exc()

    def entity_check(self, table, rows_with_line):
        with self.lock:
            return raw_cleaner.build_entity_check(table, rows_with_line, self.tables)

    def preview_raw_upload(self, data, decisions=None):
        with self.lock:
            merged_decisions, saved_applied = self._merge_raw_decisions_with_saved(decisions)
            cleaned = raw_cleaner.clean_raw_upload(data, self.tables, merged_decisions)
            cleaned_rows = cleaned['cleanedWithLine']
            upsert_rows = cleaned.get('upsertWithLine') if 'upsertWithLine' in cleaned else cleaned_rows
            is_replace = cleaned.get('updateMode') == 'replace'
            val_results = self.validate('价格主表', upsert_rows, replace=is_replace) if upsert_rows else []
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
            return {
                'sheet': cleaned['sheet'],
                'columns': cleaned['columns'],
                'columnMapping': cleaned['columnMapping'],
                'totalRawRows': cleaned['totalRawRows'],
                'cleanedCount': cleaned['cleanedCount'],
                'reviewCount': cleaned['reviewCount'],
                'entityCheck': cleaned['entityCheck'],
                'updateMode': cleaned.get('updateMode') or 'incremental',
                'incrementalSummary': cleaned.get('incrementalSummary'),
                'savedAliasesApplied': saved_applied,
                'validationSummary': V.summarize(val_results),
                'validationErrors': val_errors[:50],
                'cleanedSample': [r for _, r in cleaned_rows[:50]],
                'reviewSample': cleaned['reviewRows'][:100],
                'unresolvedCountries': cleaned.get('unresolvedCountries') or [],
                'tablesVersion': self.tables_version(),
            }

    def apply_raw_clean(self, data, decisions=None, mode='upsert', partial=False, operator='system', expected_version=None):
        with self.lock:
            self._check_expected_version_locked(expected_version)
            if decisions is not None and not isinstance(decisions, dict):
                raise ValueError('decisions 必须是对象')
            merged_decisions, _ = self._merge_raw_decisions_with_saved(decisions)
            eff_decisions = dict(merged_decisions or {})
            if mode == 'replace' and not eff_decisions.get('updateMode'):
                eff_decisions['updateMode'] = 'replace'
            cleaned = raw_cleaner.clean_raw_upload(data, self.tables, eff_decisions)
            upsert_rows = cleaned.get('upsertWithLine') if 'upsertWithLine' in cleaned else cleaned['cleanedWithLine']
            is_replace = (mode == 'replace') or (cleaned.get('updateMode') == 'replace')
            if is_replace and not upsert_rows:
                raise ValueError('整表替换模式下没有可入库的标准行，已拒绝清空表')
            out = self.apply(
                '价格主表',
                upsert_rows,
                (),
                '原始全量表清洗导入',
                operator,
                partial=(False if is_replace else partial),
                replace=is_replace,
                expected_version=expected_version,
                register_new_configs=True,
            )
            self._save_raw_aliases(decisions)
            out['reviewCount'] = cleaned['reviewCount']
            out['entityCheck'] = cleaned['entityCheck']
            out['sheet'] = cleaned['sheet']
            out['updateMode'] = cleaned.get('updateMode') or ('replace' if is_replace else 'incremental')
            out['incrementalSummary'] = cleaned.get('incrementalSummary')
            return out

    def export_raw_clean(self, data, decisions=None, kind='cleaned'):
        with self.lock:
            merged_decisions, _ = self._merge_raw_decisions_with_saved(decisions)
            cleaned = raw_cleaner.clean_raw_upload(data, self.tables, merged_decisions)
            if kind == 'review':
                return raw_cleaner.export_review_xlsx(cleaned['reviewRows']), '待人工确认清单.xlsx'
            return (
                raw_cleaner.export_cleaned_xlsx([r for _, r in cleaned['cleanedWithLine']], cleaned['columns']),
                '价格主表-清洗标准版.xlsx',
            )
