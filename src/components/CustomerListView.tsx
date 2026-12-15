import React from 'react';
import { ChevronRight, Pencil, Plus, Search, Trash2 } from 'lucide-react';
import type { CustomerLoanSummary } from '../shared/types.ts';
import { formatDate, formatINR } from '../lib/format.ts';

interface CustomerListViewProps {
  loans: CustomerLoanSummary[];
  loading: boolean;
  search: string;
  statusFilter: string;
  onSearchChange: (val: string) => void;
  onStatusFilterChange: (val: string) => void;
  onSelectLoan: (loanId: number) => void;
  onEditLoan: (loan: CustomerLoanSummary) => void;
  onDeleteLoan: (loan: CustomerLoanSummary) => void;
  onAddLoan: () => void;
}

const FILTERS = [
  { id: 'ALL', label: 'All Accounts' },
  { id: 'PAID', label: 'Has Paid' },
  { id: 'NOT_PAID', label: 'Pending' },
  { id: 'CLOSED', label: 'Closed' },
  { id: 'OVERDUE', label: 'Overdue' },
];

export const CustomerListView: React.FC<CustomerListViewProps> = ({
  loans,
  loading,
  search,
  statusFilter,
  onSearchChange,
  onStatusFilterChange,
  onSelectLoan,
  onEditLoan,
  onDeleteLoan,
  onAddLoan,
}) => {
  return (
    <div className="space-y-5">
      {/* Search & Segmented Filters */}
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div className="relative flex-1 max-w-md">
          <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input
            type="search"
            value={search}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="Search customer name, phone, or account..."
            className="w-full min-h-[44px] rounded-xl border border-slate-200 bg-white pl-10 pr-4 text-sm text-slate-900 outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/15"
          />
        </div>

        <div className="flex items-center gap-1 overflow-x-auto rounded-xl bg-slate-200/70 p-1">
          {FILTERS.map((f) => {
            const active = statusFilter === f.id;
            return (
              <button
                key={f.id}
                type="button"
                onClick={() => onStatusFilterChange(f.id)}
                className={`min-h-[36px] rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  active ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {f.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Loading State */}
      {loading ? (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {Array.from({ length: 4 }).map((_, i) => (
            <div key={i} className="h-44 animate-pulse rounded-xl border border-slate-200 bg-white p-5" />
          ))}
        </div>
      ) : loans.length === 0 ? (
        <div className="rounded-2xl border border-slate-200 bg-white px-6 py-12 text-center">
          <h3 className="font-display text-lg font-bold text-slate-900">No matching customer accounts</h3>
          <p className="mt-1.5 text-sm text-slate-500">
            {search || statusFilter !== 'ALL'
              ? 'Try clearing your search query or switching the status filter.'
              : 'Add your first customer to automatically generate their monthly installment schedule.'}
          </p>
          {!search && statusFilter === 'ALL' && (
            <button
              type="button"
              onClick={onAddLoan}
              className="mt-5 inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-emerald-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-emerald-700 cursor-pointer"
            >
              <Plus className="h-4 w-4" />
              <span>Add Customer Loan</span>
            </button>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
          {loans.map((loan) => {
            const statusColor =
              loan.loanStatus === 'SETTLED' || loan.loanStatus === 'COMPLETED'
                ? 'text-emerald-700'
                : loan.loanStatus === 'STOPPED'
                  ? 'text-slate-600'
                  : loan.overdueInstallments > 0
                    ? 'text-red-600'
                    : 'text-slate-700';

            return (
              <article
                key={loan.loanId}
                className="flex flex-col justify-between rounded-xl border border-slate-200 bg-white p-5 transition-colors hover:border-slate-300"
              >
                <div>
                  <div className="flex items-start justify-between gap-3">
                    <button
                      type="button"
                      onClick={() => onSelectLoan(loan.loanId)}
                      className="min-w-0 flex-1 text-left cursor-pointer group"
                    >
                      <h3 className="font-display text-base font-bold text-slate-900 group-hover:text-emerald-700 truncate">
                        {loan.fullName}
                      </h3>
                      <p className="mt-0.5 text-xs text-slate-500 truncate">
                        {loan.accountNumber}
                        {loan.mobileNumber ? ` · ${loan.mobileNumber}` : ''}
                        {' · '}
                        <span className={`font-semibold ${statusColor}`}>
                          {loan.overdueInstallments > 0 && loan.loanStatus === 'ACTIVE'
                            ? `${loan.overdueInstallments} Overdue`
                            : loan.loanStatus}
                        </span>
                      </p>
                    </button>

                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => onEditLoan(loan)}
                        className="flex h-10 w-10 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-900 cursor-pointer"
                        aria-label={`Edit ${loan.fullName}`}
                      >
                        <Pencil className="h-4 w-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => onDeleteLoan(loan)}
                        className="flex h-10 w-10 items-center justify-center rounded-lg text-slate-500 hover:bg-red-50 hover:text-red-600 cursor-pointer"
                        aria-label={`Delete ${loan.fullName}`}
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  </div>

                  {/* Financial Summary Grid */}
                  <div className="mt-4 grid grid-cols-3 gap-3 border-t border-slate-100 pt-4">
                    <div>
                      <p className="text-[11px] text-slate-500">Original</p>
                      <p className="mt-0.5 font-mono text-sm font-semibold text-slate-900 tabular-nums">
                        {formatINR(loan.originalPrincipal)}
                      </p>
                    </div>
                    <div>
                      <p className="text-[11px] text-slate-500">Outstanding</p>
                      <p className="mt-0.5 font-mono text-sm font-semibold text-slate-900 tabular-nums">
                        {formatINR(loan.currentOutstandingPrincipal)}
                      </p>
                    </div>
                    <div>
                      <p className="text-[11px] text-slate-500">Monthly EMI</p>
                      <p className="mt-0.5 font-mono text-sm font-semibold text-emerald-700 tabular-nums">
                        {formatINR(loan.monthlyInstallment)}
                      </p>
                    </div>
                  </div>

                  {/* Progress bar */}
                  <div className="mt-4">
                    <div className="flex items-center justify-between text-xs text-slate-500">
                      <span>
                        {loan.paidInstallments} / {loan.tenureMonths} paid · Interest {formatINR(loan.totalInterestCollected)}
                      </span>
                      <span className="font-mono font-semibold text-slate-700 tabular-nums">
                        {loan.completionPercent}%
                      </span>
                    </div>
                    <div className="mt-1.5 h-2 w-full overflow-hidden rounded-full bg-slate-100">
                      <div
                        className="h-full rounded-full bg-emerald-600 transition-all"
                        style={{ width: `${Math.min(100, loan.completionPercent)}%` }}
                      />
                    </div>
                  </div>
                </div>

                {/* Footer Row */}
                <div className="mt-4 flex items-center justify-between border-t border-slate-100 pt-3.5 text-xs">
                  <span className="text-slate-500">
                    {loan.nextPaymentDate
                      ? `Next due ${formatDate(loan.nextPaymentDate)}`
                      : `Collected ${formatINR(loan.totalAmountReceived)}`}
                  </span>
                  <button
                    type="button"
                    onClick={() => onSelectLoan(loan.loanId)}
                    className="inline-flex min-h-[36px] items-center gap-1 font-semibold text-emerald-700 hover:text-emerald-800 cursor-pointer"
                  >
                    <span>Open Ledger</span>
                    <ChevronRight className="h-4 w-4" />
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
};
