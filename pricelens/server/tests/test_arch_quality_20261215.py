"""架构健壮性与代码质量加固回归测试（2026-12-15，零功能/交互变更）。

覆盖项：
1. [P0-1] 极端有限浮点数除法溢出（inf / 0.0）、维特比 DP log(0)/round(inf) 守卫与严格 RFC-8259 JSON（allow_nan=False）
2. [P0-2] xlsx_io UTF-16/UTF-32/NUL 交错 XML DOCTYPE/ENTITY 拦截、EntityDeclHandler 与 XFD 稀疏列内存槽位封顶
3. [P0-3] port_guard Windows 11 PowerShell UTF-8 输出编码与 taskkill 异常防御
4. [P1-1] Store.dashboard_publish_status 与 refresh_dashboard_if_published 并发锁快照无竞态
5. [P1-2] MySqlStorage 事务透传 KeyboardInterrupt / SystemExit（不误包为 TableCommitError）
6. [P1-3] CSV / MySQL 双引擎对等（replace_clean_log 截断、commit_dashboard_tables 保留 0、save_raw_aliases 异常一致、Analytics 消除冗余 COUNT(*)）
7. [P1-4/P1-5] Windows PermissionError 原子替换重试、失败 .tmp 清理、normcase 路径护栏与子进程句柄回收（零 ResourceWarning）
8. [P2-1/2/3 & P3] 超深 JSON 嵌套回 400、非数字 PRICLENS_PORT 安全导入、Auth 超长/非字符串口令防 DoS 限流、划线价解析口径统一与跨模块辅助函数去重
"""
import http.client
import importlib.util
import io
import json
import math
import os
import shutil
import subprocess
import sys
import tempfile
import threading
import unittest
from unittest import mock

HERE = os.path.dirname(os.path.abspath(__file__))
SERVER = os.path.dirname(HERE)
SCRIPTS = os.path.join(os.path.dirname(SERVER), 'scripts')
MYSQL_TOOLS = os.path.join(SERVER, 'mysql_tools')
for _p in (HERE, SERVER, MYSQL_TOOLS, SCRIPTS):
    if _p not in sys.path:
        sys.path.insert(0, _p)

import analytics as AN  # noqa: E402
import auth as A  # noqa: E402
import bootstrap_mysql as BM  # noqa: E402
import build_static_pack as BSP  # noqa: E402
import init_benchmarks_and_defaults as IBD  # noqa: E402
import pack_builder as PB  # noqa: E402
import port_guard as PG  # noqa: E402
import spec_governance as SG  # noqa: E402
import storage as ST  # noqa: E402
import tables as T  # noqa: E402
import taxonomy_governance as TG  # noqa: E402
import validate as V  # noqa: E402
import xlsx_io  # noqa: E402
from store import Store  # noqa: E402
from test_audit_20261204_store import make_xlsx, sheet, str_cells  # noqa: E402
from test_audit_20261204_xlsx_pack import hyperlinks_xml, rels_part, sheet_r  # noqa: E402
from test_data_service import free_port, price_row, seed_accounts, write_fixture  # noqa: E402
from test_mysql_storage import _FakeConn  # noqa: E402


def _load_server_module():
    existing = sys.modules.get('server')
    if existing is not None and hasattr(existing, 'Handler'):
        return existing
    spec = importlib.util.spec_from_file_location('pricelens_server_mod', os.path.join(SERVER, 'server.py'))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


S = _load_server_module()


class P0FloatOverflowAndJsonHardeningTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp(prefix='pl_arch_p0_float_')
        write_fixture(self.dir)

    def tearDown(self):
        shutil.rmtree(self.dir, ignore_errors=True)

    def test_validate_and_autofill_reject_float_division_overflow(self):
        loaded = {t: T.load_table(self.dir, t)[1] for t in T.TABLES}
        catalogs = V.build_catalogs(loaded)
        row = price_row(
            '', '2026W48', '2026-11-25', 'SA', '手机', 'HUAWEI', 'Pura 80',
            '1e300', fx='1e-20', c1='12+256GB', batch='9',
        )
        row['平台成交价(美元)'] = '999.00'
        res = V.validate_price_row(row, 2, catalogs, {}, {})
        self.assertEqual(res['status'], 'error')
        self.assertTrue(any('数值溢出' in r for r in res['reasons']), res['reasons'])

        # autofill_price_row 绝不能写入字面量 'inf'
        row_blank_usd = {**row, '平台成交价(美元)': '', '平台划线价': '1e300', '平台划线价(美元)': ''}
        filled = V.autofill_price_row(row_blank_usd, catalogs)
        self.assertEqual(filled.get('平台成交价(美元)'), '')
        self.assertEqual(filled.get('平台划线价(美元)'), '')

    def test_pack_builder_and_init_scripts_guard_non_finite_and_underflow(self):
        self.assertIsNone(PB.jr10(float('inf')))
        self.assertIsNone(PB.jr10(float('-inf')))
        self.assertIsNone(PB.jr10(float('nan')))
        self.assertIsNone(PB.jr10(1.79e308))
        self.assertEqual(PB.jr10(499.96), 500.0)

        loaded = {t: T.load_table(self.dir, t)[1] for t in T.TABLES}
        r_over = price_row('P0099001', '2026W48', '2026-11-25', 'SA', '手机', 'HUAWEI', 'Pura 80', '1e300', fx='1e-20', c1='12+256GB', batch='8')
        r_over['平台划线价'] = '1e-20'
        r_under = price_row('P0099002', '2026W48', '2026-11-25', 'SA', '手机', 'HUAWEI', 'Pura 80', '1e-310', fx='1e30', c1='12+256GB', batch='9')
        loaded['价格主表'] = [*loaded['价格主表'], r_over, r_under]

        clean_rows, _stats = PB.pick_dashboard_price_rows(loaded['价格主表'])
        self.assertTrue(all(r['行ID'] not in ('P0099001', 'P0099002') for r in clean_rows))

        pack = PB.PackBuilder().build(loaded)
        wire_raw, _ = Store._encode_wire_pack(pack)
        # 严格禁止任何 NaN / Infinity 进入线上 JSON
        parsed = json.loads(
            wire_raw.decode('utf-8'),
            parse_constant=lambda c: (_ for _ in ()).throw(ValueError(f'non-RFC8259 token: {c}')),
        )
        self.assertEqual(parsed['kind'], 'pricelens-data-pack')

        # init_benchmarks_and_defaults 同样跳过溢出/下溢行，不污染中位数
        idx = PB.Index(loaded['产品树'], loaded['价格主表'])
        avail = IBD._build_availability(loaded['价格主表'], idx)
        for med_val in avail['unit_med'].values():
            self.assertTrue(math.isfinite(med_val) and med_val > 0)
        pres_rows, _ = IBD.build_default_presentation_rows(
            loaded['国家默认平台'], loaded['价格主表'], loaded['对标表'], idx, avail, {},
        )
        self.assertGreater(len(pres_rows), 0)

    def test_send_json_and_wire_pack_enforce_allow_nan_false(self):
        with self.assertRaises(ValueError):
            Store._encode_wire_pack({'bad': float('nan')})
        h = S.Handler.__new__(S.Handler)
        with self.assertRaises(ValueError):
            h._send_json({'bad': float('inf')})

    def test_viterbi_solvers_handle_extreme_price_ratios_without_math_error(self):
        _, prows = T.load_table(self.dir, '价格主表')
        prows.extend([
            {**price_row('P0099101', '2026W46', '2026-11-11', 'SA', '手机', 'HUAWEI', 'Pura 80', '1e300', fx='3.75', c1='12+256GB', batch='1'), '颜色': 'Black', '店铺': 'S1'},
            {**price_row('P0099102', '2026W46', '2026-11-11', 'SA', '手机', 'HUAWEI', 'Pura 80', '3000', fx='3.75', c1='12+256GB', batch='2'), '颜色': 'Gold', '店铺': 'S2'},
            {**price_row('P0099103', '2026W47', '2026-11-18', 'SA', '手机', 'HUAWEI', 'Pura 80', '1e-20', fx='3.75', c1='12+256GB', batch='1'), '颜色': 'Black', '店铺': 'S1'},
            {**price_row('P0099104', '2026W47', '2026-11-18', 'SA', '手机', 'HUAWEI', 'Pura 80', '1e300', fx='3.75', c1='12+256GB', batch='3'), '颜色': 'White', '店铺': 'S3'},
        ])
        T.save_table(self.dir, '价格主表', T.TABLES['价格主表']['columns'], prows)
        store = Store(self.dir)
        q_spread = store.adjudication_queue(queue='spread')
        self.assertGreaterEqual(q_spread['total'], 1)
        prods = store.adjudication_products()
        self.assertGreaterEqual(prods['total'], 1)
        detail = store.adjudication_product_detail(prods['items'][0]['seriesId'])
        self.assertIn('tracks', detail)


class P0XlsxSecurityAndSparseMemoryTest(unittest.TestCase):
    def test_utf16_and_utf32_doctype_and_entity_blocked_across_tiny_chunks(self):
        xml_doctype = '<?xml version="1.0"?><!DOCTYPE foo [<!ENTITY xxe "boom">]><worksheet/>'
        xml_entity_only = '<?xml version="1.0"?><worksheet><!entity lol "lol"/></worksheet>'
        for enc in ('utf-16', 'utf-16-le', 'utf-16-be', 'utf-32', 'utf-32-le', 'utf-32-be'):
            for sample in (xml_doctype, xml_entity_only):
                raw = sample.encode(enc)
                # 逐 5 字节极小分块读取，验证跨块边界 NUL 交错检测
                reader = xlsx_io._CappedReader(io.BytesIO(raw), len(raw) + 1024)
                buf = bytearray(5)
                with self.assertRaises(xlsx_io.XlsxError, msg=f'failed to block {enc}'):
                    while reader.readinto(buf):
                        pass

        # 完整 zip 包内 UTF-16 sheet1.xml 含 DOCTYPE 同样抛 XlsxError
        buf_zip = io.BytesIO()
        import zipfile
        with zipfile.ZipFile(buf_zip, 'w', zipfile.ZIP_DEFLATED) as zf:
            zf.writestr('[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>')
            zf.writestr('_rels/.rels', '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"/>')
            zf.writestr(
                'xl/workbook.xml',
                '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" '
                'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
                '<sheets><sheet name="S1" sheetId="1" r:id="rId1"/></sheets></workbook>',
            )
            zf.writestr(
                'xl/_rels/workbook.xml.rels',
                '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
                '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>'
                '</Relationships>',
            )
            zf.writestr('xl/worksheets/sheet1.xml', xml_doctype.encode('utf-16'))
        with self.assertRaises(xlsx_io.XlsxError):
            xlsx_io.read_xlsx_rows(buf_zip.getvalue())

    def test_safe_xml_parser_attaches_expat_handlers_when_exposed(self):
        class _FakeExpat:
            EntityDeclHandler = None
            StartDoctypeDeclHandler = None

        class _FakeParser:
            def __init__(self):
                self.parser = _FakeExpat()

        with mock.patch.object(xlsx_io.ET, 'XMLParser', _FakeParser):
            p = xlsx_io._safe_xml_parser()
            self.assertIsNotNone(p.parser.EntityDeclHandler)
            self.assertIsNotNone(p.parser.StartDoctypeDeclHandler)
            with self.assertRaises(xlsx_io.XlsxError):
                p.parser.EntityDeclHandler('a', False, 'b', None, None, None, None)

    def test_sparse_empty_style_xfd_cells_do_not_inflate_grid_and_preserve_hrefs(self):
        xml = sheet_r(
            '<row r="1">'
            '<c r="A1" t="inlineStr"><is><t>促销名</t></is></c>'
            '<c r="B1" t="inlineStr"><is><t>链接</t></is></c>'
            '<c r="XFD1" s="1"/>'
            '</row>'
            '<row r="2">'
            '<c r="A2" t="inlineStr"><is><t>斋月大促</t></is></c>'
            '<c r="B2" s="1"/>'
            '<c r="XFD2" s="1"/>'
            '</row>',
            tail=hyperlinks_xml([('B2', 'rId1')]),
        )
        data = make_xlsx(xml, {'xl/worksheets/_rels/sheet1.xml.rels': rels_part({'rId1': 'https://example.com/ramadan'})})
        with xlsx_io._Reader(data) as rd:
            grid, _ = rd.sheet('xl/worksheets/sheet1.xml', [], {'rId1': 'https://example.com/ramadan'})
        # XFD 空样式格绝不能把单行列表撑到 16,384 长度
        self.assertLessEqual(len(grid[0][1]), 2)
        self.assertLessEqual(len(grid[1][1]), 2)

        cols, rows, hrefs = xlsx_io.read_xlsx_rows(data)
        self.assertEqual(cols, ['促销名', '链接'])
        self.assertEqual(rows, [(2, {'促销名': '斋月大促', '链接': ''})])
        self.assertEqual(hrefs, {2: {'链接': 'https://example.com/ramadan'}})

    def test_sparse_non_empty_xfd_amplification_capped_by_max_cell_slots(self):
        # 2,100 行 × 16,384 列槽位 = 34,406,400 > 默认 MAX_CELL_SLOTS (32,000,000)，必须在几毫秒内拒绝
        sparse_rows = ['<row r="1"><c r="A1" t="inlineStr"><is><t>促销名</t></is></c></row>']
        for r in range(2, 2105):
            sparse_rows.append(f'<row r="{r}"><c r="XFD{r}"><v>1</v></c></row>')
        data = make_xlsx(sheet(''.join(sparse_rows)))
        with self.assertRaises(xlsx_io.XlsxError) as ctx:
            xlsx_io.read_xlsx_rows(data)
        self.assertIn('内存安全上限', str(ctx.exception))


class P0PortGuardAndP1ConcurrencyTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp(prefix='pl_arch_p1_conc_')
        write_fixture(self.dir)

    def tearDown(self):
        shutil.rmtree(self.dir, ignore_errors=True)

    def test_port_guard_win11_powershell_utf8_encoding_and_taskkill_guard(self):
        recorded_cmds = []

        def fake_run(cmd, **kwargs):
            recorded_cmds.append((cmd, kwargs))
            if cmd[0] == 'wmic':
                raise FileNotFoundError('wmic removed on Win11 24H2')
            res = mock.MagicMock()
            res.stdout = '"D:\\价格看板 2026\\PriceLens-Server\\python\\python.exe" -X utf8 server.py --lan\r\n'
            return res

        with mock.patch.object(PG.os, 'name', 'nt'), \
             mock.patch.object(PG.shutil, 'which', side_effect=lambda b: 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe' if b == 'powershell' else None), \
             mock.patch.object(PG.subprocess, 'run', side_effect=fake_run):
            cmdline, _ = PG.get_process_cmdline(4321)

        self.assertIn('价格看板 2026', cmdline)
        ps_call, ps_kw = recorded_cmds[-1]
        self.assertEqual(ps_kw.get('encoding'), 'utf-8')
        self.assertIn('[Console]::OutputEncoding = [System.Text.Encoding]::UTF8;', ps_call[-1])
        parsed = PG.parse_pricelens_cmdline(cmdline)
        self.assertTrue(parsed['is_pricelens'])
        self.assertEqual(parsed['deploy_dir'], 'D:\\价格看板 2026\\PriceLens-Server')

        # stop_process_pid 在 Windows 下遇到 taskkill 超时或 OSError 不抛未捕获异常
        alive_seq = iter([True, True, False, False])
        with mock.patch.object(PG.os, 'name', 'nt'), \
             mock.patch.object(PG, 'pid_alive', side_effect=lambda _p: next(alive_seq, False)), \
             mock.patch.object(PG.subprocess, 'run', side_effect=subprocess.TimeoutExpired(cmd='taskkill', timeout=10)):
            self.assertTrue(PG.stop_process_pid(9876, timeout=0.5))

    def test_store_publish_status_and_refresh_concurrent_no_race(self):
        store = Store(self.dir)
        initial_meta = dict(store._publish_meta or {'publishVersion': 'v1', 'workTablesVersion': store.work_publish_version()})
        errors = []
        stop_evt = threading.Event()

        def mutator():
            try:
                while not stop_evt.is_set():
                    with store.lock:
                        store._clear_published_pack_locked()
                    with store.lock:
                        store._set_published_pack_locked(store.pack, initial_meta)
            except BaseException as e:  # noqa: BLE001
                errors.append(e)

        def reader():
            try:
                for _ in range(80):
                    st = store.dashboard_publish_status()
                    self.assertIn('hasUnpublishedChanges', st)
                    store.refresh_dashboard_if_published(force=False)
            except BaseException as e:  # noqa: BLE001
                errors.append(e)

        t_mut = threading.Thread(target=mutator, daemon=True)
        readers = [threading.Thread(target=reader, daemon=True) for _ in range(3)]
        t_mut.start()
        for t in readers:
            t.start()
        for t in readers:
            t.join(timeout=10)
        stop_evt.set()
        t_mut.join(timeout=5)
        self.assertEqual(errors, [])


class P1StorageParityAndBaseExceptionTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp(prefix='pl_arch_p1_storage_')

    def tearDown(self):
        shutil.rmtree(self.dir, ignore_errors=True)

    def _make_fake_mysql(self, conn=None):
        ms = ST.MySqlStorage(
            {'host': '127.0.0.1', 'port': 3306, 'user': 'root', 'password': '', 'database': 'tdb'},
            data_dir=self.dir,
            ensure_schema_on_init=False,
        )
        ms._schema_ready = True
        ms._dashboard_schema_ready = True
        ms._conn = conn or _FakeConn()
        return ms

    def test_mysql_commit_reraises_keyboard_interrupt_and_system_exit(self):
        for exc_cls in (KeyboardInterrupt, SystemExit):
            for method_name, call_fn in (
                ('commit_tables', lambda m: m.commit_tables({'大促表': (T.TABLES['大促表']['columns'], [])})),
                ('commit_dashboard_tables', lambda m: m.commit_dashboard_tables({}, {'publishVersion': 'v1'})),
                ('clear_dashboard_tables', lambda m: m.clear_dashboard_tables()),
            ):
                conn = _FakeConn()
                ms = self._make_fake_mysql(conn)
                with mock.patch.object(conn, 'commit', side_effect=exc_cls('stop')):
                    with self.assertRaises(exc_cls, msg=f'{method_name} swallowed {exc_cls.__name__}'):
                        call_fn(ms)
                self.assertGreaterEqual(conn.rollbacks, 1)

    def test_mysql_replace_clean_log_truncates_and_commit_dashboard_preserves_zero(self):
        conn = _FakeConn()
        ms = self._make_fake_mysql(conn)
        ms.replace_clean_log([{
            '时间': 'T' * 50,
            '操作者': 'U' * 90,
            '问题ID': 'I' * 200,
            '类型': 'K' * 90,
            '动作': 'A' * 50,
            '行ID': 'R' * 50,
            '改动': 'detail',
            '备注': 'note',
        }])
        insert_calls = [(sql, params) for sql, params in conn.executed if 'INSERT INTO `pl_clean_log`' in sql]
        self.assertEqual(len(insert_calls), 1)
        row_tuple = insert_calls[0][1][0]
        self.assertEqual([len(x) for x in row_tuple[:6]], [32, 64, 128, 64, 32, 32])

        conn2 = _FakeConn()
        ms2 = self._make_fake_mysql(conn2)
        dash_row = {c: '' for c in T.DASHBOARD_PRICE_COLUMNS}
        dash_row.update({'行ID': 'P0000001', '周': '2026W48', '折扣率': 0, '平台成交价': 2999})
        ms2.commit_dashboard_tables({T.DASHBOARD_PRICE_TABLE: [dash_row]}, {'publishVersion': 'v1'})
        price_inserts = [params for sql, params in conn2.executed if 'INSERT INTO `pl_dashboard_price`' in sql]
        self.assertEqual(len(price_inserts), 1)
        cols = [cn for cn, _, _ in ST.MYSQL_DASHBOARD_TABLE_MAP[T.DASHBOARD_PRICE_TABLE]['columns']]
        dd_idx = cols.index('折扣率')
        self.assertEqual(price_inserts[0][0][dd_idx], '0')

    def test_csv_raw_aliases_error_propagation_and_analytics_no_double_count_query(self):
        csv_st = ST.CsvStorage(self.dir)
        with mock.patch.object(ST.T, 'replace_file_atomic', side_effect=OSError('disk full')):
            with self.assertRaises(OSError):
                csv_st.save_raw_aliases({'a': 'b'})
        tmp_leftovers = [f for f in os.listdir(self.dir) if f.endswith('.tmp')]
        self.assertEqual(tmp_leftovers, [])

        # 损坏 JSON 返回 None，与 MySqlStorage._kv_get 一致
        with open(csv_st.raw_aliases_path, 'w', encoding='utf-8') as f:
            f.write('{corrupt-json')
        self.assertIsNone(csv_st.load_raw_aliases())

        # MySQL Analytics 写入：初始化 COUNT(*) 1 次后，未超限常规写入不再每次重复 SELECT COUNT(*)
        conn = _FakeConn()
        ms = self._make_fake_mysql(conn)
        an = AN.Analytics(self.dir, storage=ms)
        conn.executed.clear()
        for i in range(5):
            an.record({'type': 'pageview', 'user': f'u{i}', 'role': 'viewer', 'ip': '127.0.0.1', 'page': 'dashboard'})
        count_queries = [sql for sql, _ in conn.executed if 'SELECT COUNT(*) FROM `pl_analytics_events`' in sql]
        self.assertEqual(len(count_queries), 0, f'常规未超限写入不应触发冗余 COUNT(*): {count_queries}')


class P1AtomicWriteWindowsAndP2InputHardeningTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp(prefix='pl_arch_p2_')

    def tearDown(self):
        shutil.rmtree(self.dir, ignore_errors=True)

    def test_bootstrap_atomic_write_windows_retry_tmp_cleanup_and_normcase(self):
        target = os.path.join(self.dir, 'mysql-config.env')
        orig_replace = os.replace
        calls = {'n': 0}

        def flaky_replace(src, dst):
            calls['n'] += 1
            if calls['n'] < 3:
                raise PermissionError(13, 'WinError 32 simulated sharing violation')
            return orig_replace(src, dst)

        with mock.patch.object(BM.os, 'name', 'nt'), \
             mock.patch.object(BM.os, 'replace', side_effect=flaky_replace), \
             mock.patch.object(BM.time, 'sleep'):
            BM._atomic_write_bytes(target, b'PRICLENS_PORT=8321\r\n')
        self.assertEqual(calls['n'], 3)
        with open(target, 'rb') as f:
            self.assertEqual(f.read(), b'PRICLENS_PORT=8321\r\n')

        # 永久失败时必须清理 .tmp，不留垃圾文件
        with mock.patch.object(BM.os, 'name', 'nt'), \
             mock.patch.object(BM.os, 'replace', side_effect=PermissionError('locked')), \
             mock.patch.object(BM.time, 'sleep'):
            with self.assertRaises(PermissionError):
                BM._atomic_write_bytes(os.path.join(self.dir, 'fail.env'), b'data')
        self.assertEqual([n for n in os.listdir(self.dir) if n.endswith('.tmp')], [])

        # normcase 大小写不敏感前缀识别（模拟 Windows 盘符/目录大小写差异）
        rt = os.path.join(self.dir, 'MySQL-Runtime')
        os.makedirs(os.path.join(rt, 'bin'), exist_ok=True)
        os.makedirs(os.path.join(rt, 'share', 'english'), exist_ok=True)
        with open(os.path.join(rt, 'share', 'english', 'errmsg.sys'), 'wb') as f:
            f.write(b'msg')
        mixed_case_mysqld = os.path.join(self.dir, 'mysql-runtime', 'BIN', 'mysqld.exe')
        with mock.patch.object(BM.os.path, 'normcase', side_effect=lambda p: str(p).lower()):
            ini_path, _, _ = BM.write_my_ini(rt, 3307, mysqld_bin=mixed_case_mysqld)
        with open(ini_path, encoding='utf-8') as f:
            self.assertIn('basedir=', f.read())

        # acquire_pid_lock / build_static_pack.write 失败时均清理 .tmp
        pid_dir = os.path.join(self.dir, 'pid-data')
        with mock.patch.object(S, 'replace_file_atomic', side_effect=OSError('denied')):
            with self.assertRaises(OSError):
                S.acquire_pid_lock(pid_dir, 8321)
        self.assertEqual([n for n in os.listdir(pid_dir) if n.endswith('.tmp')], [])

        bsp_dir = os.path.join(self.dir, 'bsp-out')
        with mock.patch.object(BSP, 'replace_file_atomic', side_effect=OSError('denied')):
            with self.assertRaises(OSError):
                BSP.write(os.path.join(bsp_dir, 'meta.json'), '{}')
        self.assertEqual([n for n in os.listdir(bsp_dir) if n.endswith('.tmp')], [])

        # cmd_run 真实子进程（managed=True + --open-browser）：退出后完整回收 browser_proc 与 watchdog_proc，零 ResourceWarning
        run_root = os.path.join(self.dir, 'cmd-run-reap')
        os.makedirs(run_root, exist_ok=True)
        with open(os.path.join(run_root, '_open_browser_when_ready.py'), 'w', encoding='utf-8') as f:
            f.write('import time\ntime.sleep(10)\n')
        with open(os.path.join(run_root, 'server.py'), 'w', encoding='utf-8') as f:
            f.write('import sys\nsys.exit(0)\n')
        env_p = os.path.join(run_root, 'mysql-config.env')
        BM.write_mysql_config_env(env_p, port=3307, password='TestPassword123', managed=True)
        args = BM.build_parser().parse_args([
            'run', '--root', run_root, '--env-file', env_p, '--open-browser', '--', '--env-file', env_p,
        ])
        with mock.patch.object(BM, 'resolve_web_port_conflict', return_value={'action': 'continue', 'port': 18321, 'switched': False, 'exit_code': 0}), \
             mock.patch.object(BM, 'ensure_mysql', return_value={'managed': True, 'port': 3307}), \
             mock.patch.object(BM, 'stop_bundled_mysql', return_value=True):
            rc = BM.cmd_run(args)
        self.assertEqual(rc, 0)

    def test_auth_login_rejects_oversized_and_non_string_passwords_with_rate_limit(self):
        mgr = A.Auth(self.dir)
        # 非字符串口令与超长（50 KB）口令均不跑大负载 PBKDF2，且正常计入失败次数触发 429
        with mock.patch.object(A, '_hash', wraps=A._hash) as spy_hash:
            self.assertIsNone(mgr.login('admin', ['not-a-str'], ip='10.9.9.1'))
            self.assertIsNone(mgr.login('admin', 123, ip='10.9.9.1'))
            self.assertIsNone(mgr.login('admin', 'x' * 50_000, ip='10.9.9.1'))
            for call in spy_hash.call_args_list:
                self.assertLessEqual(len(call.args[0]), A.MAX_PASSWORD_LEN)

        for _ in range(A.RATE_LIMIT_MAX_FAILS - 3):
            self.assertIsNone(mgr.login('admin', 'x' * 2048, ip='10.9.9.1'))
        with self.assertRaises(A.AuthError) as ctx:
            mgr.login('admin', '123', ip='10.9.9.1')
        self.assertEqual(ctx.exception.status, 429)

        with self.assertRaises(ValueError):
            mgr.create_user('longpw_user', 'a' * (A.MAX_PASSWORD_LEN + 1), 'viewer')

    def test_deep_json_returns_400_and_non_numeric_port_env_imports_safely(self):
        # 1) PRICLENS_PORT 非数字或越界时 import server 不崩溃（回退 8321），_parse_args 仍显式报错
        for bad_port in ('not_a_port', '99999', '-1'):
            proc = subprocess.run(
                [sys.executable, '-X', 'utf8', '-c', 'import server; print(server.PORT)'],
                cwd=SERVER,
                env={**os.environ, 'PRICLENS_PORT': bad_port},
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(proc.returncode, 0, proc.stderr)
            self.assertEqual(proc.stdout.strip(), '8321')

        with mock.patch.dict(os.environ, {'PRICLENS_PORT': 'not_a_port'}):
            with self.assertRaises(ValueError):
                S._parse_args([])

        # 2) 超深嵌套 JSON 请求体返回 HTTP 400（而非 RecursionError 500）
        http_dir = os.path.join(self.dir, 'http-data')
        write_fixture(http_dir)
        seed_accounts(http_dir, (('admin', 'admin'),))
        port = free_port()
        S.App.init(http_dir, host='127.0.0.1', port=port)
        srv = S._make_server(('127.0.0.1', port))
        th = threading.Thread(target=srv.serve_forever, daemon=True)
        th.start()
        try:
            deep_json = ('{"a":' * 1500) + '1' + ('}' * 1500)
            conn = http.client.HTTPConnection('127.0.0.1', port, timeout=5)
            conn.request('POST', '/api/auth/login', deep_json.encode('utf-8'), {'Content-Type': 'application/json'})
            resp = conn.getresponse()
            body = json.loads(resp.read().decode('utf-8'))
            conn.close()
            self.assertEqual(resp.status, 400, body)
            self.assertIn('嵌套', body.get('error', ''))
        finally:
            srv.shutdown()
            srv.server_close()

    def test_rrp_parse_parity_and_helper_deduplication(self):
        # Store.adjudication_product_detail 划线价解析拒绝 Python 下划线数字 '3_500'（与 V.parse_float 一致）
        fix_dir = os.path.join(self.dir, 'rrp-parity')
        write_fixture(fix_dir)
        _, prows = T.load_table(fix_dir, '价格主表')
        prows[0]['平台划线价'] = '3_500'
        T.save_table(fix_dir, '价格主表', T.TABLES['价格主表']['columns'], prows)
        store = Store(fix_dir)
        prods = store.adjudication_products()
        if prods['items']:
            det = store.adjudication_product_detail(prods['items'][0]['seriesId'])
            for tr in det['tracks']:
                for cell in tr['cells'].values():
                    if cell['rowId'] == prows[0]['行ID']:
                        self.assertIsNone(cell['rrp'])

        # 辅助函数跨模块去重绑定核对
        self.assertIs(S._pid_alive, PG.pid_alive)
        self.assertIs(BM.is_port_listening, PG.is_port_listening)
        self.assertIs(BM.is_port_in_use, PG.is_port_in_use)
        self.assertIs(BM._parse_windows_netstat_pids, PG.parse_windows_netstat_pids)
        self.assertIs(BM._parse_lsof_pids, PG.parse_lsof_pids)
        self.assertIs(BM.find_port_occupants, PG.find_port_occupants)
        self.assertIs(TG._to_float, SG._to_float)
        self.assertIs(TG._usd_of, SG._usd_of)
        self.assertIs(TG._week_num, SG._week_num)
        self.assertIs(TG._rows_differ, SG._rows_differ)


if __name__ == '__main__':
    unittest.main()
