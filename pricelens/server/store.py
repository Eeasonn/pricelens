# ============================================================
# 数据服务（2026-12-01）：10 张表的内存镜像 + 写入流水线 + 打包 + 清洁检查。
# 写入流水线（行编辑、整表导入、清洁检查处理、备份恢复共用）：
#   校验 → 有错默认整批拒（partial 只写通过的行）→ 写前备份 → 原子写表 → 增量重打包。
# 全部规则通用：没有针对具体型号 / 品牌 / 国家的逻辑。
# ============================================================
import csv
import hashlib
import io
import json
import os
import shutil
import threading
from collections import defaultdict
from datetime import datetime

import pack_builder
import validate as V
from tables import (COLUMN_ALIASES, CONFIG_COLS, MINOR_COLS, RECRAWL_DONE, RECRAWL_OPEN, TABLES, alloc_row_ids,
                    backup_tables, list_backups, load_table, recrawl_key_of, row_key_of, save_table, table_path)

# 价格主表导入模板末尾的四列（不落表）：新型号 / 新平台 / 新国家声明
EXTRA_PRICE_COLS = ['新增型号', '系列', '新增平台', '新增国家']
# 清洁检查默认阈值（可通过 clean-config.json 与管理台「阈值设置」调整并持久化）
DEFAULT_CLEAN = {
    'outlier_factor': 1.8,        # 极值：同国×币种×品牌×型号×配置1-2 本币成交价偏离历史中位 >×1.8 或 <÷1.8
    'mom_ratio': 0.20,            # 环比异常：同平台相邻有价周本币成交价变化 > ±20%
    'cross_platform_ratio': 0.25, # 跨平台偏离：同国同品同配置同周多平台，本币成交价偏离当周中位 > ±25%
    'version_diff_ratio': 0.25,   # 同周版本价差：同周同平台多版本本币成交价（最高/最低 - 1）> 25%
    'rrp_ratio_high': 2.0,        # 划线价 / 成交价 > 2.0
    'rrp_ratio_low': 1.0,         # 划线价 / 成交价 < 1.0
}
CLEAN = DEFAULT_CLEAN
CLEAN_KINDS = {
    'outlier': '极值',
    'mom': '环比异常',
    'cross_platform': '跨平台偏离',
    'version_diff': '版本价差',
    'gap': '缺周',
    'rrp_ratio': '划线价比例异常',
    'single_week': '只剩单周',
}
CLEAN_LOG_COLS = ['时间', '操作者', '问题ID', '类型', '动作', '行ID', '改动', '备注']


class WriteRejected(Exception):
    def __init__(self, results, message='有不通过的行，整批未入库'):
        super().__init__(message)
        self.results = results


class Store:
    def __init__(self, data_dir):
        self.data_dir = data_dir
        self.lock = threading.RLock()
        self.builder = pack_builder.PackBuilder()
        self.tables = {}
        self.columns = {}
        self.pack = None
        self.pack_bytes = None
        self._clean_cache = None
        self.pack_path = os.path.join(data_dir, 'latest-pack.json')
        self.log_path = os.path.join(data_dir, 'clean-log.csv')
        self.clean_config_path = os.path.join(data_dir, 'clean-config.json')
        self._clean_config = self._load_clean_config()
        self.reload()

    # ---------------- 读 ----------------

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
            self._repack()

    def has_tables(self):
        return bool(self.tables.get('价格主表'))

    def _repack(self):
        self._clean_cache = None
        if not self.has_tables():
            self.pack, self.pack_bytes = None, None
            return
        self.pack = self.builder.build(self.tables)
        self.pack_bytes = json.dumps(self.pack, ensure_ascii=False, separators=(',', ':')).encode('utf-8')
        tmp = self.pack_path + '.tmp'
        with open(tmp, 'wb') as f:
            f.write(self.pack_bytes)
        os.replace(tmp, self.pack_path)

    def pack_meta(self):
        if not self.pack:
            return None
        dims = self.pack['dims']
        return {'generatedAt': self.pack['generatedAt'], 'tablesVersion': self.pack['tablesVersion'],
                'weeks': len(dims['time']), 'skus': len(dims['product']), 'sales': len(self.pack['sales']),
                'rebuilt': list(self.builder.last_rebuilt)}

    def schema(self):
        return [{'name': t, 'prefix': s['prefix'], 'columns': self.columns.get(t) or s['columns'], 'key': s['key'],
                 'required': s['required'], 'rows': len(self.tables.get(t, []))} for t, s in TABLES.items()]

    def query(self, table, filters=None, q='', sort=None, desc=False, offset=0, limit=100, week_from=None, week_to=None):
        """筛选（列 = 值，精确）+ 周区间（含两端，按「周」列字符串比较：2026W19 ≤ 周 ≤ 2026W48）
        + 全文（任一列包含，大小写不敏感）+ 排序 + 分页。limit=None = 全部（筛选导出用）。"""
        rows = self.tables[table]
        filters = {k: v for k, v in (filters or {}).items() if k in self.columns[table]}
        if filters:
            rows = [r for r in rows if all((r.get(k) or '') == v for k, v in filters.items())]
        if (week_from or week_to) and '周' in self.columns[table]:
            lo, hi = week_from or '', week_to or '\uffff'
            rows = [r for r in rows if lo <= (r.get('周') or '') <= hi]
        if q:
            needle = q.lower()
            rows = [r for r in rows if any(needle in (v or '').lower() for v in r.values())]
        if sort and sort in self.columns[table]:
            def sk(r):
                v = r.get(sort) or ''
                n = V.parse_float(v)
                return (0, n, '') if n is not None else (1, 0, v)
            rows = sorted(rows, key=sk, reverse=desc)
        total = len(rows)
        page = rows[offset:] if limit is None else rows[offset:offset + limit]
        return {'total': total, 'rows': page, 'columns': self.columns[table]}

    # ---------------- 校验 ----------------

    def _catalogs(self):
        return V.build_catalogs(self.tables)

    def validate(self, table, rows_with_line):
        catalogs = self._catalogs()
        price_index = V.build_price_index(self.tables['价格主表']) if table == '对标表' else None
        return V.validate_rows(table, rows_with_line, catalogs, self.tables[table], price_index)

    # ---------------- 写 ----------------

    def apply(self, table, upserts, deletes=(), reason='编辑', operator='system', partial=False, replace=False):
        """写入流水线。upserts = [(line, row)]；deletes = [行ID]。
        返回 {results, summary, backupId, packVersion, deleted}。有错且非 partial → 抛 WriteRejected。"""
        with self.lock:
            results = self.validate(table, upserts)
            existing_ids = {(r.get('行ID') or '').strip() for r in self.tables[table]}
            for rid in deletes:
                if rid not in existing_ids:
                    results.append({'line': None, 'rowId': rid, 'status': 'error', 'reasons': [f'要删除的行ID「{rid}」不存在'],
                                    'suggestions': []})
            errors = [r for r in results if r['status'] == 'error']
            if errors and not partial:
                raise WriteRejected(results)
            ok_lines = {r['line'] for r in results if r['status'] in ('update', 'new') and r['line'] is not None}
            ok_rows = [(line, row) for line, row in upserts if line in ok_lines]
            present_ids = {r['rowId'] for r in results if r['status'] != 'error' and r['rowId']}
            delete_ids = {rid for rid in deletes if rid in existing_ids}
            if replace:
                delete_ids |= existing_ids - present_ids - {''}
            touched = [table]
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
                batch_series_by_model = {}
                for _, row in ok_rows:
                    key_m = ((row.get('产业') or '').strip(), (row.get('品牌') or '').strip(), (row.get('型号') or '').strip())
                    ser = (row.get('系列') or '').strip()
                    if ser and key_m not in batch_series_by_model:
                        batch_series_by_model[key_m] = ser
                    if (row.get('新增型号') or '').strip() == '是':
                        new_models.append(row)
                    elif key_m in batch_series_by_model:
                        # 同批前面行已声明新增该型号，后续行若带了不同配置也一并补进产品树
                        probe = {'产业': key_m[0], '品牌': key_m[1], '型号': key_m[2],
                                 **{c: (row.get(c) or '').strip() for c in CONFIG_COLS}}
                        if row_key_of('产品树', probe) not in existing_tree_keys:
                            new_models.append({**row, '系列': ser or batch_series_by_model[key_m]})
                    cc = (row.get('国家编码') or '').strip()
                    if cc and cc not in existing_ccs and cc not in seen_new_ccs:
                        seen_new_ccs.add(cc)
                        new_countries.append(row)
                    wk = (row.get('周') or '').strip()
                    if wk and wk not in existing_weeks and wk not in seen_new_weeks and pack_builder.iso_week_info(wk):
                        seen_new_weeks.add(wk)
                        new_weeks.append(wk)
                if new_models:
                    touched.append('产品树')
                if new_countries:
                    touched.append('国家默认平台')
                if new_weeks:
                    touched.append('时间匹配')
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
                if recrawl_touch:
                    touched.append('补采任务')
            if not ok_rows and not delete_ids:
                return {'results': results, 'summary': V.summarize(results), 'backupId': None,
                        'packVersion': self.pack and self.pack['tablesVersion'], 'deleted': 0}
            backup_id = backup_tables(self.data_dir, touched, reason, operator)
            rows = [dict(r) for r in self.tables[table] if (r.get('行ID') or '').strip() not in delete_ids]
            by_id = {(r.get('行ID') or '').strip(): r for r in rows}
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
            cols = self.columns[table]
            new_rows = []
            for _, row in ok_rows:
                clean = {c: (row.get(c) or '').strip() for c in cols}
                if table == '价格主表':
                    clean['版本'] = clean['版本'] or '1'
                    clean = V.autofill_price_row(clean, catalogs)
                rid = clean.get('行ID')
                old = by_id.get(rid) if rid else None
                if table == '价格主表' and old is not None:
                    # 本币价或汇率改了、美元价没跟着改：美元价按 价格 ÷ 汇率 重算
                    for usd_col, local_col in (('平台成交价(美元)', '平台成交价'), ('平台划线价(美元)', '平台划线价')):
                        moved = clean[local_col] != old.get(local_col, '') or clean['汇率(本币/美元)'] != old.get('汇率(本币/美元)', '')
                        if moved and clean[usd_col] == old.get(usd_col, ''):
                            clean[usd_col] = ''
                    clean = V.autofill_price_row(clean, catalogs)
                if old is not None:
                    old.update(clean)
                else:
                    new_rows.append(clean)
            need_ids = [r for r in new_rows if not r.get('行ID')]
            for r, rid in zip(need_ids, alloc_row_ids(table, rows + new_rows, len(need_ids))):
                r['行ID'] = rid
            rows.extend(new_rows)
            self.tables[table] = rows
            save_table(self.data_dir, table, cols, rows)
            if recrawl_touch and new_rows:
                self._resolve_recrawl_tasks(new_rows)
            if new_models:
                self._add_tree_rows(new_models)
            if new_countries:
                self._add_country_rows(new_countries)
            if new_weeks:
                self._add_time_rows(new_weeks)
            self._repack()
            return {'results': results, 'summary': V.summarize(results), 'backupId': backup_id,
                    'packVersion': self.pack and self.pack['tablesVersion'], 'deleted': len(delete_ids)}

    def _add_tree_rows(self, price_rows):
        tree = self.tables['产品树']
        keys = {row_key_of('产品树', r) for r in tree}
        own_of_brand = {}
        for r in tree:
            own_of_brand.setdefault(r.get('品牌') or '', r.get('是否我司') or '否')
        add = []
        for p in price_rows:
            row = {c: '' for c in self.columns['产品树']}
            row.update({'产业': p.get('产业', '').strip(), '品牌': p.get('品牌', '').strip(), '型号': p.get('型号', '').strip(),
                        '系列': p.get('系列', '').strip(), '是否我司': own_of_brand.get(p.get('品牌', '').strip(), '否')})
            for c in CONFIG_COLS:
                row[c] = (p.get(c) or '').strip()
            k = row_key_of('产品树', row)
            if k in keys:
                continue
            keys.add(k)
            add.append(row)
        for r, rid in zip(add, alloc_row_ids('产品树', tree, len(add))):
            r['行ID'] = rid
        tree.extend(add)
        save_table(self.data_dir, '产品树', self.columns['产品树'], tree)

    def _add_country_rows(self, price_rows):
        countries = self.tables['国家默认平台']
        existing = {(r.get('国家编码') or '').strip() for r in countries} - {''}
        cols = self.columns.get('国家默认平台') or list(TABLES['国家默认平台']['columns'])
        add = []
        for p in price_rows:
            cc = (p.get('国家编码') or '').strip()
            if not cc or cc in existing:
                continue
            existing.add(cc)
            row = {c: '' for c in cols}
            row.update({
                '国家编码': cc,
                '国家名': (p.get('国家名') or '').strip(),
                '区域': (p.get('区域') or '').strip(),
                '币种': (p.get('币种') or '').strip(),
                '默认平台': (p.get('平台') or '').strip(),
            })
            add.append(row)
        if not add:
            return
        for r, rid in zip(add, alloc_row_ids('国家默认平台', countries, len(add))):
            r['行ID'] = rid
        countries.extend(add)
        self.tables['国家默认平台'] = countries
        save_table(self.data_dir, '国家默认平台', cols, countries)

    def _add_time_rows(self, weeks):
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
            return
        for r, rid in zip(add, alloc_row_ids('时间匹配', time_rows, len(add))):
            r['行ID'] = rid
        time_rows.extend(add)
        time_rows.sort(key=lambda r: (r.get('周') or '').strip())
        self.tables['时间匹配'] = time_rows
        save_table(self.data_dir, '时间匹配', cols, time_rows)

    def _resolve_recrawl_tasks(self, new_price_rows):
        """通用规则（2026-12-02 待办 61）：同一 周 × 产品 × 平台 出现新的价格行时，
        对应「待补采」任务自动置为「已补录」，关联行ID 记下命中的价格行。只按补采定位键
        （国家 × 产业 × 品牌 × 型号 × 配置 × 次要配置 × 平台 × 周）匹配，不按具体
        型号 / 品牌 / 国家分支。"""
        tasks = self.tables.get('补采任务') or []
        if not tasks:
            return
        hit_ids = {}
        for r in new_price_rows:
            rid = (r.get('行ID') or '').strip()
            k = recrawl_key_of(r)
            if rid and k not in hit_ids:
                hit_ids[k] = rid
        if not hit_ids:
            return
        changed = False
        for t in tasks:
            if (t.get('状态') or '').strip() != RECRAWL_OPEN:
                continue
            if recrawl_key_of(t) in hit_ids:
                t['状态'] = RECRAWL_DONE
                t['关联行ID'] = hit_ids[recrawl_key_of(t)]
                changed = True
        if changed:
            self.tables['补采任务'] = tasks
            save_table(self.data_dir, '补采任务', self.columns.get('补采任务') or list(TABLES['补采任务']['columns']), tasks)

    # ---------------- 导入 / 导出 ----------------

    def template_columns(self, table):
        cols = list(self.columns[table])
        return cols + EXTRA_PRICE_COLS if table == '价格主表' else cols

    def export_rows(self, table, rows=None):
        return self.template_columns(table), self.tables[table] if rows is None else rows

    def parse_upload(self, table, data):
        """上传文件字节 → [(line, row)]。按魔数判断 xlsx / csv。缺必填列 → ValueError。"""
        import xlsx_io
        if xlsx_io.is_xlsx(data):
            cols, rows = xlsx_io.read_xlsx(data)
        else:
            text = None
            for enc in ('utf-8-sig', 'gb18030'):
                try:
                    text = data.decode(enc)
                    break
                except UnicodeDecodeError:
                    continue
            if text is None:
                raise ValueError('文件既不是 xlsx，也不是 UTF-8 / GBK 编码的 csv')
            reader = csv.reader(io.StringIO(text))
            grid = list(reader)
            cols = [c.strip() for c in grid[0]] if grid else []
            rows = [{c: (line[i] if i < len(line) else '') for i, c in enumerate(cols) if c}
                    for line in grid[1:] if any(x.strip() for x in line)]
        # 旧模板的列名别名 → 现名（价格主表「采集批次」→「版本」；旧模板照样能导）
        if table == '价格主表':
            rename = {old: new for new, olds in COLUMN_ALIASES.items() for old in olds}
            cols = [rename.get(c, c) for c in cols]
            rows = [{rename.get(k, k): v for k, v in r.items()} for r in rows]
        # 兼容 Excel 常见斜杠/单数字日期（2026/9/1 → 2026-09-01），落盘统一 ISO 格式
        for r in rows:
            for dcol in ('采集日期', '开始', '结束', '起始日'):
                if dcol in r and r[dcol]:
                    nd = V.normalize_date(r[dcol])
                    if nd:
                        r[dcol] = nd
        known = set(self.template_columns(table))
        missing = [c for c in TABLES[table]['required'] if c not in cols]
        if missing:
            raise ValueError(f'缺少必填列：{"、".join(missing)}（模板列见导出文件）')
        unknown = [c for c in cols if c and c not in known]
        if unknown:
            raise ValueError(f'有不认识的列：{"、".join(unknown[:10])}（请用导出的模板）')
        return [(i + 2, r) for i, r in enumerate(rows)]

    # ---------------- 备份 ----------------

    def backups(self):
        return list_backups(self.data_dir)

    def restore(self, backup_id, operator='system'):
        with self.lock:
            src = os.path.join(self.data_dir, 'backups', os.path.basename(backup_id))
            manifest_path = os.path.join(src, 'manifest.json')
            if not os.path.isfile(manifest_path):
                raise KeyError(backup_id)
            with open(manifest_path, encoding='utf-8') as f:
                manifest = json.load(f)
            names = [t for t in manifest.get('tables', {}) if t in TABLES and os.path.exists(os.path.join(src, f'{t}.csv'))]
            pre = backup_tables(self.data_dir, names, f'恢复前-{backup_id}'[:40], operator)
            for t in names:
                shutil.copy2(os.path.join(src, f'{t}.csv'), table_path(self.data_dir, t))
            self.reload()
            return {'restored': names, 'preRestoreBackupId': pre, 'packVersion': self.pack and self.pack['tablesVersion']}

    # ---------------- 清洁检查（只提示、不改写；阈值可配置） ----------------

    def _load_clean_config(self):
        cfg = dict(DEFAULT_CLEAN)
        if not os.path.exists(self.clean_config_path):
            return cfg
        try:
            with open(self.clean_config_path, encoding='utf-8') as f:
                raw = json.load(f)
            if isinstance(raw, dict):
                for k in DEFAULT_CLEAN:
                    if k in raw:
                        v = V.parse_float(raw[k])
                        if v is not None and v > 0:
                            cfg[k] = round(v, 4)
        except Exception:
            pass
        return cfg

    def clean_config(self):
        return dict(self._clean_config)

    def set_clean_config(self, patch=None, reset=False):
        with self.lock:
            if reset:
                nxt = dict(DEFAULT_CLEAN)
            else:
                if not isinstance(patch, dict):
                    raise ValueError('配置参数应为对象')
                nxt = dict(self._clean_config)
                bounds = {
                    'outlier_factor': (1.05, 20.0, '极值倍率'),
                    'mom_ratio': (0.01, 5.0, '环比波动阈值'),
                    'cross_platform_ratio': (0.01, 5.0, '跨平台偏离阈值'),
                    'version_diff_ratio': (0.01, 5.0, '同周版本价差阈值'),
                    'rrp_ratio_low': (0.1, 5.0, '划线价比例下限'),
                    'rrp_ratio_high': (1.0, 20.0, '划线价比例上限'),
                }
                for k, (lo, hi, label) in bounds.items():
                    if k not in patch or patch[k] is None or patch[k] == '':
                        continue
                    v = V.parse_float(patch[k])
                    if v is None or v < lo or v > hi:
                        raise ValueError(f'{label}应在 {lo:g}–{hi:g} 之间')
                    nxt[k] = round(v, 4)
                if nxt['rrp_ratio_high'] <= nxt['rrp_ratio_low']:
                    raise ValueError('划线价比例上限须大于下限')
            os.makedirs(self.data_dir, exist_ok=True)
            tmp = self.clean_config_path + '.tmp'
            with open(tmp, 'w', encoding='utf-8') as f:
                json.dump(nxt, f, ensure_ascii=False, indent=2)
            os.replace(tmp, self.clean_config_path)
            self._clean_config = nxt
            self._clean_cache = None
            return dict(nxt)

    @staticmethod
    def _local_price(r):
        v = V.parse_float(r.get('平台成交价'))
        if v is not None and v > 0:
            return v
        u = V.parse_float(r.get('平台成交价(美元)'))
        return u if (u is not None and u > 0) else None

    @classmethod
    def _pick_week_row(cls, rs):
        trusted = [r for r in rs if (r.get('采信') or '').strip() == '是' and cls._local_price(r) is not None]
        pool = trusted or [r for r in rs if cls._local_price(r) is not None]
        return min(pool, key=cls._local_price) if pool else None

    @staticmethod
    def _fmt_price(v, ccy):
        if v is None:
            return '—'
        num_str = f'{v:,.0f}' if abs(v - round(v)) < 0.005 else f'{v:,.2f}'
        return f'{num_str} {ccy}'.strip() if ccy else num_str

    def _issue(self, kind, key, row_ids, detail):
        iid = hashlib.sha1(json.dumps([kind, key, sorted(row_ids)], ensure_ascii=False).encode('utf-8')).hexdigest()[:12]
        return {'id': iid, 'kind': kind, 'kindLabel': CLEAN_KINDS[kind], 'key': key, 'rowIds': row_ids, 'detail': detail}

    def clean_issues(self):
        if self._clean_cache is not None:
            return self._clean_cache
        cfg = self._clean_config
        rows = self.tables['价格主表']
        weeks = sorted((r.get('周') or '') for r in self.tables['时间匹配'])
        week_idx = {w: idx for idx, w in enumerate(weeks)}
        issues = []
        price_of = self._local_price

        # 1. 极值（同 国家×币种×品牌×型号×配置1-2 本币成交价偏离历史中位）
        groups = defaultdict(list)
        for r in rows:
            groups[(r['国家编码'], r.get('币种') or '', r['品牌'], r['型号'], r['配置1'], r['配置2'])].append(r)
        f = cfg['outlier_factor']
        for k, rs in groups.items():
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

        # 2. 单平台时序：环比异常（本币）+ 同周多版本价差 + 单周 + 缺周
        series = defaultdict(list)
        for r in rows:
            series[(r['国家编码'], r.get('币种') or '', r['平台'], r['品牌'], r['型号'], *[r[c] for c in CONFIG_COLS], *[r[c] for c in MINOR_COLS])].append(r)
        for k, rs in series.items():
            ccy = k[1]
            by_w_rows = defaultdict(list)
            for r in rs:
                if price_of(r) is not None:
                    by_w_rows[r['周']].append(r)
            by_week = {}
            label = [x for x in (k[0], *k[2:]) if x]
            for w, wrs in sorted(by_w_rows.items()):
                picked = self._pick_week_row(wrs)
                if picked:
                    by_week[w] = picked
                if len(wrs) >= 2:
                    ordered = sorted(wrs, key=price_of)
                    lo, hi = price_of(ordered[0]), price_of(ordered[-1])
                    if lo and (hi / lo - 1) > cfg['version_diff_ratio']:
                        issues.append(self._issue(
                            'version_diff',
                            label + [w],
                            [x['行ID'] for x in ordered],
                            f'{w} 同平台 {len(ordered)} 个版本价差 +{(hi / lo - 1) * 100:.0f}%（最低 {self._fmt_price(lo, ccy)} / 最高 {self._fmt_price(hi, ccy)}）',
                        ))
            ws = sorted(by_week)
            if len(ws) == 1:
                issues.append(self._issue('single_week', label, [by_week[ws[0]]['行ID']], f'只有 {ws[0]} 一周有价'))
            for a, b in zip(ws, ws[1:]):
                pa, pb = price_of(by_week[a]), price_of(by_week[b])
                if pa and abs(pb / pa - 1) > cfg['mom_ratio']:
                    skipped = (week_idx[b] - week_idx[a] - 1) if (a in week_idx and b in week_idx) else 0
                    gap_note = f'，隔 {skipped} 缺采周' if skipped > 0 else ''
                    issues.append(self._issue(
                        'mom',
                        label + [f'{a}→{b}'],
                        [by_week[a]['行ID'], by_week[b]['行ID']],
                        f'{a} {self._fmt_price(pa, ccy)} → {b} {self._fmt_price(pb, ccy)}（{(pb / pa - 1) * 100:+.0f}%{gap_note}）',
                    ))
            if len(ws) >= 2 and weeks:
                span = [w for w in weeks if ws[0] <= w <= ws[-1]]
                gap = [w for w in span if w not in by_week]
                if gap:
                    issues.append(self._issue('gap', label, [], f'{ws[0]}–{ws[-1]} 之间缺 {len(gap)} 周：{"、".join(gap[:8])}{"…" if len(gap) > 8 else ""}'))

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
            pf_rep = {pf: self._pick_week_row(wrs) for pf, wrs in pf_map.items()}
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
        if not os.path.exists(self.log_path):
            return []
        with open(self.log_path, encoding='utf-8-sig', newline='') as f:
            return list(csv.DictReader(f))

    def _append_log(self, entry):
        new = not os.path.exists(self.log_path)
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
            return {'ok': True, 'ignored': ignored, 'missing': missing}

    def resolve_issue(self, issue_id, action, row_id, changes=None, note='', operator='system'):
        with self.lock:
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
                changes = {k: str(v) for k, v in (changes or {}).items() if k in self.columns['价格主表'] and k != '行ID'}
                if old is None or not changes:
                    raise ValueError('没有要改的列')
                # 改了本币价而没给美元价：美元价按汇率重算
                if '平台成交价' in changes and '平台成交价(美元)' not in changes:
                    changes['平台成交价(美元)'] = ''
                if '平台划线价' in changes and '平台划线价(美元)' not in changes:
                    changes['平台划线价(美元)'] = ''
                diff = '；'.join(f'{k}: {old.get(k, "")} → {v}' for k, v in changes.items())
                out = self.apply('价格主表', [(1, {**old, **changes})], reason=f'清洁检查-{issue_id}', operator=operator)
            elif action == 'delete':
                out = self.apply('价格主表', [], deletes=[row_id], reason=f'清洁检查-{issue_id}', operator=operator)
                diff = '整行删除'
            self._append_log({'时间': datetime.now().isoformat(timespec='seconds'), '操作者': operator, '问题ID': issue_id,
                              '类型': issue['kindLabel'], '动作': {'edit': '改值', 'delete': '删除', 'ignore': '忽略'}[action],
                              '行ID': row_id or '', '改动': diff, '备注': note or ''})
            self._clean_cache = None
            return {'ok': True, 'backupId': out.get('backupId')}
