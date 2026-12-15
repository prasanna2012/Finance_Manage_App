import fs from 'fs';
import path from 'path';
import { DatabaseSync } from 'node:sqlite';

const DATA_DIR = path.resolve(process.cwd(), 'data');
const DB_PATH = path.join(DATA_DIR, 'finledger.sqlite');

let dbInstance: DatabaseSync | null = null;

export function getDb(): DatabaseSync {
  if (!dbInstance) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    dbInstance = new DatabaseSync(DB_PATH);
    dbInstance.exec('PRAGMA foreign_keys = ON;');
    dbInstance.exec('PRAGMA journal_mode = WAL;');
    initializeSchema(dbInstance);
  }
  return dbInstance;
}

export function initializeSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS admin_users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      password_salt TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS customers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      full_name TEXT NOT NULL,
      mobile_number TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS loans (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
      account_number TEXT NOT NULL UNIQUE,
      loan_start_date TEXT NOT NULL,
      first_installment_date TEXT NOT NULL,
      payment_due_day INTEGER NOT NULL,
      original_principal TEXT NOT NULL,
      interest_per_lakh TEXT NOT NULL DEFAULT '3000.00',
      principal_reduction_per_lakh TEXT NOT NULL DEFAULT '2500.00',
      tenure_months INTEGER NOT NULL DEFAULT 36,
      calculation_method TEXT NOT NULL DEFAULT 'ORIGINAL_PRINCIPAL_FLAT',
      loan_status TEXT NOT NULL DEFAULT 'ACTIVE',
      settlement_amount TEXT,
      settlement_date TEXT,
      closure_notes TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS installments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      loan_id INTEGER NOT NULL REFERENCES loans(id) ON DELETE CASCADE,
      serial_number INTEGER NOT NULL,
      due_date TEXT NOT NULL,
      opening_principal TEXT NOT NULL,
      interest_amount TEXT NOT NULL,
      principal_deduction TEXT NOT NULL,
      total_due TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'NOT_PAID',
      actual_paid_date TEXT,
      closing_principal TEXT NOT NULL,
      closure_type TEXT,
      settlement_amount TEXT,
      receipt_number TEXT,
      notes TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL,
      UNIQUE(loan_id, serial_number)
    );

    CREATE TABLE IF NOT EXISTS payment_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      loan_id INTEGER NOT NULL REFERENCES loans(id) ON DELETE CASCADE,
      installment_id INTEGER REFERENCES installments(id) ON DELETE SET NULL,
      serial_number INTEGER,
      action_type TEXT NOT NULL,
      previous_status TEXT,
      new_status TEXT NOT NULL,
      interest_delta TEXT NOT NULL DEFAULT '0.00',
      principal_delta TEXT NOT NULL DEFAULT '0.00',
      total_delta TEXT NOT NULL DEFAULT '0.00',
      payment_date TEXT,
      receipt_number TEXT,
      reason TEXT NOT NULL DEFAULT '',
      performed_by TEXT NOT NULL DEFAULT 'admin',
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_loans_customer_id ON loans(customer_id);
    CREATE INDEX IF NOT EXISTS idx_installments_loan_id ON installments(loan_id);
    CREATE INDEX IF NOT EXISTS idx_installments_status ON installments(status);
    CREATE INDEX IF NOT EXISTS idx_installments_due_date ON installments(due_date);
    CREATE INDEX IF NOT EXISTS idx_payment_history_loan_id ON payment_history(loan_id);
    CREATE INDEX IF NOT EXISTS idx_payment_history_created_at ON payment_history(created_at);
  `);
}

export function runInTransaction<T>(db: DatabaseSync, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // Ignore rollback error if transaction already closed
    }
    throw err;
  }
}
