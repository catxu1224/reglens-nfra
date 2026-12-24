"""Extract attachment tables; business field interpretation lives in nfra_site."""
from io import BytesIO
from pathlib import Path
import os
import shutil
import subprocess
import tempfile


def tables(content, suffix):
    prefix=content[:512].lstrip().lower()
    if prefix.startswith((b'<!doctype html',b'<html',b'<table')) or (b'<table' in content[:8192].lower() and not content.startswith((b'PK',b'%PDF',bytes.fromhex('d0cf11e0')))):
        from bs4 import BeautifulSoup
        from nfra_site import grid
        for table in BeautifulSoup(content,'lxml').find_all('table'):yield list(grid(table))
        return
    if content.startswith(b'PK'):
        from zipfile import ZipFile
        with ZipFile(BytesIO(content)) as archive:
            names=archive.namelist()
        if 'word/document.xml' in names:suffix='.docx'
        elif 'xl/workbook.xml' in names:suffix='.xlsx'
    if content.startswith(b'%PDF'):suffix='.pdf'
    if suffix == '.pdf':
        import pdfplumber
        with pdfplumber.open(BytesIO(content)) as document:
            # Keep consecutive page tables together for repeated/continued headers.
            yield [row for page in document.pages for table in page.extract_tables()
                   for row in table]
        return
    if suffix == '.docx':
        from docx import Document
        for table in Document(BytesIO(content)).tables:
            yield [[cell.text for cell in row.cells] for row in table.rows]
        return
    if suffix == '.et':suffix = '.xls'  # WPS legacy BIFF workbook
    if suffix in ('.xlsx', '.xls'):
        if suffix == '.xlsx':
            from openpyxl import load_workbook
            book = load_workbook(BytesIO(content), read_only=False, data_only=True)
            try:
                for sheet in book:
                    matrix=[[str(value) if value is not None else '' for value in row] for row in sheet.iter_rows(values_only=True)]
                    for merged in sheet.merged_cells.ranges:
                        value=matrix[merged.min_row-1][merged.min_col-1]
                        for i in range(merged.min_row-1,merged.max_row):
                            for j in range(merged.min_col-1,merged.max_col):matrix[i][j]=value
                    yield matrix
            finally:
                book.close()
        else:
            import xlrd
            book = xlrd.open_workbook(file_contents=content, formatting_info=True)
            for sheet in book.sheets():
                matrix=[]
                for i in range(sheet.nrows):
                    row=[]
                    for cell in sheet.row(i):
                        value=xlrd.xldate_as_datetime(cell.value,book.datemode).date().isoformat() if cell.ctype==xlrd.XL_CELL_DATE else str(cell.value) if cell.value is not None else ''
                        row.append(value)
                    matrix.append(row)
                for r0,r1,c0,c1 in sheet.merged_cells:
                    for i in range(r0,r1):
                        for j in range(c0,c1):matrix[i][j]=matrix[r0][c0]
                yield matrix
        return
    if suffix in ('.doc', '.wps', '.rtf'):
        executable = os.environ.get('SOFFICE_PATH') or shutil.which('soffice')
        if not executable:
            raise RuntimeError('DOC parsing requires LibreOffice (soffice)')
        with tempfile.TemporaryDirectory(prefix='nfra-doc-') as directory:
            root = Path(directory)
            source = root / ('notice' + suffix)
            source.write_bytes(content)
            subprocess.run([executable, '-env:UserInstallation=' + (root/'profile').as_uri(),
                            '--headless', '--convert-to', 'docx', '--outdir', directory,
                            str(source)], check=True, timeout=90, capture_output=True)
            converted = root / 'notice.docx'
            if not converted.exists():
                raise ValueError('LibreOffice produced no DOCX')
            yield from tables(converted.read_bytes(), '.docx')
        return
    raise ValueError(f'Unsupported attachment format: {suffix}')
