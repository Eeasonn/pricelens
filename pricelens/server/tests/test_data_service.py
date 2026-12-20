"""数据服务测试（2026-12-01 数据重构）：表读写、进料校验、打包、导入导出、备份恢复、清洁检查、
账号与 401。在临时目录造小表起真实服务器，不读真实 server/data。
运行：cd pricelens && python3 -X utf8 -m unittest discover -s server/tests
"""
import base64
import csv
import gzip
import http.client
import io
import json
import os
import secrets
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import unittest
import urllib.parse

SERVER = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, SERVER)

import auth as A  # noqa: E402
import pack_builder  # noqa: E402
import tables as T  # noqa: E402
import validate as V  # noqa: E402
import xlsx_io  # noqa: E402
from store import Store, WriteRejected  # noqa: E402

PRICE_COLS = T.TABLES['价格主表']['columns']


def price_row(rid, week, date, cc, ind, brand, model, price, *, c1='', c2='', c3='', c4='', c5='', net='', mat='', platform='Amazon', rrp='',
              fx='3.75', ccy='SAR', batch='1'):
    p = float(price)
    r = {c: '' for c in PRICE_COLS}
    eff_c2 = c2 or (net if ind != 'PC' else '')
    eff_c3 = c3 or (mat if ind == '穿戴' else '')
    r.update({'行ID': rid, '周': week, '版本': batch, '采集日期': date, '国家编码': cc, '国家名': {'SA': '沙特', 'DE': '德国'}[cc],
              '区域': {'SA': '中东非', 'DE': '欧洲'}[cc], '币种': ccy, '汇率(本币/美元)': fx, '产业': ind, '品牌': brand,
              '型号': model, '配置1': c1, '配置2': eff_c2, '配置3': eff_c3, '配置4': c4, '配置5': c5, '平台': platform, '平台成交价': f'{p}',
              '平台划线价': rrp, '平台成交价(美元)': f'{p / float(fx):.2f}',
              '平台划线价(美元)': f'{float(rrp) / float(fx):.2f}' if rrp else '', '是否套装': '否'})
    return r


def tree_row(rid, ind, brand, model, series, own, c1='', c2='', prev='', marketing='', c3=''):
    r = {c: '' for c in T.TABLES['产品树']['columns']}
    r.update({'行ID': rid, '产业': ind, '品牌': brand, '型号': model, '系列': series, '传播名': marketing, '配置1': c1, '配置2': c2, '配置3': c3,
              '是否我司': own, '上一代产品': prev})
    return r


def fixture_tables():
    weeks = [('2026W46', '2026-11-11'), ('2026W47', '2026-11-18'), ('2026W48', '2026-11-25')]
    price = []
    n = 0

    def add(**kw):
        nonlocal n
        n += 1
        price.append(price_row(f'P{n:07d}', **kw))

    for w, d in weeks:
        add(week=w, date=d, cc='SA', ind='手机', brand='HUAWEI', model='Pura 80', price=3000, c1='12+256GB', rrp='3500')
        add(week=w, date=d, cc='SA', ind='手机', brand='HUAWEI', model='Pura 80', price=3600, c1='12+512GB', rrp='4000')
        add(week=w, date=d, cc='SA', ind='手机', brand='HUAWEI', model='Mate 70', price=4500, c1='12+512GB')
        add(week=w, date=d, cc='SA', ind='手机', brand='SAMSUNG', model='Galaxy S25', price=3200, c1='12+256GB', rrp='3400')
        add(week=w, date=d, cc='SA', ind='手机', brand='SAMSUNG', model='Galaxy S25+', price=3900, c1='12+256GB')
        add(week=w, date=d, cc='SA', ind='手机', brand='SAMSUNG', model='Galaxy S25', price=3100, c1='12+256GB', platform='Noon')
        add(week=w, date=d, cc='DE', ind='手机', brand='SAMSUNG', model='Galaxy S25', price=800, c1='12+256GB', fx='0.92', ccy='EUR')
        add(week=w, date=d, cc='SA', ind='平板', brand='HUAWEI', model="MatePad 11.5'", price=1200, c1='8+256GB', net='WiFi')
        add(week=w, date=d, cc='SA', ind='平板', brand='HUAWEI', model="MatePad 11.5'", price=1350, c1='8+256GB', c3='柔光屏', net='WiFi')
    tree = [
        tree_row('T0000001', '手机', 'HUAWEI', 'Pura 80', 'Pura', '是', '12+256GB', prev='Pura 70', marketing='Huawei Pura 80'),
        tree_row('T0000002', '手机', 'HUAWEI', 'Pura 80', 'Pura', '是', '12+512GB'),
        tree_row('T0000003', '手机', 'HUAWEI', 'Mate 70', 'Mate', '是', '12+512GB'),
        tree_row('T0000004', '手机', 'SAMSUNG', 'Galaxy S25', 'Galaxy S', '否', '12+256GB'),
        tree_row('T0000005', '手机', 'SAMSUNG', 'Galaxy S25+', 'Galaxy S', '否', '12+256GB'),
        tree_row('T0000006', '平板', 'HUAWEI', "MatePad 11.5'", 'MatePad', '是', '8+256GB'),
        tree_row('T0000007', '平板', 'HUAWEI', "MatePad 11.5'", 'MatePad', '是', '8+256GB', c3='柔光屏'),
    ]
    blank = lambda t: {c: '' for c in T.TABLES[t]['columns']}
    bench = [dict(blank('对标表'), 行ID='B0000001', 国家='SA', 主品牌='HUAWEI', 主型号='Pura 80', 主配置1='12+256GB', 对标次序='1',
                  竞品品牌='SAMSUNG', 竞品型号='Galaxy S25', 竞品配置1='12+256GB'),
             dict(blank('对标表'), 行ID='B0000002', 国家='SA', 主品牌='HUAWEI', 主型号='Pura 80', 主配置1='12+256GB', 对标次序='2',
                  竞品品牌='SAMSUNG', 竞品型号='Galaxy S25+')]
    promo = [dict(blank('大促表'), 行ID='H0000001', 国家='SA', 促销名='白色星期五', 开始='2026-11-20', 结束='2026-11-30', 关联平台='Amazon、Noon')]
    ladder = [dict(blank('档位阶梯'), 行ID='G0000001', 产业='手机', 档位='<200 / 200-400 / 400-600 / 600-800 / 800-1000 / 1000+',
                   **{'分界点(美元)': '200 / 400 / 600 / 800 / 1000'}),
              dict(blank('档位阶梯'), 行ID='G0000002', 产业='平板', 档位='<150 / 150-250 / 250-350 / 350-500 / 500-800 / 800+',
                   **{'分界点(美元)': '150 / 250 / 350 / 500 / 800'})]
    timet = [dict(blank('时间匹配'), 行ID=f'W{i + 1:07d}', 周=w, **{'起始日(周一)': s, '结束日(周日)': e}, 月='202611', 季='2026Q4')
             for i, (w, s, e) in enumerate([('2026W46', '2026-11-09', '2026-11-15'), ('2026W47', '2026-11-16', '2026-11-22'),
                                            ('2026W48', '2026-11-23', '2026-11-29')])]
    country = [dict(blank('国家默认平台'), 行ID='C0000001', 国家编码='SA', 国家名='沙特', 默认平台=''),
               dict(blank('国家默认平台'), 行ID='C0000002', 国家编码='DE', 国家名='德国', 默认平台='Amazon')]
    sales = [dict(blank('销量表'), 行ID='S0000001', 周='2026W48', 国家='SA', 产业='手机', 品牌='HUAWEI', 型号='Pura 80',
                  配置1='12+256GB', 销量='120', 来源='模拟')]
    links = [dict(blank('链接运营表'), 行ID='L0000001', 国家='SA', 产业='手机', 平台='Amazon', 品牌='HUAWEI', 型号='Pura 80',
                  配置1='12+256GB', 链接='https://example.com/a', 链接来源='人工', 备注='初始链接')]
    brand_order = [dict(blank('对比品牌配置'), 行ID='D0000001', 国家编码='', 产业='手机', 排序='1', 品牌='SAMSUNG', 备注='产业默认')]
    recrawl = [dict(blank('补采任务'), 行ID='R0000001', 创建时间='2026-12-02 10:00:00', 国家编码='SA', 国家名='沙特', 产业='手机',
                    品牌='HUAWEI', 型号='Pura 80', 配置1='12+256GB', 平台='Amazon', 周='2026W46', 原因='该周价格缺失',
                    状态='待补采', 关联行ID='', 备注='')]
    return {'价格主表': price, '产品树': tree, '对标表': bench, '大促表': promo, '档位阶梯': ladder, '时间匹配': timet,
            '国家默认平台': country, '国家产业默认呈现': [], '销量表': sales, '链接运营表': links,
            '对比品牌配置': brand_order, '补采任务': recrawl, '采后确认表': [], '产品提议表': []}


def write_fixture(data_dir):
    os.makedirs(os.path.join(data_dir, 'tables'), exist_ok=True)
    for name, rows in fixture_tables().items():
        T.save_table(data_dir, name, T.TABLES[name]['columns'], rows)


def read_bytes(data_dir, table):
    with open(T.table_path(data_dir, table), 'rb') as f:
        return f.read()


class TempDataTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp(prefix='pl-ds-test-')
        write_fixture(self.dir)

    def tearDown(self):
        shutil.rmtree(self.dir, ignore_errors=True)


# ---------------- 表读写 ----------------

class TablesTest(TempDataTest):
    def test_roundtrip_lossless_and_empty_preserved(self):
        for name in T.TABLES:
            self.assertTrue(T.roundtrip_lossless(T.table_path(self.dir, name)), name)
        cols, rows = T.load_table(self.dir, '价格主表')
        self.assertEqual(cols, PRICE_COLS)
        self.assertEqual(rows[0]['配置2'], '')

    def test_reads_gb18030(self):
        path = T.table_path(self.dir, '大促表')
        cols, rows = T.read_table(path)
        with open(path, 'wb') as f:
            f.write(T.serialize_table(cols, rows).encode('gb18030'))
        self.assertEqual(T.read_table(path)[1][0]['促销名'], '白色星期五')

    def test_row_id_allocation_never_reuses(self):
        _, rows = T.load_table(self.dir, '价格主表')
        rows = [r for r in rows if r['行ID'] != 'P0000005']
        self.assertEqual(T.alloc_row_ids('价格主表', rows, 2), ['P0000028', 'P0000029'])
        self.assertEqual(T.next_row_id('大促表', []), 'H0000001')


# ---------------- 校验 ----------------

class ValidateTest(TempDataTest):
    def setUp(self):
        super().setUp()
        self.store = Store(self.dir)

    def base(self, **kw):
        r = price_row('', '2026W49', '2026-12-02', 'SA', '手机', 'HUAWEI', 'Pura 80', 3050, c1='12+256GB')
        r.update(kw)
        return r

    def one(self, row, table='价格主表'):
        return self.store.validate(table, [(2, row)])[0]

    def assertReason(self, res, text):
        self.assertEqual(res['status'], 'error', res)
        self.assertTrue(any(text in r for r in res['reasons']), res['reasons'])

    def test_valid_new_row(self):
        self.assertEqual(self.one(self.base())['status'], 'new')

    def test_required(self):
        self.assertReason(self.one(self.base(平台成交价='')), '必填列「平台成交价」为空')

    def test_catalog_country_platform_brand_industry(self):
        self.assertReason(self.one(self.base(国家编码='XX')), '国家编码「XX」不在名录')
        self.assertReason(self.one(self.base(平台='NoSuch')), '平台「NoSuch」不在')
        # 2026-12-01：新平台用「新增平台=是」声明（新国家 / 新渠道）；与已有平台只差大小写的不放行
        self.assertEqual(self.one(self.base(平台='JD', 新增平台='是'))['status'], 'new')
        self.assertReason(self.one(self.base(平台='amazon', 新增平台='是')), '只差大小写')
        self.assertReason(self.one(self.base(品牌='NOKIA')), '品牌「NOKIA」不在产品树')
        self.assertReason(self.one(self.base(产业='家电')), '产业「家电」不在名录')

    def test_week_and_date_format(self):
        self.assertReason(self.one(self.base(周='2026-49')), '格式应为 2026W48')
        self.assertReason(self.one(self.base(周='2026W48')), 'ISO 周（2026W49）不一致')
        # 兼容 Excel 自动转换的斜杠/单数字日期（2026/12/2 → 2026-12-02），并仍校验 ISO 周一致；非法文本照常拒
        self.assertEqual(self.one(self.base(采集日期='2026/12/2'))['status'], 'new')
        self.assertReason(self.one(self.base(周='2026W48', 采集日期='2026/12/2')), 'ISO 周（2026W49）不一致')
        self.assertReason(self.one(self.base(采集日期='2026年12月2日')), 'YYYY-MM-DD')
        self.assertReason(self.one(self.base(版本='0')), '版本「0」应为正整数')
        self.assertEqual(self.one(self.base(版本=''))['status'], 'new')   # 版本缺省 1

    def test_version_axis_and_optional_note(self):
        """Eason 2026-12-01 深夜 59：一周下面可以有多个版本（补采 / 不同来源），「版本说明」不必填、不进行键。"""
        self.assertEqual(self.one(self.base(版本='1', 版本说明='首次采集'))['status'], 'new')
        # 同一周同一产品第二个版本 → 另一行（行键含版本）；美元价跟着本币价改（审计 F-24：两列要对得上）
        res = self.store.validate('价格主表', [(2, self.base(版本='1')), (3, self.base(版本='2', 平台成交价='3000', **{'平台成交价(美元)': '800.00'}))])
        self.assertEqual([r['status'] for r in res], ['new', 'new'])
        # 版本相同、说明不同 → 仍是同一行键（说明不进行键）
        res = self.store.validate('价格主表', [(2, self.base(版本='1', 版本说明='a')), (3, self.base(版本='1', 版本说明='b'))])
        self.assertEqual(res[0]['status'], 'new')
        self.assertReason(res[1], '与第 2 行重复')
        self.assertNotIn('版本说明', T.TABLES['价格主表']['required'])
        self.assertIn('版本', T.TABLES['价格主表']['key'])
        self.assertNotIn('版本说明', T.TABLES['价格主表']['key'])
        # 旧列名「采集批次」直接提交也认
        self.assertEqual(self.one(self.base(版本='', **{'采集批次': '3'}))['status'], 'new')
        self.assertReason(self.one(self.base(版本='', **{'采集批次': 'x'})), '版本「x」应为正整数')

    def test_numbers(self):
        self.assertReason(self.one(self.base(平台成交价='-1')), '平台成交价应为正数')
        self.assertReason(self.one(self.base(平台划线价='abc')), '平台划线价')
        self.assertReason(self.one(self.base(**{'汇率(本币/美元)': '37.5'})), '汇率不合理')
        # 2026-12-04 审计 F-24：美元价列填了值就要与「本币 ÷ 汇率」一致——改汇率时把夹具里按 3.75 算的美元价清掉
        self.assertEqual(self.one(self.base(**{'汇率(本币/美元)': '3.70', '平台成交价(美元)': ''}))['status'], 'new')
        self.assertReason(self.one(self.base(是否套装='Y')), '是否套装')

    def test_config_by_industry(self):
        self.assertReason(self.one(self.base(配置1='12G')), '手机配置1')
        self.assertReason(self.one(self.base(配置2='柔光屏')), '手机配置2（网络制式）')
        tab = self.base(产业='平板', 型号="MatePad 11.5'", 配置1='8+256GB', 配置2='5G')
        self.assertReason(self.one(tab), '平板配置2（网络制式）')
        tab.update(配置2='WiFi', 配置3='哑光')
        self.assertReason(self.one(tab), '平板配置3（屏幕工艺）')

    def test_model_must_be_in_tree_or_declared_new(self):
        self.assertReason(self.one(self.base(型号='Pura 90')), '型号未在产品树定义')
        # 2026-12-14：新增型号=是 支持系列留空（不指定系列，如 IoT）或指定具体系列
        self.assertEqual(self.one(self.base(型号='Pura 90', 新增型号='是'))['status'], 'new')
        self.assertEqual(self.one(self.base(型号='Pura 90', 新增型号='是', 系列='Pura'))['status'], 'new')

    def test_variant_detected_and_cannot_be_bypassed(self):
        for name in ('pura80', 'PURA-80', 'Pura  80', 'Ｐｕｒａ 80'):
            res = self.one(self.base(型号=name, 新增型号='是', 系列='Pura'))
            self.assertReason(res, '是不是指『Pura 80』')
            self.assertEqual(res['suggestions'], ['Pura 80'])
            self.assertEqual(res['suggestFields'], ['型号'])  # 管理台一键替换：建议值落到哪一列
        # + 号保留：Galaxy S25+ 不是 Galaxy S25 的变体
        ok = self.one(self.base(品牌='SAMSUNG', 型号='Galaxy S25+', 配置1='12+256GB'))
        self.assertEqual(ok['status'], 'new', ok)

    def test_row_key_unique_in_batch_and_table(self):
        res = self.store.validate('价格主表', [(2, self.base()), (3, self.base())])
        self.assertEqual(res[0]['status'], 'new')
        self.assertReason(res[1], '与第 2 行重复')
        dup = self.base(周='2026W48', 采集日期='2026-11-25')
        self.assertReason(self.one(dup), '行键与表内 P0000019 重复')

    def test_row_id_states(self):
        _, rows = T.load_table(self.dir, '价格主表')
        changed = dict(rows[0], 平台成交价='2999')
        self.assertEqual(self.one(changed)['status'], 'update')
        self.assertEqual(self.one(dict(rows[0]))['status'], 'unchanged')
        self.assertEqual(self.one(self.base(行ID='P0009999'))['status'], 'new')
        self.assertReason(self.one(self.base(行ID='X12')), '不符合 P+7位数字')

    def test_other_tables(self):
        blank = {c: '' for c in T.TABLES['对标表']['columns']}
        bad = dict(blank, 国家='SA', 主品牌='HUAWEI', 主型号='Mate 70', 对标次序='0', 竞品品牌='SAMSUNG', 竞品型号='Galaxy S25')
        self.assertReason(self.one(bad, '对标表'), '对标次序应为正整数')
        ghost = dict(bad, 对标次序='1', 竞品型号='Galaxy S99')
        self.assertReason(self.one(ghost, '对标表'), '竞品侧')
        good = dict(bad, 对标次序='1', 主配置1='12+512GB', 竞品配置1='12+256GB')
        self.assertEqual(self.one(good, '对标表')['status'], 'new')
        promo = {c: '' for c in T.TABLES['大促表']['columns']}
        promo.update(国家='SA', 促销名='双十二', 开始='2026-12-12', 结束='2026-12-01')
        self.assertReason(self.one(promo, '大促表'), '开始日期应不晚于结束日期')
        promo.update(开始='2026-11-20', 结束='2026-11-30', 促销名='白色星期五')
        self.assertReason(self.one(promo, '大促表'), '行键与表内 H0000001 重复')

    def test_brand_order_table(self):
        """对比品牌配置（2026-12-07）：产业必填；国家编码留空 = 产业默认；排序(1,2,3)+品牌两列且同组排序唯一。"""
        blank = {c: '' for c in T.TABLES['对比品牌配置']['columns']}
        self.assertReason(self.one(dict(blank), '对比品牌配置'), '必填列「产业」为空')
        self.assertReason(self.one(dict(blank, 国家编码='XX', 产业='手机', 排序='1', 品牌='SAMSUNG'), '对比品牌配置'), '国家编码「XX」不在名录')
        self.assertReason(self.one(dict(blank, 产业='冰箱', 排序='1', 品牌='SAMSUNG'), '对比品牌配置'), '产业「冰箱」不在名录')
        self.assertReason(self.one(dict(blank, 产业='手机', 排序='0', 品牌='SAMSUNG'), '对比品牌配置'), '排序应为正整数')
        self.assertReason(self.one(dict(blank, 产业='手机', 排序='1', 品牌='NOKIA'), '对比品牌配置'), '品牌「NOKIA」不在产品树')
        # 夹具里已有 D0000001 (国家='', 产业='手机', 排序='1', 品牌='SAMSUNG')：同组同品牌撞行键，同组同排序不同品牌撞排序
        self.assertReason(self.one(dict(blank, 产业='手机', 排序='1', 品牌='SAMSUNG'), '对比品牌配置'), '行键与表内 D0000001 重复')
        self.assertReason(self.one(dict(blank, 产业='手机', 排序='1', 品牌='HUAWEI'), '对比品牌配置'), '排序「1」与表内 D0000001 重复')
        # 具体国家下同一品牌与排序合法放行
        self.assertEqual(self.one(dict(blank, 国家编码='SA', 产业='手机', 排序='1', 品牌='SAMSUNG'), '对比品牌配置')['status'], 'new')


# ---------------- 打包 ----------------

def decode_facts(pack):
    return json.loads(gzip.decompress(base64.b64decode(pack['factPackB64'])))


class PackBuilderTest(TempDataTest):
    def build(self, builder=None):
        builder = builder or pack_builder.PackBuilder()
        return builder.build(pack_builder.load_all(self.dir)), builder

    def test_marketing_name_is_model_level_and_optional(self):
        # 传播名（Eason 2026-12-02）：产品树型号级列 → 包里 marketing_name；只在一张配置行上写了也覆盖整个型号；没写 = ''
        self.assertIn('传播名', T.TABLES['产品树']['columns'])
        pack, _ = self.build()
        prods = pack['dims']['product']
        pura = {p['marketing_name'] for p in prods if (p['brand'], p['model_name']) == ('HUAWEI', 'Pura 80')}
        self.assertEqual(pura, {'Huawei Pura 80'})
        self.assertEqual({p['marketing_name'] for p in prods if p['model_name'] == 'Galaxy S25'}, {''})
        self.assertEqual({p['model_name'] for p in prods if p['marketing_name']}, {'Pura 80'})  # 不改型号本身

    def test_products_romram_sku_ids(self):
        pack, _ = self.build()
        prods = {p['sku_id']: p for p in pack['dims']['product']}
        self.assertIn('own-huawei-pura-80__12-256gb__x', prods)
        s25, s25p = 'cmp-samsung-galaxy-s25__12-256gb__x', 'cmp-samsung-galaxy-s25-plus__12-256gb__x'
        self.assertIn(s25, prods)
        self.assertIn(s25p, prods)
        self.assertNotEqual(prods[s25]['model_id'], prods[s25p]['model_id'])
        tabs = [p for p in prods.values() if p['model_name'] == "MatePad 11.5'"]
        self.assertEqual(sorted(p['romram'] for p in tabs), ['8+256GB / WiFi', '8+256GB / WiFi / 柔光屏'])
        self.assertEqual(len({p['sku_id'] for p in tabs}), 2)
        self.assertEqual({p['color'] for p in tabs}, {'—'})
        p = prods['own-huawei-pura-80__12-256gb__x']
        self.assertEqual((p['cat1'], p['cat2'], p['series'], p['is_own']), ('12+256GB', '', 'Pura', True))
        self.assertEqual((p['first_week'], p['last_week'], p['launch_date']), ('202646', '202648', '2026-11-11'))

    def test_facts_roundtrip_and_row_ids(self):
        pack, _ = self.build()
        f = decode_facts(pack)
        self.assertEqual(len(f['cols']['w']), 27)
        self.assertEqual(sorted(f['cols']['rid']), list(range(1, 28)))
        i = f['cols']['rid'].index(1)
        self.assertEqual(f['skus'][f['cols']['s'][i]], 'own-huawei-pura-80__12-256gb__x')
        self.assertEqual(f['channels'][f['cols']['h'][i]], 'SA:amazon')
        self.assertEqual((f['cols']['p'][i], f['cols']['rrp'][i], f['cols']['fx'][i]), (3000.0, 3500.0, 3.75))
        self.assertEqual(set(f['dict']['seller']), {'—'})
        chans = {c['channel_id']: c for c in pack['dims']['channel']}
        self.assertEqual(chans['SA:noon']['platform'], 'Noon')
        self.assertNotIn('store_type', chans['SA:noon'])

    def test_default_platform_and_own_model_rules(self):
        pack, _ = self.build()
        regions = {r['country_code']: r for r in pack['dims']['region']}
        # 默认平台置空 → 取价格行数最多的平台；表里写了 → 用表里的
        self.assertEqual(regions['SA']['default_platform'], 'Amazon')
        self.assertEqual(regions['DE']['default_platform'], 'Amazon')
        self.assertEqual([r['country_code'] for r in pack['dims']['region']], ['SA', 'DE'])
        # 国家产业默认呈现为空时的兜底 = 该国我司该产业成交价(美元)中位最高的型号（Mate 70 > Pura 80）
        self.assertEqual(regions['SA']['default_own_models']['phone'], 'own-huawei-mate-70')
        blank_pres = {c: '' for c in T.TABLES['国家产业默认呈现']['columns']}
        pres_rows = [dict(blank_pres, 行ID='V0000001', 国家编码='SA', 产业='手机', 组序='1',
                          主品牌='HUAWEI', 主型号='Pura 80', 主配置1='12+256GB',
                          默认竞品='SAMSUNG|Galaxy S25|12+256GB')]
        T.save_table(self.dir, '国家产业默认呈现', T.TABLES['国家产业默认呈现']['columns'], pres_rows)
        pack, _ = self.build()
        self.assertEqual(pack['dims']['region'][0]['default_own_models']['phone'], 'own-huawei-pura-80')
        self.assertNotIn('phone', pack['dims']['region'][1]['default_own_models'])  # DE 无我司手机

    def test_tiers_and_ref_price(self):
        pack, _ = self.build()
        prods = {p['sku_id']: p for p in pack['dims']['product']}
        p = prods['own-huawei-pura-80__12-256gb__x']
        # 划线价优先：3500/3.75 与 4000/3.75 的中位 = 1000 → 1000+
        self.assertEqual(p['ref_price_usd'], 1000.0)
        self.assertEqual(p['tier_by_country'], {'SA': '1000+'})
        self.assertEqual(prods['cmp-samsung-galaxy-s25__12-256gb__x']['tier_by_country'], {'DE': '800-1000', 'SA': '800-1000'})
        self.assertEqual(pack['dims']['tier']['labels']['phone']['<200'], '入门 · <$200')
        self.assertEqual(pack['dims']['tier']['labels']['phone']['800-1000'], '$800–$1,000')
        self.assertEqual(pack['dims']['tier']['labels']['phone']['1000+'], '旗舰 · $1000+')

    def test_inflated_rrp_excluded_from_ref_price(self):
        rows = fixture_tables()['价格主表']
        for r in rows:
            if r['型号'] == 'Mate 70':
                r['平台划线价'] = '99999'
                r['平台划线价(美元)'] = '26666.4'
        T.save_table(self.dir, '价格主表', PRICE_COLS, rows)
        pack, _ = self.build()
        p = next(p for p in pack['dims']['product'] if p['model_name'] == 'Mate 70')
        self.assertEqual(p['ref_price_usd'], 1200.0)

    def test_benchmark_promo_sales_prevgen(self):
        tree = fixture_tables()['产品树'] + [tree_row('T0000008', '手机', 'HUAWEI', 'Pura 70', 'Pura', '是', '12+256GB')]
        T.save_table(self.dir, '产品树', T.TABLES['产品树']['columns'], tree)
        price = fixture_tables()['价格主表'] + [price_row('P0000028', '2026W46', '2026-11-11', 'SA', '手机', 'HUAWEI', 'Pura 70', 2000, c1='12+256GB')]
        T.save_table(self.dir, '价格主表', PRICE_COLS, price)
        pack, _ = self.build()
        b = pack['dims']['benchmark']
        self.assertEqual([(x['own_model_id'], x['own_romram'], x['competitor_sku_id'], x['sort']) for x in b], [
            ('own-huawei-pura-80', '12+256GB', 'cmp-samsung-galaxy-s25__12-256gb__x', 1),
            ('own-huawei-pura-80', '12+256GB', 'cmp-samsung-galaxy-s25-plus__12-256gb__x', 2)])
        self.assertEqual(pack['dims']['promo'][0]['platforms'], ['Amazon', 'Noon'])
        self.assertEqual(pack['dims']['promo'][0]['promo_id'], 'H0000001')
        s = pack['sales'][0]
        self.assertEqual((s['modelId'], s['category1'], s['periodId'], s['qty'], s['psiType']),
                         ('own-huawei-pura-80', '12+256GB', '202648', 120, 'simulated'))
        self.assertEqual(pack['prevGen'], [{'m': 'own-huawei-pura-80', 'r': '12+256GB', 'p': [['own-huawei-pura-70', '12+256GB']]}])
        self.assertEqual(pack['meta']['prevGenFailed'], 0)
        self.assertEqual(pack['meta']['unresolvedBenchmark'], [])

    def test_incremental_rebuild_only_affected_parts(self):
        builder = pack_builder.PackBuilder()
        first, _ = self.build(builder)
        self.assertIn('facts', builder.last_rebuilt)
        rows = fixture_tables()['大促表']
        rows[0]['结束'] = '2026-12-01'
        T.save_table(self.dir, '大促表', T.TABLES['大促表']['columns'], rows)
        second, _ = self.build(builder)
        self.assertEqual(builder.last_rebuilt, ['promo'])
        self.assertEqual(first['factPackB64'], second['factPackB64'])
        self.assertNotEqual(first['tablesVersion'], second['tablesVersion'])
        rows = fixture_tables()['价格主表']
        rows[0]['平台成交价'] = '2900'
        T.save_table(self.dir, '价格主表', PRICE_COLS, rows)
        self.build(builder)
        self.assertIn('facts', builder.last_rebuilt)
        self.assertNotIn('promo', builder.last_rebuilt)

    def test_brand_order_pack_and_incremental(self):
        """对比品牌配置 → dims.brandOrder；只改这张表只重打 brandOrder 部件；旧数据目录缺这张表 = 空表。"""
        builder = pack_builder.PackBuilder()
        first, _ = self.build(builder)
        self.assertEqual(first['dims']['brandOrder'], [{'country_code': None, 'industry': 'phone', 'brands': ['SAMSUNG']}])
        rows = fixture_tables()['对比品牌配置']
        rows.append(dict(rows[0], 行ID='D0000002', 国家编码='SA', 产业='手机', 排序='1', 品牌='SAMSUNG'))
        rows.append(dict(rows[0], 行ID='D0000003', 国家编码='SA', 产业='手机', 排序='2', 品牌='GHOST'))
        T.save_table(self.dir, '对比品牌配置', T.TABLES['对比品牌配置']['columns'], rows)
        second, _ = self.build(builder)
        self.assertEqual(builder.last_rebuilt, ['brandOrder'])
        # 产品树里没有的品牌（GHOST）不进包；产业中文 → 产业码
        self.assertEqual(second['dims']['brandOrder'][1], {'country_code': 'SA', 'industry': 'phone', 'brands': ['SAMSUNG']})
        self.assertEqual(first['factPackB64'], second['factPackB64'])
        os.remove(T.table_path(self.dir, '对比品牌配置'))
        self.assertEqual(pack_builder.load_all(self.dir)['对比品牌配置'], [])


# ---------------- 写入流水线（导入验收场景） ----------------

class ImportScenarioTest(TempDataTest):
    """验收场景：导出模板 → 改 1 行价格 + 新增 1 行 + 系列未定义的新型号 + 已有名称的变体 + 行键重复 → 导入。"""

    def setUp(self):
        super().setUp()
        self.store = Store(self.dir)
        cols, rows = self.store.export_rows('价格主表')
        self.template = xlsx_io.write_xlsx(cols, rows, '价格主表')
        _, self.rows = xlsx_io.read_xlsx(self.template)

    def scenario_file(self):
        rows = [dict(r) for r in self.rows]
        rows[0]['平台成交价'] = '2888'                       # ① 改 1 行价格（P0000001）
        new = dict(rows[0], 行ID='', 周='2026W49', 采集日期='2026-12-02', 平台成交价='2950', **{'平台成交价(美元)': '', '平台划线价(美元)': ''})
        undefined = dict(new, 型号='Pura 90', 新增型号='', 系列='')  # ③ 未声明新增的新型号
        variant = dict(new, 型号='PURA-80')                   # ④ 已有名称的变体
        dup = dict(rows[3], 行ID='')                          # ⑤ 与表内 P0000004 行键重复
        rows += [new, undefined, variant, dup]                # ② 新增 1 行
        return xlsx_io.write_xlsx(self.store.template_columns('价格主表'), rows, '价格主表')

    def test_template_is_text_and_roundtrips(self):
        self.assertEqual(self.rows[0]['配置1'], '12+256GB')
        self.assertEqual(self.rows[0]['采集日期'], '2026-11-11')
        self.assertEqual(self.rows[0]['行ID'], 'P0000001')
        self.assertEqual(len(self.rows), 27)

    def test_batch_incremental_new_country_platform_model(self):
        """同批导入新国家/新平台/新型号：首行声明后，后续行无需重复填新增标记，且不同配置自动入产品树。"""
        base = {c: '' for c in self.store.template_columns('价格主表')}
        row1 = dict(base, 周='2026W36', 版本='1', 采集日期='2026/9/1', 国家编码='CN', 国家名='中国', 区域='中国区',
                    币种='CNY', 产业='PC', 品牌='HUAWEI', 型号='MateBook Pro S', 配置1='16+512GB', 配置2='Core Ultra 7',
                    平台='JD', 平台成交价='7788', 平台划线价='7999', 是否套装='否',
                    **{'汇率(本币/美元)': '7.1', '新增国家': '是', '新增平台': '是', '新增型号': '是', '系列': 'MateBook Pro'})
        row2 = dict(base, 周='2026W37', 版本='1', 采集日期='2026/9/8', 国家编码='CN',
                    币种='CNY', 产业='PC', 品牌='HUAWEI', 型号='MateBook Pro S', 配置1='32+1TB', 配置2='Core Ultra 7',
                    平台='JD', 平台成交价='9299', 平台划线价='9999', 是否套装='否',
                    **{'汇率(本币/美元)': '7.1'})
        out = self.store.apply('价格主表', [(2, row1), (3, row2)], reason='批内增量测试', operator='admin')
        self.assertEqual(out['summary']['error'], 0)
        self.assertEqual(out['summary']['new'], 2)
        added_cn = [r for r in self.store.tables['价格主表'] if r['国家编码'] == 'CN']
        self.assertEqual(len(added_cn), 2)
        self.assertEqual(added_cn[1]['国家名'], '中国')
        self.assertEqual(added_cn[1]['区域'], '中国区')
        tree_cfgs = {r['配置1'] for r in self.store.tables['产品树'] if r['型号'] == 'MateBook Pro S'}
        self.assertEqual(tree_cfgs, {'16+512GB', '32+1TB'})
        self.assertIn('新增型号', self.store.template_columns('价格主表'))

    def test_dry_run_two_pass_three_rejected_with_distinct_reasons(self):
        rows = self.store.parse_upload('价格主表', self.scenario_file())
        res = self.store.validate('价格主表', rows)
        summary = V.summarize(res)
        self.assertEqual((summary['update'], summary['new'], summary['error'], summary['unchanged']), (1, 1, 3, 26))
        errors = [r for r in res if r['status'] == 'error']
        self.assertEqual([r['line'] for r in errors], [30, 31, 32])
        self.assertIn('型号未在产品树定义', errors[0]['reasons'][0])
        self.assertIn('是不是指『Pura 80』', errors[1]['reasons'][0])
        self.assertIn('行键与表内 P0000004 重复', errors[2]['reasons'][0])

    def test_default_rejects_whole_batch(self):
        before = read_bytes(self.dir, '价格主表')
        rows = self.store.parse_upload('价格主表', self.scenario_file())
        with self.assertRaises(WriteRejected):
            self.store.apply('价格主表', rows)
        self.assertEqual(read_bytes(self.dir, '价格主表'), before)
        self.assertEqual(self.store.backups(), [])

    def test_partial_writes_only_passing_rows_and_backup_restores_bytes(self):
        before = read_bytes(self.dir, '价格主表')
        rows = self.store.parse_upload('价格主表', self.scenario_file())
        out = self.store.apply('价格主表', rows, reason='导入', operator='dickson', partial=True)
        self.assertEqual(out['summary']['error'], 3)
        table = {r['行ID']: r for r in self.store.tables['价格主表']}
        self.assertEqual(len(table), 28)
        self.assertEqual(table['P0000001']['平台成交价'], '2888')
        self.assertEqual(table['P0000001']['平台成交价(美元)'], '770.13')  # 本币价改了 → 美元价按汇率重算
        self.assertEqual(table['P0000028']['周'], '2026W49')
        self.assertEqual(table['P0000028']['平台成交价(美元)'], '786.67')
        # 包里立即生效：P0000001 的事实行价格 = 2888
        f = decode_facts(self.store.pack)
        self.assertEqual(f['cols']['p'][f['cols']['rid'].index(1)], 2888.0)
        self.assertIn('202649', f['weeks'])
        backups = self.store.backups()
        self.assertEqual(backups[0]['id'], out['backupId'])
        self.assertEqual(backups[0]['operator'], 'dickson')
        self.assertEqual(backups[0]['tables'], {'价格主表': 27, '时间匹配': 3, '补采任务': 1})
        restored = self.store.restore(out['backupId'], 'dickson')
        self.assertEqual(restored['restored'], ['价格主表', '时间匹配', '补采任务'])
        self.assertEqual(read_bytes(self.dir, '价格主表'), before)
        self.assertEqual(len(self.store.tables['价格主表']), 27)
        self.assertTrue(any(b['reason'].startswith('恢复前') for b in self.store.backups()))

    def test_new_model_with_series_adds_tree_row(self):
        new = dict(self.rows[0], 行ID='', 周='2026W49', 采集日期='2026-12-02', 型号='Pura 90', 新增型号='是', 系列='Pura')
        out = self.store.apply('价格主表', [(2, new)])
        self.assertEqual(out['summary']['new'], 1)
        tree = [r for r in self.store.tables['产品树'] if r['型号'] == 'Pura 90']
        self.assertEqual([(r['系列'], r['配置1'], r['行ID']) for r in tree], [('Pura', '12+256GB', 'T0000008')])
        self.assertTrue(any(p['model_id'] == 'own-huawei-pura-90' and p['is_own'] for p in self.store.pack['dims']['product']))

    def test_replace_mode_deletes_missing_rows(self):
        keep = [dict(r) for r in self.rows[:5]]
        data = xlsx_io.write_xlsx(self.store.template_columns('价格主表'), keep, '价格主表')
        rows = self.store.parse_upload('价格主表', data)
        out = self.store.apply('价格主表', rows, replace=True)
        self.assertEqual(out['deleted'], 22)
        self.assertEqual(sorted(r['行ID'] for r in self.store.tables['价格主表']), [f'P000000{i}' for i in range(1, 6)])
        # 默认 upsert 不删
        store2 = Store(self.dir)
        self.assertEqual(len(store2.tables['价格主表']), 5)

    def test_old_template_header_alias(self):
        """旧模板 / 旧表文件里的「采集批次」读成「版本」；写盘后表头换成新名、「版本说明」列补空。"""
        old_cols = ['版本' if c == '采集批次' else c for c in PRICE_COLS]
        old_cols = [c for c in old_cols if c != '版本说明']
        buf = io.StringIO()
        w = csv.writer(buf)
        w.writerow(['采集批次' if c == '版本' else c for c in old_cols])
        w.writerow([self.rows[0].get(c, '') for c in old_cols])
        rows = self.store.parse_upload('价格主表', buf.getvalue().encode('utf-8'))
        self.assertEqual(self.store.validate('价格主表', rows)[0]['status'], 'unchanged')
        # xlsx 旧模板同样
        xcols = ['采集批次' if c == '版本' else c for c in old_cols]
        xrows = [{'采集批次' if k == '版本' else k: v for k, v in r.items() if k != '版本说明'} for r in [self.rows[0]]]
        rows = self.store.parse_upload('价格主表', xlsx_io.write_xlsx(xcols, xrows, '价格主表'))
        self.assertEqual(self.store.validate('价格主表', rows)[0]['status'], 'unchanged')
        # 旧格式表文件：读出来列 = schema（含版本说明）、版本值不丢
        path = T.table_path(self.dir, '价格主表')
        cols, data = T.read_table(path)
        with open(path, 'w', encoding='utf-8-sig', newline='') as f:
            wr = csv.writer(f, lineterminator='\n')
            wr.writerow(['采集批次' if c == '版本' else c for c in cols if c != '版本说明'])
            for r in data:
                wr.writerow([r.get(c, '') for c in cols if c != '版本说明'])
        cols2, rows2 = T.load_table(self.dir, '价格主表')
        self.assertEqual(cols2, PRICE_COLS)
        self.assertTrue(all(r['版本'] == r0.get('版本', '') and r['版本说明'] == '' for r, r0 in zip(rows2, data)))

    def test_csv_upload_and_unknown_columns(self):
        buf = io.StringIO()
        w = csv.writer(buf)
        w.writerow(PRICE_COLS)
        w.writerow([self.rows[0].get(c, '') for c in PRICE_COLS])
        rows = self.store.parse_upload('价格主表', buf.getvalue().encode('gb18030'))
        self.assertEqual(self.store.validate('价格主表', rows)[0]['status'], 'unchanged')
        with self.assertRaises(ValueError):
            self.store.parse_upload('价格主表', ('行ID,周,怪列\n').encode('utf-8'))

    def test_row_edit_and_delete(self):
        row = dict(self.store.tables['大促表'][0], 结束='2026-12-02')
        new = {c: '' for c in T.TABLES['大促表']['columns']}
        new.update(国家='DE', 促销名='黑五', 开始='2026-11-27', 结束='2026-11-30', 关联平台='Amazon')
        out = self.store.apply('大促表', [(1, row), (2, new)])
        self.assertEqual(out['summary'], {'update': 1, 'new': 1, 'unchanged': 0, 'error': 0})
        promos = {p['promo_id']: p for p in self.store.pack['dims']['promo']}
        self.assertEqual(promos['H0000001']['end_date'], '2026-12-02')
        self.assertEqual(promos['H0000002']['promo_name'], '黑五')
        self.store.apply('大促表', [], deletes=['H0000001'])
        self.assertEqual([p['promo_id'] for p in self.store.pack['dims']['promo']], ['H0000002'])
        with self.assertRaises(WriteRejected):
            self.store.apply('大促表', [], deletes=['H0000099'])


# ---------------- 清洁检查 ----------------

class CleanCheckTest(TempDataTest):
    def setUp(self):
        rows = fixture_tables()['价格主表']
        super().setUp()
        for r in rows:
            if r['型号'] == 'Mate 70' and r['周'] == '2026W47':
                r['平台成交价'] = '45000'
                r['平台成交价(美元)'] = '12000.00'
        T.save_table(self.dir, '价格主表', PRICE_COLS, rows)
        self.store = Store(self.dir)

    def test_lists_outlier_and_mom(self):
        # 2026-12-11 起 clean_issues() 默认静默「非最新周且单候选」异常；此处传 include_historical_single=True 验证底层规则数学
        kinds = {}
        for i in self.store.clean_issues(include_historical_single=True):
            kinds.setdefault(i['kind'], []).append(i)
        self.assertEqual(len(kinds['outlier']), 1)
        self.assertEqual(kinds['outlier'][0]['rowIds'], ['P0000012'])
        self.assertEqual({tuple(i['rowIds']) for i in kinds['mom']}, {('P0000003', 'P0000012'), ('P0000012', 'P0000021')})
        self.assertTrue(all(i['id'] for i in self.store.clean_issues(include_historical_single=True)))

    def test_detection_does_not_rewrite(self):
        before = read_bytes(self.dir, '价格主表')
        self.store.clean_issues()
        self.assertEqual(read_bytes(self.dir, '价格主表'), before)

    def test_resolve_actions_logged_and_hidden(self):
        outlier = next(i for i in self.store.clean_issues(include_historical_single=True) if i['kind'] == 'outlier')
        self.store.resolve_issue(outlier['id'], 'edit', 'P0000012', {'平台成交价': '4500'}, '单位多写一个 0', 'admin')
        row = next(r for r in self.store.tables['价格主表'] if r['行ID'] == 'P0000012')
        self.assertEqual((row['平台成交价'], row['平台成交价(美元)']), ('4500', '1200.00'))
        self.assertFalse(any(i['kind'] == 'outlier' for i in self.store.clean_issues(include_historical_single=True)))
        mom_left = [i for i in self.store.clean_issues(include_historical_single=True) if i['kind'] == 'mom']
        self.assertEqual(mom_left, [])  # 改值后环比恢复正常
        log = self.store.clean_log()
        self.assertEqual([(e['动作'], e['行ID'], e['操作者']) for e in log], [('改值', 'P0000012', 'admin')])
        self.assertIn('45000 → 4500', log[0]['改动'])

    def test_rrp_ratio_and_single_week_rules(self):
        """划线价比例异常、只剩单周两类规则（审计 F-60：以前这个文件里算完即删、没有任何断言）。"""
        rows = self.store.tables['价格主表']
        high = price_row('P0000090', '2026W47', '2026-11-18', 'SA', '手机', 'HUAWEI', 'Mate 70', 4500, c1='12+512GB', rrp='13500')  # 3.0 > 2.0
        low = price_row('P0000091', '2026W47', '2026-11-18', 'SA', '手机', 'HUAWEI', 'Mate 70', 4500, c1='12+512GB', rrp='4000')   # 0.89 < 1.0
        single = price_row('P0000092', '2026W47', '2026-11-18', 'SA', '手机', 'HUAWEI', 'Pura 90', 3000, c1='12+256GB')            # 只有一周有价
        normal = price_row('P0000093', '2026W47', '2026-11-18', 'SA', '手机', 'HUAWEI', 'Mate 70', 4500, c1='12+512GB', rrp='4900')  # 1.09 正常
        rows.extend([high, low, single, normal])
        self.store._clean_cache = None
        self.store._clean_cache_all = None
        kinds = {}
        for i in self.store.clean_issues(include_historical_single=True):
            kinds.setdefault(i['kind'], []).append(i)
        rrp_ids = {tuple(i['rowIds']) for i in kinds['rrp_ratio']}
        self.assertEqual(rrp_ids, {('P0000090',), ('P0000091',)})  # 夹具里其余行的划线价比例都在 1.0–2.0 之间
        self.assertTrue(any(i['detail'].endswith('= 3.00') for i in kinds['rrp_ratio']), kinds['rrp_ratio'])
        self.assertEqual([(i['rowIds'], i['detail']) for i in kinds['single_week']], [(['P0000092'], '只有 2026W47 一周有价')])
        # 阈值可调：上限放到 3.0 → 3.00 那行不再报（下限 1.0 不动，0.89 照报）
        self.store.set_clean_config({'rrp_ratio_high': 3.0})
        self.assertEqual({tuple(i['rowIds']) for i in self.store.clean_issues(include_historical_single=True) if i['kind'] == 'rrp_ratio'}, {('P0000091',)})

    def test_ignore_and_delete(self):
        issues = [i for i in self.store.clean_issues(include_historical_single=True) if i['kind'] == 'mom']
        self.store.resolve_issue(issues[0]['id'], 'ignore', None, note='真实降价', operator='dickson')
        self.assertNotIn(issues[0]['id'], {i['id'] for i in self.store.clean_issues(include_historical_single=True)})
        outlier = next(i for i in self.store.clean_issues(include_historical_single=True) if i['kind'] == 'outlier')
        out = self.store.resolve_issue(outlier['id'], 'delete', 'P0000012', note='错行', operator='dickson')
        self.assertTrue(out['backupId'])
        self.assertNotIn('P0000012', {r['行ID'] for r in self.store.tables['价格主表']})
        self.assertEqual([e['动作'] for e in self.store.clean_log()], ['忽略', '删除'])
        # 删掉 W47 后 Mate 70 出现缺周；缺周没有具体行，不能拿别的行去删
        gap = next(i for i in self.store.clean_issues() if i['kind'] == 'gap')
        self.assertEqual(gap['rowIds'], [])  # 缺周本身没有「行」（有意为之，见审计 F-58）
        # 审计 F-10：结构化字段——带列名的序列、缺口是哪几周、缺口两侧最近的有价行；前端不用解析中文 detail
        self.assertEqual(gap['missingWeeks'], ['2026W47'])
        self.assertEqual((gap['beforeRowId'], gap['afterRowId']), ('P0000003', 'P0000021'))
        self.assertEqual((gap['series']['国家编码'], gap['series']['平台'], gap['series']['品牌'], gap['series']['型号']),
                         ('SA', 'Amazon', 'HUAWEI', 'Mate 70'))
        with self.assertRaises(ValueError):
            self.store.resolve_issue(gap['id'], 'delete', 'P0000001')

    def test_batch_ignore_once(self):
        # 批量忽略（第六轮待办④）：一次算完、逐条记日志；不认识的 ID 回报 missing；备注必填由接口层校验
        issues = self.store.clean_issues(include_historical_single=True)
        ids = [i['id'] for i in issues][:3]
        out = self.store.ignore_issues(ids + ['deadbeef'], note='批量验证', operator='dickson')
        self.assertEqual((out['ok'], out['ignored'], out['missing']), (True, 3, ['deadbeef']))
        remaining = {i['id'] for i in self.store.clean_issues(include_historical_single=True)}
        for iid in ids:
            self.assertNotIn(iid, remaining)
        self.assertEqual(len(self.store.clean_log()), 3)
        self.assertEqual({e['备注'] for e in self.store.clean_log()}, {'批量验证'})

    def test_cross_platform_version_diff_and_custom_thresholds(self):
        # 在同周追加跨平台高价行与同平台高价第二版本，验证新规则与阈值持久化/重置
        rows = list(self.store.tables['价格主表'])
        base = dict(next(r for r in rows if r['型号'] == 'Mate 70' and r['周'] == '2026W46'))
        # 1) 同周新增两个平台（原平台 4500，平台B 4500，平台C 7000 → 中位 4500，平台C +56% 触发跨平台偏离）
        pf_b = dict(base, 行ID='P0009001', 平台='Extra', 平台成交价='4500', **{'平台成交价(美元)': '1200.00'})
        pf_c = dict(base, 行ID='P0009002', 平台='Jarir', 平台成交价='7000', **{'平台成交价(美元)': '1866.67'})
        # 2) 同周同平台新增第 2 版本（4500 vs 6500 → +44% 触发版本价差）
        ver2 = dict(base, 行ID='P0009003', 版本='2', 平台成交价='6500', **{'平台成交价(美元)': '1733.33'})
        T.save_table(self.dir, '价格主表', PRICE_COLS, rows + [pf_b, pf_c, ver2])
        self.store = Store(self.dir)
        issues = self.store.clean_issues(include_historical_single=True)
        cp = [i for i in issues if i['kind'] == 'cross_platform' and 'P0009002' in i['rowIds']]
        vd = [i for i in issues if i['kind'] == 'version_diff' and 'P0009003' in i['rowIds']]
        self.assertEqual(len(cp), 1)
        self.assertEqual(len(vd), 1)
        # 放宽跨平台与版本价差阈值到 100% → 两条消失；重启 Store 仍保持持久化配置
        cfg = self.store.set_clean_config({'cross_platform_ratio': 1.0, 'version_diff_ratio': 1.0})
        self.assertEqual((cfg['cross_platform_ratio'], cfg['version_diff_ratio']), (1.0, 1.0))
        self.assertFalse(any(i['kind'] == 'cross_platform' and 'P0009002' in i['rowIds'] for i in self.store.clean_issues(include_historical_single=True)))
        self.assertFalse(any(i['kind'] == 'version_diff' and 'P0009003' in i['rowIds'] for i in self.store.clean_issues(include_historical_single=True)))
        reloaded = Store(self.dir)
        self.assertEqual(reloaded.clean_config()['cross_platform_ratio'], 1.0)
        # 非法阈值被拒
        with self.assertRaises(ValueError):
            reloaded.set_clean_config({'outlier_factor': 0.5})
        with self.assertRaises(ValueError):
            reloaded.set_clean_config({'rrp_ratio_low': 3.0, 'rrp_ratio_high': 2.0})
        # 重置回默认 → 重新检出
        reloaded.set_clean_config(reset=True)
        self.assertEqual(reloaded.clean_config()['cross_platform_ratio'], 0.25)
        self.assertTrue(any(i['kind'] == 'cross_platform' and 'P0009002' in i['rowIds'] for i in reloaded.clean_issues(include_historical_single=True)))

    def test_unpicked_implausibly_low_candidate_does_not_trigger_outlier(self):
        """同组里的超低脏价候选（如 Watch 配件误抓 <5% 参考价）已被规则排除时，不再误触发「极值/离均值差过大」。"""
        rows = list(self.store.tables['价格主表'])
        tree = list(self.store.tables['产品树']) + [
            tree_row('T0000008', '穿戴', 'HUAWEI', 'Watch Ultimate 2', 'WATCH', '是'),
        ]
        for wk, dt, p, rid in (
            ('2026W46', '2026-11-11', '30000', 'P0009101'),
            ('2026W47', '2026-11-18', '30500', 'P0009102'),
            ('2026W48', '2026-11-25', '30591', 'P0009103'),
        ):
            rows.append(dict(
                price_row(rid, wk, dt, 'SA', '穿戴', 'HUAWEI', 'Watch Ultimate 2', p, c1='', rrp='33990', fx='1.0'),
                颜色='Blue',
                店铺='Official',
            ))
        # W48 同组混入一条超低配件误抓（1409 vs RRP 2199 & ref ~30000，低于 5%）
        rows.append(dict(
            price_row('P0009104', '2026W48', '2026-11-25', 'SA', '穿戴', 'HUAWEI', 'Watch Ultimate 2', '1409', c1='', rrp='2199', fx='1.0'),
            颜色='Black',
            店铺='Official',
        ))
        T.save_table(self.dir, '产品树', T.TABLES['产品树']['columns'], tree)
        T.save_table(self.dir, '价格主表', PRICE_COLS, rows)
        self.store = Store(self.dir)
        outliers = [i for i in self.store.clean_issues() if i['kind'] == 'outlier' and 'Watch Ultimate 2' in i['key']]
        self.assertEqual(outliers, [])
        q = self.store.adjudication_queue(queue='spread', q='Watch Ultimate 2', limit=10)
        self.assertEqual(len(q['items']), 1)
        self.assertEqual(q['items'][0]['pickedRowId'], 'P0009103')
        detail = self.store.adjudication_detail(q['items'][0]['id'])
        by_rid = {c['rowId']: c for c in detail['candidates']}
        self.assertTrue(by_rid['P0009104']['isImplausiblyLow'])
        self.assertFalse(by_rid['P0009103']['isImplausiblyLow'])

    def test_adjudication_batch_switch_normal_clears_outlier_and_mom(self):
        """异常取价组批量切至最接近正常周基线的正常候选后，立即消除极值与环比异常并支持撤销。"""
        rows = [dict(r) for r in self.store.tables['价格主表']]
        # 2026W47 Pura 80 12+256GB 原行 P0000010 为 3000：在同组加入一条明显偏离均值且被误采信的异常候选 9000（并保留 W46=3000, W48=3000）
        bad_row = dict(
            price_row('P0009201', '2026W47', '2026-11-18', 'SA', '手机', 'HUAWEI', 'Pura 80', '9000', c1='12+256GB', fx='3.75'),
            店铺='AbnormalShop',
            颜色='Gold',
            采信='是',
        )
        # 把 G2：Mate 70 W47 也造一条可切正常的多候选异常组，另造一个单候选极值组不可切
        # CleanCheckTest.setUp 把 P0000012 改成了 45000，这里把 P0000012 恢复为正常候选 4500，同时加一条误采信的 12000 异常候选
        m70_normal = next(r for r in rows if r['行ID'] == 'P0000012')
        m70_normal['平台成交价'] = '4500'
        m70_normal['平台成交价(美元)'] = '1200.00'
        m70_normal['店铺'] = 'Official'
        m70_bad = dict(
            price_row('P0009202', '2026W47', '2026-11-18', 'SA', '手机', 'HUAWEI', 'Mate 70', '12000', c1='12+512GB', fx='3.75'),
            店铺='ScalperShop',
            颜色='Black',
            采信='是',
        )
        single_bad = dict(
            price_row('P0009203', '2026W47', '2026-11-18', 'SA', '手机', 'HUAWEI', 'Pura 80', '12000', c1='12+512GB', fx='3.75', platform='Noon'),
            店铺='SingleAbnormal',
        )
        T.save_table(self.dir, '价格主表', PRICE_COLS, rows + [bad_row, m70_bad, single_bad])
        self.store = Store(self.dir)
        q_out = self.store.adjudication_queue(queue='outlier', limit=50)['items']
        by_key = {(it['model'], it['config'], it['platform']): it for it in q_out}
        p80_item = by_key[('Pura 80', '12+256GB', 'Amazon')]
        m70_item = by_key[('Mate 70', '12+512GB', 'Amazon')]
        self.assertEqual(p80_item['normalCandidateRowId'], 'P0000010')
        self.assertEqual(m70_item['normalCandidateRowId'], 'P0000012')
        if ('Pura 80', '12+512GB', 'Noon') in by_key:
            self.assertEqual(by_key[('Pura 80', '12+512GB', 'Noon')]['normalCandidateRowId'], '')

        # 同序列相邻正常周（2026W46/W48）若出现在环比队列，不应被误判为需要切候选
        q_mom = self.store.adjudication_queue(queue='mom', limit=50)['items']
        w46_p80 = next((it for it in q_mom if it['week'] == '2026W46' and it['model'] == 'Pura 80' and it['config'] == '12+256GB'), None)
        if w46_p80 is not None:
            self.assertEqual(w46_p80['normalCandidateRowId'], '')

        res = self.store.adjudication_batch_switch_normal([p80_item['id'], m70_item['id'], 'nonexistent'], operator='admin')
        self.assertEqual(res['switched'], 2)
        self.assertEqual(res['noNormalCandidate'], 1)
        by_rid = {r['行ID']: r for r in self.store.tables['价格主表']}
        self.assertEqual((by_rid['P0000010']['采信'], by_rid['P0009201']['采信']), ('是', ''))
        self.assertEqual((by_rid['P0000012']['采信'], by_rid['P0009202']['采信']), ('是', ''))
        q_after = self.store.adjudication_queue(queue='outlier', limit=50)['items']
        self.assertFalse(any(it['id'] in (p80_item['id'], m70_item['id']) for it in q_after))

    def test_adjudication_consecutive_anomaly_weeks_deadlock_and_bridge_guard(self):
        """连续异常周（如 W33/W34 连续误采低价互锁）同步识别正常候选；人工阶梯伪桥接与不能消除异常的候选不得误推。"""
        rows = [dict(r) for r in self.store.tables['价格主表']]
        tree = list(self.store.tables['产品树']) + [
            tree_row('T0000010', '穿戴', 'XIAOMI', 'Redmi Watch 5', 'Redmi Watch', '否'),
            tree_row('T0000011', '穿戴', 'XIAOMI', 'RampWatch', 'Redmi Watch', '否'),
            tree_row('T0000012', '穿戴', 'XIAOMI', 'NoClearWatch', 'Redmi Watch', '否'),
        ]
        timet = list(self.store.tables['时间匹配'])
        known_ws = {r['周'] for r in timet}
        extra_weeks = [
            ('2026W27', '2026-06-29', '2026-07-05'),
            ('2026W28', '2026-07-06', '2026-07-12'),
            ('2026W29', '2026-07-13', '2026-07-19'),
            ('2026W30', '2026-07-20', '2026-07-26'),
            ('2026W32', '2026-08-03', '2026-08-09'),
            ('2026W33', '2026-08-10', '2026-08-16'),
            ('2026W34', '2026-08-17', '2026-08-23'),
            ('2026W35', '2026-08-24', '2026-08-30'),
            ('2026W36', '2026-08-31', '2026-09-06'),
            ('2026W44', '2026-10-26', '2026-11-01'),
            ('2026W45', '2026-11-02', '2026-11-08'),
        ]
        blank_tm = {c: '' for c in T.TABLES['时间匹配']['columns']}
        for idx_w, (w, s, e) in enumerate(extra_weeks, start=10):
            if w not in known_ws:
                timet.append(dict(blank_tm, 行ID=f'W{idx_w:07d}', 周=w, **{'起始日(周一)': s, '结束日(周日)': e}, 月=s[:7].replace('-', ''), 季='2026Q3'))

        # 1) 连续异常周互锁：W27-W30=349, W32=349（中位=349）, W33=[185(规则误采低价), 313], W34=[189(规则误采低价), 319], W35=319, W36=319
        for rid, wk, dt, p, color in (
            ('P0009300', '2026W27', '2026-07-01', '349', 'Obsidian Black'),
            ('P0009301', '2026W28', '2026-07-08', '349', 'Obsidian Black'),
            ('P0009302', '2026W29', '2026-07-15', '349', 'Obsidian Black'),
            ('P0009303', '2026W30', '2026-07-22', '349', 'Obsidian Black'),
            ('P0009304', '2026W32', '2026-08-05', '349', 'Obsidian Black'),
            ('P0009305', '2026W33', '2026-08-12', '185', 'Black'),
            ('P0009306', '2026W33', '2026-08-10', '313', 'Obsidian Black'),
            ('P0009307', '2026W34', '2026-08-19', '189', 'Black'),
            ('P0009308', '2026W34', '2026-08-17', '319', 'Obsidian Black'),
            ('P0009309', '2026W35', '2026-08-26', '319', 'Obsidian Black'),
            ('P0009310', '2026W36', '2026-09-02', '319', 'Obsidian Black'),
        ):
            rows.append(dict(
                price_row(rid, wk, dt, 'SA', '穿戴', 'XIAOMI', 'Redmi Watch 5', p, c1='', fx='3.75', platform='eXtra'),
                颜色=color,
                店铺='eXtra Official',
            ))

        # 2) 阶梯伪桥接防护：W44=100, W45=100, W46=[100(主选), 120(候选)], W47=140 -> 100→100→140 不能强切 120
        for rid, wk, dt, p, color in (
            ('P0009321', '2026W44', '2026-10-28', '100', 'Black'),
            ('P0009322', '2026W45', '2026-11-04', '100', 'Black'),
            ('P0009323', '2026W46', '2026-11-11', '100', 'Black'),
            ('P0009324', '2026W46', '2026-11-12', '120', 'Silver'),
            ('P0009325', '2026W47', '2026-11-18', '140', 'Black'),
        ):
            rows.append(dict(
                price_row(rid, wk, dt, 'SA', '穿戴', 'XIAOMI', 'RampWatch', p, c1='', fx='3.75', platform='eXtra'),
                颜色=color,
                店铺='eXtra Official',
            ))

        # 3) 切换后仍不消除异常：W45=100, W46=[150(采信), 125(+25%>20%仍超环比)] -> 不推荐 125
        rows.append(dict(price_row('P0009331', '2026W45', '2026-11-04', 'SA', '穿戴', 'XIAOMI', 'NoClearWatch', '100', c1='', fx='3.75', platform='eXtra'), 颜色='Black', 店铺='eXtra Official'))
        rows.append(dict(price_row('P0009332', '2026W46', '2026-11-11', 'SA', '穿戴', 'XIAOMI', 'NoClearWatch', '150', c1='', fx='3.75', platform='eXtra'), 颜色='Black', 店铺='eXtra Official', 采信='是'))
        rows.append(dict(price_row('P0009333', '2026W46', '2026-11-12', 'SA', '穿戴', 'XIAOMI', 'NoClearWatch', '125', c1='', fx='3.75', platform='eXtra'), 颜色='Silver', 店铺='eXtra Official'))

        T.save_table(self.dir, '产品树', T.TABLES['产品树']['columns'], tree)
        T.save_table(self.dir, '时间匹配', T.TABLES['时间匹配']['columns'], timet)
        T.save_table(self.dir, '价格主表', PRICE_COLS, rows)
        self.store = Store(self.dir)

        rw_all = [it for it in self.store._build_adjudication_index()['items'] if it['model'] == 'Redmi Watch 5']
        by_wk = {it['week']: it for it in rw_all}
        self.assertEqual(by_wk['2026W33']['normalCandidateRowId'], 'P0009306')
        self.assertEqual(by_wk['2026W34']['normalCandidateRowId'], 'P0009308')
        self.assertEqual(by_wk['2026W32']['normalCandidateRowId'], '')
        self.assertEqual(by_wk['2026W35']['normalCandidateRowId'], '')

        q_out = {it['week']: it for it in self.store.adjudication_queue(queue='outlier', q='Redmi Watch 5', limit=50)['items']}
        self.assertEqual(q_out['2026W33']['normalCandidateRowId'], 'P0009306')
        self.assertEqual(q_out['2026W34']['normalCandidateRowId'], 'P0009308')

        res = self.store.adjudication_batch_switch_normal([by_wk['2026W33']['id'], by_wk['2026W34']['id']], operator='admin')
        self.assertEqual(res['switched'], 2)
        self.assertEqual(self.store.adjudication_queue(queue='outlier', q='Redmi Watch 5', limit=50)['items'], [])
        self.assertEqual(self.store.adjudication_queue(queue='mom', q='Redmi Watch 5', limit=50)['items'], [])

        ramp_items = {it['week']: it for it in self.store.adjudication_queue(queue='mom', q='RampWatch', limit=20)['items']}
        self.assertEqual(ramp_items['2026W46']['normalCandidateRowId'], '')

        nc_items = {it['week']: it for it in self.store.adjudication_queue(queue='mom', q='NoClearWatch', limit=20)['items']}
        self.assertEqual(nc_items['2026W46']['normalCandidateRowId'], '')


# ---------------- 服务器：账号 / 401 / 接口 ----------------

def free_port():
    with socket.socket() as s:
        s.bind(('127.0.0.1', 0))
        return s.getsockname()[1]


# 测试里现建账号的默认名单：(用户名, 角色)。root / root2 两个管理员，「最后一个管理员」保护不干扰各自的用例
TEST_ACCOUNTS = (('root', 'admin'), ('root2', 'admin'), ('op', 'operator'), ('guest', 'viewer'))


def seed_accounts(data_dir, specs=TEST_ACCOUNTS):
    """在临时数据目录里预置账号（口令随机生成），返回 {用户名: 口令}。
    accounts.json 已存在 → 服务器启动时不再生成默认账号：测试不依赖 6 个默认账号和源码里的
    默认口令（2026-12-04 审计 F-54 / F-60）。"""
    creds = {}
    accounts = []
    for name, role in specs:
        creds[name] = secrets.token_urlsafe(12)
        accounts.append(A.make_account(name, creds[name], role, display_name=f'测试-{role}'))
    with open(os.path.join(data_dir, 'accounts.json'), 'w', encoding='utf-8') as f:
        json.dump(accounts, f, ensure_ascii=False)
    return creds


class ServerTest(unittest.TestCase):
    """回环起真实服务器（临时目录 + 现建账号，见 seed_accounts）。只监听 127.0.0.1（审计 F-56）。"""

    @classmethod
    def setUpClass(cls):
        cls.dir = tempfile.mkdtemp(prefix='pl-srv-test-')
        write_fixture(cls.dir)
        cls.creds = seed_accounts(cls.dir)  # 现建账号 + 随机口令，不依赖默认账号（审计 F-54）
        cls.port = free_port()
        env = dict(os.environ, PRICLENS_PORT=str(cls.port), PRICLENS_DATA_DIR=cls.dir)
        cls.log = open(os.path.join(cls.dir, 'server.log'), 'w', encoding='utf-8')
        cls.proc = subprocess.Popen([sys.executable, '-X', 'utf8', '-u', os.path.join(SERVER, 'server.py')], env=env,
                                    stdout=cls.log, stderr=subprocess.STDOUT)
        deadline = time.time() + 30
        while time.time() < deadline:
            try:
                if cls.req('GET', '/api/ping')[0] == 200:
                    break
            except OSError:
                time.sleep(0.2)
        else:
            raise RuntimeError('测试服务器没有起来')

    @classmethod
    def tearDownClass(cls):
        cls.proc.terminate()
        try:
            cls.proc.wait(timeout=10)
        except subprocess.TimeoutExpired:
            cls.proc.kill()
        cls.log.close()
        shutil.rmtree(cls.dir, ignore_errors=True)

    @classmethod
    def req(cls, method, path, body=None, cookie=None, headers=None, raw=False):
        conn = http.client.HTTPConnection('127.0.0.1', cls.port, timeout=30)
        h = dict(headers or {})
        if cookie:
            h['Cookie'] = cookie
        data = body if isinstance(body, (bytes, type(None))) else json.dumps(body).encode('utf-8')
        if data is not None and 'Content-Type' not in h:
            h['Content-Type'] = 'application/json'
        conn.request(method, path, body=data, headers=h)
        res = conn.getresponse()
        payload = res.read()
        out_headers = dict(res.getheaders())
        conn.close()
        if raw:
            return res.status, payload, out_headers
        return res.status, (json.loads(payload) if payload else None), out_headers

    def login(self, user='root', pw=None):
        """用现建账号登录（口令来自 seed_accounts 的返回值）。"""
        status, body, headers = self.req('POST', '/api/auth/login', {'username': user, 'password': pw or self.creds[user]})
        self.assertEqual(status, 200, body)
        return headers['Set-Cookie'].split(';')[0]

    def test_ping_and_pack_public(self):
        # F-47（第 II 批 Eason 拍板收紧）：/api/ping 保持公开健康探测；/api/pack 须持有有效 pl_session。
        status, body, _ = self.req('GET', '/api/ping')
        self.assertEqual((status, body['mode'], body['hasPack']), (200, 'server', True))
        self.assertEqual(self.req('GET', '/api/pack')[0], 401)
        cookie = self.login('guest')
        status, pack, hdrs = self.req('GET', '/api/pack', cookie=cookie)
        self.assertEqual((status, pack['kind'], pack['v']), (200, 'pricelens-data-pack', 2))
        self.assertTrue(pack.get('salesPackB64'))
        self.assertEqual(pack.get('sales'), [])
        self.assertTrue(hdrs.get('ETag'))

    def test_pack_respects_explicit_compression_preferences(self):
        cookie = self.login('guest')
        for acceptable, compressed in [('gzip;q=0, identity', False), ('x-notgzip', False),
                                         ('GZip;q=0.5', True), ('br, gzip', True)]:
            code, body, headers = self.req('GET', '/api/pack', cookie=cookie,
                                           headers={'Accept-Encoding': acceptable}, raw=True)
            self.assertEqual(code, 200)
            self.assertEqual(headers.get('Content-Encoding') == 'gzip', compressed, acceptable)
            self.assertEqual(json.loads(gzip.decompress(body) if compressed else body)['v'], 2)

    def test_stale_chunk_404_but_spa_routes_fall_back(self):
        # 旧构建的哈希 chunk 不存在 → 404（前端据此自动刷新一次）；深链 / 带参数地址仍回落 index.html（SPA 路由）
        # 这条读的是真实构建产物：全新检出上没有 dist 就先 build（check 与流水线里构建排在服务器测试之前）
        if not os.path.exists(os.path.join(os.path.dirname(SERVER), 'dist', 'index.html')):
            self.fail('没有构建产物 pricelens/dist（先用 npm run build 生成）：这条用例要 dist/index.html')
        status, _, _ = self.req('GET', '/assets/ProductTreePage-staleHash.js', raw=True)
        self.assertEqual(status, 404)
        for path in ('/?p=config&s=price', '/some/deep/link'):
            status, body, headers = self.req('GET', path, raw=True)
            self.assertEqual(status, 200, path)
            self.assertIn(b'<html', body.lower())
            self.assertEqual(headers.get('Cache-Control'), 'no-store')

    def test_admins_login_and_wrong_password_rejected(self):
        for user in ('root', 'root2'):
            cookie = self.login(user)
            status, me, _ = self.req('GET', '/api/auth/me', cookie=cookie)
            self.assertEqual((status, me), (200, {'user': user, 'role': 'admin'}))
        # 错口令 / 不存在的账号：一律 401、不下发 Cookie（文案相同，不泄露账号是否存在）
        for user, pw in (('root', 'wrong-password'), ('guest', 'wrong-password'), ('nobody', 'whatever')):
            status, body, headers = self.req('POST', '/api/auth/login', {'username': user, 'password': pw})
            self.assertEqual((status, body['error']), (401, '账号或密码错误'))
            self.assertNotIn('Set-Cookie', headers)

    def test_cookie_attributes_and_no_password_on_disk(self):
        """Cookie 属性；账号文件里只有盐 + 哈希，任何字段都不等于本测试自己账号的明文口令。"""
        _, _, headers = self.req('POST', '/api/auth/login', {'username': 'root', 'password': self.creds['root']})
        cookie = headers['Set-Cookie']
        for attr in ('HttpOnly', 'SameSite=Strict', 'Path=/'):
            self.assertIn(attr, cookie)
        self.assertNotIn('Secure', cookie)  # 明文 HTTP：不加 Secure（审计 F-44，待定是否上 HTTPS）
        with open(os.path.join(self.dir, 'accounts.json'), encoding='utf-8') as f:
            accts = json.load(f)
        self.assertEqual(sorted(a['username'] for a in accts), ['guest', 'op', 'root', 'root2'])  # 没有生成默认账号
        self.assertTrue(all('password' not in a for a in accts))
        self.assertTrue(all(v not in self.creds.values() for a in accts for v in a.values()))
        # 账号记录必有的字段（不锁死字段集合：将来加「须改密」等字段不该被测试挡住——审计 F-60）
        self.assertTrue(all({'username', 'salt', 'hash', 'role'} <= set(a) for a in accts))

    def test_logout_invalidates_immediately(self):
        cookie = self.login()
        self.assertEqual(self.req('GET', '/api/tables', cookie=cookie)[0], 200)
        self.assertEqual(self.req('POST', '/api/auth/logout', cookie=cookie)[0], 200)
        self.assertEqual(self.req('GET', '/api/tables', cookie=cookie)[0], 401)
        self.assertEqual(self.req('GET', '/api/auth/me', cookie=cookie)[0], 401)

    def test_every_admin_endpoint_401_without_session(self):
        q = urllib.parse.quote
        cases = [('GET', '/api/tables'), ('GET', f'/api/tables/{q("价格主表")}'), ('POST', f'/api/tables/{q("大促表")}/rows'),
                 ('GET', f'/api/tables/{q("价格主表")}/export'), ('POST', f'/api/tables/{q("价格主表")}/import?dryRun=1'),
                 ('GET', '/api/backups'), ('POST', '/api/backups/x/restore'), ('GET', '/api/clean-check'),
                 ('POST', '/api/clean-check/abc123/resolve'), ('GET', '/api/clean-check/log')]
        for method, path in cases:
            for cookie in (None, 'pl_session=forged-token'):
                status, _, _ = self.req(method, path, {} if method == 'POST' else None, cookie=cookie)
                self.assertEqual(status, 401, (method, path, cookie))

    def test_cross_site_post_rejected(self):
        cookie = self.login()
        status, _, _ = self.req('POST', f'/api/tables/{urllib.parse.quote("大促表")}/rows', {'upserts': []}, cookie=cookie,
                                headers={'Origin': 'https://evil.example', 'Host': f'127.0.0.1:{self.port}'})
        self.assertEqual(status, 403)
        status, _, _ = self.req('POST', '/api/auth/login', {'username': 'root', 'password': self.creds['root']},
                                headers={'Sec-Fetch-Site': 'cross-site'})
        self.assertEqual(status, 403)

    def test_batch_ignore_endpoint(self):
        # 接口层：备注必填 → 400；不认识的 ID 原样回报 missing；没有会话 → 401（真正批量忽略的语义在 CleanCheckTest.test_batch_ignore_once）
        cookie = self.login('root')
        status, body, _ = self.req('POST', '/api/clean-check/batch-ignore', {'ids': ['nope'], 'note': ''}, cookie=cookie)
        self.assertEqual((status, body['error']), (400, '忽略必须写备注'))
        status, body, _ = self.req('POST', '/api/clean-check/batch-ignore', {'ids': ['nope', ''], 'note': '批量接口验证'}, cookie=cookie)
        self.assertEqual((status, body['ignored'], body['missing']), (200, 0, ['nope']))
        status, _, _ = self.req('POST', '/api/clean-check/batch-ignore', {'ids': ['nope'], 'note': 'x'})
        self.assertEqual(status, 401)
        # 阈值配置接口：GET/POST + 校验 + 重置 + viewer 403
        st, cfg_body, _ = self.req('GET', '/api/clean-check/config', cookie=cookie)
        self.assertEqual(st, 200)
        self.assertIn('mom_ratio', cfg_body['config'])
        st, up_body, _ = self.req('POST', '/api/clean-check/config', {'config': {'mom_ratio': 0.15, 'outlier_factor': 1.6}}, cookie=cookie)
        self.assertEqual((st, up_body['ok'], up_body['config']['mom_ratio']), (200, True, 0.15))
        st, bad_body, _ = self.req('POST', '/api/clean-check/config', {'config': {'outlier_factor': 0.8}}, cookie=cookie)
        self.assertEqual(st, 400)
        self.assertIn('error', bad_body)
        st, rst_body, _ = self.req('POST', '/api/clean-check/config', {'reset': True}, cookie=cookie)
        self.assertEqual((st, rst_body['config']['mom_ratio']), (200, 0.2))
        # 审计 F-19：reset 只认布尔 true——以前 bool('false') 也为真，传字符串 "false" 照样把阈值重置成默认
        st, keep_body, _ = self.req('POST', '/api/clean-check/config', {'config': {'mom_ratio': 0.3}, 'reset': 'false'}, cookie=cookie)
        self.assertEqual((st, keep_body['config']['mom_ratio']), (200, 0.3))
        viewer_c = self.login('guest')
        self.assertEqual(self.req('POST', '/api/clean-check/config', {'reset': True}, cookie=viewer_c)[0], 403)

    def test_viewer_and_operator_strict_rbac(self):
        # viewer：/api/tables 与 /api/clean-check 读写一律 403，/api/users & /api/backups 一律 403
        viewer_cookie = self.login('guest')
        self.assertEqual(self.req('GET', '/api/tables', cookie=viewer_cookie)[0], 403)
        self.assertEqual(self.req('POST', f'/api/tables/{urllib.parse.quote("大促表")}/rows', {'upserts': []}, cookie=viewer_cookie)[0], 403)
        self.assertEqual(self.req('GET', '/api/clean-check', cookie=viewer_cookie)[0], 403)
        self.assertEqual(self.req('GET', '/api/backups', cookie=viewer_cookie)[0], 403)
        self.assertEqual(self.req('GET', '/api/users', cookie=viewer_cookie)[0], 403)
        # operator：可读写 /api/tables 与 /api/clean-check；/api/users & /api/backups & /api/analytics/* 一律 403
        op_cookie = self.login('op')
        self.assertEqual(self.req('GET', '/api/tables', cookie=op_cookie)[0], 200)
        self.assertEqual(self.req('GET', '/api/clean-check', cookie=op_cookie)[0], 200)
        self.assertEqual(self.req('POST', f'/api/tables/{urllib.parse.quote("大促表")}/rows', {'upserts': []}, cookie=op_cookie)[0], 200)
        # 待 Eason 定（审计 F-48 / Q-2）：operator 能导入 / 整表替换，但备份列表与恢复是 admin 专属——
        # 「operator 可写不可撤」。下面两条只锁现状（2026-12-04 维持 403），Eason 定了 operator 的写权限边界再改。
        self.assertEqual(self.req('GET', '/api/backups', cookie=op_cookie)[0], 403)
        self.assertEqual(self.req('POST', '/api/backups/nope/restore', {}, cookie=op_cookie)[0], 403)
        self.assertEqual(self.req('GET', '/api/users', cookie=op_cookie)[0], 403)
        self.assertEqual(self.req('GET', '/api/analytics/summary', cookie=op_cookie)[0], 403)
        # admin：全部放行
        admin_cookie = self.login('root2')
        self.assertEqual(self.req('GET', '/api/tables', cookie=admin_cookie)[0], 200)
        self.assertEqual(self.req('GET', '/api/backups', cookie=admin_cookie)[0], 200)
        self.assertEqual(self.req('GET', '/api/users', cookie=admin_cookie)[0], 200)
        self.assertEqual(self.req('GET', '/api/analytics/summary', cookie=admin_cookie)[0], 200)

    def test_write_then_pack_reflects_and_import_dry_run(self):
        cookie = self.login()
        q = urllib.parse.quote('大促表')
        status, rows, _ = self.req('GET', f'/api/tables/{q}?{urllib.parse.quote("国家")}=SA', cookie=cookie)
        self.assertEqual((status, rows['total']), (200, 1))
        row = dict(rows['rows'][0], 促销名='白五-改')
        status, out, _ = self.req('POST', f'/api/tables/{q}/rows', {'upserts': [row], 'reason': '测试'}, cookie=cookie)
        self.assertEqual(status, 200, out)
        self.assertTrue(out['backupId'])
        # 方案 I（2026-12-10）：full 模式下编辑 9 张共享维表（含大促表）后自动同步刷新正式看板 /api/pack
        _, draft_pack, _ = self.req('GET', '/api/pack?scope=draft', cookie=cookie)
        self.assertEqual(draft_pack['dims']['promo'][0]['promo_name'], '白五-改')
        _, pub_after_edit, _ = self.req('GET', '/api/pack', cookie=cookie)
        self.assertEqual(pub_after_edit['dims']['promo'][0]['promo_name'], '白五-改')
        st_pub, pub_res, _ = self.req('POST', '/api/publish/dashboard', {'target': 'auto'}, cookie=cookie)
        self.assertEqual(st_pub, 200, pub_res)
        _, pack, _ = self.req('GET', '/api/pack', cookie=cookie)
        self.assertEqual(pack['dims']['promo'][0]['promo_name'], '白五-改')
        bad = dict(row, 行ID='', 开始='2026-12-31', 结束='2026-12-01')
        status, out, _ = self.req('POST', f'/api/tables/{q}/rows', {'upserts': [bad]}, cookie=cookie)
        self.assertEqual(status, 400)
        self.assertEqual(out['results'][0]['status'], 'error')
        qp = urllib.parse.quote('价格主表')
        status, xlsx, headers = self.req('GET', f'/api/tables/{qp}/export?format=xlsx', cookie=cookie, raw=True)
        self.assertEqual(status, 200)
        self.assertTrue(xlsx.startswith(b'PK'))
        self.assertIn('attachment', headers['Content-Disposition'])
        status, out, _ = self.req('POST', f'/api/tables/{qp}/import?dryRun=1', xlsx, cookie=cookie,
                                  headers={'Content-Type': 'application/octet-stream'})
        self.assertEqual((status, out['summary']['unchanged'], out['summary']['error']), (200, 27, 0))
        status, backups, _ = self.req('GET', '/api/backups', cookie=cookie)
        self.assertEqual(status, 200)
        self.assertTrue(backups['backups'])

    def test_week_range_query_and_filtered_export(self):
        """管理台 B3：周区间筛选（含两端）+「只导出当前筛选结果」。"""
        cookie = self.login()
        qp = urllib.parse.quote('价格主表')
        brand = urllib.parse.quote('品牌')
        status, out, _ = self.req('GET', f'/api/tables/{qp}?weekFrom=2026W47&weekTo=2026W48&{brand}=HUAWEI', cookie=cookie)
        self.assertEqual(status, 200)
        self.assertEqual(out['total'], 2 * 5)
        _, snapshot, _ = self.req('GET', '/api/tables', cookie=cookie)
        self.assertTrue(out['tablesVersion'])
        self.assertEqual(out['tablesVersion'], snapshot['tablesVersion'])
        self.assertTrue(all(r['周'] in ('2026W47', '2026W48') and r['品牌'] == 'HUAWEI' for r in out['rows']))
        status, data, _ = self.req('GET', f'/api/tables/{qp}/export?format=csv&filtered=1&weekFrom=2026W48&{brand}=SAMSUNG',
                                   cookie=cookie, raw=True)
        self.assertEqual(status, 200)
        rows = list(csv.DictReader(io.StringIO(data.decode('utf-8-sig'))))
        self.assertEqual(len(rows), 4)
        self.assertTrue(all(r['周'] == '2026W48' and r['品牌'] == 'SAMSUNG' for r in rows))
        status, data, _ = self.req('GET', f'/api/tables/{qp}/export?format=csv&{brand}=SAMSUNG', cookie=cookie, raw=True)
        self.assertEqual(len(list(csv.DictReader(io.StringIO(data.decode('utf-8-sig'))))), 27)  # 不带 filtered = 整表

    def test_dry_run_echo_returns_parsed_rows(self):
        cookie = self.login()
        qp = urllib.parse.quote('价格主表')
        _, data, _ = self.req('GET', f'/api/tables/{qp}/export?format=csv', cookie=cookie, raw=True)
        status, out, _ = self.req('POST', f'/api/tables/{qp}/import?dryRun=1&echo=1', data, cookie=cookie,
                                  headers={'Content-Type': 'application/octet-stream'})
        self.assertEqual(status, 200)
        self.assertEqual(out['parsedRows'], [])  # 原样导回：没有非「未变」行
        self.assertIn('新增型号', out['columns'])
        # 用 csv 模块改单元格再写回去（审计 F-60：以前手工 splitlines + ','.join，单元格里有逗号 / 引号就会把一行拆成两行）。
        # 顺手让被改的单元格里带上逗号和引号，证明改写与重新解析都不怕这些字符。
        records = list(csv.reader(io.StringIO(data.decode('utf-8-sig'))))
        cols = records[0]
        records[1][cols.index('型号')] = 'pura80'
        records[1][cols.index('促销权益')] = '赠品, 一年"延保"'
        buf = io.StringIO()
        csv.writer(buf, lineterminator='\r\n').writerows(records)
        edited = '\ufeff' + buf.getvalue()
        status, out, _ = self.req('POST', f'/api/tables/{qp}/import?dryRun=1&echo=1', edited.encode('utf-8'), cookie=cookie,
                                  headers={'Content-Type': 'application/octet-stream'})
        self.assertEqual([x['line'] for x in out['parsedRows']], [2])
        self.assertEqual(out['parsedRows'][0]['row']['型号'], 'pura80')
        self.assertEqual(out['parsedRows'][0]['row']['促销权益'], '赠品, 一年"延保"')
        status, out, _ = self.req('POST', f'/api/tables/{qp}/import?dryRun=1', data, cookie=cookie,
                                  headers={'Content-Type': 'application/octet-stream'})
        self.assertNotIn('parsedRows', out)

    def test_adjudication_batch_switch_normal_http_endpoint_and_rbac(self):
        guest_cookie = self.login('guest')
        admin_cookie = self.login('root')
        st_403, _, _ = self.req('POST', '/api/price-adjudication/batch-switch-normal', {'groupIds': ['abc']}, cookie=guest_cookie)
        self.assertEqual(st_403, 403)
        st_400, _, _ = self.req('POST', '/api/price-adjudication/batch-switch-normal', {'groupIds': 'bad'}, cookie=admin_cookie)
        self.assertEqual(st_400, 400)
        st_200, body, _ = self.req('POST', '/api/price-adjudication/batch-switch-normal', {'groupIds': ['missing']}, cookie=admin_cookie)
        self.assertEqual(st_200, 200)
        self.assertEqual((body['ok'], body['switched'], body['noNormalCandidate']), (True, 0, 1))


if __name__ == '__main__':
    unittest.main()
