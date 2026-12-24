#!/usr/bin/env python3
"""Import newly published NFRA notices into the versioned incremental seed."""

from __future__ import annotations

import argparse
import csv
import hashlib
import json
import os
import re
from collections import Counter, defaultdict
from datetime import date, datetime, timedelta
from pathlib import Path
from urllib.parse import parse_qs, urlparse
from zoneinfo import ZoneInfo

ROOT = Path(__file__).resolve().parent.parent
from enrich_penalties import institution_type, multi_match, punishment_types, RISK_RULES, CAUSE_RULES
from restructure_penalties import build_row, clean, formalize_company, is_person_subject
import nfra_site

BUSINESS = [
    "被处罚单位（公司）", "被处罚单位（分行）", "被处罚个人", "机构类型", "机构大类",
    "文号", "地区", "机关", "违法违规事实", "处罚决定", "处罚对象", "处罚依据",
    "处罚金额", "发布时间", "合规风险点", "处罚类型", "处罚案由", "处罚机关",
    "处罚书url", "update_time",
]
HEADERS = ["source_key", "seed_row_number", *BUSINESS]
OUTPUT = ROOT / "seeds" / "nfra_penalties_incremental.csv"
BASELINE = ROOT / "seeds" / "nfra_penalties.csv"
NOTICE_DATE_START = "2026-11-05"
PERSON_ACTION = re.compile(r"给予|予以|分别|警告|罚款|处以|禁止|终身|没收|责令|取消")
INSTITUTION_TARGET = re.compile(r"公司|银行|联社|信用社|支行|分行|机构|该行|该联社|财务|信托")


def doc_id(row: dict[str, str]) -> str:
    return parse_qs(urlparse(row["处罚书url"]).query).get("docId", [""])[0]


def amount_yuan(decision: str) -> str:
    """Sum separately stated fines, without counting a number twice."""
    expressions = [
        r"(?:罚款|处以|并处|处罚|合计)\s*(?:共计|合计)?\s*(?:人民币)?\s*([\d,]+(?:\.\d+)?)\s*(亿|万|千)?\s*元",
        r"([\d,]+(?:\.\d+)?)\s*(亿|万|千)?\s*元\s*罚款",
    ]
    spans: dict[tuple[int, int], float] = {}
    for pattern in expressions:
        for match in re.finditer(pattern, decision):
            value = float(match.group(1).replace(",", "")) * {"亿": 1e8, "万": 1e4, "千": 1e3, None: 1}[match.group(2)]
            if any(not (match.end() <= start or match.start() >= end) for start, end in spans):
                continue
            spans[(match.start(), match.end())] = value
    total = sum(spans.values(), 0.0)
    return str(int(total)) if total.is_integer() and spans else (str(total) if spans else "")


def decision_parts(text: str) -> tuple[str, str, str]:
    institution: list[str] = []
    persons: list[str] = []
    names: list[str] = []
    for part in re.split(r"(?=对\s*)", text):
        part = clean(part)
        if not part:
            continue
        if not part.startswith("对"):
            institution.append(part)
            continue
        target = PERSON_ACTION.split(part[1:], maxsplit=1)[0].strip(" ：:，,。；; ")
        target = re.sub(r"^(?:相关)?责任人员?\s*", "", target)
        if INSTITUTION_TARGET.search(target):
            institution.append(part)
        else:
            persons.append(part)
            name = re.sub(r"(?:分别|合计|共计)$", "", target).strip()
            if name and name not in {"其", "该", "相关责任人"}:
                names.append(name)
    return "；".join(institution), "；".join(persons), "、".join(dict.fromkeys(names))


def raw_for(source: dict[str, str]) -> dict[str, str]:
    return {
        "被处罚单位（公司）": source.get("party_name", ""),
        "文号": source.get("decision_no", ""),
        "违法违规事实": source.get("violation_text", ""),
        "处罚决定": source.get("penalty_text", ""),
        "处罚依据": source.get("legal_basis", ""),
        "处罚机关": source.get("decision_authority", ""),
        "机关": source.get("decision_authority", "") or source.get("publishing_source", ""),
        "发布时间": source["published_date"],
        "处罚书url": source["notice_url"],
    }


def canonical_company(subject: str, known: list[tuple[str, str]]) -> tuple[str, str]:
    prefix = re.sub(r"\s+", "", subject)
    for company, branch in known:
        short = re.sub(r"(股份有限公司|有限责任公司|有限公司|保险)", "", company)
        aliases = ("国寿财险",) if company.startswith("中国人寿财产保险") else ()
        for candidate in (company[:4], short[:4], company.replace("中国", "")[:4], *aliases):
            if len(candidate) >= 3 and candidate in prefix:
                local_branch = re.search(r"(?:人寿|财险|银行)([^（）()]{2,30}?)(?:保险代理人|客户经理|副总经理|总经理|行长)", subject)
                return company, clean(local_branch.group(1)) if local_branch else (branch if branch and branch in subject else "")
    return known[0] if len(known) == 1 else ("", "")


def classify(source: dict[str, str], group: list[dict[str, str]], index: int,
             known: list[tuple[str, str]]) -> list[tuple[str, dict[str, str]]]:
    raw = raw_for(source)
    subject = raw["被处罚单位（公司）"]
    institution_text, person_text, names = decision_parts(raw["处罚决定"])
    combined = bool(
        institution_text and person_text and names and not is_person_subject(subject)
    )
    components: list[tuple[str, dict[str, str]]] = []
    former_employee = re.match(r"^原(.+?公司)员工([^\s，,。；;]+)$", subject)
    if former_employee:
        person_raw = dict(raw)
        person_raw.update({
            "__force_person": "1", "__subject": former_employee.group(2),
            "__person": former_employee.group(2), "__unit": (former_employee.group(1), ""),
        })
        components.append(("person", build_row(person_raw, group, index)))
    elif not combined or institution_text:
        institution_raw = dict(raw)
        if combined:
            institution_raw["处罚决定"] = institution_text
        built = build_row(institution_raw, group, index)
        components.append(("institution" if built["处罚对象"] == "机构" else "person", built))
    if combined and person_text and names:
        person_raw = dict(raw)
        person_raw.update({
            "__force_person": "1", "__subject": names, "__person": names,
            "__decision": person_text,
        })
        company = components[0][1]["被处罚单位（公司）"] if components else ""
        branch = components[0][1]["被处罚单位（分行）"] if components else ""
        if not company or company == "未识别":
            company, branch = canonical_company(subject, known)
        person_raw["__unit"] = (company, branch)
        built = build_row(person_raw, group, index)
        components.append(("person", built))
    if combined and person_text and not names:
        raise ValueError(f"Could not extract person from {source['doc_id']} row {source.get('source_row_no')}")
    for _, row in components:
        if row["处罚对象"] == "个人":
            name = re.split(r"[（(\[【]", row["被处罚个人"], maxsplit=1)[0].strip()
            name = re.sub(r"^原.*?员工", "", name)
            if name:
                row["被处罚个人"] = name
            needs_link = row["被处罚单位（公司）"] == "未识别" or (
                row["被处罚单位（公司）"] not in {c for c, _ in known}
                and (not row["被处罚单位（公司）"].endswith(("公司", "联社")) or row["被处罚单位（公司）"].startswith("国寿财险"))
            )
            if needs_link:
                company, branch = canonical_company(subject, known)
                if company:
                    row["被处罚单位（公司）"] = company
                    row["被处罚单位（分行）"] = branch
        row["被处罚单位（公司）"] = re.sub(r"、分支机构$", "", row["被处罚单位（公司）"])
        company = row["被处罚单位（公司）"]
        row["机构类型"] = institution_type(company if company != "未识别" else subject)
        row["机构大类"] = "保险" if row["机构类型"] == "保险业金融机构" else (
            "银行" if "银行" in row["机构类型"] or row["机构类型"] == "农村信用联社" else "其他"
        )
        row["处罚金额"] = amount_yuan(row["处罚决定"])
        row["处罚类型"] = punishment_types(row["处罚决定"])
        if row["合规风险点"] == "未识别":
            row["合规风险点"] = multi_match(row["违法违规事实"] + " " + row["处罚决定"], RISK_RULES) or "未识别"
        if row["处罚案由"] in ("未识别", "其他") and row["违法违规事实"]:
            row["处罚案由"] = multi_match(row["违法违规事实"], CAUSE_RULES) or "其他"
        if row["处罚案由"] == "其他":
            for label, pattern in (
                ("财务会计资料不真实", r"虚列费用|财务数据不真实|财务数据不准确"),
                ("未按规定办理行政许可、备案或报告", r"未经.*(?:批准|审批).*?(?:分支机构|营业场所)|未经批准设立分支机构"),
                ("保险销售或中介业务违规", r"垫付保费|引诱投保人|保费回扣|保险代理"),
                ("数据质量管理不到位", r"客户信息不真实|客户信息不完整"),
                ("贷前调查不尽职", r"贷款审查不审慎"),
                ("支付结算或银行卡业务违规", r"承兑汇票|票据业务"),
                ("个人任职或履职责任", r"利用职务便利收受贿赂"),
            ):
                if re.search(pattern, row["违法违规事实"]):
                    row["处罚案由"] = label
                    break
        if source["doc_id"] == "1278360":
            row["地区"] = {
                "民生人寿保险股份有限公司": "北京市",
                "中国人民保险集团股份有限公司": "北京市",
            }.get(company, row["地区"])
        row["处罚书url"] = source["notice_url"]
    return components


def load_seed(path: Path) -> list[dict[str, str]]:
    if not path.exists():
        return []
    with path.open(encoding="utf-8-sig", newline="") as handle:
        reader = csv.DictReader(handle)
        if reader.fieldnames != HEADERS:
            raise ValueError(f"Unexpected seed header: {path}")
        return list(reader)


def save_seed(path: Path, rows: list[dict[str, str]]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_suffix(".tmp")
    with temp.open("w", encoding="utf-8-sig", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=HEADERS, lineterminator="\n")
        writer.writeheader()
        writer.writerows(rows)
    os.replace(temp, path)


PARSER_VERSION = '2026-12-24.1'


def exclusion_reason(title):
    if '行政处罚事先告知书送达公告' in title and '决定书' not in title:
        return '处罚事先告知，尚非处罚决定'
    if title.endswith('终止营业的批复') and '罚' not in title:
        return '终止营业批复'
    return None


def source_slots(rows):
    """Preserve legacy IDs unless explicit and positional serials collide."""
    slots = [str(r.get('source_row_no') or i+1) for i,r in enumerate(rows)]
    counts = Counter(slots)
    explicit = Counter(str(r['source_row_no']) for r in rows if r.get('source_row_no'))
    for slot,row in zip(slots,rows):
        if counts[slot]>1 and (not row.get('source_row_no') or explicit[slot]>1):
            identity = row.get('decision_no') or '|'.join(row.get(k) or '' for k in
                        ('party_name','violation_text','penalty_text'))
            slot += ':' + hashlib.sha256(re.sub(r'\s+', '', identity).encode()).hexdigest()
        yield slot


def main() -> None:
    from crawl_seed import replace_notice
    import time
    parser=argparse.ArgumentParser()
    parser.add_argument('--since');parser.add_argument('--until');parser.add_argument('--dry-run',action='store_true')
    parser.add_argument('--resume-only',action='store_true');parser.add_argument('--refresh-existing',action='store_true')
    parser.add_argument('--max-notices',type=int,default=60);parser.add_argument('--max-minutes',type=int,default=250)
    args=parser.parse_args();today=datetime.now(ZoneInfo('Asia/Shanghai')).date()
    state_path=ROOT/'seeds/nfra_crawl_state.json'
    state=json.loads(state_path.read_text()) if state_path.exists() else {'pending':{},'failures':{},'completed':{}}
    if any(value.get('last_attempt')==today.isoformat() and ('403 Client Error' in value.get('error','') or '429 Client Error' in value.get('error','')) for value in state['failures'].values()):raise SystemExit('NFRA requests blocked today; retaining checkpoint')
    state['pause_reason']=None
    existing=load_seed(OUTPUT);baseline=load_seed(BASELINE)
    baseline_keys={row['source_key'] for row in baseline};known={doc_id(row) for row in existing}
    latest=max([NOTICE_DATE_START]+[row['发布时间'] for row in existing])
    since=args.since or max(NOTICE_DATE_START,min(latest,(today-timedelta(days=30)).isoformat()))
    until=args.until or (today+timedelta(days=1)).isoformat()
    if not NOTICE_DATE_START<=since<until:raise ValueError('Invalid backfill range')
    if not args.resume_only:
        notices=nfra_site.listing(since,until)
        for notice_id,entry in notices.items():
            if notice_id not in known or notice_id in state['pending'] or args.refresh_existing:
                state['pending'][notice_id]={'entry':entry}
    def checkpoint():
        if not args.dry_run:
            state['updated_at']=datetime.now(ZoneInfo('Asia/Shanghai')).isoformat(timespec='seconds')
            temporary=state_path.with_suffix('.tmp');temporary.write_text(json.dumps(state,ensure_ascii=False,indent=2)+'\n');temporary.replace(state_path)
    checkpoint();start=time.monotonic();completed=0;attempted=0
    for notice_id,task in list(state['pending'].items()):
        if attempted>=args.max_notices or time.monotonic()-start>=args.max_minutes*60:break
        # A changed parser retries old cached bodies before requesting the site again.
        if state['failures'].get(notice_id,{}).get('last_attempt')==today.isoformat() and state['failures'][notice_id].get('parser_version')==PARSER_VERSION:continue
        attempted+=1
        try:
            title=task['entry'][1].get('docSubtitle') or ''
            reason=exclusion_reason(title)
            if reason:
                state.setdefault('excluded',{})[notice_id]={'title':title,'reason':reason}
                state['pending'].pop(notice_id)
                state['failures'].pop(notice_id,None)
                checkpoint()
                print('Excluded '+notice_id+': '+reason,flush=True)
                continue
            state.get('excluded',{}).pop(notice_id,None)
            refresh=args.refresh_existing or state['failures'].get(notice_id,{}).get('parser_version')==PARSER_VERSION
            source_rows,issue=nfra_site.parse(notice_id,task['entry'],refresh)
            if issue or not source_rows:raise ValueError(json.dumps(issue or {'error':'No penalty rows'},ensure_ascii=False))
            group=[raw_for(row) for row in source_rows];known_units=[]
            for i,raw in enumerate(group):
                if not is_person_subject(raw['被处罚单位（公司）']):
                    built=build_row(raw,group,i)
                    if built['被处罚单位（公司）']!='未识别':known_units.append((built['被处罚单位（公司）'],built['被处罚单位（分行）']))
            replacement=[];mirrors=[]
            for index,(source,slot) in enumerate(zip(source_rows,source_slots(source_rows))):
                for component,row in classify(source,group,index,known_units):
                    key=hashlib.sha256(f"NFRA:{notice_id}:{slot}:{component}".encode()).hexdigest()
                    if key in baseline_keys:raise ValueError('Source key collides with baseline')
                    if source.get('notice_format')=='service_notice':
                        mirror=next((old for old in [*baseline,*existing] if old['处罚书url']!=source['notice_url'] and re.sub(r'\s+','',old['文号'])==re.sub(r'\s+','',row['文号']) and old['处罚对象']==row['处罚对象'] and re.split(r'[（(]',old['被处罚个人'],maxsplit=1)[0]==row['被处罚个人']),None)
                        if mirror:mirrors.append(mirror['source_key']);continue
                    replacement.append(dict(source_key=key,seed_row_number='0',**row))
            url=source_rows[0]['notice_url']
            merged=replace_notice(existing,replacement,url,len(baseline))
            if not args.dry_run:save_seed(OUTPUT,merged)
            existing=merged;state['pending'].pop(notice_id,None);state['failures'].pop(notice_id,None)
            state['completed'][notice_id]={'published_date':task['entry'][1]['publishDate'][:10],'rows':len(replacement),'mirrors':mirrors}
            completed+=1;checkpoint();print(json.dumps({'doc_id':notice_id,'rows':len(replacement),'seedRows':len(existing)},ensure_ascii=False),flush=True)
        except Exception as error:
            state['failures'][notice_id]={'error':str(error),'last_attempt':today.isoformat(),'parser_version':PARSER_VERSION};checkpoint()
            print('Unresolved '+notice_id+': '+str(error),flush=True)
            if getattr(getattr(error,'response',None),'status_code',None) in (403,429) or '403 Client Error' in str(error) or '429 Client Error' in str(error):
                state['pause_reason']='blocked';checkpoint();break
    retryable=sum(not(key in state['failures'] and state['failures'][key].get('last_attempt')==today.isoformat()) for key in state['pending'])
    state['retryablePending']=retryable;checkpoint()
    print(json.dumps({'completed':completed,'seedRows':len(existing),'pending':len(state['pending']),'failures':len(state['failures']),'retryablePending':retryable},ensure_ascii=False),flush=True)
    if state['failures']:raise SystemExit(2)

if __name__=='__main__':main()
