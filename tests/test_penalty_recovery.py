import sys
import unittest
from copy import deepcopy
from pathlib import Path

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'scripts'))
from nfra_incremental import exclusion_reason, source_slots
from pboc_incremental import extract
from penalty_ocr import verify
from pboc_branches import defer_scan_retry, PARSER_VERSION


class RecoveryTests(unittest.TestCase):
    def setUp(self):
        self.matrix = [
            ['序号','当事人名称','行政处罚决定书文号','违法行为类型','行政处罚内容',
             '作出行政处罚决定机关名称','作出行政处罚决定日期'],
            ['1','测试银行','甲银罚决字〔2025〕1号','一、甲；','罚款12万元','中国人民银行甲分行','2025年2月1日']
        ]

    def test_only_known_ocr_errors_wait_a_week(self):
        failure=dict(last_attempt='2026-12-10',parser_version=PARSER_VERSION,error='OCR: incomplete grid')
        self.assertTrue(defer_scan_retry(failure,'2026-12-16'))
        self.assertFalse(defer_scan_retry(failure,'2026-12-17'))
        self.assertFalse(defer_scan_retry(dict(failure,parser_version='old'),'2026-12-11'))
        self.assertFalse(defer_scan_retry(dict(failure,error='timed out'),'2026-12-11'))

    def test_no_change_to_unique_serials(self):
        self.assertEqual(list(source_slots([{},dict(source_row_no='3')])), ['1','3'])

    def test_real_serial_takes_priority(self):
        slots=list(source_slots([dict(decision_no='甲'),dict(source_row_no='1')]))
        self.assertEqual(slots[1],'1')
        self.assertNotEqual(*slots)

    def test_shared_serial_different_fines(self):
        rows=[dict(source_row_no='1',penalty_text=x) for x in ['罚款240万元','罚款80万元']]
        slots=list(source_slots(rows))
        self.assertNotEqual(*slots)
        self.assertEqual(slots,list(reversed(list(source_slots(rows[::-1])))))

    def test_non_decisions_only(self):
        self.assertTrue(exclusion_reason('甲局行政处罚事先告知书送达公告（甲）'))
        self.assertTrue(exclusion_reason('甲局关于乙行终止营业的批复'))
        self.assertFalse(exclusion_reason('甲局行政处罚决定书送达公告（甲）'))

    def test_split_violations_count_fine_once(self):
        self.matrix.append(self.matrix[1].copy())
        self.matrix[2][3]='二、乙'
        self.assertEqual([r['violation_text'] for r in extract([self.matrix])],['一、甲；二、乙'])
        self.matrix[2][4]='罚款10万元'
        self.assertEqual(len(extract([self.matrix])),2)

    def test_scan_consensus(self):
        second=deepcopy(self.matrix)
        second[1][0]=''
        self.assertEqual(verify(self.matrix,second,extract)[0]['penalty_text'],'罚款12万元')
        second[1][4]='罚款120万元'
        with self.assertRaisesRegex(ValueError,'inconsistent'):
            verify(self.matrix,second,extract)

    def test_unsafe_scans(self):
        for col,value in [(0,'3'),(1,''),(2,'1号'),(4,'罚款万元'),(6,'2025年2月30日')]:
            matrix=deepcopy(self.matrix)
            matrix[1][col]=value
            with self.assertRaises(ValueError):
                verify(matrix,deepcopy(matrix),extract)
