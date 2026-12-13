"""2026-12-13 后端全量审计回归测试套件（Engineer A：B-P0-1..4 / B-P1-1..5 / B-P2-1..2）。"""
import csv
import io
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

HERE = os.path.dirname(os.path.abspath(__file__))
SERVER = os.path.dirname(HERE)
if HERE not in sys.path:
    sys.path.insert(0, HERE)
if SERVER not in sys.path:
    sys.path.insert(0, SERVER)

import migrate_mysql  # noqa: E402
import pack_builder  # noqa: E402
import spec_governance  # noqa: E402
import storage as ST  # noqa: E402
import store as store_mod  # noqa: E402
import tables as T  # noqa: E402
from store import Store  # noqa: E402
from test_data_service import price_row, tree_row, write_fixture  # noqa: E402


class _KvFakeCursor:
    def __init__(self, conn):
        self.conn = conn
        self._rows = []

    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False

    def execute(self, sql, params=None):
        self.conn.executed.append((sql, params))
        if sql.startswith('SELECT `v` FROM `pl_kv_store` WHERE `k` = %s'):
            k = params[0]
            if k in self.conn.kv:
                self._rows = [(self.conn.kv[k],)]
            else:
                self._rows = []
        elif sql.startswith('INSERT INTO `pl_kv_store`'):
            k, v, _ts = params
            self.conn.kv[k] = v
            self._rows = []
        else:
            self._rows = []
        return 0

    def executemany(self, sql, seq):
        items = list(seq)
        self.conn.executed.append((sql, items))
        return len(items)

    def fetchone(self):
        return self._rows[0] if self._rows else None

    def fetchall(self):
        return list(self._rows)


class _KvFakeConn:
    def __init__(self):
        self.kv = {}
        self.executed = []

    def ping(self, reconnect=True):
        return None

    def begin(self):
        pass

    def commit(self):
        pass

    def rollback(self):
        pass

    def cursor(self):
        return _KvFakeCursor(self)

    def close(self):
        pass


def _mk_wear_row(
    rid,
    week,
    date='2026-11-25',
    cc='SA',
    industry='穿戴',
    brand='APPLE',
    model='Watch Series 11',
    c1='46mm',
    c2='',
    c3='',
    c4='',
    net='',
    mat='',
    color='Black',
    platform='Amazon.sa',
    shop='Official',
    price='1500',
    rrp='1600',
    fx='3.75',
    ver='1',
    note='',
    trusted='',
    bundle='否',
):
    p_f = float(price) if price else 0.0
    r_f = float(rrp) if (rrp and rrp not in ('inf', '-inf', 'NaN')) else 0.0
    fx_f = float(fx)
    return {
        '行ID': rid,
        '周': week,
        '版本': ver,
        '版本说明': note,
        '采信': trusted,
        '采集日期': date,
        '国家编码': cc,
        '国家名': '沙特' if cc == 'SA' else '阿联酋',
        '区域': '中东非',
        '币种': 'SAR' if cc == 'SA' else 'AED',
        '汇率(本币/美元)': fx,
        '产业': industry,
        '品牌': brand,
        '型号': model,
        '配置1': c1,
        '配置2': c2,
        '配置3': c3,
        '配置4': c4,
        '网络制式': net,
        '材质': mat,
        '颜色': color,
        '平台': platform,
        '店铺': shop,
        '平台成交价': str(price),
        '平台划线价': str(rrp),
        '折扣率': '',
        '平台成交价(美元)': f'{p_f / fx_f:.2f}' if p_f > 0 else '',
        '平台划线价(美元)': f'{r_f / fx_f:.2f}' if r_f > 0 else '',
        '是否套装': bundle,
        '分期': '',
        '促销权益': '',
        '链接': 'https://example.com/p',
        '截图': '',
    }


class Audit20261213BackendTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp(prefix='pl-audit-20261213-')
        write_fixture(self.dir)

    def tearDown(self):
        shutil.rmtree(self.dir, ignore_errors=True)

    # ---------------- [B-P0-1] & [B-P1-1] & [B-P2-1] ----------------

    def test_bp0_1_track_disambiguation_rrp_norm_and_queue_draining(self):
        _, rows = T.load_table(self.dir, '价格主表')
        _, trows = T.load_table(self.dir, '产品树')
        trows.append(tree_row('T0000090', '穿戴', 'APPLE', 'Watch Series 11', 'Watch', '否', '46mm'))
        T.save_table(self.dir, '产品树', T.TABLES['产品树']['columns'], trows)

        # 构造同型号跨周序列：
        # - Black 跨 Official 与 Marketplace 两家店铺（触发 use_both = True）
        # - W47 在同一 (Black, Official) 下同时有：裸机正常价 1500、裸机高价 1700、套装 1850、以及同价重复观测 1500
        # - 划线价测试 0 / -10 / inf -> 归一为 None
        rows.extend([
            _mk_wear_row('P0000901', '2026W46', '2026-11-11', color='Black', shop='Official', price='1500', rrp='0', ver='1'),
            _mk_wear_row('P0000902', '2026W46', '2026-11-11', color='Black', shop='Marketplace', price='1520', rrp='-10', ver='1'),
            _mk_wear_row('P0000903', '2026W47', '2026-11-18', color='Black', shop='Official', price='1200', rrp='inf', ver='1', note='秒杀'),
            _mk_wear_row('P0000904', '2026W47', '2026-11-19', color='Black', shop='Official', price='1500', rrp='1600', ver='2'),
            _mk_wear_row('P0000905', '2026W47', '2026-11-18', color='Black', shop='Official', price='1500', rrp='1600', ver='3'),
            _mk_wear_row('P0000906', '2026W47', '2026-11-19', color='Black', shop='Official', price='1850', rrp='1900', ver='4', bundle='是'),
            _mk_wear_row('P0000907', '2026W48', '2026-11-25', color='Black', shop='Official', price='1500', rrp='1600', ver='1'),
        ])
        T.save_table(self.dir, '价格主表', T.TABLES['价格主表']['columns'], rows)

        st = Store(self.dir)
        # [B-P1-4] O(1) series_gids_by_id 预索引校验
        adj_idx = st._build_adjudication_index()
        self.assertIn('series_gids_by_id', adj_idx)

        prods = st.adjudication_products(queue='all', brand='APPLE', model='Watch Series 11')
        self.assertEqual(prods['total'], 1)
        sid = prods['items'][0]['seriesId']
        self.assertIn(sid, adj_idx['series_gids_by_id'])

        detail = st.adjudication_product_detail(sid)
        track_labels = [tr['label'] for tr in detail['tracks']]
        # use_both 生效：Black · Official 与 Black · Marketplace 分轨
        self.assertIn('Black · Official', track_labels)
        self.assertIn('Black · Marketplace', track_labels)
        # W47 下 1200（秒杀）、1500（同价双行去重为1格）、1850（套装）全部在矩阵中拥有独立可选单元格
        w47_cells = [tr['cells']['2026W47'] for tr in detail['tracks'] if '2026W47' in tr['cells']]
        self.assertEqual(sorted(c['price'] for c in w47_cells), [1200.0, 1500.0, 1850.0])
        all_cell_rids = {c['rowId'] for tr in detail['tracks'] for c in tr['cells'].values()}
        for w in detail['weeks']:
            self.assertIn(w['pickedRowId'], all_cell_rids)
            if w['smoothRowId']:
                self.assertIn(w['smoothRowId'], all_cell_rids)
        # 套装消歧标签可见
        self.assertTrue(any('套装' in lbl for lbl in track_labels), track_labels)
        # RRP 非正/非有限值全部归一为 None
        w46_cells = [tr['cells']['2026W46'] for tr in detail['tracks'] if '2026W46' in tr['cells']]
        self.assertTrue(all(c['rrp'] is None for c in w46_cells))
        for c in w47_cells:
            if c['price'] == 1200.0:
                self.assertIsNone(c['rrp'])
            elif c['price'] == 1500.0:
                self.assertEqual(c['rrp'], 1600.0)

        # [B-P2-1] 单候选周 W48 不进 smoothPicks 或 lockPicks
        w48_obj = next(w for w in detail['weeks'] if w['week'] == '2026W48')
        self.assertNotIn(w48_obj['groupId'], detail['smoothPicks'])
        for tr in detail['tracks']:
            self.assertNotIn(w48_obj['groupId'], tr['lockPicks'])

        # [B-P1-1] 采信平滑轨道（W46 + W47 均采信 1500）后，无极值/无跳变且已采信，产品从「全部待洗」与「同周多价」彻底排空
        picks = [{'groupId': g, 'rowId': r} for g, r in detail['smoothPicks'].items()]
        self.assertEqual(len(picks), 2)
        adopt_res = st.adjudication_adopt_picks(picks, operator='tester')
        self.assertTrue(adopt_res['ok'])
        self.assertEqual(adopt_res['adopted'], 2)

        prods_after = st.adjudication_products(queue='all', brand='APPLE', model='Watch Series 11')
        self.assertEqual(prods_after['total'], 0)
        prods_spr_after = st.adjudication_products(queue='spread', brand='APPLE', model='Watch Series 11')
        self.assertEqual(prods_spr_after['total'], 0)

        detail_after = st.adjudication_product_detail(sid)
        for w in detail_after['weeks']:
            self.assertFalse(w['hasConflict'])
        w47_after = next(w for w in detail_after['weeks'] if w['week'] == '2026W47')
        self.assertTrue(w47_after['hasSpread'])
        # 即使已采信，多候选周仍保留在 smoothPicks / lockPicks 以便随时改锁其它轨道
        self.assertIn(w47_after['groupId'], detail_after['smoothPicks'])

    # ---------------- [B-P0-2] & [B-P1-2] ----------------

    def test_bp0_2_and_bp1_2_governance_atomic_sync_direct_and_from_raw(self):
        # 1) from-raw 模式：含跨周历史采集日期 + 16 列自然键碰撞（全同去重 + 异价自增版本）+ 双采信冲突消解
        _, rows = T.load_table(self.dir, '价格主表')
        _, trows = T.load_table(self.dir, '产品树')
        trows.append(tree_row('T0000091', '穿戴', 'APPLE', 'Watch Ultra 3', 'Ultra', '否', ''))
        T.save_table(self.dir, '产品树', T.TABLES['产品树']['columns'], trows)

        rows.extend([
            # W30 同日同店同色：一条带 蓝牙(采信=是, 2999)，一条空网络制式(采信=是, 3099)，一条与空网络制式完全同价同采信重复行
            # 且故意设跨周采集日期 2026-07-18（不属 W30）验证跨周容忍不报错
            _mk_wear_row('P0000911', '2026W30', '2026-07-18', model='Watch Ultra 3', c1='', net='蓝牙', price='2999', ver='1', trusted='是'),
            _mk_wear_row('P0000912', '2026W30', '2026-07-18', model='Watch Ultra 3', c1='', net='', price='3099', ver='1', trusted='是'),
            _mk_wear_row('P0000913', '2026W30', '2026-07-18', model='Watch Ultra 3', c1='', net='蓝牙', price='2999', ver='1', trusted='是'),
            _mk_wear_row('P0000914', '2026W31', '2026-07-29', model='Watch Ultra 3', c1='', net='', price='2999', ver='1'),
        ])
        T.save_table(self.dir, '价格主表', T.TABLES['价格主表']['columns'], rows)

        st = Store(self.dir)
        self.assertEqual(st._explicit_dash_source, 'from-raw')
        backups_before = len(st.backups())

        res = st.spec_governance_apply(
            {'action': 'strip_dim', 'industry': '穿戴', 'brand': 'APPLE', 'model': 'Watch Ultra 3', 'dim': '网络制式'},
            operator='admin',
        )
        self.assertTrue(res['ok'])
        self.assertEqual(len(st.backups()) - backups_before, 1)

        wu_rows = [r for r in st.tables['价格主表'] if r['型号'] == 'Watch Ultra 3' and r['周'] == '2026W30']
        # P0000913 与 P0000911 完全重复应被折叠，仅剩 2999 与 3099 两条且自然键不冲突、仅 1 条保留 采信='是'
        self.assertEqual(len(wu_rows), 2)
        self.assertEqual(len({T.row_key_of('价格主表', r) for r in wu_rows}), 2)
        trusted_wu = [r for r in wu_rows if r['采信'] == '是']
        self.assertEqual(len(trusted_wu), 1)
        self.assertEqual(trusted_wu[0]['平台成交价'], '2999')

        # from-raw 下内存看板价格表已同步重折，raw_commit_status 仍感知待确认提交，且 commit_raw_to_display(upsert) 不复活蓝牙旧行
        rc = st.raw_commit_status()
        self.assertTrue(rc['hasPendingRawCommit'])
        cm = st.commit_raw_to_display(mode='upsert', operator='admin')
        self.assertTrue(cm['ok'])
        self.assertTrue(cm['changed'])
        self.assertEqual(st._explicit_dash_source, 'direct-maintained')
        self.assertFalse(any(r['网络制式'] == '蓝牙' for r in st.tables[T.DASHBOARD_PRICE_TABLE] if r['型号'] == 'Watch Ultra 3'))

        # 2) direct-maintained 模式：再次对新碎片执行治理，必须单备份同时原子更新 价格主表 + 看板价格表 + published_pack
        st.apply(
            '价格主表',
            [(1, _mk_wear_row('', '2026W32', '2026-08-05', model='Watch Ultra 3', c1='', mat='titanium', price='3150'))],
            reason='add-mat-frag',
        )
        st.commit_raw_to_display(mode='upsert', operator='admin')
        self.assertTrue(any(r['材质'] == 'titanium' for r in st.tables[T.DASHBOARD_PRICE_TABLE] if r['型号'] == 'Watch Ultra 3'))

        b_cnt = len(st.backups())
        res2 = st.spec_governance_apply(
            {
                'action': 'merge_spec',
                'industry': '穿戴',
                'brand': 'APPLE',
                'model': 'Watch Ultra 3',
                'fromSpec': ['', '', '', '', '', 'titanium'],
                'toSpec': ['', '', '', '', '', ''],
            },
            operator='admin',
        )
        self.assertTrue(res2['ok'])
        self.assertEqual(len(st.backups()) - b_cnt, 1)
        latest_bk = next(b for b in st.backups() if b['id'] == res2['backupId'])
        self.assertIn('价格主表', latest_bk['tables'])
        self.assertIn(T.DASHBOARD_PRICE_TABLE, latest_bk['tables'])
        self.assertFalse(any(r['材质'] == 'titanium' for r in st.tables[T.DASHBOARD_PRICE_TABLE] if r['型号'] == 'Watch Ultra 3'))
        self.assertFalse(st.has_unpublished_changes())
        wu_pub_skus = [p for p in st.published_pack['dims']['product'] if p['model_name'] == 'Watch Ultra 3']
        self.assertEqual(len(wu_pub_skus), 1)

    # ---------------- [B-P0-3] ----------------

    def test_bp0_3_safe_recommendations_transitive_closure_pc_guard_and_cascade(self):
        # 1) _to_float 拒绝 inf / -inf / nan
        self.assertIsNone(spec_governance._to_float('inf'))
        self.assertIsNone(spec_governance._to_float('-inf'))
        self.assertIsNone(spec_governance._to_float('nan'))

        # 2) scan_spec_fragments 安全边界：
        #    - 42mm vs 46mm（两个非空值）绝不判 time_relay
        #    - 同色 Black 但价差 3 倍绝不判 time_relay
        #    - 跨国互斥周（SA W20-W25 vs AE W26-W30）绝不判 time_relay
        #    - 主配置 配置1 漂移绝不推荐 strip_dim('配置1')
        #    - 网络制式同时存在并发 LTE 与 蓝牙→空 时绝不推荐 strip_dim('网络制式')
        safe_rows = [
            _mk_wear_row('s1', '2026W20', cc='SA', model='SizeSplit', c1='42mm', price='1000'),
            _mk_wear_row('s2', '2026W25', cc='SA', model='SizeSplit', c1='46mm', price='1050'),
            _mk_wear_row('p1', '2026W20', cc='SA', model='PriceGap', c1='', net='蓝牙', color='Black', price='1000'),
            _mk_wear_row('p2', '2026W25', cc='SA', model='PriceGap', c1='', net='', color='Black', price='3000'),
            _mk_wear_row('c1', '2026W20', cc='SA', model='CrossCC', c1='', net='蓝牙', price='1000'),
            _mk_wear_row('c2', '2026W25', cc='AE', model='CrossCC', c1='', net='', price='1000'),
            _mk_wear_row('m1', '2026W20', cc='SA', model='Cfg1Drift', c1='46mm', price='1200'),
            _mk_wear_row('m2', '2026W21', cc='SA', model='Cfg1Drift', c1='46mm', price='1200'),
            _mk_wear_row('m3', '2026W25', cc='SA', model='Cfg1Drift', c1='', price='1200'),
            _mk_wear_row('n1', '2026W20', cc='SA', model='ConcurrentLTE', c1='46mm', net='蓝牙', price='1200'),
            _mk_wear_row('n2', '2026W25', cc='SA', model='ConcurrentLTE', c1='46mm', net='', price='1200'),
            _mk_wear_row('n3', '2026W20', cc='SA', model='ConcurrentLTE', c1='46mm', net='LTE', price='1450'),
            _mk_wear_row('n4', '2026W25', cc='SA', model='ConcurrentLTE', c1='46mm', net='LTE', price='1450'),
        ]
        scan = spec_governance.scan_spec_fragments(safe_rows)
        by_m = {it['model']: it for it in scan['items']}
        self.assertNotIn('SizeSplit', by_m)
        if 'CrossCC' in by_m:
            self.assertNotIn('time_relay', by_m['CrossCC']['issueKinds'])
        if 'PriceGap' in by_m:
            self.assertNotIn('time_relay', by_m['PriceGap']['issueKinds'])
        self.assertIn('Cfg1Drift', by_m)
        self.assertFalse(any(r['action'] == 'strip_dim' for r in by_m['Cfg1Drift']['recommendations']))
        self.assertIn('ConcurrentLTE', by_m)
        self.assertFalse(any(r['action'] == 'strip_dim' for r in by_m['ConcurrentLTE']['recommendations']))
        # ConcurrentLTE 推荐归并中绝不能把 蓝牙 错误映射为 LTE
        for rec in by_m['ConcurrentLTE']['recommendations']:
            for p in rec.get('pairs') or ():
                self.assertFalse(p['fromSpec'][4] == '蓝牙' and p['toSpec'][4] == 'LTE')

        # 3) 2-hop 传递闭包测试（<空> -> 46mm -> 46mm / 蓝牙 扁平化直达终态）
        chain_rows = [
            _mk_wear_row('h1', '2026W40', cc='SA', model='ChainWatch', c1='', net='', price='1200'),
            _mk_wear_row('h2', '2026W41', cc='SA', model='ChainWatch', c1='46mm', net='', price='1200'),
            _mk_wear_row('h3', '2026W42', cc='SA', model='ChainWatch', c1='46mm', net='蓝牙', price='1200'),
            _mk_wear_row('h4', '2026W43', cc='SA', model='ChainWatch', c1='46mm', net='蓝牙', price='1200'),
            _mk_wear_row('h5', '2026W44', cc='SA', model='ChainWatch', c1='46mm', net='蓝牙', price='1200'),
            _mk_wear_row('h6', '2026W45', cc='SA', model='ChainWatch', c1='46mm', net='蓝牙', price='1200'),
        ]
        chain_scan = spec_governance.scan_spec_fragments(chain_rows)
        cw = chain_scan['items'][0]
        mp_rec = next(r for r in cw['recommendations'] if r['action'] == 'merge_pairs')
        pair_targets = {tuple(p['fromSpec']): tuple(p['toSpec']) for p in mp_rec['pairs']}
        self.assertEqual(pair_targets[('', '', '', '', '', '')], ('46mm', '', '', '', '蓝牙', ''))
        self.assertEqual(pair_targets[('46mm', '', '', '', '', '')], ('46mm', '', '', '', '蓝牙', ''))

        # 4) PC 配置1 非空保护 + 全局配置级联（产品树 / 对标表 / 国家产业默认呈现 / 链接运营表 / 补采任务 零孤儿）
        _, trows = T.load_table(self.dir, '产品树')
        trows.append(tree_row('T0000095', 'PC', 'HUAWEI', 'MateBook X Pro', 'MateBook', '是', 'Ultra 7', '32+1TB'))
        trows.append(tree_row('T0000096', '手机', 'HUAWEI', 'Pura 80', 'Pura', '是', '256GB'))
        T.save_table(self.dir, '产品树', T.TABLES['产品树']['columns'], trows)

        _, prows = T.load_table(self.dir, '价格主表')
        prows.append(price_row('P0000950', '2026W48', '2026-11-25', 'SA', '手机', 'HUAWEI', 'Pura 80', 2900, c1='256GB'))
        T.save_table(self.dir, '价格主表', T.TABLES['价格主表']['columns'], prows)

        _, brows = T.load_table(self.dir, '对标表')
        brows.extend([
            {
                '行ID': 'B0000090', '国家': 'SA', '主品牌': 'HUAWEI', '主型号': 'Pura 80',
                '主配置1': '256GB', '主配置2': '', '主配置3': '', '主配置4': '', '对标次序': '2',
                '竞品品牌': 'SAMSUNG', '竞品型号': 'Galaxy S25', '竞品配置1': '12+256GB', '竞品配置2': '', '竞品配置3': '', '竞品配置4': '',
            },
            {
                '行ID': 'B0000091', '国家': 'SA', '主品牌': 'HUAWEI', '主型号': 'Mate 70',
                '主配置1': '12+512GB', '主配置2': '', '主配置3': '', '主配置4': '', '对标次序': '1',
                '竞品品牌': 'HUAWEI', '竞品型号': 'Pura 80', '竞品配置1': '256GB', '竞品配置2': '', '竞品配置3': '', '竞品配置4': '',
            },
        ])
        T.save_table(self.dir, '对标表', T.TABLES['对标表']['columns'], brows)

        _, vrows = T.load_table(self.dir, '国家产业默认呈现')
        vrows.append({
            '行ID': 'V0000090', '国家编码': 'SA', '产业': '手机', '组序': '9',
            '主品牌': 'HUAWEI', '主型号': 'Pura 80', '主配置1': '256GB', '主配置2': '', '主配置3': '', '主配置4': '', '备注': '',
        })
        T.save_table(self.dir, '国家产业默认呈现', T.TABLES['国家产业默认呈现']['columns'], vrows)

        _, rrows = T.load_table(self.dir, '补采任务')
        rrows.append({
            '行ID': 'R0000090', '创建时间': '2026-11-25', '国家编码': 'SA', '国家名': '沙特', '产业': '手机',
            '品牌': 'HUAWEI', '型号': 'Pura 80', '配置1': '256GB', '配置2': '', '配置3': '', '配置4': '',
            '网络制式': '', '材质': '', '平台': 'Amazon.sa', '周': '2026W49', '原因': '缺周', '状态': '待补采', '关联行ID': '', '备注': '',
        })
        T.save_table(self.dir, '补采任务', T.TABLES['补采任务']['columns'], rrows)

        st = Store(self.dir)
        for bad_payload in (
            {'action': 'collapse_all', 'industry': 'PC', 'brand': 'HUAWEI', 'model': 'MateBook X Pro'},
            {'action': 'strip_dim', 'industry': 'PC', 'brand': 'HUAWEI', 'model': 'MateBook X Pro', 'dim': '配置1'},
            {'action': 'merge_spec', 'industry': 'PC', 'brand': 'HUAWEI', 'model': 'MateBook X Pro', 'fromSpec': ['Ultra 7', '32+1TB'], 'toSpec': ['', '32+1TB']},
        ):
            with self.assertRaises(ValueError) as ctx:
                st.spec_governance_apply(bad_payload, operator='admin')
            self.assertIn('PC', str(ctx.exception))

        # 全局将 Pura 80 残缺 256GB 归并至已存在的 12+256GB：5 张关联表单事务级联并自动去重，零孤儿
        out = st.spec_governance_apply(
            {
                'action': 'merge_spec',
                'industry': '手机',
                'brand': 'HUAWEI',
                'model': 'Pura 80',
                'fromSpec': ['256GB', '', '', '', '', ''],
                'toSpec': ['12+256GB', '', '', '', '', ''],
            },
            operator='admin',
        )
        self.assertTrue(out['ok'])
        pura_tree_cfgs = [r['配置1'] for r in st.tables['产品树'] if r['型号'] == 'Pura 80']
        self.assertNotIn('256GB', pura_tree_cfgs)
        self.assertEqual(pura_tree_cfgs.count('12+256GB'), 1)
        self.assertFalse(any(r['主配置1'] == '256GB' for r in st.tables['对标表'] if r['主型号'] == 'Pura 80'))
        self.assertFalse(any(r['主配置1'] == '256GB' for r in st.tables['国家产业默认呈现'] if r['主型号'] == 'Pura 80'))
        self.assertFalse(any(r['配置1'] == '256GB' for r in st.tables['补采任务'] if r['型号'] == 'Pura 80'))
        health = st.data_health()
        self.assertEqual(health['unresolvedBenchmark'], [])
        self.assertEqual(health['unresolvedDefaultPresentation'], [])

    # ---------------- [B-P0-4] & [B-P1-5] ----------------

    def test_bp0_4_and_bp1_5_governance_upload_hook_mysql_kv_and_scoped_confirm(self):
        _, trows = T.load_table(self.dir, '产品树')
        trows.append(tree_row('T0000098', '穿戴', 'APPLE', 'Watch SE 3', 'Watch', '否', '44mm'))
        T.save_table(self.dir, '产品树', T.TABLES['产品树']['columns'], trows)
        _, crows = T.load_table(self.dir, '国家默认平台')
        crows.append({'行ID': 'C0000009', '国家编码': 'AE', '国家名': '阿联酋', '默认平台': 'Amazon.ae'})
        T.save_table(self.dir, '国家默认平台', T.TABLES['国家默认平台']['columns'], crows)

        _, prows = T.load_table(self.dir, '价格主表')
        prows.extend([
            _mk_wear_row('P0000981', '2026W47', '2026-11-18', cc='SA', model='Watch SE 3', c1='44mm', net='蓝牙', price='999'),
            _mk_wear_row('P0000982', '2026W48', '2026-11-25', cc='SA', model='Watch SE 3', c1='44mm', net='', price='999'),
            _mk_wear_row('P0000983', '2026W48', '2026-11-25', cc='AE', model='Watch SE 3', c1='44mm', net='蓝牙', platform='Amazon.ae', price='999'),
            _mk_wear_row('P0000984', '2026W48', '2026-11-25', cc='AE', model='Watch SE 3', c1='44mm', net='LTE', platform='Amazon.ae', price='1299'),
        ])
        T.save_table(self.dir, '价格主表', T.TABLES['价格主表']['columns'], prows)

        st = Store(self.dir)
        # 仅对 SA 执行 strip_dim('网络制式')
        st.spec_governance_apply(
            {'action': 'strip_dim', 'industry': '穿戴', 'brand': 'APPLE', 'model': 'Watch SE 3', 'dim': '网络制式', 'cc': 'SA'},
            operator='admin',
        )
        # AE 原有的 蓝牙 / LTE 不受 SA 规则影响
        ae_nets = {r['网络制式'] for r in st.tables['价格主表'] if r['型号'] == 'Watch SE 3' and r['国家编码'] == 'AE'}
        self.assertEqual(ae_nets, {'蓝牙', 'LTE'})

        # 新导入 W49 CSV：SA 的 蓝牙 必须自动归一为空，而 AE 的 蓝牙 必须原样保留！
        cols = st.template_columns('价格主表')
        w49_sa = _mk_wear_row('', '2026W49', '2026-12-02', cc='SA', model='Watch SE 3', c1='44mm', net='蓝牙', price='989')
        w49_ae = _mk_wear_row('', '2026W49', '2026-12-02', cc='AE', model='Watch SE 3', c1='44mm', net='蓝牙', platform='Amazon.ae', price='989')
        buf = io.StringIO()
        w = csv.writer(buf, lineterminator='\n')
        w.writerow(cols)
        w.writerow([w49_sa.get(c, '') for c in cols])
        w.writerow([w49_ae.get(c, '') for c in cols])
        parsed = st.parse_upload('价格主表', buf.getvalue().encode('utf-8-sig'))
        self.assertEqual(parsed[0][1]['网络制式'], '')
        self.assertEqual(parsed[1][1]['网络制式'], '蓝牙')

        # 直接走 Store.apply（不经 parse_upload）同样自动归一
        st.apply('价格主表', [(1, w49_sa), (2, w49_ae)], reason='w49-json-import')
        w49_rows = {r['国家编码']: r['网络制式'] for r in st.tables['价格主表'] if r['型号'] == 'Watch SE 3' and r['周'] == '2026W49'}
        self.assertEqual(w49_rows, {'SA': '', 'AE': '蓝牙'})

        # [B-P1-5] confirm_independent：分国确认应做并集（union）而非覆盖，全局确认按子集匹配
        prows2 = list(st.tables['价格主表']) + [
            _mk_wear_row('', '2026W49', '2026-12-02', cc='AE', model='Watch SE 3', c1='', net='', platform='Amazon.ae', price='899'),
            _mk_wear_row('', '2026W50', '2026-12-09', cc='SA', model='Watch SE 3', c1='', net='', price='899'),
        ]
        st.apply('价格主表', [(1, prows2[-2]), (2, prows2[-1])], reason='add-ae-sa-empty')
        self.assertEqual(st.spec_fragments_scan(cc='SA', q='Watch SE 3')['flaggedCount'], 1)
        self.assertEqual(st.spec_fragments_scan(cc='AE', q='Watch SE 3')['flaggedCount'], 1)
        # 先确认 SA，再确认 AE：SA 的已确认规格不能被 AE 覆盖丢失
        st.spec_governance_apply(
            {'action': 'confirm_independent', 'industry': '穿戴', 'brand': 'APPLE', 'model': 'Watch SE 3', 'cc': 'SA'},
            operator='admin',
        )
        self.assertEqual(st.spec_fragments_scan(cc='SA', q='Watch SE 3')['flaggedCount'], 0)
        self.assertEqual(st.spec_fragments_scan(cc='AE', q='Watch SE 3')['flaggedCount'], 1)
        st.spec_governance_apply(
            {'action': 'confirm_independent', 'industry': '穿戴', 'brand': 'APPLE', 'model': 'Watch SE 3', 'cc': 'AE'},
            operator='admin',
        )
        self.assertEqual(st.spec_fragments_scan(cc='SA', q='Watch SE 3')['flaggedCount'], 0)
        self.assertEqual(st.spec_fragments_scan(cc='AE', q='Watch SE 3')['flaggedCount'], 0)
        self.assertEqual(st.spec_fragments_scan(q='Watch SE 3')['flaggedCount'], 0)

        # MySQL KV load_spec_governance / save_spec_governance 对偶测试
        fake_conn = _KvFakeConn()
        ms = ST.MySqlStorage({'host': '127.0.0.1', 'port': 3306, 'user': 'root', 'password': '', 'database': 'tdb'}, ensure_schema_on_init=False)
        ms._schema_ready = True
        ms._conn = fake_conn
        csv_gov = st.storage.load_spec_governance()
        self.assertIsInstance(csv_gov, dict)
        ms.save_spec_governance(csv_gov)
        self.assertEqual(ms.load_spec_governance(), csv_gov)

    # ---------------- [B-P1-2] restore & [B-P1-3] dirty guard ----------------

    def test_bp1_2_restore_folds_dashboard_and_bp1_3_dirty_row_adoption_guard(self):
        # 1) [B-P1-3] 低于 5% RRP 的脏价行与非正价行禁止被 adjudication_adopt_picks 标为采信
        _, prows = T.load_table(self.dir, '价格主表')
        prows.extend([
            {
                **price_row('P0000801', '2026W48', '2026-11-25', 'SA', '手机', 'HUAWEI', 'Pura 80', 50, c1='12+256GB', batch='5'),
                '平台划线价': '3200', '颜色': 'DirtyCase',
            },
            {
                **price_row('P0000802', '2026W48', '2026-11-25', 'SA', '手机', 'HUAWEI', 'Pura 80', 2950, c1='12+256GB', batch='6'),
                '平台划线价': '3200', '颜色': 'CleanPhone',
            },
        ])
        T.save_table(self.dir, '价格主表', T.TABLES['价格主表']['columns'], prows)

        st = Store(self.dir)
        q = st.adjudication_queue(queue='spread', brand='HUAWEI', model='Pura 80')
        w48_grp = next(it for it in q['items'] if it['week'] == '2026W48')
        bad_adopt = st.adjudication_adopt_picks([{'groupId': w48_grp['id'], 'rowId': 'P0000801'}], operator='tester')
        self.assertEqual(bad_adopt['adopted'], 0)
        self.assertEqual(bad_adopt['skipped'], 1)
        dirty_row = next(r for r in st.tables['价格主表'] if r['行ID'] == 'P0000801')
        self.assertEqual(dirty_row['采信'], '')

        # 2) [B-P1-2 + P0-2] 仅含「价格主表」备份：also_publish=False 时保持展示明细隔离，
        #    also_publish=True 时按锁保护 upsert 合并更新看板价格表（回退同键未锁行，保留 Raw 外独有行防误删 28 列行）并发布
        raw_only_backup_id = st.storage.create_backup(['价格主表'], st.tables, 'raw-only-before-2777', 'admin')
        st.apply(
            '价格主表',
            [
                (1, {**price_row('', '2026W48', '2026-11-26', 'SA', '手机', 'HUAWEI', 'Pura 80', 2777, c1='12+256GB', batch='9'), '采信': '是'}),
                (2, {**price_row('', '2026W49', '2026-12-02', 'SA', '手机', 'HUAWEI', 'Pura 80', 2777, c1='12+256GB', batch='1')}),
            ],
            reason='pre-direct-backup',
        )
        st.commit_raw_to_display(mode='replace', operator='admin')
        self.assertEqual(st._explicit_dash_source, 'direct-maintained')
        self.assertTrue(any(r['周'] == '2026W48' and float(r['平台成交价']) == 2777.0 for r in st.tables[T.DASHBOARD_PRICE_TABLE]))
        self.assertTrue(any(r['周'] == '2026W49' and float(r['平台成交价']) == 2777.0 for r in st.tables[T.DASHBOARD_PRICE_TABLE]))

        # also_publish=False 时保持工作区 Raw 与展示明细隔离；also_publish=True 时按锁保护 upsert 同步更新看板价格表并发布
        restored_work = st.restore(raw_only_backup_id, operator='admin', also_publish=False)
        self.assertNotIn(T.DASHBOARD_PRICE_TABLE, restored_work['restored'])
        self.assertFalse(restored_work['alsoPublished'])
        self.assertTrue(any(r['周'] == '2026W48' and float(r['平台成交价']) == 2777.0 for r in st.tables[T.DASHBOARD_PRICE_TABLE]))
        self.assertGreater(st.raw_commit_status()['preview']['willRemoveOnReplace'], 0)

        restored = st.restore(raw_only_backup_id, operator='admin', also_publish=True)
        self.assertIn(T.DASHBOARD_PRICE_TABLE, restored['restored'])
        self.assertTrue(restored['alsoPublished'])
        self.assertFalse(any(r['周'] == '2026W48' and float(r['平台成交价']) == 2777.0 for r in st.tables[T.DASHBOARD_PRICE_TABLE]))
        self.assertTrue(any(r['周'] == '2026W48' and float(r['平台成交价']) == 2950.0 for r in st.tables[T.DASHBOARD_PRICE_TABLE]))
        self.assertTrue(any(r['周'] == '2026W49' and float(r['平台成交价']) == 2777.0 for r in st.tables[T.DASHBOARD_PRICE_TABLE]))

    # ---------------- [B-P1-4] & [B-P2-2] ----------------

    def test_bp1_4_and_bp2_2_perf_caches_trust_patch_and_storage_parity(self):
        st = Store(self.dir)
        # 1) is_trust_only_patch 无需传 patch=True（覆盖前端 writeRows 撤销整品采信路径）
        target_rid = st.tables['价格主表'][0]['行ID']
        res = st.apply('价格主表', [(1, {'行ID': target_rid, '采信': '是'})], reason='undo-style-trust-write')
        self.assertEqual(res['summary']['update'], 1)
        # 2) PackBuilder 在采信/改价时不重扫销量表与上一代映射
        self.assertNotIn('sales', st.builder.last_rebuilt)
        self.assertNotIn('prevGen', st.builder.last_rebuilt)

        # 3) _raw_commit_cache 命中与写入失效
        rc1 = st.raw_commit_status()
        self.assertIsNotNone(st._raw_commit_cache)
        with mock.patch.object(store_mod.dashboard_publish, 'preview_raw_commit_stats', side_effect=AssertionError('should hit cache')):
            rc2 = st.raw_commit_status()
        self.assertEqual(rc1, rc2)
        st.apply('价格主表', [(1, {'行ID': target_rid, '采信': ''})], reason='clear-trust')
        self.assertIsNone(st._raw_commit_cache)

        # 4) storage._decode_csv_bytes_to_rows 兼容旧版「品牌顺序」与「链接1..12」备份格式
        legacy_brand_csv = '行ID,国家编码,产业,品牌顺序,备注\nD0000001,SA,手机,"APPLE、SAMSUNG",旧格式\n'.encode('utf-8-sig')
        _, b_rows = ST._decode_csv_bytes_to_rows('对比品牌配置', legacy_brand_csv)
        self.assertEqual([(r['品牌'], r['排序']) for r in b_rows], [('APPLE', '1'), ('SAMSUNG', '2')])

        legacy_link_csv = (
            '行ID,国家,产业,平台,品牌,型号,配置1,配置2,配置3,配置4,次要配置·网络制式,次要配置·材质,链接1,链接2\n'
            'L0000001,SA,手机,Amazon.sa,HUAWEI,Pura 80,12+256GB,,,,,,打开链接,https://amazon.sa/dp/B01\n'
        ).encode('utf-8-sig')
        _, l_rows = ST._decode_csv_bytes_to_rows('链接运营表', legacy_link_csv)
        self.assertEqual(l_rows[0]['链接'], 'https://amazon.sa/dp/B01')
        self.assertEqual(l_rows[0]['链接来源'], T.LINK_SOURCE_MANUAL)

        # 5) migrate_mysql._dedup_dashboard_price_rows 收敛重复看板单元键
        dup_a = {c: '' for c in T.DASHBOARD_PRICE_COLUMNS}
        dup_a.update({
            '行ID': 'P0000001', '周': '2026W48', '采集日期': '2026-11-25', '国家编码': 'SA',
            '产业': '手机', '品牌': 'HUAWEI', '型号': 'Pura 80', '配置1': '12+256GB',
            '平台': 'Amazon.sa', '平台成交价': '3100', '汇率(本币/美元)': '3.75', '是否套装': '否',
        })
        dup_b = {**dup_a, '行ID': 'P0000002', '平台成交价': '2950', '材质': '金属'}  # 手机忽略材质 → 同一 dashboard_unit_key_of
        deduped = migrate_mysql._dedup_dashboard_price_rows([dup_a, dup_b])
        self.assertEqual(len(deduped), 1)
        self.assertEqual(deduped[0]['平台成交价'], '2950')

        # 6) server.py 在 PRICLENS_PORT="" 或空白串时安全回退默认 8321，绝不导入崩溃
        proc = subprocess.run(
            [sys.executable, '-c', 'import server; print(server.PORT)'],
            cwd=SERVER,
            env={**os.environ, 'PRICLENS_PORT': '   '},
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertEqual(proc.returncode, 0, proc.stderr)
        self.assertEqual(proc.stdout.strip(), '8321')

    def test_country_scoped_cascade_and_same_price_picked_vs_smooth_disambiguation(self):
        # 1) 分国治理（cc='SA'）只级联 SA 作用域的 对标表 / 国家产业默认呈现 / 链接运营表 / 补采任务，绝不动 DE 或全局 产品树
        _, trows = T.load_table(self.dir, '产品树')
        trows.append(tree_row('T0000099', '手机', 'HUAWEI', 'Pura 80', 'Pura', '是', '256GB'))
        T.save_table(self.dir, '产品树', T.TABLES['产品树']['columns'], trows)
        _, prows = T.load_table(self.dir, '价格主表')
        prows.extend([
            price_row('P0000881', '2026W48', '2026-11-25', 'SA', '手机', 'HUAWEI', 'Pura 80', 2900, c1='256GB'),
            price_row('P0000882', '2026W48', '2026-11-25', 'DE', '手机', 'HUAWEI', 'Pura 80', 799, c1='256GB', fx='0.92', ccy='EUR'),
        ])
        T.save_table(self.dir, '价格主表', T.TABLES['价格主表']['columns'], prows)
        _, brows = T.load_table(self.dir, '对标表')
        brows.extend([
            {
                '行ID': 'B0000095', '国家': 'SA', '主品牌': 'HUAWEI', '主型号': 'Pura 80',
                '主配置1': '256GB', '主配置2': '', '主配置3': '', '主配置4': '', '对标次序': '3',
                '竞品品牌': 'SAMSUNG', '竞品型号': 'Galaxy S25+', '竞品配置1': '12+256GB', '竞品配置2': '', '竞品配置3': '', '竞品配置4': '',
            },
            {
                '行ID': 'B0000096', '国家': 'DE', '主品牌': 'HUAWEI', '主型号': 'Pura 80',
                '主配置1': '256GB', '主配置2': '', '主配置3': '', '主配置4': '', '对标次序': '1',
                '竞品品牌': 'SAMSUNG', '竞品型号': 'Galaxy S25', '竞品配置1': '12+256GB', '竞品配置2': '', '竞品配置3': '', '竞品配置4': '',
            },
        ])
        T.save_table(self.dir, '对标表', T.TABLES['对标表']['columns'], brows)

        st = Store(self.dir)
        st.spec_governance_apply(
            {
                'action': 'merge_spec',
                'industry': '手机',
                'brand': 'HUAWEI',
                'model': 'Pura 80',
                'cc': 'SA',
                'fromSpec': ['256GB', '', '', '', '', ''],
                'toSpec': ['12+256GB', '', '', '', '', ''],
            },
            operator='admin',
        )
        # 产品树保留 256GB（因 DE 仍在使用），SA 对标行已级联并去重，DE 对标行保持 256GB 不动
        self.assertIn('256GB', [r['配置1'] for r in st.tables['产品树'] if r['型号'] == 'Pura 80'])
        de_bench = next(r for r in st.tables['对标表'] if r['行ID'] == 'B0000096')
        self.assertEqual(de_bench['主配置1'], '256GB')
        self.assertFalse(any(r['国家'] == 'SA' and r['主配置1'] == '256GB' for r in st.tables['对标表']))

    def test_migrate_mysql_cli_spec_governance_and_dup_dashboard_dedup_if_local_mysql(self):
        from test_mysql_storage import _probe_local_mysql
        local_mysql = _probe_local_mysql()
        if local_mysql is None:
            self.skipTest('本机未运行 MySQL，跳过真实迁移往返测试')
        import pymysql  # type: ignore
        import uuid

        db_name = f'pricelens_gov_{uuid.uuid4().hex[:8]}'
        host = local_mysql.get('host', '127.0.0.1')
        port = int(local_mysql.get('port', 3306))
        user = local_mysql.get('user', 'root')
        sock = local_mysql.get('unix_socket')
        db_url = f'mysql://{user}@{host}:{port}/{db_name}?unix_socket={sock}' if sock else f'mysql://{user}@{host}:{port}/{db_name}'

        out_dir = tempfile.mkdtemp(prefix='pl-gov-exp-')
        try:
            st = Store(self.dir)
            st.spec_governance_apply(
                {'action': 'strip_dim', 'industry': '平板', 'brand': 'HUAWEI', 'model': "MatePad 11.5'", 'dim': '网络制式', 'cc': 'SA'},
                operator='admin',
            )
            # 故意在 看板价格表.csv 写入两条 colliding dashboard_unit_key_of 行，验证 csv-to-mysql 自动去重不崩 uq_unit_key
            d_cols = list(T.DASHBOARD_PRICE_COLUMNS)
            r1 = {c: '' for c in d_cols}
            r1.update({
                '行ID': 'P0000001', '周': '2026W48', '采集日期': '2026-11-25', '国家编码': 'SA', '币种': 'SAR',
                '产业': '手机', '品牌': 'HUAWEI', '型号': 'Pura 80', '配置1': '12+256GB', '平台': 'Amazon',
                '平台成交价': '3000', '汇率(本币/美元)': '3.75', '是否套装': '否',
            })
            r2 = {**r1, '行ID': 'P0000002', '平台成交价': '2880', '材质': '玻璃'}
            T.write_table(T.table_path(self.dir, T.DASHBOARD_PRICE_TABLE), d_cols, [r1, r2])

            rc_in = migrate_mysql.main(['csv-to-mysql', '--data-dir', self.dir, '--db-url', db_url, '--force'])
            self.assertEqual(rc_in, 0)
            rc_out = migrate_mysql.main(['mysql-to-csv', '--data-dir', out_dir, '--db-url', db_url, '--force'])
            self.assertEqual(rc_out, 0)

            exp_gov = ST.CsvStorage(out_dir).load_spec_governance()
            self.assertIsInstance(exp_gov, dict)
            self.assertIn({'dim': '网络制式', 'cc': 'SA'}, exp_gov['ignoredDims'].get("平板|HUAWEI|MatePad 11.5'", []))
        finally:
            shutil.rmtree(out_dir, ignore_errors=True)
            try:
                params = {k: v for k, v in local_mysql.items() if v is not None}
                conn = pymysql.connect(**params)
                try:
                    with conn.cursor() as cur:
                        cur.execute(f'DROP DATABASE IF EXISTS `{db_name}`')
                    conn.commit()
                finally:
                    conn.close()
            except Exception:
                pass

    # ================================================================
    # Round 2 盲审加固回归测试 ([B2-P1-1..3], [B2-P2-1..2])
    # ================================================================

    def test_b2_p1_1_no_torn_published_csv_after_from_raw_governance_and_commit_raw_to_display(self):
        _, trows = T.load_table(self.dir, '产品树')
        trows.append(tree_row('T0000151', '手机', 'HUAWEI', 'Pura 80', 'Pura', '是', '256GB'))
        T.save_table(self.dir, '产品树', T.TABLES['产品树']['columns'], trows)

        _, prows = T.load_table(self.dir, '价格主表')
        prows.append(price_row('P0000951', '2026W47', '2026-11-18', 'SA', '手机', 'HUAWEI', 'Pura 80', 2980, c1='256GB'))
        T.save_table(self.dir, '价格主表', T.TABLES['价格主表']['columns'], prows)

        _, brows = T.load_table(self.dir, '对标表')
        brows.append({
            '行ID': 'B0000151', '国家': 'SA', '主品牌': 'HUAWEI', '主型号': 'Pura 80',
            '主配置1': '256GB', '主配置2': '', '主配置3': '', '主配置4': '', '对标次序': '2',
            '竞品品牌': 'SAMSUNG', '竞品型号': 'Galaxy S25', '竞品配置1': '12+256GB', '竞品配置2': '', '竞品配置3': '', '竞品配置4': '',
        })
        T.save_table(self.dir, '对标表', T.TABLES['对标表']['columns'], brows)

        _, drows = T.load_table(self.dir, '国家产业默认呈现')
        drows.append({
            '行ID': 'M0000151', '国家编码': 'SA', '产业': '手机', '组序': '2',
            '主品牌': 'HUAWEI', '主型号': 'Pura 80',
            '主配置1': '256GB', '主配置2': '', '主配置3': '', '主配置4': '',
        })
        T.save_table(self.dir, '国家产业默认呈现', T.TABLES['国家产业默认呈现']['columns'], drows)

        # 启动 full Store：此时无 看板价格表.csv，处于 from-raw 模式并自动 bootstrap 发布层
        st = Store(self.dir)
        self.assertEqual(st._explicit_dash_source, 'from-raw')
        pub_dir = os.path.join(self.dir, 'dashboard')
        _, pub_tree_before = T.load_table(pub_dir, '产品树')
        self.assertIn('256GB', [r['配置1'] for r in pub_tree_before if r['型号'] == 'Pura 80'])

        # 在 from-raw 模式下执行规格归并（级联改写工作层 产品树 / 对标表 / 国家产业默认呈现，尚未自动发布）
        st.spec_governance_apply(
            {
                'action': 'merge_spec',
                'industry': '手机',
                'brand': 'HUAWEI',
                'model': 'Pura 80',
                'fromSpec': ['256GB', '', '', '', '', ''],
                'toSpec': ['12+256GB', '', '', '', '', ''],
            },
            operator='admin',
        )
        self.assertTrue(st.has_unpublished_changes())

        # 点击「确认清洗并写入展示明细」（commit_raw_to_display）：必须把级联变动的共享维表一并落盘到 data/dashboard/tables/
        commit_res = st.commit_raw_to_display(mode='upsert', operator='admin')
        self.assertTrue(commit_res['changed'])
        self.assertIn('tableDigests', commit_res['manifest'])

        _, pub_tree_after = T.load_table(pub_dir, '产品树')
        _, pub_bench_after = T.load_table(pub_dir, '对标表')
        _, pub_pres_after = T.load_table(pub_dir, '国家产业默认呈现')
        self.assertNotIn('256GB', [r['配置1'] for r in pub_tree_after if r['型号'] == 'Pura 80'])
        self.assertFalse(any(r['主型号'] == 'Pura 80' and r['主配置1'] == '256GB' for r in pub_bench_after))
        self.assertFalse(any(r['主型号'] == 'Pura 80' and r['主配置1'] == '256GB' for r in pub_pres_after))

        # 只读看板实例从 data/dashboard 加载必须零撕裂、零未解析孤儿
        ro_store = Store(self.dir, app_mode='dashboard')
        ro_meta = ro_store.published_pack['meta']
        self.assertEqual(ro_meta.get('unresolvedBenchmark'), [])
        self.assertEqual(ro_meta.get('unresolvedDefaultPresentation'), [])

    def test_b2_p1_2_backup_snapshots_and_restores_spec_governance_rules(self):
        _, trows = T.load_table(self.dir, '产品树')
        trows.append(tree_row('T0000161', '穿戴', 'APPLE', 'Watch SE 3', 'Watch', '否', '44mm'))
        T.save_table(self.dir, '产品树', T.TABLES['产品树']['columns'], trows)

        _, prows = T.load_table(self.dir, '价格主表')
        prows.extend([
            _mk_wear_row('P0000961', '2026W47', '2026-11-18', cc='SA', model='Watch SE 3', c1='44mm', net='蓝牙', price='999'),
            _mk_wear_row('P0000962', '2026W48', '2026-11-25', cc='SA', model='Watch SE 3', c1='44mm', net='', price='999'),
        ])
        T.save_table(self.dir, '价格主表', T.TABLES['价格主表']['columns'], prows)

        st = Store(self.dir)
        gov_res = st.spec_governance_apply(
            {'action': 'strip_dim', 'industry': '穿戴', 'brand': 'APPLE', 'model': 'Watch SE 3', 'dim': '网络制式', 'cc': 'SA'},
            operator='admin',
        )
        bid = gov_res['backupId']
        self.assertTrue(bid)
        self.assertIn('穿戴|APPLE|Watch SE 3', st.storage.load_spec_governance()['ignoredDims'])

        # 恢复治理前自动备份：不仅业务表数据回退，spec-governance 规则也必须一并回退
        st.restore(bid, operator='admin')
        restored_gov = st.storage.load_spec_governance()
        self.assertEqual(restored_gov['ignoredDims'], {})
        self.assertEqual(restored_gov['mergeRules'], [])
        w47 = next(r for r in st.tables['价格主表'] if r['行ID'] == 'P0000961')
        self.assertEqual(w47['网络制式'], '蓝牙')

        # 回退后再次导入带「蓝牙」的新行，不应再被幽灵规则静默剥离
        w49_bt = _mk_wear_row('', '2026W49', '2026-12-02', cc='SA', model='Watch SE 3', c1='44mm', net='蓝牙', price='979')
        st.apply('价格主表', [(1, w49_bt)], reason='post-restore-import')
        w49_saved = next(r for r in st.tables['价格主表'] if r['型号'] == 'Watch SE 3' and r['周'] == '2026W49')
        self.assertEqual(w49_saved['网络制式'], '蓝牙')

    def test_b2_p1_3_anti_recurrence_rewrite_prevents_409_natural_key_collisions(self):
        _, trows = T.load_table(self.dir, '产品树')
        trows.append(tree_row('T0000171', '穿戴', 'APPLE', 'Watch SE 3', 'Watch', '否', '44mm'))
        T.save_table(self.dir, '产品树', T.TABLES['产品树']['columns'], trows)

        _, prows = T.load_table(self.dir, '价格主表')
        prows.extend([
            {**_mk_wear_row('P0000971', '2026W47', '2026-11-18', cc='SA', model='Watch SE 3', c1='44mm', net='蓝牙', price='999'), '采信': '是'},
            {**_mk_wear_row('P0000972', '2026W48', '2026-11-25', cc='SA', model='Watch SE 3', c1='44mm', net='', price='999'), '采信': '是'},
        ])
        T.save_table(self.dir, '价格主表', T.TABLES['价格主表']['columns'], prows)

        st = Store(self.dir)
        st.spec_governance_apply(
            {'action': 'strip_dim', 'industry': '穿戴', 'brand': 'APPLE', 'model': 'Watch SE 3', 'dim': '网络制式', 'cc': 'SA'},
            operator='admin',
        )

        # 构造 CSV 上传批次：
        # 1) W49 同日同店同色「蓝牙(980) + <空>(980)」完全同观测 -> 自动折叠为 1 行
        # 2) W50 同日同店同色「蓝牙(970) + <空>(1020)」异价 -> 自动递增版本为 '1' 与 '2'
        # 3) W48 同日同店同色「蓝牙(950, 采信=是)」与既有表行 P0000972(<空>, 版本=1, 999, 采信=是) 碰撞 -> 自动升至版本='2' 且清重采信，零 409！
        cols = st.template_columns('价格主表')
        batch_rows = [
            _mk_wear_row('', '2026W49', '2026-12-02', cc='SA', model='Watch SE 3', c1='44mm', net='蓝牙', price='980'),
            _mk_wear_row('', '2026W49', '2026-12-02', cc='SA', model='Watch SE 3', c1='44mm', net='', price='980'),
            _mk_wear_row('', '2026W50', '2026-12-09', cc='SA', model='Watch SE 3', c1='44mm', net='蓝牙', price='970'),
            _mk_wear_row('', '2026W50', '2026-12-09', cc='SA', model='Watch SE 3', c1='44mm', net='', price='1020'),
            {**_mk_wear_row('', '2026W48', '2026-11-25', cc='SA', model='Watch SE 3', c1='44mm', net='蓝牙', price='950'), '采信': '是'},
        ]
        buf = io.StringIO()
        w = csv.writer(buf, lineterminator='\n')
        w.writerow(cols)
        for r in batch_rows:
            w.writerow([r.get(c, '') for c in cols])
        parsed = st.parse_upload('价格主表', buf.getvalue().encode('utf-8-sig'))
        apply_res = st.apply('价格主表', parsed, reason='governed-csv-upsert')
        self.assertEqual(apply_res['summary']['error'], 0)

        se_w49 = [r for r in st.tables['价格主表'] if r['型号'] == 'Watch SE 3' and r['周'] == '2026W49']
        self.assertEqual(len(se_w49), 1)
        se_w50 = sorted(
            [r for r in st.tables['价格主表'] if r['型号'] == 'Watch SE 3' and r['周'] == '2026W50'],
            key=lambda x: x['版本'],
        )
        self.assertEqual([(r['版本'], r['平台成交价']) for r in se_w50], [('1', '970'), ('2', '1020')])
        se_w48 = sorted(
            [r for r in st.tables['价格主表'] if r['型号'] == 'Watch SE 3' and r['周'] == '2026W48'],
            key=lambda x: x['版本'],
        )
        self.assertEqual([(r['版本'], r['平台成交价'], r['采信']) for r in se_w48], [('1', '999', '是'), ('2', '950', '')])

        # 验证 看板价格表 批内与跨表受治理改写碰撞同样零 409
        st.commit_raw_to_display(mode='replace', operator='admin')
        d_cols = st.template_columns(T.DASHBOARD_PRICE_TABLE)

        def _mk_dash_wear(week, dt, net, price):
            base = {c: '' for c in T.DASHBOARD_PRICE_COLUMNS}
            base.update({
                '周': week, '采集日期': dt, '国家编码': 'SA', '国家名': '沙特', '区域': '中东非', '币种': 'SAR',
                '产业': '穿戴', '品牌': 'APPLE', '型号': 'Watch SE 3', '配置1': '44mm', '网络制式': net,
                '平台': 'Amazon.sa', '平台成交价': price, '汇率(本币/美元)': '3.75', '是否套装': '否',
            })
            return base

        d_buf = io.StringIO()
        dw = csv.writer(d_buf, lineterminator='\n')
        dw.writerow(d_cols)
        # W51 批内两条（蓝牙 940 vs <空> 990）折叠保留 940；W48 跨表（蓝牙 910 < 既有 999）原地更新既有行ID
        for dr in (
            _mk_dash_wear('2026W51', '2026-12-16', '蓝牙', '990'),
            _mk_dash_wear('2026W51', '2026-12-16', '', '940'),
            _mk_dash_wear('2026W48', '2026-11-25', '蓝牙', '910'),
        ):
            dw.writerow([dr.get(c, '') for c in d_cols])
        d_parsed = st.parse_upload(T.DASHBOARD_PRICE_TABLE, d_buf.getvalue().encode('utf-8-sig'))
        d_res = st.apply(T.DASHBOARD_PRICE_TABLE, d_parsed, reason='governed-dash-upsert')
        self.assertEqual(d_res['summary']['error'], 0)
        d_w51 = [r for r in st.tables[T.DASHBOARD_PRICE_TABLE] if r['型号'] == 'Watch SE 3' and r['周'] == '2026W51']
        self.assertEqual(len(d_w51), 1)
        self.assertEqual(d_w51[0]['平台成交价'], '940')
        d_w48 = [r for r in st.tables[T.DASHBOARD_PRICE_TABLE] if r['型号'] == 'Watch SE 3' and r['周'] == '2026W48']
        self.assertEqual(len(d_w48), 1)
        self.assertEqual(d_w48[0]['平台成交价'], '910')

    def test_b2_p2_1_country_scoped_confirm_independent_does_not_suppress_same_specs_in_other_countries(self):
        _, trows = T.load_table(self.dir, '产品树')
        trows.append(tree_row('T0000181', '穿戴', 'APPLE', 'Watch Series 11', 'Watch', '否', '44mm'))
        T.save_table(self.dir, '产品树', T.TABLES['产品树']['columns'], trows)

        _, prows = T.load_table(self.dir, '价格主表')
        # SA 与 AE 拥有完全一致的规格标签集合 ['44mm', '<空>']
        prows.extend([
            _mk_wear_row('P0000991', '2026W47', '2026-11-18', cc='SA', model='Watch Series 11', c1='44mm', net='', price='1599'),
            _mk_wear_row('P0000992', '2026W48', '2026-11-25', cc='SA', model='Watch Series 11', c1='', net='', price='1599'),
            _mk_wear_row('P0000993', '2026W47', '2026-11-18', cc='AE', model='Watch Series 11', c1='44mm', net='', platform='Amazon.ae', price='1599'),
            _mk_wear_row('P0000994', '2026W48', '2026-11-25', cc='AE', model='Watch Series 11', c1='', net='', platform='Amazon.ae', price='1599'),
        ])
        T.save_table(self.dir, '价格主表', T.TABLES['价格主表']['columns'], prows)

        st = Store(self.dir)
        self.assertEqual(st.spec_fragments_scan(cc='SA', q='Watch Series 11')['flaggedCount'], 1)
        self.assertEqual(st.spec_fragments_scan(cc='AE', q='Watch Series 11')['flaggedCount'], 1)

        # 仅在 SA 下确认合理独立规格：绝不能连带压制 AE 与全国家视图
        st.spec_governance_apply(
            {'action': 'confirm_independent', 'industry': '穿戴', 'brand': 'APPLE', 'model': 'Watch Series 11', 'cc': 'SA'},
            operator='admin',
        )
        self.assertEqual(st.spec_fragments_scan(cc='SA', q='Watch Series 11')['flaggedCount'], 0)
        self.assertEqual(st.spec_fragments_scan(cc='AE', q='Watch Series 11')['flaggedCount'], 1)
        self.assertEqual(st.spec_fragments_scan(q='Watch Series 11')['flaggedCount'], 1)

        # 再确认 AE 后，SA / AE / 全国家视图全部收敛为已确认
        st.spec_governance_apply(
            {'action': 'confirm_independent', 'industry': '穿戴', 'brand': 'APPLE', 'model': 'Watch Series 11', 'cc': 'AE'},
            operator='admin',
        )
        self.assertEqual(st.spec_fragments_scan(cc='SA', q='Watch Series 11')['flaggedCount'], 0)
        self.assertEqual(st.spec_fragments_scan(cc='AE', q='Watch Series 11')['flaggedCount'], 0)
        self.assertEqual(st.spec_fragments_scan(q='Watch Series 11')['flaggedCount'], 0)

    def test_b2_p2_2_migrate_mysql_force_clears_stale_spec_governance_and_import_batches_if_local_mysql(self):
        from test_mysql_storage import _probe_local_mysql
        local_mysql = _probe_local_mysql()
        if local_mysql is None:
            self.skipTest('本机未运行 MySQL，跳过 --force 残留清理真实测试')
        import pymysql  # type: ignore
        import uuid

        db_name = f'pricelens_force_{uuid.uuid4().hex[:8]}'
        host = local_mysql.get('host', '127.0.0.1')
        port = int(local_mysql.get('port', 3306))
        user = local_mysql.get('user', 'root')
        sock = local_mysql.get('unix_socket')
        db_url = f'mysql://{user}@{host}:{port}/{db_name}?unix_socket={sock}' if sock else f'mysql://{user}@{host}:{port}/{db_name}'

        out_dir = tempfile.mkdtemp(prefix='pl-force-exp-')
        try:
            # 先初始化新测试库并写入旧 spec_governance、旧 import_review_batches 与一份带 specGovernance 的备份元数据
            self.assertEqual(migrate_mysql.main(['init', '--db-url', db_url]), 0)
            ms = ST.MySqlStorage(ST.resolve_mysql_config(db_url=db_url))
            stale_gov = {
                'mergeRules': [],
                'ignoredDims': {'穿戴|APPLE|Watch Ultra 3': [{'dim': '网络制式', 'cc': 'SA'}]},
                'confirmedModels': {},
            }
            ms.save_spec_governance(stale_gov)
            ms.save_import_review_batches([{'batchId': 'b-stale', 'table': '价格主表'}])
            ms_bid = ms.create_backup(
                ['产品树'], {'产品树': []}, 'mysql-gov-snap', 'tester',
                row_counts={'产品树': 0}, extra_meta={'specGovernance': stale_gov},
            )
            ms_man, _ = ms.load_backup(ms_bid)
            self.assertEqual(ms_man.get('specGovernance'), stale_gov)
            ms.close()

            # 源 CSV 目录没有任何 spec-governance.json 与 import-review-batches.json：csv-to-mysql --force 必须清空 MySQL 旧残留
            self.assertFalse(os.path.exists(os.path.join(self.dir, 'spec-governance.json')))
            rc_in = migrate_mysql.main(['csv-to-mysql', '--data-dir', self.dir, '--db-url', db_url, '--force'])
            self.assertEqual(rc_in, 0)

            ms_check = ST.MySqlStorage(ST.resolve_mysql_config(db_url=db_url), ensure_schema_on_init=False)
            self.assertEqual(ms_check.load_spec_governance(), {'mergeRules': [], 'ignoredDims': {}, 'confirmedModels': {}})
            self.assertEqual(ms_check.load_import_review_batches(), [])
            # 删除 MySQL 中的 spec_governance 键，模拟完全未配置规则的 MySQL 源库
            with ms_check._conn.cursor() as cur:
                cur.execute("DELETE FROM `pl_kv_store` WHERE `k` = 'spec_governance'")
            ms_check._conn.commit()
            ms_check.close()

            # 目标 CSV 目录预埋一份旧 spec-governance.json：mysql-to-csv --force 必须自动清理该残留文件
            ST.CsvStorage(out_dir).save_spec_governance(stale_gov)
            self.assertTrue(os.path.exists(os.path.join(out_dir, 'spec-governance.json')))
            rc_out = migrate_mysql.main(['mysql-to-csv', '--data-dir', out_dir, '--db-url', db_url, '--force'])
            self.assertEqual(rc_out, 0)
            self.assertFalse(os.path.exists(os.path.join(out_dir, 'spec-governance.json')))
            self.assertIsNone(ST.CsvStorage(out_dir).load_spec_governance())
        finally:
            shutil.rmtree(out_dir, ignore_errors=True)
            try:
                params = {k: v for k, v in local_mysql.items() if v is not None}
                conn = pymysql.connect(**params)
                try:
                    with conn.cursor() as cur:
                        cur.execute(f'DROP DATABASE IF EXISTS `{db_name}`')
                    conn.commit()
                finally:
                    conn.close()
            except Exception:
                pass

    def test_r2_p2_1_country_confirm_clears_global_scan_with_clean_single_spec_peer_country(self):
        """[R2-P2-1] 多规格国家已确认独立保留、同型号在另一国家仅有 1 个干净同源规格时，全量扫描不再卡死；但跨国单规格漂移仍须检出。"""
        _, prows = T.load_table(self.dir, '价格主表')
        _, trows = T.load_table(self.dir, '产品树')
        trows.extend([
            tree_row('T0009101', '穿戴', 'HUAWEI', 'Watch Fit 9', 'Watch Fit', '是', '44mm'),
            tree_row('T0009102', '穿戴', 'HUAWEI', 'Watch Fit 9', 'Watch Fit', '是', ''),
        ])
        T.save_table(self.dir, '产品树', T.TABLES['产品树']['columns'], trows)
        # Watch Fit 9：SA 有 ['44mm', '44mm / LTE'] 两档合理独立规格；AE 仅售卖单规格 ['44mm']（AE 单国下不会上榜，也无法单独确认）
        prows.extend([
            _mk_wear_row('P0009101', '2026W48', '2026-11-25', cc='SA', brand='HUAWEI', model='Watch Fit 9', c1='44mm', net='', price='699', rrp='799', trusted='是'),
            _mk_wear_row('P0009102', '2026W48', '2026-11-25', cc='SA', brand='HUAWEI', model='Watch Fit 9', c1='44mm', net='LTE', price='899', rrp='999', trusted='是'),
            _mk_wear_row('P0009103', '2026W48', '2026-11-25', cc='AE', brand='HUAWEI', model='Watch Fit 9', c1='44mm', net='', platform='Amazon.ae', price='689', rrp='789', trusted='是'),
        ])
        T.save_table(self.dir, '价格主表', T.TABLES['价格主表']['columns'], prows)

        st = Store(self.dir)
        # AE 仅有 1 档规格，单国扫描不上榜；SA 与全量扫描上榜
        self.assertEqual(st.spec_fragments_scan(cc='AE', q='Watch Fit 9')['flaggedCount'], 0)
        self.assertEqual(st.spec_fragments_scan(cc='SA', q='Watch Fit 9')['flaggedCount'], 1)
        self.assertEqual(st.spec_fragments_scan(q='Watch Fit 9')['flaggedCount'], 1)

        # 在 SA 确认合理独立保留后：AE 的唯一规格 '44mm' 已包含在 SA 已确认集合中，全量扫描应一并销账
        st.spec_governance_apply(
            {'action': 'confirm_independent', 'industry': '穿戴', 'brand': 'HUAWEI', 'model': 'Watch Fit 9', 'cc': 'SA'},
            operator='admin',
        )
        self.assertEqual(st.spec_fragments_scan(cc='SA', q='Watch Fit 9')['flaggedCount'], 0)
        self.assertEqual(st.spec_fragments_scan(q='Watch Fit 9')['flaggedCount'], 0)

        # 但若另一单规格国家 DE 录入的是未确认过的漂移空规格 '<空>'，全量扫描仍须告警检出跨国规格漂移！
        st.apply(
            '价格主表',
            [(1, {**price_row('', '2026W48', '2026-11-25', 'DE', '穿戴', 'HUAWEI', 'Watch Fit 9', 199, c1='', batch='1'), '采信': '是'})],
            reason='de-drift-blank-spec',
        )
        self.assertEqual(st.spec_fragments_scan(q='Watch Fit 9')['flaggedCount'], 1)


if __name__ == '__main__':
    unittest.main()
