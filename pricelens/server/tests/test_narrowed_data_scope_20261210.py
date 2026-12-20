"""2026-12-10 数据处理范围收窄（方案 1 + 方案 A + 方案 I）全链路回归测试：
1. 独立工具 tools/raw-cleaner/clean_cli.py：preview / clean --format raw / clean --format display / verify；
2. 主系统双标准格式自动识别 POST /api/price/detect-format（display / raw_standard / raw_full_table）；
3. 原始全量表直传拒绝（400 raw_full_table_detected）与旧 /api/tables/raw-clean/* 路由 404；
4. 28 列前端展示明细表（看板价格表）一等 CRUD（增删改查/导入/导出）+ 首次写入即可一键撤销 + 自动实时同步看板（方案 I）；
5. Raw 清洗确认（价格主表）→ GET /api/price/raw-commit-status → POST /api/price/commit-raw（upsert 保留展示明细手工行 / replace 覆盖）+ 一键撤销；
6. 维表影响核对（newConfigs + newWeeks + 新增配置=是 自动入产品树），且在 upsert 与 replace 模式下均生效（echo=1 完整回显）。
"""
import base64
import gzip
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
import urllib.parse

HERE = os.path.dirname(os.path.abspath(__file__))
SERVER = os.path.dirname(HERE)
REPO_ROOT = os.path.abspath(os.path.join(SERVER, '..', '..'))
CLEAN_CLI = os.path.join(REPO_ROOT, 'tools', 'raw-cleaner', 'clean_cli.py')

for _p in (HERE, SERVER):
    if _p not in sys.path:
        sys.path.insert(0, _p)

import tables as T  # noqa: E402
import xlsx_io  # noqa: E402
from store import Store  # noqa: E402
from test_audit_20261204_http import LoopbackServer  # noqa: E402
from test_data_service import write_fixture  # noqa: E402
from test_raw_cleaner import RAW_BILINGUAL_COLS, _make_multisheet_xlsx, _raw_row  # noqa: E402


def _decode_facts(pack):
    raw = gzip.decompress(base64.b64decode(pack['factPackB64'].encode('ascii')))
    fp = json.loads(raw.decode('utf-8'))
    cols = fp['cols']
    skus = fp['skus']
    rows = [{'sku': skus[cols['s'][i]], 'p': cols['p'][i], 't': cols['t'][i]} for i in range(len(cols['p']))]
    return fp, rows


class StandaloneRawCleanerCliTest(unittest.TestCase):
    """独立离线工具 tools/raw-cleaner/clean_cli.py 端到端回归。"""

    def test_cli_preview_clean_raw_display_and_verify(self):
        tmp = tempfile.mkdtemp(prefix='pl-cli-clean-')
        try:
            data_dir = os.path.join(tmp, 'data')
            write_fixture(data_dir)
            tables_dir = os.path.join(data_dir, 'tables')
            in_xlsx = os.path.join(tmp, 'raw_full.xlsx')
            with open(in_xlsx, 'wb') as f:
                f.write(_make_multisheet_xlsx([(
                    '全量数据',
                    RAW_BILINGUAL_COLS,
                    [
                        _raw_row(week='2026W48', date='2026-11-25', country='沙特', ccy='SAR', fx='3.75',
                                 ind='手机', brand='HUAWEI', model='Pura 80', spec='12+256GB 曜石黑',
                                 platform='Amazon', store='StoreA', price='2999', rrp='3500'),
                        _raw_row(week='2026W48', date='2026-11-26', country='沙特', ccy='SAR', fx='3.75',
                                 ind='手机', brand='HUAWEI', model='Pura 80', spec='12+256GB 雪域白',
                                 platform='Amazon', store='StoreB', price='2888', rrp='3500'),
                    ],
                )]))

            # 1) preview
            prev_json = os.path.join(tmp, 'preview.json')
            p_res = subprocess.run(
                [sys.executable, '-X', 'utf8', CLEAN_CLI, 'preview', in_xlsx, '--tables-dir', tables_dir, '--json-out', prev_json],
                capture_output=True, text=True, check=False, timeout=60,
            )
            self.assertEqual(p_res.returncode, 0, p_res.stderr)
            with open(prev_json, encoding='utf-8') as f:
                p_obj = json.load(f)
            self.assertEqual(p_obj['cleanedCount'], 2)
            self.assertEqual(p_obj['reviewCount'], 0)

            # 2) clean --format raw (保留店铺与颜色，2 行多候选)
            out_raw = os.path.join(tmp, 'std_raw.xlsx')
            c_raw = subprocess.run(
                [sys.executable, '-X', 'utf8', CLEAN_CLI, 'clean', in_xlsx, '--tables-dir', tables_dir, '--format', 'raw', '--out', out_raw],
                capture_output=True, text=True, check=False, timeout=60,
            )
            self.assertEqual(c_raw.returncode, 0, c_raw.stderr + c_raw.stdout)
            with open(out_raw, 'rb') as f:
                raw_cols, raw_rows, _ = xlsx_io.read_xlsx_rows(f.read())
            self.assertEqual(len(raw_rows), 2)
            self.assertIn('店铺', raw_cols)
            self.assertIn('颜色', raw_cols)

            # 3) clean --format display (收敛为 28 列 1 组 1 价，无店铺/颜色/版本/采信)
            out_disp = os.path.join(tmp, 'std_display.xlsx')
            c_disp = subprocess.run(
                [sys.executable, '-X', 'utf8', CLEAN_CLI, 'clean', in_xlsx, '--tables-dir', tables_dir, '--format', 'display', '--out', out_disp],
                capture_output=True, text=True, check=False, timeout=60,
            )
            self.assertEqual(c_disp.returncode, 0, c_disp.stderr + c_disp.stdout)
            with open(out_disp, 'rb') as f:
                disp_cols, disp_rows, _ = xlsx_io.read_xlsx_rows(f.read())
            self.assertEqual(len(disp_cols), 30)
            self.assertEqual(len(disp_rows), 1)
            self.assertEqual(disp_rows[0][1]['平台成交价'], '2888')
            for required_v2 in ('系列', '配置5', 'SKU', '店铺'):
                self.assertIn(required_v2, disp_cols)
            for forbidden in ('颜色', '版本', '版本说明', '采信', '网络制式', '材质'):
                self.assertNotIn(forbidden, disp_cols)

            # 4) verify
            for target_file in (out_raw, out_disp):
                v_res = subprocess.run(
                    [sys.executable, '-X', 'utf8', CLEAN_CLI, 'verify', target_file, '--tables-dir', tables_dir],
                    capture_output=True, text=True, check=False, timeout=60,
                )
                self.assertEqual(v_res.returncode, 0, v_res.stderr + v_res.stdout)
        finally:
            shutil.rmtree(tmp, ignore_errors=True)


class NarrowedDataScopeHttpTest(LoopbackServer):
    """主系统收窄后的 HTTP 契约：格式探测、28 列展示明细 CRUD、Raw 清洗确认提交、维表新配置核对。"""

    def test_01_detect_format_and_reject_raw_full_table(self):
        admin_cookie = self.login('root')
        DISP = urllib.parse.quote(T.DASHBOARD_PRICE_TABLE)
        RAW = urllib.parse.quote('价格主表')

        # 导出真实 28 列展示表与 33 列 Raw 表作为探测样本
        st_d, disp_xlsx, _ = self.call('GET', f'/api/tables/{DISP}/export?format=xlsx', cookie=admin_cookie)
        self.assertEqual(st_d, 200)
        st_r, raw_xlsx, _ = self.call('GET', f'/api/tables/{RAW}/export?format=xlsx', cookie=admin_cookie)
        self.assertEqual(st_r, 200)
        full_xlsx = _make_multisheet_xlsx([(
            '全量数据',
            RAW_BILINGUAL_COLS,
            [_raw_row(brand='HUAWEI', model='Pura 80', price='3100')],
        )])

        st1, d1, _ = self.call('POST', '/api/price/detect-format', disp_xlsx, {'Cookie': admin_cookie, 'Content-Type': 'application/octet-stream'})
        self.assertEqual((st1, d1['kind'], d1['targetTable']), (200, 'display', T.DASHBOARD_PRICE_TABLE))

        st2, d2, _ = self.call('POST', '/api/price/detect-format', raw_xlsx, {'Cookie': admin_cookie, 'Content-Type': 'application/octet-stream'})
        self.assertEqual((st2, d2['kind'], d2['targetTable']), (200, 'raw_standard', '价格主表'))

        st3, d3, _ = self.call('POST', '/api/price/detect-format', full_xlsx, {'Cookie': admin_cookie, 'Content-Type': 'application/octet-stream'})
        self.assertEqual((st3, d3['kind'], d3['sheet']), (200, 'raw_full_table', '全量数据'))

        # 原始全量表直传两张价格表导入入口均必须 400 raw_full_table_detected
        for enc in (DISP, RAW):
            st_rej, body_rej, _ = self.call(
                'POST',
                f'/api/tables/{enc}/import?mode=upsert&dryRun=1',
                full_xlsx,
                {'Cookie': admin_cookie, 'Content-Type': 'application/octet-stream'},
            )
            self.assertEqual(st_rej, 400)
            self.assertEqual(body_rej.get('code'), 'raw_full_table_detected')

    def test_02_display_table_crud_instant_sync_and_first_edit_undo(self):
        admin_cookie = self.login('root')
        viewer_cookie = self.login('guest')
        DISP = urllib.parse.quote(T.DASHBOARD_PRICE_TABLE)

        # 查询 30 列展示明细
        st_q, q_body, _ = self.call('GET', f'/api/tables/{DISP}?limit=50', cookie=admin_cookie)
        self.assertEqual(st_q, 200)
        self.assertEqual(len(q_body['columns']), 30)
        for required_v2 in ('系列', '配置5', 'SKU', '店铺'):
            self.assertIn(required_v2, q_body['columns'])
        for forbidden in ('版本', '版本说明', '采信', '颜色', '网络制式', '材质'):
            self.assertNotIn(forbidden, q_body['columns'])

        # 直接修改 28 列展示明细中的 Pura 80 12+256GB 2026W48 价格为 2777
        target = next(r for r in q_body['rows'] if r['型号'] == 'Pura 80' and r['配置1'] == '12+256GB' and r['周'] == '2026W48')
        orig_price = target['平台成交价']
        st_w, w_body, _ = self.call(
            'POST',
            f'/api/tables/{DISP}/rows',
            {'upserts': [{**target, '平台成交价': '2777', '平台成交价(美元)': ''}], 'reason': '展示明细直改'},
            cookie=admin_cookie,
        )
        self.assertEqual(st_w, 200, w_body)
        self.assertTrue(w_body.get('autoPublished'))
        backup_id = w_body['backupId']
        self.assertTrue(backup_id)

        # 方案 I：无需手动发布，viewer 访问 /api/pack 立即可见 2777
        st_p, live_pack, _ = self.call('GET', '/api/pack', cookie=viewer_cookie)
        self.assertEqual(st_p, 200)
        _, frows = _decode_facts(live_pack)
        pura_id = next(p['sku_id'] for p in live_pack['dims']['product'] if p['model_name'] == 'Pura 80' and p['romram'] == '12+256GB')
        self.assertTrue(any(f['sku'] == pura_id and f['p'] == 2777.0 for f in frows))

        # 首次修改后立即一键撤销（即使原先 data/tables/看板价格表.csv 尚未落盘），展示明细与正式看板同步恢复原价
        st_u, u_body, _ = self.call(
            'POST',
            f'/api/backups/{urllib.parse.quote(backup_id, safe="")}/restore',
            {'alsoPublish': True},
            cookie=admin_cookie,
        )
        self.assertEqual(st_u, 200, u_body)
        self.assertTrue(u_body.get('alsoPublished'))
        _, q_after, _ = self.call('GET', f'/api/tables/{DISP}?limit=50', cookie=admin_cookie)
        restored = next(r for r in q_after['rows'] if r['行ID'] == target['行ID'])
        self.assertEqual(restored['平台成交价'], orig_price)

    def test_03_raw_commit_to_display_upsert_replace_and_undo(self):
        admin_cookie = self.login('root')
        DISP = urllib.parse.quote(T.DASHBOARD_PRICE_TABLE)
        RAW = urllib.parse.quote('价格主表')

        # 先在展示明细新增一条仅手工存在的行（2026W48 Mate 70 12+512GB Noon），验证 commit-raw upsert 不会误删它
        _, d_init, _ = self.call('GET', f'/api/tables/{DISP}?limit=50', cookie=admin_cookie)
        mate_row = next(r for r in d_init['rows'] if r['型号'] == 'Mate 70' and r['周'] == '2026W48')
        manual_disp = {**mate_row, '行ID': '', '平台': 'Noon', '平台成交价': '4123', '平台成交价(美元)': ''}
        st_m, m_out, _ = self.call(
            'POST', f'/api/tables/{DISP}/rows', {'upserts': [manual_disp], 'reason': '手工展示行'}, cookie=admin_cookie,
        )
        self.assertEqual(st_m, 200, m_out)

        # 再在 Raw 清洗区写入一条人工采信的新候选价（Pura 80 12+256GB 2026W48 = 2666）
        _, r_init, _ = self.call('GET', f'/api/tables/{RAW}?limit=50', cookie=admin_cookie)
        raw_seed = next(r for r in r_init['rows'] if r['型号'] == 'Pura 80' and r['配置1'] == '12+256GB' and r['周'] == '2026W48')
        raw_cand = {**raw_seed, '行ID': '', '版本': '9', '颜色': '翡翠绿', '店铺': '清洗专卖店', '采信': '是', '平台成交价': '2666', '平台成交价(美元)': ''}
        st_rw, rw_out, _ = self.call(
            'POST', f'/api/tables/{RAW}/rows', {'upserts': [raw_cand], 'reason': 'Raw候选采信'}, cookie=admin_cookie,
        )
        self.assertEqual(st_rw, 200, rw_out)

        # 检查 raw-commit-status
        st_st, st_body, _ = self.call('GET', '/api/price/raw-commit-status', cookie=admin_cookie)
        self.assertEqual(st_st, 200)
        self.assertTrue(st_body['hasPendingRawCommit'])
        self.assertGreaterEqual(st_body['preview']['willUpdate'], 1)
        self.assertEqual(st_body['preview']['willKeepUntouched'], 1)

        # commit-raw upsert：写入 2666 并保留展示明细的手工行（Noon 4123）
        st_cm, cm_body, _ = self.call('POST', '/api/price/commit-raw', {'mode': 'upsert'}, cookie=admin_cookie)
        self.assertEqual(st_cm, 200, cm_body)
        self.assertTrue(cm_body['ok'])
        self.assertTrue(cm_body['backupId'])

        _, d_after, _ = self.call('GET', f'/api/tables/{DISP}?limit=100', cookie=admin_cookie)
        self.assertTrue(any(r['型号'] == 'Pura 80' and r['周'] == '2026W48' and r['平台成交价'] == '2666' for r in d_after['rows']))
        self.assertTrue(any(r['型号'] == 'Mate 70' and r['平台'] == 'Noon' and r['平台成交价'] == '4123' for r in d_after['rows']))

        # commit-raw replace：覆盖展示明细，手工 Noon 行被移除；随后用 backupId 撤销恢复
        st_rep, rep_body, _ = self.call('POST', '/api/price/commit-raw', {'mode': 'replace'}, cookie=admin_cookie)
        self.assertEqual(st_rep, 200, rep_body)
        self.assertEqual(rep_body['removed'], 1)
        _, d_rep, _ = self.call('GET', f'/api/tables/{DISP}?limit=100', cookie=admin_cookie)
        self.assertFalse(any(r['型号'] == 'Mate 70' and r['平台'] == 'Noon' for r in d_rep['rows']))

        st_undo, _, _ = self.call(
            'POST',
            f'/api/backups/{urllib.parse.quote(rep_body["backupId"], safe="")}/restore',
            {'alsoPublish': True},
            cookie=admin_cookie,
        )
        self.assertEqual(st_undo, 200)
        _, d_undone, _ = self.call('GET', f'/api/tables/{DISP}?limit=100', cookie=admin_cookie)
        self.assertTrue(any(r['型号'] == 'Mate 70' and r['平台'] == 'Noon' and r['平台成交价'] == '4123' for r in d_undone['rows']))

    def test_04_entity_check_new_configs_and_weeks_in_upsert_and_replace_modes(self):
        admin_cookie = self.login('root')
        DISP = urllib.parse.quote(T.DASHBOARD_PRICE_TABLE)

        _, d_init, _ = self.call('GET', f'/api/tables/{DISP}?limit=50', cookie=admin_cookie)
        base = next(r for r in d_init['rows'] if r['型号'] == 'Pura 80' and r['配置1'] == '12+256GB' and r['周'] == '2026W48')
        # 构造一条已有型号的新增配置（16+1TB）与一条未登记新周（2026W49）
        new_cfg_row = {**base, '行ID': '', '配置1': '16+1TB', '平台成交价': '4599', '平台成交价(美元)': ''}
        new_wk_row = {**base, '行ID': '', '周': '2026W49', '采集日期': '2026-12-02', '平台成交价': '2950', '平台成交价(美元)': ''}

        # 1) upsert 模式 dryRun + echo=1：检测出 newConfigs(16+1TB) 与 newWeeks(2026W49)
        up_xlsx = xlsx_io.write_xlsx(T.DASHBOARD_PRICE_COLUMNS, [new_cfg_row, new_wk_row], sheet_name='看板价格表')
        st_dr, dr, _ = self.call(
            'POST',
            f'/api/tables/{DISP}/import?mode=upsert&dryRun=1&echo=1',
            up_xlsx,
            {'Cookie': admin_cookie, 'Content-Type': 'application/octet-stream'},
        )
        self.assertEqual(st_dr, 200, dr)
        ec = dr['entityCheck']
        self.assertTrue(any(c['model'] == 'Pura 80' and c['cfgLabel'] == '16+1TB' for c in ec['newConfigs']))
        self.assertIn('2026W49', [w['week'] for w in ec['newWeeks']])
        self.assertEqual(len(dr['parsedRows']), 2)

        # 2) replace 模式 dryRun + echo=1：必须回显全部行（含 unchanged）并同样返回 entityCheck.newConfigs
        rep_rows = [dict(r) for r in d_init['rows'][:3]] + [new_cfg_row]
        rep_xlsx = xlsx_io.write_xlsx(T.DASHBOARD_PRICE_COLUMNS, rep_rows, sheet_name='看板价格表')
        st_rep, dr_rep, _ = self.call(
            'POST',
            f'/api/tables/{DISP}/import?mode=replace&dryRun=1&echo=1',
            rep_xlsx,
            {'Cookie': admin_cookie, 'Content-Type': 'application/octet-stream'},
        )
        self.assertEqual(st_rep, 200, dr_rep)
        self.assertEqual(len(dr_rep['parsedRows']), len(rep_rows))
        self.assertTrue(any(c['model'] == 'Pura 80' and c['cfgLabel'] == '16+1TB' for c in dr_rep['entityCheck']['newConfigs']))

        # 3) 给新配置行打上 新增配置='是' 正式导入，验证自动补入 产品树 且 看板价格表入库成功
        patched_row = {**new_cfg_row, '新增配置': '是'}
        cols_with_flag = list(T.DASHBOARD_PRICE_COLUMNS) + ['新增配置']
        imp_xlsx = xlsx_io.write_xlsx(cols_with_flag, [patched_row], sheet_name='看板价格表')
        st_ok, imp_res, _ = self.call(
            'POST',
            f'/api/tables/{DISP}/import?mode=upsert',
            imp_xlsx,
            {'Cookie': admin_cookie, 'Content-Type': 'application/octet-stream'},
        )
        self.assertEqual(st_ok, 200, imp_res)
        self.assertEqual(imp_res['summary']['new'], 1)
        self.assertGreaterEqual(imp_res.get('sideEffects', {}).get('addedTreeRows', 0), 1)

        TREE = urllib.parse.quote('产品树')
        _, tree_res, _ = self.call('GET', f'/api/tables/{TREE}?limit=100', cookie=admin_cookie)
        self.assertTrue(any(r['型号'] == 'Pura 80' and r['配置1'] == '16+1TB' for r in tree_res['rows']))


if __name__ == '__main__':
    unittest.main()
