"""独立全量表清洗对比接口（raw-clean/compare 与 preview comparison*）测试。"""
import base64
import csv
import io
import os
import sys
import unittest
import zipfile

HERE = os.path.dirname(os.path.abspath(__file__))
SERVER = os.path.dirname(HERE)
sys.path.insert(0, HERE)
sys.path.insert(0, SERVER)

import analytics  # noqa: E402
import raw_cleaner  # noqa: E402
from store import Store  # noqa: E402
from test_audit_20261204_http import LoopbackServer  # noqa: E402
from test_data_service import TempDataTest  # noqa: E402
from test_raw_cleaner import RAW_BILINGUAL_COLS, _make_multisheet_xlsx, _raw_row  # noqa: E402


def _make_multi_outcome_xlsx():
    """构造同时包含 duplicate_dropped、clean(含变换)、review、error 四种结果的原始全量表。"""
    rows = [
        # 第 2 行：与第 3 行同业务键；duplicatePolicy='last' 下本行会被标记 duplicate_dropped
        _raw_row(
            week='2026W49',
            date='2026/12/01',
            country='沙特',
            ccy='SAR',
            fx='3.75',
            ind='Smartphone',
            brand='huawei',
            model='Pura 80',
            spec='12+512GB 钛金属 曜石黑 5G',
            platform='Amazon',
            price='3590',
            rrp='4000',
            disc='',
        ),
        # 第 3 行：retained clean 行，命中 规格拆分 / 型号统一 / 国家映射 / 折扣补算 / 美元折算
        _raw_row(
            week='2026W49',
            date='2026/12/01',
            country='沙特',
            ccy='SAR',
            fx='3.75',
            ind='Smartphone',
            brand='huawei',
            model='Pura 80',
            spec='12+512GB 钛金属 曜石黑 5G',
            platform='Amazon',
            price='3600',
            rrp='4000',
            disc='',
        ),
        # 第 4 行：未识别国家 -> outcome == 'review'
        _raw_row(
            week='2026W49',
            date='2026/12/01',
            country='未知国XY',
            ccy='SAR',
            fx='3.75',
            ind='Smartphone',
            brand='HUAWEI',
            model='Pura 80',
            spec='12+256GB',
            platform='Amazon',
            price='3100',
            rrp='3500',
        ),
        # 第 5 行：清洗结构合法但平台不在名录 -> validate_rows 检出 error，enrich 后 outcome == 'error'
        _raw_row(
            week='2026W49',
            date='2026/12/01',
            country='沙特',
            ccy='SAR',
            fx='3.75',
            ind='Smartphone',
            brand='HUAWEI',
            model='Mate 70',
            spec='12+512GB',
            platform='NoSuchPlat',
            price='4500',
            rrp='4600',
        ),
    ]
    return _make_multisheet_xlsx([('全量数据', RAW_BILINGUAL_COLS, rows)])


class RawCleanerCompareUnitTest(TempDataTest):
    def setUp(self):
        super().setUp()
        self.store = Store(self.dir)
        self.xlsx = _make_multi_outcome_xlsx()

    def test_preview_returns_comparison_summary_and_transform_stats(self):
        res = self.store.preview_raw_upload(self.xlsx, {'duplicatePolicy': 'last'})
        cs = res['comparisonSummary']
        self.assertEqual(cs['totalRows'], 4)
        self.assertEqual(cs['duplicateDroppedCount'], 1)
        self.assertEqual(cs['cleanCount'], 1)
        self.assertEqual(cs['reviewCount'], 1)
        self.assertEqual(cs['errorCount'], 1)
        self.assertGreaterEqual(cs['transformedCount'], 3)

        tstats = res['transformStats']
        self.assertGreaterEqual(tstats.get('规格拆分', 0), 2)
        self.assertGreaterEqual(tstats.get('型号统一', 0), 2)
        self.assertGreaterEqual(tstats.get('国家映射', 0), 3)
        self.assertGreaterEqual(tstats.get('美元折算', 0), 3)

        sample = res['comparisonSample']
        outcomes = {row['line']: row for row in sample}
        self.assertEqual(outcomes[2]['outcome'], 'duplicate_dropped')
        self.assertEqual(outcomes[3]['outcome'], 'clean')
        self.assertEqual(outcomes[3]['action'], 'new')
        self.assertIn('规格拆分', outcomes[3]['transforms'])
        self.assertEqual(outcomes[3]['before'].get('品牌'), 'huawei')
        self.assertEqual(outcomes[3]['after'].get('品牌'), 'HUAWEI')
        self.assertEqual(outcomes[4]['outcome'], 'review')
        self.assertTrue(outcomes[4]['issues'])
        self.assertEqual(outcomes[5]['outcome'], 'error')
        self.assertTrue(any('平台' in msg for msg in outcomes[5]['issues']))

    def test_query_raw_clean_compare_filters_pagination_and_errors(self):
        res = self.store.preview_raw_upload(self.xlsx, {'duplicatePolicy': 'last'})
        ck = res['cacheKey']

        all_res = self.store.query_raw_clean_compare(ck, outcome='all', offset=0, limit=2)
        self.assertEqual(all_res['total'], 4)
        self.assertEqual(len(all_res['items']), 2)
        # 优先排序：error -> review -> duplicate_dropped -> clean
        self.assertEqual([r['outcome'] for r in all_res['items']], ['error', 'review'])

        page2 = self.store.query_raw_clean_compare(ck, outcome='all', offset=2, limit=2)
        self.assertEqual([r['outcome'] for r in page2['items']], ['duplicate_dropped', 'clean'])

        for outcome, expected_lines in (
            ('clean', [3]),
            ('error', [5]),
            ('review', [4]),
            ('duplicate_dropped', [2]),
            ('new', [3]),
        ):
            filtered = self.store.query_raw_clean_compare(ck, outcome=outcome)
            self.assertEqual([r['line'] for r in filtered['items']], expected_lines, outcome)

        tf_res = self.store.query_raw_clean_compare(ck, outcome='transformed', transform='规格拆分')
        self.assertEqual({r['line'] for r in tf_res['items']}, {2, 3})

        q_res = self.store.query_raw_clean_compare(ck, q='NoSuchPlat')
        self.assertEqual([r['line'] for r in q_res['items']], [5])

        with self.assertRaises(ValueError):
            self.store.query_raw_clean_compare('../bad-key')
        with self.assertRaises(KeyError):
            self.store.query_raw_clean_compare('0' * 24)

    def test_analytics_accepts_cleaner_section(self):
        ev = analytics.sanitize_event('config', 'cleaner', 'SA', {'SA'})
        self.assertEqual(ev, {'page': 'config', 'section': 'cleaner', 'country': 'SA'})

    def test_tablet_ipad_air_m4_splits_cleanly_without_similar_false_positive(self):
        # 构造含 Apple iPad Air M4 11'/13', iPad Air M2 11', 及 MatePad 11.5 2025 的产品树
        sample_tree = self.store.tables['产品树'][0]
        tree_rows = [
            *self.store.tables['产品树'],
            {**sample_tree, '行ID': 'T0000801', '产业': '平板', '品牌': 'APPLE', '型号': "iPad Air M4 11'", '系列': 'iPad Air', '传播名': '', '是否我司': '否', '配置1': '8+128GB', '配置2': ''},
            {**sample_tree, '行ID': 'T0000802', '产业': '平板', '品牌': 'APPLE', '型号': "iPad Air M4 11'", '系列': 'iPad Air', '传播名': '', '是否我司': '否', '配置1': '8+256GB', '配置2': ''},
            {**sample_tree, '行ID': 'T0000803', '产业': '平板', '品牌': 'APPLE', '型号': "iPad Air M4 11'", '系列': 'iPad Air', '传播名': '', '是否我司': '否', '配置1': '12+128GB', '配置2': ''},
            {**sample_tree, '行ID': 'T0000804', '产业': '平板', '品牌': 'APPLE', '型号': "iPad Air M4 11'", '系列': 'iPad Air', '传播名': '', '是否我司': '否', '配置1': '12+256GB', '配置2': ''},
            {**sample_tree, '行ID': 'T0000805', '产业': '平板', '品牌': 'APPLE', '型号': "iPad Air M4 13'", '系列': 'iPad Air', '传播名': '', '是否我司': '否', '配置1': '12+128GB', '配置2': ''},
            {**sample_tree, '行ID': 'T0000806', '产业': '平板', '品牌': 'APPLE', '型号': "iPad Air M4 13'", '系列': 'iPad Air', '传播名': '', '是否我司': '否', '配置1': '12+256GB', '配置2': ''},
            {**sample_tree, '行ID': 'T0000807', '产业': '平板', '品牌': 'APPLE', '型号': "iPad Air M2 11'", '系列': 'iPad Air', '传播名': '', '是否我司': '否', '配置1': '8+128GB', '配置2': ''},
            {**sample_tree, '行ID': 'T0000808', '产业': '平板', '品牌': 'HUAWEI', '型号': 'MatePad 11.5 2025', '系列': 'MatePad', '传播名': '', '是否我司': '是', '配置1': '8+256GB', '配置2': ''},
        ]
        tables = {**self.store.tables, '产品树': tree_rows}
        tablet_specs = [
            ('APPLE', 'iPad Air M4', '11"/WiFi/8+256 GB', "iPad Air M4 11'", '8+256GB', 'WiFi'),
            ('APPLE', 'iPad Air M4', '11"/WiFi/8+128 GB', "iPad Air M4 11'", '8+128GB', 'WiFi'),
            ('APPLE', 'iPad Air M4', '13"/WiFi/12+256 GB', "iPad Air M4 13'", '12+256GB', 'WiFi'),
            ('APPLE', 'iPad Air M4', '11"/WiFi/12+256 GB', "iPad Air M4 11'", '12+256GB', 'WiFi'),
            ('APPLE', 'iPad Air M4', '13"/WiFi/12+128 GB', "iPad Air M4 13'", '12+128GB', 'WiFi'),
            ('APPLE', 'iPad Air M4', '11"/WiFi/12+128 GB', "iPad Air M4 11'", '12+128GB', 'WiFi'),
            ('APPLE', 'iPad Air M4', '11"/WiFi+Cellular/12+256 GB', "iPad Air M4 11'", '12+256GB', '蜂窝'),
            ('HUAWEI', 'MatePad 11.5 2025', '11.5"/WiFi/8+256GB', 'MatePad 11.5 2025', '8+256GB', 'WiFi'),
        ]
        raw_rows = [
            _raw_row(
                week='2026W49', date='2026/12/01', country='沙特', ccy='SAR', fx='3.75',
                ind='Tablet', brand=br, model=mo, spec=sp, platform='Amazon',
                store=f'Store-{idx}', price=str(3000 + idx * 100), rrp=str(3200 + idx * 100),
            )
            for idx, (br, mo, sp, _, _, _) in enumerate(tablet_specs, start=1)
        ]
        xlsx_bytes = _make_multisheet_xlsx([('全量数据', RAW_BILINGUAL_COLS, raw_rows)])
        cleaned = raw_cleaner.clean_raw_upload(xlsx_bytes, tables, {'duplicatePolicy': 'last'})
        ec = cleaned['entityCheck']
        self.assertEqual(ec['similarProducts'], [], ec)
        self.assertEqual(ec['newProducts'], [], ec)
        out_rows = [r for _, r in cleaned['cleanedWithLine']]
        self.assertEqual(len(out_rows), len(tablet_specs))
        for got, (_, _, _, exp_model, exp_c1, exp_net) in zip(out_rows, tablet_specs):
            self.assertEqual(got['型号'], exp_model)
            self.assertEqual(got['配置1'], exp_c1)
            self.assertEqual(got['网络制式'], exp_net)
            self.assertEqual(got['颜色'], '')


class RawCleanerCompareHttpTest(LoopbackServer):
    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.xlsx = _make_multi_outcome_xlsx()

    def test_compare_http_permissions_and_status_codes(self):
        admin_cookie = self.login('root')
        op_cookie = self.login('op')
        viewer_cookie = self.login('guest')

        b64 = base64.b64encode(self.xlsx).decode('ascii')
        st, prev, _ = self.call(
            'POST',
            '/api/tables/raw-clean/preview',
            {'fileBase64': b64, 'decisions': {'duplicatePolicy': 'last'}},
            cookie=admin_cookie,
        )
        self.assertEqual(st, 200, prev)
        ck = prev['cacheKey']
        self.assertEqual(prev['comparisonSummary']['errorCount'], 1)

        st_op, comp_op, _ = self.call(
            'POST',
            '/api/tables/raw-clean/compare',
            {'cacheKey': ck, 'outcome': 'error'},
            cookie=op_cookie,
        )
        self.assertEqual(st_op, 200, comp_op)
        self.assertEqual(comp_op['total'], 1)
        self.assertEqual(comp_op['items'][0]['line'], 5)

        st_miss, _, _ = self.call(
            'POST',
            '/api/tables/raw-clean/compare',
            {'cacheKey': 'a' * 24},
            cookie=admin_cookie,
        )
        self.assertEqual(st_miss, 404)

        st_bad, _, _ = self.call(
            'POST',
            '/api/tables/raw-clean/compare',
            {'cacheKey': 'bad_key!'},
            cookie=admin_cookie,
        )
        self.assertEqual(st_bad, 400)

        st_view, _, _ = self.call(
            'POST',
            '/api/tables/raw-clean/compare',
            {'cacheKey': ck},
            cookie=viewer_cookie,
        )
        self.assertEqual(st_view, 403)

    def test_dimension_audit_agent_pack_zip_and_confirmation_mapping_loop(self):
        admin_cookie = self.login('root')
        viewer_cookie = self.login('guest')

        # 构造一个带疑难规格字符（colorsize 含残留/未知型号）的全量表，并在 replace 模式下跑预览
        raw_rows = [
            _raw_row(
                week='2099W02', date='2099/01/05', country='沙特', ccy='SAR', fx='3.75',
                ind='Smartphone', brand='HUAWEI', model='Nova X99 Special',
                spec='12+256GB / WeirdColor Token99GB', platform='Amazon', price='2500', rrp='2800',
            ),
        ]
        xlsx_bytes = _make_multisheet_xlsx([('全量数据', RAW_BILINGUAL_COLS, raw_rows)])
        b64 = base64.b64encode(xlsx_bytes).decode('ascii')
        st, prev, _ = self.call(
            'POST',
            '/api/tables/raw-clean/preview',
            {'fileBase64': b64, 'decisions': {'updateMode': 'replace', 'duplicatePolicy': 'last'}},
            cookie=admin_cookie,
        )
        self.assertEqual(st, 200, prev)
        ck = prev['cacheKey']
        da = prev.get('dimensionAudit')
        self.assertIsNotNone(da)
        self.assertFalse(da['compatible'])
        self.assertGreaterEqual(da['summary']['missingModelsInTree'], 1)
        self.assertGreaterEqual(da['summary']['missingWeeksInTime'], 1)
        self.assertIn('2099W02', da['missingWeeksInTime'])
        self.assertGreaterEqual(len(prev.get('specAnomalies') or []), 1)

        # 用 cacheKey 零重传导出 Agent 清洗包 zip
        st_zip, zip_bytes, headers = self.call(
            'POST',
            '/api/tables/raw-clean/export',
            {'cacheKey': ck, 'kind': 'agent_pack', 'decisions': {'updateMode': 'replace'}},
            cookie=admin_cookie,
        )
        self.assertEqual(st_zip, 200, zip_bytes[:200] if isinstance(zip_bytes, bytes) else zip_bytes)
        self.assertIn('application/zip', headers.get('Content-Type', ''))
        with zipfile.ZipFile(io.BytesIO(zip_bytes), 'r') as zf:
            names = set(zf.namelist())
            self.assertIn('PROMPT-给Agent的清洗指令.md', names)
            self.assertIn('01-待处理型号与规格样本.csv', names)
            self.assertIn('02-跨表维表差异体检.csv', names)
            self.assertIn('03-现网产品树参考.csv', names)
            self.assertIn('04-国家与默认平台参考.csv', names)
            sample_txt = zf.read('01-待处理型号与规格样本.csv').decode('utf-8-sig')
            self.assertIn('Nova X99 Special', sample_txt)

        # viewer 不可调用 parse-mapping
        map_csv = (
            '产业,品牌,原始型号,原始型号规格,标准品牌,标准型号,系列,配置1,配置2,网络制式,材质,颜色,确认新增型号,备注\n'
            '手机,HUAWEI,Nova X99 Special,12+256GB / WeirdColor Token99GB,HUAWEI,Nova X99,Nova,12+256GB,,,,星空蓝,是,人工拍板\n'
        ).encode('utf-8-sig')
        map_b64 = base64.b64encode(map_csv).decode('ascii')
        st_v, _, _ = self.call('POST', '/api/tables/raw-clean/parse-mapping', {'fileBase64': map_b64}, cookie=viewer_cookie)
        self.assertEqual(st_v, 403)

        st_m, parsed_m, _ = self.call('POST', '/api/tables/raw-clean/parse-mapping', {'fileBase64': map_b64}, cookie=admin_cookie)
        self.assertEqual(st_m, 200, parsed_m)
        self.assertTrue(parsed_m['ok'])
        self.assertEqual(parsed_m['appliedRows'], 1)
        self.assertIn('手机|HUAWEI|Nova X99 Special|12+256GB / WeirdColor Token99GB', parsed_m['specMap'])

        # 带着解析出的映射重跑 preview，验证命中「确认映射命中」与颜色纠偏
        decisions2 = {
            'updateMode': 'replace',
            'modelMap': parsed_m['modelMap'],
            'specMap': parsed_m['specMap'],
            'seriesMap': parsed_m['seriesMap'],
            'confirmedNewProducts': parsed_m['confirmedNewProducts'],
        }
        st_p2, prev2, _ = self.call(
            'POST',
            '/api/tables/raw-clean/preview',
            {'fileBase64': b64, 'decisions': decisions2},
            cookie=admin_cookie,
        )
        self.assertEqual(st_p2, 200, prev2)
        self.assertGreaterEqual((prev2.get('transformStats') or {}).get('确认映射命中', 0), 1)
        self.assertEqual(prev2['cleanedSample'][0]['型号'], 'Nova X99')
        self.assertEqual(prev2['cleanedSample'][0]['颜色'], '星空蓝')

        # 触发 apply 持久化 specMap 到 raw-aliases.json，并在无 decisions 重跑预览时自动生效
        st_apply, res_apply, _ = self.call(
            'POST',
            '/api/tables/raw-clean/apply',
            {'fileBase64': b64, 'decisions': {**decisions2, 'updateMode': 'incremental'}, 'mode': 'upsert'},
            cookie=admin_cookie,
        )
        self.assertEqual(st_apply, 200, res_apply)

        st_p3, prev3, _ = self.call(
            'POST',
            '/api/tables/raw-clean/preview',
            {'fileBase64': b64, 'decisions': {'updateMode': 'incremental'}},
            cookie=admin_cookie,
        )
        self.assertEqual(st_p3, 200, prev3)
        self.assertGreaterEqual(prev3.get('savedAliasesApplied', 0), 1)
        self.assertEqual(prev3['cleanedSample'][0]['型号'], 'Nova X99')
        self.assertEqual(prev3['cleanedSample'][0]['颜色'], '星空蓝')
