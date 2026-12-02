#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
PriceLens 本机服务器（2026-12-01 数据重构：10 张表 → 数据包；旧派生引擎退役）。

纯标准库（http.server + csv/json/gzip/zipfile）——零第三方依赖。目录形态：
  开发态：pricelens/server/ —— web = pricelens/dist，data = server/data
  部署态：PriceLens-Server/ —— server.py 与 web/、data/ 同级
数据：data/tables/<表名>.csv（10 张表，唯一数据源）→ data/latest-pack.json（打包结果）。

公开接口（看图用）：
  GET  /api/ping                     → {ok, mode:'server', hasPack, meta}
  GET  /api/pack                     → v2 数据包（no-store；无表 404）
账号（B0）：
  POST /api/auth/login  {username,password} → 200 {user,role} + Set-Cookie；错 → 401
  POST /api/auth/logout                     → 会话立即作废
  GET  /api/auth/me                         → 200 {user,role} / 401
管理台接口（全部要求有效会话：没有 → 401；viewer 写 → 403）：
  GET  /api/tables                            → 10 张表 schema 与行数
  GET  /api/tables/<表>?q=&<列>=<值>&weekFrom=&weekTo=&sort=&desc=1&offset=&limit=  → {total, rows, columns}
  POST /api/tables/<表>/rows {upserts:[{...}], deletes:[行ID], reason} → 校验 → 备份 → 写 → 重打包
  GET  /api/tables/<表>/export?format=xlsx|csv[&filtered=1&<同查询参数>] → 模板文件（filtered=1 只导出筛选结果）
  POST /api/tables/<表>/import?mode=upsert|replace&partial=0|1&dryRun=1|0[&echo=1]  body = 文件字节
                                              （dryRun+echo=1 额外回传 columns / parsedRows=[{line,row}]（只含非「未变」行），供前端改建议值后重交）
  GET  /api/backups                           → 备份列表
  POST /api/backups/<id>/restore              → 恢复（先备份当前表）
  GET  /api/clean-check                       → 待核查清单（只提示、不改写）
  POST /api/clean-check/<id>/resolve {action, rowId, changes?, note}
  GET  /api/clean-check/log                   → 处理记录
写接口（POST）校验来源（2026-11-29 审计修复 P2-5）：带 Origin 且既非回环也非同源、或
  Sec-Fetch-Site: cross-site → 403；curl / 本机脚本不带 Origin 照常。见 _post_origin_rejected。
"""
import csv
import io
import json
import os
import re
import sys
import traceback
from datetime import datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, quote, unquote, urlparse

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

import auth  # noqa: E402
import xlsx_io  # noqa: E402
from store import Store, WriteRejected  # noqa: E402
from tables import TABLES  # noqa: E402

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


def _post_origin_rejected(headers):
    """写接口的来源校验（2026-11-29 审计修复 P2-5）。服务器只绑 127.0.0.1，但浏览器里打开的
    任意网页都能向本机端口发请求：text/plain / 表单提交不预检、直达处理函数。浏览器禁止脚本
    伪造 Origin 与 Sec-Fetch-Site，认这两个头就够：
      · Sec-Fetch-Site: cross-site → 拒；
      · 带 Origin 且「主机:端口」既不是回环（localhost / 127.0.0.1 / ::1），也不等于本请求
        的 Host → 拒（Origin: null 这类不透明来源同样落在这一条）；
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
    """进程级单例：数据服务 + 账号。测试里可换 data_dir 重新初始化。"""
    store = None
    auth = None

    @classmethod
    def init(cls, data_dir):
        os.makedirs(os.path.join(data_dir, "tables"), exist_ok=True)
        cls.store = Store(data_dir)
        cls.auth = auth.Auth(data_dir)


TABLE_PATH_RE = re.compile(r"^/api/tables/([^/]+)(?:/(rows|export|import))?$")
BACKUP_RE = re.compile(r"^/api/backups/([^/]+)/restore$")
CLEAN_RE = re.compile(r"^/api/clean-check/([0-9a-f]+)/resolve$")


class Handler(BaseHTTPRequestHandler):
    server_version = "PriceLensServer/2.0"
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

    # ---------- API ----------
    def _api(self, method):
        url = urlparse(self.path)
        path = url.path
        qs = {k: v[-1] for k, v in parse_qs(url.query).items()}
        if method == "POST" and _post_origin_rejected(self.headers):
            return self._send_json({"error": "已拒绝跨站写请求：本机服务器的写接口只接受同源或本机来源"}, 403)
        store = App.store
        if method == "GET" and path == "/api/ping":
            return self._send_json({"ok": True, "service": "pricelens-server", "mode": "server",
                                    "hasPack": store.pack is not None, "rebuilding": False,
                                    "lastRebuildError": None, "lastRebuildErrorAt": None,
                                    "meta": store.pack_meta()})
        if method == "GET" and path == "/api/pack":
            if store.pack_bytes is None:
                return self._send_json({"error": "尚无数据（data/tables/ 下没有价格主表）"}, 404)
            return self._send(200, store.pack_bytes, "application/json; charset=utf-8")

        # ---- 账号 ----
        if path == "/api/auth/login" and method == "POST":
            body = self._json_body()
            hit = App.auth.login(body.get("username"), body.get("password"))
            if hit is None:
                return self._send_json({"error": "账号或密码错误"}, 401)
            token, info = hit
            return self._send_json(info, 200, {"Set-Cookie": auth.set_cookie(token)})
        if path == "/api/auth/logout" and method == "POST":
            App.auth.logout(self._token())
            return self._send_json({"ok": True}, 200, {"Set-Cookie": auth.clear_cookie()})
        if path == "/api/auth/me" and method == "GET":
            s = self._session()
            return self._send_json(s) if s else self._send_json({"error": "未登录"}, 401)

        # ---- 管理台：一律要会话 ----
        if not (path.startswith("/api/tables") or path.startswith("/api/backups") or path.startswith("/api/clean-check")):
            return self._send_json({"error": f"未知 API：{method} {path}"}, 404)
        session = self._session()
        if session is None:
            return self._send_json({"error": "未登录或会话已失效"}, 401)
        if method == "POST" and session["role"] != "admin":
            return self._send_json({"error": "只读账号不能修改数据"}, 403)
        op = session["user"]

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
                return self._write(lambda: store.apply(table, upserts, deletes, body.get("reason") or "管理台编辑", op))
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
                        # 管理台「一键替换成建议值后重新校验」：回传解析后的行（前端改好后以 csv 重新提交）
                        # 只回传有改动 / 有错的行（原样导回的行不回传，整表文件也不会撑大响应）
                        out["columns"] = store.template_columns(table)
                        keep = {r["line"] for r in results if r["status"] != "unchanged"}
                        out["parsedRows"] = [{"line": line, "row": r} for line, r in rows if line in keep]
                    return self._send_json(out)
                return self._write(lambda: store.apply(table, rows, (), f"导入-{table}", op,
                                                       partial=qs.get("partial") == "1", replace=mode == "replace"),
                                   reject_status=409)
            return self._send_json({"error": f"未知 API：{method} {path}"}, 404)

        if path == "/api/backups" and method == "GET":
            return self._send_json({"backups": store.backups()})
        m = BACKUP_RE.match(path)
        if m and method == "POST":
            try:
                return self._send_json(store.restore(unquote(m.group(1)), op))
            except KeyError:
                return self._send_json({"error": "没有这个备份"}, 404)

        if path == "/api/clean-check" and method == "GET":
            issues = store.clean_issues()
            kind = qs.get("kind")
            shown = [i for i in issues if not kind or i["kind"] == kind]
            counts = {}
            for i in issues:
                counts[i["kind"]] = counts.get(i["kind"], 0) + 1
            offset, limit = int(qs.get("offset") or 0), min(int(qs.get("limit") or 200), 5000)
            return self._send_json({"total": len(shown), "counts": counts, "issues": shown[offset:offset + limit]})
        if path == "/api/clean-check/batch-ignore" and method == "POST":
            body = self._json_body()
            ids = [str(x) for x in (body.get("ids") or []) if x]
            note = (body.get("note") or "").strip()
            if not note:
                return self._send_json({"error": "忽略必须写备注"}, 400)
            return self._send_json(store.ignore_issues(ids, note, op))
        if path == "/api/clean-check/log" and method == "GET":
            return self._send_json({"log": store.clean_log()})
        m = CLEAN_RE.match(path)
        if m and method == "POST":
            body = self._json_body()
            try:
                return self._send_json(store.resolve_issue(m.group(1), body.get("action"), body.get("rowId"),
                                                           body.get("changes"), body.get("note") or "", op))
            except KeyError:
                return self._send_json({"error": "这条问题不存在或已处理"}, 404)
            except ValueError as e:
                return self._send_json({"error": str(e)}, 400)
            except WriteRejected as e:
                return self._send_json({"error": str(e), "results": e.results}, 400)
        return self._send_json({"error": f"未知 API：{method} {path}"}, 404)

    def _write(self, fn, reject_status=400):
        try:
            return self._send_json(fn())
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
            # 构建产物（带哈希的 chunk / 样式 / 字体）不存在 = 浏览器还开着上一版页面：给干净的 404，
            # 前端据此自动刷新一次（Eason 2026-12-02「首次点击进入数据管理经常失效，必须刷新页面才行」——
            # 此前回 index.html + 200，模块加载器报「Failed to fetch dynamically imported module」）。
            # 只有非资源路径（深链 / 刷新带参数的地址）才回落 index.html（SPA 路由）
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


def _make_server(addr):
    try:
        return ThreadingHTTPServer(addr, Handler)
    except OSError as e:
        if e.errno in (48, 10048):  # EADDRINUSE（macOS/Windows 端口占用）
            print(f"[pricelens-server] 端口 {addr[1]} 已被占用——可能已有一个 PriceLens 服务器在跑。")
            print("[pricelens-server] 处理：①直接用浏览器打开 http://localhost:%d；或 ②换端口：set PRICLENS_PORT=8322 后重新启动本 bat。" % addr[1])
            sys.exit(1)
        raise


def main():
    App.init(DATA_DIR)
    if "--rebuild" in sys.argv[1:]:
        # 命令行重建：data/tables → data/latest-pack.json 后退出，不启动 HTTP 服务
        if App.store.pack is None:
            print("[pricelens-server] data/tables/ 下没有价格主表，无可打包的数据")
            sys.exit(2)
        meta = App.store.pack["meta"]
        print("[pricelens-server] 打包完成 tablesVersion=%s 事实行=%s SKU=%s 销量行=%s" % (
            meta["tablesVersion"], meta["factRows"], len(App.store.pack["dims"]["product"]), len(App.store.pack["sales"])))
        return
    httpd = _make_server(("127.0.0.1", PORT))
    print(f"[pricelens-server] http://localhost:{PORT}  web={WEB_DIR}  data={DATA_DIR}")
    print(f"[pricelens-server] 数据：{'data/tables/（10 张表）' if App.store.pack else '无（data/tables/ 为空，前端用内置数据）'}")
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\n[pricelens-server] 已停止")


if __name__ == "__main__":
    main()
