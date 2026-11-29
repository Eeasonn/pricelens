#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""独立评审 m5（2026-11-30）：配置表读取失败要进诊断，不能只打进服务器窗口。

审计 P2-41 的原话是「异常落日志并进 diag」。第一版只做到了 stderr：read_config_tables 仍返回
None，调用方分不清「没有文件」（正常回退）和「读坏了」（匹配表 / 上一代配置静默失效）。

契约：文件在但读不了 → 派生照常回退 config.json（不阻断），diag.configTablesError 带「哪本表、
什么错」；没有这个文件 → 一切照旧，诊断里没有这个键。

运行：cd pricelens && python3 -X utf8 -m unittest discover -s server/tests
"""
import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import ingest_pack as ip  # noqa: E402
from test_server import OFFERS_ROWS, ServerCase, write_csv  # noqa: E402


class T01ReadConfigTablesErrors(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp(prefix="pricelens-cfg-tables-")
        self.addCleanup(lambda: __import__("shutil").rmtree(self.dir, ignore_errors=True))

    def test_missing_file_is_not_an_error(self):
        errors = []
        self.assertIsNone(ip.read_config_tables(os.path.join(self.dir, "config_tables.xlsx"), errors))
        self.assertEqual(errors, [])

    def test_broken_file_reports_which_table_and_what(self):
        path = os.path.join(self.dir, "config_tables.xlsx")
        with open(path, "wb") as f:
            f.write(b"this is not a zip")   # Excel 占用 / 另存坏档的形态：不是合法的 xlsx
        errors = []
        self.assertIsNone(ip.read_config_tables(path, errors))
        self.assertEqual(len(errors), 1)
        self.assertIn("config_tables.xlsx", errors[0])
        self.assertIn("读取失败", errors[0])

    def test_without_collector_behaviour_is_unchanged(self):
        path = os.path.join(self.dir, "config_tables.xlsx")
        with open(path, "wb") as f:
            f.write(b"nope")
        self.assertIsNone(ip.read_config_tables(path))   # 不传收集器：照旧返回 None，不抛


class T02DiagCarriesTheError(ServerCase):
    def test_rederive_diag_reports_broken_config_table_and_falls_back(self):
        write_csv(self.path("offers.csv"), OFFERS_ROWS)
        self.put_json("config.json", {})
        with open(self.path("config_tables.xlsx"), "wb") as f:
            f.write(b"this is not a zip")
        self.wait_idle()
        # 回退不阻断：包照常派生、照常服务
        self.assertEqual(self.call("GET", "/api/pack")[0], 200)
        status, body = self.json_call("POST", "/api/rederive", body={})
        self.assertEqual(status, 200, body)
        self.assertIn("config_tables.xlsx", (body.get("diag") or {}).get("configTablesError", ""))

    def test_no_config_table_no_error_key(self):
        write_csv(self.path("offers.csv"), OFFERS_ROWS)
        self.put_json("config.json", {})
        self.wait_idle()
        _status, body = self.json_call("POST", "/api/rederive", body={})
        self.assertNotIn("configTablesError", (body.get("diag") or {}))


if __name__ == "__main__":
    unittest.main()
