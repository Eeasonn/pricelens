#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""审计修复（2026-11-29 审计修复 P2-38）：上一代配置页签里「型号级行」与「配置级行」并存时
不判冲突——去重键是（型号，cat 元组），全空的型号级行与各配置级行键不同、全部 matched；
进包时型号级行把「该型号每个配置组 → 上一代全部配置」并进同一映射，配置级的 1:1 被并集吞并。

现网 Redmi Note15 Pro 同时有 4 条配置级行（12+256→12+256 等）和 1 条型号级行（备注写着
「当前型号没有配置维度」，实际有）：包内 4 个配置组以及 — 组的目标全是 Note14 Pro 的 3 个配置。

契约：同型号已存在配置级行时，型号级行判为冲突（mixed_level），进待处理清单、不进包；
只有型号级行的型号行为不变（型号级是合法的，如音频 / IoT）。

运行：cd pricelens && python3 -X utf8 -m unittest discover -s server/tests
"""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import prev_gen  # noqa: E402


def mr(brand, model, model_id, cats=("", "", "", ""), sku="", industry="手机"):
    return {"brand": brand, "model": model, "model_id": model_id, "category": industry,
            **dict(zip(prev_gen.CAT_FIELDS, cats)), "sku_id": sku}


def sheet(model, prev_model, brand="XIAOMI", cats=("", "", "", ""), prev_cats=("", "", "", ""), note="", industry="手机"):
    row = {"category": industry, "brand": brand, "model": model, **dict(zip(prev_gen.CAT_FIELDS, cats)),
           "prev_brand": brand, "prev_model": prev_model,
           **dict(zip(prev_gen.PREV_FIELDS, prev_cats)), "note": note}
    return row


MATCH = [
    mr("XIAOMI", "Redmi Note15 Pro", "cmp-xiaomi-redmi-note15-pro", ("12+256 GB", "", "", ""), "n15-256"),
    mr("XIAOMI", "Redmi Note15 Pro", "cmp-xiaomi-redmi-note15-pro", ("12+512 GB", "", "", ""), "n15-512"),
    mr("XIAOMI", "Redmi Note15 Pro", "cmp-xiaomi-redmi-note15-pro", ("8+256 GB", "", "", ""), "n15-8256"),
    mr("XIAOMI", "Redmi Note14 Pro", "cmp-xiaomi-redmi-note14-pro", ("12+256 GB", "", "", ""), "n14-256"),
    mr("XIAOMI", "Redmi Note14 Pro", "cmp-xiaomi-redmi-note14-pro", ("12+512 GB", "", "", ""), "n14-512"),
    mr("XIAOMI", "Redmi Note14 Pro", "cmp-xiaomi-redmi-note14-pro", ("8+256 GB", "", "", ""), "n14-8256"),
    # 一个真的没有配置维度的型号（音频）：型号级行是合法写法
    mr("HUAWEI", "FreeBuds SE 4", "own-huawei-freebuds-se-4", ("", "", "", ""), "fb4", industry="音频"),
    mr("HUAWEI", "FreeBuds SE 3", "own-huawei-freebuds-se-3", ("", "", "", ""), "fb3", industry="音频"),
]


class T01MixedLevel(unittest.TestCase):
    def test_model_level_row_conflicts_with_config_level_rows(self):
        rows, diag = prev_gen.resolve_prev_gen([
            sheet("Redmi Note15 Pro", "Redmi Note14 Pro", cats=("12+256 GB",), prev_cats=("12+256 GB",)),
            sheet("Redmi Note15 Pro", "Redmi Note14 Pro", cats=("12+512 GB",), prev_cats=("12+512 GB",)),
            sheet("Redmi Note15 Pro", "Redmi Note14 Pro", note="当前型号没有配置维度"),   # 型号级
        ], MATCH)
        self.assertEqual(rows[0]["match_status"], "matched")
        self.assertEqual(rows[1]["match_status"], "matched")
        self.assertEqual(rows[2]["match_status"], "mixed_level")   # 进待处理清单，不进包
        self.assertEqual(diag["pending"], {"mixed_level": 1})
        self.assertNotIn("_cur_skus", rows[2])                      # 冲突行不产生进包用的 sku 集合

    def test_order_does_not_matter_model_level_first(self):
        rows, diag = prev_gen.resolve_prev_gen([
            sheet("Redmi Note15 Pro", "Redmi Note14 Pro"),   # 型号级排在前
            sheet("Redmi Note15 Pro", "Redmi Note14 Pro", cats=("12+256 GB",), prev_cats=("12+256 GB",)),
        ], MATCH)
        self.assertEqual(rows[0]["match_status"], "mixed_level")
        self.assertEqual(rows[1]["match_status"], "matched")

    def test_pack_groups_keep_one_to_one_config_mapping(self):
        rows, _ = prev_gen.resolve_prev_gen([
            sheet("Redmi Note15 Pro", "Redmi Note14 Pro", cats=("12+256 GB",), prev_cats=("12+256 GB",)),
            sheet("Redmi Note15 Pro", "Redmi Note14 Pro", cats=("12+512 GB",), prev_cats=("12+512 GB",)),
            sheet("Redmi Note15 Pro", "Redmi Note14 Pro"),   # 型号级
        ], MATCH)
        dims = [{"sku_id": s, "model_id": m, "romram": r} for m, s, r in (
            ("cmp-xiaomi-redmi-note15-pro", "n15-256", "12+256 GB"),
            ("cmp-xiaomi-redmi-note15-pro", "n15-512", "12+512 GB"),
            ("cmp-xiaomi-redmi-note14-pro", "n14-256", "12+256 GB"),
            ("cmp-xiaomi-redmi-note14-pro", "n14-512", "12+512 GB"),
            ("cmp-xiaomi-redmi-note14-pro", "n14-8256", "8+256 GB"),
        )]
        groups, gdiag = prev_gen.prev_gen_pack_groups(rows, dims)
        by = {(g["m"], g["r"]): sorted(p[1] for p in g["p"]) for g in groups}
        # 配置级 1:1：12+256 只对 12+256，12+512 只对 12+512——不再被型号级行并成「上一代全部配置」
        self.assertEqual(by[("cmp-xiaomi-redmi-note15-pro", "12+256 GB")], ["12+256 GB"])
        self.assertEqual(by[("cmp-xiaomi-redmi-note15-pro", "12+512 GB")], ["12+512 GB"])
        self.assertNotIn(("cmp-xiaomi-redmi-note15-pro", "—"), by)


class T02ModelLevelStillLegal(unittest.TestCase):
    def test_configless_model_level_row_is_matched(self):
        rows, diag = prev_gen.resolve_prev_gen(
            [sheet("FreeBuds SE 4", "FreeBuds SE 3", brand="HUAWEI", industry="音频")], MATCH)
        self.assertEqual(rows[0]["match_status"], "matched")
        self.assertEqual(diag["pending"], {})

    def test_only_model_level_rows_for_a_config_model_is_matched(self):
        # 该型号只有型号级行、没有任何配置级行：保持原行为（整型号 → 上一代整型号）
        rows, diag = prev_gen.resolve_prev_gen([sheet("Redmi Note15 Pro", "Redmi Note14 Pro")], MATCH)
        self.assertEqual(rows[0]["match_status"], "matched")
        self.assertEqual(diag["pending"], {})


if __name__ == "__main__":
    unittest.main()
