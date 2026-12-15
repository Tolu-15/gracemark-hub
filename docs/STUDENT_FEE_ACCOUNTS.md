# Student fee accounts

Open **Admin → Student Fees & Payment Status**, select a session and term, then click a student's name.

- The list shows current recorded balances for bills through the selected period, not a historical snapshot of the balance on a past date. Class filters refer to the student's current class.
- **Not billed** means there is no issued bill for that period and no earlier outstanding debt. Draft/cancelled bills are excluded. A fully sponsored issued bill counts as fully paid.
- The account panel shows all invoices, reductions, net charges, payments, receipt allocations, printable receipts and adjustment history across all periods. Scratch-card payments do not reduce school fees.
- An administrator approves a fixed naira discount or scholarship for an issued invoice and supplies a reason. The amount replaces the existing reduction. Zero removes it. It is not a cash payment.
- Approval cannot reduce the invoice below money already paid. Refunds and transferable credits remain separate workflows.
- The database locks the invoice during approval, rejects stale adjustments and saves the approving administrator and reason atomically. Browsers cannot call the approval RPC directly or modify adjustment history.
- Invoice refreshes preserve the approved reduction, including after a class fee change.

Database migration: `supabase/migrations/20261214193231_student_fee_adjustments.sql`. Applied to the project configured by this checkout's `.env`. Other deployments must apply it before enabling adjustment approval.

Validation: `npm test`, `tsc --noEmit --incremental false`, targeted ESLint, and `node scripts/test-student-fee-adjustments.cjs <path-to-installed-@electric-sql/pglite>`. The SQL test uses a disposable database; it does not alter real student accounts.
