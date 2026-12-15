# Custom class fees

Admins choose a class, academic session and term, enter their own fee names and amounts, and set an optional payment deadline. New forms contain one blank item. Add and Remove buttons control the item list. Students see the same names, amounts, total and deadline, with earlier unpaid fees shown separately.

The date is the payment deadline for the term's fee schedule. This change does not create separate bills for multiple dates within one term.

## Database update

The local migration is supabase/migrations/20261214132437_custom_fee_items.sql. It adds a fee_items JSONB column and a trigger that validates names and amounts and computes the total. Existing schedules remain readable through their original fee components. Custom schedules use the item list for display.

The canonical total_amount column is generated from three legacy amounts. The trigger puts the custom total into the legacy tuition_amount column and zeros the other two so existing totals and reports remain compatible. This is storage compatibility only and does not label the custom charges as tuition in the updated interface.

The database migration has not been applied to the hosted portal. Apply it to a local or staging copy with the canonical fee_structures schema before testing saves. The new form reports an unavailable database setup if the column is missing. No production deployment or hosted database change was made.

Changes to a current schedule's total and deadline are reflected when the current student invoice is loaded. Successful payments remain recorded. Reductions below an amount already paid leave the existing excess-payment reconciliation process in place.

## Checks

The TypeScript tests cover custom item validation, exact totals, older schedules, class-specific student display, payment dates, earlier balances and edits after a payment. scripts/test-custom-fees-sql.cjs runs the migration in disposable PGlite PostgreSQL and checks repeat application, preserved historical values, totals and invalid inputs. Pass the path of an installed @electric-sql/pglite package when running it.
