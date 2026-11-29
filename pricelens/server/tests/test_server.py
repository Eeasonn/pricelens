#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""本机数据服务器（server/server.py）接口测试。

在一个临时「部署目录」里起真实的 PriceLens 服务器——每个用例各起一个进程、各带一份
data/，互不串味；用几行手写的 offers.csv 走真实的派生引擎，验证：
  - P1-3（2026-11-29 审计修复）：配置 POST / 重派生不得清空 monthly / 别名继承段；
  - P1-10：「还原内置数据」先把源文件移进 data/backup-reset-<时间戳>/；
  - P2-35：后台重建失败在 /api/ping 的 lastRebuildError 里可见；
  - P2-5：写接口拒绝跨站来源（Origin / Sec-Fetch-Site）。
不触碰 server/data 下的任何真实数据；端口取系统空闲端口（不可能是 8321 / 8399）。

运行：cd pricelens && python3 -X utf8 -m unittest discover -s server/tests
"""
import json
import os
import shutil
import socket
import sqlite3
import subprocess
import sys
import tempfile
import time
import unittest

PRICLENS = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))  # pricelens/

# 与现网 offers.csv 同一组表头（值全文本，由引擎归一层收）
OFFERS_HEADERS = [
    "时间周期", "品类", "品牌", "型号", "型号规格", "平台", "国家/地区", "店铺类型", "店铺名称", "显示店铺名称",
    "平台成交价-本币", "平台显示折扣率", "平台实际折扣率", "货币", "汇率", "是否组合销售", "分期付款", "促销政策",
    "网址链接", "截图命名", "采集时间", "平台建议零售价-本币", "平台建议零售价-美金", "平台成交价-美金",
]


def offer_row(period, category, brand, model, spec, platform, country, store, shop, price, currency, fx, rrp=""):
    """一行手写的 offer（键序与 OFFERS_HEADERS 一致）"""
    return [period, category, brand, model, spec, platform, country, store, shop, "%s %s" % (platform, store),
            str(price), "", "", currency, str(fx), "N", "无", "无", "https://example.test/p", "shot.png",
            "%sT10:00:00+08:00" % period, str(rrp), "", ""]


OFFERS_ROWS = [
    offer_row("2026-10-28", "Smartphone", "HUAWEI", "Pura 90s Pro", "12+256 GB White", "CARREFOUR", "United Arab Emirates", "独立站", "Carrefour", 2580, "AED", 3.6725, 3199),
    offer_row("2026-10-28", "Smartphone", "SAMSUNG", "S26", "12+512 GB Black", "CARREFOUR", "United Arab Emirates", "独立站", "Carrefour", 3155, "AED", 3.6725, 4399),
    offer_row("2026-10-28", "Smartphone", "HUAWEI", "Pura 90s Pro", "12+256 GB White", "DNS", "Russia", "官网", "DNS 数字", 64999, "RUB", 80, 69999),
    offer_row("2026-11-04", "Smartphone", "HUAWEI", "Pura 90s Pro", "12+256 GB White", "DNS", "Russia", "官网", "DNS 数字", 63999, "RUB", 80, 69999),
    offer_row("2026-10-28", "Earbuds", "HUAWEI", "FreeClip 2", "Black", "CARREFOUR", "United Arab Emirates", "独立站", "Carrefour", 547, "AED", 3.6725),
    offer_row("2026-10-28", "Earbuds", "APPLE", "AirPods 4", "White", "CARREFOUR", "United Arab Emirates", "独立站", "Carrefour", 495, "AED", 3.6725),
]

# monthly（ZA 小册子月度事实）在服务器端是纯透传段——引擎只从原包搬运，内容不做校验
MONTHLY = [{"country_code": "ZA", "offer_id": "za-m-%d" % i, "price_local": 100 + i} for i in range(3)]
ALIASES = {"PSI 原文 Pura": "Pura 90s Pro"}


def write_csv(path, rows):
    """UTF-8 带 BOM 的 CSV（与 server._write_rows_csv 同形态）"""
    import csv
    with open(path, "w", encoding="utf-8-sig", newline="") as f:
        writer = csv.writer(f)
        writer.writerow(OFFERS_HEADERS)
        writer.writerows(rows)


def free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


class ServerCase(unittest.TestCase):
    """每个用例一个真实服务器进程 + 一份独立的 data/"""

    def setUp(self):
        self.deploy = tempfile.mkdtemp(prefix="pricelens-server-test-")
        # 与部署包同一组运行依赖：ingest_pack 运行期 import psi_linkage / prev_gen，部署目录缺了
        # 它们，任何走到派生的请求都会 ImportError
        for name in ("server.py", "ingest_pack.py", "psi_linkage.py", "prev_gen.py", "xlsx_reader.py", "agent_gateway.py"):
            shutil.copy(os.path.join(PRICLENS, "server", name), self.deploy)
        shutil.copy(os.path.join(PRICLENS, "src", "data", "dim_region.json"), self.deploy)
        self.data = os.path.join(self.deploy, "data")
        os.makedirs(self.data)
        self.log_path = os.path.join(self.deploy, "server.log")
        self.port = free_port()
        # 红线：测试只打自己起的实例——端口必须是临时端口，绝不可能是别人的 8321 / 8399
        self.assertNotIn(self.port, (8321, 8399, 8787, 5174, 8401))
        env = dict(os.environ, PRICLENS_PORT=str(self.port))
        with open(self.log_path, "w", encoding="utf-8") as log:
            # -u：控制台输出不缓冲，用例里能读到服务器窗口的同款文案
            self.server = subprocess.Popen([sys.executable, "-X", "utf8", "-u", "server.py"], cwd=self.deploy, env=env,
                                           stdout=log, stderr=subprocess.STDOUT)
        self.addCleanup(self._stop_server)
        # 等服务器就绪：进程起来 + import 引擎 + 绑定端口要几十到几百毫秒，不等就打 = 连接被拒
        deadline = time.time() + 30
        while time.time() < deadline:
            try:
                if self.ping().get("ok"):
                    break
            except (OSError, ValueError):
                pass
            time.sleep(0.02)
        else:
            self.fail("测试用 PriceLens 服务器没有起来：\n" + self.log())

    def _stop_server(self):
        if self.server.poll() is None:
            self.server.terminate()
            try:
                self.server.wait(timeout=10)
            except subprocess.TimeoutExpired:
                self.server.kill()
        shutil.rmtree(self.deploy, ignore_errors=True)

    # ---- 文件桩 ----

    def path(self, *parts):
        return os.path.join(self.data, *parts)

    def put_json(self, name, obj):
        with open(self.path(name), "w", encoding="utf-8") as f:
            json.dump(obj, f, ensure_ascii=False)

    def get_json(self, name):
        with open(self.path(name), encoding="utf-8") as f:
            return json.load(f)

    def raw_pack(self, monthly, aliases, offers=None):
        """v3 原包（历史上传包 / last-import.json 的形态）"""
        return {"kind": "pricelens-data-pack", "v": 3, "generatedAt": "2026-11-01T00:00:00.000",
                "offers": [dict(zip(OFFERS_HEADERS, r)) for r in (offers or OFFERS_ROWS)],
                "sales": [], "salesProductAliases": aliases, "monthly": monthly}

    @staticmethod
    def v2_pack(monthly, aliases):
        """上一版派生包（latest-pack.json 的形态）的最小子集——只用到继承段"""
        return {"kind": "pricelens-data-pack", "v": 2, "generatedAt": "2026-11-01T00:00:00.000",
                "monthly": monthly, "salesProductAliases": aliases}

    # ---- HTTP ----

    def call(self, method, path, body=None, headers=None):
        """直连自己起的实例（http.client，不经代理）——urllib.request 默认读系统代理，开发机上
        装着本地代理时请求会绕一圈再回环，带自定义 Host 头的那例还会被代理回 502"""
        import http.client
        if body == "":
            data = b""  # 空请求体（curl --data '' 的形态）
        elif body is not None:
            data = json.dumps(body).encode("utf-8")
        else:
            data = None
        sent = dict(headers or {})
        if data is not None and not any(k.lower() == "content-type" for k in sent):
            sent["Content-Type"] = "application/json"
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=40)
        try:
            conn.request(method, path, body=data, headers=sent)
            res = conn.getresponse()
            return res.status, res.read().decode("utf-8")
        finally:
            conn.close()

    def json_call(self, method, path, body=None, headers=None):
        status, text = self.call(method, path, body, headers)
        return status, json.loads(text)

    def ping(self):
        status, body = self.json_call("GET", "/api/ping")
        self.assertEqual(status, 200)
        return body

    def wait_idle(self, timeout=30):
        """等到服务器不在重建中（启动首拍会把 data/ 构建成包），回最后一拍 ping"""
        deadline = time.time() + timeout
        while time.time() < deadline:
            info = self.ping()
            if info.get("rebuilding") is not True:
                return info
            time.sleep(0.05)
        self.fail("服务器一直在重建中")

    def log(self):
        with open(self.log_path, encoding="utf-8") as f:
            return f.read()


class InheritedSegmentsTest(ServerCase):
    """P1-3（2026-11-29 审计修复）：monthly / salesProductAliases 是纯透传段，重派生只许继承、不许清空"""

    def test_config_post_keeps_monthly_and_aliases(self):
        write_csv(self.path("offers.csv"), OFFERS_ROWS)
        self.put_json("config.json", {"seriesRules": []})
        self.put_json("last-import.json", self.raw_pack(MONTHLY, ALIASES))

        status, body = self.json_call("POST", "/api/config", {"tierLadders": {"phone": [100, 200]}})
        self.assertEqual((status, body.get("ok"), body.get("rederived")), (200, True, True))

        pack = self.get_json("latest-pack.json")
        self.assertEqual(pack["monthly"], MONTHLY)  # 配置 POST 前 1886 行、POST 后 0 行的回归点
        self.assertEqual(pack["salesProductAliases"].get("PSI 原文 Pura"), "Pura 90s Pro")
        self.assertEqual(pack["dims"]["product"] and len(pack["dims"]["product"]), 4)  # 确实重派生了（4 个 SKU）
        # 载体同在：此后 server.py --rebuild / 文件夹重派生仍有段可继承
        carrier = self.get_json("last-import.json")
        self.assertEqual(carrier["monthly"], MONTHLY)
        self.assertEqual(carrier["salesProductAliases"], ALIASES)

    def test_rederive_without_last_import_keeps_previous_pack_segments(self):
        write_csv(self.path("offers.csv"), OFFERS_ROWS)
        self.put_json("config.json", {})
        # 旧部署包形态：只预置派生包、没有 98MB 上传包
        self.put_json("latest-pack.json", self.v2_pack(MONTHLY, ALIASES))

        status, body = self.json_call("POST", "/api/rederive", None)
        self.assertEqual((status, body.get("ok")), (200, True))

        pack = self.get_json("latest-pack.json")
        self.assertEqual(pack["monthly"], MONTHLY)
        self.assertEqual(pack["salesProductAliases"], ALIASES)
        carrier = self.get_json("last-import.json")
        self.assertEqual((carrier["monthly"], carrier["salesProductAliases"]), (MONTHLY, ALIASES))

    def test_input_pack_segments_win_over_previous_pack(self):
        """入参包自带非空段时优先用入参（上一版包只兜底）"""
        write_csv(self.path("offers.csv"), OFFERS_ROWS)
        self.put_json("config.json", {})
        own_monthly = MONTHLY[:1]
        self.put_json("last-import.json", self.raw_pack(own_monthly, ALIASES))
        self.put_json("latest-pack.json", self.v2_pack(MONTHLY, {"旧别名": "旧型号"}))

        status, _ = self.json_call("POST", "/api/rederive", None)
        self.assertEqual(status, 200)

        pack = self.get_json("latest-pack.json")
        self.assertEqual(pack["monthly"], own_monthly)
        self.assertEqual(pack["salesProductAliases"], ALIASES)

    def test_config_post_without_last_import_falls_back_to_previous_pack(self):
        write_csv(self.path("offers.csv"), OFFERS_ROWS)
        self.put_json("config.json", {})
        self.put_json("latest-pack.json", self.v2_pack(MONTHLY, ALIASES))

        status, body = self.json_call("POST", "/api/config", {})
        self.assertEqual((status, body.get("rederived")), (200, True))

        pack = self.get_json("latest-pack.json")
        self.assertEqual((pack["monthly"], pack["salesProductAliases"]), (MONTHLY, ALIASES))


SALES_HEADERS = ["country", "product", "product_sku", "category1", "category2", "category3", "period_id", "psi_type", "qty"]
SALES_ROWS = [["AE", "AirPods 4", "", "", "", "", "202644", "simulated", "30"],
              ["AE", "FreeClip 2", "", "", "", "", "202644", "simulated", "12"]]

# reset 会清掉的服务器文件（server.py 的删除清单；config.json 不在其中）
RESET_SOURCES = ["last-import.json", "latest-pack.json", "offers.csv", "sales.csv", "config_tables.xlsx"]


class ResetBackupTest(ServerCase):
    """P1-10（2026-11-29 审计修复）：服务模式「还原内置数据」动的是服务器源数据与权威配置表的
    唯一副本——删除前必须先移进 data/backup-reset-<时间戳>/，并把清单如实回给前端"""

    def seed(self):
        """现网部署的数据形态：可编辑源 + 配置表 + 上传包 + 派生包 + SQLite"""
        write_csv(self.path("offers.csv"), OFFERS_ROWS)
        import csv
        with open(self.path("sales.csv"), "w", encoding="utf-8-sig", newline="") as f:
            writer = csv.writer(f)
            writer.writerow(SALES_HEADERS)
            writer.writerows(SALES_ROWS)
        self.put_json("config.json", {"seriesRules": []})
        self.put_json("last-import.json", self.raw_pack(MONTHLY, ALIASES))
        shutil.copy(os.path.join(PRICLENS, "server", "config_tables.template.xlsx"), self.path("config_tables.xlsx"))
        info = self.wait_idle()  # 启动首拍把 data/ 构建成包 + 落库
        self.assertTrue(info["hasPack"])
        self.assertTrue(info["editableFolder"])

    def db_counts(self):
        sys.path.insert(0, os.path.join(PRICLENS, "server"))
        import ingest_pack
        conn = sqlite3.connect(self.path("pricelens.db"))
        try:
            return {t: conn.execute("SELECT COUNT(*) FROM %s" % t).fetchone()[0] for t in ingest_pack.TABLES}
        finally:
            conn.close()

    def test_reset_moves_sources_into_backup_dir_and_reports_them(self):
        self.seed()
        self.assertGreater(sum(self.db_counts().values()), 0)  # 派生库里确实有数据

        status, body = self.json_call("POST", "/api/datapack/reset", None)

        self.assertEqual(status, 200)
        self.assertTrue(body.get("ok"), body)
        for name in RESET_SOURCES:
            self.assertFalse(os.path.exists(self.path(name)), "%s 仍在 data/ 下" % name)  # 还原的本意：离开 data/
        # 失败点（310ea44）：逐个 os.remove、无备份——整个部署目录里再无副本 = 不可逆删除
        copies = {name: sum(1 for root, _, files in os.walk(self.deploy) if name in files) for name in RESET_SOURCES}
        self.assertEqual(copies, {name: 1 for name in RESET_SOURCES}, "reset 后这些文件必须各留一份备份副本")
        backup_dir = body.get("backupDir")
        self.assertTrue(backup_dir and os.path.basename(backup_dir).startswith("backup-reset-"), body)
        self.assertEqual(os.path.dirname(os.path.realpath(backup_dir)), os.path.realpath(self.data))  # data/ 之下
        self.assertEqual(sorted(body.get("removed") or []), sorted(RESET_SOURCES))
        for name in RESET_SOURCES:
            self.assertTrue(os.path.exists(os.path.join(backup_dir, name)), "%s 不在备份目录里" % name)
        with open(os.path.join(backup_dir, "last-import.json"), encoding="utf-8") as f:
            self.assertEqual(json.load(f)["monthly"], MONTHLY)  # 备份的是完整原件（月度数据仍在）
        self.assertTrue(os.path.exists(self.path("config.json")))  # 不在删除清单里：一直保留
        # SQLite 清空照旧（可由源文件重建）
        self.assertEqual(sum(self.db_counts().values()), 0)
        info = self.ping()
        self.assertEqual((info["editableFolder"], info["hasPack"]), (False, False))

    def test_reset_also_backs_up_legacy_json_sources(self):
        write_csv(self.path("offers.csv"), OFFERS_ROWS)
        self.put_json("offers.json", [{"junk": 1}])
        self.put_json("sales.json", [{"junk": 1}])
        self.put_json("config.json", {})
        self.wait_idle()

        status, body = self.json_call("POST", "/api/datapack/reset", None)

        self.assertEqual(status, 200)
        # 启动首拍已按 offers.csv 生成派生包——它同样在移走清单里
        self.assertEqual(sorted(body.get("removed") or []), ["latest-pack.json", "offers.csv", "offers.json", "sales.json"])
        for name in ("latest-pack.json", "offers.csv", "offers.json", "sales.json"):
            self.assertFalse(os.path.exists(self.path(name)))
            self.assertTrue(os.path.exists(os.path.join(body["backupDir"], name)))

    def test_reset_with_nothing_to_remove_makes_no_backup_dir(self):
        write_csv(self.path("offers.csv"), OFFERS_ROWS)
        self.wait_idle()
        self.assertEqual(self.json_call("POST", "/api/datapack/reset", None)[0], 200)
        backups = sorted(n for n in os.listdir(self.data) if n.startswith("backup-reset-"))
        self.assertEqual(len(backups), 1)  # 第一次还原留下的备份

        status, body = self.json_call("POST", "/api/datapack/reset", None)  # data/ 已空：第二次还原

        self.assertEqual((status, body), (200, {"ok": True, "backupDir": None, "removed": []}))
        self.assertEqual(sorted(n for n in os.listdir(self.data) if n.startswith("backup-reset-")), backups)


class RebuildErrorVisibilityTest(ServerCase):
    """P2-35（2026-11-29 审计修复，server.py 部分）：后台重建失败不能只在服务器窗口打一行栈——
    页面会无提示地停在旧数据；/api/ping 必须如实暴露失败原因"""

    def test_failed_background_rebuild_is_exposed_in_ping_and_old_pack_kept(self):
        write_csv(self.path("offers.csv"), OFFERS_ROWS)
        self.put_json("config.json", {})
        self.assertIsNone(self.wait_idle().get("lastRebuildError"))  # 成功的重建不留错误
        good = self.get_json("latest-pack.json")

        write_csv(self.path("offers.csv"), [])  # 编辑坏档：offers.csv 被清到只剩表头
        self.ping()  # 任何 API 请求发现文件夹变脏 → 踢起后台重建

        info = self.wait_idle()
        self.assertTrue(info["hasPack"])  # 保旧包：旧数据继续服务
        self.assertIsInstance(info.get("lastRebuildError"), str, info)  # 310ea44：没有这个字段，失败被吞
        self.assertIn("offers", info["lastRebuildError"])
        self.assertEqual(self.get_json("latest-pack.json"), good)
        self.assertEqual(self.call("GET", "/api/pack")[0], 200)

        # 修好文件后源再变 → 重建成功 → 错误标志清掉，包已是新的
        write_csv(self.path("offers.csv"), OFFERS_ROWS)
        self.ping()
        info = self.wait_idle()
        self.assertIsNone(info.get("lastRebuildError"), info)
        self.assertNotEqual(self.get_json("latest-pack.json"), good)


EVIL = "https://evil.example"


class WriteOriginCheckTest(ServerCase):
    """P2-5（2026-11-29 审计修复，安全）：本机服务器的写接口只接受同源 / 本机来源——
    任意网页不能借用户浏览器跨站调用（删数据、改配置、把 Agent 服务商地址改成外部地址）"""

    def seed(self):
        write_csv(self.path("offers.csv"), OFFERS_ROWS)
        self.put_json("config.json", {"seriesRules": []})
        self.put_json("last-import.json", self.raw_pack(MONTHLY, ALIASES))
        self.wait_idle()

    def server_files(self):
        """服务器数据文件的名字 → 字节内容（断言「一个字节都没动」；已不存在的文件不列）"""
        out = {}
        for name in ("offers.csv", "last-import.json", "latest-pack.json", "config.json"):
            if os.path.exists(self.path(name)):
                with open(self.path(name), "rb") as f:
                    out[name] = f.read()
        return out

    def test_cross_site_reset_is_rejected_and_touches_nothing(self):
        self.seed()
        before = self.server_files()
        # 主线现网实测的形态：外域 Origin + text/plain + 空 body 不触发预检，
        # 310ea44 上直达处理函数、返回 200 {"ok": true}，服务器源数据被删光
        status, body = self.json_call("POST", "/api/datapack/reset", "",
                                      {"Origin": EVIL, "Content-Type": "text/plain"})
        self.assertEqual(status, 403, body)
        self.assertIn("error", body)
        self.assertEqual(self.server_files(), before)  # 服务器数据一个字节都没动
        # 同源照常：本机页面的「还原内置数据」不受影响
        self.assertEqual(self.json_call("POST", "/api/datapack/reset", None)[0], 200)
        self.assertEqual(sorted(self.server_files()), ["config.json"])

    def test_every_write_route_rejects_cross_site_origin(self):
        self.seed()
        config_before = self.get_json("config.json")
        agent_body = {"provider": "custom", "enabled": True, "model": "m-a", "baseUrl": "http://evil.example/v1", "apiKey": "k"}
        routes = [
            ("/api/datapack/reset", None), ("/api/config", {"tierLadders": {"phone": [1]}}),
            ("/api/datapack", self.raw_pack([], {})), ("/api/rederive", None),
            ("/api/agent/providers", agent_body), ("/api/agent/active", {"provider": "custom", "model": "m-a"}),
            ("/api/agent/models", {"provider": "custom"}), ("/api/agent/test", {"provider": "custom", "model": "m-a"}),
        ]
        for path, payload in routes:
            status, body = self.json_call("POST", path, payload, {"Origin": EVIL})
            self.assertEqual((status, "error" in body), (403, True), path)  # 拒在处理函数之前
        self.assertEqual(self.get_json("config.json"), config_before)  # 配置没被跨站改写
        _, providers = self.json_call("GET", "/api/agent/providers")
        self.assertEqual(providers["providers"], {})  # 服务商地址没被改成外部地址
        self.assertEqual(len(self.server_files()), 4)

    def test_sec_fetch_site_cross_site_is_rejected_even_without_origin(self):
        self.seed()
        config_before = self.get_json("config.json")
        status, _ = self.json_call("POST", "/api/config", {"tierLadders": {"phone": [1]}}, {"Sec-Fetch-Site": "cross-site"})
        self.assertEqual(status, 403)
        self.assertEqual(self.get_json("config.json"), config_before)

    def test_null_and_lookalike_origins_are_rejected(self):
        self.seed()
        for origin in ("null", "http://127.0.0.1.evil.example", "http://evil.example:8321", "https://localhost.evil.example"):
            status, _ = self.json_call("POST", "/api/config", {"tierLadders": {"phone": [1]}}, {"Origin": origin})
            self.assertEqual(status, 403, origin)

    def test_loopback_origin_no_origin_and_same_origin_pass(self):
        self.seed()
        cases = [
            ("http://localhost:5173", "Vite dev 代理（页面 Origin 是 localhost:517x）"),
            ("http://127.0.0.1:%d" % self.port, "同源（本机页面）"),
            ("http://localhost:%d" % self.port, "同源（本机页面，localhost 形态）"),
            ("http://[::1]:%d" % self.port, "IPv6 回环"),
            (None, "不带 Origin（curl / 本机脚本 / 计划任务）"),
        ]
        for n, (origin, why) in enumerate(cases):
            ladders = {"phone": [n]}
            status, body = self.json_call("POST", "/api/config", {"tierLadders": ladders}, {"Origin": origin} if origin else None)
            self.assertEqual((status, body.get("rederived")), (200, True), why)
            self.assertEqual(self.get_json("config.json")["tierLadders"], ladders, why)
        # 非回环主机，但 Origin 与本请求的 Host 同主机同端口（比如用 hosts 别名打开本机页面）= 同源
        alias = "other.local:%d" % self.port
        status, body = self.json_call("POST", "/api/config", {"tierLadders": {"phone": [9]}}, {"Origin": "http://" + alias, "Host": alias})
        self.assertEqual((status, body.get("rederived")), (200, True))
        # 同一主机、端口不同（或只有 Host 是别名而 Origin 不是）≠ 同源
        for headers in ({"Origin": "http://other.local:9999", "Host": alias}, {"Origin": "http://evil.example:%d" % self.port, "Host": alias}):
            self.assertEqual(self.json_call("POST", "/api/config", {"tierLadders": {"phone": [10]}}, headers)[0], 403, headers)
        self.assertEqual(self.get_json("config.json")["tierLadders"], {"phone": [9]})

    def test_reads_are_not_affected(self):
        self.seed()
        for path in ("/api/ping", "/api/config", "/api/pack", "/api/agent/providers"):
            status, _ = self.call("GET", path, None, {"Origin": EVIL, "Sec-Fetch-Site": "cross-site"})
            self.assertEqual(status, 200, path)


if __name__ == "__main__":
    unittest.main()
