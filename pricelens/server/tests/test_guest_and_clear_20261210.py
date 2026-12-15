"""2026-12-10 访客免密登录 (/api/auth/guest) 与全表清空 (/api/tables/<表>/clear) 回归测试。"""
import http.client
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

import auth as A  # noqa: E402
from test_data_service import free_port, write_fixture  # noqa: E402


class GuestAndClearTableHttpTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.dir = tempfile.mkdtemp(prefix='pl-guest-clear-')
        write_fixture(cls.dir)
        mgr = A.Auth(cls.dir, lan_mode=False)
        accts = [A.make_account(u, pw, role, dn, must_change_password=False) for u, pw, role, dn in A.DEFAULT_ACCOUNTS]
        mgr._write(accts)
        cls.port = free_port()
        env = dict(os.environ, PRICLENS_PORT=str(cls.port), PRICLENS_DATA_DIR=cls.dir)
        cls.log = open(os.path.join(cls.dir, 'server.log'), 'w', encoding='utf-8')
        cls.proc = subprocess.Popen(
            [sys.executable, '-X', 'utf8', '-u', os.path.join(SERVER, 'server.py')],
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
        raise RuntimeError('测试服务器未启动')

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
    def req(cls, method, path, body=None, cookie=None, headers=None):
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
        return res.status, (json.loads(payload) if payload else None), out_headers

    def test_01_guest_login_readonly_and_admin_isolation(self):
        # 访客普通版免密登录签发 viewer + guest + guestTier=normal 会话
        st, body, hdrs = self.req('POST', '/api/auth/guest', {})
        self.assertEqual(st, 200, body)
        self.assertEqual(body, {'user': '访客', 'role': 'viewer', 'guest': True, 'guestTier': 'normal'})
        guest_cookie = hdrs['Set-Cookie'].split(';')[0]

        # /api/auth/me 正常回显访客普通版身份
        st_me, me_body, _ = self.req('GET', '/api/auth/me', cookie=guest_cookie)
        self.assertEqual(st_me, 200)
        self.assertEqual(me_body, {'user': '访客', 'role': 'viewer', 'guest': True, 'guestTier': 'normal'})

        # 访客 Pro 版免密登录签发 viewer + guest + guestTier=pro 会话，且同样受只读隔离
        st_pro, pro_body, pro_hdrs = self.req('POST', '/api/auth/guest', {'tier': 'pro'})
        self.assertEqual(st_pro, 200, pro_body)
        self.assertEqual(pro_body, {'user': '访客 Pro', 'role': 'viewer', 'guest': True, 'guestTier': 'pro'})
        pro_cookie = pro_hdrs['Set-Cookie'].split(';')[0]
        st_pro_me, pro_me_body, _ = self.req('GET', '/api/auth/me', cookie=pro_cookie)
        self.assertEqual(st_pro_me, 200)
        self.assertEqual(pro_me_body, {'user': '访客 Pro', 'role': 'viewer', 'guest': True, 'guestTier': 'pro'})
        self.assertEqual(self.req('GET', '/api/tables', cookie=pro_cookie)[0], 403)

        # 访客可读已发布看板数据包
        st_pack, pack_body, _ = self.req('GET', '/api/pack', cookie=guest_cookie)
        self.assertEqual(st_pack, 200)
        self.assertIn('dims', pack_body)

        # 访客不得读取草稿包、管理表、清空表或修改密码
        self.assertEqual(self.req('GET', '/api/pack?scope=draft', cookie=guest_cookie)[0], 403)
        self.assertEqual(self.req('GET', '/api/tables', cookie=guest_cookie)[0], 403)
        enc_tbl = urllib.parse.quote('看板价格表')
        self.assertEqual(self.req('POST', f'/api/tables/{enc_tbl}/clear', {}, cookie=guest_cookie)[0], 403)
        self.assertEqual(
            self.req('POST', '/api/auth/change-password', {'oldPassword': '123', 'newPassword': 'abcdef'}, cookie=guest_cookie)[0],
            403,
        )

    def test_02_clear_table_with_backup_and_restore(self):
        # 管理员登录
        st, body, hdrs = self.req('POST', '/api/auth/login', {'username': 'admin', 'password': '123'})
        self.assertEqual(st, 200, body)
        admin_cookie = hdrs['Set-Cookie'].split(';')[0]

        enc_tbl = urllib.parse.quote('看板价格表')
        st_q, before, _ = self.req('GET', f'/api/tables/{enc_tbl}?limit=1', cookie=admin_cookie)
        self.assertEqual(st_q, 200)
        orig_total = before['total']
        self.assertGreater(orig_total, 0)

        # 版本号失配（If-Match 错误）返回 409
        st_409, _, _ = self.req(
            'POST',
            f'/api/tables/{enc_tbl}/clear',
            {'reason': '冲突测试'},
            cookie=admin_cookie,
            headers={'If-Match': '"stale-version"'},
        )
        self.assertEqual(st_409, 409)

        # 正常清空全表：返回 cleared 与 backupId，随后查表 total == 0，已发布看板同步为空事实
        st_clr, clr_body, _ = self.req('POST', f'/api/tables/{enc_tbl}/clear', {'reason': '清空换全量新表'}, cookie=admin_cookie)
        self.assertEqual(st_clr, 200, clr_body)
        self.assertEqual(clr_body['cleared'], orig_total)
        self.assertTrue(clr_body['backupId'])
        self.assertTrue(clr_body['autoPublished'])

        st_after, after, _ = self.req('GET', f'/api/tables/{enc_tbl}?limit=1', cookie=admin_cookie)
        self.assertEqual(st_after, 200)
        self.assertEqual(after['total'], 0)

        # 重复清空已空表幂等返回 cleared == 0
        st_again, again_body, _ = self.req('POST', f'/api/tables/{enc_tbl}/clear', {'reason': '再次清空'}, cookie=admin_cookie)
        self.assertEqual(st_again, 200)
        self.assertEqual(again_body['cleared'], 0)

        # 通过自动留存的备份一键还原
        bid = urllib.parse.quote(clr_body['backupId'])
        st_res, res_body, _ = self.req('POST', f'/api/backups/{bid}/restore', {}, cookie=admin_cookie)
        self.assertEqual(st_res, 200, res_body)
        st_restored, restored, _ = self.req('GET', f'/api/tables/{enc_tbl}?limit=1', cookie=admin_cookie)
        self.assertEqual(st_restored, 200)
        self.assertEqual(restored['total'], orig_total)


if __name__ == '__main__':
    unittest.main()
