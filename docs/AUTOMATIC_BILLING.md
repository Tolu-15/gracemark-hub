# Automatic billing and class collections

## Scope and amounts

The existing enrollment, fee and academic period triggers share a transaction lock. An active enrollment receives one bill for each applicable positive class fee in its session, from the current term onwards. Admission must create an enrollment. A student profile by itself has no class or session. An in-session class transfer retains the first bill for that term. Promotions require a new session enrollment. Draft and cancelled invoices are held for review. No retrospective attendance is inferred.

The overview opens on the current period. Clear shows all periods. Each class uses the class on the fee schedule and counts a student once across selected invoices. Open a class to search or export its roster.

- Billed is the sum of issued invoice totals after approved reductions. Outstanding is the sum of each invoice's remaining balance.
- Fees collected measures credited principal divided by billed principal. The numerator uses invoice balances after applied refunds, capped at the invoice total. Excess and parent charges cannot improve the rate.
- Students who paid counts students with a positive credit divided by billed students with a positive net bill. Fully covered students are shown separately. A dash means there is no denominator.
- Gross and net collections follow cash transactions and completed refunds. They can differ from invoice credits. Amounts use numeric database values and integer kobo in the dashboard.
- Date filters select invoices by issue date. A method filter selects invoices with matching payments in the date range and shows their current balances across methods. Cash flows use event dates. Unbilled counts use current active enrollments and ignore cash filters. A historical roster cannot be reconstructed from active status.
- Fee revisions record before and after values per invoice. Statements use the original debit plus revision deltas. No prior revision history is fabricated. A fee below existing payments plus reductions aborts the edit.

## Release checks

1. Run `sh scripts/test-billing-postgres.sh` at the repository root with Docker. It loads synthetic fixtures into a disposable offline PostgreSQL 17 container, applies the migration twice and races two database sessions. Never load the fixture into a portal database.
2. Before release, verify Supabase migration history against the installed objects. Check `20261215223000_automatic_student_billing.sql` and the three enabled triggers. Where the objects already exist without the version entry, reconcile history after comparing definitions. Avoid replaying an old migration over newer functions.
3. On a private staging copy verify active period and class fees, including future schedules. Count missing bills per enrollment and term, and snapshot existing invoices, payment references, receipts, adjustments and refunds. Confirm scheduled future charges are intentional. Apply `20261216001000_billing_coverage.sql` with the migration owner. It takes locks and runs as a single transaction. Schedule a quiet window and investigate lock timeouts before retrying.
4. Compare the snapshots. Only previously missing eligible bills and their audit rows should be added. Check each class against the roster and compare billed minus credited with outstanding. Verify a restricted account cannot fetch the books. Test an approved fee edit and a promotion with synthetic students only.
5. After review and approval apply the verified migration before deploying the dashboard. Older snapshots remain readable but cannot show coverage. Recheck totals and references after rollout.

## Rollback

A failed transaction rolls back automatically. Revert the application to the prior release if needed. Keep all issued invoices, payment records and audit events. To reverse database behavior use a reviewed forward migration restoring the prior issue and fee trigger functions, grants and fee_books definition from the automatic billing and accounting migrations. Review the enrollment guard and adjustment audit trigger separately. Never delete bills to undo issuance. Resolve incorrect charges through authorized, audited adjustments.
