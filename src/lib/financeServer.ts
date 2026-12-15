import { schoolFeesPublicKey, secretForReference } from "./paystackAccounts";
import { randomUUID } from "crypto";
import { readFeeItems } from "./feeItems";
import type { SupabaseClient } from "@supabase/supabase-js";
import { PAYMENTS_ENABLED } from "./features";
import { announceNewApplication } from "./admissionAlerts";
import { calculatePaymentStatus, formatCurrency, formatPaymentStatus } from "./schoolFinance";
import { allocateFees, feeBalance, kobo, TERM_NAMES, type FeeInvoice } from "./feeBalances";

/**
 * Server-only finance logic for the canonical schema:
 *   fee_structures -> payment_invoices (per enrollment) -> payment_transactions
 *   admission_forms -> admission_payments / admissions
 * Every write happens here with the service-role client; browsers only read.
 * A database trigger keeps payment_invoices.amount_paid/status in step with
 * payment_transactions rows whose status is 'success'.
 */

/** Reference prefixes keep the payment flows from being replayed against each other. */
export const REF_PREFIX = { fees: "GMF", admission: "GMA", card: "GMC" } as const;

export function newReference(prefix: (typeof REF_PREFIX)[keyof typeof REF_PREFIX]) {
  return `${prefix === "GMC" ? "GMC-CARD" : prefix === "GMF" ? "GMF-SCHOOL" : prefix}-${Date.now()}-${randomUUID().replace(/-/g, "").slice(0, 10).toUpperCase()}`;
}

export function newReceiptNumber() {
  return `REC-${new Date().getFullYear()}-${randomUUID().slice(0, 8).toUpperCase()}`;
}

export async function getCurrentSessionAndTerm(service: SupabaseClient) {
  const { data: settings } = await service.from("app_settings").select("*").limit(1).maybeSingle();
  let sessionId: string | null = (settings as any)?.current_session_id || null;
  let session: { id: string; name: string } | null = null;

  if (sessionId) {
    const { data } = await service.from("academic_sessions").select("id, name").eq("id", sessionId).maybeSingle();
    if (data) session = data as any;
  }
  if (!session && settings?.current_session) {
    const { data } = await service.from("academic_sessions").select("id, name").eq("name", settings.current_session).maybeSingle();
    session = data;
  }
  if (!session) {
    const { data } = await service.from("academic_sessions").select("id, name").eq("status", "active").limit(1).maybeSingle();
    if (data) session = data as any;
  }
  const termCode: string = (settings as any)?.current_term || "term1";
  return { sessionId: session?.id || null, session: session?.name || "", termCode, termName: TERM_NAMES[termCode] || "First Term" };
}

/** The student's fee-lock state, tolerant of enum casing. */
const isLockedValue = (v: unknown) => String(v || "").toLowerCase() === "locked";

async function studentBills(service: SupabaseClient, studentId: string) {
  const { data, error } = await service.from("payment_invoices")
    .select("*, fee_structures(term, academic_sessions(name))")
    .eq("student_id", studentId);
  if (error) throw error;
  return (data || []) as unknown as (FeeInvoice & { student_id: string })[];
}

/**
 * Finds (or creates) the student's invoice for the current term and returns everything the
 * fee pages need. Shapes are kept close to what the pages already read.
 */
export async function buildStudentFinance(service: SupabaseClient, studentId: string) {
  const { data: sData } = await service.from("students").select("*").eq("id", studentId).maybeSingle();
  if (!sData) return null;

  const { sessionId, session, termCode, termName } = await getCurrentSessionAndTerm(service);

  // Enrollment for the current session decides the class the fee applies to.
  let enrollment: any = null;
  if (sessionId) {
    const { data } = await service
      .from("student_enrollments").select("id, class_id")
      .eq("student_id", studentId).eq("academic_session_id", sessionId).eq("status", "active")
      .limit(1).maybeSingle();
    enrollment = data;
  }
  const classId: string | null = enrollment?.class_id || (sData as any).current_class_id || (sData as any).class_id || null;

  let className = "Unassigned";
  if (classId) {
    const { data: c } = await service.from("classes").select("name").eq("id", classId).maybeSingle();
    if (c?.name) className = c.name;
  }

  const student = {
    id: sData.id,
    name: (sData as any).full_name || (sData as any).name || "Student",
    admission_no: (sData as any).admission_no,
    class_id: classId,
    portal_access_status: (sData as any).portal_access_status,
    portal_lock_reason: (sData as any).portal_lock_reason,
    classes: { name: className },
  };

  // Fee schedule for this class / session / term.
  let fee: any = null;
  if (classId && sessionId) {
    const { data } = await service
      .from("fee_structures").select("*")
      .eq("class_id", classId).eq("academic_session_id", sessionId).eq("term", termCode)
      .limit(1).maybeSingle();
    fee = data;
  }
  let expectedFee = Number(fee?.total_amount || 0);

  // Invoice for that schedule; create it on first look.
  let invoice: any = null;
  if (enrollment && fee) {
    const { data } = await service
      .from("payment_invoices").select("*").eq("enrollment_id", enrollment.id).eq("fee_structure_id", fee.id).limit(1).maybeSingle();
    invoice = data;
    expectedFee = Math.max(0, kobo(expectedFee) - kobo(invoice?.discount_amount || 0)) / 100;
    // Do not turn settled credits into excess through a later schedule edit.
    if (invoice && kobo(expectedFee) < kobo(invoice.amount_paid)) expectedFee = Number(invoice.total_amount);

    if (!invoice && expectedFee > 0) {
      const { data: created, error } = await service
        .from("payment_invoices")
        .insert({
          invoice_number: `INV-${session.replace(/\//g, "")}-${termCode.toUpperCase()}-${randomUUID().slice(0, 6).toUpperCase()}`,
          enrollment_id: enrollment.id,
          student_id: studentId,
          fee_structure_id: fee.id,
          total_amount: expectedFee,
          due_date: fee.due_date || null,
        })
        .select().maybeSingle();
      if (created) invoice = created;
      else if (error) {
        // Lost a race with a concurrent request creating the same invoice.
        const { data: again } = await service
          .from("payment_invoices").select("*").eq("enrollment_id", enrollment.id).eq("fee_structure_id", fee.id).limit(1).maybeSingle();
        if (!again) throw error;
        invoice = again;
      }
    }

    // Keep the active invoice consistent when admins edit items or the deadline.
    if (invoice && invoice.status !== "cancelled" &&
        (Number(invoice.total_amount) !== expectedFee || (invoice.due_date || null) !== (fee.due_date || null))) {
      let sync = service
        .from("payment_invoices").update({
          total_amount: expectedFee, due_date: fee.due_date || null,
          status: calculatePaymentStatus(expectedFee, Number(invoice.amount_paid || 0), fee.due_date),
        }).eq("id", invoice.id).eq("amount_paid", invoice.amount_paid);
      // An approval may arrive between the read and this update. Never overwrite
      // its net charge using a reduction read before that approval.
      if (invoice.discount_amount !== undefined) sync = sync.eq("discount_amount", invoice.discount_amount);
      const { data: bumped, error } = await sync.select().maybeSingle();
      if (error) throw error;
      if (!bumped) throw new Error("The invoice changed. Refresh the account and try again.");
      if (bumped) invoice = bumped;
    }
  }

  // Use the trigger-maintained successful totals, including earlier enrollments.
  const summary = feeBalance(await studentBills(service, studentId), session, termCode);
  const { current, open, ...totals } = summary;
  const target = current.find(b => b.row.id === invoice?.id) || current[0] || open.at(-1);
  const prior = open.filter(b => !current.includes(b));
  let paymentRecords: any[] = [];
  if (current.length) {
    const { data: txs, error } = await service
      .from("payment_transactions").select("*").in("invoice_id", current.map(b => b.row.id)).eq("status", "success")
      .order("paid_at", { ascending: false });
    if (error) throw error;
    paymentRecords = (txs || []).map((t: any) => ({ ...t, payment_date: t.paid_at, payment_gateway: t.gateway }));
  }

  const canonical = !target && invoice?.status === "cancelled" ? "cancelled"
    : totals.hasIssuedFees && !open.length ? "paid"
    : calculatePaymentStatus(totals.totalAmount, totals.amountPaid, open[0]?.row.due_date);

  return {
    student, session, termCode, termName, className,
    feeStructure: fee && current.length
      ? { ...fee, fee_items: readFeeItems(fee) }
      : null,
    invoice: target ? { ...target.row, academic_session: target.session, term: target.term } : null,
    ...totals,
    previousBalances: prior.map(b => ({ session: b.session, term: b.term, balance: b.due / 100 })),
    status: formatPaymentStatus(canonical),
    statusCode: canonical,
    paymentRecords,
  };
}

/** Every invoice and successful payment for a student, shaped for the history / receipt / report pages. */
export interface ScratchCardPaymentRecord {
  reference: string;
  session: string;
  term: string;
  amount: number;
  paidAt: string;
}

export async function getStudentHistory(service: SupabaseClient, studentId: string) {
  const { data: sData } = await service.from("students").select("*").eq("id", studentId).maybeSingle();
  const cid = (sData as any)?.current_class_id || (sData as any)?.class_id;
  let className = "Unassigned";
  if (cid) {
    const { data: c } = await service.from("classes").select("name").eq("id", cid).maybeSingle();
    if (c?.name) className = c.name;
  }
  const student = {
    id: studentId,
    name: (sData as any)?.full_name || (sData as any)?.name || "Student",
    admission_no: (sData as any)?.admission_no,
    classes: { name: className },
  };

  const [joinedInvoices, scratchCards] = await Promise.all([
    service.from("payment_invoices")
      .select("*, fee_structures(term, academic_sessions(name)), payment_transactions(*, fee_allocations(excess, legacy_test_confirmed_at, fee_refund_events(status,amount)), fee_payment_resolutions(kind,amount))")
      .eq("student_id", studentId)
      .order("issued_at", { ascending: false }),
    service.from("scratch_card_purchases")
      .select("reference, academic_sessions(name), term_code, amount, updated_at")
      .eq("student_id", studentId)
      .eq("status", "success")
      .order("updated_at", { ascending: false }),
  ]);
  // Keep old receipts readable during the PostgREST schema-cache refresh.
  const invoiceResult = joinedInvoices.error?.code === "PGRST200"
    ? await service.from("payment_invoices")
      .select("*, fee_structures(term, academic_sessions(name)), payment_transactions(*)")
      .eq("student_id", studentId).order("issued_at", { ascending: false })
    : joinedInvoices;
  if (invoiceResult.error) throw invoiceResult.error;
  const rows = invoiceResult.data;

  const one = (v: any) => (Array.isArray(v) ? v[0] : v);
  const invoices: any[] = [];
  const payments: any[] = [];

  for (const row of rows || []) {
    const fee = one((row as any).fee_structures);
    const sessionName = one(fee?.academic_sessions)?.name || "";
    const termName = TERM_NAMES[fee?.term] || fee?.term || "";
    const { fee_structures: _f, payment_transactions: txs, ...inv } = row as any;
    const invoice = { ...inv, academic_session: sessionName, term: termName, created_at: inv.issued_at };

    const mapped = (txs || []).map((t: any) => ({
      ...t,
      fee_payment_resolutions: one(t.fee_allocations)?.legacy_test_confirmed_at ? null : t.fee_payment_resolutions,
      reference: t.payment_reference,
      payment_date: t.paid_at,
      payment_gateway: t.gateway,
      channel: t.gateway === "manual" ? t.gateway_response?.method || "Manual" : t.gateway,
      created_at: t.paid_at,
      payment_invoices: invoice,
      students: student,
    }));
    invoices.push({ ...invoice, payment_records: mapped });
    payments.push(...mapped.filter((t: any) => t.status === "success"));
  }
  // Keep individual allocations on each invoice, but show one receipt per checkout.
  const receipts = new Map<string, any>();
  for (const p of payments) {
    const group = p.gateway_response?.fee_payment;
    const key = group?.reference || p.payment_reference || p.id;
    const existing = receipts.get(key);
    const split = one(p.fee_allocations);
    const resolution = one(p.fee_payment_resolutions);
    const refunded = (split?.fee_refund_events || []).reduce(
      (n: number, e: {status: string; amount: number}) => n + (e.status === "completed" ? kobo(e.amount) : 0),
      resolution?.kind === "refund" ? kobo(resolution.amount) : 0
    );
    const item = {
      excess: split?.excess || 0, refunded: refunded / 100,
      session: p.payment_invoices.academic_session, term: p.payment_invoices.term, amount: p.amount,
    };
    if (existing) {
      existing.allocations.push(item);
      existing.amount = (kobo(existing.amount) + kobo(p.amount)) / 100;
      if (p.payment_reference === key) existing.id = p.id;
    } else {
      receipts.set(key, { ...p, reference: key, receipt_number: group?.receipt || p.receipt_number, allocations: [item] });
    }
  }
  const history = [...receipts.values()].sort((a, b) => String(b.paid_at).localeCompare(String(a.paid_at)));
  if (scratchCards.error) console.error("Could not load scratch card payments:", scratchCards.error.message);
  const scratchCardPayments: ScratchCardPaymentRecord[] | null = scratchCards.error ? null :
    (scratchCards.data || []).map(row => ({
      reference: row.reference,
      session: one(row.academic_sessions)?.name ?? "",
      term: TERM_NAMES[row.term_code] || row.term_code,
      amount: Number(row.amount),
      paidAt: row.updated_at,
    }));
  return { invoices, payments: history, scratchCardPayments };
}

/** Applies the school's fee-lock policy to a student and returns whether the portal is locked. */
export async function evaluatePortalAccess(service: SupabaseClient, studentId: string) {
  // Fee-based auto lock/unlock is off while payments are disabled; admin locks still apply.
  if (!PAYMENTS_ENABLED) return { isLocked: false, reason: null as string | null };

  const { data: policy } = await service.from("portal_access_settings").select("*").limit(1).maybeSingle();
  if (!policy || !policy.restrict_outstanding_fees) return { isLocked: false, reason: null as string | null };

  const fin = await buildStudentFinance(service, studentId);
  if (!fin) return { isLocked: false, reason: null };

  const locked = isLockedValue(fin.student.portal_access_status);

  // Nothing billed yet: never lock on an empty invoice.
  if (fin.outstandingBalance <= 0) {
    const arrearsSettled = fin.statusCode === "paid" && fin.student.portal_lock_reason?.startsWith("Automatic lock:");
    if (policy.auto_unlock_on_full_payment && locked && (fin.totalAmount > 0 || arrearsSettled)) {
      await service.from("students").update({ portal_access_status: "active", portal_lock_reason: null }).eq("id", studentId);
      return { isLocked: false, reason: null };
    }
    return { isLocked: locked && fin.totalAmount <= 0, reason: locked ? fin.student.portal_lock_reason || null : null };
  }

  if (!locked) {
    const reason = `Automatic lock: Outstanding balance of ${formatCurrency(fin.outstandingBalance)} (${fin.status})`;
    await service.from("students").update({ portal_access_status: "locked", portal_lock_reason: reason }).eq("id", studentId);
    return { isLocked: true, reason };
  }
  return { isLocked: true, reason: fin.student.portal_lock_reason || null };
}

/* -------------------------------------------------------------------------- */
/* Paystack                                                                    */
/* -------------------------------------------------------------------------- */

export interface PaystackTransaction {
  requested_amount?: number;
  domain?: string;
  fees?: number;
  status?: string;
  amount?: number;
  currency?: string;
  reference?: string;
  metadata?: Record<string, any> | null;
  paid_at?: string | null;
  customer?: { email?: string };
}

/** Public key from env, else the active Paystack row in payment_gateway_configs. */
export async function getPaystackPublicKey(service: SupabaseClient | null, purpose: "school_fees" | "admissions" = "school_fees"): Promise<string> {
  if (purpose === "school_fees") return schoolFeesPublicKey();
  const fromEnv = process.env.NEXT_PUBLIC_PAYSTACK_PUBLIC_KEY || process.env.PAYSTACK_PUBLIC_KEY || "";
  if (fromEnv) return fromEnv;
  if (!service) return "";
  const { data } = await service.from("payment_gateway_configs").select("public_key").eq("gateway", "paystack").eq("is_active", true).limit(1).maybeSingle();
  return (data as any)?.public_key || "";
}

/** Looks up the gateway status, including attempts that ended without a charge. */
export async function inspectPaystackReference(reference: string): Promise<
  { kind: "transaction"; txn: PaystackTransaction } | { kind: "missing" | "unavailable" }
> {
  const secretKey = secretForReference(reference);
  if (!secretKey) throw new Error("Payment verification is not configured.");

  const res = await fetch(`https://api.paystack.co/transaction/verify/${encodeURIComponent(reference)}`, {
    headers: { Authorization: `Bearer ${secretKey}` },
    cache: "no-store",
    signal: AbortSignal.timeout(8000),
  });
  const json = (await res.json().catch(() => null)) as {
    status?: boolean;
    data?: PaystackTransaction;
    code?: string;
    message?: string;
  } | null;
  const missing = (res.status === 400 || res.status === 404) && json?.status === false &&
    (json.code === "transaction_not_found" ||
      (typeof json.message === "string" && /^transaction reference not found\.?$/i.test(json.message.trim())));
  if (missing) return { kind: "missing" };
  const txn = json?.data;
  if (!res.ok || !json?.status || !txn || txn.reference !== reference) {
    return { kind: "unavailable" };
  }
  return { kind: "transaction", txn };
}

export async function lookupPaystackReference(reference: string): Promise<PaystackTransaction | null> {
  const result = await inspectPaystackReference(reference);
  return result.kind === "transaction" ? result.txn : null;
}

/** Returns only confirmed NGN payments for callers that apply a charge. */
export async function verifyPaystackReference(reference: string): Promise<PaystackTransaction | null> {
  const txn = await lookupPaystackReference(reference);
  return txn?.status === "success" && txn.currency === "NGN" ? txn : null;
}

const meta = (txn: PaystackTransaction, key: string) => {
  const v = (txn.metadata || {})[key];
  return v != null ? String(v) : "";
};

const gatewayResponse = (txn: PaystackTransaction) => ({
  status: txn.status, amount: txn.amount, currency: txn.currency, reference: txn.reference,
});

type FeePayment = {
  studentId: string;
  invoiceId?: string;
  reference: string;
  amount: number;
  gateway: "paystack" | "manual";
  response: Record<string, unknown>;
  verifiedBy?: string;
};

/** Keep one receipt for the payer. Each invoice gets its own share in the same database insert. */
export async function recordFeePayment(service: SupabaseClient, payment: FeePayment) {
  const { studentId, invoiceId, reference, amount, gateway, response, verifiedBy } = payment;
  const conflict = { ok: false as const, status: 409, error: "Payment request conflicts with an existing receipt." };
  async function existingReceipt() {
    const { data: prior, error } = await service.from("payment_transactions")
      .select("invoice_id, amount, receipt_number, verified_by, gateway, status, gateway_response")
      .eq("payment_reference", reference).maybeSingle();
    if (error) throw error;
    if (!prior) return null;
    const details = prior.gateway_response || {};
    const group = details.fee_payment;
    const sameTarget = gateway === "manual" && group ? group.student_id === studentId
      : (group?.invoice_id || prior.invoice_id) === invoiceId;
    if (!sameTarget || (group?.reference && group.reference !== reference) ||
        Number(group?.amount ?? prior.amount) !== amount || prior.gateway !== gateway || prior.status !== "success" ||
        (gateway === "manual" && (prior.verified_by !== verifiedBy || details.method !== response.method ||
          details.notes !== response.notes))) return conflict;
    return { ok: true as const, receipt: prior.receipt_number as string };
  }
  const existing = await existingReceipt();
  if (existing) return existing;

  // Use the checkout invoice's actual period, even when a callback arrives after rollover.
  const invoices = await studentBills(service, studentId);
  const target = invoices.find(row => row.id === invoiceId);
  if (!target || target.status === "cancelled" || target.status === "draft") {
    return { ok: false as const, status: 409, error: "No issued invoice is available for this payment." };
  }
  const fee = Array.isArray(target.fee_structures) ? target.fee_structures[0] : target.fee_structures;
  const session = Array.isArray(fee?.academic_sessions) ? fee.academic_sessions[0] : fee?.academic_sessions;
  if (!session?.name || !fee?.term) throw new Error("Invoice period is missing.");
  const { open } = feeBalance(invoices, session.name, fee.term);
  const { parts, remaining } = allocateFees(open, amount);
  if (remaining > 0) {
    if (gateway === "manual") {
      return { ok: false as const, status: 409, error: "Amount exceeds outstanding fees. Refresh the balance and try again." };
    }
    // Money already collected by Paystack must remain visible for overpayment reconciliation.
    const part = parts.find(p => p.invoice_id === target.id);
    if (part) part.amount = (kobo(part.amount) + remaining) / 100;
    else parts.push({ invoice_id: target.id, amount: remaining / 100 });
  }
  const receipt = newReceiptNumber();
  const paidAt = new Date().toISOString();
  const group = { reference, receipt, amount, student_id: studentId, invoice_id: target.id };
  const rows = parts.map((part, i) => ({
    ...part,
    payment_reference: i ? reference + ":" + (i + 1) : reference,
    receipt_number: i ? receipt + "-" + (i + 1) : receipt,
    gateway, gateway_response: { ...response, fee_payment: group },
    status: "success", paid_at: paidAt, verified_by: verifiedBy || null,
  }));
  // The unique base reference makes the entire batch idempotent across callback/webhook races.
  const { error } = await service.from("payment_transactions").insert(rows.length === 1 ? rows[0] : rows);
  if (error) {
    if (error.code === "23505") return (await existingReceipt()) || conflict;
    throw error;
  }
  return { ok: true as const, receipt };
}

/** Records a verified school-fee payment against an invoice. Safe to call repeatedly for the same reference. */
export async function applySchoolFeePayment(
  service: SupabaseClient,
  txn: PaystackTransaction,
  expected?: { invoiceId?: string; studentId?: string }
) {
  const reference = txn.reference!;
  const { data: checkout, error } = await service.from("school_fee_checkouts")
    .select("student_id,invoice_id,amount_kobo,mode").eq("reference", reference).maybeSingle();
  if (error) throw error;
  const principal = Number(checkout?.amount_kobo);
  const gross = Number(txn.amount);
  const payerFee = gross - principal;
  const matchesInstalment = Number.isSafeInteger(gross) && payerFee >= 0 &&
    (txn.requested_amount == null || txn.requested_amount === principal) &&
    (payerFee === 0 || (txn.fees === payerFee && txn.requested_amount === principal));
  if (!checkout || txn.status !== "success" || txn.currency !== "NGN" ||
      txn.domain !== checkout.mode || !matchesInstalment ||
      (expected?.invoiceId && expected.invoiceId !== checkout.invoice_id) ||
      (expected?.studentId && expected.studentId !== checkout.student_id) ||
      (meta(txn, "student_id") && meta(txn, "student_id") !== checkout.student_id)) {
    return { ok: false as const, status: 422, error: "Payment does not match a saved school-fee checkout." };
  }
  const invoiceId = checkout.invoice_id;
  if (!reference.startsWith(`${REF_PREFIX.fees}-`) || !invoiceId) {
    return { ok: false as const, status: 422, error: "This payment is not a school-fee payment." };
  }
  if (meta(txn, "invoice_id") && meta(txn, "invoice_id") !== invoiceId) {
    return { ok: false as const, status: 422, error: "Payment does not match this invoice." };
  }

  const { data: invoice } = await service.from("payment_invoices").select("id, student_id, status").eq("id", invoiceId).maybeSingle();
  if (!invoice) return { ok: false as const, status: 404, error: "The selected invoice is unavailable." };
  if (invoice.student_id !== checkout.student_id) {
    return { ok: false as const, status: 403, error: "This invoice does not belong to you." };
  }
  if (invoice.status === "cancelled") {
    return { ok: false as const, status: 409, error: "This invoice has been cancelled. Please contact the school." };
  }

  const amount = principal / 100;
  if (!Number.isFinite(amount) || amount <= 0) {
    return { ok: false as const, status: 422, error: "The payment details returned by Paystack are invalid." };
  }

  const result = await recordFeePayment(service, {
    studentId: invoice.student_id, invoiceId, reference, amount, gateway: "paystack", response: { ...gatewayResponse(txn), processing_fee_kobo: txn.fees ?? null, payer_fee_kobo: payerFee },
  });
  if (!result.ok) return result;

  // The DB trigger has updated the invoice totals; read them back and apply the lock policy.
  const fin = await buildStudentFinance(service, invoice.student_id);
  await evaluatePortalAccess(service, invoice.student_id);

  return {
    ok: true as const,
    receipt_number: result.receipt,
    amount_paid: fin?.amountPaid ?? amount,
    outstanding_balance: fin?.outstandingBalance ?? 0,
    status: fin?.status,
  };
}

/* -------------------------------------------------------------------------- */
/* Admissions                                                                  */
/* -------------------------------------------------------------------------- */

/** The admission form currently on sale (active, most recent) with its price. */
export async function getActiveAdmissionForm(service: SupabaseClient) {
  const { sessionId } = await getCurrentSessionAndTerm(service);
  let q = service.from("admission_forms").select("id, name, amount, description, academic_session_id").eq("status", "active").order("created_at", { ascending: false });
  if (sessionId) {
    const { data } = await q.eq("academic_session_id", sessionId).limit(1).maybeSingle();
    if (data) return data as any;
  }
  const { data } = await service.from("admission_forms").select("id, name, amount, description, academic_session_id").eq("status", "active").order("created_at", { ascending: false }).limit(1).maybeSingle();
  return (data as any) || null;
}

/**
 * Marks an admission payment successful after Paystack confirmed the exact form price, and
 * promotes the linked application from "draft" (unpaid) to "submitted".
 */
export async function applyAdmissionPayment(service: SupabaseClient, txn: PaystackTransaction) {
  const reference = txn.reference!;
  if (!reference.startsWith(`${REF_PREFIX.admission}-`)) {
    return { ok: false as const, status: 422, error: "This payment is not an admission payment." };
  }

  const { data: payment } = await service
    .from("admission_payments").select("id, amount, status").eq("payment_reference", reference).maybeSingle();
  if (!payment) return { ok: false as const, status: 404, error: "No application matches this payment." };

  if (Number(txn.amount || 0) !== Math.round(Number(payment.amount) * 100)) {
    return { ok: false as const, status: 422, error: "The amount paid does not match the application fee." };
  }

  if (payment.status !== "success") {
    const { error } = await service
      .from("admission_payments")
      .update({ status: "success", paid_at: new Date().toISOString(), gateway_response: gatewayResponse(txn) })
      .eq("id", payment.id);
    if (error) throw error;
  }

  const { data: admission } = await service
    .from("admissions").select("id, application_number, status").eq("admission_payment_id", payment.id).maybeSingle();
  if (!admission) return { ok: false as const, status: 404, error: "No application matches this payment." };

  if (admission.status === "draft") {
    // Only the call that actually moves draft -> submitted announces it, so a repeated browser
    // callback or webhook for the same payment never alerts the admins twice.
    const { data: moved, error } = await service.from("admissions").update({ status: "submitted" }).eq("id", admission.id).eq("status", "draft").select("id");
    if (error) throw error;
    if (moved?.length) await announceNewApplication(service, admission.id);
  }
  return { ok: true as const, application_number: admission.application_number as string };
}

/* -------------------------------------------------------------------------- */
/* Helpers                                                                     */
/* -------------------------------------------------------------------------- */

/** The students row that belongs to a signed-in student (user_id may hold either the auth id or users.id). */
export async function findStudentForActor(service: SupabaseClient, authId: string, dbUserId?: string) {
  const ids = Array.from(new Set([authId, dbUserId].filter(Boolean))) as string[];
  const { data } = await service.from("students").select("id").in("user_id", ids).limit(1).maybeSingle();
  return data as { id: string } | null;
}

/** Tiny in-memory limiter for public endpoints (per server instance; a speed bump, not a guarantee). */
const hits = new Map<string, number[]>();
export function rateLimited(key: string, max: number, windowMs: number) {
  const now = Date.now();
  const recent = (hits.get(key) || []).filter((t) => now - t < windowMs);
  recent.push(now);
  hits.set(key, recent);
  if (hits.size > 5000) hits.clear();
  return recent.length > max;
}
