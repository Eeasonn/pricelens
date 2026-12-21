"""2026-12-13 架构与数据流水线深度审计回归测试套件（Track 1: P0-1 / P0-2 / P1-1 / P1-2 / P1-3 / P1-4 / P1-5 / P1-6）。

所有测试用例均在 tempfile.TemporaryDirectory() 隔离目录中运行，绝不触碰 pricelens/server/data 正式运行数据。
"""
import argparse
import csv
import io
import json
import os
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import urllib.parse
from contextlib import redirect_stdout
from unittest import mock

TESTS_DIR = os.path.dirname(os.path.abspath(__file__))
SERVER_DIR = os.path.dirname(TESTS_DIR)
PRICELENS_ROOT = os.path.dirname(SERVER_DIR)
SCRIPTS_DIR = os.path.join(PRICELENS_ROOT, 'scripts')
for _p in (TESTS_DIR, SERVER_DIR, SCRIPTS_DIR):
    if _p not in sys.path:
        sys.path.insert(0, _p)

import dashboard_publish  # noqa: E402
import generate_it_schema_xlsx as gen_it  # noqa: E402
import migrate_mysql  # noqa: E402
try:
    import openpyxl  # noqa: E402
except ImportError:
    openpyxl = None
import pack_builder  # noqa: E402
import server as Srv  # noqa: E402
import spec_governance  # noqa: E402
import storage as ST  # noqa: E402
import store as store_mod  # noqa: E402
import tables as T  # noqa: E402
import validate as V  # noqa: E402
from store import Store, WriteRejected, _manual_unit_key_str  # noqa: E402
from test_data_service import price_row, write_fixture  # noqa: E402


def _csv_bytes(columns, rows):
    buf = io.StringIO()
    w = csv.writer(buf, lineterminator='\r\n')
    w.writerow(columns)
    for r in rows:
        w.writerow([r.get(c, '') for c in columns])
    return buf.getvalue().encode('utf-8-sig')


class _FakeMySqlForMigration:
    """轻量内存态 MySQL 存储替身，用于无外部库依赖地验证 csv-to-mysql / mysql-to-csv 全状态对等迁移。"""
    mode = 'mysql'

    def __init__(self, config):
        self.config = dict(config or {})
        self._tables = {t: [] for t in T.TABLES}
        self._work_dash = []
        self._has_work_dash = False
        self._dash_tables = {t: [] for t in T.DASHBOARD_TABLES}
        self._dash_meta = None
        self._kv = {}
        self._accounts = []
        self._clean_log = []
        self._events = []

    @property
    def masked_url(self):
        return 'mysql://fake@127.0.0.1:3306/pricelens_test'

    @property
    def target_label(self):
        return self.masked_url

    def ensure_database(self):
        pass

    def ensure_schema(self):
        pass

    def ensure_ready(self):
        pass

    def close(self):
        pass

    def has_work_dashboard_price(self):
        return bool(self._has_work_dash)

    def clear_work_dashboard_price(self):
        self._work_dash = []
        self._has_work_dash = False

    def load_table(self, table, **kwargs):
        cols = list(T.schema_of(table)['columns'])
        if table == T.DASHBOARD_PRICE_TABLE:
            return cols, [dict(r) for r in self._work_dash]
        return cols, [dict(r) for r in self._tables.get(table, ())]

    def commit_tables(self, staged, prev_tables=None):
        for name, payload in staged.items():
            if isinstance(payload, bytes):
                _, rows = ST._decode_csv_bytes_to_rows(name, payload)
            else:
                rows = [dict(r) for r in payload[1]]
            rows = ST.normalize_table_row_ids(name, rows)
            if name == T.DASHBOARD_PRICE_TABLE:
                self._work_dash = rows
                self._has_work_dash = True
            else:
                self._tables[name] = rows

    def load_dashboard_publish_meta(self):
        return dict(self._dash_meta) if isinstance(self._dash_meta, dict) else None

    def load_dashboard_tables(self, **kwargs):
        return {t: [dict(r) for r in self._dash_tables.get(t, ())] for t in T.DASHBOARD_TABLES}

    def commit_dashboard_tables(self, dash_tables, manifest, skip_tables=None):
        skip = set(skip_tables or ())
        for t in T.DASHBOARD_TABLES:
            if t not in skip:
                self._dash_tables[t] = [dict(r) for r in (dash_tables.get(t) or ())]
        self._dash_meta = dict(manifest)

    def clear_dashboard_tables(self):
        for t in T.DASHBOARD_TABLES:
            self._dash_tables[t] = []
        self._dash_meta = None

    def _kv_get(self, key):
        return copy_json(self._kv.get(key))

    def _kv_set(self, key, val):
        self._kv[key] = copy_json(val)

    def load_manual_display_locks(self):
        val = self._kv_get('manual_display_locks')
        return val if isinstance(val, dict) else None

    def save_manual_display_locks(self, doc):
        self._kv_set('manual_display_locks', {
            'keys': sorted({str(x) for x in ((doc or {}).get('keys') or ()) if x}),
            'rawDirty': bool((doc or {}).get('rawDirty', False)),
        })

    def load_spec_governance(self):
        val = self._kv_get('spec_governance')
        return val if isinstance(val, dict) else None

    def save_spec_governance(self, doc):
        self._kv_set('spec_governance', doc)

    def load_clean_config(self):
        return self._kv_get('clean_config')

    def save_clean_config(self, cfg):
        self._kv_set('clean_config', cfg)

    def load_raw_aliases(self):
        return self._kv_get('raw_aliases')

    def save_raw_aliases(self, cur):
        self._kv_set('raw_aliases', cur)

    def load_import_review_batches(self):
        return self._kv_get('import_review_batches') or []

    def save_import_review_batches(self, items):
        self._kv_set('import_review_batches', list(items))

    def load_clean_log(self):
        return [dict(x) for x in self._clean_log]

    def replace_clean_log(self, entries):
        self._clean_log = [dict(x) for x in (entries or ())]

    def has_accounts(self):
        return bool(self._accounts)

    def load_accounts(self, strict=False):
        return [dict(a) for a in self._accounts]

    def save_accounts(self, accounts):
        self._accounts = [dict(a) for a in (accounts or ())]

    def load_analytics_events(self):
        return [dict(e) for e in self._events]

    def replace_analytics_events(self, events):
        self._events = [dict(e) for e in (events or ())]


def copy_json(obj):
    return json.loads(json.dumps(obj)) if obj is not None else None


class _HttpHelperMixin:
    def init_http_app(self, data_dir, app_mode='full'):
        self.port = 19321
        Srv.App.init(data_dir, host='127.0.0.1', port=self.port, app_mode=app_mode)
        existing = {u['username']: u for u in Srv.App.auth.list_users()}
        if 'root_test' not in existing:
            Srv.App.auth.create_user('root_test', 'Password123!', 'admin')
        if 'viewer_test' not in existing:
            Srv.App.auth.create_user('viewer_test', 'Password123!', 'viewer')

    def http_call(self, method, path, payload=None, cookie=None, headers=None):
        hdrs = {'Host': f'127.0.0.1:{self.port}'}
        body = b''
        if isinstance(payload, (bytes, bytearray)):
            body = bytes(payload)
            hdrs['Content-Type'] = 'application/octet-stream'
            hdrs['Content-Length'] = str(len(body))
        elif payload is not None:
            body = json.dumps(payload, ensure_ascii=False).encode('utf-8')
            hdrs['Content-Type'] = 'application/json'
            hdrs['Content-Length'] = str(len(body))
        if cookie:
            hdrs['Cookie'] = cookie
        if headers:
            hdrs.update(headers)

        h = Srv.Handler.__new__(Srv.Handler)
        h.command = method
        h.path = path
        h.headers = hdrs
        h.rfile = io.BytesIO(body)
        h.wfile = io.BytesIO()
        h.client_address = ('127.0.0.1', 55555)
        h.close_connection = False
        captured = {}

        def _cap_send(status, raw_bytes, ctype, extra_headers=None):
            captured['status'] = status
            captured['raw'] = raw_bytes
            captured['headers'] = {'Content-Type': ctype, **(extra_headers or {})}

        h._send = _cap_send
        h._guarded(method)
        raw = captured.get('raw', b'')
        try:
            parsed = json.loads(raw.decode('utf-8')) if raw else None
        except Exception:
            parsed = raw
        return captured.get('status', 500), parsed, captured.get('headers', {})

    def http_login(self, username='root_test', password='Password123!'):
        st, body, hdrs = self.http_call('POST', '/api/auth/login', {'username': username, 'password': password})
        self.assertEqual(st, 200, body)
        return (hdrs.get('Set-Cookie') or hdrs.get('set-cookie') or '').split(';', 1)[0]


class ArchAudit20261213Test(_HttpHelperMixin, unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory(prefix='pl-arch-audit-20261213-')
        self.dir = self._tmp.name
        write_fixture(self.dir)

    def tearDown(self):
        self._tmp.cleanup()

    def test_legacy_manual_lock_survives_unrelated_upsert_and_raw_commit(self):
        store = Store(self.dir)
        table = T.DASHBOARD_PRICE_TABLE
        store.commit_raw_to_display(mode='replace', operator='admin')
        target = next(r for r in store.tables[table] if r['国家编码'] == 'SA' and r['型号'] == 'Pura 80')
        other = next(r for r in store.tables[table] if r['国家编码'] == 'DE')
        store.write_rows(table, [{**target, '平台成交价': '2777', '平台成交价(美元)': ''}], operator='admin')
        current = _manual_unit_key_str(target)
        legacy = '\x1f'.join([*current.split('\x1f')[:10], '', ''])
        original = json.dumps({'keys': [legacy], 'rawDirty': False}).encode()
        with open(store.manual_display_locks_path, 'wb') as stream:
            stream.write(original)
        store = Store(self.dir)
        self.assertEqual(store._get_manual_display_locks_locked(), {current})
        with open(store.manual_display_locks_path, 'rb') as stream:
            self.assertEqual(stream.read(), original)
        store.write_rows(table, [{**other, '平台成交价': '888', '平台成交价(美元)': ''}],
                         operator='admin', lock_manual_edits=False)
        store = Store(self.dir)
        self.assertEqual(store._get_manual_display_locks_locked(), {current})
        store.commit_raw_to_display(mode='upsert', operator='admin')
        updated = next(r for r in store.tables[table] if r['行ID'] == target['行ID'])
        self.assertEqual(float(updated['平台成交价']), 2777)
        self.assertEqual(store._get_manual_display_locks_locked(), {current})

    def test_legacy_manual_lock_moves_network_and_material_without_guessing(self):
        prefix = ['2026W50', 'MY', '穿戴', 'Shopee', 'HUAWEI', 'WATCH 5']
        key = '\x1f'.join(prefix + ['46mm', '', '', '', 'LTE', '钛'])
        new = '\x1f'.join(prefix + ['46mm', 'LTE', '钛', '', ''])
        self.assertEqual(store_mod._current_manual_lock(key), new)
        self.assertEqual(store_mod._current_manual_lock(new), new)
        for tail in (['46mm', '蓝牙', '', '', 'LTE', ''], ['46mm', '', '', '未知选项', '', '']):
            ambiguous = '\x1f'.join(prefix + tail)
            self.assertEqual(store_mod._current_manual_lock(ambiguous), ambiguous)

    # =========================================================================
    # 1. P0-1: Prevent Bulk /import (import_bytes) on 看板价格表 from Mass-Locking
    # =========================================================================

    def test_p0_1_bulk_import_on_dashboard_price_does_not_mass_lock_rows(self):
        self.init_http_app(self.dir)
        admin_cookie = self.http_login('root_test')
        store = Srv.App.store
        DISP = T.DASHBOARD_PRICE_TABLE
        DISP_Q = urllib.parse.quote(DISP)

        # 先将 Raw 收敛写入 28 列看板价格表：初始应为 0 手工锁
        store.commit_raw_to_display(mode='replace', operator='admin')
        self.assertEqual(store._get_manual_display_locks_locked(), set())

        # 1) 单行 /rows 编辑：分别在 SA·手机 与 DE·手机 各产生 1 条手工锁定
        sa_row = next(r for r in store.tables[DISP] if r['国家编码'] == 'SA' and r['产业'] == '手机' and r['型号'] == 'Pura 80')
        de_row = next(r for r in store.tables[DISP] if r['国家编码'] == 'DE' and r['产业'] == '手机')
        st_edit, _, _ = self.http_call(
            'POST',
            f'/api/tables/{DISP_Q}/rows',
            {'upserts': [{**sa_row, '平台成交价': '2777', '平台成交价(美元)': ''}, {**de_row, '平台成交价': '888', '平台成交价(美元)': ''}]},
            cookie=admin_cookie,
        )
        self.assertEqual(st_edit, 200)
        sa_uk = _manual_unit_key_str(sa_row)
        de_uk = _manual_unit_key_str(de_row)
        self.assertEqual(store._get_manual_display_locks_locked(), {sa_uk, de_uk})

        # 2) HTTP POST /api/tables/看板价格表/import?mode=upsert 批量导入多行（含更新行 + 新增行）：不把导入行批量加进 manual_display_locks
        disp_cols = list(T.DASHBOARD_PRICE_COLUMNS)
        all_rows_copy = [dict(r) for r in store.tables[DISP]]
        mate_row = next(r for r in all_rows_copy if r['国家编码'] == 'SA' and r['型号'] == 'Mate 70')
        mate_row['平台成交价'] = '4400'
        mate_row['平台成交价(美元)'] = ''
        new_disp = dict(sa_row, 行ID='', 平台='Noon', 平台成交价='2999', **{'平台成交价(美元)': ''})
        st_imp_up, body_up, _ = self.http_call(
            'POST',
            f'/api/tables/{DISP_Q}/import?mode=upsert',
            _csv_bytes(disp_cols, all_rows_copy + [new_disp]),
            cookie=admin_cookie,
        )
        self.assertEqual(st_imp_up, 200, body_up)
        self.assertEqual(body_up['summary']['update'], 1)
        self.assertEqual(body_up['summary']['new'], 1)
        self.assertEqual(
            store._get_manual_display_locks_locked(),
            {sa_uk, de_uk},
            '批量 upsert 导入看板价格表不得将整表行加入 manual_display_locks',
        )

        # 3) store.import_bytes(..., mode='replace_scope') 仅替换 (SA, 手机)：清空 (SA, 手机) 锁，保留未触及的 (DE, 手机) 锁
        sa_phone_rows = [dict(r) for r in store.tables[DISP] if r['国家编码'] == 'SA' and r['产业'] == '手机']
        sa_phone_rows[0]['平台成交价'] = '2666'
        sa_phone_rows[0]['平台成交价(美元)'] = ''
        store.import_bytes(DISP, _csv_bytes(disp_cols, sa_phone_rows), mode='replace_scope', operator='admin')
        self.assertEqual(
            store._get_manual_display_locks_locked(),
            {de_uk},
            'replace_scope 应清理被替换 (SA, 手机) 范围旧锁并保留未触及 (DE, 手机) 锁',
        )

        # 4) store.import_bytes(..., mode='replace') 全表替换（即使行值未变亦清理遗留手工锁）：彻底清空全部 manual_display_locks
        store.import_bytes(DISP, _csv_bytes(disp_cols, [dict(r) for r in store.tables[DISP]]), mode='replace', operator='admin')
        self.assertEqual(store._get_manual_display_locks_locked(), set())

    # =========================================================================
    # 2. P0-2: Scope store.restore() Isolation by Restored Table names
    # =========================================================================

    def test_p0_2_restore_table_scoped_isolation_pre9d848f9_and_lock_preserving_publish(self):
        store = Store(self.dir)
        DISP = T.DASHBOARD_PRICE_TABLE
        store.commit_raw_to_display(mode='replace', operator='admin')

        # 先备份一次无关维表（大促表），此时 locks 为空、rawDirty=False、specGovernance 为空
        promo_r0 = dict(store.tables['大促表'][0])
        promo_out = store.apply('大促表', [(1, {**promo_r0, '促销名': '黑五改名'})], reason='备份大促')
        promo_bid = promo_out['backupId']

        # 随后发生：1) 看板价格表手工改价锁定 + 新增仅存在于 28 列看板价格表的独有行；2) Raw 价格主表编辑（rawDirty=True）；3) 写入新 specGovernance
        sa_disp = next(r for r in store.tables[DISP] if r['国家编码'] == 'SA' and r['型号'] == 'Pura 80' and r['周'] == '2026W48')
        only_28_row = dict(
            sa_disp,
            行ID='',
            平台='Noon',
            平台成交价='2666',
            **{'平台成交价(美元)': ''},
        )
        store.apply(DISP, [
            (1, {**sa_disp, '平台成交价': '2444', '平台成交价(美元)': ''}),
            (2, only_28_row),
        ], reason='手工锁定展示行并加28列独有行')
        locked_uk = _manual_unit_key_str(sa_disp)
        only_28_uk = _manual_unit_key_str(only_28_row)
        self.assertIn(locked_uk, store._get_manual_display_locks_locked())

        # 修改价格主表（产生一份仅含 价格主表 的备份 raw_only_bid，并令 rawDirty=True）
        mate_raw = next(r for r in store.tables['价格主表'] if r['国家编码'] == 'SA' and r['型号'] == 'Mate 70' and r['周'] == '2026W48')
        orig_mate_price = mate_raw['平台成交价']
        raw_edit_out = store.apply(
            '价格主表',
            [(1, {**mate_raw, '平台成交价': '4321', '平台成交价(美元)': '', '采信': '是'})],
            reason='Raw单表改价',
        )
        raw_only_bid = raw_edit_out['backupId']
        self.assertTrue(store._is_raw_dirty_since_display_locked())

        # 写入规格治理规则（验证恢复大促表不会回滚此规则）
        custom_gov = spec_governance.normalize_governance_doc({
            'ignoredDims': {'手机||HUAWEI||Pura 80': {'global': ['材质'], 'byCountry': {}}},
        })
        spec_governance.save_store_governance(store, custom_gov)
        store._set_spec_governance_cache_locked(custom_gov)

        # (A) 恢复仅含 大促表 的早期备份：不得覆盖 manual_display_locks、rawDirty 或 specGovernance！
        store.restore(promo_bid, operator='admin')
        self.assertIn(locked_uk, store._get_manual_display_locks_locked())
        self.assertTrue(store._is_raw_dirty_since_display_locked())
        self.assertIn('手机||HUAWEI||Pura 80', store._get_spec_governance_locked()['ignoredDims'])

        # (B) 恢复仅含 价格主表 的备份（also_publish=False）：保留当前看板手工锁，置 raw_dirty=True
        store.commit_raw_to_display(mode='upsert', operator='admin')
        self.assertFalse(store._is_raw_dirty_since_display_locked())
        store.restore(raw_only_bid, operator='admin', also_publish=False)
        self.assertIn(locked_uk, store._get_manual_display_locks_locked())
        self.assertTrue(store._is_raw_dirty_since_display_locked())

        # (C) 恢复仅含 价格主表 的备份且 also_publish=True：
        #     将折叠后的 价格主表 按锁保护 upsert 合入 看板价格表，绝不抹掉 2444 手工锁行与 Noon 28 列独有行！
        store.apply('价格主表', [(1, {**mate_raw, '平台成交价': '4567', '平台成交价(美元)': '', '采信': '是'})], reason='再改Raw')
        store.commit_raw_to_display(mode='upsert', operator='admin')
        mate_disp_mid = next(r for r in store.tables[DISP] if r['国家编码'] == 'SA' and r['型号'] == 'Mate 70' and r['周'] == '2026W48')
        self.assertEqual(mate_disp_mid['平台成交价'], '4567')

        res_pub = store.restore(raw_only_bid, operator='admin', also_publish=True)
        self.assertTrue(res_pub['alsoPublished'])
        self.assertFalse(res_pub['hasUnpublishedChanges'])
        pura_after = next(r for r in store.tables[DISP] if _manual_unit_key_str(r) == locked_uk)
        noon_after = next((r for r in store.tables[DISP] if _manual_unit_key_str(r) == only_28_uk), None)
        mate_after = next(r for r in store.tables[DISP] if r['国家编码'] == 'SA' and r['型号'] == 'Mate 70' and r['周'] == '2026W48')
        self.assertEqual(pura_after['平台成交价'], '2444', 'also_publish 恢复价格主表不得覆盖看板手工锁定价')
        self.assertIsNotNone(noon_after, 'also_publish 恢复价格主表不得抹除仅存在于 28 列看板价格表的行')
        self.assertAlmostEqual(float(mate_after['平台成交价']), float(orig_mate_price))

        # (D) 模拟 Pre-9d848f9 旧备份（manifest 无 manualDisplayLocks 且含 看板价格表）：恢复后必须清零后置僵尸锁
        disp_bid = store.storage.create_backup([DISP], store.tables, '旧版无锁字段备份', 'admin')
        manifest_path = os.path.join(self.dir, 'backups', disp_bid, 'manifest.json')
        with open(manifest_path, 'r', encoding='utf-8') as f:
            man_doc = json.load(f)
        man_doc.pop('manualDisplayLocks', None)
        with open(manifest_path, 'w', encoding='utf-8') as f:
            json.dump(man_doc, f, ensure_ascii=False)
        self.assertTrue(len(store._get_manual_display_locks_locked()) > 0)
        store.restore(disp_bid, operator='admin')
        self.assertEqual(store._get_manual_display_locks_locked(), set(), '恢复无 manualDisplayLocks 的旧看板备份须清空僵尸锁')

    # =========================================================================
    # 3. P1-1: Per-Table Digest Cache, Folded Raw Cache & LAN IP / server_info Cache
    # =========================================================================

    def test_p1_1_incremental_digest_and_folded_raw_cache_eliminate_refolding(self):
        store = Store(self.dir)
        raw_list_ref = store.tables['价格主表']
        disp_list_ref = store.tables[T.DASHBOARD_PRICE_TABLE]

        # 预热一次 publish_status
        st0 = store.dashboard_publish_status()
        self.assertFalse(st0['hasUnpublishedChanges'])

        real_digest = pack_builder.digest
        hashed_objs = []

        def _spy_digest(*objs):
            for o in objs:
                hashed_objs.append(o)
            return real_digest(*objs)

        with mock.patch.object(pack_builder, 'pick_dashboard_price_rows', wraps=pack_builder.pick_dashboard_price_rows) as spy_pick, \
             mock.patch.object(pack_builder, 'digest', side_effect=_spy_digest):
            # 编辑 1 行大促表（价格主表与看板价格表未变）
            p0 = dict(store.tables['大促表'][0])
            store.apply('大促表', [(1, {**p0, '促销名': '斋月大促-更新'})], reason='测增量摘要')
            # 连续调用 dashboard_publish_status 与 raw_commit_status
            st1 = store.dashboard_publish_status()
            st2 = store.dashboard_publish_status()
            rc1 = store.raw_commit_status()

        # 修改大促表时不得重新哈希 价格主表 / 看板价格表 原始行列表
        self.assertFalse(any(o is raw_list_ref for o in hashed_objs), '修改大促表不应重新哈希价格主表全量行')
        self.assertFalse(any(o is disp_list_ref for o in hashed_objs), '修改大促表不应重新哈希看板价格表全量行')
        # dashboard_publish_status / raw_commit_status 应直接命中缓存，pick_dashboard_price_rows 调用次数 <= 1（仅 _sync_live_dashboard_locked 物化用或 0 次）
        self.assertEqual(st1['workTablesVersion'], st2['workTablesVersion'])
        self.assertEqual(rc1['tablesVersion'], st1['tablesVersion'])

        # 单独验证 dashboard_publish_status 重复调用 0 次触发 pick_dashboard_price_rows
        with mock.patch.object(pack_builder, 'pick_dashboard_price_rows', wraps=pack_builder.pick_dashboard_price_rows) as spy_status_pick:
            for _ in range(5):
                store.dashboard_publish_status()
                store.raw_commit_status()
            self.assertEqual(spy_status_pick.call_count, 0)

    def test_p1_1_get_lan_ipv4s_ttl_cache_and_lock_free_server_info(self):
        self.init_http_app(self.dir)
        Srv.App.host = '0.0.0.0'
        Srv._LAN_IPV4_CACHE = (0.0, ())
        with mock.patch.object(Srv.socket, 'getaddrinfo', return_value=[(Srv.socket.AF_INET, 0, 0, '', ('192.168.50.10', 0))]) as spy_gai:
            ips1 = Srv.get_lan_ipv4s()
            ips2 = Srv.get_lan_ipv4s()
            self.assertIn('192.168.50.10', ips1)
            self.assertEqual(ips1, ips2)
            self.assertEqual(spy_gai.call_count, 1, '60 秒 TTL 内重复调用 get_lan_ipv4s 不应重复触发解析')

        # 另一线程持有 store.lock 期间，App.server_info() 仍可无锁快速返回完整字段
        ready_ev = threading.Event()
        release_ev = threading.Event()

        def _hold_store_lock():
            with Srv.App.store.lock:
                ready_ev.set()
                release_ev.wait(timeout=5.0)

        t = threading.Thread(target=_hold_store_lock, daemon=True)
        t.start()
        ready_ev.wait(timeout=2.0)
        try:
            t0 = time.monotonic()
            info = Srv.App.server_info()
            elapsed = time.monotonic() - t0
            self.assertLess(elapsed, 0.2, 'server_info() 在写锁被占用时不应阻塞等待 store.lock')
            for k in (
                'host', 'port', 'lanUrls', 'localUrl', 'appMode', 'tablesVersion',
                'storage', 'storageTarget', 'publishMeta', 'hasPendingRawCommit', 'hasUnpublishedChanges',
            ):
                self.assertIn(k, info)
        finally:
            release_ev.set()
            t.join(timeout=2.0)
            Srv.App.host = '127.0.0.1'
            Srv._LAN_IPV4_CACHE = (0.0, ())

    # =========================================================================
    # 4. P1-2: Non-Blocking /api/ping & Low-Contention Reload in --mode dashboard
    # =========================================================================

    def test_p1_2_dashboard_startup_no_redundant_reload_and_nonblocking_concurrent_pings(self):
        dash_dir = os.path.join(self.dir, 'standalone-dash')
        work_tbls = {t: T.load_table(self.dir, t)[1] for t in T.TABLES}
        man1, _ = dashboard_publish.publish_to_csv_dir(work_tbls, dash_dir, operator='seed-v1')

        self.init_http_app(dash_dir, app_mode='dashboard')
        dash_store = Srv.App.store
        viewer_cookie = self.http_login('viewer_test')
        self.assertIsNotNone(dash_store._last_manifest_mtime_ns)
        self.assertEqual(dash_store._last_published_version, man1['publishVersion'])

        # 启动后即使跨过 0.25s 节流窗口，manifest 未变时首请求绝不二次重读表文件
        dash_store._last_publish_check -= 1.0
        with mock.patch.object(ST.CsvStorage, 'load_dashboard_tables', wraps=dash_store.storage.load_dashboard_tables) as spy_load:
            st_p, ping_body, _ = self.http_call('GET', '/api/ping')
            self.assertEqual(st_p, 200)
            self.assertEqual(ping_body['publishMeta']['publishVersion'], man1['publishVersion'])
            self.assertEqual(spy_load.call_count, 0, '启动后首次请求在 manifest 未变更时不得重复重载全表')

        # 发布新版本 v2，并在后台慢重载进行中（在 self.lock 之外构建 PackBuilder）并发发起 /api/ping 与 /api/pack
        time.sleep(0.01)
        work_tbls['大促表'] = [*work_tbls['大促表'], {
            '行ID': 'H0000099', '国家': 'SA', '促销名': '新增热重载大促',
            '开始': '2026-12-20', '结束': '2026-12-28', '关联平台': '',
        }]
        man2, _ = dashboard_publish.publish_to_csv_dir(work_tbls, dash_dir, operator='seed-v2')
        self.assertNotEqual(man2['publishVersion'], man1['publishVersion'])
        dash_store._last_publish_check -= 1.0

        orig_build = pack_builder.PackBuilder.build
        entered_build = threading.Event()
        finish_build = threading.Event()

        def _slow_build(pb_self, *args, **kwargs):
            entered_build.set()
            finish_build.wait(timeout=5.0)
            return orig_build(pb_self, *args, **kwargs)

        reload_done = {}

        def _bg_reload():
            reload_done['changed'] = dash_store.maybe_reload_published_if_changed(force=False)

        with mock.patch.object(pack_builder.PackBuilder, 'build', _slow_build):
            bg = threading.Thread(target=_bg_reload, daemon=True)
            bg.start()
            self.assertTrue(entered_build.wait(timeout=3.0))
            try:
                # 此时后台线程正持有 _reload_lock 打包，不应持有 dash_store.lock，并发 /api/ping 与 /api/pack 应毫秒级返回旧快照
                t0 = time.monotonic()
                st_fast_ping, fast_ping, _ = self.http_call('GET', '/api/ping')
                st_fast_pack, _, _ = self.http_call('GET', '/api/pack', cookie=viewer_cookie)
                dt = time.monotonic() - t0
                self.assertEqual(st_fast_ping, 200)
                self.assertEqual(st_fast_pack, 200)
                self.assertLess(dt, 0.2, '重载期间并发 /api/ping 与 /api/pack 不得被阻塞')
                self.assertEqual(fast_ping['publishMeta']['publishVersion'], man1['publishVersion'])
            finally:
                finish_build.set()
                bg.join(timeout=5.0)

        self.assertTrue(reload_done.get('changed'))
        _, after_ping, _ = self.http_call('GET', '/api/ping')
        self.assertEqual(after_ping['publishMeta']['publishVersion'], man2['publishVersion'])

    # =========================================================================
    # 5. P1-3: Dual-Storage Parity, clear_table, Dashboard Isolation & Log Rotation
    # =========================================================================

    def test_p1_3_clear_display_table_marks_raw_dirty_and_offline_csv_mtime_detection(self):
        store = Store(self.dir)
        store.commit_raw_to_display(mode='replace', operator='admin')
        self.assertFalse(store.has_pending_raw_commit())

        # 1) 清空 看板价格表（而 价格主表 仍有 27 行）：必须自动将 raw_dirty 置 True 并暴露 hasPendingRawCommit=True
        store.clear_table(T.DASHBOARD_PRICE_TABLE, operator='admin')
        self.assertEqual(store._get_manual_display_locks_locked(), set())
        self.assertTrue(store._is_raw_dirty_since_display_locked())
        self.assertTrue(store.has_pending_raw_commit())
        self.assertTrue(store.dashboard_publish_status()['hasPendingRawCommit'])

        # 重新收敛并手工锁一行，落盘 manual-display-locks.json (rawDirty=False)
        store.commit_raw_to_display(mode='replace', operator='admin')
        disp_r0 = dict(store.tables[T.DASHBOARD_PRICE_TABLE][0])
        store.apply(T.DASHBOARD_PRICE_TABLE, [(1, {**disp_r0, '平台成交价': '3111', '平台成交价(美元)': ''})], reason='落盘锁文件')
        self.assertTrue(os.path.isfile(store.manual_display_locks_path))
        self.assertFalse(store._is_raw_dirty_since_display_locked())

        # 2) 模拟停机期间离线替换 价格主表.csv（mtime 严格新于 看板价格表.csv 与 manual-display-locks.json）
        raw_csv_path = T.table_path(self.dir, '价格主表')
        cols, raw_rows = T.read_table(raw_csv_path)
        mate = next(r for r in raw_rows if r['型号'] == 'Mate 70')
        mate['平台成交价'] = '4899'
        mate['平台成交价(美元)'] = ''
        mate['采信'] = '是'
        T.write_table(raw_csv_path, cols, raw_rows)
        bump_ns = max(
            os.stat(T.table_path(self.dir, T.DASHBOARD_PRICE_TABLE)).st_mtime_ns,
            os.stat(store.manual_display_locks_path).st_mtime_ns,
        ) + 5_000_000
        os.utime(raw_csv_path, ns=(bump_ns, bump_ns))

        restarted = Store(self.dir)
        self.assertTrue(restarted._is_raw_dirty_since_display_locked(), '离线更新 价格主表.csv 后重启应自动标为 raw_dirty=True')
        self.assertTrue(restarted.has_pending_raw_commit())

    def test_p1_3_migrate_mysql_preserves_manual_locks_and_dashboard_mode_isolation_and_log_rotation(self):
        # 1) CSV -> MySQL -> CSV 完整保留 manual_display_locks 与 rawDirty
        store = Store(self.dir)
        store.commit_raw_to_display(mode='replace', operator='admin')
        d0 = dict(store.tables[T.DASHBOARD_PRICE_TABLE][0])
        store.apply(T.DASHBOARD_PRICE_TABLE, [(1, {**d0, '平台成交价': '2333', '平台成交价(美元)': ''})], reason='锁定行')
        r0 = next(r for r in store.tables['价格主表'] if r['型号'] == 'Mate 70')
        store.apply('价格主表', [(1, {**r0, '平台成交价': '4222', '平台成交价(美元)': '', '采信': '是'})], reason='产生rawDirty')
        expected_locks = set(store._get_manual_display_locks_locked())
        self.assertEqual(len(expected_locks), 1)
        self.assertTrue(store._is_raw_dirty_since_display_locked())

        fake_mysql = _FakeMySqlForMigration({'database': 'pl_test'})
        export_dir = os.path.join(self.dir, 'exported-csv')
        with mock.patch.object(migrate_mysql, '_require_mysql_config', return_value=fake_mysql.config), \
             mock.patch.object(migrate_mysql.S, 'MySqlStorage', side_effect=lambda *a, **kw: fake_mysql):
            with redirect_stdout(io.StringIO()):
                rc1 = migrate_mysql.cmd_csv_to_mysql(argparse.Namespace(
                    data_dir=self.dir, db_url='mysql://fake/pl_test', env_file=None,
                    no_create_db=True, force=False, no_runtime=False, also_publish=False,
                ))
                self.assertEqual(rc1, 0)
                migrated_doc = fake_mysql.load_manual_display_locks()
                self.assertIsNotNone(migrated_doc)
                self.assertEqual(set(migrated_doc['keys']), expected_locks)
                self.assertTrue(migrated_doc['rawDirty'])

                rc2 = migrate_mysql.cmd_mysql_to_csv(argparse.Namespace(
                    data_dir=export_dir, db_url='mysql://fake/pl_test', env_file=None,
                    force=False, no_runtime=False,
                ))
                self.assertEqual(rc2, 0)

        restored_csv_store = Store(export_dir)
        self.assertEqual(restored_csv_store._get_manual_display_locks_locked(), expected_locks)
        self.assertTrue(restored_csv_store._is_raw_dirty_since_display_locked())

        # 2) --mode dashboard 严禁回退读取未发布的 价格主表.csv / pl_price_main，且含坏行时绝不写 data/rejects/*.csv
        unpub_dir = os.path.join(self.dir, 'unpublished-work-only')
        write_fixture(unpub_dir)
        self.assertTrue(os.path.isfile(T.table_path(unpub_dir, '价格主表')))
        self.assertFalse(os.path.exists(T.table_path(unpub_dir, T.DASHBOARD_PRICE_TABLE)))
        dash_unpub = Store(unpub_dir, app_mode='dashboard')
        self.assertEqual(dash_unpub.tables[T.DASHBOARD_PRICE_TABLE], [])
        self.assertIsNone(dash_unpub.pack, '未发布看板价格表时 dashboard 模式绝不能折叠泄漏工作层价格主表')

        dirty_dash_dir = os.path.join(self.dir, 'dirty-dash')
        work_tbls = {t: T.load_table(self.dir, t)[1] for t in T.TABLES}
        dashboard_publish.publish_to_csv_dir(work_tbls, dirty_dash_dir, operator='seed')
        # 注入 1 条非法负价行进 看板价格表.csv，触发打包阶段 reject
        d_path = T.table_path(dirty_dash_dir, T.DASHBOARD_PRICE_TABLE)
        d_cols, d_rows = T.read_table(d_path)
        bad_row = {**d_rows[0], '行ID': 'P9999999', '周': '2026W46', '平台成交价': '-50'}
        T.write_table(d_path, d_cols, [*d_rows, bad_row])
        dash_dirty_store = Store(dirty_dash_dir, app_mode='dashboard')
        self.assertGreaterEqual(len(dash_dirty_store.last_rejects), 1)
        self.assertFalse(os.path.exists(os.path.join(dirty_dash_dir, 'rejects')), 'dashboard 只读模式不得写 data/rejects 目录')

        # 3) analytics-events.jsonl 轮转使用 T.write_tmp 唯一临时文件，绝不硬编码 .tmp
        rot_dir = os.path.join(self.dir, 'analytics-rot')
        csv_st = ST.CsvStorage(rot_dir)
        with mock.patch.object(ST.T, 'write_tmp', wraps=ST.T.write_tmp) as spy_wtmp:
            for idx in range(7):
                csv_st.append_analytics_event({'ts': f'2026-12-13T12:00:0{idx}', 'type': 'pageview'}, max_lines=5, keep_lines=3)
            self.assertGreaterEqual(spy_wtmp.call_count, 1)
        self.assertEqual(csv_st.count_analytics_events(), 4)
        self.assertFalse(os.path.exists(csv_st.analytics_path + '.tmp'))

    # =========================================================================
    # 6. P1-4: Import Validation & Referential Integrity Hardening
    # =========================================================================

    def test_p1_4_empty_template_country_case_global_replace_scope_and_dryrun_ri_parity(self):
        self.init_http_app(self.dir)
        admin_cookie = self.http_login('root_test')
        store = Srv.App.store

        # 1) 0 行空模板在 replace / replace_scope 下 dryRun 与正式导入均明确报错拦截
        PROMO_Q = urllib.parse.quote('大促表')
        empty_promo_csv = _csv_bytes(T.TABLES['大促表']['columns'], [])
        for m_mode in ('replace', 'replace_scope'):
            st_dr, dr_body, _ = self.http_call(
                'POST', f'/api/tables/{PROMO_Q}/import?mode={m_mode}&dryRun=1', empty_promo_csv, cookie=admin_cookie,
            )
            self.assertEqual(st_dr, 200)
            self.assertEqual(dr_body['summary']['error'], 1)
            st_apply, ap_body, _ = self.http_call(
                'POST', f'/api/tables/{PROMO_Q}/import?mode={m_mode}&partial=1', empty_promo_csv, cookie=admin_cookie,
            )
            self.assertEqual(st_apply, 409, ap_body)
        self.assertGreaterEqual(len(store.tables['大促表']), 1)

        # 2) 小写国家码 sa -> SA 归一化：scope_coverage、validate 与 replace_scope 均精准匹配大写 SA
        lower_promo_csv = _csv_bytes(
            T.TABLES['大促表']['columns'],
            [{'行ID': '', '国家': 'sa', '促销名': '小写国家测试大促', '开始': '2026-12-01', '结束': '2026-12-05', '关联平台': ''}],
        )
        st_lc_dr, lc_dr, _ = self.http_call(
            'POST', f'/api/tables/{PROMO_Q}/import?mode=replace_scope&dryRun=1', lower_promo_csv, cookie=admin_cookie,
        )
        self.assertEqual(st_lc_dr, 200, lc_dr)
        self.assertEqual(lc_dr['summary']['error'], 0)
        self.assertEqual(lc_dr['scopeCoverage']['fileCountries'], ['SA'])
        st_lc_imp, lc_imp, _ = self.http_call(
            'POST', f'/api/tables/{PROMO_Q}/import?mode=replace_scope', lower_promo_csv, cookie=admin_cookie,
        )
        self.assertEqual(st_lc_imp, 200, lc_imp)
        self.assertEqual([r['国家'] for r in store.tables['大促表']], ['SA'])

        # 3) 全局空国家规则（国家编码 == ''）在 replace_scope 下的精细保护与 scopeCoverage 披露
        PRES = '国家产业默认呈现'
        PRES_Q = urllib.parse.quote(PRES)
        store.write_rows(PRES, [
            {'国家编码': '', '产业': '手机', '组序': '1', '主品牌': 'HUAWEI', '主型号': 'Pura 80', '主配置1': '12+256GB'},
            {'国家编码': '', '产业': '平板', '组序': '1', '主品牌': 'HUAWEI', '主型号': "MatePad 11.5'", '主配置1': '8+256GB'},
            {'国家编码': 'SA', '产业': '手机', '组序': '1', '主品牌': 'HUAWEI', '主型号': 'Mate 70', '主配置1': '12+512GB'},
        ], reason='预置全局与沙特默认呈现')

        # 3a) 仅上传 SA 手机行：不得删除任何全局（国家编码 == ''）行，includesGlobalScope=False, globalRowsAffected=0
        sa_pres_csv = _csv_bytes(
            T.TABLES[PRES]['columns'],
            [{'行ID': '', '国家编码': 'sa', '产业': '手机', '组序': '1', '主品牌': 'HUAWEI', '主型号': 'Pura 80', '主配置1': '12+256GB'}],
        )
        st_p1, p1_body, _ = self.http_call(
            'POST', f'/api/tables/{PRES_Q}/import?mode=replace_scope', sa_pres_csv, cookie=admin_cookie,
        )
        self.assertEqual(st_p1, 200, p1_body)
        self.assertFalse(p1_body['scopeCoverage']['includesGlobalScope'])
        self.assertEqual(p1_body['scopeCoverage']['globalRowsAffected'], 0)
        global_inds_after_sa = sorted(r['产业'] for r in store.tables[PRES] if not r['国家编码'])
        self.assertEqual(global_inds_after_sa, ['平板', '手机'])

        # 3b) 显式上传 手机 全局行（国家编码 == ''）：仅替换 手机 全局行（globalRowsAffected=1），保留 平板 全局行与 SA 手机行
        global_phone_pres_csv = _csv_bytes(
            T.TABLES[PRES]['columns'],
            [{'行ID': '', '国家编码': '', '产业': '手机', '组序': '1', '主品牌': 'HUAWEI', '主型号': 'Mate 70', '主配置1': '12+512GB'}],
        )
        st_p2, p2_body, _ = self.http_call(
            'POST', f'/api/tables/{PRES_Q}/import?mode=replace_scope', global_phone_pres_csv, cookie=admin_cookie,
        )
        self.assertEqual(st_p2, 200, p2_body)
        self.assertTrue(p2_body['scopeCoverage']['includesGlobalScope'])
        self.assertEqual(p2_body['scopeCoverage']['globalRowsAffected'], 1)
        self.assertEqual(
            {(r['国家编码'], r['产业'], r['主型号']) for r in store.tables[PRES]},
            {('', '手机', 'Mate 70'), ('', '平板', "MatePad 11.5'"), ('SA', '手机', 'Pura 80')},
        )

        # 4) Dry-run 与正式提交的外键引用完整性一致性（含 mode=upsert 改码 / 改型号名！）
        COUNTRY_Q = urllib.parse.quote('国家默认平台')
        de_country_row = next(r for r in store.tables['国家默认平台'] if r['国家编码'] == 'DE')
        rename_de_csv = _csv_bytes(
            T.TABLES['国家默认平台']['columns'],
            [{**de_country_row, '国家编码': 'FR', '国家名': '法国'}],
        )
        st_ri_dr, ri_dr, _ = self.http_call(
            'POST', f'/api/tables/{COUNTRY_Q}/import?mode=upsert&dryRun=1', rename_de_csv, cookie=admin_cookie,
        )
        self.assertEqual(st_ri_dr, 200, ri_dr)
        self.assertGreaterEqual(ri_dr['summary']['error'], 1, 'upsert 改名仍在被引用的国家编码时 dryRun 必须报出引用完整性错误')
        st_ri_ap, _, _ = self.http_call(
            'POST', f'/api/tables/{COUNTRY_Q}/import?mode=upsert', rename_de_csv, cookie=admin_cookie,
        )
        self.assertEqual(st_ri_ap, 409)

        TREE_Q = urllib.parse.quote('产品树')
        pura_tree_rows = [r for r in store.tables['产品树'] if r['品牌'] == 'HUAWEI' and r['型号'] == 'Pura 80']
        rename_tree_csv = _csv_bytes(
            T.TABLES['产品树']['columns'],
            [{**r, '型号': 'Pura 80 Renamed'} for r in pura_tree_rows],
        )
        st_tr_dr, tr_dr, _ = self.http_call(
            'POST', f'/api/tables/{TREE_Q}/import?mode=upsert&dryRun=1', rename_tree_csv, cookie=admin_cookie,
        )
        self.assertEqual(st_tr_dr, 200, tr_dr)
        self.assertGreaterEqual(tr_dr['summary']['error'], 1, 'upsert 改名仍在被引用的产品树型号时 dryRun 必须报出引用完整性错误')

    # =========================================================================
    # 7. P1-5: Windows Packaging Scripts Hardening & --data-dir CLI Verification
    # =========================================================================

    def test_p1_5_packaging_scripts_config_copy_temp_smoke_and_dynamic_sibling_resolution(self):
        with open(os.path.join(SCRIPTS_DIR, 'build_server_bundle.mjs'), encoding='utf-8') as f:
            srv_bundle_js = f.read()
        with open(os.path.join(SCRIPTS_DIR, 'build_internal_split_bundles.mjs'), encoding='utf-8') as f:
            split_bundle_js = f.read()

        # 1) 两个打包脚本均同步拷贝 spec-governance.json / clean-config.json / manual-display-locks.json
        for cfg_file in ('spec-governance.json', 'clean-config.json', 'manual-display-locks.json'):
            self.assertIn(cfg_file, srv_bundle_js)
            self.assertIn(cfg_file, split_bundle_js)

        # 2) build_server_bundle.mjs 的 smokeTest 使用 mkdtempSync 隔离副本 + --data-dir
        self.assertIn("mkdtempSync(join(tmpdir(), 'pl-server-smoke-'))", srv_bundle_js)
        self.assertIn("'--data-dir', tmpDataDir", srv_bundle_js)

        # 3) build_internal_split_bundles.mjs 动态匹配 ..\PriceAgent-Dashboard* 并在存在兄弟看板目录时传 --also-publish
        self.assertIn('PriceAgent-Dashboard*', split_bundle_js)
        self.assertIn('--also-publish', split_bundle_js)

        # 4) 验证 server.py --data-dir <isolated_tmp> --rebuild CLI 真机执行不触碰默认目录
        cli_tmp = os.path.join(self.dir, 'cli-data-dir')
        write_fixture(cli_tmp)
        proc = subprocess.run(
            [sys.executable, '-X', 'utf8', os.path.join(SERVER_DIR, 'server.py'), '--data-dir', cli_tmp, '--rebuild'],
            capture_output=True,
            text=True,
            timeout=30,
        )
        self.assertEqual(proc.returncode, 0, proc.stderr or proc.stdout)
        self.assertTrue(os.path.isfile(os.path.join(cli_tmp, 'latest-pack.json')))

    # =========================================================================
    # 8. P1-6: IT Handover Schema Generator & Markdown Parity with validate.py & DDL
    # =========================================================================

    def test_p1_6_it_schema_xlsx_and_markdown_match_validate_and_dashboard_ddl(self):
        md_path = os.path.join(SERVER_DIR, 'handover', 'PriceAgent-1.0-数据表结构方案-IT交接版.md')
        with open(md_path, encoding='utf-8') as f:
            md_text = f.read()

        # Markdown 与元口径断言不依赖 openpyxl，确保 CI 纯标准库环境下同样执行
        self.assertIn('YYYYMM', md_text)
        self.assertIn('100/200/300', md_text)
        self.assertNotIn('音频版本', md_text)
        self.assertIn('处理器', md_text)
        self.assertIn('YYYYMM', gen_it.FIELD_DESC['月'])
        self.assertIn('/ 分隔', gen_it.FIELD_DESC['档位'])
        self.assertIn('处理器', gen_it.FIELD_DESC['配置2'])
        self.assertIn('音频与 IoT 须留空', gen_it.FIELD_DESC['配置1'])
        expected_ddl_stmts = ST.generate_dashboard_ddl_statements()
        for required_sys_tbl in ('pl_dashboard_publish_meta', 'pl_accounts', 'pl_analytics_events'):
            self.assertIn(required_sys_tbl, md_text)

        if openpyxl is None:
            return

        out_xlsx = os.path.join(self.dir, 'PriceAgent-1.0-IT-Schema-Test.xlsx')
        gen_it.generate_xlsx(out_xlsx)
        self.assertTrue(os.path.isfile(out_xlsx))

        wb = openpyxl.load_workbook(out_xlsx)
        self.addCleanup(wb.close)

        # 1) 时间匹配.月：YYYYMM（如 202611），绝不是 YYYY-MM
        ws_time = wb['时间匹配']
        month_desc = next(
            str(ws_time.cell(r, 6).value or '')
            for r in range(3, ws_time.max_row + 1)
            if ws_time.cell(r, 2).value == '月'
        )
        self.assertIn('YYYYMM', month_desc)
        self.assertNotIn('YYYY-MM', month_desc)

        # 2) 档位阶梯：/ 分隔（如 100/200/300），绝不是逗号分隔
        ws_tier = wb['档位阶梯']
        tier_descs = {
            ws_tier.cell(r, 2).value: str(ws_tier.cell(r, 6).value or '')
            for r in range(3, ws_tier.max_row + 1)
        }
        self.assertIn('/ 分隔', tier_descs['档位'])
        self.assertIn('100/200/300', tier_descs['分界点(美元)'])
        self.assertNotIn('逗号分隔', tier_descs['档位'])
        self.assertNotIn('逗号分隔', tier_descs['分界点(美元)'])

        # 3) 配置1~配置5 各产业口径：音频/IoT 留空，PC 配置1=RAM+ROM & 配置2=处理器，无「音频为版本形态」错误描述
        ws_price = wb['看板价格表']
        cfg_descs = {
            ws_price.cell(r, 2).value: str(ws_price.cell(r, 6).value or '')
            for r in range(3, ws_price.max_row + 1)
        }
        self.assertIn('RAM+ROM', cfg_descs['配置1'])
        self.assertIn('音频与 IoT 须留空', cfg_descs['配置1'])
        self.assertNotIn('音频为版本形态', cfg_descs['配置1'])
        self.assertIn('处理器', cfg_descs['配置2'])
        self.assertIn('特殊颜色', cfg_descs['配置5'])

        # 4) Sheet 13 MySQL建表DDL 完整包含 pl_accounts 与 pl_analytics_events（共 13 张表对齐 generate_dashboard_ddl_statements）
        ws_ddl = wb['MySQL建表DDL']
        ddl_phys_tables = [ws_ddl.cell(r, 2).value for r in range(2, ws_ddl.max_row + 1) if ws_ddl.cell(r, 2).value]
        self.assertEqual(len(ddl_phys_tables), len(expected_ddl_stmts))
        for required_sys_tbl in ('pl_dashboard_publish_meta', 'pl_accounts', 'pl_analytics_events'):
            self.assertIn(required_sys_tbl, ddl_phys_tables)


if __name__ == '__main__':
    unittest.main()
