"""
Zero-dependency Excel (.xlsx) datasheet manager for MoodMovieBot login records.
Creates, reads, appends, and updates `data/login_records.xlsx` using Python's
standard library (`zipfile` + `xml.etree.ElementTree`), producing a styled OOXML
workbook compatible with Microsoft Excel, Apple Numbers, LibreOffice, and Google Sheets.
"""

from __future__ import annotations

import datetime as _dt
import os
import threading
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path
from xml.sax.saxutils import escape as _xml_escape

SHEET_NAME = "Login_Records"
HEADERS = [
    "Login ID",
    "Timestamp (UTC)",
    "Local Time",
    "Full Name",
    "Google Email",
    "Auth Method",
    "Google Account ID",
    "Email Verified",
    "Session Status",
    "Client IP",
    "User Agent",
    "Login Count",
]
COL_WIDTHS = [13, 24, 22, 24, 32, 22, 26, 15, 16, 16, 42, 14]

_EXCEL_LOCK = threading.Lock()
_NS_MAIN = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"


def _col_letter(idx: int) -> str:
    """1-based column index -> Excel column letters (1 -> A, 27 -> AA)."""
    out = []
    while idx > 0:
        idx, rem = divmod(idx - 1, 26)
        out.append(chr(65 + rem))
    return "".join(reversed(out))


def _col_index(ref: str) -> int:
    """Extract 1-based column index from cell ref like 'C12'."""
    letters = "".join(ch for ch in ref if ch.isalpha()).upper()
    val = 0
    for ch in letters:
        val = val * 26 + (ord(ch) - 64)
    return val or 1


def _sanitize_cell_text(value: object) -> str:
    """Strip XML-illegal control characters and protect against spreadsheet formula injection."""
    text = "" if value is None else str(value)
    cleaned = "".join(
        ch for ch in text
        if ch in ("\t", "\n", "\r") or ord(ch) >= 0x20
    )
    if cleaned and cleaned[0] in ("=", "+", "-", "@", "\t", "\r"):
        cleaned = "'" + cleaned
    return cleaned[:500]


def _read_xlsx_rows(path: Path) -> list[list[str]]:
    """Read rows from sheet1 of an existing .xlsx file (supports inlineStr and sharedStrings)."""
    if not path.exists() or path.stat().st_size == 0:
        return []

    with zipfile.ZipFile(path, "r") as zf:
        shared: list[str] = []
        if "xl/sharedStrings.xml" in zf.namelist():
            sst_root = ET.fromstring(zf.read("xl/sharedStrings.xml"))
            for si in sst_root.findall(f"{{{_NS_MAIN}}}si"):
                parts = [t.text or "" for t in si.iter(f"{{{_NS_MAIN}}}t")]
                shared.append("".join(parts))

        sheet_bytes = zf.read("xl/worksheets/sheet1.xml")
        sheet_root = ET.fromstring(sheet_bytes)

    rows: list[list[str]] = []
    sheet_data = sheet_root.find(f"{{{_NS_MAIN}}}sheetData")
    if sheet_data is None:
        return rows

    for row_el in sheet_data.findall(f"{{{_NS_MAIN}}}row"):
        row_map: dict[int, str] = {}
        max_col = 0
        for idx_fallback, cell in enumerate(row_el.findall(f"{{{_NS_MAIN}}}c"), start=1):
            ref = cell.attrib.get("r", "")
            col_i = _col_index(ref) if ref else idx_fallback
            max_col = max(max_col, col_i)
            ctype = cell.attrib.get("t", "")

            if ctype == "s":
                v_el = cell.find(f"{{{_NS_MAIN}}}v")
                val = shared[int(v_el.text)] if (v_el is not None and v_el.text and int(v_el.text) < len(shared)) else ""
            elif ctype == "inlineStr":
                is_el = cell.find(f"{{{_NS_MAIN}}}is")
                val = "".join(t.text or "" for t in is_el.iter(f"{{{_NS_MAIN}}}t")) if is_el is not None else ""
            else:
                v_el = cell.find(f"{{{_NS_MAIN}}}v")
                val = v_el.text if (v_el is not None and v_el.text is not None) else ""
            row_map[col_i] = val

        row_vals = [row_map.get(c, "") for c in range(1, max(max_col, len(HEADERS)) + 1)]
        rows.append(row_vals[:len(HEADERS)])
    return rows


def _build_styles_xml() -> str:
    return """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <fonts count="4">
    <font><sz val="11"/><color rgb="FF1F1F23"/><name val="Helvetica Neue"/></font>
    <font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Courier New"/></font>
    <font><b/><sz val="11"/><color rgb="FF14532D"/><name val="Helvetica Neue"/></font>
    <font><sz val="11"/><color rgb="FF6B7280"/><name val="Helvetica Neue"/></font>
  </fonts>
  <fills count="5">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFE50914"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFF8F8FA"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFDCFCE7"/></patternFill></fill>
  </fills>
  <borders count="2">
    <border><left/><right/><top/><bottom/><diagonal/></border>
    <border>
      <left style="thin"><color rgb="FFE2E2E7"/></left>
      <right style="thin"><color rgb="FFE2E2E7"/></right>
      <top style="thin"><color rgb="FFE2E2E7"/></top>
      <bottom style="thin"><color rgb="FFE2E2E7"/></bottom>
      <diagonal/>
    </border>
  </borders>
  <cellStyleXfs count="1">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0"/>
  </cellStyleXfs>
  <cellXfs count="6">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1">
      <alignment horizontal="left" vertical="center" wrapText="1"/>
    </xf>
    <xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1">
      <alignment horizontal="left" vertical="center"/>
    </xf>
    <xf numFmtId="0" fontId="0" fillId="3" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1">
      <alignment horizontal="left" vertical="center"/>
    </xf>
    <xf numFmtId="0" fontId="2" fillId="4" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1">
      <alignment horizontal="center" vertical="center"/>
    </xf>
    <xf numFmtId="1" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyBorder="1" applyAlignment="1">
      <alignment horizontal="right" vertical="center"/>
    </xf>
  </cellXfs>
  <cellStyles count="1">
    <cellStyle name="Normal" xfId="0" builtinId="0"/>
  </cellStyles>
</styleSheet>
"""


def _build_sheet_xml(rows: list[list[str]]) -> str:
    last_col = _col_letter(len(HEADERS))
    last_row = max(1, len(rows))
    cols_xml = "".join(
        f'<col min="{i}" max="{i}" width="{w}" customWidth="1"/>'
        for i, w in enumerate(COL_WIDTHS, start=1)
    )

    row_xml_parts: list[str] = []
    for r_idx, row in enumerate(rows, start=1):
        height_attr = ' ht="26" customHeight="1"' if r_idx == 1 else ' ht="21" customHeight="1"'
        cells_xml: list[str] = []
        is_alt = r_idx > 1 and (r_idx % 2 == 1)

        for c_idx in range(1, len(HEADERS) + 1):
            ref = f"{_col_letter(c_idx)}{r_idx}"
            raw_val = row[c_idx - 1] if c_idx - 1 < len(row) else ""

            if r_idx == 1:
                style_id = 1
                text = _xml_escape(_sanitize_cell_text(raw_val))
                cells_xml.append(f'<c r="{ref}" s="{style_id}" t="inlineStr"><is><t>{text}</t></is></c>')
            elif c_idx == 12:
                # Numeric login count
                try:
                    num = int(str(raw_val).strip())
                    cells_xml.append(f'<c r="{ref}" s="5"><v>{num}</v></c>')
                except ValueError:
                    text = _xml_escape(_sanitize_cell_text(raw_val))
                    cells_xml.append(f'<c r="{ref}" s="2" t="inlineStr"><is><t>{text}</t></is></c>')
            else:
                if c_idx == 9 and str(raw_val).strip().lower() == "active":
                    style_id = 4
                else:
                    style_id = 3 if is_alt else 2
                text = _xml_escape(_sanitize_cell_text(raw_val))
                cells_xml.append(f'<c r="{ref}" s="{style_id}" t="inlineStr"><is><t>{text}</t></is></c>')

        row_xml_parts.append(f'<row r="{r_idx}"{height_attr}>{"".join(cells_xml)}</row>')

    return (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"'
        ' xmlns:r="http://schemas.openxmlformats.org/officeDocument/relationships">'
        f'<dimension ref="A1:{last_col}{last_row}"/>'
        '<sheetViews>'
        '<sheetView tabSelected="1" workbookViewId="0">'
        '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>'
        '</sheetView>'
        '</sheetViews>'
        '<sheetFormatPr defaultRowHeight="20"/>'
        f'<cols>{cols_xml}</cols>'
        f'<sheetData>{"".join(row_xml_parts)}</sheetData>'
        f'<autoFilter ref="A1:{last_col}{last_row}"/>'
        '</worksheet>'
    )


def _write_xlsx_rows(path: Path, rows: list[list[str]]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = path.with_suffix(".tmp.xlsx")

    content_types = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
</Types>"""

    root_rels = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>"""

    workbook_xml = f"""<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/relationships">
  <sheets>
    <sheet name="{_xml_escape(SHEET_NAME)}" sheetId="1" r:id="rId1"/>
  </sheets>
</workbook>"""

    workbook_rels = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>"""

    with zipfile.ZipFile(tmp_path, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("[Content_Types].xml", content_types)
        zf.writestr("_rels/.rels", root_rels)
        zf.writestr("xl/workbook.xml", workbook_xml)
        zf.writestr("xl/_rels/workbook.xml.rels", workbook_rels)
        zf.writestr("xl/styles.xml", _build_styles_xml())
        zf.writestr("xl/worksheets/sheet1.xml", _build_sheet_xml(rows))

    tmp_path.replace(path)
    try:
        os.chmod(path, 0o600)
    except OSError:
        pass


def ensure_workbook(path: Path) -> None:
    """Create the Excel datasheet with styled headers if it does not exist yet."""
    with _EXCEL_LOCK:
        if path.exists() and path.stat().st_size > 0:
            rows = _read_xlsx_rows(path)
            if rows and rows[0][:len(HEADERS)] == HEADERS:
                return
        _write_xlsx_rows(path, [list(HEADERS)])


def record_login_entry(
    path: Path,
    *,
    name: str,
    email: str,
    auth_method: str,
    google_sub: str,
    email_verified: bool,
    client_ip: str,
    user_agent: str,
) -> dict:
    """Append a new Google sign-in entry into the Excel datasheet and return summary."""
    now_utc = _dt.datetime.now(_dt.timezone.utc).strftime("%Y-%m-%d %H:%M:%S UTC")
    now_local = _dt.datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    norm_email = email.strip().lower()

    with _EXCEL_LOCK:
        rows = _read_xlsx_rows(path) if (path.exists() and path.stat().st_size > 0) else []
        if not rows or rows[0][:len(HEADERS)] != HEADERS:
            rows = [list(HEADERS)]

        data_rows = rows[1:]
        if google_sub:
            prior_count = sum(
                1 for r in data_rows
                if (len(r) > 6 and r[6].strip() == google_sub)
                or (len(r) > 4 and not (len(r) > 6 and r[6].strip()) and r[4].strip().lower() == norm_email)
            )
        else:
            prior_count = sum(1 for r in data_rows if len(r) > 4 and r[4].strip().lower() == norm_email)
        login_id = f"LOG-{len(data_rows) + 1:04d}"
        login_count = prior_count + 1

        new_row = [
            login_id,
            now_utc,
            now_local,
            name.strip() or norm_email.split("@")[0],
            norm_email,
            auth_method,
            google_sub,
            "Yes" if email_verified else "No",
            "Active",
            client_ip,
            user_agent[:180],
            str(login_count),
        ]
        rows.append(new_row)
        _write_xlsx_rows(path, rows)

    return {
        "loginId": login_id,
        "timestampUtc": now_utc,
        "localTime": now_local,
        "name": new_row[3],
        "email": norm_email,
        "authMethod": auth_method,
        "loginCount": login_count,
        "totalRecords": len(rows) - 1,
        "excelFile": path.name,
    }


def mark_logout_entry(path: Path, login_id: str) -> bool:
    """Update the Session Status column to 'Signed Out' for the matching Login ID."""
    if not login_id:
        return False
    with _EXCEL_LOCK:
        if not path.exists() or path.stat().st_size == 0:
            return False
        rows = _read_xlsx_rows(path)
        updated = False
        for row in rows[1:]:
            if row and row[0] == login_id:
                while len(row) < len(HEADERS):
                    row.append("")
                row[8] = "Signed Out"
                updated = True
                break
        if updated:
            _write_xlsx_rows(path, rows)
        return updated


def get_excel_summary(path: Path, limit: int = 25) -> dict:
    """Read recent records and totals from the Excel datasheet."""
    ensure_workbook(path)
    with _EXCEL_LOCK:
        rows = _read_xlsx_rows(path)
    data_rows = rows[1:]
    records = []
    for row in reversed(data_rows[-limit:]):
        padded = row + [""] * (len(HEADERS) - len(row))
        records.append({
            "loginId": padded[0],
            "timestampUtc": padded[1],
            "localTime": padded[2],
            "name": padded[3],
            "email": padded[4],
            "authMethod": padded[5],
            "googleId": padded[6],
            "emailVerified": padded[7],
            "sessionStatus": padded[8],
            "clientIp": padded[9],
            "loginCount": padded[11],
        })
    return {
        "fileName": path.name,
        "relativePath": str(path.name),
        "sheetName": SHEET_NAME,
        "headers": list(HEADERS),
        "totalRecords": len(data_rows),
        "records": records,
    }
