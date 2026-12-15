import React, { useMemo, useState } from 'react';
import Decimal from 'decimal.js';
import { X } from 'lucide-react';
import type { CalculationMethod, CustomerLoanSummary } from '../shared/types.ts';
import { addOneMonthIso, formatINR, todayIso } from '../lib/format.ts';

interface LoanFormModalProps {
  initialLoan?: CustomerLoanSummary | null;
  onClose: () => void;
  onSubmit: (payload: Record<string, unknown>) => Promise<void>;
}

export const LoanFormModal: React.FC<LoanFormModalProps> = ({ initialLoan, onClose, onSubmit }) => {
  const defaultStart = initialLoan?.loanStartDate ?? todayIso();
  const defaultFirstInst = initialLoan?.firstInstallmentDate ?? addOneMonthIso(defaultStart);

  const [fullName, setFullName] = useState(initialLoan?.fullName ?? '');
  const [mobileNumber, setMobileNumber] = useState(initialLoan?.mobileNumber ?? '');
  const [loanStartDate, setLoanStartDate] = useState(defaultStart);
  const [firstInstallmentDate, setFirstInstallmentDate] = useState(defaultFirstInst);
  const [paymentDueDay, setPaymentDueDay] = useState(
    String(initialLoan?.paymentDueDay ?? Number(defaultFirstInst.slice(8, 10))),
  );
  const [originalPrincipal, setOriginalPrincipal] = useState(
    String(initialLoan?.originalPrincipal ?? 100000),
  );
  const [interestPerLakh, setInterestPerLakh] = useState(
    String(initialLoan?.interestPerLakh ?? 3000),
  );
  const [principalReductionPerLakh, setPrincipalReductionPerLakh] = useState(
    String(initialLoan?.principalReductionPerLakh ?? 2500),
  );
  const [tenureMonths, setTenureMonths] = useState(String(initialLoan?.tenureMonths ?? 36));
  const [calculationMethod, setCalculationMethod] = useState<CalculationMethod>(
    initialLoan?.calculationMethod ?? 'ORIGINAL_PRINCIPAL_FLAT',
  );
  const [notes, setNotes] = useState(initialLoan?.notes ?? '');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const preview = useMemo(() => {
    try {
      const p = new Decimal(originalPrincipal || 0);
      const ipl = new Decimal(interestPerLakh || 0);
      const prl = new Decimal(principalReductionPerLakh || 0);
      if (p.lte(0)) return { interest: 0, principal: 0, total: 0 };
      const units = p.div(100000);
      const interest = Number(units.mul(ipl).toDecimalPlaces(2).toFixed(2));
      const principal = Number(units.mul(prl).toDecimalPlaces(2).toFixed(2));
      return {
        interest,
        principal,
        total: Number(new Decimal(interest).plus(principal).toFixed(2)),
      };
    } catch {
      return { interest: 0, principal: 0, total: 0 };
    }
  }, [originalPrincipal, interestPerLakh, principalReductionPerLakh]);

  const handleStartDateChange = (nextDate: string) => {
    setLoanStartDate(nextDate);
    if (!initialLoan && nextDate) {
      const nextInst = addOneMonthIso(nextDate);
      setFirstInstallmentDate(nextInst);
      setPaymentDueDay(String(Number(nextInst.slice(8, 10)) || 1));
    }
  };

  const handleFirstInstallmentChange = (nextDate: string) => {
    setFirstInstallmentDate(nextDate);
    if (nextDate && /^\d{4}-\d{2}-\d{2}$/.test(nextDate)) {
      setPaymentDueDay(String(Number(nextDate.slice(8, 10)) || 1));
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      await onSubmit({
        fullName: fullName.trim(),
        mobileNumber: mobileNumber.trim(),
        loanStartDate,
        firstInstallmentDate,
        paymentDueDay: Number(paymentDueDay) || 1,
        originalPrincipal: Number(originalPrincipal),
        interestPerLakh: Number(interestPerLakh),
        principalReductionPerLakh: Number(principalReductionPerLakh),
        tenureMonths: Number(tenureMonths),
        calculationMethod,
        notes: notes.trim(),
      });
      onClose();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to save loan.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/50 backdrop-blur-xs sm:items-center sm:p-4">
      <div className="flex max-h-[92vh] w-full flex-col rounded-t-3xl border border-slate-200 bg-white shadow-2xl sm:max-w-2xl sm:rounded-2xl">
        <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
          <div>
            <h2 className="font-display text-lg font-bold text-slate-900">
              {initialLoan ? 'Edit Customer Loan' : 'New Customer Loan Account'}
            </h2>
            <p className="text-xs text-slate-500">
              Installment schedule and balances are computed dynamically on the server.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="flex h-10 w-10 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 cursor-pointer"
            aria-label="Close dialog"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="overflow-y-auto px-6 py-5 space-y-5">
          {error && (
            <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
              {error}
            </div>
          )}

          {/* Live Calculation Strip */}
          <div className="grid grid-cols-3 gap-3 rounded-xl bg-slate-900 p-4 text-white">
            <div>
              <p className="text-[11px] text-slate-400">Monthly Interest</p>
              <p className="mt-0.5 font-mono text-sm sm:text-base font-semibold tabular-nums">
                {formatINR(preview.interest)}
              </p>
            </div>
            <div>
              <p className="text-[11px] text-slate-400">Principal Deduction</p>
              <p className="mt-0.5 font-mono text-sm sm:text-base font-semibold tabular-nums">
                {formatINR(preview.principal)}
              </p>
            </div>
            <div>
              <p className="text-[11px] text-slate-400">Monthly Installment</p>
              <p className="mt-0.5 font-mono text-sm sm:text-base font-semibold text-emerald-400 tabular-nums">
                {formatINR(preview.total)}
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                Customer Full Name *
              </label>
              <input
                type="text"
                required
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                placeholder="e.g., Suresh Sharma"
                className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3.5 py-2 text-sm text-slate-900 outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                Mobile Number
              </label>
              <input
                type="tel"
                value={mobileNumber}
                onChange={(e) => setMobileNumber(e.target.value)}
                placeholder="e.g., 9876543210"
                className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3.5 py-2 text-sm text-slate-900 outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                Original Principal (₹) *
              </label>
              <input
                type="number"
                required
                min="1"
                step="0.01"
                value={originalPrincipal}
                onChange={(e) => setOriginalPrincipal(e.target.value)}
                className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3.5 py-2 font-mono text-sm text-slate-900 tabular-nums outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                Loan Tenure (Months) *
              </label>
              <input
                type="number"
                required
                min="1"
                max="360"
                value={tenureMonths}
                onChange={(e) => setTenureMonths(e.target.value)}
                className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3.5 py-2 font-mono text-sm text-slate-900 tabular-nums outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                Interest per ₹1,00,000 (₹/mo) *
              </label>
              <input
                type="number"
                required
                min="0"
                step="0.01"
                value={interestPerLakh}
                onChange={(e) => setInterestPerLakh(e.target.value)}
                className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3.5 py-2 font-mono text-sm text-slate-900 tabular-nums outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                Principal Reduction per ₹1,00,000 (₹/mo) *
              </label>
              <input
                type="number"
                required
                min="0"
                step="0.01"
                value={principalReductionPerLakh}
                onChange={(e) => setPrincipalReductionPerLakh(e.target.value)}
                className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3.5 py-2 font-mono text-sm text-slate-900 tabular-nums outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                Loan Start Date *
              </label>
              <input
                type="date"
                required
                value={loanStartDate}
                onChange={(e) => handleStartDateChange(e.target.value)}
                className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3.5 py-2 text-sm text-slate-900 outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                First Installment Date *
              </label>
              <input
                type="date"
                required
                value={firstInstallmentDate}
                onChange={(e) => handleFirstInstallmentChange(e.target.value)}
                className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3.5 py-2 text-sm text-slate-900 outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                Monthly Payment Due Day (1–31) *
              </label>
              <input
                type="number"
                required
                min="1"
                max="31"
                value={paymentDueDay}
                onChange={(e) => setPaymentDueDay(e.target.value)}
                className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3.5 py-2 font-mono text-sm text-slate-900 tabular-nums outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                Calculation Method
              </label>
              <select
                value={calculationMethod}
                onChange={(e) => setCalculationMethod(e.target.value as CalculationMethod)}
                className="w-full min-h-[44px] rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-sm text-slate-900 outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20"
              >
                <option value="ORIGINAL_PRINCIPAL_FLAT">Original Principal (Default Rule)</option>
                <option value="REDUCING_BALANCE">Reducing Balance Interest</option>
              </select>
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1.5">Notes (Optional)</label>
            <input
              type="text"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Guarantor details, reference, or remarks"
              className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3.5 py-2 text-sm text-slate-900 outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20"
            />
          </div>

          <div className="flex flex-col-reverse gap-3 border-t border-slate-200 pt-4 sm:flex-row sm:justify-end">
            <button
              type="button"
              onClick={onClose}
              className="min-h-[44px] rounded-xl border border-slate-300 bg-white px-5 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="min-h-[44px] rounded-xl bg-emerald-600 px-6 py-2.5 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-60 cursor-pointer"
            >
              {submitting ? 'Saving...' : initialLoan ? 'Save & Recalculate' : 'Create Loan & Generate Schedule'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
