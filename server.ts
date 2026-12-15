import 'dotenv/config';
import express from 'express';
import multer from 'multer';
import path from 'path';
import { createServer as createViteServer } from 'vite';
import {
  authenticateAdmin,
  claimFirstAdmin,
  createSessionToken,
  getAdminSetupState,
  requireAdminAuth,
  updateAdminPassword,
  verifySessionToken,
  type AuthedRequest,
} from './src/server/auth.ts';
import { getDb } from './src/server/db.ts';
import {
  exportAllLoansToExcel,
  generateSampleTemplateWorkbook,
  parseExcelWorkbook,
} from './src/server/excelService.ts';
import {
  commitImportedLoans,
  createCustomerLoan,
  deleteLoan,
  exportFullBackup,
  getDashboardMetrics,
  getLoanDetail,
  getReports,
  listAllLoans,
  restoreFullBackup,
  updateCustomerLoan,
  updateInstallmentStatus,
} from './src/server/loanService.ts';
import {
  generateCustomerStatementPdf,
  generatePaymentReceiptPdf,
  generatePortfolioReportPdf,
} from './src/server/pdfService.ts';

const PORT = 3000;
const app = express();

app.use(express.json({ limit: '15mb' }));

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024 },
});

// Initialize SQLite schema on startup
getDb();

// --- AUTH ROUTES ---
app.get('/api/auth/status', (req, res) => {
  const setup = getAdminSetupState();
  const authHeader = req.headers.authorization;
  let session = null;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    session = verifySessionToken(authHeader.slice('Bearer '.length).trim());
  }
  res.json({
    authenticated: Boolean(session),
    needsSetup: setup.needsSetup,
    envPasscodeConfigured: setup.envPasscodeConfigured,
    username: session?.username ?? null,
  });
});

app.post('/api/auth/setup', (req, res) => {
  try {
    const { username, password } = req.body ?? {};
    const admin = claimFirstAdmin(String(username || ''), String(password || ''));
    const token = createSessionToken(admin.username);
    res.status(201).json({ token, username: admin.username });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Setup failed';
    res.status(400).json({ error: message });
  }
});

app.post('/api/auth/login', (req, res) => {
  try {
    const { username, password } = req.body ?? {};
    const admin = authenticateAdmin(String(username || ''), String(password || ''));
    if (!admin) {
      res.status(401).json({ error: 'Invalid administrator credentials.' });
      return;
    }
    const token = createSessionToken(admin.username);
    res.json({ token, username: admin.username });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Login failed';
    res.status(500).json({ error: message });
  }
});

app.post('/api/auth/change-password', requireAdminAuth, (req: AuthedRequest, res) => {
  try {
    const { currentPassword, newPassword } = req.body ?? {};
    updateAdminPassword(req.adminUser!.username, String(currentPassword || ''), String(newPassword || ''));
    res.json({ ok: true });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Unable to update password';
    res.status(400).json({ error: message });
  }
});

// --- PROTECTED LOAN MANAGEMENT API ---
app.get('/api/dashboard', requireAdminAuth, (_req, res) => {
  try {
    res.json(getDashboardMetrics());
  } catch (err: unknown) {
    console.error('Dashboard error:', err);
    res.status(500).json({ error: 'Failed to load dashboard metrics.' });
  }
});

app.get('/api/loans', requireAdminAuth, (req, res) => {
  try {
    const search = typeof req.query.search === 'string' ? req.query.search : undefined;
    const status = typeof req.query.status === 'string' ? req.query.status : undefined;
    res.json({ loans: listAllLoans({ search, status }) });
  } catch (err: unknown) {
    console.error('List loans error:', err);
    res.status(500).json({ error: 'Failed to load loans.' });
  }
});

app.post('/api/loans', requireAdminAuth, (req: AuthedRequest, res) => {
  try {
    const detail = createCustomerLoan(req.body, req.adminUser!.username);
    res.status(201).json(detail);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Failed to create loan.';
    res.status(400).json({ error: message });
  }
});

app.get('/api/loans/:id', requireAdminAuth, (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid loan ID.' });
      return;
    }
    const detail = getLoanDetail(id);
    if (!detail) {
      res.status(404).json({ error: 'Loan account not found.' });
      return;
    }
    res.json(detail);
  } catch (err: unknown) {
    console.error('Get loan error:', err);
    res.status(500).json({ error: 'Failed to fetch loan detail.' });
  }
});

app.put('/api/loans/:id', requireAdminAuth, (req: AuthedRequest, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid loan ID.' });
      return;
    }
    const detail = updateCustomerLoan(id, req.body, req.adminUser!.username);
    res.json(detail);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Failed to update loan.';
    res.status(400).json({ error: message });
  }
});

app.delete('/api/loans/:id', requireAdminAuth, (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid loan ID.' });
      return;
    }
    deleteLoan(id);
    res.json({ ok: true });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Failed to delete loan.';
    res.status(400).json({ error: message });
  }
});

app.patch('/api/loans/:loanId/installments/:installmentId', requireAdminAuth, (req: AuthedRequest, res) => {
  try {
    const loanId = Number(req.params.loanId);
    const installmentId = Number(req.params.installmentId);
    if (!Number.isInteger(loanId) || !Number.isInteger(installmentId)) {
      res.status(400).json({ error: 'Invalid loan or installment ID.' });
      return;
    }
    const detail = updateInstallmentStatus(loanId, installmentId, req.body, req.adminUser!.username);
    res.json(detail);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Failed to update installment status.';
    res.status(400).json({ error: message });
  }
});

// --- PDF STATEMENTS & RECEIPTS ---
app.get('/api/loans/:id/statement.pdf', requireAdminAuth, async (req, res) => {
  try {
    const id = Number(req.params.id);
    const detail = getLoanDetail(id);
    if (!detail) {
      res.status(404).json({ error: 'Loan not found.' });
      return;
    }
    const pdfBuf = await generateCustomerStatementPdf(detail);
    const safeName = detail.summary.fullName.replace(/[^a-zA-Z0-9_-]/g, '_');
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="Statement_${safeName}_${detail.summary.accountNumber}.pdf"`);
    res.send(pdfBuf);
  } catch (err: unknown) {
    console.error('PDF statement error:', err);
    res.status(500).json({ error: 'Failed to generate PDF statement.' });
  }
});

app.get('/api/loans/:loanId/installments/:installmentId/receipt.pdf', requireAdminAuth, async (req, res) => {
  try {
    const loanId = Number(req.params.loanId);
    const installmentId = Number(req.params.installmentId);
    const detail = getLoanDetail(loanId);
    if (!detail) {
      res.status(404).json({ error: 'Loan not found.' });
      return;
    }
    const inst = detail.installments.find((i) => i.id === installmentId);
    if (!inst || (inst.status !== 'PAID' && !(inst.status === 'CLOSED' && inst.closureType === 'SETTLED'))) {
      res.status(400).json({ error: 'Receipt is available only for paid or settled installments.' });
      return;
    }
    const pdfBuf = await generatePaymentReceiptPdf(detail, inst);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="Receipt_${inst.receiptNumber || inst.serialNumber}.pdf"`);
    res.send(pdfBuf);
  } catch (err: unknown) {
    console.error('Receipt PDF error:', err);
    res.status(500).json({ error: 'Failed to generate payment receipt.' });
  }
});

// --- REPORTS & EXPORTS ---
app.get('/api/reports', requireAdminAuth, (req, res) => {
  try {
    const fromDate = typeof req.query.from === 'string' ? req.query.from : undefined;
    const toDate = typeof req.query.to === 'string' ? req.query.to : undefined;
    res.json(getReports({ fromDate, toDate }));
  } catch (err: unknown) {
    console.error('Reports error:', err);
    res.status(500).json({ error: 'Failed to load financial reports.' });
  }
});

app.get('/api/export/excel', requireAdminAuth, async (_req, res) => {
  try {
    const buf = await exportAllLoansToExcel();
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename="FinLedger_Loan_Portfolio.xlsx"');
    res.send(buf);
  } catch (err: unknown) {
    console.error('Excel export error:', err);
    res.status(500).json({ error: 'Failed to export Excel workbook.' });
  }
});

app.get('/api/export/portfolio.pdf', requireAdminAuth, async (_req, res) => {
  try {
    const metrics = getDashboardMetrics();
    const loans = listAllLoans();
    const pdfBuf = await generatePortfolioReportPdf(metrics, loans);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', 'attachment; filename="FinLedger_Portfolio_Report.pdf"');
    res.send(pdfBuf);
  } catch (err: unknown) {
    console.error('Portfolio PDF error:', err);
    res.status(500).json({ error: 'Failed to generate portfolio PDF.' });
  }
});

// --- EXCEL IMPORT ---
app.get('/api/import/template.xlsx', requireAdminAuth, async (_req, res) => {
  try {
    const buf = await generateSampleTemplateWorkbook();
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename="Book1f_Template.xlsx"');
    res.send(buf);
  } catch (err: unknown) {
    console.error('Template error:', err);
    res.status(500).json({ error: 'Failed to generate template.' });
  }
});

app.post('/api/import/excel/preview', requireAdminAuth, upload.single('file'), async (req, res) => {
  try {
    if (!req.file) {
      res.status(400).json({ error: 'Please upload an Excel (.xlsx) file.' });
      return;
    }
    const preview = await parseExcelWorkbook(req.file.buffer, req.file.originalname);
    res.json(preview);
  } catch (err: unknown) {
    console.error('Excel preview error:', err);
    const message = err instanceof Error ? err.message : 'Failed to parse Excel file.';
    res.status(400).json({ error: message });
  }
});

app.post('/api/import/excel/commit', requireAdminAuth, (req: AuthedRequest, res) => {
  try {
    const { loans } = req.body ?? {};
    const result = commitImportedLoans(loans, req.adminUser!.username);
    res.status(201).json(result);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Failed to import loans.';
    res.status(400).json({ error: message });
  }
});

// --- BACKUP & RESTORE ---
app.get('/api/backup', requireAdminAuth, (_req, res) => {
  try {
    const backup = exportFullBackup();
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Content-Disposition', `attachment; filename="finledger-backup-${new Date().toISOString().slice(0, 10)}.json"`);
    res.send(JSON.stringify(backup, null, 2));
  } catch (err: unknown) {
    console.error('Backup error:', err);
    res.status(500).json({ error: 'Failed to export backup.' });
  }
});

app.post('/api/restore', requireAdminAuth, (req, res) => {
  try {
    const result = restoreFullBackup(req.body);
    res.json(result);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Failed to restore backup.';
    res.status(400).json({ error: message });
  }
});

// --- VITE DEV / STATIC SERVING ---
async function startServer() {
  const isProd = process.env.NODE_ENV === 'production';

  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`FinLedger server running at http://0.0.0.0:${PORT}`);
  });
}

startServer();
