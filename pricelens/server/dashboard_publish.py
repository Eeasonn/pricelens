"""面向独立看板的洁净数据结构物化与发布模块（CSV / ZIP / MySQL 双模共用）。

定位：
- 工作端（PriceAgent-DataTool / 价格主表）承载颜色、店铺、采集日期、版本、版本说明、采信及链接运营/补采任务；
- 发布到看板（PriceAgent-Dashboard）时按 唯一看板单元 收敛为「看板价格表」（28 列，保留 采集日期，移除 版本/版本说明/采信/颜色/店铺）
  与 9 张共享维表/销量表，并产出 dashboard_mode=True 的洁净数据包与 publish-manifest.json。
"""
import io
import json
import os
import zipfile
from datetime import datetime

import pack_builder
import tables as T
from tables import (
    DASHBOARD_PRICE_TABLE,
    DASHBOARD_SHARED_TABLES,
    DASHBOARD_TABLES,
    serialize_table,
    write_tmp,
)


def _atomic_write_bytes(path, raw_bytes):
    parent = os.path.dirname(path)
    if parent:
        os.makedirs(parent, exist_ok=True)
    tmp = write_tmp(path, raw_bytes)
    try:
        T.replace_file_atomic(tmp, path)
    except BaseException:
        T._unlink_quiet(tmp)
        raise


def preview_dashboard_stats(work_tables):
    """只统计当前工作底表收敛为洁净看板表后的行数变化，不写盘、不打全包。"""
    clean_rows, stats = pack_builder.pick_dashboard_price_rows(work_tables.get('价格主表') or [])
    del clean_rows
    return stats


def preview_raw_commit_stats(raw_rows, display_rows=None, manual_keys=None):
    """预览 Raw 候选表（价格主表）确认清洗收敛到 28 列前端展示明细表（看板价格表）的变化摘要。
    manual_keys: 由人工直接在「看板价格表」新增/编辑的单元键集合（'\x1f'.join(dashboard_unit_key_of(r))），
    默认 upsert 模式下受保护不被旧 Raw 候选覆盖。"""
    clean_rows, stats = pack_builder.pick_dashboard_price_rows(raw_rows or [])
    existing_by_key = {T.dashboard_unit_key_of(r): r for r in (display_rows or ())}
    manual_set = set(manual_keys or ())
    will_insert = 0
    will_update = 0
    unchanged = 0
    protected_manual = 0
    matched_keys = set()
    compare_cols = [c for c in T.DASHBOARD_PRICE_COLUMNS if c != '行ID']
    for r in clean_rows:
        uk = T.dashboard_unit_key_of(r)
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
    return {
        **stats,
        'displayRowsBefore': len(existing_by_key),
        'willInsert': will_insert,
        'willUpdate': will_update,
        'unchanged': unchanged,
        'protectedManual': protected_manual,
        'willKeepUntouched': untouched,
        'willRemoveOnReplace': untouched,
    }


def materialize_dashboard_tables(
    work_tables,
    operator='system',
    builder=None,
    from_raw=False,
    dashboard_source='auto',
    price_line_nos=None,
    rejects=None,
):
    """工作端表 -> 看板端 10 张洁净表 + 洁净数据包 + 发布清单 manifest。
    2026-12-10（方案 A）：仅当工作层真实存在直接维护的 28 列「看板价格表」（dashboard_source != 'from-raw'）
    且未强制 from_raw=True 时，才走单真源分支；否则一律以工作层「价格主表」重新折叠生成，杜绝历史发布产物自我续期（2026-12-11 Bug 1）。"""
    raw_rows = work_tables.get('价格主表') or []
    explicit_dash = work_tables.get(DASHBOARD_PRICE_TABLE)
    use_raw = bool(from_raw) or dashboard_source == 'from-raw' or explicit_dash is None
    source_tag = 'from-raw' if use_raw else 'direct-maintained'
    pick_rejects = rejects if rejects is not None else []
    if not use_raw:
        clean_rows, stats = pack_builder.pick_dashboard_price_rows(
            explicit_dash,
            source_file=f'{DASHBOARD_PRICE_TABLE}.csv',
            line_nos=price_line_nos,
            rejects=pick_rejects,
        )
        stats = {
            **stats,
            'workRows': len(raw_rows) if raw_rows else stats['workRows'],
        }
    else:
        clean_rows, stats = pack_builder.pick_dashboard_price_rows(
            raw_rows,
            source_file='价格主表.csv',
            line_nos=price_line_nos,
            rejects=pick_rejects,
        )
    dash_tables = {
        DASHBOARD_PRICE_TABLE: clean_rows,
        **{name: list(work_tables.get(name) or ()) for name in DASHBOARD_SHARED_TABLES},
    }
    pb = builder or pack_builder.PackBuilder()
    pack = pb.build(dash_tables, dashboard_mode=True)
    ver_price_rows = explicit_dash if not use_raw else dash_tables[DASHBOARD_PRICE_TABLE]
    work_ver = pack_builder.digest(
        [ver_price_rows] + [work_tables.get(t, []) for t in DASHBOARD_SHARED_TABLES]
    )[:12]
    dash_ver = pack['tablesVersion']
    stamp = datetime.now().strftime('%Y%m%d-%H%M%S')
    table_digests = {
        t: pack_builder.digest(dash_tables.get(t) or [])[:16]
        for t in DASHBOARD_TABLES
    }
    manifest = {
        'schemaMode': 'dashboard',
        'dashboardPriceSource': source_tag,
        'publishVersion': f'{stamp}-{dash_ver}',
        'publishedAt': datetime.now().astimezone().isoformat(timespec='seconds'),
        'operator': str(operator or 'system'),
        'workTablesVersion': work_ver,
        'dashboardTablesVersion': dash_ver,
        'workPriceRows': stats['workRows'],
        'dashboardPriceRows': stats['dashboardRows'],
        'collapsedVersions': stats['collapsedVersions'],
        'invalidSkipped': stats['invalidSkipped'],
        'droppedEmptyGroups': stats.get('droppedEmptyGroups', 0),
        'trustedUsedCount': stats['trustedUsedCount'],
        'rejectsCount': len(pick_rejects),
        'effectiveSalesRows': len(pack.get('sales') or ()),
        'tableCounts': {t: len(dash_tables[t]) for t in DASHBOARD_TABLES},
        'tableDigests': table_digests,
    }
    return dash_tables, pack, manifest


def publish_to_csv_dir(
    work_tables,
    target_dir,
    operator='system',
    builder=None,
    from_raw=False,
    touched_tables=None,
    dashboard_source='auto',
    price_line_nos=None,
    rejects=None,
):
    """原子物化 10 张洁净看板 CSV、latest-pack.json 与 publish-manifest.json 到目标数据目录。
    先全部写入 .tmp 并落盘，再依次原子替换（publish-manifest.json 最后替换，防并发读看到撕裂状态）。
    当传入 touched_tables 时，目标目录已存在且未改动的共享表跳过重复序列化与落盘，显著提速增量写入。"""
    dash_tables, pack, manifest = materialize_dashboard_tables(
        work_tables,
        operator=operator,
        builder=builder,
        from_raw=from_raw,
        dashboard_source=dashboard_source,
        price_line_nos=price_line_nos,
        rejects=rejects,
    )
    tables_dir = os.path.join(target_dir, 'tables')
    os.makedirs(tables_dir, exist_ok=True)

    pack_bytes = json.dumps(pack, ensure_ascii=False, separators=(',', ':')).encode('utf-8')
    manifest_bytes = json.dumps(manifest, ensure_ascii=False, indent=2).encode('utf-8')
    touched_set = set(touched_tables) if touched_tables is not None else None
    use_raw = manifest.get('dashboardPriceSource') == 'from-raw'
    if touched_set is not None and use_raw:
        touched_set.add(DASHBOARD_PRICE_TABLE)

    pack_dst = os.path.join(target_dir, 'latest-pack.json')
    manifest_dst = os.path.join(target_dir, 'publish-manifest.json')
    old_digests = {}
    if touched_set is not None and os.path.isfile(manifest_dst):
        try:
            with open(manifest_dst, 'r', encoding='utf-8') as f:
                old_man = json.load(f)
            if isinstance(old_man, dict) and isinstance(old_man.get('tableDigests'), dict):
                old_digests = old_man['tableDigests']
        except (OSError, ValueError):
            old_digests = {}
    new_digests = manifest.get('tableDigests') or {}

    staged_tmps = []
    try:
        for name, spec in DASHBOARD_TABLES.items():
            dst = os.path.join(tables_dir, f'{name}.csv')
            if (
                touched_set is not None
                and name not in touched_set
                and os.path.isfile(dst)
                and old_digests.get(name)
                and old_digests.get(name) == new_digests.get(name)
            ):
                continue
            cols = list(spec['columns'])
            rows = dash_tables.get(name) or []
            raw = serialize_table(cols, rows).encode('utf-8-sig')
            staged_tmps.append((write_tmp(dst, raw), dst))
        # latest-pack.json 为非权威缓存副本（启动按 CSV 重建），跳过阻塞 fsync 减轻企业 Windows I/O 压力
        staged_tmps.append((write_tmp(pack_dst, pack_bytes, fsync=False), pack_dst))
        staged_tmps.append((write_tmp(manifest_dst, manifest_bytes), manifest_dst))

        while staged_tmps:
            tmp, dst = staged_tmps[0]
            T.replace_file_atomic(tmp, dst)
            staged_tmps.pop(0)
    except BaseException:
        for tmp, _ in staged_tmps:
            T._unlink_quiet(tmp)
        raise

    # 洁净看板目录禁止残留多版本工作表/运维表，防误读或混淆口径
    for work_only in ('价格主表', '链接运营表', '补采任务'):
        T._unlink_quiet(os.path.join(tables_dir, f'{work_only}.csv'))

    return manifest, pack


def export_dashboard_zip_bytes(work_tables, operator='system', builder=None, from_raw=False, dashboard_source='auto'):
    """打包洁净看板 10 表 CSV + latest-pack.json + publish-manifest.json 为 ZIP 字节流。"""
    dash_tables, pack, manifest = materialize_dashboard_tables(
        work_tables, operator=operator, builder=builder, from_raw=from_raw, dashboard_source=dashboard_source,
    )
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, 'w', zipfile.ZIP_DEFLATED) as zf:
        for name, spec in DASHBOARD_TABLES.items():
            cols = list(spec['columns'])
            rows = dash_tables.get(name) or []
            zf.writestr(f'tables/{name}.csv', serialize_table(cols, rows).encode('utf-8-sig'))
        zf.writestr('latest-pack.json', json.dumps(pack, ensure_ascii=False, separators=(',', ':')).encode('utf-8'))
        zf.writestr('publish-manifest.json', json.dumps(manifest, ensure_ascii=False, indent=2).encode('utf-8'))
    stamp = datetime.now().strftime('%Y%m%d-%H%M')
    fname = f'PriceAgent-Dashboard-Data-{stamp}.zip'
    return buf.getvalue(), fname, manifest


def publish_to_mysql(
    work_tables,
    mysql_storage,
    operator='system',
    builder=None,
    from_raw=False,
    touched_tables=None,
    dashboard_source='auto',
    price_line_nos=None,
    rejects=None,
):
    """物化洁净看板 10 表并按单事务原子写入 MySQL pl_dashboard_* 表与发布元数据表。"""
    dash_tables, pack, manifest = materialize_dashboard_tables(
        work_tables,
        operator=operator,
        builder=builder,
        from_raw=from_raw,
        dashboard_source=dashboard_source,
        price_line_nos=price_line_nos,
        rejects=rejects,
    )
    mysql_storage.ensure_dashboard_schema()
    skip_tables = set()
    if touched_tables is not None:
        touched_set = set(touched_tables)
        if manifest.get('dashboardPriceSource') == 'from-raw':
            touched_set.add(DASHBOARD_PRICE_TABLE)
        old_meta = mysql_storage.load_dashboard_publish_meta()
        old_digests = (old_meta.get('tableDigests') if isinstance(old_meta, dict) else None) or {}
        new_digests = manifest.get('tableDigests') or {}
        if isinstance(old_digests, dict):
            for name in DASHBOARD_TABLES:
                if name not in touched_set and old_digests.get(name) and old_digests.get(name) == new_digests.get(name):
                    skip_tables.add(name)
    if skip_tables:
        try:
            mysql_storage.commit_dashboard_tables(dash_tables, manifest, skip_tables=skip_tables)
        except TypeError:
            mysql_storage.commit_dashboard_tables(dash_tables, manifest)
    else:
        mysql_storage.commit_dashboard_tables(dash_tables, manifest)
    return manifest, pack
