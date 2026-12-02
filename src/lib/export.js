import * as XLSX from 'xlsx';
import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';

/**
 * A section is { title, columns: [{ key, label, get?(row) }], rows }.
 * Every export takes the same list of sections, so on-screen tables and files always match.
 */
const cellValue = (col, row) => {
  const v = col.get ? col.get(row) : row[col.key];
  return v == null ? '' : v;
};

const toMatrix = (section) => [section.columns.map((c) => c.label), ...section.rows.map((r) => section.columns.map((c) => cellValue(c, r)))];

const stamp = () => new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
const safeName = (s) => s.replace(/[^a-z0-9-_]+/gi, '_').replace(/_+/g, '_');

function metaLines(meta = {}) {
  const lines = [`Generated: ${new Date().toLocaleString()}`];
  Object.entries(meta.filters || {}).forEach(([k, v]) => v && lines.push(`${k}: ${v}`));
  return lines;
}

export function exportXLSX(title, sections, meta) {
  const wb = XLSX.utils.book_new();
  const used = new Set();
  sections.forEach((s, i) => {
    const matrix = toMatrix(s);
    const ws = XLSX.utils.aoa_to_sheet(i === 0 ? [[title], ...metaLines(meta).map((l) => [l]), [], ...matrix] : matrix);
    ws['!cols'] = s.columns.map((c, ci) => ({
      wch: Math.min(48, Math.max(c.label.length, ...s.rows.slice(0, 500).map((r) => String(cellValue(c, r)).length)) + 2),
    }));
    let name = (s.sheet || s.title || `Sheet ${i + 1}`).replace(/[\\/?*[\]:]/g, ' ').slice(0, 31);
    while (used.has(name)) name = `${name.slice(0, 28)} ${i}`;
    used.add(name);
    XLSX.utils.book_append_sheet(wb, ws, name);
  });
  XLSX.writeFile(wb, `${safeName(title)}_${stamp()}.xlsx`);
}

const csvEscape = (v) => {
  const s = String(v ?? '');
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export function exportCSV(title, sections) {
  const parts = sections.map((s) => {
    const body = toMatrix(s).map((r) => r.map(csvEscape).join(',')).join('\r\n');
    return sections.length > 1 ? `${csvEscape(s.title)}\r\n${body}` : body;
  });
  const blob = new Blob(['﻿' + parts.join('\r\n\r\n')], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${safeName(title)}_${stamp()}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function exportPDF(title, sections, meta) {
  const wide = sections.some((s) => s.columns.length > 6);
  const doc = new jsPDF({ orientation: wide ? 'landscape' : 'portrait', unit: 'pt', format: 'a4' });
  const margin = 36;
  doc.setFontSize(16);
  doc.text(title, margin, margin + 6);
  doc.setFontSize(9);
  doc.setTextColor(100);
  const lines = metaLines(meta);
  lines.forEach((l, i) => doc.text(l, margin, margin + 24 + i * 12));
  let y = margin + 30 + lines.length * 12;

  sections.forEach((s) => {
    if (y > doc.internal.pageSize.getHeight() - 80) {
      doc.addPage();
      y = margin;
    }
    doc.setFontSize(11);
    doc.setTextColor(20);
    doc.text(s.title || '', margin, y);
    const [head, ...body] = toMatrix(s);
    autoTable(doc, {
      startY: y + 6,
      head: [head],
      body: body.map((r) => r.map(String)),
      margin: { left: margin, right: margin },
      styles: { fontSize: 7.5, cellPadding: 3, overflow: 'linebreak' },
      headStyles: { fillColor: [30, 41, 59], textColor: 255 },
      alternateRowStyles: { fillColor: [245, 247, 250] },
      didParseCell: (d) => {
        if (d.section === 'body' && s.rows[d.row.index]?._total) d.cell.styles.fontStyle = 'bold';
      },
    });
    y = doc.lastAutoTable.finalY + 24;
  });

  const pages = doc.getNumberOfPages();
  for (let p = 1; p <= pages; p++) {
    doc.setPage(p);
    doc.setFontSize(8);
    doc.setTextColor(140);
    doc.text(`Page ${p} of ${pages}`, doc.internal.pageSize.getWidth() - margin - 50, doc.internal.pageSize.getHeight() - 16);
  }
  doc.save(`${safeName(title)}_${stamp()}.pdf`);
}

/**
 * Reads the first sheet of an .xlsx/.xls/.csv file as rows of cells.
 * `firstRow` is the spreadsheet row number (1-based) of matrix[0].
 */
export async function readSpreadsheet(file) {
  const buf = await file.arrayBuffer();
  const wb = XLSX.read(buf, { type: 'array', cellDates: true });
  const ws = wb.Sheets[wb.SheetNames[0]];
  if (!ws?.['!ref']) return { matrix: [], firstRow: 1 };
  const matrix = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '', raw: true, blankrows: true });
  return { matrix, firstRow: XLSX.utils.decode_range(ws['!ref']).s.r + 1 };
}

function writeTemplate(filename, sheet, header, sample, help) {
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet([header, ...sample]);
  ws['!cols'] = header.map((h) => ({ wch: Math.max(16, h.length + 2) }));
  XLSX.utils.book_append_sheet(wb, ws, sheet);
  const info = XLSX.utils.aoa_to_sheet([['Column', 'Notes'], ...help]);
  info['!cols'] = [{ wch: 18 }, { wch: 90 }];
  XLSX.utils.book_append_sheet(wb, info, 'Instructions');
  XLSX.writeFile(wb, filename);
}

/** Stock upload: five columns, any cell may be left blank. */
export function downloadStockTemplate() {
  writeTemplate('stock_upload_template.xlsx', 'Stock',
    ['company', 'category', 'brand', 'model', 'serial_number', 'status', 'employee_email', 'employee_name'],
    [
      ['AS', 'Laptop', 'Dell', 'Latitude 5440', 'SN-ABC-1001', '', '', ''],
      ['CL', 'Monitor', 'LG', '27UL500', '', 'Retired', '', ''],
      ['SHARED', 'Laptop', 'HP', 'EliteBook 840', 'SN-HP-2002', 'Assigned', 'jane.doe@cl.com', 'Jane Doe'],
      ['', 'Mouse', 'Logitech', '', '', 'In repair', '', ''],
    ],
    [
      ['company', 'AS, CL or SHARED. Blank uses the default company chosen on the upload page (new items only).'],
      ['category', 'Name or code, e.g. Laptop / LAP. Blank becomes "Other". A new name creates that category.'],
      ['brand', 'Optional'],
      ['model', 'Optional'],
      ['serial_number', 'Optional. Must not repeat within the same category.'],
      ['status', 'Optional: Available, Assigned, In repair, Damaged, Lost or Retired. Blank: new items are Available, existing items keep their status.'],
      ['employee_email / employee_name', 'Only for Assigned. The employee is created if new.'],
      ['asset_tag (optional)', 'Fill in to update a specific existing asset. Otherwise an item with the same serial number is updated.'],
      ['', 'Rows matching an existing asset (same asset ID or serial) update only the cells you filled in. Other rows are added to stock as available with an auto-generated asset ID. Assign items separately with the assignment upload.'],
    ]);
}

/** Assignment upload: assigns items already in stock to employees. */
export function downloadAssignTemplate() {
  writeTemplate('assign_upload_template.xlsx', 'Assign',
    ['employee_email', 'employee_name', 'asset_tag', 'serial_number', 'company', 'category'],
    [
      ['jane.doe@cl.com', 'Jane Doe', 'CL-LAP-00012', '', '', ''],
      ['john.smith@as.com', 'John Smith', '', 'SN-ABC-1001', '', ''],
      ['john.smith@as.com', 'John Smith', '', '', 'AS', 'Mouse'],
    ],
    [
      ['employee_email', 'Required. The employee is created if new.'],
      ['employee_name', 'Optional'],
      ['asset_tag', 'Assign this exact asset, or'],
      ['serial_number', 'assign the asset with this serial, or'],
      ['company + category', "assign the next available item of that category from that company's stock (company blank uses the page default)."],
    ]);
}
