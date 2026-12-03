import ExcelJS from 'exceljs';
import {jsPDF} from 'jspdf';
import type {PaymentRecord, StudentRecord} from '../types';
import {PAYMENT_METHOD_LABELS, formatEGP} from '../types';

export async function exportToExcel(
  rows: Array<Record<string, unknown>>,
  sheetName: string,
  fileName: string
): Promise<void> {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet(sheetName.slice(0, 31), {
    views: [{rightToLeft: true}],
  });

  const keys = Object.keys(rows[0] || {});
  if (keys.length > 0) {
    sheet.columns = keys.map((k) => ({
      header: k,
      key: k,
      width: 22,
    }));
    const headerRow = sheet.getRow(1);
    headerRow.font = {bold: true};
    rows.forEach((row) => sheet.addRow(row));
  }

  const buffer = await workbook.xlsx.writeBuffer();
  const blob = new Blob([buffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName.endsWith('.xlsx') ? fileName : `${fileName}.xlsx`;
  a.click();
  URL.revokeObjectURL(url);
}

export async function downloadStudentsExcelTemplate(): Promise<void> {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('نموذج الطلاب', {
    views: [{rightToLeft: true}],
  });
  const headers = [
    'الاسم الكامل',
    'رقم الهاتف',
    'هاتف ولي الأمر',
    'المرحلة',
    'الصف',
    'المدرسة',
    'العنوان',
    'المجموعة',
  ];
  sheet.columns = headers.map((h) => ({header: h, key: h, width: 22}));
  sheet.getRow(1).font = {bold: true};

  const buffer = await workbook.xlsx.writeBuffer();
  const blob = new Blob([buffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'نموذج_استيراد_الطلاب.xlsx';
  a.click();
  URL.revokeObjectURL(url);
}

export async function parseStudentsExcelFile(file: File): Promise<Array<Record<string, unknown>>> {
  const buffer = await file.arrayBuffer();

  // Support CSV files directly as well
  if (file.name.toLowerCase().endsWith('.csv')) {
    const text = new TextDecoder('utf-8').decode(buffer).replace(/^\uFEFF/, '');
    const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0);
    if (lines.length < 2) return [];
    const headers = lines[0].split(',').map((h) => h.trim().replace(/^"|"$/g, ''));
    return lines.slice(1).map((line) => {
      const cells = line.split(',').map((c) => c.trim().replace(/^"|"$/g, ''));
      const obj: Record<string, unknown> = {};
      headers.forEach((h, idx) => {
        if (h) obj[h] = cells[idx] ?? '';
      });
      return obj;
    });
  }

  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer);
  const sheet = workbook.worksheets[0];
  if (!sheet) return [];

  const headers: string[] = [];
  const results: Array<Record<string, unknown>> = [];

  sheet.eachRow((row, rowNumber) => {
    if (rowNumber === 1) {
      row.eachCell((cell, colNumber) => {
        headers[colNumber] = String(cell.text || cell.value || '').trim();
      });
      return;
    }
    const obj: Record<string, unknown> = {};
    let hasValue = false;
    row.eachCell((cell, colNumber) => {
      const key = headers[colNumber];
      if (!key) return;
      const val = cell.text !== undefined ? String(cell.text).trim() : String(cell.value ?? '').trim();
      if (val) hasValue = true;
      obj[key] = val;
    });
    if (hasValue) results.push(obj);
  });

  return results;
}

export async function exportStudentsListExcel(
  students: StudentRecord[],
  currencyLabel = 'ج.م'
): Promise<void> {
  const rows = students.map((s) => ({
    'الرقم التعريفي': s.student_code,
    'الاسم الكامل': s.full_name,
    'هاتف الطالب': s.phone,
    'هاتف ولي الأمر': s.parent_phone,
    المرحلة: s.stage,
    الصف: s.grade,
    المدرسة: s.school_name || '',
    المجموعات: (s.groups || []).map((g) => g.group_name).join('، '),
    الحالة: s.status,
    [`إجمالي المدفوع (${currencyLabel})`]: s.total_paid ?? 0,
    [`الرصيد المتبقي (${currencyLabel})`]: s.outstanding_balance ?? 0,
  }));
  await exportToExcel(rows, 'قائمة الطلاب', `students_${new Date().toISOString().slice(0, 10)}.xlsx`);
}

/**
 * Generates an Arabic RTL PDF Receipt using high-DPI Canvas + jsPDF so Arabic letters
 * are rendered with full native ligatures and RTL alignment (no broken PDF fonts, 100% free).
 */
export async function exportReceiptPdf(
  payment: PaymentRecord,
  centerName = 'Student Scan & Pay',
  receiptFooter = 'شكراً لتعاونكم — يحتفظ بهذا الإيصال للمراجعة.',
  currencyLabel = 'ج.م'
): Promise<void> {
  if (document.fonts) {
    await document.fonts.ready;
  }

  const canvas = document.createElement('canvas');
  canvas.width = 900;
  canvas.height = 1260;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  ctx.direction = 'rtl';
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  // Header band
  ctx.fillStyle = '#0B1124';
  ctx.fillRect(0, 0, canvas.width, 185);
  ctx.fillStyle = '#7C3AED';
  ctx.fillRect(0, 177, canvas.width, 8);

  ctx.fillStyle = '#FFFFFF';
  ctx.font = '700 36px Cairo, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText(centerName, 450, 80);

  ctx.fillStyle = '#C4B5FD';
  ctx.font = '600 24px Cairo, sans-serif';
  ctx.fillText('إيصال تحصيل اشتراك شهري', 450, 134);

  // Transaction number & date strip
  ctx.fillStyle = '#F8FAFC';
  ctx.fillRect(50, 215, 800, 82);
  ctx.strokeStyle = '#E2E8F0';
  ctx.lineWidth = 2;
  ctx.strokeRect(50, 215, 800, 82);

  ctx.fillStyle = '#334155';
  ctx.font = '700 20px Tajawal, sans-serif';
  ctx.textAlign = 'right';
  ctx.fillText(`رقم الإيصال: ${payment.transaction_number}`, 820, 264);
  ctx.textAlign = 'left';
  ctx.fillText(`تاريخ العملية: ${payment.payment_date}`, 80, 264);

  // Details rows
  const rows: Array<[string, string]> = [
    ['اسم الطالب', payment.student_name],
    ['كود الطالب', payment.student_code],
    ['المجموعة الدراسية', payment.group_name],
    ['المدرس', payment.teacher_name],
    ['شهر الاشتراك', payment.billing_month],
    ['طريقة الدفع', PAYMENT_METHOD_LABELS[payment.payment_method] || payment.payment_method],
    ['المبلغ المدفوع في العملية', formatEGP(payment.amount, currencyLabel)],
    [
      'إجمالي الاشتراك',
      payment.fee_final_amount !== undefined ? formatEGP(payment.fee_final_amount, currencyLabel) : '—',
    ],
    [
      'إجمالي المدفوع للشهر',
      payment.fee_paid_amount !== undefined ? formatEGP(payment.fee_paid_amount, currencyLabel) : '—',
    ],
    [
      'المتبقي على الشهر',
      payment.fee_remaining_amount !== undefined
        ? formatEGP(payment.fee_remaining_amount, currencyLabel)
        : '—',
    ],
    ['المحصّل / الموظف', payment.recorded_by_name || 'الإدارة'],
  ];

  if (payment.notes) {
    rows.push(['ملاحظات', payment.notes]);
  }
  if (payment.is_reversed) {
    rows.push(['حالة العملية', `معكوسة (${payment.reversal_number || ''})`]);
  }

  let y = 355;
  rows.forEach(([label, value], i) => {
    if (i % 2 === 0) {
      ctx.fillStyle = '#F8FAFC';
      ctx.fillRect(50, y - 34, 800, 52);
    }
    ctx.fillStyle = '#64748B';
    ctx.font = '600 20px Cairo, sans-serif';
    ctx.textAlign = 'right';
    ctx.fillText(label, 825, y);

    const isHighlighted = label === 'المبلغ المدفوع في العملية';
    const isRemaining = label === 'المتبقي على الشهر';
    ctx.fillStyle = isHighlighted ? '#5B21B6' : isRemaining ? '#BE123C' : '#0F172A';
    ctx.font = isHighlighted ? '700 24px Cairo, sans-serif' : '600 21px Tajawal, sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText(String(value), 75, y);
    y += 54;
  });

  // Footer
  const footerY = Math.max(1150, y + 36);
  ctx.strokeStyle = '#CBD5E1';
  ctx.beginPath();
  ctx.moveTo(50, footerY);
  ctx.lineTo(850, footerY);
  ctx.stroke();

  ctx.fillStyle = '#64748B';
  ctx.font = '500 19px Tajawal, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText(receiptFooter, 450, footerY + 46);

  const pdf = new jsPDF({orientation: 'portrait', unit: 'mm', format: 'a5'});
  const imgData = canvas.toDataURL('image/png');
  pdf.addImage(imgData, 'PNG', 0, 0, 148, 207);
  pdf.save(`receipt_${payment.transaction_number}.pdf`);
}

/**
 * Generates an Arabic RTL table report PDF using Canvas + jsPDF (100% free & RTL-accurate).
 */
export async function exportArabicReportPdf(params: {
  title: string;
  subtitle: string;
  centerName: string;
  headers: string[];
  rows: string[][];
  summaryLines?: string[];
  fileName: string;
}): Promise<void> {
  if (document.fonts) {
    await document.fonts.ready;
  }

  const rowHeight = 46;
  const maxRowsPerPage = 24;
  const totalPages = Math.max(1, Math.ceil(params.rows.length / maxRowsPerPage));
  const pdf = new jsPDF({orientation: 'landscape', unit: 'mm', format: 'a4'});

  for (let page = 0; page < totalPages; page++) {
    if (page > 0) pdf.addPage();

    const canvas = document.createElement('canvas');
    canvas.width = 1600;
    canvas.height = 1130;
    const ctx = canvas.getContext('2d');
    if (!ctx) continue;

    ctx.direction = 'rtl';
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    // Header
    ctx.fillStyle = '#0B1124';
    ctx.fillRect(0, 0, canvas.width, 130);
    ctx.fillStyle = '#7C3AED';
    ctx.fillRect(0, 124, canvas.width, 6);

    ctx.fillStyle = '#FFFFFF';
    ctx.font = '700 32px Cairo, sans-serif';
    ctx.textAlign = 'right';
    ctx.fillText(`${params.centerName} — ${params.title}`, 1540, 62);

    ctx.fillStyle = '#CBD5E1';
    ctx.font = '500 20px Tajawal, sans-serif';
    ctx.fillText(params.subtitle, 1540, 102);

    ctx.textAlign = 'left';
    ctx.fillText(`صفحة ${page + 1} من ${totalPages}`, 60, 102);

    let y = 175;
    if (page === 0 && params.summaryLines && params.summaryLines.length > 0) {
      ctx.fillStyle = '#F8FAFC';
      ctx.fillRect(50, y - 28, 1500, 54);
      ctx.strokeStyle = '#E2E8F0';
      ctx.strokeRect(50, y - 28, 1500, 54);
      ctx.fillStyle = '#0F172A';
      ctx.font = '600 20px Cairo, sans-serif';
      ctx.textAlign = 'right';
      ctx.fillText(params.summaryLines.join('   •   '), 1525, y + 6);
      y += 66;
    }

    // Table header
    const colCount = params.headers.length;
    const tableWidth = 1500;
    const colWidth = tableWidth / colCount;
    ctx.fillStyle = '#1E1B4B';
    ctx.fillRect(50, y - 30, tableWidth, 44);
    ctx.fillStyle = '#FFFFFF';
    ctx.font = '700 18px Cairo, sans-serif';
    ctx.textAlign = 'right';

    params.headers.forEach((h, i) => {
      const x = 50 + tableWidth - i * colWidth - 14;
      ctx.fillText(h.slice(0, 24), x, y);
    });

    y += 42;
    const slice = params.rows.slice(page * maxRowsPerPage, (page + 1) * maxRowsPerPage);
    slice.forEach((row, rIdx) => {
      if (rIdx % 2 === 1) {
        ctx.fillStyle = '#F8FAFC';
        ctx.fillRect(50, y - 28, tableWidth, rowHeight);
      }
      ctx.strokeStyle = '#E2E8F0';
      ctx.beginPath();
      ctx.moveTo(50, y + 16);
      ctx.lineTo(1550, y + 16);
      ctx.stroke();

      ctx.fillStyle = '#0F172A';
      ctx.font = '500 17px Tajawal, sans-serif';
      ctx.textAlign = 'right';
      row.forEach((cell, cIdx) => {
        const x = 50 + tableWidth - cIdx * colWidth - 14;
        ctx.fillText(String(cell ?? '').slice(0, 28), x, y);
      });
      y += rowHeight;
    });

    const imgData = canvas.toDataURL('image/png');
    pdf.addImage(imgData, 'PNG', 0, 0, 297, 210);
  }

  pdf.save(params.fileName.endsWith('.pdf') ? params.fileName : `${params.fileName}.pdf`);
}
