"""Read documents from a folder into {relative_path: text}.

Supported formats and the package each one needs:

    .txt .md .rst .csv .log .json .yaml .yml   none (read as text)
    .pdf                                        pypdf
    .docx                                       python-docx
    .xlsx                                       openpyxl
    .pptx                                       python-pptx
    .xls                                        xlrd  (or LibreOffice as a fallback)
    .doc  .ppt                                  LibreOffice (converted to .docx / .pptx)
"""
import importlib
import json
import os
import re
import shutil
import subprocess
import tempfile
from html.parser import HTMLParser
from pathlib import Path

from .config import MIN_DOC_CHARS, TEXT_EXTENSIONS, WORK_DIR_NAME


class MissingDependency(Exception):
    """A reader package or external program needed for this file type is absent."""


def _import(module, pip_name):
    try:
        return importlib.import_module(module)
    except ImportError:
        raise MissingDependency(f"pip install {pip_name}") from None


# --------------------------------------------------------------------------
# LibreOffice bridge for legacy binary formats (.doc, .ppt, .xls)
# --------------------------------------------------------------------------
def _find_soffice():
    for name in ("soffice", "libreoffice"):
        found = shutil.which(name)
        if found:
            return found
    for candidate in (
        r"C:\Program Files\LibreOffice\program\soffice.exe",
        r"C:\Program Files (x86)\LibreOffice\program\soffice.exe",
        "/Applications/LibreOffice.app/Contents/MacOS/soffice",
    ):
        if os.path.exists(candidate):
            return candidate
    return None


def _via_libreoffice(path, target_ext, reader):
    """Convert `path` to `target_ext` with LibreOffice and read it with `reader`."""
    soffice = _find_soffice()
    if soffice is None:
        raise MissingDependency("install LibreOffice (needed for legacy Office formats)")
    with tempfile.TemporaryDirectory() as tmp:
        subprocess.run(
            [soffice, "--headless", "--convert-to", target_ext, "--outdir", tmp, str(path)],
            check=True, capture_output=True, timeout=180,
        )
        return reader(Path(tmp) / f"{path.stem}.{target_ext}")


# --------------------------------------------------------------------------
# Format readers: each takes a Path and returns text
# --------------------------------------------------------------------------
def _decode(data):
    """Decode bytes to text, handling UTF-16/UTF-32 BOMs, UTF-8 and cp1252."""
    if data.startswith((b"\xff\xfe", b"\xfe\xff")):
        # BOM present: "utf-16" consumes it and picks the right byte order.
        # (UTF-32 LE also starts with ff fe, so try it first.)
        if data.startswith(b"\xff\xfe\x00\x00"):
            return data.decode("utf-32", errors="ignore")
        return data.decode("utf-16", errors="ignore")
    if data.startswith((b"\x00\x00\xfe\xff",)):
        return data.decode("utf-32", errors="ignore")
    # BOM-less UTF-16 (common from tools that skip the BOM): lots of NULs
    # in the first bytes, at every other position.
    head = data[:4096]
    if head and head.count(b"\x00") > len(head) // 4:
        even, odd = head[0::2].count(b"\x00"), head[1::2].count(b"\x00")
        enc = "utf-16-be" if even > odd else "utf-16-le"
        return data.decode(enc, errors="ignore")
    try:
        return data.decode("utf-8-sig")
    except UnicodeDecodeError:
        return data.decode("cp1252", errors="replace")


def _read_text(path):
    return _decode(path.read_bytes())


_CHARSET_RE = re.compile(rb"""charset\s*=\s*["']?\s*([A-Za-z0-9_.:-]+)""", re.I)


def _decode_html(data):
    """Like _decode, but honours <meta charset> / http-equiv when there is no BOM."""
    if not data.startswith((b"\xff\xfe", b"\xfe\xff", b"\xef\xbb\xbf", b"\x00\x00\xfe\xff")):
        match = _CHARSET_RE.search(data[:4096])
        if match and b"\x00" not in data[:4096]:
            try:
                return data.decode(match.group(1).decode("ascii"), errors="replace")
            except (LookupError, UnicodeError):
                pass  # unknown charset name: fall through to detection
    return _decode(data)


# Control characters carry no meaning; keep tab, newline and carriage return.
_CONTROL_CHARS = {c: None for c in [*range(0, 32), 127] if c not in (9, 10, 13)}


def _clean(text):
    """Remove NULs and other control characters (C-speed `str.translate`)."""
    return text.translate(_CONTROL_CHARS)


def _looks_binary(text):
    """True if the text is mostly unreadable (a binary file with a text extension)."""
    sample = text[:5000]
    if not sample:
        return False
    bad = sum(1 for c in sample if c == "\ufffd" or (c < " " and c not in "\n\t\r"))
    return bad / len(sample) > 0.1


class _HTMLText(HTMLParser):
    """Collect readable page text, ignoring markup, scripts and page chrome."""
    BLOCKS = {"address", "article", "blockquote", "br", "dd", "div", "dl",
              "dt", "h1", "h2", "h3", "h4", "h5", "h6", "header",
              "hr", "li", "main", "ol", "p", "section", "table", "td",
              "th", "tr", "ul", "pre"}
    # Content that repeats on every page and pollutes retrieval and test questions.
    SKIP = {"script", "style", "noscript", "svg", "template", "iframe",
            "nav", "footer", "aside", "head"}
    VOID = {"br", "hr", "img", "input", "meta", "link"}

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.parts = []
        self.ignored = 0
        self.title = ""
        self._in_title = False

    def handle_starttag(self, tag, attrs):
        if tag == "title":
            self._in_title = True
        elif tag in self.SKIP and tag not in self.VOID:
            self.ignored += 1
        elif not self.ignored and tag in self.BLOCKS:
            self.parts.append("\n")

    def handle_endtag(self, tag):
        if tag == "title":
            self._in_title = False
        elif tag in self.SKIP and self.ignored:
            self.ignored -= 1
        elif not self.ignored and tag in self.BLOCKS:
            self.parts.append("\n")

    def handle_data(self, data):
        if self._in_title:
            self.title += data
        elif not self.ignored:
            self.parts.append(data)


def _read_html(path):
    parser = _HTMLText()
    parser.feed(_decode_html(path.read_bytes()))
    parser.close()
    body = re.sub(r"[ \t\r\f\v\u00a0]+", " ", "".join(parser.parts))
    lines = [line.strip() for line in body.split("\n")]
    text = re.sub(r"\n{3,}", "\n\n", "\n".join(lines)).strip()
    title = " ".join(parser.title.split())
    return f"{title}\n\n{text}" if title and title not in text[:200] else text


def _read_json(path):
    raw = _read_text(path)
    try:  # pretty-print so minified files get line structure and chunk cleanly
        return json.dumps(json.loads(raw), indent=2, ensure_ascii=False)
    except ValueError:
        return raw


def _read_pdf(path):
    pypdf = _import("pypdf", "pypdf")
    return "\n\n".join((p.extract_text() or "") for p in pypdf.PdfReader(str(path)).pages)


def _read_docx(path):
    docx = _import("docx", "python-docx")
    document = docx.Document(str(path))
    parts = [p.text for p in document.paragraphs]
    for table in document.tables:
        for row in table.rows:
            cells = [c.text.strip() for c in row.cells if c.text.strip()]
            if cells:
                parts.append(" | ".join(cells))
    return "\n\n".join(p for p in parts if p.strip())


def _read_pptx(path):
    pptx = _import("pptx", "python-pptx")
    slides = []
    for number, slide in enumerate(pptx.Presentation(str(path)).slides, 1):
        lines = [f"Slide {number}"]
        for shape in slide.shapes:
            if shape.has_text_frame and shape.text_frame.text.strip():
                lines.append(shape.text_frame.text.strip())
            if getattr(shape, "has_table", False) and shape.has_table:
                for row in shape.table.rows:
                    cells = [c.text.strip() for c in row.cells if c.text.strip()]
                    if cells:
                        lines.append(" | ".join(cells))
        if slide.has_notes_slide and slide.notes_slide.notes_text_frame.text.strip():
            lines.append("Notes: " + slide.notes_slide.notes_text_frame.text.strip())
        slides.append("\n".join(lines))
    return "\n\n".join(slides)


def _sheet_text(name, rows):
    lines = [f"Sheet: {name}"]
    for row in rows:
        cells = [str(c).strip() for c in row if c is not None and str(c).strip()]
        if cells:
            lines.append(" | ".join(cells))
    return "\n".join(lines)


def _read_xlsx(path):
    openpyxl = _import("openpyxl", "openpyxl")
    workbook = openpyxl.load_workbook(str(path), read_only=True, data_only=True)
    try:
        return "\n\n".join(
            _sheet_text(ws.title, ws.iter_rows(values_only=True)) for ws in workbook.worksheets
        )
    finally:
        workbook.close()


def _read_xls(path):
    try:
        xlrd = _import("xlrd", "xlrd")
    except MissingDependency:
        try:  # fall back to converting with LibreOffice
            return _via_libreoffice(path, "xlsx", _read_xlsx)
        except MissingDependency:
            raise MissingDependency("pip install xlrd (or install LibreOffice)") from None
    book = xlrd.open_workbook(str(path))
    return "\n\n".join(
        _sheet_text(sheet.name, (sheet.row_values(i) for i in range(sheet.nrows)))
        for sheet in book.sheets()
    )


def _read_doc(path):
    return _via_libreoffice(path, "docx", _read_docx)


def _read_ppt(path):
    return _via_libreoffice(path, "pptx", _read_pptx)


READERS = {ext: _read_text for ext in TEXT_EXTENSIONS}
READERS.update({
    ".html": _read_html,
    ".htm": _read_html,
    ".json": _read_json,
    ".pdf": _read_pdf,
    ".docx": _read_docx,
    ".doc": _read_doc,
    ".xlsx": _read_xlsx,
    ".xls": _read_xls,
    ".pptx": _read_pptx,
    ".ppt": _read_ppt,
})

SUPPORTED_EXTENSIONS = frozenset(READERS)


# --------------------------------------------------------------------------
# Folder loader
# --------------------------------------------------------------------------
def load_docs(folder):
    """Load every readable document under `folder` (recursively)."""
    folder = Path(folder)
    docs, warned = {}, set()
    for path in sorted(folder.rglob("*")):
        if not path.is_file() or WORK_DIR_NAME in path.parts:
            continue
        if path.name.startswith(("~$", "._")):  # Office lock files, macOS AppleDouble metadata
            continue
        if "__MACOSX" in path.parts:  # macOS zip metadata folder
            continue
        reader = READERS.get(path.suffix.lower())
        if reader is None:
            continue
        try:
            text = reader(path)
        except MissingDependency as exc:
            ext = path.suffix.lower()
            if ext not in warned:  # warn once per file type, not per file
                print(f"  skipping {ext} files: {exc}")
                warned.add(ext)
            continue
        except Exception as exc:
            print(f"  skipping {path.name}: {exc}")
            continue
        if _looks_binary(text):
            print(f"  skipping {path.name}: looks like binary data")
            continue
        text = _clean(text)
        if len(text.strip()) >= MIN_DOC_CHARS:
            docs[str(path.relative_to(folder))] = text
    return docs
