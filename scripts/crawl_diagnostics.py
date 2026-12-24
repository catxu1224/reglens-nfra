"""Export only unresolved cached PBOC sources for offline parser investigation."""
import hashlib,json,os,shutil
from pathlib import Path
from urllib.parse import urljoin,urlparse
from bs4 import BeautifulSoup
from pboc_branches import STATE,CACHE,ROOT,cached_file

def main():
    state=json.loads(STATE.read_text());target=ROOT/'work/pboc/recovery-samples';target.mkdir(parents=True,exist_ok=True)
    manifest=[]
    def copy(url,suffix,task):
        candidate=cached_file(url,suffix,task)
        if not candidate.exists():return None
        name=hashlib.sha256(url.encode()).hexdigest()+suffix;shutil.copyfile(candidate,target/name);return name
    for url,value in state['failures'].items():
        task=dict(value['task'],refresh=False,cache_date=value.get('last_attempt'));html=copy(url,'.html',task)
        entry={'task':task,'error':value['error'],'html':html,'attachments':[]}
        if html:
            soup=BeautifulSoup((target/html).read_bytes(),'lxml')
            content=soup.select_one('#zoom') or soup.select_one('.TRS_Editor') or soup
            for a in content.select('a[href]'):
                link=urljoin(url,a['href']);suffix=Path(urlparse(link).path).suffix.lower()
                if suffix in ('.pdf','.doc','.docx','.xls','.xlsx','.et','.wps','.rtf'):
                    entry['attachments'].append({'url':link,'file':copy(link,suffix,task)})
        manifest.append(entry)
    (target/'manifest.json').write_text(json.dumps(manifest,ensure_ascii=False,indent=2)+'\n')
    if os.getenv('GITHUB_STEP_SUMMARY'):
        scans=sum('OCR:' in entry['error'] for entry in manifest)
        with open(os.environ['GITHUB_STEP_SUMMARY'],'a',encoding='utf-8') as summary:
            print('### 人民银行分支机构采集',file=summary)
            print(f"待处理 {len(manifest)} 项，其中扫描件待复核 {scans} 项，队列剩余 {len(state['queue'])} 项。",file=summary)
            if manifest:
                print('详见本次运行附件中的 recovery-samples/manifest.json 和对应缓存原件。',file=summary)
    print('Exported',len(manifest),'unresolved cached sources; no website requests')
if __name__=='__main__':main()
