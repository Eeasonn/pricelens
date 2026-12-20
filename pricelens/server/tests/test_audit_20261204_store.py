"""审计 2026-12-04（F-server-build.md 第 1–8 节）修复的回归测试 · 数据服务 store.py / tables.py。
覆盖：F-02 F-03 F-05 F-06 F-07 F-08 F-09 F-10 F-12 F-13 F-14 F-18 F-19 F-23 F-25 F-29 F-33。
全部在临时目录造小表，不读真实 server/data。
运行：cd pricelens && python3 -X utf8 -m unittest discover -s server/tests
"""
import contextlib
import csv
import errno
import io
import json
import os
import shutil
import stat
import sys
import threading
import zipfile
from unittest import mock

import unittest

SERVER = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, SERVER)

import tables as T  # noqa: E402
import validate as V  # noqa: E402
import xlsx_io  # noqa: E402
from store import DEFAULT_CLEAN, Store, WriteFailed, WriteRejected  # noqa: E402
from test_data_service import PRICE_COLS, TempDataTest, fixture_tables, price_row, read_bytes  # noqa: E402

MAIN_NS = xlsx_io.NS[1:-1]


def make_xlsx(sheet_xml, extra=None):
    """最小 xlsx（zip）：第一个页签 = xl/worksheets/sheet1.xml；extra = 追加 / 覆盖的部件。"""
    files = {
        '[Content_Types].xml': ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
                                '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
                                '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
                                '<Default Extension="xml" ContentType="application/xml"/>'
                                '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
                                '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'
                                '</Types>'),
        '_rels/.rels': ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
                        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
                        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>'
                        '</Relationships>'),
        'xl/workbook.xml': ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
                            f'<workbook xmlns="{MAIN_NS}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
                            '<sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>'),
        'xl/_rels/workbook.xml.rels': ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
                                      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
                                      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>'
                                      '</Relationships>'),
        'xl/worksheets/sheet1.xml': sheet_xml,
    }
    files.update(extra or {})
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, 'w', zipfile.ZIP_DEFLATED) as zf:
        for name, text in files.items():
            zf.writestr(name, text.encode('utf-8'))
    return buf.getvalue()


def sheet(rows_xml, tail=''):
    return f'<worksheet xmlns="{MAIN_NS}"><sheetData>{rows_xml}</sheetData>{tail}</worksheet>'


def text_cell(ref, value):
    return f'<c r="{ref}" t="inlineStr"><is><t>{value}</t></is></c>'


def str_cells(row_no, values, start=0):
    """一行文本单元格；values 里的 None = 空单元格。"""
    out = []
    for i, v in enumerate(values):
        if v is not None:
            out.append(text_cell(f'{xlsx_io.col_name(start + i)}{row_no}', v))
    return f'<row r="{row_no}">{"".join(out)}</row>'


def csv_bytes(lines):
    buf = io.StringIO()
    w = csv.writer(buf, lineterminator='\n')
    for line in lines:
        if isinstance(line, (list, tuple)):
            w.writerow(line)
        else:
            buf.write('\n')  # 空行
    return buf.getvalue().encode('utf-8-sig')


def leftover_tmp(data_dir):
    out = []
    for root in (os.path.join(data_dir, 'tables'), data_dir):
        if os.path.isdir(root):
            out += [os.path.join(root, f) for f in os.listdir(root) if f.endswith('.tmp')]
    return out


def by_id(store, table='价格主表'):
    return {r['行ID']: r for r in store.tables[table]}


def new_price_row(**kw):
    """合法的新价格行（2026W49，夹具里没有这一周）。"""
    r = price_row('', '2026W49', '2026-12-02', 'SA', '手机', 'HUAWEI', 'Pura 80', 3000, c1='12+256GB')
    r.update(kw)
    return r


def conflict_pair():
    """两条都能过校验的平板行，配置5 写法不同（模拟触发打包异常测试）。"""
    base = next(r for r in fixture_tables()['价格主表'] if r['型号'] == "MatePad 11.5'" and r['配置3'] == '')
    a = dict(base, 行ID='', 版本='1', 配置5='A-B')
    b = dict(base, 行ID='', 版本='2', 配置5='A B', 平台成交价='1250', **{'平台成交价(美元)': '333.33'})
    return a, b


# ---------------- tables.py ----------------

class TablesAuditTest(TempDataTest):
    def test_write_table_fsyncs_and_file_stays_0644(self):
        """F-03：写完 flush + fsync 再 os.replace；表文件权限 0644（此前 mkstemp 留下 0600）。"""
        path = T.table_path(self.dir, '大促表')
        cols, rows = T.read_table(path)
        os.chmod(path, 0o600)
        seen = []
        real_fsync = os.fsync

        def spy(fd):
            seen.append(fd)
            real_fsync(fd)

        with mock.patch('os.fsync', spy):
            T.write_table(path, cols, rows)
        self.assertEqual(len(seen), 1)
        self.assertEqual(stat.S_IMODE(os.stat(path).st_mode), 0o644)
        self.assertTrue(T.roundtrip_lossless(path))
        for name in T.TABLES:  # 夹具是 save_table 写的：全部 0644
            self.assertEqual(stat.S_IMODE(os.stat(T.table_path(self.dir, name)).st_mode), 0o644, name)

    def test_failed_write_cleans_tmp_and_keeps_old_file(self):
        """F-03：写到一半失败 → tmp 清掉、在线文件还是旧的。"""
        path = T.table_path(self.dir, '大促表')
        before = read_bytes(self.dir, '大促表')
        with mock.patch('os.fsync', side_effect=OSError(errno.ENOSPC, 'No space left on device')):
            with self.assertRaises(OSError):
                T.write_table(path, *T.read_table(path))
        self.assertEqual(read_bytes(self.dir, '大促表'), before)
        self.assertEqual(leftover_tmp(self.dir), [])

    def test_backup_dir_never_merges_same_second_same_reason(self):
        """F-02：同一秒、同一原因的两次备份各占一个目录，前者不会被后者覆盖。"""
        import datetime as dt
        fixed = dt.datetime(2026, 12, 4, 8, 0, 0)

        class Frozen(dt.datetime):
            @classmethod
            def now(cls, tz=None):
                return fixed

        promo = T.table_path(self.dir, '大促表')
        cols, rows = T.read_table(promo)
        with mock.patch.object(T, 'datetime', Frozen):
            first = T.backup_tables(self.dir, ['大促表'], '编辑', 'a')
            T.write_table(promo, cols, rows + [dict(rows[0], 行ID='H0000002', 促销名='黑五')])
            second = T.backup_tables(self.dir, ['大促表'], '编辑', 'a')
        self.assertNotEqual(first, second)
        listed = T.list_backups(self.dir)
        self.assertEqual(sorted(b['id'] for b in listed), sorted([first, second]))
        self.assertEqual({b['tables']['大促表'] for b in listed}, {1, 2})  # 两份备份各是各自时点的状态


# ---------------- 写入流水线 ----------------

class WritePipelineAuditTest(TempDataTest):
    def setUp(self):
        super().setUp()
        self.store = Store(self.dir)

    def failing_replace(self, tail):
        """os.replace 在落到以 tail 结尾的在线表文件时抛「磁盘满」。"""
        real = os.replace

        def fake(src, dst, *a, **k):
            if str(dst).endswith(tail):
                raise OSError(errno.ENOSPC, 'No space left on device')
            return real(src, dst, *a, **k)
        return mock.patch('os.replace', fake)

    # F-05
    def test_replace_partial_keeps_rows_that_failed_validation(self):
        _, rows = self.store.export_rows('价格主表')
        keep = [dict(r) for r in rows[:5]]  # P0000001–P0000005 原样保留
        broken = dict(rows[6], 平台成交价='abc')  # P0000007：行ID 在表内，本行校验失败
        # P0000006 不在文件里 → 整表替换照常删除；P0000007 校验失败 → partial 模式下原数据原样保留
        parsed = self.store.parse_upload('价格主表', xlsx_io.write_xlsx(self.store.template_columns('价格主表'), keep + [broken]))
        before = by_id(self.store)
        out = self.store.apply('价格主表', parsed, partial=True, replace=True)
        self.assertEqual(out['summary']['error'], 1)
        after = by_id(self.store)
        self.assertEqual(sorted(after), [f'P000000{i}' for i in (1, 2, 3, 4, 5, 7)])
        self.assertNotIn('P0000006', after)
        self.assertEqual(after['P0000007'], before['P0000007'])  # 校验失败行：原数据原样保留，不当成「文件里没出现」删掉
        self.assertEqual(out['deleted'], 21)
        self.assertEqual(by_id(Store(self.dir)), after)

    # F-06
    def test_tmp_write_failure_writes_nothing(self):
        before_bytes = {t: read_bytes(self.dir, t) for t in T.TABLES if os.path.exists(T.table_path(self.dir, t))}
        before_mem = {t: [dict(r) for r in self.store.tables[t]] for t in T.TABLES}
        before_pack = self.store.pack['tablesVersion']
        with mock.patch('os.fsync', side_effect=OSError(errno.ENOSPC, 'No space left on device')):
            with self.assertRaises(WriteFailed) as ctx:
                self.store.apply('价格主表', [(2, new_price_row())], reason='测试-磁盘满')
        self.assertEqual(sorted(ctx.exception.written), [])
        self.assertIn('没有写入', str(ctx.exception))
        for t in before_bytes:
            self.assertEqual(read_bytes(self.dir, t), before_bytes[t], t)
        self.assertEqual({t: self.store.tables[t] for t in T.TABLES}, before_mem)
        self.assertEqual(self.store.pack['tablesVersion'], before_pack)
        self.assertEqual(leftover_tmp(self.dir), [])

    def test_replace_failure_rolls_back_replaced_tables_and_memory_follows_disk(self):
        """主表已换、联动表（时间匹配）替换失败：恢复本次替换的旧文件，内存与磁盘一致。"""
        before_bytes = {t: read_bytes(self.dir, t) for t in ('价格主表', '时间匹配')}
        before_mem = {t: [dict(r) for r in self.store.tables[t]] for t in ('价格主表', '时间匹配')}
        with self.failing_replace('时间匹配.csv'):
            with self.assertRaises(WriteFailed) as ctx:
                self.store.apply('价格主表', [(2, new_price_row())], reason='测试-联动表失败')
        self.assertEqual((ctx.exception.written, ctx.exception.not_written), ([], ['价格主表', '时间匹配']))
        self.assertIn('没有写入', str(ctx.exception))
        self.assertNotIn(self.dir, str(ctx.exception))  # 报错里不带本机路径
        for t in ('价格主表', '时间匹配'):
            self.assertEqual(read_bytes(self.dir, t), before_bytes[t])
            self.assertEqual(self.store.tables[t], before_mem[t])
            self.assertEqual(self.store.tables[t], T.load_table(self.dir, t)[1])
        self.assertEqual(leftover_tmp(self.dir), [])

    # F-07
    @staticmethod
    def _simulated_pack_failure_wrapper():
        import pack_builder
        real_fn = pack_builder.build_products_and_facts

        def _wrapped(price_rows, *args, **kwargs):
            if any((r.get('配置5') or '') == 'A-B' for r in price_rows):
                raise ValueError('模拟打包失败：SKU 异常')
            return real_fn(price_rows, *args, **kwargs)

        return mock.patch.object(pack_builder, 'build_products_and_facts', side_effect=_wrapped)

    def test_repack_failure_after_write_keeps_data_and_old_pack_and_server_restarts(self):
        good_version = self.store.pack['tablesVersion']
        good_file = self.pack_file_bytes()
        a, b = conflict_pair()
        err = io.StringIO()
        with self._simulated_pack_failure_wrapper():
            with contextlib.redirect_stderr(err):
                out = self.store.apply('价格主表', [(2, a), (3, b)], reason='测试-打包异常')
            # 数据已写入（磁盘与内存都是新的）
            self.assertEqual(out['summary']['new'], 2)
            self.assertEqual(len(T.load_table(self.dir, '价格主表')[1]), 29)
            self.assertEqual(len(self.store.tables['价格主表']), 29)
            # 接口如实返回：数据已写入，但数据包生成失败
            self.assertIn('数据已写入', out['packError']['message'])
            self.assertIn('模拟打包失败', out['packError']['detail'])
            self.assertIn('模拟打包失败', err.getvalue())  # 完整堆栈只进 stderr
            # 维持旧包（内存）+ 包的 meta 记下打包错误；generatedAt 不变，前端看门狗不会误判「包更新了」
            self.assertEqual(self.store.pack['tablesVersion'], good_version)
            self.assertIn('模拟打包失败', self.store.pack['meta']['repackError']['message'])
            self.assertEqual(self.store.pack_meta()['generatedAt'], json.loads(good_file)['generatedAt'])
            # 磁盘上的 latest-pack.json 保持为最近一次成功打包的副本（服务器不读它，F-71）
            self.assertEqual(self.pack_file_bytes(), good_file)
            # 以前：坏行落盘后进程重启即抛 ValueError 起不来。现在照常起：表照常可读写，错误如实报出
            with contextlib.redirect_stderr(io.StringIO()):
                again = Store(self.dir)
            self.assertTrue(again.has_tables())
            self.assertEqual(len(again.tables['价格主表']), 29)
            self.assertIsNone(again.pack)  # 没有可维持的内存旧包：/api/pack 404，前端回落内置数据
            self.assertIn('模拟打包失败', again.last_repack_error['message'])
            self.assertEqual(self.pack_file_bytes(), good_file)
            # 修掉触发失败的行后重打包恢复（表内容回到原样，所以 tablesVersion 也回到原值）
            bad = [r['行ID'] for r in again.tables['价格主表'] if r['配置5']]
            with contextlib.redirect_stderr(io.StringIO()):
                fixed = again.apply('价格主表', [], deletes=bad, reason='修复')
        self.assertIsNone(fixed['packError'])
        self.assertIsNone(again.last_repack_error)
        self.assertNotIn('repackError', again.pack['meta'])
        self.assertEqual(again.pack['tablesVersion'], good_version)
        self.assertNotEqual(self.pack_file_bytes(), good_file)  # 落盘副本换成这次成功打包的结果

    def pack_file_bytes(self):
        with open(os.path.join(self.dir, 'latest-pack.json'), 'rb') as f:
            return f.read()

    def test_startup_repack_failure_does_not_kill_process(self):
        good = Store(self.dir)
        good_file = self.pack_file_bytes()
        a, b = conflict_pair()
        T.save_table(self.dir, '价格主表', PRICE_COLS, fixture_tables()['价格主表'] + [dict(a, 行ID='P0000028'), dict(b, 行ID='P0000029')])
        with self._simulated_pack_failure_wrapper():
            with contextlib.redirect_stderr(io.StringIO()):
                store = Store(self.dir)  # 以前：这里抛 ValueError，服务器起不来
        self.assertIsNone(store.pack)
        self.assertTrue(store.has_tables())
        self.assertEqual(len(store.tables['价格主表']), 29)
        self.assertIn('模拟打包失败', store.last_repack_error['message'])
        self.assertEqual(self.pack_file_bytes(), good_file)  # 落盘副本原样保留
        # 正常数据下不留错误
        self.assertIsNone(good.last_repack_error)

    # F-08
    def test_restore_never_copies_over_live_table_in_place(self):
        row = self.store.tables['大促表'][0]
        out = self.store.apply('大促表', [(1, dict(row, 促销名='改名'))], reason='测试')
        real_copy2 = shutil.copy2
        tables_dir = os.path.join(self.dir, 'tables')

        def guarded(src, dst, *a, **k):
            if os.path.dirname(os.path.abspath(dst)) == tables_dir:
                raise AssertionError('恢复备份用 copy2 直写在线表文件')
            return real_copy2(src, dst, *a, **k)

        with mock.patch('shutil.copy2', guarded):
            restored = self.store.restore(out['backupId'], 'admin')
        self.assertEqual(restored['restored'], ['大促表'])
        self.assertEqual(self.store.tables['大促表'][0]['促销名'], '白色星期五')
        self.assertEqual(len(T.list_backups(self.dir)), 2)

    def test_restore_replace_failure_rolls_back_all_tables(self):
        out = self.store.apply('价格主表', [(2, new_price_row())], reason='测试')
        bid = out['backupId']
        self.assertEqual(sorted(T.list_backups(self.dir)[0]['tables']), ['价格主表', '时间匹配'])
        before_bytes = {t: read_bytes(self.dir, t) for t in ('价格主表', '时间匹配')}
        with self.failing_replace('时间匹配.csv'):
            with self.assertRaises(WriteFailed) as ctx:
                self.store.restore(bid, 'admin')
        self.assertEqual((ctx.exception.written, ctx.exception.not_written), ([], ['价格主表', '时间匹配']))
        for t, size in (('价格主表', 28), ('时间匹配', 4)):  # 恢复失败，在线文件保持恢复前内容，内存 = 磁盘
            self.assertEqual(read_bytes(self.dir, t), before_bytes[t])
            disk = T.load_table(self.dir, t)[1]
            self.assertEqual(len(disk), size)
            self.assertEqual(self.store.tables[t], disk)
        self.assertEqual(leftover_tmp(self.dir), [])

    def test_publish_preview_includes_pending_inserts_and_refuses_stale_version(self):
        from store import VersionConflict
        self.store.commit_raw_to_display(mode='replace')
        previous = self.store.dashboard_publish_status()
        add = price_row('', '2026W49', '2026-12-02', 'SA', '手机', 'HUAWEI', 'Pura 80', 3000, c1='12+256GB')
        self.store.apply('价格主表', [(1, add)])
        status = self.store.dashboard_publish_status()
        self.assertTrue(status['hasPendingRawCommit'])
        self.assertEqual(status['preview']['dashboardRows'], status['displayPriceRows'] + 1)
        self.assertEqual(status['pendingRawDiff']['foldedRows'], status['rawPriceRows'])
        with self.assertRaises(VersionConflict):
            self.store.publish_dashboard(commit_raw_first=True, expected_version=previous['tablesVersion'])
        self.assertEqual(self.store.dashboard_publish_status(), status)
        published = self.store.publish_dashboard(commit_raw_first=True, expected_version=status['tablesVersion'])
        self.assertEqual(published['manifest']['dashboardPriceRows'], status['preview']['dashboardRows'])

    def test_empty_raw_cannot_erase_dashboard_on_replace(self):
        self.store.commit_raw_to_display(mode='replace')
        self.store.clear_table('价格主表')
        status = self.store.raw_commit_status()
        self.assertEqual(status['preview']['dashboardRows'], 0)
        self.assertGreater(status['displayRows'], 0)
        before = read_bytes(self.dir, '看板价格表')
        backups = T.list_backups(self.dir)
        with self.assertRaisesRegex(ValueError, '清空全表'):
            self.store.commit_raw_to_display(mode='replace', expected_version=status['tablesVersion'])
        with self.assertRaisesRegex(ValueError, 'Raw'):
            self.store.publish_dashboard(from_raw=True)
        self.assertEqual(self.store.raw_commit_status(), status)
        self.assertEqual(read_bytes(self.dir, '看板价格表'), before)
        self.assertEqual(T.list_backups(self.dir), backups)
        self.assertFalse(self.store.commit_raw_to_display(mode='upsert')['changed'])

    # F-63 + 2026-12-13 P1-4 空模板防误清表保护
    def test_header_only_file_with_replace_empties_table(self):
        """只有表头的 0 行空模板走 replace / replace_scope 必须被校验拒绝（防误清空全表；真要清空走 clear_table）。"""
        rows = self.store.parse_upload('大促表', xlsx_io.write_xlsx(self.store.template_columns('大促表'), [], '大促表'))
        self.assertEqual(rows, [])
        self.assertEqual(len(self.store.tables['大促表']), 1)
        val_res = self.store.validate('大促表', rows, replace=True)
        self.assertEqual(len(val_res), 1)
        self.assertEqual(val_res[0]['status'], 'error')
        with self.assertRaises(WriteRejected):
            self.store.apply('大促表', rows, partial=True, replace=True)
        with self.assertRaises(WriteRejected):
            self.store.apply('大促表', rows, partial=True, replace_scope=True)
        self.assertEqual(len(self.store.tables['大促表']), 1)
        # 显式清空全表走 clear_table，写前自动备份可恢复
        cleared = self.store.clear_table('大促表', reason='测试清空')
        self.assertEqual((cleared['cleared'], self.store.tables['大促表']), (1, []))
        self.assertEqual(len(self.store.restore(cleared['backupId'], 'test')['restored']), 1)
        self.assertEqual(len(self.store.tables['大促表']), 1)
        # 默认 upsert 不删
        self.assertEqual(self.store.apply('大促表', [])['deleted'], 0)

    def test_backup_id_cannot_escape_backups_dir(self):
        """备份 id 带路径分隔符 / ..：只当查无此备份（KeyError → 接口 404），不会读到备份目录之外，也不产生副作用。"""
        out = self.store.apply('大促表', [(1, dict(self.store.tables['大促表'][0], 促销名='改名'))], reason='测试')
        backups_before = len(T.list_backups(self.dir))
        table_before = read_bytes(self.dir, '大促表')
        for bad_id in ('..', '../tables', '../../etc', os.path.join('..', 'backups'), 'a/b', f'{out["backupId"]}/..', ''):
            with self.assertRaises(KeyError, msg=bad_id):
                self.store.restore(bad_id, 'admin')
        self.assertEqual(len(T.list_backups(self.dir)), backups_before)  # 没有「恢复前」备份产生
        self.assertEqual(read_bytes(self.dir, '大促表'), table_before)

    def test_restore_skips_tables_missing_from_backup(self):
        """备份目录里缺了某张表的文件：恢复时跳过它（其它表照常恢复），不抛错、不把在线表清空。"""
        self.store.apply('价格主表', [(2, new_price_row())], reason='测试')
        bid = T.list_backups(self.dir)[0]['id']
        os.remove(os.path.join(self.dir, 'backups', bid, '时间匹配.csv'))
        live = read_bytes(self.dir, '时间匹配')
        out = self.store.restore(bid, 'admin')
        self.assertEqual(out['restored'], ['价格主表'])
        self.assertEqual(len(self.store.tables['价格主表']), 27)
        self.assertEqual((read_bytes(self.dir, '时间匹配'), len(self.store.tables['时间匹配'])), (live, 4))

    def test_concurrent_applies_are_serialized(self):
        """ThreadingHTTPServer 下两个请求同时写：Store 的锁把 apply 串行化——都成功、行不丢、不留 tmp。"""
        blank = {c: '' for c in T.TABLES['大促表']['columns']}
        new_rows = [dict(blank, 国家='SA', 促销名=f'并发{n}', 开始='2026-11-27', 结束='2026-11-30') for n in range(8)]
        results, errors = [], []
        lock = threading.Lock()

        def worker(n):
            try:
                out = self.store.apply('大促表', [(n + 2, new_rows[n])], reason=f'并发-{n}')
                with lock:
                    results.append(out['summary']['new'])
            except Exception as e:  # noqa: BLE001 —— 测试里收集起来统一断言
                with lock:
                    errors.append(repr(e))

        threads = [threading.Thread(target=worker, args=(n,)) for n in range(len(new_rows))]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
        self.assertEqual(errors, [])
        self.assertEqual(results, [1] * len(new_rows))
        names = sorted(r['促销名'] for r in self.store.tables['大促表'])
        self.assertEqual(names, sorted(['白色星期五'] + [r['促销名'] for r in new_rows]))
        disk = sorted(r['促销名'] for r in T.load_table(self.dir, '大促表')[1])
        self.assertEqual(disk, names)
        self.assertEqual(len({r['行ID'] for r in self.store.tables['大促表']}), 1 + len(new_rows))  # 行 ID 不重号
        self.assertEqual(leftover_tmp(self.dir), [])

    # F-12
    def narrow_csv(self, row, **changes):
        """只有 行ID + 必填列 的窄表（第三方工具导出的常见形态）。"""
        cols = ['行ID'] + T.TABLES['价格主表']['required']
        r = {**row, **changes}
        return csv_bytes([cols, [r.get(c, '') for c in cols]])

    def prepared_row(self):
        full = dict(self.store.tables['价格主表'][0], 链接='https://example.com/p1', 促销权益='+300积分', 采信='是')
        self.store.apply('价格主表', [(1, full)], reason='准备')
        return full

    def test_upsert_update_keeps_columns_absent_from_file(self):
        old = self.prepared_row()
        parsed = self.store.parse_upload('价格主表', self.narrow_csv(old, 平台成交价='2888'))
        self.assertEqual(self.store.validate('价格主表', parsed)[0]['status'], 'update')
        out = self.store.apply('价格主表', parsed)
        self.assertEqual(out['summary']['update'], 1)
        saved = by_id(self.store)['P0000001']
        self.assertEqual((saved['平台成交价'], saved['平台成交价(美元)']), ('2888', '770.13'))  # 输入带了本币价 + 汇率 → 美元价照常重算
        keep = {c: old[c] for c in ('链接', '促销权益', '采信', '配置1', '国家名', '是否套装', '平台划线价', '平台划线价(美元)', '版本')}
        self.assertEqual({c: saved[c] for c in keep}, keep)  # 文件里没出现的列保留原值
        self.assertEqual(saved, by_id(Store(self.dir))['P0000001'])

    def test_replace_mode_keeps_whole_row_semantics(self):
        old = self.prepared_row()
        parsed = self.store.parse_upload('价格主表', self.narrow_csv(old, 平台成交价='2888'))
        self.store.apply('价格主表', parsed, replace=True)
        saved = by_id(self.store)['P0000001']
        self.assertEqual((saved['平台成交价'], saved['平台成交价(美元)']), ('2888', '770.13'))
        self.assertEqual([saved[c] for c in ('链接', '促销权益', '采信', '配置1', '平台划线价', '是否套装')], [''] * 6)  # 整表替换：文件即全表

    def test_rows_api_partial_row_keeps_other_columns(self):
        self.store.apply('链接运营表', [(1, {'行ID': 'L0000001', '国家': 'SA', '平台': 'Amazon', '品牌': 'HUAWEI', '型号': 'Pura 80',
                                           '链接': 'https://example.com/c'})], reason='更新单条链接')
        saved = by_id(self.store, '链接运营表')['L0000001']
        self.assertEqual(saved['链接'], 'https://example.com/c')
        self.assertEqual((saved['配置1'], saved['链接来源'], saved['备注']), ('12+256GB', '人工', '初始链接'))

    def test_merged_row_cannot_duplicate_another_row_key(self):
        """窄表把 P0000002 改到 W47、没带配置1：合并后与表内 W47 同配置的 P0000011 撞键 → 必须拒。"""
        rows = self.store.tables['价格主表']
        parsed = self.store.parse_upload('价格主表', self.narrow_csv(rows[1], 周='2026W47', 采集日期='2026-11-18'))
        before = read_bytes(self.dir, '价格主表')
        with self.assertRaises(WriteRejected) as ctx:
            self.store.apply('价格主表', parsed)
        reasons = ' '.join(ctx.exception.results[0]['reasons'])
        self.assertIn('P0000011', reasons)
        self.assertEqual(read_bytes(self.dir, '价格主表'), before)
        out = self.store.apply('价格主表', parsed, partial=True)
        self.assertEqual(out['summary']['error'], 1)
        self.assertIn('P0000011', ' '.join(out['results'][0]['reasons']))
        self.assertEqual(by_id(self.store)['P0000002'], rows[1])
        self.assertEqual(len(T.load_table(self.dir, '价格主表')[1]), 27)


# ---------------- 清洁检查 ----------------

class CleanCheckAuditTest(TempDataTest):
    def test_bare_device_preferred_over_bundle(self):
        """F-09：同周同产品同平台，裸机与套装混排时取价先看裸机（与前台 minPriceOfRows 同序）。"""
        rows = fixture_tables()['价格主表']
        bundle = price_row('P0000091', '2026W46', '2026-11-11', 'SA', '手机', 'HUAWEI', 'Mate 70', 450, c1='12+512GB', batch='2')
        bundle['是否套装'] = '是'
        T.save_table(self.dir, '价格主表', PRICE_COLS, rows + [bundle])
        store = Store(self.dir)
        issues = store.clean_issues()
        self.assertFalse(any('P0000091' in i['rowIds'] for i in issues if i['kind'] == 'mom'))  # 套装低价不参与环比
        self.assertTrue(any(i['kind'] == 'version_diff' and 'P0000091' in i['rowIds'] for i in issues))  # 版本价差照报

    def test_all_bundles_fall_back_to_cheapest_bundle(self):
        rows = fixture_tables()['价格主表']
        for r in rows:  # Mate 70 整条序列都只有套装行
            if r['型号'] == 'Mate 70':
                r['是否套装'] = '是'
                if r['周'] == '2026W47':
                    r['平台成交价'], r['平台成交价(美元)'] = '6000', '1600.00'
        T.save_table(self.dir, '价格主表', PRICE_COLS, rows)
        issues = Store(self.dir).clean_issues(include_historical_single=True)
        self.assertEqual({tuple(i['rowIds']) for i in issues if i['kind'] == 'mom'}, {('P0000003', 'P0000012'), ('P0000012', 'P0000021')})

    def test_gap_issue_carries_series_and_neighbour_rows(self):
        """F-10：缺周问题补结构化字段（原有字段不动）。"""
        rows = [r for r in fixture_tables()['价格主表'] if r['行ID'] != 'P0000012']  # 删掉 Mate 70 的 W47
        T.save_table(self.dir, '价格主表', PRICE_COLS, rows)
        gap = next(i for i in Store(self.dir).clean_issues() if i['kind'] == 'gap')
        self.assertEqual((gap['rowIds'], gap['kindLabel']), ([], '缺周'))
        self.assertEqual(gap['series'], {'国家编码': 'SA', '币种': 'SAR', '平台': 'Amazon', '品牌': 'HUAWEI', '型号': 'Mate 70',
                                         '配置1': '12+512GB', '配置2': '', '配置3': '', '配置4': '', '配置5': ''})
        self.assertEqual(gap['missingWeeks'], ['2026W47'])
        self.assertEqual((gap['beforeRowId'], gap['afterRowId']), ('P0000003', 'P0000021'))

    def test_local_price_fallback_converts_usd_by_row_fx(self):
        """F-13：本币价缺失时不再把美元价当本币价；兜底 = 美元价 × 该行汇率，两者都无效返回 None。"""
        self.assertEqual(Store._local_price({'平台成交价': '1200'}), 1200.0)
        self.assertEqual(Store._local_price({'平台成交价': '', '平台成交价(美元)': '100', '汇率(本币/美元)': '3.75'}), 375.0)
        self.assertIsNone(Store._local_price({'平台成交价': '', '平台成交价(美元)': '100', '汇率(本币/美元)': ''}))
        self.assertIsNone(Store._local_price({'平台成交价': 'abc', '平台成交价(美元)': '', '汇率(本币/美元)': '3.75'}))
        self.assertEqual(Store._fmt_price(375.0, 'SAR'), '375 SAR')


# ---------------- 导入解析 / 行编辑 / 阈值 ----------------

class ParseUploadAuditTest(TempDataTest):
    def setUp(self):
        super().setUp()
        self.store = Store(self.dir)

    # F-14
    def test_error_line_number_is_the_real_row_csv(self):
        """F-14：文件里有空行时，报错行号 = 文件里的真实行号。"""
        head = ['行ID', '国家', '促销名', '开始', '结束', '关联平台']
        good = ['', 'DE', '黑五', '2026-11-27', '2026-11-30', '']
        bad = ['', 'DE', '错行', '2026-12-30', '2026-12-01', '']  # 物理第 4 行（第 3 行是空行）
        parsed = self.store.parse_upload('大促表', csv_bytes([head, good, None, bad]))
        self.assertEqual([line for line, _ in parsed], [2, 4])
        res = self.store.validate('大促表', parsed)
        self.assertEqual([(r['line'], r['status']) for r in res], [(2, 'new'), (4, 'error')])

    def test_error_line_number_is_the_real_row_xlsx(self):
        """F-14：Excel 保存的 xlsx 会省掉空行、行号跳号（r="2" 之后直接 r="4"）。"""
        head = ['行ID', '国家', '促销名', '开始', '结束', '关联平台']
        xml = sheet(str_cells(1, head) + str_cells(2, ['', 'DE', '黑五', '2026-11-27', '2026-11-30', None]) + '<row r="3"/>'
                    + str_cells(4, ['', 'DE', '错行', '2026-12-30', '2026-12-01', None]) + str_cells(6, ['', 'DE', '黑五', '2026-11-27', '2026-11-30', None]))
        parsed = self.store.parse_upload('大促表', make_xlsx(xml))
        self.assertEqual([line for line, _ in parsed], [2, 4, 6])
        self.assertEqual([r['status'] for r in self.store.validate('大促表', parsed)], ['new', 'error', 'error'])

    # F-14 / F-33
    def test_time_table_dates_normalized_on_upload(self):
        """时间匹配表的「起始日(周一)」「结束日(周日)」与文件导入的其它日期列同口径规范化成 ISO。"""
        cols = T.TABLES['时间匹配']['columns']
        row = ['', '2026W49', '2026/11/30', '2026/12/6', '202612', '2026Q4']  # 周三 12-02 在 12 月
        parsed = self.store.parse_upload('时间匹配', csv_bytes([cols, row]))
        self.assertEqual((parsed[0][1]['起始日(周一)'], parsed[0][1]['结束日(周日)']), ('2026-11-30', '2026-12-06'))
        self.assertEqual(self.store.validate('时间匹配', parsed)[0]['status'], 'new')

    # F-29
    def test_row_edit_path_normalizes_dates_too(self):
        row = dict(self.store.tables['大促表'][0], 促销名='黑五', 开始='2026/11/27', 结束='2026.11.30')
        self.store.apply('大促表', [(1, row)], reason='行内编辑')
        saved = by_id(self.store, '大促表')['H0000001']
        self.assertEqual((saved['开始'], saved['结束']), ('2026-11-27', '2026-11-30'))
        self.assertEqual(self.store.pack['dims']['promo'][0]['start_date'], '2026-11-27')

    # F-25
    def test_batch_keys_only_register_valid_rows(self):
        """出错行的键不占坑：第 5 行（键 K，价格非法）被丢弃后，第 9 行（键 K，合法）照常入库。"""
        r5 = new_price_row(平台成交价='abc')
        res = self.store.validate('价格主表', [(5, r5), (9, new_price_row())])
        self.assertEqual([r['status'] for r in res], ['error', 'new'])

    def test_duplicate_key_reason_is_always_appended(self):
        res = self.store.validate('价格主表', [(1, new_price_row()), (2, new_price_row(采信='不'))])
        self.assertEqual(len(res[1]['reasons']), 2)  # 采信错误 + 行键与第 1 行重复（行里已有别的错也照样追加）
        self.assertIn('行键与第 1 行重复', res[1]['reasons'][1])

    # F-19
    def test_clean_config_file_out_of_range_falls_back_to_defaults(self):
        with open(os.path.join(self.dir, 'clean-config.json'), 'w', encoding='utf-8') as f:
            json.dump({'rrp_ratio_low': 3.0, 'rrp_ratio_high': 2.0, 'outlier_factor': 0.5}, f)
        self.assertEqual(Store(self.dir).clean_config(), DEFAULT_CLEAN)  # 与 set_clean_config 同一份范围校验
        with open(os.path.join(self.dir, 'clean-config.json'), 'w', encoding='utf-8') as f:
            json.dump({'mom_ratio': 0.15}, f)
        self.assertEqual(Store(self.dir).clean_config()['mom_ratio'], 0.15)  # 合法值照常读

    # F-18 / F-23
    def test_row_key_ignores_surrounding_whitespace(self):
        blank = {c: '' for c in T.TABLES['大促表']['columns']}
        a = dict(blank, 国家='SA', 促销名='黑五', 开始='2026-11-27', 结束='2026-11-30')
        res = self.store.validate('大促表', [(2, a), (3, dict(a, 促销名='黑五 '))])  # 键列只差一个尾空格 = 同一行键
        self.assertEqual(res[1]['status'], 'error')
        self.assertIn('行键与第 2 行重复', res[1]['reasons'])

    def test_padded_tree_row_is_not_duplicated(self):
        """F-18：产品树存量行的键列带首尾空白时，补树行不会补出重复行。"""
        tree = fixture_tables()['产品树']
        tree[0]['配置1'] = '12+256GB '
        T.save_table(self.dir, '产品树', T.TABLES['产品树']['columns'], tree)
        store = Store(self.dir)
        store.apply('价格主表', [(2, new_price_row(新增型号='是', 系列='Pura'))], reason='声明新型号')
        self.assertEqual([r['行ID'] for r in store.tables['产品树'] if r['型号'] == 'Pura 80'], ['T0000001', 'T0000002'])


if __name__ == '__main__':
    unittest.main()
