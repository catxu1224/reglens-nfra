"""Extract reviewable content from a RegWiki upload, without executing macros or formulas."""
import io
import itertools
import json
import sys
import zipfile


def preview(text, limit=36000):
    text = text.strip()
    if not text:
        raise ValueError("未提取到正文，请检查文件是否为扫描件或空文档。")
    clipped = text.encode("utf-8")[:limit].decode("utf-8", errors="ignore")
    return {"plain_text": clipped}, {"characters": len(text), "truncated": len(clipped) < len(text)}


def check_archive(data):
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        entries = archive.infolist()
        if len(entries) > 2500 or sum(entry.file_size for entry in entries) > 64 * 1024 * 1024:
            raise ValueError("文件解压后的体积或条目数量超过处理上限。")


def parse(data, suffix):
    if suffix == ".txt":
        return preview(data.decode("utf-8-sig"))
    if suffix == ".pdf":
        from pypdf import PdfReader

        reader = PdfReader(io.BytesIO(data))
        if reader.is_encrypted or len(reader.pages) > 150:
            raise ValueError("请使用未加密、150 页以内的 PDF。")
        fields, stats = preview("\n\n".join(page.extract_text() or "" for page in reader.pages))
        return fields, {**stats, "pages": len(reader.pages)}

    check_archive(data)

    if suffix == ".docx":
        from docx import Document

        document = Document(io.BytesIO(data))
        paragraphs = [p.text for p in document.paragraphs if p.text.strip()]
        tables = ["\n".join(" | ".join(cell.text for cell in row.cells) for row in table.rows) for table in document.tables]
        fields, stats = preview("\n\n".join(paragraphs + tables))
        return fields, {**stats, "paragraphs": len(paragraphs), "tables": len(tables)}

    from openpyxl import load_workbook

    workbook = load_workbook(io.BytesIO(data), read_only=True, data_only=True, keep_links=False)
    try:
        sheets = []
        for sheet in workbook.worksheets[:30]:
            rows = list(itertools.islice(sheet.iter_rows(max_col=min(sheet.max_column or 40, 40), values_only=True), 11))
            sheets.append({"name": sheet.title, "rows": sheet.max_row, "columns": sheet.max_column,
                           "preview": [[str(cell)[:100] if cell is not None else "" for cell in row] for row in rows]})
        if not any(cell for sheet in sheets for row in sheet["preview"] for cell in row):
            raise ValueError("工作簿的预览范围内没有数据。")
        return {}, {"sheets": sheets, "sheet_count": len(workbook.worksheets)}
    finally:
        workbook.close()


def workbook_view(data, options):
    from openpyxl import load_workbook

    check_archive(data)
    book = load_workbook(io.BytesIO(data), read_only=True, data_only=True, keep_links=False)
    try:
        visible = [s for s in book.worksheets if s.sheet_state == "visible"]
        if not visible:
            raise ValueError("工作簿没有可见工作表。")
        sheet_index = min(options.get("sheet", 0), len(visible) - 1)
        sheet = visible[sheet_index]
        if sheet.max_column is None:
            sheet.calculate_dimension(force=True)
        total_columns = sheet.max_column or 1
        start = min(options.get("column", 0), total_columns - 1)
        end = min(start + 32, total_columns)
        query = options.get("q", "").casefold()
        filter_column = options.get("filterColumn", 0)
        offset = options.get("offset", 0)
        filters = options.get("filters", [])
        facet_column = options.get("facetColumn", 0)
        facet_query = options.get("facetQuery", "").casefold()
        columns = [(item["column"], set(item.get("values", [])), item.get("contains", "").casefold())
                   for item in filters if item["column"] != facet_column]

        def cell(value):
            return str(value)[:220] if value is not None else ""

        def value_at(row, column):
            return cell(row[column - 1]) if column <= len(row) else ""

        row_stream = sheet.iter_rows(values_only=True)
        header = next(row_stream, ())
        found = 0
        rows = []
        choices = set()
        has_more_choices = False
        for number, row in enumerate(row_stream, 2):
            if query:
                values = row if not filter_column else row[filter_column - 1:filter_column]
                if not any(query in str(value).casefold() for value in values if value is not None):
                    continue
            if any((selected and value_at(row, col) not in selected)
                   or (contains and contains not in value_at(row, col).casefold())
                   for col, selected, contains in columns):
                continue
            if facet_column:
                candidate = value_at(row, facet_column)
                if facet_query in candidate.casefold():
                    choices.add(candidate)
                    if len(choices) > 120:
                        has_more_choices = True
                        break
                continue
            if found >= offset:
                rows.append({"number": number, "cells": [cell(value) for value in row[start:end]]})
            found += 1
            if len(rows) > 50:
                break
        if facet_column:
            return {"values": sorted(choices, key=lambda value: (value != "", value.casefold(), value))[:120],
                    "more": has_more_choices}
        return {"sheets": [s.title for s in visible], "sheet": sheet_index, "rows": rows[:50],
                "headers": [cell(value) for value in header[start:end]], "hasNext": len(rows) > 50,
                "columns": total_columns, "column": start, "columnEnd": end,
                "rowCount": sheet.max_row, "offset": offset}
    finally:
        book.close()


def document_view(data, suffix, options):
    if suffix == ".pdf":
        from pypdf import PdfReader

        reader = PdfReader(io.BytesIO(data))
        if reader.is_encrypted or not reader.pages or len(reader.pages) > 150:
            raise ValueError("请使用未加密、150 页以内的 PDF。")
        headings = []
        def read_outline(outline, level=1):
            if level > 8 or len(headings) >= 180:
                return
            for entry in outline:
                if len(headings) >= 180:
                    break
                if isinstance(entry, list):
                    read_outline(entry, level + 1)
                else:
                    try:
                        number = reader.get_destination_page_number(entry) + 1
                    except (TypeError, ValueError, KeyError, AttributeError):
                        continue
                    if 1 <= number <= len(reader.pages):
                        headings.append({"title": str(entry.title)[:180], "page": number, "level": level})
        try:
            read_outline(reader.outline)
        except Exception:
            headings = []
        if options.get("continuous"):
            pages = [{"page": i, "text": page.extract_text() or ""}
                     for i, page in enumerate(reader.pages, 1)]
            return {"pages": pages, "headings": headings}
        page = min(max(1, options.get("page", 1)), len(reader.pages))
        return {"page": page, "pageCount": len(reader.pages), "headings": headings,
                "text": (reader.pages[page - 1].extract_text() or "")[:180000]}

    if suffix == ".txt":
        content = data.decode("utf-8-sig").strip()
        return {"blocks": [{"text": content[:220000], "level": 0}], "truncated": len(content) > 220000}

    from docx import Document
    from docx.text.paragraph import Paragraph
    import re

    check_archive(data)
    doc = Document(io.BytesIO(data))
    blocks = []
    length = 0
    truncated = False
    for item in doc.iter_inner_content():
        level = 0
        if isinstance(item, Paragraph):
            content = item.text.strip()
            style = item.style
            match = re.match(r"(?:Heading|标题)\s*([1-9])", style.name if style else "", re.I)
            outline = item._p.xpath("./w:pPr/w:outlineLvl/@w:val")
            if outline and outline[0].isdigit() and int(outline[0]) < 9:
                level = int(outline[0]) + 1
            elif match:
                level = int(match.group(1))
            elif re.match(r"^第[一二三四五六七八九十百千0-9]+[章节]\s*", content):
                level = 1
        else:
            content = "\n".join(" | ".join(cell.text for cell in row.cells) for row in item.rows)
        if content:
            if length + len(content) > 220000 or len(blocks) >= 3500:
                truncated = True
                break
            length += len(content)
            blocks.append({"text": content, "level": level})
    return {"blocks": blocks, "truncated": truncated}


def structured_sheets(data):
    """Read complete visible worksheets. Keep row numbers and positional column identity."""
    from openpyxl import load_workbook
    from openpyxl.utils import get_column_letter

    check_archive(data)
    book = load_workbook(io.BytesIO(data), read_only=True, data_only=False, keep_links=False)
    cached = load_workbook(io.BytesIO(data), read_only=True, data_only=True, keep_links=False)
    result = []
    budget = 10000000
    try:
        for sheet in book.worksheets:
            if sheet.sheet_state != "visible":
                continue
            sheet.reset_dimensions()
            values = cached[sheet.title]
            values.reset_dimensions()
            rows = []
            formulas, excluded = set(), set()
            for number, (row, saved) in enumerate(zip(sheet.iter_rows(), values.iter_rows()), 1):
                if number > 150000 or len(row) > 512:
                    raise ValueError("工作簿超出结构化分析容量。")
                cells = []
                for i, cell in enumerate(row):
                    if cell.data_type == "f":
                        formulas.add(i)
                        cell = saved[i]
                        if cell.value is None:
                            excluded.add(i)
                    if cell.data_type == "e":
                        excluded.add(i)
                    cells.append("" if cell.value is None else str(cell.value).strip())
                while cells and not cells[-1]:
                    cells.pop()
                if cells:
                    budget -= sum(map(len, cells)) + len(cells) * 6 + 16
                    if budget < 0:
                        raise ValueError("工作簿超出结构化分析容量。")
                    rows.append([number, cells])
            start = next((i for i, (_, cells) in enumerate(rows[:12]) if sum(map(bool, cells)) >= 2), None)
            if start is None:
                continue
            line, header = rows[start]
            header = header.copy()
            # Multiple repeated subcolumns under merged parent headings (e.g. A集合, B集合).
            if start + 1 < len(rows):
                next_line, sub = rows[start + 1]
                labels = [v for v in sub if v]
                if len(labels) >= 4 and len(set(labels)) * 2 <= len(labels) and not sub[0] and sub.count("数据项编码") >= 2:
                    parent = ""
                    for i, label in enumerate(sub):
                        if i == len(header):
                            header.append("")
                        parent = header[i] or parent
                        if label:
                            header[i] = parent + "/" + label
                    start += 1
                    line = next_line
            width = max(len(r) for _, r in rows[start:])
            columns = {get_column_letter(i + 1): (header[i] if i < len(header) and header[i] else "未命名列")
                       for i in range(width) if i not in excluded}
            result.append({"name": sheet.title, "index": sum(s.sheet_state == "visible" for s in book.worksheets[:book.worksheets.index(sheet)]),
                           "cached": [get_column_letter(i + 1) for i in sorted(formulas - excluded)], "header": line, "columns": columns, "rows": rows[start + 1:],
                           "excluded": [get_column_letter(i + 1) for i in sorted(excluded)]})
        return {"sheets": result}
    finally:
        cached.close()
        book.close()


def table_inventory(data):
    """Count only explicit table inventories, never field lists or preview rows."""
    from openpyxl import load_workbook

    check_archive(data)
    book = load_workbook(io.BytesIO(data), read_only=True, data_only=False, keep_links=False)
    try:
        sheets = [s for s in book.worksheets if s.sheet_state == "visible"
                  and any(word in s.title for word in ("表清单", "表目录", "报表列表", "表一览"))
                  and not any(word in s.title for word in ("字段", "变更", "差异", "新增", "删除", "废止"))]
        if len(sheets) != 1:
            return {}
        sheet = sheets[0]
        # Ignore stale Excel used-range metadata and stream to the actual end.
        sheet.reset_dimensions()
        rows = enumerate(sheet.iter_rows(values_only=False), 1)
        ids = ("表编号", "表号", "报表编号", "报表编码", "数据表编号", "表编码", "表代码", "报表代码")
        names = ("数据表名称", "报表名称", "表名称", "表名")
        for line, row in itertools.islice(rows, 12):
            header = [str(c.value or "").strip() for c in row]
            code = next((header.index(key) for key in ids if key in header), None)
            name = next((header.index(key) for key in names if key in header), None)
            if code is not None and name is not None:
                break
        else:
            return {}
        if any(h in header for h in ("字段名", "数据项编码", "字段编码", "字段名称")):
            return {}
        topic = next((header.index(key) for key in ("数据主题名称", "数据主题", "报表类别") if key in header), None)
        records, groups = {}, {}
        first, last, count = None, None, 0
        for line, row in rows:
            def value(index):
                if index is None or index >= len(row) or row[index].value is None:
                    return ""
                if row[index].data_type in ("f", "e"):
                    raise ValueError("工作簿的统计列含公式或错误值。")
                return str(row[index].value).strip()

            key, title = value(code), value(name)
            if not key and not title:
                if any(c.value is not None and str(c.value).strip() for c in row):
                    return {}
                continue
            if key == header[code] and title == header[name]:
                continue
            if not key or not title or key in ("合计", "总计", "小计") or title in ("合计", "总计", "小计"):
                return {}
            group = value(topic)
            if key in records and records[key] != (title, group):
                return {}
            first, last, count = first or line, line, count + 1
            if key not in records:
                records[key] = (title, group)
                groups[group] = groups.get(group, 0) + 1
        if not records:
            return {}
        return {"sheet": sheet.title, "column": header[code], "first": first, "last": last,
                "rows": count, "total": len(records),
                "groups": groups if "" not in groups and len(groups) <= 20 and all(len(k) <= 40 for k in groups) else {}}
    finally:
        book.close()


def search_content(data, suffix):
    limit = 120000
    if suffix == ".txt":
        return data.decode("utf-8-sig").strip()[:limit]
    if suffix == ".pdf":
        from pypdf import PdfReader
        reader = PdfReader(io.BytesIO(data))
        if reader.is_encrypted or len(reader.pages) > 150:
            raise ValueError("请使用未加密、150 页以内的 PDF。")
        parts = []
        size = 0
        for page in reader.pages:
            text = (page.extract_text() or "").strip()
            parts.append(text[:limit - size])
            size += len(text) + 2
            if size >= limit:
                break
        return "\n\n".join(parts)[:limit]
    if suffix == ".docx":
        blocks = document_view(data, suffix, {})["blocks"]
        return "\n".join(block["text"] for block in blocks)[:limit]

    from openpyxl import load_workbook

    check_archive(data)
    workbook = load_workbook(io.BytesIO(data), read_only=True, data_only=True, keep_links=False)
    try:
        # Preserve a row's field names and values together, and share the budget across visible sheets.
        sheets = [sheet for sheet in workbook.worksheets if sheet.sheet_state == "visible"]
        budget = limit // max(1, len(sheets))
        parts = []
        for sheet in sheets:
            rows = sheet.iter_rows(values_only=True)
            header = next(rows, ())
            size = 0
            for line_number, row in enumerate(rows, 2):
                fields = [f"{header[i]}：{value}" if i < len(header) and header[i] is not None else str(value)
                          for i, value in enumerate(row) if value is not None and str(value).strip()]
                if not fields:
                    continue
                line = f"{sheet.title} 第{line_number}行：" + "；".join(fields)
                parts.append(line[:max(0, budget - size)])
                size += len(line) + 1
                if size >= budget:
                    break
        return "\n".join(parts)[:limit]
    finally:
        workbook.close()


try:
    data = sys.stdin.buffer.read()
    suffix = sys.argv[1]
    if len(sys.argv) > 2:
        options = json.loads(sys.argv[2])
        if options.get("structure") and suffix == ".xlsx":
            result = structured_sheets(data)
        elif options.get("inventory") and suffix == ".xlsx":
            result = table_inventory(data)
        elif options.get("search"):
            result = {"text": search_content(data, suffix)}
        else:
            result = workbook_view(data, options) if suffix == ".xlsx" else document_view(data, suffix, options)
    else:
        fields, summary = parse(data, suffix)
        result = {"fields": fields, "summary": summary}
    print(json.dumps(result, ensure_ascii=False))
except ModuleNotFoundError:
    print(json.dumps({"error": "服务器缺少文件解析依赖。"}, ensure_ascii=False))
except UnicodeDecodeError:
    print(json.dumps({"error": "TXT 文件须使用 UTF-8 编码。"}, ensure_ascii=False))
except Exception as exc:
    known_error = str(exc) if type(exc) is ValueError and str(exc).startswith(("未提取", "请使用", "文件解压", "工作簿")) else "无法读取文件，请检查格式和文件完整性。"
    print(json.dumps({"error": known_error}, ensure_ascii=False))
