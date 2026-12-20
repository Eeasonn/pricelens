"""国家维护表的乐观核对、子容量增量和隔离保护。仅使用测试目录。"""
import copy
from pathlib import Path
import sys
import unittest

HERE = Path(__file__).resolve().parent
sys.path[:0] = [str(HERE.parent), str(HERE)]
import maintenance_reconcile as rec
import ops_workbench as ops
import storage
from store import Store
from test_data_service import TempDataTest
from test_ops_workbench_20261217 import _make_multi_sheet_xlsx


URL = 'https://shop.example.com/item?region=aa&sku=1'
URL2 = 'https://shop.example.com/item?region=aa&sku=2'


class ReconcileTest(TempDataTest):
    def setUp(self):
        super().setUp()
        self.store = Store(self.dir, storage=storage.CsvStorage(self.dir))

    def runbook(self, data, **kwargs):
        return ops.import_pre_links_workbook(self.store, data, 'SA', **kwargs)

    def create(self, ind='手机', model='Phone', cap='8GB', network='', url=URL, brand='Example'):
        data = ('产业,平台,品牌,型号,配置1,配置2,链接,店铺,备注\n'
                f'{ind},Amazon,{brand},{model},{cap},{network},{url},本店,保留原备注\n')
        self.assertEqual(self.runbook(data.encode())['imported'], 1)
        return copy.deepcopy(next(r for r in self.store.tables['链接运营表'] if r.get('品牌') == brand))

    def links(self):
        return [r for r in self.store.tables['链接运营表'] if r['品牌'] in ('Example', 'VIVO')]

    @staticmethod
    def proof(old, code='A', action='容量细分', name='Phone', spec='8+128GB', url=URL):
        return dict(国家代码='SA', 产品编号=code, 平台='Amazon', 处理方式=action, 品牌=old['品牌'],
                    目标型号=name, 关注规格=spec, 目标网址=url, 原行ID=old['行ID'], 原型号=old['型号'],
                    原网址=old['链接'], 原记录校验=rec.fingerprint(old), 原容量=old['配置1'],
                    原制式=old['配置2'], 目标容量=spec.split(' / ')[0])

    @staticmethod
    def book(refs, ind='手机', active=None, status='在售', focus='关注', overrides=None,
             copy_proof=True, extra=None):
        def sheet(name, cols, items, start=7):
            return (name, ['H'+str(i) for i in range(len(cols))],
                    [[''] * len(cols)] * (start-2) + [cols] + items)
        products, rows = [], []
        for r in refs:
            code = r['产品编号']
            original = dict(r, **(overrides or {}))
            name = original.get('树型号', original['目标型号'])
            products.append([code, ind, original['品牌'], name, original['关注规格']])
            state = status if active is None or code in active else '未核实'
            rows.append([code, code, focus, state, original['目标网址'], 'Amazon · 已核原值'])
        sheets = [('目录', ['国家'], [['沙特']]),
                  sheet('公共产品树', ['产品编号', '品类', '品牌', '型号', '关注规格'], products),
                  sheet('沙特', ['产品编号', '原编号', '国家关注', 'Amazon 状态', 'Amazon 网址', '原表提示（导入时）'], rows)]
        if copy_proof:
            sheets.append(sheet(rec.SHEET, list(rec.HEADERS), [
                [r[c] for c in rec.HEADERS] for r in refs + (extra or [])
            ], 5))
        return _make_multi_sheet_xlsx(sheets)

    def test_one_old_ram_several_capacities_keeps_price_and_target_history_separate(self):
        old = self.create()
        id_before = ops._load_target_identity_locked(self.store)
        target_id = next(k for k,v in id_before['targets'].items() if v.get('source_row_id') == old['行ID'])
        prices = copy.deepcopy(self.store.tables['价格主表'])
        refs = [self.proof(old), self.proof(old, 'B', spec='8+256GB')]
        data = self.book(refs[::-1])
        ans = self.runbook(data)
        self.assertEqual((ans['imported'], ans['refined'], ans['issues'], ans['deleted']), (2, 1, [], 0))
        changed = {r['配置1']: r for r in self.links()}
        self.assertEqual(set(changed), {'8+128GB', '8+256GB'})
        self.assertEqual(changed['8+128GB']['行ID'], old['行ID'])
        self.assertEqual(changed['8+128GB']['备注'], '保留原备注')
        self.assertEqual(changed['8+256GB']['备注'], '')
        doc = ops._load_target_identity_locked(self.store)
        self.assertEqual(doc['targets'][target_id]['status'], 'deleted')
        self.assertEqual(len([x for x in doc['targets'].values()
                              if x.get('url') == URL and x.get('status') != 'deleted']), 2)
        self.assertEqual(self.store.tables['价格主表'], prices)
        again = self.runbook(data)
        self.assertEqual((again['imported'], again['unchanged'], again['issues']), (0, 2, []))

    def test_split_can_arrive_in_either_order(self):
        old = self.create(model='Phone 5G')
        refs = [self.proof(old, code, spec=cap + ' / 5G') for code, cap in
                [('A','8+128GB'), ('B','8+256GB'), ('C','8+512GB')]]
        for picked in ('B','A','C'):
            ans = self.runbook(self.book(refs, active=[picked]))
            self.assertEqual((ans['imported'], ans['issues']), (1, []))
        self.assertEqual({r['配置1'] for r in self.links()}, {'8+128GB', '8+256GB', '8+512GB'})
        self.assertTrue(all(r['配置2'] == '5G' and r['型号'] == 'Phone' for r in self.links()))
        self.assertEqual(self.runbook(self.book(refs))['imported'], 0)

    def test_cannot_transfer_a_changed_url_between_capacities(self):
        old = self.create()
        refs = [self.proof(old), self.proof(old, 'B', spec='8+256GB')]
        self.runbook(self.book(refs, active=['B']))
        self.store.apply('链接运营表', [(2, dict(self.links()[0], 链接=URL2))], reason='模拟运营同事换链')
        ans = self.runbook(self.book(refs, active=['A']))
        self.assertEqual((ans['imported'], len(ans['issues'])), (0, 1))
        self.assertEqual([r['链接'] for r in self.links()], [URL2])

    def test_tablet_chosen_link_only_for_unchanged_prior_and_exact_target(self):
        old = self.create('平板', 'Tab FE+', '8+128GB', 'WiFi')
        ref = self.proof(old, action='主备分列', name="Tab FE+ 13.1'",
                         spec='13.1" / WiFi / 8+128GB', url=URL2)
        data = self.book([ref], '平板', overrides={'树型号':'Tab FE+'})
        for different in [
            {'目标网址': URL2 + '&seller=3'}, {'关注规格':'13.1" / LTE / 8+128GB'}, {'树型号':'Tab FE'},
            {'关注规格':'13.1" / WiFi / 6+128GB'}, {'品牌':'Other'}
        ]:
            bad = self.book([ref], '平板', overrides={'树型号':'Tab FE+', **different})
            ans = self.runbook(bad)
            self.assertEqual((ans['imported'], len(ans['issues'])), (0, 1))
            self.assertEqual(self.links(), [old])
        ans = self.runbook(data)
        self.assertEqual((ans['imported'], ans['deleted'], ans['issues']), (1, 0, []))
        self.assertEqual(self.links(), [dict(old, 链接=URL2, 型号="Tab FE+ 13.1'")])
        self.assertEqual(self.runbook(data)['imported'], 0)

    def test_no_activation_by_archived_or_unselected_rows(self):
        old = self.create()
        x = self.proof(old)
        for opts in [dict(status='暂停'), dict(status='不采'), dict(focus='不关注'),
                     dict(status='未核实'), dict(focus='待确认')]:
            try:
                result = self.runbook(self.book([x], **opts))
            except ValueError as exc:
                self.assertIn('没有已确认', str(exc))
            else:
                self.assertEqual(result['imported'], 0)
            self.assertEqual(self.links(), [old])
        with self.assertRaisesRegex(ValueError, '增量'):
            self.runbook(self.book([x]), mode='replace')

    def test_prior_snapshot_includes_manual_clear_pause_notes_and_source(self):
        old = self.create('平板', 'Pad', '4+128GB', 'WiFi')
        ref = self.proof(old, action='主备分列', name="Pad 11'", spec='11" / WiFi / 4+128GB', url=URL2)
        data = self.book([ref], '平板', overrides={'树型号':'Pad'})
        for delta in [dict(链接=''),dict(销售状态='该渠道不售'),dict(备注='人工'),dict(链接来源='自动'),dict(店铺='其他')]:
            new = dict(old, **delta)
            self.store.apply('链接运营表', [(2, new)], reason='测试并发')
            ans = self.runbook(data)
            self.assertEqual((ans['imported'], len(ans['issues'])), (0, 1))
            self.assertEqual(self.links(), [new])

    def test_explicitly_recovered_address_and_cleared_again(self):
        old = self.create('穿戴', 'Time', '42mm')
        blank = dict(old, 链接='')
        self.store.apply('链接运营表', [(2, blank)], reason='测试找回')
        data = self.book([self.proof(blank, action='补回原址', name='Time', spec='42mm')], '穿戴')
        self.assertEqual(self.runbook(data)['imported'], 1)
        self.assertEqual(self.links()[0]['行ID'], old['行ID'])
        self.assertEqual(self.runbook(data)['unchanged'], 1)
        self.store.apply('链接运营表', [(2, blank)], reason='不改备注直接清空')
        self.store = Store(self.dir, storage=storage.CsvStorage(self.dir))
        refused = self.runbook(data)
        self.assertEqual(refused['imported'], 0)
        self.assertIn('又被清空', refused['issues'][0]['原因'])
        self.assertFalse(self.links()[0]['链接'])

    def test_alternative_variants_must_never_collapse(self):
        old = self.create('穿戴', 'Time', '42mm')
        refs = [self.proof(old, 'A', '分版本采集', 'Time', '42mm'),
                self.proof(old, 'B', '分版本采集', 'Time', '42mm Milanese', URL2)]
        result = self.runbook(self.book(refs, '穿戴'))
        self.assertEqual((result['imported'],len(result['issues'])), (0,2))
        self.assertEqual(self.links(),[old])
        for spec in ['42mm NFC','42mm Music','42mm HYROX','42mm Alpine Loop']:
            x = self.proof(old, action='分版本采集', name='Time',spec=spec)
            self.assertEqual(self.runbook(self.book([x], '穿戴', copy_proof=False))['imported'],0)

    def test_shape_and_music_must_be_catalogued_in_same_brand(self):
        tree = [dict(品牌='Maker',产业='穿戴',型号=n) for n in
                ['Time (Square)','Time (Round)','Run 2','Run 2 Music']]
        self.assertEqual(rec.wear_model(tree, 'Maker','Time','Round'), 'Time (Round)')
        self.assertEqual(rec.wear_model(tree, 'Maker','Run 2','Non Music'), 'Run 2')
        self.assertEqual(rec.wear_model(tree, 'Maker','Run 2','Music'), 'Run 2 Music')
        self.assertFalse(rec.wear_model(tree,'Other','Time','Round'))
        self.assertFalse(rec.wear_model(tree[:1],'Maker','Time','Square'))
        self.assertFalse(rec.wear_model(tree,'Maker','Time','Square Design, NFC'))

    def test_malformed_or_outdated_sheet_identifiers(self):
        old = self.create()
        ref = self.proof(old)
        with self.assertRaisesRegex(ValueError, '重复'):
            self.runbook(self.book([ref], extra=[ref]))
        for delta in [dict(原行ID='L0099999'), dict(原记录校验='stale'), dict(处理方式='无条件导入'),
                      dict(原网址=URL2),dict(目标容量='8+512GB')]:
            result = self.runbook(self.book([dict(ref, **delta)]))
            self.assertEqual((result['imported'], len(result['issues'])), (0,1))
        self.assertEqual(self.links(),[old])

    def test_only_explicitly_verified_memory_correction_can_change_the_ram(self):
        old = self.create(model='Phone FE')
        ref = self.proof(old,name='Phone FE',spec='6+256GB')
        self.assertEqual(self.runbook(self.book([ref]))['imported'],0)
        self.assertEqual(self.runbook(self.book([dict(ref,处理方式='更正容量')]))['imported'],1)
        self.assertEqual(self.links(),[dict(old,配置1='6+256GB')])

    def test_new_address_must_not_take_another_models_link(self):
        old = self.create('平板', 'Tab', '4+64GB', 'WiFi')
        self.create('平板', 'Different', '4+64GB', 'WiFi', URL2)
        ref = self.proof(old, action='主备分列', name="Tab 11'", spec='11" / WiFi / 4+64GB', url=URL2)
        ans = self.runbook(self.book([ref], '平板', overrides={'树型号':'Tab'}))
        self.assertEqual(ans['imported'], 0)
        self.assertIn('其他型号', ans['issues'][0]['原因'])
        self.assertEqual(self.links()[0], old)

    def test_reassigned_identifier_or_different_country_never_leaks_source(self):
        old = self.create()
        row = dict(old, 国家='DE')
        self.store.apply('链接运营表', [(2, row)], reason='模拟旧记录迁移其他国家')
        ref = self.proof(old)
        result = self.runbook(self.book([ref]))
        self.assertEqual((result['imported'],len(result['issues'])), (0,1))
        self.assertEqual(result['issues'][0].get('原行ID'), '')
        self.assertEqual(result['issues'][0].get('原有链接'), '')
        self.assertEqual(self.links(), [row])


if __name__ == '__main__':
    unittest.main()
