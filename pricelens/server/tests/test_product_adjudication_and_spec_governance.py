import copy
import json
import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), '..')))

import entity_check
import server as srv
import spec_governance
import store as store_mod


def _make_price_row(
    rid,
    week,
    cc='SA',
    industry='穿戴',
    brand='APPLE',
    model='Watch Ultra 3',
    c1='',
    c2='',
    c3='',
    c4='',
    net='',
    mat='',
    color='Black',
    platform='Jarir',
    store='Jarir',
    price='3000',
    fx='3.75',
    trusted='',
):
    usd = str(round(float(price) / float(fx), 2)) if price and fx else ''
    return {
        '行ID': rid,
        '周': week,
        '版本': 'v1',
        '版本说明': '',
        '采信': trusted,
        '采集日期': '2026-12-02',
        '国家编码': cc,
        '国家名': '沙特' if cc == 'SA' else cc,
        '区域': '中东非',
        '币种': 'SAR',
        '汇率(本币/美元)': fx,
        '产业': industry,
        '品牌': brand,
        '型号': model,
        '系列': '',
        '配置1': c1,
        '配置2': c2 or net,
        '配置3': c3 or mat,
        '配置4': c4,
        '配置5': '',
        '颜色': color,
        'SKU': '',
        '平台': platform,
        '店铺': store,
        '平台成交价': price,
        '平台划线价': price,
        '折扣率': '0%',
        '平台成交价(美元)': usd,
        '平台划线价(美元)': usd,
        '是否套装': '否',
        '分期': '',
        '促销权益': '',
        '链接': 'https://example.com/item',
        '截图': '',
    }


class TestProductAdjudicationAndSpecGovernance(unittest.TestCase):
    def test_scan_spec_fragments_detects_time_relay_empty_mixed_and_subset(self):
        rows = [
            # Apple Watch Ultra 3：W23-W30 蓝牙 → W31-W49 <空>（典型时间接力漂移）
            _make_price_row('r1', '2026W23', net='蓝牙', color='Black', price='3000'),
            _make_price_row('r2', '2026W30', net='蓝牙', color='Natural', price='2999'),
            _make_price_row('r3', '2026W31', net='', color='Black', price='2999'),
            _make_price_row('r4', '2026W49', net='', color='Natural', price='2999'),
            _make_price_row('r5', '2026W23', net='蓝牙', mat='titanium', color='Milanese', price='3375'),
            _make_price_row('r6', '2026W31', net='', mat='titanium', color='Milanese', price='3375'),
            # Huawei Watch GT 6 Pro：46mm 混入空规格与残缺子集 titanium
            _make_price_row('g1', '2026W45', brand='HUAWEI', model='Watch GT 6 Pro', c1='46mm', price='1200'),
            _make_price_row('g2', '2026W46', brand='HUAWEI', model='Watch GT 6 Pro', c1='46mm', price='1200'),
            _make_price_row('g3', '2026W47', brand='HUAWEI', model='Watch GT 6 Pro', c1='46mm', price='1200'),
            _make_price_row('g4', '2026W48', brand='HUAWEI', model='Watch GT 6 Pro', c1='46mm', price='1200'),
            _make_price_row('g5', '2026W49', brand='HUAWEI', model='Watch GT 6 Pro', c1='', price='1200'),
            _make_price_row('g6', '2026W48', brand='HUAWEI', model='Watch GT 6 Pro', c1='46mm', mat='titanium', price='1500'),
            _make_price_row('g7', '2026W49', brand='HUAWEI', model='Watch GT 6 Pro', c1='', mat='titanium', price='1500'),
        ]
        res = spec_governance.scan_spec_fragments(rows)
        self.assertEqual(res['flaggedCount'], 2)
        by_model = {it['model']: it for it in res['items']}

        wu3 = by_model['Watch Ultra 3']
        self.assertIn('time_relay', wu3['issueKinds'])
        self.assertIn('empty_mixed', wu3['issueKinds'])
        self.assertTrue(any(r['action'] == 'strip_dim' and r['dim'] == '配置2' for r in wu3['recommendations']))

        gt6 = by_model['Watch GT 6 Pro']
        self.assertIn('empty_mixed', gt6['issueKinds'])
        self.assertIn('partial_subset', gt6['issueKinds'])

    def test_entity_check_6dim_detects_new_full_specs_and_missing_active_specs(self):
        store_tables = {
            '国家默认平台': [{'国家编码': 'SA', '国家名': '沙特', '区域': '中东非', '币种': 'SAR', '默认平台': 'Jarir'}],
            '产品树': [{'产业': '穿戴', '品牌': 'APPLE', '型号': 'Watch Ultra 3', '系列': 'Ultra', '配置1': '', '配置2': '', '配置3': '', '配置4': ''}],
            '时间匹配': [{'周': '2026W48'}, {'周': '2026W49'}],
            '价格主表': [
                _make_price_row('p1', '2026W47', net='蓝牙', price='3000'),
                _make_price_row('p2', '2026W48', net='蓝牙', price='3000'),
            ],
        }
        # 新导入 W49 把「蓝牙」丢弃变成了 <空>（且多出一行材质=titanium）
        incoming = [
            (2, _make_price_row('n1', '2026W49', net='', price='2999')),
            (3, _make_price_row('n2', '2026W49', net='', mat='titanium', price='3399')),
        ]
        ec = entity_check.build_entity_check('价格主表', incoming, store_tables)
        self.assertEqual(ec['summary']['newFullSpecCount'], 2)
        labels = {x['specLabel'] for x in ec['newFullSpecs']}
        self.assertIn('（空配置）', labels)
        self.assertIn('titanium', labels)
        self.assertEqual(ec['summary']['missingActiveSpecCount'], 1)
        miss = ec['missingActiveSpecs'][0]
        self.assertTrue(miss['hasDriftReplacement'])
        self.assertEqual([m['label'] for m in miss['missingSpecs']], ['蓝牙'])

    @unittest.skipUnless(
        os.path.exists(os.path.join(os.path.dirname(__file__), '..', 'data', 'tables', '价格主表.csv')),
        '本机或 CI 环境未包含本地 gitignored server/data/tables，跳过真实底表端到端测试',
    )
    def test_store_product_adjudication_and_governance_apply_end_to_end(self):
        src_data = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', 'data'))
        with tempfile.TemporaryDirectory() as tmp:
            # 复制轻量最小表集，避免动正式数据目录
            import shutil
            shutil.copytree(os.path.join(src_data, 'tables'), os.path.join(tmp, 'tables'))
            catalog = os.path.join(src_data, 'link-catalog.json')
            if os.path.isfile(catalog):
                shutil.copy2(catalog, tmp)
            st = store_mod.Store(tmp)

            # 1) 国家×产品聚合队列与单产品全周轨道详情
            prods = st.adjudication_products(queue='all', limit=20)
            self.assertIn('items', prods)
            self.assertIn('counts', prods)
            if prods['items']:
                first = prods['items'][0]
                detail = st.adjudication_product_detail(first['seriesId'])
                self.assertEqual(detail['seriesId'], first['seriesId'])
                self.assertGreater(len(detail['weeks']), 0)
                self.assertGreater(len(detail['tracks']), 0)
                # 尝试用 smoothPicks 整品原子提交（或按首轨道 lockPicks 提交）
                picks_map = detail['smoothPicks'] or (detail['tracks'][0]['lockPicks'] if detail['tracks'] else {})
                if picks_map:
                    picks_list = [{'groupId': g, 'rowId': r} for g, r in list(picks_map.items())[:2]]
                    res_adopt = st.adjudication_adopt_picks(picks_list, operator='tester')
                    self.assertTrue(res_adopt['ok'])

            # 2) 规格碎片扫描与 strip_dim / confirm_independent 无损执行（在隔离临时副本中构造可控碎片，避免依赖未清洗脏底表）
            wu3_base = next(
                (r for r in st.tables['价格主表']
                 if (r.get('国家编码') or '').strip() == 'SA'
                 and (r.get('产业') or '').strip() == '穿戴'
                 and (r.get('型号') or '').strip() == 'Watch Ultra 3'),
                None,
            )
            self.assertIsNotNone(wu3_base)
            frag_a = dict(wu3_base, 行ID='R9999901', 周='2026W49', 配置3='')
            frag_b = dict(wu3_base, 行ID='R9999902', 周='2026W50', 配置3='蓝牙')
            st.tables['价格主表'].extend([frag_a, frag_b])
            if '看板价格表' in st.tables:
                d_cols = set(st.columns.get('看板价格表') or ())
                st.tables['看板价格表'].extend([
                    {k: v for k, v in frag_a.items() if k in d_cols},
                    {k: v for k, v in frag_b.items() if k in d_cols},
                ])
            scan = st.spec_fragments_scan(cc='SA', industry='穿戴')
            self.assertGreaterEqual(scan['flaggedCount'], 1)
            wu3 = next((x for x in scan['items'] if x['model'] == 'Watch Ultra 3'), None)
            self.assertIsNotNone(wu3)
            existing_urls = {r['行ID']: r['链接'] for r in st.tables['链接运营表']}
            out = st.spec_governance_apply(
                {'action': 'strip_dim', 'industry': '穿戴', 'brand': 'APPLE', 'model': 'Watch Ultra 3', 'dim': '配置3', 'cc': 'SA'},
                operator='tester',
            )
            self.assertTrue(out['ok'])
            self.assertGreater(out['updatedRows'], 0)
            if st.independent_links:
                self.assertTrue(all(r['行ID'] in existing_urls and existing_urls[r['行ID']] == r['链接']
                                    for r in st.tables['链接运营表']))
            gov_file = os.path.join(tmp, spec_governance.GOV_FILENAME)
            self.assertTrue(os.path.exists(gov_file))
            with open(gov_file, encoding='utf-8') as f:
                gov_doc = json.load(f)
            self.assertIn({'dim': '配置3', 'cc': 'SA'}, gov_doc['ignoredDims'].get('穿戴|APPLE|Watch Ultra 3', []))

            # 3) 校验路由权限白名单（dashboard 模式必须 404，full/datatool 允许）
            for path in (
                '/api/price-adjudication/products',
                '/api/price-adjudication/products/0123456789abcd',
                '/api/spec-governance/scan',
                '/api/spec-governance/apply',
            ):
                self.assertFalse(srv._is_known_protected_path(path, app_mode='dashboard'))
                self.assertTrue(srv._is_known_protected_path(path, app_mode='full'))
                self.assertTrue(srv._is_known_protected_path(path, app_mode='datatool'))


if __name__ == '__main__':
    unittest.main()
