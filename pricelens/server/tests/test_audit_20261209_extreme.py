"""2026-12-09 正式运作前极端场景回归测试：
- 大额本币与微汇率定点数精度（无 6 位有效数字截断、无科学计数法）、OLE2 .xls 识别与 Excel 公式错误值清洗；
- 复杂规格拆分（16GB+1TB、8GB/256GB、128 Go）、平板含世代数字型号屏幕尺寸并入（Pad 12 X 2025 / Tab A11+ / Pad 11.5 2025）；
- Mode C 确认映射表大小写品牌对齐、空白标准型号保真、ISO-3166 新国家显式确认不死锁；
- 整表替换（replace）保留原已采信标记、8 位及以上行ID（P10000000）无碰撞分配、uploadKey 零重传与 skipLines 动态过滤导出；
- 洁净看板发布层 < 5% 参考价脏点剔除对齐（无 RRP 场景）与同机多端口 Cookie 隔离。
"""
import csv
import io
import os
import sys
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
SERVER = os.path.dirname(HERE)
sys.path.insert(0, HERE)
sys.path.insert(0, SERVER)

import auth  # noqa: E402
import pack_builder  # noqa: E402
import raw_cleaner  # noqa: E402
import tables as T  # noqa: E402
import xlsx_io  # noqa: E402
from store import Store  # noqa: E402
from test_data_service import TempDataTest  # noqa: E402
from test_raw_cleaner import RAW_BILINGUAL_COLS, _make_multisheet_xlsx, _raw_row  # noqa: E402


class ExtremeAuditBackendTest(TempDataTest):
    def test_01_high_precision_prices_ole2_xls_and_excel_error_tokens(self):
        with self.assertRaises(xlsx_io.XlsxError):
            xlsx_io.read_xlsx_rows(b'\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1' + b'\x00' * 64)
        with self.assertRaises(ValueError):
            raw_cleaner.clean_raw_upload(b'\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1' + b'\x00' * 64, {}, {})

        st = Store(self.dir)
        row1 = _raw_row(
            week='2026W49',
            date='2026-12-01',
            country='沙特',
            ccy='SAR',
            fx='3.75',
            ind='Smartphone',
            brand='HUAWEI',
            model='Pura 80',
            spec='16GB+1TB 曜石黑',
            platform='Amazon',
            price='7299000',
            rrp='1506855.75',
            disc='#DIV/0!',
        )
        row1['促销政策\nPromo Policy'] = '#N/A'
        raw_xlsx = _make_multisheet_xlsx([(
            'Offer看板底数',
            RAW_BILINGUAL_COLS,
            [
                row1,
                _raw_row(
                    week='2026W49',
                    date='2026-12-01',
                    country='沙特',
                    ccy='SAR',
                    fx='3.75',
                    ind='Smartphone',
                    brand='HUAWEI',
                    model='Pura 80',
                    spec='8GB/256GB 雪域白',
                    platform='Noon',
                    price='1,749.97',
                    rrp='1,999.00',
                    disc='',
                ),
            ],
        )])
        cleaned = raw_cleaner.clean_raw_upload(raw_xlsx, st.tables, {})
        self.assertEqual(cleaned['cleanedCount'], 2)
        r1 = cleaned['cleanedWithLine'][0][1]
        r2 = cleaned['cleanedWithLine'][1][1]
        self.assertEqual(r1['平台成交价'], '7299000')
        self.assertEqual(r1['平台划线价'], '1506855.75')
        self.assertNotIn('e+', r1['平台成交价'].lower())
        self.assertEqual(r1['配置1'], '16+1TB')
        self.assertEqual(r1['促销权益'], '')
        self.assertEqual(r2['平台成交价'], '1749.97')
        self.assertEqual(r2['配置1'], '8+256GB')

    def test_02_tablet_screen_size_merge_and_mode_c_mapping_loop(self):
        st = Store(self.dir)
        raw_xlsx = _make_multisheet_xlsx([(
            'Offer看板底数',
            RAW_BILINGUAL_COLS,
            [
                _raw_row(
                    week='2026W49', date='2026-12-01', country='沙特', ccy='SAR', fx='3.75',
                    ind='Tablet', brand='HUAWEI', model='MatePad 12 X 2025', spec='12"/WiFi/12+256GB',
                    platform='Amazon', price='1999', rrp='2199',
                ),
                _raw_row(
                    week='2026W49', date='2026-12-01', country='沙特', ccy='SAR', fx='3.75',
                    ind='Tablet', brand='SAMSUNG', model='Galaxy Tab A11+', spec='11-inch/5G/8+128 Go',
                    platform='Amazon', price='1199', rrp='1399',
                ),
                _raw_row(
                    week='2026W49', date='2026-12-01', country='沙特', ccy='SAR', fx='3.75',
                    ind='Tablet', brand='HUAWEI', model='MatePad 11.5 2025', spec='11.5"/WiFi/8+128GB',
                    platform='Amazon', price='1099', rrp='1299',
                ),
                _raw_row(
                    week='2026W49', date='2026-12-01', country='PT', ccy='EUR', fx='0.92',
                    ind='Tablet', brand='Lenovo', model='Idea Tab Pro', spec='12.7"/WiFi/8+256GB',
                    platform='Amazon', price='399', rrp='449',
                ),
            ],
        )])
        # Mode C 确认映射表：混合大小写品牌 Lenovo + 空白标准型号（不应覆盖平板寸数并入）
        buf = io.StringIO()
        w = csv.writer(buf)
        w.writerow(['规范产业', '规范品牌', '原始型号', '原始型号规格', '标准型号', '配置1', '配置2', '网络制式', '材质', '颜色', '确认新增产品', '所属系列'])
        w.writerow(['平板', 'Lenovo', 'Idea Tab Pro', '12.7"/WiFi/8+256GB', '', '8+256GB', '', 'WiFi', '', '', '是', 'Idea Tab系列'])
        parsed_map = raw_cleaner.parse_confirmation_mapping(buf.getvalue().encode('utf-8-sig'), ['HUAWEI', 'SAMSUNG', 'LENOVO'])
        self.assertEqual(parsed_map['appliedRows'], 1)

        decisions = {
            **{k: parsed_map[k] for k in ('modelMap', 'specMap', 'seriesMap', 'confirmedNewProducts')},
            'newCountries': {'PT': {'code': 'PT', 'name': '葡萄牙', 'region': '西欧', 'currency': 'EUR'}},
            'autoDeclareNew': True,
        }
        cleaned = raw_cleaner.clean_raw_upload(raw_xlsx, st.tables, decisions)
        self.assertEqual(cleaned['reviewCount'], 0)
        models = [r['型号'] for _, r in cleaned['cleanedWithLine']]
        self.assertEqual(models[0], "MatePad 12 X 2025 12'")
        self.assertEqual(models[1], "Galaxy Tab A11+ 11'")
        self.assertEqual(models[2], 'MatePad 11.5 2025')
        self.assertEqual(models[3], "Idea Tab Pro 12.7'")
        pt_row = cleaned['cleanedWithLine'][3][1]
        self.assertEqual(pt_row['国家编码'], 'PT')
        self.assertEqual(pt_row['新增国家'], '是')
        self.assertEqual(cleaned['cleanedWithLine'][1][1]['配置1'], '8+128GB')
        self.assertEqual(cleaned['cleanedWithLine'][1][1]['网络制式'], '蜂窝')

    def test_03_replace_preserves_trusted_8digit_rowid_and_upload_key_reuse(self):
        # 8 位及以上行ID 分配无碰撞
        nid = T.next_row_id('价格主表', [{'行ID': 'P9999999'}])
        self.assertEqual(nid, 'P10000000')
        self.assertEqual(T.next_row_id('价格主表', [{'行ID': 'P9999999'}, {'行ID': nid}]), 'P10000001')

        st = Store(self.dir)
        seed = next(r for r in st.tables['价格主表'] if (r.get('国家编码') or '').strip())
        # 将一条现有行设为采信=是
        st.apply('价格主表', [(1, {**seed, '采信': '是'})], [], reason='test-trust')
        trusted_row = next(r for r in st.tables['价格主表'] if r['行ID'] == seed['行ID'])
        self.assertEqual(trusted_row['采信'], '是')

        raw_xlsx = _make_multisheet_xlsx([(
            'Offer看板底数',
            RAW_BILINGUAL_COLS,
            [
                _raw_row(
                    week=trusted_row['周'],
                    date=trusted_row['采集日期'] or '2026-11-25',
                    country=trusted_row['国家编码'],
                    ccy=trusted_row['币种'],
                    fx=trusted_row['汇率(本币/美元)'],
                    ind=trusted_row['产业'],
                    brand=trusted_row['品牌'],
                    model=trusted_row['型号'],
                    spec=trusted_row['配置1'],
                    platform=trusted_row['平台'],
                    store=trusted_row['店铺'],
                    price=trusted_row['平台成交价'],
                    rrp=trusted_row['平台划线价'],
                    url=trusted_row['链接'] or 'https://example.com/item',
                ),
                # 构造一条平台非法的校验错误行，测试 errorLines 与 skipLines 导出过滤
                _raw_row(
                    week=trusted_row['周'],
                    date='2026-11-25',
                    country=trusted_row['国家编码'],
                    ccy=trusted_row['币种'],
                    fx=trusted_row['汇率(本币/美元)'],
                    ind=trusted_row['产业'],
                    brand=trusted_row['品牌'],
                    model=trusted_row['型号'],
                    spec=trusted_row['配置1'],
                    platform='UnregisteredPlatformXYZ',
                    price='999',
                    rrp='1099',
                ),
            ],
        )])
        prev = st.preview_raw_upload(raw_xlsx, {'updateMode': 'replace', 'weekBasis': 'explicit'})
        uk = st.save_raw_upload_bytes(raw_xlsx)
        self.assertTrue(uk)
        self.assertEqual(st.load_raw_upload_bytes(uk), raw_xlsx)
        self.assertEqual(prev['errorLines'], [3])

        # 动态 skipLines=[3] 导出 cleaned CSV 只包含未跳过的第 2 行，且保留采信='是'
        exported, fname = st.export_raw_clean(
            None,
            {'updateMode': 'replace', 'weekBasis': 'explicit', 'cacheKey': prev['cacheKey'], 'skipLines': [3]},
            kind='cleaned',
            fmt='csv',
        )
        self.assertTrue(fname.endswith('.csv'))
        exp_rows = list(csv.DictReader(io.StringIO(exported.decode('utf-8-sig'))))
        self.assertEqual(len(exp_rows), 1)
        self.assertEqual(exp_rows[0]['采信'], '是')

    def test_04_dashboard_publish_dirty_low_price_guard_and_port_cookie(self):
        self.assertEqual(auth.cookie_name_for_port(None), 'pl_session')
        self.assertEqual(auth.cookie_name_for_port(8321), 'pl_session_8321')
        self.assertEqual(auth.cookie_name_for_port(8329), 'pl_session_8329')

        base_row = {c: '' for c in T.TABLES['价格主表']['columns']}
        base_row.update({
            '周': '2026W48',
            '采集日期': '2026-11-25',
            '国家编码': 'AE',
            '国家名': '阿联酋',
            '区域': '中东非',
            '币种': 'AED',
            '汇率(本币/美元)': '3.67',
            '产业': '手机',
            '品牌': 'HUAWEI',
            '型号': 'Mate 70 Pro',
            '配置1': '12+512GB',
            '平台': 'Amazon',
            '组合销售': '否',
        })
        dirty_row = {**base_row, '行ID': 'P0000001', '版本': '1', '店铺': 'DirtyShop', '平台成交价': '3.67', '平台划线价': ''}
        valid_row = {**base_row, '行ID': 'P0000002', '版本': '2', '店铺': 'Official', '平台成交价': '3670', '平台划线价': ''}
        other_week = {**base_row, '行ID': 'P0000003', '周': '2026W47', '版本': '1', '店铺': 'Official', '平台成交价': '3670', '平台划线价': ''}

        picked, stats = pack_builder.pick_dashboard_price_rows([dirty_row, valid_row, other_week])
        w48 = next(r for r in picked if r['周'] == '2026W48')
        self.assertEqual(w48['平台成交价'], '3670')
        self.assertEqual(stats['trustedUsedCount'], 0)


if __name__ == '__main__':
    unittest.main()
