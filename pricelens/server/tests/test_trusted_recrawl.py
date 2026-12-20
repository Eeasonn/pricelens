"""采信机制与补采任务测试（2026-12-02 待办 61）。

① 采信规则不改现状：用 tables.load_table 只读加载真实 server/data/tables（不实例化
   Store——Store 会写 latest-pack.json；只用 pack_builder 的纯函数），对全部
   国家 × SKU × 周 × 渠道组 比较「采信规则」与「原规则」选中的行完全一致
   （当前表里没有任何采信标记，必须一致）。
② 有采信行时选采信行、采信行之间取最低（合成数据、纯函数）。
③ 补采任务：建表 / 生成 / 自动已补录 / 取消（临时目录 Store）。
运行：cd pricelens/server && python3 -X utf8 -m unittest tests.test_trusted_recrawl
"""
import os
import sys
import unittest

SERVER = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, SERVER)

from tests.test_data_service import TempDataTest, fixture_tables, price_row  # noqa: E402

import pack_builder  # noqa: E402
import tables as T  # noqa: E402
from store import Store, WriteRejected  # noqa: E402

REAL_DATA = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'data')


def decode_facts(pack):
    raw = pack['factPackB64'].encode('ascii')
    import base64
    import gzip
    import json
    return json.loads(gzip.decompress(base64.b64decode(raw)))


def fact_cols(tables_rows):
    """纯函数打包 → 解码事实列式包（不写任何文件）"""
    pack = pack_builder.PackBuilder().build(tables_rows)
    f = decode_facts(pack)
    plat_of = {c['channel_id']: c['platform'] for c in pack['dims']['channel']}
    cc_of = {c['channel_id']: c['country_code'] for c in pack['dims']['channel']}
    return f, plat_of, cc_of


def pick_row(cols, idxs, trusted_filter):
    """渠道组内取最低价行（原规则 / 采信规则的共同骨架）：裸机优先、价格缺采（None）跳过。
    trusted_filter = True 时只允许采信行（tr == 1）参与。返回 (行下标, 价格) 或 None。"""
    best = None
    best_bundle = None
    for i in idxs:
        if trusted_filter and cols['tr'][i] != 1:
            continue
        p = cols['p'][i]
        if p is None or p <= 0:
            continue
        if cols['b'][i] == 1:
            if best_bundle is None or p < best_bundle[1]:
                best_bundle = (i, p)
        elif best is None or p < best[1]:
            best = (i, p)
    return best if best is not None else best_bundle


def select_by_trusted_rule(cols, idxs):
    """采信规则（前端 aggregate.minPriceOfRows 的唯一新规则）：候选里有采信行时只在采信行里取最低"""
    trusted_only = any(cols['tr'][i] == 1 for i in idxs)
    return pick_row(cols, idxs, trusted_only)


def channel_groups(f, plat_of, cc_of):
    """全部 周 × SKU × 国家 × 渠道组（每个平台一组 + 该国全部渠道一组）"""
    groups = {}
    n = len(f['cols']['w'])
    for i in range(n):
        ch = f['channels'][f['cols']['h'][i]]
        key = (f['weeks'][f['cols']['w'][i]], f['skus'][f['cols']['s'][i]], cc_of[ch], plat_of[ch])
        groups.setdefault(key, []).append(i)
        all_key = (f['weeks'][f['cols']['w'][i]], f['skus'][f['cols']['s'][i]], cc_of[ch], '（全部渠道）')
        groups.setdefault(all_key, []).append(i)
    return groups


class TrustedRuleRealDataTest(unittest.TestCase):
    """采信规则真实数据校验（真实 server/data，只读；无 Store 实例化）"""

    @unittest.skipUnless(os.path.exists(os.path.join(REAL_DATA, 'tables', '价格主表.csv')), '本机没有 server/data/tables')
    def test_trusted_rule_equals_legacy_on_all_groups(self):
        tables_rows = {t: T.load_table(REAL_DATA, t)[1] for t in T.TABLES}
        f, plat_of, cc_of = fact_cols(tables_rows)
        self.assertGreater(len(f['cols']['w']), 0)
        self.assertIn('tr', f['cols'], '事实包含 tr 列')
        n = len(f['cols']['w'])
        self.assertEqual(len(f['cols']['tr']), n)
        self.assertTrue(all(x in (0, 1) for x in f['cols']['tr']))
        trusted_groups = 0
        untrusted_groups = 0
        for key, idxs in channel_groups(f, plat_of, cc_of).items():
            if any(f['cols']['tr'][i] == 1 for i in idxs):
                res = select_by_trusted_rule(f['cols'], idxs)
                self.assertEqual(res, pick_row(f['cols'], idxs, True), key)
                if res is not None:
                    self.assertEqual(f['cols']['tr'][res[0]], 1, key)
                trusted_groups += 1
            else:
                self.assertEqual(select_by_trusted_rule(f['cols'], idxs), pick_row(f['cols'], idxs, False), key)
                untrusted_groups += 1
        self.assertGreater(untrusted_groups, 0)


class TrustedRuleSyntheticTest(unittest.TestCase):
    """有采信行时选采信行；采信行之间取最低（合成数据，纯 pack_builder）"""

    def setUp(self):
        self.rows = fixture_tables()
        # 找一组基准行（SA / Amazon / HUAWEI Pura 80 / 12+256GB）共 3 周
        base = [r for r in self.rows['价格主表'] if r['品牌'] == 'HUAWEI' and r['型号'] == 'Pura 80'
                and r['配置1'] == '12+256GB' and r['平台'] == 'Amazon']
        self.assertEqual(len(base), 3)
        self.base = base

    def group_ids(self, f, plat_of, cc_of):
        groups = channel_groups(f, plat_of, cc_of)
        wk = self.base[0]['周'].replace('W', '')
        sku = next(s for s in f['skus'] if 'pura-80' in s and '12-256gb' in s)
        return groups[(wk, sku, 'SA', 'Amazon')]

    def version_rows(self, *specs):
        """同一周的同组补几个「版本」行：(价格, 版本号, 采信)"""
        out = []
        for i, (price, batch, trust) in enumerate(specs):
            r = price_row(f'P000009{i + 1}', self.base[0]['周'], self.base[0]['采集日期'], 'SA', '手机',
                          'HUAWEI', 'Pura 80', price, c1='12+256GB', platform='Amazon', batch=str(batch))
            r['采信'] = trust
            out.append(r)
        return out

    def build(self, extra_rows):
        tables = {**self.rows, '价格主表': list(self.rows['价格主表']) + list(extra_rows)}
        f, plat_of, cc_of = fact_cols(tables)
        return f, self.group_ids(f, plat_of, cc_of)

    def test_trusted_row_wins_even_when_priced_higher(self):
        # 同周同组两个版本：v1 = 3000（未采信）、v2 = 3600（采信）——采信行更贵也选它
        f, idxs = self.build(self.version_rows((3600, 2, '是')))
        hit = select_by_trusted_rule(f['cols'], idxs)
        self.assertIsNotNone(hit)
        self.assertEqual(f['cols']['tr'][hit[0]], 1, '有采信行时只在采信行里取')
        self.assertEqual(hit[1], 3600.0, '采信行价格更高也选它')
        legacy = pick_row(f['cols'], idxs, False)
        self.assertEqual(legacy[1], 3000.0, '原规则仍取最低价行（证明规则只在有采信行时改变行为）')

    def test_lowest_among_trusted_rows(self):
        """同组两个版本都采信：取采信行里的最低价"""
        f, idxs = self.build(self.version_rows((3600, 2, '是'), (3400, 3, '是')))
        hit = select_by_trusted_rule(f['cols'], idxs)
        self.assertIsNotNone(hit)
        self.assertEqual(f['cols']['tr'][hit[0]], 1)
        self.assertEqual(hit[1], 3400.0, '两条采信行之间取最低')

    def test_untrusted_rows_untouched_when_no_trusted(self):
        f, plat_of, cc_of = fact_cols(self.rows)
        idxs = self.group_ids(f, plat_of, cc_of)
        self.assertTrue(all(f['cols']['tr'][i] == 0 for i in idxs))
        self.assertEqual(select_by_trusted_rule(f['cols'], idxs), pick_row(f['cols'], idxs, False))


class TrustedColumnIOTest(TempDataTest):
    """「采信」列读写：旧格式文件补空、模板带上、校验拦非法值"""

    def test_old_format_file_loads_with_empty_trust(self):
        # 把价格主表写回「没有采信列」的旧格式文件
        path = T.table_path(self.dir, '价格主表')
        columns, rows = T.read_table(path)
        old_columns = [c for c in columns if c != '采信']
        T.write_table(path, old_columns, rows)
        read_columns, _ = T.read_table(path)
        self.assertNotIn('采信', read_columns, '前置：旧格式文件没有「采信」列')
        schema, fixed = T.load_table(self.dir, '价格主表')
        self.assertIn('采信', schema)
        self.assertTrue(all(r['采信'] == '' for r in fixed), '缺列补空')
        # 写回即升级为新表头
        T.save_table(self.dir, '价格主表', schema, fixed)
        columns2, _ = T.read_table(path)
        self.assertEqual(columns2.index('采信'), columns2.index('版本说明') + 1, '「采信」在「版本说明」之后')

    def test_template_and_validation(self):
        store = Store(self.dir)
        cols = store.template_columns('价格主表')
        self.assertIn('采信', cols)
        bad = price_row('', '2026W49', '2026-12-02', 'SA', '手机', 'HUAWEI', 'Pura 80', 3000, c1='12+256GB')
        bad['采信'] = '不'
        results = store.validate('价格主表', [(2, bad)])
        self.assertEqual(results[0]['status'], 'error')
        self.assertTrue(any('采信应为空或「是」' in x for x in results[0]['reasons']))
        ok = price_row('', '2026W49', '2026-12-02', 'SA', '手机', 'HUAWEI', 'Pura 80', 3000, c1='12+256GB')
        ok['采信'] = '是'
        results = store.validate('价格主表', [(2, ok)])
        self.assertEqual(results[0]['status'], 'new')

    def test_trust_column_survives_apply_and_pack(self):
        store = Store(self.dir)
        _, rows = T.load_table(self.dir, '价格主表')
        target = next(r for r in rows if r['品牌'] == 'HUAWEI' and r['型号'] == 'Pura 80' and r['配置1'] == '12+256GB')
        out = store.apply('价格主表', [(1, {**target, '采信': '是'})], reason='测试-采信')
        self.assertEqual(out['summary']['update'], 1)
        saved = {r['行ID']: r for r in store.tables['价格主表']}[target['行ID']]
        self.assertEqual(saved['采信'], '是')
        f, _, _ = fact_cols({t: store.tables[t] for t in T.TABLES})
        rid_num = int(target['行ID'][1:])
        i = f['cols']['rid'].index(rid_num)
        self.assertEqual(f['cols']['tr'][i], 1, '数据包事实行带 tr=1')


class RecrawlTaskTest(TempDataTest):
    """补采任务：建表 / 生成 / 自动已补录 / 取消（任务与匹配行都用 2026W49，避开 fixture 已占用的键）"""

    TASK = {c: '' for c in T.TABLES['补采任务']['columns']}

    def setUp(self):
        super().setUp()
        path = T.table_path(self.dir, '补采任务')
        if os.path.exists(path):
            os.remove(path)  # fixture 不带这张表，从「建表」语义开始

    def task_row(self, **kw):
        r = dict(self.TASK)
        r.update({'创建时间': '2026-12-02 10:00:00', '国家编码': 'SA', '国家名': '沙特', '产业': '手机', '品牌': 'HUAWEI',
                  '型号': 'Pura 80', '配置1': '12+256GB', '平台': 'Amazon', '周': '2026W49',
                  '原因': '该周价格缺失', '状态': '待补采'})
        r.update(kw)
        return r

    def matching_price_row(self):
        return price_row('', '2026W49', '2026-12-02', 'SA', '手机', 'HUAWEI', 'Pura 80', 3000, c1='12+256GB')

    def test_table_created_and_listed(self):
        self.assertFalse(os.path.exists(T.table_path(self.dir, '补采任务')), '前置：旧数据目录没有这张表')
        store = Store(self.dir)
        schema = {s['name']: s for s in store.schema()}
        self.assertIn('补采任务', schema)
        self.assertEqual(schema['补采任务']['prefix'], 'R')
        # 「补采任务」不在 PACK_TABLES：打包纯函数照常工作，不产出任何部件
        pack_with = pack_builder.PackBuilder().build({t: store.tables[t] for t in pack_builder.PACK_TABLES})
        self.assertIn('factPackB64', pack_with)
        # 写入后表文件落盘
        out = store.apply('补采任务', [(1, self.task_row())], reason='测试-建表')
        self.assertEqual(out['summary']['new'], 1)
        self.assertTrue(os.path.exists(T.table_path(self.dir, '补采任务')))
        self.assertTrue(store.tables['补采任务'][0]['行ID'].startswith('R'))

    def test_new_price_row_marks_task_done(self):
        store = Store(self.dir)
        store.apply('补采任务', [(1, self.task_row())], reason='测试-生成')
        self.assertEqual(store.tables['补采任务'][0]['状态'], '待补采')
        # 不匹配的新价格行（不同周 / 不同型号）：任务保持待补采
        other = price_row('', '2026W49', '2026-12-02', 'SA', '手机', 'HUAWEI', 'Mate 70', 4500, c1='12+512GB')
        store.apply('价格主表', [(1, other)], reason='测试-不匹配')
        self.assertEqual({r['状态'] for r in store.tables['补采任务']}, {'待补采'})
        # 匹配的新价格行：自动置为已补录并关联价格行
        before_ids = {r['行ID'] for r in store.tables['价格主表']}
        out2 = store.apply('价格主表', [(1, self.matching_price_row())], reason='测试-补录')
        self.assertEqual(out2['summary']['new'], 1)
        new_rows = [r for r in store.tables['价格主表'] if r['行ID'] not in before_ids]
        self.assertEqual(len(new_rows), 1)
        task = store.tables['补采任务'][0]
        self.assertEqual(task['状态'], '已补录')
        self.assertEqual(task['关联行ID'], new_rows[0]['行ID'])
        # 备份里带上补采任务表
        self.assertIn('补采任务', next(b for b in store.backups() if b['id'] == out2['backupId'])['tables'])

    def test_only_exact_second_url_finishes_second_task(self):
        store = Store(self.dir)
        first = store.tables['链接运营表'][0]
        second = dict(first, 行ID='', 链接='https://example.com/second', 链接序号='2')
        with self.assertRaises(WriteRejected):
            store.apply('链接运营表', [(1, second)])
        # 只读重放迁移前的补采证据，价格写入不能把多地址恢复成未来清单。
        store.independent_links = True
        store.tables['链接运营表'].append(dict(second, 行ID='L0987654'))
        store.apply('补采任务', [(1, self.task_row()), (2, self.task_row(链接序号='2'))])
        price = dict(self.matching_price_row(), 链接=second['链接'])
        result = store.apply('价格主表', [(1, price)])
        by_no = {r['链接序号']: r for r in store.tables['补采任务']}
        self.assertEqual(by_no['']['状态'], '待补采')
        self.assertEqual(by_no['2']['状态'], '已补录')
        self.assertTrue(by_no['2']['关联行ID'].startswith('P'))
        self.assertIn('补采任务', next(b for b in store.backups() if b['id'] == result['backupId'])['tables'])
        store.restore(result['backupId'])
        self.assertEqual({r['状态'] for r in store.tables['补采任务']}, {'待补采'})

    def test_multi_url_without_exact_evidence_cannot_finish_first_task(self):
        store = Store(self.dir)
        first = store.tables['链接运营表'][0]
        second = dict(first, 行ID='', 链接='https://example.com/second', 链接序号='2')
        with self.assertRaises(WriteRejected):
            store.apply('链接运营表', [(1, second)])
        # 只读重放迁移前的补采证据，价格写入不能把多地址恢复成未来清单。
        store.independent_links = True
        store.tables['链接运营表'].append(dict(second, 行ID='L0987654'))
        store.apply('补采任务', [(1, self.task_row())])
        store.apply('价格主表', [(1, self.matching_price_row())])
        self.assertEqual(store.tables['补采任务'][0]['状态'], '待补采')

    def test_price_commit_does_not_finish_existing_unrelated_recrawls(self):
        store = Store(self.dir)
        store.commit_raw_to_display(mode='replace')
        store.apply('补采任务', [(1, self.task_row(周='2026W46'))])
        store.apply('价格主表', [(1, self.matching_price_row())])
        self.assertEqual(store.tables['补采任务'][0]['状态'], '待补采')
        result = store.commit_raw_to_display(mode='upsert')
        self.assertTrue(result['changed'])
        self.assertEqual(store.tables['补采任务'][0]['状态'], '待补采')
        self.assertNotIn('补采任务', next(b for b in store.backups() if b['id'] == result['backupId'])['tables'])

    def test_cancelled_task_stays_cancelled(self):
        store = Store(self.dir)
        store.apply('补采任务', [(1, self.task_row())], reason='测试-生成')
        task = store.tables['补采任务'][0]
        store.apply('补采任务', [(1, {**task, '状态': '已取消'})], reason='测试-取消')
        self.assertEqual(store.tables['补采任务'][0]['状态'], '已取消')
        store.apply('价格主表', [(1, self.matching_price_row())], reason='测试-补录')
        self.assertEqual(store.tables['补采任务'][0]['状态'], '已取消', '已取消的任务不会被自动补录复活')

    def test_bad_status_rejected(self):
        store = Store(self.dir)
        bad = self.task_row(**{'状态': '暂停'})
        with self.assertRaises(Exception):
            store.apply('补采任务', [(1, bad)], reason='测试-非法状态')


if __name__ == '__main__':
    unittest.main()
