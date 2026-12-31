import { kobo, TERM_NAMES } from "./feeBalances";
export interface Books {
  verification?: Row[];
  period?: { session_name: string; term_code: string };
  unbilled?: {
    student_id: string;
    session: string;
    class: string;
    term: string;
    reason: string;
  }[];
  billingEvents?: {
    invoice: string;
    action: string;
    actor: string;
    date: string;
    previous: number | null;
    amount: number;
    previous_due: string | null;
    operation?: string;
    description?: string;
    due: string | null;
  }[];
  students: { id: string; name: string; admission: string }[];
  bills: {
    id: string;
    student_id: string;
    invoice_number: string;
    issued_at: string;
    status: string;
    total_amount: number;
    amount_paid: number;
    discount_amount: number;
    bill_kind?: "school_fee" | "individual";
    description?: string | null;
    fee_override_amount?: number | null;
    updated_at?: string;
    due_date?: string | null;
    session: string;
    class: string;
    term: string;
  }[];
  payments: {
    id: string;
    invoice_id: string;
    payment_reference: string;
    receipt_number: string;
    amount: number;
    excess: number | null;
    gateway: string;
    channel?: string;
    status: string;
    paid_at: string;
    verified_by?: string;
    batch?: {
      reference: string;
      receipt: string;
      amount: number;
      student_id: string;
    };
  }[];
  adjustments: {
    invoice_id: string;
    created_at: string;
    amount: number;
    previous_amount: number;
    kind: string;
    approved_by: string;
    reason: string;
  }[];
  refunds: {
    transaction_id: string;
    reference: string;
    method: string;
    status: string;
    actor: string;
    created_at: string;
    amount: number;
    excess: number;
    reason: string;
  }[];
  legacy: {
    transaction_id: string;
    kind: string;
    amount: number;
    note: string;
    recorded_by: string;
    recorded_at: string;
  }[];
  checkouts: {
    reference: string;
    invoice_id: string;
    student_id: string;
    amount_kobo: number;
    created_at: string;
  }[];
}
export type Row = Record<string, string | number>;
export type Filters = {
  Session?: string;
  Term?: string;
  Class?: string;
  Method?: string;
  from?: string;
  to?: string;
  student?: string;
};
export const day = (date: string) =>
  new Date(Date.parse(date) + 3600000).toISOString().slice(0, 10);
const sum = (rows: Row[], key: string) =>
  rows.reduce((s, r) => s + Number(r[key] || 0), 0);
const group = <T>(rows: T[], key: (r: T) => string) => {
  const map = new Map<string, T[]>();
  for (const row of rows) {
    const k = key(row);
    if (!map.has(k)) map.set(k, []);
    map.get(k)!.push(row);
  }
  return map;
};
// Rates use net invoice credits in kobo. Gross receipts include excess and cannot
// serve as the numerator. A student counts once per class across selected terms.
export function collectionProgress(rows: Row[]) {
  const students = [...group(rows, (r) => String(r.student)).values()].map(
    (items) => {
      const Billed = sum(items, "Billed"),
        Paid = sum(items, "Paid");
      return {
        Student: items[0].Student,
        Admission: items[0].Admission,
        Billed,
        Paid,
        Outstanding: Billed - Paid,
        Status: !Billed
          ? "Covered"
          : !Paid
            ? "Unpaid"
            : Paid === Billed
              ? "Fully paid"
              : "Partial",
      };
    },
  );
  const billed = sum(students, "Billed"),
    credited = sum(students, "Paid");
  const liable = students.filter((s) => s.Billed > 0).length;
  const full = students.filter((s) => s.Status === "Fully paid").length;
  const partial = students.filter((s) => s.Status === "Partial").length;
  const payers = full + partial;
  return {
    students,
    billed,
    credited,
    liable,
    full,
    partial,
    payers,
    covered: students.length - liable,
    collectionRate: billed ? (100 * credited) / billed : null,
    participation: liable ? (100 * payers) / liable : null,
  };
}

export function books(data: Books, f: Filters = {}) {
  const students = new Map(data.students.map((s) => [s.id, s]));
  const invoices = new Map(data.bills.map((i) => [i.id, i]));
  const bills: Row[] = [],
    parts: Row[] = [],
    events: Row[] = [],
    adjustments: Row[] = [],
    pending: Row[] = [],
    issues: Row[] = [];
  const byTx = group(data.refunds, (r) => r.transaction_id);
  const legacy = new Map(data.legacy.map((l) => [l.transaction_id, l]));
  const previous = new Map<string, string>();
  const context = (id: string) => {
    const i = invoices.get(id)!;
    const s = students.get(i.student_id)!;
    return {
      Student: s.name,
      Admission: s.admission,
      Class: i.class,
      Term: TERM_NAMES[i.term] || i.term,
      Session: i.session,
      Invoice: i.invoice_number,
      Description: i.description || "School fees",
      student: s.id,
    };
  };
  const auditOnly: Row[] = [];
  const issuedBy = new Map<string, string>();
  const revisions = new Map<string, number>();
  for (const event of data.billingEvents || []) {
    if (!invoices.has(event.invoice)) continue;
    if (event.action === "finance.individual_bill") {
      if (event.operation === "create") { issuedBy.set(event.invoice, event.actor); continue; }
      if (event.operation === "cancel") {
        auditOnly.push({ ...context(event.invoice), Date: event.date, Type: "Bill cancelled",
          Administrator: event.actor, Reason: event.description || "Individual bill cancelled" });
        continue;
      }
    }
    if (event.action === "finance.auto_billing") {
      issuedBy.set(event.invoice, event.actor);
      continue;
    }
    if (!["finance.fee_revision", "finance.fee_override", "finance.individual_bill"].includes(event.action) || event.previous === null)
      continue;
    const delta = kobo(event.amount) - kobo(event.previous);
    revisions.set(event.invoice, (revisions.get(event.invoice) || 0) + delta);
    const info = context(event.invoice);
    adjustments.push({
      ...info,
      Date: event.date,
      Type: event.action === "finance.fee_override" ? "Individual fee override" : event.action === "finance.individual_bill" ? "Individual bill edit" : "Fee revision",
      Reference: info.Invoice,
      Debit: Math.max(0, delta),
      Credit: Math.max(0, -delta),
      Administrator: event.actor,
      Reason:
        event.due !== event.previous_due
          ? "Due date changed from " +
            (event.previous_due || "unset") +
            " to " +
            (event.due || "unset")
          : event.description || (event.action === "finance.fee_override" ? "Individual fee override" : "Fee schedule updated"),
      Status: "approved",
    });
  }
  for (const i of data.bills) {
    if (["draft", "cancelled"].includes(i.status)) continue;
    const Billed = kobo(i.total_amount),
      Paid = Math.min(Billed, kobo(i.amount_paid));
    bills.push({
      ...context(i.id),
      Date: i.issued_at,
      Status: i.status,
      Billed,
      Paid,
      Outstanding: Billed - Paid,
      Debit: Billed + kobo(i.discount_amount) - (revisions.get(i.id) || 0),
      Administrator: issuedBy.get(i.id) || "",
      Type: "Invoice",
      Reference: i.invoice_number,
    });
  }
  for (const a of data.adjustments) {
    const delta = kobo(a.amount) - kobo(a.previous_amount);
    adjustments.push({
      ...context(a.invoice_id),
      Date: a.created_at,
      Type: a.kind,
      Reference: context(a.invoice_id).Invoice,
      Debit: Math.max(0, -delta),
      Credit: Math.max(0, delta),
      Administrator: a.approved_by,
      Reason: a.reason,
      Status: "approved",
    });
  }
  const batches = group(
    data.payments,
    (t) => t.batch?.reference || t.payment_reference,
  );
  const seen = new Set<string>();
  for (const t of data.payments) {
    const i = invoices.get(t.invoice_id)!;
    const Reference = t.batch?.reference || t.payment_reference;
    const success = t.status === "success",
      Received = success ? kobo(t.amount) : 0,
      Excess = kobo(t.excess ?? 0);
    const Original = previous.get(i.id) || "";
    const part: Row = {
      ...context(i.id),
      id: t.id,
      Reference,
      Receipt: t.batch?.receipt || t.receipt_number,
      Allocation: t.payment_reference,
      Date: t.paid_at,
      Method: t.gateway === "manual" ? t.channel || "manual" : t.gateway,
      Source: t.gateway === "manual" ? "Manual" : "Online",
      Status: t.status,
      Received,
      Excess,
      Credit: Received - Excess,
      Administrator: t.verified_by || "",
      ...(success ? {} : { Amount: kobo(t.amount) }),
      Original,
      Type: Excess
        ? "Excess payment"
        : Received && Received < kobo(i.total_amount)
          ? "Instalment"
          : t.gateway === "manual"
            ? "Manual payment"
            : "Online payment",
    };
    if (success) previous.set(i.id, Reference);
    if (seen.has(t.payment_reference))
      issues.push({ ...part, Issue: "Duplicate reference" });
    seen.add(t.payment_reference);
    if (
      !success ||
      t.excess === null ||
      (t.batch && t.batch.student_id !== i.student_id) ||
      ["cancelled", "draft"].includes(i.status)
    )
      issues.push({
        ...part,
        Issue: success ? "Check allocation" : "Unconfirmed transaction",
      });
    const history = [...(byTx.get(t.id) || [])];
    const old = legacy.get(t.id);
    if (old)
      history.unshift({
        transaction_id: t.id,
        reference: "Legacy " + t.id,
        method: "manual",
        status: old.kind === "credit" ? "credited" : "completed",
        actor: old.recorded_by,
        created_at: old.recorded_at,
        amount: old.amount,
        excess: old.amount,
        reason: old.note,
      });
    const refunds: Row[] = [];
    const grouped = group(
      history,
      (e) => e.method + ":" + e.reference.toLowerCase(),
    );
    for (const changes of grouped.values()) {
      for (const e of changes) {
        const completed = e.status === "completed",
          Amount = kobo(e.amount);
        const row = {
          ...part,
          Received: 0,
          Type: e.status === "credited" ? "External credit" : "Refund",
          Date: e.created_at,
          Refund: e.reference,
          Amount,
          Payment: kobo(t.batch?.amount ?? t.amount),
          Refunded: completed ? Amount : 0,
          Debit: completed ? Amount - kobo(e.excess) : 0,
          Credit: 0,
          Excess: kobo(e.excess),
          Status: e.status,
          Reason: e.reason,
          Via:
            e.method === "manual"
              ? "Manual record"
              : completed
                ? "Paystack confirmed"
                : "Paystack",
          Administrator: e.actor,
          Initiated: changes[0].created_at,
          Initiator: changes[0].actor,
          Completed: completed ? e.created_at : "",
          current: e === changes.at(-1) ? 1 : 0,
        };
        events.push(row);
        if (row.current) refunds.push(row);
      }
    }
    const done = refunds.filter((r) =>
      ["completed", "credited"].includes(String(r.Status)),
    );
    let returned = 0;
    for (const r of refunds.sort(
      (a, b) => Date.parse(String(a.Date)) - Date.parse(String(b.Date)),
    )) {
      returned += Number(r.Refunded);
      if (r.Status === "completed")
        r.Scope =
          returned === Received
            ? "Full"
            : returned === Excess
              ? "Excess cleared"
              : "Partial";
    }
    const failed = refunds.at(-1)?.Status === "failed" && returned < Received;
    part.ExcessRefunded = sum(
      refunds.filter((r) => r.Status === "completed"),
      "Excess",
    );
    part.Remaining = Excess - sum(done, "Excess");
    part.Available = Received - sum(done, "Amount");
    part.Returned = sum(done, "Refunded");
    part.Pending = sum(
      refunds.filter((r) => r.Status === "pending"),
      "Amount",
    );
    part.Resolution = part.Pending
      ? "Pending"
      : failed
        ? "Failed"
        : part.Returned
          ? part.Available
            ? "Partial"
            : "Full"
          : "Open";
    if (part.Remaining < 0 || part.Available < 0 || failed)
      issues.push({ ...part, Issue: "Check refund" });
    if (part.Remaining > 0)
      issues.push({ ...part, Issue: "Unresolved excess" });
    parts.push(part);
  }
  for (const [Reference, rows] of batches) {
    const t = rows[0];
    if (
      t.batch &&
      (rows.reduce((s, r) => s + kobo(r.amount), 0) !== kobo(t.batch.amount) ||
        rows.filter((r) => r.payment_reference === Reference).length !== 1)
    )
      issues.push({
        ...context(t.invoice_id),
        Reference,
        Date: t.paid_at,
        Issue: "Batch amount or reference mismatch",
      });
  }
  for (const c of data.checkouts) {
    const rows = batches.get(c.reference) || [];
    const r = {
      ...context(c.invoice_id),
      Reference: c.reference,
      Method: "paystack",
      Source: "Online",
      Date: c.created_at,
      Status: "pending",
      Type: "Checkout",
      Amount: c.amount_kobo,
      Received: 0,
    };
    if (!rows.length) {
      pending.push(r);
      issues.push({ ...r, Issue: "Unconfirmed checkout" });
    } else if (
      rows.reduce((s, t) => s + kobo(t.amount), 0) !== c.amount_kobo ||
      c.student_id !== r.student
    )
      issues.push({ ...r, Issue: "Checkout discrepancy" });
  }
  const refunds = events.filter((r) => r.current);
  const matches = (r: Row) =>
    (!f.student || r.student === f.student) &&
    (["Session", "Term", "Class"] as const).every(
      (k) => !f[k] || r[k] === f[k],
    );
  const within = (r: Row) =>
    (!f.from || day(String(r.Date)) >= f.from) &&
    (!f.to || day(String(r.Date)) <= f.to);
  const filtered = (r: Row) =>
    matches(r) && within(r) && (!f.Method || r.Method === f.Method);
  const selected = parts.filter(filtered);
  const touched = new Set(
    selected.filter((p) => p.Status === "success").map((p) => p.Invoice),
  );
  const credits = group(parts, (r) => String(r.Invoice)),
    reversals = group(refunds, (r) => String(r.Invoice));
  for (const b of bills) {
    const key = String(b.Invoice);
    if (
      sum(credits.get(key) || [], "Credit") -
        sum(reversals.get(key) || [], "Debit") !==
      b.Paid
    )
      issues.push({ ...b, Issue: "Invoice credit mismatch" });
  }
  const issued = bills.filter(
    (b) => matches(b) && (f.Method ? touched.has(b.Invoice) : within(b)),
  );
  const collections: Row[] = [];
  for (const rows of group(selected, (r) => String(r.Reference)).values()) {
    const row = { ...rows[0] };
    for (const key of ["Invoice", "Class", "Session", "Term"])
      row[key] = [...new Set(rows.map((r) => r[key]))].join(", ");
    for (const key of [
      "Received",
      "Credit",
      "Excess",
      "Remaining",
      "Returned",
      "ExcessRefunded",
      "Pending",
      "Available",
    ])
      row[key] = sum(rows, key);
    if (row.Excess) row.Type = "Excess payment";
    if (rows.length > 1) {
      delete row.Allocation;
      delete row.Original;
      delete row.Resolution;
    }
    collections.push(row);
  }
  const history = refunds.filter(filtered);
  const ledger = [
    ...collections,
    ...pending.filter(filtered),
    ...history,
    ...adjustments.filter(filtered),
  ];
  const attention = parts
    .filter(
      (r) => Number(r.Remaining) > 0 || r.Pending || r.Resolution === "Failed",
    )
    .filter(filtered);
  const progress = collectionProgress(issued);
  const classes = [...group(issued, (r) => String(r.Class))]
    .map(([name, rows]) => ({ name, ...collectionProgress(rows) }))
    .sort((a, b) => a.name.localeCompare(b.name, "en", { numeric: true }));
  // Missing bills have neither a payment method nor an issue date. Keep their
  // current-period scope independent of cash-flow filters.
  const coverageAvailable =
    !!data.period &&
    Array.isArray(data.unbilled) &&
    (!f.Session || f.Session === data.period.session_name) &&
    (!f.Term || f.Term === TERM_NAMES[data.period.term_code]);
  const gaps: Row[] = coverageAvailable
    ? (data.unbilled || [])
        .filter((g) => !f.Class || f.Class === g.class)
        .map((g) => {
          const student = students.get(g.student_id);
          return {
            Student: student?.name || "",
            Admission: student?.admission || "",
            Class: g.class,
            Session: g.session,
            Term: TERM_NAMES[g.term],
            Reason: g.reason,
          };
        })
    : [];
  const gross = sum(selected, "Received"),
    returned = sum(history, "Refunded"),
    online = sum(
      selected.filter((r) => r.Source === "Online"),
      "Received",
    );
  // Carry-forward is a live receivable from earlier issued invoices, not a new
  // invoice or a cash-flow metric. Only a single selected period is meaningful.
  const termIndex = Object.values(TERM_NAMES).indexOf(f.Term || "");
  const periodKey = (session: string, term: string) => session + "/" + Object.values(TERM_NAMES).indexOf(term);
  const through = f.Session && termIndex >= 0 ? periodKey(f.Session, f.Term!) : null;
  const currentBills = through ? bills.filter(b => matches(b)) : [];
  // Include current-period unbilled students in the class cohort where available.
  const cohort = new Set(currentBills.map(b => String(b.student)));
  if (coverageAvailable) for (const g of data.unbilled || []) {
    if ((!f.Class || g.class === f.Class) && (!f.student || g.student_id === f.student)) cohort.add(g.student_id);
  }
  const priorBills = through ? bills.filter(b =>
    (!f.student || b.student === f.student) &&
    (!f.Class || cohort.has(String(b.student))) &&
    periodKey(String(b.Session), String(b.Term)) < through
  ) : [];
  const receivables = through ? {
    broughtForward: sum(priorBills, "Outstanding"),
    currentBilled: sum(currentBills, "Billed"),
    currentPaid: sum(currentBills, "Paid"),
    totalPayable: sum(priorBills, "Outstanding") + sum(currentBills, "Billed"),
    outstanding: sum(priorBills, "Outstanding") + sum(currentBills, "Outstanding"),
  } : null;
  const totals: Row = {
    Billed: sum(issued, "Billed"),
    Gross: gross,
    Online: online,
    Manual: gross - online,
    Refunded: returned,
    Net: gross - returned,
    Outstanding: sum(issued, "Outstanding"),
    Pending: sum(
      history.filter((r) => r.Status === "pending"),
      "Amount",
    ),
    Unallocated: sum(selected, "Remaining"),
    "Fully paid": progress.full,
    "Partially paid": progress.partial,
    Unpaid: progress.liable - progress.payers,
  };
  const valid = new Set(bills.map((b) => b.Invoice));
  const entries = [
    ...bills,
    ...adjustments,
    ...parts.filter((r) => r.Status === "success"),
    ...refunds.filter(
      (r) => r.Status === "completed" || r.Status === "credited",
    ),
  ]
    .filter(
      (r) =>
        r.student === f.student &&
        valid.has(r.Invoice) &&
        (!f.Class || r.Class === f.Class),
    )
    .sort((a, b) => Date.parse(String(a.Date)) - Date.parse(String(b.Date)));
  let balance = 0;
  const statement: Row[] = [];
  for (const r of entries) {
    const earlier =
      (f.Session && String(r.Session) < f.Session) ||
      (f.Session &&
        r.Session === f.Session &&
        f.Term &&
        Object.values(TERM_NAMES).indexOf(String(r.Term)) <
          Object.values(TERM_NAMES).indexOf(f.Term));
    const delta = Number(r.Debit || 0) - Number(r.Credit || 0);
    if (earlier || (matches(r) && f.from && day(String(r.Date)) < f.from))
      balance += delta;
  }
  const student = students.get(f.student || "");
  statement.push({
    Student: student?.name || "",
    Admission: student?.admission || "",
    Type: "Opening balance",
    Balance: balance,
  });
  for (const r of entries.filter((r) => matches(r) && within(r))) {
    balance += Number(r.Debit || 0) - Number(r.Credit || 0);
    statement.push({ ...r, Balance: balance });
  }
  return {
    receivables,
    progress,
    classes,
    coverageAvailable,
    gaps,
    selected,
    totals,
    ledger,
    issued,
    history,
    attention,
    issues: issues.filter(filtered),
    statement,
    parts,
    events,
    adjustments,
    audit: [
      ...auditOnly,
      ...bills,
      ...parts,
      ...events,
      ...adjustments,
      ...(data.verification || []),
    ].filter(filtered),
  };
}

export function report(rows: Row[], by: string) {
  return [
    ...group(
      rows.filter((r) => r.Received || r.Refunded),
      (r) => {
        const date = day(String(r.Date));
        if (by === "Daily") return date;
        if (by === "Monthly") return date.slice(0, 7);
        if (by === "Weekly") {
          const d = new Date(date);
          d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
          return d.toISOString().slice(0, 10);
        }
        return by === "Term" ? r.Session + " " + r.Term : String(r[by]);
      },
    ),
  ].map(([Period, items]) => {
    const Gross = sum(items, "Received"),
      Refunded = sum(items, "Refunded");
    return { Period, Gross, Refunded, Net: Gross - Refunded };
  });
}
export const moneyKeys =
  "Received Refunded ExcessRefunded Paid Outstanding Excess Remaining Amount Available Payment Balance Credit Debit Returned Gross Net Billed Pending Online Manual Unallocated".split(
    " ",
  );
export function exportRows(rows: Row[], columns: string[]) {
  return rows.map((row) =>
    columns.map((key) => {
      const value = row[key] ?? "";
      if (typeof value === "number" && moneyKeys.includes(key))
        return value / 100;
      if (typeof value === "string" && /^[\s]*[=+@-]/.test(value))
        return "'" + value;
      return value;
    }),
  );
}
