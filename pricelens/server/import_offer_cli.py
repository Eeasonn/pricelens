#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
PriceLens 离线导入与清洗命令行工具（纯标准库、零第三方依赖，随包发布为「导入Offer看板底数.py」）。

用法：
  python -X utf8 导入Offer看板底数.py 转换 <xlsx|csv> -o cleaned.csv [--week-basis explicit|crawl]
  python -X utf8 导入Offer看板底数.py 预检 <xlsx|csv> [--data-dir data] [--mode replace|incremental] [--week-basis explicit|crawl] [--auto-declare] [--auto-fix-variants]
  python -X utf8 导入Offer看板底数.py 导入 <xlsx|csv> [--data-dir data] [--mode replace|incremental] [--week-basis explicit|crawl] [--auto-declare] [--auto-fix-variants] [--allow-partial-replace] [--yes]
"""
import argparse
import os
import socket
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
if HERE not in sys.path:
    sys.path.insert(0, HERE)


def _reconfigure_stdio_utf8():
    for stream_name in ('stdout', 'stderr'):
        st = getattr(sys, stream_name, None)
        if st is not None and hasattr(st, 'reconfigure'):
            try:
                st.reconfigure(encoding='utf-8', errors='backslashreplace')
            except Exception:
                pass


_reconfigure_stdio_utf8()

# CLI 本进程默认放宽解压上限至 1024 MB（支持通过 PRICLENS_MAX_UNPACKED_MB 或 --max-unpacked-mb 覆盖）
if not os.environ.get('PRICLENS_MAX_UNPACKED_MB'):
    os.environ['PRICLENS_MAX_UNPACKED_MB'] = '1024'

import raw_cleaner  # noqa: E402
import server as server_mod  # noqa: E402
import tables  # noqa: E402
import xlsx_io  # noqa: E402
from storage import create_storage, load_env_file, resolve_mysql_config, mask_db_url  # noqa: E402
from store import Store, WriteRejected  # noqa: E402


def _default_data_dir():
    return os.environ.get('PRICLENS_DATA_DIR') or os.path.join(HERE, 'data')


def _apply_unpacked_limit(mb):
    if mb is not None and mb >= 16:
        os.environ['PRICLENS_MAX_UNPACKED_MB'] = str(mb)
        xlsx_io.MAX_UNPACKED_BYTES = int(mb) * 1024 * 1024


def _port_listening(port, host='127.0.0.1'):
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            s.settimeout(0.5)
            return s.connect_ex((host, int(port))) == 0
    except OSError:
        return False


def _build_decisions(args):
    dec = {
        'updateMode': args.mode,
        'weekBasis': args.week_basis,
        'duplicatePolicy': args.dup_policy,
    }
    if getattr(args, 'auto_declare', False):
        dec['autoDeclareNew'] = True
    if getattr(args, 'auto_fix_variants', False):
        dec['autoFixVariants'] = True
    if getattr(args, 'allow_partial_replace', False):
        dec['allowPartialReplace'] = True
    return dec


def _print_reconcile(total_raw, cleaned_count, review_count, dup_count, skipped_count=0):
    reconciled = cleaned_count + review_count + dup_count
    print(
        f'对账：原始 {total_raw:,} 行 = 清洗通过(含入库) {cleaned_count:,} + 复核 {review_count:,} '
        f'+ 文件内去重 {dup_count:,}（合计 {reconciled:,}；校验跳过 {skipped_count:,}）'
    )


def _open_store(args):
    if getattr(args, 'env_file', None):
        load_env_file(args.env_file)
    storage = create_storage(args.data_dir, db_url=getattr(args, 'db_url', None))
    dash_dir = (os.environ.get('PRICLENS_DASHBOARD_DATA_DIR') or os.environ.get('PRICELENS_DASHBOARD_DATA_DIR') or '').strip()
    return Store(args.data_dir, storage=storage, app_mode='datatool', dashboard_data_dir=dash_dir)


def cmd_convert(args):
    _apply_unpacked_limit(args.max_unpacked_mb)
    with open(args.input, 'rb') as f:
        data = f.read()
    st = _open_store(args)
    decisions = _build_decisions(args)
    cleaned = raw_cleaner.clean_raw_upload(data, st.tables, decisions)
    rows = [r for _, r in cleaned['cleanedWithLine']]
    csv_text = tables.serialize_table(cleaned['columns'], rows)
    out_path = args.output or (os.path.splitext(args.input)[0] + '.cleaned.csv')
    with open(out_path, 'wb') as f:
        f.write(csv_text.encode('utf-8-sig'))
    inc = cleaned.get('incrementalSummary') or {}
    print(f'[转换完成] 工作表={cleaned["sheet"]} -> {out_path} ({len(rows):,} 行)')
    _print_reconcile(
        cleaned['totalRawRows'],
        cleaned['cleanedCount'],
        cleaned['reviewCount'],
        inc.get('duplicateInFile', 0),
    )
    return 0


def cmd_preview(args):
    _apply_unpacked_limit(args.max_unpacked_mb)
    with open(args.input, 'rb') as f:
        data = f.read()
    st = _open_store(args)
    decisions = _build_decisions(args)
    prev = st.preview_raw_upload(
        data,
        decisions,
        progress_cb=lambda stage, p, msg: print(f'  [{stage}] {int(p * 100)}% {msg}', file=sys.stderr),
    )
    inc = prev.get('incrementalSummary') or {}
    val = prev.get('validationSummary') or {}
    print(f'[预检完成] 工作表={prev["sheet"]} 模式={prev["updateMode"]} 周基准={prev["weekBasis"]}')
    _print_reconcile(
        prev['totalRawRows'],
        prev['cleanedCount'],
        prev['reviewCount'],
        inc.get('duplicateInFile', 0),
    )
    print(f'校验结果：new={val.get("new", 0):,} update={val.get("update", 0):,} unchanged={val.get("unchanged", 0):,} error={val.get("error", 0):,}')
    if prev.get('errorGroups'):
        print('错误归类汇总（Top）：')
        for g in prev['errorGroups']:
            print(f'  - {g["reason"]} x{g["count"]:,}  示例行: {g["sampleLines"]}')
    if prev.get('variantCandidates') and not decisions.get('autoFixVariants'):
        print(f'检测到 {len(prev["variantCandidates"])} 组型号书写变体（可加 --auto-fix-variants 自动采纳建议）')
    if prev.get('unresolvedCountries'):
        print(f'未识别国家（需映射或补充）: {", ".join(prev["unresolvedCountries"][:20])}')
    return 0 if val.get('error', 0) == 0 else 1


def cmd_import(args):
    _apply_unpacked_limit(args.max_unpacked_mb)
    if getattr(args, 'env_file', None):
        load_env_file(args.env_file, override=False)
    data_dir = args.data_dir or _default_data_dir()
    env_port = os.environ.get('PRICLENS_PORT') or os.environ.get('PRICELENS_PORT')
    is_shared_target = (
        os.path.abspath(data_dir) == os.path.abspath(_default_data_dir())
        or bool(getattr(args, 'env_file', None))
        or (os.environ.get('PRICLENS_STORAGE') or os.environ.get('PRICELENS_STORAGE') or '').strip().lower() == 'mysql'
    )
    ports_to_check = {int(args.port)}
    if is_shared_target:
        ports_to_check.update({8321, 8329})
        if env_port and str(env_port).strip().isdigit():
            ports_to_check.add(int(str(env_port).strip()))
    if not args.force_online:
        pid_file = os.path.join(data_dir, 'server.pid')
        if os.path.isfile(pid_file):
            try:
                import json as _json
                with open(pid_file, encoding='utf-8') as pf:
                    pinfo = _json.load(pf)
                old_pid = int(pinfo.get('pid') or 0)
                old_port = pinfo.get('port') or args.port
                if old_pid and server_mod._pid_alive(old_pid):
                    print(f'[错误] 检测到工作目录已有运行中的服务进程（PID {old_pid}，端口 {old_port}），请先停服后再执行离线导入（或加 --force-online）。', file=sys.stderr)
                    return 2
            except Exception:
                pass
        for check_p in sorted(ports_to_check):
            if _port_listening(check_p):
                print(f'[错误] 检测到端口 {check_p} 上已有服务在监听，请先停服后再执行离线导入（或加 --force-online）。', file=sys.stderr)
                return 2
    mysql_cfg = resolve_mysql_config(db_url=getattr(args, 'db_url', None))
    target_desc = f'MySQL ({mask_db_url(mysql_cfg)})' if mysql_cfg else data_dir
    if not args.yes:
        ans = input(f'确认以 mode={args.mode} 向 {target_desc} 导入 {args.input}？(yes/N): ').strip().lower()
        if ans not in ('y', 'yes'):
            print('已取消')
            return 1
    with open(args.input, 'rb') as f:
        data = f.read()
    st = _open_store(args)
    decisions = _build_decisions(args)
    mode = 'replace' if args.mode == 'replace' else 'upsert'
    try:
        res = st.apply_raw_clean(
            data,
            decisions,
            mode=mode,
            operator='cli',
            progress_cb=lambda stage, p, msg: print(f'  [{stage}] {int(p * 100)}% {msg}', file=sys.stderr),
        )
    except WriteRejected as e:
        print(f'[导入拒绝] {e}', file=sys.stderr)
        return 1
    inc = res.get('incrementalSummary') or {}
    skipped = (res.get('skippedRows') or {}).get('total', 0)
    print(f'[导入成功] backupId={res.get("backupId")} packVersion={res.get("packVersion")} reusedPreview={res.get("reusedPreview")}')
    print(f'入库明细：summary={res.get("summary")} 最终价格主表行数={len(st.tables["价格主表"]):,}')
    _print_reconcile(
        inc.get('totalCleaned', 0) + res.get('reviewCount', 0) + inc.get('duplicateInFile', 0),
        inc.get('totalCleaned', 0),
        res.get('reviewCount', 0),
        inc.get('duplicateInFile', 0),
        skipped_count=skipped,
    )
    if getattr(args, 'also_publish', False):
        pub_out = st.publish_dashboard(operator='cli')
        man = pub_out.get('manifest') or {}
        print(f'[已同步发布看板] 目标={pub_out.get("targetLabel")} 看板价格行数={man.get("dashboardPriceRows", 0):,} version={man.get("publishVersion")}')
    return 0


def build_parser():
    p = argparse.ArgumentParser(description='PriceLens 原始 Offer 底数离线转换、预检与导入工具（纯标准库）')
    sub = p.add_subparsers(dest='cmd', required=True)

    for cmd_name in ('转换', 'convert', '预检', 'preview', '导入', 'import'):
        sp = sub.add_parser(cmd_name)
        sp.add_argument('input', help='源 .xlsx 或 .csv 文件路径')
        sp.add_argument('--data-dir', default=_default_data_dir(), help='PriceLens data 目录（默认 server/data 或 PRICLENS_DATA_DIR）')
        sp.add_argument('--db-url', default=None, help='MySQL 连接串（可选，也可通过 PRICLENS_DB_URL / --env-file 指定）')
        sp.add_argument('--env-file', default=None, help='环境变量配置文件路径（例如 mysql-config.env）')
        sp.add_argument('--mode', default='replace' if cmd_name in ('导入', 'import', '预检', 'preview') else 'incremental',
                        choices=['incremental', 'append_only', 'replace'], help='更新模式（默认 replace/incremental）')
        sp.add_argument('--week-basis', default='explicit', choices=['crawl', 'explicit'], help='周次基准：explicit(源周次)/crawl(采集周)')
        sp.add_argument('--dup-policy', default='last', choices=['last', 'first', 'review'], help='文件内重复键处理策略')
        sp.add_argument('--auto-declare', action='store_true', help='自动登记新增国家/型号/平台')
        sp.add_argument('--auto-fix-variants', action='store_true', help='自动采用产品树型号标准写法与批内一致拼写')
        sp.add_argument('--allow-partial-replace', action='store_true', help='整表替换时允许跳过校验失败行并保留其余行')
        sp.add_argument('--max-unpacked-mb', type=int, default=1024, help='xlsx 最大解压体积上限(MB)')
        if cmd_name in ('转换', 'convert'):
            sp.add_argument('-o', '--output', help='输出标准 CSV 路径')
        if cmd_name in ('导入', 'import'):
            sp.add_argument('--port', type=int, default=int(os.environ.get('PRICLENS_PORT', '8321')), help='停服检查端口（默认 8321）')
            sp.add_argument('--force-online', action='store_true', help='跳过停服检查（谨慎使用）')
            sp.add_argument('--also-publish', action='store_true', help='入库后同步物化并发布到洁净看板层')
            sp.add_argument('--yes', '-y', action='store_true', help='免交互确认直接执行导入')
    return p


def main(argv=None):
    args = build_parser().parse_args(argv)
    cmd = args.cmd
    if cmd in ('转换', 'convert'):
        return cmd_convert(args)
    if cmd in ('预检', 'preview'):
        return cmd_preview(args)
    return cmd_import(args)


if __name__ == '__main__':
    sys.exit(main())
