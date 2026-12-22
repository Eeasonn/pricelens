"""Private feedback inbox. Never part of a price table, export or public snapshot."""
import json
import os
import re
import sqlite3
import threading
import time
import uuid
from contextlib import closing, contextmanager
from datetime import datetime, timezone
from urllib.parse import urlsplit

from public_snapshot import check_public_url

ISSUES = {
    "system": ("功能异常", "操作体验", "新增功能", "图表展示", "导出报告", "其他"),
    "price": ("价格有误", "缺价补采", "新增覆盖", "链接失效", "采集频率", "其他"),
}
SECTIONS = {
    "dashboard": ("compare", "brand", "placement", "merged", "platforms"),
    "config": ("tree", "benchmark", "sales", "promo", "price", "master", "brands",
               "analytics", "feedback", "users", "backups"),
    "ops": ("pre", "post"),
}
STATES = ("open", "working", "followup", "done")
TEAMS = ("product", "price")
LIMIT_BYTES = 32 * 1024
PUBLIC_PATH = "/api/feedback/public"
SUBMIT_PATH = "/api/feedback"
ADMIN_PATHS = ("/api/feedback/inbox", "/api/feedback/detail", "/api/feedback/update")


class FeedbackError(ValueError):
    def __init__(self, message, status=400):
        super().__init__(message)
        self.status = status


def public_headers(allowed, method, origins, cookie, preflight):
    """Only the write-only submission path can opt into cross-origin access."""
    if not re.fullmatch(r"https://[a-zA-Z0-9.-]+(?::[0-9]+)?", allowed or "") or method not in ("OPTIONS", "POST"):
        raise FeedbackError("未启用公开反馈入口", 404)
    if origins != [allowed] or cookie:
        raise FeedbackError("此来源不允许提交反馈", 403)
    headers = {"Access-Control-Allow-Origin": allowed, "Vary": "Origin"}
    if method == "OPTIONS":
        if preflight != "POST":
            raise FeedbackError("仅允许提交反馈", 403)
        headers.update({"Access-Control-Allow-Methods": "POST", "Access-Control-Allow-Headers": "Content-Type"})
    return headers


def _fields(obj, allowed):
    if not isinstance(obj, dict) or set(obj).difference(allowed):
        raise FeedbackError("反馈字段有误，请刷新后重试")


def _text(value, label, limit, *, multiline=False):
    if not isinstance(value, str) or not value.strip() or len(value) > limit:
        raise FeedbackError(f"请填写{label}，最多 {limit} 个字符")
    value = value.strip()
    if re.search(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\ud800-\udfff]", value) or (
            not multiline and any(ch in value for ch in "\t\r\n")):
        raise FeedbackError(f"{label}包含无效字符")
    return value


def _choice(value, options, label):
    if not isinstance(value, str) or value not in options:
        raise FeedbackError(f"请选择有效的{label}")
    return value


def _country(value):
    if not isinstance(value, str) or not re.fullmatch("[A-Z]{2}", value):
        raise FeedbackError("国家编码有误")
    return value


def _period(value, unit):
    pattern = {"week": r"[0-9]{4}(0[1-9]|[1-4][0-9]|5[0-3])",
               "month": r"[0-9]{4}(0[1-9]|1[0-2])", "quarter": r"[0-9]{4}Q[1-4]"}
    if not isinstance(value, str) or not re.fullmatch(pattern[unit], value):
        raise FeedbackError("时间范围有误")
    return value


def _context(raw, role):
    _fields(raw, ("page", "section", "position", "filters"))
    page = _choice(raw.get("page"), SECTIONS, "关联页面")
    section = raw.get("section")
    if section is not None:
        _choice(section, SECTIONS[page], "页面视图")
    if role not in ("admin", "operator") and (page != "dashboard" or section == "merged"):
        raise FeedbackError("无法关联该页面", 403)
    if role != "admin" and section in ("analytics", "feedback", "users", "backups"):
        raise FeedbackError("无法关联该管理分区", 403)
    context = {"page": page}
    if section:
        context["section"] = section
    if "position" in raw:
        positions = ("筛选栏", "价格走势", "价格明细") if page == "dashboard" else ("筛选栏", "数据表格", "操作区")
        context["position"] = _choice(raw["position"], positions, "页面位置")
    if "filters" not in raw:
        return context
    f = raw["filters"]
    allowed = {"country", "industry", "platforms", "brands", "products", "granularity", "start", "end"}
    if page == "dashboard":
        allowed.update(("compares", "currency", "priceType", "aggregation"))
    if page == "ops":
        allowed.update(("issueType", "reviewStatus") if section == "post" else ("linkStatus",))
    if section == "feedback":
        allowed = {"country", "ticketState", "ticketTeam", "ticketCategory", "ticketPage"}
    elif section in ("analytics", "users", "backups"):
        allowed.clear()
    _fields(f, allowed)
    if "country" in f:
        _country(f["country"])
    for key, choices in (
        ("industry", ("手机", "平板", "穿戴", "音频", "IoT", "PC")),
        ("currency", ("usd", "local", "dual")),
        ("priceType", ("折后价", "RRP", "折后价与 RRP")),
        ("aggregation", ("avg", "min")),
        ("issueType", ("缺货", "需换链", "异常价")),
        ("reviewStatus", ("待确认", "已处理")),
        ("linkStatus", ("链接清单", "全部产品")),
        ("granularity", ("week", "month", "quarter")),
        ("ticketState", STATES),
        ("ticketTeam", TEAMS),
        ("ticketCategory", ISSUES),
        ("ticketPage", (*SECTIONS, "none")),
    ):
        if key in f:
            _choice(f[key], choices, "筛选条件")
    for key in ("platforms", "brands", "products", "compares"):
        if key in f:
            if not isinstance(f[key], list) or not 1 <= len(f[key]) <= 64:
                raise FeedbackError("每项最多可关联 64 个筛选值")
            f[key] = [_text(item, "筛选值", 160) for item in f[key]]
    for key in ("start", "end"):
        if key in f:
            _period(f[key], f.get("granularity", "week"))
    if f.get("start") and f.get("end") and f["start"] > f["end"]:
        raise FeedbackError("开始时间不能晚于结束时间")
    if f:
        context["filters"] = f
    return context


def validate_submission(body, role):
    _fields(body, ("requestId", "name", "employeeId", "category", "issue", "description",
                   "amount", "currency", "productUrl", "context"))
    request_id = body.get("requestId")
    if not isinstance(request_id, str) or not re.fullmatch(r"[a-f0-9]{32}", request_id):
        raise FeedbackError("反馈请求编号无效")
    category = _choice(body.get("category"), ISSUES, "反馈类别")
    data = {
        "name": _text(body.get("name"), "姓名", 40),
        "employeeId": _text(body.get("employeeId"), "工号", 32),
        "category": category,
        "issue": _choice(body.get("issue"), ISSUES[category], "问题类型"),
        "description": _text(body.get("description"), "反馈描述", 500, multiline=True),
    }
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]*", data["employeeId"]):
        raise FeedbackError("工号请使用字母或数字，可包含点、短横线和下划线")
    if "context" in body and body["context"] is not None:
        data["context"] = _context(body["context"], role)
    if category != "price" and any(key in body for key in ("amount", "currency", "productUrl")):
        raise FeedbackError("仅价格采集类反馈可附价格或商品链接")
    if "amount" in body or "currency" in body:
        amount = _text(body.get("amount"), "实际价格", 16)
        currency = _text(body.get("currency"), "实际价格币种", 3)
        if not re.fullmatch(r"[0-9]{1,11}(\.[0-9]{1,4})?", amount) or float(amount) <= 0:
            raise FeedbackError("实际价格应为正数，最多 4 位小数")
        if not re.fullmatch(r"[A-Z]{3}", currency):
            raise FeedbackError("请选择实际价格币种")
        data.update(amount=amount, currency=currency)
    if "productUrl" in body:
        url = _text(body["productUrl"], "商品链接", 2048)
        try:
            check_public_url(url)
            parsed = urlsplit(url)
            valid = (parsed.scheme in ("http", "https") and parsed.hostname and
                     parsed.username is None and parsed.password is None and
                     parsed.port != 0 and not re.search(r"[\s\\]", url))
        except ValueError:
            valid = False
        if not valid:
            raise FeedbackError("请填写不含登录信息、令牌或签名的公开商品链接")
        data["productUrl"] = url
    return request_id, data


def _now():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def _ticket_id(body):
    key = body.get("id")
    if not isinstance(key, str) or not re.fullmatch(r"FB-[A-F0-9]{12}", key):
        raise FeedbackError("反馈编号无效")
    return key


class Inbox:
    """Small self-contained store. No connection or schema creation on ordinary page loads."""
    def __init__(self, data_dir):
        self.directory = os.path.join(data_dir, "feedback")
        self._lock = threading.Lock()
        self._initialized = False
        self._rates = {}

    @contextmanager
    def _db(self):
        os.makedirs(self.directory, mode=0o700, exist_ok=True)
        path = os.path.join(self.directory, "inbox.sqlite3")
        with closing(sqlite3.connect(path, timeout=5)) as conn:
            conn.row_factory = sqlite3.Row
            with self._lock:
                if not self._initialized:
                    conn.executescript("""
                        CREATE TABLE IF NOT EXISTS tickets (
                          id TEXT PRIMARY KEY, request_id TEXT UNIQUE NOT NULL, body TEXT NOT NULL,
                          category TEXT NOT NULL, page TEXT NOT NULL, country TEXT NOT NULL,
                          status TEXT NOT NULL, team TEXT NOT NULL, version INTEGER NOT NULL,
                          created TEXT NOT NULL, updated TEXT NOT NULL);
                        CREATE TABLE IF NOT EXISTS history (
                          ticket TEXT NOT NULL, version INTEGER NOT NULL, actor TEXT NOT NULL,
                          status TEXT NOT NULL, team TEXT NOT NULL, note TEXT NOT NULL,
                          updated TEXT NOT NULL, PRIMARY KEY(ticket, version));
                        CREATE INDEX IF NOT EXISTS tickets_by_time ON tickets(updated DESC);
                    """)
                    self._initialized = True
            with conn:
                yield conn

    def _rate_limit(self, client):
        now = time.monotonic()
        with self._lock:
            if len(self._rates) > 4096:
                self._rates = {k: hits for k, hits in self._rates.items() if hits[-1] > now - 60}
            hits = [hit for hit in self._rates.get(client, ()) if hit > now - 60]
            if len(hits) >= 20 or (len(self._rates) > 4096 and client not in self._rates):
                raise FeedbackError("提交过于频繁，请一分钟后再试", 429)
            self._rates[client] = hits + [now]

    def submit(self, body, role, client):
        self._rate_limit(client)
        request_id, data = validate_submission(body, role)
        encoded = json.dumps(data, ensure_ascii=False, sort_keys=True)
        context = data.get("context", {})
        category = data["category"]
        team = "price" if category == "price" else "product"
        now = _now()
        with self._db() as db:
            # A retry after an interrupted response returns the original receipt.
            db.execute("BEGIN IMMEDIATE")
            previous = db.execute("SELECT id,body FROM tickets WHERE request_id=?", (request_id,)).fetchone()
            if previous:
                if previous["body"] != encoded:
                    raise FeedbackError("请求内容已更改，请重新提交", 409)
                return {"id": previous["id"]}
            key = "FB-" + uuid.uuid4().hex[:12].upper()
            db.execute("INSERT INTO tickets VALUES(?,?,?,?,?,?,?,?,?,?,?)", (
                key, request_id, encoded, category, context.get("page", "none"),
                context.get("filters", {}).get("country", ""), "open", team, 1, now, now))
            return {"id": key}

    def inbox(self, body):
        _fields(body, ("status", "team", "category", "country", "page", "search", "offset"))
        offset = body.get("offset", 0)
        if type(offset) is not int or not 0 <= offset <= 10000000:
            raise FeedbackError("分页范围有误")
        terms, args = [], []
        for name, choices in (("status", STATES), ("category", ISSUES), ("team", TEAMS),
                              ("page", (*SECTIONS, "none"))):
            if name in body:
                terms.append(name + "=?")
                args.append(_choice(body[name], choices, "筛选条件"))
        if "country" in body:
            terms.append("country=?")
            args.append(_country(body["country"]))
        if "search" in body:
            query = _text(body["search"], "关键词", 80)
            terms.append("(instr(lower(id),lower(?)) OR instr(lower(body),lower(?)))")
            args.extend((query, query))
        where = (" WHERE " + " AND ".join(terms)) if terms else ""
        with self._db() as db:
            db.execute("BEGIN")
            total = db.execute("SELECT COUNT(*) FROM tickets" + where, args).fetchone()[0]
            rows = db.execute("SELECT * FROM tickets" + where +
                              " ORDER BY updated DESC, rowid DESC LIMIT 25 OFFSET ?", (*args, offset))
            items = []
            for row in rows:
                data = json.loads(row["body"])
                items.append({**{k: row[k] for k in ("id", "category", "team", "status", "created", "updated")},
                              "issue": data["issue"], "description": data["description"][:150],
                              "page": row["page"], "country": row["country"]})
            return {"items": items, "total": total}

    @staticmethod
    def _detail(db, key):
        row = db.execute("SELECT * FROM tickets WHERE id=?", (key,)).fetchone()
        if not row:
            raise FeedbackError("未找到该反馈，请刷新列表", 404)
        events = db.execute("SELECT actor,status,team,note,updated FROM history WHERE ticket=? ORDER BY version DESC", (key,))
        return {"id": key, **json.loads(row["body"]),
                **{k: row[k] for k in ("status", "team", "version", "created", "updated")},
                "history": [dict(event) for event in events]}

    def detail(self, body):
        _fields(body, ("id",))
        with self._db() as db:
            db.execute("BEGIN")
            return self._detail(db, _ticket_id(body))

    def update(self, body, actor):
        _fields(body, ("id", "version", "status", "team", "note"))
        key = _ticket_id(body)
        status = _choice(body.get("status"), STATES, "处理状态")
        team = _choice(body.get("team"), TEAMS, "处理组")
        note = _text(body.get("note"), "处理记录", 500, multiline=True) if body.get("note") else ""
        with self._db() as db:
            db.execute("BEGIN IMMEDIATE")
            old = db.execute("SELECT status,team,version FROM tickets WHERE id=?", (key,)).fetchone()
            if not old:
                raise FeedbackError("未找到该反馈，请刷新列表", 404)
            if type(body.get("version")) is not int or old["version"] != body["version"]:
                raise FeedbackError("其他管理员已更新此反馈，请重新打开查看最新记录", 409)
            if old["status"] != "done" and status == "done" and not note:
                raise FeedbackError("请填写处理结果后再完成反馈")
            if (status, team) == (old["status"], old["team"]) and not note:
                raise FeedbackError("请更改状态、处理组或填写处理记录")
            version = old["version"] + 1
            now = _now()
            db.execute("UPDATE tickets SET status=?, team=?, version=?, updated=? WHERE id=?",
                       (status, team, version, now, key))
            db.execute("INSERT INTO history VALUES(?,?,?,?,?,?,?)",
                       (key, version, actor, status, team, note, now))
            return self._detail(db, key)
