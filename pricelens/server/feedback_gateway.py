"""Separate WSGI applications for the two private Unix sockets behind HTTPS.

The public process only accepts submissions. The review process requires a
verified client certificate at the TLS edge and its pinned fingerprint passed
by the proxy. Neither application loads the price database or user directory.
"""
import json
import os
import re
from http import HTTPStatus

from feedback import ADMIN_PATHS, LIMIT_BYTES, PUBLIC_PATH, FeedbackError, Inbox, public_headers


def encode(value):
    return json.dumps(value, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode()


def receive(env):
    if env.get("CONTENT_TYPE", "").split(";")[0].strip().lower() != "application/json":
        raise FeedbackError("请使用 JSON 提交反馈", 415)
    length = env.get("CONTENT_LENGTH") or ""
    if not length.isdecimal() or len(length) > 8:
        raise FeedbackError("反馈长度无效")
    size = int(length)
    if size > LIMIT_BYTES:
        raise FeedbackError("内容过长，请精简后重试", 413)
    if size <= 0:
        raise FeedbackError("缺少反馈内容")
    raw = env["wsgi.input"].read(size)
    if len(raw) != size:
        raise FeedbackError("未完整接收反馈")
    try:
        return json.loads(raw.decode("utf-8"))
    except (ValueError, RecursionError):
        raise FeedbackError("反馈格式有误") from None


def application_for(handle):
    def application(env, start):
        headers = {"Cache-Control": "no-store", "Content-Type": "application/json; charset=utf-8",
                   "X-Content-Type-Options": "nosniff"}
        try:
            if env.get("QUERY_STRING"):
                raise FeedbackError("没有此入口", 404)
            value = handle(env, headers)
            code, result = (204, b"") if value is None else (200, encode(value))
        except FeedbackError as exc:
            code, result = exc.status, encode({"error": str(exc)})
        except (ValueError, TypeError):
            code, result = 400, encode({"error": "请检查反馈内容"})
        except Exception:
            # Do not log request contents, personal details or SQLite diagnostics.
            code, result = 503, encode({"error": "反馈暂未确认，请稍后重试"})
        if code != 204:
            headers["Content-Length"] = str(len(result))
        start(f"{code} {HTTPStatus(code).phrase}", list(headers.items()))
        return [result]
    return application


def make_application(folder, allowed):
    store = Inbox(folder)

    def submit(env, headers):
        if env.get("PATH_INFO") != PUBLIC_PATH:
            raise FeedbackError("没有此入口", 404)
        method = env.get("REQUEST_METHOD")
        headers.update(public_headers(allowed, method, [env.get("HTTP_ORIGIN")], env.get("HTTP_COOKIE"),
                                      env.get("HTTP_ACCESS_CONTROL_REQUEST_METHOD")))
        if method == "OPTIONS":
            return None
        # The TLS proxy replaces X-Real-IP with the actual remote address.
        client = env.get("HTTP_X_REAL_IP") or env.get("REMOTE_ADDR", "local")
        return store.submit(receive(env), "viewer", client)
    return application_for(submit)


def make_reviewer(folder, actor, device):
    if not actor or not re.fullmatch("[a-f0-9]{64}", device):
        raise ValueError("Private reviewer identity missing")
    store = Inbox(folder)

    def review(env, _headers):
        if env.get("HTTP_X_DEVICE") != device or env.get("HTTP_ORIGIN") or env.get("HTTP_COOKIE"):
            raise FeedbackError("需要已配对的管理设备", 403)
        path = env.get("PATH_INFO")
        if env.get("REQUEST_METHOD") != "POST" or path not in ADMIN_PATHS:
            raise FeedbackError("没有此入口", 404)
        body = receive(env)
        if path == "/api/feedback/inbox":
            return store.inbox(body)
        if path == "/api/feedback/detail":
            return store.detail(body)
        if path == "/api/feedback/update":
            return store.update(body, actor)
        raise FeedbackError("没有此入口", 404)
    return application_for(review)


def public():
    return make_application(os.environ["PRICLENS_DATA_DIR"], os.environ["PRICLENS_FEEDBACK_ORIGIN"])


def private():
    return make_reviewer(os.environ["PRICLENS_DATA_DIR"], os.environ["PRICLENS_FEEDBACK_ACTOR"],
                         os.environ["PRICLENS_FEEDBACK_DEVICE"])
