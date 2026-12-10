#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
PriceLens 内网服务器（12 张表 → 数据包 + 三层 RBAC + 局域网共享 + 访问运营统计）。

纯标准库（http.server + csv/json/gzip/zipfile/socket）——零第三方依赖。目录形态：
  开发态：pricelens/server/ —— web = pricelens/dist，data = server/data
  部署态：PriceLens-Server/ —— server.py 与 web/、data/ 同级
数据：data/tables/<表名>.csv（12 张表，唯一数据源）。数据包在启动和每次写入后由表重新打包、放在内存里提供
      （/api/pack）；data/latest-pack.json 只是最近一次成功打包的落盘副本，服务器不读它——启动时永远从表重新
      打包，「包内打包」「重建数据」并不会让服务器直接加载这个文件（2026-12-04 审计 F-71）。

公开接口（仅服务探测与元信息）：
  GET  /api/ping                     → {ok, mode:'server', hasPack, meta, lastRebuildError, lastRebuildErrorAt}
账号与会话：
  POST /api/auth/login  {username,password} → 200 {user,role} + Set-Cookie；错 401；停用 403；限流 429
  POST /api/auth/logout                     → 会话立即作废
  GET  /api/auth/me                         → 200 {user,role} / 401
已登录全员接口（admin / operator / viewer）：
  GET  /api/pack                            → v2 数据包（gzip + ETag；no-store；需登录；无表 404）
  POST /api/auth/change-password {oldPassword,newPassword} → 改自己密码
  POST /api/analytics/event {type,page,section,country,industry,detail} → 上报访问/导出事件
  GET  /api/server-info → {host,port,lanUrls,localUrl,tablesVersion}
数据维护接口（要求 admin 或 operator；viewer 一律 403）：
  GET  /api/tables                            → 12 张表 schema 与行数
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
请求体上限（2026-12-04 审计 F-30 / F-50）：导入接口 MAX_UPLOAD（64 MB，文件字节），其它接口 MAX_JSON_BODY；
  Content-Length 必须是 0 ≤ n ≤ 上限 的整数，不支持 chunked；无效 → 400、超限 → 413，并关掉这条连接。
错误响应（审计 F-51）：400 带原因；500 只回「处理失败，请查看服务器日志」+ 短 id（异常消息可能带本机路径，
  只进 stderr）；写入中途失败（WriteFailed）回哪张表写了、哪张没写。
"""
import base64
import csv
import io
import json
import os
import re
import socket
import sys
import threading
import time
import traceback
import uuid
from datetime import datetime
from email.utils import formatdate, parsedate_to_datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, quote, unquote, urlparse

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)


def _reconfigure_stdio_utf8():
    for stream_name in ("stdout", "stderr"):
        st = getattr(sys, stream_name, None)
        if st is not None and hasattr(st, "reconfigure"):
            try:
                st.reconfigure(encoding="utf-8", errors="backslashreplace")
            except Exception:
                pass


_reconfigure_stdio_utf8()

import analytics  # noqa: E402
import auth  # noqa: E402
import raw_cleaner  # noqa: E402
import xlsx_io  # noqa: E402
from storage import create_storage, load_env_file  # noqa: E402
from store import DEFAULT_CLEAN, PublishForbiddenError, Store, VersionConflict, WriteFailed, WriteRejected  # noqa: E402
from tables import TABLES  # noqa: E402

HOST = os.environ.get("PRICLENS_HOST", "127.0.0.1").strip() or "127.0.0.1"
PORT = int(os.environ.get("PRICLENS_PORT", "8321"))
_DEV = os.path.basename(os.path.dirname(HERE)) == "pricelens"


def _normalize_app_mode(raw):
    v = str(raw or "").strip().lower()
    return v if v in ("full", "dashboard", "datatool") else "full"


def _default_web_dir(app_mode="full"):
    env_web = (os.environ.get("PRICLENS_WEB_DIR") or "").strip()
    if env_web:
        return env_web
    if _DEV:
        parent = os.path.dirname(HERE)
        mode = _normalize_app_mode(app_mode)
        if mode == "dashboard":
            cand = os.path.join(parent, "dist-dashboard")
            if os.path.isdir(cand):
                return cand
        elif mode == "datatool":
            cand = os.path.join(parent, "dist-datatool")
            if os.path.isdir(cand):
                return cand
        return os.path.join(parent, "dist")
    return os.path.join(HERE, "web")


APP_MODE = _normalize_app_mode(os.environ.get("PRICLENS_APP_MODE"))
DASHBOARD_DATA_DIR = (os.environ.get("PRICLENS_DASHBOARD_DATA_DIR") or "").strip()
WEB_DIR = _default_web_dir(APP_MODE)
DATA_DIR = os.environ.get("PRICLENS_DATA_DIR") or os.path.join(HERE, "data")
MAX_UPLOAD = 64 * 1024 * 1024          # 导入接口的请求体上限（文件字节；可通过 PRICLENS_MAX_UPLOAD_MB 调整）
MAX_JSON_BODY = 8 * 1024 * 1024        # 其它 JSON 接口的上限（整批保存几百行也够；导入接口单独放宽）
MAX_DRAIN_BYTES = 128 * 1024 * 1024    # 请求被拒时最多替对端读掉多少请求体
DRAIN_DEADLINE_SEC = 10                # ……以及最多读多久
BODY_DEADLINE_SEC = 300                # 读一个请求体总共最多等多久（慢速连接不能无限占着线程）
REASON_MAX_LEN = 200                   # 写入原因 / 备注落盘前的长度上限
SECURITY_HEADERS = (("X-Content-Type-Options", "nosniff"), ("X-Frame-Options", "DENY"), ("Referrer-Policy", "no-referrer"))


def _max_raw_clean_upload_bytes():
    for key in ("PRICLENS_MAX_RAW_UPLOAD_MB", "PRICLENS_MAX_UPLOAD_MB", "PRICELENS_MAX_UPLOAD_MB"):
        raw = (os.environ.get(key) or "").strip()
        if raw:
            try:
                mb = int(raw)
                if mb >= 16:
                    return mb * 1024 * 1024
            except ValueError:
                pass
    if MAX_UPLOAD != 64 * 1024 * 1024:
        return MAX_UPLOAD
    return 256 * 1024 * 1024


class BodyError(ValueError):
    """请求体读不了（Content-Length 无效 / 超限 / 不支持的传输编码）。status 给接口层用；
    drain = 拒绝时还需要替对端读掉的字节数（声明长度有效但超限时才有）。"""

    def __init__(self, message, status=400, drain=0):
        super().__init__(message)
        self.message = message
        self.status = status
        self.drain = drain


def _limit_message(limit):
    return f"上传内容超过 {limit // (1024 * 1024)}MB"


def _as_text(value, default="", limit=200):
    """请求里的自由文本字段（reason / note）：强制成字符串并限长。
    以前传数组 / 对象会一路写进备份清单与操作日志，抛 TypeError → 500（审计 F-51）。
    None、空串、纯空白回落 default。"""
    if value is None:
        return default
    text = value if isinstance(value, str) else str(value)
    text = text.strip()
    return text[:limit] if text else default


_STATIC_UNSAFE_RE = re.compile(r"[^A-Za-z0-9_\-./\u4e00-\u9fff]")


def static_rel(path):
    """URL 路径 → web 目录下的相对路径：解引用 %xx、去掉开头的 /、非安全字符换成 _。
    '.' 与 '/' 保留，能不能落在 web 目录里交给 resolve_static 判定（审计 F-49）。"""
    return _STATIC_UNSAFE_RE.sub("_", unquote(path).lstrip("/"))


def resolve_static(rel, web_dir):
    """静态文件的真实路径；落在 web 目录之外（含同名前缀的兄弟目录，如 web → web2）→ None。
    以前是 target.startswith(WEB_DIR)，少了路径分隔符，/x/web2/… 能通过 /x/web 的前缀检查（审计 F-49）。"""
    root = os.path.realpath(web_dir)
    target = os.path.realpath(os.path.join(root, rel))
    try:
        # 等于 web 目录本身（rel = "." / "assets/.."）也不是文件，一并拒绝
        inside = target != root and os.path.commonpath([root, target]) == root
    except ValueError:  # Windows 上跨盘符
        inside = False
    return target if inside else None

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


def _norm_host_port(netloc, scheme=''):
    s = (netloc or '').strip().lower()
    if s.endswith(':80') and scheme in ('', 'http'):
        return s[:-3]
    if s.endswith(':443') and scheme in ('', 'https'):
        return s[:-4]
    return s


def _post_origin_rejected(headers, allow_loopback_cross_port=True):
    """写接口的来源校验：
      · Sec-Fetch-Site: cross-site → 拒；
      · Origin: null → 拒（沙箱 iframe / 本地 file:// 不能冒充同源）；
      · 带 Origin 且「主机:端口」不等于本请求的 Host：
        - 非 --lan 本地开发模式允许同机回环跨端口（Vite dev proxy）；
        - --lan 模式或关闭开发开关时要求严格同源（不放行跨端口回环）→ 拒；
      · 不带 Origin（curl / 本机脚本 / 计划任务）→ 照常。
    会话 Cookie 是 SameSite=Strict，跨站请求本来就不带；来源校验是第二道。"""
    if (headers.get("Sec-Fetch-Site") or "").strip().lower() == "cross-site":
        return True
    origin = (headers.get("Origin") or "").strip()
    if not origin:
        return False
    if origin.lower() == "null":
        return True
    try:
        parts = urlparse(origin)
    except ValueError:
        return True
    host = (parts.hostname or "").lower()
    if allow_loopback_cross_port and host in _LOOPBACK_HOSTS:
        return False
    scheme = (parts.scheme or "").lower()
    return _norm_host_port(parts.netloc, scheme) != _norm_host_port(headers.get("Host"), scheme)


_SIMPLE_FORM_TYPES = ("text/plain", "application/x-www-form-urlencoded", "multipart/form-data")
_SIGNED_NUM_RE = re.compile(r"^[+-][0-9]+(?:\.[0-9]+)?$")


def _csv_cell_safe(val):
    """主表 CSV 导出防公式注入（F-46）：保留合法有符号数值（如 -0.1），对 =/+/-/@/\\t/\\r 开头文本加前导 '。"""
    s = "" if val is None else str(val)
    if not s:
        return s
    if _SIGNED_NUM_RE.fullmatch(s.strip()):
        return s
    if s.startswith(("\t", "\r")):
        return f"'{s}"
    return analytics.excel_safe(s)


def _if_match_version(headers):
    raw = (headers.get("If-Match") or "").strip()
    if not raw or raw == "*":
        return None
    if raw.startswith("W/"):
        raw = raw[2:].strip()
    if len(raw) >= 2 and raw[0] == '"' and raw[-1] == '"':
        raw = raw[1:-1]
    return raw.strip() or None


def _is_https_request(headers):
    if os.environ.get("PRICLENS_COOKIE_SECURE") == "1":
        return True
    proto = (headers.get("X-Forwarded-Proto") or "").split(",", 1)[0].strip().lower()
    return proto == "https"


def _etag_headers(ver):
    return {"ETag": f'"{ver}"'} if ver else None


class App:
    """进程级单例：数据服务 + 账号 + 访问运营统计。测试里可换 data_dir / storage 重新初始化。"""
    store = None
    auth = None
    analytics = None
    storage = None
    host = HOST
    port = PORT
    lan_mode = False
    app_mode = "full"
    dashboard_data_dir = ""
    web_dir = WEB_DIR
    analytics_lock = threading.Lock()
    analytics_rate = {}

    @classmethod
    def init(cls, data_dir, host=None, port=None, db_url=None, storage=None, app_mode="full", dashboard_data_dir="", web_dir=None):
        if host is not None:
            cls.host = host
        if port is not None:
            cls.port = port
        cls.app_mode = _normalize_app_mode(app_mode)
        cls.dashboard_data_dir = str(dashboard_data_dir or "").strip()
        cls.web_dir = str(web_dir).strip() if web_dir else _default_web_dir(cls.app_mode)
        cls.lan_mode = (cls.host or "127.0.0.1").strip() not in _LOOPBACK_HOSTS
        with cls.analytics_lock:
            cls.analytics_rate = {}
        cls.storage = storage or create_storage(data_dir, db_url=db_url, dashboard_only=(cls.app_mode == "dashboard"))
        os.makedirs(data_dir, exist_ok=True)
        if cls.storage.mode == "csv":
            os.makedirs(os.path.join(data_dir, "tables"), exist_ok=True)
        cls.store = Store(
            data_dir,
            storage=cls.storage,
            app_mode=cls.app_mode,
            dashboard_data_dir=cls.dashboard_data_dir,
        )
        cls.auth = auth.Auth(data_dir, lan_mode=cls.lan_mode, storage=cls.storage)
        cls.analytics = analytics.Analytics(data_dir, storage=cls.storage)

    @classmethod
    def allow_analytics_event(cls, username, limit=120, window=60.0):
        now = time.monotonic()
        with cls.analytics_lock:
            cutoff = now - window
            recent = [t for t in cls.analytics_rate.get(username, ()) if t >= cutoff]
            if len(recent) >= limit:
                cls.analytics_rate[username] = recent
                return False
            recent.append(now)
            cls.analytics_rate[username] = recent
            if len(cls.analytics_rate) > 1000:
                dead = [u for u, ts in cls.analytics_rate.items() if not ts or ts[-1] < cutoff]
                for u in dead:
                    cls.analytics_rate.pop(u, None)
            return True

    @classmethod
    def server_info(cls):
        if cls.app_mode in ("dashboard", "full") and cls.store is not None:
            cls.store.refresh_dashboard_if_published()
        if cls.host in ("0.0.0.0", "::", ""):
            lan_urls = [f"http://{ip}:{cls.port}" for ip in get_lan_ipv4s()]
        elif cls.host not in _LOOPBACK_HOSTS:
            lan_urls = [f"http://{cls.host}:{cls.port}"]
        else:
            lan_urls = []
        ver = cls.store.tables_version() if cls.store else None
        meta = cls.store.pack_meta() if cls.store else None
        pub_meta = cls.store.publish_meta() if cls.store else None
        return {
            "host": cls.host,
            "port": cls.port,
            "lanUrls": lan_urls,
            "localUrl": f"http://127.0.0.1:{cls.port}",
            "appMode": cls.app_mode,
            "tablesVersion": ver or (meta.get("tablesVersion") if isinstance(meta, dict) else None),
            "storage": cls.storage.mode if cls.storage else "csv",
            "storageTarget": cls.storage.target_label if cls.storage else "data/tables",
            "publishMeta": pub_meta,
            "hasUnpublishedChanges": cls.store.has_unpublished_changes() if cls.store else False,
        }


TABLE_PATH_RE = re.compile(r"^/api/tables/([^/]+)(?:/(rows|export|import))?$")
BACKUP_RE = re.compile(r"^/api/backups/([^/]+)/restore$")
CLEAN_RE = re.compile(r"^/api/clean-check/([0-9a-f]+)/resolve$")
ADJ_DETAIL_RE = re.compile(r"^/api/price-adjudication/([0-9a-f]+)$")
USER_PATH_RE = re.compile(r"^/api/users/([^/]+)(?:/(delete))?$")
RAW_JOB_RE = re.compile(r"^/api/tables/raw-clean/job/([0-9a-f]+)$")
IMPORT_BATCH_DISMISS_RE = re.compile(r"^/api/import-review-batches/([^/]+)/dismiss$")

_DASHBOARD_VIEWER_PATHS = (
    "/api/pack",
    "/api/auth/change-password",
    "/api/analytics/event",
    "/api/server-info",
)


def _is_known_protected_path(path, app_mode="full"):
    if path in _DASHBOARD_VIEWER_PATHS:
        return True
    if _normalize_app_mode(app_mode) == "dashboard":
        return False
    return (
        path in (
            "/api/analytics/summary",
            "/api/analytics/export",
            "/api/users",
            "/api/tables",
            "/api/backups",
            "/api/clean-check",
            "/api/clean-check/config",
            "/api/clean-check/batch-ignore",
            "/api/clean-check/log",
            "/api/price-adjudication",
            "/api/price-adjudication/batch-switch-normal",
            "/api/price-adjudication/batch-adopt",
            "/api/tables/raw-clean/preview",
            "/api/tables/raw-clean/apply",
            "/api/tables/raw-clean/preview-job",
            "/api/tables/raw-clean/apply-job",
            "/api/tables/raw-clean/compare",
            "/api/tables/raw-clean/export",
            "/api/tables/raw-clean/parse-mapping",
            "/api/tables/raw-clean/clear-aliases",
            "/api/links/sync",
            "/api/import-review-batches",
            "/api/publish/status",
            "/api/publish/dashboard",
            "/api/publish/export-bundle",
        )
        or TABLE_PATH_RE.match(path) is not None
        or BACKUP_RE.match(path) is not None
        or CLEAN_RE.match(path) is not None
        or ADJ_DETAIL_RE.match(path) is not None
        or USER_PATH_RE.match(path) is not None
        or RAW_JOB_RE.match(path) is not None
        or IMPORT_BATCH_DISMISS_RE.match(path) is not None
    )


class Handler(BaseHTTPRequestHandler):
    server_version = "PriceLensServer/2.1"
    protocol_version = "HTTP/1.1"
    timeout = 60  # 空闲 / 慢速连接最多占一个线程 60 秒（每个连接一个线程，未登录即可建立）

    def log_message(self, fmt, *args):
        sys.stderr.write("[%s] %s\n" % (datetime.now().strftime("%H:%M:%S"), fmt % args))

    def send_response(self, *args, **kwargs):
        """所有响应（接口 / 静态 / 标准库自己的错误页）统一带安全头（审计 F-50）。"""
        super().send_response(*args, **kwargs)
        for k, v in SECURITY_HEADERS:
            self.send_header(k, v)

    # ---------- 基础 ----------
    def _send(self, status, body, ctype, headers=None):
        if (self.headers.get("Content-Length") or self.headers.get("Transfer-Encoding")) and not getattr(self, "_body_consumed", False):
            self.close_connection = True
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        for k, v in (headers or {}).items():
            self.send_header(k, v)
        if self.close_connection:
            self.send_header("Connection", "close")
        self.end_headers()
        self.wfile.write(body)

    def _send_json(self, obj, status=200, headers=None):
        self._send(status, json.dumps(obj, ensure_ascii=False).encode("utf-8"), "application/json; charset=utf-8", headers)

    def _declared_length(self, limit):
        """Content-Length → 字节数。必须是 0 ≤ n ≤ limit 的整数；不支持 chunked（审计 F-50）。
        拒绝时这条连接不再复用：长度读不懂时请求体没按长度读走；超限时先把请求体读掉再回 413
        （对端才读得到响应，而不是只看到连接被重置）。"""
        if (self.headers.get("Transfer-Encoding") or "").strip():
            self.close_connection = True
            raise BodyError("不支持 Transfer-Encoding，请用 Content-Length 上传")
        # 不先 strip：标准库解析请求头时已经去过首尾空白，这里再遇到空白就是畸形值
        get_all = getattr(self.headers, "get_all", None)
        cl_headers = (get_all("Content-Length") or []) if callable(get_all) else (
            [self.headers["Content-Length"]] if "Content-Length" in self.headers else []
        )
        if len(cl_headers) > 1:
            self.close_connection = True
            raise BodyError("请求头包含多个 Content-Length")
        raw = cl_headers[0] if cl_headers else ""
        if not raw:
            return 0
        if not re.fullmatch(r"[0-9]{1,12}", raw):
            self.close_connection = True
            raise BodyError("请求头 Content-Length 无效")  # 以前：负数会一直读到对端关闭，非数字抛 ValueError 后请求体没读走
        length = int(raw)
        if length > limit:
            self._discard_body(length)
            raise BodyError(_limit_message(limit), 413)
        return length

    def _read_body(self, limit=None):
        """请求体字节。导入接口传 MAX_UPLOAD，其它接口用 MAX_JSON_BODY。读不了 → BodyError。"""
        length = self._declared_length(MAX_JSON_BODY if limit is None else limit)
        if not length:
            self._body_consumed = True
            return b""
        chunks, got = [], 0
        deadline = time.monotonic() + BODY_DEADLINE_SEC
        while got < length:
            if time.monotonic() > deadline:
                raise BodyError("读取请求体超时", 408)
            chunk = self.rfile.read(min(length - got, 1024 * 1024))
            if not chunk:
                break  # 对端提前关了：按已有的算（后面会因为是坏 JSON / 坏文件回 400）
            chunks.append(chunk)
            got += len(chunk)
        if got < length:
            self.close_connection = True
            raise BodyError("请求体未传输完整（连接提前中断）", 400)
        self._body_consumed = True
        return b"".join(chunks)

    def _discard_body(self, length):
        """请求被拒（413）时替对端把请求体读掉——有上限、有时限——对端才读得到我们的响应，而不是只看到连接被重置。
        这条连接之后不再复用。"""
        self.close_connection = True
        if length <= 0:
            return
        left = min(length, MAX_DRAIN_BYTES)
        deadline = time.monotonic() + DRAIN_DEADLINE_SEC
        try:
            while left > 0 and time.monotonic() < deadline:
                chunk = self.rfile.read(min(65536, left))
                if not chunk:
                    break
                left -= len(chunk)
        except OSError:
            pass

    def _json_body(self, limit=MAX_JSON_BODY):
        raw = self._read_body(limit)
        if not raw:
            return {}
        ctype = (self.headers.get("Content-Type") or "").split(";", 1)[0].strip().lower()
        if ctype in _SIMPLE_FORM_TYPES or (App.lan_mode and ctype != "application/json"):
            raise BodyError("写接口仅接受 application/json 请求体", 415)
        obj = json.loads(raw.decode("utf-8"))
        if not isinstance(obj, dict):
            raise ValueError("请求体必须是 JSON 对象")
        return obj

    def _parse_raw_clean_body(self, allow_empty_file=False):
        raw_cap = _max_raw_clean_upload_bytes()
        limit = int(raw_cap * 4 // 3) + (4 * 1024 * 1024)
        body = self._json_body(limit)
        b64 = body.get("fileBase64")
        decisions = body.get("decisions")
        if decisions is not None and not isinstance(decisions, dict):
            raise ValueError("decisions 必须是对象")
        decisions_obj = decisions or {}
        has_ref_key = bool(
            (isinstance(body.get("cacheKey"), str) and body.get("cacheKey").strip())
            or (isinstance(body.get("uploadKey"), str) and body.get("uploadKey").strip())
            or (isinstance(decisions_obj.get("cacheKey"), str) and decisions_obj.get("cacheKey").strip())
            or (isinstance(decisions_obj.get("uploadKey"), str) and decisions_obj.get("uploadKey").strip())
        )
        if not isinstance(b64, str) or not b64.strip():
            if allow_empty_file and has_ref_key:
                return body, b"", decisions_obj
            raise ValueError("缺少 fileBase64 文件内容")
        try:
            data = base64.b64decode(b64.strip(), validate=True)
        except Exception as e:
            raise ValueError("fileBase64 不是有效的 Base64 编码") from e
        if len(data) > raw_cap:
            raise BodyError(_limit_message(raw_cap), 413)
        return body, data, decisions_obj

    def _server_error(self, error, payload):
        """500：响应里不回显异常消息（FileNotFoundError 之类会带本机绝对路径），只给一句提示 + 短 id；
        完整消息和堆栈只进 stderr，并带上同一个短 id 便于对照（审计 F-51）。"""
        error_id = uuid.uuid4().hex[:8]
        sys.stderr.write("[%s] 服务器错误 %s：%s: %s\n" % (datetime.now().strftime("%H:%M:%S"), error_id, type(error).__name__, error))
        traceback.print_exc()
        return self._send_json({**payload, "error": payload.get("error") or "处理失败，请查看服务器日志", "errorId": error_id}, 500)

    def _token(self):
        return auth.token_from_cookie(self.headers.get("Cookie"), port=getattr(App, "port", None))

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
        self._body_consumed = False
        url = urlparse(self.path)
        path = url.path
        qs = {k: v[-1] for k, v in parse_qs(url.query).items()}
        allow_lb = not App.lan_mode or os.environ.get("PRICLENS_ALLOW_LOOPBACK_ORIGINS") == "1"
        if method == "POST" and _post_origin_rejected(self.headers, allow_loopback_cross_port=allow_lb):
            return self._send_json({"error": "已拒绝跨站写请求：服务器写接口只接受同源或本机来源"}, 403)
        store = App.store

        # ---- 公开接口（仅服务探测与元信息，不含事实/竞品数据集） ----
        if method == "GET" and path == "/api/ping":
            # 重打包失败不瞒着：启动首打包失败（pack 为空）或写入后重打包失败（内存维持旧包）都从这里报出
            if App.app_mode in ("dashboard", "full"):
                store.refresh_dashboard_if_published(force=(App.app_mode == "dashboard"))
            snap = store.ping_snapshot()
            rebuild_error = snap["rebuildError"]
            return self._send_json({
                "ok": True,
                "service": "pricelens-server",
                "mode": "server",
                "appMode": App.app_mode,
                "storage": App.storage.mode if App.storage else "csv",
                "hasPack": snap["hasPack"],
                "rebuilding": False,
                "lastRebuildError": rebuild_error["message"] if rebuild_error else None,
                "lastRebuildErrorAt": rebuild_error["at"] if rebuild_error else None,
                "meta": snap["meta"],
                "draftMeta": snap.get("draftMeta"),
                "publishMeta": snap.get("publishMeta"),
                "hasUnpublishedChanges": snap.get("hasUnpublishedChanges", False),
            })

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
            return self._send_json(
                info,
                200,
                {"Set-Cookie": auth.set_cookie(token, secure=_is_https_request(self.headers), port=getattr(App, "port", None))},
            )

        if path == "/api/auth/logout" and method == "POST":
            self._read_body()
            prev = self._session()
            App.auth.logout(self._token())
            if prev:
                self._record_event("logout", user=prev["user"], role=prev["role"])
            return self._send_json(
                {"ok": True},
                200,
                {"Set-Cookie": auth.clear_cookie(secure=_is_https_request(self.headers), port=getattr(App, "port", None))},
            )

        if path == "/api/auth/me" and method == "GET":
            s = self._session()
            return self._send_json(s) if s else self._send_json({"error": "未登录"}, 401)

        # ---- 未知路由先返回 404（不误报 401；纯看板模式在此隔离所有管理写接口） ----
        if not _is_known_protected_path(path, app_mode=App.app_mode):
            return self._send_json({"error": f"未知 API：{method} {path}"}, 404)

        # ---- 所有受保护接口一律要求有效会话 ----
        session = self._session()
        if session is None:
            return self._send_json({"error": "未登录或会话已失效"}, 401)
        op = session["user"]
        role = session["role"]

        # ---- 全员已登录接口（admin / operator / viewer） ----
        if method == "GET" and path == "/api/pack":
            scope = (qs.get("scope") or "published").strip().lower()
            if scope not in ("published", "draft"):
                return self._send_json({"error": "scope 只能是 published 或 draft"}, 400)
            if scope == "draft":
                if App.app_mode == "dashboard":
                    return self._send_json({"error": "纯看板模式不支持草稿数据"}, 404)
                if role not in ("admin", "operator"):
                    return self._send_json({"error": "访客账号无权访问未发布草稿数据"}, 403)
                ver, pack_bytes, pack_gzip_bytes = store.pack_snapshot()
            elif App.app_mode == "datatool":
                ver, pack_bytes, pack_gzip_bytes = store.pack_snapshot()
            else:
                store.refresh_dashboard_if_published(force=(App.app_mode == "dashboard"))
                ver, pack_bytes, pack_gzip_bytes = store.published_pack_snapshot()
            if pack_bytes is None:
                err_msg = (
                    "尚无已发布的看板数据（请在数据配置与处理中执行「发布到看板」）"
                    if scope == "published" and App.app_mode in ("dashboard", "full")
                    else "尚无数据（data/tables/ 下没有价格主表）"
                )
                return self._send_json({"error": err_msg}, 404)
            hdrs = {"Vary": "Accept-Encoding"}
            if ver:
                hdrs["ETag"] = f'"{ver}"'
            accept_enc = (self.headers.get("Accept-Encoding") or "").lower()
            if "gzip" in accept_enc and pack_gzip_bytes is not None:
                hdrs["Content-Encoding"] = "gzip"
                return self._send(200, pack_gzip_bytes, "application/json; charset=utf-8", hdrs)
            return self._send(200, pack_bytes, "application/json; charset=utf-8", hdrs)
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
            if not App.allow_analytics_event(op):
                return self._send_json({"error": "操作上报过于频繁，请稍后再试"}, 429)
            # page / section / country 只认名录里的值：以前任意登录用户都能往「按国家访问分布」里写任意文本（审计 F-45）
            dims = analytics.sanitize_event(body.get("page"), body.get("section"), body.get("country"), store.country_codes())
            self._record_event(
                ev_type,
                user=op,
                role=role,
                page=dims["page"],
                section=dims["section"],
                country=dims["country"],
                industry=_as_text(body.get("industry"), "", limit=32),
                detail=_as_text(body.get("detail"), "", limit=200),
            )
            return self._send_json({"ok": True})

        if path == "/api/server-info" and method == "GET":
            info = App.server_info()
            return self._send_json(info, headers=_etag_headers(info.get("tablesVersion")))

        # ---- 管理员专属接口：备份 / 账号 / 访问运营（仅 admin） ----
        if path.startswith("/api/backups") or path.startswith("/api/users") or path.startswith("/api/analytics/"):
            if role != "admin":
                return self._send_json({"error": "仅系统管理员可访问该功能"}, 403)

            if path == "/api/backups" and method == "GET":
                return self._send_json({"backups": store.backups()})
            m = BACKUP_RE.match(path)
            if m and method == "POST":
                body = self._json_body()
                also_pub = body.get("alsoPublish") is True
                bid = unquote(m.group(1))
                try:
                    out = store.restore(
                        bid,
                        operator=op,
                        expected_version=_if_match_version(self.headers) or body.get("expectedVersion"),
                        also_publish=also_pub,
                    )
                    pub_note = "（已同步发布看板）" if out.get("alsoPublished") else ""
                    self._record_event("write", user=op, role=role, page="config", section="backups", detail=f"恢复备份 {bid}{pub_note}")
                    return self._send_json(out, headers=_etag_headers(out.get("tablesVersion")))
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
                        must_change_password=body.get("mustChangePassword") is True,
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
                    self._read_body()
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
                    if body.get("role") is not None:
                        kw["role"] = body["role"]
                    if body.get("displayName") is not None:
                        kw["display_name"] = body["displayName"]
                    if body.get("disabled") is not None:
                        kw["disabled"] = body["disabled"] is True  # 只认布尔：字符串 "false" 不能被当成 true
                    if body.get("password") is not None:
                        kw["password"] = body["password"]
                    if body.get("mustChangePassword") is not None:
                        kw["must_change_password"] = body["mustChangePassword"] is True
                    try:
                        # actor = 操作者：不能改自己的角色 / 停用自己 / 给自己重置口令（审计 F-42）
                        user = App.auth.update_user(target_user, actor=op, **kw)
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

        if path == "/api/publish/status" and method == "GET":
            return self._send_json(store.dashboard_publish_status())
        if path == "/api/publish/dashboard" and method == "POST":
            body = self._json_body()
            if body.get("targetDir") is not None:
                return self._send_json({"error": "不允许通过请求指定发布目录，请在服务端配置 PRICLENS_DASHBOARD_DATA_DIR"}, 400)
            target = str(body.get("target") or "auto").strip().lower()
            if target not in ("auto", "mysql", "csv"):
                return self._send_json({"error": "target 只能是 auto / mysql / csv"}, 400)
            try:
                out = store.publish_dashboard(target=target, operator=op)
            except PublishForbiddenError as e:
                return self._send_json({"error": str(e)}, 403)
            except ValueError as e:
                return self._send_json({"error": str(e)}, 400)
            manifest = out.get("manifest") if isinstance(out, dict) else {}
            self._record_event(
                "write",
                user=op,
                role=role,
                page="config",
                section="publish",
                detail=f"发布洁净看板（{out.get('targetKind')}，{manifest.get('dashboardPriceRows', 0)} 行）",
            )
            return self._send_json(out)
        if path == "/api/publish/export-bundle" and method == "GET":
            try:
                zbytes, fname, manifest = store.export_dashboard_zip(operator=op)
            except PublishForbiddenError as e:
                return self._send_json({"error": str(e)}, 403)
            self._record_event(
                "export",
                user=op,
                role=role,
                page="config",
                section="publish",
                detail=f"导出洁净看板数据包 {fname}（{manifest.get('dashboardPriceRows', 0)} 行）",
            )
            return self._send(
                200,
                zbytes,
                "application/zip",
                {"Content-Disposition": f"attachment; filename=\"dashboard-data.zip\"; filename*=UTF-8''{quote(fname)}"},
            )

        if path == "/api/tables" and method == "GET":
            tables_meta, pack_meta, ver = store.schema_snapshot()
            return self._send_json({"tables": tables_meta, "meta": pack_meta, "tablesVersion": ver}, headers=_etag_headers(ver))
        if path == "/api/tables/raw-clean/compare" and method == "POST":
            body = self._json_body()
            try:
                out = store.query_raw_clean_compare(
                    body.get("cacheKey"),
                    outcome=body.get("outcome") or "all",
                    transform=body.get("transform") or "",
                    q=body.get("q") or "",
                    offset=body.get("offset") or 0,
                    limit=body.get("limit"),
                    lines=body.get("lines"),
                )
                return self._send_json(out)
            except KeyError as e:
                return self._send_json({"error": str(e).strip("'")}, 404)
            except ValueError as e:
                return self._send_json({"error": str(e)}, 400)
        if path == "/api/tables/raw-clean/clear-aliases" and method == "POST":
            self._read_body()
            out = store.clear_raw_aliases()
            self._record_event("write", user=op, role=role, page="config", section="cleaner", detail="清空已保存的全量表清洗映射规则")
            return self._send_json(out)
        if path == "/api/tables/raw-clean/parse-mapping" and method == "POST":
            _, data, _ = self._parse_raw_clean_body()
            out = store.parse_raw_clean_mapping(data)
            return self._send_json({"ok": True, **out})
        if path in (
            "/api/tables/raw-clean/preview",
            "/api/tables/raw-clean/apply",
            "/api/tables/raw-clean/preview-job",
            "/api/tables/raw-clean/apply-job",
            "/api/tables/raw-clean/export",
        ) and method == "POST":
            body, data, decisions = self._parse_raw_clean_body(allow_empty_file=True)
            upload_key = body.get("uploadKey") or decisions.get("uploadKey")
            if body.get("updateMode") is not None:
                um = body.get("updateMode")
                if not isinstance(um, str) or um not in ("incremental", "append_only", "replace"):
                    return self._send_json({"error": "updateMode 只能是 incremental / append_only / replace"}, 400)
                decisions = {**decisions, "updateMode": um}
            if path == "/api/tables/raw-clean/preview":
                try:
                    out = store.preview_raw_upload(data, decisions, upload_key=upload_key)
                    return self._send_json(out, headers=_etag_headers(out.get("tablesVersion")))
                except KeyError as e:
                    return self._send_json({"error": str(e).strip("'")}, 404)
                except raw_cleaner.RawHeaderMismatchError as e:
                    return self._send_json({
                        "error": str(e),
                        "code": "raw_header_mismatch",
                        "missingColumns": e.missing_columns,
                        "matchedCount": e.matched_count,
                    }, 400)
            if path == "/api/tables/raw-clean/preview-job":
                try:
                    out = store.start_raw_clean_job("preview", data, decisions, upload_key=upload_key)
                    return self._send_json(out)
                except KeyError as e:
                    return self._send_json({"error": str(e).strip("'")}, 404)
            if path in ("/api/tables/raw-clean/apply", "/api/tables/raw-clean/apply-job"):
                raw_mode = body.get("mode")
                if raw_mode is not None and str(raw_mode) not in ("upsert", "replace"):
                    return self._send_json({"error": "mode 只能是 upsert / replace"}, 400)
                dec_um = decisions.get("updateMode")
                if dec_um is not None and (not isinstance(dec_um, str) or dec_um not in ("incremental", "append_only", "replace")):
                    return self._send_json({"error": "updateMode 只能是 incremental / append_only / replace"}, 400)
                if raw_mode == "replace" or dec_um == "replace":
                    mode = "replace"
                    decisions = {**decisions, "updateMode": "replace"}
                else:
                    mode = "upsert"
                    if "updateMode" not in decisions:
                        decisions = {**decisions, "updateMode": "incremental"}
                if path == "/api/tables/raw-clean/apply-job":
                    req_ip = self._client_ip()
                    req_ua = self._ua()
                    req_op = op
                    req_role = role
                    req_um = decisions.get("updateMode", mode)

                    def _on_apply_job_done(res_out):
                        if App.analytics is not None:
                            try:
                                App.analytics.record({
                                    "type": "import",
                                    "user": req_op,
                                    "role": req_role,
                                    "ip": req_ip,
                                    "page": "config",
                                    "section": "",
                                    "country": "",
                                    "industry": "",
                                    "detail": f"原始全量表清洗入库（{req_um}，清洗 {res_out.get('summary', {})}）",
                                    "ua": req_ua,
                                })
                            except Exception:
                                pass

                    try:
                        out = store.start_raw_clean_job(
                            "apply", data, decisions,
                            mode=mode,
                            partial=body.get("partial") is True,
                            operator=op,
                            expected_version=_if_match_version(self.headers) or body.get("expectedVersion"),
                            upload_key=upload_key,
                            on_done=_on_apply_job_done,
                        )
                        return self._send_json(out)
                    except KeyError as e:
                        return self._send_json({"error": str(e).strip("'")}, 404)
                try:
                    return self._write(
                        lambda: store.apply_raw_clean(
                            data,
                            decisions,
                            mode=mode,
                            partial=body.get("partial") is True,
                            operator=op,
                            expected_version=_if_match_version(self.headers) or body.get("expectedVersion"),
                            upload_key=upload_key,
                        ),
                        reject_status=409,
                        on_ok=lambda out: self._record_event(
                            "import",
                            user=op,
                            role=role,
                            page="config",
                            detail=f"原始全量表清洗入库（{decisions.get('updateMode', mode)}，清洗 {out.get('summary', {})}）",
                        ),
                    )
                except KeyError as e:
                    return self._send_json({"error": str(e).strip("'")}, 404)
                except raw_cleaner.RawHeaderMismatchError as e:
                    return self._send_json({
                        "error": str(e),
                        "code": "raw_header_mismatch",
                        "missingColumns": e.missing_columns,
                        "matchedCount": e.matched_count,
                    }, 400)
            kind = body.get("kind") if body.get("kind") in ("review", "errors", "cleaned", "agent_pack") else "cleaned"
            fmt = "zip" if kind == "agent_pack" else ("csv" if body.get("format") == "csv" else "xlsx")
            cache_key = body.get("cacheKey") or decisions.get("cacheKey")
            export_decisions = decisions if (body.get("decisions") is not None or body.get("updateMode") is not None) else None
            try:
                file_bytes, fname = store.export_raw_clean(
                    data, export_decisions, kind=kind, fmt=fmt, cache_key=cache_key, upload_key=upload_key,
                )
            except KeyError as e:
                return self._send_json({"error": str(e).strip("'")}, 404)
            self._record_event("export", user=op, role=role, page="config", detail=f"导出清洗结果 {fname}")
            ctype = (
                "application/zip"
                if kind == "agent_pack"
                else ("text/csv; charset=utf-8" if fmt == "csv" else "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
            )
            return self._send(
                200,
                file_bytes,
                ctype,
                {"Content-Disposition": f"attachment; filename=\"raw-clean.{fmt}\"; filename*=UTF-8''{quote(fname)}"},
            )
        m_job = RAW_JOB_RE.match(path)
        if m_job and method == "GET":
            job = store.get_raw_clean_job(m_job.group(1))
            if job is None:
                return self._send_json({"error": "任务不存在或已过期"}, 404)
            return self._send_json(job)
        if path == "/api/links/sync" and method == "POST":
            body = self._json_body()
            force = body.get("forceResetManual") is True
            return self._write(
                lambda: store.sync_links(
                    force_reset_manual=force,
                    operator=op,
                    expected_version=_if_match_version(self.headers) or body.get("expectedVersion"),
                ),
                reject_status=409,
                on_ok=lambda out: self._record_event(
                    "write", user=op, role=role, page="config",
                    detail=f"同步链接运营表（新增 {out.get('created', 0)} / 更新 {out.get('updated', 0)}）",
                ),
            )
        if path == "/api/import-review-batches" and method == "GET":
            return self._send_json({"batches": store.list_import_review_batches()})
        m_batch = IMPORT_BATCH_DISMISS_RE.match(path)
        if m_batch and method == "POST":
            self._read_body()
            return self._send_json(store.dismiss_import_review_batch(unquote(m_batch.group(1))))
        m = TABLE_PATH_RE.match(path)
        if m:
            table, action = unquote(m.group(1)), m.group(2)
            if table not in TABLES:
                return self._send_json({"error": f"没有这张表：{table}"}, 404)
            reserved = {"q", "sort", "desc", "offset", "limit", "weekFrom", "weekTo", "format", "filtered"}
            filters = {k: v for k, v in qs.items() if k not in reserved}
            if action is None and method == "GET":
                offset = max(0, int(qs.get("offset") or 0))
                limit = min(max(1, int(qs.get("limit") or 100)), 5000)
                return self._send_json(store.query(table, filters, qs.get("q", ""), qs.get("sort"), qs.get("desc") == "1",
                                                   offset, limit, qs.get("weekFrom"), qs.get("weekTo")))
            if action == "rows" and method == "POST":
                body = self._json_body()
                upserts_raw, deletes_raw = body.get("upserts"), body.get("deletes")
                upserts_raw = [] if upserts_raw is None else upserts_raw
                deletes_raw = [] if deletes_raw is None else deletes_raw
                # 类型不对就 400：以前传字符串会把每个字符当成一个行 ID（审计 F-51）
                if not isinstance(upserts_raw, list) or not isinstance(deletes_raw, list):
                    return self._send_json({"error": "upserts / deletes 必须是数组"}, 400)
                if not all(isinstance(r, dict) for r in upserts_raw):
                    return self._send_json({"error": "upserts 里的每一行都必须是对象"}, 400)
                upserts = [(i + 1, {k: "" if v is None else str(v) for k, v in r.items()}) for i, r in enumerate(upserts_raw)]
                deletes = [str(x) for x in deletes_raw]
                # reason 强制成字符串并限长：以前传数组 / 对象会在写备份清单时抛 TypeError → 500（审计 F-51）
                reason = _as_text(body.get("reason"), "管理台编辑")
                expected_v = _if_match_version(self.headers) or body.get("expectedVersion")
                is_patch = body.get("patch") is True
                return self._write(
                    lambda: store.apply(table, upserts, deletes, reason, op, expected_version=expected_v, patch=is_patch),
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
                        w.writerow([_csv_cell_safe(r.get(c, "")) for c in cols])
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
                    rows = store.parse_upload(table, self._read_body(MAX_UPLOAD))
                except BodyError:
                    raise  # 超限 / 读不了不是「文件有问题」：交给 _guarded 按请求体自己的状态码回（413 等）
                except raw_cleaner.RawFullTableDetected as e:
                    return self._send_json({
                        "error": str(e),
                        "code": "raw_full_table_detected",
                        "sheet": e.sheet,
                        "matchedColumns": e.matched_columns,
                    }, 400)
                except ValueError as e:  # 坏 xlsx 也是 ValueError 的子类（xlsx_io.XlsxError）→ 400，不落成 500（审计 F-32）
                    return self._send_json({"error": str(e)}, 400)
                mode = qs.get("mode", "upsert")
                if mode not in ("upsert", "replace"):
                    return self._send_json({"error": "mode 只能是 upsert / replace"}, 400)
                if qs.get("dryRun") == "1":
                    from validate import summarize
                    results = store.validate(table, rows, replace=(mode == "replace"))
                    out = {
                        "dryRun": True,
                        "results": results,
                        "summary": summarize(results),
                        "rows": len(rows),
                        "entityCheck": store.entity_check(table, rows),
                    }
                    if qs.get("echo") == "1":
                        out["columns"] = store.template_columns(table)
                        keep = {r["line"] for r in results if r["status"] != "unchanged"}
                        out["parsedRows"] = [{"line": line, "row": r} for line, r in rows if line in keep]
                    return self._send_json(out)
                return self._write(
                    lambda: store.apply(table, rows, (), f"导入-{table}", op,
                                        partial=qs.get("partial") == "1", replace=mode == "replace",
                                        expected_version=_if_match_version(self.headers)),
                    reject_status=409,
                    on_ok=lambda _: self._record_event(
                        "import", user=op, role=role, page="config", detail=f"导入 {table}（{mode}，{len(rows)} 行）"
                    ),
                )
            return self._send_json({"error": f"未知 API：{method} {path}"}, 404)

        if path == "/api/price-adjudication" and method == "GET":
            offset = max(0, int(qs.get("offset") or 0))
            limit = min(max(1, int(qs.get("limit") or 50)), 500)
            try:
                res = store.adjudication_queue(
                    queue=qs.get("queue") or "spread",
                    cc=qs.get("cc") or "",
                    industry=qs.get("industry") or "",
                    brand=qs.get("brand") or "",
                    model=qs.get("model") or "",
                    platform=qs.get("platform") or "",
                    q=qs.get("q") or "",
                    offset=offset,
                    limit=limit,
                    only_obvious=qs.get("onlyObvious") in ("1", "true"),
                )
                return self._send_json(res, headers=_etag_headers(res.get("tablesVersion")))
            except ValueError as e:
                return self._send_json({"error": str(e)}, 400)
        if path == "/api/price-adjudication/batch-switch-normal" and method == "POST":
            body = self._json_body()
            group_ids = body.get("groupIds")
            if not isinstance(group_ids, list):
                return self._send_json({"error": "groupIds 必须是数组"}, 400)
            return self._write(
                lambda: store.adjudication_batch_switch_normal(
                    group_ids,
                    operator=op,
                    expected_version=_if_match_version(self.headers) or body.get("expectedVersion"),
                ),
                reject_status=409,
                on_ok=lambda out: self._record_event(
                    "write",
                    user=op,
                    role=role,
                    page="config",
                    section="price",
                    detail=f"批量切至正常候选 {out.get('switched', 0)} 组",
                ),
            )
        if path == "/api/price-adjudication/batch-adopt" and method == "POST":
            body = self._json_body()
            group_ids = body.get("groupIds")
            strategy = str(body.get("strategy") or "normal_first").strip()
            if not isinstance(group_ids, list):
                return self._send_json({"error": "groupIds 必须是数组"}, 400)
            return self._write(
                lambda: store.adjudication_batch_adopt(
                    group_ids,
                    strategy=strategy,
                    operator=op,
                    expected_version=_if_match_version(self.headers) or body.get("expectedVersion"),
                ),
                reject_status=409,
                on_ok=lambda out: self._record_event(
                    "write",
                    user=op,
                    role=role,
                    page="config",
                    section="price",
                    detail=f"批量采信({strategy}) {out.get('adopted', 0)} 组",
                ),
            )
        m_adj = ADJ_DETAIL_RE.match(path)
        if m_adj and method == "GET":
            try:
                res = store.adjudication_detail(m_adj.group(1))
                return self._send_json(res, headers=_etag_headers(res.get("tablesVersion")))
            except KeyError:
                return self._send_json({"error": "找不到这个取价组（可能已被删除或改动）"}, 404)

        if path == "/api/clean-check" and method == "GET":
            issues = store.clean_issues()
            kind = qs.get("kind")
            has_rows = qs.get("has_rows") in ("1", "true")
            shown = [i for i in issues if (not kind or i["kind"] == kind) and (not has_rows or bool(i.get("rowIds")))]
            counts = {}
            for i in issues:
                counts[i["kind"]] = counts.get(i["kind"], 0) + 1
            offset = max(0, int(qs.get("offset") or 0))
            limit = min(max(1, int(qs.get("limit") or 200)), 20000)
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
                    # reset 只认布尔 true：以前 bool("false") 也为真，传个字符串 "false" 照样把阈值重置成默认（审计 F-19）
                    cfg = store.set_clean_config(body.get("config") if isinstance(body.get("config"), dict) else body,
                                                 reset=body.get("reset") is True)
                except ValueError as e:
                    return self._send_json({"error": str(e)}, 400)
                issues = store.clean_issues()
                counts = {}
                for i in issues:
                    counts[i["kind"]] = counts.get(i["kind"], 0) + 1
                self._record_event("write", user=op, role=role, page="config", section="price",
                                   detail="重置异常检测阈值" if body.get("reset") is True else "更新异常检测阈值")
                return self._send_json({
                    "ok": True,
                    "config": cfg,
                    "defaults": dict(DEFAULT_CLEAN),
                    "total": len(issues),
                    "counts": counts,
                })
        if path == "/api/clean-check/batch-ignore" and method == "POST":
            body = self._json_body()
            if not isinstance(body.get("ids"), list):
                return self._send_json({"error": "ids 必须是数组"}, 400)
            ids = [str(x) for x in (body.get("ids") or []) if x]
            note = _as_text(body.get("note"), "").strip()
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
            if not isinstance(body.get("action"), str) or not (body.get("changes") is None or isinstance(body.get("changes"), dict)):
                return self._send_json({"error": "action 必须是字符串，changes 必须是对象"}, 400)
            try:
                out = store.resolve_issue(m.group(1), body.get("action"), body.get("rowId"),
                                          body.get("changes"), _as_text(body.get("note"), ""), op,
                                          expected_version=_if_match_version(self.headers) or body.get("expectedVersion"))
                self._record_event("write", user=op, role=role, page="config", section="price",
                                   detail=f"处理异常 {m.group(1)} ({body.get('action')})")
                return self._send_json(out, headers=_etag_headers(out.get("tablesVersion")))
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
            return self._send_json(out, headers=_etag_headers(out.get("tablesVersion") if isinstance(out, dict) else None))
        except WriteRejected as e:
            from validate import summarize
            return self._send_json({"error": str(e), "results": e.results, "summary": summarize(e.results)}, reject_status)

    # ---------- 静态 ----------
    def _static(self):
        """web 目录里的静态文件（审计 F-49 / F-50）。
        路径清洗后必须落在 web 目录里，否则 403——不再用 startswith(WEB_DIR)（同名前缀的兄弟目录能通过）。
        缓存：assets/ 下的文件名带内容哈希 → 长缓存；入口页（.html）与 .json 不缓存；
        其余文件每次向服务器确认（Last-Modified 协商，未改动回 304）。"""
        path = urlparse(self.path).path
        if path == "/":
            path = "/index.html"
        web_dir = App.web_dir or WEB_DIR
        rel = static_rel(path)
        target = resolve_static(rel, web_dir)
        if target is None:
            return self._send_json({"error": "forbidden"}, 403)
        ext = os.path.splitext(target)[1].lower()
        if not os.path.isfile(target):
            if rel.startswith("assets/") or ext in (".js", ".mjs", ".css", ".map", ".woff", ".woff2", ".ttf", ".json"):
                return self._send(404, b"not found", "text/plain; charset=utf-8")
            target = os.path.join(web_dir, "index.html")
            if not os.path.isfile(target):
                return self._send_json({"error": "web/ 缺少 index.html（先构建前端并组装部署目录）"}, 500)
            rel, ext = "index.html", ".html"
        try:
            mtime = os.path.getmtime(target)
            with open(target, "rb") as f:
                body = f.read()
        except OSError:
            return self._send(404, b"not found", "text/plain; charset=utf-8")
        if rel.startswith("assets/") or ext in (".woff", ".woff2"):
            cache = "public, max-age=31536000, immutable"
        elif ext in (".html", ".json"):
            cache = "no-store"
        else:
            cache = "no-cache"
        last_modified = formatdate(mtime, usegmt=True)
        if cache == "no-cache":
            since = None
            try:
                since = parsedate_to_datetime(self.headers.get("If-Modified-Since") or "")
            except (TypeError, ValueError):
                pass
            if since is not None and since.tzinfo is not None and int(mtime) <= since.timestamp():
                self.send_response(304)
                self.send_header("Last-Modified", last_modified)
                self.send_header("Cache-Control", cache)
                if self.close_connection:
                    self.send_header("Connection", "close")
                self.end_headers()
                return
        self.send_response(200)
        self.send_header("Content-Type", MIME.get(ext, "application/octet-stream"))
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", cache)
        if cache != "no-store":
            self.send_header("Last-Modified", last_modified)
        if self.close_connection:
            self.send_header("Connection", "close")
        self.end_headers()
        self.wfile.write(body)

    def _guarded(self, method):
        try:
            return self._api(method)
        except BodyError as e:  # 请求体读不了：用它自己的状态码（400 / 408 / 413 / 415），不混进「请求无效」
            return self._send_json({"error": e.message}, e.status)
        except VersionConflict as e:
            return self._send_json({
                "error": str(e),
                "code": "version_conflict",
                "expectedVersion": e.expected,
                "currentVersion": e.current,
            }, 409)
        except (ValueError, json.JSONDecodeError) as e:
            return self._send_json({"error": f"请求无效：{e}"}, 400)
        except WriteFailed as e:
            # 写到一半失败：哪张表写了、哪张没写必须告诉管理台（回滚 / 重试要靠它）；完整异常进日志（审计 F-51）
            return self._server_error(e, {"error": str(e), "written": e.written, "notWritten": e.not_written})
        except Exception as e:  # noqa: BLE001 —— 服务端兜底：完整栈只进日志，响应里不带异常消息
            return self._server_error(e, {})

    def do_GET(self):
        if self.path.startswith("/api/"):
            return self._guarded("GET")
        return self._static()

    def do_POST(self):
        if self.path.startswith("/api/"):
            return self._guarded("POST")
        return self._send_json({"error": "POST 只接受 /api/*"}, 404)


def _parse_args(argv):
    # 先预扫 --env-file，使配置优先级严格满足：CLI 显式参数 > 进程环境变量 > env-file > 默认值
    env_file = None
    i = 0
    while i < len(argv):
        a = argv[i]
        if a == "--env-file" and i + 1 < len(argv):
            i += 1
            env_file = argv[i].strip()
        elif a.startswith("--env-file="):
            env_file = a.split("=", 1)[1].strip()
        i += 1
    if env_file:
        load_env_file(env_file, override=False)

    host = (os.environ.get("PRICLENS_HOST") or os.environ.get("PRICELENS_HOST") or "127.0.0.1").strip() or "127.0.0.1"
    port = int((os.environ.get("PRICLENS_PORT") or os.environ.get("PRICELENS_PORT") or "8321").strip())
    rebuild = False
    also_publish = False
    db_url = None
    app_mode = _normalize_app_mode(os.environ.get("PRICLENS_APP_MODE") or os.environ.get("PRICELENS_APP_MODE"))
    dashboard_data_dir = (os.environ.get("PRICLENS_DASHBOARD_DATA_DIR") or os.environ.get("PRICELENS_DASHBOARD_DATA_DIR") or "").strip()
    web_dir = (os.environ.get("PRICLENS_WEB_DIR") or os.environ.get("PRICELENS_WEB_DIR") or "").strip() or None
    i = 0
    while i < len(argv):
        a = argv[i]
        if a == "--rebuild":
            rebuild = True
        elif a == "--also-publish":
            also_publish = True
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
        elif a == "--db-url" and i + 1 < len(argv):
            i += 1
            db_url = argv[i].strip()
        elif a.startswith("--db-url="):
            db_url = a.split("=", 1)[1].strip()
        elif a == "--env-file" and i + 1 < len(argv):
            i += 1
        elif a.startswith("--env-file="):
            pass
        elif a == "--mode" and i + 1 < len(argv):
            i += 1
            raw_m = argv[i].strip().lower()
            if raw_m not in ("full", "dashboard", "datatool"):
                raise ValueError(f"--mode 只能是 full / dashboard / datatool，收到 {raw_m!r}")
            app_mode = raw_m
        elif a.startswith("--mode="):
            raw_m = a.split("=", 1)[1].strip().lower()
            if raw_m not in ("full", "dashboard", "datatool"):
                raise ValueError(f"--mode 只能是 full / dashboard / datatool，收到 {raw_m!r}")
            app_mode = raw_m
        elif a == "--dashboard-data-dir" and i + 1 < len(argv):
            i += 1
            dashboard_data_dir = argv[i].strip()
        elif a.startswith("--dashboard-data-dir="):
            dashboard_data_dir = a.split("=", 1)[1].strip()
        elif a == "--web-dir" and i + 1 < len(argv):
            i += 1
            web_dir = argv[i].strip() or web_dir
        elif a.startswith("--web-dir="):
            web_dir = a.split("=", 1)[1].strip() or web_dir
        i += 1
    return host, port, rebuild, also_publish, db_url, env_file, app_mode, dashboard_data_dir, web_dir


def _pid_alive(pid):
    try:
        pid = int(pid)
    except (TypeError, ValueError):
        return False
    if pid <= 0:
        return False
    if os.name == "nt":
        try:
            import ctypes
            handle = ctypes.windll.kernel32.OpenProcess(0x1000, False, pid)
            if not handle:
                return False
            try:
                code = ctypes.c_ulong()
                ok = ctypes.windll.kernel32.GetExitCodeProcess(handle, ctypes.byref(code))
                return bool(ok and code.value == 259)
            finally:
                ctypes.windll.kernel32.CloseHandle(handle)
        except Exception:  # noqa: BLE001
            return False
    try:
        os.kill(pid, 0)
        return True
    except ProcessLookupError:
        return False
    except PermissionError:
        return True


def _pid_filename(app_mode="full"):
    mode = _normalize_app_mode(app_mode)
    # full 与 datatool 均为工作表写实例，共用单一 server.pid 互斥锁，防止双写进程互相覆盖 data/tables/
    return "server-dashboard.pid" if mode == "dashboard" else "server.pid"


def acquire_pid_lock(data_dir, port, app_mode="full"):
    """P1-5：单实例 PID 锁。若同目录已有存活同模式实例则拒绝二次启动并给出 PID/端口指引。"""
    os.makedirs(data_dir, exist_ok=True)
    pid_path = os.path.join(data_dir, _pid_filename(app_mode))
    if os.path.isfile(pid_path):
        try:
            with open(pid_path, encoding="utf-8") as f:
                info = json.load(f)
            old_pid = int(info.get("pid") or 0)
            old_port = info.get("port") or port
        except Exception:  # noqa: BLE001
            old_pid, old_port = 0, port
        if old_pid and old_pid != os.getpid() and _pid_alive(old_pid):
            raise RuntimeError(f"已有 PriceLens 实例在运行（PID {old_pid}，端口 {old_port}）")
    payload = json.dumps({"pid": os.getpid(), "port": port, "mode": _normalize_app_mode(app_mode), "startedAt": datetime.now().isoformat(timespec="seconds")}, ensure_ascii=False)
    with open(pid_path, "w", encoding="utf-8") as f:
        f.write(payload)
    return pid_path


def release_pid_lock(data_dir, app_mode="full"):
    pid_path = os.path.join(data_dir, _pid_filename(app_mode))
    try:
        if not os.path.isfile(pid_path):
            return
        with open(pid_path, encoding="utf-8") as f:
            info = json.load(f)
        if int(info.get("pid") or 0) == os.getpid():
            os.unlink(pid_path)
    except Exception:  # noqa: BLE001
        pass


class _Server(ThreadingHTTPServer):
    allow_reuse_address = (os.name != "nt")
    daemon_threads = True

    def server_bind(self):
        # P1-5：Windows 上禁双进程复用同一端口（SO_EXCLUSIVEADDRUSE）；并绕过 HTTPServer 的 getfqdn()
        if os.name == "nt" and hasattr(socket, "SO_EXCLUSIVEADDRUSE"):
            try:
                self.socket.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
            except OSError:
                pass
        from socketserver import TCPServer
        TCPServer.server_bind(self)
        host, port = self.server_address[:2]
        self.server_name = host
        self.server_port = port


def _make_server(addr):
    try:
        return _Server(addr, Handler)
    except OSError as e:
        if e.errno in (48, 10048, 10013):  # EADDRINUSE / WSAEADDRINUSE / WSAEACCES (SO_EXCLUSIVEADDRUSE)
            print(f"[pricelens-server] 端口 {addr[1]} 已被占用——已有实例在运行。")
            print("[pricelens-server] 处理：①直接用浏览器打开 http://localhost:%d；或 ②先关闭已打开的服务窗口；或 ③换端口：set PRICLENS_PORT=8322 后重新启动。" % addr[1])
            sys.exit(1)
        raise


def main():
    global DATA_DIR
    host, port, rebuild, also_publish, db_url, _env_file, app_mode, dashboard_data_dir, web_dir = _parse_args(sys.argv[1:])
    DATA_DIR = os.environ.get("PRICLENS_DATA_DIR") or os.environ.get("PRICELENS_DATA_DIR") or os.path.join(HERE, "data")
    if not rebuild:
        try:
            acquire_pid_lock(DATA_DIR, port, app_mode=app_mode)
        except RuntimeError as e:
            print(f"[pricelens-server] {e}")
            print(f"[pricelens-server] 请勿重复启动：直接访问 http://127.0.0.1:{port} ，或先关闭旧窗口后再重启。")
            sys.exit(1)
    App.init(
        DATA_DIR,
        host=host,
        port=port,
        db_url=db_url,
        app_mode=app_mode,
        dashboard_data_dir=dashboard_data_dir,
        web_dir=web_dir,
    )
    if rebuild:
        if App.store.pack is None:
            print("[pricelens-server] 没有可打包的数据（dashboard 模式请检查 看板价格表，工作模式请检查 价格主表）")
            sys.exit(2)
        meta = App.store.pack["meta"]
        print("[pricelens-server] 打包完成 mode=%s tablesVersion=%s 事实行=%s SKU=%s 销量行=%s" % (
            App.app_mode, meta["tablesVersion"], meta["factRows"], len(App.store.pack["dims"]["product"]), len(App.store.pack["sales"])))
        if also_publish and App.app_mode != "dashboard":
            pub_out = App.store.publish_dashboard(operator="rebuild")
            man = pub_out.get("manifest") or {}
            print("[pricelens-server] 已同步更新看板发布层：%s（%s 行，version=%s）" % (
                pub_out.get("targetLabel"), man.get("dashboardPriceRows", 0), man.get("publishVersion", "")))
        return
    try:
        httpd = _make_server((host, port))
        print(f"[pricelens-server] 运行模式：{App.app_mode}")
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
        print(f"[pricelens-server] web={App.web_dir}  data={DATA_DIR}")
        table_count_label = "10 张洁净看板表" if App.app_mode == "dashboard" else "12 张工作表"
        if App.storage and App.storage.mode == "mysql":
            print(f"[pricelens-server] 存储后端：MySQL ({App.storage.masked_url}) · {f'{table_count_label}已就绪' if App.store.pack else '无数据表，前端用内置数据'}")
        else:
            print(f"[pricelens-server] 工作层数据：{f'data/tables/（{table_count_label}）' if App.store.pack else '无（data/tables/ 为空，前端用内置数据）'}")
        if App.app_mode == "full":
            if App.storage and App.storage.mode == "mysql":
                pub_label = f"MySQL pl_dashboard_* · {'已就绪' if App.store.published_pack else '待发布'}"
            else:
                pub_label = f"{App.store._csv_publish_dir()}（10 张洁净看板表 · {'已就绪' if App.store.published_pack else '待发布'}）"
            print(f"[pricelens-server] 看板发布层：{pub_label}")
        elif App.app_mode == "datatool" and App.storage and App.storage.mode == "csv":
            pub_target = App.store._csv_publish_dir()
            print(f"[pricelens-server] 发布目标目录：{pub_target}")
        if App.auth.generated_passwords:
            print("[pricelens-server] 已生成随机初始口令：")
            for uname, role_name, pwd in App.auth.generated_passwords:
                print(f"[pricelens-server]   · {uname} ({role_name}): {pwd}")
        if App.lan_mode:
            print("[pricelens-server] 安全：已启用 --lan 严格模式（/api/pack 需登录；写接口严格同源 + JSON）。局域网分发建议前置 HTTPS 代理（X-Forwarded-Proto: https 或 PRICLENS_COOKIE_SECURE=1）")
        try:
            httpd.serve_forever()
        except KeyboardInterrupt:
            print("\n[pricelens-server] 已停止")
    finally:
        release_pid_lock(DATA_DIR, app_mode=app_mode)


if __name__ == "__main__":
    main()
