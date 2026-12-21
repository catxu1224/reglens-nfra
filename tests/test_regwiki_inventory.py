import io
import json
import pathlib
import subprocess
import sys
import unittest

try:
    from openpyxl import Workbook
except ImportError:
    Workbook = None

parser = pathlib.Path(__file__).resolve().parents[1] / "scripts" / "regwiki_parse.py"


@unittest.skipUnless(Workbook, "requires requirements-regwiki.txt")
class InventoryTest(unittest.TestCase):
    def setUp(self):
        self.book = Workbook()
        self.sheet = self.book.active
        self.sheet.title = "测试报表清单"
        self.sheet.append(["数据主题名称", "表编号", "数据表名称"])
        self.sheet.append(["机构", "1.1", "机构信息"])
        self.book.create_sheet("字段清单").append(["表号", "表名", "数据项编码"])
        self.book.create_sheet("旧表清单").sheet_state = "hidden"

    def count(self):
        data = io.BytesIO()
        self.book.save(data)
        return json.loads(subprocess.check_output(
            [sys.executable, "-I", str(parser), ".xlsx", '{"inventory":true}'], input=data.getvalue()))

    def test_full_sheet_distinct_counts(self):
        self.sheet.append(["机构", "1.1", "机构信息"])
        self.sheet.append([])
        for i in range(100):
            self.sheet.append(["客户", f"2.{i}", "客户信息" + str(i)])
        result = self.count()
        self.assertEqual(result["total"], 101)
        self.assertEqual(result["rows"], 102)
        self.assertEqual(result["last"], 104)
        self.assertEqual(result["groups"], {"机构": 1, "客户": 100})

    def test_ambiguous_sheets_and_conflicting_codes(self):
        self.sheet.append(["客户", "1.1", "不同表名"])
        self.assertNotIn("total", self.count())
        self.sheet.delete_rows(3)
        self.book.create_sheet("另一个表清单")
        self.assertNotIn("total", self.count())

    def test_missing_code(self):
        self.sheet.append(["客户", None, "客户信息"])
        self.assertNotIn("total", self.count())

    def test_structure_preserves_positions_and_ignores_hidden_or_uncached_formulas(self):
        sheet = self.book.create_sheet("一致性")
        sheet.append(["说明文字"])
        sheet.append(["校验规则编码", "A集合", None, "B集合", None, "计算结果"])
        sheet.append([None, "表名", "数据项编码", "表名", "数据项编码"])
        sheet.append(["R1", "表1", "A1", "表2", "A2", "=1+1"])
        data = io.BytesIO()
        self.book.save(data)
        sheets = json.loads(subprocess.check_output(
            [sys.executable, "-I", str(parser), ".xlsx", '{"structure":true}'], input=data.getvalue()))["sheets"]
        self.assertEqual([s["name"] for s in sheets], ["测试报表清单", "字段清单", "一致性"])
        self.assertEqual(sheets[-1]["columns"]["E"], "B集合/数据项编码")
        self.assertNotIn("F", sheets[-1]["columns"])
        self.assertEqual(sheets[-1]["rows"][0][0], 4)
