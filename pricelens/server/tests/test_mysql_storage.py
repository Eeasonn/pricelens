"""Scheme A MySQL 存储层、迁移 CLI 与双模式（CSV 默认 / MySQL）完整单测与真实库集成测试。
运行：cd pricelens && python3 -X utf8 -m unittest discover -s server/tests
"""
import http.client
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
import unittest
import uuid
from unittest import mock

HERE = os.path.dirname(os.path.abspath(__file__))
SERVER = os.path.dirname(HERE)
sys.path.insert(0, HERE)
sys.path.insert(0, SERVER)

import analytics as AN  # noqa: E402
import auth as A  # noqa: E402
import pack_builder  # noqa: E402
import storage as ST  # noqa: E402
import tables as T  # noqa: E402
from store import Store, WriteFailed  # noqa: E402
from test_data_service import free_port, price_row, write_fixture  # noqa: E402


def _probe_local_mysql():
    try:
        import pymysql  # type: ignore
    except ImportError:
        return None
    for kwargs in (
        {'host': '127.0.0.1', 'port': 3306, 'user': 'root', 'password': '', 'charset': 'utf8mb4', 'connect_timeout': 2},
        {'unix_socket': '/tmp/mysql.sock', 'user': 'root', 'password': '', 'charset': 'utf8mb4', 'connect_timeout': 2},
    ):
        try:
            conn = pymysql.connect(**kwargs)
            conn.close()
            return kwargs
        except Exception:
            continue
    return None


class _FakeCursor:
    def __init__(self, conn):
        self.conn = conn
        self._rows = []

    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False

    def execute(self, sql, params=None):
        self.conn.executed.append((sql, params))
        if self.conn.fail_on and self.conn.fail_on in sql:
            raise RuntimeError(f'simulated sql failure on {self.conn.fail_on}')
        if sql.startswith('SELECT COUNT(*) FROM `pl_accounts`'):
            self._rows = [(0,)]
        elif sql.startswith('SELECT `v` FROM `pl_kv_store`'):
            self._rows = []
        else:
            self._rows = []
        return 0

    def executemany(self, sql, seq):
        items = list(seq)
        self.conn.executed.append((sql, items))
        if self.conn.fail_on and self.conn.fail_on in sql:
            raise RuntimeError(f'simulated batch failure on {self.conn.fail_on}')
        return len(items)

    def fetchone(self):
        return self._rows[0] if self._rows else None

    def fetchall(self):
        return list(self._rows)


class _FakeConn:
    def __init__(self, fail_on=None):
        self.fail_on = fail_on
        self.executed = []
        self.begins = 0
        self.commits = 0
        self.rollbacks = 0
        self.closed = False

    def ping(self, reconnect=True):
        return None

    def begin(self):
        self.begins += 1

    def commit(self):
        self.commits += 1

    def rollback(self):
        self.rollbacks += 1

    def cursor(self):
        return _FakeCursor(self)

    def close(self):
        self.closed = True


class MySqlStorageUnitTest(unittest.TestCase):
    def test_schema_mapping_covers_all_12_tables_and_clean_ddl(self):
        self.assertEqual(set(ST.MYSQL_TABLE_MAP.keys()), set(T.TABLES.keys()))
        self.assertEqual(len(ST.MYSQL_TABLE_MAP), 12)
        for tname, spec in T.TABLES.items():
            mapped_cn = [cn for cn, _, _ in ST.MYSQL_TABLE_MAP[tname]['columns']]
            self.assertEqual(mapped_cn, list(spec['columns']), tname)
            self.assertEqual(ST.MYSQL_TABLE_MAP[tname]['columns'][0][:2], ('行ID', 'row_id'))
        ddl = ST.generate_ddl('pricelens')
        self.assertIn('CREATE DATABASE IF NOT EXISTS `pricelens`', ddl)
        for spec in ST.MYSQL_TABLE_MAP.values():
            self.assertIn(f"CREATE TABLE IF NOT EXISTS `{spec['table']}`", ddl)
        for sys_tbl in ('pl_accounts', 'pl_analytics_events', 'pl_clean_log', 'pl_backups', 'pl_backup_blobs', 'pl_kv_store'):
            self.assertIn(f'CREATE TABLE IF NOT EXISTS `{sys_tbl}`', ddl)
        # TEXT 列严禁带 DEFAULT 子句，保证 MySQL 5.7/8.0+ 全部兼容
        self.assertIsNone(re.search(r'\bTEXT\b[^,\n]*\bDEFAULT\b', ddl, re.I))

    def test_url_parsing_env_resolution_and_masking(self):
        cfg = ST.parse_db_url('mysql+pymysql://pl_user:p%40ss%23word@10.0.0.5:3307/price_db?charset=utf8mb4&ssl=1')
        self.assertEqual(
            cfg,
            {
                'host': '10.0.0.5',
                'port': 3307,
                'user': 'pl_user',
                'password': 'p@ss#word',
                'database': 'price_db',
                'charset': 'utf8mb4',
                'ssl': True,
                'unix_socket': None,
            },
        )
        self.assertEqual(ST.mask_db_url(cfg), 'mysql://pl_user:***@10.0.0.5:3307/price_db')
        self.assertEqual(ST.public_target(cfg), 'mysql://10.0.0.5:3307/price_db')
        self.assertNotIn('p@ss', ST.mask_db_url(cfg))
        self.assertNotIn('p@ss', ST.public_target(cfg))

        self.assertIsNone(ST.resolve_mysql_config(db_url=None, env={}))
        cfg2 = ST.resolve_mysql_config(env={'PRICLENS_DB_URL': 'mysql://u:pw@127.0.0.1:3306/db2'})
        self.assertEqual((cfg2['user'], cfg2['database']), ('u', 'db2'))
        cfg3 = ST.resolve_mysql_config(env={'PRICELENS_DB_URL': 'mysql://u2:pw2@127.0.0.1:3308/db3'})
        self.assertEqual((cfg3['user'], cfg3['port'], cfg3['database']), ('u2', 3308, 'db3'))
        cfg4 = ST.resolve_mysql_config(env={
            'PRICLENS_STORAGE': 'mysql',
            'PRICLENS_MYSQL_HOST': '192.168.1.9',
            'PRICLENS_MYSQL_PORT': '3309',
            'PRICLENS_MYSQL_USER': 'bi',
            'PRICLENS_MYSQL_PASSWORD': 'sec#ret&1',
            'PRICLENS_MYSQL_DATABASE': 'pl_prod',
        })
        self.assertEqual((cfg4['host'], cfg4['port'], cfg4['password'], cfg4['database']), ('192.168.1.9', 3309, 'sec#ret&1', 'pl_prod'))

        tmp_dir = tempfile.mkdtemp(prefix='pl-env-test-')
        try:
            env_path = os.path.join(tmp_dir, 'mysql.env')
            with open(env_path, 'w', encoding='utf-8') as f:
                f.write('# comment\nPRICLENS_DB_URL="mysql://alice:p%23w@127.0.0.1:3306/pl_env"\nPRICLENS_CUSTOM_HASH=abc#123\n')
            with mock.patch.dict(os.environ, {}, clear=True):
                loaded = ST.load_env_file(env_path)
                self.assertEqual(loaded['PRICLENS_CUSTOM_HASH'], 'abc#123')
                resolved = ST.resolve_mysql_config()
                self.assertEqual(resolved['database'], 'pl_env')
        finally:
            shutil.rmtree(tmp_dir, ignore_errors=True)

    def test_csv_default_zero_third_party_import(self):
        tmp_dir = tempfile.mkdtemp(prefix='pl-csv-nodep-')
        try:
            with mock.patch.dict(sys.modules, {'pymysql': None}):
                st = ST.create_storage(tmp_dir, env={})
                self.assertIsInstance(st, ST.CsvStorage)
                self.assertEqual((st.mode, st.target_label), ('csv', 'data/tables'))
        finally:
            shutil.rmtree(tmp_dir, ignore_errors=True)

    def test_transaction_rollback_and_smart_diff_without_truncate(self):
        # 1) 失败回滚：不提交且禁止 TRUNCATE TABLE
        fake_conn = _FakeConn(fail_on='pl_time')
        mysql = ST.MySqlStorage({'host': '127.0.0.1', 'port': 3306, 'user': 'root', 'password': '', 'database': 'tdb'},
                                ensure_schema_on_init=False)
        mysql._schema_ready = True
        mysql._conn = fake_conn
        promo_rows = [{'行ID': 'H0000001', '国家': 'SA', '促销名': 'A', '开始': '2026-11-01', '结束': '2026-11-02', '关联平台': ''}]
        time_rows = [{'行ID': 'W0000001', '周': '2026W46', '起始日(周一)': '2026-11-09', '结束日(周日)': '2026-11-15', '月': '202611', '季': '2026Q4'}]
        with self.assertRaises(ST.TableCommitError) as ctx:
            mysql.commit_tables({
                '大促表': (T.TABLES['大促表']['columns'], promo_rows),
                '时间匹配': (T.TABLES['时间匹配']['columns'], time_rows),
            })
        self.assertEqual(ctx.exception.written, [])
        self.assertEqual(ctx.exception.not_written, ['大促表', '时间匹配'])
        self.assertEqual((fake_conn.begins, fake_conn.commits, fake_conn.rollbacks), (1, 0, 1))
        self.assertFalse(any('TRUNCATE' in sql.upper() for sql, _ in fake_conn.executed))

        # 2) 大表小增量走 smart diff（DELETE IN + ON DUPLICATE KEY UPDATE）
        fake_conn2 = _FakeConn()
        mysql2 = ST.MySqlStorage({'host': '127.0.0.1', 'port': 3306, 'user': 'root', 'password': '', 'database': 'tdb'},
                                 ensure_schema_on_init=False)
        mysql2._schema_ready = True
        mysql2._conn = fake_conn2
        cols = list(T.TABLES['时间匹配']['columns'])
        old_rows = [
            {'行ID': f'W{i:07d}', '周': f'2026W{i % 50 + 1:02d}', '起始日(周一)': '2026-01-01',
             '结束日(周日)': '2026-01-07', '月': '202601', '季': '2026Q1'}
            for i in range(1, 2101)
        ]
        mysql2._row_orders['时间匹配'] = {r['行ID']: idx for idx, r in enumerate(old_rows)}
        new_rows = [dict(r) for r in old_rows if r['行ID'] != 'W0000002']
        new_rows[0]['月'] = '202602'
        mysql2.commit_tables({'时间匹配': (cols, new_rows)}, prev_tables={'时间匹配': old_rows})
        sqls = [sql for sql, _ in fake_conn2.executed]
        self.assertTrue(any('WHERE `row_id` IN' in s for s in sqls))
        self.assertTrue(any('ON DUPLICATE KEY UPDATE' in s for s in sqls))
        self.assertFalse(any(s == 'DELETE FROM `pl_time`' for s in sqls))

    def test_migrate_cli_export_ddl(self):
        proc = subprocess.run(
            [sys.executable, '-X', 'utf8', os.path.join(SERVER, 'migrate_mysql.py'), 'export-ddl', '--database', 'pl_cli'],
            capture_output=True, text=True, check=False,
        )
        self.assertEqual(proc.returncode, 0, proc.stderr)
        self.assertIn('CREATE DATABASE IF NOT EXISTS `pl_cli`', proc.stdout)
        self.assertIn('CREATE TABLE IF NOT EXISTS `pl_price_main`', proc.stdout)


_LOCAL_MYSQL = _probe_local_mysql()


@unittest.skipIf(_LOCAL_MYSQL is None, '本机未运行可用 root 连接的 MySQL 或未安装 PyMySQL，跳过真实库集成测试')
class MySqlRealIntegrationTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.db_name = f'pricelens_test_{uuid.uuid4().hex[:8]}'
        cls.cfg = {
            'host': _LOCAL_MYSQL.get('host', '127.0.0.1'),
            'port': int(_LOCAL_MYSQL.get('port', 3306)),
            'user': _LOCAL_MYSQL.get('user', 'root'),
            'password': _LOCAL_MYSQL.get('password', ''),
            'database': cls.db_name,
            'charset': 'utf8mb4',
            'ssl': False,
            'unix_socket': _LOCAL_MYSQL.get('unix_socket'),
        }
        if cls.cfg.get('unix_socket'):
            cls.db_url = f"mysql://{cls.cfg['user']}@{cls.cfg['host']}:{cls.cfg['port']}/{cls.db_name}?unix_socket={cls.cfg['unix_socket']}"
        else:
            cls.db_url = f"mysql://{cls.cfg['user']}@{cls.cfg['host']}:{cls.cfg['port']}/{cls.db_name}"
        cls.csv_dir = tempfile.mkdtemp(prefix='pl-mysql-csv-')
        cls.rt_dir = tempfile.mkdtemp(prefix='pl-mysql-rt-')
        cls.export_dir = tempfile.mkdtemp(prefix='pl-mysql-exp-')
        write_fixture(cls.csv_dir)
        # 写入一组账号与运行配置用于验证全量迁移
        auth_tmp = A.Auth(cls.csv_dir, lan_mode=False)
        accts = [A.make_account(u, pw, r, dn, must_change_password=False) for u, pw, r, dn in A.DEFAULT_ACCOUNTS]
        auth_tmp._write(accts)
        with open(os.path.join(cls.csv_dir, 'clean-config.json'), 'w', encoding='utf-8') as f:
            json.dump({'outlier_factor': 2.2, 'mom_ratio': 0.25}, f)
        an_tmp = AN.Analytics(cls.csv_dir)
        an_tmp.record({'type': 'login_ok', 'user': 'admin', 'role': 'admin', 'ip': '127.0.0.1'})

    @classmethod
    def tearDownClass(cls):
        try:
            import pymysql  # type: ignore
            params = {k: v for k, v in cls.cfg.items() if k in ('host', 'port', 'user', 'password', 'charset', 'unix_socket') and v is not None}
            conn = pymysql.connect(**params)
            try:
                with conn.cursor() as cur:
                    cur.execute(f'DROP DATABASE IF EXISTS `{cls.db_name}`')
                conn.commit()
            finally:
                conn.close()
        except Exception:
            pass
        for d in (cls.csv_dir, cls.rt_dir, cls.export_dir):
            shutil.rmtree(d, ignore_errors=True)

    def _run_cli(self, *args):
        return subprocess.run(
            [sys.executable, '-X', 'utf8', os.path.join(SERVER, 'migrate_mysql.py'), *args],
            capture_output=True, text=True, check=False,
        )

    def test_01_migrate_csv_to_mysql_and_verify_store_auth_analytics(self):
        res = self._run_cli('csv-to-mysql', '--data-dir', self.csv_dir, '--db-url', self.db_url)
        self.assertEqual(res.returncode, 0, res.stderr + res.stdout)
        self.assertIn('核对通过：tablesVersion=', res.stdout)

        # 未加 --force 再次导入应安全拒绝覆盖
        denied = self._run_cli('csv-to-mysql', '--data-dir', self.csv_dir, '--db-url', self.db_url)
        self.assertNotEqual(denied.returncode, 0)
        self.assertIn('--force', denied.stderr)

        csv_store = Store(self.csv_dir)
        ms = ST.create_storage(self.rt_dir, db_url=self.db_url)
        self.addCleanup(ms.close)
        self.assertEqual(ms.mode, 'mysql')
        mysql_store = Store(self.rt_dir, storage=ms)

        # tablesVersion 与 pack 摘要精确一致
        self.assertEqual(mysql_store.tables_version(), csv_store.tables_version())
        self.assertEqual(mysql_store.pack['tablesVersion'], csv_store.pack['tablesVersion'])
        self.assertEqual(mysql_store.clean_config()['outlier_factor'], 2.2)

        # 状态检查 CLI
        st_res = self._run_cli('status', '--db-url', self.db_url)
        self.assertEqual(st_res.returncode, 0, st_res.stderr)
        self.assertIn(csv_store.tables_version(), st_res.stdout)

        # 清洁检查配置与忽略日志持久化
        mysql_store.set_clean_config({'outlier_factor': 1.9})
        self.assertEqual(Store(self.rt_dir, storage=ms).clean_config()['outlier_factor'], 1.9)
        issues = mysql_store.clean_issues()
        if issues:
            mysql_store.ignore_issues([issues[0]['id']], note='mysql-ignore-test', operator='admin')
            logs = Store(self.rt_dir, storage=ms).clean_log()
            self.assertEqual(logs[-1]['备注'], 'mysql-ignore-test')

        # 对比品牌配置重排 & 写入备份 & restore 全事务回滚
        before_ver = mysql_store.tables_version()
        out = mysql_store.apply(
            '价格主表',
            [(2, price_row('', '2026W46', '2026-11-11', 'SA', '手机', 'HUAWEI', 'Pura 80', 2950, c1='12+256GB', batch='2'))],
            reason='mysql-test-add',
            operator='admin',
        )
        self.assertIsNotNone(out['backupId'])
        # 应该触发了自动补录将 R0000001 置为已补录
        self.assertEqual(mysql_store.tables['补采任务'][0]['状态'], '已补录')
        self.assertEqual(Store(self.rt_dir, storage=ms).tables['补采任务'][0]['状态'], '已补录')

        # 恢复写前备份，tablesVersion 应精确回滚
        restored = mysql_store.restore(out['backupId'], operator='admin')
        self.assertEqual(restored['tablesVersion'], before_ver)
        self.assertEqual(Store(self.rt_dir, storage=ms).tables_version(), before_ver)

        # 对比品牌配置同批对调重排 + 顺序持久化
        mysql_store.apply('产品树', [(1, {'产业': '手机', '品牌': 'XIAOMI', '型号': 'Xiaomi 15', '系列': 'Digital'})], reason='add-xiaomi-for-rank-swap')
        b_out = mysql_store.apply(
            '对比品牌配置',
            [
                (1, {'行ID': 'D0000001', '排序': '2'}),
                (2, {'国家编码': '', '产业': '手机', '排序': '1', '品牌': 'XIAOMI', '备注': '置顶'}),
            ],
            reason='mysql-brand-swap',
            operator='admin',
            patch=True,
        )
        self.assertEqual(b_out['summary']['new'], 1)
        self.assertEqual(b_out['summary']['update'], 1)
        ms_reload = Store(self.rt_dir, storage=ms)
        ranks = {(r['品牌'], r['排序']) for r in ms_reload.tables['对比品牌配置']}
        self.assertEqual(ranks, {('XIAOMI', '1'), ('SAMSUNG', '2')})

        # Auth CRUD + 重新实例化持久化
        auth_mgr = A.Auth(self.rt_dir, storage=ms)
        self.assertIsNotNone(auth_mgr.login('admin', '123', ip='127.0.0.1'))
        auth_mgr.create_user('mysql_op', 'pass1234', 'operator', display_name='MySQL Ops')
        auth_mgr2 = A.Auth(self.rt_dir, storage=ms)
        tok, info = auth_mgr2.login('mysql_op', 'pass1234', ip='127.0.0.1')
        self.assertEqual(info['role'], 'operator')
        self.assertIsNotNone(auth_mgr2.session(tok))
        auth_mgr2.delete_user('mysql_op', actor='admin')

        # Analytics record + summary + reload
        an_mgr = AN.Analytics(self.rt_dir, storage=ms)
        an_mgr.record({'type': 'pageview', 'user': 'admin', 'role': 'admin', 'ip': '127.0.0.1', 'page': 'dashboard', 'country': 'SA'})
        an_mgr2 = AN.Analytics(self.rt_dir, storage=ms)
        summ = an_mgr2.summary(days=7, users_map=auth_mgr2.users_map())
        self.assertGreaterEqual(summ['totals']['totalViews'], 1)

    def test_02_http_server_mysql_roundtrip_and_export_csv(self):
        # 写入一个临时 env 文件验证 --env-file 与敏感口令不泄露
        env_file = os.path.join(self.rt_dir, 'mysql.env')
        with open(env_file, 'w', encoding='utf-8') as f:
            f.write(f'PRICLENS_DB_URL="{self.db_url}"\n')

        port = free_port()
        log_path = os.path.join(self.rt_dir, 'http.log')
        env = dict(os.environ, PRICLENS_PORT=str(port), PRICLENS_DATA_DIR=self.rt_dir)
        logf = open(log_path, 'w', encoding='utf-8')
        proc = subprocess.Popen(
            [sys.executable, '-X', 'utf8', '-u', os.path.join(SERVER, 'server.py'), '--env-file', env_file],
            env=env, stdout=logf, stderr=subprocess.STDOUT,
        )
        try:
            ready = False
            deadline = time.time() + 25
            while time.time() < deadline:
                try:
                    c = http.client.HTTPConnection('127.0.0.1', port, timeout=2)
                    c.request('GET', '/api/ping')
                    r = c.getresponse()
                    ping = json.loads(r.read().decode('utf-8'))
                    c.close()
                    if r.status == 200 and ping.get('ok'):
                        ready = True
                        break
                except OSError:
                    time.sleep(0.2)
            self.assertTrue(ready, 'MySQL mode HTTP server failed to start')
            self.assertEqual(ping['storage'], 'mysql')

            # 登录并验证 /api/server-info / /api/pack / 写表持久化
            c = http.client.HTTPConnection('127.0.0.1', port, timeout=5)
            c.request('POST', '/api/auth/login', json.dumps({'username': 'admin', 'password': '123'}), {'Content-Type': 'application/json'})
            r = c.getresponse()
            r.read()
            self.assertEqual(r.status, 200)
            cookie = r.getheader('Set-Cookie').split(';', 1)[0]

            c.request('GET', '/api/server-info', headers={'Cookie': cookie})
            sinfo = json.loads(c.getresponse().read().decode('utf-8'))
            self.assertEqual(sinfo['storage'], 'mysql')
            self.assertIn(self.db_name, sinfo['storageTarget'])

            c.request('GET', '/api/pack', headers={'Cookie': cookie})
            pr = c.getresponse()
            pack = json.loads(pr.read().decode('utf-8'))
            self.assertEqual(pr.status, 200)
            self.assertEqual(pack['kind'], 'pricelens-data-pack')

            # 新增一条大促行并确认持久化至 MySQL
            c.request(
                'POST',
                '/api/tables/%E5%A4%A7%E4%BF%83%E8%A1%A8/rows',
                json.dumps({
                    'upserts': [{'国家': 'SA', '促销名': 'MySQL大促验证', '开始': '2026-12-01', '结束': '2026-12-05', '关联平台': ''}],
                    'deletes': [],
                    'reason': 'http-mysql-test',
                }),
                {'Content-Type': 'application/json', 'Cookie': cookie, 'If-Match': f'"{sinfo["tablesVersion"]}"'},
            )
            wr = c.getresponse()
            wbody = json.loads(wr.read().decode('utf-8'))
            self.assertEqual(wr.status, 200, wbody)
            c.close()

            ms_check = ST.MySqlStorage(self.cfg, data_dir=self.rt_dir)
            try:
                _, promo_rows = ms_check.load_table('大促表')
                self.assertTrue(any(row['促销名'] == 'MySQL大促验证' for row in promo_rows))
            finally:
                ms_check.close()
        finally:
            proc.terminate()
            try:
                proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                proc.kill()
            logf.close()

        # 验证 mysql-to-csv 回导一致
        exp_res = self._run_cli('mysql-to-csv', '--data-dir', self.export_dir, '--db-url', self.db_url)
        self.assertEqual(exp_res.returncode, 0, exp_res.stderr + exp_res.stdout)
        self.assertIn('核对通过：tablesVersion=', exp_res.stdout)
        exp_store = Store(self.export_dir)
        self.assertTrue(any(row['促销名'] == 'MySQL大促验证' for row in exp_store.tables['大促表']))

    def test_03_large_table_smart_diff_and_analytics_trim(self):
        # 在独立临时 DB 测 2200 行 smart-diff 与 Analytics trim（不污染上面的 fixture）
        ms = ST.MySqlStorage(self.cfg, data_dir=self.rt_dir)
        self.addCleanup(ms.close)
        cols = list(T.TABLES['时间匹配']['columns'])
        rows = [
            {'行ID': f'W{i:07d}', '周': f'2026W{i % 50 + 1:02d}', '起始日(周一)': '2026-01-01',
             '结束日(周日)': '2026-01-07', '月': '202601', '季': '2026Q1'}
            for i in range(1, 2105)
        ]
        ms.commit_tables({'时间匹配': (cols, rows)})
        _, loaded = ms.load_table('时间匹配')
        self.assertEqual(len(loaded), 2104)
        updated = [dict(r) for r in loaded if r['行ID'] != 'W0000010']
        updated[0]['月'] = '202612'
        updated.append({'行ID': 'W0009999', '周': '2026W52', '起始日(周一)': '2026-12-21', '结束日(周日)': '2026-12-27', '月': '202612', '季': '2026Q4'})
        ms.commit_tables({'时间匹配': (cols, updated)}, prev_tables={'时间匹配': loaded})
        _, reloaded = ms.load_table('时间匹配')
        self.assertEqual([r['行ID'] for r in reloaded], [r['行ID'] for r in updated])
        self.assertEqual(reloaded[0]['月'], '202612')
        self.assertEqual(reloaded[-1]['行ID'], 'W0009999')

        # Analytics trim 测试
        an = AN.Analytics(self.rt_dir, storage=ms)
        with mock.patch.object(AN, 'MAX_LINES', 5), mock.patch.object(AN, 'KEEP_LINES', 3):
            for idx in range(7):
                an.record({'type': 'pageview', 'user': f'u{idx}', 'role': 'viewer', 'ip': '127.0.0.1', 'page': 'dashboard'})
        events = ms.load_analytics_events()
        self.assertLessEqual(len(events), 5)
        self.assertGreaterEqual(len(events), 3)
