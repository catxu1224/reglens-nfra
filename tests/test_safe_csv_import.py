import sys,unittest,csv
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'scripts'))
from import_safe_csv import convert,identity
class SafeCsvImportTests(unittest.TestCase):
 def source(self):
  return {'序号':'1','被处罚机构/个人':'中国农业银行股份有限公司重庆开州支行','被处罚个人':'无','地区':'重庆','文号':'万汇罚〔2026〕1号','违法违规事实':'违反规定办理资本项目资金收付','合规风险点（据事实归纳）':'资本项目资金收付合规','处罚案由':'资本项目资金收付违规','处罚类型':'没收违法所得、罚款','罚没金额(万元)':'42.93','处罚机关':'国家外汇管理局万州分局','发文/决定日期':'2026-11-30'}
 def convert(self,s):
  with (Path(__file__).resolve().parents[1]/'seeds/safe_penalties.csv').open(encoding='utf-8-sig') as handle:headers=next(csv.reader(handle))
  return convert(s,headers,'2026-12-06T00:00:00+08:00')
 def test_amount_units_branch_and_identity(self):
  row=self.convert(self.source());self.assertEqual(row['处罚金额'],'429300.00');self.assertEqual(row['被处罚单位（公司）'],'中国农业银行股份有限公司');self.assertEqual(row['被处罚单位（分行）'],'重庆开州支行');self.assertEqual(row['机构类型'],'大型商业银行')
  other=dict(row,文号='万汇罚(2026)1号');self.assertEqual(identity(row),identity(other));self.assertEqual(row['source_key'],self.convert(self.source())['source_key'])
 def test_unknown_amount_is_not_zero_and_no_invented_law(self):
  source=self.source();source['罚没金额(万元)']='—';source['处罚类型']='（摘要未载明）';row=self.convert(source);self.assertEqual(row['处罚金额'],'');self.assertEqual(row['处罚决定'],'');self.assertEqual(row['处罚依据'],'');self.assertEqual(row['处罚书url'],'')
 def test_individual_not_linked_to_neighboring_institution(self):
  source=self.source();source.update({'被处罚机构/个人':'—（自然人）','被处罚个人':'胡某'});row=self.convert(source);self.assertEqual(row['处罚对象'],'个人');self.assertEqual(row['被处罚个人'],'胡某');self.assertEqual(row['被处罚单位（公司）'],'')
