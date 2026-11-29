#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""审计修复（2026-11-29 审计修复 P2-39）：PSI 关联在规则分支不解析 PC / IoT 的配置串，
我司 MateBook 销量全部 ambiguous。

7 列 PSI 导出走规则分支（没有源配置列），category1 留空；而匹配表 PC 行的 category1 是整条
规格原文（"i5-13420H | RAM:16 | STO:512"）——want 为空、池里有两个以上配置就判 ambiguous。
现网我司未分配：MateBook D16 87 行、MateBook 14 58 行、D14 29 行；竞品 PC 667 行同因。
源列分支早已是「category1 = 整条规格串」，规则分支与之对齐。

运行：cd pricelens && python3 -X utf8 -m unittest discover -s server/tests
"""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import ingest_pack as ip  # noqa: E402
import psi_linkage as pl  # noqa: E402


def mr(cc, model, mid, cat, c1, brand="HUAWEI", c2="", c3=""):
    return {"country": cc, "category": cat, "brand": brand, "model": model, "series": "MateBook",
            "category1": c1, "category2": c2, "category3": c3, "category4": "", "info": "",
            "psi_product": "", "product_sku": "", "is_active": 1, "model_id": mid, "source": "xlsx"}


def psi(cc, product, sku, qty=100, psi_type="Sell Out"):
    return {"region": "", "country_raw": "", "cc": cc, "product": product, "product_sku": sku,
            "category1": "", "category2": "", "category3": "", "period_id": "202640",
            "psi_type": psi_type, "qty": qty}


SPEC_16 = "i5-13420H | RAM:16 | STO:512"
SPEC_8 = "i5-13420H | RAM:8 | STO:512"


class T01Parse(unittest.TestCase):
    def test_pc_rule_branch_puts_spec_string_in_category1(self):
        out = pl.parse_psi_config("pc", "MateBook D16", SPEC_16)
        self.assertEqual(out["category1"], SPEC_16)
        self.assertEqual(out["parse_source"], "rule")

    def test_pc_source_branch_unchanged(self):
        out = pl.parse_psi_config("pc", "MateBook D16", SPEC_16, src_cat1=SPEC_16)
        self.assertEqual(out["category1"], SPEC_16)
        self.assertEqual(out["parse_source"], "source")

    def test_iot_rule_branch_same(self):
        out = pl.parse_psi_config("iot", "AX3", "AX3000 | 双频")
        self.assertEqual(out["category1"], "AX3000 | 双频")

    def test_audio_still_puts_extra_in_info_only(self):
        out = pl.parse_psi_config("audio", "FreeBuds Pro 5", "FreeBuds Pro 5 星空蓝")
        self.assertEqual(out["category1"], "")
        self.assertIn("星空蓝", out["info"])

    def test_body_identical_to_model_name_yields_empty_category1(self):
        # SKU 串就是型号名、没有配置信息：category1 为空（型号级），不把型号名当配置
        out = pl.parse_psi_config("pc", "MateBook D16", "MateBook D16")
        self.assertEqual(out["category1"], "")


class T02Linkage(unittest.TestCase):
    MATCH = [
        mr("MX", "MateBook D16", "own-huawei-matebook-d16", "PC", SPEC_16),
        mr("MX", "MateBook D16", "own-huawei-matebook-d16", "PC", SPEC_8),
    ]

    def test_pc_sales_now_match_the_right_config(self):
        rows = [psi("MX", "MateBook D16", SPEC_16, qty=120)]
        sku_rows = pl.build_map_psi_sku(rows, self.MATCH, None)
        facts, diag = pl.derive_fact_sales(rows, sku_rows, self.MATCH)
        matched = [f for f in facts if f["match_status"] == "matched"]
        self.assertEqual(sum(f["qty"] for f in matched), 120)
        self.assertTrue(all(f["category1"] == SPEC_16 for f in matched))

    def test_spec_not_in_match_table_stays_unassigned_not_guessed(self):
        rows = [psi("MX", "MateBook D16", "i9-13900H | RAM:32 | STO:1024", qty=50)]
        sku_rows = pl.build_map_psi_sku(rows, self.MATCH, None)
        facts, diag = pl.derive_fact_sales(rows, sku_rows, self.MATCH)
        self.assertEqual(sum(f["qty"] for f in facts if f["match_status"] == "matched"), 0)


if __name__ == "__main__":
    unittest.main()
