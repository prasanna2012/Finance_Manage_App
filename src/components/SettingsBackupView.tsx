import React, { useRef, useState } from 'react';
import { DatabaseBackup, Download, KeyRound, LogOut, Upload } from 'lucide-react';
import { api } from '../lib/api.ts';
import { PWAInstallButton } from './PWAInstallButton.tsx';

interface SettingsBackupViewProps {
  username: string;
  envPasscodeConfigured: boolean;
  onRestored: () => void;
  onLogout: () => void;
  onNotify: (msg: string, tone?: 'success' | 'error') => void;
}

export const SettingsBackupView: React.FC<SettingsBackupViewProps> = ({
  username,
  envPasscodeConfigured,
  onRestored,
  onLogout,
  onNotify,
}) => {
  const restoreInputRef = useRef<HTMLInputElement | null>(null);
  const [restoring, setRestoring] = useState(false);
  const [pendingBackup, setPendingBackup] = useState<unknown | null>(null);
  const [pendingFilename, setPendingFilename] = useState('');

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [changingPassword, setChangingPassword] = useState(false);

  const handleDownloadBackup = async () => {
    try {
      await api.downloadBackupJson();
      onNotify('Complete JSON ledger backup downloaded.');
    } catch (err: unknown) {
      onNotify(err instanceof Error ? err.message : 'Backup download failed.', 'error');
    }
  };

  const handleSelectBackupFile = async (file: File | null) => {
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      if (!parsed || !Array.isArray(parsed.customers) || !Array.isArray(parsed.loans)) {
        throw new Error('Selected JSON is not a valid FinLedger backup.');
      }
      setPendingBackup(parsed);
      setPendingFilename(file.name);
    } catch (err: unknown) {
      onNotify(err instanceof Error ? err.message : 'Invalid backup file.', 'error');
    } finally {
      if (restoreInputRef.current) restoreInputRef.current.value = '';
    }
  };

  const handleConfirmRestore = async () => {
    if (!pendingBackup) return;
    setRestoring(true);
    try {
      const res = await api.restoreBackup(pendingBackup);
      setPendingBackup(null);
      setPendingFilename('');
      onNotify(
        `Restored ${res.customersRestored} customer(s), ${res.loansRestored} loan(s), and ${res.installmentsRestored} installment(s).`,
      );
      onRestored();
    } catch (err: unknown) {
      onNotify(err instanceof Error ? err.message : 'Restore failed.', 'error');
    } finally {
      setRestoring(false);
    }
  };

  const handlePasswordChange = async (e: React.FormEvent) => {
    e.preventDefault();
    if (newPassword !== confirmPassword) {
      onNotify('New passwords do not match.', 'error');
      return;
    }
    setChangingPassword(true);
    try {
      await api.changePassword(currentPassword, newPassword);
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      onNotify('Administrator password updated.');
    } catch (err: unknown) {
      onNotify(err instanceof Error ? err.message : 'Password update failed.', 'error');
    } finally {
      setChangingPassword(false);
    }
  };

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
      {/* Backup & Restore */}
      <section className="rounded-2xl border border-slate-200 bg-white p-6 space-y-5">
        <div className="flex items-start gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-slate-100 text-slate-700 shrink-0">
            <DatabaseBackup className="h-5 w-5" />
          </div>
          <div>
            <h2 className="font-display text-base font-bold text-slate-900">Backup &amp; Restore</h2>
            <p className="mt-0.5 text-xs text-slate-500">
              Export all customer records, installment schedules, and payment correction history as a portable JSON backup, or restore a previous snapshot.
            </p>
          </div>
        </div>

        <div className="flex flex-col gap-3 sm:flex-row">
          <button
            type="button"
            onClick={handleDownloadBackup}
            className="inline-flex flex-1 min-h-[44px] items-center justify-center gap-2 rounded-xl bg-slate-900 px-4 py-2.5 text-xs font-semibold text-white hover:bg-slate-800 cursor-pointer"
          >
            <Download className="h-4 w-4" />
            <span>Download Backup (.json)</span>
          </button>

          <input
            ref={restoreInputRef}
            type="file"
            accept=".json,application/json"
            onChange={(e) => handleSelectBackupFile(e.target.files?.[0] ?? null)}
            className="hidden"
          />
          <button
            type="button"
            onClick={() => restoreInputRef.current?.click()}
            className="inline-flex flex-1 min-h-[44px] items-center justify-center gap-2 rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-xs font-semibold text-slate-800 hover:bg-slate-50 cursor-pointer"
          >
            <Upload className="h-4 w-4 text-emerald-600" />
            <span>Restore from Backup</span>
          </button>
        </div>

        {pendingBackup !== null && (
          <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 space-y-3">
            <p className="text-xs font-semibold text-amber-900">
              Confirm Restore: {pendingFilename}
            </p>
            <p className="text-xs text-amber-800">
              Restoring this backup replaces current customer accounts and recalculates all schedules from the restored records.
            </p>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setPendingBackup(null)}
                className="min-h-[38px] rounded-lg border border-amber-300 bg-white px-3.5 text-xs font-semibold text-amber-900 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={restoring}
                onClick={handleConfirmRestore}
                className="min-h-[38px] rounded-lg bg-amber-700 px-4 text-xs font-semibold text-white hover:bg-amber-800 disabled:opacity-60 cursor-pointer"
              >
                {restoring ? 'Restoring...' : 'Confirm Replace & Restore'}
              </button>
            </div>
          </div>
        )}

        {/* PWA & Session */}
        <div className="border-t border-slate-100 pt-5 flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="text-xs font-semibold text-slate-900">Signed in as {username}</p>
            <p className="text-[11px] text-slate-500">Install FinLedger on your phone or desktop for quick access.</p>
          </div>
          <div className="flex items-center gap-2">
            <PWAInstallButton />
            <button
              type="button"
              onClick={onLogout}
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-red-200 bg-white px-3.5 py-2 text-xs font-semibold text-red-600 hover:bg-red-50 cursor-pointer"
            >
              <LogOut className="h-4 w-4" />
              <span>Sign Out</span>
            </button>
          </div>
        </div>
      </section>

      {/* Admin Security */}
      <section className="rounded-2xl border border-slate-200 bg-white p-6">
        <div className="flex items-start gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-slate-100 text-slate-700 shrink-0">
            <KeyRound className="h-5 w-5" />
          </div>
          <div>
            <h2 className="font-display text-base font-bold text-slate-900">Administrator Security</h2>
            <p className="mt-0.5 text-xs text-slate-500">
              {envPasscodeConfigured
                ? 'This workspace uses the ADMIN_PASSCODE environment secret. Update it in your deployment environment settings.'
                : 'Change the password used to protect this loan management ledger.'}
            </p>
          </div>
        </div>

        {!envPasscodeConfigured && (
          <form onSubmit={handlePasswordChange} className="mt-5 space-y-3.5">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Current Password</label>
              <input
                type="password"
                required
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                className="w-full min-h-[42px] rounded-xl border border-slate-300 px-3.5 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">New Password</label>
              <input
                type="password"
                required
                minLength={6}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                className="w-full min-h-[42px] rounded-xl border border-slate-300 px-3.5 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Confirm New Password</label>
              <input
                type="password"
                required
                minLength={6}
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                className="w-full min-h-[42px] rounded-xl border border-slate-300 px-3.5 text-sm"
              />
            </div>
            <button
              type="submit"
              disabled={changingPassword}
              className="min-h-[44px] rounded-xl bg-emerald-600 px-5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-60 cursor-pointer"
            >
              {changingPassword ? 'Updating...' : 'Update Password'}
            </button>
          </form>
        )}
      </section>
    </div>
  );
};
