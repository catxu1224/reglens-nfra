#!/usr/bin/env python3
"""PBOC headquarters notices: HTML/attachment tables to common penalty seed."""
import argparse, csv, hashlib, json, re, time
from datetime import datetime
from pathlib import Path
from urllib.parse import urljoin, urlparse
from zoneinfo import ZoneInfo
import requests
from bs4 import BeautifulSoup
from nfra_site import grid
from nfra_attachments import tables
from nfra_incremental import HEADERS, BUSINESS, classify, raw_for, load_seed, save_seed
from restructure_penalties import build_row, is_person_subject
ROOT=Path(__file__).resolve().parents[1]
DIRECTORY='https://www.pbc.gov.cn/zhengwugongkai/4081330/4081344/4081407/4081705/'
OUTPUT=ROOT/'seeds/pboc_penalties.csv'
CACHE=ROOT/'work/pboc'
LABELS={'序号':'source_row_no','当事人名称':'party_name','企业名称':'party_name','被处罚当事人名称':'party_name','被处罚人名称':'party_name','被处罚单位名称':'party_name','被处罚人姓名':'party_name','姓名':'party_name','单位名称':'party_name','主要违法违规事实':'violation_text','违法行为':'violation_text','行政处罚决定':'penalty_text','处罚内容':'penalty_text','处罚决定':'penalty_text','行政处罚机关名称':'decision_authority','作出行政处罚决定的机关名称':'decision_authority','行政处罚决定日期':'decision_date','作出行政处罚决定的日期':'decision_date','行政处罚决定书文号':'decision_no','违法行为类型':'violation_text','行政处罚内容':'penalty_text','作出行政处罚决定机关名称':'decision_authority','作出行政处罚决定日期':'decision_date','公示期限':'disclosure_period','备注':'remarks','处罚依据':'legal_basis'}

def normalize_label(value):
    text=re.sub(r'\s+','',value or '')
    text=re.sub(r'[（(][^）)]*[）)]','',text).strip('：:')
    return LABELS.get(text)

def extract(matrices):
    result=[]; columns=None
    for matrix in matrices:
        vertical={}
        for cells in matrix:
            cells=[re.sub(r'\s+','',str(x) if x is not None else '') for x in cells]
            labels=[normalize_label(x) for x in cells]
            if 'party_name' in labels and 'penalty_text' in labels:
                columns=labels;continue
            if columns and len(cells)==len(columns):
                row={key:value for key,value in zip(columns,cells) if key and value}
                if row.get('party_name') and row.get('penalty_text'):result.append(row)
            elif labels and labels[0] and len(cells)>1:
                vertical[labels[0]]=cells[-1]
        if vertical.get('party_name') and vertical.get('penalty_text'):result.append(vertical)
    # Expanded rowspan cells can repeat the exact same official record.
    unique=[];seen=set()
    for row in result:
        key=json.dumps(row,ensure_ascii=False,sort_keys=True)
        if key not in seen:unique.append(row);seen.add(key)
    # A single decision/fine may span several numbered violation rows.
    merged = {}
    for i,row in enumerate(unique):
        key = tuple(sorted((k,v) for k,v in row.items() if k!='violation_text')) if row.get('decision_no') else i
        if key not in merged:
            merged[key] = row.copy()
        elif row.get('violation_text'):
            prior = merged[key].get('violation_text','').rstrip('；;')
            merged[key]['violation_text'] = (prior+'；' if prior else '') + row['violation_text']
    return list(merged.values())

from pboc_http import Client

def notices(client,since,until):
    pending=[urljoin(DIRECTORY,'index.html')];seen=set();found={}
    while pending:
        url=pending.pop(0)
        if url in seen:continue
        seen.add(url);soup=client.html(url)
        listing=soup.select('a[istitle="true"]')
        if not listing:raise ValueError('No notice links on '+url)
        days=[]
        for a in listing:
            li=a.find_parent('li') or a.find_parent('tr');match=re.search(r'\d{4}-\d{2}-\d{2}',li.get_text())
            if not match:raise ValueError('Missing publication date')
            day=match[0];days.append(day)
            if since<=day<until:found[urljoin(url,a['href'])]=(day,a.get_text(strip=True))
        for a in [a for a in soup.select('a') if a.get('title')=='下一页' or a.get_text(strip=True)=='下一页']:
            target=a.get('tagname') or a.get('href')
            if target and max(days)>=since:pending.append(urljoin(url,target))
        print('listing',len(seen),'notices',len(found),flush=True)
    return found

def main():
    from crawl_seed import replace_notice
    from pboc_branches import parse_notice,remove_mirrors,atomic
    parser=argparse.ArgumentParser();parser.add_argument('--since',default='2024-01-01');parser.add_argument('--until');parser.add_argument('--interval',type=float,default=60);parser.add_argument('--dry-run',action='store_true');parser.add_argument('--refresh-existing',action='store_true');args=parser.parse_args()
    from datetime import timedelta
    today=datetime.now(ZoneInfo('Asia/Shanghai')).date();until=args.until or (today+timedelta(days=1)).isoformat()
    if not '2024-01-01'<=args.since<until:raise ValueError('Invalid date range')
    client=Client(args.interval);CACHE.mkdir(parents=True,exist_ok=True)
    state_path=ROOT/'seeds/pboc_hq_crawl_state.json'
    state=json.loads(state_path.read_text()) if state_path.exists() else {'pending':{},'failures':{}}
    seed=load_seed(OUTPUT);audits=json.loads((ROOT/'seeds/pboc_notice_fields.json').read_text());known={row['处罚书url'] for row in seed}
    for url,(day,title) in notices(client,args.since,until).items():
        if url not in known or url in state['pending'] or args.refresh_existing:state['pending'][url]={'kind':'notice','url':url,'day':day,'title':title,'branch':'','home':'https://www.pbc.gov.cn/','refresh':args.refresh_existing}
    if not args.dry_run:atomic(state_path,state)
    for url,task in list(state['pending'].items()):
        try:
            by_key={r['source_key']:r for r in seed};rows,raw=parse_notice(client,task,by_key)
            rows=remove_mirrors(rows,seed,url);merged=replace_notice(seed,rows,url)
            new_audit=[r for r in audits if r['notice_url']!=url]+raw
            if not args.dry_run:
                save_seed(OUTPUT,merged);atomic(ROOT/'seeds/pboc_notice_fields.json',new_audit)
            seed=merged;audits=new_audit;state['pending'].pop(url,None);state['failures'].pop(url,None)
            if not args.dry_run:atomic(state_path,state)
            print(json.dumps({'headquarters':url,'rows':len(rows),'seedRows':len(seed)},ensure_ascii=False),flush=True)
        except Exception as error:
            state['failures'][url]={'error':str(error),'last_attempt':today.isoformat()}
            if not args.dry_run:atomic(state_path,state)
            if getattr(getattr(error,'response',None),'status_code',None) in (403,429):break
    print(json.dumps({'seedRows':len(seed),'pending':len(state['pending']),'failures':len(state['failures'])},ensure_ascii=False),flush=True)
    if state['failures']:raise SystemExit(2)
if __name__=='__main__':main()
