"""2026-12-11 数据层缺陷回归测试（Bug 1 P0 / Bug 2 P1 / P2-1..P2-6）：
1. Bug 1（P0）：停机直接替换 data/tables/价格主表.csv（含多版本与 采信='是'）→ 运行 server.py --rebuild --also-publish，
   绝不复用旧 data/dashboard/tables/看板价格表.csv 自我续期，必须折叠最新价格主表并更新 manifest、看板价格表与 latest-pack.json；
2. Bug 1 回归：用户直接维护 data/tables/看板价格表.csv 时，重建保留该单真源不被价格主表覆盖（dashboardPriceSource='direct-maintained'）；
3. Bug 1 自检：manifest 与当前工作表行数/版本或落盘看板表不一致时显式抛错失败；
4. Bug 2（P1）：CSV 34 字段错位行 + 周为空行重建时均被拒收、排除出包、打印精确文件与行号、落盘 data/rejects/*.csv；
   大面积错位触发 SchemaMismatchError 拒绝整次加载；
5. P2-1 / P2-3 / P2-4 / P2-5：--rebuild 刷新 latest-pack.json、manifest 输出 effectiveSalesRows 与 droppedEmptyGroups、
   /api/data-health 暴露 rejects 与 unresolvedDefaultPresentation / unresolvedBenchmark 并支持 /api/unresolved/cleanup 一键清理。
"""
import csv
import io
import json
import os
import subprocess
import sys
import unittest

SERVER = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, SERVER)

import dashboard_publish  # noqa: E402
import pack_builder  # noqa: E402
import tables as T  # noqa: E402
from store import Store  # noqa: E402
from tests.test_data_service import TempDataTest, price_row  # noqa: E402


class RebuildAndValidation20261211Test(TempDataTest):
    def _run_rebuild_cli(self, *extra_args):
        env = {**os.environ, 'PRICLENS_DATA_DIR': self.dir, 'PYTHONIOENCODING': 'utf-8'}
        cmd = [sys.executable, '-X', 'utf8', os.path.join(SERVER, 'server.py'), '--rebuild', *extra_args]
        return subprocess.run(cmd, env=env, capture_output=True, text=True, timeout=60)

    def test_bug1_offline_replace_raw_price_then_rebuild_also_publish_updates_dashboard(self):
        # 1) 先跑一次 Store 初始化，让 data/dashboard/ 生成旧的发布产物（模拟已有旧看板数据）
        s0 = Store(self.dir)
        old_man = s0.publish_meta()
        self.assertIsNotNone(old_man)
        self.assertFalse(os.path.exists(T.table_path(self.dir, T.DASHBOARD_PRICE_TABLE)))
        self.assertTrue(os.path.exists(T.table_path(os.path.join(self.dir, 'dashboard'), T.DASHBOARD_PRICE_TABLE)))

        # 2) 停机后直接整表替换 data/tables/价格主表.csv：写入 2 组 × 2 候选（含 采信='是'）的新价格
        cols = list(T.TABLES['价格主表']['columns'])
        new_rows = [
            {
                **price_row('P0000001', '2026W47', '2026-11-18', 'SA', '手机', 'HUAWEI', 'Mate 70', 3100, c1='12+256GB'),
                '版本': '1', '颜色': 'Black', '店铺': 'Official', '采信': '是',
            },
            {
                **price_row('P0000002', '2026W47', '2026-11-18', 'SA', '手机', 'HUAWEI', 'Mate 70', 2950, c1='12+256GB'),
                '版本': '2', '颜色': 'Gold', '店铺': 'ThirdParty', '采信': '',
            },
            {
                **price_row('P0000003', '2026W48', '2026-11-25', 'SA', '手机', 'HUAWEI', 'Mate 70', 3050, c1='12+256GB'),
                '版本': '1', '颜色': 'Black', '店铺': 'Official', '采信': '是',
            },
            {
                **price_row('P0000004', '2026W48', '2026-11-25', 'SA', '手机', 'HUAWEI', 'Mate 70', 2899, c1='12+256GB'),
                '版本': '2', '颜色': 'Gold', '店铺': 'ThirdParty', '采信': '',
            },
        ]
        T.write_table(T.table_path(self.dir, '价格主表'), cols, new_rows)
        # 删除旧 latest-pack.json，验证 --rebuild 会同步刷新（P2-1）
        lp = os.path.join(self.dir, 'latest-pack.json')
        if os.path.exists(lp):
            os.unlink(lp)

        # 3) 运行 server.py --rebuild --also-publish
        proc = self._run_rebuild_cli('--also-publish')
        self.assertEqual(proc.returncode, 0, msg=f'stdout={proc.stdout}\nstderr={proc.stderr}')
        self.assertTrue(os.path.isfile(lp), 'P2-1: --rebuild 必须落盘 data/latest-pack.json')

        # 4) 验证 data/dashboard/publish-manifest.json 与看板价格表.csv 全部反映新数据
        with open(os.path.join(self.dir, 'dashboard', 'publish-manifest.json'), encoding='utf-8') as f:
            man = json.load(f)
        self.assertEqual(man['dashboardPriceSource'], 'from-raw')
        self.assertEqual(man['workPriceRows'], 4)
        self.assertEqual(man['dashboardPriceRows'], 2)
        self.assertGreater(man['collapsedVersions'], 0)
        self.assertEqual(man['collapsedVersions'], 2)
        self.assertEqual(man['trustedUsedCount'], man['dashboardPriceRows'])
        self.assertIn('effectiveSalesRows', man)
        self.assertIn('droppedEmptyGroups', man)

        _, dash_rows = T.read_table(T.table_path(os.path.join(self.dir, 'dashboard'), T.DASHBOARD_PRICE_TABLE))
        self.assertEqual(len(dash_rows), 2)
        prices = sorted(float(r['平台成交价']) for r in dash_rows)
        self.assertEqual(prices, [3050.0, 3100.0])  # 严格采信「采信=是」的 3100 / 3050

        # 5) 模拟重启服务器，确认正式看板层立刻提供新数据
        s1 = Store(self.dir)
        self.assertEqual(s1.publish_meta()['dashboardPriceRows'], 2)
        self.assertEqual(s1.published_pack['meta']['factRows'], 2)

    def test_bug1_regression_direct_maintained_dashboard_table_not_overwritten(self):
        # 用户在工作目录 data/tables/看板价格表.csv 直接维护了展示明细
        disp_cols = list(T.DASHBOARD_PRICE_COLUMNS)
        direct_row = {
            c: '' for c in disp_cols
        }
        direct_row.update({
            '行ID': 'D0000001', '周': '2026W48', '采集日期': '2026-11-25', '国家编码': 'SA', '国家名': '沙特',
            '产业': '手机', '品牌': 'HUAWEI', '型号': 'Mate 70', '配置1': '12+256GB', '平台': 'Amazon.sa',
            '平台成交价': '4321', '平台划线价': '4500', '汇率(本币/美元)': '3.75',
            '平台成交价(美元)': '1152.27', '平台划线价(美元)': '1200.00', '是否套装': '否',
        })
        T.write_table(T.table_path(self.dir, T.DASHBOARD_PRICE_TABLE), disp_cols, [direct_row])

        proc = self._run_rebuild_cli('--also-publish')
        self.assertEqual(proc.returncode, 0, msg=f'stdout={proc.stdout}\nstderr={proc.stderr}')

        with open(os.path.join(self.dir, 'dashboard', 'publish-manifest.json'), encoding='utf-8') as f:
            man = json.load(f)
        self.assertEqual(man['dashboardPriceSource'], 'direct-maintained')
        self.assertEqual(man['dashboardPriceRows'], 1)
        _, dash_rows = T.read_table(T.table_path(os.path.join(self.dir, 'dashboard'), T.DASHBOARD_PRICE_TABLE))
        self.assertEqual(len(dash_rows), 1)
        self.assertEqual(dash_rows[0]['平台成交价'], '4321')

    def test_bug1_post_publish_self_check_fails_loudly_on_mismatch(self):
        s = Store(self.dir)
        fake_manifest = {
            'workPriceRows': 999999,
            'workTablesVersion': 'deadbeef0000',
            'dashboardPriceRows': 1,
        }
        with self.assertRaises(RuntimeError) as ctx:
            s._verify_publish_manifest_locked(fake_manifest, s.tables, True, csv_dest=None)
        self.assertIn('发布自检失败', str(ctx.exception))

    def test_bug2_shifted_34_cols_and_empty_week_rejected_with_file_and_line(self):
        # 构造含 3 行正常 + 1 行 35 字段错位 + 1 行周为空 的价格主表.csv（V2 为 34 列表头）
        cols = list(T.TABLES['价格主表']['columns'])
        self.assertEqual(len(cols), 34)
        ok1 = price_row('P0000001', '2026W47', '2026-11-18', 'SA', '手机', 'HUAWEI', 'Mate 70', 3100, c1='12+256GB')
        ok2 = price_row('P0000002', '2026W48', '2026-11-25', 'SA', '手机', 'HUAWEI', 'Mate 70', 3000, c1='12+256GB')
        bad_wk = {**price_row('P0000003', '', '2026-11-25', 'SA', '手机', 'HUAWEI', 'Mate 70', 2900, c1='12+256GB'), '周': ''}
        bad_shift_vals = [ok1.get(c, '') for c in cols] + ['EXTRA_34TH_COL']
        bad_shift_vals[0] = 'P0000004'

        buf = io.StringIO()
        w = csv.writer(buf, lineterminator='\n')
        w.writerow(cols)                                 # 第 1 行：表头
        w.writerow([ok1.get(c, '') for c in cols])       # 第 2 行：正常
        w.writerow(bad_shift_vals)                       # 第 3 行：34 字段错位
        w.writerow([bad_wk.get(c, '') for c in cols])    # 第 4 行：周为空
        w.writerow([ok2.get(c, '') for c in cols])       # 第 5 行：正常
        with open(T.table_path(self.dir, '价格主表'), 'w', encoding='utf-8-sig', newline='') as f:
            f.write(buf.getvalue())

        proc = self._run_rebuild_cli('--also-publish')
        self.assertEqual(proc.returncode, 0, msg=f'stdout={proc.stdout}\nstderr={proc.stderr}')
        combined_out = proc.stdout + '\n' + proc.stderr
        # 必须定位到文件名与行号（第 3 行 34 字段错位、第 4 行周为空）
        self.assertIn('价格主表.csv 第 3 行', combined_out)
        self.assertIn('价格主表.csv 第 4 行', combined_out)

        # rejects CSV 落盘且包含这两条拒收记录
        rej_dir = os.path.join(self.dir, 'rejects')
        self.assertTrue(os.path.isdir(rej_dir))
        rej_files = sorted(f for f in os.listdir(rej_dir) if f.endswith('.csv'))
        self.assertGreaterEqual(len(rej_files), 1)
        with open(os.path.join(rej_dir, rej_files[-1]), encoding='utf-8-sig') as f:
            rej_rows = list(csv.DictReader(f))
        self.assertEqual(len(rej_rows), 2)
        lines = {r['行号'] for r in rej_rows}
        self.assertEqual(lines, {'3', '4'})

        # 打包与看板发布结果中均不含这两条坏行（仅 2 条正常事实行）
        with open(os.path.join(self.dir, 'latest-pack.json'), encoding='utf-8') as f:
            pack = json.load(f)
        self.assertEqual(pack['meta']['factRows'], 2)
        with open(os.path.join(self.dir, 'dashboard', 'publish-manifest.json'), encoding='utf-8') as f:
            man = json.load(f)
        self.assertEqual(man['dashboardPriceRows'], 2)

    def test_bug2_all_shifted_csv_aborts_with_schema_mismatch_error(self):
        cols = list(T.TABLES['价格主表']['columns'])
        ok1 = price_row('P0000001', '2026W47', '2026-11-18', 'SA', '手机', 'HUAWEI', 'Mate 70', 3100, c1='12+256GB')
        shifted = [ok1.get(c, '') for c in cols] + ['EXTRA']
        buf = io.StringIO()
        w = csv.writer(buf, lineterminator='\n')
        w.writerow(cols)
        w.writerow(shifted)
        with open(T.table_path(self.dir, '价格主表'), 'w', encoding='utf-8-sig', newline='') as f:
            f.write(buf.getvalue())

        with self.assertRaises(T.SchemaMismatchError) as ctx:
            T.read_table(T.table_path(self.dir, '价格主表'))
        self.assertIn('第 2 行', str(ctx.exception))
        self.assertIn('价格主表.csv', str(ctx.exception))

        proc = self._run_rebuild_cli('--also-publish')
        self.assertNotEqual(proc.returncode, 0)
        self.assertIn('价格主表.csv', proc.stderr)

    def test_p2_dropped_empty_groups_and_unresolved_cleanup(self):
        # 1) P2-5: 构造一个整组候选全部触发脏价守卫（<5% RRP）的周组 → droppedEmptyGroups == 1
        dirty = {
            **price_row('P0000001', '2026W47', '2026-11-18', 'SA', '手机', 'HUAWEI', 'Mate 70', 50, c1='12+256GB'),
            '平台划线价': '4000',
        }
        good = {
            **price_row('P0000002', '2026W48', '2026-11-25', 'SA', '手机', 'HUAWEI', 'Mate 70', 3600, c1='12+256GB'),
            '平台划线价': '4000',
        }
        picked, stats = pack_builder.pick_dashboard_price_rows([dirty, good])
        self.assertEqual(len(picked), 1)
        self.assertEqual(stats['droppedEmptyGroups'], 1)

        # 2) P2-4: 国家产业默认呈现加入指向不存在型号的配置行 → data_health 可见，cleanup_unresolved 可一键清理
        s = Store(self.dir)
        dp_cols = list(T.TABLES['国家产业默认呈现']['columns'])
        dp_rows = list(s.tables['国家产业默认呈现'])
        ghost_dp = {
            c: '' for c in dp_cols
        }
        ghost_dp.update({
            '行ID': 'V0009999', '国家编码': 'SA', '产业': '手机', '主品牌': 'HUAWEI', '主型号': 'NonExistentGhost99',
            '主配置1': '12+256GB', '组序': '99',
        })
        T.write_table(T.table_path(self.dir, '国家产业默认呈现'), dp_cols, dp_rows + [ghost_dp])
        s.reload()

        health = s.data_health()
        dp_by_id = {item['rowId']: item for item in health['unresolvedDefaultPresentation']}
        self.assertIn('V0009999', dp_by_id)
        self.assertEqual(dp_by_id['V0009999']['brand'], 'HUAWEI')
        self.assertEqual(dp_by_id['V0009999']['model'], 'NonExistentGhost99')
        self.assertEqual(dp_by_id['V0009999']['config'], '12+256GB')
        self.assertEqual(dp_by_id['V0009999']['sort'], '99')
        self.assertEqual(health['effectiveSalesRows'], len(s.pack['sales']))
        self.assertEqual(health['rawSalesRows'], len(s.tables['销量表']))

        cleaned = s.cleanup_unresolved('国家产业默认呈现', ['V0009999'], operator='admin')
        self.assertTrue(cleaned['ok'])
        self.assertEqual(cleaned['deleted'], 1)
        health_after = s.data_health()
        self.assertNotIn('V0009999', [item['rowId'] for item in health_after['unresolvedDefaultPresentation']])

    def test_ticket2_server_make_server_identifies_pricelens_occupant(self):
        import socket
        from unittest import mock
        import server as SRV

        sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        sock.bind(('127.0.0.1', 0))
        sock.listen(1)
        busy_port = sock.getsockname()[1]
        try:
            fake_occ = {
                'port': busy_port,
                'pid': 88776,
                'name': 'python.exe',
                'cmdline': 'D:\\PriceLens-Old\\python\\python.exe server.py --lan',
                'is_pricelens': True,
                'deploy_dir': 'D:\\PriceLens-Old',
                'is_mysql': False,
            }
            buf = io.StringIO()
            with mock.patch.object(SRV.port_guard, 'inspect_port_occupant', return_value=fake_occ), \
                 mock.patch.object(sys, 'stdout', buf):
                with self.assertRaises(SystemExit) as ctx:
                    SRV._make_server(('127.0.0.1', busy_port))
            self.assertEqual(ctx.exception.code, 1)
            out = buf.getvalue()
            self.assertIn('被另一个 PriceLens 实例占用', out)
            self.assertIn('D:\\PriceLens-Old', out)
            self.assertIn('88776', out)
        finally:
            sock.close()

    def test_ticket3_read_table_aborts_over_10_rows_or_0_1_percent(self):
        cols = list(T.TABLES['价格主表']['columns'])
        ok = price_row('P0000001', '2026W47', '2026-11-18', 'SA', '手机', 'HUAWEI', 'Mate 70', 3100, c1='12+256GB')
        ok_vals = [ok.get(c, '') for c in cols]
        bad_vals = ok_vals + ['EXTRA_34TH']

        # A) 超过绝对阈值 10 行（11/20000 = 0.055% <= 0.1%，但 > 10 行仍必须中止）
        path_abs = os.path.join(self.dir, 'abs_11_bad.csv')
        with open(path_abs, 'w', encoding='utf-8-sig', newline='') as f:
            w = csv.writer(f, lineterminator='\n')
            w.writerow(cols)
            for i in range(11):
                w.writerow([f'BAD{i}', *bad_vals[1:]])
            for i in range(15000):
                w.writerow([f'OK{i}', *ok_vals[1:]])
        with self.assertRaises(T.SchemaMismatchError) as ctx1:
            T.read_table(path_abs)
        self.assertIn('abs_11_bad.csv', str(ctx1.exception))
        self.assertIn('第 2 行', str(ctx1.exception))

        # B) 超过比例阈值 0.1%（3/2000 = 0.15% > 0.1%，即使 <= 10 行也必须中止）
        path_ratio = os.path.join(self.dir, 'ratio_3_bad.csv')
        with open(path_ratio, 'w', encoding='utf-8-sig', newline='') as f:
            w = csv.writer(f, lineterminator='\n')
            w.writerow(cols)
            for i in range(3):
                w.writerow([f'BAD{i}', *bad_vals[1:]])
            for i in range(1997):
                w.writerow([f'OK{i}', *ok_vals[1:]])
        with self.assertRaises(T.SchemaMismatchError) as ctx2:
            T.read_table(path_ratio)
        self.assertIn('ratio_3_bad.csv', str(ctx2.exception))
        self.assertIn('第 2 行', str(ctx2.exception))

    def test_ticket4_from_raw_flag_and_newer_raw_hint(self):
        # 用户目录同时存在 看板价格表.csv 与更新过的 价格主表.csv：
        # 1) 默认 --rebuild --also-publish 保护 direct-maintained 并打印提示；
        # 2) 显式 --from-raw 强制从价格主表折叠覆盖发布。
        disp_cols = list(T.DASHBOARD_PRICE_COLUMNS)
        direct_row = {c: '' for c in disp_cols}
        direct_row.update({
            '行ID': 'D0000001', '周': '2026W48', '采集日期': '2026-11-25', '国家编码': 'SA', '国家名': '沙特',
            '产业': '手机', '品牌': 'HUAWEI', '型号': 'Mate 70', '配置1': '12+256GB', '平台': 'Amazon.sa',
            '平台成交价': '4321', '平台划线价': '4500', '汇率(本币/美元)': '3.75',
            '平台成交价(美元)': '1152.27', '平台划线价(美元)': '1200.00', '是否套装': '否',
        })
        dash_p = T.table_path(self.dir, T.DASHBOARD_PRICE_TABLE)
        raw_p = T.table_path(self.dir, '价格主表')
        T.write_table(dash_p, disp_cols, [direct_row])
        cols = list(T.TABLES['价格主表']['columns'])
        new_raw = [
            {**price_row('P0000001', '2026W48', '2026-11-25', 'SA', '手机', 'HUAWEI', 'Mate 70', 3111, c1='12+256GB'), '版本': '1', '采信': '是'},
            {**price_row('P0000002', '2026W48', '2026-11-25', 'SA', '手机', 'HUAWEI', 'Mate 70', 2999, c1='12+256GB'), '版本': '2', '采信': ''},
        ]
        T.write_table(raw_p, cols, new_raw)
        os.utime(dash_p, (1700000000, 1700000000))
        os.utime(raw_p, (1700000100, 1700000100))

        proc1 = self._run_rebuild_cli('--also-publish')
        self.assertEqual(proc1.returncode, 0, msg=proc1.stderr)
        self.assertIn('direct-maintained', proc1.stdout)
        self.assertIn('--from-raw', proc1.stdout)
        # 确认新价格主表的采信价（3111）已合入，同时保留原有直维行（4321）
        _, merged_dash = T.read_table(T.table_path(os.path.join(self.dir, 'dashboard'), T.DASHBOARD_PRICE_TABLE))
        merged_prices = sorted(float(r['平台成交价']) for r in merged_dash)
        self.assertEqual(merged_prices, [3111.0, 4321.0])

        proc2 = self._run_rebuild_cli('--also-publish', '--from-raw')
        self.assertEqual(proc2.returncode, 0, msg=proc2.stderr)
        with open(os.path.join(self.dir, 'dashboard', 'publish-manifest.json'), encoding='utf-8') as f:
            man = json.load(f)
        self.assertEqual(man['dashboardPriceSource'], 'from-raw')
        self.assertEqual(man['dashboardPriceRows'], 1)
        self.assertEqual(man['collapsedVersions'], 1)
        self.assertEqual(man['trustedUsedCount'], 1)

    def test_ticket6_bundle_zip_uses_flat_single_level_structure(self):
        bundle_js = os.path.join(os.path.dirname(SERVER), 'scripts', 'build_server_bundle.mjs')
        with open(bundle_js, encoding='utf-8') as f:
            src = f.read()
        self.assertIn('arc = os.path.relpath(p, src).replace(os.sep, "/")', src)
        self.assertNotIn('os.path.join(root, os.path.relpath(p, src))', src)

    def test_20261214_upload_normalizes_brand_casing_and_entity_check_reports_exact_diff(self):
        import entity_check

        s = Store(self.dir)
        # 在产品树中写入标准大写品牌 SAMSUNG · Galaxy Z Fold8 与 HONOR · Magic V6
        tree_cols = list(T.TABLES['产品树']['columns'])
        extra_tree = [
            {c: '' for c in tree_cols} | {
                '行ID': 'T0099001', '产业': '手机', '品牌': 'SAMSUNG', '型号': 'Galaxy Z Fold8',
                '系列': 'Galaxy Z', '是否我司': '否', '配置1': '12+512GB',
            },
            {c: '' for c in tree_cols} | {
                '行ID': 'T0099002', '产业': '手机', '品牌': 'HONOR', '型号': 'Magic V6', '传播名': 'Honor Magic V6',
                '系列': 'Magic V', '是否我司': '否', '配置1': '16+512GB',
            },
        ]
        T.write_table(T.table_path(self.dir, '产品树'), tree_cols, list(s.tables['产品树']) + extra_tree)
        s.reload()

        # 1) 上传 28 列前端展示表，品牌写 Title Case（Samsung / Honor）且型号一致 -> 自动归一，0 错误、0 幽灵同款误报
        disp_cols = list(T.DASHBOARD_PRICE_COLUMNS)
        r1 = {c: '' for c in disp_cols} | {
            '周': '2026W48', '采集日期': '2026-11-25', '国家编码': 'SA', '国家名': '沙特', '币种': 'SAR',
            '产业': '手机', '品牌': 'Samsung', '型号': 'Galaxy Z Fold8', '配置1': '12+512GB',
            '平台': 'Amazon', '平台成交价': '6000', '汇率(本币/美元)': '3.75', '是否套装': '否',
        }
        r2 = {c: '' for c in disp_cols} | {
            '周': '2026W48', '采集日期': '2026-11-25', '国家编码': 'SA', '国家名': '沙特', '币种': 'SAR',
            '产业': '手机', '品牌': 'Honor', '型号': 'Magic V6', '配置1': '16+512GB',
            '平台': 'Amazon', '平台成交价': '5800', '汇率(本币/美元)': '3.75', '是否套装': '否',
        }
        csv_bytes = T.serialize_table(disp_cols, [r1, r2]).encode('utf-8-sig')
        dry = s.import_bytes(T.DASHBOARD_PRICE_TABLE, csv_bytes, mode='upsert', dry_run=True, echo=True)
        self.assertEqual(dry['summary']['error'], 0, msg=dry['results'])
        self.assertEqual(dry['entityCheck']['similarProducts'], [])
        self.assertEqual([x['row']['品牌'] for x in dry['parsedRows']], ['SAMSUNG', 'HONOR'])

        # 2) 直接调用 build_entity_check：分别验证「品牌大小写不同」「隐藏双空格」「仅大小写不同」均给出明确 diffDetail
        ec = entity_check.build_entity_check(
            T.DASHBOARD_PRICE_TABLE,
            [
                (2, {**r1, '品牌': 'Samsung', '型号': 'Galaxy Z Fold8'}),
                (3, {**r1, '品牌': 'SAMSUNG', '型号': 'Galaxy Z  Fold8'}),
                (4, {**r1, '品牌': 'SAMSUNG', '型号': 'galaxy z fold8'}),
            ],
            s.tables,
        )
        by_raw = {(x['brand'], x['rawModel']): x['candidates'][0] for x in ec['similarProducts']}
        self.assertEqual(by_raw[('Samsung', 'Galaxy Z Fold8')]['matchType'], 'brand_case')
        self.assertIn('仅品牌写法不同', by_raw[('Samsung', 'Galaxy Z Fold8')]['diffDetail'])
        self.assertIn('␣×2', by_raw[('SAMSUNG', 'Galaxy Z  Fold8')]['diffDetail'])
        self.assertIn('仅大小写不同', by_raw[('SAMSUNG', 'galaxy z fold8')]['diffDetail'])

    def test_20261214_memstore_normalization_new_brand_and_series_inference(self):
        import entity_check

        s = Store(self.dir)
        tree_cols = list(T.TABLES['产品树']['columns'])
        extra_tree = [
            {c: '' for c in tree_cols} | {
                '行ID': 'T0099101', '产业': '手机', '品牌': 'HONOR', '型号': 'Magic 8 Pro',
                '系列': 'Magic系列', '是否我司': '否', '配置1': '12+512GB',
            },
            {c: '' for c in tree_cols} | {
                '行ID': 'T0099102', '产业': '手机', '品牌': 'APPLE', '型号': 'iPhone Duo',
                '系列': 'iPhone', '是否我司': '否', '配置1': '12+1TB',
            },
        ]
        T.write_table(T.table_path(self.dir, '产品树'), tree_cols, list(s.tables['产品树']) + extra_tree)
        s.reload()

        # 1) 12+2T / 12+1T 自动归一为 12+2TB / 12+1TB；新品牌 TECNO 产出 newBrands；新品 Magic 9 Pro Max 推断 Magic系列
        disp_cols = list(T.DASHBOARD_PRICE_COLUMNS)
        r_tb = {c: '' for c in disp_cols} | {
            '周': '2026W48', '采集日期': '2026-11-25', '国家编码': 'SA', '国家名': '沙特', '币种': 'SAR',
            '产业': '手机', '品牌': 'Apple', '型号': 'iPhone Duo', '配置1': '12+2T',
            '平台': 'Amazon', '平台成交价': '9999', '汇率(本币/美元)': '3.75', '是否套装': '否',
        }
        r_new_model = {c: '' for c in disp_cols} | {
            '周': '2026W48', '采集日期': '2026-11-25', '国家编码': 'SA', '国家名': '沙特', '币种': 'SAR',
            '产业': '手机', '品牌': 'Honor', '型号': 'Magic 9 Pro Max', '配置1': '12+512G',
            '平台': 'Amazon', '平台成交价': '4500', '汇率(本币/美元)': '3.75', '是否套装': '否',
        }
        r_new_brand = {c: '' for c in disp_cols} | {
            '周': '2026W48', '采集日期': '2026-11-25', '国家编码': 'SA', '国家名': '沙特', '币种': 'SAR',
            '产业': '手机', '品牌': 'TECNO', '型号': 'Camon 40', '配置1': '8+256G',
            '平台': 'Amazon', '平台成交价': '1200', '汇率(本币/美元)': '3.75', '是否套装': '否',
        }
        csv_bytes = T.serialize_table(disp_cols, [r_tb, r_new_model, r_new_brand]).encode('utf-8-sig')
        dry = s.import_bytes(T.DASHBOARD_PRICE_TABLE, csv_bytes, mode='upsert', dry_run=True, echo=True)
        parsed_by_model = {x['row']['型号']: x['row'] for x in dry['parsedRows']}
        self.assertEqual(parsed_by_model['iPhone Duo']['配置1'], '12+2TB')
        self.assertEqual(parsed_by_model['Magic 9 Pro Max']['配置1'], '12+512GB')
        self.assertEqual(parsed_by_model['Camon 40']['配置1'], '8+256GB')
        # iPhone Duo 12+2T 归一后零错误
        self.assertEqual(dry['results'][0]['status'], 'new')
        # entityCheck 识别新品牌 TECNO、给出 HONOR 系列清单并推断 Magic 9 Pro Max -> Magic系列
        ec = dry['entityCheck']
        self.assertEqual([b['brand'] for b in ec['newBrands']], ['TECNO'])
        self.assertIn('Magic系列', ec['seriesOptionsByKey']['手机|HONOR'])
        np_map = {x['model']: x for x in ec['newProducts']}
        self.assertEqual(np_map['Magic 9 Pro Max']['suggestedSeries'], 'Magic系列')
        # 2) write_rows 也同样支持 12+1T 归一 + 新型号/新品牌连带入树
        out = s.write_rows(
            T.DASHBOARD_PRICE_TABLE,
            [{**r_new_brand, '配置1': '12+1T', '新增型号': '是', '系列': 'Camon'}],
            [],
            '测试快速建档',
        )
        self.assertEqual(out['summary']['new'], 1)
        self.assertIn('TECNO Camon 40', out['sideEffects']['addedModels'])


if __name__ == '__main__':
    unittest.main()
