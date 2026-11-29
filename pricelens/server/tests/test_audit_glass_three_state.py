#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""审计修复（2026-11-29 审计修复 P2-36）：匹配表挂接只认 PaperMatte / Normal 两态，
第三态「纳米玻璃」（Nano-Texture Glass）的人工行回落挂到错 SKU。

cat3_of_spec 只认柔光标记，Nano-Texture Glass 一律算 Normal；xlsx 的 category3=纳米玻璃 行过不了
_same_matte，被 `or hits` 兜底放行，再取首个同存储同尺寸候选。iPad Pro M5 11"/13" ×
WiFi/Cellular 的 16+1TB 四对 SKU，两态人工行全落到同一个 SKU 上：普通玻璃 iPad 被标成
纳米玻璃版，用户选「纳米玻璃」拿到的是普通版价格线。现网 category3=纳米玻璃 的 84 行人工行
全挂在引擎识别为 Normal 的 SKU 上。

运行：cd pricelens && python3 -X utf8 -m unittest discover -s server/tests
"""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import ingest_pack as ip  # noqa: E402
import psi_linkage as pl  # noqa: E402


class T01Cat3ThreeState(unittest.TestCase):
    def test_spec_strings_map_to_three_states(self):
        self.assertEqual(pl.cat3_of_spec('13" 16+1 TB PaperMatte'), "PaperMatte")
        self.assertEqual(pl.cat3_of_spec('13" 16+1 TB 柔光版'), "PaperMatte")
        self.assertEqual(pl.cat3_of_spec('13" 16+1 TB'), "Normal")
        self.assertEqual(pl.cat3_of_spec('13" 16+1 TB Nano-Texture Glass'), "Nano")
        self.assertEqual(pl.cat3_of_spec('13" 16+1 TB 纳米玻璃'), "Nano")
        self.assertEqual(pl.cat3_of_spec('11" 16+1 TB nano texture'), "Nano")

    def test_cat_key_keeps_nano_distinct(self):
        k = lambda c3: pl.cat_key("tablet", "16+1 TB", '13"', c3)
        self.assertEqual(k("纳米玻璃"), k("Nano-Texture Glass"))     # 两种写法同键
        self.assertNotEqual(k("纳米玻璃"), k("Normal"))
        self.assertNotEqual(k("纳米玻璃"), k("PaperMatte"))


def prod(mid, sku, spec, cat3):
    return {"sku_id": sku, "model_id": mid, "model_name": "iPad Pro M5", "brand": "APPLE",
            "series": "iPad", "romram": spec, "color": "Black", "industry": "tablet",
            "is_own": False, "countries": ["SA"], "cat1": "16+1 TB", "cat2": '13"', "cat3": cat3}


def xrow(cat3, sku, spec, info="Black"):
    return {"country": "SA", "category": "平板", "brand": "APPLE", "model": "iPad Pro M5",
            "orig_brand": "", "orig_model": "", "color_size": spec, "series": "iPad",
            "category1": "16+1 TB", "category2": '13"', "category3": cat3, "category4": "",
            "info": info, "psi_product": "", "product_sku": "", "is_active": 1,
            "model_id": "cmp-apple-ipad-pro-m5", "sku_id": sku, "source": "xlsx",
            "match_status": "matched", "updated_at": "", "maintainer": ""}


SPEC_N = '13" 16+1 TB'
SPEC_NANO = '13" 16+1 TB Nano-Texture Glass'


class T02HookThreeState(unittest.TestCase):
    OFFERS = [
        {"country": "SA", "category": "平板", "brand": "APPLE", "model": "iPad Pro M5", "orig_model": "",
         "color_size": SPEC_N, "info": "Black", "tech_date": "202640", "currency": "USD", "exchange_rate": 1.0,
         "platform_selling_price_local": 1900, "platform_rrp_local": 1999,
         "platform": "DNS", "store_type": "3P", "shop_name": "DNS", "shop_name_new": "DNS", "url": "https://example.test/a"},
        {"country": "SA", "category": "平板", "brand": "APPLE", "model": "iPad Pro M5", "orig_model": "",
         "color_size": SPEC_NANO, "info": "Black", "tech_date": "202640", "currency": "USD", "exchange_rate": 1.0,
         "platform_selling_price_local": 2300, "platform_rrp_local": 2499,
         "platform": "DNS", "store_type": "3P", "shop_name": "DNS", "shop_name_new": "DNS", "url": "https://example.test/b"},
    ]

    def _rows(self):
        built = ip.build_from_offers(self.OFFERS, {"regionBase": None})
        inv = ip._offer_inventory(built)
        by_spec = {r["color_size"]: r for r in inv}
        xlsx = [xrow("Normal", by_spec[SPEC_N]["sku_id"], SPEC_N), xrow("纳米玻璃", by_spec[SPEC_NANO]["sku_id"], SPEC_NANO)]
        return ip.build_map_product(xlsx, inv), by_spec

    def test_nano_row_hooks_to_nano_sku_and_normal_to_normal(self):
        rows, by_spec = self._rows()
        nano = [r for r in rows if r.get("source") == "xlsx" and r.get("category3") == "纳米玻璃"]
        norm = [r for r in rows if r.get("source") == "xlsx" and r.get("category3") == "Normal"]
        self.assertEqual(len(nano), 1)
        self.assertEqual(len(norm), 1)
        self.assertEqual(nano[0]["sku_id"], by_spec[SPEC_NANO]["sku_id"])
        self.assertEqual(norm[0]["sku_id"], by_spec[SPEC_N]["sku_id"])
        self.assertEqual(nano[0]["match_status"], "matched")

    def test_unhookable_glass_row_does_not_fall_back(self):
        # 人工行要「纳米玻璃」，但 offer 侧只有普通玻璃：保持未挂接并计数，不回落到普通 SKU
        built = ip.build_from_offers([self.OFFERS[0]], {"regionBase": None})
        inv = ip._offer_inventory(built)
        sku = inv[0]["sku_id"]
        rows = ip.build_map_product([xrow("纳米玻璃", sku, SPEC_N)], inv)
        self.assertEqual(rows[0]["match_status"], "unhooked_glass")
        self.assertIsNone(rows[0].get("auto_sku") or None, "不应回落挂到普通玻璃 SKU")


if __name__ == "__main__":
    unittest.main()
