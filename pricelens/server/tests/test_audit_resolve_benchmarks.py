#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""审计修复（2026-11-29 审计修复 P2-40）：resolve_benchmarks（xlsx「竞品匹配」页签路径）与现网
矩阵口径不一致。现网休眠（工作簿没有该页签），但一旦建页签，回灌库内 950 行只解出 630 行、
原矩阵 625 对丢失、305 对错配（Xiaomi 17 Ultra 变成 iPhone 18 Pro Max）。

缺陷：① com_category1='—' 与 SKU 的空串不等 → 匹配不到；② 竞品按参考价最低选 SKU，矩阵是
到颜色级；③ com_product 包含匹配，"iPhone 17" 选到 iPhone 17e；④ 空键行（main_model /
main_series / main_category1 全空）计 compAmbiguous 后仍输出，配到字典序首个我司型号；⑤
国家为空 / 写 KSA 时输出 country_code=''；⑥ is_active='否' 不生效。

契约：'—' 归一为空；候选优先 model_name 精确相等；歧义或空键行跳过并计数；国家为空不输出；
停用判定与 prev_gen._as_bool 统一。宁缺毋滥——解不准就不配，不猜。

运行：cd pricelens && python3 -X utf8 -m unittest discover -s server/tests
"""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import ingest_pack as ip  # noqa: E402
import prev_gen  # noqa: E402


def own(mid, name, series, cat1s):
    return [{"sku_id": f"{mid}__{c.lower().replace('+', '').replace(' ', '')}__x", "model_id": mid, "model_name": name,
             "series": series, "brand": "HUAWEI", "is_own": True, "cat1": c, "ref_price_usd": 100.0} for c in cat1s]


def cmp(sku_mid, name, brand, cat1s, ref):
    return [{"sku_id": f"{sku_mid}__{c.lower().replace('+', '').replace(' ', '')}__x" if c else f"{sku_mid}__x",
             "model_id": sku_mid, "model_name": name, "brand": brand, "is_own": False, "cat1": c, "ref_price_usd": ref}
            for c in cat1s]


DIMS = (own("own-huawei-pura-90s-pro-max", "Pura 90s Pro Max", "Pura", ["12+256 GB", "12+512 GB"])
        + own("own-huawei-ax1", "AX1", "AX", [""])
        + cmp("cmp-apple-iphone-17", "iPhone 17", "APPLE", ["8+256 GB"], 900.0)
        + cmp("cmp-apple-iphone-17e", "iPhone 17e", "APPLE", ["8+256 GB"], 600.0)
        + cmp("cmp-xiaomi-17-ultra", "Xiaomi 17 Ultra", "XIAOMI", ["16+512 GB"], 1100.0))


def row(**kw):
    base = {"country": "RU", "main_model": "", "main_series": "Pura", "main_category1": "12+256 GB",
            "com_brand": "APPLE", "com_product": "iPhone 17", "com_category1": "8+256 GB", "comp_rank": 1, "is_active": "1"}
    base.update(kw)
    return base


def resolve(rows):
    return ip.resolve_benchmarks(rows, DIMS)


class T01Matching(unittest.TestCase):
    def test_exact_name_beats_substring(self):
        # "iPhone 17" 不能选到 iPhone 17e（即便 17e 更便宜）
        out, _ = resolve([row()])
        self.assertEqual(out[0]["competitor_sku_id"], "cmp-apple-iphone-17__8256gb__x")

    def test_dash_category1_normalises_to_empty(self):
        out, diag = resolve([row(main_series="AX", main_category1="—", com_brand="XIAOMI", com_product="Xiaomi 17 Ultra", com_category1="—")])
        # '—' 归一为空 = 不限配置
        self.assertEqual(diag["compComMissing"], 0)
        self.assertEqual(out[0]["competitor_sku_id"], "cmp-xiaomi-17-ultra__16512gb__x")
        self.assertEqual(out[0]["own_romram"], "—")

    def test_inactive_yes_no_is_honoured(self):
        _, diag = resolve([row(is_active="否")])
        self.assertEqual(diag["compInactive"], 1)
        self.assertEqual(diag["compResolved"], 0)


class T02SkipRatherThanGuess(unittest.TestCase):
    def test_empty_key_row_is_skipped_and_counted(self):
        # main_model / main_series / main_category1 全空：不配到字典序首个我司型号
        out, diag = resolve([row(main_series="", main_category1="")])
        self.assertEqual(out, [])
        self.assertGreaterEqual(diag["compOwnMissing"], 1)

    def test_ambiguous_own_row_is_skipped_not_first_alphabetical(self):
        # 同系列下两个型号、且配置对两者都成立（或没写配置）：不取字典序首个，跳过并计数
        dims = (own("own-huawei-nova-15", "nova 15", "nova", ["12+256 GB"])
                + own("own-huawei-nova-15-pro", "nova 15 Pro", "nova", ["12+256 GB"])
                + DIMS[2:])
        out, diag = ip.resolve_benchmarks([row(main_series="nova", main_category1="12+256 GB")], dims)
        self.assertEqual(out, [])
        self.assertEqual(diag["compAmbiguous"], 1)

    def test_empty_country_is_not_output(self):
        out, diag = resolve([row(country="")])
        self.assertEqual(out, [])
        self.assertGreaterEqual(diag["compCountryMissing"], 1)

    def test_unknown_country_name_is_not_output_as_empty(self):
        out, _ = resolve([row(country="Atlantis")])
        self.assertEqual(out, [])

    def test_competitor_spec_mismatch_is_skipped(self):
        out, diag = resolve([row(com_category1="16+1 TB")])
        self.assertEqual(out, [])
        self.assertEqual(diag["compComMissing"], 1)


if __name__ == "__main__":
    unittest.main()
