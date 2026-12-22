"""Device console tests with a disposable localhost port and no external requests."""
import http.client
import importlib.util
import json
from pathlib import Path
import tempfile
import threading
import unittest
from concurrent.futures import ThreadPoolExecutor

SCRIPT = Path(__file__).resolve().parents[2] / "scripts" / "feedback_admin.py"
SPEC = importlib.util.spec_from_file_location("feedback_admin", SCRIPT)
console = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(console)


class PairedConsoleTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name)
        (root / "feedback-admin.html").write_text("<title>Private</title>")
        (root / "assets").mkdir()
        (root / "assets" / "example.js").write_text("export {};")
        (root / "operator.key").write_text("dummy")
        (root / "assets" / "other.js").symlink_to(root / "operator.key")
        self.calls = []

        def exchange(path, body):
            self.calls.append((path, json.loads(body)))
            return 200, {"items": [], "total": 0}
        self.server = console.Console(root, exchange)
        self.addCleanup(self.server.server_close)
        thread = threading.Thread(target=self.server.serve_forever, args=(0.04,), daemon=True)
        thread.start()
        self.addCleanup(thread.join)
        self.addCleanup(self.server.shutdown)

    def req(self, path, data=None, token="", **extra):
        conn = http.client.HTTPConnection(self.server.host, timeout=5)
        headers = {"Origin": self.server.origin, "Content-Type": "application/json", **extra}
        if token:
            headers["Authorization"] = "Bearer " + token
        try:
            conn.request("GET" if data is None else "POST", path,
                         None if data is None else json.dumps(data).encode(), headers)
            resp = conn.getresponse()
            self.assertNotIn("Access-Control-Allow-Origin", resp.headers)
            self.assertEqual(resp.headers["Cache-Control"], "no-store")
            self.assertIn("frame-ancestors 'none'", resp.headers["Content-Security-Policy"])
            payload = resp.read()
            return resp.status, json.loads(payload) if data is not None else payload
        finally:
            conn.close()

    def test_only_the_static_entry_and_its_assets(self):
        self.assertEqual(self.req("/")[0], 200)
        self.assertEqual(self.req("/assets/example.js")[0], 200)
        self.assertEqual(self.req("/", Host="elsewhere.example")[0], 403)
        for path in ("/operator.key", "/assets/other.js", "/assets/../operator.key",
                     "/assets/%2e%2e/operator.key", "/api/feedback/inbox"):
            self.assertEqual(self.req(path)[0], 404)
        self.assertFalse(self.calls)

    def test_ticket_once_same_origin_scope_refresh_and_logout(self):
        path = console.OPERATIONS[0]
        login = "/api/review/session"
        body = {"ticket": self.server.ticket}
        self.assertEqual(self.req(path, {})[0], 401)
        self.assertEqual(self.req(login, body, Origin="https://example.org")[0], 403)
        self.assertEqual(self.req(login, {"ticket": "错误"})[0], 401)
        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(lambda _: self.req(login, body), range(2)))
        self.assertEqual(sorted(status for status, payload in results), [200, 401])
        token = next(payload["session"] for status, payload in results if status == 200)
        self.assertNotEqual(token, body["ticket"])
        self.assertEqual(self.req(login, {}, token)[1]["session"], token)
        self.assertEqual(self.req(path, {}, token, Origin="null")[0], 403)
        self.assertEqual(self.req("/api/feedback/public", {}, token)[0], 404)
        self.assertEqual(self.req(path, {"f": "x" * 40000}, token)[0], 413)
        self.assertEqual(self.req(path, {}, token)[0], 200)
        self.assertEqual(self.req("/api/review/exit", {}, token)[0], 200)
        self.assertEqual(self.req(path, {}, token)[0], 401)
        self.assertEqual(self.req(login, body)[0], 401)
        self.assertEqual(self.calls, [(path, {})])

    def test_expiry_and_disconnected_service(self):
        token = self.req("/api/review/session", {"ticket": self.server.ticket})[1]["session"]

        def offline(*args):
            raise OSError("connection diagnostics must not be sent to the browser")
        self.server.exchange = offline
        code, msg = self.req(console.OPERATIONS[0], {}, token)
        self.assertEqual(code, 502)
        self.assertNotIn("diagnostics", msg["error"])
        self.server.deadline = 0
        self.assertEqual(self.req(console.OPERATIONS[0], {}, token)[0], 401)
