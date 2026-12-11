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
        # 构造含 3 行正常 + 1 行 34 字段错位 + 1 行周为空 的价格主表.csv
        cols = list(T.TABLES['价格主表']['columns'])
        self.assertEqual(len(cols), 33)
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


if __name__ == '__main__':
    unittest.main()
