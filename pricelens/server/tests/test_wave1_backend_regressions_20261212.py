"""Wave 1 后端、数据管道、双层存储与打包回归测试（2026-12-12）：
1. HTTP 回归：GET /api/data-health、GET /api/rejects/download、POST /api/unresolved/cleanup
   （200 OK、真实字段回填、对标表产业从产品树派生、复合 unresolved token 归一清理、CSV 公式防注入、If-Match 409 版本锁、RBAC）；
2. 会话安全：login_guest 刷屏不淘汰已登录 admin/operator 会话 + POST /api/auth/guest 按 IP 限流 429；
3. 上传上限：PRICLENS_MAX_UPLOAD_MB 环境变量解析与 [16..1024] MB 边界钳制；
4. CSV 解析严格列数：parse_upload 拒绝多列/少列错位 CSV 并报精确行号，合法空尾行正常跳过；
5. clear_table('价格主表') 在 from-raw 模式下同步清空内存看板价格表与发布层，不留幽灵行；
6. MySQL 存储隔离与备份恢复：load_backup 支持 看板价格表、pl_work_dashboard_price 与 pl_dashboard_price 物理隔离、
   has_unit_key 禁用 smart-diff、commit_dashboard_tables 规范行 ID 不抢占后行、2006/2013 断链重连与清理；
7. ISO 周校验：2025W53 / 2025W99 / 全角数字在 pack_builder 与 validate 中均被拒绝，非空品牌/型号/平台与正汇率校验；
8. 读路径性能与缓存：pack_snapshot / published_pack_snapshot / ping_snapshot / has_unpublished_changes 不重算哈希；
   salesPackB64 缓存；publish_dashboard(from_raw=True) 不污染 direct-maintained 内存表；
   历史单候选静默仅计有价行；纯采信 patch 快速通道容忍同表无关存量瑕疵；PID 锁启动失败自动释放；
   batch-adopt 默认策略对齐 smooth_coherent；IT 交接 DDL 口径一致。
"""
import csv
import gzip
import http.client
import io
import json
import os
import sys
import tempfile
import threading
import unittest
import urllib.parse
from unittest import mock

HERE = os.path.dirname(os.path.abspath(__file__))
SERVER = os.path.dirname(HERE)
PRICELENS_ROOT = os.path.dirname(SERVER)
sys.path.insert(0, HERE)
sys.path.insert(0, SERVER)

import auth as A  # noqa: E402
import pack_builder  # noqa: E402
import server as S  # noqa: E402
import storage as ST  # noqa: E402
import tables as T  # noqa: E402
import validate as V  # noqa: E402
from store import Store  # noqa: E402
from test_data_service import TempDataTest, free_port, price_row, write_fixture  # noqa: E402


class _FakeSqlDisconnectError(Exception):
    pass


class _StatefulMySqlCursor:
    """最小内存态 MySQL 游标，用于验证工作表 pl_work_dashboard_price 与发布表 pl_dashboard_price 隔离及备份恢复。"""

    def __init__(self, conn):
        self.conn = conn
        self._rows = []

    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False

    def execute(self, sql, params=None):
        self.conn.executed.append((sql, params))
        low = sql.strip().lower()
        if low.startswith('delete from `'):
            tbl = sql.split('`')[1]
            self.conn.tables[tbl] = []
            self._rows = []
            return 0
        if low.startswith('insert into `pl_kv_store`'):
            k, v, updated = params
            self.conn.kv[k] = (v, updated)
            self._rows = []
            return 1
        if low.startswith('delete from `pl_kv_store`'):
            k = params[0]
            self.conn.kv.pop(k, None)
            self._rows = []
            return 1
        if low.startswith('select `v` from `pl_kv_store`'):
            k = params[0]
            hit = self.conn.kv.get(k)
            self._rows = [(hit[0],)] if hit else []
            return len(self._rows)
        if low.startswith('insert into `pl_backups`'):
            bid, reason, op, created_at, tables_json = params
            self.conn.backups[bid] = {
                'id': bid,
                'reason': reason,
                'operator': op,
                'at': created_at,
                'tables_json': tables_json,
            }
            self._rows = []
            return 1
        if low.startswith('insert into `pl_backup_blobs`'):
            bid, tname, part_no, blob = params
            self.conn.backup_blobs.setdefault((bid, tname), []).append((part_no, blob))
            self._rows = []
            return 1
        if low.startswith('select `reason`, `operator`, `created_at`, `tables_json` from `pl_backups`'):
            bid = params[0]
            meta = self.conn.backups.get(bid)
            self._rows = [(meta['reason'], meta['operator'], meta['at'], meta['tables_json'])] if meta else []
            return len(self._rows)
        if low.startswith('select `table_name`, `csv_gzip` from `pl_backup_blobs`'):
            bid = params[0]
            out = []
            for (b, tname), parts in sorted(self.conn.backup_blobs.items()):
                if b == bid:
                    for _part_no, blob in sorted(parts):
                        out.append((tname, blob))
            self._rows = out
            return len(out)
        if low.startswith('select ') and ' from `' in low:
            tbl = sql.split('FROM `', 1)[1].split('`', 1)[0]
            self._rows = list(self.conn.tables.get(tbl, []))
            return len(self._rows)
        self._rows = []
        return 0

    def executemany(self, sql, seq):
        items = list(seq)
        self.conn.executed.append((sql, items))
        low = sql.strip().lower()
        if low.startswith('insert into `'):
            tbl = sql.split('`')[1]
            # 去掉末尾的 unit_key / row_order，只按 SELECT 业务列数保存前 N 列
            spec = None
            if tbl == ST.MYSQL_WORK_DASHBOARD_PRICE_SPEC['table']:
                spec = ST.MYSQL_WORK_DASHBOARD_PRICE_SPEC
            else:
                for sp in list(ST.MYSQL_TABLE_MAP.values()) + list(ST.MYSQL_DASHBOARD_TABLE_MAP.values()):
                    if sp['table'] == tbl:
                        spec = sp
                        break
            if spec is not None:
                n_cols = len(spec['columns'])
                self.conn.tables.setdefault(tbl, []).extend(tuple(row[:n_cols]) for row in items)
            else:
                self.conn.tables.setdefault(tbl, []).extend(items)
        return len(items)

    def fetchone(self):
        return self._rows[0] if self._rows else None

    def fetchall(self):
        return list(self._rows)


class _StatefulMySqlConn:
    def __init__(self, fail_ping_once=False):
        self.fail_ping_once = fail_ping_once
        self.tables = {}
        self.kv = {}
        self.backups = {}
        self.backup_blobs = {}
        self.executed = []
        self.begins = 0
        self.commits = 0
        self.rollbacks = 0
        self.closed = False

    def ping(self, reconnect=True):
        if self.fail_ping_once:
            self.fail_ping_once = False
            raise _FakeSqlDisconnectError(2006, 'MySQL server has gone away')
        return None

    def begin(self):
        self.begins += 1

    def commit(self):
        self.commits += 1

    def rollback(self):
        self.rollbacks += 1

    def cursor(self):
        return _StatefulMySqlCursor(self)

    def close(self):
        self.closed = True


class Wave1HttpRegressionsTest(TempDataTest):
    """HTTP 端到端测试：Data Health / Rejects Download / Unresolved Cleanup / Guest Rate Limit / Batch Adopt Default。"""

    def setUp(self):
        super().setUp()
        self.prev_store = S.App.store
        self.prev_auth = S.App.auth
        self.prev_analytics = S.App.analytics
        self.prev_storage = S.App.storage
        self.prev_mode = S.App.app_mode
        self.prev_host = S.App.host
        self.prev_port = S.App.port
        self.prev_lan = S.App.lan_mode

        # 构造坏行 + 未解析默认呈现（含复合竞品 token 与失效主型号）+ 未解析对标表（含 竞品配置1..4，无产业列）
        cols = list(T.TABLES['价格主表']['columns'])
        _, cur_prices = T.load_table(self.dir, '价格主表')
        bad_row = [cur_prices[0].get(c, '') for c in cols] + ['=HYPERLINK("http://evil.example","click")']
        bad_row[0] = '=P9999999'
        buf = io.StringIO()
        w = csv.writer(buf, lineterminator='\n')
        w.writerow(cols)
        for r in cur_prices:
            w.writerow([r.get(c, '') for c in cols])
        w.writerow(bad_row)
        with open(T.table_path(self.dir, '价格主表'), 'w', encoding='utf-8-sig', newline='') as f:
            f.write(buf.getvalue())

        dp_cols = list(T.TABLES['国家产业默认呈现']['columns'])
        _, cur_dp = T.load_table(self.dir, '国家产业默认呈现')
        ghost_dp = {c: '' for c in dp_cols}
        ghost_dp.update({
            '行ID': 'V0009901',
            '国家编码': 'SA',
            '产业': '手机',
            '组序': '88',
            '主品牌': 'HUAWEI',
            '主型号': 'GhostPhone99',
            '主配置1': '16+512GB',
            '主配置2': '典藏版',
        })
        T.write_table(T.table_path(self.dir, '国家产业默认呈现'), dp_cols, cur_dp + [ghost_dp])

        bm_cols = list(T.TABLES['对标表']['columns'])
        _, cur_bm = T.load_table(self.dir, '对标表')
        ghost_bm = {c: '' for c in bm_cols}
        ghost_bm.update({
            '行ID': 'B0009901',
            '国家': 'SA',
            '主品牌': 'HUAWEI',
            '主型号': 'Mate 70',
            '主配置1': '12+256GB',
            '对标次序': '9',
            '竞品品牌': 'GHOSTBRAND',
            '竞品型号': 'GhostCompX',
            '竞品配置1': '12+256GB',
            '竞品配置2': '钛金属',
            '竞品配置3': '国行',
            '竞品配置4': '标准',
        })
        T.write_table(T.table_path(self.dir, '对标表'), bm_cols, cur_bm + [ghost_bm])

        self.port = free_port()
        with mock.patch.dict(os.environ, {'PRICLENS_RANDOM_INIT_PASSWORD': '0'}):
            S.App.init(self.dir, host='127.0.0.1', port=self.port, app_mode='full')
        self.httpd = S._Server(('127.0.0.1', self.port), S.Handler)
        self.th = threading.Thread(target=self.httpd.serve_forever, daemon=True)
        self.th.start()

    def tearDown(self):
        self.httpd.shutdown()
        self.httpd.server_close()
        self.th.join(timeout=3)
        S.App.store = self.prev_store
        S.App.auth = self.prev_auth
        S.App.analytics = self.prev_analytics
        S.App.storage = self.prev_storage
        S.App.app_mode = self.prev_mode
        S.App.host = self.prev_host
        S.App.port = self.prev_port
        S.App.lan_mode = self.prev_lan
        super().tearDown()

    def _call(self, method, path, payload=None, cookie=None, headers=None):
        conn = http.client.HTTPConnection('127.0.0.1', self.port, timeout=15)
        hdrs = dict(headers or {})
        if cookie:
            hdrs['Cookie'] = cookie
        raw = b''
        if payload is not None:
            raw = payload if isinstance(payload, bytes) else json.dumps(payload, ensure_ascii=False).encode('utf-8')
            hdrs.setdefault('Content-Type', 'application/json')
        hdrs['Content-Length'] = str(len(raw))
        conn.request(method, path, body=raw, headers=hdrs)
        resp = conn.getresponse()
        data = resp.read()
        resp_hdrs = {k: v for k, v in resp.getheaders()}
        conn.close()
        return resp.status, data, resp_hdrs

    def _login(self, username, password):
        st, raw, hdrs = self._call('POST', '/api/auth/login', {'username': username, 'password': password})
        self.assertEqual(st, 200, raw)
        return hdrs['Set-Cookie'].split(';', 1)[0]

    def test_data_health_rejects_download_and_unresolved_cleanup_http(self):
        # 1) 未登录 401（非 404）；viewer 403；admin 200
        self.assertEqual(self._call('GET', '/api/data-health')[0], 401)
        self.assertEqual(self._call('GET', '/api/rejects/download')[0], 401)
        self.assertEqual(self._call('POST', '/api/unresolved/cleanup', {'table': '对标表'})[0], 401)

        viewer_cookie = self._login('viewer', '123456')
        self.assertEqual(self._call('GET', '/api/data-health', cookie=viewer_cookie)[0], 403)
        self.assertEqual(self._call('GET', '/api/rejects/download', cookie=viewer_cookie)[0], 403)
        self.assertEqual(self._call('POST', '/api/unresolved/cleanup', {'table': '对标表'}, cookie=viewer_cookie)[0], 403)

        admin_cookie = self._login('admin', '123')

        # 2) GET /api/data-health 返回真实列字段 & 派生产业
        st_h, raw_h, hdrs_h = self._call('GET', '/api/data-health', cookie=admin_cookie)
        self.assertEqual(st_h, 200, raw_h)
        health = json.loads(raw_h.decode('utf-8'))
        self.assertGreaterEqual(health['rejectsCount'], 1)
        self.assertIn('ETag', hdrs_h)

        dp_map = {x['rowId']: x for x in health['unresolvedDefaultPresentation']}
        self.assertIn('V0009901', dp_map)
        self.assertEqual(dp_map['V0009901']['country'], 'SA')
        self.assertEqual(dp_map['V0009901']['industry'], '手机')
        self.assertEqual(dp_map['V0009901']['brand'], 'HUAWEI')
        self.assertEqual(dp_map['V0009901']['model'], 'GhostPhone99')
        self.assertEqual(dp_map['V0009901']['config'], '16+512GB / 典藏版')
        self.assertEqual(dp_map['V0009901']['sort'], '88')

        bm_map = {x['rowId']: x for x in health['unresolvedBenchmark']}
        self.assertIn('B0009901', bm_map)
        self.assertEqual(bm_map['B0009901']['country'], 'SA')
        self.assertEqual(bm_map['B0009901']['industry'], '手机')  # 从产品树 Mate 70 派生
        self.assertEqual(bm_map['B0009901']['ownBrand'], 'HUAWEI')
        self.assertEqual(bm_map['B0009901']['ownModel'], 'Mate 70')
        self.assertEqual(bm_map['B0009901']['compBrand'], 'GHOSTBRAND')
        self.assertEqual(bm_map['B0009901']['compModel'], 'GhostCompX')
        self.assertEqual(bm_map['B0009901']['compConfig'], '12+256GB / 钛金属 / 国行 / 标准')

        # 3) GET /api/rejects/download 正常 200，Content-Disposition 正确，且 CSV 单元格已防公式注入
        st_dl, raw_dl, hdrs_dl = self._call('GET', '/api/rejects/download', cookie=admin_cookie)
        self.assertEqual(st_dl, 200, raw_dl)
        cd = hdrs_dl.get('Content-Disposition', '')
        self.assertIn('attachment; filename="rejects-', cd)
        self.assertIn("filename*=UTF-8''", cd)
        self.assertTrue(raw_dl.startswith(b'\xef\xbb\xbf'))
        parsed_rows = list(csv.reader(io.StringIO(raw_dl.decode('utf-8-sig'))))
        self.assertEqual(parsed_rows[0], T.REJECT_CSV_COLUMNS)
        self.assertGreaterEqual(len(parsed_rows), 2)
        # rowId 以 '=' 开头应被前导单引号转义
        rej_row = parsed_rows[1]
        self.assertTrue(rej_row[4].startswith("'="), rej_row)

        # 4) 复合 token (`V0009901:Samsung|Ghost|8+256`, `V0009901:Apple|Ghost|8+256`) 去重并归一为真实 rowId，清理不报 409
        S.App.store.pack['meta']['unresolvedDefaultPresentation'] = [
            'V0009901:Samsung|Ghost|8+256',
            'V0009901:Apple|Ghost|8+256',
        ]
        st_h2, raw_h2, _ = self._call('GET', '/api/data-health', cookie=admin_cookie)
        self.assertEqual(st_h2, 200)
        h2 = json.loads(raw_h2.decode('utf-8'))
        self.assertEqual([x['rowId'] for x in h2['unresolvedDefaultPresentation']], ['V0009901'])

        # If-Match 过期版本必须 409 version_conflict
        st_409, raw_409, _ = self._call(
            'POST',
            '/api/unresolved/cleanup',
            {'table': '国家产业默认呈现', 'rowIds': ['V0009901:Samsung|Ghost|8+256']},
            cookie=admin_cookie,
            headers={'If-Match': '"deadbeef0000"'},
        )
        self.assertEqual(st_409, 409, raw_409)
        self.assertEqual(json.loads(raw_409.decode('utf-8')).get('code'), 'version_conflict')

        # 携带当前 ETag 执行复合 ID 清理 → 200 且删除 1 行
        cur_ver = h2['tablesVersion']
        st_ok, raw_ok, _ = self._call(
            'POST',
            '/api/unresolved/cleanup',
            {'table': '国家产业默认呈现', 'rowIds': ['V0009901:Samsung|Ghost|8+256']},
            cookie=admin_cookie,
            headers={'If-Match': f'"{cur_ver}"'},
        )
        self.assertEqual(st_ok, 200, raw_ok)
        ok_body = json.loads(raw_ok.decode('utf-8'))
        self.assertTrue(ok_body['ok'])
        self.assertEqual(ok_body['deleted'], 1)
        self.assertFalse(any(r['行ID'] == 'V0009901' for r in S.App.store.tables['国家产业默认呈现']))

        # 清理对标表
        st_bm, raw_bm, _ = self._call(
            'POST',
            '/api/unresolved/cleanup',
            {'table': '对标表'},
            cookie=admin_cookie,
            headers={'If-Match': f'"{ok_body["tablesVersion"]}"'},
        )
        self.assertEqual(st_bm, 200, raw_bm)
        self.assertEqual(json.loads(raw_bm.decode('utf-8'))['deleted'], 1)

        # 写入价格主表后，历史启动遗留的 _load_rejects 应被按表清除，不再误报旧拒收
        self.assertTrue(any(r.get('table') == '价格主表' for r in S.App.store._load_rejects))
        p_new = price_row('', '2026W48', '2026-11-28', 'SA', '手机', 'HUAWEI', 'Mate 70', 3999, c1='12+256GB', batch='9')
        S.App.store.apply('价格主表', [(1, p_new)], reason='清除旧reject验证', operator='admin')
        self.assertFalse(any(r.get('table') == '价格主表' for r in S.App.store._load_rejects))

    def test_guest_endpoint_rate_limiting_returns_429(self):
        with mock.patch.object(A, 'GUEST_RATE_LIMIT_MAX', 3):
            for _ in range(3):
                st, _, _ = self._call('POST', '/api/auth/guest', b'')
                self.assertEqual(st, 200)
            st_429, raw_429, _ = self._call('POST', '/api/auth/guest', b'')
            self.assertEqual(st_429, 429, raw_429)

    def test_batch_adopt_omitted_strategy_defaults_to_smooth_coherent(self):
        admin_cookie = self._login('admin', '123')
        called = {}

        def _fake_adopt(group_ids, strategy='smooth_coherent', operator='system', expected_version=None):
            called['strategy'] = strategy
            return {'ok': True, 'adopted': 0, 'tablesVersion': S.App.store.tables_version()}

        with mock.patch.object(S.App.store, 'adjudication_batch_adopt', side_effect=_fake_adopt):
            st, raw, _ = self._call('POST', '/api/price-adjudication/batch-adopt', {'groupIds': []}, cookie=admin_cookie)
            self.assertEqual(st, 200, raw)
            self.assertEqual(called.get('strategy'), 'smooth_coherent')

    def test_publish_dashboard_from_raw_returns_fresh_etag_and_next_save_avoids_409(self):
        admin_cookie = self._login('admin', '123')
        self.assertEqual(S.App.store._explicit_dash_source, 'from-raw')

        # 1) 编辑工作层「价格主表」并获取写入后的工作表 ETag V1
        first_row = dict(S.App.store.tables['价格主表'][0])
        first_row['平台成交价'] = '3199'
        p_url = '/api/tables/' + urllib.parse.quote('价格主表') + '/rows'
        st1, raw1, hdr1 = self._call(
            'POST',
            p_url,
            {'upserts': [first_row], 'deletes': [], 'reason': '发布前改价'},
            cookie=admin_cookie,
        )
        self.assertEqual(st1, 200, raw1)
        v1 = (hdr1.get('ETag') or '').strip('"')
        self.assertTrue(v1)

        # 2) 不传 fromRaw 调用 POST /api/publish/dashboard：from-raw 模式应自动折叠并推进 tablesVersion -> V2 且带 ETag 返回
        st_pub, raw_pub, hdr_pub = self._call(
            'POST',
            '/api/publish/dashboard',
            {'target': 'auto'},
            cookie=admin_cookie,
        )
        self.assertEqual(st_pub, 200, raw_pub)
        pub_body = json.loads(raw_pub)
        v2 = (pub_body.get('tablesVersion') or '').strip()
        self.assertTrue(v2)
        self.assertEqual((hdr_pub.get('ETag') or '').strip('"'), v2)
        self.assertEqual(pub_body['manifest'].get('dashboardPriceSource'), 'from-raw')
        self.assertNotEqual(v2, v1)

        # 3) GET /api/publish/status 同样带最新 tablesVersion 与 ETag
        st_stat, raw_stat, hdr_stat = self._call('GET', '/api/publish/status', cookie=admin_cookie)
        self.assertEqual(st_stat, 200, raw_stat)
        stat_body = json.loads(raw_stat)
        self.assertEqual(stat_body.get('tablesVersion'), v2)
        self.assertEqual((hdr_stat.get('ETag') or '').strip('"'), v2)

        # 4) 紧接着用旧版本 V1 写入会 409，用发布返回的 V2 携带 If-Match 写入返回 200（无伪 409）
        promo_url = '/api/tables/' + urllib.parse.quote('大促表') + '/rows'
        promo_row = {'国家': 'SA', '促销名': '发布后新促销', '开始': '2026-12-10', '结束': '2026-12-12', '适用平台': ''}
        st_old, _, _ = self._call(
            'POST',
            promo_url,
            {'upserts': [promo_row], 'deletes': [], 'reason': '旧版本试探'},
            cookie=admin_cookie,
            headers={'If-Match': f'"{v1}"'},
        )
        self.assertEqual(st_old, 409)
        st_ok, raw_ok, _ = self._call(
            'POST',
            promo_url,
            {'upserts': [promo_row], 'deletes': [], 'reason': '发布后连续写入'},
            cookie=admin_cookie,
            headers={'If-Match': f'"{v2}"'},
        )
        self.assertEqual(st_ok, 200, raw_ok)


class Wave1UnitRegressionsTest(TempDataTest):
    def test_guest_session_spam_never_evicts_authenticated_admin_session(self):
        with mock.patch.dict(os.environ, {'PRICLENS_RANDOM_INIT_PASSWORD': '0'}):
            eng = A.Auth(self.dir)
        admin_tok, admin_info = eng.login('admin', '123', ip='10.0.0.1')
        op_tok, _ = eng.login('editor', '123456', ip='10.0.0.2')
        self.assertEqual(admin_info['role'], 'admin')

        with mock.patch.object(A, 'MAX_GUEST_SESSIONS', 20), mock.patch.object(A, 'GUEST_RATE_LIMIT_MAX', 1000):
            guest_tokens = []
            for i in range(60):
                gt, _ = eng.login_guest(ip=f'192.168.1.{i % 50}')
                guest_tokens.append(gt)
            # 访客会话被限制在 MAX_GUEST_SESSIONS 以内，且管理员/维护员会话完好无损
            guest_count = sum(1 for v in eng.sessions.values() if v.get('guest'))
            self.assertLessEqual(guest_count, 20)
            self.assertIsNotNone(eng.session(admin_tok))
            self.assertIsNotNone(eng.session(op_tok))
            self.assertEqual(eng.session(admin_tok)['user'], 'admin')
            # 最早的访客会话已被淘汰，最新的仍存活
            self.assertIsNone(eng.session(guest_tokens[0]))
            self.assertIsNotNone(eng.session(guest_tokens[-1]))

    def test_max_upload_mb_env_parsing_and_clamping(self):
        self.assertEqual(S._parse_max_upload_bytes(''), 64 * 1024 * 1024)
        self.assertEqual(S._parse_max_upload_bytes('not-a-num'), 64 * 1024 * 1024)
        self.assertEqual(S._parse_max_upload_bytes('inf'), 64 * 1024 * 1024)
        self.assertEqual(S._parse_max_upload_bytes('nan'), 64 * 1024 * 1024)
        self.assertEqual(S._parse_max_upload_bytes('4'), 16 * 1024 * 1024)
        self.assertEqual(S._parse_max_upload_bytes('9999'), 1024 * 1024 * 1024)
        self.assertEqual(S._parse_max_upload_bytes('128'), 128 * 1024 * 1024)
        with mock.patch.dict(os.environ, {'PRICLENS_MAX_UPLOAD_MB': '256'}):
            self.assertEqual(S.max_upload_bytes(), 256 * 1024 * 1024)

    def test_parse_upload_rejects_column_shifted_csv_and_skips_blank_lines(self):
        store = Store(self.dir)
        cols = list(T.TABLES['大促表']['columns'])
        # 多出 1 列（错位）
        buf_extra = io.StringIO()
        w = csv.writer(buf_extra, lineterminator='\n')
        w.writerow(cols)
        w.writerow(['', 'SA', '正常促销', '2026-12-01', '2026-12-03', ''])
        w.writerow(['', 'SA', '错位促销', '2026-12-04', '2026-12-06', '', 'EXTRA_COL'])
        with self.assertRaises(ValueError) as ctx_extra:
            store.parse_upload('大促表', buf_extra.getvalue().encode('utf-8'))
        self.assertIn('第 3 行', str(ctx_extra.exception))

        # 少 1 列
        buf_short = io.StringIO()
        w2 = csv.writer(buf_short, lineterminator='\n')
        w2.writerow(cols)
        w2.writerow(['', 'SA', '缺列促销'])
        with self.assertRaises(ValueError) as ctx_short:
            store.parse_upload('大促表', buf_short.getvalue().encode('utf-8'))
        self.assertIn('第 2 行', str(ctx_short.exception))

        # 合法末尾空行应正常跳过
        buf_ok = io.StringIO()
        w3 = csv.writer(buf_ok, lineterminator='\n')
        w3.writerow(cols)
        w3.writerow(['', 'SA', '合法促销', '2026-12-01', '2026-12-03', ''])
        raw_ok = (buf_ok.getvalue() + '\n\n').encode('utf-8')
        parsed = store.parse_upload('大促表', raw_ok)
        self.assertEqual(len(parsed), 1)
        self.assertEqual(parsed[0][1]['促销名'], '合法促销')

    def test_clear_table_price_leaves_no_ghost_rows_in_from_raw_mode(self):
        store = Store(self.dir)
        self.assertEqual(store._explicit_dash_source, 'from-raw')
        self.assertGreater(len(store.tables['价格主表']), 0)
        self.assertGreater(len(store.tables[T.DASHBOARD_PRICE_TABLE]), 0)

        res = store.clear_table('价格主表', reason='清空测试', operator='admin')
        self.assertGreater(res['cleared'], 0)
        self.assertEqual(store.tables['价格主表'], [])
        self.assertEqual(store.tables[T.DASHBOARD_PRICE_TABLE], [])
        self.assertTrue(store.pack is None or store.pack['meta']['factRows'] == 0)
        self.assertTrue(store.published_pack is None or store.published_pack['meta']['factRows'] == 0)
        _, disk_dash = T.read_table(T.table_path(os.path.join(self.dir, 'dashboard'), T.DASHBOARD_PRICE_TABLE))
        self.assertEqual(disk_dash, [])

    def test_clear_table_dashboard_price_switches_to_direct_maintained_and_blanks_live_dashboard(self):
        store = Store(self.dir)
        self.assertEqual(store._explicit_dash_source, 'from-raw')
        self.assertGreater(len(store.tables[T.DASHBOARD_PRICE_TABLE]), 0)

        res = store.clear_table(T.DASHBOARD_PRICE_TABLE, reason='清空展示明细测试', operator='admin')
        self.assertGreater(res['cleared'], 0)
        self.assertEqual(store._explicit_dash_source, 'direct-maintained')
        self.assertEqual(store.tables[T.DASHBOARD_PRICE_TABLE], [])
        self.assertTrue(store.published_pack is None or store.published_pack['meta']['factRows'] == 0)
        _, disk_dash = T.read_table(T.table_path(os.path.join(self.dir, 'dashboard'), T.DASHBOARD_PRICE_TABLE))
        self.assertEqual(disk_dash, [])

    def test_iso_week_rejection_for_2025w53_2025w99_and_fullwidth_digits(self):
        base = price_row('P0000001', '2026W48', '2026-11-25', 'SA', '手机', 'HUAWEI', 'Mate 70', 3100, c1='12+256GB')
        self.assertIsNone(pack_builder.validate_price_row_for_pack(base))
        # 2026 有 53 个 ISO 周（2026-01-01 是周四）
        self.assertIsNone(pack_builder.validate_price_row_for_pack({**base, '周': '2026W53'}))
        # 2025 只有 52 个 ISO 周
        for bad_wk in ('2025W53', '2025W99', '9999W52', '2026W00', '２０２６W４８', ''):
            err = pack_builder.validate_price_row_for_pack({**base, '周': bad_wk})
            self.assertIsNotNone(err, f'pack_builder 应拒绝非法周 {bad_wk!r}')
            self.assertEqual(err['field'], '周')

        # 非空品牌/型号/平台与正汇率校验
        for col in ('品牌', '型号', '平台'):
            err = pack_builder.validate_price_row_for_pack({**base, col: ''})
            self.assertIsNotNone(err, f'pack_builder 应拒绝空 {col}')
            self.assertEqual(err['field'], col)
        for bad_fx in ('0', '-3.75', 'abc'):
            err = pack_builder.validate_price_row_for_pack({**base, '汇率(本币/美元)': bad_fx})
            self.assertIsNotNone(err, f'pack_builder 应拒绝非法汇率 {bad_fx!r}')
            self.assertEqual(err['field'], '汇率(本币/美元)')

        # validate.validate_rows 同样拒绝 2025W53 / 2025W99 / 全角周
        store = Store(self.dir)
        cats = V.build_catalogs(store.tables, include_price_index=False)
        for bad_wk in ('2025W53', '2025W99', '9999W52', '２０２６W４８'):
            res_list = V.validate_rows('价格主表', [(1, {**base, '周': bad_wk})], cats, store.tables['价格主表'])
            self.assertEqual(res_list[0]['status'], 'error', f'validate 应拒绝 {bad_wk!r}')
            self.assertTrue(any('周' in msg for msg in res_list[0]['reasons']), f'validate 应报周错误：{res_list[0]["reasons"]}')

    def test_read_path_snapshots_do_not_rehash_and_sales_pack_cached(self):
        store = Store(self.dir)
        with mock.patch.object(pack_builder, 'digest', side_effect=AssertionError('读路径不得触发 digest 重算')), \
             mock.patch.object(store, '_refresh_read_snapshots_locked', side_effect=AssertionError('读路径不得重算快照')):
            ver1, b1, gz1 = store.pack_snapshot()
            ver2, b2, gz2 = store.published_pack_snapshot()
            ping = store.ping_snapshot()
            unpub = store.has_unpublished_changes()
            self.assertIsNotNone(ver1)
            self.assertIsNotNone(b1)
            self.assertIsNotNone(gz1)
            self.assertIsNotNone(ver2)
            self.assertIsNotNone(b2)
            self.assertIsNotNone(gz2)
            self.assertTrue(ping['hasPack'])
            self.assertFalse(unpub)

        # salesPackB64 在销量未变动时命中缓存，不再重新 gzip 压缩
        pb = pack_builder.PackBuilder()
        p1 = pb.build(store.tables)
        self.assertTrue(p1.get('salesPackB64'))
        with mock.patch.object(pack_builder, 'columnar_sales', side_effect=AssertionError('未变更销量不应重复列式化')):
            p2 = pb.build(store.tables)
            self.assertEqual(p2['salesPackB64'], p1['salesPackB64'])

    def test_publish_from_raw_does_not_overwrite_direct_maintained_in_memory(self):
        disp_cols = list(T.DASHBOARD_PRICE_COLUMNS)
        direct_row = {c: '' for c in disp_cols}
        direct_row.update({
            '行ID': 'P9000001', '周': '2026W48', '采集日期': '2026-11-25', '国家编码': 'SA', '国家名': '沙特',
            '产业': '手机', '品牌': 'HUAWEI', '型号': 'Mate 70', '配置1': '12+256GB', '平台': 'Amazon.sa',
            '平台成交价': '4567', '平台划线价': '4800', '汇率(本币/美元)': '3.75',
            '平台成交价(美元)': '1217.87', '平台划线价(美元)': '1280.00', '是否套装': '否',
        })
        T.write_table(T.table_path(self.dir, T.DASHBOARD_PRICE_TABLE), disp_cols, [direct_row])
        store = Store(self.dir)
        self.assertEqual(store._explicit_dash_source, 'direct-maintained')
        before_mem = list(store.tables[T.DASHBOARD_PRICE_TABLE])

        out = store.publish_dashboard(operator='admin', from_raw=True)
        self.assertTrue(out['ok'])
        self.assertEqual(out['manifest']['dashboardPriceSource'], 'from-raw')
        # 内存中直维表必须保持原样不被静默覆写
        self.assertEqual(store.tables[T.DASHBOARD_PRICE_TABLE], before_mem)

    def test_historical_single_counts_only_priced_rows_and_trust_only_fast_patch(self):
        # 构造非最新周（2026W47）含 1 条极值有价行 + 1 条空价行，以及最新周（2026W48）正常行
        store = Store(self.dir)
        cols = list(T.TABLES['价格主表']['columns'])
        r_old_priced = price_row('P0000001', '2026W47', '2026-11-18', 'SA', '手机', 'HUAWEI', 'Mate 70', 9500, c1='12+256GB', batch='1')
        r_old_empty = {**price_row('P0000002', '2026W47', '2026-11-18', 'SA', '手机', 'HUAWEI', 'Mate 70', 0, c1='12+256GB', batch='2'), '平台成交价': '', '平台成交价(美元)': ''}
        r_new_1 = price_row('P0000003', '2026W48', '2026-11-25', 'SA', '手机', 'HUAWEI', 'Mate 70', 3000, c1='12+256GB', batch='1')
        r_new_2 = price_row('P0000004', '2026W48', '2026-11-25', 'SA', '手机', 'HUAWEI', 'Mate 70', 3100, c1='12+256GB', batch='2')
        T.write_table(T.table_path(self.dir, '价格主表'), cols, [r_old_priced, r_old_empty, r_new_1, r_new_2])
        store.reload()

        idx = store._build_adjudication_index()
        g_old = next(it for it in idx['items'] if it['week'] == '2026W47')
        self.assertTrue(g_old['isHistoricalSingle'])
        self.assertEqual(g_old['anomalyKinds'], [])
        # clean_issues 默认同样静默该历史单有价行
        default_issues = store.clean_issues(include_historical_single=False)
        self.assertFalse(any('P0000001' in (iss.get('rowIds') or ()) and iss['kind'] == 'outlier' for iss in default_issues))

        # 纯采信 patch 快速通道：即使目标行存量有无关瑕疵（例如未登记的国家码或空采集日期），仅切 采信='是' 也不应整批失败
        store.tables['价格主表'][2]['采集日期'] = ''
        res = store.apply('价格主表', [(1, {'行ID': 'P0000003', '采信': '是'})], reason='快速采信', operator='admin', patch=True)
        self.assertEqual(res['summary']['error'], 0)
        self.assertEqual(next(r['采信'] for r in store.tables['价格主表'] if r['行ID'] == 'P0000003'), '是')

    def test_tables_small_table_schema_mismatch_and_utf16_bom(self):
        # 小表 6 行全部列错位（>=5 且 >20%）→ 触发 SchemaMismatchError
        cols = list(T.TABLES['大促表']['columns'])
        bad_path = os.path.join(self.dir, 'bad_small.csv')
        with open(bad_path, 'w', encoding='utf-8-sig', newline='') as f:
            w = csv.writer(f)
            w.writerow(cols)
            for i in range(6):
                w.writerow([f'H000000{i}', 'SA', f'p{i}', '2026-12-01', '2026-12-02', '', 'EXTRA'])
        with self.assertRaises(T.SchemaMismatchError):
            T.read_table(bad_path, strict_abort=True)

        # UTF-16 BOM 文件正常解码
        u16_path = os.path.join(self.dir, 'u16.csv')
        buf = io.StringIO()
        w = csv.writer(buf, lineterminator='\n')
        w.writerow(cols)
        w.writerow(['H0000001', 'SA', '双11', '2026-11-01', '2026-11-11', ''])
        with open(u16_path, 'wb') as f:
            f.write(buf.getvalue().encode('utf-16'))
        _, rows = T.read_table(u16_path)
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]['促销名'], '双11')

    def test_pid_lock_released_on_startup_schema_mismatch(self):
        pid_file = os.path.join(self.dir, 'server.pid')
        with mock.patch.dict(os.environ, {'PRICLENS_DATA_DIR': self.dir}), \
             mock.patch.object(sys, 'argv', ['server.py', '--port', str(free_port())]), \
             mock.patch.object(S.App, 'init', side_effect=T.SchemaMismatchError('bad csv')):
            with self.assertRaises(SystemExit) as ctx:
                S.main()
            self.assertEqual(ctx.exception.code, 2)
        self.assertFalse(os.path.exists(pid_file), '启动失败时必须释放 server.pid 锁文件')

    def test_mysql_work_vs_published_isolation_backup_restore_and_disconnect(self):
        # 1) DDL 包含 pl_work_dashboard_price、CHAR(64) unit_key 与 pl_dashboard_publish_meta
        full_ddl = ST.generate_ddl('pricelens')
        self.assertIn('CREATE TABLE IF NOT EXISTS `pl_work_dashboard_price`', full_ddl)
        self.assertIn('CREATE TABLE IF NOT EXISTS `pl_dashboard_price`', full_ddl)
        self.assertIn('`unit_key` CHAR(64)', full_ddl)
        self.assertIn('CREATE TABLE IF NOT EXISTS `pl_dashboard_publish_meta`', full_ddl)
        self.assertNotIn('CHAR(40)', full_ddl)

        # 2) MySqlStorage：工作表 看板价格表 读写 pl_work_dashboard_price，发布层读写 pl_dashboard_price，互不覆盖
        conn = _StatefulMySqlConn(fail_ping_once=True)
        cfg = {'host': '127.0.0.1', 'port': 3306, 'user': 'root', 'password': '', 'database': 'pl_test', 'charset': 'utf8mb4', 'ssl': False}
        ms = ST.MySqlStorage(cfg, ensure_schema_on_init=False)
        ms._schema_ready = True
        ms._conn = conn
        reconnect_conn = _StatefulMySqlConn(fail_ping_once=False)
        ms._raw_connect = lambda include_db=True: reconnect_conn

        # 首次写入遭遇 2006 断链：_begin_tx_locked 自动关闭坏连接并重连，再正常提交
        disp_cols = list(T.DASHBOARD_PRICE_COLUMNS)
        work_row = {c: '' for c in disp_cols}
        work_row.update({
            '行ID': 'P0000010', '周': '2026W48', '采集日期': '2026-11-25', '国家编码': 'SA', '国家名': '沙特',
            '产业': '手机', '品牌': 'HUAWEI', '型号': 'Mate 70', '配置1': '12+256GB', '平台': 'Amazon.sa',
            '平台成交价': '4100', '汇率(本币/美元)': '3.75',
        })
        ms.commit_tables({T.DASHBOARD_PRICE_TABLE: (disp_cols, [work_row])})
        self.assertTrue(conn.closed)
        self.assertIs(ms._conn, reconnect_conn)
        self.assertTrue(ms.has_work_dashboard_price())
        self.assertEqual(len(reconnect_conn.tables.get('pl_work_dashboard_price', [])), 1)
        self.assertEqual(len(reconnect_conn.tables.get('pl_dashboard_price', [])), 0)

        # 兼容参数签名 load_table(..., rejects=..., line_nos=..., strict_abort=False)
        lns = []
        loaded_cols, loaded_work = ms.load_table(T.DASHBOARD_PRICE_TABLE, rejects=[], line_nos=lns, strict_abort=False)
        self.assertEqual(loaded_cols, disp_cols)
        self.assertEqual(len(loaded_work), 1)
        self.assertEqual(loaded_work[0]['平台成交价'], '4100')

        # 3) has_unit_key=True 必须禁用 smart-diff（避免 uq_unit_key 1062）
        self.assertFalse(ms._can_smart_diff(T.DASHBOARD_PRICE_TABLE, [work_row], [work_row]))

        # 4) commit_dashboard_tables 写入 pl_dashboard_price 且规范行ID（空行ID不得抢占后续行已有的 P0000001）
        pub_row_blank = {**work_row, '行ID': '', '平台成交价': '3999'}
        pub_row_existing = {**work_row, '行ID': 'P0000001', '周': '2026W47', '平台成交价': '3899'}
        dash_tables = {t: [] for t in T.DASHBOARD_TABLES}
        dash_tables[T.DASHBOARD_PRICE_TABLE] = [pub_row_blank, pub_row_existing]
        ms.commit_dashboard_tables(dash_tables, {'publishVersion': 'v1'})
        pub_loaded = ms.load_dashboard_tables(rejects=[], line_nos_by_table={})[T.DASHBOARD_PRICE_TABLE]
        self.assertEqual([r['行ID'] for r in pub_loaded], ['P0000002', 'P0000001'])
        # 工作表 pl_work_dashboard_price 仍保持 4100 不被发布层覆盖
        self.assertEqual(ms.load_table(T.DASHBOARD_PRICE_TABLE)[1][0]['平台成交价'], '4100')

        # 5) MySqlStorage.load_backup 支持恢复 看板价格表（ALL_STORE_TABLES）
        bid = ms.create_backup([T.DASHBOARD_PRICE_TABLE], {T.DASHBOARD_PRICE_TABLE: [work_row]}, '备份看板价格表', 'admin')
        manifest, staged = ms.load_backup(bid)
        self.assertIn(T.DASHBOARD_PRICE_TABLE, manifest['tables'])
        self.assertIn(T.DASHBOARD_PRICE_TABLE, staged)
        _, decoded_rows = ST._decode_csv_bytes_to_rows(T.DASHBOARD_PRICE_TABLE, staged[T.DASHBOARD_PRICE_TABLE])
        self.assertEqual(len(decoded_rows), 1)
        self.assertEqual(decoded_rows[0]['平台成交价'], '4100')

    def test_handover_ddl_docs_match_storage_truth(self):
        md_path = os.path.join(SERVER, 'handover', 'PriceAgent-1.0-数据表结构方案-IT交接版.md')
        with open(md_path, encoding='utf-8') as f:
            md = f.read()
        for expected in (
            'pl_dashboard_time',
            'pl_dashboard_country_default',
            'pl_dashboard_default_presentation',
            'pl_dashboard_publish_meta',
            'CHAR(64)',
            'marketing_name',
            'prev_generation',
            'month_label',
            'quarter_label',
            'sort_order',
            'group_order',
        ):
            self.assertIn(expected, md, f'IT 交接文档缺少真实表/字段名 {expected}')
        for obsolete in ('pl_dashboard_time_map', 'pl_dashboard_country_platform', 'pl_dashboard_default_view', 'pl_dashboard_meta', 'CHAR(40)'):
            self.assertNotIn(obsolete, md, f'IT 交接文档仍残留错误名称 {obsolete}')

        # generate_it_schema_xlsx._build_ddl 复用 storage._dashboard_table_ddl
        scripts_dir = os.path.join(PRICELENS_ROOT, 'scripts')
        if scripts_dir not in sys.path:
            sys.path.insert(0, scripts_dir)
        import generate_it_schema_xlsx as gen_it  # noqa: E402
        ddl = gen_it._build_ddl(T.DASHBOARD_PRICE_TABLE)
        self.assertEqual(ddl, ST._dashboard_table_ddl(T.DASHBOARD_PRICE_TABLE))
        self.assertIn('CHAR(64)', ddl)

    def test_combined_link_sync_preserves_other_price_table_auto_links(self):
        # direct-maintained 模式下：编辑 价格主表 或 看板价格表 都不应抹掉另一张价格表对应的自动链接
        store = Store(self.dir)
        # 1) 在价格主表新增带链接的 Mate 70 行，并提交到展示明细（切换为 direct-maintained）
        raw_row = price_row('', '2026W48', '2026-11-26', 'SA', '手机', 'HUAWEI', 'Mate 70', 4200, c1='12+512GB', batch='5')
        raw_row['链接'] = 'https://example.com/mate70-from-raw'
        store.apply('价格主表', [(1, raw_row)], reason='新增raw带链接', operator='admin')
        store.commit_raw_to_display(mode='upsert', operator='admin')
        self.assertEqual(store._explicit_dash_source, 'direct-maintained')

        # 2) 直接在 看板价格表 新增一条仅存在于展示明细的带链接行（Pura 80 · 12+256GB · Noon）
        disp_row = {c: '' for c in T.DASHBOARD_PRICE_COLUMNS}
        disp_row.update({
            '周': '2026W48', '采集日期': '2026-11-27', '国家编码': 'SA', '国家名': '沙特', '区域': '中东非',
            '币种': 'SAR', '汇率(本币/美元)': '3.75', '产业': '手机', '品牌': 'HUAWEI', '型号': 'Pura 80',
            '配置1': '12+256GB', '平台': 'Noon', '平台成交价': '4999', '是否套装': '否',
            '链接': 'https://example.com/pura80-from-display',
        })
        store.apply(T.DASHBOARD_PRICE_TABLE, [(1, disp_row)], reason='直维新增带链接', operator='admin')
        urls_after_disp = {r['链接'] for r in store.tables['链接运营表']}
        self.assertIn('https://example.com/mate70-from-raw', urls_after_disp)
        self.assertIn('https://example.com/pura80-from-display', urls_after_disp)

        # 3) 再次编辑 价格主表：必须保留仅存在于 看板价格表 的 Pura 80 自动链接
        raw_row2 = price_row('', '2026W48', '2026-11-28', 'SA', '手机', 'HUAWEI', 'Mate 70', 4150, c1='12+512GB', batch='6')
        raw_row2['链接'] = 'https://example.com/mate70-from-raw'
        store.apply('价格主表', [(1, raw_row2)], reason='再次编辑raw', operator='admin')
        urls_after_raw = {r['链接'] for r in store.tables['链接运营表']}
        self.assertIn('https://example.com/pura80-from-display', urls_after_raw)
        self.assertIn('https://example.com/mate70-from-raw', urls_after_raw)


if __name__ == '__main__':
    unittest.main()
