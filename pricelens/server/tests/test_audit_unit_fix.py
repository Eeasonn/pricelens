#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""审计修复 P1-11（2026-11-29）：「价格单位错位（×100）」不得把占位脏值洗成假价。

现网 RU W19（序列第一周）Mvideo / DNS / OZON 一批行的成交价是 512 / 499 / 1024 / 1170 这类
占位数，RRP 等于成交价、折扣率列为 0。原规则「低于兄弟周中位 1/8 且 ×100 后落在 0.5–2 倍」
把它们乘成假价（iPhone 16E 256GB @Mvideo 1170 ₽ → $1585，真价 $918–1,034），且 RRP 同步放大
后前端低侧守卫失效。diag 计数 68 行，其中 47 行修正后仍偏离真值 30% 以上。

运行：cd pricelens && python3 -X utf8 -m unittest discover -s server/tests
"""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import ingest_pack as ip  # noqa: E402


def offer(week, price, rrp=None, channel="mvideo", model="iPhone 16E", spec="256GB", color="Black", **extra):
    # ODS 29 列规范列名（FIELD_TO_ODS 认这些键）
    row = {
        "country": "RU", "category": "手机", "brand": "APPLE", "model": model,
        "color_size": spec, "info": color, "tech_date": week,
        "currency": "RUB", "exchange_rate": 80.0,   # 固定汇率：USD = RUB / 80，便于心算
        "platform_selling_price_local": price,
        "platform_rrp_local": rrp if rrp is not None else price,
        "platform": channel, "store_type": "3P", "shop_name": channel, "shop_name_new": channel,
        "url": "https://example.test/x",
    }
    row.update(extra)
    return row


CTX = {"regionBase": None, "seriesRules": None, "modelAliasRows": None, "tierLadders": None,
       "promoRows": None, "benchmarkRows": None, "dictionaries": None}


def run(offers):
    """走真实派生引擎（build_from_offers），返回 (事实行, diag)。regionBase 用仓库里的维表。"""
    import json
    here = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))  # pricelens/
    with open(os.path.join(here, "src", "data", "dim_region.json"), encoding="utf-8") as fh:
        region = json.load(fh)
    ctx = dict(CTX, regionBase=region)
    built = ip.build_from_offers(offers, ctx)
    return built["factRows"], built["diag"]


def px(rows, week):
    """某周该渠道的 USD 折后价（取该周最低）"""
    vals = [r["price_usd"] for r in rows
            if r["week_id"] == week and r["price_usd"] is not None]
    return min(vals) if vals else None


class T01PlaceholderNotTimes100(unittest.TestCase):
    """W19 是占位小值（1170 ₽，rrp == price），W23 起是真价（约 95000 ₽）"""

    OFFERS = [
        offer("202619", 1170),                                   # 占位：RRP 等于成交价
        offer("202623", 95000, 99000), offer("202624", 96000, 99000),
        offer("202625", 97000, 99000), offer("202626", 94000, 99000),
        offer("202627", 95000, 99000), offer("202628", 93000, 99000),
    ]

    def test_placeholder_week_is_not_rescaled_to_fake_price(self):
        rows, diag = run(self.OFFERS)
        real = px(rows, "202623")
        self.assertIsNotNone(real)
        w19 = px(rows, "202619")
        # 修复前：1170 × 100 = 117000 ₽ → $1585，偏离真值 60% 以上
        if w19 is not None:
            self.assertLess(abs(w19 / real - 1), 0.30, f"W19 被改写成 {w19}，真价 {real}")
        self.assertEqual(diag["fixed"].get("价格单位错位(×100)", 0), 0, "占位小值不得被 ×100")

    def test_placeholder_row_is_reported_not_silently_kept(self):
        rows, diag = run(self.OFFERS)
        w19 = px(rows, "202619")
        if w19 is not None:
            # 留下来的也不能是 1170 ₽ 对应的 $14（会被前端当成真价）——必须被剔除或已对齐
            real = px(rows, "202623")
            self.assertLess(abs(w19 / real - 1), 0.30)
        else:
            self.assertGreaterEqual(sum(diag["droppedBy"].values()), 1)


class T02RealDecimalShiftStillFixed(unittest.TestCase):
    """真·小数点错位：W24 的价少打了两位（960 → 96000），且 RRP 也同样错位（整行自洽）"""

    OFFERS = [
        offer("202623", 95000, 99000), offer("202624", 960, 990),          # ← 真错位
        offer("202625", 97000, 99000), offer("202626", 94000, 99000),
        offer("202627", 95000, 99000), offer("202628", 93000, 99000),
    ]

    def test_true_times100_is_still_repaired(self):
        rows, diag = run(self.OFFERS)
        w24 = px(rows, "202624")
        real = px(rows, "202623")
        self.assertIsNotNone(w24)
        self.assertLess(abs(w24 / real - 1), 0.10, f"真错位未被修复：{w24} vs {real}")
        self.assertEqual(diag["fixed"].get("价格单位错位(×100)", 0), 1)


class T02bFewSiblings(unittest.TestCase):
    """兄弟周不足 3 个：既不改写也不剔除——数据不够下结论时保留原值，不猜"""

    OFFERS = [
        offer("202619", 1170), offer("202623", 95000, 99000), offer("202624", 96000, 99000),  # 只有 2 个其它周
    ]

    def test_not_rescaled_and_not_dropped(self):
        rows, diag = run(self.OFFERS)
        self.assertEqual(diag["fixed"].get("价格单位错位(×100)", 0), 0)
        self.assertEqual(diag["droppedBy"].get("占位小值(未改写)", 0), 0)
        self.assertIsNotNone(px(rows, "202619"))   # 保留原值（1170 ₽ = $14.6），不是 None
        self.assertAlmostEqual(px(rows, "202619"), 1170 / 80, delta=0.011)   # 引擎对 USD 做 2 位舍入


class T02cOnlyPriceColumnWrong(unittest.TestCase):
    """真·小数点错位的另一种形态：只有成交价少打了两位，RRP 本来就是正常的"""

    OFFERS = [
        offer("202623", 95000, 99000), offer("202624", 960, 99000),           # ← 只有价格错
        offer("202625", 97000, 99000), offer("202626", 94000, 99000),
        offer("202627", 95000, 99000), offer("202628", 93000, 99000),
    ]

    def test_price_is_repaired_and_normal_rrp_is_left_alone(self):
        rows, diag = run(self.OFFERS)
        w24 = [r for r in rows if r["week_id"] == "202624"]
        self.assertTrue(w24)
        self.assertAlmostEqual(w24[0]["price_usd"], 96000 / 80, delta=0.011)    # 价格修回 96000 ₽
        self.assertAlmostEqual(w24[0]["rrp_usd"], 99000 / 80, delta=0.011)      # RRP 不被 ×100
        self.assertEqual(diag["fixed"].get("价格单位错位(×100)", 0), 1)


class T04PlaceholderCoincidentallyInBand(unittest.TestCase):
    """独立评审 m1：占位值 ×100 后恰好落在兄弟周 ±12% 带内（现网 3 行：512 / 544 ₽、RU W19、
    rrp == price）。兄弟周验证挡不住它——再加一条前提：RRP 与成交价相等 = 占位，不改写"""

    OFFERS = [
        offer("202619", 580),                                             # 占位：580 × 100 = 58000 ≈ 兄弟周 56000
        offer("202623", 55000, 59000), offer("202624", 56000, 59000),
        offer("202625", 57000, 59000), offer("202626", 55000, 59000),
        offer("202627", 56000, 59000), offer("202628", 56000, 59000),
    ]

    def test_placeholder_is_not_rescaled_even_when_in_band(self):
        rows, diag = run(self.OFFERS)
        self.assertEqual(diag["fixed"].get("价格单位错位(×100)", 0), 0, "rrp == price 的占位值不得被 ×100")
        self.assertIsNone(px(rows, "202619"), "占位小值应按缺失剔除")
        self.assertEqual(diag["droppedBy"].get("占位小值(未改写)", 0), 1)

    def test_control_without_rrp_equality_it_would_be_a_misplacement(self):
        # 对照：同一组数据，W19 那行 RRP 正常（≠ 成交价）→ 是真错位，照常修回
        offers = [offer("202619", 580, 59000)] + self.OFFERS[1:]
        rows, diag = run(offers)
        self.assertAlmostEqual(px(rows, "202619"), 58000 / 80, delta=0.011)
        self.assertEqual(diag["fixed"].get("价格单位错位(×100)", 0), 1)


class T02dKeptAsIsIsCounted(unittest.TestCase):
    """独立评审 m2：「兄弟周不足、原值保留」的候选行要进诊断，不能是空分支"""

    OFFERS = [
        offer("202619", 1170), offer("202623", 95000, 99000), offer("202624", 96000, 99000),  # 只有 2 个其它周
    ]

    def test_kept_candidate_is_counted(self):
        _rows, diag = run(self.OFFERS)
        self.assertEqual(diag["fixed"].get("价格疑似错位(未改写保留)", 0), 1)


class T03Divide100Untouched(unittest.TestCase):
    """÷100 分支（「分」误抓成「元」×100）保持不变"""

    OFFERS = [
        offer("202623", 95000, 99000), offer("202624", 9500000, 9900000),  # ← 多两位
        offer("202625", 97000, 99000), offer("202626", 94000, 99000),
        offer("202627", 95000, 99000), offer("202628", 93000, 99000),
    ]

    def test_divide100_still_fixed_and_no_float_tail(self):
        rows, diag = run(self.OFFERS)
        self.assertEqual(diag["fixed"].get("价格单位错位(÷100)", 0), 1)
        w24 = px(rows, "202624")
        real = px(rows, "202623")
        self.assertLess(abs(w24 / real - 1), 0.10)
        for r in rows:
            for col in ("price_local", "price_usd", "rrp_local", "rrp_usd"):
                v = r[col]
                if v is not None:
                    self.assertAlmostEqual(v, round(v, 2), places=9, msg=f"{col} 有浮点尾：{v}")


if __name__ == "__main__":
    unittest.main()
