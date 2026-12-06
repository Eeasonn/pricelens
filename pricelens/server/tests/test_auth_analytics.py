"""三层 RBAC、账号管理、登录限流、访问运营统计与局域网服务信息测试。
运行：python3 -m unittest discover -s server/tests -v
"""
import csv
import http.client
import io
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
import unittest
import urllib.parse

HERE = os.path.dirname(os.path.abspath(__file__))
SERVER = os.path.dirname(HERE)
sys.path.insert(0, HERE)
sys.path.insert(0, SERVER)

import analytics as AN  # noqa: E402
import auth as A  # noqa: E402
import server as S  # noqa: E402
from test_data_service import free_port, write_fixture  # noqa: E402


class AuthUnitTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp(prefix='pl-auth-unit-')

    def tearDown(self):
        shutil.rmtree(self.dir, ignore_errors=True)

    def test_seed_accounts_and_legacy_4key_compat(self):
        mgr = A.Auth(self.dir)
        users = mgr.list_users()
        self.assertEqual(
            [u['username'] for u in users],
            ['dickson', 'admin', 'editor', 'viewer', 'priceagent@agent.com', 'priceagent'],
        )
        for u in users:
            self.assertNotIn('salt', u)
            self.assertNotIn('hash', u)
            self.assertEqual(set(u.keys()), {'username', 'displayName', 'role', 'disabled', 'createdAt', 'lastLoginAt'})
        # 两位新增业务访客账号均可正常登录且角色为 viewer
        for uname, pwd in (('priceagent@agent.com', 'priceagent'), ('priceagent', '123')):
            hit = mgr.login(uname, pwd, ip='127.0.0.1')
            self.assertIsNotNone(hit)
            _, user_info = hit
            self.assertEqual(user_info['role'], 'viewer')

        # 兼容旧 4 键 accounts.json（无 displayName / disabled / createdAt / lastLoginAt）
        legacy_dir = tempfile.mkdtemp(prefix='pl-auth-legacy-')
        try:
            salt = '01' * 16
            legacy = [{'username': 'oldadmin', 'salt': salt, 'hash': A._hash('secret12', salt), 'role': 'admin'}]
            with open(os.path.join(legacy_dir, 'accounts.json'), 'w', encoding='utf-8') as f:
                json.dump(legacy, f)
            mgr2 = A.Auth(legacy_dir)
            u = mgr2.list_users()[0]
            self.assertEqual((u['username'], u['role'], u['disabled'], u['displayName'], u['lastLoginAt']),
                             ('oldadmin', 'admin', False, '', None))
            hit = mgr2.login('oldadmin', 'secret12', ip='10.0.0.5')
            self.assertIsNotNone(hit)
            self.assertIsNotNone(mgr2.list_users()[0]['lastLoginAt'])
        finally:
            shutil.rmtree(legacy_dir, ignore_errors=True)

    def test_user_crud_validation_and_last_admin_protection(self):
        mgr = A.Auth(self.dir)
        # 校验账号名 / 密码 / 角色
        with self.assertRaises(ValueError):
            mgr.create_user('a', '123456', 'viewer')  # 过短
        with self.assertRaises(ValueError):
            mgr.create_user('bad user!', '123456', 'viewer')  # 非法字符
        with self.assertRaises(ValueError):
            mgr.create_user('alice', '12345', 'viewer')  # 密码 < 6
        with self.assertRaises(ValueError):
            mgr.create_user('alice', '123456', 'superuser')  # 未知角色

        created = mgr.create_user('alice', 'pass1234', 'operator', display_name='Alice')
        self.assertEqual((created['username'], created['role'], created['displayName']), ('alice', 'operator', 'Alice'))
        with self.assertRaises(A.AuthError) as ctx:
            mgr.create_user('alice', 'pass1234', 'viewer')
        self.assertEqual(ctx.exception.code, 'duplicate')

        # 两个默认管理员：可以删掉 dickson，剩下 admin 成为最后一个启用管理员
        self.assertTrue(mgr.delete_user('dickson', actor='admin'))
        # 禁止自删
        with self.assertRaises(A.AuthError) as ctx:
            mgr.delete_user('admin', actor='admin')
        self.assertEqual(ctx.exception.code, 'self_delete')
        # 最后一个启用管理员不能被降权或停用
        with self.assertRaises(A.AuthError) as ctx:
            mgr.update_user('admin', role='operator')
        self.assertEqual(ctx.exception.code, 'last_admin')
        with self.assertRaises(A.AuthError) as ctx:
            mgr.update_user('admin', disabled=True)
        self.assertEqual(ctx.exception.code, 'last_admin')
        # 即使他人尝试删除最后一个启用管理员也禁止
        with self.assertRaises(A.AuthError) as ctx:
            mgr.delete_user('admin', actor='alice')
        self.assertEqual(ctx.exception.code, 'last_admin')

    def test_disabled_role_change_password_reset_revoke_sessions_and_rate_limit(self):
        mgr = A.Auth(self.dir)
        mgr.create_user('bob', 'init1234', 'operator', display_name='Bob')
        tok1, _ = mgr.login('bob', 'init1234', ip='192.168.1.10')
        self.assertIsNotNone(mgr.session(tok1))

        # 改角色立即踢下线
        mgr.update_user('bob', role='viewer')
        self.assertIsNone(mgr.session(tok1))

        # 停用后会话撤销且登录抛 disabled(403)
        tok2, _ = mgr.login('bob', 'init1234', ip='192.168.1.10')
        mgr.update_user('bob', disabled=True)
        self.assertIsNone(mgr.session(tok2))
        with self.assertRaises(A.AuthError) as ctx:
            mgr.login('bob', 'init1234', ip='192.168.1.10')
        self.assertEqual((ctx.exception.code, ctx.exception.status), ('disabled', 403))

        # 重新启用并重置密码
        mgr.update_user('bob', disabled=False, password='newpass88')
        self.assertIsNone(mgr.login('bob', 'init1234', ip='192.168.1.10'))
        tok_a, _ = mgr.login('bob', 'newpass88', ip='192.168.1.10')
        tok_b, _ = mgr.login('bob', 'newpass88', ip='192.168.1.11')
        # 改自己密码：保留当前会话 tok_a，撤销其他会话 tok_b
        mgr.change_own_password('bob', 'newpass88', 'selfpass99', keep_token=tok_a)
        self.assertIsNotNone(mgr.session(tok_a))
        self.assertIsNone(mgr.session(tok_b))
        with self.assertRaises(A.AuthError) as ctx:
            mgr.change_own_password('bob', 'wrongold', 'another99')
        self.assertEqual(ctx.exception.code, 'wrong_password')

        # 防爆破限流：同 (ip, username) 连续失败 10 次后第 11 次返回 rate_limited(429)
        for _ in range(A.RATE_LIMIT_MAX_FAILS):
            self.assertIsNone(mgr.login('bob', 'badpass', ip='192.168.1.99'))
        with self.assertRaises(A.AuthError) as ctx:
            mgr.login('bob', 'selfpass99', ip='192.168.1.99')
        self.assertEqual((ctx.exception.code, ctx.exception.status), ('rate_limited', 429))
        # 不同 IP 不受影响
        self.assertIsNotNone(mgr.login('bob', 'selfpass99', ip='192.168.1.100'))


class AnalyticsUnitTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp(prefix='pl-analytics-unit-')

    def tearDown(self):
        shutil.rmtree(self.dir, ignore_errors=True)

    def test_record_summary_and_export_csv(self):
        an = AN.Analytics(self.dir)
        an.record({'type': 'login_ok', 'user': 'admin', 'role': 'admin', 'ip': '192.168.1.2'})
        an.record({'type': 'login_fail', 'user': 'admin', 'ip': '192.168.1.9', 'detail': '账号或密码错误'})
        an.record({'type': 'pageview', 'user': 'admin', 'role': 'admin', 'ip': '192.168.1.2', 'page': 'dashboard', 'country': 'SA'})
        an.record({'type': 'pageview', 'user': 'viewer', 'role': 'viewer', 'ip': '192.168.1.3', 'page': 'overview', 'country': 'SA'})
        an.record({'type': 'pageview', 'user': 'viewer', 'role': 'viewer', 'ip': '192.168.1.3', 'page': 'dashboard', 'country': 'DE'})
        an.record({'type': 'export', 'user': 'editor', 'role': 'operator', 'ip': '192.168.1.4', 'page': 'config', 'section': 'price', 'detail': '导出价格主表'})

        # 重新加载确认 JSONL 持久化
        an2 = AN.Analytics(self.dir)
        users_map = {
            'admin': {'displayName': '系统管理员', 'role': 'admin'},
            'viewer': {'displayName': '业务访客', 'role': 'viewer'},
            'editor': {'displayName': '数据维护员', 'role': 'operator'},
        }
        s = an2.summary(days=7, users_map=users_map)
        self.assertEqual(s['days'], 7)
        self.assertEqual(len(s['daily']), 7)
        totals = s['totals']
        self.assertEqual(totals['totalViews'], 3)
        self.assertEqual(totals['uniqueUsers'], 3)
        self.assertEqual(totals['uniqueIps'], 3)
        self.assertEqual(totals['todayViews'], 3)
        self.assertEqual(totals['todayUsers'], 3)
        self.assertEqual(totals['activeUsers7d'], 3)
        self.assertEqual(totals['totalLogins'], 1)
        self.assertEqual(totals['failedLogins'], 1)
        self.assertEqual(totals['totalExports'], 1)
        self.assertEqual(s['byUser'][0]['user'], 'admin')  # 1 view + 1 login = 2 (ties viewer 2 views, admin < viewer alphabetically)
        self.assertEqual(s['byUser'][0]['displayName'], '系统管理员')
        self.assertEqual(s['byUser'][0]['topCountry'], 'SA')
        self.assertEqual(s['byPage'][0]['page'], 'dashboard')
        self.assertEqual(s['byPage'][0]['label'], '价格走势')
        self.assertEqual(s['byPage'][0]['views'], 2)
        self.assertEqual(s['byCountry'][0]['country'], 'SA')
        self.assertEqual(s['byCountry'][0]['views'], 2)
        self.assertEqual(len(s['recent']), 6)

        csv_bytes = an2.export_csv(days=7)
        self.assertTrue(csv_bytes.startswith(b'\xef\xbb\xbf'))
        rows = list(csv.reader(io.StringIO(csv_bytes.decode('utf-8-sig'))))
        self.assertEqual(rows[0], ['时间', '事件类型', '账号', '角色', 'IP', '页面', '国家', '详情'])
        self.assertEqual(len(rows), 7)  # header + 6 events


class RbacAnalyticsLanHttpTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.dir = tempfile.mkdtemp(prefix='pl-rbac-e2e-')
        write_fixture(cls.dir)
        # 显式预置已完成首登改密的测试账号（--lan 模式下未改密默认账号会被服务端 403 门禁拦在改密接口之外）
        mgr = A.Auth(cls.dir, lan_mode=False)
        accts = [A.make_account(u, pw, role, dn, must_change_password=False) for u, pw, role, dn in A.DEFAULT_ACCOUNTS]
        mgr._write(accts)
        cls.port = free_port()
        env = dict(os.environ, PRICLENS_PORT=str(cls.port), PRICLENS_DATA_DIR=cls.dir)
        cls.log = open(os.path.join(cls.dir, 'server.log'), 'w', encoding='utf-8')
        cls.proc = subprocess.Popen(
            [sys.executable, '-X', 'utf8', '-u', os.path.join(SERVER, 'server.py'), '--lan'],
            env=env,
            stdout=cls.log,
            stderr=subprocess.STDOUT,
        )
        deadline = time.time() + 30
        while time.time() < deadline:
            try:
                if cls.req('GET', '/api/ping')[0] == 200:
                    return
            except OSError:
                time.sleep(0.2)
        raise RuntimeError('LAN 测试服务器没有起来')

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

    def login(self, user, pw):
        status, body, headers = self.req('POST', '/api/auth/login', {'username': user, 'password': pw})
        self.assertEqual(status, 200, (user, body))
        return headers['Set-Cookie'].split(';')[0]

    def test_01_server_info_lan_and_unauthenticated_401(self):
        # 未登录访问受保护新接口一律 401
        for method, path in (
            ('GET', '/api/server-info'),
            ('GET', '/api/users'),
            ('POST', '/api/users'),
            ('GET', '/api/analytics/summary'),
            ('GET', '/api/analytics/export'),
            ('POST', '/api/analytics/event'),
            ('POST', '/api/auth/change-password'),
        ):
            status, _, _ = self.req(method, path, {} if method == 'POST' else None)
            self.assertEqual(status, 401, (method, path))

        # 任意已登录角色（含 viewer）均可读 /api/server-info
        vc = self.login('viewer', '123456')
        status, info, _ = self.req('GET', '/api/server-info', cookie=vc)
        self.assertEqual(status, 200)
        self.assertEqual(info['host'], '0.0.0.0')
        self.assertEqual(info['port'], self.port)
        self.assertEqual(info['localUrl'], f'http://127.0.0.1:{self.port}')
        self.assertIsInstance(info['lanUrls'], list)
        self.assertTrue(info['tablesVersion'])
        # get_lan_ipv4s 返回的所有地址必须是非回环合法 IPv4
        for ip in S.get_lan_ipv4s():
            self.assertFalse(ip.startswith('127.'))
            self.assertFalse(ip.startswith('169.254.'))
            self.assertIn(f'http://{ip}:{self.port}', info['lanUrls'])

    def test_02_rbac_matrix_three_roles(self):
        admin_c = self.login('admin', '123')
        op_c = self.login('editor', '123456')
        viewer_c = self.login('viewer', '123456')
        promo = urllib.parse.quote('大促表')

        # viewer：tables & clean-check & backups & users & analytics/summary 全部 403
        for method, path in (
            ('GET', '/api/tables'),
            ('GET', f'/api/tables/{promo}'),
            ('GET', f'/api/tables/{promo}/export?format=csv'),
            ('POST', f'/api/tables/{promo}/rows'),
            ('GET', '/api/clean-check'),
            ('GET', '/api/backups'),
            ('GET', '/api/users'),
            ('GET', '/api/analytics/summary'),
            ('GET', '/api/analytics/export'),
        ):
            status, _, _ = self.req(method, path, {'upserts': []} if method == 'POST' else None, cookie=viewer_c, raw=(path.endswith('csv') or 'export' in path))
            self.assertEqual(status, 403, ('viewer', method, path))

        # operator：tables & clean-check 200，backups & users & analytics/summary & analytics/export 403
        self.assertEqual(self.req('GET', '/api/tables', cookie=op_c)[0], 200)
        self.assertEqual(self.req('GET', f'/api/tables/{promo}/export?format=csv', cookie=op_c, raw=True)[0], 200)
        self.assertEqual(self.req('GET', '/api/clean-check', cookie=op_c)[0], 200)
        for method, path in (
            ('GET', '/api/backups'),
            ('POST', '/api/backups/nope/restore'),
            ('GET', '/api/users'),
            ('POST', '/api/users'),
            ('GET', '/api/analytics/summary'),
            ('GET', '/api/analytics/export'),
        ):
            status, _, _ = self.req(method, path, {} if method == 'POST' else None, cookie=op_c, raw='export' in path)
            self.assertEqual(status, 403, ('operator', method, path))

        # admin：全部 200
        self.assertEqual(self.req('GET', '/api/users', cookie=admin_c)[0], 200)
        self.assertEqual(self.req('GET', '/api/backups', cookie=admin_c)[0], 200)
        self.assertEqual(self.req('GET', '/api/analytics/summary', cookie=admin_c)[0], 200)

    def test_03_user_management_lifecycle_and_password_change(self):
        admin_c = self.login('admin', '123')
        # 创建用户
        status, body, _ = self.req('POST', '/api/users', {
            'username': 'colleague1', 'password': 'password1', 'role': 'operator', 'displayName': '同事一号'
        }, cookie=admin_c)
        self.assertEqual((status, body['ok'], body['user']['role']), (200, True, 'operator'))
        self.assertNotIn('hash', body['user'])
        self.assertNotIn('salt', body['user'])

        # 重复创建 → 409
        status, _, _ = self.req('POST', '/api/users', {
            'username': 'colleague1', 'password': 'password1', 'role': 'viewer'
        }, cookie=admin_c)
        self.assertEqual(status, 409)

        # 新用户登录并在两个会话中保持登录，改自己密码保留当前会话、踢掉另一个
        c1 = self.login('colleague1', 'password1')
        c2 = self.login('colleague1', 'password1')
        self.assertEqual(self.req('POST', '/api/auth/change-password', {'oldPassword': 'wrong', 'newPassword': 'password2'}, cookie=c1)[0], 400)
        self.assertEqual(self.req('POST', '/api/auth/change-password', {'oldPassword': 'password1', 'newPassword': 'short'}, cookie=c1)[0], 400)
        self.assertEqual(self.req('POST', '/api/auth/change-password', {'oldPassword': 'password1', 'newPassword': 'password2'}, cookie=c1)[0], 200)
        self.assertEqual(self.req('GET', '/api/auth/me', cookie=c1)[0], 200)
        self.assertEqual(self.req('GET', '/api/auth/me', cookie=c2)[0], 401)

        # 管理员停用该用户：现有会话立即失效，再登录回 403
        status, body, _ = self.req('POST', '/api/users/colleague1', {'disabled': True}, cookie=admin_c)
        self.assertEqual((status, body['user']['disabled']), (200, True))
        self.assertEqual(self.req('GET', '/api/auth/me', cookie=c1)[0], 401)
        status, body, _ = self.req('POST', '/api/auth/login', {'username': 'colleague1', 'password': 'password2'})
        self.assertEqual(status, 403)
        self.assertIn('停用', body['error'])

        # 自删拒绝
        self.assertEqual(self.req('POST', '/api/users/admin/delete', {}, cookie=admin_c)[0], 400)

        # 删除测试用户
        self.assertEqual(self.req('POST', '/api/users/colleague1/delete', {}, cookie=admin_c)[0], 200)
        _, ul, _ = self.req('GET', '/api/users', cookie=admin_c)
        self.assertNotIn('colleague1', [u['username'] for u in ul['users']])

    def test_04_rate_limit_http_429(self):
        for _ in range(A.RATE_LIMIT_MAX_FAILS):
            status, _, _ = self.req('POST', '/api/auth/login', {'username': 'ratetest_user', 'password': 'wrong'})
            self.assertEqual(status, 401)
        status, body, _ = self.req('POST', '/api/auth/login', {'username': 'ratetest_user', 'password': 'wrong'})
        self.assertEqual(status, 429, body)

    def test_05_analytics_events_summary_and_csv_export(self):
        admin_c = self.login('admin', '123')
        viewer_c = self.login('viewer', '123456')

        # 客户端上报 pageview 与 export；非法事件类型拒绝 400
        self.assertEqual(self.req('POST', '/api/analytics/event', {'type': 'login_ok'}, cookie=viewer_c)[0], 400)
        self.assertEqual(self.req('POST', '/api/analytics/event', {
            'type': 'pageview', 'page': 'dashboard', 'country': 'SA', 'industry': 'phone'
        }, cookie=viewer_c)[0], 200)
        self.assertEqual(self.req('POST', '/api/analytics/event', {
            'type': 'export', 'page': 'dashboard', 'country': 'SA', 'detail': '导出价格明细'
        }, cookie=viewer_c)[0], 200)

        status, summary, _ = self.req('GET', '/api/analytics/summary?days=7', cookie=admin_c)
        self.assertEqual(status, 200)
        self.assertEqual(summary['days'], 7)
        self.assertGreaterEqual(summary['totals']['totalViews'], 1)
        self.assertGreaterEqual(summary['totals']['totalLogins'], 2)
        self.assertGreaterEqual(summary['totals']['failedLogins'], A.RATE_LIMIT_MAX_FAILS)
        self.assertGreaterEqual(summary['totals']['totalExports'], 1)
        self.assertTrue(any(p['page'] == 'dashboard' and p['label'] == '价格走势' for p in summary['byPage']))
        self.assertTrue(any(c['country'] == 'SA' for c in summary['byCountry']))

        status, csv_bytes, headers = self.req('GET', '/api/analytics/export?days=7', cookie=admin_c, raw=True)
        self.assertEqual(status, 200)
        self.assertIn('attachment', headers['Content-Disposition'])
        self.assertTrue(csv_bytes.startswith(b'\xef\xbb\xbf'))
        rows = list(csv.reader(io.StringIO(csv_bytes.decode('utf-8-sig'))))
        self.assertEqual(rows[0], ['时间', '事件类型', '账号', '角色', 'IP', '页面', '国家', '详情'])
        self.assertGreater(len(rows), 2)


if __name__ == '__main__':
    unittest.main()
