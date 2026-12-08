#!/usr/bin/env python3
"""Merge user SAFE extracts with source-level provenance; never infer legal citations or fines."""
import argparse,csv,fcntl,hashlib,json,re,shutil,unicodedata
from datetime import datetime
from decimal import Decimal
from pathlib import Path
from zoneinfo import ZoneInfo
from enrich_penalties import split_subject,institution_type
ROOT=Path(__file__).resolve().parents[1]
MISSING={'待核','待核实','未识别','未知','—','-','--','无','（摘要未载明）','（本页未生成摘要，需读取原文）'}
def clean(v):return '' if (v or '').strip() in MISSING else (v or '').strip()
def normalized(v):return re.sub(r'\s+','',unicodedata.normalize('NFKC',v)).translate(str.maketrans('〔〕【】','()()'))
def identity(row):
 party=row['被处罚个人'] if row['处罚对象']=='个人' else row['被处罚单位（公司）']+row['被处罚单位（分行）']
 return tuple(normalized(v) for v in (row['处罚机关'],row['文号'],party))
def convert(source,headers,stamp):
 row={h:'' for h in headers};person=clean(source['被处罚个人']);subject=clean(source['被处罚机构/个人'])
 if not person and '自然人' in subject:raise ValueError('Natural person missing name')
 company,branch=('', '') if person else split_subject(subject)
 if not person and not company:raise ValueError('Missing institution')
 raw_amount=clean(source['罚没金额(万元)']);amount=''
 if raw_amount:
  value=Decimal(raw_amount.replace(',',''))*10000
  if not value.is_finite() or value<0:raise ValueError('Invalid amount')
  amount=format(value,'f')
 day=clean(source['发文/决定日期'])
 if day:datetime.strptime(day,'%Y-%m-%d')
 typ=clean(source['处罚类型']);decision='；'.join(x for x in (typ,('罚没款'+amount+'元') if amount else '') if x)
 row.update({'被处罚单位（公司）':company,'被处罚单位（分行）':branch,'被处罚个人':person,'机构类型':'其他' if person else institution_type(company),'机构大类':'银行' if '银行' in company else '保险' if '保险' in company else '其他','文号':clean(source['文号']),'地区':clean(source['地区']),'机关':clean(source['处罚机关']),'处罚机关':clean(source['处罚机关']),'违法违规事实':clean(source['违法违规事实']),'处罚决定':decision,'处罚对象':'个人' if person else '机构','处罚金额':amount,'发布时间':day,'合规风险点':clean(source['合规风险点（据事实归纳）']),'处罚类型':typ,'处罚案由':clean(source['处罚案由']),'update_time':stamp})
 if not row['合规风险点']:
  rules=[('经常项目真实性审核',r'经常项目|单证|真实性'),('资本项目资金收付合规',r'资本项目|资本金'),('外汇登记合规',r'登记'),('外汇统计报送合规',r'报送|统计|申报'),('个人外汇交易合规',r'买卖外汇|分拆|个人外汇'),('跨境资金流动合规',r'逃汇|套汇')]
  row['合规风险点']='、'.join(label for label,pattern in rules if re.search(pattern,row['违法违规事实'])) or '待核实'
 if not row['处罚案由']:row['处罚案由']=row['违法违规事实'] or '待核实'
 if not row['文号'] or not row['处罚机关']:raise ValueError('Missing decision identity')
 party=person or subject
 row['source_key']=hashlib.sha256(('SAFE:'+row['处罚机关']+':'+row['文号']+':'+party).encode()).hexdigest();return row

def main():
 p=argparse.ArgumentParser();p.add_argument('input',type=Path);p.add_argument('--replace',action='store_true');args=p.parse_args();stamp=datetime.now(ZoneInfo('Asia/Shanghai')).isoformat(timespec='seconds');seed=ROOT/'seeds/safe_penalties.csv';audit_file=ROOT/'seeds/safe_notice_fields.json'
 work=ROOT/'work/safe';work.mkdir(parents=True,exist_ok=True)
 with (work/'worker.lock').open('a+') as lock:
  fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
  raw=args.input.read_bytes();filehash=hashlib.sha256(raw).hexdigest();archive=ROOT/'imports/safe-ima'/args.input.name;archive.parent.mkdir(parents=True,exist_ok=True)
  if archive.exists() and archive.read_bytes()!=raw:raise ValueError('Import archive name already used by different data')
  if not archive.exists():shutil.copyfile(args.input,archive)
  with seed.open(encoding='utf-8-sig',newline='') as f:reader=csv.DictReader(f);headers=reader.fieldnames;existing=list(reader)
  with args.input.open(encoding='utf-8-sig',newline='') as f:incoming=list(csv.DictReader(f))
  index={} if args.replace else {identity(r):r for r in existing}
  if not args.replace and len(index)!=len(existing):raise ValueError('Existing seed has duplicate business identities')
  audit={} if args.replace else json.loads(audit_file.read_text()) if audit_file.exists() else {};reports=[];inserted=updated=unchanged=0;number=0 if args.replace else max([0]+[int(r['seed_row_number']) for r in existing]);seen=set();duplicates=0
  for src in incoming:
   row=convert(src,headers,stamp);key=identity(row)
   if key in seen:duplicates+=1
   seen.add(key);prior=index.get(key);conflicts={}
   if prior:
    # Keep official/enriched prior values; fill only absent fields. Conflicts remain reviewable.
    merged=dict(prior)
    for field in headers:
     if field in ('source_key','seed_row_number','update_time'):continue
     if not clean(prior[field]) and row[field]:merged[field]=row[field]
     elif prior[field] and row[field] and normalized(prior[field])!=normalized(row[field]):
      if field=='处罚金额' and Decimal(prior[field])==Decimal(row[field]):continue
      conflicts[field]={'existing':prior[field],'incoming':row[field]}
    changed=any(merged[h]!=prior[h] for h in headers)
    if changed:merged['update_time']=stamp;updated+=1
    else:unchanged+=1
    row=merged
   else:
    number+=1;row['seed_row_number']=str(number);inserted+=1
   index[key]=row
   missing=[h for h in ['违法违规事实','处罚类型','处罚金额','合规风险点','处罚案由','处罚依据','处罚书url','发布时间'] if not row[h]]
   inference={'处罚对象':'CSV explicit personal field','被处罚单位（公司）':'institution name split','被处罚单位（分行）':'institution name split','机构类型':'institution naming rules','机构大类':'institution naming rules','处罚决定':'CSV punishment type + stated total confiscation/fine, not original decision wording'}
   proof=audit.setdefault(row['source_key'],{});proof.setdefault('input_rows',[]).append(src);proof['csv_import']={'file':str(archive.relative_to(ROOT)),'sha256':filehash,'row':src['序号'],'raw':src,'date_basis':'user CSV 发文/决定日期 (mixed; not verified)','inference':inference,'missing':missing,'conflicts':conflicts,'risk_basis':'CSV supplied factual summary, not official risk label'}
   reports.append({'row':src['序号'],'source_key':row['source_key'],'文号':row['文号'],'missing':missing,'conflicts':conflicts})
  output=sorted(index.values(),key=lambda r:(r['发布时间'],r['source_key']),reverse=True)
  if len({r['source_key'] for r in output})!=len(output):raise ValueError('Duplicate source key')
  backup=work/('import-backup-'+datetime.now().strftime('%Y%m%d-%H%M%S'));backup.mkdir();shutil.copy2(seed,backup/seed.name)
  if audit_file.exists():shutil.copy2(audit_file,backup/audit_file.name)
  temp=seed.with_suffix('.tmp')
  with temp.open('w',encoding='utf-8-sig',newline='') as f:w=csv.DictWriter(f,fieldnames=headers);w.writeheader();w.writerows(output)
  a=audit_file.with_suffix('.tmp');a.write_text(json.dumps(audit,ensure_ascii=False,indent=2)+'\n');a.replace(audit_file);temp.replace(seed)
  report={'mode':'replace' if args.replace else 'merge','duplicateRows':duplicates,'inputRows':len(incoming),'before':len(existing),'after':len(output),'inserted':inserted,'updated':updated,'unchanged':unchanged,'fileSha256':filehash,'records':reports}
  (ROOT/'seeds/safe_import_report.json').write_text(json.dumps(report,ensure_ascii=False,indent=2)+'\n');print(json.dumps({k:v for k,v in report.items() if k!='records'}))
if __name__=='__main__':main()
