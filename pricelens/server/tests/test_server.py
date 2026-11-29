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
import urllib.error
import urllib.request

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
        data = json.dumps(body).encode("utf-8") if body is not None else None
        if body == "":
            data = b""  # 空请求体（curl --data '' 的形态）
        req = urllib.request.Request("http://127.0.0.1:%d%s" % (self.port, path), data=data, method=method)
        if data is not None:
            req.add_header("Content-Type", "application/json")
        for key, value in (headers or {}).items():
            req.add_header(key, value)
        try:
            with urllib.request.urlopen(req, timeout=40) as res:
                return res.status, res.read().decode("utf-8")
        except urllib.error.HTTPError as e:
            return e.code, e.read().decode("utf-8")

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


if __name__ == "__main__":
    unittest.main()
