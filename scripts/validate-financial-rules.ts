import assert from 'node:assert/strict';
import {
  createCustomerLoan,
  deleteLoan,
  getLoanDetail,
  updateInstallmentStatus,
} from '../src/server/loanService.ts';
import { generateSampleTemplateWorkbook, parseExcelWorkbook } from '../src/server/excelService.ts';
import { generateCustomerStatementPdf, generatePaymentReceiptPdf } from '../src/server/pdfService.ts';

async function runTests() {
  const createdLoanIds: number[] = [];

  try {
    // TEST 1 & TEST 2: ₹1,00,000 default rule
    const loan1 = createCustomerLoan(
      {
        fullName: 'Validation Borrower 1',
        mobileNumber: '9000000001',
        loanStartDate: '2025-01-01',
        firstInstallmentDate: '2025-02-01',
        paymentDueDay: 1,
        originalPrincipal: 100000,
        interestPerLakh: 3000,
        principalReductionPerLakh: 2500,
        tenureMonths: 36,
        calculationMethod: 'ORIGINAL_PRINCIPAL_FLAT',
      },
      'validator',
    );
    createdLoanIds.push(loan1.summary.loanId);

    assert.equal(loan1.summary.monthlyInterest, 3000, 'TEST 1: Monthly interest must be 3000');
    assert.equal(loan1.summary.monthlyPrincipalDeduction, 2500, 'TEST 1: Principal deduction must be 2500');
    assert.equal(loan1.summary.monthlyInstallment, 5500, 'TEST 1: Installment must be 5500');
    assert.equal(loan1.installments.length, 36, 'TEST 1: Must generate 36 installments');

    let updated = updateInstallmentStatus(
      loan1.summary.loanId,
      loan1.installments[0].id,
      { status: 'PAID', actualPaidDate: '2025-02-01' },
      'validator',
    );
    assert.equal(updated.summary.currentOutstandingPrincipal, 97500, 'TEST 1: After 1 paid installment, balance must be 97500');
    assert.equal(updated.installments[0].closingPrincipal, 97500);
    assert.equal(updated.installments[1].openingPrincipal, 97500);

    // Idempotency / duplicate transaction guard
    const historyLenBefore = updated.history.length;
    updated = updateInstallmentStatus(
      loan1.summary.loanId,
      loan1.installments[0].id,
      { status: 'PAID', actualPaidDate: '2025-02-01' },
      'validator',
    );
    assert.equal(updated.history.length, historyLenBefore, 'Duplicate PAID submission must not create duplicate transaction');

    // TEST 2: After 10 paid installments
    for (let i = 1; i < 10; i++) {
      updated = updateInstallmentStatus(
        loan1.summary.loanId,
        updated.installments[i].id,
        { status: 'PAID', actualPaidDate: updated.installments[i].dueDate },
        'validator',
      );
    }
    assert.equal(updated.summary.totalPrincipalRecovered, 25000, 'TEST 2: Principal recovered = 25000');
    assert.equal(updated.summary.currentOutstandingPrincipal, 75000, 'TEST 2: Outstanding principal = 75000');
    assert.equal(updated.summary.totalInterestCollected, 30000, 'TEST 2: Interest collected = 30000');
    assert.equal(updated.summary.totalAmountReceived, 55000, 'TEST 2: Total collected = 55000');

    // TEST 3: 10 installments generated, only 7 paid
    const loan3 = createCustomerLoan(
      {
        fullName: 'Validation Borrower 3',
        mobileNumber: '9000000003',
        loanStartDate: '2025-01-01',
        firstInstallmentDate: '2025-02-01',
        paymentDueDay: 1,
        originalPrincipal: 100000,
        interestPerLakh: 3000,
        principalReductionPerLakh: 2500,
        tenureMonths: 10,
      },
      'validator',
    );
    createdLoanIds.push(loan3.summary.loanId);

    let d3 = loan3;
    for (let i = 0; i < 7; i++) {
      d3 = updateInstallmentStatus(
        loan3.summary.loanId,
        d3.installments[i].id,
        { status: 'PAID', actualPaidDate: d3.installments[i].dueDate },
        'validator',
      );
    }
    assert.equal(d3.summary.totalPrincipalRecovered, 17500, 'TEST 3: Principal recovered = 17500');
    assert.equal(d3.summary.currentOutstandingPrincipal, 82500, 'TEST 3: Outstanding principal = 82500');
    assert.equal(d3.summary.totalInterestCollected, 21000, 'TEST 3: Interest collected = 21000');
    assert.equal(d3.summary.totalAmountReceived, 38500, 'TEST 3: Total collected = 38500');
    assert.equal(d3.summary.totalPendingAmount, 16500, 'TEST 3: Unpaid pending amount = 16500');

    // TEST 4: Mark an unpaid installment Paid later and verify dynamic recalculation
    d3 = updateInstallmentStatus(
      loan3.summary.loanId,
      d3.installments[7].id,
      { status: 'PAID', actualPaidDate: '2025-09-05' },
      'validator',
    );
    assert.equal(d3.summary.totalPrincipalRecovered, 20000, 'TEST 4: Principal recovered updated to 20000');
    assert.equal(d3.summary.currentOutstandingPrincipal, 80000, 'TEST 4: Outstanding updated to 80000');
    assert.equal(d3.summary.totalInterestCollected, 24000, 'TEST 4: Interest updated to 24000');
    assert.equal(d3.summary.totalAmountReceived, 44000, 'TEST 4: Total collected updated to 44000');

    // TEST 5: Reverse a payment cleanly without duplicate records
    d3 = updateInstallmentStatus(
      loan3.summary.loanId,
      d3.installments[7].id,
      { status: 'NOT_PAID', reason: 'Entered by error' },
      'validator',
    );
    assert.equal(d3.summary.totalPrincipalRecovered, 17500, 'TEST 5: Reversed principal back to 17500');
    assert.equal(d3.summary.currentOutstandingPrincipal, 82500, 'TEST 5: Reversed outstanding back to 82500');
    assert.equal(d3.summary.totalInterestCollected, 21000, 'TEST 5: Reversed interest back to 21000');
    assert.equal(d3.summary.totalAmountReceived, 38500, 'TEST 5: Reversed total back to 38500');
    assert.equal(d3.history[0].actionType, 'REVERSAL', 'TEST 5: Reversal logged in correction history');
    assert.equal(d3.history[0].totalDelta, -5500, 'TEST 5: Reversal delta is -5500');

    // CLOSED (STOPPED) must NEVER deduct principal
    d3 = updateInstallmentStatus(
      loan3.summary.loanId,
      d3.installments[8].id,
      { status: 'CLOSED', closureType: 'STOPPED', closeRemainingInstallments: false },
      'validator',
    );
    assert.equal(d3.summary.currentOutstandingPrincipal, 82500, 'CLOSED (STOPPED) must not deduct principal');
    assert.equal(d3.summary.totalPrincipalRecovered, 17500);

    // TEST 6: ₹2,00,000 original principal
    const loan6 = createCustomerLoan(
      {
        fullName: 'Validation Borrower 6',
        mobileNumber: '9000000006',
        loanStartDate: '2025-01-01',
        firstInstallmentDate: '2025-02-01',
        paymentDueDay: 1,
        originalPrincipal: 200000,
        interestPerLakh: 3000,
        principalReductionPerLakh: 2500,
        tenureMonths: 36,
      },
      'validator',
    );
    createdLoanIds.push(loan6.summary.loanId);
    assert.equal(loan6.summary.monthlyInterest, 6000, 'TEST 6: Interest = 6000');
    assert.equal(loan6.summary.monthlyPrincipalDeduction, 5000, 'TEST 6: Principal deduction = 5000');
    assert.equal(loan6.summary.monthlyInstallment, 11000, 'TEST 6: Total installment = 11000');

    // TEST 7: Never allow outstanding principal to become negative (45 paid installments on ₹1,00,000)
    const loan7 = createCustomerLoan(
      {
        fullName: 'Validation Borrower 7',
        mobileNumber: '9000000007',
        loanStartDate: '2025-01-01',
        firstInstallmentDate: '2025-02-01',
        paymentDueDay: 1,
        originalPrincipal: 100000,
        interestPerLakh: 3000,
        principalReductionPerLakh: 2500,
        tenureMonths: 45,
      },
      'validator',
    );
    createdLoanIds.push(loan7.summary.loanId);

    let d7 = loan7;
    for (let i = 0; i < 45; i++) {
      d7 = updateInstallmentStatus(
        loan7.summary.loanId,
        d7.installments[i].id,
        { status: 'PAID', actualPaidDate: d7.installments[i].dueDate },
        'validator',
      );
    }
    assert.equal(d7.summary.currentOutstandingPrincipal, 0, 'TEST 7: Outstanding principal must floor at 0');
    assert.equal(d7.summary.totalPrincipalRecovered, 100000, 'TEST 7: Principal recovered must cap at original 100000');
    assert.ok(d7.installments.every((inst) => inst.closingPrincipal >= 0), 'TEST 7: No closing balance may be negative');

    // Excel import & discrepancy detection validation
    const tplBuf = await generateSampleTemplateWorkbook();
    const preview = await parseExcelWorkbook(tplBuf, 'Book1f_Template.xlsx');
    assert.equal(preview.loans.length, 1, 'Excel parser must detect customer sheet');
    assert.equal(preview.loans[0].recalculatedOutstandingPrincipal, 82500, 'Excel recalc must match 7 paid rows -> 82500');
    assert.ok(preview.totalDiscrepancies >= 1, 'Excel parser must flag balance discrepancy on row 8');

    // PDF Statement & Receipt generation validation
    const detailForPdf = getLoanDetail(loan1.summary.loanId)!;
    const stmtPdf = await generateCustomerStatementPdf(detailForPdf);
    assert.equal(stmtPdf.subarray(0, 5).toString('ascii'), '%PDF-', 'Customer PDF statement must be a valid PDF');
    const rcptPdf = await generatePaymentReceiptPdf(detailForPdf, detailForPdf.installments[0]);
    assert.equal(rcptPdf.subarray(0, 5).toString('ascii'), '%PDF-', 'Payment receipt must be a valid PDF');

    console.log('ALL FINANCIAL VALIDATION TESTS (TEST 1 through TEST 7 + Excel Audit + PDF Generation) PASSED!');
  } finally {
    // Clean up validation test rows so user starts with a clean database
    for (const id of createdLoanIds) {
      try {
        deleteLoan(id);
      } catch {
        // Ignore cleanup errors
      }
    }
  }
}

runTests().catch((err) => {
  console.error('VALIDATION FAILED:', err);
  process.exit(1);
});
