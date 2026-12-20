"""Build the three 2024/2025 compilation snapshots from their PDF outlines."""
import argparse
from collections import Counter
import gzip
import hashlib
import json
from pathlib import Path
import re
import shutil
import unicodedata

import pymupdf


REGULATORS = {
    "nfra": ("国家金融监督管理总局", "2025-01-01"),
    "pboc": ("中国人民银行", "2025-01-01"),
    "safe": ("国家外汇管理局", "2024-12-31"),
}
BOOKMARK = re.compile(r"^(?P<status>[（(](?:已废止|将废止|已失效|部分失效|已修改|已修订|暂缺|无正文|参考)[）)])?\s*(?P<number>\d{1,3}(?:[.．]\d+)*)(?:\s*[-–—]+\s*|\s*)")
SAFE_ENTRY = re.compile(r"^(?:\d{1,3}(?:[.．]\d+)*(?:\s+|--+)|\*{2,}\s*|（参考）)")
PREFIX = r"(?:银保监办发|银保监规|银保监发|银监办发|银监规|银监发|银保监办便函|银监办函|保监规|保监发|保监办发|保监厅发|保监函|金办发|金办便函|金办函|金规|金发|金函|银办发|银办函|银发|银函|银货政二|汇综发|汇综函|汇综|汇发|汇函|商财发|财金|国发|国办发|票交所发)"
ISSUER_CODE = r"(?:中国人民银行|人民银行|国家外汇管理局|国家金融监督管理总局|中国银行保险监督管理委员会|中国银行业监督管理委员会|中国保险监督管理委员会|中国银保监会|中国银监会|中国保监会|中国证券监督管理委员会|海关总署|财政部|商务部|国务院|银监会|银保监会|保监会)"
ORDER_PREFIX = rf"(?:{ISSUER_CODE})+(?:令|公告)"
BRACKET_CODE = re.compile(rf"(?:{PREFIX}|{ORDER_PREFIX})[〔\[【（(](?:19|20)\d{{2}}[〕\]】）)]第?\d+号")
ORDER_CODE = re.compile(rf"{ORDER_PREFIX}(?:(?:19|20)\d{{2}}年)?第\d+号")
YEAR = re.compile(r"(?:19|20)\d{2}")
DATE = re.compile(r"((?:19|20)\d\d)年(\d{1,2})月(\d{1,2})日|((?:19|20)\d\d)-(\d{1,2})-(\d{1,2})")
CN_DATE = re.compile(r"[一二][〇○零ＯO一二三四五六七八九]{3}年[一二三四五六七八九十]{1,3}月[一二三四五六七八九十]{1,3}日")
AGENCIES = (
    "国家金融监督管理总局办公厅", "国家金融监督管理总局", "中国银行保险监督管理委员会办公厅",
    "中国银行保险监督管理委员会", "中国银行业监督管理委员会办公厅", "中国银行业监督管理委员会",
    "中国保险监督管理委员会办公厅", "中国保险监督管理委员会", "国家外汇管理局综合司",
    "国家外汇管理局", "中国人民银行办公厅", "中国人民银行", "中国证券监督管理委员会",
    "国务院办公厅", "国务院", "国家发展和改革委员会", "海关总署", "国家税务总局", "财政部", "商务部",
    "上海票据交易所", "银监会", "银保监会", "中国银监会", "中国银保监会", "中国保监会", "总局", "人行", "金监总局", "外汇局",
)
AGENCY = re.compile("|".join(AGENCIES))
ALIAS = {"银监会": AGENCIES[5], "中国银监会": AGENCIES[5], "银保监会": AGENCIES[3], "中国银保监会": AGENCIES[3],
         "中国保监会": AGENCIES[7], "人行": "中国人民银行", "金监总局": "国家金融监督管理总局", "外汇局": "国家外汇管理局"}
ARTICLE = re.compile(r"^(第[一二三四五六七八九十百零〇\d]+条(?:之[一二三四五六七八九十\d]+)?)(.*)$")
CHAPTER = re.compile(r"^第[一二三四五六七八九十百零〇\d]+[章节编篇]")


def compact(value):
    return re.sub(r"[\s\x00-\x1f\u200b\u3000]+", "", value)


def code_in(value):
    return BRACKET_CODE.search(value) or ORDER_CODE.search(value)


def year_agency(code):
    if code.startswith(("银保监", "中国银行保险监督管理委员会")):
        return "中国银行保险监督管理委员会"
    if code.startswith(("银监", "中国银行业监督管理委员会")):
        return "中国银行业监督管理委员会"
    if code.startswith(("保监", "中国保险监督管理委员会")):
        return "中国保险监督管理委员会"
    if code.startswith(("金规", "金发", "金办", "国家金融监督管理总局")):
        return "国家金融监督管理总局"
    if code.startswith(("汇综", "国家外汇管理局", "汇发", "汇函")):
        return "国家外汇管理局"
    if code.startswith(("银发", "银办", "银函", "银货", "中国人民银行")):
        return "中国人民银行"
    if code.startswith(("国务院令", "国发", "国办发")):
        return "国务院"
    return ""


def page_lines(page):
    chunks = []
    flags = pymupdf.TEXTFLAGS_DICT & ~pymupdf.TEXT_PRESERVE_IMAGES
    for block in page.get_text("dict", flags=flags)["blocks"]:
        for line in block.get("lines", []):
            x, y, _, _ = line["bbox"]
            spans = line["spans"]
            text = "".join(span["text"] for span in spans).strip()
            if not text or y < 61 or y > page.rect.height - 34:
                continue
            if re.fullmatch(r"\d{1,4}", text) and max(span["size"] for span in spans) < 8:
                continue
            chunks.append((round(y, 1), round(x, 1), text))
    chunks.sort(key=lambda item: (round(item[0] / 2), item[1]))
    joined = []
    for y, x, text in chunks:
        if joined and abs(joined[-1][0] - y) < 1.7:
            previous_y, previous_text = joined.pop()
            joined.append((previous_y, previous_text + " " + text))
        else:
            joined.append((y, text))
    return joined


def get_entries(pdf, regulator):
    entries = []
    for level, title, page, details in pdf.get_toc(simple=False):
        title = title.strip()
        if page < 1 or not details.get("to"):
            continue
        if regulator == "safe":
            if level > 3 or not SAFE_ENTRY.match(title):
                continue
        elif not BOOKMARK.match(title) or (level > 2):
            continue
        elif level > 1 and float(details["to"].y) < 0:
            continue
        # Duplicate destinations in nested structures are treated as one entry.
        number = BOOKMARK.match(title)
        entries.append((page, round(details["to"].y, 1), title, number["number"] if number else ""))
    entries.sort(key=lambda item: item[:2])
    seen = set()
    unique = []
    for item in entries:
        location = item[:2]
        if location not in seen:
            unique.append(item)
            seen.add(location)
    return unique


def split_title(title, number):
    if number:
        return BOOKMARK.sub("", title, count=1).strip()
    return re.sub(r"^(?:\*{2,}|（参考）)\s*", "", title).strip()


def extract_metadata(bookmark, number, lines, regulator):
    title = compact(split_title(bookmark, number))
    if not title:
        title = compact(lines[0]) if lines else "未识别标题"
    normalized = [compact(line) for line in lines[:13]]
    if normalized:
        head = normalized[0]
        if number:
            head = compact(split_title(head, number))
        else:
            head = compact(split_title(head, ""))
        combined = head
        for line in normalized[1:5]:
            if len(combined) >= len(title) or not title.startswith(combined):
                break
            combined += line
        if combined.startswith(title) and len(combined) <= len(title) + 65:
            title = combined
    initial_title_code = code_in(title)
    code = initial_title_code
    if not code:
        for line in normalized[:6]:
            candidate = code_in(line)
            if candidate and candidate.start() <= 3 and len(line) <= len(candidate[0]) + 8:
                code = candidate
                break
    document_code = unicodedata.normalize("NFKC", code[0]) if code else ""
    if initial_title_code:
        prefix = title[:initial_title_code.start()].rstrip("（([")
        suffix = title[initial_title_code.end():].lstrip("）)]-—:：")
        if len(suffix) >= 5 and len(prefix) < 5:
            title = suffix
        elif len(prefix) >= 5:
            title = prefix
    # Prefer title's issuing-agency prefix, excluding agencies named inside an instrument it cites.
    leading = re.split(r"关于|印发|发布|公告|令|《|办法|条例|规定", title, maxsplit=1)[0]
    agencies = list(dict.fromkeys(ALIAS.get(m[0], m[0]) for m in AGENCY.finditer(leading) if m[0] != "总局"))
    if not agencies and document_code:
        agencies = list(dict.fromkeys(ALIAS.get(m[0], m[0]) for m in AGENCY.finditer(document_code)))
    if not agencies and document_code:
        agency = year_agency(document_code)
        if agency:
            agencies = [agency]
    year_match = YEAR.search(document_code)
    year = int(year_match[0]) if year_match else None
    date = ""
    for value in normalized[:13]:
        match = DATE.fullmatch(value)
        if match:
            parts = match.groups()[:3] if match[1] else match.groups()[3:]
            date = f"{parts[0]}-{int(parts[1]):02d}-{int(parts[2]):02d}"
            year = year or int(parts[0])
            break
        match_cn = CN_DATE.fullmatch(value)
        if match_cn and not year:
            cn_year = value.split("年")[0].translate(str.maketrans("〇○零ＯO一二三四五六七八九", "00000123456789"))
            year = int(cn_year)
            break
    source_status = re.match(r"^[（(]((?:已|将|部分)[^）)]{1,9}|参考)[）)]", bookmark)
    validity = source_status[1] if source_status else ""
    missing_body = re.match(r"^[（(](暂缺|无正文)[）)]", bookmark)
    secondary = re.search(r"政策问答|问题解答|答记者问|政策解读|答疑", title)
    if secondary:
        year = int(date[:4]) if date else None
    return {key: value for key, value in {
        "title": title.strip(" -—:："),
        "regulator": regulator,
        "issuing_agency": "、".join(agencies),
        "issuing_agencies": agencies,
        "related_document_code" if secondary else "document_code": document_code,
        "publish_year": year,
        "publish_date": date,
        "validity": validity,
        "catalog_number": number,
        "coverage_status": missing_body[1] if missing_body else "",
    }.items() if value}


def extract(pdf, regulator):
    entries = get_entries(pdf, regulator)
    first_page = entries[0][0]
    pages = {i: page_lines(pdf[i - 1]) for i in range(first_page, len(pdf) + 1)}
    results = []
    ids = Counter()
    for index, (start, y_start, bookmark, number) in enumerate(entries):
        end, y_end = entries[index + 1][:2] if index + 1 < len(entries) else (len(pdf), float("inf"))
        parts, articles, lines = [], [], []
        for page in range(start, end + 1):
            texts = [line for y, line in pages[page]
                     if (page != start or y >= y_start - 2.9) and (page != end or y < y_end - 2.9)]
            if not texts:
                continue
            parts.append({"page": page, "text": "\n".join(texts)})
            lines.extend(texts)
            for line in texts:
                value = compact(line)
                match = ARTICLE.match(value)
                if match or CHAPTER.match(value):
                    articles.append({"id": f"p{page}-a{len(articles) + 1}", "label": match[1] if match else value[:65], "page": page})
        metadata = extract_metadata(bookmark, number, lines, regulator)
        raw_id = number.replace(".", "-").replace("．", "-") or f"ref-{start}"
        ids[raw_id] += 1
        record_id = f"{regulator}-{raw_id}" + (f"-{ids[raw_id]}" if ids[raw_id] > 1 else "")
        title = metadata.pop("title")
        if metadata.get("coverage_status"):
            parts, articles = [], []
        metadata.update({"source_id": regulator, "source_page_start": start,
                         "source_page_end": parts[-1]["page"] if parts else start,
                         "source_as_of": REGULATORS[regulator][1], "source_title": bookmark,
                         "body_available": bool(parts), "article_count": len(articles)})
        results.append(({"id": record_id, "kind": "document", "title": title, "data": metadata},
                        {"id": record_id, "pages": parts, "sections": articles}))
    return results


def main():
    parser = argparse.ArgumentParser()
    for regulator in REGULATORS:
        parser.add_argument(f"--{regulator}", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    sources, nodes = [], []
    for regulator, (agency, as_of) in REGULATORS.items():
        path = getattr(args, regulator)
        with pymupdf.open(path) as pdf:
            results = extract(pdf, regulator)
            with path.open("rb") as source:
                sha256 = hashlib.file_digest(source, "sha256").hexdigest()
            sources.append({"id": regulator, "agency": agency, "as_of": as_of, "filename": path.name,
                            "sha256": sha256,
                            "page_count": len(pdf), "document_count": len(results)})
        nodes.extend(node for node, _ in results)
        with (args.output / f"{regulator}.jsonl.gz").open("wb") as file:
            with gzip.GzipFile(fileobj=file, filename="", mtime=0, mode="wb") as archive:
                for _, content in results:
                    archive.write((json.dumps(content, ensure_ascii=False, separators=(",", ":")) + "\n").encode())
        shutil.copyfile(path, args.output / f"{regulator}.pdf")
        print(regulator, len(results), "years", sum("publish_year" in n["data"] for n, _ in results),
              "agencies", sum("issuing_agency" in n["data"] for n, _ in results), flush=True)
    (args.output / "index.json").write_text(json.dumps({"sources": sources, "nodes": nodes}, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf8")


if __name__ == "__main__":
    main()
