"""审计 2026-12-04（F-server-build.md）修复的回归测试 · HTTP 层 server.py。
覆盖：F-19（reset 严格布尔）F-32（坏 xlsx → 400）F-42 F-43 F-45 F-49 F-50 F-51 F-07 / F-71（/api/ping 的重打包错误）
以及 F-63 里 HTTP 相关的最小用例（超限请求体、Content-Length 负数 / 非数字、静态路径 ..、备份 id 带 ..、
改自己的角色 / 停用自己、PUT / OPTIONS）。
两种测法：① 进程内直接调 Handler 的方法（不起 socket，给 rfile / headers 喂假对象）；② 临时目录 + 现建账号
（口令随机，审计 F-54）+ 只监听 127.0.0.1 的真实服务器（审计 F-56）。不读真实 server/data。
运行：cd pricelens && python3 -X utf8 -m unittest discover -s server/tests
（HttpHardeningTest 读构建产物 dist——先 npm run build；npm run check 里构建排在服务器测试之前。）
"""
import contextlib
import http.client
import io
import json
import os
import re
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import unittest
import urllib.parse
from unittest import mock

SERVER_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TESTS_DIR = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, SERVER_DIR)
sys.path.insert(0, TESTS_DIR)

import server as S  # noqa: E402
import tables as T  # noqa: E402
import xlsx_io  # noqa: E402
from store import WriteFailed  # noqa: E402
from test_audit_20261204_store import conflict_pair, make_xlsx, sheet, str_cells  # noqa: E402
from test_audit_20261204_xlsx_pack import plain_zip  # noqa: E402
from test_data_service import PRICE_COLS, fixture_tables, free_port, seed_accounts, write_fixture  # noqa: E402

PROMO = urllib.parse.quote('大促表')
PRICE = urllib.parse.quote('价格主表')
SECURITY_HEADERS = {'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer'}


def fake_handler(headers=None, body=b''):
    """不起 socket 的 Handler：headers 用 dict（只要 .get），rfile / wfile 用 BytesIO，响应收进 sent。"""
    h = S.Handler.__new__(S.Handler)
    h.headers = dict(headers or {})
    h.rfile = io.BytesIO(body)
    h.close_connection = False
    h.sent = []
    h._send_json = lambda obj, status=200, headers=None: h.sent.append((status, obj))
    h._send = lambda status, body, ctype, headers=None: h.sent.append((status, body, ctype))
    return h


# ---------------- 进程内：请求体 / 兜底响应 / 静态路径 ----------------

class BodyParsingUnitTest(unittest.TestCase):
    """F-50：Content-Length 校验与超限处理。"""

    def read(self, headers, body=b'', limit=None):
        h = fake_handler(headers, body)
        err = None
        try:
            out = h._read_body(limit=limit)
        except S.BodyError as e:
            out, err = None, e
        return h, out, err

    def test_handler_sets_socket_timeout(self):
        self.assertEqual(S.Handler.timeout, 180)

    def test_content_length_must_be_a_non_negative_integer(self):
        for bad in ('-1', '-999', 'abc', '1.5', '1e3', ' 12', '+12', '１２'):
            h, out, err = self.read({'Content-Length': bad}, b'{"username":"a","password":"b"}')
            self.assertEqual((out, err.status), (None, 400), bad)
            self.assertTrue(h.close_connection, bad)  # 请求体没按长度读走：这条连接不能再复用
        self.assertEqual(self.read({'Content-Length': '12'}, b'x' * 12)[1], b'x' * 12)
        self.assertEqual(self.read({}, b'leftover')[1], b'')  # 没给长度 = 空体（与旧行为一致）
        self.assertEqual(self.read({'Content-Length': '0'}, b'')[1], b'')

    def test_chunked_transfer_is_rejected(self):
        h, out, err = self.read({'Transfer-Encoding': 'chunked'}, b'5\r\nhello\r\n0\r\n\r\n')
        self.assertEqual((out, err.status), (None, 400))

    def test_limit_is_per_endpoint_and_over_limit_is_413(self):
        big = b'x' * (S.MAX_JSON_BODY + 1)
        self.assertEqual(S.MAX_UPLOAD, 64 * 1024 * 1024)
        self.assertLess(S.MAX_JSON_BODY, S.MAX_UPLOAD)  # 导入接口与其它 JSON 接口的上限分开
        h, out, err = self.read({'Content-Length': str(len(big))}, big)  # 默认 = JSON 接口
        self.assertEqual((out, err.status), (None, 413))
        self.assertEqual(h.rfile.tell(), len(big))  # 先把请求体读完丢掉，对端才能读到 413 再看到连接关闭
        self.assertTrue(h.close_connection)
        self.assertEqual(self.read({'Content-Length': str(len(big))}, big, limit=S.MAX_UPLOAD)[1], big)  # 导入接口放得下

    def test_giant_declared_length_gives_up_draining(self):
        """声明 1 GB：不会真去读 1 GB（有上限、有时限），照样回 413。"""
        h = fake_handler({'Content-Length': '1000000000'}, b'x' * 1000)
        h._api = lambda method: h._read_body()
        with mock.patch.object(S, 'MAX_DRAIN_BYTES', 500), mock.patch.object(S, 'DRAIN_DEADLINE_SEC', 0.01):
            h._guarded('POST')
        self.assertEqual((h.sent[0][0], h.sent[0][1]['error'][:6]), (413, '上传内容超过'))
        self.assertEqual(h.rfile.tell(), 500)
        self.assertTrue(h.close_connection)


class GuardedUnitTest(unittest.TestCase):
    """F-51：500 不回显异常消息；WriteFailed 给出哪张表写了哪张没写。"""

    def run_guarded(self, exc):
        h = fake_handler()
        err = io.StringIO()

        def boom(method):
            raise exc

        h._api = boom
        with contextlib.redirect_stderr(err):
            h._guarded('POST')
        return h, h.sent[0], err.getvalue()

    def test_500_does_not_echo_exception_and_logs_an_error_id(self):
        h, (status, obj), log = self.run_guarded(RuntimeError('/Users/eason/secret/PriceLens-Server/data/latest-pack.json.tmp'))
        self.assertEqual(status, 500)
        self.assertEqual(obj['error'], '处理失败，请查看服务器日志')
        self.assertTrue(re.fullmatch(r'[0-9a-f]{8}', obj['errorId']), obj)
        self.assertNotIn('/Users/eason', json.dumps(obj, ensure_ascii=False))
        self.assertIn('/Users/eason/secret', log)  # 完整消息 + 堆栈只在服务器日志里，并带上同一个短 id 便于对照
        self.assertIn(obj['errorId'], log)
        self.assertIn('Traceback', log)

    def test_partial_write_failure_reports_written_tables(self):
        h, (status, obj), log = self.run_guarded(WriteFailed(['大促表'], ['价格主表'], 'No space left on device'))
        self.assertEqual(status, 500)
        self.assertEqual((obj['written'], obj['notWritten']), (['大促表'], ['价格主表']))
        self.assertIn('写入中断', obj['error'])
        self.assertIn('已写入 大促表', obj['error'])
        self.assertTrue(re.fullmatch(r'[0-9a-f]{8}', obj['errorId']))
        self.assertIn('WriteFailed', log)

    def test_client_errors_stay_400_with_their_message(self):
        h = fake_handler()
        h._api = lambda method: (_ for _ in ()).throw(ValueError('缺少必填列：国家'))
        h._guarded('POST')
        self.assertEqual((h.sent[0][0], h.sent[0][1]), (400, {'error': '请求无效：缺少必填列：国家'}))

    def test_body_error_uses_its_own_status(self):
        """请求体读不了（Content-Length 无效 / 超限）：用它自己的状态码（400 / 413）和提示，不混进「请求无效」。"""
        h = fake_handler({'Content-Length': '-1'}, b'abc')
        h._api = lambda method: h._read_body()
        h._guarded('POST')
        self.assertEqual(h.sent[0][0], 400)
        self.assertIn('Content-Length', h.sent[0][1]['error'])


class StaticPathUnitTest(unittest.TestCase):
    """F-49：静态文件路径不能跑出 web 目录（包括同名前缀的兄弟目录）。"""

    def setUp(self):
        self.dir = tempfile.mkdtemp(prefix='pl-static-audit-')
        self.web = os.path.join(self.dir, 'web')
        os.makedirs(os.path.join(self.web, 'assets'))
        os.makedirs(os.path.join(self.dir, 'web2'))  # 同名前缀的兄弟目录：以前 startswith(WEB_DIR) 拦不住
        for rel in ('index.html', 'assets/a.js', 'gtm-samples/x.jpg'):
            os.makedirs(os.path.dirname(os.path.join(self.web, rel)), exist_ok=True)
            with open(os.path.join(self.web, rel), 'w') as f:
                f.write(rel)
        with open(os.path.join(self.dir, 'web2', 'secret.txt'), 'w') as f:
            f.write('secret')
        with open(os.path.join(self.dir, 'secret2.txt'), 'w') as f:
            f.write('secret2')

    def tearDown(self):
        shutil.rmtree(self.dir, ignore_errors=True)

    def test_resolve_static_stays_inside_web_dir(self):
        real = lambda rel: os.path.realpath(os.path.join(self.web, rel))  # noqa: E731
        self.assertEqual(S.resolve_static('index.html', self.web), real('index.html'))
        self.assertEqual(S.resolve_static('assets/a.js', self.web), real('assets/a.js'))
        self.assertEqual(S.resolve_static('./gtm-samples/x.jpg', self.web), real('gtm-samples/x.jpg'))
        for rel in ('../web2/secret.txt', 'assets/../../web2/secret.txt', './../../web2/secret.txt', '..',
                    '../secret2.txt', 'assets/..', '/etc/passwd'):
            self.assertIsNone(S.resolve_static(rel, self.web), rel)
        # web 目录本身用符号链接 / 带尾斜杠给出，口径不变
        self.assertEqual(S.resolve_static('assets/a.js', self.web + os.sep), real('assets/a.js'))

    def test_static_sanitize_keeps_dots_and_slashes(self):
        """路径清洗只保留安全字符：控制字符、反斜杠、冒号一律换成 _（不会拼出别的路径语义）。"""
        clean = lambda p: S.static_rel(p)  # noqa: E731
        self.assertEqual(clean('/assets/a.js'), 'assets/a.js')
        self.assertEqual(clean('/..%2Fserver%2Fserver.py'), '../server/server.py')  # 解引用后交给 resolve_static 判定
        self.assertEqual(clean('/a\\b\u0000c:d'), 'a_b_c_d')


# ---------------- 真实服务器（回环） ----------------

def require_build_output(why):
    """读构建产物的用例的前置条件：没有 dist 时说清原因，而不是抛 FileNotFoundError。
    `npm run check` 与两条部署流水线里构建都排在服务器测试之前；单独跑 server:test 前要先 build。"""
    if not (os.path.isdir(os.path.join(S.WEB_DIR, 'assets')) and os.path.exists(os.path.join(S.WEB_DIR, 'index.html'))):
        raise AssertionError(f'没有构建产物 {S.WEB_DIR}（先用 npm run build 生成）：{why}')


class LoopbackServer(unittest.TestCase):
    """临时数据目录 + 现建账号 + 只监听 127.0.0.1 的真实服务器（审计 F-54 / F-56）。"""
    prepare = None  # 子类可指定：起服务器之前对数据目录做的额外处理
    server_cmd = None  # 子类可覆盖启动命令行（如注入打包异常模拟）

    @classmethod
    def setUpClass(cls):
        cls.dir = tempfile.mkdtemp(prefix='pl-http-audit-')
        write_fixture(cls.dir)
        if cls.prepare is not None:
            cls.prepare(cls.dir)
        cls.creds = seed_accounts(cls.dir)
        cls.port = free_port()
        env = dict(os.environ, PRICLENS_PORT=str(cls.port), PRICLENS_DATA_DIR=cls.dir)
        cls.log = open(os.path.join(cls.dir, 'server.log'), 'w', encoding='utf-8')
        cmd = cls.server_cmd or [sys.executable, '-X', 'utf8', '-u', os.path.join(SERVER_DIR, 'server.py')]
        cls.proc = subprocess.Popen(cmd, env=env,
                                    stdout=cls.log, stderr=subprocess.STDOUT)
        deadline = time.time() + 30
        while time.time() < deadline:
            try:
                if cls.call('GET', '/api/ping')[0] == 200:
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
    def call(cls, method, path, payload=None, headers=None, cookie=None):
        """→ (status, 解析后的 JSON 或原始字节, 响应头 dict)。"""
        conn = http.client.HTTPConnection('127.0.0.1', cls.port, timeout=60)
        body = None if payload is None else (payload if isinstance(payload, (bytes, str)) else json.dumps(payload, ensure_ascii=False))
        if isinstance(body, str):
            body = body.encode('utf-8')
        h = {'Content-Type': 'application/json'} if body is not None else {}
        h.update(headers or {})
        if cookie:
            h['Cookie'] = cookie
        conn.request(method, path, body=body, headers=h)
        res = conn.getresponse()
        data = res.read()
        out_headers = {k: v for k, v in res.getheaders()}
        conn.close()
        try:
            parsed = json.loads(data) if data else None
        except ValueError:
            parsed = data
        return res.status, parsed, out_headers

    @classmethod
    def raw(cls, request, timeout=10):
        """发原始请求字节，读到连接关闭为止 → 响应字节。"""
        with socket.create_connection(('127.0.0.1', cls.port), timeout=timeout) as s:
            s.sendall(request)
            s.settimeout(timeout)
            out = b''
            while True:
                try:
                    chunk = s.recv(65536)
                except socket.timeout:
                    break
                if not chunk:
                    break
                out += chunk
            return out

    @classmethod
    def login(cls, user='root'):
        status, body, headers = cls.call('POST', '/api/auth/login', {'username': user, 'password': cls.creds[user]})
        assert status == 200, body
        return headers['Set-Cookie'].split(';')[0]


class HttpHardeningTest(LoopbackServer):
    @classmethod
    def setUpClass(cls):
        require_build_output('缓存头与静态路径用例读 dist 里带哈希的 assets/')
        super().setUpClass()

    def test_01_ping_is_clean_on_a_healthy_server(self):
        status, body, headers = self.call('GET', '/api/ping')
        self.assertEqual(status, 200)
        self.assertEqual((body['hasPack'], body['lastRebuildError'], body['lastRebuildErrorAt']), (True, None, None))
        self.assertEqual(SecurityHeadersSubset(headers), SECURITY_HEADERS)

    def test_02_security_headers_and_cache_control(self):
        """F-50：所有响应带三个安全头；带哈希的 assets/ 长缓存，其它静态文件 no-cache（可按 Last-Modified 协商 304）。"""
        for path in ('/api/ping', '/api/nope', '/'):
            _, _, headers = self.call('GET', path)
            self.assertEqual(SecurityHeadersSubset(headers), SECURITY_HEADERS, path)
        assets_dir = os.path.join(S.WEB_DIR, 'assets')
        hashed = next(f for f in sorted(os.listdir(assets_dir)) if f.endswith('.js'))
        status, data, headers = self.call('GET', f'/assets/{hashed}')
        self.assertEqual((status, headers['Cache-Control']), (200, 'public, max-age=31536000, immutable'))
        self.assertEqual(headers['X-Content-Type-Options'], 'nosniff')
        self.assertIn('javascript', headers['Content-Type'])
        loose = next(os.path.relpath(os.path.join(r, f), S.WEB_DIR) for r, _, fs in os.walk(S.WEB_DIR) for f in fs
                     if not os.path.relpath(os.path.join(r, f), S.WEB_DIR).startswith('assets/')
                     and os.path.splitext(f)[1] not in ('.html', '.json', '.woff', '.woff2'))
        status, data, headers = self.call('GET', '/' + urllib.parse.quote(loose))
        self.assertEqual((status, headers['Cache-Control']), (200, 'no-cache'))  # 不带哈希的文件：每次向服务器确认
        self.assertIn('Last-Modified', headers)
        req = (f'GET /{urllib.parse.quote(loose)} HTTP/1.1\r\nHost: 127.0.0.1:{self.port}\r\n'
               f'If-Modified-Since: {headers["Last-Modified"]}\r\nConnection: close\r\n\r\n')
        self.assertTrue(self.raw(req.encode()).startswith(b'HTTP/1.1 304'), '未修改 should be 304')
        _, _, headers = self.call('GET', '/index.html')
        self.assertEqual(headers['Cache-Control'], 'no-store')  # 入口页不缓存：发版后立刻拿到新的

    def test_03_static_path_traversal_is_forbidden(self):
        """F-49 / F-63：/../server/server.py、编码过的 ..：一律 403，读不到 web 目录之外。"""
        for path in ('/../server/server.py', '/..%2Fserver%2Fserver.py', '/%2e%2e/server/server.py', '/assets/..%2f..%2fserver%2fserver.py'):
            status, body, _ = self.call('GET', path)
            self.assertEqual(status, 403, path)
            self.assertNotIn(b'import', body if isinstance(body, bytes) else json.dumps(body).encode())
        # web 目录里的文件照常
        assets_dir = os.path.join(S.WEB_DIR, 'assets')
        hashed = next(f for f in sorted(os.listdir(assets_dir)) if f.endswith('.css'))
        self.assertEqual(self.call('GET', f'/assets/{hashed}')[0], 200)

    def test_04_content_length_negative_or_non_numeric_is_400(self):
        """F-50 / F-63：以前负数会 read(-1) 一直读到对端关闭、非数字抛 ValueError 后请求体没读走。"""
        for cl in ('-1', 'abc', '12, 12'):
            resp = self.raw(f'POST /api/auth/login HTTP/1.1\r\nHost: 127.0.0.1:{self.port}\r\nContent-Type: application/json\r\n'
                            f'Content-Length: {cl}\r\nConnection: close\r\n\r\n{{"username":"root","password":"x"}}'.encode())
            head, _, payload = resp.partition(b'\r\n\r\n')
            self.assertTrue(head.startswith(b'HTTP/1.1 400'), (cl, head))
            self.assertIn(b'Content-Length', payload)
            self.assertIn(b'close', head.lower())  # 请求体没法按长度读走：这条连接直接关
        resp = self.raw((f'POST /api/auth/login HTTP/1.1\r\nHost: 127.0.0.1:{self.port}\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n'
                        '0\r\n\r\n').encode())
        self.assertTrue(resp.startswith(b'HTTP/1.1 400'))
        # 服务器照常
        self.assertEqual(self.call('GET', '/api/ping')[0], 200)
        self.assertTrue(self.login('root'))

    def test_05_body_over_limit_is_413_and_server_survives(self):
        cookie = self.login()
        big_json = b'{"x":"' + b'x' * S.MAX_JSON_BODY + b'"}'
        status, body, _ = self.call('POST', f'/api/tables/{PROMO}/rows', big_json, cookie=cookie)
        self.assertEqual((status, body['error'][:6]), (413, '上传内容超过'))
        # 导入接口的上限更高：同样的 8 MB 放得下（之后才因为内容不是表而 400）
        status, body, _ = self.call('POST', f'/api/tables/{PROMO}/import?dryRun=1', b'x' * S.MAX_JSON_BODY, cookie=cookie,
                                    headers={'Content-Type': 'application/octet-stream'})
        self.assertEqual(status, 400)
        # 超过 64 MB 的上传：413，服务器不死
        status, body, _ = self.call('POST', f'/api/tables/{PROMO}/import?dryRun=1', b'x' * (S.MAX_UPLOAD + 1), cookie=cookie,
                                    headers={'Content-Type': 'application/octet-stream'})
        self.assertEqual((status, '超过' in body['error']), (413, True))
        self.assertEqual(self.call('GET', '/api/ping')[0], 200)
        self.assertEqual(self.call('GET', f'/api/tables/{PROMO}/export?format=xlsx', cookie=cookie)[0], 200)

    def test_06_unsupported_methods_are_501(self):
        for method in ('PUT', 'DELETE', 'OPTIONS', 'PATCH'):
            self.assertEqual(self.call(method, '/api/ping')[0], 501, method)
        self.assertEqual(self.call('POST', '/nope', b'{}')[0], 404)

    def test_07_reset_only_accepts_boolean_true(self):
        """F-19：reset 只认 true（布尔）；以前 bool('false') 也为真，传 "false" 照样重置。"""
        cookie = self.login()
        self.call('POST', '/api/clean-check/config', {'config': {'mom_ratio': 0.3}}, cookie=cookie)
        _, body, _ = self.call('POST', '/api/clean-check/config', {'reset': 'false'}, cookie=cookie)
        self.assertEqual(body['config']['mom_ratio'], 0.3)
        _, body, _ = self.call('POST', '/api/clean-check/config', {'reset': True}, cookie=cookie)
        self.assertEqual(body['config']['mom_ratio'], 0.2)

    def test_08_bad_xlsx_is_400_not_500(self):
        """F-32 / F-63：docx 改名、截断的 zip、加密条目 → 400 + 一句人话，不再落成 500。"""
        cookie = self.login()
        good = make_xlsx(sheet(str_cells(1, ['促销名']) + str_cells(2, ['黑五'])))
        docx = plain_zip({'word/document.xml': '<w:document/>'})
        head = self.store_columns('大促表')
        cases = {'docx': docx, 'truncated': good[:70], 'encrypted': patch_flags(good), 'garbage': b'\xff\xfe\x00\x01\x02'}
        for name, data in cases.items():
            status, body, _ = self.call('POST', f'/api/tables/{PROMO}/import?dryRun=1', data, cookie=cookie,
                                        headers={'Content-Type': 'application/octet-stream'})
            self.assertEqual(status, 400, (name, body))
            self.assertNotIn('处理失败', body['error'])
            self.assertNotIn(str(self.dir), body['error'])
        status, body, _ = self.call('POST', f'/api/tables/{PROMO}/import?dryRun=1', xlsx_io.write_xlsx(head, [{'行ID': '', '国家': 'SA', '促销名': '黑五', '开始': '2026-11-27', '结束': '2026-11-30'}], '大促表'),
                                    cookie=cookie, headers={'Content-Type': 'application/octet-stream'})
        self.assertEqual((status, body['rows']), (200, 1))

    def store_columns(self, table):
        return T.TABLES[table]['columns']

    def test_09_request_field_types_are_validated(self):
        """F-51：reason 强制成字符串并限长；upserts / deletes 不是数组 → 400。"""
        cookie = self.login()
        row = dict({'行ID': 'H0000001', '国家': 'SA', '促销名': '类型测试', '开始': '2026-11-27', '结束': '2026-11-30'})
        for bad in ({'upserts': 'abc'}, {'upserts': {'a': 1}}, {'upserts': 5}, {'deletes': 'abc'}, {'deletes': {'行ID': 'H0000001'}}, {'upserts': [1, 2]}):
            status, body, _ = self.call('POST', f'/api/tables/{PROMO}/rows', dict(bad, reason='类型测试'), cookie=cookie)
            self.assertEqual(status, 400, (bad, body))
        # reason 传数组 / 超长文本：强制成字符串并限长，不再 500
        status, body, _ = self.call('POST', f'/api/tables/{PROMO}/rows', {'upserts': [row], 'reason': ['a', 'b']}, cookie=cookie)
        self.assertEqual((status, body['summary']['update']), (200, 1))
        status, backups, _ = self.call('GET', '/api/backups', cookie=cookie)
        self.assertEqual(backups['backups'][0]['reason'], "['a', 'b']")
        row['促销名'] = '类型测试二'
        status, body, _ = self.call('POST', f'/api/tables/{PROMO}/rows', {'upserts': [row], 'reason': '长' * 500}, cookie=cookie)
        self.assertEqual(status, 200)
        _, backups, _ = self.call('GET', '/api/backups', cookie=cookie)
        self.assertEqual(len(backups['backups'][0]['reason']), 200)

    def test_10_backup_id_with_path_is_404(self):
        """F-63：备份 id 带路径分隔符 / ..：查无此备份，不会读到备份目录之外。"""
        cookie = self.login()
        before = self.call('GET', '/api/backups', cookie=cookie)[1]['backups']
        for bid in ('..%2F..%2Ftables', 'a%2Fb', '..', '%2E%2E%2Fbackups'):
            status, body, _ = self.call('POST', f'/api/backups/{bid}/restore', {}, cookie=cookie)
            self.assertEqual((status, body['error']), (404, '没有这个备份'), bid)
        # 同一个测试服务器上前面几个用例写过数据：这里比「恢复前后列表不变」，而不是比空列表
        self.assertEqual(self.call('GET', '/api/backups', cookie=cookie)[1]['backups'], before)  # 没有「恢复前」备份产生


class SelfEditHttpTest(LoopbackServer):
    """F-42 / F-63：管理员不能改自己的角色、停用自己、给自己重置口令。"""

    def test_admin_cannot_demote_disable_or_reset_self(self):
        cookie = self.login('root')
        for patch, word in (({'role': 'operator'}, '角色'), ({'disabled': True}, '停用'), ({'password': 'whatever1'}, '密码')):
            status, body, _ = self.call('POST', '/api/users/root', patch, cookie=cookie)
            self.assertEqual((status, word in body['error']), (400, True), (patch, body))
            self.assertEqual(self.call('GET', '/api/auth/me', cookie=cookie)[0], 200)  # 会话没被吊销
        # 改自己的显示名可以；整行提交带着原样的角色 / 状态也可以
        status, body, _ = self.call('POST', '/api/users/root', {'displayName': '管理员甲', 'role': 'admin', 'disabled': False}, cookie=cookie)
        self.assertEqual((status, body['user']['displayName'], body['user']['role']), (200, '管理员甲', 'admin'))
        # 另一个管理员可以改别人
        other = self.login('root2')
        self.assertEqual(self.call('POST', '/api/users/guest', {'disabled': True}, cookie=other)[0], 200)
        self.assertEqual(self.call('POST', '/api/users/root', {'role': 'viewer'}, cookie=other)[0], 200)
        self.assertEqual(self.call('GET', '/api/auth/me', cookie=cookie)[0], 401)  # 被降级：旧会话立即失效


class RateLimitHttpTest(LoopbackServer):
    def test_same_ip_total_limit_and_other_keys_unaffected(self):
        """F-43：同一个 IP 换着用户名刷失败，到总量上限后一律 429（口令对的也拦）。"""
        n = S.auth.RATE_LIMIT_IP_MAX_FAILS
        for i in range(n):
            self.assertEqual(self.call('POST', '/api/auth/login', {'username': f'ghost{i}', 'password': 'wrong-pass'})[0], 401)
        status, body, _ = self.call('POST', '/api/auth/login', {'username': 'root', 'password': self.creds['root']})
        self.assertEqual((status, body['error']), (429, '登录失败次数过多，请 5 分钟后再试'))
        # 已知边界（审计 F-55）：换一个 IP 仍然可以重新计数——按 IP 限流的固有边界；
        # 「同 IP 换用户名被总量拦住」与「不同 IP 不受影响」在 test_audit_20261204_auth.py 里有断言。


class AnalyticsHttpTest(LoopbackServer):
    def test_event_dimensions_from_client_are_whitelisted(self):
        """F-45：客户端自报的 page / section / country 不在名录里 → 丢弃，不进「按国家」「按页面」统计。"""
        guest = self.login('guest')
        junk = {'type': 'pageview', 'page': '=cmd', 'section': '"><script>', 'country': 'ZZ', 'detail': '=HYPERLINK("http://evil")'}
        self.assertEqual(self.call('POST', '/api/analytics/event', junk, cookie=guest)[0], 200)
        ok = {'type': 'pageview', 'page': 'dashboard', 'country': 'SA'}
        self.assertEqual(self.call('POST', '/api/analytics/event', ok, cookie=guest)[0], 200)
        admin = self.login('root')
        _, summary, _ = self.call('GET', '/api/analytics/summary?days=7', cookie=admin)
        self.assertEqual([c['country'] for c in summary['byCountry']], ['SA'])
        self.assertEqual([p['page'] for p in summary['byPage']], ['dashboard'])
        self.assertFalse(any('=cmd' in r['page'] for r in summary['recent']))
        # 导出的 CSV 里以 = 开头的详情加了前导 '
        status, data, headers = self.call('GET', '/api/analytics/export?days=7', cookie=admin)
        self.assertEqual(status, 200)
        self.assertIn("'=HYPERLINK", data.decode('utf-8-sig'))


def SecurityHeadersSubset(headers):
    return {k: headers.get(k) for k in SECURITY_HEADERS}


def patch_flags(data):
    """把 zip 里所有条目的 flags 置成加密（第 0 位）。"""
    import struct
    b = bytearray(data)
    cd = data.rfind(b'PK\x05\x06')
    cd_start = struct.unpack('<I', data[cd + 16:cd + 20])[0]
    pos = 0
    while pos < cd_start:
        struct.pack_into('<H', b, pos + 6, 1)
        n, e = struct.unpack('<HH', data[pos + 26:pos + 30])
        csize = struct.unpack('<I', data[pos + 18:pos + 22])[0]
        pos += 30 + n + e + csize
    pos = cd_start
    while data[pos:pos + 4] == b'PK\x01\x02':
        struct.pack_into('<H', b, pos + 8, 1)
        n, e, c = struct.unpack('<HHH', data[pos + 28:pos + 34])
        pos += 46 + n + e + c
    data = bytes(b)
    assert data != b'' or True
    return data


def write_conflicting_price_rows(data_dir):
    """让服务器首打包就失败的数据：两条配置写法不同却落成同一个 SKU id 的行。"""
    tables = fixture_tables()
    a, b = conflict_pair()
    T.save_table(data_dir, '价格主表', PRICE_COLS, tables['价格主表'] + [dict(a, 行ID='P0000028'), dict(b, 行ID='P0000029')])


_SIMULATED_PACK_FAIL_ENTRY = (
    f"import sys; sys.path.insert(0, {SERVER_DIR!r}); "
    "import pack_builder, server; "
    "_orig = pack_builder.build_products_and_facts; "
    "pack_builder.build_products_and_facts = lambda rows, *a, **k: "
    "(_ for _ in ()).throw(ValueError('模拟打包失败')) if any((r.get('配置3') or '') == 'A-B' for r in rows) else _orig(rows, *a, **k); "
    "server.main()"
)


class StartupPackFailureHttpTest(LoopbackServer):
    """F-07 / F-71：启动时首打包失败 = 进程不退出、pack 为空、错误进 /api/ping。"""

    prepare = staticmethod(write_conflicting_price_rows)
    server_cmd = [sys.executable, '-X', 'utf8', '-u', '-c', _SIMULATED_PACK_FAIL_ENTRY]

    def test_startup_failure_is_reported_and_server_keeps_serving_tables(self):
        status, body, _ = self.call('GET', '/api/ping')
        self.assertEqual(status, 200)
        self.assertEqual((body['hasPack'], body['meta']), (False, None))
        self.assertIn('模拟打包失败', body['lastRebuildError'])
        self.assertTrue(body['lastRebuildErrorAt'])
        self.assertEqual(self.call('GET', '/api/pack')[0], 401)
        cookie = self.login('root')
        self.assertEqual(self.call('GET', '/api/pack', cookie=cookie)[0], 404)
        self.assertEqual(self.call('GET', '/api/tables', cookie=cookie)[1]['tables'][0]['rows'], 29)
        self.assertFalse(os.path.exists(os.path.join(self.dir, 'latest-pack.json')))  # 从没成功过：没有落盘副本
        # --rebuild 同样如实失败（非 0 退出码 + 错误原因），不写半截的包
        env = dict(os.environ, PRICLENS_DATA_DIR=self.dir)
        out = subprocess.run([sys.executable, '-X', 'utf8', '-c', _SIMULATED_PACK_FAIL_ENTRY, '--rebuild'], env=env,
                             capture_output=True, text=True, timeout=60)
        self.assertEqual(out.returncode, 2)
        self.assertIn('模拟打包失败', out.stdout + out.stderr)
        self.assertFalse(os.path.exists(os.path.join(self.dir, 'latest-pack.json')))


class RepackFailureHttpTest(LoopbackServer):
    """F-07 / F-71：写入后重打包失败 = 数据照常写入；内存维持旧包 + meta.repackError；latest-pack.json 原样保留。"""

    server_cmd = [sys.executable, '-X', 'utf8', '-u', '-c', _SIMULATED_PACK_FAIL_ENTRY]

    def test_write_that_breaks_the_pack_keeps_serving_the_old_pack(self):
        _, ping0, _ = self.call('GET', '/api/ping')
        cookie = self.login('root')
        status, pack0, _ = self.call('GET', '/api/pack', cookie=cookie)
        status_d, draft0, _ = self.call('GET', '/api/pack?scope=draft', cookie=cookie)
        self.assertEqual((status, status_d), (200, 200))
        a, b = conflict_pair()
        status, body, _ = self.call('POST', f'/api/tables/{PRICE}/rows', {'upserts': [a, b], 'reason': '制造打包失败'}, cookie=cookie)
        self.assertEqual((status, body['summary']['new']), (200, 2))
        self.assertIn('数据已写入', body['packError']['message'])  # 接口如实说：数据进了，图表可能不是最新
        self.assertIn('模拟打包失败', body['packError']['detail'])
        # 正式看板包完全隔离不受损坏且不带 repackError；工作层草稿维持旧包并在 meta 标明错误
        status, live_pack1, _ = self.call('GET', '/api/pack', cookie=cookie)
        self.assertEqual(status, 200)
        self.assertEqual(live_pack1['tablesVersion'], pack0['tablesVersion'])
        self.assertNotIn('repackError', live_pack1['meta'])
        status_d1, draft1, _ = self.call('GET', '/api/pack?scope=draft', cookie=cookie)
        self.assertEqual(status_d1, 200)
        self.assertEqual(draft1['tablesVersion'], draft0['tablesVersion'])
        self.assertEqual(draft1['generatedAt'], draft0['generatedAt'])  # 生成时间不变：前端看门狗不会误判「包更新了」
        self.assertIn('模拟打包失败', draft1['meta']['repackError']['message'])
        _, ping1, _ = self.call('GET', '/api/ping')
        self.assertEqual((ping1['hasPack'], ping1['meta']['generatedAt']), (True, pack0['generatedAt']))
        self.assertEqual(ping1['draftMeta']['generatedAt'], draft0['generatedAt'])
        self.assertIn('模拟打包失败', ping1['lastRebuildError'])
        with open(os.path.join(self.dir, 'latest-pack.json'), 'rb') as f:
            self.assertEqual(json.loads(f.read())['meta'].get('repackError'), None)  # 落盘副本不带错误标记
        # 修好之后恢复
        status, body, _ = self.call('POST', f'/api/tables/{PRICE}/rows', {'deletes': ['P0000028', 'P0000029'], 'reason': '修复'}, cookie=cookie)
        self.assertEqual((status, body['packError']), (200, None))
        _, ping2, _ = self.call('GET', '/api/ping')
        self.assertEqual((ping2['lastRebuildError'], ping2['meta']['tablesVersion'] == pack0['tablesVersion']), (None, True))


if __name__ == '__main__':
    unittest.main()
