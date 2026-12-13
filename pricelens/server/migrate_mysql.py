#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
PriceLens CSV ↔ MySQL 迁移、初始化与核对工具（Scheme A）。

用法：
  python3 -X utf8 migrate_mysql.py init [--db-url mysql://...] [--env-file mysql-config.env] [--no-create-db]
  python3 -X utf8 migrate_mysql.py csv-to-mysql --data-dir data [--db-url ...] [--env-file ...] [--force] [--no-runtime]
  python3 -X utf8 migrate_mysql.py mysql-to-csv --data-dir out-data [--db-url ...] [--env-file ...] [--force] [--no-runtime]
  python3 -X utf8 migrate_mysql.py status [--db-url ...] [--env-file ...]
  python3 -X utf8 migrate_mysql.py export-ddl [--database pricelens] [-o schema.sql]
"""
import argparse
import json
import os
import shutil
import sys
import time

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

import auth as auth_mod  # noqa: E402
import dashboard_publish  # noqa: E402
import pack_builder  # noqa: E402
import spec_governance  # noqa: E402
import storage as S  # noqa: E402
import tables as T  # noqa: E402


def _default_data_dir():
    return os.environ.get('PRICLENS_DATA_DIR') or os.environ.get('PRICELENS_DATA_DIR') or os.path.join(HERE, 'data')


def _require_mysql_config(args):
    if getattr(args, 'env_file', None):
        S.load_env_file(args.env_file)
    cfg = S.resolve_mysql_config(db_url=getattr(args, 'db_url', None))
    if cfg is None:
        raise ValueError(
            '未提供 MySQL 连接配置：请传入 --db-url mysql://... 或 --env-file mysql-config.env，'
            '或设置 PRICLENS_DB_URL / PRICLENS_STORAGE=mysql'
        )
    return cfg


def _tables_digest(tables_dict):
    return pack_builder.digest([pack_builder.digest(tables_dict.get(t, [])) for t in T.ALL_STORE_TABLES])[:12]


def _dedup_dashboard_price_rows(rows):
    """按 dashboard_unit_key_of 去重看板价格表行，防止 CSV 脏重行在导入 MySQL uq_unit_key 唯一索引时冲突失败。"""
    groups = {}
    order = []
    has_dup = False
    for r in (rows or ()):
        uk = T.dashboard_unit_key_of(r)
        if uk in groups:
            has_dup = True
            groups[uk].append(r)
        else:
            groups[uk] = [r]
            order.append(uk)
    if not has_dup:
        return list(rows or ())
    out = []
    for uk in order:
        grp = groups[uk]
        if len(grp) == 1:
            out.append(grp[0])
        else:
            picked, _ = pack_builder.pick_dashboard_price_rows(grp, source_file=f'{T.DASHBOARD_PRICE_TABLE}.csv')
            out.append(picked[0] if picked else grp[0])
    return out


def _write_published_csv_layer(pub_dir, dash_tables, pub_meta):
    """原子写出 10 张洁净看板 CSV、latest-pack.json 与原样保留的 publish-manifest.json。"""
    tables_dir = os.path.join(pub_dir, 'tables')
    os.makedirs(tables_dir, exist_ok=True)
    pub_pack = pack_builder.PackBuilder().build(dash_tables, dashboard_mode=True)
    pack_bytes = json.dumps(pub_pack, ensure_ascii=False, separators=(',', ':')).encode('utf-8')
    manifest_bytes = json.dumps(pub_meta, ensure_ascii=False, indent=2).encode('utf-8')

    staged_tmps = []
    try:
        for name, spec in T.DASHBOARD_TABLES.items():
            cols = list(spec['columns'])
            rows = dash_tables.get(name) or []
            raw = T.serialize_table(cols, rows).encode('utf-8-sig')
            dst = os.path.join(tables_dir, f'{name}.csv')
            staged_tmps.append((T.write_tmp(dst, raw), dst))
        pack_dst = os.path.join(pub_dir, 'latest-pack.json')
        manifest_dst = os.path.join(pub_dir, 'publish-manifest.json')
        staged_tmps.append((T.write_tmp(pack_dst, pack_bytes), pack_dst))
        staged_tmps.append((T.write_tmp(manifest_dst, manifest_bytes), manifest_dst))
        while staged_tmps:
            tmp, dst = staged_tmps[0]
            T.replace_file_atomic(tmp, dst)
            staged_tmps.pop(0)
    except BaseException:
        for tmp, _ in staged_tmps:
            T._unlink_quiet(tmp)
        raise

    for work_only in ('价格主表', '链接运营表', '补采任务'):
        T._unlink_quiet(os.path.join(tables_dir, f'{work_only}.csv'))


def _clear_published_csv_layer(pub_dir):
    if not os.path.exists(pub_dir):
        return False
    S.CsvStorage(pub_dir).clear_dashboard_tables()
    shutil.rmtree(pub_dir, ignore_errors=True)
    return True


def cmd_export_ddl(args):
    dash_only = getattr(args, 'dashboard_only', False)
    ddl = S.generate_dashboard_ddl(database=args.database or None) if dash_only else S.generate_ddl(database=args.database or None)
    if args.output:
        parent = os.path.dirname(os.path.abspath(args.output))
        if parent:
            os.makedirs(parent, exist_ok=True)
        with open(args.output, 'w', encoding='utf-8') as f:
            f.write(ddl)
        desc = '10 张洁净看板表 + 元数据/账号/访问表' if dash_only else f'{len(S.MYSQL_TABLE_MAP)} 张工作表 + 6 张系统表 + 10 张看板表'
        print(f'[export-ddl] 已输出完整 DDL 至 {args.output}（{desc}）')
    else:
        sys.stdout.write(ddl)
    return 0


def cmd_init(args):
    cfg = _require_mysql_config(args)
    dash_only = getattr(args, 'dashboard_only', False)
    mysql = S.MySqlStorage(cfg, ensure_schema_on_init=False, dashboard_only=dash_only)
    try:
        if not args.no_create_db:
            mysql.ensure_database()
        mysql.ensure_schema()
        label = '10 张洁净看板表 + 账号/访问表' if dash_only else '12 张工作表 + 6 张系统表 + 10 张洁净看板表'
        print(f'[init] MySQL 建表完成：{mysql.masked_url}（{label}已就绪）')
    finally:
        mysql.close()
    return 0


def cmd_csv_to_mysql(args):
    t0 = time.monotonic()
    cfg = _require_mysql_config(args)
    csv_store = S.CsvStorage(args.data_dir)
    mysql = S.MySqlStorage(cfg, data_dir=args.data_dir, ensure_schema_on_init=False)
    try:
        if not args.no_create_db:
            mysql.ensure_database()
        mysql.ensure_schema()

        # 安全保护：已有非空数据且未传 --force 时拒绝覆盖
        existing_counts = {}
        for t in T.TABLES:
            _, db_rows = mysql.load_table(t)
            if db_rows:
                existing_counts[t] = len(db_rows)
        existing_pub_meta = mysql.load_dashboard_publish_meta()
        if (existing_counts or existing_pub_meta) and not args.force:
            preview = '、'.join(f'{k}={v}行' for k, v in list(existing_counts.items())[:4])
            if not preview and existing_pub_meta:
                preview = f'看板发布层={existing_pub_meta.get("publishVersion") or "已发布"}'
            raise RuntimeError(f'目标 MySQL 已有数据（{preview}），为防误覆盖已中止；确认覆盖请加 --force')

        src_tables = {}
        staged = {}
        for t in T.TABLES:
            cols, rows = csv_store.load_table(t)
            rows = S.normalize_table_row_ids(t, rows)
            src_tables[t] = rows
            staged[t] = (cols, rows)
        has_explicit_work_dash = os.path.exists(T.table_path(args.data_dir, T.DASHBOARD_PRICE_TABLE))
        if has_explicit_work_dash:
            d_cols, d_rows = csv_store.load_table(T.DASHBOARD_PRICE_TABLE)
            d_rows = _dedup_dashboard_price_rows(d_rows)
            d_rows = S.normalize_table_row_ids(T.DASHBOARD_PRICE_TABLE, d_rows)
            src_tables[T.DASHBOARD_PRICE_TABLE] = d_rows
            staged[T.DASHBOARD_PRICE_TABLE] = (d_cols, d_rows)
        elif src_tables.get('价格主表'):
            d_rows, _ = pack_builder.pick_dashboard_price_rows(src_tables['价格主表'])
            src_tables[T.DASHBOARD_PRICE_TABLE] = d_rows
        else:
            src_tables[T.DASHBOARD_PRICE_TABLE] = []

        src_version = _tables_digest(src_tables)
        mysql.commit_tables(staged)
        if not has_explicit_work_dash and args.force and hasattr(mysql, 'clear_work_dashboard_price'):
            mysql.clear_work_dashboard_price()

        runtime_notes = []
        if not args.no_runtime:
            if csv_store.has_accounts():
                raw_accts = csv_store.load_accounts(strict=True)
                norm_accts = [a for a in (auth_mod._normalize_account(r) for r in raw_accts) if a is not None]
                mysql.save_accounts(norm_accts)
                runtime_notes.append(f'账号={len(norm_accts)}')
            cfg_obj = csv_store.load_clean_config()
            if isinstance(cfg_obj, dict):
                mysql.save_clean_config(cfg_obj)
                runtime_notes.append('clean_config')
            log_entries = csv_store.load_clean_log()
            if log_entries or args.force:
                mysql.replace_clean_log(log_entries)
                if log_entries:
                    runtime_notes.append(f'清洁日志={len(log_entries)}')
            aliases = csv_store.load_raw_aliases()
            if isinstance(aliases, dict):
                mysql.save_raw_aliases(aliases)
                runtime_notes.append('raw_aliases')
            batches = csv_store.load_import_review_batches()
            if batches or args.force:
                mysql.save_import_review_batches(batches)
                if batches:
                    runtime_notes.append(f'复核批次={len(batches)}')
            load_sg = getattr(csv_store, 'load_spec_governance', None)
            save_sg = getattr(mysql, 'save_spec_governance', None)
            spec_gov = load_sg() if callable(load_sg) else None
            if callable(save_sg):
                if isinstance(spec_gov, dict):
                    save_sg(spec_gov)
                    runtime_notes.append('spec_governance')
                elif args.force:
                    save_sg(spec_governance.normalize_governance_doc(None))
            load_ml = getattr(csv_store, 'load_manual_display_locks', None)
            locks_doc = load_ml() if callable(load_ml) else None
            if locks_doc is None and has_explicit_work_dash:
                raw_p = T.table_path(args.data_dir, '价格主表')
                dash_p = T.table_path(args.data_dir, T.DASHBOARD_PRICE_TABLE)
                try:
                    if os.path.exists(raw_p) and os.path.exists(dash_p) and os.stat(raw_p).st_mtime_ns > os.stat(dash_p).st_mtime_ns:
                        locks_doc = {'keys': [], 'rawDirty': True}
                except OSError:
                    pass
            save_ml = getattr(mysql, 'save_manual_display_locks', None)
            kv_set = getattr(mysql, '_kv_set', None)
            if isinstance(locks_doc, dict):
                if callable(save_ml):
                    save_ml(locks_doc)
                elif callable(kv_set):
                    kv_set('manual_display_locks', {
                        'keys': sorted({str(x) for x in (locks_doc.get('keys') or ()) if x}),
                        'rawDirty': bool(locks_doc.get('rawDirty', False)),
                    })
                runtime_notes.append(f'manual_locks={len(locks_doc.get("keys") or ())}')
            elif args.force:
                if callable(save_ml):
                    save_ml({'keys': [], 'rawDirty': False})
                elif callable(kv_set):
                    kv_set('manual_display_locks', {'keys': [], 'rawDirty': False})
            events = csv_store.load_analytics_events()
            if events or args.force:
                mysql.replace_analytics_events(events)
                if events:
                    runtime_notes.append(f'访问事件={len(events)}')

        # 迁移洁净看板发布层（data/dashboard/ -> pl_dashboard_* + pl_dashboard_publish_meta）
        also_pub = getattr(args, 'also_publish', False)
        if not also_pub:
            pub_dir = os.path.join(args.data_dir, 'dashboard')
            pub_csv = S.CsvStorage(pub_dir)
            csv_pub_meta = pub_csv.load_dashboard_publish_meta()
            has_csv_pub = bool(csv_pub_meta is not None and os.path.exists(T.table_path(pub_dir, T.DASHBOARD_PRICE_TABLE)))
            if has_csv_pub:
                dash_tables = pub_csv.load_dashboard_tables()
                if T.DASHBOARD_PRICE_TABLE in dash_tables:
                    dash_tables[T.DASHBOARD_PRICE_TABLE] = _dedup_dashboard_price_rows(
                        dash_tables[T.DASHBOARD_PRICE_TABLE]
                    )
                mysql.commit_dashboard_tables(dash_tables, csv_pub_meta)
                runtime_notes.append(f'看板发布层={len(dash_tables.get(T.DASHBOARD_PRICE_TABLE, []))}行')
            elif args.force:
                mysql.clear_dashboard_tables()

        # 回读核验逐表行数与 tablesVersion 一致性
        dst_tables = {}
        mismatches = []
        counts_summary = []
        for t in T.TABLES:
            _, dst_rows = mysql.load_table(t)
            dst_tables[t] = dst_rows
            src_n = len(src_tables[t])
            dst_n = len(dst_rows)
            if src_n != dst_n:
                mismatches.append(f'{t}: CSV={src_n} vs MySQL={dst_n}')
            counts_summary.append(f'{t}={dst_n}')
        if has_explicit_work_dash:
            _, dst_dash_rows = mysql.load_table(T.DASHBOARD_PRICE_TABLE)
            if len(dst_dash_rows) != len(src_tables[T.DASHBOARD_PRICE_TABLE]):
                mismatches.append(f'{T.DASHBOARD_PRICE_TABLE}: CSV={len(src_tables[T.DASHBOARD_PRICE_TABLE])} vs MySQL={len(dst_dash_rows)}')
        elif dst_tables.get('价格主表'):
            dst_dash_rows, _ = pack_builder.pick_dashboard_price_rows(dst_tables['价格主表'])
        else:
            dst_dash_rows = []
        dst_tables[T.DASHBOARD_PRICE_TABLE] = dst_dash_rows
        dst_version = _tables_digest(dst_tables)
        if mismatches:
            raise RuntimeError('导入后行数不一致：' + '；'.join(mismatches))
        if src_version != dst_version:
            raise RuntimeError(f'导入后 tablesVersion 不一致：CSV={src_version} vs MySQL={dst_version}')

        elapsed = time.monotonic() - t0
        print(f'[csv-to-mysql] 导入完成（{elapsed:.2f}s）→ {mysql.masked_url}')
        print(f'[csv-to-mysql] 12 张表：{" · ".join(counts_summary)}')
        if runtime_notes:
            print(f'[csv-to-mysql] 运行态：{", ".join(runtime_notes)}')
        print(f'[csv-to-mysql] 核对通过：tablesVersion={dst_version}')
        if getattr(args, 'also_publish', False):
            manifest, _ = dashboard_publish.publish_to_mysql(
                src_tables,
                mysql,
                operator='csv-to-mysql',
                from_raw=(not has_explicit_work_dash),
                dashboard_source=('direct-maintained' if has_explicit_work_dash else 'from-raw'),
            )
            print(
                f'[csv-to-mysql] 已同步发布洁净看板表：工作底表 {manifest["workPriceRows"]:,} 行 → 看板 {manifest["dashboardPriceRows"]:,} 行'
                f'（收口 {manifest["collapsedVersions"]:,} 条多版本，publishVersion={manifest["publishVersion"]}）'
            )
    finally:
        mysql.close()
    return 0


def cmd_mysql_to_csv(args):
    t0 = time.monotonic()
    cfg = _require_mysql_config(args)
    pub_dir = os.path.join(args.data_dir, 'dashboard')
    if not args.force:
        non_empty_csvs = []
        for t in T.TABLES:
            p_csv = T.table_path(args.data_dir, t)
            if os.path.exists(p_csv):
                _, existing = T.read_table(p_csv)
                if existing:
                    non_empty_csvs.append(f'{t}={len(existing)}行')
        if os.path.isfile(os.path.join(pub_dir, 'publish-manifest.json')):
            non_empty_csvs.append('dashboard=已发布')
        if non_empty_csvs:
            preview = '、'.join(non_empty_csvs[:4])
            raise RuntimeError(f'目标目录已有非空 CSV 表（{preview}），确认覆盖请加 --force')

    mysql = S.MySqlStorage(cfg, data_dir=args.data_dir)
    csv_store = S.CsvStorage(args.data_dir)
    try:
        csv_store.ensure_ready()
        src_tables = {}
        staged = {}
        for t in T.TABLES:
            cols, rows = mysql.load_table(t)
            rows = S.normalize_table_row_ids(t, rows)
            src_tables[t] = rows
            staged[t] = (cols, rows)

        has_work_dash = bool(getattr(mysql, 'has_work_dashboard_price', lambda: False)())
        if has_work_dash:
            d_cols, d_rows = mysql.load_table(T.DASHBOARD_PRICE_TABLE)
            d_rows = S.normalize_table_row_ids(T.DASHBOARD_PRICE_TABLE, d_rows)
            src_tables[T.DASHBOARD_PRICE_TABLE] = d_rows
            staged[T.DASHBOARD_PRICE_TABLE] = (d_cols, d_rows)

        src_version = _tables_digest(src_tables)
        csv_store.commit_tables(staged)
        if not has_work_dash and args.force:
            T._unlink_quiet(T.table_path(args.data_dir, T.DASHBOARD_PRICE_TABLE))

        runtime_notes = []
        if not args.no_runtime:
            if mysql.has_accounts():
                accts = mysql.load_accounts()
                csv_store.save_accounts(accts)
                runtime_notes.append(f'账号={len(accts)}')
            cfg_obj = mysql.load_clean_config()
            if isinstance(cfg_obj, dict):
                csv_store.save_clean_config(cfg_obj)
                runtime_notes.append('clean_config')
            logs = mysql.load_clean_log()
            if logs or args.force:
                csv_store.replace_clean_log(logs)
                if logs:
                    runtime_notes.append(f'清洁日志={len(logs)}')
            aliases = mysql.load_raw_aliases()
            if isinstance(aliases, dict):
                csv_store.save_raw_aliases(aliases)
                runtime_notes.append('raw_aliases')
            batches = mysql.load_import_review_batches()
            if batches or args.force:
                csv_store.save_import_review_batches(batches)
                if batches:
                    runtime_notes.append(f'复核批次={len(batches)}')
            load_sg = getattr(mysql, 'load_spec_governance', None)
            save_sg = getattr(csv_store, 'save_spec_governance', None)
            spec_gov = load_sg() if callable(load_sg) else None
            if isinstance(spec_gov, dict) and callable(save_sg):
                save_sg(spec_gov)
                runtime_notes.append('spec_governance')
            elif args.force:
                T._unlink_quiet(os.path.join(args.data_dir, spec_governance.GOV_FILENAME))
            load_ml = getattr(mysql, 'load_manual_display_locks', None)
            kv_get = getattr(mysql, '_kv_get', None)
            if callable(load_ml):
                locks_doc = load_ml()
            elif callable(kv_get):
                locks_doc = kv_get('manual_display_locks')
            else:
                locks_doc = None
            save_ml = getattr(csv_store, 'save_manual_display_locks', None)
            if isinstance(locks_doc, dict) and (locks_doc.get('keys') or locks_doc.get('rawDirty')):
                if callable(save_ml):
                    save_ml(locks_doc)
                runtime_notes.append(f'manual_locks={len(locks_doc.get("keys") or ())}')
            elif args.force:
                T._unlink_quiet(os.path.join(args.data_dir, 'manual-display-locks.json'))
            events = mysql.load_analytics_events()
            if events or args.force:
                csv_store.replace_analytics_events(events)
                if events:
                    runtime_notes.append(f'访问事件={len(events)}')

        # 迁移洁净看板发布层（pl_dashboard_* + pl_dashboard_publish_meta -> data/dashboard/）
        mysql_pub_meta = mysql.load_dashboard_publish_meta()
        if mysql_pub_meta is not None:
            dash_tables = mysql.load_dashboard_tables()
            _write_published_csv_layer(pub_dir, dash_tables, mysql_pub_meta)
            runtime_notes.append(f'看板发布层={len(dash_tables.get(T.DASHBOARD_PRICE_TABLE, []))}行')
        elif args.force:
            _clear_published_csv_layer(pub_dir)

        # 回读 CSV 验证一致性
        dst_tables = {}
        counts_summary = []
        for t in T.TABLES:
            _, rows = csv_store.load_table(t)
            dst_tables[t] = rows
            if len(rows) != len(src_tables[t]):
                raise RuntimeError(f'导出后行数不一致：{t} MySQL={len(src_tables[t])} vs CSV={len(rows)}')
            counts_summary.append(f'{t}={len(rows)}')
        if has_work_dash:
            _, d_dst_rows = csv_store.load_table(T.DASHBOARD_PRICE_TABLE)
            dst_tables[T.DASHBOARD_PRICE_TABLE] = d_dst_rows
            if len(d_dst_rows) != len(src_tables[T.DASHBOARD_PRICE_TABLE]):
                raise RuntimeError(
                    f'导出后行数不一致：{T.DASHBOARD_PRICE_TABLE} MySQL={len(src_tables[T.DASHBOARD_PRICE_TABLE])} vs CSV={len(d_dst_rows)}'
                )
            counts_summary.append(f'{T.DASHBOARD_PRICE_TABLE}={len(d_dst_rows)}')
        dst_version = _tables_digest(dst_tables)
        if src_version != dst_version:
            raise RuntimeError(f'导出后 tablesVersion 不一致：MySQL={src_version} vs CSV={dst_version}')

        elapsed = time.monotonic() - t0
        print(f'[mysql-to-csv] 导出完成（{elapsed:.2f}s）→ {args.data_dir}')
        print(f'[mysql-to-csv] 12 张表：{" · ".join(counts_summary)}')
        if runtime_notes:
            print(f'[mysql-to-csv] 运行态：{", ".join(runtime_notes)}')
        print(f'[mysql-to-csv] 核对通过：tablesVersion={dst_version}')
    finally:
        mysql.close()
    return 0


def cmd_status(args):
    cfg = _require_mysql_config(args)
    mysql = S.MySqlStorage(cfg, ensure_schema_on_init=False)
    try:
        mysql.ensure_ready()
        tbls = {}
        total_rows = 0
        print(f'[status] 连接目标：{mysql.masked_url}')
        for t in T.TABLES:
            _, rows = mysql.load_table(t)
            tbls[t] = rows
            total_rows += len(rows)
            sql_name = S.MYSQL_TABLE_MAP[t]['table']
            print(f'  {t:<12} ({sql_name:<24}) : {len(rows):>8,} 行')
        has_work_dash = bool(getattr(mysql, 'has_work_dashboard_price', lambda: False)())
        pub_meta = mysql.load_dashboard_publish_meta()
        if has_work_dash:
            _, dash_rows = mysql.load_table(T.DASHBOARD_PRICE_TABLE)
            print(f'  {T.DASHBOARD_PRICE_TABLE:<12} ({"pl_work_dashboard_price":<24}) : {len(dash_rows):>8,} 行 (直维工作表)')
        elif tbls.get('价格主表'):
            dash_rows, _ = pack_builder.pick_dashboard_price_rows(tbls['价格主表'])
        else:
            dash_rows = []
        tbls[T.DASHBOARD_PRICE_TABLE] = dash_rows
        ver = _tables_digest(tbls)
        accts = len(mysql.load_accounts()) if mysql.has_accounts() else 0
        backups = len(mysql.list_backups())
        events = mysql.count_analytics_events()
        logs = len(mysql.load_clean_log())
        print(f'[status] 业务总行数={total_rows:,}  tablesVersion={ver}')
        print(f'[status] 系统表：账号={accts} · 备份快照={backups} · 访问事件={events} · 清洁日志={logs}')
        if pub_meta:
            print(
                f'[status] 看板最新发布：publishVersion={pub_meta.get("publishVersion")} · '
                f'看板价格 {pub_meta.get("dashboardPriceRows", "?")} 行（publishedAt={pub_meta.get("publishedAt")}）'
            )
        else:
            print('[status] 看板发布表：尚未发布（可执行 publish-dashboard 发布）')
    finally:
        mysql.close()
    return 0


def cmd_publish_dashboard(args):
    t0 = time.monotonic()
    if getattr(args, 'env_file', None):
        S.load_env_file(args.env_file, override=False)
    from_csv = getattr(args, 'from_csv', None)
    has_work_dash = False
    if from_csv:
        csv_store = S.CsvStorage(from_csv)
        work_tables = {t: csv_store.load_table(t)[1] for t in T.TABLES}
        if os.path.exists(T.table_path(from_csv, T.DASHBOARD_PRICE_TABLE)):
            work_tables[T.DASHBOARD_PRICE_TABLE] = csv_store.load_table(T.DASHBOARD_PRICE_TABLE)[1]
            has_work_dash = True
    else:
        work_tables = None

    cfg = S.resolve_mysql_config(db_url=getattr(args, 'db_url', None))
    has_mysql = cfg is not None
    manifest = None
    if has_mysql:
        mysql = S.MySqlStorage(cfg, ensure_schema_on_init=False)
        try:
            mysql.ensure_ready()
            if work_tables is None:
                work_tables = {t: mysql.load_table(t)[1] for t in T.TABLES}
                if bool(getattr(mysql, 'has_work_dashboard_price', lambda: False)()):
                    work_tables[T.DASHBOARD_PRICE_TABLE] = mysql.load_table(T.DASHBOARD_PRICE_TABLE)[1]
                    has_work_dash = True
            manifest, _ = dashboard_publish.publish_to_mysql(
                work_tables,
                mysql,
                operator=args.operator,
                from_raw=(not has_work_dash),
                dashboard_source=('direct-maintained' if has_work_dash else 'from-raw'),
            )
            print(
                f'[publish-dashboard] MySQL 洁净看板发布完成（{time.monotonic() - t0:.2f}s）→ {mysql.masked_url}\n'
                f'  工作底表 {manifest["workPriceRows"]:,} 行 → 看板价格 {manifest["dashboardPriceRows"]:,} 行'
                f'（收口多版本 {manifest["collapsedVersions"]:,} 行 · 采信生效 {manifest["trustedUsedCount"]:,} 组 · version={manifest["publishVersion"]}）'
            )
        finally:
            mysql.close()
    elif work_tables is None:
        d_dir = _default_data_dir()
        csv_store = S.CsvStorage(d_dir)
        work_tables = {t: csv_store.load_table(t)[1] for t in T.TABLES}
        if os.path.exists(T.table_path(d_dir, T.DASHBOARD_PRICE_TABLE)):
            work_tables[T.DASHBOARD_PRICE_TABLE] = csv_store.load_table(T.DASHBOARD_PRICE_TABLE)[1]
            has_work_dash = True

    if args.target_dir:
        manifest, _ = dashboard_publish.publish_to_csv_dir(
            work_tables,
            args.target_dir,
            operator=args.operator,
            from_raw=(not has_work_dash),
            dashboard_source=('direct-maintained' if has_work_dash else 'from-raw'),
        )
        print(
            f'[publish-dashboard] CSV 洁净看板目录发布完成 → {args.target_dir}\n'
            f'  工作底表 {manifest["workPriceRows"]:,} 行 → 看板价格 {manifest["dashboardPriceRows"]:,} 行'
            f'（version={manifest["publishVersion"]}）'
        )
    elif not has_mysql:
        raise ValueError('请指定 --db-url / --env-file（发布到 MySQL）或 --target-dir（发布到看板 CSV 数据目录）')
    return 0


def build_parser():
    p = argparse.ArgumentParser(description='PriceLens MySQL (Scheme A) 建表、CSV 双向迁移与看板发布工具')
    sub = p.add_subparsers(dest='cmd', required=True)

    sp_ddl = sub.add_parser('export-ddl', help='导出完整 MySQL 建表 DDL（无需连接数据库）')
    sp_ddl.add_argument('--database', default=None, help='可选：在脚本顶部追加 CREATE DATABASE / USE 语句')
    sp_ddl.add_argument('--dashboard-only', action='store_true', help='仅导出 10 张洁净看板表 + 账号/访问表 DDL')
    sp_ddl.add_argument('-o', '--output', default=None, help='写入指定 .sql 文件路径（默认输出到标准输出）')

    for name in ('init', 'csv-to-mysql', 'mysql-to-csv', 'status'):
        sp = sub.add_parser(name)
        sp.add_argument('--db-url', default=None, help='MySQL 连接串 mysql://user:pass@host:port/db')
        sp.add_argument('--env-file', default=None, help='环境配置文件路径（例如 mysql-config.env）')
        if name == 'init':
            sp.add_argument('--dashboard-only', action='store_true', help='只初始化 10 张洁净看板表 + 账号/访问表')
        if name in ('init', 'csv-to-mysql'):
            sp.add_argument('--create-db', action='store_true', default=True, help='若数据库不存在则自动创建（默认开启）')
            sp.add_argument('--no-create-db', action='store_true', help='跳过 CREATE DATABASE（仅使用已建好的库）')
        if name == 'csv-to-mysql':
            sp.add_argument('--also-publish', action='store_true', help='导入工作表后同步发布 10 张洁净看板表')
        if name in ('csv-to-mysql', 'mysql-to-csv'):
            sp.add_argument('--data-dir', default=_default_data_dir(), help='CSV data 目录（默认 server/data 或 PRICLENS_DATA_DIR）')
            sp.add_argument('--force', action='store_true', help='允许覆盖非空目标数据')
            sp.add_argument('--no-runtime', action='store_true', help='只迁移 12 张业务表，跳过账号/配置/统计事件')

    sp_pub = sub.add_parser('publish-dashboard', help='从工作底表物化并发布 10 张洁净看板表（MySQL / CSV 目录）')
    sp_pub.add_argument('--db-url', default=None, help='MySQL 连接串 mysql://user:pass@host:port/db')
    sp_pub.add_argument('--env-file', default=None, help='环境配置文件路径（例如 mysql-config.env）')
    sp_pub.add_argument('--from-csv', default=None, help='可选：从指定 CSV 数据目录读取工作表；缺省读取 MySQL 工作表')
    sp_pub.add_argument('--target-dir', default=None, help='可选：输出洁净看板 CSV 与 latest-pack.json 到指定数据目录')
    sp_pub.add_argument('--operator', default='cli', help='发布操作者标识')
    return p


def main(argv=None):
    args = build_parser().parse_args(argv)
    try:
        if args.cmd == 'export-ddl':
            return cmd_export_ddl(args)
        if args.cmd == 'init':
            return cmd_init(args)
        if args.cmd == 'csv-to-mysql':
            return cmd_csv_to_mysql(args)
        if args.cmd == 'mysql-to-csv':
            return cmd_mysql_to_csv(args)
        if args.cmd == 'status':
            return cmd_status(args)
        if args.cmd == 'publish-dashboard':
            return cmd_publish_dashboard(args)
    except Exception as e:
        print(f'[错误] {e}', file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
