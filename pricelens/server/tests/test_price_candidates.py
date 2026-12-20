"""价格候选与采信核心单测（REQ-01..08, REQ-12）：
1. 价格主表新增「颜色」「店铺」列 + 旧格式文件缺列补空 + 15 列自然键（含同日期/同店铺/同颜色撞键提示）；
2. 三端共享 JSON 向量测试（Store._pick_week_row 对齐 aggregate.minPriceOfRows & priceReference.pickWeekRow）；
3. 版本说明纯注释不进键；
4. 后续补充：pack 候选列与按组基准价、服务端同组唯一采信与并发控制、异常文案。
"""
import json
import os
import sys
import unittest

SERVER = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ROOT = os.path.dirname(SERVER)
sys.path.insert(0, SERVER)

from tests.test_data_service import TempDataTest, price_row  # noqa: E402
import tables as T  # noqa: E402
from store import Store  # noqa: E402

VECTORS_PATH = os.path.join(ROOT, 'shared', 'pick_candidate_vectors.json')


class PickCandidateVectorPythonTest(unittest.TestCase):
    """共享 JSON 向量（REQ-07）：锁死 Store._pick_week_row 的所有分支与平局规则。"""

    def test_all_shared_vectors(self):
        with open(VECTORS_PATH, encoding='utf-8') as f:
            data = json.load(f)
        self.assertGreaterEqual(len(data['cases']), 15)
        for case in data['cases']:
            with self.subTest(case=case['name']):
                rows = []
                for item in case['rows']:
                    if item.get('inScope', True) is False:
                        continue
                    rows.append({
                        '行ID': item.get('rowId') or '',
                        '平台成交价': '' if item.get('price') is None else str(item['price']),
                        '平台成交价(美元)': '' if item.get('priceUsd') is None else str(item['priceUsd']),
                        '平台划线价': '' if item.get('rrp') is None else str(item['rrp']),
                        '平台划线价(美元)': '' if item.get('rrpUsd') is None else str(item['rrpUsd']),
                        '采集日期': item.get('crawledAt') or '',
                        '是否套装': '是' if item.get('bundle') else '否',
                        '采信': '是' if item.get('trusted') else '',
                    })
                picked = Store._pick_week_row(
                    rows,
                    median_deal=case.get('medianDealLocal'),
                    ref_price_usd=case.get('refPriceUsd'),
                )
                actual = picked['行ID'] if picked is not None else None
                self.assertEqual(actual, case['expectedRowId'], f"vector {case['name']} failed")


class PriceCandidateSchemaAndKeyTest(TempDataTest):
    """REQ-01..04：颜色/店铺可选列、旧文件兼容、15 列自然键、版本说明纯注释。"""

    def test_old_csv_without_color_and_store_loads_cleanly(self):
        path = T.table_path(self.dir, '价格主表')
        cols, rows = T.read_table(path)
        old_cols = [c for c in cols if c not in ('颜色', '店铺')]
        T.write_table(path, old_cols, rows)
        schema, loaded = T.load_table(self.dir, '价格主表')
        self.assertIn('颜色', schema)
        self.assertIn('店铺', schema)
        self.assertEqual(schema.index('颜色'), schema.index('配置5') + 1)
        self.assertEqual(schema.index('店铺'), schema.index('平台') + 1)
        self.assertTrue(all(r['颜色'] == '' and r['店铺'] == '' for r in loaded))

    def test_different_color_store_date_coexist_same_version(self):
        store = Store(self.dir)
        base = price_row('', '2026W49', '2026-12-01', 'SA', '手机', 'HUAWEI', 'Pura 80', 3000, c1='12+256GB')
        r_black = {**base, '颜色': ' Obsidian Black ', '店铺': ' Amazon.sa '}
        r_white = {**base, '颜色': 'Pearl White', '店铺': 'Amazon.sa'}
        r_store2 = {**base, '颜色': 'Obsidian Black', '店铺': 'ThirdParty Store'}
        r_day2 = {**base, '采集日期': '2026-12-02', '颜色': 'Obsidian Black', '店铺': 'Amazon.sa'}
        out = store.apply('价格主表', [(2, r_black), (3, r_white), (4, r_store2), (5, r_day2)], reason='测试-多候选并存')
        self.assertEqual(out['summary']['new'], 4)
        saved_w49 = [r for r in store.tables['价格主表'] if r['周'] == '2026W49']
        self.assertEqual(len(saved_w49), 4)
        # 颜色与店铺仅去首尾空白，不做名录/变体改写
        self.assertIn(('Obsidian Black', 'Amazon.sa'), {(r['颜色'], r['店铺']) for r in saved_w49})

    def test_same_15_col_key_rejected_with_helpful_hint(self):
        store = Store(self.dir)
        base = price_row('', '2026W49', '2026-12-01', 'SA', '手机', 'HUAWEI', 'Pura 80', 3000, c1='12+256GB')
        r1 = {**base, '颜色': 'Black', '店铺': 'Amazon.sa', '版本说明': '上午'}
        r2 = {**base, '采集日期': '2026/12/1', '颜色': 'Black', '店铺': 'Amazon.sa', '版本说明': '下午'}
        # 批内重复（斜杠日期应规范化为同一天并命中撞键；版本说明不进键）
        res = store.validate('价格主表', [(2, r1), (3, r2)])
        self.assertEqual(res[0]['status'], 'new')
        self.assertEqual(res[1]['status'], 'error')
        self.assertTrue(any('同一周、同一采集日期、同一店铺、同一颜色已有一行' in x and '『版本』填 2' in x for x in res[1]['reasons']))
        # 写入 r1 后，再提同 15 列键的 r2（表内重复）同样被拒；把版本填 2 即可通过
        store.apply('价格主表', [(2, r1)], reason='测试-首条')
        res2 = store.validate('价格主表', [(2, r2)])
        self.assertEqual(res2[0]['status'], 'error')
        self.assertTrue(any('行键与表内' in x and '同一周、同一采集日期、同一店铺、同一颜色已有一行' in x for x in res2[0]['reasons']))
        r2_v2 = {**r2, '版本': '2'}
        res3 = store.validate('价格主表', [(2, r2_v2)])
        self.assertEqual(res3[0]['status'], 'new')

    def test_version_note_only_edit_does_not_affect_key_or_issues(self):
        store = Store(self.dir)
        before_issues = store.clean_issues()
        target = next(r for r in store.tables['价格主表'] if r['品牌'] == 'HUAWEI' and r['型号'] == 'Pura 80')
        before_key = T.row_key_of('价格主表', target)
        updated = {**target, '版本说明': '仅补充来源说明，不影响取价与异常'}
        self.assertEqual(T.row_key_of('价格主表', updated), before_key)
        store.apply('价格主表', [(1, updated)], reason='测试-改版本说明')
        after_issues = store.clean_issues()
        self.assertEqual([i['id'] for i in before_issues], [i['id'] for i in after_issues])


class PackCandidateFieldsAndRefPriceTest(TempDataTest):
    """REQ-05 + 结构决定 #1 / #4：数据包独立候选列 + 基准价/档位按组 1 票不漂移。"""

    def _decode_pack(self, pack):
        import base64
        import gzip
        return json.loads(gzip.decompress(base64.b64decode(pack['factPackB64'].encode('ascii'))))

    def test_pack_carries_cand_color_and_store_without_touching_seller_or_product_color(self):
        import pack_builder
        store = Store(self.dir)
        base = price_row('', '2026W49', '2026-12-01', 'SA', '手机', 'HUAWEI', 'Pura 80', 3000, c1='12+256GB')
        r1 = {**base, '颜色': 'Obsidian Black', '店铺': 'Amazon.sa'}
        store.apply('价格主表', [(2, r1)], reason='测试-候选打包')
        f = self._decode_pack(store.pack)
        self.assertIn('ccol', f['cols'])
        self.assertIn('cstore', f['cols'])
        self.assertIn('candColor', f['dict'])
        self.assertIn('candStore', f['dict'])
        self.assertIn('Obsidian Black', f['dict']['candColor'])
        self.assertIn('Amazon.sa', f['dict']['candStore'])
        # seller 仍维持占位符 '—'（不复用 seller）
        self.assertEqual(set(f['dict']['seller']), {pack_builder.EMPTY})
        # DimProduct.color 仍只承载次要配置（网络制式·材质），不被颜色列污染
        pura = next(p for p in store.pack['dims']['product'] if p['model_name'] == 'Pura 80' and p['cat1'] == '12+256GB')
        self.assertEqual(pura['color'], pack_builder.EMPTY)

    def test_ref_price_and_tier_vote_once_per_group(self):
        store = Store(self.dir)
        pura_before = next(p for p in store.pack['dims']['product'] if p['model_name'] == 'Pura 80' and p['cat1'] == '12+256GB')
        ref_before = pura_before['ref_price_usd']
        tier_before = dict(pura_before['tier_by_country'])

        # 在 2026W48 同组加 5 个更贵的颜色候选（价格 4500~4900，划线价 5500），因组内最低仍为 3000，
        # 每组只投 1 票 → 基准价与档位必须完全不变！
        base = next(r for r in store.tables['价格主表']
                    if r['周'] == '2026W48' and r['品牌'] == 'HUAWEI' and r['型号'] == 'Pura 80' and r['配置1'] == '12+256GB')
        extras = []
        for idx, col_name in enumerate(('Gold', 'Silver', 'Blue', 'Green', 'Red')):
            extras.append((idx + 2, {
                **base,
                '行ID': '',
                '颜色': col_name,
                '平台成交价': str(4500 + idx * 100),
                '平台划线价': '5500',
                '平台成交价(美元)': '',
                '平台划线价(美元)': '',
            }))
        store.apply('价格主表', extras, reason='测试-多颜色候选不拉偏基准价')
        pura_after = next(p for p in store.pack['dims']['product'] if p['model_name'] == 'Pura 80' and p['cat1'] == '12+256GB')
        self.assertEqual(pura_after['ref_price_usd'], ref_before)
        self.assertEqual(pura_after['tier_by_country'], tier_before)


class SingleAdoptionAndAnomalyCopyTest(TempDataTest):
    """REQ-08..12：同组唯一采信（多路径 + 原子切换 + 并发）、审计可恢复、异常口径稳定与文案更新。"""

    def _add_two_candidates(self, store):
        base = price_row('', '2026W49', '2026-12-01', 'SA', '手机', 'HUAWEI', 'Pura 80', 3000, c1='12+256GB')
        r1 = {**base, '颜色': 'Black', '店铺': 'Amazon.sa', '平台成交价': '3000', '平台成交价(美元)': ''}
        r2 = {**base, '颜色': 'White', '店铺': 'Amazon.sa', '平台成交价': '4200', '平台成交价(美元)': ''}
        store.apply('价格主表', [(2, r1), (3, r2)], reason='测试-两候选')
        w49 = [r for r in store.tables['价格主表'] if r['周'] == '2026W49']
        w49.sort(key=lambda r: float(r['平台成交价']))
        return w49[0], w49[1]

    def test_single_adoption_enforced_and_atomic_switch_allowed(self):
        from store import WriteRejected
        store = Store(self.dir)
        lo, hi = self._add_two_candidates(store)

        # 1) 同一批里把同组两行都设「采信=是」→ dryRun 校验报错 + apply 整批拒绝
        dry = store.validate('价格主表', [(1, {**lo, '采信': '是'}), (2, {**hi, '采信': '是'})])
        self.assertTrue(any(r['status'] == 'error' and '只能采信 1 条候选' in ''.join(r['reasons']) for r in dry))
        with self.assertRaises(WriteRejected):
            store.apply('价格主表', [(1, {**lo, '采信': '是'}), (2, {**hi, '采信': '是'})], reason='测试-同批双采信')

        # 2) 先采信 hi → 成功，且备份原因记录「采信」
        out1 = store.apply('价格主表', [(1, {**hi, '采信': '是'})], reason=f'采信-{hi["行ID"]}')
        self.assertIsNotNone(out1['backupId'])
        self.assertIn('采信', out1['backupId'])

        # 3) 再单独把 lo 改「采信=是」（未清 hi）→ 服务端拒绝！
        with self.assertRaises(WriteRejected) as ctx:
            store.apply('价格主表', [(1, {**lo, '采信': '是'})], reason='测试-单行双采信')
        self.assertTrue(any('只能采信 1 条候选' in ''.join(r['reasons']) for r in ctx.exception.results))

        # 4) 同一批原子切换（清 hi + 采信 lo）→ 一次备份、一次落盘成功！
        out2 = store.apply('价格主表', [(1, {**hi, '采信': ''}), (2, {**lo, '采信': '是'})], reason=f'采信-{lo["行ID"]}')
        self.assertEqual(out2['summary']['update'], 2)
        by_id = {r['行ID']: r for r in store.tables['价格主表']}
        self.assertEqual(by_id[hi['行ID']]['采信'], '')
        self.assertEqual(by_id[lo['行ID']]['采信'], '是')

        # 5) 恢复备份可回到未采信状态
        store.restore(out1['backupId'], operator='tester')
        by_id2 = {r['行ID']: r for r in store.tables['价格主表']}
        self.assertEqual(by_id2[hi['行ID']]['采信'], '')
        self.assertEqual(by_id2[lo['行ID']]['采信'], '')

    def test_concurrent_adoption_only_one_succeeds(self):
        import threading
        from store import WriteRejected
        store = Store(self.dir)
        lo, hi = self._add_two_candidates(store)
        barrier = threading.Barrier(2)
        outcomes = []
        lock = threading.Lock()

        def worker(row):
            barrier.wait()
            try:
                store.apply('价格主表', [(1, {**row, '采信': '是'})], reason=f'采信-{row["行ID"]}')
                with lock:
                    outcomes.append('ok')
            except WriteRejected:
                with lock:
                    outcomes.append('rejected')

        t1 = threading.Thread(target=worker, args=(lo,))
        t2 = threading.Thread(target=worker, args=(hi,))
        t1.start()
        t2.start()
        t1.join()
        t2.join()
        self.assertEqual(sorted(outcomes), ['ok', 'rejected'])
        trusted_count = sum(1 for r in store.tables['价格主表'] if r['周'] == '2026W49' and r['采信'] == '是')
        self.assertEqual(trusted_count, 1)

    def test_anomaly_copy_and_id_unchanged_after_adoption(self):
        store = Store(self.dir)
        lo, hi = self._add_two_candidates(store)
        # 3000 vs 4200 (+40% > 25%) → 触发 version_diff
        issues_before = [i for i in store.clean_issues() if i['kind'] == 'version_diff' and lo['行ID'] in i['rowIds']]
        self.assertEqual(len(issues_before), 1)
        self.assertEqual(issues_before[0]['kind'], 'version_diff')
        self.assertEqual(issues_before[0]['kindLabel'], '候选价差')
        self.assertIn('个候选价差', issues_before[0]['detail'])
        # 采信 hi 后，异常仍在、ID 不变（REQ-09 / REQ-11）
        store.apply('价格主表', [(1, {**hi, '采信': '是'})], reason=f'采信-{hi["行ID"]}')
        issues_after = [i for i in store.clean_issues() if i['kind'] == 'version_diff' and lo['行ID'] in i['rowIds']]
        self.assertEqual(len(issues_after), 1)
        self.assertEqual(issues_after[0]['id'], issues_before[0]['id'])

    def test_xlsx_and_csv_templates_include_color_and_store(self):
        import xlsx_io
        store = Store(self.dir)
        cols = store.template_columns('价格主表')
        self.assertIn('颜色', cols)
        self.assertIn('店铺', cols)
        # 导出 xlsx 再导入往返，颜色与店铺列完整保留（Mac / Windows 一致）
        lo, _ = self._add_two_candidates(store)
        raw = xlsx_io.write_xlsx(cols, [lo], '价格主表')
        parsed = store.parse_upload('价格主表', raw)
        self.assertEqual(len(parsed), 1)
        self.assertEqual(parsed[0][1]['颜色'], 'Black')
        self.assertEqual(parsed[0][1]['店铺'], 'Amazon.sa')


