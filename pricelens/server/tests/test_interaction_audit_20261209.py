"""2026-12-09 跨端交互与双模持久化审计回归测试（P0-2 / P0-3 / P1-13 / P1-16 / P1-17 / P2-5）：
1. P0-2：CSV 0->N 建表写前备份空表头可完整回退、恢复价格主表自动重同步链接运营表、restore(also_publish=True/False) 与空 body 兼容；
2. P0-3 & P1-13：慢预览期间并发写入不倒退 tablesVersion（stalePreview=True）、compare 缓存版本校验与 lines 精确按行查询、
   clear_raw_aliases 同步清理 compare LRU 与磁盘 .json.gz、export_raw_clean 校验 decisionsCanon 并在跳过重复优胜行时与 apply_raw_clean 完全一致、
   异步 apply-job 审计日志记录与 VersionConflict.currentVersion、sync_links 立即重打包刷新 meta.counts；
3. P1-16 & P2-5：纯 ASCII 规格碰撞（Core Ultra 7 vs Core Ultra 7+）确定性短哈希消歧、_link_unit_key 省略产业防空白产业人工链接撞键、
   国家默认平台格式校验与国家/产品树外键引用完整性拦截、跨产业同名型号参考价与清洁检查分组隔离；
4. P1-17：Auth.session 非阻塞锁外刷新 + 存储锁繁忙/瞬时故障容错 + 跨进程改密 pwHash 即时吊销、
   12 张表全列长边界对齐 MYSQL_TABLE_MAP、行ID 归一化内存/磁盘/MySQL 一致性、
   import_offer_cli datatool 模式不越权物化看板、migrate_mysql 双向迁移看板发布层及 --force 清理过期发布层。
"""
import argparse
import base64
import csv
import io
import json
import os
import shutil
import sys
import tempfile
import threading
import time
import unittest
import urllib.parse
from contextlib import redirect_stdout
from unittest import mock

HERE = os.path.dirname(os.path.abspath(__file__))
SERVER = os.path.dirname(HERE)
if HERE not in sys.path:
    sys.path.insert(0, HERE)
if SERVER not in sys.path:
    sys.path.insert(0, SERVER)

import auth as A  # noqa: E402
import dashboard_publish  # noqa: E402
import import_offer_cli  # noqa: E402
import migrate_mysql  # noqa: E402
import pack_builder  # noqa: E402
import raw_cleaner  # noqa: E402
import storage as ST  # noqa: E402
import tables as T  # noqa: E402
import validate as V  # noqa: E402
from store import Store, WriteRejected  # noqa: E402
from test_audit_20261204_http import LoopbackServer  # noqa: E402
from test_data_service import PRICE_COLS, TempDataTest, price_row, tree_row, write_fixture  # noqa: E402
from test_raw_cleaner import RAW_BILINGUAL_COLS, _make_multisheet_xlsx, _raw_row  # noqa: E402


class _InMemoryMySqlFake:
    """进程内模拟 MySqlStorage，完整实现工作表 + 运行态 + 10 张洁净看板表与发布元数据接口。"""
    mode = 'mysql'

    def __init__(self, cfg, data_dir=None, ensure_schema_on_init=True, dashboard_only=False):
        self.config = dict(cfg or {'host': '127.0.0.1', 'port': 3306, 'user': 'root', 'password': '', 'database': 'pl_test'})
        self.data_dir = data_dir
        self._lock = threading.RLock()
        self._dashboard_only = bool(dashboard_only)
        self._tables = {t: [] for t in T.TABLES}
        self._dash_tables = {t: [] for t in T.DASHBOARD_TABLES}
        self._dash_meta = None
        self._accounts = []
        self._clean_cfg = None
        self._clean_log = []
        self._aliases = None
        self._batches = []
        self._events = []
        self.cleared_dashboard_calls = 0

    @property
    def target_label(self):
        return ST.public_target(self.config)

    @property
    def masked_url(self):
        return ST.mask_db_url(self.config)

    def ensure_database(self):
        pass

    def ensure_schema(self):
        pass

    def ensure_dashboard_schema(self):
        pass

    def ensure_ready(self):
        pass

    def close(self):
        pass

    def load_table(self, table):
        cols = list(T.TABLES[table]['columns'])
        return cols, [dict(r) for r in self._tables.get(table, ())]

    def commit_tables(self, staged, prev_tables=None):
        for name, payload in staged.items():
            if isinstance(payload, bytes):
                _, rows = ST._decode_csv_bytes_to_rows(name, payload)
            else:
                rows = list(payload[1])
            norm = ST.normalize_table_row_ids(name, rows)
            if not isinstance(payload, bytes) and isinstance(payload[1], list):
                payload[1][:] = [dict(r) for r in norm]
            self._tables[name] = [dict(r) for r in norm]

    def commit_dashboard_tables(self, dashboard_tables, manifest):
        for name in T.DASHBOARD_TABLES:
            self._dash_tables[name] = [dict(r) for r in (dashboard_tables or {}).get(name, ())]
        self._dash_meta = dict(manifest) if isinstance(manifest, dict) else None

    def clear_dashboard_tables(self):
        self.cleared_dashboard_calls += 1
        for name in T.DASHBOARD_TABLES:
            self._dash_tables[name] = []
        self._dash_meta = None

    def load_dashboard_publish_meta(self):
        return dict(self._dash_meta) if isinstance(self._dash_meta, dict) else None

    def load_dashboard_tables(self):
        return {name: [dict(r) for r in self._dash_tables.get(name, ())] for name in T.DASHBOARD_TABLES}

    def has_accounts(self):
        return bool(self._accounts)

    def load_accounts(self, strict=False):
        return [dict(a) for a in self._accounts]

    def save_accounts(self, accounts):
        self._accounts = [dict(a) for a in (accounts or ())]

    def load_clean_config(self):
        return dict(self._clean_cfg) if isinstance(self._clean_cfg, dict) else None

    def save_clean_config(self, cfg):
        self._clean_cfg = dict(cfg)

    def load_clean_log(self):
        return [dict(x) for x in self._clean_log]

    def replace_clean_log(self, entries):
        self._clean_log = [dict(x) for x in (entries or ())]

    def load_raw_aliases(self):
        return dict(self._aliases) if isinstance(self._aliases, dict) else None

    def save_raw_aliases(self, cur):
        self._aliases = dict(cur)

    def load_import_review_batches(self):
        return [dict(x) for x in self._batches]

    def save_import_review_batches(self, items):
        self._batches = [dict(x) for x in (items or ())]

    def load_analytics_events(self):
        return [dict(x) for x in self._events]

    def replace_analytics_events(self, events):
        self._events = [dict(x) for x in (events or ())]


class InteractionAuditUnitTest(TempDataTest):
    def test_p0_2_csv_zero_to_n_backup_and_restore_link_resync_and_also_publish(self):
        # 1) 删除磁盘上的「国家产业默认呈现.csv」，模拟首次从无文件 (0) -> 写入 1 行 (N)
        pres_path = T.table_path(self.dir, '国家产业默认呈现')
        if os.path.exists(pres_path):
            os.remove(pres_path)
        self.assertFalse(os.path.exists(pres_path))

        store = Store(self.dir)
        self.assertEqual(store.tables['国家产业默认呈现'], [])
        out0 = store.apply(
            '国家产业默认呈现',
            [(1, {'国家编码': 'SA', '产业': '手机', '组序': '1', '主品牌': 'HUAWEI', '主型号': 'Pura 80', '主配置1': '12+256GB'})],
            reason='首次新建默认呈现',
            operator='admin',
        )
        bid0 = out0['backupId']
        self.assertEqual(len(store.tables['国家产业默认呈现']), 1)

        b_manifest_path = os.path.join(self.dir, 'backups', bid0, 'manifest.json')
        b_csv_path = os.path.join(self.dir, 'backups', bid0, '国家产业默认呈现.csv')
        self.assertTrue(os.path.isfile(b_csv_path))
        with open(b_manifest_path, encoding='utf-8') as f:
            b_manifest = json.load(f)
        self.assertEqual(b_manifest['tables']['国家产业默认呈现'], 0)
        with open(b_csv_path, 'rb') as f:
            raw_b = f.read()
        self.assertTrue(raw_b.startswith(b'\xef\xbb\xbf'))
        b_cols, b_rows = T.read_table(b_csv_path)
        self.assertEqual((b_cols, b_rows), (T.TABLES['国家产业默认呈现']['columns'], []))

        # 回退到 0 行，不应抛「该备份里没有可恢复的数据表」或残留新建行
        res_undo = store.restore(bid0, operator='admin')
        self.assertEqual(store.tables['国家产业默认呈现'], [])
        self.assertFalse(res_undo['alsoPublished'])

        # 2) 备份仅含 价格主表（未含 链接运营表）时，恢复旧 价格主表 自动重算并清理孤儿自动链接，同时保留人工链接
        only_price_bid = store.storage.create_backup(['价格主表'], store.tables, '仅价格主表快照', 'admin')
        row_with_link = price_row('', '2026W48', '2026-11-26', 'SA', '手机', 'HUAWEI', 'Mate 70', 4400, c1='12+512GB', batch='5')
        row_with_link['链接'] = 'https://example.com/mate70-auto'
        store.apply('价格主表', [(1, row_with_link)], reason='新增带链接价格行', operator='admin')
        self.assertTrue(any(r['链接'] == 'https://example.com/mate70-auto' and r['链接来源'] == '自动' for r in store.tables['链接运营表']))
        store.publish_dashboard(operator='admin')
        self.assertFalse(store.has_unpublished_changes())

        # 先默认 also_publish=False 恢复：工作层与链接运营表回退，但发布层未变 -> hasUnpublishedChanges=True
        r_work_only = store.restore(only_price_bid, also_publish=False, operator='admin')
        self.assertIn('价格主表', r_work_only['restored'])
        self.assertIn('链接运营表', r_work_only['restored'])
        self.assertFalse(any(r['链接'] == 'https://example.com/mate70-auto' for r in store.tables['链接运营表']))
        self.assertTrue(any(r['链接来源'] == '人工' for r in store.tables['链接运营表']))
        self.assertFalse(r_work_only['alsoPublished'])
        self.assertTrue(r_work_only['hasUnpublishedChanges'])

        # 再传 also_publish=True 恢复（从 preRestoreBackupId 恢复回带链接状态并同步发布到看板层）
        r_with_pub = store.restore(r_work_only['preRestoreBackupId'], also_publish=True, operator='admin')
        self.assertTrue(r_with_pub['alsoPublished'])
        self.assertFalse(r_with_pub['hasUnpublishedChanges'])
        pub_cols, pub_rows = T.load_table(os.path.join(self.dir, 'dashboard'), T.DASHBOARD_PRICE_TABLE)
        self.assertIn('采集日期', pub_cols)
        self.assertTrue(any(r['型号'] == 'Mate 70' and r['链接'] == 'https://example.com/mate70-auto' for r in pub_rows))

    def test_p0_3_and_p1_13_preview_version_compare_lines_export_decisions_and_sync_links(self):
        store = Store(self.dir)
        # 构造 115 行原始全量表（第 2、3 行同业务键不同价测试 duplicate winner；第 112 行位于前 100 行样本之外测试 lines 查询）
        raw_rows = [
            _raw_row(
                week='2026W49', date='2026-12-01', country='沙特', ccy='SAR', fx='3.75',
                ind='Smartphone', brand='HUAWEI', model='Pura 80', spec='12+256GB',
                platform='Amazon', store='DupShop', price='2910', rrp='3500',
            ),
            _raw_row(
                week='2026W49', date='2026-12-01', country='沙特', ccy='SAR', fx='3.75',
                ind='Smartphone', brand='HUAWEI', model='Pura 80', spec='12+256GB',
                platform='Amazon', store='DupShop', price='3090', rrp='3500',
            ),
        ]
        for idx in range(1, 114):
            raw_rows.append(_raw_row(
                week='2026W49', date='2026-12-01', country='沙特', ccy='SAR', fx='3.75',
                ind='Smartphone', brand='HUAWEI', model='Mate 70', spec='12+512GB',
                platform='Amazon', store=f'Shop-{idx:03d}', price=str(4000 + idx), rrp='4999',
            ))
        xlsx_bytes = _make_multisheet_xlsx([('全量数据', RAW_BILINGUAL_COLS, raw_rows)])

        # 1) 慢预览期间发生并发写入（V1 -> V2）：preview 返回最新 V2 + stalePreview=True，绝不把客户端版本倒退回 V1
        ver_v1 = store.tables_version()
        intervened = {'done': False, 'ver_v2': None}

        def _intervene_cb(stage, frac, msg):
            if stage == 'validate' and not intervened['done']:
                intervened['done'] = True
                store.apply(
                    '大促表',
                    [(1, {'国家': 'SA', '促销名': '并发穿插大促', '开始': '2026-12-10', '结束': '2026-12-12', '关联平台': ''})],
                    reason='模拟慢预览期间并发改表',
                )
                intervened['ver_v2'] = store.tables_version()

        stale_res = store.preview_raw_upload(xlsx_bytes, {'duplicatePolicy': 'last', 'weekBasis': 'crawl'}, progress_cb=_intervene_cb)
        self.assertTrue(intervened['done'])
        self.assertNotEqual(ver_v1, intervened['ver_v2'])
        self.assertTrue(stale_res['stalePreview'])
        self.assertEqual(stale_res['tablesVersion'], intervened['ver_v2'])

        # 2) 正常无并发干扰预览：stalePreview=False；lines 参数可精确跨过前 100 行取第 112 行与第 2 行
        fresh_res = store.preview_raw_upload(xlsx_bytes, {'duplicatePolicy': 'last', 'weekBasis': 'crawl'})
        self.assertFalse(fresh_res['stalePreview'])
        ck = fresh_res['cacheKey']
        self.assertEqual(len(fresh_res['comparisonSample']), 100)

        picked_lines = store.query_raw_clean_compare(ck, lines=[2, 112])
        self.assertEqual(picked_lines['total'], 2)
        self.assertEqual({it['line'] for it in picked_lines['items']}, {2, 112})

        # 3) export_raw_clean 校验 decisionsCanon：跳过重复键中的优胜行（第 3 行，3090）后，第 2 行（2910）必须晋升为保留行，与 apply_raw_clean 100% 一致
        dec_skip_winner = {
            'duplicatePolicy': 'last',
            'weekBasis': 'crawl',
            'updateMode': 'incremental',
            'cacheKey': ck,
            'uploadKey': fresh_res['uploadKey'],
            'skipLines': [3],
        }
        exp_csv_bytes, _ = store.export_raw_clean(None, dec_skip_winner, kind='cleaned', fmt='csv', cache_key=ck)
        exp_rows = list(csv.DictReader(io.StringIO(exp_csv_bytes.decode('utf-8-sig'))))
        dup_shop_exp = [r for r in exp_rows if r['店铺'] == 'DupShop']
        self.assertEqual(len(dup_shop_exp), 1)
        self.assertEqual(dup_shop_exp[0]['平台成交价'], '2910')

        # 修改 duplicatePolicy='first'（不传 skipLines）同样不可误命中旧 last 缓存
        exp_first_bytes, _ = store.export_raw_clean(
            None,
            {'duplicatePolicy': 'first', 'weekBasis': 'crawl', 'cacheKey': ck},
            kind='cleaned',
            fmt='csv',
            cache_key=ck,
        )
        exp_first_rows = list(csv.DictReader(io.StringIO(exp_first_bytes.decode('utf-8-sig'))))
        dup_first = [r for r in exp_first_rows if r['店铺'] == 'DupShop']
        self.assertEqual(len(dup_first), 1)
        self.assertEqual(dup_first[0]['平台成交价'], '2910')

        # 实际执行 apply_raw_clean(dec_skip_winner)，入库行数与价格和 export_raw_clean 完全一致
        before_cnt = len(store.tables['价格主表'])
        apply_out = store.apply_raw_clean(None, dec_skip_winner, mode='upsert', operator='admin')
        self.assertFalse(apply_out['reusedPreview'])
        self.assertEqual(len(store.tables['价格主表']) - before_cnt, len(exp_rows))
        saved_dup = [r for r in store.tables['价格主表'] if r['店铺'] == 'DupShop']
        self.assertEqual(len(saved_dup), 1)
        self.assertEqual(saved_dup[0]['平台成交价'], '2910')

        # 4) 表写入后旧 compare 缓存 ck 已失效（禁止返回旧 V1 校验结果）
        with self.assertRaises(KeyError):
            store.query_raw_clean_compare(ck)

        # 5) clear_raw_aliases 清空 _compare_lru 及 raw_cache_dir 下的 .json.gz
        prev_after = store.preview_raw_upload(xlsx_bytes, {'duplicatePolicy': 'last'})
        ck_after = prev_after['cacheKey']
        self.assertTrue(any(fn.endswith('.json.gz') for fn in os.listdir(store.raw_cache_dir)))
        store.clear_raw_aliases()
        self.assertFalse(any(fn.endswith('.json.gz') for fn in os.listdir(store.raw_cache_dir)))
        with self.assertRaises(KeyError):
            store.query_raw_clean_compare(ck_after)

        # 6) sync_links 提交后立即触发 _repack() 更新 meta.counts['链接运营表'] 与 _draft_snap
        p_target = dict(store.tables['价格主表'][0], 链接='https://example.com/new-sync-url')
        store.tables['价格主表'][0] = p_target
        old_link_count = store.pack['meta']['counts']['链接运营表']
        sync_res = store.sync_links(force_reset_manual=True, operator='admin')
        self.assertTrue(sync_res['changed'])
        self.assertEqual(store.pack['meta']['counts']['链接运营表'], len(store.tables['链接运营表']))
        _, draft_bytes, _ = store.pack_snapshot()
        draft_obj = json.loads(draft_bytes.decode('utf-8'))
        self.assertEqual(draft_obj['meta']['counts']['链接运营表'], len(store.tables['链接运营表']))
        self.assertNotEqual(draft_obj['meta']['counts']['链接运营表'], old_link_count - 999)

        # 7) 后台 apply-job 执行中途发生并发写入触发 VersionConflict 时，job 状态准确携带 currentVersion
        ver_before_job = store.tables_version()
        with store._job_sem:
            j_started = store.start_raw_clean_job(
                'apply', xlsx_bytes, {'duplicatePolicy': 'last', 'weekBasis': 'crawl'},
                mode='upsert', operator='admin', expected_version=ver_before_job,
            )
            store.apply('大促表', [(1, {'国家': 'SA', '促销名': '抢跑写入', '开始': '2026-12-15', '结束': '2026-12-16', '关联平台': ''})], reason='抢跑')
            ver_after_race = store.tables_version()
        conflict_job = None
        for _ in range(50):
            js = store.get_raw_clean_job(j_started['jobId'])
            if js and js['status'] in ('done', 'error'):
                conflict_job = js
                break
            time.sleep(0.05)
        self.assertIsNotNone(conflict_job)
        self.assertEqual(conflict_job['status'], 'error')
        self.assertEqual(conflict_job['errorCode'], 'version_conflict')
        self.assertEqual(conflict_job['currentVersion'], ver_after_race)

    def test_p1_16_and_p2_5_ascii_sku_collision_blank_ind_link_fk_guard_and_cross_industry_ref(self):
        store = Store(self.dir)
        # 1) 纯 ASCII 规格碰撞：Core Ultra 7 vs Core Ultra 7+ 确定性短哈希消歧且不依赖行序
        store.apply('产品树', [
            (1, {'产业': 'PC', '品牌': 'HUAWEI', '型号': 'MateBook X Pro', '系列': 'MateBook', '配置1': 'Core Ultra 7', '配置2': '16+1TB'}),
            (2, {'产业': 'PC', '品牌': 'HUAWEI', '型号': 'MateBook X Pro', '系列': 'MateBook', '配置1': 'Core Ultra 7+', '配置2': '16+1TB'}),
        ], reason='新增 PC 双处理器配置')
        pc_a = price_row('', '2026W48', '2026-11-25', 'SA', 'PC', 'HUAWEI', 'MateBook X Pro', 5800, c1='Core Ultra 7', c2='16+1TB', batch='1')
        pc_b = price_row('', '2026W48', '2026-11-25', 'SA', 'PC', 'HUAWEI', 'MateBook X Pro', 6500, c1='Core Ultra 7+', c2='16+1TB', batch='2')
        out_pc = store.apply('价格主表', [(1, pc_b), (2, pc_a)], reason='写入碰撞规格价格')
        self.assertIsNone(out_pc['packError'])
        mb_products = [p for p in store.pack['dims']['product'] if p['model_name'] == 'MateBook X Pro']
        self.assertEqual(len(mb_products), 2)
        sku_ids_rev = [p['sku_id'] for p in mb_products]
        self.assertEqual(len(set(sku_ids_rev)), 2)
        self.assertTrue(any( len(s.split('-')[-1]) == 6 for s in sku_ids_rev ))
        # 颠倒输入顺序重算 build_products_and_facts，产出的 sku_id 集合完全一致
        fwd_rows = [r for r in store.tables['价格主表'] if r['型号'] != 'MateBook X Pro'] + [
            next(r for r in store.tables['价格主表'] if r['配置1'] == 'Core Ultra 7'),
            next(r for r in store.tables['价格主表'] if r['配置1'] == 'Core Ultra 7+'),
        ]
        fwd_out = pack_builder.build_products_and_facts(fwd_rows, pack_builder.Index(store.tables['产品树'], fwd_rows), {})
        sku_ids_fwd = [p['sku_id'] for p in fwd_out['products'] if p['model_name'] == 'MateBook X Pro']
        self.assertEqual(sku_ids_rev, sku_ids_fwd)

        # 2) _link_unit_key 省略产业：链接运营表人工行 产业='' 与价格主表同步后不产生重复键，后续编辑链接运营表不报错
        store.apply('链接运营表', [(1, {
            '国家': 'SA', '产业': '', '平台': 'Amazon', '品牌': 'HUAWEI', '型号': 'Mate 70',
            '配置1': '12+512GB', '链接': 'https://example.com/manual-blank-ind', '链接来源': '人工', '备注': '预填无产业',
        })], reason='人工预填空白产业链接')
        m70_price = dict(
            next(r for r in store.tables['价格主表'] if r['型号'] == 'Mate 70' and r['周'] == '2026W48'),
            链接='https://example.com/auto-m70-w48',
        )
        store.apply('价格主表', [(1, m70_price)], reason='更新 Mate 70 链接触发同步')
        m70_links = [r for r in store.tables['链接运营表'] if r['国家'] == 'SA' and r['型号'] == 'Mate 70' and r['配置1'] == '12+512GB']
        self.assertEqual(len(m70_links), 1)
        self.assertEqual(m70_links[0]['链接'], 'https://example.com/manual-blank-ind')
        # 后续再编辑链接运营表其它行不应触发任何撞键拒绝
        l1 = dict(store.tables['链接运营表'][0], 备注='后续正常编辑')
        store.apply('链接运营表', [(1, l1)], reason='验证无重复键')

        # 3) 国家默认平台格式校验 + 国家默认平台 / 产品树 外键引用完整性保护
        cats = V.build_catalogs(store.tables)
        bad_cc = V.validate_simple_row('国家默认平台', {'国家编码': 'sa1', '国家名': '', '币种': '', '默认平台': ''}, 2, cats, {}, {})
        self.assertEqual(bad_cc['status'], 'error')
        self.assertTrue(any('国家编码' in r for r in bad_cc['reasons']))
        self.assertTrue(any('国家名' in r for r in bad_cc['reasons']))
        self.assertTrue(any('默认平台' in r for r in bad_cc['reasons']))
        self.assertTrue(any('币种' in r for r in bad_cc['reasons']))
        ok_cc = V.validate_simple_row('国家默认平台', {'国家编码': 'QA', '国家名': '卡塔尔', '默认平台': 'Jarir'}, 3, cats, {}, {})
        self.assertEqual(ok_cc['status'], 'new')

        de_row = next(r for r in store.tables['国家默认平台'] if r['国家编码'] == 'DE')
        with self.assertRaises(WriteRejected) as ctx_del_cc:
            store.apply('国家默认平台', [], deletes=[de_row['行ID']], reason='删在用国家')
        self.assertIn('DE', str(ctx_del_cc.exception))
        self.assertIn('3 条', str(ctx_del_cc.exception))

        with self.assertRaises(WriteRejected) as ctx_ren_cc:
            store.apply('国家默认平台', [(1, {**de_row, '国家编码': 'AT'})], reason='改在用国家编码')
        self.assertIn('DE', str(ctx_ren_cc.exception))

        m70_tree = next(r for r in store.tables['产品树'] if r['型号'] == 'Mate 70')
        with self.assertRaises(WriteRejected) as ctx_del_tree:
            store.apply('产品树', [], deletes=[m70_tree['行ID']], reason='删在用型号')
        self.assertIn('HUAWEI Mate 70', str(ctx_del_tree.exception))
        self.assertIn('3 条', str(ctx_del_tree.exception))

        with self.assertRaises(WriteRejected) as ctx_ren_tree:
            store.apply('产品树', [(1, {**m70_tree, '型号': 'Mate 70 Renamed'})], reason='改在用型号名')
        self.assertIn('HUAWEI Mate 70', str(ctx_ren_tree.exception))

        # 4) 跨产业同名型号参考价与 clean_issues 分组隔离（音频 Galaxy S25 $30 不应被手机 Galaxy S25 ~$850 的 5%=$42.5 误判为脏价剔除）
        store.apply('产品树', [
            (1, {'产业': '音频', '品牌': 'SAMSUNG', '型号': 'Galaxy S25', '系列': 'Buds'}),
        ], reason='注册跨产业同名音频型号')
        audio_w47 = price_row('', '2026W47', '2026-11-18', 'SA', '音频', 'SAMSUNG', 'Galaxy S25', 112.5, fx='3.75', ccy='SAR')
        audio_w48 = price_row('', '2026W48', '2026-11-25', 'SA', '音频', 'SAMSUNG', 'Galaxy S25', 225.0, fx='3.75', ccy='SAR')
        store.apply('价格主表', [(1, audio_w47), (2, audio_w48)], reason='写入跨产业同名音频两周价格')
        ref_map = store._model_ref_price_map()
        self.assertGreater(ref_map[('手机', 'SAMSUNG', 'Galaxy S25')], 700)
        self.assertLess(ref_map[('音频', 'SAMSUNG', 'Galaxy S25')], 100)
        issues = store.clean_issues()
        # 音频 $30 -> $60 (+100%) 未被手机参考价误杀，能够正常检出音频自身序列的 mom 环比异常
        self.assertTrue(any(
            iss['kind'] == 'mom' and '112.50 SAR' in iss['detail'] or ('112' in iss['detail'] and '225' in iss['detail'])
            for iss in issues
        ))

    def test_p1_17_auth_nonblocking_validate_lengths_rowid_parity_cli_and_migration(self):
        # 1) Auth.session 非阻塞刷新、瞬时故障保留旧缓存与跨进程改密 pwHash 吊销
        auth_dir = tempfile.mkdtemp(prefix='pl-auth-p117-')
        try:
            csv_st = ST.CsvStorage(auth_dir)
            csv_st._lock = threading.RLock()
            auth1 = A.Auth(auth_dir, storage=csv_st)
            tok_v, info_v = auth1.login('viewer', '123456', ip='127.0.0.1')
            self.assertEqual(info_v['role'], 'viewer')
            self.assertTrue(auth1.sessions[tok_v].get('pwHash'))

            # 模拟缓存过期 + 存储锁被后台大事务占用：session() 不阻塞直接复用非空 _acct_cache
            auth1._acct_ts = 0.0
            lock_held = threading.Event()
            release_lock = threading.Event()

            def _hold_storage_lock():
                with csv_st._lock:
                    lock_held.set()
                    release_lock.wait(timeout=5.0)

            th = threading.Thread(target=_hold_storage_lock, daemon=True)
            th.start()
            self.assertTrue(lock_held.wait(timeout=2.0))
            try:
                t0 = time.monotonic()
                with mock.patch.object(csv_st, 'load_accounts', side_effect=AssertionError('锁忙时不应阻塞调用 load_accounts')):
                    sess_busy = auth1.session(tok_v)
                self.assertLess(time.monotonic() - t0, 0.2)
                self.assertEqual(sess_busy, {'user': 'viewer', 'role': 'viewer'})
            finally:
                release_lock.set()
                th.join(timeout=2.0)

            # 模拟瞬时磁盘/数据库异常：保留既有 _acct_cache，不清空在线会话
            auth1._acct_ts = 0.0
            with mock.patch.object(csv_st, 'load_accounts', side_effect=OSError('transient db timeout')):
                self.assertEqual(auth1.session(tok_v), {'user': 'viewer', 'role': 'viewer'})

            # 本进程本人改密（携带 keep_token）：当前会话继续有效
            tok_e, _ = auth1.login('editor', '123456', ip='127.0.0.1')
            tok_e_other, _ = auth1.login('editor', '123456', ip='127.0.0.1')
            auth1.change_own_password('editor', '123456', 'newpass789', keep_token=tok_e)
            auth1._acct_ts = 0.0
            self.assertEqual(auth1.session(tok_e), {'user': 'editor', 'role': 'operator'})
            self.assertIsNone(auth1.session(tok_e_other))

            # 模拟双进程 MySQL 另一进程（DataTool）重置了 viewer 密码：5s 缓存过期后 Dashboard 会话凭 pwHash 差异立即失效
            auth2 = A.Auth(auth_dir, storage=ST.CsvStorage(auth_dir))
            auth2.update_user('viewer', password='resetPassword1!', actor='admin')
            auth1._acct_ts = 0.0
            self.assertIsNone(auth1.session(tok_v))
        finally:
            shutil.rmtree(auth_dir, ignore_errors=True)

        # 2) 全部 12 张表列宽上限校验（含 价格主表.折扣率 <= 64）
        store = Store(self.dir)
        cats = V.build_catalogs(store.tables)
        p_over_disc = price_row('', '2026W48', '2026-11-25', 'SA', '手机', 'HUAWEI', 'Pura 80', 3000, c1='12+256GB', batch='9')
        p_over_disc['折扣率'] = '0.' + ('9' * 70)
        res_disc = V.validate_price_row(p_over_disc, 2, cats, {}, {})
        self.assertEqual(res_disc['status'], 'error')
        self.assertTrue(any('折扣率' in r and '64' in r for r in res_disc['reasons']))

        sample_over_cases = [
            ('销量表', {'周': '2026W48', '国家': 'SA', '产业': '手机', '品牌': 'B' * 192, '型号': 'M', '销量': '10'}, '品牌', '191'),
            ('对标表', {'国家': 'SA', '主品牌': 'HUAWEI', '主型号': 'Pura 80', '对标次序': '1', '竞品品牌': 'SAMSUNG', '竞品型号': 'M' * 192}, '竞品型号', '191'),
            ('大促表', {'国家': 'SA', '促销名': 'P' * 192, '开始': '2026-11-01', '结束': '2026-11-05'}, '促销名', '191'),
            ('档位阶梯', {'产业': 'I' * 65, '档位': 'A / B', '分界点(美元)': '100'}, '产业', '64'),
            ('时间匹配', {'周': 'W' * 65, '起始日(周一)': '2026-11-09', '结束日(周日)': '2026-11-15', '月': '202611', '季': '2026Q4'}, '周', '64'),
            ('产品树', {'产业': '手机', '品牌': 'HUAWEI', '型号': 'Pura 80', '上一代产品': 'G' * 513}, '上一代产品', '512'),
            ('链接运营表', {'国家': 'SA', '平台': 'P' * 192, '品牌': 'HUAWEI', '型号': 'Pura 80'}, '平台', '191'),
            ('国家默认平台', {'国家编码': 'QA', '国家名': '卡塔尔', '默认平台': 'P' * 192}, '默认平台', '191'),
            ('国家产业默认呈现', {'国家编码': 'SA', '产业': '手机', '组序': '1', '主品牌': 'HUAWEI', '主型号': 'M' * 192}, '主型号', '191'),
            ('对比品牌配置', {'国家编码': 'SA', '产业': '手机', '排序': '1', '品牌': 'B' * 192}, '品牌', '191'),
            ('补采任务', {'创建时间': '2026-12-09', '国家编码': 'SA', '产业': '手机', '品牌': 'HUAWEI', '型号': 'Pura 80',
                      '平台': 'Amazon', '周': '2026W48', '原因': '缺价', '状态': '待补采', '关联行ID': 'R' * 65}, '关联行ID', '64'),
        ]
        for tbl, row_obj, exp_col, exp_cap in sample_over_cases:
            vr = V.validate_simple_row(tbl, row_obj, 2, cats, {}, {})
            self.assertEqual(vr['status'], 'error', tbl)
            self.assertTrue(any(exp_col in r and exp_cap in r for r in vr['reasons']), f'{tbl}: {vr["reasons"]}')

        # 3) 缺失/重复 行ID 在 _commit 前统一归一化，保证 Store.tables 与 MySQL / CSV 一致
        fake_mysql = _InMemoryMySqlFake({'database': 'pl_rowid'})
        for t in T.TABLES:
            fake_mysql._tables[t] = [dict(r) for r in store.tables[t]]
        ms_store = Store(self.dir, storage=fake_mysql, app_mode='datatool')
        dup_promos = [
            {'行ID': 'H0000001', '国家': 'SA', '促销名': 'A', '开始': '2026-11-01', '结束': '2026-11-02', '关联平台': ''},
            {'行ID': 'H0000001', '国家': 'SA', '促销名': 'B', '开始': '2026-11-03', '结束': '2026-11-04', '关联平台': ''},
            {'行ID': '', '国家': 'SA', '促销名': 'C', '开始': '2026-11-05', '结束': '2026-11-06', '关联平台': ''},
        ]
        ms_store._commit({'大促表': (list(T.TABLES['大促表']['columns']), dup_promos)})
        ms_store.tables['大促表'] = dup_promos
        mem_ids = [r['行ID'] for r in ms_store.tables['大促表']]
        db_ids = [r['行ID'] for r in fake_mysql.load_table('大促表')[1]]
        self.assertEqual(mem_ids, ['H0000001', 'H0000002', 'H0000003'])
        self.assertEqual(mem_ids, db_ids)

        # 4) import_offer_cli 使用 app_mode='datatool'：预检/转换/普通导入绝不自动创建 data/dashboard/；--also-publish 显式发布
        cli_root = tempfile.mkdtemp(prefix='pl-cli-p117-')
        try:
            cli_data = os.path.join(cli_root, 'data')
            write_fixture(cli_data)
            self.assertFalse(os.path.exists(os.path.join(cli_data, 'dashboard')))
            xlsx_p = os.path.join(cli_root, 'in.xlsx')
            with open(xlsx_p, 'wb') as f:
                f.write(_make_multisheet_xlsx([('全量数据', RAW_BILINGUAL_COLS, [
                    _raw_row(week='2026W48', date='2026-11-25', country='沙特', ccy='SAR', fx='3.75',
                             ind='Smartphone', brand='HUAWEI', model='Pura 80', spec='12+256GB', platform='Amazon', price='2999'),
                ])]))
            out_csv = os.path.join(cli_root, 'out.csv')
            with redirect_stdout(io.StringIO()):
                self.assertEqual(import_offer_cli.main(['转换', xlsx_p, '--data-dir', cli_data, '-o', out_csv]), 0)
                self.assertEqual(import_offer_cli.main(['预检', xlsx_p, '--data-dir', cli_data, '--mode', 'incremental']), 0)
                self.assertEqual(import_offer_cli.main(['导入', xlsx_p, '--data-dir', cli_data, '--mode', 'incremental', '--port', '65532', '--yes']), 0)
            self.assertFalse(os.path.exists(os.path.join(cli_data, 'dashboard')), '未传 --also-publish 时禁止自动创建 data/dashboard/')

            with redirect_stdout(io.StringIO()):
                self.assertEqual(import_offer_cli.main([
                    '导入', xlsx_p, '--data-dir', cli_data, '--mode', 'incremental', '--port', '65532', '--yes', '--also-publish',
                ]), 0)
            self.assertTrue(os.path.isfile(os.path.join(cli_data, 'dashboard', 'publish-manifest.json')))
            self.assertTrue(os.path.isfile(os.path.join(cli_data, 'dashboard', 'tables', '看板价格表.csv')))
        finally:
            shutil.rmtree(cli_root, ignore_errors=True)

        # 5) migrate_mysql 双向迁移看板发布层（data/dashboard/ <-> pl_dashboard_* + pl_dashboard_publish_meta）及 --force 清空过期发布层
        mig_src = tempfile.mkdtemp(prefix='pl-mig-src-')
        mig_dst = tempfile.mkdtemp(prefix='pl-mig-dst-')
        try:
            write_fixture(mig_src)
            src_store = Store(mig_src, app_mode='full')  # 自动物化 V1 到 mig_src/dashboard/
            pub_v1 = src_store.publish_meta()['publishVersion']
            # 在工作层写入一条未发布草稿（V2），验证迁移保持工作层=V2、看板发布层=V1 不被混同
            src_store.apply('大促表', [(1, {'国家': 'SA', '促销名': '未发布草稿大促', '开始': '2026-12-20', '结束': '2026-12-25', '关联平台': ''})], reason='草稿')
            self.assertTrue(src_store.has_unpublished_changes())

            shared_mysql = _InMemoryMySqlFake({'host': '127.0.0.1', 'port': 3306, 'user': 'root', 'database': 'pl_mig'})
            with mock.patch.object(migrate_mysql, '_require_mysql_config', return_value=shared_mysql.config), \
                 mock.patch.object(migrate_mysql.S, 'MySqlStorage', side_effect=lambda *a, **kw: shared_mysql):
                with redirect_stdout(io.StringIO()):
                    rc_c2m = migrate_mysql.cmd_csv_to_mysql(argparse.Namespace(
                        data_dir=mig_src, db_url='mysql://root@127.0.0.1:3306/pl_mig', env_file=None,
                        no_create_db=True, force=False, no_runtime=False, also_publish=False,
                    ))
                self.assertEqual(rc_c2m, 0)
                self.assertIsNotNone(shared_mysql.load_dashboard_publish_meta())
                self.assertEqual(shared_mysql.load_dashboard_publish_meta()['publishVersion'], pub_v1)
                self.assertGreater(len(shared_mysql.load_dashboard_tables()[T.DASHBOARD_PRICE_TABLE]), 0)

                # MySQL -> CSV 迁移到 mig_dst，验证 data/dashboard/ 与未发布状态完整还原
                with redirect_stdout(io.StringIO()):
                    rc_m2c = migrate_mysql.cmd_mysql_to_csv(argparse.Namespace(
                        data_dir=mig_dst, db_url='mysql://root@127.0.0.1:3306/pl_mig', env_file=None,
                        force=False, no_runtime=False,
                    ))
                self.assertEqual(rc_m2c, 0)
                self.assertTrue(os.path.isfile(os.path.join(mig_dst, 'dashboard', 'publish-manifest.json')))
                dst_check = Store(mig_dst, app_mode='datatool')
                self.assertEqual(dst_check.publish_meta()['publishVersion'], pub_v1)
                self.assertTrue(dst_check.has_unpublished_changes())

                # 若源 CSV 无 data/dashboard/ 且带 --force 执行 csv-to-mysql，必须清空 MySQL 内残留的旧发布层
                shutil.rmtree(os.path.join(mig_src, 'dashboard'), ignore_errors=True)
                with redirect_stdout(io.StringIO()):
                    migrate_mysql.cmd_csv_to_mysql(argparse.Namespace(
                        data_dir=mig_src, db_url='mysql://root@127.0.0.1:3306/pl_mig', env_file=None,
                        no_create_db=True, force=True, no_runtime=False, also_publish=False,
                    ))
                self.assertIsNone(shared_mysql.load_dashboard_publish_meta())
                self.assertEqual(shared_mysql.load_dashboard_tables()[T.DASHBOARD_PRICE_TABLE], [])

                # 若源 MySQL 无发布层且带 --force 执行 mysql-to-csv，必须清空目标 CSV 目录内残留的旧 data/dashboard/
                self.assertTrue(os.path.isdir(os.path.join(mig_dst, 'dashboard')))
                with redirect_stdout(io.StringIO()):
                    migrate_mysql.cmd_mysql_to_csv(argparse.Namespace(
                        data_dir=mig_dst, db_url='mysql://root@127.0.0.1:3306/pl_mig', env_file=None,
                        force=True, no_runtime=False,
                    ))
                self.assertFalse(os.path.exists(os.path.join(mig_dst, 'dashboard', 'publish-manifest.json')))
        finally:
            shutil.rmtree(mig_src, ignore_errors=True)
            shutil.rmtree(mig_dst, ignore_errors=True)


class InteractionAuditHttpTest(LoopbackServer):
    def test_http_restore_also_publish_compare_lines_fk_400_and_apply_job_analytics(self):
        admin_cookie = self.login('root')

        # 1) 外键引用完整性 HTTP 400 校验
        COUNTRY_TBL = urllib.parse.quote('国家默认平台')
        st_c, c_list, _ = self.call('GET', f'/api/tables/{COUNTRY_TBL}', cookie=admin_cookie)
        self.assertEqual(st_c, 200)
        de_rid = next(r['行ID'] for r in c_list['rows'] if r['国家编码'] == 'DE')
        st_del, err_del, _ = self.call('POST', f'/api/tables/{COUNTRY_TBL}/rows', {'deletes': [de_rid]}, cookie=admin_cookie)
        self.assertEqual(st_del, 400)
        self.assertIn('DE', err_del['error'])

        # 2) HTTP POST /api/backups/<id>/restore 空 body 默认不发布 vs {"alsoPublish": true} 同步发布
        PROMO_TBL = urllib.parse.quote('大促表')
        st_w, w_out, _ = self.call(
            'POST',
            f'/api/tables/{PROMO_TBL}/rows',
            {'upserts': [{'国家': 'SA', '促销名': 'HTTP恢复发布测试', '开始': '2026-12-01', '结束': '2026-12-03', '关联平台': ''}]},
            cookie=admin_cookie,
        )
        self.assertEqual(st_w, 200)
        bid = w_out['backupId']
        self.assertEqual(self.call('POST', '/api/publish/dashboard', {'target': 'auto'}, cookie=admin_cookie)[0], 200)

        # 空请求体（payload=b''）兼容：仅恢复工作层
        st_r1, r1_body, _ = self.call(
            'POST',
            f'/api/backups/{urllib.parse.quote(bid, safe="")}/restore',
            payload=b'',
            cookie=admin_cookie,
        )
        self.assertEqual(st_r1, 200, r1_body)
        self.assertFalse(r1_body['alsoPublished'])
        self.assertTrue(r1_body['hasUnpublishedChanges'])

        # 显式 {"alsoPublish": true}：同步恢复看板发布层
        st_r2, r2_body, _ = self.call(
            'POST',
            f'/api/backups/{urllib.parse.quote(r1_body["preRestoreBackupId"], safe="")}/restore',
            {'alsoPublish': True},
            cookie=admin_cookie,
        )
        self.assertEqual(st_r2, 200, r2_body)
        self.assertTrue(r2_body['alsoPublished'])
        self.assertFalse(r2_body['hasUnpublishedChanges'])

        # 3) HTTP compare lines 参数查询 + apply-job 完成后记入 analytics import 事件 + VersionConflict currentVersion
        raw_xlsx = _make_multisheet_xlsx([('全量数据', RAW_BILINGUAL_COLS, [
            _raw_row(week='2026W49', date='2026-12-02', country='沙特', ccy='SAR', fx='3.75',
                     ind='Smartphone', brand='HUAWEI', model='Pura 80', spec='12+256GB', platform='Amazon', store='JobStoreA', price='2980'),
            _raw_row(week='2026W49', date='2026-12-02', country='沙特', ccy='SAR', fx='3.75',
                     ind='Smartphone', brand='HUAWEI', model='Mate 70', spec='12+512GB', platform='Amazon', store='JobStoreB', price='4480'),
        ])])
        b64 = base64.b64encode(raw_xlsx).decode('ascii')
        st_p, prev, _ = self.call(
            'POST',
            '/api/tables/raw-clean/preview',
            {'fileBase64': b64, 'decisions': {'updateMode': 'incremental', 'weekBasis': 'crawl'}},
            cookie=admin_cookie,
        )
        self.assertEqual(st_p, 200)
        self.assertFalse(prev['stalePreview'])

        st_cmp, cmp_out, _ = self.call(
            'POST',
            '/api/tables/raw-clean/compare',
            {'cacheKey': prev['cacheKey'], 'lines': [3]},
            cookie=admin_cookie,
        )
        self.assertEqual(st_cmp, 200)
        self.assertEqual([it['line'] for it in cmp_out['items']], [3])

        # 过期 expectedVersion 调 apply-job 立即 409 并携带 currentVersion
        st_conf, conf_body, _ = self.call(
            'POST',
            '/api/tables/raw-clean/apply-job',
            {'uploadKey': prev['uploadKey'], 'decisions': {'updateMode': 'incremental'}, 'expectedVersion': 'deadbeef0000'},
            cookie=admin_cookie,
        )
        self.assertEqual(st_conf, 409)
        self.assertEqual(conf_body['currentVersion'], prev['tablesVersion'])

        # 正常 apply-job 完成后，/api/analytics/summary 的 recent 中新增一条 import 审计事件
        _, sum_before, _ = self.call('GET', '/api/analytics/summary?days=7', cookie=admin_cookie)
        imports_before = sum(1 for ev in sum_before['recent'] if ev.get('type') == 'import')

        st_job, job_start, _ = self.call(
            'POST',
            '/api/tables/raw-clean/apply-job',
            {
                'uploadKey': prev['uploadKey'],
                'decisions': {'updateMode': 'incremental', 'weekBasis': 'crawl', 'cacheKey': prev['cacheKey']},
                'mode': 'upsert',
            },
            headers={'If-Match': f'"{prev["tablesVersion"]}"'},
            cookie=admin_cookie,
        )
        self.assertEqual(st_job, 200, job_start)
        done_job = None
        for _ in range(50):
            _, jb, _ = self.call('GET', f'/api/tables/raw-clean/job/{job_start["jobId"]}', cookie=admin_cookie)
            if jb['status'] in ('done', 'error'):
                done_job = jb
                break
            time.sleep(0.05)
        self.assertIsNotNone(done_job)
        self.assertEqual(done_job['status'], 'done', done_job)

        _, sum_after, _ = self.call('GET', '/api/analytics/summary?days=7', cookie=admin_cookie)
        import_events = [ev for ev in sum_after['recent'] if ev.get('type') == 'import']
        self.assertEqual(len(import_events), imports_before + 1)
        self.assertEqual(import_events[0]['user'], 'root')
        self.assertIn('原始全量表清洗入库', import_events[0]['detail'])
        self.assertIn("'new': 2", import_events[0]['detail'])


if __name__ == '__main__':
    unittest.main()
