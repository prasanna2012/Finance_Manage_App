import React, { useState } from 'react';
import { Lock, ShieldCheck, ArrowRight } from 'lucide-react';
import type { AuthStatus } from '../shared/types.ts';
import { api, setAuthToken } from '../lib/api.ts';

interface AuthGateProps {
  status: AuthStatus;
  onAuthenticated: (username: string) => void;
}

export const AuthGate: React.FC<AuthGateProps> = ({ status, onAuthenticated }) => {
  const [username, setUsername] = useState('admin');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isSetup = status.needsSetup;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (isSetup && password !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }

    setSubmitting(true);
    try {
      const res = isSetup
        ? await api.setupAdmin(username, password)
        : await api.login(username, password);
      setAuthToken(res.token);
      onAuthenticated(res.username);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Authentication failed.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col lg:flex-row">
      {/* Left Brand Panel */}
      <div className="bg-slate-900 text-white px-6 py-10 lg:w-[46%] lg:min-h-screen lg:px-14 lg:py-16 flex flex-col justify-between">
        <div>
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-600 text-white font-display font-bold text-lg">
              ₹
            </div>
            <span className="font-display text-xl font-bold tracking-tight">FinLedger</span>
          </div>

          <div className="mt-10 lg:mt-20 max-w-md">
            <h1 className="font-display text-3xl lg:text-4xl font-bold tracking-tight text-white leading-tight">
              Automated loan accounting with exact balance control.
            </h1>
            <p className="mt-4 text-sm lg:text-base text-slate-300 leading-relaxed">
              Manage borrower schedules, track paid and pending installments, audit imported Excel workbooks, and generate customer PDF statements from a single verified ledger.
            </p>
          </div>
        </div>

        <div className="mt-10 grid grid-cols-3 gap-4 border-t border-slate-800 pt-6 text-xs text-slate-400">
          <div>
            <p className="font-mono text-base font-semibold text-white tabular-nums">₹3,000</p>
            <p className="mt-0.5">Default Interest / Lakh</p>
          </div>
          <div>
            <p className="font-mono text-base font-semibold text-emerald-400 tabular-nums">₹2,500</p>
            <p className="mt-0.5">Principal Reduction</p>
          </div>
          <div>
            <p className="font-mono text-base font-semibold text-white tabular-nums">36 Mos</p>
            <p className="mt-0.5">Auto Schedule</p>
          </div>
        </div>
      </div>

      {/* Right Auth Form */}
      <div className="flex-1 flex items-center justify-center px-6 py-10 lg:px-16">
        <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-7 sm:p-9">
          <div className="flex items-center gap-2.5 text-emerald-700">
            {isSetup ? <ShieldCheck className="h-5 w-5" /> : <Lock className="h-5 w-5" />}
            <span className="text-xs font-semibold tracking-wide">
              {isSetup ? 'First-Run Administrator Setup' : 'Administrator Sign In'}
            </span>
          </div>

          <h2 className="mt-3 font-display text-2xl font-bold text-slate-900">
            {isSetup ? 'Create your admin credentials' : 'Sign in to FinLedger'}
          </h2>
          <p className="mt-1.5 text-sm text-slate-500">
            {isSetup
              ? 'Set a username and password to protect your loan ledger, statements, and financial backups.'
              : status.envPasscodeConfigured
                ? 'Enter the administrator passcode configured for this workspace.'
                : 'Enter your administrator username and password to access customer accounts.'}
          </p>

          {error && (
            <div className="mt-5 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
              {error}
            </div>
          )}

          <form onSubmit={handleSubmit} className="mt-6 space-y-4">
            {!status.envPasscodeConfigured && (
              <div>
                <label htmlFor="admin-username" className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Administrator Username
                </label>
                <input
                  id="admin-username"
                  type="text"
                  required
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  autoComplete="username"
                  className="w-full min-h-[44px] rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20"
                  placeholder="admin"
                />
              </div>
            )}

            <div>
              <label htmlFor="admin-password" className="block text-xs font-semibold text-slate-700 mb-1.5">
                {status.envPasscodeConfigured ? 'Administrator Passcode' : 'Password'}
              </label>
              <input
                id="admin-password"
                type="password"
                required
                minLength={isSetup ? 6 : 1}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete={isSetup ? 'new-password' : 'current-password'}
                className="w-full min-h-[44px] rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20"
                placeholder={isSetup ? 'Minimum 6 characters' : 'Enter password'}
              />
            </div>

            {isSetup && (
              <div>
                <label htmlFor="admin-confirm" className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Confirm Password
                </label>
                <input
                  id="admin-confirm"
                  type="password"
                  required
                  minLength={6}
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  autoComplete="new-password"
                  className="w-full min-h-[44px] rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20"
                  placeholder="Re-enter password"
                />
              </div>
            )}

            <button
              type="submit"
              disabled={submitting}
              className="mt-2 inline-flex w-full min-h-[46px] items-center justify-center gap-2 rounded-xl bg-emerald-600 px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-emerald-700 disabled:opacity-60 cursor-pointer"
            >
              <span>{submitting ? 'Verifying...' : isSetup ? 'Create Admin Account' : 'Sign In'}</span>
              <ArrowRight className="h-4 w-4" />
            </button>
          </form>
        </div>
      </div>
    </div>
  );
};
