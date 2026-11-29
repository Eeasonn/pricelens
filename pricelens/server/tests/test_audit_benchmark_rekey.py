#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""审计修复 P1-12（2026-11-29）：人工匹配表改写了 SKU 的 romram 之后，包内对标矩阵的
own_romram 必须重键到改写后的写法——否则前端精确匹配失败、配置级对标静默退化成型号级。

运行：cd pricelens && python3 -X utf8 -m unittest discover -s server/tests
"""
import os
import re
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import ingest_pack as ip  # noqa: E402


def _squash(s):
    return re.sub(r"\s+", "", str(s or "")).casefold()


def _offer(cc, model, spec, color="Black", price=1000, week="202640"):
    """一条最小采集明细（新 29 列英文表头形态的字段子集，build_from_offers 认这些列）"""
    return {
        "country": cc, "category": "平板", "brand": "HUAWEI", "model": model,
        "color_size": spec, "info": color, "week": week,
        "currency": "USD", "price": price, "rrp": price,
        "platform": "DNS", "store_type": "3P", "shop": "DNS",
        "url": "https://example.test/x", "price_usd": price,
    }


def _match_row(cc, model, mid, color_size, info, sku_id, cat1="", cat2=""):
    return {"country": cc, "category": "平板", "brand": "HUAWEI", "model": model, "series": "MatePad",
            "category1": cat1, "category2": cat2, "category3": "", "category4": "",
            "color_size": color_size, "info": info, "psi_product": "", "product_sku": "",
            "is_active": 1, "model_id": mid, "sku_id": sku_id, "source": "xlsx"}


class T01BenchmarkRekey(unittest.TestCase):
    """apply_human_overrides 改写 romram 之后，dims.benchmark[].own_romram 要跟着改键"""

    def _built(self):
        dims_prod = [
            {"sku_id": "own-huawei-matepad-t__12-256gb-13-2__black", "model_id": "own-huawei-matepad-t",
             "model_name": "MatePad T", "romram": '13.2" 12+256 GB', "color": "Black", "brand": "HUAWEI"},
            {"sku_id": "own-huawei-matepad-t__12-512gb-13-2__black", "model_id": "own-huawei-matepad-t",
             "model_name": "MatePad T", "romram": '13.2" 12+512 GB', "color": "Black", "brand": "HUAWEI"},
        ]
        benchmark = [
            {"country_code": "SA", "own_model_id": "own-huawei-matepad-t", "own_romram": '13.2" 12+256 GB',
             "competitor_sku_id": "cmp-a__1", "sort": 1, "source": "matrix"},
            {"country_code": "SA", "own_model_id": "own-huawei-matepad-t", "own_romram": '13.2" 12+512 GB',
             "competitor_sku_id": "cmp-b__1", "sort": 1, "source": "matrix"},
        ]
        match_rows = [
            _match_row("SA", "MatePad T", "own-huawei-matepad-t", '12+256 GB/13.2"', "Black",
                       "own-huawei-matepad-t__12-256gb-13-2__black", cat1="12+256 GB", cat2='13.2"'),
            _match_row("SA", "MatePad T", "own-huawei-matepad-t", '12+512 GB/13.2"', "Black",
                       "own-huawei-matepad-t__12-512gb-13-2__black", cat1="12+512 GB", cat2='13.2"'),
        ]
        return {"dims": {"product": dims_prod, "benchmark": benchmark}, "diag": {}}, match_rows

    def test_override_rewrites_romram_so_matrix_must_be_rekeyed(self):
        built, match_rows = self._built()
        ip.apply_human_overrides(built, match_rows)
        roms = {_squash(p["romram"]) for p in built["dims"]["product"]}
        # 人工覆盖把 romram 改成了「存储/尺寸」写法（既定设计，2026-11-26）
        self.assertEqual(roms, {"12+256gb/13.2\"", "12+512gb/13.2\""})
        # 矩阵必须能命中改写后的 SKU 配置（修复前：own_romram 仍是 13.2" 12+256 GB，全部对不上）
        for row in built["dims"]["benchmark"]:
            self.assertIn(_squash(row["own_romram"]), roms, row)

    def test_rekey_keeps_competitor_and_order_untouched(self):
        built, match_rows = self._built()
        ip.apply_human_overrides(built, match_rows)
        by_rom = {_squash(r["own_romram"]): r["competitor_sku_id"] for r in built["dims"]["benchmark"]}
        self.assertEqual(by_rom, {"12+256gb/13.2\"": "cmp-a__1", "12+512gb/13.2\"": "cmp-b__1"})

    def test_matrix_written_in_overridden_spelling_is_left_alone(self):
        built, match_rows = self._built()
        # 配置表直接用覆盖后的写法写矩阵：不该被改坏
        built["dims"]["benchmark"][0]["own_romram"] = '12+256 GB/13.2"'
        ip.apply_human_overrides(built, match_rows)
        self.assertEqual(built["dims"]["benchmark"][0]["own_romram"], '12+256 GB/13.2"')
        self.assertEqual(_squash(built["dims"]["benchmark"][1]["own_romram"]), "12+512gb/13.2\"")

    def test_unmatched_own_romram_is_reported_in_diag(self):
        built, match_rows = self._built()
        built["dims"]["benchmark"].append(
            {"country_code": "SA", "own_model_id": "own-huawei-matepad-t", "own_romram": "16+1 TB", "competitor_sku_id": "cmp-c__1", "sort": 1})
        ip.apply_human_overrides(built, match_rows)
        self.assertEqual(built["diag"].get("benchRomramUnmatched"), 1)
        # 对得上的两行照常重键
        matched = [r for r in built["dims"]["benchmark"] if _squash(r["own_romram"]) in
                   {_squash(p["romram"]) for p in built["dims"]["product"]}]
        self.assertEqual(len(matched), 2)


if __name__ == "__main__":
    unittest.main()
