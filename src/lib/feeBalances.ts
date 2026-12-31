export const TERM_NAMES: Record<string, string> = {
  term1: "First Term", term2: "Second Term", term3: "Third Term",
};

type Join<T> = T | T[] | null;
const one = <T>(value: Join<T>) => Array.isArray(value) ? value[0] : value;

export interface FeeInvoice {
  id: string;
  total_amount: number | string;
  amount_paid: number | string;
  status: string;
  due_date?: string | null;
  bill_kind?: "school_fee" | "individual";
  description?: string | null;
  fee_override_amount?: number | string | null;
  fee_structures: Join<{ term: string; class_id?: string; academic_sessions: Join<{ name: string }> }>;
}

export function kobo(amount: number | string) {
  return Math.round(Number(amount) * 100);
}

function period(session: string, term: string) {
  if (!/^\d{4}\/\d{4}$/.test(session) || !/^term[123]$/.test(term)) return null;
  return session + "/" + term;
}

/** The invoice total is always the charge for its own term. Never copy debt into it. */
export function feeBalance<T extends FeeInvoice>(rows: T[], session: string, termCode: string) {
  const through = period(session, termCode);
  const bills = rows.flatMap(row => {
    const fee = one(row.fee_structures);
    if (!fee) return [];
    const name = one(fee.academic_sessions)?.name || "";
    const key = period(name, fee.term);
    if (!through || !key || key > through || !["issued", "overdue", "partially_paid", "paid"].includes(row.status)) return [];
    const total = kobo(row.total_amount);
    const paid = kobo(row.amount_paid);
    // Excess payments are reconciled separately. They are not transferable credit.
    return [{ row, key, classId: fee.class_id, session: name, term: TERM_NAMES[fee.term], total, paid, due: Math.max(0, total - paid) }];
  }).sort((a, b) => a.key.localeCompare(b.key) || a.row.id.localeCompare(b.row.id));

  let broughtForward = 0, current = 0, paid = 0;
  for (const bill of bills) {
    if (bill.key !== through) broughtForward += bill.due;
    else {
      current += bill.total;
      paid += Math.min(bill.total, bill.paid);
    }
  }
  return {
    hasIssuedFees: bills.length > 0,
    balanceBroughtForward: broughtForward / 100,
    currentTermAmount: current / 100,
    totalAmount: (broughtForward + current) / 100,
    amountPaid: paid / 100,
    outstandingBalance: (broughtForward + current - paid) / 100,
    open: bills.filter(bill => bill.due > 0),
    current: bills.filter(bill => bill.key === through),
  };
}

export function studentFeeStatus(summary: ReturnType<typeof feeBalance>) {
  if (!summary.current.length && !summary.open.length) return "NOT BILLED";
  if (summary.outstandingBalance === 0) return "FULLY PAID";
  return summary.amountPaid > 0 ? "PARTIALLY PAID" : "UNPAID";
}

/** Allocate a single payment against the original bills, oldest first. */
export function allocateFees(open: { row: { id: string }; due: number }[], amount: number) {
  let remaining = kobo(amount);
  const parts: { invoice_id: string; amount: number }[] = [];
  for (const bill of open) {
    if (remaining <= 0) break;
    const applied = Math.min(remaining, bill.due);
    parts.push({ invoice_id: bill.row.id, amount: applied / 100 });
    remaining -= applied;
  }
  return { parts, remaining };
}
