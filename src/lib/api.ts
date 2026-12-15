import type {
  AuthStatus,
  CustomerLoanDetail,
  CustomerLoanSummary,
  DashboardMetrics,
  DateWiseReportRow,
  ExcelImportPreviewLoan,
  ExcelImportPreviewResponse,
  MonthlyReportRow,
} from '../shared/types.ts';

// Session token held exclusively in JS memory (never persisted to localStorage/sessionStorage)
let authToken: string | null = null;
let unauthorizedHandler: (() => void) | null = null;

export function setAuthToken(token: string | null): void {
  authToken = token;
}

export function getAuthToken(): string | null {
  return authToken;
}

export function onUnauthorized(handler: () => void): void {
  unauthorizedHandler = handler;
}

async function apiFetch<T>(url: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (authToken) {
    headers.set('Authorization', `Bearer ${authToken}`);
  }
  if (typeof init.body === 'string' && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const res = await fetch(url, { ...init, headers });
  if (res.status === 401 && url !== '/api/auth/login' && url !== '/api/auth/status') {
    authToken = null;
    if (unauthorizedHandler) unauthorizedHandler();
    throw new Error('Session expired. Please sign in again.');
  }

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(typeof data.error === 'string' ? data.error : `Request failed (${res.status})`);
  }
  return data as T;
}

export async function downloadAuthenticatedFile(url: string, fallbackFilename: string): Promise<void> {
  const headers = new Headers();
  if (authToken) {
    headers.set('Authorization', `Bearer ${authToken}`);
  }
  const res = await fetch(url, { headers });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(typeof err.error === 'string' ? err.error : 'Download failed');
  }
  const blob = await res.blob();
  const disposition = res.headers.get('Content-Disposition') || '';
  const match = /filename="([^"]+)"/.exec(disposition);
  const filename = match ? match[1] : fallbackFilename;

  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = objectUrl;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
}

export const api = {
  getAuthStatus: () => apiFetch<AuthStatus>('/api/auth/status'),

  setupAdmin: (username: string, password: string) =>
    apiFetch<{ token: string; username: string }>('/api/auth/setup', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    }),

  login: (username: string, password: string) =>
    apiFetch<{ token: string; username: string }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    }),

  changePassword: (currentPassword: string, newPassword: string) =>
    apiFetch<{ ok: boolean }>('/api/auth/change-password', {
      method: 'POST',
      body: JSON.stringify({ currentPassword, newPassword }),
    }),

  getDashboard: () => apiFetch<DashboardMetrics>('/api/dashboard'),

  listLoans: (params?: { search?: string; status?: string }) => {
    const qs = new URLSearchParams();
    if (params?.search) qs.set('search', params.search);
    if (params?.status && params.status !== 'ALL') qs.set('status', params.status);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return apiFetch<{ loans: CustomerLoanSummary[] }>(`/api/loans${suffix}`);
  },

  getLoan: (loanId: number) => apiFetch<CustomerLoanDetail>(`/api/loans/${loanId}`),

  createLoan: (payload: Record<string, unknown>) =>
    apiFetch<CustomerLoanDetail>('/api/loans', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateLoan: (loanId: number, payload: Record<string, unknown>) =>
    apiFetch<CustomerLoanDetail>(`/api/loans/${loanId}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  deleteLoan: (loanId: number) =>
    apiFetch<{ ok: boolean }>(`/api/loans/${loanId}`, {
      method: 'DELETE',
    }),

  updateInstallment: (loanId: number, installmentId: number, payload: Record<string, unknown>) =>
    apiFetch<CustomerLoanDetail>(`/api/loans/${loanId}/installments/${installmentId}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  getReports: (from?: string, to?: string) => {
    const qs = new URLSearchParams();
    if (from) qs.set('from', from);
    if (to) qs.set('to', to);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return apiFetch<{
      monthly: MonthlyReportRow[];
      dateWise: DateWiseReportRow[];
      customerWise: CustomerLoanSummary[];
    }>(`/api/reports${suffix}`);
  },

  previewExcelImport: async (file: File): Promise<ExcelImportPreviewResponse> => {
    const formData = new FormData();
    formData.append('file', file);
    const headers = new Headers();
    if (authToken) headers.set('Authorization', `Bearer ${authToken}`);
    const res = await fetch('/api/import/excel/preview', {
      method: 'POST',
      headers,
      body: formData,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(typeof data.error === 'string' ? data.error : 'Excel preview failed');
    }
    return data as ExcelImportPreviewResponse;
  },

  commitExcelImport: (loans: ExcelImportPreviewLoan[]) =>
    apiFetch<{ importedCount: number; loanIds: number[] }>('/api/import/excel/commit', {
      method: 'POST',
      body: JSON.stringify({ loans }),
    }),

  restoreBackup: (backupJson: unknown) =>
    apiFetch<{ customersRestored: number; loansRestored: number; installmentsRestored: number }>('/api/restore', {
      method: 'POST',
      body: JSON.stringify(backupJson),
    }),

  downloadCustomerStatementPdf: (loanId: number, accountNumber: string) =>
    downloadAuthenticatedFile(`/api/loans/${loanId}/statement.pdf`, `Statement_${accountNumber}.pdf`),

  downloadReceiptPdf: (loanId: number, installmentId: number, receiptNo: string) =>
    downloadAuthenticatedFile(`/api/loans/${loanId}/installments/${installmentId}/receipt.pdf`, `Receipt_${receiptNo}.pdf`),

  downloadExcelExport: () => downloadAuthenticatedFile('/api/export/excel', 'FinLedger_Loan_Portfolio.xlsx'),

  downloadPortfolioPdf: () => downloadAuthenticatedFile('/api/export/portfolio.pdf', 'FinLedger_Portfolio_Report.pdf'),

  downloadImportTemplate: () => downloadAuthenticatedFile('/api/import/template.xlsx', 'Book1f_Template.xlsx'),

  downloadBackupJson: () =>
    downloadAuthenticatedFile('/api/backup', `finledger-backup-${new Date().toISOString().slice(0, 10)}.json`),
};
