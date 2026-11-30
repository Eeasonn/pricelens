#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""独立评审 m3 / m4（2026-11-30）：人工匹配行挂不上时的两个洞。

m3：build_map_product 里挂不上（hits 为空）的人工行仍把 (国家, 型号, 配置) 加进 seen_offer，
    自动行循环据此跳过完全同键的 offer → 这个 SKU 在 map_product 里既没有人工行也没有自动行。
    map_product 是上一代配置与 PSI 销量关联的索引来源。基线就有；P2-36 去掉玻璃行的回落后，
    玻璃行挂不上就会走到这里。
m4：审计 P2-43 要「未挂接行写独立状态并计数」。此前只有玻璃三态挂不上的行拿到 unhooked_glass；
    其它原因没挂上的行带着表里的历史 matched 继续「已挂接」，apply_human_overrides 的 ovrUnhooked
    恒为 0。

契约：挂不上的人工行不再压制同键自动行（is_active=0 的人工行仍压制——那是明确的下线意图）；
未挂接的人工行状态记 unhooked（玻璃行记 unhooked_glass），在用且未挂接的计入 ovrUnhooked。

运行：cd pricelens && python3 -X utf8 -m unittest discover -s server/tests
"""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import ingest_pack as ip  # noqa: E402


def prod(mid, sku, spec, cat3="Normal"):
    return {"sku_id": sku, "model_id": mid, "model_name": "iPad Pro M5", "brand": "APPLE",
            "series": "iPad", "romram": spec, "color": "Black", "industry": "tablet",
            "is_own": False, "countries": ["SA"], "cat1": "16+1 TB", "cat2": '13"', "cat3": cat3}


def offer(spec):
    return {"country": "SA", "category": "平板", "brand": "APPLE", "model": "iPad Pro M5", "orig_model": "",
            "color_size": spec, "info": "Black", "tech_date": "202640", "currency": "USD", "exchange_rate": 1.0,
            "platform_selling_price_local": 1900, "platform_rrp_local": 1999,
            "platform": "DNS", "store_type": "3P", "shop_name": "DNS", "shop_name_new": "DNS",
            "url": "https://example.test/a"}


def xrow(cat3, sku, spec, cat1="16+1 TB", active=1, status="matched"):
    return {"country": "SA", "category": "平板", "brand": "APPLE", "model": "iPad Pro M5",
            "orig_brand": "", "orig_model": "", "color_size": spec, "series": "iPad",
            "category1": cat1, "category2": '13"', "category3": cat3, "category4": "",
            "info": "Black", "psi_product": "", "product_sku": "", "is_active": active,
            "model_id": "cmp-apple-ipad-pro-m5", "sku_id": sku, "source": "xlsx",
            "match_status": status, "updated_at": "", "maintainer": ""}


SPEC = '13" 16+1 TB'
CTX = {"regionBase": None}


def build(offers, xlsx):
    built = ip.build_from_offers(offers, CTX)
    inv = ip._offer_inventory(built)
    rows = ip.build_map_product(xlsx, inv)
    return built, rows


class T01UnhookedRowNoLongerSqueezesOutTheOffer(unittest.TestCase):
    def test_unhooked_glass_row_leaves_the_auto_row_for_the_same_sku(self):
        _b0, _r0 = build([offer(SPEC)], [])
        sku = ip._offer_inventory(_b0)[0]["sku_id"]
        _b2, rows = build([offer(SPEC)], [xrow("纳米玻璃", sku, SPEC)])
        human = [r for r in rows if r.get("source") == "xlsx"]
        auto = [r for r in rows if r.get("source") == "auto-offer"]
        self.assertEqual(len(human), 1)
        self.assertEqual(human[0]["match_status"], "unhooked_glass")
        # 这个 SKU 在 map_product 里必须还有一条带 sku_id 的行——上一代配置 / PSI 关联靠它索引
        self.assertEqual([r["sku_id"] for r in auto], [sku], "挂不上的人工行把同键 offer 挤出了 map_product")

    def test_config_mismatch_row_leaves_the_auto_row_too(self):
        _b0, _r0 = build([offer(SPEC)], [])
        sku = ip._offer_inventory(_b0)[0]["sku_id"]
        _b2, rows = build([offer(SPEC)], [xrow("Normal", sku, SPEC, cat1="8+256 GB")])
        self.assertEqual([r["sku_id"] for r in rows if r.get("source") == "auto-offer"], [sku])

    def test_inactive_human_row_still_suppresses_the_auto_row(self):
        # is_active=0 是明确的下线意图：同键自动行照旧不进 map_product
        _b0, _r0 = build([offer(SPEC)], [])
        sku = ip._offer_inventory(_b0)[0]["sku_id"]
        _b2, rows = build([offer(SPEC)], [xrow("Normal", sku, SPEC, active=0)])
        self.assertEqual([r for r in rows if r.get("source") == "auto-offer"], [])


class T02UnhookedStatusAndCount(unittest.TestCase):
    def test_config_mismatch_gets_unhooked_not_historical_matched(self):
        _b0, _r0 = build([offer(SPEC)], [])
        sku = ip._offer_inventory(_b0)[0]["sku_id"]
        _b2, rows = build([offer(SPEC)], [xrow("Normal", sku, SPEC, cat1="8+256 GB")])
        human = [r for r in rows if r.get("source") == "xlsx"][0]
        self.assertEqual(human["match_status"], "unhooked")
        self.assertEqual(human["sku_id"], "")

    def test_ovr_unhooked_counts_active_unhooked_rows(self):
        _b0, _r0 = build([offer(SPEC)], [])
        sku = ip._offer_inventory(_b0)[0]["sku_id"]
        built, rows = build([offer(SPEC)], [xrow("Normal", sku, SPEC, cat1="8+256 GB")])
        ip.apply_human_overrides(built, rows)
        d = built["diag"]["humanOverrides"]
        self.assertEqual(d["ovrUnhooked"], 1)
        self.assertEqual(d["ovrApplied"], 0)

    def test_inactive_unhooked_row_is_not_counted(self):
        _b0, _r0 = build([offer(SPEC)], [])
        sku = ip._offer_inventory(_b0)[0]["sku_id"]
        built, rows = build([offer(SPEC)], [xrow("Normal", sku, SPEC, cat1="8+256 GB", active=0)])
        ip.apply_human_overrides(built, rows)
        self.assertEqual(built["diag"]["humanOverrides"]["ovrUnhooked"], 0)

    def test_glass_unhooked_is_counted_too(self):
        _b0, _r0 = build([offer(SPEC)], [])
        sku = ip._offer_inventory(_b0)[0]["sku_id"]
        built, rows = build([offer(SPEC)], [xrow("纳米玻璃", sku, SPEC)])
        ip.apply_human_overrides(built, rows)
        self.assertEqual(built["diag"]["humanOverrides"]["ovrUnhooked"], 1)

    def test_row_without_valid_table_status_keeps_offer_only(self):
        # 既有契约（T07BuildMapProduct.test_status_no_psi_only）：表里没写有效状态、又挂不上 → offer_only
        built, _rows = build([offer(SPEC)], [])
        sku = ip._offer_inventory(built)[0]["sku_id"]
        _b2, rows = build([offer(SPEC)], [xrow("Normal", sku, SPEC, cat1="8+256 GB", status="")])
        self.assertEqual([r for r in rows if r.get("source") == "xlsx"][0]["match_status"], "offer_only")
        # 状态虽是 offer_only，同样是没挂上：在用的照样计入 ovrUnhooked
        ip.apply_human_overrides(_b2, rows)
        self.assertEqual(_b2["diag"]["humanOverrides"]["ovrUnhooked"], 1)

    def test_unhooked_status_survives_export_and_reimport(self):
        # 复审 R3：匹配表导出把状态写回 match_status 列；再导入时 unhooked 不能掉成 offer_only
        #（那是「只做 Offer、不挂 PSI」的另一种含义）。导出 → 导入一圈下来状态不变。
        _b0, _r0 = build([offer(SPEC)], [])
        sku = ip._offer_inventory(_b0)[0]["sku_id"]
        _b2, rows = build([offer(SPEC)], [xrow("Normal", sku, SPEC, cat1="8+256 GB", status="unhooked")])
        human = [r for r in rows if r.get("source") == "xlsx"][0]
        self.assertEqual(human["match_status"], "unhooked")
        self.assertEqual(human["sku_id"], "")  # 仍未挂接

    def test_unhooked_status_becomes_matched_once_hooked(self):
        # 反向：上一轮没挂上的行，这次挂上了 → 状态回到 matched（不背着 unhooked）
        _b2, rows = build([offer(SPEC)], [xrow("Normal", "cmp-apple-ipad-pro-m5", SPEC, status="unhooked")])
        human = [r for r in rows if r.get("source") == "xlsx"][0]
        self.assertEqual(human["match_status"], "matched")
        self.assertNotEqual(human["sku_id"], "")

    def test_hooked_row_unchanged(self):
        _b0, _r0 = build([offer(SPEC)], [])
        sku = ip._offer_inventory(_b0)[0]["sku_id"]
        built, rows = build([offer(SPEC)], [xrow("Normal", sku, SPEC)])
        ip.apply_human_overrides(built, rows)
        d = built["diag"]["humanOverrides"]
        self.assertEqual((d["ovrApplied"], d["ovrUnhooked"]), (1, 0))


if __name__ == "__main__":
    unittest.main()
