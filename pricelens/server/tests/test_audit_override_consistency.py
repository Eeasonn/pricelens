#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""审计修复（2026-11-29 审计修复 P2-37、P2-43）：人工匹配表修订没有按型号整体生效。

P2-37：series / brand / model_name 只写给被人工行挂接的 SKU，未被挂接的 SKU（auto 行）保留
  引擎值。前端按 model_id 取首个 SKU 的系列 → 同一型号在不同 SKU 上系列不一致时，分列被
  拆成两列（Watch GT 6 Pro 的 46mm__black 是「WATCH GT」、其余是「WATCH GT 系列」）。
  现网同 model_id 内 series 不一致的型号 63 / 570（我司 5 个）。
P2-43：fact_price.brand 取事实行原始品牌，而 series / romram / color 取覆盖后的 SKU 字典——
  同一行两种口径。现网 50 个 SKU 的 map_product.brand 与 fact_price.brand 不同（Realme
  16 Pro+ 在 PL：页面和 map_product 是 OPPO，fact_price 是 XIAOMI）。

运行：cd pricelens && python3 -X utf8 -m unittest discover -s server/tests
"""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import ingest_pack as ip  # noqa: E402


def prod(sku, mid, name, brand, series, romram="—", color="Black"):
    return {"sku_id": sku, "model_id": mid, "model_name": name, "brand": brand, "series": series,
            "romram": romram, "color": color, "industry": "穿戴", "is_own": False,
            "countries": ["PL"], "cat1": "", "cat2": "", "cat3": ""}


def mrow(mid, sku, brand, model, series, color_size="", info="", cat1=""):
    return {"country": "PL", "category": "穿戴", "brand": brand, "model": model, "series": series,
            "category1": cat1, "category2": "", "category3": "", "category4": "", "color_size": color_size,
            "info": info, "psi_product": "", "product_sku": "", "is_active": 1,
            "model_id": mid, "sku_id": sku, "source": "xlsx"}


class T01SeriesPerModel(unittest.TestCase):
    def _built(self):
        return {"dims": {"product": [
            prod("cmp-huawei-watchgt6pro__46mm__black", "cmp-watch-gt-6-pro", "Watch GT 6 Pro", "HUAWEI", "WATCH GT", "46mm"),
            prod("cmp-huawei-watchgt6pro__42mm__black", "cmp-watch-gt-6-pro", "Watch GT 6 Pro", "HUAWEI", "WATCH GT 系列", "42mm"),
            prod("cmp-huawei-watchgt6pro__42mm__gold", "cmp-watch-gt-6-pro", "Watch GT 6 Pro", "HUAWEI", "WATCH GT 系列", "42mm", "Gold"),
        ]}, "diag": {}}

    def test_unhooked_sku_inherits_model_level_series(self):
        built = self._built()
        # 人工行只挂接了 42mm 两个 SKU；46mm 没有
        rows = [mrow("cmp-watch-gt-6-pro", "cmp-huawei-watchgt6pro__42mm__black", "HUAWEI", "Watch GT 6 Pro", "WATCH GT 系列", "42mm", "Black", "42mm"),
                mrow("cmp-watch-gt-6-pro", "cmp-huawei-watchgt6pro__42mm__gold", "HUAWEI", "Watch GT 6 Pro", "WATCH GT 系列", "42mm", "Gold", "42mm")]
        ip.apply_human_overrides(built, rows)
        series = {p["series"] for p in built["dims"]["product"]}
        self.assertEqual(series, {"WATCH GT 系列"}, "同 model_id 的 series 必须唯一")

    def test_conflicting_manual_series_reported_in_diag(self):
        built = self._built()
        rows = [mrow("cmp-watch-gt-6-pro", "cmp-huawei-watchgt6pro__42mm__black", "HUAWEI", "Watch GT 6 Pro", "A 系列", "42mm", "Black", "42mm"),
                mrow("cmp-watch-gt-6-pro", "cmp-huawei-watchgt6pro__42mm__gold", "HUAWEI", "Watch GT 6 Pro", "B 系列", "42mm", "Gold", "42mm"),
                mrow("cmp-watch-gt-6-pro", "cmp-huawei-watchgt6pro__46mm__black", "HUAWEI", "Watch GT 6 Pro", "A 系列", "46mm", "Black", "46mm")]
        ip.apply_human_overrides(built, rows)
        # 人工行内部自相矛盾：取众数（A 系列，2 票），并在 diag 里报出冲突型号数
        self.assertEqual({p["series"] for p in built["dims"]["product"]}, {"A 系列"})
        self.assertEqual(built["diag"].get("seriesConflicts"), 1)

    def test_no_manual_rows_leaves_series_untouched(self):
        built = self._built()
        ip.apply_human_overrides(built, [])
        self.assertEqual({p["series"] for p in built["dims"]["product"]}, {"WATCH GT", "WATCH GT 系列"})


class T01bNoCrossModelLeak(unittest.TestCase):
    def test_manual_series_of_one_model_never_touches_another_model(self):
        # 两个型号、各自的 SKU；只给型号 A 人工行——型号 B 的系列必须原样
        built = {"dims": {"product": [
            prod("cmp-a__std__black", "cmp-model-a", "Model A", "XIAOMI", "A 引擎系列"),
            prod("cmp-b__std__black", "cmp-model-b", "Model B", "XIAOMI", "B 引擎系列"),
            prod("own-c__std__black", "own-model-c", "Model C", "HUAWEI", "C 引擎系列"),
        ]}, "diag": {}}
        ip.apply_human_overrides(built, [mrow("cmp-model-a", "cmp-a__std__black", "XIAOMI", "Model A", "A 人工系列")])
        by = {p["model_id"]: (p["series"], p["brand"]) for p in built["dims"]["product"]}
        self.assertEqual(by["cmp-model-a"], ("A 人工系列", "XIAOMI"))
        self.assertEqual(by["cmp-model-b"], ("B 引擎系列", "XIAOMI"))
        self.assertEqual(by["own-model-c"], ("C 引擎系列", "HUAWEI"))
        # 临时标记不进包
        self.assertFalse(any(k.startswith("_ovr_") for p in built["dims"]["product"] for k in p))


class T02FactBrandFollowsOverride(unittest.TestCase):
    def test_fact_price_brand_uses_sku_dictionary(self):
        # 事实行原始品牌 XIAOMI；人工修订把该 SKU 改成 OPPO
        dims_prod = [{"sku_id": "cmp-realme-16-pro__std__black", "model_id": "cmp-realme-16-pro-plus",
                      "model_name": "Realme 16 Pro+", "brand": "OPPO", "series": "Realme", "romram": "12+512 GB",
                      "color": "Black", "industry": "手机", "is_own": False, "countries": ["PL"], "cat1": "", "cat2": "", "cat3": ""}]
        fact = [{"week_id": "202640", "country_code": "PL", "sku_id": "cmp-realme-16-pro__std__black",
                 "brand": "XIAOMI", "model_id": "cmp-realme-16-pro-plus", "price_local": 1299.0}]
        built = {"dims": {"product": dims_prod}, "factRows": fact, "diag": {}}
        ip.apply_human_overrides(built, [mrow("cmp-realme-16-pro-plus", "cmp-realme-16-pro__std__black", "OPPO", "Realme 16 Pro+", "Realme", "12+512 GB", "Black", "12+512 GB")])
        self.assertEqual(built["factRows"][0]["brand"], "OPPO", "fact_price.brand 应与 map_product / dims.product 同口径")


if __name__ == "__main__":
    unittest.main()
