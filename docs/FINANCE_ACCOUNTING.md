# School fee accounting release guide

Supabase recorded the approved database migration as `20261215210501_fee_accounting`. Do not reapply it to a database with that version. The application release requires separate review and approval.

## Audit and design

The audit used the repository at `072b025`. Verify the installed schema on a staging copy before release. The repository has both legacy SQL scripts and timestamped migrations. The canonical path is the enrollment and fee structure for a class, session and term, then an invoice, then one or more payment transaction rows. Discounts already have an approval function and history. Manual posting already uses an idempotency key. Online checkout stores the student, target invoice, principal and mode before Paystack opens.

The original Payment Records screen fetched a single page of allocations. Its shared resolution widget included card sales and showed resolved cases. The original balance trigger added every successful naira to the invoice. Its excess view inferred excess from the running total and a preceding payment, which missed overpayment on a first receipt. A single resolution per row could not represent partial or pending outcomes. The general admin dashboard also queried invoice totals for a disabled banner. It now links to Financial Overview.

The upgrade keeps the existing fee editor, invoice generation, manual posting, student history, checkout and receipt identifiers. The admin finance pages share one filtered model and table. Existing payments and reports URLs remain valid. The old resolution widget now reads card cases only. A guarded full external credit can still be documented on a fee allocation. Recording external credit does not transfer funds or apply that credit to another invoice.

## Posting and reporting rules

- A successful transaction row stores its share of principal. The parent reference and receipt in `gateway_response.fee_payment` identify a checkout across bills. Combine the shares only after applying academic filters. Never sum the repeated checkout amount. The unique base payment reference protects the original atomic multi-row insert against retries.
- Each successful row gets one immutable `fee_allocations` record. Credit equals principal less the frozen excess. The migration seeds these records in paid-time and ID order against current net invoice charges. This is a reconstruction where no historic split was stored. Compare old fee schedule edits with retained documents before release. The migration aborts on incompatible historic totals or resolutions. It does not update historical transactions or invoices.
- New allocations and refunds serialize on the invoice. A stale manual overpayment fails. Money already received online above the remaining balance becomes excess. The ledger uses integer kobo and the database uses fixed precision naira. Parent-paid charges appear only in the existing payer receipt total. They are excluded from collections and expenses.
- Gross is the sum of successful principal, including excess. Net subtracts completed refunds once. Pending reserves the allocation against further refunds until a matching terminal event. Failed events have no cash impact. Refunds consume the selected allocation's excess first. Only the remainder reverses credit. The refreshed balance uses successful credits less completed reversals. A refund never deletes the receipt.
- Outstanding is the sum of nonnegative unpaid balances for issued bills, including overdue, paid and partly paid statuses. Invoice totals already include approved reductions. Student counts aggregate selected bills per student. Statements reconstruct the original bill before reductions and post changes in discount as separate entries. Opening balance carries earlier sessions and earlier terms in a selected session plus entries before the date filter. Excess is shown separately from debits and credits.
- Dates use Lagos time. Cash reports use posting dates, including the recording date of a completed refund. Weeks begin Monday. Invoice metrics use current balances on bills issued in the range. A method filter instead selects bills with successful payments by that method in range. Historical class and period come from each invoice. The screen and file exports share the same searched, sorted rows and totals across all pages.
- The admin API uses the existing trusted-device and unrestricted administrator checks. Financial RPCs and tables are unavailable to anonymous and authenticated browsers. Only the server can invoke posting functions. The audit trail combines original rows, adjustments, refund transitions and verification entries. Actor identifiers are the existing database user IDs.

## Confirmed portal-only tests

The migration can identify a specific pre-existing resolution that was recorded during a test without any transfer. This requires explicit confirmation and an exact match to the original record. An optional transaction-local `gracemark.confirmed_test_digest` binds the attestation to the original resolution and receipt. The value is kept outside source control. Leave it unset for normal migrations. Unmatched attestations or unexplained differences abort the transaction.

The original resolution stays unchanged. The new allocation stores a confirmation timestamp and the audit trail records the correction. The old duplicate view, refund limit, receipt and accounting snapshot exclude this entry from actual refunds. This never cancels or discounts the underlying successful payment.

## Operator workflow

1. Check **Financial Overview** and set period and class. Open **Transaction Ledger** for the receipt and its allocations. Use **Record manual payment** only for money already received.
2. In **Refunds and Excess Payments**, open **Requires Attention**. Select the exact invoice allocation. Enter proof, reason, amount and status. Manual completion documents an external refund. Paystack lookup uses a numeric refund ID and only accepts the matching school reference, amount, NGN and gateway state. It makes a GET request only. Finish a pending record with the same ID, method and amount. Recheck pending Paystack refunds manually. After a failed refund, use fresh proof for a new attempt.
3. A confirmed excess refund leaves the active queue when all excess is resolved. Refund History retains the outcome and the audit screen retains every transition. The legacy resolution ID is shown where no external refund ID was captured.
4. Use **Payment Reconciliation** to review saved checkouts, missing or inconsistent credits and refund issues. Check school Paystack one page at a time. Page scans are independent of the local filters. Review each discrepancy before using **Verify and recover**. The original verification path checks the saved checkout, account, mode, amount, invoice and owner. A missing checkout or a cancelled invoice requires investigation. Never fabricate a checkout to force recovery. The scan covers the separate school account. Legacy references use the existing reference-specific credential when individually verified.
5. **Financial Reports** includes student statements. Select a student and a session before narrowing to a term. Use **Source** for online versus manual. Export CSV or Excel or print from the filtered table.

## Validation

Run from the project root with locked app dependencies installed.

```sh
npm ci
npm test
npx tsc --noEmit
npm run lint
npm run build
# Equivalent Next.js production check where Turbopack cannot bind a worker port
npm run build -- --webpack
```

Isolated optional test dependencies can be installed outside the app.

```sh
npm install --prefix /tmp/finance-checks @electric-sql/pglite@0.6.3 playwright-core@1.66.0 esbuild@0.28.2
NODE_PATH=/tmp/finance-checks/node_modules node scripts/test-fee-accounting.cjs
NODE_PATH=/tmp/finance-checks/node_modules node scripts/test-finance-ui.js
```

Set `CHROME_BIN` if Chromium is outside `/usr/bin/chromium`. The SQL harness creates a disposable database. Browser fixtures replace auth and network calls. The ₦100 + ₦100 + ₦50 example uses existing receipt rows because the operational checkout minimum is ₦100. The expected gross is ₦250, refunds ₦50, net ₦200 and open excess zero. All three original receipts remain, with a separate refund event.

## Release gates and rollback

1. Review the diff, access policies and receipt samples. Check schema prerequisites from `schema_v2_canonical.sql`, security script 025, audit script 029, profile restrictions 044, follow-up 051, student fee adjustments and school fee checkouts. Confirm the canonical sync trigger is the only invoice balance writer on transaction insert. Do not replay the baseline schema.
2. Use an isolated staging copy with anonymized records and test credentials only. Confirm a restorable backup and capture pre-change counts, references, principal sums, invoice credits and resolution totals. Inspect discrepancies, previously changed bills, unexpected reference collisions and any historic payments outside the canonical tables. Confirm both service and browser privileges.
3. Apply only `supabase/migrations/20261215210501_fee_accounting.sql` once in staging using a transaction-capable SQL runner. It takes write locks while seeding splits and has a five-second lock acquisition timeout. A failed preflight should roll back. Review the cause before retrying. Check PostgREST schema reload, old and new receipt reads, UI flows, actual multi-connection races, API response size and totals at the school's volume.
4. Obtain explicit approval for the application release. Verify the database migration version before deploying. Skip the database step on the already migrated project. Keep the current Paystack webhook URL, secrets, switches and account separation. Compare control totals, monitor webhook retries and check reconciliation. Do not replay actual charges or initiate refunds for validation.
5. For an application regression, revert to the previous reviewed application build while retaining the accounting tables, guards and trigger. Suspend administrative refund edits and do not rely on the older duplicate queue. It cannot represent partial events. For a database regression, pause affected writes, preserve every intervening transaction and event, and issue a reviewed forward correction. Restoring the old gross-only trigger after refunds would re-credit reversed principal. Do not drop history or restore an old backup over new payments.

## Remaining limits

- The books RPC returns one administrator-only snapshot. Pagination is client-side. Check database execution time, response limits and browser memory on staging before release.
- One refund evidence ID maps to one transaction allocation. A single Paystack refund spanning multiple allocations is blocked for manual review. Do not split the same proof into invented IDs. Gateway completion time is when the portal records confirmation. Paystack polling and reconciliation are administrator-driven.
- Verification and webhook delivery were tested with mocks. The staging checks above are still required for PostgREST relationships, real lock contention, gateway response variants and production-sized data.
