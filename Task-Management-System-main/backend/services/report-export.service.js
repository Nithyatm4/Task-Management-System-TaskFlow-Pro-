'use strict';

/**
 * Server-side report exports: CSV, Excel and PDF — deliberately dependency-free.
 *
 *  - CSV   → `text/csv` (UTF-8 with BOM so Excel detects the encoding).
 *  - Excel → SpreadsheetML 2003 XML written as `.xls`, which Excel, LibreOffice
 *            and Google Sheets all open natively. A real `.xlsx` would require a
 *            ZIP container, which the standard library does not provide.
 *  - PDF   → a minimal PDF 1.4 writer (Helvetica text, header rules, page
 *            breaks and page numbers) so a report can be archived or printed
 *            without pulling in a headless browser.
 *
 * Every exporter takes the same input — an ordered column list and row objects —
 * so a report definition is written once and exported three ways.
 */

const ApiError = require('../utils/ApiError');

// ── shared helpers ──────────────────────────────────────────────────────────

function cellText(row, key) {
  const value = row[key];
  if (value === null || value === undefined) return '';
  return String(value);
}

// ── CSV ─────────────────────────────────────────────────────────────────────

function csvEscape(value) {
  const text = String(value);
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function toCsv(columns, rows) {
  const header = columns.map((column) => csvEscape(column.label)).join(',');
  const lines = rows.map((row) => columns.map((column) => csvEscape(cellText(row, column.key))).join(','));
  // BOM first so Excel opens the file as UTF-8.
  return `\ufeff${[header, ...lines].join('\r\n')}\r\n`;
}

// ── Excel (SpreadsheetML 2003) ──────────────────────────────────────────────

function xmlEscape(value) {
  return String(value).replace(/[&<>"']/g, (char) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[char]
  ));
}

function excelSheetName(base) {
  const name = String(base).replace(/[\\\/\?\*\[\]:]/g, ' ').trim().slice(0, 31);
  return name || 'Report';
}

function toExcelXml({ sheetName, columns, rows }) {
  const headerRow = `<Row>${columns
    .map((column) => `<Cell ss:StyleID="Header"><Data ss:Type="String">${xmlEscape(column.label)}</Data></Cell>`)
    .join('')}</Row>`;

  const bodyRows = rows.map((row) => `<Row>${columns
    .map((column) => {
      const value = row[column.key];
      if (value === null || value === undefined || value === '') return '<Cell/>';
      const type = typeof value === 'number' && Number.isFinite(value) ? 'Number' : 'String';
      return `<Cell><Data ss:Type="${type}">${xmlEscape(value)}</Data></Cell>`;
    })
    .join('')}</Row>`).join('\n');

  return `<?xml version="1.0"?>
<?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"
 xmlns:o="urn:schemas-microsoft-com:office:office"
 xmlns:x="urn:schemas-microsoft-com:office:excel"
 xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet"
 xmlns:html="http://www.w3.org/TR/REC-html40">
 <Styles>
  <Style ss:ID="Default" ss:Name="Normal"><Alignment ss:Vertical="Top"/></Style>
  <Style ss:ID="Header"><Font ss:Bold="1"/><Interior ss:Color="#DCE6F1" ss:Pattern="Solid"/></Style>
 </Styles>
 <Worksheet ss:Name="${xmlEscape(excelSheetName(sheetName))}">
  <Table>
${[headerRow, bodyRows].filter(Boolean).join('\n')}
  </Table>
  <WorksheetOptions xmlns="urn:schemas-microsoft-com:office:excel"><FreezePanes/></WorksheetOptions>
 </Worksheet>
</Workbook>
`;
}

// ── PDF ─────────────────────────────────────────────────────────────────────

const PDF_PAGE = { width: 595, height: 842, margin: 40 };
const PDF_ROW_HEIGHT = 18;
const PDF_HEADER_HEIGHT = 16;
const PDF_BODY_SIZE = 8.5;
const PDF_TITLE_SIZE = 15;
const PDF_SMALL_SIZE = 8;
/** Rows that fit between the table header and the footer on one page. */
const PDF_ROWS_PER_PAGE = 34;

/** PDF text strings are `(…)`: backslashes and parentheses must be escaped. */
function pdfEscape(value) {
  return String(value)
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)')
    .replace(/[^\x20-\x7E]/g, '?');
}

/** Approximate Helvetica advance width so text can be truncated to a column. */
function fitText(value, widthPt, fontSize) {
  const maxChars = Math.max(3, Math.floor((widthPt - 8) / (fontSize * 0.52)));
  const text = String(value == null ? '' : value);
  return text.length > maxChars ? `${text.slice(0, maxChars - 2)}..` : text;
}

function pdfTableWidth(columns) {
  return PDF_PAGE.width - PDF_PAGE.margin * 2;
}

function pdfColumnWidths(columns) {
  const total = pdfTableWidth(columns);
  const width = total / columns.length;
  return columns.map(() => width);
}

function pdfPageStreams({ title, subtitle, meta, columns, rows }) {
  const widths = pdfColumnWidths(columns);
  const tableWidth = pdfTableWidth(columns);
  const xLeft = PDF_PAGE.margin;
  const headerTop = 742;
  const footerY = 28;
  const pages = [];
  const chunks = Math.max(1, Math.ceil(rows.length / PDF_ROWS_PER_PAGE));

  for (let page = 0; page < chunks; page += 1) {
    const out = [];
    const add = (text) => out.push(text);

    // Title block
    add(`0 0 0 rg BT /F2 ${PDF_TITLE_SIZE} Tf ${xLeft} ${PDF_PAGE.height - 52} Td (${pdfEscape(title)}) Tj ET`);
    if (subtitle) {
      add(`BT /F1 ${PDF_SMALL_SIZE + 1} Tf 0.35 g ${xLeft} ${PDF_PAGE.height - 64} Td (${pdfEscape(subtitle)}) Tj ET`);
    }
    if (meta) {
      add(`BT /F1 ${PDF_SMALL_SIZE} Tf 0.45 g ${xLeft} ${PDF_PAGE.height - 78} Td (${pdfEscape(meta)}) Tj ET`);
    }

    // Column header row
    add(`0.90 0.90 0.92 rg ${xLeft} ${headerTop - PDF_HEADER_HEIGHT} ${tableWidth} ${PDF_HEADER_HEIGHT} re f`);
    add('0 0 0 rg');
    columns.forEach((column, index) => {
      const x = xLeft + widths[index];
      const text = fitText(column.label, widths[index], PDF_BODY_SIZE);
      if (column.numeric) {
        const textWidth = text.length * PDF_BODY_SIZE * 0.52;
        add(`BT /F2 ${PDF_BODY_SIZE} Tf ${x + widths[index] - 6 - textWidth} ${headerTop - PDF_HEADER_HEIGHT + 5} Td (${pdfEscape(text)}) Tj ET`);
      } else {
        add(`BT /F2 ${PDF_BODY_SIZE} Tf ${x + 4} ${headerTop - PDF_HEADER_HEIGHT + 5} Td (${pdfEscape(text)}) Tj ET`);
      }
    });
    add(`0.55 g ${xLeft} ${headerTop - PDF_HEADER_HEIGHT} ${tableWidth} 0.6 re f`);

    // Data rows
    const pageRows = rows.slice(page * PDF_ROWS_PER_PAGE, (page + 1) * PDF_ROWS_PER_PAGE);
    pageRows.forEach((row, rowIndex) => {
      const top = headerTop - PDF_HEADER_HEIGHT - PDF_ROW_HEIGHT * (rowIndex + 1);
      if (rowIndex % 2 === 1) {
        add(`0.965 g ${xLeft} ${top} ${tableWidth} ${PDF_ROW_HEIGHT} re f 0 0 0 rg`);
      }
      columns.forEach((column, columnIndex) => {
        const x = xLeft + widths[columnIndex];
        const text = fitText(row[column.key], widths[columnIndex], PDF_BODY_SIZE);
        if (column.numeric) {
          const textWidth = text.length * PDF_BODY_SIZE * 0.52;
          add(`BT /F1 ${PDF_BODY_SIZE} Tf ${x + widths[columnIndex] - 6 - textWidth} ${top + 5} Td (${pdfEscape(text)}) Tj ET`);
        } else {
          add(`BT /F1 ${PDF_BODY_SIZE} Tf ${x + 4} ${top + 5} Td (${pdfEscape(text)}) Tj ET`);
        }
      });
    });

    // Footer
    add(`BT /F1 ${PDF_SMALL_SIZE} Tf 0.45 g ${xLeft} ${footerY} Td (TaskFlow Pro - Page ${page + 1} of ${chunks}) Tj ET`);

    pages.push(out.join('\n'));
  }

  return pages;
}

function buildPdf({ title, subtitle, meta, columns, rows }) {
  const streams = pdfPageStreams({ title, subtitle, meta, columns, rows });

  // Object layout: 1 catalog, 2 pages, 3 font, 4 bold font, then per page a
  // page object and its content stream.
  const pageObjectNumbers = [];
  const contentObjectNumbers = [];
  let nextNumber = 5;
  streams.forEach(() => {
    pageObjectNumbers.push(nextNumber);
    contentObjectNumbers.push(nextNumber + 1);
    nextNumber += 2;
  });

  const objects = [];
  objects[1] = '<< /Type /Catalog /Pages 2 0 R >>';
  objects[2] = `<< /Type /Pages /Kids [${pageObjectNumbers.map((n) => `${n} 0 R`).join(' ')}] /Count ${streams.length} >>`;
  objects[3] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>';
  objects[4] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>';
  streams.forEach((stream, index) => {
    objects[pageObjectNumbers[index]] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PDF_PAGE.width} ${PDF_PAGE.height}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${contentObjectNumbers[index]} 0 R >>`;
    objects[contentObjectNumbers[index]] = `<< /Length ${Buffer.byteLength(stream, 'latin1')} >>\nstream\n${stream}\nendstream`;
  });

  let body = '%PDF-1.4\n';
  const offsets = [];
  for (let number = 1; number < objects.length; number += 1) {
    offsets[number] = Buffer.byteLength(body, 'latin1');
    body += `${number} 0 obj\n${objects[number]}\nendobj\n`;
  }

  const xrefStart = Buffer.byteLength(body, 'latin1');
  body += `xref\n0 ${objects.length}\n0000000000 65535 f \n`;
  for (let number = 1; number < objects.length; number += 1) {
    body += `${String(offsets[number]).padStart(10, '0')} 00000 n \n`;
  }
  body += `trailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF`;

  return Buffer.from(body, 'latin1');
}

// ── HTTP dispatch ───────────────────────────────────────────────────────────

const FORMATS = {
  csv: { contentType: 'text/csv; charset=utf-8', extension: 'csv' },
  xls: { contentType: 'application/vnd.ms-excel', extension: 'xls' },
  pdf: { contentType: 'application/pdf', extension: 'pdf' },
};

/**
 * Serialise a report definition and stream it as a download.
 * @param {import('express').Response} res
 */
function send(res, { format, filenameBase, title, subtitle, meta, columns, rows }) {
  const spec = FORMATS[format];
  if (!spec) {
    throw ApiError.badRequest('Supported formats are csv, xls and pdf', 'INVALID_REPORT_FORMAT');
  }

  const stamp = new Date().toISOString().slice(0, 10);
  const filename = `${String(filenameBase).replace(/[^a-z0-9_-]+/gi, '-')}-${stamp}.${spec.extension}`;

  let body;
  if (format === 'csv') body = toCsv(columns, rows);
  else if (format === 'xls') body = toExcelXml({ sheetName: filenameBase, columns, rows });
  else body = buildPdf({ title, subtitle, meta, columns, rows });

  res.setHeader('Content-Type', spec.contentType);
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'no-store');
  return res.status(200).send(body);
}

module.exports = { send, toCsv, toExcelXml, buildPdf };
