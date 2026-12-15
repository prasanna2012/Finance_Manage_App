export type PaymentStatus = 'PAID' | 'NOT_PAID' | 'CLOSED';
export type CalculationMethod = 'ORIGINAL_PRINCIPAL_FLAT' | 'REDUCING_BALANCE';
export type LoanLifecycleStatus = 'ACTIVE' | 'SETTLED' | 'STOPPED' | 'COMPLETED';
export type ClosureType = 'SETTLED' | 'STOPPED';

export interface CustomerLoanSummary {
  loanId: number;
  customerId: number;
  accountNumber: string;
  fullName: string;
  mobileNumber: string;
  notes: string;
  loanStartDate: string;
  firstInstallmentDate: string;
  paymentDueDay: number;
  originalPrincipal: number;
  interestPerLakh: number;
  principalReductionPerLakh: number;
  tenureMonths: number;
  calculationMethod: CalculationMethod;
  loanStatus: LoanLifecycleStatus;
  settlementAmount: number | null;
  settlementDate: string | null;
  closureNotes: string | null;
  monthlyInterest: number;
  monthlyPrincipalDeduction: number;
  monthlyInstallment: number;
  currentOutstandingPrincipal: number;
  totalInterestCollected: number;
  totalPrincipalRecovered: number;
  totalAmountReceived: number;
  totalPendingAmount: number;
  paidInstallments: number;
  pendingInstallments: number;
  closedInstallments: number;
  overdueInstallments: number;
  nextPaymentDate: string | null;
  completionPercent: number;
  createdAt: string;
}

export interface InstallmentRecord {
  id: number;
  loanId: number;
  serialNumber: number;
  dueDate: string;
  openingPrincipal: number;
  interestAmount: number;
  principalDeduction: number;
  totalDue: number;
  status: PaymentStatus;
  actualPaidDate: string | null;
  closingPrincipal: number;
  closureType: ClosureType | null;
  settlementAmount: number | null;
  receiptNumber: string | null;
  notes: string;
  updatedAt: string | null;
}

export interface PaymentHistoryRecord {
  id: number;
  loanId: number;
  installmentId: number | null;
  serialNumber: number | null;
  actionType: string;
  previousStatus: string | null;
  newStatus: string;
  interestDelta: number;
  principalDelta: number;
  totalDelta: number;
  paymentDate: string | null;
  receiptNumber: string | null;
  reason: string;
  performedBy: string;
  createdAt: string;
}

export interface CustomerLoanDetail {
  summary: CustomerLoanSummary;
  installments: InstallmentRecord[];
  history: PaymentHistoryRecord[];
}

export interface MonthlyChartPoint {
  month: string;
  label: string;
  interestCollected: number;
  principalRecovered: number;
  totalCollected: number;
  outstandingSnapshot: number;
}

export interface DashboardMetrics {
  totalBorrowers: number;
  totalLoans: number;
  totalOriginalLoanAmount: number;
  totalPrincipalRecovered: number;
  totalOutstandingPrincipal: number;
  totalInterestCollected: number;
  totalAmountCollected: number;
  totalPendingPayments: number;
  overdueInstallments: number;
  paymentsReceivedThisMonth: number;
  paidInstallmentsCount: number;
  unpaidInstallmentsCount: number;
  closedInstallmentsCount: number;
  monthlySeries: MonthlyChartPoint[];
  outstandingByCustomer: Array<{
    name: string;
    accountNumber: string;
    outstanding: number;
    recovered: number;
  }>;
  recentPayments: Array<{
    id: number;
    loanId: number;
    customerName: string;
    accountNumber: string;
    serialNumber: number | null;
    actionType: string;
    totalDelta: number;
    interestDelta: number;
    principalDelta: number;
    paymentDate: string | null;
    receiptNumber: string | null;
    createdAt: string;
  }>;
}

export interface ExcelImportPreviewLoan {
  tempId: string;
  customerName: string;
  mobileNumber: string;
  loanStartDate: string;
  firstInstallmentDate: string;
  originalPrincipal: number;
  interestPerLakh: number;
  principalReductionPerLakh: number;
  tenureMonths: number;
  calculationMethod: CalculationMethod;
  installments: Array<{
    serialNumber: number;
    dueDate: string;
    status: PaymentStatus;
    actualPaidDate: string | null;
    excelReportedBalance: number | null;
    recalculatedClosingBalance: number;
    interestAmount: number;
    principalDeduction: number;
    totalDue: number;
    hasDiscrepancy: boolean;
    discrepancyAmount: number;
  }>;
  paidCount: number;
  notPaidCount: number;
  closedCount: number;
  excelFinalBalance: number | null;
  recalculatedOutstandingPrincipal: number;
  discrepancyCount: number;
  warnings: string[];
}

export interface ExcelImportPreviewResponse {
  filename: string;
  sheetCount: number;
  loans: ExcelImportPreviewLoan[];
  totalDiscrepancies: number;
  parseWarnings: string[];
}

export interface MonthlyReportRow {
  month: string;
  paidCount: number;
  interestCollected: number;
  principalRecovered: number;
  totalCollected: number;
}

export interface DateWiseReportRow {
  date: string;
  customerName: string;
  accountNumber: string;
  serialNumber: number;
  interestAmount: number;
  principalDeduction: number;
  totalAmount: number;
  receiptNumber: string | null;
}

export interface AuthStatus {
  authenticated: boolean;
  needsSetup: boolean;
  envPasscodeConfigured: boolean;
  username: string | null;
}
