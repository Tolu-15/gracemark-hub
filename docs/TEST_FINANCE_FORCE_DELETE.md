# Test finance force deletion (draft)

This is a developer-only action on the Fees screen for the exact class names ZZ Class and ZZ Test Class. It accepts only one server-configured designated student UUID. Other students and non-sandbox classes are protected, including active enrollments without invoices.

## Before deployment

1. Confirm the designated student's UUID and class in the hosted database. Set FINANCE_SANDBOX_STUDENT_ID in the server deployment environment (never NEXT_PUBLIC).
2. Review the canonical database foreign keys and privileges; apply supabase/test_finance_force_delete.sql to a staging copy first. This is a manual SQL script, not an applied migration. Convert it to a tracked migration after staging validation.
3. Verify the developer-only button, API access and database grants; a non-developer must not be able to call the RPC.
4. Test no invoices, unpaid, partially paid, fully paid, refund, live and test checkouts, mixed-student class, cross-term split receipts, concurrent webhooks and billing triggers. Test new fee creation after deletion. Confirm old invoices do not affect balance brought forward.
5. Confirm the archival table is accessible only to authorized backend reconciliation operators, and that a late successful Paystack payment is reconciled manually against the archived checkout. The current callback rejects deleted checkouts; it does not refund, automatically reconcile a late successful charge, or recreate a deleted invoice.

## Limitations

The script archives known canonical fee structures, invoices, payment transactions, allocations, resolutions, refund events, adjustments, and checkout references before deleting in one transaction. It rejects unexpected foreign keys and split receipts across schedules, so no partial deletion occurs. The gateway itself is untouched. Shared regular-class fee structures and standalone individual billing reset are not implemented. Student-side refresh requires the normal page reload. No production database changes have been applied or runtime tests executed.
