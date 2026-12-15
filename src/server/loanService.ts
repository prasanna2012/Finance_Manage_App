import crypto from 'crypto';
import Decimal from 'decimal.js';
import type {
  CalculationMethod,
  ClosureType,
  CustomerLoanDetail,
  CustomerLoanSummary,
  DashboardMetrics,
  DateWiseReportRow,
  ExcelImportPreviewLoan,
  InstallmentRecord,
  LoanLifecycleStatus,
  MonthlyChartPoint,
  MonthlyReportRow,
  PaymentHistoryRecord,
  PaymentStatus,
} from '../shared/types.ts';
import { getDb, runInTransaction } from './db.ts';
import {
  addMonthsToIsoDate,
  generateInitialSchedule,
  getTodayIsoDate,
  recalculateLoanSchedule,
  toMoneyNumber,
  toMoneyString,
  type RawInstallmentState,
} from './loanEngine.ts';

interface LoanRow {
  id: number;
  customer_id: number;
  account_number: string;
  full_name: string;
  mobile_number: string;
  notes: string;
  loan_start_date: string;
  first_installment_date: string;
  payment_due_day: number;
  original_principal: string;
  interest_per_lakh: string;
  principal_reduction_per_lakh: string;
  tenure_months: number;
  calculation_method: CalculationMethod;
  loan_status: LoanLifecycleStatus;
  settlement_amount: string | null;
  settlement_date: string | null;
  closure_notes: string | null;
  created_at: string;
}

interface DbInstallmentRow {
  id: number;
  loan_id: number;
  serial_number: number;
  due_date: string;
  opening_principal: string;
  interest_amount: string;
  principal_deduction: string;
  total_due: string;
  status: PaymentStatus;
  actual_paid_date: string | null;
  closing_principal: string;
  closure_type: ClosureType | null;
  settlement_amount: string | null;
  receipt_number: string | null;
  notes: string;
  updated_at: string;
}

interface DbHistoryRow {
  id: number;
  loan_id: number;
  installment_id: number | null;
  serial_number: number | null;
  action_type: string;
  previous_status: string | null;
  new_status: string;
  interest_delta: string;
  principal_delta: string;
  total_delta: string;
  payment_date: string | null;
  receipt_number: string | null;
  reason: string;
  performed_by: string;
  created_at: string;
}

export interface CreateLoanInput {
  customerId?: number;
  fullName: string;
  mobileNumber: string;
  notes?: string;
  loanStartDate: string;
  firstInstallmentDate: string;
  paymentDueDay: number;
  originalPrincipal: number | string;
  interestPerLakh: number | string;
  principalReductionPerLakh: number | string;
  tenureMonths: number;
  calculationMethod?: CalculationMethod;
}

export interface UpdateLoanInput {
  fullName: string;
  mobileNumber: string;
  notes?: string;
  loanStartDate: string;
  firstInstallmentDate: string;
  paymentDueDay: number;
  originalPrincipal: number | string;
  interestPerLakh: number | string;
  principalReductionPerLakh: number | string;
  tenureMonths: number;
  calculationMethod: CalculationMethod;
}

export interface UpdateInstallmentStatusInput {
  status: PaymentStatus;
  actualPaidDate?: string | null;
  closureType?: ClosureType | null;
  settlementAmount?: number | string | null;
  closeRemainingInstallments?: boolean;
  reason?: string;
  notes?: string;
}

function generateAccountNumber(): string {
  const now = new Date();
  const y = String(now.getFullYear()).slice(-2);
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const suffix = crypto.randomInt(10000, 99999);
  return `LN-${y}${m}-${suffix}`;
}

function generateReceiptNumber(dateIso: string): string {
  const compact = dateIso.replace(/-/g, '');
  const suffix = crypto.randomInt(1000, 9999);
  return `RCP-${compact}-${suffix}`;
}

function isValidIsoDate(val: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(val);
}

function validatePositiveNumber(val: number | string, label: string, allowZero = false): Decimal {
  let d: Decimal;
  try {
    d = new Decimal(val);
  } catch {
    throw new Error(`${label} must be a valid number.`);
  }
  if (!d.isFinite()) throw new Error(`${label} must be a finite number.`);
  if (allowZero ? d.lt(0) : d.lte(0)) {
    throw new Error(`${label} must be ${allowZero ? 'zero or greater' : 'greater than zero'}.`);
  }
  return d;
}

function mapInstallments(rows: DbInstallmentRow[]): InstallmentRecord[] {
  return rows.map((r) => ({
    id: r.id,
    loanId: r.loan_id,
    serialNumber: r.serial_number,
    dueDate: r.due_date,
    openingPrincipal: toMoneyNumber(r.opening_principal),
    interestAmount: toMoneyNumber(r.interest_amount),
    principalDeduction: toMoneyNumber(r.principal_deduction),
    totalDue: toMoneyNumber(r.total_due),
    status: r.status,
    actualPaidDate: r.actual_paid_date,
    closingPrincipal: toMoneyNumber(r.closing_principal),
    closureType: r.closure_type,
    settlementAmount: r.settlement_amount ? toMoneyNumber(r.settlement_amount) : null,
    receiptNumber: r.receipt_number,
    notes: r.notes || '',
    updatedAt: r.updated_at,
  }));
}

function mapHistory(rows: DbHistoryRow[]): PaymentHistoryRecord[] {
  return rows.map((r) => ({
    id: r.id,
    loanId: r.loan_id,
    installmentId: r.installment_id,
    serialNumber: r.serial_number,
    actionType: r.action_type,
    previousStatus: r.previous_status,
    newStatus: r.new_status,
    interestDelta: toMoneyNumber(r.interest_delta),
    principalDelta: toMoneyNumber(r.principal_delta),
    totalDelta: toMoneyNumber(r.total_delta),
    paymentDate: r.payment_date,
    receiptNumber: r.receipt_number,
    reason: r.reason || '',
    performedBy: r.performed_by,
    createdAt: r.created_at,
  }));
}

function persistRecalculatedLoan(loanId: number): void {
  const db = getDb();
  const loan = db.prepare('SELECT * FROM loans WHERE id = ?').get(loanId) as LoanRow | undefined;
  if (!loan) throw new Error('Loan not found');

  const instRows = db
    .prepare('SELECT * FROM installments WHERE loan_id = ? ORDER BY serial_number ASC')
    .all(loanId) as unknown as DbInstallmentRow[];

  const raw: RawInstallmentState[] = instRows.map((r) => ({
    id: r.id,
    serialNumber: r.serial_number,
    dueDate: r.due_date,
    status: r.status,
    actualPaidDate: r.actual_paid_date,
    closureType: r.closure_type,
    settlementAmount: r.settlement_amount,
    receiptNumber: r.receipt_number,
    notes: r.notes,
  }));

  const computed = recalculateLoanSchedule(
    {
      originalPrincipal: loan.original_principal,
      interestPerLakh: loan.interest_per_lakh,
      principalReductionPerLakh: loan.principal_reduction_per_lakh,
      calculationMethod: loan.calculation_method,
      explicitLoanStatus: loan.loan_status,
    },
    raw,
  );

  const now = new Date().toISOString();
  const updateStmt = db.prepare(`
    UPDATE installments
    SET due_date = ?,
        opening_principal = ?,
        interest_amount = ?,
        principal_deduction = ?,
        total_due = ?,
        status = ?,
        actual_paid_date = ?,
        closing_principal = ?,
        closure_type = ?,
        settlement_amount = ?,
        receipt_number = ?,
        notes = ?,
        updated_at = ?
    WHERE id = ?
  `);

  for (const inst of computed.installments) {
    if (!inst.id) continue;
    updateStmt.run(
      inst.dueDate,
      inst.openingPrincipal,
      inst.interestAmount,
      inst.principalDeduction,
      inst.totalDue,
      inst.status,
      inst.actualPaidDate,
      inst.closingPrincipal,
      inst.closureType,
      inst.settlementAmount,
      inst.receiptNumber,
      inst.notes,
      now,
      inst.id,
    );
  }

  db.prepare('UPDATE loans SET loan_status = ?, updated_at = ? WHERE id = ?').run(
    computed.derivedLoanStatus,
    now,
    loanId,
  );
}

function buildLoanSummary(loan: LoanRow, instRows: DbInstallmentRow[]): CustomerLoanSummary {
  const raw: RawInstallmentState[] = instRows.map((r) => ({
    id: r.id,
    serialNumber: r.serial_number,
    dueDate: r.due_date,
    status: r.status,
    actualPaidDate: r.actual_paid_date,
    closureType: r.closure_type,
    settlementAmount: r.settlement_amount,
    receiptNumber: r.receipt_number,
    notes: r.notes,
  }));

  const computed = recalculateLoanSchedule(
    {
      originalPrincipal: loan.original_principal,
      interestPerLakh: loan.interest_per_lakh,
      principalReductionPerLakh: loan.principal_reduction_per_lakh,
      calculationMethod: loan.calculation_method,
      explicitLoanStatus: loan.loan_status,
    },
    raw,
  );

  return {
    loanId: loan.id,
    customerId: loan.customer_id,
    accountNumber: loan.account_number,
    fullName: loan.full_name,
    mobileNumber: loan.mobile_number,
    notes: loan.notes || '',
    loanStartDate: loan.loan_start_date,
    firstInstallmentDate: loan.first_installment_date,
    paymentDueDay: loan.payment_due_day,
    originalPrincipal: toMoneyNumber(loan.original_principal),
    interestPerLakh: toMoneyNumber(loan.interest_per_lakh),
    principalReductionPerLakh: toMoneyNumber(loan.principal_reduction_per_lakh),
    tenureMonths: loan.tenure_months,
    calculationMethod: loan.calculation_method,
    loanStatus: computed.derivedLoanStatus,
    settlementAmount: loan.settlement_amount ? toMoneyNumber(loan.settlement_amount) : null,
    settlementDate: loan.settlement_date,
    closureNotes: loan.closure_notes,
    monthlyInterest: toMoneyNumber(computed.monthlyInterest),
    monthlyPrincipalDeduction: toMoneyNumber(computed.monthlyPrincipalDeduction),
    monthlyInstallment: toMoneyNumber(computed.monthlyInstallment),
    currentOutstandingPrincipal: toMoneyNumber(computed.currentOutstandingPrincipal),
    totalInterestCollected: toMoneyNumber(computed.totalInterestCollected),
    totalPrincipalRecovered: toMoneyNumber(computed.totalPrincipalRecovered),
    totalAmountReceived: toMoneyNumber(computed.totalAmountReceived),
    totalPendingAmount: toMoneyNumber(computed.totalPendingAmount),
    paidInstallments: computed.paidInstallments,
    pendingInstallments: computed.pendingInstallments,
    closedInstallments: computed.closedInstallments,
    overdueInstallments: computed.overdueInstallments,
    nextPaymentDate: computed.nextPaymentDate,
    completionPercent: computed.completionPercent,
    createdAt: loan.created_at,
  };
}

export function listAllLoans(filters?: { search?: string; status?: string }): CustomerLoanSummary[] {
  const db = getDb();
  const loans = db
    .prepare(
      `SELECT l.*, c.full_name, c.mobile_number, c.notes
       FROM loans l
       JOIN customers c ON c.id = l.customer_id
       ORDER BY l.created_at DESC, l.id DESC`,
    )
    .all() as unknown as LoanRow[];

  const allInstallments = db
    .prepare('SELECT * FROM installments ORDER BY loan_id ASC, serial_number ASC')
    .all() as unknown as DbInstallmentRow[];

  const byLoan = new Map<number, DbInstallmentRow[]>();
  for (const row of allInstallments) {
    const arr = byLoan.get(row.loan_id);
    if (arr) arr.push(row);
    else byLoan.set(row.loan_id, [row]);
  }

  let summaries = loans.map((loan) => buildLoanSummary(loan, byLoan.get(loan.id) ?? []));

  if (filters?.search && filters.search.trim()) {
    const q = filters.search.trim().toLowerCase();
    summaries = summaries.filter(
      (s) =>
        s.fullName.toLowerCase().includes(q) ||
        s.mobileNumber.toLowerCase().includes(q) ||
        s.accountNumber.toLowerCase().includes(q),
    );
  }

  if (filters?.status && filters.status !== 'ALL') {
    const st = filters.status.toUpperCase();
    if (st === 'PAID') {
      summaries = summaries.filter((s) => s.paidInstallments > 0);
    } else if (st === 'NOT_PAID') {
      summaries = summaries.filter((s) => s.pendingInstallments > 0 && s.loanStatus === 'ACTIVE');
    } else if (st === 'CLOSED') {
      summaries = summaries.filter(
        (s) => s.loanStatus === 'SETTLED' || s.loanStatus === 'STOPPED' || s.loanStatus === 'COMPLETED' || s.closedInstallments > 0,
      );
    } else if (st === 'OVERDUE') {
      summaries = summaries.filter((s) => s.overdueInstallments > 0);
    }
  }

  return summaries;
}

export function getLoanDetail(loanId: number): CustomerLoanDetail | null {
  const db = getDb();
  const loan = db
    .prepare(
      `SELECT l.*, c.full_name, c.mobile_number, c.notes
       FROM loans l
       JOIN customers c ON c.id = l.customer_id
       WHERE l.id = ?`,
    )
    .get(loanId) as unknown as LoanRow | undefined;

  if (!loan) return null;

  const instRows = db
    .prepare('SELECT * FROM installments WHERE loan_id = ? ORDER BY serial_number ASC')
    .all(loanId) as unknown as DbInstallmentRow[];

  const histRows = db
    .prepare('SELECT * FROM payment_history WHERE loan_id = ? ORDER BY created_at DESC, id DESC')
    .all(loanId) as unknown as DbHistoryRow[];

  return {
    summary: buildLoanSummary(loan, instRows),
    installments: mapInstallments(instRows),
    history: mapHistory(histRows),
  };
}

export function createCustomerLoan(input: CreateLoanInput, performedBy: string): CustomerLoanDetail {
  const fullName = (input.fullName || '').trim();
  if (!fullName) throw new Error('Customer full name is required.');
  const mobileNumber = (input.mobileNumber || '').trim();
  if (!isValidIsoDate(input.loanStartDate)) throw new Error('Loan start date must be YYYY-MM-DD.');
  if (!isValidIsoDate(input.firstInstallmentDate)) throw new Error('First installment date must be YYYY-MM-DD.');

  const principal = validatePositiveNumber(input.originalPrincipal, 'Original principal');
  const interestPerLakh = validatePositiveNumber(input.interestPerLakh ?? 3000, 'Interest per lakh', true);
  const principalReductionPerLakh = validatePositiveNumber(
    input.principalReductionPerLakh ?? 2500,
    'Principal deduction per lakh',
    true,
  );
  const tenureMonths = Math.floor(Number(input.tenureMonths || 36));
  if (!Number.isFinite(tenureMonths) || tenureMonths < 1 || tenureMonths > 360) {
    throw new Error('Tenure must be between 1 and 360 months.');
  }

  const paymentDueDay = Math.min(31, Math.max(1, Math.floor(Number(input.paymentDueDay) || Number(input.firstInstallmentDate.slice(8, 10)) || 1)));
  const calculationMethod: CalculationMethod =
    input.calculationMethod === 'REDUCING_BALANCE' ? 'REDUCING_BALANCE' : 'ORIGINAL_PRINCIPAL_FLAT';

  const db = getDb();
  const now = new Date().toISOString();

  const loanId = runInTransaction(db, () => {
    let customerId = input.customerId;
    if (customerId) {
      const existing = db.prepare('SELECT id FROM customers WHERE id = ?').get(customerId) as { id: number } | undefined;
      if (!existing) throw new Error('Selected customer does not exist.');
    } else {
      const res = db
        .prepare(
          `INSERT INTO customers (full_name, mobile_number, notes, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?)`,
        )
        .run(fullName, mobileNumber, (input.notes || '').trim(), now, now);
      customerId = Number(res.lastInsertRowid);
    }

    const accountNumber = generateAccountNumber();
    const loanRes = db
      .prepare(
        `INSERT INTO loans (
          customer_id, account_number, loan_start_date, first_installment_date, payment_due_day,
          original_principal, interest_per_lakh, principal_reduction_per_lakh, tenure_months,
          calculation_method, loan_status, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ACTIVE', ?, ?)`,
      )
      .run(
        customerId,
        accountNumber,
        input.loanStartDate,
        input.firstInstallmentDate,
        paymentDueDay,
        toMoneyString(principal),
        toMoneyString(interestPerLakh),
        toMoneyString(principalReductionPerLakh),
        tenureMonths,
        calculationMethod,
        now,
        now,
      );
    const newLoanId = Number(loanRes.lastInsertRowid);

    const initialRaw = generateInitialSchedule({
      originalPrincipal: principal,
      interestPerLakh,
      principalReductionPerLakh,
      tenureMonths,
      loanStartDate: input.loanStartDate,
      firstInstallmentDate: input.firstInstallmentDate,
      paymentDueDay,
      calculationMethod,
    });

    const computed = recalculateLoanSchedule(
      {
        originalPrincipal: principal,
        interestPerLakh,
        principalReductionPerLakh,
        calculationMethod,
      },
      initialRaw,
    );

    const insertInst = db.prepare(`
      INSERT INTO installments (
        loan_id, serial_number, due_date, opening_principal, interest_amount, principal_deduction,
        total_due, status, actual_paid_date, closing_principal, closure_type, settlement_amount,
        receipt_number, notes, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    for (const inst of computed.installments) {
      insertInst.run(
        newLoanId,
        inst.serialNumber,
        inst.dueDate,
        inst.openingPrincipal,
        inst.interestAmount,
        inst.principalDeduction,
        inst.totalDue,
        inst.status,
        inst.actualPaidDate,
        inst.closingPrincipal,
        inst.closureType,
        inst.settlementAmount,
        inst.receiptNumber,
        inst.notes,
        now,
      );
    }

    db.prepare(
      `INSERT INTO payment_history (
        loan_id, installment_id, serial_number, action_type, previous_status, new_status,
        interest_delta, principal_delta, total_delta, payment_date, receipt_number, reason, performed_by, created_at
      ) VALUES (?, NULL, NULL, 'LOAN_CREATED', NULL, 'ACTIVE', '0.00', '0.00', '0.00', ?, NULL, ?, ?, ?)`,
    ).run(
      newLoanId,
      input.loanStartDate,
      `Created loan for ${fullName} (₹${toMoneyString(principal)}, ${tenureMonths} months)`,
      performedBy,
      now,
    );

    return newLoanId;
  });

  const detail = getLoanDetail(loanId);
  if (!detail) throw new Error('Failed to load created loan.');
  return detail;
}

export function updateCustomerLoan(loanId: number, input: UpdateLoanInput, performedBy: string): CustomerLoanDetail {
  const fullName = (input.fullName || '').trim();
  if (!fullName) throw new Error('Customer full name is required.');
  if (!isValidIsoDate(input.loanStartDate)) throw new Error('Loan start date must be YYYY-MM-DD.');
  if (!isValidIsoDate(input.firstInstallmentDate)) throw new Error('First installment date must be YYYY-MM-DD.');

  const principal = validatePositiveNumber(input.originalPrincipal, 'Original principal');
  const interestPerLakh = validatePositiveNumber(input.interestPerLakh, 'Interest per lakh', true);
  const principalReductionPerLakh = validatePositiveNumber(
    input.principalReductionPerLakh,
    'Principal deduction per lakh',
    true,
  );
  const tenureMonths = Math.floor(Number(input.tenureMonths));
  if (!Number.isFinite(tenureMonths) || tenureMonths < 1 || tenureMonths > 360) {
    throw new Error('Tenure must be between 1 and 360 months.');
  }
  const paymentDueDay = Math.min(31, Math.max(1, Math.floor(Number(input.paymentDueDay) || 1)));
  const calculationMethod: CalculationMethod =
    input.calculationMethod === 'REDUCING_BALANCE' ? 'REDUCING_BALANCE' : 'ORIGINAL_PRINCIPAL_FLAT';

  const db = getDb();
  const now = new Date().toISOString();

  runInTransaction(db, () => {
    const existingLoan = db.prepare('SELECT * FROM loans WHERE id = ?').get(loanId) as LoanRow | undefined;
    if (!existingLoan) throw new Error('Loan not found.');

    db.prepare('UPDATE customers SET full_name = ?, mobile_number = ?, notes = ?, updated_at = ? WHERE id = ?').run(
      fullName,
      (input.mobileNumber || '').trim(),
      (input.notes || '').trim(),
      now,
      existingLoan.customer_id,
    );

    db.prepare(
      `UPDATE loans
       SET loan_start_date = ?, first_installment_date = ?, payment_due_day = ?,
           original_principal = ?, interest_per_lakh = ?, principal_reduction_per_lakh = ?,
           tenure_months = ?, calculation_method = ?, updated_at = ?
       WHERE id = ?`,
    ).run(
      input.loanStartDate,
      input.firstInstallmentDate,
      paymentDueDay,
      toMoneyString(principal),
      toMoneyString(interestPerLakh),
      toMoneyString(principalReductionPerLakh),
      tenureMonths,
      calculationMethod,
      now,
      loanId,
    );

    const existingInsts = db
      .prepare('SELECT * FROM installments WHERE loan_id = ? ORDER BY serial_number ASC')
      .all(loanId) as unknown as DbInstallmentRow[];

    const existingCount = existingInsts.length;

    // Update due dates for existing installments when schedule dates changed
    if (
      existingLoan.first_installment_date !== input.firstInstallmentDate ||
      existingLoan.payment_due_day !== paymentDueDay
    ) {
      const updDate = db.prepare('UPDATE installments SET due_date = ?, updated_at = ? WHERE id = ?');
      for (let i = 0; i < existingInsts.length; i++) {
        const dueDate =
          i === 0
            ? input.firstInstallmentDate
            : addMonthsToIsoDate(input.firstInstallmentDate, i, paymentDueDay);
        updDate.run(dueDate, now, existingInsts[i].id);
      }
    }

    if (tenureMonths > existingCount) {
      const insertInst = db.prepare(`
        INSERT INTO installments (
          loan_id, serial_number, due_date, opening_principal, interest_amount, principal_deduction,
          total_due, status, actual_paid_date, closing_principal, closure_type, settlement_amount,
          receipt_number, notes, updated_at
        ) VALUES (?, ?, ?, '0.00', '0.00', '0.00', '0.00', 'NOT_PAID', NULL, '0.00', NULL, NULL, NULL, '', ?)
      `);
      for (let i = existingCount; i < tenureMonths; i++) {
        const dueDate =
          i === 0
            ? input.firstInstallmentDate
            : addMonthsToIsoDate(input.firstInstallmentDate, i, paymentDueDay);
        insertInst.run(loanId, i + 1, dueDate, now);
      }
    } else if (tenureMonths < existingCount) {
      const hasPaidBeyond = existingInsts.some((inst) => inst.serial_number > tenureMonths && inst.status === 'PAID');
      if (hasPaidBeyond) {
        throw new Error('Cannot shorten tenure below already PAID installments. Reverse those payments first.');
      }
      db.prepare('DELETE FROM installments WHERE loan_id = ? AND serial_number > ?').run(loanId, tenureMonths);
    }

    persistRecalculatedLoan(loanId);

    db.prepare(
      `INSERT INTO payment_history (
        loan_id, installment_id, serial_number, action_type, previous_status, new_status,
        interest_delta, principal_delta, total_delta, payment_date, receipt_number, reason, performed_by, created_at
      ) VALUES (?, NULL, NULL, 'LOAN_UPDATED', ?, ?, '0.00', '0.00', '0.00', ?, NULL, ?, ?, ?)`,
    ).run(
      loanId,
      existingLoan.loan_status,
      existingLoan.loan_status,
      getTodayIsoDate(),
      'Updated customer/loan terms and recalculated schedule',
      performedBy,
      now,
    );
  });

  const detail = getLoanDetail(loanId);
  if (!detail) throw new Error('Loan not found after update.');
  return detail;
}

export function deleteLoan(loanId: number): void {
  const db = getDb();
  runInTransaction(db, () => {
    const loan = db.prepare('SELECT customer_id FROM loans WHERE id = ?').get(loanId) as
      | { customer_id: number }
      | undefined;
    if (!loan) throw new Error('Loan not found.');

    db.prepare('DELETE FROM loans WHERE id = ?').run(loanId);

    const remaining = db
      .prepare('SELECT COUNT(*) as cnt FROM loans WHERE customer_id = ?')
      .get(loan.customer_id) as { cnt: number };
    if (remaining.cnt === 0) {
      db.prepare('DELETE FROM customers WHERE id = ?').run(loan.customer_id);
    }
  });
}

export function updateInstallmentStatus(
  loanId: number,
  installmentId: number,
  input: UpdateInstallmentStatusInput,
  performedBy: string,
): CustomerLoanDetail {
  const targetStatus = input.status;
  if (!['PAID', 'NOT_PAID', 'CLOSED'].includes(targetStatus)) {
    throw new Error('Invalid payment status.');
  }

  const db = getDb();
  const now = new Date().toISOString();

  runInTransaction(db, () => {
    const loan = db.prepare('SELECT * FROM loans WHERE id = ?').get(loanId) as LoanRow | undefined;
    if (!loan) throw new Error('Loan not found.');

    const inst = db
      .prepare('SELECT * FROM installments WHERE id = ? AND loan_id = ?')
      .get(installmentId, loanId) as unknown as DbInstallmentRow | undefined;
    if (!inst) throw new Error('Installment not found.');

    const prevStatus = inst.status;
    const prevPaidDate = inst.actual_paid_date;
    const prevSettlement = inst.settlement_amount;

    const requestedPaidDate =
      targetStatus === 'PAID'
        ? input.actualPaidDate && isValidIsoDate(input.actualPaidDate)
          ? input.actualPaidDate
          : getTodayIsoDate()
        : targetStatus === 'CLOSED' && input.closureType === 'SETTLED'
          ? input.actualPaidDate && isValidIsoDate(input.actualPaidDate)
            ? input.actualPaidDate
            : getTodayIsoDate()
          : null;

    let closureType: ClosureType | null = null;
    let settlementAmountStr: string | null = null;

    if (targetStatus === 'CLOSED') {
      closureType = input.closureType === 'SETTLED' ? 'SETTLED' : 'STOPPED';
      if (closureType === 'SETTLED') {
        const sDec = validatePositiveNumber(input.settlementAmount ?? 0, 'Final settlement amount', true);
        settlementAmountStr = toMoneyString(sDec);
      }
    }

    // Duplicate transaction prevention (idempotency guard)
    if (
      prevStatus === targetStatus &&
      prevPaidDate === requestedPaidDate &&
      (inst.closure_type ?? null) === closureType &&
      (prevSettlement ?? null) === settlementAmountStr
    ) {
      // Only update notes if changed, do not log duplicate payment transaction
      if (typeof input.notes === 'string' && input.notes !== inst.notes) {
        db.prepare('UPDATE installments SET notes = ?, updated_at = ? WHERE id = ?').run(
          input.notes.trim(),
          now,
          installmentId,
        );
      }
      return;
    }

    // Snapshot totals BEFORE change so we record exact deltas
    const beforeInsts = db
      .prepare('SELECT * FROM installments WHERE loan_id = ? ORDER BY serial_number ASC')
      .all(loanId) as unknown as DbInstallmentRow[];

    const beforeComputed = recalculateLoanSchedule(
      {
        originalPrincipal: loan.original_principal,
        interestPerLakh: loan.interest_per_lakh,
        principalReductionPerLakh: loan.principal_reduction_per_lakh,
        calculationMethod: loan.calculation_method,
        explicitLoanStatus: loan.loan_status,
      },
      beforeInsts.map((r) => ({
        id: r.id,
        serialNumber: r.serial_number,
        dueDate: r.due_date,
        status: r.status,
        actualPaidDate: r.actual_paid_date,
        closureType: r.closure_type,
        settlementAmount: r.settlement_amount,
        receiptNumber: r.receipt_number,
        notes: r.notes,
      })),
    );

    const newReceipt =
      targetStatus === 'PAID'
        ? inst.receipt_number || generateReceiptNumber(requestedPaidDate || getTodayIsoDate())
        : targetStatus === 'CLOSED' && closureType === 'SETTLED' && settlementAmountStr && Number(settlementAmountStr) > 0
          ? inst.receipt_number || generateReceiptNumber(requestedPaidDate || getTodayIsoDate())
          : null;

    db.prepare(
      `UPDATE installments
       SET status = ?, actual_paid_date = ?, closure_type = ?, settlement_amount = ?,
           receipt_number = ?, notes = ?, updated_at = ?
       WHERE id = ?`,
    ).run(
      targetStatus,
      requestedPaidDate,
      closureType,
      settlementAmountStr,
      newReceipt,
      typeof input.notes === 'string' ? input.notes.trim() : inst.notes,
      now,
      installmentId,
    );

    // If CLOSED and user requested closing all subsequent unpaid installments (e.g. account stopped/settled)
    if (targetStatus === 'CLOSED' && input.closeRemainingInstallments) {
      db.prepare(
        `UPDATE installments
         SET status = 'CLOSED',
             actual_paid_date = NULL,
             closure_type = ?,
             settlement_amount = NULL,
             receipt_number = NULL,
             updated_at = ?
         WHERE loan_id = ? AND serial_number > ? AND status = 'NOT_PAID'`,
      ).run(closureType, now, loanId, inst.serial_number);

      db.prepare(
        `UPDATE loans
         SET loan_status = ?, settlement_amount = ?, settlement_date = ?, closure_notes = ?, updated_at = ?
         WHERE id = ?`,
      ).run(
        closureType === 'SETTLED' ? 'SETTLED' : 'STOPPED',
        settlementAmountStr,
        requestedPaidDate,
        (input.reason || input.notes || '').trim() || null,
        now,
        loanId,
      );
    } else if (targetStatus !== 'CLOSED' && (loan.loan_status === 'STOPPED' || loan.loan_status === 'SETTLED')) {
      // Re-opening a closed installment re-evaluates loan status dynamically
      db.prepare(
        `UPDATE loans
         SET loan_status = 'ACTIVE', settlement_amount = NULL, settlement_date = NULL, updated_at = ?
         WHERE id = ?`,
      ).run(now, loanId);
    }

    // Recalculate entire schedule dynamically
    persistRecalculatedLoan(loanId);

    const afterInsts = db
      .prepare('SELECT * FROM installments WHERE loan_id = ? ORDER BY serial_number ASC')
      .all(loanId) as unknown as DbInstallmentRow[];

    const afterLoan = db.prepare('SELECT * FROM loans WHERE id = ?').get(loanId) as unknown as LoanRow;
    const afterComputed = recalculateLoanSchedule(
      {
        originalPrincipal: afterLoan.original_principal,
        interestPerLakh: afterLoan.interest_per_lakh,
        principalReductionPerLakh: afterLoan.principal_reduction_per_lakh,
        calculationMethod: afterLoan.calculation_method,
        explicitLoanStatus: afterLoan.loan_status,
      },
      afterInsts.map((r) => ({
        id: r.id,
        serialNumber: r.serial_number,
        dueDate: r.due_date,
        status: r.status,
        actualPaidDate: r.actual_paid_date,
        closureType: r.closure_type,
        settlementAmount: r.settlement_amount,
        receiptNumber: r.receipt_number,
        notes: r.notes,
      })),
    );

    const interestDelta = new Decimal(afterComputed.totalInterestCollected).minus(beforeComputed.totalInterestCollected);
    const principalDelta = new Decimal(afterComputed.totalPrincipalRecovered).minus(beforeComputed.totalPrincipalRecovered);
    const totalDelta = new Decimal(afterComputed.totalAmountReceived).minus(beforeComputed.totalAmountReceived);

    let actionType = 'STATUS_CHANGED';
    if (targetStatus === 'PAID' && prevStatus !== 'PAID') {
      actionType = 'MARK_PAID';
    } else if (prevStatus === 'PAID' && targetStatus === 'NOT_PAID') {
      actionType = 'REVERSAL';
    } else if (targetStatus === 'CLOSED') {
      actionType = closureType === 'SETTLED' ? 'MARK_CLOSED_SETTLED' : 'MARK_CLOSED_STOPPED';
    } else if (prevStatus === 'CLOSED' && targetStatus === 'NOT_PAID') {
      actionType = 'REOPENED';
    } else if (targetStatus === 'PAID' && prevStatus === 'PAID') {
      actionType = 'PAYMENT_DATE_UPDATED';
    }

    db.prepare(
      `INSERT INTO payment_history (
        loan_id, installment_id, serial_number, action_type, previous_status, new_status,
        interest_delta, principal_delta, total_delta, payment_date, receipt_number, reason, performed_by, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      loanId,
      installmentId,
      inst.serial_number,
      actionType,
      prevStatus,
      targetStatus,
      toMoneyString(interestDelta),
      toMoneyString(principalDelta),
      toMoneyString(totalDelta),
      requestedPaidDate,
      newReceipt,
      (input.reason || '').trim(),
      performedBy,
      now,
    );
  });

  const detail = getLoanDetail(loanId);
  if (!detail) throw new Error('Loan not found after status update.');
  return detail;
}

export function getDashboardMetrics(): DashboardMetrics {
  const db = getDb();
  const summaries = listAllLoans();

  const distinctBorrowers = new Set<number>();
  let totalOriginalLoanAmount = new Decimal(0);
  let totalPrincipalRecovered = new Decimal(0);
  let totalOutstandingPrincipal = new Decimal(0);
  let totalInterestCollected = new Decimal(0);
  let totalAmountCollected = new Decimal(0);
  let totalPendingPayments = new Decimal(0);
  let overdueInstallments = 0;
  let paidInstallmentsCount = 0;
  let unpaidInstallmentsCount = 0;
  let closedInstallmentsCount = 0;

  for (const s of summaries) {
    distinctBorrowers.add(s.customerId);
    totalOriginalLoanAmount = totalOriginalLoanAmount.plus(s.originalPrincipal);
    totalPrincipalRecovered = totalPrincipalRecovered.plus(s.totalPrincipalRecovered);
    totalOutstandingPrincipal = totalOutstandingPrincipal.plus(s.currentOutstandingPrincipal);
    totalInterestCollected = totalInterestCollected.plus(s.totalInterestCollected);
    totalAmountCollected = totalAmountCollected.plus(s.totalAmountReceived);
    totalPendingPayments = totalPendingPayments.plus(s.totalPendingAmount);
    overdueInstallments += s.overdueInstallments;
    paidInstallmentsCount += s.paidInstallments;
    unpaidInstallmentsCount += s.pendingInstallments;
    closedInstallmentsCount += s.closedInstallments;
  }

  // Monthly collections aggregated directly from database installments
  const paidRows = db
    .prepare(
      `SELECT due_date, actual_paid_date, interest_amount, principal_deduction, total_due, status, closure_type, settlement_amount
       FROM installments
       WHERE status = 'PAID' OR (status = 'CLOSED' AND closure_type = 'SETTLED' AND settlement_amount IS NOT NULL)`,
    )
    .all() as unknown as Array<{
    due_date: string;
    actual_paid_date: string | null;
    interest_amount: string;
    principal_deduction: string;
    total_due: string;
    status: string;
    closure_type: string | null;
    settlement_amount: string | null;
  }>;

  const today = getTodayIsoDate();
  const currentMonthKey = today.slice(0, 7);
  let paymentsReceivedThisMonth = new Decimal(0);

  const monthBuckets = new Map<string, { interest: Decimal; principal: Decimal; total: Decimal }>();

  for (const row of paidRows) {
    const effectiveDate = row.actual_paid_date || row.due_date;
    const monthKey = effectiveDate.slice(0, 7);
    const interest = new Decimal(row.interest_amount);
    const principal = new Decimal(row.principal_deduction);
    const total = new Decimal(row.total_due);

    if (monthKey === currentMonthKey) {
      paymentsReceivedThisMonth = paymentsReceivedThisMonth.plus(total);
    }

    const bucket = monthBuckets.get(monthKey) ?? {
      interest: new Decimal(0),
      principal: new Decimal(0),
      total: new Decimal(0),
    };
    bucket.interest = bucket.interest.plus(interest);
    bucket.principal = bucket.principal.plus(principal);
    bucket.total = bucket.total.plus(total);
    monthBuckets.set(monthKey, bucket);
  }

  // Ensure at least the last 6 months appear in the chart timeline even if 0
  const sortedMonthKeys = Array.from(monthBuckets.keys()).sort();
  const timelineKeys: string[] = [];
  if (sortedMonthKeys.length > 0) {
    timelineKeys.push(...sortedMonthKeys.slice(-12));
  } else {
    const [y, m] = currentMonthKey.split('-').map(Number);
    for (let i = 5; i >= 0; i--) {
      const dt = new Date(Date.UTC(y, m - 1 - i, 1));
      timelineKeys.push(`${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}`);
    }
  }

  // Compute running outstanding snapshot across months
  let cumulativeRecovered = new Decimal(0);
  // Add recoveries from months earlier than the first displayed month
  for (const [mKey, bucket] of monthBuckets.entries()) {
    if (timelineKeys.length > 0 && mKey < timelineKeys[0]) {
      cumulativeRecovered = cumulativeRecovered.plus(bucket.principal);
    }
  }

  const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const monthlySeries: MonthlyChartPoint[] = timelineKeys.map((monthKey) => {
    const bucket = monthBuckets.get(monthKey) ?? {
      interest: new Decimal(0),
      principal: new Decimal(0),
      total: new Decimal(0),
    };
    cumulativeRecovered = cumulativeRecovered.plus(bucket.principal);
    const outstandingSnapshot = Decimal.max(0, totalOriginalLoanAmount.minus(cumulativeRecovered));
    const [yr, mo] = monthKey.split('-').map(Number);
    return {
      month: monthKey,
      label: `${monthNames[(mo || 1) - 1]} ${String(yr).slice(-2)}`,
      interestCollected: toMoneyNumber(bucket.interest),
      principalRecovered: toMoneyNumber(bucket.principal),
      totalCollected: toMoneyNumber(bucket.total),
      outstandingSnapshot: toMoneyNumber(outstandingSnapshot),
    };
  });

  const outstandingByCustomer = summaries
    .slice()
    .sort((a, b) => b.currentOutstandingPrincipal - a.currentOutstandingPrincipal)
    .slice(0, 8)
    .map((s) => ({
      name: s.fullName,
      accountNumber: s.accountNumber,
      outstanding: s.currentOutstandingPrincipal,
      recovered: s.totalPrincipalRecovered,
    }));

  const recentRows = db
    .prepare(
      `SELECT ph.id, ph.loan_id, c.full_name, l.account_number, ph.serial_number,
              ph.action_type, ph.total_delta, ph.interest_delta, ph.principal_delta,
              ph.payment_date, ph.receipt_number, ph.created_at
       FROM payment_history ph
       JOIN loans l ON l.id = ph.loan_id
       JOIN customers c ON c.id = l.customer_id
       WHERE ph.action_type IN ('MARK_PAID', 'REVERSAL', 'MARK_CLOSED_SETTLED', 'MARK_CLOSED_STOPPED', 'IMPORTED_PAID')
       ORDER BY ph.created_at DESC, ph.id DESC
       LIMIT 12`,
    )
    .all() as unknown as Array<{
    id: number;
    loan_id: number;
    full_name: string;
    account_number: string;
    serial_number: number | null;
    action_type: string;
    total_delta: string;
    interest_delta: string;
    principal_delta: string;
    payment_date: string | null;
    receipt_number: string | null;
    created_at: string;
  }>;

  return {
    totalBorrowers: distinctBorrowers.size,
    totalLoans: summaries.length,
    totalOriginalLoanAmount: toMoneyNumber(totalOriginalLoanAmount),
    totalPrincipalRecovered: toMoneyNumber(totalPrincipalRecovered),
    totalOutstandingPrincipal: toMoneyNumber(totalOutstandingPrincipal),
    totalInterestCollected: toMoneyNumber(totalInterestCollected),
    totalAmountCollected: toMoneyNumber(totalAmountCollected),
    totalPendingPayments: toMoneyNumber(totalPendingPayments),
    overdueInstallments,
    paymentsReceivedThisMonth: toMoneyNumber(paymentsReceivedThisMonth),
    paidInstallmentsCount,
    unpaidInstallmentsCount,
    closedInstallmentsCount,
    monthlySeries,
    outstandingByCustomer,
    recentPayments: recentRows.map((r) => ({
      id: r.id,
      loanId: r.loan_id,
      customerName: r.full_name,
      accountNumber: r.account_number,
      serialNumber: r.serial_number,
      actionType: r.action_type,
      totalDelta: toMoneyNumber(r.total_delta),
      interestDelta: toMoneyNumber(r.interest_delta),
      principalDelta: toMoneyNumber(r.principal_delta),
      paymentDate: r.payment_date,
      receiptNumber: r.receipt_number,
      createdAt: r.created_at,
    })),
  };
}

export function getReports(params: { fromDate?: string; toDate?: string }): {
  monthly: MonthlyReportRow[];
  dateWise: DateWiseReportRow[];
  customerWise: CustomerLoanSummary[];
} {
  const db = getDb();
  const paidRows = db
    .prepare(
      `SELECT i.serial_number, i.due_date, i.actual_paid_date, i.interest_amount,
              i.principal_deduction, i.total_due, i.receipt_number,
              c.full_name, l.account_number
       FROM installments i
       JOIN loans l ON l.id = i.loan_id
       JOIN customers c ON c.id = l.customer_id
       WHERE i.status = 'PAID' OR (i.status = 'CLOSED' AND i.closure_type = 'SETTLED' AND i.settlement_amount IS NOT NULL)
       ORDER BY COALESCE(i.actual_paid_date, i.due_date) DESC, i.id DESC`,
    )
    .all() as unknown as Array<{
    serial_number: number;
    due_date: string;
    actual_paid_date: string | null;
    interest_amount: string;
    principal_deduction: string;
    total_due: string;
    receipt_number: string | null;
    full_name: string;
    account_number: string;
  }>;

  const fromDate = params.fromDate && isValidIsoDate(params.fromDate) ? params.fromDate : null;
  const toDate = params.toDate && isValidIsoDate(params.toDate) ? params.toDate : null;

  const monthlyMap = new Map<string, { paidCount: number; interest: Decimal; principal: Decimal; total: Decimal }>();
  const dateWise: DateWiseReportRow[] = [];

  for (const row of paidRows) {
    const effDate = row.actual_paid_date || row.due_date;
    if (fromDate && effDate < fromDate) continue;
    if (toDate && effDate > toDate) continue;

    const interest = new Decimal(row.interest_amount);
    const principal = new Decimal(row.principal_deduction);
    const total = new Decimal(row.total_due);

    dateWise.push({
      date: effDate,
      customerName: row.full_name,
      accountNumber: row.account_number,
      serialNumber: row.serial_number,
      interestAmount: toMoneyNumber(interest),
      principalDeduction: toMoneyNumber(principal),
      totalAmount: toMoneyNumber(total),
      receiptNumber: row.receipt_number,
    });

    const monthKey = effDate.slice(0, 7);
    const bucket = monthlyMap.get(monthKey) ?? {
      paidCount: 0,
      interest: new Decimal(0),
      principal: new Decimal(0),
      total: new Decimal(0),
    };
    bucket.paidCount += 1;
    bucket.interest = bucket.interest.plus(interest);
    bucket.principal = bucket.principal.plus(principal);
    bucket.total = bucket.total.plus(total);
    monthlyMap.set(monthKey, bucket);
  }

  const monthly: MonthlyReportRow[] = Array.from(monthlyMap.entries())
    .sort((a, b) => b[0].localeCompare(a[0]))
    .map(([month, v]) => ({
      month,
      paidCount: v.paidCount,
      interestCollected: toMoneyNumber(v.interest),
      principalRecovered: toMoneyNumber(v.principal),
      totalCollected: toMoneyNumber(v.total),
    }));

  return {
    monthly,
    dateWise,
    customerWise: listAllLoans(),
  };
}

export function commitImportedLoans(loansToImport: ExcelImportPreviewLoan[], performedBy: string): {
  importedCount: number;
  loanIds: number[];
} {
  if (!Array.isArray(loansToImport) || loansToImport.length === 0) {
    throw new Error('No loans provided to import.');
  }
  const db = getDb();
  const now = new Date().toISOString();
  const createdLoanIds: number[] = [];

  runInTransaction(db, () => {
    for (const item of loansToImport) {
      const fullName = (item.customerName || '').trim();
      if (!fullName) continue;

      const principal = validatePositiveNumber(item.originalPrincipal, `Principal for ${fullName}`);
      const interestPerLakh = validatePositiveNumber(item.interestPerLakh ?? 3000, 'Interest per lakh', true);
      const principalReductionPerLakh = validatePositiveNumber(
        item.principalReductionPerLakh ?? 2500,
        'Principal reduction per lakh',
        true,
      );
      const tenureMonths = Math.max(1, Math.min(360, Math.floor(Number(item.tenureMonths) || item.installments.length || 36)));
      const loanStartDate = isValidIsoDate(item.loanStartDate) ? item.loanStartDate : getTodayIsoDate();
      const firstInstallmentDate = isValidIsoDate(item.firstInstallmentDate)
        ? item.firstInstallmentDate
        : addMonthsToIsoDate(loanStartDate, 1);
      const paymentDueDay = Math.min(31, Math.max(1, Number(firstInstallmentDate.slice(8, 10)) || 1));
      const calcMethod: CalculationMethod =
        item.calculationMethod === 'REDUCING_BALANCE' ? 'REDUCING_BALANCE' : 'ORIGINAL_PRINCIPAL_FLAT';

      const custRes = db
        .prepare(
          `INSERT INTO customers (full_name, mobile_number, notes, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?)`,
        )
        .run(fullName, (item.mobileNumber || '').trim(), 'Imported from Excel', now, now);
      const customerId = Number(custRes.lastInsertRowid);

      const accountNumber = generateAccountNumber();
      const loanRes = db
        .prepare(
          `INSERT INTO loans (
            customer_id, account_number, loan_start_date, first_installment_date, payment_due_day,
            original_principal, interest_per_lakh, principal_reduction_per_lakh, tenure_months,
            calculation_method, loan_status, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ACTIVE', ?, ?)`,
        )
        .run(
          customerId,
          accountNumber,
          loanStartDate,
          firstInstallmentDate,
          paymentDueDay,
          toMoneyString(principal),
          toMoneyString(interestPerLakh),
          toMoneyString(principalReductionPerLakh),
          tenureMonths,
          calcMethod,
          now,
          now,
        );
      const newLoanId = Number(loanRes.lastInsertRowid);
      createdLoanIds.push(newLoanId);

      // Build complete schedule of length tenureMonths preserving imported payment history
      const importedBySerial = new Map<number, ExcelImportPreviewLoan['installments'][number]>();
      for (const inst of item.installments) {
        importedBySerial.set(inst.serialNumber, inst);
      }

      const rawSchedule: RawInstallmentState[] = [];
      for (let s = 1; s <= tenureMonths; s++) {
        const imp = importedBySerial.get(s);
        const defaultDue = s === 1 ? firstInstallmentDate : addMonthsToIsoDate(firstInstallmentDate, s - 1, paymentDueDay);
        const status: PaymentStatus = imp && ['PAID', 'NOT_PAID', 'CLOSED'].includes(imp.status) ? imp.status : 'NOT_PAID';
        const dueDate = imp && isValidIsoDate(imp.dueDate) ? imp.dueDate : defaultDue;
        const paidDate =
          status === 'PAID'
            ? imp?.actualPaidDate && isValidIsoDate(imp.actualPaidDate)
              ? imp.actualPaidDate
              : dueDate
            : null;
        rawSchedule.push({
          serialNumber: s,
          dueDate,
          status,
          actualPaidDate: paidDate,
          closureType: status === 'CLOSED' ? 'STOPPED' : null,
          settlementAmount: null,
          receiptNumber: status === 'PAID' ? generateReceiptNumber(paidDate || dueDate) : null,
          notes: imp?.hasDiscrepancy
            ? `Excel balance differed by ₹${imp.discrepancyAmount}; recalculated dynamically.`
            : '',
        });
      }

      const computed = recalculateLoanSchedule(
        {
          originalPrincipal: principal,
          interestPerLakh,
          principalReductionPerLakh,
          calculationMethod: calcMethod,
        },
        rawSchedule,
      );

      const insertInst = db.prepare(`
        INSERT INTO installments (
          loan_id, serial_number, due_date, opening_principal, interest_amount, principal_deduction,
          total_due, status, actual_paid_date, closing_principal, closure_type, settlement_amount,
          receipt_number, notes, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);

      const insertHist = db.prepare(`
        INSERT INTO payment_history (
          loan_id, installment_id, serial_number, action_type, previous_status, new_status,
          interest_delta, principal_delta, total_delta, payment_date, receipt_number, reason, performed_by, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);

      for (const inst of computed.installments) {
        const res = insertInst.run(
          newLoanId,
          inst.serialNumber,
          inst.dueDate,
          inst.openingPrincipal,
          inst.interestAmount,
          inst.principalDeduction,
          inst.totalDue,
          inst.status,
          inst.actualPaidDate,
          inst.closingPrincipal,
          inst.closureType,
          inst.settlementAmount,
          inst.receiptNumber,
          inst.notes,
          now,
        );
        if (inst.status === 'PAID') {
          insertHist.run(
            newLoanId,
            Number(res.lastInsertRowid),
            inst.serialNumber,
            'IMPORTED_PAID',
            null,
            'PAID',
            inst.interestAmount,
            inst.principalDeduction,
            inst.totalDue,
            inst.actualPaidDate,
            inst.receiptNumber,
            'Preserved paid installment from Excel import',
            performedBy,
            now,
          );
        }
      }

      db.prepare('UPDATE loans SET loan_status = ?, updated_at = ? WHERE id = ?').run(
        computed.derivedLoanStatus,
        now,
        newLoanId,
      );
    }
  });

  return {
    importedCount: createdLoanIds.length,
    loanIds: createdLoanIds,
  };
}

export function exportFullBackup(): {
  version: number;
  exportedAt: string;
  customers: unknown[];
  loans: unknown[];
  installments: unknown[];
  paymentHistory: unknown[];
} {
  const db = getDb();
  return {
    version: 1,
    exportedAt: new Date().toISOString(),
    customers: db.prepare('SELECT * FROM customers ORDER BY id ASC').all(),
    loans: db.prepare('SELECT * FROM loans ORDER BY id ASC').all(),
    installments: db.prepare('SELECT * FROM installments ORDER BY id ASC').all(),
    paymentHistory: db.prepare('SELECT * FROM payment_history ORDER BY id ASC').all(),
  };
}

export function restoreFullBackup(payload: {
  version?: number;
  customers?: Array<Record<string, unknown>>;
  loans?: Array<Record<string, unknown>>;
  installments?: Array<Record<string, unknown>>;
  paymentHistory?: Array<Record<string, unknown>>;
}): { customersRestored: number; loansRestored: number; installmentsRestored: number } {
  if (
    !payload ||
    !Array.isArray(payload.customers) ||
    !Array.isArray(payload.loans) ||
    !Array.isArray(payload.installments)
  ) {
    throw new Error('Invalid backup file structure.');
  }

  const db = getDb();
  runInTransaction(db, () => {
    db.exec('DELETE FROM payment_history; DELETE FROM installments; DELETE FROM loans; DELETE FROM customers;');

    const insCustomer = db.prepare(
      `INSERT INTO customers (id, full_name, mobile_number, notes, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    );
    for (const c of payload.customers!) {
      insCustomer.run(
        Number(c.id),
        String(c.full_name || ''),
        String(c.mobile_number || ''),
        String(c.notes || ''),
        String(c.created_at || new Date().toISOString()),
        String(c.updated_at || new Date().toISOString()),
      );
    }

    const insLoan = db.prepare(
      `INSERT INTO loans (
        id, customer_id, account_number, loan_start_date, first_installment_date, payment_due_day,
        original_principal, interest_per_lakh, principal_reduction_per_lakh, tenure_months,
        calculation_method, loan_status, settlement_amount, settlement_date, closure_notes,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const l of payload.loans!) {
      insLoan.run(
        Number(l.id),
        Number(l.customer_id),
        String(l.account_number || generateAccountNumber()),
        String(l.loan_start_date || getTodayIsoDate()),
        String(l.first_installment_date || getTodayIsoDate()),
        Number(l.payment_due_day || 1),
        toMoneyString(String(l.original_principal || '0')),
        toMoneyString(String(l.interest_per_lakh || '3000')),
        toMoneyString(String(l.principal_reduction_per_lakh || '2500')),
        Number(l.tenure_months || 36),
        String(l.calculation_method || 'ORIGINAL_PRINCIPAL_FLAT'),
        String(l.loan_status || 'ACTIVE'),
        l.settlement_amount ? toMoneyString(String(l.settlement_amount)) : null,
        l.settlement_date ? String(l.settlement_date) : null,
        l.closure_notes ? String(l.closure_notes) : null,
        String(l.created_at || new Date().toISOString()),
        String(l.updated_at || new Date().toISOString()),
      );
    }

    const insInst = db.prepare(
      `INSERT INTO installments (
        id, loan_id, serial_number, due_date, opening_principal, interest_amount, principal_deduction,
        total_due, status, actual_paid_date, closing_principal, closure_type, settlement_amount,
        receipt_number, notes, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const i of payload.installments!) {
      insInst.run(
        Number(i.id),
        Number(i.loan_id),
        Number(i.serial_number),
        String(i.due_date),
        toMoneyString(String(i.opening_principal || '0')),
        toMoneyString(String(i.interest_amount || '0')),
        toMoneyString(String(i.principal_deduction || '0')),
        toMoneyString(String(i.total_due || '0')),
        String(i.status || 'NOT_PAID'),
        i.actual_paid_date ? String(i.actual_paid_date) : null,
        toMoneyString(String(i.closing_principal || '0')),
        i.closure_type ? String(i.closure_type) : null,
        i.settlement_amount ? toMoneyString(String(i.settlement_amount)) : null,
        i.receipt_number ? String(i.receipt_number) : null,
        String(i.notes || ''),
        String(i.updated_at || new Date().toISOString()),
      );
    }

    if (Array.isArray(payload.paymentHistory)) {
      const insHist = db.prepare(
        `INSERT INTO payment_history (
          id, loan_id, installment_id, serial_number, action_type, previous_status, new_status,
          interest_delta, principal_delta, total_delta, payment_date, receipt_number, reason, performed_by, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const h of payload.paymentHistory) {
        insHist.run(
          Number(h.id),
          Number(h.loan_id),
          h.installment_id ? Number(h.installment_id) : null,
          h.serial_number ? Number(h.serial_number) : null,
          String(h.action_type || 'STATUS_CHANGED'),
          h.previous_status ? String(h.previous_status) : null,
          String(h.new_status || 'ACTIVE'),
          toMoneyString(String(h.interest_delta || '0')),
          toMoneyString(String(h.principal_delta || '0')),
          toMoneyString(String(h.total_delta || '0')),
          h.payment_date ? String(h.payment_date) : null,
          h.receipt_number ? String(h.receipt_number) : null,
          String(h.reason || ''),
          String(h.performed_by || 'admin'),
          String(h.created_at || new Date().toISOString()),
        );
      }
    }

    // Re-verify and recalculate every restored loan so balances are guaranteed consistent
    for (const l of payload.loans!) {
      persistRecalculatedLoan(Number(l.id));
    }
  });

  return {
    customersRestored: payload.customers.length,
    loansRestored: payload.loans.length,
    installmentsRestored: payload.installments.length,
  };
}
