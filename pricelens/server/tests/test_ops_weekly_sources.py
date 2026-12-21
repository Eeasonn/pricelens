"""当周采前/采后复核。只验证采集目标，导入不得改动任何在售网址。"""
import copy
import json
import os
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))
sys.path.insert(0, HERE)

import ops_workbench as ops  # noqa: E402
import storage  # noqa: E402
import tables as T  # noqa: E402
from store import Store  # noqa: E402
from test_data_service import write_fixture  # noqa: E402
from test_ops_workbench_20261217 import _make_multi_sheet_xlsx as book  # noqa: E402


def link(**fields):
    row = dict.fromkeys(T.TABLES['链接运营表']['columns'], '')
    row.update(行ID='L0000001', 国家='MY', 产业='手机', 平台='Shopee', 品牌='VIVO',
               型号='Y21', 配置1='6+128GB', 配置2='5G', 销售状态='在售', 链接来源='人工',
               链接='https://shopee.com.my/product/123/456')
    row.update(fields)
    return row


def notice(pre, **fields):
    row = {**pre, '采集链接': pre['链接'], '问题类型': '缺货', '行ID': 'Q001', '周': '2026W51'}
    row.update(fields)
    return row


class WeeklySourceTests(unittest.TestCase):
    def setUp(self):
        work = tempfile.TemporaryDirectory(prefix='pl-weekly-source-')
        self.addCleanup(work.cleanup)
        write_fixture(work.name)
        self.store = Store(work.name, storage=storage.CsvStorage(work.name))
        self.store.tables['国家默认平台'].append(
            dict(行ID='C0000099', 国家编码='MY', 国家名='马来西亚', 默认平台='Shopee'))

    def resolve(self, links, row):
        self.store.tables['链接运营表'] = links
        return ops._resolve_pre_target_locked(self.store, row)['preLinkId']

    def test_blank_platforms_and_screenshot_failures_do_not_request_link_edits(self):
        base = dict(period='2026-12-16', country_region='MY', category='Phone', platform='Shopee',
                    brand='VIVO', model='Y21', sku='6+128GB', URL='', 异常类型='url_empty',
                    最终状态='WRONG_URL', 具体原因='源表平台为空')
        sheet = '未入全量_具体原因'
        empty = book([(sheet, list(base), [base])])
        before = self.store.tables_version()
        blank = ops.import_post_review_workbook(self.store, empty)
        self.assertEqual((blank['skippedPlaceholders'], blank['imported']), (1, 0))
        self.assertEqual(before, self.store.tables_version())
        missing = dict(base, 异常类型='phase1_terminal_failure', 最终状态='MISSING_SCREENSHOT',
                       URL='https://example.com/retry', 具体原因='未加载截图')
        dead = dict(missing, URL='https://example.com/dead', 具体原因='source_url_dead:amazon_http404_page_not_found')
        limit = dict(missing, 异常类型='价格不可见', 具体原因='platform_rate_limit_pending：限速')
        incomplete = dict(base, 异常类型='页面不可用/平台错配', 具体原因='delisted_404：回传没有原网址')
        raw = book([(sheet, list(base), [base, missing, dead, limit, incomplete])])
        res = ops.import_post_review_workbook(self.store, raw)
        self.assertEqual((res['skippedPlaceholders'], res['skippedTechnical'], res['skippedIncomplete']), (1, 2, 1))
        row, = self.store.tables['采后确认表']
        self.assertEqual((row['采集链接'], row['问题类型']), (dead['URL'], '需换链'))

    def test_discount_missing_category_requires_unambiguous_page_and_both_prices(self):
        item = dict(platform='Shopee', country_region='MY', screenshot_name='w.png', URL='https://example.com/b')
        full = dict(item, period='2026-12-16', category='Wearables', brand='HUAWEI', model='Band 10',
                    sku='', sell_local='99.00', rrp_local='230')
        issue = dict(item, in_full='Y', row_key='W42', sell_local='99', rrp_local='230.00')
        def file(facts, review):
            return book([('全量数据', list(full), facts), ('高折扣加强复核', list(review), [review])])
        for fields in [dict(in_full='N'), dict(category='未知品类'), dict(rrp_local='240'), dict(sell_local=''),
                       dict(URL=item['URL']+'?seller=2'), dict(country_region='SG'), dict(platform='Amazon')]:
            with self.subTest(fields=fields), self.assertRaises(ValueError):
                ops.import_post_review_workbook(self.store, file([full], dict(issue, **fields)))
        with self.assertRaises(ValueError):
            ops.import_post_review_workbook(self.store, file([full, dict(full, category='Audio')], issue))
        self.assertFalse(self.store.tables['采后确认表'])
        raw = file([full, dict(full, category='Audio', country_region='SG')], issue)
        answer = ops.import_post_review_workbook(self.store, raw)
        self.assertEqual(answer['manualReview'], [])
        row, = self.store.tables['采后确认表']
        self.assertEqual((row['国家'], row['产业'], row['品牌'], row['型号']), ('MY', '穿戴', 'HUAWEI', 'Band 10'))
        self.assertTrue(all(not row[c] for c in T.CONFIG_COLS))
        self.assertEqual(ops.import_post_review_workbook(self.store, raw)['summary']['unchanged'], 1)

    def test_replaying_previous_batch_does_not_replace_current_primary_screenshot(self):
        item = dict(period='2026-12-16', country_region='MY', platform='Shopee', category='Phone', brand='VIVO',
                    model='Y21', sku='6+128GB', row_key='r1', URL='https://example.com/y21',
                    issue_type='OUT_OF_STOCK', screenshot_name='old.png', reason='old')
        raw = book([('OUT_OF_STOCK', list(item), [item])])
        newer = book([('OUT_OF_STOCK', list(item), [dict(item, screenshot_name='new.png', reason='new')])])
        for data in (raw, newer):
            ops.import_post_review_workbook(self.store, data)
        existing, = self.store.tables['采后确认表']
        self.assertEqual(existing['截图'], 'new.png')
        self.assertEqual(len(ops._parse_source_evidence(existing['来源引用'])['sources']), 2)
        existing['型号'] = 'Y21 5G'
        existing['备注'] = '已核实源型号'
        snapshot = copy.deepcopy(existing)
        self.assertEqual(ops.import_post_review_workbook(self.store, raw)['summary']['unchanged'], 1)
        self.assertEqual(self.store.tables['采后确认表'], [snapshot])

    def test_later_price_receipt_requires_exact_input_and_unchanged_later_quote(self):
        old = dict(国家='MY', 周='2026W51', 平台='Shopee', 产业='穿戴', 品牌='HUAWEI', 型号='Band 10')
        ref = ops._source_ref('不可采_没货', 2, 'R2', 'a.png', 'batch_abc', url='https://example.com/p')
        old['来源引用'] = ops._encode_source_evidence([ref])
        price = dict(行ID='P00001', 国家编码='MY', 周='2026W51', 平台='Shopee', 产业='穿戴', 品牌='HUAWEI',
                     型号='Band 10', 采集日期='2026-12-17', 平台成交价='200', 链接=ref['url'], 截图='b.png')
        self.store.tables['价格主表'] = [price]
        def proof(day):
            rec = dict(priceId=price['行ID'], observedDate=day, priceDigest=ops._receipt_digest(price))
            with open(os.path.join(self.store.data_dir, 'ops-superseded-receipts.json'), 'w', encoding='utf-8') as f:
                json.dump({'version': 1, 'files': {'abc': {ops._receipt_digest(ref): rec}}}, f)
        def matches(sha='abc'):
            return ops._superseded_post_sources(self.store, [(1, old)], sha)
        self.assertEqual(matches(), set())
        proof('2026-12-16')
        self.assertEqual(matches(), {1})
        self.assertEqual(matches('def'), set())
        price['链接'] += '?seller=2'
        self.assertEqual(matches(), set())
        price['链接'] = ref['url']
        price['平台成交价'] = '180'
        self.assertEqual(matches(), set())
        proof('2026-12-17')
        self.assertEqual(matches(), set())
        proof('2026-12-09')
        self.assertEqual(matches(), set())

    def test_current_catalog_never_chooses_between_two_addresses_during_governance(self):
        current = link()
        auto = link(行ID='L0000002', 链接来源='自动', 链接='https://example.org/other')
        with self.assertRaisesRegex(ValueError, '地址不同'):
            T.preferred_merged_link(current, auto, independent=True)
        self.assertIs(T.preferred_merged_link(auto, current), current)
        self.assertIs(T.preferred_merged_link(current, dict(auto, 链接=current['链接']), independent=True), current)

    def test_labeled_pc_specs_keep_cpu_and_parse_the_two_capacity_labels(self):
        for s, c, cpu in [
            ('i5-13420H | RAM:16 | STO:512', '16+512GB', 'i5-13420H'),
            ('i7-1260P  | RAM:16 | STO:1TB', '16+1TB', 'i7-1260P'),
            ('U5 155H | ram:32GB | sto: 1 TB', '32+1TB', 'U5 155H'),
        ]:
            parsed = ops.parse_sku_into_slots('PC', s)
            self.assertEqual((parsed['配置1'], parsed['配置2']), (c, cpu))
        for s in ('i5 | RAM:16 | STO:', 'i5 | RAM:16 | STO:8', 'i5 | RAM:16 | STO:512 | STO:256',
                  'i5 | RAM:16 | STO:512 / 1024', 'i5 | RAM:0 | STO:512', 'i5 | RAM:16 | STO:0TB'):
            self.assertNotIn('+', ops.parse_sku_into_slots('PC', s)['配置1'])
        self.assertEqual(ops._extract_post_slots('PC', {'配置1': '32+512GB', '配置2': 'other',
                         'sku': 'i5 | RAM:16 | STO:512'})['配置2'], 'other')

    def test_phone_network_may_move_between_name_and_column_only_when_explicit(self):
        p = link()
        r = notice(p, 型号='vivo Y21 5G', 配置2='')
        self.assertEqual(self.resolve([p], r), p['行ID'])
        for delta in (dict(型号='Y21 4G'), dict(型号='Y21'), dict(配置2='4G'), dict(配置1='8+128GB'),
                      dict(配置5='金'), dict(品牌='HONOR'), dict(平台='Lazada'), dict(国家='TH'),
                      dict(型号='Y21s 5G'), dict(目标ID='unexpected'), dict(采集链接='https://example.com/else')):
            self.assertFalse(self.resolve([p], {**r, **delta}), delta)
        self.assertFalse(self.resolve([{**p, '配置2': ''}], r))
        self.assertFalse(self.resolve([p, {**p, '行ID': 'L2', '型号': 'Y 21'}], r))

    def test_pc_equivalent_screen_punctuation_requires_identical_cpu_and_size(self):
        p = link(产业='PC', 品牌='LENOVO', 型号="IdeaPad Slim 3 15.6'", 配置1='16+1TB', 配置2='i7-13620H')
        r = notice(p, 型号='IdeaPad Slim 3（15.6“）')
        self.assertEqual(self.resolve([p], r), p['行ID'])
        for delta in (dict(型号='IdeaPad Slim 3'), dict(型号='IdeaPad Slim 3（14“）'), dict(配置2='i5'),
                      dict(配置2=''), dict(采集链接='https://example.com/x')):
            self.assertFalse(self.resolve([p], {**r, **delta}))

    def test_only_one_catalog_size_and_exact_page_may_fill_missing_tablet_size(self):
        p = link(产业='平板', 品牌='HONOR', 型号="Pad X8B 11'", 配置1='4+128GB', 配置2='WiFi')
        r = notice(p, 型号='Pad X8B')
        self.store.tables['产品树'] = [p]
        self.assertEqual(self.resolve([p], r), p['行ID'])
        self.assertEqual(self.resolve([{**p, '型号': 'Pad X8B'}], notice(p)), p['行ID'])
        for delta in (dict(型号="Pad X8B 12'"), dict(配置2='蜂窝'), dict(配置1='4+64GB'),
                      dict(配置5='Gold'), dict(采集链接='https://example.com/else')):
            self.assertFalse(self.resolve([p], {**r, **delta}))
        other = {**p, '型号': "Pad X8B 12'", '行ID': 'L002', '链接': 'https://example.com/other'}
        self.assertFalse(self.resolve([p, other], r))
        self.store.tables['产品树'].append(other)
        self.assertFalse(self.resolve([p], r))

    def test_one_spelling_with_an_unrelated_na_row_does_not_mask_a_unique_match(self):
        p = link(产业='穿戴', 品牌='SAMSUNG', 型号='Galaxy Watch8', 配置1='40mm', 配置2='')
        alt = {**p, '型号': 'Galaxy Watch 8', '配置2': 'LTE', '链接': '', '销售状态': '该渠道不售', '行ID': 'L2'}
        self.assertEqual(self.resolve([alt, p], notice(p, 型号='Galaxy Watch 8')), p['行ID'])
        self.assertFalse(self.resolve([alt, p], notice(p, 型号='Galaxy Watch 9')))

    def test_same_product_identifier_does_not_discard_seller_variant_or_selection(self):
        p = link(国家='IT', 平台='Amazon', 品牌='SAMSUNG', 型号='Galaxy Buds 4 Pro', 产业='音频',
                 配置1='', 配置2='', 链接='https://www.amazon.it/-/en/dp/B0G6FZGZLM?th=1')
        r = notice(p, 平台='Amazon.it', 采集链接='https://www.amazon.it/product/dp/B0G6FZGZLM/ref=sr_1_3?crid=1&th=1')
        self.assertEqual(self.resolve([p], r), p['行ID'])
        u = r['采集链接']
        for addr in (u + '&seller=A', u + '&m=another', u + '&variant=other', u + '#blue',
                     u.replace('.it/', '.it.example.org/'), u.replace('.it/', '.de/'), u.replace('LM/', 'LX/')):
            self.assertFalse(self.resolve([p], {**r, '采集链接': addr}), addr)
        sh = link(型号='Reno 16 F', 链接='https://shopee.com.my/product/123/456?model_id=19&image_ids=A')
        receipt = notice(sh, 型号='Reno 16F', 采集链接='https://shopee.com.my/product/123/456?model_id=19')
        self.assertEqual(self.resolve([sh], receipt), sh['行ID'])
        self.assertFalse(self.resolve([sh], {**receipt, '采集链接': receipt['采集链接']+'1'}))
        self.assertFalse(self.resolve([sh], {**receipt, '采集链接': receipt['采集链接'].replace('123/', '124/')}))

    def test_raw_variant_survives_discounts_dedup_and_repeat_import(self):
        p = link(产业='音频', 品牌='BASEUS', 型号='MC1 Ear Clip', 配置1='', 配置2='', 选款='MC1')
        links = [p, {**p, '选款': 'MC1 Pro', '行ID': 'L0000002'}]
        self.store.tables['链接运营表'] = copy.deepcopy(links)
        full, issues = [], []
        for name, price in [('MC1', '149'), ('MC1 Pro', '189')]:
            item = dict(platform='Shopee', country_region='MY', category='Earbuds',
                        screenshot_name=name+'.png', URL=p['链接'])
            full.append({**item, 'period': '2026-12-16', 'brand': 'BASEUS', 'model': p['型号'],
                         'sku': name, 'Platform selling_price_local': price})
            issues.append({**item, 'row_key': name, 'sell_local': price, 'rrp_local': '799',
                           'discount': '-0.8', 'flag': '加强复核'})
        raw = book([('统计', ['指标', '值'], [{'指标': '周次', '值': '2026W51'}]),
                    ('全量数据', list(full[0]), full), ('高折扣加强复核', list(issues[0]), issues)])
        for repeat in range(2):
            result = ops.import_post_review_workbook(self.store, raw)
            posts = self.store.tables['采后确认表']
            self.assertEqual(len(posts), 2)
            if repeat:
                self.assertEqual(result['summary']['unchanged'], 2)
            self.assertEqual({r['选款']: r['截图'] for r in posts}, {'MC1': 'MC1.png', 'MC1 Pro': 'MC1 Pro.png'})
            self.assertEqual({ops._resolve_pre_target_locked(self.store, r)['preLinkId'] for r in posts},
                             {p['行ID'], 'L0000002'})
            for row in posts:
                source, = ops._parse_source_evidence(row['来源引用'])['sources']
                self.assertEqual(source['sku'], row['选款'])
            self.assertEqual(self.store.tables['链接运营表'], links)
        # 老库将两行放在同一待办里。升级时原编号跟随主截图，另一张截图只出现一次。
        original, second = sorted(posts, key=lambda r: r['选款'])
        evidence = []
        for row in (original, second):
            source, = ops._parse_source_evidence(row['来源引用'])['sources']
            source.pop('sku')
            evidence.append(source)
        self.store.tables['采后确认表'] = [
            {**original, '选款': '', '来源引用': ops._encode_source_evidence(evidence)},
        ]
        ops.import_post_review_workbook(self.store, raw)
        split = self.store.tables['采后确认表']
        self.assertEqual(len(split), 2)
        self.assertEqual({r['选款']: r['截图'] for r in split}, {'MC1': 'MC1.png', 'MC1 Pro': 'MC1 Pro.png'})
        self.assertEqual(next(r for r in split if r['选款'] == 'MC1')['行ID'], original['行ID'])
        self.assertTrue(all(len(ops._parse_source_evidence(r['来源引用'])['sources']) == 1 for r in split))
        self.assertEqual(ops.import_post_review_workbook(self.store, raw)['summary']['unchanged'], 2)

    def test_explicit_non_music_cannot_be_applied_to_music_even_on_same_page(self):
        p = link(产业='穿戴', 品牌='GARMIN', 型号='Forerunner 255', 配置1='', 配置2='', 选款='Music')
        self.store.tables['链接运营表'] = [p]
        item = dict(row_key='WEAR_R29', platform='Shopee', country_region='MY', category='Wearables',
                    brand='GARMIN', model=p['型号'], sku='Non Music', reason='缺货',
                    screenshot_name='sku.png', URL=p['链接'])
        raw = book([('统计', ['指标', '值'], [{'指标': '周次', '值': '2026W51'}]),
                    ('不可采_没货', list(item), [item])])
        ops.import_post_review_workbook(self.store, raw)
        row, = self.store.tables['采后确认表']
        self.assertFalse(ops._resolve_pre_target_locked(self.store, row)['preLinkId'])
        self.assertNotEqual(row['选款'], 'Music')
        self.store.tables['链接运营表'].append({**p, '行ID': 'L0000002', '选款': 'Non Music'})
        result = ops.import_post_review_workbook(self.store, raw)
        self.assertEqual(result['summary']['unchanged'], 1)
        row, = self.store.tables['采后确认表']
        self.assertEqual(ops._resolve_pre_target_locked(self.store, row)['preLinkId'], 'L0000002')

    @staticmethod
    def pc_source():
        item = dict(row_key='PC_R19', platform='Shopee', country_region='MY', category='PC',
                    brand='HONOR', model='MagicBook X16', sku='U5 125H | RAM:16 | STO:512',
                    reason='缺货', screenshot_name='PC-19.png', URL=link()['链接'])
        return book([('统计', ['指标', '值'], [{'指标': '周次', '值': '2026W51'}]),
                     ('不可采_没货', list(item), [item])])

    def test_post_batch_survives_csv_reload_backup_restore_and_reentry(self):
        raw = self.pc_source()
        ops.import_post_review_workbook(self.store, raw)
        name = '采后确认表'
        row, = self.store.tables[name]
        batch = row['采集批次']
        self.assertTrue(batch)
        self.assertEqual(T.normalize_header(['采集批次'], '价格主表'), ['版本'])
        self.assertEqual(T.normalize_header(['采集批次'], name), ['采集批次'])
        self.assertEqual(T.normalize_header(['链接1'], '链接运营表'), ['链接'])
        folder = self.store.storage.data_dir
        columns, disk = T.load_table(folder, name)
        self.assertEqual(disk[0]['采集批次'], batch)
        _, decoded = storage._decode_csv_bytes_to_rows(name, T.serialize_table(columns, disk).encode())
        self.assertEqual(decoded[0]['采集批次'], batch)
        saved = self.store.storage.create_backup([name], self.store.tables, 'test-batch')
        row['采集批次'] = ''
        self.store.restore(saved, operator='admin')
        self.assertEqual(self.store.tables[name][0]['采集批次'], batch)
        again = Store(folder, storage=storage.CsvStorage(folder))
        self.assertEqual(again.tables[name][0]['采集批次'], batch)
        result = ops.import_post_review_workbook(again, raw)
        self.assertEqual(result['summary']['unchanged'], 1)

    def test_exact_replay_upgrades_legacy_pc_once_with_existing_id(self):
        raw = self.pc_source()
        ops.import_post_review_workbook(self.store, raw)
        row, = self.store.tables['采后确认表']
        source, = ops._parse_source_evidence(row['来源引用'])['sources']
        row['配置1'], row['配置2'] = ops._pc_unlabeled_slots(source.pop('sku'))
        row['来源引用'] = ops._encode_source_evidence([source])
        prior_id = row['行ID']
        row['采集批次'] = ''  # 旧版 CSV 重新保存过，来源引用仍含原始文件批次。
        ops.import_post_review_workbook(self.store, raw)
        corrected, = self.store.tables['采后确认表']
        self.assertEqual(corrected['行ID'], prior_id)
        self.assertEqual((corrected['配置1'], corrected['配置2']), ('16+512GB', 'U5 125H'))
        self.assertEqual(corrected['采集批次'], source['batch_id'])
        self.assertEqual(ops.import_post_review_workbook(self.store, raw)['summary']['unchanged'], 1)

    def test_old_manual_resolution_or_note_blocks_key_change_and_duplicate(self):
        raw = self.pc_source()
        ops.import_post_review_workbook(self.store, raw)
        row, = self.store.tables['采后确认表']
        source, = ops._parse_source_evidence(row['来源引用'])['sources']
        row['配置1'], row['配置2'] = ops._pc_unlabeled_slots(source.pop('sku'))
        row['来源引用'] = ops._encode_source_evidence([source])
        for delta in (dict(备注='客户明确保留'), dict(状态='已处理', 处理结果='确认缺货', 处理人='owner')):
            original = {**row, **delta}
            self.store.tables['采后确认表'] = [dict(original)]
            result = ops.import_post_review_workbook(self.store, raw)
            self.assertEqual(result['preservedSources'], 1)
            self.assertEqual(self.store.tables['采后确认表'], [original])

    def test_same_week_different_seller_is_not_the_same_receipt(self):
        raw = self.pc_source()
        ops.import_post_review_workbook(self.store, raw)
        row, = self.store.tables['采后确认表']
        source, = ops._parse_source_evidence(row['来源引用'])['sources']
        row['配置1'], row['配置2'] = ops._pc_unlabeled_slots(source.pop('sku'))
        row['采集链接'] = source['url'] = 'https://shopee.com.my/product/1234/456'
        row['来源引用'] = ops._encode_source_evidence([source])
        original = dict(row)
        ops.import_post_review_workbook(self.store, raw)
        saved = self.store.tables['采后确认表']
        self.assertEqual(len(saved), 2)
        self.assertIn(original, saved)

    def week_prices(self, pair, entries):
        self.store.tables['价格主表'] = [
            {**{k: v for k, v in pair[0].items() if k not in ('行ID', '选款', '链接序号')},
             '国家编码': 'MY', '周': '2026W51', '币种': 'MYR', '平台成交价': '100', **fields}
            for fields in entries
        ]
        actual = ops._weekly_quotes_locked(self.store, 'MY', pair[0]['产业'], '2026W51', pair)
        return {i: (v['low'], v['high']) for i, v in actual.items()}

    def test_week_price_can_separate_declared_audio_variants_on_the_same_seller_page(self):
        p = link(行ID='plain', 产业='音频', 品牌='BASEUS', 型号='MC1 Ear Clip', 配置1='', 配置2='', 选款='MC1')
        pair = [p, {**p, '行ID': 'pro', '选款': 'MC1 Pro'}]
        rows = [dict(颜色='MC1', 平台成交价='149'),
                dict(型号='MC1 Pro Ear Clip', 颜色='MC1 Pro', 平台成交价='189')]
        self.assertEqual(self.week_prices(pair, rows), {'plain': ('149', '149'), 'pro': ('189', '189')})
        self.assertEqual(self.week_prices(pair, [dict(SKU='MC1 Pro')]), {'pro': ('100', '100')})
        for mismatch in (dict(颜色='Black'), dict(颜色='MC1', SKU='MC1 Pro'),
                         dict(型号='MC1 Pro Ear Clip', 颜色='MC1'), dict(型号='MC1 Pro Ear Clip'),
                         dict(颜色='MC1 Pro', 配置5='Gold'), dict(颜色='MC1 Pro', 型号='MC1 Plus Ear Clip'),
                         dict(颜色='MC1 Pro', 品牌='OTHER'), dict(颜色='MC1 Pro', 平台='Lazada'),
                         dict(颜色='MC1 Pro', 链接=p['链接']+'1'), dict(颜色='MC1', 周='2026W50')):
            self.assertEqual(self.week_prices(pair, [mismatch]), {}, mismatch)
        extra = {**pair[1], '行ID': 'again', '链接序号': '2'}
        self.assertEqual(self.week_prices([*pair, extra], rows[1:]), {})

    def test_mixed_aggregate_outcome_does_not_claim_the_entire_sku_is_unavailable(self):
        price = dict(currency='MYR', low='354', high='354')
        row = dict(weekPrice=price, weekIssues=['缺货', '需换链', '异常价'])
        self.assertEqual(ops.reconciliation._week_result(row), 'MYR 354  另有缺货记录  另有链接异常  异常价')
        self.assertEqual(ops.reconciliation._week_result(dict(row, weekPrice=None)), '缺货  链接不符  异常价')
        self.assertEqual(ops.reconciliation._week_result(dict(row, weekIssues=[])), 'MYR 354')

    def test_week_price_keeps_explicit_music_version_separate_from_the_base_watch(self):
        watch = link(行ID='m', 产业='穿戴', 品牌='GARMIN', 型号='Forerunner 255', 配置1='', 配置2='', 选款='Music')
        pair = [watch, {**watch, '行ID': 'n', '选款': 'Non Music'}]
        music = dict(颜色='Music Black MUSIC', 平台成交价='2110')
        normal = dict(颜色='Square Design Non Music Shadow Gray Slate', 平台成交价='1320')
        self.assertEqual(self.week_prices(pair, [music, normal]), {'m': ('2110', '2110'), 'n': ('1320', '1320')})
        for wrong in (dict(颜色='Music and Non Music'), dict(颜色='Music', SKU='Non-Music'), dict(颜色='Not Music'),
                      dict(颜色='Black'), dict(颜色='Music', 配置1='43mm')):
            self.assertFalse(self.week_prices(pair, [wrong]))
        pair[1]['链接'] += '1'
        self.assertFalse(self.week_prices(pair, [normal]))
