"""Local OCR for ruled PBOC scans. Reject ambiguous tables as a whole."""
from bisect import bisect_right
from contextlib import closing
from datetime import date
from functools import lru_cache
import re


@lru_cache(maxsize=1)
def engine():
    from rapidocr_onnxruntime import RapidOCR
    return RapidOCR(intra_op_num_threads=2, inter_op_num_threads=1)


def scan(image):
    import cv2
    import numpy as np
    h, w = image.shape[:2]
    def ink(img):
        return cv2.threshold(cv2.cvtColor(img, cv2.COLOR_BGR2GRAY), 0, 255,
                             cv2.THRESH_BINARY_INV | cv2.THRESH_OTSU)[1]

    mask = ink(image)
    lines = cv2.HoughLinesP(mask, 1, np.pi / 1800, 100, minLineLength=w//4, maxLineGap=12)
    if lines is not None:
        slopes = [(b-y)/(a-x) for x,y,a,b in lines[:,0] if abs(a-x)>w/5 and abs(b-y)<abs(a-x)*.09]
        if slopes:
            angle = np.degrees(np.arctan(np.median(slopes)))
            image = cv2.warpAffine(image, cv2.getRotationMatrix2D((w/2,h/2), angle, 1),
                                   (w,h), borderValue=(255,255,255))
            mask = ink(image)

    def borders(kernel, axis, threshold):
        strokes = cv2.morphologyEx(mask, cv2.MORPH_OPEN, np.ones(kernel,np.uint8))
        marks = np.where(strokes.sum(axis=axis)>255*threshold)[0]
        return [int(group.mean()) for group in np.split(marks,np.where(np.diff(marks)>5)[0]+1)
                if len(group)]

    ys = [y for y in borders((1,w//20),1,w*.42) if 5<y<h-5]
    if len(ys)<3:
        raise ValueError('OCR: incomplete horizontal grid')
    xs = [x for x in borders((h//45,1),0,(ys[-1]-ys[0])*.55) if 5<x<w-5]
    if len(xs)<8:
        raise ValueError('OCR: incomplete vertical grid')
    cells = [['']*(len(xs)-1) for _ in range(len(ys)-1)]
    results,_ = engine()(image,use_cls=False)
    for box,text,score in results or []:
        x,y = np.mean(box,axis=0)
        i,j = bisect_right(ys,y)-1,bisect_right(xs,x)-1
        if 0<=i<len(cells) and 0<=j<len(cells[i]):
            if i and j and score<.90:
                raise ValueError('OCR: low confidence at row %d column %d'%(i+1,j+1))
            cells[i][j] += re.sub(r'\s+','',text)
    return cells


def verify(first, second, extract):
    # A thin serial "1" can disappear. Only infer it from the ruled grid
    # when both images have a serial header and no contradictory serial.
    for matrix in (first,second):
        if not matrix or not matrix[0] or matrix[0][0]!='序号':
            raise ValueError('OCR: missing serial column')
        for i,cells in enumerate(matrix):
            if len(cells)!=len(matrix[0]):
                raise ValueError('OCR: inconsistent columns')
            if i and not cells[0]:
                cells[0]=str(i)
            for j,value in enumerate(cells):
                cells[j]=value.translate(str.maketrans('();:', '（）；：'))
    if first != second:
        raise ValueError('OCR: inconsistent readings, review required')
    rows = extract([first])
    if not rows or len(rows)!=len(first)-1:
        raise ValueError('OCR: header or row count mismatch')
    for number,row in enumerate(rows,1):
        penalty = row.get('penalty_text','')
        if re.search('罚款|没收',penalty) and not re.search(r'\d+(?:\.\d+)?[亿万千]?元',penalty):
            raise ValueError('OCR: missing penalty amount')

        if not (row.get('source_row_no')==str(number)
                and row.get('party_name') and row.get('violation_text')
                and re.fullmatch(r'.+罚.+[（〔\[]20\d{2}[）〕\]]\d+号',row.get('decision_no',''))
                and '人民银行' in row.get('decision_authority','')
                and re.fullmatch(r'20\d\d[年./-]\d{1,2}[月./-]\d{1,2}日?',row.get('decision_date',''))
                and re.search(r'罚款|警告|没收',row.get('penalty_text',''))):
            raise ValueError('OCR: incomplete penalty fields at row %d'%number)
        date(*map(int,re.findall(r'\d+',row['decision_date'])))
    return rows


def read_scan(content, extract):
    import pypdfium2 as pdf
    with closing(pdf.PdfDocument(content)) as document:
        if len(document)!=1:
            raise ValueError('OCR: multi-page scan requires review')
        page = document[0]
        def read(size):
            bitmap = page.render(scale=size/max(page.get_size()))
            return scan(bitmap.to_numpy().copy())
        return verify(read(1680),read(1940),extract)
