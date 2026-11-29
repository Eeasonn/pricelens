#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""审计修复（2026-11-29 审计修复 P2-34）：虚高 / 占位划线价没有识别，参考价与档位是「RRP 优先
中位」，直接被污染。

ref = rrp_med or prc_med，RRP 取全渠道中位、无占位判定。RRP ≥ 同 SKU 同国成交价中位 3 倍的
事实行有 1,080 行（全 9 的占 429），涉及 213 个 SKU；26 个型号的 tier_code 按 RRP 与按成交价
不一致（Watch X3 ref $2,427 对价格中位 $381；Edge 50 600-800 对 200-400）。例：MY OPPO Find X10
rrp 99999、price 4999，源折扣率 -95%。全 9 串不能单独作规则（有 1,397 行成交价是全 9 串却
落在正常区间，如 SAR 999 的 Watch GT 6）。

契约：RRP ≥ 同 SKU 同国成交价中位 3 倍的事实行不进 rrp_med；真实的 999 定价（RRP 与成交价
同量级）不受影响；包的列不变（前端按相对口径自行判不可信 RRP，见 P1-7）。

运行：cd pricelens && python3 -X utf8 -m unittest discover -s server/tests
"""
import json
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import ingest_pack as ip  # noqa: E402

HERE = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))


def offer(week, price, rrp, cc="MY", model="Find X10", spec="12+256 GB", brand="OPPO", currency="MYR", fx=4.5, channel="shopee"):
    return {"country": cc, "category": "手机", "brand": brand, "model": model, "color_size": spec, "info": "Black",
            "tech_date": week, "currency": currency, "exchange_rate": fx,
            "platform_selling_price_local": price, "platform_rrp_local": rrp,
            "platform": channel, "store_type": "3P", "shop_name": channel, "shop_name_new": channel,
            "url": "https://example.test/x"}


# 档位阶梯（USD）：手机 <400 / 400-800 / 800-1200 / 1200+——让「参考价被抬高」直接反映到档位归属
LADDERS = {"phone": [400, 800, 1200], "wearable": [100, 300, 600]}


def run(offers):
    with open(os.path.join(HERE, "src", "data", "dim_region.json"), encoding="utf-8") as fh:
        region = json.load(fh)
    built = ip.build_from_offers(offers, {"regionBase": region, "tierLadders": LADDERS})
    return built


def dim_of(built, model_prefix):
    return next(p for p in built["dims"]["product"] if model_prefix in p["model_id"])


class T01InflatedRrpExcludedFromReference(unittest.TestCase):
    OFFERS = [
        # 同一 SKU：成交价稳定在 4,999 MYR 左右；划线价一半是占位 99999、一半是真实 5,499
        offer("202636", 4999, 99999), offer("202637", 4999, 99999), offer("202638", 4899, 99999),
        offer("202639", 4999, 5499), offer("202640", 4999, 5499), offer("202641", 4899, 5499),
    ]

    def test_ref_price_is_not_inflated(self):
        built = run(self.OFFERS)
        d = dim_of(built, "find-x10")
        # 真实 RRP 5,499 MYR / 4.5 ≈ $1,222；占位 99,999 / 4.5 ≈ $22,222 不该再当参考价
        self.assertLess(d["ref_price_usd"], 1500, f"ref_price_usd={d['ref_price_usd']} 仍被占位 RRP 抬高")
        self.assertGreater(d["ref_price_usd"], 900)

    def test_tier_code_follows_real_price_not_placeholder(self):
        built = run(self.OFFERS)
        d = dim_of(built, "find-x10")
        # 真实 RRP 5,499 MYR / 4.5 ≈ $1,222 → 落「1200+」这一档（按真实参考价）；
        # 占位 RRP 99,999 / 4.5 ≈ $22,222 也落最高档——两者同档，这个场景区分不出档位差异。
        # 改用能区分的数据：真实 RRP 落在中间档、占位 RRP 落最高档
        built2 = run([
            offer("202636", 2499, 99999), offer("202637", 2499, 99999), offer("202638", 2399, 99999),
            offer("202639", 2499, 2799), offer("202640", 2499, 2799), offer("202641", 2399, 2799),
        ])
        d2 = dim_of(built2, "find-x10")
        # 真实 RRP 2,799 / 4.5 ≈ $622 → 「400-800」；若参考价被占位抬到 $22,222 → 「1200+」
        self.assertEqual(d2["tier_code"], "400-800", f"档位 {d2['tier_code']}：参考价被占位 RRP 抬高")
        self.assertAlmostEqual(d2["ref_price_usd"], 2799 / 4.5, delta=0.2)


class T02RealNineNineNineUntouched(unittest.TestCase):
    OFFERS = [
        # SAR 999 是真实的划线价（Watch GT 6）：RRP 与成交价同量级
        offer("202636", 849, 999, cc="SA", model="Watch GT 6", spec="46mm", brand="HUAWEI", currency="SAR", fx=3.75),
        offer("202637", 829, 999, cc="SA", model="Watch GT 6", spec="46mm", brand="HUAWEI", currency="SAR", fx=3.75),
        offer("202638", 819, 999, cc="SA", model="Watch GT 6", spec="46mm", brand="HUAWEI", currency="SAR", fx=3.75),
        offer("202639", 849, 999, cc="SA", model="Watch GT 6", spec="46mm", brand="HUAWEI", currency="SAR", fx=3.75),
    ]

    def test_ref_price_keeps_real_rrp(self):
        built = run(self.OFFERS)
        d = dim_of(built, "watch-gt-6")
        self.assertAlmostEqual(d["ref_price_usd"], 999 / 3.75, delta=0.2)
        # 事实行的 RRP 也原样保留（参考价口径的清理不改事实）
        self.assertTrue(all(r["rrp_usd"] is not None for r in built["factRows"]))


class T03FactRowsUntouched(unittest.TestCase):
    def test_inflated_rrp_still_in_fact_rows(self):
        # 参考价清理只在聚合层；事实行的 rrp 列不动（前端按相对口径判不可信，见 P1-7）
        built = run(T01InflatedRrpExcludedFromReference.OFFERS)
        self.assertEqual(sum(1 for r in built["factRows"] if r["rrp_usd"] and r["rrp_usd"] > 20000), 3)


if __name__ == "__main__":
    unittest.main()
