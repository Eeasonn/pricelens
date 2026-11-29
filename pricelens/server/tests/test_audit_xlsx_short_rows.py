#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""审计修复（2026-11-29 审计修复 P2-41）：xlsx 短行触发 IndexError，read_config_tables 吞掉异常后
整本配置表静默回退——匹配表和上一代配置全部失效且无报错。

人工在 Excel / WPS 里保存时，尾部空且无样式的单元格通常不写进 XML，数据行就比表头短。
合成工作簿（表头 7 列、数据行只写前 4 格）复现。现网工作簿都是满宽，未触发。

运行：cd pricelens && python3 -X utf8 -m unittest discover -s server/tests
"""
import os
import sys
import tempfile
import unittest
import zipfile

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import ingest_pack as ip  # noqa: E402
import xlsx_reader  # noqa: E402

NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'


def _workbook(sheets):
    """最小 xlsx：{表名: [[单元格字符串], ...]}，单元格按行序写成 inlineStr（不写尾部空格）"""
    def col(i):
        s = ""
        i += 1
        while i:
            i, rem = divmod(i - 1, 26)
            s = chr(65 + rem) + s
        return s
    files = {
        "[Content_Types].xml": '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
                              '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
                              '<Default Extension="xml" ContentType="application/xml"/>'
                              '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
                              + "".join(f'<Override PartName="/xl/worksheets/sheet{i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' for i in range(len(sheets)))
                              + '</Types>',
        "_rels/.rels": '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
                       '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>',
        "xl/workbook.xml": '<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" '
                           'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>'
                           + "".join(f'<sheet name="{name}" sheetId="{i + 1}" r:id="rId{i + 1}"/>' for i, name in enumerate(sheets))
                           + '</sheets></workbook>',
        "xl/_rels/workbook.xml.rels": '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
                                      + "".join(f'<Relationship Id="rId{i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet{i + 1}.xml"/>' for i in range(len(sheets)))
                                      + '</Relationships>',
    }
    for i, (name, rows) in enumerate(sheets.items()):
        xml = f'<?xml version="1.0"?><worksheet xmlns="{NS}"><sheetData>'
        for ri, row in enumerate(rows, 1):
            cells = "".join(
                f'<c r="{col(ci)}{ri}" t="inlineStr"><is><t>{v}</t></is></c>' for ci, v in enumerate(row) if v is not None)
            xml += f'<row r="{ri}">{cells}</row>'
        xml += '</sheetData></worksheet>'
        files[f"xl/worksheets/sheet{i + 1}.xml"] = xml
    return files


class T01ShortRows(unittest.TestCase):
    HEAD = ["country", "brand", "model", "color_size", "info", "category1", "note"]
    ROWS = [
        ["SA", "HUAWEI", "MatePad T", '12+256 GB/13.2"'],                   # 只写了前 4 格（尾部空格未保存）
        ["SA", "HUAWEI", "MatePad T", '12+512 GB/13.2"', "Black", "12+512 GB", "满宽"],
        ["SA", "HUAWEI", "MatePad T"],                                     # 只写了前 3 格
    ]

    def _path(self):
        tmp = tempfile.NamedTemporaryFile(suffix=".xlsx", delete=False)
        tmp.close()
        with zipfile.ZipFile(tmp.name, "w", zipfile.ZIP_DEFLATED) as z:
            for n, content in _workbook({"匹配表(补录)": [self.HEAD, *self.ROWS]}).items():
                z.writestr(n, content)
        self.addCleanup(os.remove, tmp.name)
        return tmp.name

    def test_short_rows_do_not_raise_and_read_as_blank(self):
        dicts = xlsx_reader.read_sheet_dicts(self._path(), "匹配表(补录)")
        self.assertEqual(len(dicts), 3)
        self.assertEqual(dicts[0]["color_size"], '12+256 GB/13.2"')
        self.assertEqual(dicts[0].get("note", None), "")    # 缺的格 = 空，与 CSV 形态一致
        self.assertEqual(dicts[0]["info"], "")
        self.assertEqual(dicts[2]["category1"], "")
        self.assertEqual(dicts[1]["note"], "满宽")

    def test_read_config_tables_does_not_silently_fall_back(self):
        cfg = ip.read_config_tables(self._path())
        self.assertIsNotNone(cfg, "短行工作簿不应让整本配置表回退")
        self.assertEqual(len(cfg["matchRows"]), 3)


class T02ReadFailureIsVisible(unittest.TestCase):
    def test_corrupt_workbook_failure_is_logged_not_swallowed(self):
        import io, contextlib, shutil
        d = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, d, True)
        path = os.path.join(d, "config_tables.xlsx")   # 用部署里的真实文件名
        with open(path, "wb") as fh:
            fh.write(b"not a zip")
        buf = io.StringIO()
        with contextlib.redirect_stderr(buf):
            cfg = ip.read_config_tables(path)
        self.assertIsNone(cfg)                       # 坏档仍回退（保旧包继续服务）
        log = buf.getvalue()
        self.assertIn("config_tables.xlsx", log)     # 点名是哪本表
        self.assertIn("BadZipFile", log)             # 带上原因
        self.assertIn("[pricelens-server]", log)     # 服务器窗口可见，不能静默


if __name__ == "__main__":
    unittest.main()
