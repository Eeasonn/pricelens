"""服务器加固回归（2026-12-01 数据重构后重写）：写接口来源校验（2026-11-29 审计修复 P2-5）、
--rebuild 命令、空数据目录启动、静态托管。新接口的功能测试在 test_data_service.py。
运行：cd pricelens && python3 -X utf8 -m unittest discover -s server/tests
"""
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
from unittest.mock import Mock

HERE = os.path.dirname(os.path.abspath(__file__))
SERVER = os.path.dirname(HERE)
sys.path.insert(0, HERE)
sys.path.insert(0, SERVER)

from test_data_service import free_port, write_fixture  # noqa: E402
from server import Handler  # noqa: E402

EVIL = "https://evil.example"
PROMO = urllib.parse.quote("大促表")


class ResponseDisconnectTest(unittest.TestCase):
    def test_no_second_request_when_browser_closes_idle_keep_alive(self):
        handler = object.__new__(Handler)
        handler.close_connection = False
        handler.raw_requestline = b"GET /first HTTP/1.1\r\n"
        handler.rfile = Mock()
        handler.rfile.readline.side_effect = ConnectionResetError()
        handler.handle_one_request()
        self.assertTrue(handler.close_connection)

    def test_active_request_failure_is_not_an_idle_disconnect(self):
        handler = object.__new__(Handler)
        handler.rfile = io.BytesIO(b"GET /second HTTP/1.1\r\nHost: localhost\r\n\r\n")
        handler.do_GET = Mock(side_effect=ConnectionResetError("app failure"))
        with self.assertRaisesRegex(ConnectionResetError, "app failure"):
            handler.handle_one_request()

    def test_cancelled_response_never_writes_a_second_response(self):
        for stage, error in (("header", ConnectionResetError), ("body", BrokenPipeError),
                             ("body", ConnectionAbortedError)):
            with self.subTest(stage=stage, error=error):
                handler = object.__new__(Handler)
                handler.close_connection = False
                handler.headers = {}
                handler.send_response = Mock()
                handler.send_header = Mock()
                handler.end_headers = Mock()
                handler.wfile = Mock()
                writer = handler.end_headers if stage == "header" else handler.wfile.write
                writer.side_effect = error()
                handler._api = lambda method: handler._send_json({"ok": True})
                handler._server_error = Mock()
                handler._guarded("GET")
                self.assertTrue(handler.close_connection)
                handler._server_error.assert_not_called()
                handler.send_response.assert_called_once_with(200)
                self.assertEqual(handler.wfile.write.call_count, 0 if stage == "header" else 1)

    def test_disconnect_before_response_is_still_a_server_error(self):
        handler = object.__new__(Handler)
        failure = ConnectionResetError("upstream")
        handler._api = Mock(side_effect=failure)
        handler._server_error = Mock()
        handler._guarded("GET")
        handler._server_error.assert_called_once_with(failure, {})


class ServerCase(unittest.TestCase):
    seed_tables = True

    @classmethod
    def setUpClass(cls):
        cls.dir = tempfile.mkdtemp(prefix="pl-srv-hardening-")
        if cls.seed_tables:
            write_fixture(cls.dir)
        cls.port = free_port()
        env = dict(os.environ, PRICLENS_PORT=str(cls.port), PRICLENS_DATA_DIR=cls.dir)
        cls.log = open(os.path.join(cls.dir, "server.log"), "w", encoding="utf-8")
        cls.proc = subprocess.Popen([sys.executable, "-X", "utf8", "-u", os.path.join(SERVER, "server.py")], env=env,
                                    stdout=cls.log, stderr=subprocess.STDOUT)
        deadline = time.time() + 30
        while time.time() < deadline:
            try:
                if cls.call("GET", "/api/ping")[0] == 200:
                    return
            except OSError:
                time.sleep(0.2)
        raise RuntimeError("测试服务器没有起来")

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
    def call(cls, method, path, payload=None, headers=None):
        conn = http.client.HTTPConnection("127.0.0.1", cls.port, timeout=30)
        body = None if payload is None else (payload if isinstance(payload, (bytes, str)) else json.dumps(payload))
        if isinstance(body, str):
            body = body.encode("utf-8")
        h = {"Content-Type": "application/json"} if body is not None else {}
        h.update(headers or {})
        conn.request(method, path, body=body, headers=h)
        res = conn.getresponse()
        data = res.read()
        conn.close()
        try:
            parsed = json.loads(data) if data else None
        except ValueError:
            parsed = data
        return res.status, parsed, dict(res.getheaders())

    def login(self):
        status, _, headers = self.call("POST", "/api/auth/login", {"username": "admin", "password": "123"})
        self.assertEqual(status, 200)
        return headers["Set-Cookie"].split(";")[0]

    def table_bytes(self):
        with open(os.path.join(self.dir, "tables", "大促表.csv"), "rb") as f:
            return f.read()


class WriteOriginCheckTest(ServerCase):
    """P2-5：本机服务器的写接口只接受同源 / 本机来源——任意网页不能借用户浏览器跨站调用。
    会话 Cookie 是 SameSite=Strict（跨站本来不带）；来源校验是第二道，排在会话校验之前。"""

    def write(self, headers, cookie=None):
        h = dict(headers or {})
        if cookie:
            h["Cookie"] = cookie
        rows = {"upserts": [{"行ID": "H0000001", "国家": "SA", "促销名": "跨站改写", "开始": "2026-11-20", "结束": "2026-11-30"}]}
        return self.call("POST", f"/api/tables/{PROMO}/rows", rows, h)

    def test_cross_site_write_with_valid_session_is_rejected_and_touches_nothing(self):
        cookie = self.login()
        before = self.table_bytes()
        status, body, _ = self.write({"Origin": EVIL, "Content-Type": "text/plain"}, cookie)
        self.assertEqual(status, 403, body)
        self.assertEqual(self.table_bytes(), before)

    def test_every_write_route_rejects_cross_site_origin(self):
        cookie = self.login()
        routes = ["/api/auth/login", "/api/auth/logout", "/api/auth/change-password", "/api/analytics/event",
                  "/api/users", "/api/users/editor", "/api/users/editor/delete",
                  f"/api/tables/{PROMO}/rows", f"/api/tables/{PROMO}/import",
                  "/api/backups/x/restore", "/api/clean-check/abc/resolve"]
        for path in routes:
            status, body, _ = self.call("POST", path, {}, {"Origin": EVIL, "Cookie": cookie})
            self.assertEqual((status, "error" in body), (403, True), path)

    def test_sec_fetch_site_cross_site_is_rejected_even_without_origin(self):
        cookie = self.login()
        self.assertEqual(self.write({"Sec-Fetch-Site": "cross-site"}, cookie)[0], 403)

    def test_null_and_lookalike_origins_are_rejected(self):
        cookie = self.login()
        for origin in ("null", "http://127.0.0.1.evil.example", "http://evil.example:8321", "https://localhost.evil.example"):
            self.assertEqual(self.write({"Origin": origin}, cookie)[0], 403, origin)

    def test_loopback_origin_no_origin_and_same_origin_pass(self):
        cookie = self.login()
        cases = ["http://localhost:5188", "http://127.0.0.1:%d" % self.port, "http://localhost:%d" % self.port,
                 "http://[::1]:%d" % self.port, None]
        for origin in cases:
            status, body, _ = self.write({"Origin": origin} if origin else None, cookie)
            self.assertEqual(status, 200, (origin, body))
        alias = "other.local:%d" % self.port
        self.assertEqual(self.write({"Origin": "http://" + alias, "Host": alias}, cookie)[0], 200)
        for headers in ({"Origin": "http://other.local:9999", "Host": alias}, {"Origin": "http://evil.example:%d" % self.port, "Host": alias}):
            self.assertEqual(self.write(headers, cookie)[0], 403, headers)

    def test_reads_are_not_affected(self):
        cookie = self.login()
        self.assertEqual(self.call("GET", "/api/ping", None, {"Origin": EVIL, "Sec-Fetch-Site": "cross-site"})[0], 200)
        self.assertEqual(self.call("GET", "/api/pack", None, {"Origin": EVIL, "Sec-Fetch-Site": "cross-site", "Cookie": cookie})[0], 200)


class EmptyDataDirTest(ServerCase):
    """data/tables 为空：服务器照常起，/api/pack 404（前端回落内置数据），管理台仍要会话。"""
    seed_tables = False

    def test_empty(self):
        status, body, _ = self.call("GET", "/api/ping")
        self.assertEqual((status, body["hasPack"], body["mode"]), (200, False, "server"))
        self.assertEqual(self.call("GET", "/api/pack")[0], 401)
        cookie = self.login()
        self.assertEqual(self.call("GET", "/api/pack", headers={"Cookie": cookie})[0], 404)
        self.assertEqual(self.call("GET", "/api/tables")[0], 401)
        self.assertEqual(self.call("GET", "/api/tables", headers={"Cookie": cookie})[0], 200)

    def test_unknown_api_404_and_bad_json_400(self):
        self.assertEqual(self.call("GET", "/api/nope")[0], 404)
        # PriceAgent 退役（2026-12-01）：/api/agent/* 路由已删除
        self.assertEqual(self.call("GET", "/api/agent/providers")[0], 404)
        self.assertEqual(self.call("POST", "/api/auth/login", "{not json")[0], 400)


class RebuildCommandTest(unittest.TestCase):
    def test_rebuild_writes_pack_and_exits(self):
        d = tempfile.mkdtemp(prefix="pl-rebuild-")
        try:
            write_fixture(d)
            env = dict(os.environ, PRICLENS_DATA_DIR=d)
            out = subprocess.run([sys.executable, "-X", "utf8", os.path.join(SERVER, "server.py"), "--rebuild"], env=env,
                                 capture_output=True, text=True, timeout=60)
            self.assertEqual(out.returncode, 0, out.stdout + out.stderr)
            self.assertIn("打包完成", out.stdout)
            with open(os.path.join(d, "latest-pack.json"), encoding="utf-8") as f:
                pack = json.load(f)
            self.assertEqual((pack["kind"], pack["v"], pack["meta"]["factRows"]), ("pricelens-data-pack", 2, 27))
            shutil.rmtree(os.path.join(d, "tables"))
            os.makedirs(os.path.join(d, "tables"))
            out = subprocess.run([sys.executable, "-X", "utf8", os.path.join(SERVER, "server.py"), "--rebuild"], env=env,
                                 capture_output=True, text=True, timeout=60)
            self.assertEqual(out.returncode, 2)
        finally:
            shutil.rmtree(d, ignore_errors=True)


if __name__ == "__main__":
    unittest.main()
