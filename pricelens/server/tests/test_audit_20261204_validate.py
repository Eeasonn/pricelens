"""审计 2026-12-04（F-server-build.md 第 1–9 节）修复的回归测试 · 进料校验 validate.py / 表读写 tables.py。
覆盖：F-04 F-20 F-21 F-22 F-24 F-25 F-27（含 F-66 时间匹配三条）。
每条规则启用前都用只读脚本核对过 server/data/tables 的全部存量行能通过（见 F-fix-log.md 第〇节）。
全部在临时目录造小表，不读真实 server/data。
运行：cd pricelens && python3 -X utf8 -m unittest discover -s server/tests
"""
import os
import sys
from unittest import mock

import unittest

SERVER = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, SERVER)

import pack_builder  # noqa: E402
import tables as T  # noqa: E402
import validate as V  # noqa: E402
from store import Store  # noqa: E402
from test_data_service import PRICE_COLS, TempDataTest, fixture_tables, price_row  # noqa: E402


class ValidateAuditTest(TempDataTest):
    def setUp(self):
        super().setUp()
        self.store = Store(self.dir)

    def base(self, **kw):
        """一条合法的新价格行（2026W49）。"""
        r = price_row('', '2026W49', '2026-12-02', 'SA', '手机', 'HUAWEI', 'Pura 80', 3050, c1='12+256GB')
        r.update(kw)
        return r

    def one(self, row, table='价格主表'):
        return self.store.validate(table, [(2, row)])[0]

    def assertReason(self, res, text):
        self.assertEqual(res['status'], 'error', res)
        self.assertTrue(any(text in r for r in res['reasons']), res['reasons'])

    def blank(self, table):
        return {c: '' for c in T.TABLES[table]['columns']}

    # ---------------- F-20 ----------------

    def test_link_column_must_be_http_url(self):
        """价格主表「链接」：为空，或以 http:// / https:// 开头；javascript: / data: 等伪协议进不了表。"""
        for bad in ('javascript:alert(1)', 'data:text/html,x', 'vbscript:x', 'file:///etc/passwd', '打开链接', 'ftp://x/y',
                    'https://', 'https://?x=1', 'https://example.com:70000/x', 'https://bad host/x',
                    'https://example.com/a\nhttps://example.com/b'):
            res = self.one(self.base(链接=bad))
            self.assertReason(res, '链接「')
            self.assertTrue(any('http://' in r for r in res['reasons']), res['reasons'])
        for good in ('', 'https://example.com/p', 'http://example.com/p', 'HTTPS://example.com/p'):
            self.assertEqual(self.one(self.base(链接=good))['status'], 'new', good)
        self.assertTrue(any(r['链接'] == '' for r in self.store.tables['价格主表']))  # 存量行的空链接照常

    def test_product_url_read_repairs_only_unambiguous_excel_artifacts(self):
        self.assertEqual(T.product_http_url('https://example.com/a /'), 'https://example.com/a/')
        self.assertEqual(T.product_http_url('https://example.com/a b?x=a+b#blue'), 'https://example.com/a%20b?x=a+b#blue')
        self.assertEqual(T.product_http_url('https://example.com/a?x=%7B%22id%22%3A1%7D\\'),
                         'https://example.com/a?x=%7B%22id%22%3A1%7D')
        self.assertEqual(T.product_http_url('https://example.com/a?x=a b'), '')
        self.assertEqual(T.product_http_url('https://example.com/a https://example.com/b'), '')
        self.assertEqual(T.product_http_url('https://example.com/a%20b?x=1%26z&y=2#3'), 'https://example.com/a%20b?x=1%26z&y=2#3')
        self.assertEqual(T.product_http_url('https://example.com/a?x=%7Bbad%7D\\'), '')

    def test_link_rule_is_enabled_for_single_link_ops_table(self):
        """链接运营表已清理占位符并收口为单链接，链接格式规则现已正式启用（空或 http(s)://）。"""
        self.assertEqual(T.URL_VALIDATED_TABLES, ('价格主表', '看板价格表', '链接运营表'))
        row = dict(self.store.tables['链接运营表'][0], 链接='javascript:alert(1)')
        self.assertReason(self.one(row, '链接运营表'), '链接「javascript:alert(1)」')
        good = dict(row, 链接='https://example.com/another')
        self.assertEqual(self.one(good, '链接运营表')['status'], 'update')

    def test_screenshot_column_has_no_url_rule(self):
        """「截图」列现状全是文件名（noon_ae__…png），是文件名还是 URL 待 Eason 定（Q-4）：不加链接规则。"""
        self.assertEqual(self.one(self.base(截图='noon_ae__TABLET_R77__pdp__2026-05-27.png'))['status'], 'new')
        self.assertNotIn('截图', T.LINK_COLUMNS['价格主表'])

    # ---------------- F-21 ----------------

    def test_bench_row_with_empty_country_matches_any_country(self):
        """对标表「国家」留空 = 对所有国家生效的通配行：任意国家下存在该（品牌, 型号, 配置1, 配置2）即可。"""
        row = dict(self.blank('对标表'), 国家='', 主品牌='HUAWEI', 主型号='Pura 80', 主配置1='12+256GB', 对标次序='1',
                   竞品品牌='SAMSUNG', 竞品型号='Galaxy S25', 竞品配置1='12+256GB')
        self.assertEqual(self.one(row, '对标表')['status'], 'new')  # 以前：通配行必定被拒
        ghost = dict(row, 竞品型号='Galaxy S99')
        self.assertReason(self.one(ghost, '对标表'), '竞品侧')
        self.assertTrue(any('任何国家' in r for r in self.one(ghost, '对标表')['reasons']))
        # 写了具体国家的行：若产品树已登记该 SKU（如 Pura 80 12+256GB 上市前预配）则放行；既不在该国价格也不在产品树则拒绝
        self.assertEqual(self.one(dict(row, 国家='DE'), '对标表')['status'], 'new')
        self.assertReason(self.one(dict(row, 国家='DE', 主配置1='16+1TB'), '对标表'), '主品侧')

    # ---------------- F-22 ----------------

    def test_number_parsing_rejects_nan_inf_underscore_fullwidth(self):
        """parse_float 与 pack_builder.fnum 同口径：非有限数、下划线、非 ASCII 数字一律不认（此前 nan / inf / 1_000 /
        全角数字都能当数字进表，前端 Number() 却算出 NaN）。"""
        for bad in ('nan', 'NaN', 'inf', '-inf', 'infinity', '1e400', '1_000', '１２３', '１２.５', '－５', ''):
            self.assertIsNone(V.parse_float(bad), bad)
            self.assertIsNone(pack_builder.fnum(bad), bad)
        self.assertEqual(V.parse_float(' 12.5 '), 12.5)
        self.assertEqual(V.parse_float(7), 7.0)
        self.assertIsNone(V.parse_float(None))
        for bad in ('nan', 'inf', '1e400', '1_000', '１２３'):
            self.assertReason(self.one(self.base(平台成交价=bad)), '平台成交价应为正数')
            self.assertReason(self.one(self.base(**{'汇率(本币/美元)': bad})), '汇率应为正数')
        self.assertReason(self.one(self.base(平台划线价='inf')), '平台划线价')

    def test_version_and_bench_order_must_be_ascii_positive_integers(self):
        """版本 / 对标次序用正则判（[1-9][0-9]{0,5}）：此前 '²'.isdigit() 为真而 int('²') 抛错，整批校验被打断回 400。"""
        self.assertReason(self.one(self.base(版本='²')), '版本「²」应为正整数')
        self.assertReason(self.one(self.base(版本='007')), '版本「007」应为正整数')
        self.assertReason(self.one(self.base(版本='1²')), '版本「1²」应为正整数')
        self.assertEqual(self.one(self.base(版本='12'))['status'], 'new')
        self.assertEqual(self.one(self.base(版本='999999'))['status'], 'new')
        self.assertReason(self.one(self.base(版本='1234567')), '版本「1234567」应为正整数')
        self.assertReason(self.one(dict(self.blank('对标表'), 国家='SA', 主品牌='HUAWEI', 主型号='Pura 80', 主配置1='12+256GB',
                                        对标次序='²', 竞品品牌='SAMSUNG', 竞品型号='Galaxy S25', 竞品配置1='12+256GB'), '对标表'),
                           '对标次序应为正整数')

    # ---------------- F-24 ----------------

    def test_usd_columns_must_match_local_price_divided_by_fx(self):
        """两个美元价列填了值就要与「本币 ÷ 汇率」一致（相对误差 ≤ 1%）；不一致报错并给「改成计算值」的建议。"""
        bad = self.base(**{'平台成交价(美元)': '100.00'})
        res = self.one(bad)
        self.assertReason(res, '平台成交价(美元)「100.00」')
        self.assertTrue(any('813.33' in r for r in res['reasons']), res['reasons'])
        self.assertEqual((res['suggestions'], res['suggestFields']), (['813.33'], ['平台成交价(美元)']))  # 管理台一键替换
        self.assertReason(self.one(self.base(平台划线价='4000', **{'平台划线价(美元)': '999.99'})), '平台划线价(美元)「999.99」')
        for bad_text in ('abc', '-5', '0'):
            self.assertReason(self.one(self.base(**{'平台成交价(美元)': bad_text})), '平台成交价(美元)应为空或正数')
        # 2 位小数的舍入误差不算不一致；用户给的值（误差在 1% 内）原样保留，不被静默覆盖
        self.assertEqual(self.one(self.base(**{'平台成交价(美元)': '813.30'}))['status'], 'new')
        self.store.apply('价格主表', [(2, self.base(**{'平台成交价(美元)': '813.30'}))])
        self.assertEqual(self.store.tables['价格主表'][-1]['平台成交价(美元)'], '813.30')

    def test_stale_usd_on_existing_row_is_recomputed_not_rejected(self):
        """改了本币价、美元价还是原行的旧值 = 没跟着改（不是用户给的错值）：照常通过，写入时按汇率重算。"""
        old = self.store.tables['价格主表'][0]
        self.assertEqual(self.one(dict(old, 平台成交价='2999'))['status'], 'update')
        # 本币价没动、只把美元价改错 → 仍然要报
        self.assertReason(self.one(dict(old, **{'平台成交价(美元)': '500.00'})), '平台成交价(美元)「500.00」')

    # ---------------- F-25 ----------------

    def test_batch_keys_only_register_valid_rows_and_dup_reason_always_appends(self):
        """出错行的键不占坑；键重复的原因即使行里已有别的错也照样追加。"""
        r5 = self.base(平台成交价='abc')
        self.assertEqual([r['status'] for r in self.store.validate('价格主表', [(5, r5), (9, self.base())])], ['error', 'new'])
        res = self.store.validate('价格主表', [(1, self.base()), (2, self.base(采信='不'))])
        self.assertEqual(len(res[1]['reasons']), 2)  # 采信错误 + 行键与第 1 行重复
        self.assertIn('行键与第 1 行重复', res[1]['reasons'][1])
        # 其余表同一口径
        blank = self.blank('大促表')
        promo = dict(blank, 国家='SA', 促销名='黑五', 开始='2026-11-27', 结束='2026-11-30')
        res = self.store.validate('大促表', [(5, dict(promo, 开始='bad')), (9, promo)])
        self.assertEqual([r['status'] for r in res], ['error', 'new'])

    # ---------------- F-27 / F-66 ----------------

    def time_row(self, **kw):
        """合法的新周行：2026W49（周一 2026-11-30 ～ 周日 2026-12-06，周三在 12 月 → 202612 / 2026Q4）。"""
        r = dict(self.blank('时间匹配'), 周='2026W49', **{'起始日(周一)': '2026-11-30', '结束日(周日)': '2026-12-06', '月': '202612', '季': '2026Q4'})
        r.update(kw)
        return r

    def test_time_table_row_must_match_iso_week_calendar(self):
        """周格式、日期可解析；起始日必须是该 ISO 周的周一（结束日是周日）；月 / 季必须等于按周三派生的值。"""
        self.assertEqual(self.one(self.time_row(), '时间匹配')['status'], 'new')
        self.assertReason(self.one(self.time_row(周='2026-49'), '时间匹配'), '周「2026-49」格式应为 2026W48')
        self.assertReason(self.one(self.time_row(周='2026W54'), '时间匹配'), '不是合法的 ISO 周')
        self.assertReason(self.one(self.time_row(**{'起始日(周一)': 'bad'}), '时间匹配'), '起始日(周一)「bad」格式')
        self.assertReason(self.one(self.time_row(**{'起始日(周一)': '2026-12-01'}), '时间匹配'), '不是 2026W49 的周一（应为 2026-11-30）')
        self.assertReason(self.one(self.time_row(**{'结束日(周日)': '2026-12-05'}), '时间匹配'), '不是 2026W49 的周日（应为 2026-12-06）')
        self.assertReason(self.one(self.time_row(月='202611'), '时间匹配'), '月「202611」与 2026W49 不符')
        self.assertReason(self.one(self.time_row(月='2026-12'), '时间匹配'), '月「2026-12」格式应为 YYYYMM')
        self.assertReason(self.one(self.time_row(季='2026Q5'), '时间匹配'), '季「2026Q5」格式应为 YYYYQn')
        # 现网出过的错（F-66）：6 月的周写成 2026Q3
        june = dict(self.blank('时间匹配'), 周='2026W23', **{'起始日(周一)': '2026-06-01', '结束日(周日)': '2026-06-07', '月': '202606', '季': '2026Q3'})
        self.assertReason(self.one(june, '时间匹配'), '季「2026Q3」与 2026W23 不符')
        # Excel 斜杠日期照常认（写入时规范化成 ISO）
        self.assertEqual(self.one(self.time_row(**{'起始日(周一)': '2026/11/30'}), '时间匹配')['status'], 'new')

    def test_ladder_rows_must_be_numeric_increasing_and_counted(self):
        """档位阶梯：分界点全是数字且递增，个数 = 档位个数 − 1；产业在名录。"""
        good = dict(self.blank('档位阶梯'), 产业='穿戴', 档位='<25 / 25-75 / 75-150 / 150+', **{'分界点(美元)': '25 / 75 / 150'})
        self.assertEqual(self.one(good, '档位阶梯')['status'], 'new')
        self.assertReason(self.one(dict(good, **{'分界点(美元)': '25 / abc / 150'}), '档位阶梯'), '不是数字的值：abc')
        self.assertReason(self.one(dict(good, **{'分界点(美元)': '25 / 75 / 60'}), '档位阶梯'), '从小到大递增')
        self.assertReason(self.one(dict(good, **{'分界点(美元)': '25 / 75'}), '档位阶梯'), '分界点应有 3 个')
        self.assertReason(self.one(dict(good, 产业='家电'), '档位阶梯'), '产业「家电」不在名录')

    def test_tree_and_recrawl_rows_check_industry_and_week(self):
        self.assertReason(self.one(dict(self.blank('产品树'), 产业='家电', 品牌='X', 型号='Y'), '产品树'), '产业「家电」不在名录')
        self.assertEqual(self.one(dict(self.blank('产品树'), 产业='PC', 品牌='X', 型号='Y', 配置1='i7'), '产品树')['status'], 'new')
        task = dict(self.blank('补采任务'), 创建时间='2026-12-02 10:00:00', 国家编码='SA', 产业='手机', 品牌='HUAWEI', 型号='Pura 80',
                    配置1='12+256GB', 平台='Amazon', 周='2026W49', 原因='缺周', 状态='待补采')
        self.assertEqual(self.one(task, '补采任务')['status'], 'new')
        self.assertReason(self.one(dict(task, 产业='家电'), '补采任务'), '产业「家电」不在名录')
        self.assertReason(self.one(dict(task, 周='2026-49'), '补采任务'), '周「2026-49」格式应为 2026W48')
        self.assertReason(self.one(dict(task, 周='2026W60'), '补采任务'), '不是合法的 ISO 周')


class ReadTableAuditTest(TempDataTest):
    def test_duplicate_header_is_an_error_not_silently_folded(self):
        """F-04：表头出现两个同名列时以前静默丢一列；现在明确报错。"""
        path = T.table_path(self.dir, '大促表')
        with open(path, 'w', encoding='utf-8-sig', newline='') as f:
            f.write('行ID,国家,促销名,国家,开始,结束\nH0000001,SA,黑五,SA,2026-11-27,2026-11-30\n')
        with self.assertRaises(ValueError) as ctx:
            T.read_table(path)
        self.assertIn('国家', str(ctx.exception))
        self.assertIn('重复', str(ctx.exception))


if __name__ == '__main__':
    unittest.main()
