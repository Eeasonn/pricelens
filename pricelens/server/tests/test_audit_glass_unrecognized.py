#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""独立评审 m19（2026-11-30）：匹配表里不认识的非空玻璃值不该静默当成普通玻璃。

P2-36 把玻璃类型做成三态时，_cat3_key 把「不认识的非空值」也归成 Normal：匹配表行写了错别字
或新叫法，会被当成普通玻璃挂到普通玻璃 SKU 上，没有任何提示——这正是 P2-36 要修的那类错
（此前 Nano 不认识 → 当 Normal → 挂错）。三态引入之前，这类值按原文做键、永远对不上。

契约：认识的值归一成三态规范值；空 = 未声明；不认识的非空值保留原文做键（对不上任何 offer /
PSI 解析值 = 不挂接），并计入诊断 glassUnrecognized / glassUnrecognizedValues 供待处理清单用。
从规格串解析（cat3_of_spec）的「没写标记 = 普通玻璃」语义不变。

运行：cd pricelens && python3 -X utf8 -m unittest discover -s server/tests
"""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import ingest_pack as ip  # noqa: E402
import psi_linkage as pl  # noqa: E402


def mr(cat3, mid="own-huawei-matepad-pro-13", active=1):
    return {"country": "SA", "category": "平板", "brand": "HUAWEI", "model": "MatePad Pro 13.2",
            "series": "MatePad", "category1": "12+512 GB", "category2": "13.2\"", "category3": cat3,
            "category4": "", "info": "", "psi_product": "", "product_sku": "", "is_active": active,
            "model_id": mid, "sku_id": mid + "__x", "source": "xlsx", "match_status": "matched"}


def psi(sku, qty=50):
    return {"region": "", "country_raw": "", "cc": "SA", "product": "MatePad Pro 13.2", "product_sku": sku,
            "category1": "", "category2": "", "category3": "", "period_id": "202640",
            "psi_type": "Sell Out", "qty": qty}


class T01Keys(unittest.TestCase):
    def test_spec_parsing_semantics_unchanged(self):
        self.assertEqual(pl.cat3_of_spec('13.2" 12+512 GB'), "Normal")
        self.assertEqual(pl.cat3_of_spec('13.2" 12+512 GB 柔光版'), "PaperMatte")
        self.assertEqual(pl.cat3_of_spec('13.2" 12+512 GB Nano-Texture Glass'), "Nano")

    def test_declared_known_values_normalise(self):
        k = lambda c3: pl.cat_key("tablet", "12+512 GB", '13.2"', c3)   # noqa: E731
        self.assertEqual(k("")[2], "")                     # 未声明
        self.assertEqual(k("Normal")[2], "Normal")
        self.assertEqual(k("纳米玻璃")[2], "Nano")
        self.assertEqual(k("PaperMatte")[2], "PaperMatte")

    def test_declared_unknown_value_is_its_own_key(self):
        key = pl.cat_key("tablet", "12+512 GB", '13.2"', "钢化玻璃")[2]
        self.assertNotIn(key, ("", "Normal", "PaperMatte", "Nano"), "不认识的值不得被当成普通玻璃")


class T02Linkage(unittest.TestCase):
    def test_unknown_declared_glass_does_not_attach(self):
        rows = [psi("MatePad Pro 13.2 12GB+512GB 黑色", qty=50)]
        match = [mr("钢化玻璃")]
        sku_rows = pl.build_map_psi_sku(rows, match, None)
        facts, diag = pl.derive_fact_sales(rows, sku_rows, match)
        self.assertEqual(sum(f["qty"] for f in facts if f["match_status"] == "matched"), 0)
        self.assertEqual(diag.get("glassUnrecognized", 0), 1)
        self.assertEqual(diag.get("glassUnrecognizedValues"), ["钢化玻璃"])

    def test_no_unknown_values_no_diag_noise(self):
        rows = [psi("MatePad Pro 13.2 12GB+512GB 黑色", qty=50)]
        match = [mr("Normal")]
        sku_rows = pl.build_map_psi_sku(rows, match, None)
        facts, diag = pl.derive_fact_sales(rows, sku_rows, match)
        self.assertEqual(sum(f["qty"] for f in facts if f["match_status"] == "matched"), 50)
        self.assertEqual(diag.get("glassUnrecognized", 0), 0)
        self.assertEqual(diag.get("glassUnrecognizedValues"), [])


class T03Hook(unittest.TestCase):
    def test_human_row_with_unknown_glass_stays_unhooked(self):
        offers = [{"country": "SA", "category": "平板", "brand": "HUAWEI", "model": "MatePad Pro 13.2",
                   "orig_model": "", "color_size": '13.2" 12+512 GB', "info": "Black", "tech_date": "202640",
                   "currency": "USD", "exchange_rate": 1.0, "platform_selling_price_local": 1200,
                   "platform_rrp_local": 1299, "platform": "DNS", "store_type": "3P", "shop_name": "DNS",
                   "shop_name_new": "DNS", "url": "https://example.test/a"}]
        built = ip.build_from_offers(offers, {"regionBase": None})
        inv = ip._offer_inventory(built)
        xlsx = [{"country": "SA", "category": "平板", "brand": "HUAWEI", "model": "MatePad Pro 13.2",
                 "orig_brand": "", "orig_model": "", "color_size": '13.2" 12+512 GB', "series": "MatePad",
                 "category1": "12+512 GB", "category2": '13.2"', "category3": "钢化玻璃", "category4": "",
                 "info": "Black", "psi_product": "", "product_sku": "", "is_active": 1,
                 "model_id": "own-huawei-matepad-pro-13", "sku_id": inv[0]["sku_id"], "source": "xlsx",
                 "match_status": "matched", "updated_at": "", "maintainer": ""}]
        rows = ip.build_map_product(xlsx, inv)
        human = [r for r in rows if r.get("source") == "xlsx"][0]
        self.assertEqual(human["match_status"], "unhooked_glass")
        self.assertEqual(human["sku_id"], "")


if __name__ == "__main__":
    unittest.main()
