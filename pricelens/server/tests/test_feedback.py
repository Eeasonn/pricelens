"""Feedback storage, HTTP authorization, cross-origin isolation and duplicate submissions."""
import http.client
import io
import json
import os
import subprocess
import sys
import tempfile
import time
import unittest
import uuid
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

HERE = Path(__file__).resolve().parent
SERVER = HERE.parent
sys.path[:0] = [str(HERE), str(SERVER)]
import auth
import feedback
import feedback_gateway as gateway
import server
from test_data_service import free_port, write_fixture


def sample(**patch):
    return dict({"name": "测试同事", "employeeId": "00321", "requestId": uuid.uuid4().hex,
                 "category": "system", "issue": "操作体验", "description": "希望保留我选择的横轴范围。"}, **patch)


class GatewayTests(unittest.TestCase):
    origin = "https://reader.example"

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.inbox = feedback.Inbox(tmp.name)
        self.app = gateway.make_application(tmp.name, self.origin)
        self.private = gateway.make_reviewer(tmp.name, "reviewer", "a" * 64)

    def request(self, data=b"", app=None, **overrides):
        response = {}
        env = {"REQUEST_METHOD": "POST", "PATH_INFO": feedback.PUBLIC_PATH, "HTTP_ORIGIN": self.origin,
               "wsgi.input": io.BytesIO(data), "CONTENT_LENGTH": str(len(data)),
               "CONTENT_TYPE": "application/json;charset=utf-8", "HTTP_X_REAL_IP": "127.0.0.1", **overrides}

        def start(status, headers):
            response.update(code=int(status[:3]), headers=dict(headers))
        raw = b"".join((app or self.app)(env, start))
        self.assertEqual(response["headers"]["Cache-Control"], "no-store")
        return response["code"], response["headers"], json.loads(raw) if raw else None

    def test_no_other_public_routes_or_cookie_or_invalid_payload(self):
        for path in (*feedback.ADMIN_PATHS, feedback.SUBMIT_PATH, "/"):
            self.assertEqual(self.request(PATH_INFO=path)[0], 404)
        for patch, expected in (({"REQUEST_METHOD": "GET"}, 404), ({"QUERY_STRING": "q=x"}, 404),
                                ({"HTTP_ORIGIN": self.origin + ".invalid"}, 403), ({"HTTP_COOKIE": "a=b"}, 403),
                                ({"CONTENT_TYPE": "text/plain"}, 415), ({"CONTENT_LENGTH": "abc"}, 400),
                                ({"CONTENT_LENGTH": "33000"}, 413), ({"CONTENT_LENGTH": "123"}, 400)):
            code, headers, _ = self.request(b"{}", **patch)
            self.assertEqual(code, expected)
            if expected in (403, 404):
                self.assertNotIn("Access-Control-Allow-Origin", headers)
        for malformed in (b"", b"{", b"\xff", json.dumps(sample(name="\ud800")).encode()):
            self.assertEqual(self.request(malformed)[0], 400)
        self.assertEqual(self.inbox.inbox({})["total"], 0)

    def test_public_receipt_to_restricted_reviewer(self):
        st, hdr, _ = self.request(REQUEST_METHOD="OPTIONS", HTTP_ACCESS_CONTROL_REQUEST_METHOD="POST")
        self.assertEqual((st, hdr["Access-Control-Allow-Origin"]), (204, self.origin))
        self.assertNotIn("Access-Control-Allow-Credentials", hdr)
        raw = gateway.encode(sample())
        st, hdr, receipt = self.request(raw)
        self.assertEqual((st, list(receipt)), (200, ["id"]))
        self.assertEqual(self.request(raw)[2], receipt)

        def review(verb, body):
            code, headers, result = self.request(gateway.encode(body), app=self.private, HTTP_ORIGIN="",
                                                 HTTP_X_DEVICE="a" * 64, PATH_INFO="/api/feedback/" + verb)
            self.assertEqual(code, 200)
            self.assertNotIn("Access-Control-Allow-Origin", headers)
            return result
        self.assertEqual(review("inbox", {"search": receipt["id"]})["total"], 1)
        self.assertEqual(review("detail", receipt)["employeeId"], "00321")
        updated = review("update", dict(receipt, status="done", version=1, team="product", note="已验收"))
        self.assertEqual(updated["history"][0]["actor"], "reviewer")

    def test_reviewer_requires_pinned_device_and_does_not_serve_browsers(self):
        params = {"HTTP_ORIGIN": "", "PATH_INFO": feedback.ADMIN_PATHS[0], "HTTP_X_DEVICE": "a" * 64}
        for patch, expected in (({"HTTP_ORIGIN": self.origin}, 403), ({"HTTP_X_DEVICE": ""}, 403),
                                ({"HTTP_X_DEVICE": "b" * 64}, 403), ({"HTTP_COOKIE": "user=admin"}, 403),
                                ({"PATH_INFO": feedback.PUBLIC_PATH}, 404), ({"REQUEST_METHOD": "GET"}, 404)):
            code, headers, _ = self.request(b"{}", app=self.private, **{**params, **patch})
            self.assertEqual(code, expected)
            self.assertNotIn("Access-Control-Allow-Origin", headers)
        with self.assertRaises(ValueError):
            gateway.make_reviewer("", "admin", "")


class InboxTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = tmp.name
        self.inbox = feedback.Inbox(tmp.name)

    def test_private_storage_retry_and_no_implicit_page(self):
        message = sample()
        with ThreadPoolExecutor(max_workers=5) as pool:
            receipts = list(pool.map(lambda _: self.inbox.submit(message, "viewer", "local"), range(5)))
        self.assertEqual(len(set(x["id"] for x in receipts)), 1)
        receipt = receipts[0]
        self.assertEqual(list(receipt), ["id"])
        reopened = feedback.Inbox(self.root)
        self.assertNotIn("context", reopened.detail(receipt))
        self.assertEqual(reopened.detail(receipt)["employeeId"], "00321")
        self.assertEqual(reopened.inbox({"page": "none", "search": "00321"})["total"], 1)
        self.assertEqual(reopened.inbox({"page": "dashboard"})["total"], 0)
        with self.assertRaises(feedback.FeedbackError) as error:
            reopened.submit(dict(message, name="另一位"), "viewer", "local")
        self.assertEqual(error.exception.status, 409)
        self.assertEqual(os.listdir(self.root), ["feedback"])

    def test_validation_and_page_restrictions(self):
        for patch in ({"name": " "}, {"employeeId": ""}, {"employeeId": "abc def"}, {"employeeId": 321},
                      {"description": "   "}, {"description": "1" * 501}, {"issue": "价格有误"},
                      {"amount": "2"}, {"client": "URL"}, {"context": {"page": "dashboard", "url": "?x"}},
                      {"context": {"page": "ops", "section": "post"}},
                      {"context": {"page": "config", "section": "feedback"}},
                      {"context": {"page": "dashboard", "section": "merged"}},
                      {"context": {"page": "dashboard", "section": "users"}},
                      {"context": {"page": "dashboard", "filters": {"secret": "token"}}},
                      {"context": {"page": "dashboard", "filters": {"start": "202651", "end": "202649"}}},
                      {"context": {"page": "dashboard", "filters": {"country": "ALL"}}}):
            with self.subTest(patch=patch), self.assertRaises(feedback.FeedbackError):
                feedback.validate_submission(sample(**patch), "viewer")
        for patch in ({"productUrl": "javascript:alert(1)"}, {"productUrl": "https://store.example/?token=private"},
                      {"productUrl": "http://127.0.0.1/admin"}, {"productUrl": "https://name:pw@site.example"},
                      {"amount": "20"}, {"amount": "-1", "currency": "SGD"}, {"currency": "USD"}):
            with self.subTest(patch=patch), self.assertRaises(feedback.FeedbackError):
                feedback.validate_submission(sample(category="price", issue="缺价补采", **patch), "viewer")
        with self.assertRaises(feedback.FeedbackError):
            feedback.validate_submission(sample(context={"page": "config", "section": "users"}), "operator")

    def test_paging_filtering_assignment_audit_and_conflict(self):
        for i in range(26):
            self.inbox.submit(sample(), "viewer", str(i))
        self.assertEqual(len(self.inbox.inbox({})["items"]), 25)
        self.assertEqual(len(self.inbox.inbox({"offset": 25})["items"]), 1)
        ctx = {"page": "dashboard", "section": "compare", "position": "价格明细",
               "filters": {"country": "SG", "industry": "穿戴", "platforms": ["Shopee"],
                           "products": ["Watch GT 7 Pro"], "start": "202649", "end": "202650",
                           "currency": "usd", "granularity": "week"}}
        msg = sample(category="price", issue="价格有误", amount="123.45", currency="SGD",
                     productUrl="https://example.org/item", context=ctx)
        receipt = self.inbox.submit(msg, "viewer", "local")
        selected = self.inbox.inbox({"country": "SG", "page": "dashboard", "status": "open",
                                     "team": "price", "category": "price", "search": "gt 7"})
        self.assertEqual(selected["total"], 1)
        self.assertNotIn("employeeId", selected["items"][0])
        self.assertNotIn("name", selected["items"][0])
        self.assertEqual(self.inbox.detail(receipt)["context"], ctx)
        change = dict(receipt, version=1, team="product", status="working", note="已复现")
        self.inbox.update(change, "a")
        with self.assertRaises(feedback.FeedbackError) as error:
            self.inbox.update(change, "b")
        self.assertEqual(error.exception.status, 409)
        with self.assertRaises(feedback.FeedbackError):
            self.inbox.update(dict(change, version=2, status="done", note=""), "a")
        self.inbox.update(dict(change, version=2, status="followup", note="待核实"), "a")
        self.inbox.update(dict(change, version=3, status="done", note="已回访"), "b")
        after = self.inbox.update(dict(change, version=4, status="open", note="重新跟进"), "b")
        self.assertEqual([e["status"] for e in after["history"]], ["open", "done", "followup", "working"])
        self.assertEqual(after["history"][1]["actor"], "b")
        self.assertEqual(after["currency"], "SGD")

    def test_inbox_context_allows_only_dropdown_filters_for_administrators(self):
        filters = {"country": "SG", "ticketTeam": "price", "ticketState": "followup",
                   "ticketCategory": "price", "ticketPage": "none"}
        ctx = {"page": "config", "section": "feedback", "filters": filters}
        _, saved = feedback.validate_submission(sample(context=ctx), "admin")
        self.assertEqual(saved["context"], ctx)
        for extra in ({"ticketState": "invalid"}, {"search": "00321"}, {"products": ["test"]}):
            with self.assertRaises(feedback.FeedbackError):
                feedback.validate_submission(sample(context=dict(ctx, filters=dict(filters, **extra))), "admin")
        with self.assertRaises(feedback.FeedbackError):
            feedback.validate_submission(sample(context=ctx), "operator")

    def test_rate_limit_and_mode(self):
        for _ in range(20):
            self.inbox.submit(sample(), "viewer", "local")
        with self.assertRaises(feedback.FeedbackError) as error:
            self.inbox.submit(sample(), "viewer", "local")
        self.assertEqual(error.exception.status, 429)
        for path in (*feedback.ADMIN_PATHS, feedback.SUBMIT_PATH):
            self.assertFalse(server._is_known_protected_path(path, app_mode="dashboard"))
            self.assertTrue(server._is_known_protected_path(path, app_mode="datatool"))


class HttpTests(unittest.TestCase):
    origin = "https://reader.example"

    @classmethod
    def setUpClass(cls):
        tmp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(tmp.cleanup)
        write_fixture(tmp.name)
        cls.root = Path(tmp.name)
        manager = auth.Auth(tmp.name, lan_mode=False)
        manager._write([auth.make_account(role, "TestFeedbackOnly", role, role, must_change_password=False)
                        for role in ("admin", "operator")])
        cls.port = free_port()
        env = dict(os.environ, PRICLENS_PORT=str(cls.port), PRICLENS_DATA_DIR=tmp.name,
                   PRICLENS_FEEDBACK_ORIGIN=cls.origin)
        log = open(cls.root / "server.log", "w", encoding="utf-8")
        cls.addClassCleanup(log.close)
        proc = subprocess.Popen([sys.executable, "-X", "utf8", "-u", str(SERVER / "server.py")],
                                env=env, stdout=log, stderr=subprocess.STDOUT)
        cls.addClassCleanup(proc.wait, timeout=10)
        cls.addClassCleanup(proc.terminate)
        for _ in range(150):
            try:
                if cls.req("/api/ping", method="GET")[0] == 200:
                    return
            except OSError:
                time.sleep(0.2)
        raise RuntimeError("反馈测试服务未启动")

    @classmethod
    def req(cls, path, data=None, method="POST", cookie=None, headers=None):
        conn = http.client.HTTPConnection("127.0.0.1", cls.port, timeout=8)
        try:
            hdr = {"Content-Type": "application/json", **(headers or {})}
            if cookie:
                hdr["Cookie"] = cookie
            conn.request(method, path, json.dumps(data).encode() if data is not None else None, hdr)
            res = conn.getresponse()
            payload = res.read()
            data = json.loads(payload) if payload and res.headers.get_content_type() == "application/json" else None
            return res.status, data, dict(res.getheaders())
        finally:
            conn.close()

    def login(self, role):
        st, _, hdr = self.req("/api/auth/login", {"username": role, "password": "TestFeedbackOnly"})
        self.assertEqual(st, 200)
        return hdr["Set-Cookie"].split(";")[0]

    def test_authenticated_write_private_review(self):
        self.assertEqual(self.req(feedback.SUBMIT_PATH, sample())[0], 401)
        self.assertEqual(self.req(feedback.SUBMIT_PATH, sample(), headers={"Origin": self.origin})[0], 403)
        guest = self.req("/api/auth/guest", {})[2]["Set-Cookie"].split(";")[0]
        operator = self.login("operator")
        admin = self.login("admin")
        st, receipt, _ = self.req(feedback.SUBMIT_PATH, sample(), cookie=guest)
        self.assertEqual(st, 200, receipt)
        self.assertEqual(list(receipt), ["id"])
        for path in feedback.ADMIN_PATHS:
            for user, expected in ((None, 401), (guest, 403), (operator, 403)):
                self.assertEqual(self.req(path, receipt, cookie=user)[0], expected)
            self.assertEqual(self.req(path, receipt, cookie=admin, headers={"Origin": self.origin})[0], 403)
        self.assertEqual(self.req("/api/feedback/inbox", {"search": receipt["id"]}, cookie=admin)[1]["total"], 1)
        st, detail, hdr = self.req("/api/feedback/detail", receipt, cookie=admin)
        self.assertEqual(st, 200)
        self.assertEqual(hdr["Cache-Control"], "no-store")
        self.assertNotIn("Access-Control-Allow-Origin", hdr)
        self.assertEqual(detail["employeeId"], "00321")
        st, data, _ = self.req("/api/feedback/update",
                               dict(receipt, status="working", version=1, team="price", note="转交"), cookie=admin)
        self.assertEqual(st, 200)
        self.assertEqual(data["history"][0]["actor"], "admin")
        self.assertNotIn("00321", (self.root / "server.log").read_text(encoding="utf-8"))

    def test_public_write_only_exact_origin(self):
        path = feedback.PUBLIC_PATH
        allowed = {"Origin": self.origin, "Sec-Fetch-Site": "cross-site"}
        options = {**allowed, "Access-Control-Request-Method": "POST"}
        st, _, headers = self.req(path, method="OPTIONS", headers=options)
        self.assertEqual(st, 204)
        self.assertEqual(headers["Access-Control-Allow-Origin"], self.origin)
        self.assertNotIn("Access-Control-Allow-Credentials", headers)
        for target in (feedback.SUBMIT_PATH, *feedback.ADMIN_PATHS):
            st, _, hdr = self.req(target, method="OPTIONS", headers=options)
            self.assertEqual(st, 501)
            self.assertNotIn("Access-Control-Allow-Origin", hdr)
        self.assertEqual(self.req(path, method="GET", headers=allowed)[0], 404)
        self.assertEqual(self.req(path, sample(), headers=allowed, cookie="user=abc")[0], 403)
        for origin in ("", "null", self.origin + ".invalid", "http://reader.example"):
            self.assertEqual(self.req(path, sample(), headers={"Origin": origin})[0], 403)
        self.assertEqual(self.req(path, sample(), headers={**allowed, "Content-Type": "text/plain"})[0], 415)
        self.assertEqual(self.req(path, sample(description="a" * 40000), headers=allowed)[0], 413)
        self.assertEqual(self.req(path, sample(context={"page": "config"}), headers=allowed)[0], 403)
        message = sample(category="price", issue="缺价补采",
                         context={"page": "dashboard", "filters": {"country": "GB"}})
        st, result, hdr = self.req(path, message, headers=allowed)
        self.assertEqual(st, 200, result)
        self.assertEqual(hdr["Access-Control-Allow-Origin"], self.origin)
        self.assertEqual(list(result), ["id"])
        self.assertEqual(hdr["Cache-Control"], "no-store")
        self.assertEqual(self.req(path, message, headers=allowed)[1], result)
        admin = self.login("admin")
        query = {"country": "GB", "search": result["id"], "team": "price"}
        st, inbox, hdr = self.req("/api/feedback/inbox", query, cookie=admin)
        self.assertEqual((st, inbox["total"]), (200, 1))
        self.assertNotIn("Access-Control-Allow-Origin", hdr)
        self.assertNotIn("employeeId", inbox["items"][0])
        st, detail, _ = self.req("/api/feedback/detail", result, cookie=admin)
        self.assertEqual(st, 200)
        self.assertEqual(detail["context"], message["context"])
        self.assertEqual(detail["employeeId"], message["employeeId"])
