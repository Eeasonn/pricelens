#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""独立评审 M1（2026-11-30）：P2-39 的修复引入回归——PSI 串是纯商品编码的行不再能关联销量。

P2-39 让规则分支把整条 SKU 串写进 category1（匹配表 PC 行的键就是规格原文）。但 SKU 串是
`616784` / `571625` 这类纯编码（没有任何配置信息）时，对不上任何配置 → 池为空 →
unmatched_config。基线下这类行 category1 为空、型号只有一个配置 → 唯一候选 → matched。
现网：ASUS 4 个型号在 SA × 29 周共 116 个 matched 键、7,708 台销量消失。

契约：规则分支按 SKU 串找不到配置时，按「未声明配置」再判一次（恢复基线行为作为兜底）：
单配置型号 → matched；多配置型号 → ambiguous（不猜）。源列分支（源表自带配置列）写错的配置
不走这条回落，仍判 unmatched_config——那是真的配置对不上。

运行：cd pricelens && python3 -X utf8 -m unittest discover -s server/tests
"""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import psi_linkage as pl  # noqa: E402


def mr(cc, model, mid, cat, c1, brand="HUAWEI", c2="", c3=""):
    return {"country": cc, "category": cat, "brand": brand, "model": model, "series": "VivoBook",
            "category1": c1, "category2": c2, "category3": c3, "category4": "", "info": "",
            "psi_product": "", "product_sku": "", "is_active": 1, "model_id": mid, "source": "xlsx"}


def psi(cc, product, sku, qty=100, cat1=""):
    return {"region": "", "country_raw": "", "cc": cc, "product": product, "product_sku": sku,
            "category1": cat1, "category2": "", "category3": "", "period_id": "202640",
            "psi_type": "Sell Out", "qty": qty}


SPEC = "i5-13420H | RAM:16 | STO:512"
SPEC_8 = "i5-13420H | RAM:8 | STO:512"
SINGLE = [mr("SA", "VivoBook 14X OLED", "cmp-asus-vivobook-14x-oled", "PC", SPEC, brand="ASUS")]
MULTI = SINGLE + [mr("SA", "VivoBook 14X OLED", "cmp-asus-vivobook-14x-oled", "PC", SPEC_8, brand="ASUS")]


def statuses(rows, match):
    sku_rows = pl.build_map_psi_sku(rows, match, None)
    facts, _ = pl.derive_fact_sales(rows, sku_rows, match)
    out = {}
    for f in facts:
        out[f["match_status"]] = out.get(f["match_status"], 0) + f["qty"]
    return out


class T01PureProductCode(unittest.TestCase):
    def test_single_config_model_matches_again(self):
        # 评审给的真实形态：ASUS 在 SA 的 PSI 串是纯编码，型号只有一个配置
        self.assertEqual(statuses([psi("SA", "VivoBook 14X OLED", "616784", qty=70)], SINGLE), {"matched": 70})

    def test_multi_config_model_is_ambiguous_not_guessed(self):
        self.assertEqual(statuses([psi("SA", "VivoBook 14X OLED", "616784", qty=70)], MULTI), {"ambiguous": 70})

    def test_rule_branch_still_uses_the_spec_when_it_matches(self):
        # P2-39 的修复不被回落吃掉：规格原文能对上时精确落到那一行
        rows = [psi("SA", "VivoBook 14X OLED", SPEC_8, qty=30)]
        self.assertEqual(statuses(rows, MULTI), {"matched": 30})
        sku_rows = pl.build_map_psi_sku(rows, MULTI, None)
        facts, _ = pl.derive_fact_sales(rows, sku_rows, MULTI)
        self.assertTrue(all(f["category1"] == SPEC_8 for f in facts if f["match_status"] == "matched"))


class T02SpellingMismatch(unittest.TestCase):
    def test_spec_spelled_differently_single_config_matches_like_baseline(self):
        # m20 的形态：规格串写法与匹配表字面不等（"U5 125H 16+1 TB" vs "U5 125H | RAM:16 | STO:1TB"）——
        # 回落后与基线一致（单配置关联上、多配置不猜），但不等于把写法归一了
        rows = [psi("SA", "VivoBook 14X OLED", "U5 125H 16+1 TB", qty=20)]
        self.assertEqual(statuses(rows, SINGLE), {"matched": 20})

    def test_spec_spelled_differently_multi_config_stays_ambiguous(self):
        rows = [psi("SA", "VivoBook 14X OLED", "U5 125H 16+1 TB", qty=20)]
        self.assertEqual(statuses(rows, MULTI), {"ambiguous": 20})


class T03FallbackIsScopedToPcRuleBranch(unittest.TestCase):
    def test_source_column_with_wrong_config_stays_unmatched(self):
        # 源表自带配置列写错了：这是真的配置对不上，不走回落
        rows = [psi("SA", "VivoBook 14X OLED", "616784", qty=70, cat1="i9-13900H | RAM:32 | STO:1024")]
        self.assertEqual(statuses(rows, SINGLE), {"unmatched_config": 70})

    def test_phone_storage_from_sku_string_still_needs_to_match(self):
        # 手机等品类的配置是从串里解析出来的：PSI 说 12+512 GB、匹配表该国只有 12+256 GB
        # → 真的对不上，不回落（否则会把别的配置的销量算到这一行上）
        phone = [mr("RU", "nova 15", "own-huawei-nova-15", "手机", "12+256 GB")]
        rows = [psi("RU", "nova 15", "nova 15 12GB+512GB 黑色", qty=40)]
        self.assertEqual(statuses(rows, phone), {"unmatched_config": 40})


if __name__ == "__main__":
    unittest.main()
