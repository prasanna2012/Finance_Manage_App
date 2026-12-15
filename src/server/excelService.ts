import crypto from 'crypto';
import Decimal from 'decimal.js';
import ExcelJS from 'exceljs';
import type {
  CustomerLoanDetail,
  ExcelImportPreviewLoan,
  ExcelImportPreviewResponse,
  PaymentStatus,
} from '../shared/types.ts';
import {
  addMonthsToIsoDate,
  getTodayIsoDate,
  recalculateLoanSchedule,
  toMoneyNumber,
  type RawInstallmentState,
} from './loanEngine.ts';
import { getLoanDetail, listAllLoans } from './loanService.ts';

function extractCellPrimitive(cell: ExcelJS.Cell): unknown {
  const val = cell.value;
  if (val === null || val === undefined) return null;
  if (val instanceof Date) return val;
  if (typeof val === 'object') {
    if ('result' in val && val.result !== undefined) return val.result;
    if ('richText' in val && Array.isArray(val.richText)) {
      return val.richText.map((rt) => rt.text).join('');
    }
    if ('text' in val && typeof val.text === 'string') return val.text;
  }
  return val;
}

function parseNumber(val: unknown): number | null {
  if (val === null || val === undefined || val === '') return null;
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  const cleaned = String(val)
    .replace(/[₹,\s]/g, '')
    .replace(/INR/gi, '')
    .trim();
  if (!cleaned) return null;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : null;
}

function parseIsoDate(val: unknown): string | null {
  if (val === null || val === undefined || val === '') return null;
  if (val instanceof Date && !Number.isNaN(val.getTime())) {
    const y = val.getUTCFullYear();
    const m = String(val.getUTCMonth() + 1).padStart(2, '0');
    const d = String(val.getUTCDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  if (typeof val === 'number' && val > 20000 && val < 90000) {
    // Excel serial date
    const epoch = new Date(Date.UTC(1899, 11, 30));
    epoch.setUTCDate(epoch.getUTCDate() + Math.floor(val));
    const y = epoch.getUTCFullYear();
    const m = String(epoch.getUTCMonth() + 1).padStart(2, '0');
    const d = String(epoch.getUTCDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  const str = String(val).trim();
  if (!str) return null;
  const isoMatch = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(str);
  if (isoMatch) {
    return `${isoMatch[1]}-${isoMatch[2].padStart(2, '0')}-${isoMatch[3].padStart(2, '0')}`;
  }
  const dmyMatch = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})$/.exec(str);
  if (dmyMatch) {
    const day = Number(dmyMatch[1]);
    const month = Number(dmyMatch[2]);
    let year = Number(dmyMatch[3]);
    if (year < 100) year += 2000;
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    }
  }
  const parsed = new Date(str);
  if (!Number.isNaN(parsed.getTime()) && parsed.getFullYear() >= 1990 && parsed.getFullYear() <= 2100) {
    const y = parsed.getFullYear();
    const m = String(parsed.getMonth() + 1).padStart(2, '0');
    const d = String(parsed.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  return null;
}

function normalizeStatus(val: unknown): PaymentStatus {
  const s = String(val ?? '')
    .trim()
    .toUpperCase()
    .replace(/[_-]+/g, ' ');
  if (!s) return 'NOT_PAID';
  if (s === 'CLOSED' || s.includes('CLOSE') || s.includes('SETTLED') || s.includes('STOP')) {
    return 'CLOSED';
  }
  if (s === 'NOT PAID' || s.includes('UNPAID') || s.includes('PENDING') || s.includes('DUE') || s === 'NO' || s === 'N') {
    return 'NOT_PAID';
  }
  if (s === 'PAID' || s.includes('RECEIVED') || s.includes('DONE') || s === 'YES' || s === 'Y' || s === 'P') {
    return 'PAID';
  }
  return 'NOT_PAID';
}

interface ParsedRow {
  serialNumber: number;
  customerName?: string;
  mobileNumber?: string;
  loanStartDate?: string | null;
  originalPrincipal?: number | null;
  dueDate: string | null;
  interestAmount: number | null;
  principalDeduction: number | null;
  installmentAmount: number | null;
  status: PaymentStatus;
  actualPaidDate: string | null;
  excelBalance: number | null;
}

function buildPreviewLoan(params: {
  customerName: string;
  mobileNumber: string;
  loanStartDate: string;
  originalPrincipal: number;
  interestPerLakh: number;
  principalReductionPerLakh: number;
  rows: ParsedRow[];
  warnings: string[];
}): ExcelImportPreviewLoan {
  const sortedRows = [...params.rows].sort((a, b) => a.serialNumber - b.serialNumber);
  const firstInstallmentDate =
    sortedRows.find((r) => r.dueDate)?.dueDate || addMonthsToIsoDate(params.loanStartDate, 1);
  const dueDay = Number(firstInstallmentDate.slice(8, 10)) || 1;
  const tenureMonths = Math.max(sortedRows.length, 36);

  const rawSchedule: RawInstallmentState[] = [];
  const excelBalanceMap = new Map<number, number | null>();

  for (let i = 0; i < tenureMonths; i++) {
    const serial = i + 1;
    const row = sortedRows[i];
    const fallbackDue = i === 0 ? firstInstallmentDate : addMonthsToIsoDate(firstInstallmentDate, i, dueDay);
    if (row) {
      excelBalanceMap.set(serial, row.excelBalance);
      rawSchedule.push({
        serialNumber: serial,
        dueDate: row.dueDate || fallbackDue,
        status: row.status,
        actualPaidDate: row.status === 'PAID' ? row.actualPaidDate || row.dueDate || fallbackDue : null,
        closureType: row.status === 'CLOSED' ? 'STOPPED' : null,
        settlementAmount: null,
      });
    } else {
      excelBalanceMap.set(serial, null);
      rawSchedule.push({
        serialNumber: serial,
        dueDate: fallbackDue,
        status: 'NOT_PAID',
        actualPaidDate: null,
        closureType: null,
        settlementAmount: null,
      });
    }
  }

  const computed = recalculateLoanSchedule(
    {
      originalPrincipal: params.originalPrincipal,
      interestPerLakh: params.interestPerLakh,
      principalReductionPerLakh: params.principalReductionPerLakh,
      calculationMethod: 'ORIGINAL_PRINCIPAL_FLAT',
    },
    rawSchedule,
  );

  let discrepancyCount = 0;
  let excelFinalBalance: number | null = null;

  const installments = computed.installments.map((inst) => {
    const excelBal = excelBalanceMap.get(inst.serialNumber) ?? null;
    if (excelBal !== null) {
      excelFinalBalance = excelBal;
    }
    const recalcBal = toMoneyNumber(inst.closingPrincipal);
    const diff =
      excelBal !== null
        ? Number(new Decimal(excelBal).minus(recalcBal).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2))
        : 0;
    const hasDiscrepancy = excelBal !== null && Math.abs(diff) >= 0.01;
    if (hasDiscrepancy) discrepancyCount += 1;

    return {
      serialNumber: inst.serialNumber,
      dueDate: inst.dueDate,
      status: inst.status,
      actualPaidDate: inst.actualPaidDate,
      excelReportedBalance: excelBal,
      recalculatedClosingBalance: recalcBal,
      interestAmount: toMoneyNumber(inst.interestAmount),
      principalDeduction: toMoneyNumber(inst.principalDeduction),
      totalDue: toMoneyNumber(inst.totalDue),
      hasDiscrepancy,
      discrepancyAmount: diff,
    };
  });

  if (discrepancyCount > 0) {
    params.warnings.push(
      `Flagged ${discrepancyCount} row(s) where Excel's principal balance differed from the confirmed payment recalculation.`,
    );
  }

  return {
    tempId: crypto.randomUUID(),
    customerName: params.customerName,
    mobileNumber: params.mobileNumber,
    loanStartDate: params.loanStartDate,
    firstInstallmentDate,
    originalPrincipal: params.originalPrincipal,
    interestPerLakh: params.interestPerLakh,
    principalReductionPerLakh: params.principalReductionPerLakh,
    tenureMonths,
    calculationMethod: 'ORIGINAL_PRINCIPAL_FLAT',
    installments,
    paidCount: computed.paidInstallments,
    notPaidCount: computed.pendingInstallments,
    closedCount: computed.closedInstallments,
    excelFinalBalance,
    recalculatedOutstandingPrincipal: toMoneyNumber(computed.currentOutstandingPrincipal),
    discrepancyCount,
    warnings: params.warnings,
  };
}

export async function parseExcelWorkbook(buffer: Buffer, filename: string): Promise<ExcelImportPreviewResponse> {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer as unknown as ArrayBuffer);

  const loans: ExcelImportPreviewLoan[] = [];
  const parseWarnings: string[] = [];

  for (const sheet of workbook.worksheets) {
    if (sheet.rowCount < 2) continue;

    // Scan top metadata block (rows 1..10) for sheet-level customer info (common in Book1f.xlsx per-customer tabs)
    let sheetCustomerName = '';
    let sheetMobile = '';
    let sheetPrincipal: number | null = null;
    let sheetLoanDate: string | null = null;
    let sheetInterestPerLakh: number | null = null;
    let sheetPrincipalRedPerLakh: number | null = null;

    let headerRowIndex = -1;
    const colMap: Record<string, number> = {};

    const maxScanRow = Math.min(20, sheet.rowCount);
    for (let r = 1; r <= maxScanRow; r++) {
      const row = sheet.getRow(r);
      const texts: string[] = [];
      row.eachCell({ includeEmpty: false }, (cell, colNumber) => {
        const raw = extractCellPrimitive(cell);
        const text = String(raw ?? '').trim();
        texts[colNumber] = text;

        // Check key:value metadata pairs in top rows
        const lower = text.toLowerCase();
        const nextVal = extractCellPrimitive(row.getCell(colNumber + 1));
        if ((lower === 'customer' || lower === 'customer name' || lower === 'name' || lower === 'borrower') && nextVal) {
          if (!sheetCustomerName) sheetCustomerName = String(nextVal).trim();
        }
        if ((lower.includes('mobile') || lower.includes('phone')) && nextVal) {
          if (!sheetMobile) sheetMobile = String(nextVal).trim();
        }
        if ((lower.includes('original principal') || lower === 'loan amount' || lower === 'principal amount') && nextVal) {
          const num = parseNumber(nextVal);
          if (num && num > 0 && !sheetPrincipal) sheetPrincipal = num;
        }
        if ((lower === 'loan date' || lower === 'start date' || lower === 'loan start date') && nextVal) {
          const dt = parseIsoDate(nextVal);
          if (dt && !sheetLoanDate) sheetLoanDate = dt;
        }
        if (lower.includes('interest per lakh') && nextVal) {
          const num = parseNumber(nextVal);
          if (num !== null) sheetInterestPerLakh = num;
        }
        if (lower.includes('principal reduction') && nextVal) {
          const num = parseNumber(nextVal);
          if (num !== null) sheetPrincipalRedPerLakh = num;
        }
      });

      // Detect table header row
      let matchedHeaders = 0;
      const candidateCols: Record<string, number> = {};
      for (let c = 1; c < texts.length; c++) {
        const h = (texts[c] || '').toLowerCase().replace(/\s+/g, ' ').trim();
        if (!h) continue;
        if (/^(s\.?\s*no|sr\.?\s*no|serial|inst|#)$/.test(h) || h.includes('serial') || h.includes('installment no')) {
          candidateCols.serial = c;
          matchedHeaders++;
        } else if (h.includes('customer') || h.includes('borrower') || h === 'name') {
          candidateCols.customer = c;
          matchedHeaders++;
        } else if (h.includes('mobile') || h.includes('phone')) {
          candidateCols.mobile = c;
        } else if (h.includes('loan date') || h.includes('start date')) {
          candidateCols.loanDate = c;
          matchedHeaders++;
        } else if (h.includes('due date') || h.includes('installment date') || h === 'date') {
          candidateCols.dueDate = c;
          matchedHeaders++;
        } else if (h.includes('paid date') || h.includes('payment date') || h.includes('actual date')) {
          candidateCols.paidDate = c;
          matchedHeaders++;
        } else if (h.includes('original principal') || h.includes('loan amount')) {
          candidateCols.originalPrincipal = c;
          matchedHeaders++;
        } else if (h.includes('opening')) {
          candidateCols.opening = c;
          matchedHeaders++;
        } else if (h.includes('closing') || h.includes('remaining') || h.includes('balance') || h === 'principal') {
          candidateCols.balance = c;
          matchedHeaders++;
        } else if (h.includes('interest')) {
          candidateCols.interest = c;
          matchedHeaders++;
        } else if (h.includes('principal deduction') || h.includes('principal reduction') || h.includes('deduction')) {
          candidateCols.principalDeduction = c;
          matchedHeaders++;
        } else if (h.includes('installment') || h.includes('total due') || h.includes('emi') || h === 'amount') {
          candidateCols.installmentAmount = c;
          matchedHeaders++;
        } else if (h.includes('status') || h.includes('paid/not paid') || h.includes('payment status')) {
          candidateCols.status = c;
          matchedHeaders++;
        }
      }

      if (matchedHeaders >= 3) {
        headerRowIndex = r;
        Object.assign(colMap, candidateCols);
        break;
      }
    }

    if (headerRowIndex === -1) {
      parseWarnings.push(`Skipped sheet "${sheet.name}": could not identify installment table headers.`);
      continue;
    }

    const parsedRows: ParsedRow[] = [];
    let autoSerial = 1;

    for (let r = headerRowIndex + 1; r <= sheet.rowCount; r++) {
      const row = sheet.getRow(r);
      const getVal = (key: string) => (colMap[key] ? extractCellPrimitive(row.getCell(colMap[key])) : null);

      const rawCustomer = getVal('customer');
      const rawDue = getVal('dueDate');
      const rawStatus = getVal('status');
      const rawAmount = getVal('installmentAmount');
      const rawBalance = getVal('balance');
      const rawSerial = getVal('serial');

      // Stop or skip empty / total rows
      const firstCellStr = String(extractCellPrimitive(row.getCell(1)) ?? '').toLowerCase();
      if (firstCellStr.startsWith('total') || firstCellStr.startsWith('grand total')) continue;
      if (!rawCustomer && !rawDue && !rawStatus && !rawAmount && !rawBalance && !rawSerial) continue;

      const parsedSerial = parseNumber(rawSerial);
      const parsedRow: ParsedRow = {
        serialNumber: parsedSerial && parsedSerial > 0 ? Math.floor(parsedSerial) : autoSerial,
        customerName: rawCustomer ? String(rawCustomer).trim() : undefined,
        mobileNumber: getVal('mobile') ? String(getVal('mobile')).trim() : undefined,
        loanStartDate: parseIsoDate(getVal('loanDate')),
        originalPrincipal: parseNumber(getVal('originalPrincipal')) ?? parseNumber(getVal('opening')),
        dueDate: parseIsoDate(rawDue),
        interestAmount: parseNumber(getVal('interest')),
        principalDeduction: parseNumber(getVal('principalDeduction')),
        installmentAmount: parseNumber(rawAmount),
        status: normalizeStatus(rawStatus),
        actualPaidDate: parseIsoDate(getVal('paidDate')),
        excelBalance: parseNumber(rawBalance),
      };
      parsedRows.push(parsedRow);
      autoSerial += 1;
    }

    if (parsedRows.length === 0) continue;

    // Group rows by customer if the table contains a customer column with multiple customers
    const hasCustomerCol = Boolean(colMap.customer) && parsedRows.some((r) => r.customerName);
    const groups = new Map<string, ParsedRow[]>();

    if (hasCustomerCol) {
      for (const pr of parsedRows) {
        const key = pr.customerName || sheetCustomerName || sheet.name;
        const arr = groups.get(key) ?? [];
        arr.push(pr);
        groups.set(key, arr);
      }
    } else {
      const name = sheetCustomerName || sheet.name.trim() || `Imported Customer ${loans.length + 1}`;
      groups.set(name, parsedRows);
    }

    for (const [customerName, groupRows] of groups.entries()) {
      const warnings: string[] = [];
      // Re-number serials cleanly if grouped from a combined sheet
      const normalizedRows = groupRows.map((r, idx) => ({
        ...r,
        serialNumber: hasCustomerCol ? idx + 1 : r.serialNumber,
      }));

      // Infer original principal
      let originalPrincipal =
        sheetPrincipal ??
        normalizedRows.find((r) => r.originalPrincipal && r.originalPrincipal > 0)?.originalPrincipal ??
        null;

      if (!originalPrincipal) {
        // Fallback: infer from installment amount using default ₹5,500 per lakh
        const sampleInst = normalizedRows.find((r) => r.installmentAmount && r.installmentAmount > 0)?.installmentAmount;
        if (sampleInst) {
          originalPrincipal = Number(new Decimal(sampleInst).div(5500).mul(100000).toDecimalPlaces(0).toFixed(0));
          warnings.push(`Inferred original principal (₹${originalPrincipal}) from installment amount.`);
        } else {
          originalPrincipal = 100000;
          warnings.push('Original principal not found in sheet; defaulted to ₹1,00,000 (editable before saving).');
        }
      }

      // Infer interest per lakh and principal reduction per lakh if provided in rows
      let interestPerLakh = sheetInterestPerLakh ?? 3000;
      let principalReductionPerLakh = sheetPrincipalRedPerLakh ?? 2500;

      const sampleInterest = normalizedRows.find((r) => r.interestAmount && r.interestAmount > 0)?.interestAmount;
      if (sampleInterest && !sheetInterestPerLakh && originalPrincipal > 0) {
        interestPerLakh = Number(
          new Decimal(sampleInterest).div(new Decimal(originalPrincipal).div(100000)).toDecimalPlaces(2).toFixed(2),
        );
      }
      const samplePrincDed = normalizedRows.find((r) => r.principalDeduction && r.principalDeduction > 0)?.principalDeduction;
      if (samplePrincDed && !sheetPrincipalRedPerLakh && originalPrincipal > 0) {
        principalReductionPerLakh = Number(
          new Decimal(samplePrincDed).div(new Decimal(originalPrincipal).div(100000)).toDecimalPlaces(2).toFixed(2),
        );
      }

      const firstDue = normalizedRows.find((r) => r.dueDate)?.dueDate;
      const loanStartDate =
        sheetLoanDate ||
        normalizedRows.find((r) => r.loanStartDate)?.loanStartDate ||
        (firstDue ? addMonthsToIsoDate(firstDue, -1) : getTodayIsoDate());

      const mobileNumber = sheetMobile || normalizedRows.find((r) => r.mobileNumber)?.mobileNumber || '';

      loans.push(
        buildPreviewLoan({
          customerName,
          mobileNumber,
          loanStartDate,
          originalPrincipal,
          interestPerLakh,
          principalReductionPerLakh,
          rows: normalizedRows,
          warnings,
        }),
      );
    }
  }

  const totalDiscrepancies = loans.reduce((sum, l) => sum + l.discrepancyCount, 0);

  return {
    filename,
    sheetCount: workbook.worksheets.length,
    loans,
    totalDiscrepancies,
    parseWarnings,
  };
}

export async function generateSampleTemplateWorkbook(): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'FinLedger';

  const sheet = wb.addWorksheet('Rajesh Kumar');
  sheet.addRow(['Customer Name', 'Rajesh Kumar']);
  sheet.addRow(['Mobile', '9876543210']);
  sheet.addRow(['Loan Date', '2025-01-01']);
  sheet.addRow(['Original Principal', 100000]);
  sheet.addRow(['Interest Per Lakh', 3000]);
  sheet.addRow(['Principal Reduction Per Lakh', 2500]);
  sheet.addRow([]);
  sheet.addRow([
    'Serial No',
    'Due Date',
    'Opening Principal',
    'Interest',
    'Principal Deduction',
    'Installment Amount',
    'Payment Status',
    'Actual Paid Date',
    'Closing Balance',
  ]);

  let bal = 100000;
  for (let i = 1; i <= 10; i++) {
    const due = addMonthsToIsoDate('2025-02-01', i - 1, 1);
    const isPaid = i <= 7;
    const closing = isPaid ? bal - 2500 : bal;
    // Intentionally put one subtle Excel formula discrepancy on row 8 (unpaid row falsely deducting in Excel) to demonstrate discrepancy detection
    const reportedExcelBalance = i === 8 ? bal - 2500 : closing;
    sheet.addRow([i, due, bal, 3000, 2500, 5500, isPaid ? 'PAID' : 'NOT PAID', isPaid ? due : '', reportedExcelBalance]);
    bal = closing;
  }

  const arrBuf = await wb.xlsx.writeBuffer();
  return Buffer.from(arrBuf);
}

export async function exportAllLoansToExcel(): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'FinLedger Loan Management System';
  wb.created = new Date();

  const summaries = listAllLoans();

  // Sheet 1: Executive Portfolio Summary
  const summarySheet = wb.addWorksheet('Portfolio Summary');
  summarySheet.columns = [
    { header: 'Account No', key: 'accountNumber', width: 16 },
    { header: 'Customer Name', key: 'fullName', width: 24 },
    { header: 'Mobile', key: 'mobileNumber', width: 15 },
    { header: 'Loan Start Date', key: 'loanStartDate', width: 15 },
    { header: 'Original Principal (₹)', key: 'originalPrincipal', width: 20 },
    { header: 'Monthly Interest (₹)', key: 'monthlyInterest', width: 18 },
    { header: 'Monthly Principal (₹)', key: 'monthlyPrincipalDeduction', width: 18 },
    { header: 'Monthly Installment (₹)', key: 'monthlyInstallment', width: 20 },
    { header: 'Paid / Tenure', key: 'paidRatio', width: 14 },
    { header: 'Interest Collected (₹)', key: 'totalInterestCollected', width: 20 },
    { header: 'Principal Recovered (₹)', key: 'totalPrincipalRecovered', width: 20 },
    { header: 'Total Received (₹)', key: 'totalAmountReceived', width: 18 },
    { header: 'Outstanding Principal (₹)', key: 'currentOutstandingPrincipal', width: 22 },
    { header: 'Pending Amount (₹)', key: 'totalPendingAmount', width: 18 },
    { header: 'Status', key: 'loanStatus', width: 12 },
  ];

  const headerRow = summarySheet.getRow(1);
  headerRow.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  headerRow.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F172A' } };

  for (const s of summaries) {
    summarySheet.addRow({
      ...s,
      paidRatio: `${s.paidInstallments} / ${s.tenureMonths}`,
    });
  }

  // Individual customer sheets
  const usedNames = new Set<string>(['Portfolio Summary']);
  for (const s of summaries) {
    const detail: CustomerLoanDetail | null = getLoanDetail(s.loanId);
    if (!detail) continue;

    const baseName = `${s.fullName}`.replace(/[\\/*?:[\]]/g, '').trim().slice(0, 24) || `Loan-${s.loanId}`;
    let sheetName = baseName;
    let counter = 2;
    while (usedNames.has(sheetName)) {
      sheetName = `${baseName.slice(0, 20)} (${counter++})`;
    }
    usedNames.add(sheetName);

    const ws = wb.addWorksheet(sheetName);
    ws.addRow(['Customer Name', detail.summary.fullName, 'Account No', detail.summary.accountNumber]);
    ws.addRow(['Mobile', detail.summary.mobileNumber, 'Loan Start Date', detail.summary.loanStartDate]);
    ws.addRow([
      'Original Principal (₹)',
      detail.summary.originalPrincipal,
      'Outstanding Principal (₹)',
      detail.summary.currentOutstandingPrincipal,
    ]);
    ws.addRow([
      'Total Interest Collected (₹)',
      detail.summary.totalInterestCollected,
      'Total Principal Recovered (₹)',
      detail.summary.totalPrincipalRecovered,
    ]);
    ws.addRow([]);

    const tblHeader = ws.addRow([
      'S.No',
      'Due Date',
      'Opening Principal (₹)',
      'Interest (₹)',
      'Principal Deduction (₹)',
      'Total Due (₹)',
      'Status',
      'Actual Paid Date',
      'Closing Principal (₹)',
      'Receipt No',
    ]);
    tblHeader.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    tblHeader.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F172A' } };

    for (const inst of detail.installments) {
      ws.addRow([
        inst.serialNumber,
        inst.dueDate,
        inst.openingPrincipal,
        inst.interestAmount,
        inst.principalDeduction,
        inst.totalDue,
        inst.status.replace('_', ' '),
        inst.actualPaidDate || '-',
        inst.closingPrincipal,
        inst.receiptNumber || '-',
      ]);
    }

    ws.columns.forEach((col) => {
      col.width = 18;
    });
  }

  const arrBuf = await wb.xlsx.writeBuffer();
  return Buffer.from(arrBuf);
}
