"""审计 2026-12-04（F-server-build.md）修复的回归测试 · 账号 auth.py / 访问统计 analytics.py（纯单元，不起服务器）。
覆盖：F-42 F-43 F-44（只对齐文字，不加 Secure）F-45 F-46（访问运营导出这一半）F-57。
账号全部现建、口令随机生成，不依赖 6 个默认账号和源码里的默认口令（审计 F-54）。
HTTP 层的同主题用例在 test_audit_20261204_http.py。
运行：cd pricelens && python3 -X utf8 -m unittest discover -s server/tests
"""
import csv
import io
import os
import secrets
import shutil
import sys
import tempfile
import unittest
from datetime import datetime, timedelta
from unittest import mock

SERVER = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, SERVER)

import analytics as AN  # noqa: E402
import auth as A  # noqa: E402


def pw():
    return secrets.token_urlsafe(12)  # 16 位随机口令


def fresh_auth(prefix='pl-auth-audit-'):
    """临时目录 + 现建的三个角色账号。返回 (Auth, 目录, {角色: (账号, 口令)})。"""
    d = tempfile.mkdtemp(prefix=prefix)
    mgr = A.Auth(d)
    creds = {}
    for role in A.ROLES:
        name, p = f'audit_{role}', pw()
        mgr.create_user(name, p, role)
        creds[role] = (name, p)
    return mgr, d, creds


# ---------------- F-42 ----------------

class SelfEditAuditTest(unittest.TestCase):
    def setUp(self):
        self.mgr, self.dir, self.creds = fresh_auth()
        self.admin, self.admin_pw = self.creds['admin']
        self.second_admin, self.second_pw = 'audit_admin2', pw()
        self.mgr.create_user(self.second_admin, self.second_pw, 'admin')  # 两个管理员：「最后一个管理员」保护不干扰

    def tearDown(self):
        shutil.rmtree(self.dir, ignore_errors=True)

    def codes(self, fn, *args, **kw):
        with self.assertRaises(A.AuthError) as ctx:
            fn(*args, **kw)
        return ctx.exception.code

    def test_admin_cannot_change_own_role_disable_self_or_reset_own_password(self):
        """管理员不能改自己的角色、停用自己、给自己重置口令（改自己口令走 change_own_password）。"""
        self.assertEqual(self.codes(self.mgr.update_user, self.admin, actor=self.admin, role='operator'), 'self_role')
        self.assertEqual(self.codes(self.mgr.update_user, self.admin, actor=self.admin, disabled=True), 'self_disable')
        self.assertEqual(self.codes(self.mgr.update_user, self.admin, actor=self.admin, password='whatever1'), 'self_password')
        me = next(u for u in self.mgr.list_users() if u['username'] == self.admin)
        self.assertEqual((me['role'], me['disabled']), ('admin', False))
        self.assertIsNotNone(self.mgr.login(self.admin, self.admin_pw))  # 什么都没动，原口令照常能登录

    def test_self_edit_is_fine_when_values_do_not_change(self):
        """管理台整行提交时带着原样的角色 / 状态：值没变就不算「改自己的角色」。显示名可以自己改。"""
        self.mgr.update_user(self.admin, actor=self.admin, display_name='我自己', role='admin', disabled=False)
        me = next(u for u in self.mgr.list_users() if u['username'] == self.admin)
        self.assertEqual((me['displayName'], me['role'], me['disabled']), ('我自己', 'admin', False))

    def test_editing_others_and_legacy_callers_are_unaffected(self):
        """改别人照常；不传 actor 的旧调用方照常（只拦「自己改自己」）。"""
        self.mgr.update_user(self.creds['operator'][0], actor=self.admin, role='viewer')
        self.mgr.update_user(self.creds['viewer'][0], display_name='访客')  # 没有 actor
        users = {u['username']: u for u in self.mgr.list_users()}
        self.assertEqual(users[self.creds['operator'][0]]['role'], 'viewer')
        self.assertEqual(users[self.creds['viewer'][0]]['displayName'], '访客')
        # 另一个管理员可以改我（不是「自己改自己」）
        self.mgr.update_user(self.second_admin, actor=self.admin, disabled=True)
        self.assertTrue(next(u for u in self.mgr.list_users() if u['username'] == self.second_admin)['disabled'])

    def test_new_password_cannot_equal_old(self):
        """F-43：改口令不能与原口令相同（自己改、管理员重置都一样）。"""
        viewer, viewer_pw = self.creds['viewer']
        with self.assertRaises(ValueError) as ctx:
            self.mgr.change_own_password(self.admin, self.admin_pw, self.admin_pw)
        self.assertIn('不能与原密码相同', str(ctx.exception))
        with self.assertRaises(ValueError) as ctx:
            self.mgr.update_user(viewer, password=viewer_pw, actor=self.admin)
        self.assertIn('不能与原密码相同', str(ctx.exception))
        self.assertIsNotNone(self.mgr.login(viewer, viewer_pw))  # 口令没被改动


# ---------------- F-43 ----------------

class RateLimitAuditTest(unittest.TestCase):
    def setUp(self):
        self.mgr, self.dir, self.creds = fresh_auth('pl-auth-rate-')
        self.admin, self.admin_pw = self.creds['admin']

    def tearDown(self):
        shutil.rmtree(self.dir, ignore_errors=True)

    def test_same_ip_different_usernames_hit_total_limit(self):
        """换用户名不能重新计数：同一个 IP 不论用户名，失败到上限后一律 429（口令对的也拦，不泄露账号是否存在）。"""
        with mock.patch.object(A, 'RATE_LIMIT_IP_MAX_FAILS', 5):
            for i in range(5):
                self.assertIsNone(self.mgr.login(f'ghost{i}', 'wrong-pass', ip='203.0.113.9'))
            with self.assertRaises(A.AuthError) as ctx:
                self.mgr.login('another', 'wrong-pass', ip='203.0.113.9')
            self.assertEqual((ctx.exception.code, ctx.exception.status), ('rate_limited', 429))
            with self.assertRaises(A.AuthError):
                self.mgr.login(self.admin, self.admin_pw, ip='203.0.113.9')
            # 不同 IP 不受影响（待定项 F-55：换 IP 仍然绕得过，这是按 IP 限流的固有边界）
            self.assertIsNotNone(self.mgr.login(self.admin, self.admin_pw, ip='203.0.113.10'))
            # 成功登录不会把同 IP 的总量计数洗掉
            with self.assertRaises(A.AuthError):
                self.mgr.login('whoever', 'wrong-pass', ip='203.0.113.9')

    def test_ipv6_is_counted_per_64(self):
        with mock.patch.object(A, 'RATE_LIMIT_IP_MAX_FAILS', 4):
            for i in range(4):
                self.assertIsNone(self.mgr.login('ghost', 'wrong-pass', ip=f'2001:db8:1:2::{i + 1}'))
            with self.assertRaises(A.AuthError):
                self.mgr.login(self.admin, self.admin_pw, ip='2001:db8:1:2::ffff')
            self.assertIsNotNone(self.mgr.login(self.admin, self.admin_pw, ip='2001:db8:1:3::1'))

    def test_ip_bucket(self):
        self.assertEqual(A.ip_bucket('::ffff:203.0.113.9'), '203.0.113.9')
        self.assertEqual(A.ip_bucket('2001:DB8:1:2::1'), '2001:db8:1:2::')
        self.assertEqual(A.ip_bucket('1.2.3.4'), '1.2.3.4')
        self.assertEqual(A.ip_bucket(''), '')
        self.assertEqual(A.ip_bucket('not-an-ip'), 'not-an-ip')

    def test_fail_table_is_bounded(self):
        """随机用户名 / 随机 IP 刷失败，失败表不能无限长。"""
        with mock.patch.object(A, 'RATE_LIMIT_MAX_TRACKED', 20):
            for i in range(60):
                self.assertIsNone(self.mgr.login(f'ghost{i}', 'wrong-pass', ip=f'198.18.{i // 250}.{i % 250 + 1}'))
            self.assertLessEqual(len(self.mgr._fail_attempts), 20)
        # 默认上限是常量，窗口内该拦的照拦
        self.assertEqual(A.RATE_LIMIT_MAX_TRACKED, 10_000)


# ---------------- F-44 ----------------

class CookieAndTextAuditTest(unittest.TestCase):
    def test_cookie_flags(self):
        """明文 HTTP：Cookie 不加 Secure（加了浏览器就不会回传，登录直接失效）；HttpOnly / SameSite 照旧。"""
        cookie = A.set_cookie('tok')
        self.assertIn('HttpOnly; SameSite=Strict; Path=/', cookie)
        self.assertNotIn('Secure', cookie)

    def test_username_message_matches_the_regex(self):
        d = tempfile.mkdtemp(prefix='pl-auth-text-')
        try:
            mgr = A.Auth(d)
            with self.assertRaises(ValueError) as ctx:
                mgr.create_user('a', pw(), 'viewer')
            self.assertIn('2-64', str(ctx.exception))
            self.assertEqual(A.USERNAME_RE.pattern, r'^[A-Za-z0-9_.@-]{2,64}$')
        finally:
            shutil.rmtree(d, ignore_errors=True)


# ---------------- F-45 / F-46 / F-57 ----------------

class AnalyticsAuditTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp(prefix='pl-analytics-audit-')
        self.clock = datetime(2026, 12, 4, 10, 0, 0)

    def tearDown(self):
        shutil.rmtree(self.dir, ignore_errors=True)

    def engine(self):
        return AN.Analytics(self.dir, now=lambda: self.clock)

    @staticmethod
    def export_rows(an, days=7):
        return list(csv.reader(io.StringIO(an.export_csv(days=days).decode('utf-8-sig'))))

    def test_now_is_injectable(self):
        """F-57：「今天」由注入的时钟决定，不再依赖真实时钟（跨零点不再偶发红）。"""
        an = self.engine()
        an.record({'type': 'pageview', 'user': 'u1', 'page': 'dashboard', 'country': 'SA'})
        an.record({'type': 'pageview', 'user': 'u2', 'page': 'overview', 'country': 'SA'})
        self.assertEqual([ev['ts'] for ev in an._read_events()], ['2026-12-04 10:00:00'] * 2)  # 事件时间也取注入的时钟
        s = an.summary(days=7)
        self.assertEqual((s['totals']['todayViews'], s['totals']['todayUsers']), (2, 2))
        self.clock += timedelta(days=1)
        s = an.summary(days=7)
        self.assertEqual((s['totals']['todayViews'], s['totals']['todayUsers']), (0, 0))
        self.assertEqual(s['daily'][-1]['date'], '2026-12-05')
        self.assertEqual(len(self.export_rows(an)), 3)  # 表头 + 2 条：7 天窗口内照常导出

    def test_csv_export_neutralizes_formula_like_text(self):
        """F-46：以 = + - @ 开头的文本导出时加前导 '（Excel 不会再当公式求值）；「账号」列原样；其它文本不变。"""
        an = self.engine()
        an.record({'type': 'pageview', 'user': 'viewer1', 'ip': '1.2.3.4', 'page': 'dashboard',
                   'detail': '=HYPERLINK("http://evil.example","点我")'})
        an.record({'type': 'export', 'user': 'viewer1', 'detail': '+300积分'})
        an.record({'type': 'export', 'user': 'viewer1', 'detail': '-12%'})
        an.record({'type': 'export', 'user': 'viewer1', 'detail': '@SUM(1,2)'})
        an.record({'type': 'export', 'user': '@bot', 'detail': '正常文本：1+1=2，a-b'})
        rows = self.export_rows(an)
        self.assertEqual(rows[0], ['时间', '事件类型', '账号', '角色', 'IP', '页面', '国家', '详情'])
        by_detail = {r[7]: r for r in rows[1:]}
        evil = '\'=HYPERLINK("http://evil.example","点我")'
        self.assertEqual(by_detail[evil][5], 'dashboard')
        self.assertIn("'+300积分", by_detail)
        self.assertIn("'-12%", by_detail)
        self.assertIn("'@SUM(1,2)", by_detail)
        self.assertEqual(by_detail['正常文本：1+1=2，a-b'][2], '@bot')   # 账号列不加前导 '
        self.assertEqual(by_detail[evil][0], '2026-12-04 10:00:00')
        self.assertEqual(by_detail[evil][4], '1.2.3.4')

    def test_event_dimensions_are_whitelisted(self):
        """F-45：page / section / country 只认名录里的值，其余丢弃——访问统计不再能被客户端自报的文本污染。"""
        countries = {'SA', 'DE'}
        self.assertEqual(AN.sanitize_event('dashboard', '', 'SA', countries), {'page': 'dashboard', 'section': '', 'country': 'SA'})
        self.assertEqual(AN.sanitize_event('dashboard', 'price', 'sa', countries), {'page': 'dashboard', 'section': '', 'country': ''})
        self.assertEqual(AN.sanitize_event('overview', 'price', 'SA', countries), {'page': '', 'section': '', 'country': 'SA'})
        self.assertEqual(AN.sanitize_event('config', 'cleaner', '', countries), {'page': 'config', 'section': '', 'country': ''})
        self.assertEqual(AN.sanitize_event('evil', 'x', 'ZZ', countries), {'page': '', 'section': '', 'country': ''})
        self.assertEqual(AN.sanitize_event('', '', 'SA', countries), {'page': '', 'section': '', 'country': 'SA'})
        self.assertEqual(AN.sanitize_event('dashboard', '', 'SA', None)['country'], '')  # 名录拿不到（没有数据）= 全部丢弃
        # 管理台：page 固定 config，section 必须是已知页签（与前端 ADMIN_SECTIONS 一致）
        self.assertEqual(AN.sanitize_event('config', 'price', '', countries), {'page': 'config', 'section': 'price', 'country': ''})
        self.assertEqual(AN.sanitize_event('config', 'master', '', countries)['section'], 'master')
        self.assertEqual(AN.sanitize_event('ops', 'post', 'SA', countries)['section'], 'post')
        self.assertEqual(AN.sanitize_event('ops', 'master', 'SA', countries)['section'], '')
        self.assertEqual(AN.sanitize_event('config', 'post', 'SA', countries)['section'], '')
        self.assertEqual(AN._page_key(AN.sanitize_event('ops', 'pre', 'SA', countries)), 'ops:pre')
        self.assertEqual(AN.sanitize_event('config', '"><script>', '', countries), {'page': 'config', 'section': '', 'country': ''})
        self.assertEqual(AN.sanitize_event('config', 12345, '', countries)['section'], '')

    def test_summary_label_covers_master_section(self):
        an = self.engine()
        an.record({'type': 'pageview', 'user': 'u1', 'page': 'config', 'section': 'master'})
        self.assertEqual(an.summary(days=7)['byPage'], [{'page': 'config:master', 'label': '国家与基础表', 'views': 1, 'uniqueUsers': 1}])


if __name__ == '__main__':
    unittest.main()
