"""Bounded local document extraction. No macros, links or embedded objects execute."""
import sys
import zipfile
import shutil
import subprocess
import tempfile
import csv
import io
import json
import re
from pathlib import Path
from xml.etree import ElementTree


def extract(filename):
    source = Path(filename)
    if source.stat().st_size > 5_000_000:
        raise ValueError('Document exceeds extraction budget')
    sensitive = re.compile(r'password|secret|token|api[ _-]?key|authorization|private[ _-]?key|credential', re.I)
    if source.suffix.lower() == '.json':
        data = json.loads(source.read_text(encoding='utf-8-sig'))
        def clean(value):
            if isinstance(value, dict):
                return {k: clean(v) for k, v in value.items() if not sensitive.search(k)}
            if isinstance(value, list):
                return [clean(v) for v in value]
            return value
        return json.dumps(clean(data), ensure_ascii=False, indent=2)
    if source.suffix.lower() in ('.csv', '.tsv'):
        delimiter = '\t' if source.suffix.lower() == '.tsv' else ','
        rows = list(csv.reader(io.StringIO(source.read_text(encoding='utf-8-sig')), delimiter=delimiter))
        if not rows:
            return ''
        selected = [n for n, name in enumerate(rows[0]) if not sensitive.search(name)]
        output = io.StringIO()
        writer = csv.writer(output, delimiter=delimiter)
        writer.writerows([[row[n] if n < len(row) else '' for n in selected] for row in rows])
        return output.getvalue()
    if source.suffix.lower() == '.pdf':
        from pypdf import PdfReader
        reader = PdfReader(source)
        if len(reader.pages) > 500:
            raise ValueError('PDF page budget exceeded')
        pages = []
        for n, page in enumerate(reader.pages):
            content = page.extract_text() or ''
            if not content.strip() and shutil.which('pdftoppm') and shutil.which('tesseract'):
                if n >= 25:
                    raise ValueError('Local OCR page budget exceeded')
                with tempfile.TemporaryDirectory(prefix='rag-ocr-') as temp:
                    output = str(Path(temp) / 'page')
                    subprocess.run(['pdftoppm', '-f', str(n + 1), '-l', str(n + 1), '-singlefile', '-scale-to', '1600', '-png', str(source), output], check=True, timeout=20, capture_output=True)
                    content = subprocess.run(['tesseract', output + '.png', 'stdout'], check=True, timeout=20, capture_output=True, text=True).stdout
            pages.append(f'Page {n + 1}\n{content or "[No extractable text; local OCR unavailable or empty page]"}')
        return '\n'.join(pages)
    prefixes = {'.docx': ('word/document.xml',), '.xlsx': ('xl/sharedStrings.xml', 'xl/worksheets/'), '.pptx': ('ppt/slides/slide',)}
    allowed = prefixes.get(source.suffix.lower())
    if not allowed:
        raise ValueError('Unsupported document format')
    output = []
    with zipfile.ZipFile(source) as archive:
        used = 0
        parsed = {}
        for info in archive.infolist():
            if not info.filename.endswith('.xml') or not info.filename.startswith(allowed):
                continue
            used += info.file_size
            if used > 20_000_000:
                raise ValueError('Expanded document exceeds extraction budget')
            data = archive.read(info)
            if b'<!DOCTYPE' in data or b'<!ENTITY' in data:
                raise ValueError('XML entity declarations prohibited')
            tree = ElementTree.fromstring(data)
            parsed[info.filename] = tree
        if source.suffix.lower() == '.xlsx':
            ns = {'s': 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'}
            strings = []
            shared = parsed.get('xl/sharedStrings.xml')
            if shared is not None:
                strings = [''.join(t.text or '' for t in node.findall('.//s:t', ns)) for node in shared.findall('s:si', ns)]
            for name, tree in parsed.items():
                if not name.startswith('xl/worksheets/'):
                    continue
                rows = []
                sensitive_columns = set()
                for cell in tree.findall('.//s:c', ns):
                    value = cell.findtext('s:v', '', ns)
                    if cell.get('t') == 's' and value:
                        value = strings[int(value)]
                    elif cell.get('t') == 'inlineStr':
                        value = ''.join(t.text or '' for t in cell.findall('.//s:t', ns))
                    if sensitive.fullmatch(value.strip()):
                        sensitive_columns.add(re.sub(r'\d', '', cell.get('r', '')))
                for row in tree.findall('.//s:row', ns):
                    values = []
                    for cell in row.findall('s:c', ns):
                        if re.sub(r'\d', '', cell.get('r', '')) in sensitive_columns:
                            continue
                        value = cell.findtext('s:v', '', ns)
                        if cell.get('t') == 's' and value:
                            value = strings[int(value)]
                        elif cell.get('t') == 'inlineStr':
                            value = ''.join(t.text or '' for t in cell.findall('.//s:t', ns))
                        values.append(f'{cell.get("r", "")}: {value}')
                    rows.append('\t'.join(values))
                output.append(name + '\n' + '\n'.join(rows))
        else:
            for name, tree in parsed.items():
                for parent in list(tree.iter()):
                    for child in list(parent):
                        if child.tag.rsplit('}', 1)[-1] == 'tbl' and any(sensitive.fullmatch((e.text or '').strip()) for e in child.iter()):
                            parent.remove(child)
                output.append(name + '\n' + '\n'.join(e.text for e in tree.iter() if e.text and e.tag.rsplit('}', 1)[-1] in ('t', 'v')))
    return '\n\n'.join(output)


if __name__ == '__main__':
    sys.stdout.reconfigure(encoding='utf-8')
    print(extract(sys.argv[1]))
