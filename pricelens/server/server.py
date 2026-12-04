#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
PriceLens 内网服务器（11 张表 → 数据包 + 三层 RBAC + 局域网共享 + 访问运营统计）。

纯标准库（http.server + csv/json/gzip/zipfile/socket）——零第三方依赖。目录形态：
  开发态：pricelens/server/ —— web = pricelens/dist，data = server/data
  部署态：PriceLens-Server/ —— server.py 与 web/、data/ 同级
数据：data/tables/<表名>.csv（11 张表，唯一数据源）→ data/latest-pack.json（打包结果）。

公开接口（看图用）：
  GET  /api/ping                     → {ok, mode:'server', hasPack, meta}
  GET  /api/pack                     → v2 数据包（no-store；无表 404）
账号与会话：
  POST /api/auth/login  {username,password} → 200 {user,role} + Set-Cookie；错 401；停用 403；限流 429
  POST /api/auth/logout                     → 会话立即作废
  GET  /api/auth/me                         → 200 {user,role} / 401
已登录全员接口（admin / operator / viewer）：
  POST /api/auth/change-password {oldPassword,newPassword} → 改自己密码
  POST /api/analytics/event {type,page,section,country,industry,detail} → 上报访问/导出事件
  GET  /api/server-info → {host,port,lanUrls,localUrl,tablesVersion}
数据维护接口（要求 admin 或 operator；viewer 一律 403）：
  GET  /api/tables                            → 11 张表 schema 与行数
  GET  /api/tables/<表>?q=&<列>=<值>&weekFrom=&weekTo=&sort=&desc=1&offset=&limit=  → {total, rows, columns}
  POST /api/tables/<表>/rows {upserts:[{...}], deletes:[行ID], reason} → 校验 → 备份 → 写 → 重打包
  GET  /api/tables/<表>/export?format=xlsx|csv[&filtered=1&<同查询参数>] → 模板文件
  POST /api/tables/<表>/import?mode=upsert|replace&partial=0|1&dryRun=1|0[&echo=1]  body = 文件字节
  GET  /api/clean-check                       → 待核查清单（只提示、不改写）
  POST /api/clean-check/batch-ignore {ids, note}
  POST /api/clean-check/<id>/resolve {action, rowId, changes?, note}
  GET  /api/clean-check/log                   → 处理记录
管理员专属接口（仅 admin；operator / viewer 一律 403）：
  GET  /api/backups                           → 备份列表
  POST /api/backups/<id>/restore              → 恢复（先备份当前表）
  GET  /api/users                             → 账号列表（不含 salt/hash）
  POST /api/users                             → 新建账号
  POST /api/users/<username>                  → 编辑账号/改角色/停用/重置密码
  POST /api/users/<username>/delete           → 删除账号
  GET  /api/analytics/summary?days=30         → 访问运营统计汇总
  GET  /api/analytics/export?days=30          → 访问运营明细 CSV（UTF-8 BOM）
写接口（POST）校验来源：带 Origin 且既非回环也非同源（含同局域网 Host == Origin）、或
  Sec-Fetch-Site: cross-site → 403；curl / 本机脚本不带 Origin 照常。见 _post_origin_rejected。
"""
import csv
import io
import json
import os
import re
import socket
import sys
import traceback
from datetime import datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, quote, unquote, urlparse

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

import analytics  # noqa: E402
import auth  # noqa: E402
import xlsx_io  # noqa: E402
from store import DEFAULT_CLEAN, Store, WriteRejected  # noqa: E402
from tables import TABLES  # noqa: E402

HOST = os.environ.get("PRICLENS_HOST", "127.0.0.1").strip() or "127.0.0.1"
PORT = int(os.environ.get("PRICLENS_PORT", "8321"))
_DEV = os.path.basename(os.path.dirname(HERE)) == "pricelens"
WEB_DIR = os.path.join(os.path.dirname(HERE), "dist") if _DEV else os.path.join(HERE, "web")
DATA_DIR = os.environ.get("PRICLENS_DATA_DIR") or os.path.join(HERE, "data")
MAX_UPLOAD = 64 * 1024 * 1024

MIME = {
    ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8", ".json": "application/json; charset=utf-8",
    ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
    ".svg": "image/svg+xml", ".webp": "image/webp", ".ico": "image/x-icon",
    ".txt": "text/plain; charset=utf-8", ".md": "text/plain; charset=utf-8",
    ".vtt": "text/vtt; charset=utf-8", ".xlsx": "application/octet-stream",
    ".woff": "font/woff", ".woff2": "font/woff2",
}

_LOOPBACK_HOSTS = ("localhost", "127.0.0.1", "::1")


def _is_usable_lan_ipv4(ip):
    if not ip or ":" in ip:
        return False
    if ip.startswith("127.") or ip.startswith("169.254.") or ip == "0.0.0.0":
        return False
    parts = ip.split(".")
    if len(parts) != 4:
        return False
    try:
        return all(0 <= int(p) <= 255 for p in parts)
    except ValueError:
        return False


def get_lan_ipv4s():
    """纯标准库检测本机局域网 IPv4 地址列表（优先主路由出口 IP，过滤回环与链路本地地址）。"""
    found = []

    def add(ip):
        if _is_usable_lan_ipv4(ip) and ip not in found:
            found.append(ip)

    # 方法 1：UDP 路由探测（不发任何网络包，只问操作系统默认出口网卡 IP）
    for target in (("8.8.8.8", 80), ("10.255.255.255", 1), ("192.168.1.1", 80)):
        try:
            with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
                s.settimeout(0.2)
                s.connect(target)
                add(s.getsockname()[0])
        except OSError:
            pass

    # 方法 2：主机名解析补充多网卡地址
    try:
        hostname = socket.gethostname()
        for info in socket.getaddrinfo(hostname, None, socket.AF_INET):
            add(info[4][0])
    except OSError:
        pass

    return found


def _post_origin_rejected(headers):
    """写接口的来源校验：
      · Sec-Fetch-Site: cross-site → 拒；
      · 带 Origin 且「主机:端口」既不是回环（localhost / 127.0.0.1 / ::1），也不等于本请求
        的 Host（同源局域网如 http://192.168.1.10:8321 访问同 Host 可通过）→ 拒；
      · 不带 Origin（curl / 本机脚本 / 计划任务）→ 照常。
    会话 Cookie 是 SameSite=Strict，跨站请求本来就不带；来源校验是第二道。"""
    if (headers.get("Sec-Fetch-Site") or "").strip().lower() == "cross-site":
        return True
    origin = (headers.get("Origin") or "").strip()
    if not origin:
        return False
    try:
        parts = urlparse(origin)
    except ValueError:
        return True
    host = (parts.hostname or "").lower()
    if host in _LOOPBACK_HOSTS:
        return False
    return (parts.netloc or "").lower() != (headers.get("Host") or "").strip().lower()


class App:
    """进程级单例：数据服务 + 账号 + 访问运营统计。测试里可换 data_dir 重新初始化。"""
    store = None
    auth = None
    analytics = None
    host = HOST
    port = PORT

    @classmethod
    def init(cls, data_dir, host=None, port=None):
        os.makedirs(os.path.join(data_dir, "tables"), exist_ok=True)
        cls.store = Store(data_dir)
        cls.auth = auth.Auth(data_dir)
        cls.analytics = analytics.Analytics(data_dir)
        if host is not None:
            cls.host = host
        if port is not None:
            cls.port = port

    @classmethod
    def server_info(cls):
        if cls.host in ("0.0.0.0", "::", ""):
            lan_urls = [f"http://{ip}:{cls.port}" for ip in get_lan_ipv4s()]
        elif cls.host not in _LOOPBACK_HOSTS:
            lan_urls = [f"http://{cls.host}:{cls.port}"]
        else:
            lan_urls = []
        meta = cls.store.pack_meta() if cls.store else None
        return {
            "host": cls.host,
            "port": cls.port,
            "lanUrls": lan_urls,
            "localUrl": f"http://127.0.0.1:{cls.port}",
            "tablesVersion": meta.get("tablesVersion") if isinstance(meta, dict) else None,
        }


TABLE_PATH_RE = re.compile(r"^/api/tables/([^/]+)(?:/(rows|export|import))?$")
BACKUP_RE = re.compile(r"^/api/backups/([^/]+)/restore$")
CLEAN_RE = re.compile(r"^/api/clean-check/([0-9a-f]+)/resolve$")
USER_PATH_RE = re.compile(r"^/api/users/([^/]+)(?:/(delete))?$")


def _is_known_protected_path(path):
    return (
        path in (
            "/api/auth/change-password",
            "/api/analytics/event",
            "/api/analytics/summary",
            "/api/analytics/export",
            "/api/server-info",
            "/api/users",
            "/api/tables",
            "/api/backups",
            "/api/clean-check",
            "/api/clean-check/config",
            "/api/clean-check/batch-ignore",
            "/api/clean-check/log",
        )
        or TABLE_PATH_RE.match(path) is not None
        or BACKUP_RE.match(path) is not None
        or CLEAN_RE.match(path) is not None
        or USER_PATH_RE.match(path) is not None
    )


class Handler(BaseHTTPRequestHandler):
    server_version = "PriceLensServer/2.1"
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):
        sys.stderr.write("[%s] %s\n" % (datetime.now().strftime("%H:%M:%S"), fmt % args))

    # ---------- 基础 ----------
    def _send(self, status, body, ctype, headers=None):
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        for k, v in (headers or {}).items():
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(body)

    def _send_json(self, obj, status=200, headers=None):
        self._send(status, json.dumps(obj, ensure_ascii=False).encode("utf-8"), "application/json; charset=utf-8", headers)

    def _read_body(self):
        length = int(self.headers.get("Content-Length") or 0)
        if length > MAX_UPLOAD:
            raise ValueError("上传内容超过 64MB")
        return self.rfile.read(length) if length > 0 else b""

    def _json_body(self):
        raw = self._read_body()
        if not raw:
            return {}
        obj = json.loads(raw.decode("utf-8"))
        if not isinstance(obj, dict):
            raise ValueError("请求体必须是 JSON 对象")
        return obj

    def _token(self):
        return auth.token_from_cookie(self.headers.get("Cookie"))

    def _session(self):
        return App.auth.session(self._token())

    def _client_ip(self):
        try:
            return str(self.client_address[0] or "")
        except Exception:
            return ""

    def _ua(self):
        return str(self.headers.get("User-Agent") or "")

    def _record_event(self, ev_type, *, user="", role="", page="", section="", country="", industry="", detail=""):
        if App.analytics is None:
            return
        try:
            App.analytics.record({
                "type": ev_type,
                "user": user,
                "role": role,
                "ip": self._client_ip(),
                "page": page,
                "section": section,
                "country": country,
                "industry": industry,
                "detail": detail,
                "ua": self._ua(),
            })
        except Exception:
            pass  # 统计记录失败绝不影响业务接口

    # ---------- API ----------
    def _api(self, method):
        url = urlparse(self.path)
        path = url.path
        qs = {k: v[-1] for k, v in parse_qs(url.query).items()}
        if method == "POST" and _post_origin_rejected(self.headers):
            return self._send_json({"error": "已拒绝跨站写请求：服务器写接口只接受同源或本机来源"}, 403)
        store = App.store

        # ---- 公开接口 ----
        if method == "GET" and path == "/api/ping":
            return self._send_json({"ok": True, "service": "pricelens-server", "mode": "server",
                                    "hasPack": store.pack is not None, "rebuilding": False,
                                    "lastRebuildError": None, "lastRebuildErrorAt": None,
                                    "meta": store.pack_meta()})
        if method == "GET" and path == "/api/pack":
            if store.pack_bytes is None:
                return self._send_json({"error": "尚无数据（data/tables/ 下没有价格主表）"}, 404)
            return self._send(200, store.pack_bytes, "application/json; charset=utf-8")

        # ---- 认证接口 ----
        if path == "/api/auth/login" and method == "POST":
            body = self._json_body()
            uname = str(body.get("username") or "").strip()
            try:
                hit = App.auth.login(uname, body.get("password"), ip=self._client_ip())
            except auth.AuthError as e:
                self._record_event("login_fail", user=uname, detail=e.message)
                return self._send_json({"error": e.message}, e.status)
            if hit is None:
                self._record_event("login_fail", user=uname, detail="账号或密码错误")
                return self._send_json({"error": "账号或密码错误"}, 401)
            token, info = hit
            self._record_event("login_ok", user=info["user"], role=info["role"])
            return self._send_json(info, 200, {"Set-Cookie": auth.set_cookie(token)})

        if path == "/api/auth/logout" and method == "POST":
            prev = self._session()
            App.auth.logout(self._token())
            if prev:
                self._record_event("logout", user=prev["user"], role=prev["role"])
            return self._send_json({"ok": True}, 200, {"Set-Cookie": auth.clear_cookie()})

        if path == "/api/auth/me" and method == "GET":
            s = self._session()
            return self._send_json(s) if s else self._send_json({"error": "未登录"}, 401)

        # ---- 未知路由先返回 404（不误报 401） ----
        if not _is_known_protected_path(path):
            return self._send_json({"error": f"未知 API：{method} {path}"}, 404)

        # ---- 所有受保护接口一律要求有效会话 ----
        session = self._session()
        if session is None:
            return self._send_json({"error": "未登录或会话已失效"}, 401)
        op = session["user"]
        role = session["role"]

        # ---- 全员已登录接口（admin / operator / viewer） ----
        if path == "/api/auth/change-password" and method == "POST":
            body = self._json_body()
            try:
                App.auth.change_own_password(op, body.get("oldPassword"), body.get("newPassword"), keep_token=self._token())
            except auth.AuthError as e:
                return self._send_json({"error": e.message}, e.status)
            except ValueError as e:
                return self._send_json({"error": str(e)}, 400)
            return self._send_json({"ok": True})

        if path == "/api/analytics/event" and method == "POST":
            body = self._json_body()
            ev_type = str(body.get("type") or "").strip()
            if ev_type not in ("pageview", "export"):
                return self._send_json({"error": "仅允许上报 pageview 或 export 事件"}, 400)
            self._record_event(
                ev_type,
                user=op,
                role=role,
                page=body.get("page") or "",
                section=body.get("section") or "",
                country=body.get("country") or "",
                industry=body.get("industry") or "",
                detail=body.get("detail") or "",
            )
            return self._send_json({"ok": True})

        if path == "/api/server-info" and method == "GET":
            return self._send_json(App.server_info())

        # ---- 管理员专属接口：备份 / 账号 / 访问运营（仅 admin） ----
        if path.startswith("/api/backups") or path.startswith("/api/users") or path.startswith("/api/analytics/"):
            if role != "admin":
                return self._send_json({"error": "仅系统管理员可访问该功能"}, 403)

            if path == "/api/backups" and method == "GET":
                return self._send_json({"backups": store.backups()})
            m = BACKUP_RE.match(path)
            if m and method == "POST":
                bid = unquote(m.group(1))
                try:
                    out = store.restore(bid, op)
                    self._record_event("write", user=op, role=role, page="config", section="backups", detail=f"恢复备份 {bid}")
                    return self._send_json(out)
                except KeyError:
                    return self._send_json({"error": "没有这个备份"}, 404)

            if path == "/api/users" and method == "GET":
                return self._send_json({"users": App.auth.list_users()})
            if path == "/api/users" and method == "POST":
                body = self._json_body()
                try:
                    user = App.auth.create_user(
                        body.get("username"),
                        body.get("password"),
                        body.get("role"),
                        display_name=body.get("displayName", ""),
                    )
                except auth.AuthError as e:
                    return self._send_json({"error": e.message}, e.status)
                except ValueError as e:
                    return self._send_json({"error": str(e)}, 400)
                self._record_event("write", user=op, role=role, page="config", section="users",
                                   detail=f"新建账号 {user['username']} ({user['role']})")
                return self._send_json({"ok": True, "user": user})
            m = USER_PATH_RE.match(path)
            if m and method == "POST":
                target_user, action = unquote(m.group(1)), m.group(2)
                if action == "delete":
                    try:
                        App.auth.delete_user(target_user, actor=op)
                    except auth.AuthError as e:
                        return self._send_json({"error": e.message}, e.status)
                    self._record_event("write", user=op, role=role, page="config", section="users",
                                       detail=f"删除账号 {target_user}")
                    return self._send_json({"ok": True})
                if action is None:
                    body = self._json_body()
                    kw = {}
                    if "role" in body and body["role"] is not None:
                        kw["role"] = body["role"]
                    if "displayName" in body and body["displayName"] is not None:
                        kw["display_name"] = body["displayName"]
                    if "disabled" in body and body["disabled"] is not None:
                        kw["disabled"] = bool(body["disabled"])
                    if "password" in body and body["password"] is not None:
                        kw["password"] = body["password"]
                    try:
                        user = App.auth.update_user(target_user, **kw)
                    except auth.AuthError as e:
                        return self._send_json({"error": e.message}, e.status)
                    except ValueError as e:
                        return self._send_json({"error": str(e)}, 400)
                    self._record_event("write", user=op, role=role, page="config", section="users",
                                       detail=f"更新账号 {target_user}")
                    return self._send_json({"ok": True, "user": user})

            if path == "/api/analytics/summary" and method == "GET":
                try:
                    days = int(qs.get("days") or 30)
                except ValueError:
                    days = 30
                return self._send_json(App.analytics.summary(days=days, users_map=App.auth.users_map()))

            if path == "/api/analytics/export" and method == "GET":
                try:
                    days = int(qs.get("days") or 30)
                except ValueError:
                    days = 30
                body = App.analytics.export_csv(days=days)
                stamp = datetime.now().strftime("%Y%m%d-%H%M")
                name = f"访问运营记录-{stamp}.csv"
                self._record_event("export", user=op, role=role, page="config", section="analytics",
                                   detail=f"导出访问运营 CSV ({days}天)")
                return self._send(200, body, "text/csv; charset=utf-8", {
                    "Content-Disposition": f"attachment; filename=\"analytics.csv\"; filename*=UTF-8''{quote(name)}"})

            return self._send_json({"error": f"未知 API：{method} {path}"}, 404)

        # ---- 数据维护接口：/api/tables* 与 /api/clean-check*（admin 或 operator；viewer 403） ----
        if role not in ("admin", "operator"):
            return self._send_json({"error": "访客账号无权访问数据管理功能"}, 403)

        if path == "/api/tables" and method == "GET":
            return self._send_json({"tables": store.schema(), "meta": store.pack_meta()})
        m = TABLE_PATH_RE.match(path)
        if m:
            table, action = unquote(m.group(1)), m.group(2)
            if table not in TABLES:
                return self._send_json({"error": f"没有这张表：{table}"}, 404)
            reserved = {"q", "sort", "desc", "offset", "limit", "weekFrom", "weekTo", "format", "filtered"}
            filters = {k: v for k, v in qs.items() if k not in reserved}
            if action is None and method == "GET":
                return self._send_json(store.query(table, filters, qs.get("q", ""), qs.get("sort"), qs.get("desc") == "1",
                                                   int(qs.get("offset") or 0), min(int(qs.get("limit") or 100), 5000),
                                                   qs.get("weekFrom"), qs.get("weekTo")))
            if action == "rows" and method == "POST":
                body = self._json_body()
                upserts = [(i + 1, {k: "" if v is None else str(v) for k, v in r.items()})
                           for i, r in enumerate(body.get("upserts") or []) if isinstance(r, dict)]
                deletes = [str(x) for x in body.get("deletes") or []]
                reason = body.get("reason") or "管理台编辑"
                return self._write(
                    lambda: store.apply(table, upserts, deletes, reason, op),
                    on_ok=lambda _: self._record_event(
                        "write", user=op, role=role, page="config", detail=f"{table}：{reason}（写入 {len(upserts)} / 删除 {len(deletes)}）"
                    ),
                )
            if action == "export" and method == "GET":
                picked = None
                if qs.get("filtered") == "1":
                    picked = store.query(table, filters, qs.get("q", ""), qs.get("sort"), qs.get("desc") == "1", 0, None,
                                         qs.get("weekFrom"), qs.get("weekTo"))["rows"]
                cols, rows = store.export_rows(table, picked)
                stamp = datetime.now().strftime("%Y%m%d-%H%M")
                if qs.get("format") == "csv":
                    buf = io.StringIO()
                    w = csv.writer(buf, lineterminator="\r\n")
                    w.writerow(cols)
                    for r in rows:
                        w.writerow([r.get(c, "") for c in cols])
                    body, ext, ctype = buf.getvalue().encode("utf-8-sig"), "csv", "text/csv; charset=utf-8"
                else:
                    body, ext = xlsx_io.write_xlsx(cols, rows, table), "xlsx"
                    ctype = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                name = f"{table}-{stamp}.{ext}"
                self._record_event("export", user=op, role=role, page="config",
                                   detail=f"导出 {table}.{ext}（{len(rows)} 行）")
                return self._send(200, body, ctype, {
                    "Content-Disposition": f"attachment; filename=\"table.{ext}\"; filename*=UTF-8''{quote(name)}"})
            if action == "import" and method == "POST":
                try:
                    rows = store.parse_upload(table, self._read_body())
                except ValueError as e:
                    return self._send_json({"error": str(e)}, 400)
                mode = qs.get("mode", "upsert")
                if mode not in ("upsert", "replace"):
                    return self._send_json({"error": "mode 只能是 upsert / replace"}, 400)
                if qs.get("dryRun") == "1":
                    from validate import summarize
                    results = store.validate(table, rows)
                    out = {"dryRun": True, "results": results, "summary": summarize(results), "rows": len(rows)}
                    if qs.get("echo") == "1":
                        out["columns"] = store.template_columns(table)
                        keep = {r["line"] for r in results if r["status"] != "unchanged"}
                        out["parsedRows"] = [{"line": line, "row": r} for line, r in rows if line in keep]
                    return self._send_json(out)
                return self._write(
                    lambda: store.apply(table, rows, (), f"导入-{table}", op,
                                        partial=qs.get("partial") == "1", replace=mode == "replace"),
                    reject_status=409,
                    on_ok=lambda _: self._record_event(
                        "import", user=op, role=role, page="config", detail=f"导入 {table}（{mode}，{len(rows)} 行）"
                    ),
                )
            return self._send_json({"error": f"未知 API：{method} {path}"}, 404)

        if path == "/api/clean-check" and method == "GET":
            issues = store.clean_issues()
            kind = qs.get("kind")
            has_rows = qs.get("has_rows") in ("1", "true")
            shown = [i for i in issues if (not kind or i["kind"] == kind) and (not has_rows or bool(i.get("rowIds")))]
            counts = {}
            for i in issues:
                counts[i["kind"]] = counts.get(i["kind"], 0) + 1
            offset, limit = int(qs.get("offset") or 0), min(int(qs.get("limit") or 200), 20000)
            return self._send_json({
                "total": len(shown),
                "counts": counts,
                "issues": shown[offset:offset + limit],
                "config": store.clean_config(),
                "defaults": dict(DEFAULT_CLEAN),
            })
        if path == "/api/clean-check/config":
            if method == "GET":
                return self._send_json({"config": store.clean_config(), "defaults": dict(DEFAULT_CLEAN)})
            if method == "POST":
                body = self._json_body()
                try:
                    cfg = store.set_clean_config(body.get("config") if isinstance(body.get("config"), dict) else body,
                                                 reset=bool(body.get("reset")))
                except ValueError as e:
                    return self._send_json({"error": str(e)}, 400)
                issues = store.clean_issues()
                counts = {}
                for i in issues:
                    counts[i["kind"]] = counts.get(i["kind"], 0) + 1
                self._record_event("write", user=op, role=role, page="config", section="price",
                                   detail="重置异常检测阈值" if body.get("reset") else "更新异常检测阈值")
                return self._send_json({
                    "ok": True,
                    "config": cfg,
                    "defaults": dict(DEFAULT_CLEAN),
                    "total": len(issues),
                    "counts": counts,
                })
        if path == "/api/clean-check/batch-ignore" and method == "POST":
            body = self._json_body()
            ids = [str(x) for x in (body.get("ids") or []) if x]
            note = (body.get("note") or "").strip()
            if not note:
                return self._send_json({"error": "忽略必须写备注"}, 400)
            out = store.ignore_issues(ids, note, op)
            self._record_event("write", user=op, role=role, page="config", section="price",
                               detail=f"批量忽略异常 {out.get('ignored', 0)} 条：{note}")
            return self._send_json(out)
        if path == "/api/clean-check/log" and method == "GET":
            return self._send_json({"log": store.clean_log()})
        m = CLEAN_RE.match(path)
        if m and method == "POST":
            body = self._json_body()
            try:
                out = store.resolve_issue(m.group(1), body.get("action"), body.get("rowId"),
                                          body.get("changes"), body.get("note") or "", op)
                self._record_event("write", user=op, role=role, page="config", section="price",
                                   detail=f"处理异常 {m.group(1)} ({body.get('action')})")
                return self._send_json(out)
            except KeyError:
                return self._send_json({"error": "这条问题不存在或已处理"}, 404)
            except ValueError as e:
                return self._send_json({"error": str(e)}, 400)
            except WriteRejected as e:
                return self._send_json({"error": str(e), "results": e.results}, 400)
        return self._send_json({"error": f"未知 API：{method} {path}"}, 404)

    def _write(self, fn, reject_status=400, on_ok=None):
        try:
            out = fn()
            if on_ok is not None:
                on_ok(out)
            return self._send_json(out)
        except WriteRejected as e:
            from validate import summarize
            return self._send_json({"error": str(e), "results": e.results, "summary": summarize(e.results)}, reject_status)

    # ---------- 静态 ----------
    def _static(self):
        path = urlparse(self.path).path
        if path == "/":
            path = "/index.html"
        rel = unquote(path).lstrip("/")
        rel = re.sub(r"[^A-Za-z0-9_\-./\u4e00-\u9fff]", "_", rel)
        target = os.path.normpath(os.path.join(WEB_DIR, rel))
        if not target.startswith(os.path.abspath(WEB_DIR)):
            return self._send_json({"error": "forbidden"}, 403)
        if not os.path.isfile(target):
            if rel.startswith("assets/") or os.path.splitext(rel)[1].lower() in (".js", ".mjs", ".css", ".map", ".woff", ".woff2", ".ttf", ".json"):
                return self._send(404, b"not found", "text/plain; charset=utf-8")
            target = os.path.join(WEB_DIR, "index.html")
            if not os.path.isfile(target):
                return self._send_json({"error": "web/ 缺少 index.html（先构建前端并组装部署目录）"}, 500)
        ext = os.path.splitext(target)[1].lower()
        with open(target, "rb") as f:
            body = f.read()
        self.send_response(200)
        self.send_header("Content-Type", MIME.get(ext, "application/octet-stream"))
        self.send_header("Content-Length", str(len(body)))
        if ext in (".html", ".json"):
            self.send_header("Cache-Control", "no-store")
        elif ext in (".woff", ".woff2"):
            self.send_header("Cache-Control", "public, max-age=31536000, immutable")
        self.end_headers()
        self.wfile.write(body)

    def _guarded(self, method):
        try:
            return self._api(method)
        except (ValueError, json.JSONDecodeError) as e:
            return self._send_json({"error": f"请求无效：{e}"}, 400)
        except Exception as e:  # noqa: BLE001 —— 服务端兜底：完整栈进日志
            traceback.print_exc()
            return self._send_json({"error": f"处理失败：{e}"}, 500)

    def do_GET(self):
        if self.path.startswith("/api/"):
            return self._guarded("GET")
        return self._static()

    def do_POST(self):
        if self.path.startswith("/api/"):
            return self._guarded("POST")
        return self._send_json({"error": "POST 只接受 /api/*"}, 404)


def _parse_args(argv):
    host = os.environ.get("PRICLENS_HOST", "127.0.0.1").strip() or "127.0.0.1"
    port = int(os.environ.get("PRICLENS_PORT", "8321"))
    rebuild = False
    i = 0
    while i < len(argv):
        a = argv[i]
        if a == "--rebuild":
            rebuild = True
        elif a == "--lan":
            host = "0.0.0.0"
        elif a == "--host" and i + 1 < len(argv):
            i += 1
            host = argv[i].strip() or host
        elif a.startswith("--host="):
            host = a.split("=", 1)[1].strip() or host
        elif a == "--port" and i + 1 < len(argv):
            i += 1
            port = int(argv[i])
        elif a.startswith("--port="):
            port = int(a.split("=", 1)[1])
        i += 1
    return host, port, rebuild


class _Server(ThreadingHTTPServer):
    allow_reuse_address = True

    def server_bind(self):
        # 绕过 HTTPServer.server_bind 里的 socket.getfqdn()（离线/局域网 DNS 反向查询常卡 30 秒+）
        from socketserver import TCPServer
        TCPServer.server_bind(self)
        host, port = self.server_address[:2]
        self.server_name = host
        self.server_port = port


def _make_server(addr):
    try:
        return _Server(addr, Handler)
    except OSError as e:
        if e.errno in (48, 10048):  # EADDRINUSE（macOS/Windows 端口占用）
            print(f"[pricelens-server] 端口 {addr[1]} 已被占用——可能已有一个 PriceLens 服务器在跑。")
            print("[pricelens-server] 处理：①直接用浏览器打开 http://localhost:%d；或 ②换端口：set PRICLENS_PORT=8322 后重新启动本 bat。" % addr[1])
            sys.exit(1)
        raise


def main():
    host, port, rebuild = _parse_args(sys.argv[1:])
    App.init(DATA_DIR, host=host, port=port)
    if rebuild:
        if App.store.pack is None:
            print("[pricelens-server] data/tables/ 下没有价格主表，无可打包的数据")
            sys.exit(2)
        meta = App.store.pack["meta"]
        print("[pricelens-server] 打包完成 tablesVersion=%s 事实行=%s SKU=%s 销量行=%s" % (
            meta["tablesVersion"], meta["factRows"], len(App.store.pack["dims"]["product"]), len(App.store.pack["sales"])))
        return
    httpd = _make_server((host, port))
    print(f"[pricelens-server] 本机访问：http://127.0.0.1:{port}  (http://localhost:{port})")
    if host in ("0.0.0.0", "::", ""):
        lan_ips = get_lan_ipv4s()
        if lan_ips:
            print("[pricelens-server] 局域网共享（同 WiFi 同事用浏览器打开以下任一地址）：")
            for ip in lan_ips:
                print(f"[pricelens-server]   → http://{ip}:{port}")
        else:
            print(f"[pricelens-server] 已监听 {host}:{port}（暂未检测到局域网 IPv4，请检查 WiFi/网线连接）")
    elif host not in _LOOPBACK_HOSTS:
        print(f"[pricelens-server] 监听地址：http://{host}:{port}")
    print(f"[pricelens-server] web={WEB_DIR}  data={DATA_DIR}")
    print(f"[pricelens-server] 数据：{'data/tables/（11 张表）' if App.store.pack else '无（data/tables/ 为空，前端用内置数据）'}")
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\n[pricelens-server] 已停止")


if __name__ == "__main__":
    main()
