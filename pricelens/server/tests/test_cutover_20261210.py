"""2026-12-10 内部上线割接回归测试：
1. 穿戴网络制式拼入筛选器末层（romram = 46mm / LTE），次级配置 color 仅保留材质
2. 原始全量表清洗严格边界（color_size → 配置1..4 / 网络制式 / 材质，保留颜色与店铺）+ 中国区京东（CN/中国区/CNY/京东/RMB/柔光版/WLAN版/eSIM版）
3. 离线包全量替换价格主表 + 删除 IoT/PC + 仅 4 产业 + 中国区京东导入 → 重打包 → 发布干净看板全链路
4. 批量采信（normal_first / latest_date / median_closest / rule_lowest）与明显环比异常筛选（含跨分页 switchableGroupIds 与 dashboard 模式 404）
"""
import io
import json
import os
import shutil
import sys
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from http.cookiejar import CookieJar

SERVER_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
TOOLS_RAW_CLEANER = os.path.abspath(os.path.join(SERVER_DIR, '..', '..', 'tools', 'raw-cleaner'))
for _p in (SERVER_DIR, TOOLS_RAW_CLEANER):
    if _p not in sys.path:
        sys.path.insert(0, _p)

import dashboard_publish
import pack_builder
import raw_cleaner
import server as srv
import tables as T
from store import Store


def _make_csv_bytes(cols: list[str], rows: list[dict]) -> bytes:
    lines = [','.join(cols)]
    for r in rows:
        vals = []
        for c in cols:
            v = str(r.get(c, '') or '')
            if any(ch in v for ch in (',', '"', '\n', '\r')):
                v = '"' + v.replace('"', '""') + '"'
            vals.append(v)
        lines.append(','.join(vals))
    return ('\ufeff' + '\r\n'.join(lines)).encode('utf-8')


def _min_tables_for_cutover() -> dict[str, list[dict]]:
    """构造带 6 产业（含待删 IoT 与 PC）的最小完整 12 表用于割接仿真。"""
    tabs = {name: [] for name in T.TABLES}
    tabs['国家默认平台'] = [
        {'行ID': 'C0000001', '国家编码': 'AE', '国家名': '阿联酋', '默认平台': 'Amazon AE'},
    ]
    tabs['产品树'] = [
        {'行ID': 'T0000001', '产业': '手机', '品牌': 'HUAWEI', '型号': 'Mate 80 Pro', '系列': 'Mate', '传播名': 'Mate 80 Pro', '配置1': '12+512GB', '配置2': '', '配置3': '', '配置4': '', '上一代产品': ''},
        {'行ID': 'T0000002', '产业': '平板', '品牌': 'HUAWEI', '型号': "MatePad Pro 13.2'", '系列': 'MatePad', '传播名': "MatePad Pro 13.2'", '配置1': '12+256GB', '配置2': '', '配置3': '', '配置4': '', '上一代产品': ''},
        {'行ID': 'T0000003', '产业': '平板', '品牌': 'HUAWEI', '型号': "MatePad Pro 13.2'", '系列': 'MatePad', '传播名': "MatePad Pro 13.2'", '配置1': '12+512GB', '配置2': '柔光屏', '配置3': '星闪套装', '配置4': '', '上一代产品': ''},
        {'行ID': 'T0000004', '产业': '穿戴', '品牌': 'HUAWEI', '型号': 'Watch GT 6', '系列': 'Watch GT', '传播名': 'Watch GT 6', '配置1': '46mm', '配置2': '', '配置3': '', '配置4': '', '上一代产品': ''},
        {'行ID': 'T0000005', '产业': '音频', '品牌': 'HUAWEI', '型号': 'FreeBuds Pro 4', '系列': 'FreeBuds', '传播名': 'FreeBuds Pro 4', '配置1': '标准版', '配置2': '', '配置3': '', '配置4': '', '上一代产品': ''},
        {'行ID': 'T0000006', '产业': 'IoT', '品牌': 'HUAWEI', '型号': 'AX3 Pro', '系列': 'Router', '传播名': 'AX3 Pro', '配置1': '标准版', '配置2': '', '配置3': '', '配置4': '', '上一代产品': ''},
        {'行ID': 'T0000007', '产业': 'PC', '品牌': 'HUAWEI', '型号': 'MateBook X Pro', '系列': 'MateBook', '传播名': 'MateBook X Pro', '配置1': '16+1TB', '配置2': '', '配置3': '', '配置4': '', '上一代产品': ''},
    ]
    tabs['时间匹配'] = [
        {'行ID': 'W0000001', '周': '2026W45', '起始日(周一)': '2026-11-02', '结束日(周日)': '2026-11-08', '月': '2026-11', '季': '2026Q4'},
        {'行ID': 'W0000002', '周': '2026W46', '起始日(周一)': '2026-11-09', '结束日(周日)': '2026-11-15', '月': '2026-11', '季': '2026Q4'},
        {'行ID': 'W0000003', '周': '2026W47', '起始日(周一)': '2026-11-16', '结束日(周日)': '2026-11-22', '月': '2026-11', '季': '2026Q4'},
    ]
    tabs['价格主表'] = [
        {
            '行ID': 'P0000001', '周': '2026W45', '版本': '1', '版本说明': '旧IoT数据', '采信': '',
            '采集日期': '2026-11-05', '国家编码': 'AE', '国家名': '阿联酋', '区域': '中东非',
            '币种': 'AED', '汇率(本币/美元)': '3.67', '产业': 'IoT', '品牌': 'HUAWEI', '型号': 'AX3 Pro',
            '配置1': '标准版', '配置2': '', '配置3': '', '配置4': '', '网络制式': '', '材质': '', '颜色': '白色',
            '平台': 'Amazon AE', '店铺': 'Amazon', '平台成交价': '299', '平台划线价': '349', '折扣率': '0.14',
            '平台成交价(美元)': '81', '平台划线价(美元)': '95', '是否套装': '否', '分期': '', '促销权益': '', '链接': '', '截图': '',
        },
        {
            '行ID': 'P0000002', '周': '2026W45', '版本': '1', '版本说明': '旧PC数据', '采信': '',
            '采集日期': '2026-11-05', '国家编码': 'AE', '国家名': '阿联酋', '区域': '中东非',
            '币种': 'AED', '汇率(本币/美元)': '3.67', '产业': 'PC', '品牌': 'HUAWEI', '型号': 'MateBook X Pro',
            '配置1': '16+1TB', '配置2': '', '配置3': '', '配置4': '', '网络制式': '', '材质': '', '颜色': '深空灰',
            '平台': 'Amazon AE', '店铺': 'Amazon', '平台成交价': '5999', '平台划线价': '6499', '折扣率': '0.08',
            '平台成交价(美元)': '1635', '平台划线价(美元)': '1771', '是否套装': '否', '分期': '', '促销权益': '', '链接': '', '截图': '',
        },
    ]
    tabs['对比品牌配置'] = [
        {'行ID': 'D0000001', '国家编码': '', '产业': '手机', '排序': '1', '品牌': 'APPLE', '备注': ''},
        {'行ID': 'D0000002', '国家编码': '', '产业': 'IoT', '排序': '1', '品牌': 'XIAOMI', '备注': ''},
    ]
    return tabs


class Cutover20261210Test(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix='pricelens-cutover-')
        self.tables_dir = os.path.join(self.tmp, 'tables')
        os.makedirs(self.tables_dir, exist_ok=True)
        tabs = _min_tables_for_cutover()
        for name in T.TABLES:
            T.write_table(os.path.join(self.tables_dir, f'{name}.csv'), T.TABLES[name]['columns'], tabs[name])
        self.store = Store(self.tmp)

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def test_wearable_network_in_last_picker_tier_and_material_only_secondary(self):
        """穿戴网络制式与材质、平板网络制式统一拼入末层 romram，前端不再展示独立次级配置胶囊（color 恒为 '—'）。"""
        self.assertEqual(
            pack_builder.display_romram_of('穿戴', ['46mm', '', '', ''], ('LTE', '钛金属')),
            '46mm / LTE / 钛金属',
        )
        self.assertEqual(
            pack_builder.display_color_of('穿戴', ('LTE', '钛金属')),
            '—',
        )
        self.assertEqual(
            pack_builder.display_romram_of('穿戴', ['40mm', '', '', ''], ('蓝牙', '')),
            '40mm / 蓝牙',
        )
        self.assertEqual(
            pack_builder.display_color_of('穿戴', ('蓝牙', '')),
            '—',
        )
        # 平板网络制式同样拼到 romram 末层，不再拆分独立次级配置
        self.assertEqual(
            pack_builder.display_romram_of('平板', ['12+256GB', '柔光屏', '', ''], ('WiFi', '')),
            '12+256GB / 柔光屏 / WiFi',
        )
        self.assertEqual(
            pack_builder.display_color_of('平板', ('WiFi', '')),
            '—',
        )

    def test_raw_cleaner_strict_spec_columns_and_china_jd(self):
        """color_size 仅拆解到配置1..4 / 网络制式 / 材质，保留颜色和店铺；中国区京东（RMB/柔光版/WLAN版/eSIM版/全网通）无脏残词。"""
        # 1. 平板柔光版 + WLAN版
        sp_tab = raw_cleaner.parse_spec_generic('13.2"/12+512GB/柔光版/WLAN版/砚黑', '平板')
        self.assertEqual(sp_tab['配置1'], '12+512GB')
        self.assertEqual(sp_tab['配置2'], 'WiFi')
        self.assertEqual(sp_tab['配置3'], '柔光屏')
        self.assertEqual(sp_tab['网络制式'], 'WiFi')
        self.assertEqual(sp_tab['颜色'], '砚黑')
        self.assertNotIn('版', sp_tab['颜色'])

        # 2. 平板全网通
        sp_tab_cell = raw_cleaner.parse_spec_generic('12+256GB/全网通/柔光屏', '平板')
        self.assertEqual(sp_tab_cell['配置1'], '12+256GB')
        self.assertEqual(sp_tab_cell['配置2'], '蜂窝')
        self.assertEqual(sp_tab_cell['配置3'], '柔光屏')
        self.assertEqual(sp_tab_cell['网络制式'], '蜂窝')

        # 3. 穿戴 eSIM版 + 钛表壳
        sp_wear = raw_cleaner.parse_spec_generic('46mm/eSIM版/钛表壳/曜石黑', '穿戴')
        self.assertEqual(sp_wear['配置1'], '46mm')
        self.assertEqual(sp_wear['网络制式'], 'LTE')
        self.assertEqual(sp_wear['材质'], '钛金属')
        self.assertNotIn('版', sp_wear['颜色'])

        # 4. 穿戴蓝牙版 + 铝壳
        sp_wear_bt = raw_cleaner.parse_spec_generic('42mm/蓝牙版/铝壳', '穿戴')
        self.assertEqual(sp_wear_bt['配置1'], '42mm')
        self.assertEqual(sp_wear_bt['网络制式'], '蓝牙')
        self.assertEqual(sp_wear_bt['材质'], '铝合金')
        self.assertEqual(sp_wear_bt['颜色'], '')

        # 5. ISO 国家解析中国区默认值 + 人民币币种归一化
        cn = raw_cleaner.iso_countries.resolve_iso_country('中国')
        self.assertIsNotNone(cn)
        self.assertEqual(cn['code'], 'CN')
        self.assertEqual(cn['region'], '中国区')
        self.assertEqual(cn['currency'], 'CNY')
        self.assertEqual(raw_cleaner._normalize_currency('RMB'), 'CNY')
        self.assertEqual(raw_cleaner._normalize_currency('人民币'), 'CNY')
        self.assertEqual(raw_cleaner._normalize_currency('¥'), 'CNY')

    def test_full_cutover_delete_iot_pc_replace_prices_import_china_jd_and_publish(self):
        """端到端仿真：清空 IoT/PC 维表 → 全量替换价格主表并导入中国区京东 4 产业数据 → 重打包 → 发布干净看板表。"""
        # 1. 构造中国区京东 4 产业全量原始表（含同周多颜色、多店铺、多采集日期 + 显式配置3/4/颜色列）
        #    注意：外键完整性约束要求【先】用 4 产业新全量表替换价格主表，【再】从产品树/对比品牌配置删除 IoT 与 PC！
        cols = [
            '时间周期', '采集时间', '国家/地区', '区域', '货币', '汇率',
            '品类', '品牌', '型号', '型号规格', '配置3', '配置4', '颜色',
            '平台', '显示店铺名称', '平台成交价-本币', '平台建议零售价-本币', '网址链接',
        ]
        raw_rows = [
            # 手机：中国区京东双店铺双颜色同周候选
            {
                '时间周期': '2026W46', '采集时间': '2026-11-10', '国家/地区': '中国', '区域': '中国区', '货币': 'RMB', '汇率': '7.2',
                '品类': '手机', '品牌': '华为', '型号': 'Mate 80 Pro', '型号规格': '12+512GB', '配置3': '', '配置4': '', '颜色': '雅川青',
                '平台': '京东', '显示店铺名称': '华为京东自营官方旗舰店', '平台成交价-本币': '6499', '平台建议零售价-本币': '6999', '网址链接': 'https://item.jd.com/10001.html',
            },
            {
                '时间周期': '2026W46', '采集时间': '2026-11-12', '国家/地区': '中国', '区域': '中国区', '货币': '人民币', '汇率': '7.2',
                '品类': '手机', '品牌': '华为', '型号': 'Mate 80 Pro', '型号规格': '12+512GB', '配置3': '', '配置4': '', '颜色': '南糯紫',
                '平台': '京东', '显示店铺名称': '京东自营数码专区', '平台成交价-本币': '6399', '平台建议零售价-本币': '6999', '网址链接': 'https://item.jd.com/10002.html',
            },
            # 平板：柔光版 + WLAN版（V2: 配置3=网络制式 WiFi，配置5=可选特殊版/色）
            {
                '时间周期': '2026W46', '采集时间': '2026-11-11', '国家/地区': 'CN', '区域': '', '货币': 'CNY', '汇率': '7.2',
                '品类': '平板', '品牌': 'HUAWEI', '型号': "MatePad Pro 13.2'", '型号规格': '12+512GB/柔光版/WLAN版', '配置3': '', '配置4': '', '颜色': '宣白',
                '平台': '京东', '显示店铺名称': '华为京东自营官方旗舰店', '平台成交价-本币': '5699', '平台建议零售价-本币': '5999', '网址链接': 'https://item.jd.com/10003.html',
            },
            # 穿戴：46mm eSIM版 钛表壳 & 46mm 蓝牙版 铝壳
            {
                '时间周期': '2026W46', '采集时间': '2026-11-11', '国家/地区': '中国', '区域': '', '货币': 'CNY', '汇率': '7.2',
                '品类': '穿戴', '品牌': 'HUAWEI', '型号': 'Watch GT 6', '型号规格': '46mm/eSIM版/钛表壳', '配置3': '', '配置4': '', '颜色': '流光银',
                '平台': '京东', '显示店铺名称': '华为京东自营官方旗舰店', '平台成交价-本币': '2688', '平台建议零售价-本币': '2888', '网址链接': 'https://item.jd.com/10004.html',
            },
            {
                '时间周期': '2026W46', '采集时间': '2026-11-11', '国家/地区': '中国', '区域': '', '货币': 'CNY', '汇率': '7.2',
                '品类': '穿戴', '品牌': 'HUAWEI', '型号': 'Watch GT 6', '型号规格': '46mm/蓝牙版/铝壳', '配置3': '', '配置4': '', '颜色': '曜石黑',
                '平台': '京东', '显示店铺名称': '华为京东自营官方旗舰店', '平台成交价-本币': '1588', '平台建议零售价-本币': '1688', '网址链接': 'https://item.jd.com/10005.html',
            },
            # 音频
            {
                '时间周期': '2026W46', '采集时间': '2026-11-11', '国家/地区': '中国', '区域': '', '货币': 'CNY', '汇率': '7.2',
                '品类': '音频', '品牌': 'HUAWEI', '型号': 'FreeBuds Pro 4', '型号规格': '标准版', '配置3': '', '配置4': '', '颜色': '曜石黑',
                '平台': '京东', '显示店铺名称': '华为京东自营官方旗舰店', '平台成交价-本币': '1499', '平台建议零售价-本币': '1599', '网址链接': 'https://item.jd.com/10006.html',
            },
        ]
        csv_bytes = _make_csv_bytes(cols, raw_rows)

        # 3. 离线独立工具 raw_cleaner 清洗 → 整表替换写入价格主表（允许仅 4 产业替换旧表，自动登记 CN + 京东）
        cleaned = raw_cleaner.clean_raw_upload(
            csv_bytes,
            self.store.tables,
            decisions={'updateMode': 'replace', 'autoDeclareNew': True},
        )
        self.assertEqual(cleaned['cleanedCount'], 6)
        self.assertEqual(cleaned['reviewCount'], 0)

        res = self.store.apply(
            '价格主表',
            cleaned['cleanedWithLine'],
            replace=True,
            reason='离线全量表清洗整表替换',
        )
        self.assertEqual(res['summary']['error'], 0)
        self.assertEqual(len(self.store.tables['价格主表']), 6)
        # 确认清洗并写入展示明细（replace 模式移除旧 IoT/PC 展示行）
        commit_res = self.store.commit_raw_to_display(mode='replace', operator='test')
        self.assertTrue(commit_res['ok'])
        self.assertEqual(commit_res['displayRows'], 5)

        # 4. 价格主表已无 IoT/PC 引用，现在可顺利从产品树与对比品牌配置删除所有 IoT/PC 记录
        tree_del = [r['行ID'] for r in self.store.tables['产品树'] if r.get('产业') in ('IoT', 'PC')]
        self.store.apply('产品树', [], deletes=tree_del, reason='删除IoT与PC产品')
        brand_del = [r['行ID'] for r in self.store.tables['对比品牌配置'] if r.get('产业') in ('IoT', 'PC')]
        self.store.apply('对比品牌配置', [], deletes=brand_del, reason='删除IoT与PC品牌顺序')
        self.assertFalse(any(r.get('产业') in ('IoT', 'PC') for r in self.store.tables['产品树']))
        self.assertFalse(any(r.get('产业') in ('IoT', 'PC') for r in self.store.tables['对比品牌配置']))

        # 4. 校验：0 条 IoT/PC；颜色与店铺均保留；配置3 保留；CN 自动登记为 中国区 / CNY / 京东
        industries = {r['产业'] for r in self.store.tables['价格主表']}
        self.assertEqual(industries, {'手机', '平板', '穿戴', '音频'})
        cn_rows = [r for r in self.store.tables['国家默认平台'] if r['国家编码'] == 'CN']
        self.assertEqual(len(cn_rows), 1)
        self.assertEqual(cn_rows[0]['国家名'], '中国')
        self.assertEqual(cn_rows[0]['默认平台'], '京东')
        self.assertEqual({r['区域'] for r in self.store.tables['价格主表']}, {'中国区'})
        self.assertEqual({r['币种'] for r in self.store.tables['价格主表']}, {'CNY'})

        mate_rows = [r for r in self.store.tables['价格主表'] if r['型号'] == 'Mate 80 Pro']
        self.assertEqual({r['颜色'] for r in mate_rows}, {'雅川青', '南糯紫'})
        self.assertEqual({r['店铺'] for r in mate_rows}, {'华为京东自营官方旗舰店', '京东自营数码专区'})
        tab_row = [r for r in self.store.tables['价格主表'] if r['产业'] == '平板'][0]
        self.assertEqual(tab_row['配置1'], '12+512GB')
        self.assertEqual(tab_row['配置2'], 'WiFi')
        self.assertEqual(tab_row['配置3'], '柔光屏')

        # 5. 校验数据包：穿戴末层包含 46mm / LTE 与 46mm / 蓝牙，次级仅材质；CN 区域=中国区
        pack = json.loads(self.store.pack_bytes.decode('utf-8'))
        cn_region = [r for r in pack['dims']['region'] if r['country_code'] == 'CN']
        self.assertEqual(len(cn_region), 1)
        self.assertEqual(cn_region[0]['region_name'], '中国区')
        self.assertEqual(cn_region[0]['currency'], 'CNY')

        wear_skus = [p for p in pack['dims']['product'] if p['industry'] == 'wearable']
        self.assertEqual({p['romram'] for p in wear_skus}, {'46mm / LTE / 钛金属', '46mm / 蓝牙 / 铝合金'})
        self.assertEqual({p['color'] for p in wear_skus}, {'—'})
        self.assertFalse(any(p['industry'] in ('iot', 'pc') for p in pack['dims']['product']))

        # 6. 发布看板快照：看板价格表（V2 30列）不含任何版本/采信/颜色列，且原始非规范店铺名不泄露
        dash_tables, _dash_pack, _manifest = dashboard_publish.materialize_dashboard_tables(self.store.tables, operator='test')
        dash_rows = dash_tables['看板价格表']
        self.assertEqual(len(dash_rows), 5)  # 手机 2 个同周候选收敛为 1 条看板价格行
        for required_v2 in ('系列', '配置5', 'SKU', '店铺'):
            self.assertIn(required_v2, T.DASHBOARD_TABLES['看板价格表']['columns'])
        for forbidden in ('版本', '版本说明', '采信', '颜色', '网络制式', '材质'):
            self.assertNotIn(forbidden, T.DASHBOARD_TABLES['看板价格表']['columns'])
            self.assertNotIn(forbidden, dash_rows[0])
        self.assertEqual(dash_rows[0]['店铺'], '')

    def test_batch_adopt_strategies_and_obvious_mom_outliers(self):
        """批量采信（4 策略 + 原子撤销）与明显环比异常筛选 + 跨分页 switchableGroupIds。"""
        base = {
            '版本': '1', '版本说明': '', '采信': '',
            '国家编码': 'AE', '国家名': '阿联酋', '区域': '中东非',
            '币种': 'AED', '汇率(本币/美元)': '3.67', '产业': '手机', '品牌': 'HUAWEI',
            '型号': 'Mate 80 Pro', '配置1': '12+512GB', '配置2': '', '配置3': '', '配置4': '',
            '网络制式': '', '材质': '', '平台': 'Amazon AE', '折扣率': '0.1',
            '是否套装': '否', '分期': '', '促销权益': '', '链接': '', '截图': '',
        }
        rows = [
            # Group W45: 基准 5999
            {**base, '行ID': 'P0000101', '周': '2026W45', '采集日期': '2026-11-05', '颜色': '雅川青', '店铺': '自营店', '平台成交价': '5999', '平台划线价': '6499', '平台成交价(美元)': '1635', '平台划线价(美元)': '1771'},
            # Group W46 (Group A): 明显环比异常（3200 偏离邻周 5999 达 -46.7%），但同周另一候选 5999 是正常替代候选！
            {**base, '行ID': 'P0000102', '版本': '1', '周': '2026W46', '采集日期': '2026-11-10', '颜色': '曜石黑', '店铺': '第三方小店', '平台成交价': '3200', '平台划线价': '6499', '平台成交价(美元)': '872', '平台划线价(美元)': '1771'},
            {**base, '行ID': 'P0000103', '版本': '2', '周': '2026W46', '采集日期': '2026-11-12', '颜色': '雅川青', '店铺': '自营店', '平台成交价': '5999', '平台划线价': '6499', '平台成交价(美元)': '1635', '平台划线价(美元)': '1771'},
            # Group W47: 回到 5999（形成经典 V 型单周突刺）
            {**base, '行ID': 'P0000104', '周': '2026W47', '采集日期': '2026-11-19', '颜色': '雅川青', '店铺': '自营店', '平台成交价': '5999', '平台划线价': '6499', '平台成交价(美元)': '1635', '平台划线价(美元)': '1771'},
            # Group B (平板 W46): 多候选价差（采集日期不同，价格 4800 / 5100 / 5050，前后周基准 5000）
            {**base, '行ID': 'P0000105', '产业': '平板', '型号': "MatePad Pro 13.2'", '配置1': '12+256GB', '周': '2026W45', '采集日期': '2026-11-05', '颜色': '宣白', '店铺': '自营店', '平台成交价': '5000', '平台划线价': '5499', '平台成交价(美元)': '1362', '平台划线价(美元)': '1498'},
            {**base, '行ID': 'P0000106', '版本': '1', '产业': '平板', '型号': "MatePad Pro 13.2'", '配置1': '12+256GB', '周': '2026W46', '采集日期': '2026-11-09', '颜色': '宣白', '店铺': '店A', '平台成交价': '4800', '平台划线价': '5499', '平台成交价(美元)': '1308', '平台划线价(美元)': '1498'},
            {**base, '行ID': 'P0000107', '版本': '2', '产业': '平板', '型号': "MatePad Pro 13.2'", '配置1': '12+256GB', '周': '2026W46', '采集日期': '2026-11-10', '颜色': '墨灰', '店铺': '店B', '平台成交价': '5100', '平台划线价': '5499', '平台成交价(美元)': '1390', '平台划线价(美元)': '1498'},
            {**base, '行ID': 'P0000108', '版本': '3', '产业': '平板', '型号': "MatePad Pro 13.2'", '配置1': '12+256GB', '周': '2026W46', '采集日期': '2026-11-12', '颜色': '青色', '店铺': '店C', '平台成交价': '5050', '平台划线价': '5499', '平台成交价(美元)': '1376', '平台划线价(美元)': '1498'},
            {**base, '行ID': 'P0000109', '产业': '平板', '型号': "MatePad Pro 13.2'", '配置1': '12+256GB', '周': '2026W47', '采集日期': '2026-11-19', '颜色': '宣白', '店铺': '自营店', '平台成交价': '5000', '平台划线价': '5499', '平台成交价(美元)': '1362', '平台划线价(美元)': '1498'},
        ]
        old_ids = [r['行ID'] for r in self.store.tables['价格主表']]
        self.store.apply('价格主表', [(i + 1, r) for i, r in enumerate(rows)], deletes=old_ids, reason='构造环比异常与多候选测试数据')

        # 1. 仅看明显环比异常队列 + 跨分页 switchableGroupIds
        q_mom = self.store.adjudication_queue(queue='mom', only_obvious=True, limit=1)
        self.assertGreaterEqual(q_mom['obviousMomTotal'], 1)
        self.assertEqual(q_mom['total'], q_mom['obviousMomTotal'])
        g_a = q_mom['items'][0]
        self.assertTrue(g_a['obviousMomOutlier'])
        self.assertEqual(g_a['normalCandidateRowId'], 'P0000103')
        self.assertIn(g_a['id'], q_mom['switchableGroupIds'])

        # 2. 获取 spread 队列中的 Group A & Group B
        q_spread = self.store.adjudication_queue(queue='spread', limit=10)
        by_model = {it['model']: it for it in q_spread['items']}
        self.assertIn('Mate 80 Pro', by_model)
        self.assertIn("MatePad Pro 13.2'", by_model)
        gid_a = by_model['Mate 80 Pro']['id']
        gid_b = by_model["MatePad Pro 13.2'"]['id']

        # 3. 策略一：normal_first（Group A 切正常候选 P0000103=5999，Group B 采信规则价 P0000106=4800）
        r1 = self.store.adjudication_batch_adopt([gid_a, gid_b], strategy='normal_first')
        self.assertEqual(r1['adopted'], 2)
        self.assertEqual(r1['switchedNormal'], 1)
        trusted_ids = {r['行ID'] for r in self.store.tables['价格主表'] if r.get('采信') == '是'}
        self.assertEqual(trusted_ids, {'P0000103', 'P0000106'})

        # 原子撤销还原
        self.store.apply('价格主表', [(i + 1, r) for i, r in enumerate(r1['restoreRows'])], deletes=[], reason='撤销批量采信', patch=True)
        self.assertEqual({r['行ID'] for r in self.store.tables['价格主表'] if r.get('采信') == '是'}, set())

        # 4. 策略二：latest_date（Group B 选 2026-11-12 的 P0000108=5050）
        r2 = self.store.adjudication_batch_adopt([gid_b], strategy='latest_date')
        self.assertEqual(r2['adopted'], 1)
        self.assertEqual({r['行ID'] for r in self.store.tables['价格主表'] if r.get('采信') == '是'}, {'P0000108'})

        # 5. 策略三：median_closest（Group B 邻周基线 5000，4800 差 200、5100 差 100、5050 差 50 → 选 P0000108）
        self.store.apply('价格主表', [(i + 1, r) for i, r in enumerate(r2['restoreRows'])], deletes=[], reason='撤销', patch=True)
        r3 = self.store.adjudication_batch_adopt([gid_b], strategy='median_closest')
        self.assertEqual(r3['adopted'], 1)
        self.assertEqual({r['行ID'] for r in self.store.tables['价格主表'] if r.get('采信') == '是'}, {'P0000108'})

        # 6. 策略四：rule_lowest（Group B 选最低非脏价 P0000106=4800）
        r4 = self.store.adjudication_batch_adopt([gid_b], strategy='rule_lowest')
        self.assertEqual(r4['adopted'], 1)
        self.assertEqual({r['行ID'] for r in self.store.tables['价格主表'] if r.get('采信') == '是'}, {'P0000106'})

    def test_dashboard_mode_blocks_batch_adopt_route(self):
        """dashboard 模式下 /api/price-adjudication/batch-adopt 必须被路由白名单拦截（返回 404），full/datatool 允许。"""
        self.assertFalse(srv._is_known_protected_path('/api/price-adjudication/batch-adopt', app_mode='dashboard'))
        self.assertTrue(srv._is_known_protected_path('/api/price-adjudication/batch-adopt', app_mode='full'))
        self.assertTrue(srv._is_known_protected_path('/api/price-adjudication/batch-adopt', app_mode='datatool'))


if __name__ == '__main__':
    unittest.main()
