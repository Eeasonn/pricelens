"""2026-12-08 全量体检整改回归测试：分期 / 促销权益无效占位符清洗。
覆盖：
1. tables.clean_offer_text 滤除 无 / NOT_DISPLAYED / False / N/A / — 等占位词，保留真实权益。
2. PackBuilder.build 将带占位词的 分期 / 促销权益 清洗为 None，不泄露进 factPackB64。
3. raw_cleaner 清洗入库/导出前同步清洗占位词。
"""
import base64
import gzip
import json
import os
import sys
import unittest

SERVER_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TESTS_DIR = os.path.dirname(os.path.abspath(__file__))
TOOLS_RAW_CLEANER = os.path.abspath(os.path.join(SERVER_DIR, '..', '..', 'tools', 'raw-cleaner'))
sys.path.insert(0, SERVER_DIR)
sys.path.insert(0, TESTS_DIR)
sys.path.insert(0, TOOLS_RAW_CLEANER)

import pack_builder  # noqa: E402
import raw_cleaner  # noqa: E402
import tables as T  # noqa: E402
import xlsx_io  # noqa: E402
from store import Store  # noqa: E402
from test_data_service import TempDataTest, fixture_tables  # noqa: E402
from test_raw_cleaner import RAW_BILINGUAL_COLS, _make_multisheet_xlsx, _raw_row  # noqa: E402


class OfferCleaningUnitTest(unittest.TestCase):
    def test_clean_offer_text_filters_placeholders_and_keeps_valid_values(self):
        for raw in (None, '', '   ', '无', '没有', '暂无', '不适用', 'NOT_DISPLAYED', 'not displayed', 'False', 'false', 'None', 'NULL', 'N/A', 'na', '-', '--', '---', '—', '–', '/'):
            self.assertEqual(T.clean_offer_text(raw), '', f'raw={raw!r} should become empty')
        self.assertEqual(T.clean_offer_text('  15个月免息分期  '), '15个月免息分期')
        self.assertEqual(T.clean_offer_text('赠送90天Amazon Music'), '赠送90天Amazon Music')


class OfferCleaningPipelineTest(TempDataTest):
    def test_pack_builder_strips_invalid_offer_placeholders(self):
        tables = fixture_tables()
        rows = tables['价格主表']
        rows[0]['分期'] = '无'
        rows[0]['促销权益'] = 'NOT_DISPLAYED'
        rows[1]['分期'] = 'False'
        rows[1]['促销权益'] = '无'
        rows[2]['分期'] = '12期免息'
        rows[2]['促销权益'] = '首单券立减50'

        pack = pack_builder.PackBuilder().build(tables)
        fp = json.loads(gzip.decompress(base64.b64decode(pack['factPackB64'])).decode('utf-8'))

        inst_vals = {s for s in fp['dict']['inst'] if s}
        promo_vals = {s for s in fp['dict']['promo'] if s}
        self.assertEqual(inst_vals, {'12期免息'})
        self.assertEqual(promo_vals, {'首单券立减50'})

    def test_raw_cleaner_strips_invalid_offer_placeholders(self):
        store = Store(self.dir)
        r_bad = _raw_row(model='Pura 80', spec='12+256GB')
        r_bad['分期付款\nInstallment'] = 'NOT_DISPLAYED'
        r_bad['促销政策\nPromo Policy'] = '无'

        r_ok = _raw_row(model='Mate 70', spec='12+512GB', price='4299', rrp='4599')
        r_ok['分期付款\nInstallment'] = '15个月免息分期'
        r_ok['促销政策\nPromo Policy'] = '免息+赠耳机'

        data = _make_multisheet_xlsx([
            ('全量数据', RAW_BILINGUAL_COLS, [r_bad, r_ok]),
        ])
        out = raw_cleaner.clean_raw_upload(data, store.tables, {})
        cleaned_rows = [r for _, r in out['cleanedWithLine']]
        self.assertEqual(len(cleaned_rows), 2)
        self.assertEqual(cleaned_rows[0]['分期'], '')
        self.assertEqual(cleaned_rows[0]['促销权益'], '')
        self.assertEqual(cleaned_rows[1]['分期'], '15个月免息分期')
        self.assertEqual(cleaned_rows[1]['促销权益'], '免息+赠耳机')


if __name__ == '__main__':
    unittest.main()
