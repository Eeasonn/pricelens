#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""PriceAgent 独立原始「全量表」清洗工具（CLI · 零第三方依赖，配合 Agent 离线使用）。

职责边界（2026-12-10 收窄定稿）：
- 主系统数据管理台不再内嵌「原始全量表（含 color_size / 双语非标表头）」清洗流程；
- 本独立工具配合 AI Agent 离线将公司原始全量表清洗为两类系统标准输入之一：
  1. --format raw     （默认）标准 Raw 价格表（带 店铺 / 颜色 / 采集日期，导入主系统「Raw 清洗确认」由人裁决收敛）
  2. --format display 对齐前端展示的 30 列标准明细表（看板价格表，保留店铺，去掉普通颜色/版本/版本说明/采信，直接导入主系统「展示明细」）

子命令：
  preview <raw.xlsx|csv> --tables-dir <tables目录> [--mapping 确认映射表.csv] [--decisions d.json]
                         [--review-xlsx 待人工确认清单.xlsx] [--agent-pack Agent清洗包.zip] [--json-out summary.json]
  clean   <raw.xlsx|csv> --tables-dir <tables目录> --out <结果.xlsx|csv> [--format raw|display]
                         [--mapping 确认映射表.csv] [--decisions d.json] [--auto-declare-new]
                         [--errors-xlsx 校验失败.xlsx] [--review-xlsx 待人工确认.xlsx]
  verify  <std.xlsx|csv> --tables-dir <tables目录> [--format auto|raw|display]
"""
import argparse
import csv
import io
import json
import os
import sys

TOOL_DIR = os.path.dirname(os.path.abspath(__file__))
PARENT_DIR = os.path.dirname(TOOL_DIR)
REPO_ROOT = os.path.dirname(PARENT_DIR)
SERVER_DIR = os.path.join(REPO_ROOT, 'pricelens', 'server')
for p in (TOOL_DIR, SERVER_DIR, PARENT_DIR):
    if os.path.isdir(p) and p not in sys.path:
        sys.path.insert(0, p)

import pack_builder  # noqa: E402
import raw_cleaner  # noqa: E402
import tables as T  # noqa: E402
import validate as V  # noqa: E402
import xlsx_io  # noqa: E402


def _resolve_tables_dir(raw_dir):
    d = os.path.abspath(raw_dir)
    if os.path.isdir(os.path.join(d, 'tables')) and not os.path.exists(os.path.join(d, '产品树.csv')):
        return os.path.join(d, 'tables')
    return d


def _load_reference_tables(tables_dir):
    """读取系统基准表（12 张表 + 若存在 看板价格表.csv 一并读入）。"""
    tdir = _resolve_tables_dir(tables_dir)
    out = {}
    for name, spec in T.TABLES.items():
        path = os.path.join(tdir, f'{name}.csv')
        if os.path.exists(path):
            _, rows = T.read_table(path)
            out[name] = rows
        else:
            out[name] = []
    dash_path = os.path.join(tdir, f'{T.DASHBOARD_PRICE_TABLE}.csv')
    if os.path.exists(dash_path):
        _, rows = T.read_table(dash_path)
        out[T.DASHBOARD_PRICE_TABLE] = rows
    return out


def _load_decisions(args, ref_tables):
    dec = {}
    if getattr(args, 'decisions', None):
        with open(args.decisions, 'r', encoding='utf-8') as f:
            dec = json.load(f) or {}
    if getattr(args, 'mapping', None):
        with open(args.mapping, 'rb') as f:
            raw_map = f.read()
        known_brands = sorted({(r.get('品牌') or '').strip() for r in (ref_tables.get('产品树') or []) if (r.get('品牌') or '').strip()})
        parsed = raw_cleaner.parse_confirmation_mapping(raw_map, known_brands=known_brands)
        mm = dict(dec.get('modelMap') or {})
        mm.update(parsed.get('modelMap') or {})
        dec['modelMap'] = mm
        sm = dict(dec.get('seriesMap') or {})
        sm.update(parsed.get('seriesMap') or {})
        dec['seriesMap'] = sm
        spec_map = dict(dec.get('specMap') or {})
        spec_map.update(parsed.get('specMap') or {})
        dec['specMap'] = spec_map
        conf_new = list(dec.get('confirmedNewProducts') or [])
        for k in (parsed.get('confirmedNewProducts') or []):
            if k not in conf_new:
                conf_new.append(k)
        if conf_new:
            dec['confirmedNewProducts'] = conf_new
    if getattr(args, 'auto_declare_new', False):
        dec['autoDeclareNew'] = True
    if getattr(args, 'week_basis', None):
        dec['weekBasis'] = args.week_basis
    if getattr(args, 'update_mode', None):
        dec['updateMode'] = args.update_mode
    return dec


def _write_table_file(out_path, cols, rows, sheet_name):
    parent = os.path.dirname(os.path.abspath(out_path))
    if parent:
        os.makedirs(parent, exist_ok=True)
    if out_path.lower().endswith('.csv'):
        buf = io.StringIO()
        w = csv.writer(buf, lineterminator='\r\n')
        w.writerow(cols)
        for r in rows:
            w.writerow([r.get(c, '') for c in cols])
        with open(out_path, 'wb') as f:
            f.write(buf.getvalue().encode('utf-8-sig'))
    else:
        data = xlsx_io.write_xlsx(cols, rows, sheet_name)
        with open(out_path, 'wb') as f:
            f.write(data)


def _cmd_preview(args):
    ref_tables = _load_reference_tables(args.tables_dir)
    with open(args.file, 'rb') as f:
        data = f.read()
    dec = _load_decisions(args, ref_tables)
    cleaned = raw_cleaner.clean_raw_upload(data, ref_tables, dec)
    ec = cleaned.get('entityCheck') or {}
    summary = {
        'sheet': cleaned.get('sheet'),
        'totalRawRows': cleaned.get('totalRawRows', 0),
        'cleanedCount': cleaned.get('cleanedCount', 0),
        'reviewCount': cleaned.get('reviewCount', 0),
        'matchedColumns': cleaned.get('matchedColumns', []),
        'unmappedColumns': cleaned.get('unmappedColumns', []),
        'entitySummary': ec.get('summary') or {},
        'incrementalSummary': cleaned.get('incrementalSummary') or {},
    }
    if args.review_xlsx:
        rbytes = raw_cleaner.export_review_xlsx(cleaned.get('reviewRows') or [])
        os.makedirs(os.path.dirname(os.path.abspath(args.review_xlsx)) or '.', exist_ok=True)
        with open(args.review_xlsx, 'wb') as f:
            f.write(rbytes)
        summary['reviewXlsx'] = os.path.abspath(args.review_xlsx)
    if args.agent_pack:
        zbytes = raw_cleaner.build_agent_cleaning_pack_zip(cleaned, ref_tables)
        os.makedirs(os.path.dirname(os.path.abspath(args.agent_pack)) or '.', exist_ok=True)
        with open(args.agent_pack, 'wb') as f:
            f.write(zbytes)
        summary['agentPackZip'] = os.path.abspath(args.agent_pack)
    if args.json_out:
        os.makedirs(os.path.dirname(os.path.abspath(args.json_out)) or '.', exist_ok=True)
        with open(args.json_out, 'w', encoding='utf-8') as f:
            json.dump({**summary, 'entityCheck': ec, 'dimensionAudit': cleaned.get('dimensionAudit')}, f, ensure_ascii=False, indent=2)
    print(json.dumps(summary, ensure_ascii=False, indent=2))
    return 0


def _cmd_clean(args):
    ref_tables = _load_reference_tables(args.tables_dir)
    with open(args.file, 'rb') as f:
        data = f.read()
    dec = _load_decisions(args, ref_tables)
    cleaned = raw_cleaner.clean_raw_upload(data, ref_tables, dec)
    raw_rows = [r for _, r in (cleaned.get('cleanedWithLine') or [])]
    extra_cols = ['新增型号', '系列', '新增平台', '新增国家', '新增配置']

    if args.format == 'display':
        clean_rows, stats = pack_builder.pick_dashboard_price_rows(raw_rows)
        # 保留新增声明列（如存在非空声明），便于直接导入系统时触发维表登记
        row_decl_by_key = {}
        for r in raw_rows:
            uk = T.dashboard_unit_key_of(r)
            decl = {c: (r.get(c) or '').strip() for c in extra_cols if (r.get(c) or '').strip()}
            if decl:
                row_decl_by_key.setdefault(uk, {}).update(decl)
        used_extra = []
        for c in extra_cols:
            if any(d.get(c) for d in row_decl_by_key.values()):
                used_extra.append(c)
        out_rows = []
        for r in clean_rows:
            uk = T.dashboard_unit_key_of(r)
            merged = dict(r)
            for c in used_extra:
                merged[c] = row_decl_by_key.get(uk, {}).get(c, '')
            out_rows.append(merged)
        cols = list(T.DASHBOARD_PRICE_COLUMNS) + used_extra
        _write_table_file(args.out, cols, out_rows, T.DASHBOARD_PRICE_TABLE)
        out_info = {
            'format': 'display',
            'output': os.path.abspath(args.out),
            'rawCleanedRows': len(raw_rows),
            'displayRows': len(out_rows),
            'collapsedCandidates': stats.get('collapsedVersions', 0),
            'reviewCount': cleaned.get('reviewCount', 0),
        }
    else:
        cols = list(cleaned.get('columns') or T.TABLES['价格主表']['columns'])
        _write_table_file(args.out, cols, raw_rows, '价格主表')
        out_info = {
            'format': 'raw',
            'output': os.path.abspath(args.out),
            'rawCleanedRows': len(raw_rows),
            'reviewCount': cleaned.get('reviewCount', 0),
        }

    if args.review_xlsx and cleaned.get('reviewRows'):
        rbytes = raw_cleaner.export_review_xlsx(cleaned['reviewRows'])
        with open(args.review_xlsx, 'wb') as f:
            f.write(rbytes)
        out_info['reviewXlsx'] = os.path.abspath(args.review_xlsx)

    print(json.dumps(out_info, ensure_ascii=False, indent=2))
    return 0


def _cmd_verify(args):
    import entity_check
    ref_tables = _load_reference_tables(args.tables_dir)
    with open(args.file, 'rb') as f:
        data = f.read()
    fmt_info = entity_check.detect_price_upload_format(data)
    if fmt_info['kind'] == 'raw_full_table':
        print(json.dumps({'ok': False, 'error': '检测到原始全量表格式，尚未完成清洗', **fmt_info}, ensure_ascii=False, indent=2))
        return 2
    target_table = (
        T.DASHBOARD_PRICE_TABLE
        if (args.format == 'display' or (args.format == 'auto' and fmt_info['kind'] == 'display'))
        else '价格主表'
    )
    if xlsx_io.is_xlsx(data):
        cols, numbered, _ = xlsx_io.read_xlsx_rows(data)
    else:
        cols, numbered, _ = raw_cleaner._read_csv_raw(data)
    catalogs = V.build_catalogs(ref_tables)
    existing = ref_tables.get(target_table) or []
    results = V.validate_rows(target_table, numbered, catalogs, existing, None, replace=False)
    summary = V.summarize(results)
    ec = entity_check.build_entity_check(target_table, numbered, ref_tables)
    ok = summary['error'] == 0
    report = {
        'ok': ok,
        'table': target_table,
        'detectedFormat': fmt_info['kind'],
        'rows': len(numbered),
        'summary': summary,
        'entitySummary': ec.get('summary') or {},
        'sampleErrors': [r for r in results if r['status'] == 'error'][:20],
    }
    print(json.dumps(report, ensure_ascii=False, indent=2))
    return 0 if ok else 1


def main(argv=None):
    ap = argparse.ArgumentParser(description='PriceAgent 独立原始全量表清洗工具（CLI · 配合 Agent 使用）')
    sub = ap.add_subparsers(dest='cmd', required=True)

    p_prev = sub.add_parser('preview', help='只读预清洗并输出待人工确认清单 / Agent 清洗包')
    p_prev.add_argument('file', help='原始全量表 xlsx / csv 路径')
    p_prev.add_argument('--tables-dir', required=True, help='当前系统基准表目录（如 pricelens/server/data/tables）')
    p_prev.add_argument('--mapping', help='人工/Agent 确认映射表.csv 路径')
    p_prev.add_argument('--decisions', help='JSON 决策文件（modelMap/countryMap/seriesMap 等）')
    p_prev.add_argument('--week-basis', choices=('crawl', 'explicit'), default='crawl')
    p_prev.add_argument('--update-mode', choices=('incremental', 'append_only', 'replace'), default='incremental')
    p_prev.add_argument('--review-xlsx', help='导出 待人工确认清单.xlsx 路径')
    p_prev.add_argument('--agent-pack', help='导出 Agent清洗包.zip 路径')
    p_prev.add_argument('--json-out', help='导出完整诊断 JSON 路径')
    p_prev.set_defaults(func=_cmd_preview)

    p_cln = sub.add_parser('clean', help='执行清洗并输出可导入 PriceAgent 数据管理台的标准 xlsx / csv')
    p_cln.add_argument('file', help='原始全量表 xlsx / csv 路径')
    p_cln.add_argument('--tables-dir', required=True, help='当前系统基准表目录')
    p_cln.add_argument('--out', required=True, help='输出文件路径（.xlsx 或 .csv）')
    p_cln.add_argument('--format', choices=('raw', 'display'), default='raw',
                       help='raw=带店铺/颜色的标准价格表（推荐，进入系统 Raw 清洗确认）；display=30 列前端展示表')
    p_cln.add_argument('--mapping', help='人工/Agent 确认映射表.csv 路径')
    p_cln.add_argument('--decisions', help='JSON 决策文件')
    p_cln.add_argument('--week-basis', choices=('crawl', 'explicit'), default='crawl')
    p_cln.add_argument('--update-mode', choices=('incremental', 'append_only', 'replace'), default='incremental')
    p_cln.add_argument('--auto-declare-new', action='store_true', help='为未登记的新型号/新国家/新平台写入声明列')
    p_cln.add_argument('--review-xlsx', help='顺带导出未决行 待人工确认清单.xlsx')
    p_cln.set_defaults(func=_cmd_clean)

    p_ver = sub.add_parser('verify', help='校验清洗结果文件是否满足 PriceAgent 标准导入规范')
    p_ver.add_argument('file', help='已清洗的标准 xlsx / csv 路径')
    p_ver.add_argument('--tables-dir', required=True, help='当前系统基准表目录')
    p_ver.add_argument('--format', choices=('auto', 'raw', 'display'), default='auto')
    p_ver.set_defaults(func=_cmd_verify)

    args = ap.parse_args(argv)
    return args.func(args)


if __name__ == '__main__':
    sys.exit(main())
