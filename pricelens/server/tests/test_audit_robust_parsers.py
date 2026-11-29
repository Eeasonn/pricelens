#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""审计修复（2026-11-29）派生引擎解析器稳健性：
- P2-35：单格脏值击穿整次派生——jnum("nan") 返回 NaN 而非 None（后面 jr2 里 floor(nan) 抛错）、
  Infinity 抛 OverflowError、不存在的日期（2026-02-30 / 2026-11-32 / 2026-13-01）抛 ValueError、
  越界周号（202699）落到 2454 年把 dims.time 撑成两万多行。Excel 手改一格就让整次重派生
  失败，页面无提示地停在旧数据。
- P2-42：CSV 源下折扣率两列 100% 丢失——CSV 值全是文本（"-0.282…"），parse_pct 字符串分支
  要求带 %，返回 None。现网 platform_discount_rate / platform_real_discount_rate 114,594 行全空。

运行：cd pricelens && python3 -X utf8 -m unittest discover -s server/tests
"""
import math
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import ingest_pack as ip  # noqa: E402


class T01JnumNonFinite(unittest.TestCase):
    def test_nan_and_infinity_strings_return_none(self):
        for bad in ("nan", "NaN", "NAN", "inf", "Infinity", "-inf", "+INF", " nan "):
            self.assertIsNone(ip.jnum(bad), bad)

    def test_finite_numbers_still_parse(self):
        self.assertEqual(ip.jnum("1,299.5"), 1299.5)
        self.assertEqual(ip.jnum(80), 80.0)
        self.assertEqual(ip.jnum("80.1234"), 80.1234)
        self.assertIsNone(ip.jnum(""))
        self.assertIsNone(ip.jnum(None))
        self.assertIsNone(ip.jnum(True))

    def test_jr2_on_formerly_nan_path_is_safe(self):
        # jnum 之后的值恒为有限数或 None：jr2 / floor 不会再被 NaN 击穿
        v = ip.jnum("nan")
        if v is None:
            self.assertIsNone(v)
        else:
            self.assertTrue(math.isfinite(ip.jr2(v)))


class T02BadDates(unittest.TestCase):
    def test_impossible_dates_return_none_instead_of_raising(self):
        for bad in ("2026-02-30", "2026-02-29", "2026-11-32", "2026-13-01", "2026-00-10", "2026-01-00",
                    "2026/02/30", "2026-13-01T10:00:00"):
            try:
                out = ip.parse_datetime_cell(bad)
            except (ValueError, OverflowError) as e:
                self.fail(f"{bad} 抛错 {type(e).__name__}：{e}")
            self.assertIsNone(out, bad)

    def test_valid_dates_unchanged(self):
        d = ip.parse_datetime_cell("2026-11-25")
        self.assertEqual((d.year, d.month, d.day), (2026, 11, 25))
        d = ip.parse_datetime_cell("2026/11/25 09:30")
        self.assertEqual((d.month, d.day, d.hour, d.minute), (11, 25, 9, 30))
        # JS new Date 语义：越界时/分/秒自动进位（既有契约，保留）
        d = ip.parse_datetime_cell("2026-11-25T25:99:00")
        self.assertIsNotNone(d)
        self.assertEqual((d.day, d.hour, d.minute), (26, 2, 39))
        self.assertIsNone(ip.parse_datetime_cell(""))
        self.assertIsNone(ip.parse_datetime_cell(None))


class T03WeekOfOutOfRange(unittest.TestCase):
    """week_of 返回 (week_id, 周三日期) 或 None。6 / 7 位周号本就有 1–53 的范围检查，
    但被拒后掉到 parse_datetime_cell，被当成 Excel 序列号解析成 2454 年——dims.time 被
    撑成两万多行。周号越界应当直接返回 None。"""

    def test_out_of_range_week_numbers_return_none(self):
        for bad in ("202699", "202600", "202654", "2026999"):
            self.assertIsNone(ip.week_of(bad), bad)

    def test_valid_week_forms_unchanged(self):
        self.assertEqual(ip.week_of("202640"), ("202640", ""))
        self.assertEqual(ip.week_of(202640), ("202640", ""))
        self.assertEqual(ip.week_of("2026040"), ("202640", ""))
        # 2026-12-31 → 202653、2027-01-04 → 202701（跨年周，既有契约）
        self.assertEqual(ip.week_of("2026-12-31")[0], "202653")
        self.assertEqual(ip.week_of("2027-01-04")[0], "202701")
        self.assertIsNone(ip.week_of("2026-99"))
        self.assertIsNone(ip.week_of(None))


class T04ParsePctPlainNumberString(unittest.TestCase):
    def test_plain_negative_decimal_string_is_parsed(self):
        self.assertAlmostEqual(ip.parse_pct("-0.2820028200282"), -0.2820028200282)
        self.assertAlmostEqual(ip.parse_pct("0.15"), -0.15)
        self.assertAlmostEqual(ip.parse_pct("-.05"), -0.05)

    def test_percent_and_numeric_forms_unchanged(self):
        self.assertAlmostEqual(ip.parse_pct("-15%"), -0.15)
        self.assertAlmostEqual(ip.parse_pct("20%"), -0.2)
        self.assertEqual(ip.parse_pct(-0.3), -0.3)
        self.assertEqual(ip.parse_pct(0.3), -0.3)
        self.assertIsNone(ip.parse_pct("abc"))
        self.assertIsNone(ip.parse_pct(None))
        self.assertIsNone(ip.parse_pct("5"))   # 纯数字 5 不在 [-1, 0] / (0, 1]，不是折扣率


if __name__ == "__main__":
    unittest.main()
