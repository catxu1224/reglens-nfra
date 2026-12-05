import sys,unittest
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'scripts'))
from bs4 import BeautifulSoup
from nfra_site import table_rows,service_notice
from pboc_incremental import extract,normalize_label
from crawl_seed import replace_notice

class RecoveryTests(unittest.TestCase):
    def test_annotation_header_and_repeated_rowspan(self):
        header=['序号','当事人名称（姓名、职务）','行政处罚决定书文号','违法行为类型','行政处罚内容','作出行政处罚决定机关名称','作出行政处罚决定日期','公示期限（自公示之日起计算）','备注']
        row=['1','甲银行','银罚2026-1','违规','罚款5万元','中国人民银行','2026-12-01','三年','']
        parsed=extract([[header,row,row,row]])
        self.assertEqual(len(parsed),1);self.assertEqual(parsed[0]['party_name'],'甲银行');self.assertEqual(parsed[0]['disclosure_period'],'三年')
        self.assertEqual(normalize_label('当事人名称(姓名、职务）'),'party_name')
    def test_verified_headerless_layout(self):
        rows=table_rows([[['1','甲银行','违规放贷','罚款5万元','龙岩金融监管分局']]])
        self.assertEqual(rows[0]['party_name'],'甲银行')
        self.assertEqual(table_rows([[['1','甲','普通文字','普通内容','其他']]]),[])
    def test_failed_notice_keeps_old_rows_and_success_is_idempotent(self):
        old=[{'source_key':'a','seed_row_number':'100','处罚书url':'old','发布时间':'2026-11-26','update_time':'old','value':'one'}]
        row={'source_key':'b','seed_row_number':'0','处罚书url':'new','发布时间':'2026-12-01','update_time':'','value':'two'}
        merged=replace_notice(old,[row],'new',99)
        self.assertEqual(len(merged),2);self.assertEqual(merged[0]['seed_row_number'],'101')
        self.assertEqual(replace_notice(merged,[row],'new',99),merged)
        with self.assertRaises(ValueError):replace_notice(old,[row,row],'new')
        self.assertEqual(old[0]['value'],'one')
    def test_narrative_service_notice_is_not_invented_from_generic_text(self):
        text='夏大文：经查，贷款管理不审慎。根据《中华人民共和国银行业监督管理法》第四十八条的规定，我分局决定对你作出禁止从事银行业工作3年的行政处罚。现公告送达《行政处罚决定书》（桂林金罚决字〔2026〕2号）。<p>桂林金融监管分局</p><p>2026年11月26日</p>'
        row=service_notice(BeautifulSoup(text,'lxml'))[0]
        self.assertEqual(row['party_name'],'夏大文');self.assertEqual(row['penalty_text'],'禁止从事银行业工作3年')
        self.assertEqual(service_notice(BeautifulSoup('普通公告，没有明确处罚字段','lxml')),[])

    def test_nfra_failed_notice_does_not_rollback_success_or_delete_old_notice(self):
        import tempfile,json,io,contextlib,hashlib
        from unittest.mock import patch
        import nfra_incremental as crawler
        def raw(id):
            return {'doc_id':id,'source_row_no':'1','party_name':'示例银行股份有限公司','penalty_text':'罚款1万元','violation_text':'违规','decision_authority':'北京金融监管局','publishing_source':'北京','published_date':'2026-12-01','notice_url':'https://www.nfra.gov.cn/cn/view/pages/ItemDetail.html?docId='+id}
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);(root/'seeds').mkdir();output=root/'seeds/nfra_penalties_incremental.csv';baseline=root/'seeds/nfra_penalties.csv'
            old={field:'' for field in crawler.BUSINESS};old.update({'机构大类':'银行','处罚对象':'机构','发布时间':'2026-11-26','处罚书url':raw('bad')['notice_url'],'update_time':'old'})
            old.update(source_key=hashlib.sha256(b'NFRA:bad:1:institution').hexdigest(),seed_row_number='10')
            crawler.save_seed(output,[old]);crawler.save_seed(baseline,[])
            entry=lambda id:[4115,{'publishDate':'2026-12-01','docSubtitle':id}]
            (root/'seeds/nfra_crawl_state.json').write_text(json.dumps({'pending':{'bad':{'entry':entry('bad')}},'failures':{},'completed':{}}))
            def classify(source,*_):
                row={field:'' for field in crawler.BUSINESS};row.update({'机构大类':'银行','处罚对象':'机构','发布时间':'2026-12-01','处罚书url':source['notice_url']});return [('institution',row)]
            with patch.object(crawler,'ROOT',root),patch.object(crawler,'OUTPUT',output),patch.object(crawler,'BASELINE',baseline),patch.object(crawler.nfra_site,'listing',return_value={'good':entry('good')}),patch.object(crawler.nfra_site,'parse',side_effect=lambda id,*_: ([],{'error':'unreadable'}) if id=='bad' else ([raw(id)],None)),patch.object(crawler,'classify',side_effect=classify),patch.object(sys,'argv',['crawler','--since','2026-11-26']),contextlib.redirect_stdout(io.StringIO()):
                with self.assertRaises(SystemExit):crawler.main()
            rows=crawler.load_seed(output);state=json.loads((root/'seeds/nfra_crawl_state.json').read_text())
            self.assertEqual(len(rows),2);self.assertIn('bad',state['pending']);self.assertIn('good',state['completed'])
            self.assertEqual(next(row for row in rows if row['source_key']==old['source_key'])['update_time'],'old')

    def test_cached_pboc_recovery_continues_after_a_cache_miss(self):
        import tempfile,json,hashlib,io,contextlib
        from unittest.mock import patch
        import pboc_branches as worker
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);(root/'seeds').mkdir();(root/'config').mkdir();cache=root/'cache';cache.mkdir()
            registry=root/'config/pboc_branches.json';state_path=root/'seeds/pboc_crawl_state.json';seed=root/'seeds/pboc_penalties.csv';audit=root/'seeds/pboc_notice_fields.json'
            from datetime import datetime
            from zoneinfo import ZoneInfo
            today=datetime.now(ZoneInfo('Asia/Shanghai')).date().isoformat()
            registry.write_text(json.dumps({'branches':[{'name':'北京市分行','home':'https://beijing.pbc.gov.cn/','directories':['https://beijing.pbc.gov.cn/list/'],'status':'verified'}]}))
            tasks=[{'kind':'notice','url':'https://beijing.pbc.gov.cn/'+name,'home':'https://beijing.pbc.gov.cn/','branch':'北京市分行','day':'2024-01-02','title':name} for name in ['cold','warm']]
            state_path.write_text(json.dumps({'queue':[],'done':{},'listed':{'https://beijing.pbc.gov.cn/list/':today},'discovery_seen':{},'failures':{task['url']:{'task':task,'error':'old parser','last_attempt':'2024-01-03'} for task in tasks}}))
            html='<table><tr><td>当事人名称（姓名、职务）</td><td>行政处罚决定书文号</td><td>行政处罚内容</td><td>作出行政处罚决定机关名称</td></tr><tr><td>甲银行</td><td>京罚〔2024〕1号</td><td>罚款1万元</td><td>中国人民银行北京市分行</td></tr></table>'
            (cache/(hashlib.sha256(tasks[1]['url'].encode()).hexdigest()+'.html')).write_text(html)
            worker.save_seed(seed,[]);audit.write_text('[]')
            class Offline:
                def __init__(self,*_):self.clock=root/'clock';self.deadline=None;self.count=0
                def get(self,_):raise worker.BudgetReached('offline mode')
            with patch.multiple(worker,ROOT=root,REGISTRY=registry,STATE=state_path,SEED=seed,AUDIT=audit,CACHE=cache,Client=Offline),patch.object(sys,'argv',['crawler','--cache-only','--retry-failed','--cached-retries','--failures-first']),contextlib.redirect_stdout(io.StringIO()):
                with self.assertRaises(SystemExit):worker.main()
            state=json.loads(state_path.read_text())
            self.assertIn(tasks[1]['url'],state['done']);self.assertIn(tasks[0]['url'],{task['url'] for task in state['queue']})
            self.assertEqual(len(worker.load_seed(seed)),1)

    def test_real_failed_doc_xls_and_pdf_samples(self):
        from nfra_attachments import tables
        fixtures=Path(__file__).parent/'fixtures/regulatory_recovery'
        self.assertEqual(len(table_rows(tables((fixtures/'nfra_1280993.doc').read_bytes(),'.doc'))),7)
        self.assertEqual(len(extract(tables((fixtures/'pboc_annotated.doc').read_bytes(),'.doc'))),1)
        excel=extract(tables((fixtures/'pboc_annotated.xls').read_bytes(),'.xls'))
        self.assertEqual(excel[0]['decision_date'],'2026-04-10')
        self.assertEqual(excel[0]['penalty_text'],'处罚款159.18万元')
        self.assertEqual(len(extract(tables((fixtures/'pboc_annotated.pdf').read_bytes(),'.pdf'))),2)
