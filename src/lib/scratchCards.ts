import { scratchCardSecret, secretForReference } from "@/lib/paystackAccounts";
import { createHash, randomInt } from "crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { ApiActor } from "@/lib/apiAuth";
import { sendCustomEmail } from "@/lib/email";
import { getCardSettings } from "@/lib/systemSettings";
import {
  REF_PREFIX,
  inspectPaystackReference,
  type PaystackTransaction,
} from "@/lib/financeServer";

/**
 * Scratch cards for the Terminal Result (TR). One card = one student + one session + one term,
 * unlimited access for that term, printing included. See docs/SCRATCH_CARD_SPEC.md.
 * Everything here runs with the service-role client; browsers never touch these tables.
 */

// Price, views per card and the online-sales switch are developer settings: see getCardSettings()
// in src/lib/systemSettings.ts (Dev Tools -> App Settings).
/** Minutes after a charged view in which re-opening with the same card is free. 0 = every open counts. */
export const GRACE_MINUTES = 0;
export const MAX_FAILED_PINS = 5;
export const FAILED_PIN_WINDOW_MINUTES = 15;

const DEFAULT_ISSUER_EMAILS = ["toluwanimibabalola2707@gmail.com", "gracemarkacademy@gmail.com"];

/** Admins allowed to issue and revoke cards. Override with SCRATCH_CARD_ISSUER_EMAILS (comma separated). */
export function issuerEmails(): string[] {
  const fromEnv = (process.env.SCRATCH_CARD_ISSUER_EMAILS || "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  return fromEnv.length ? fromEnv : DEFAULT_ISSUER_EMAILS;
}

export const isCardIssuer = (actor: ApiActor) =>
  actor.role === "admin" && Boolean(actor.email) && issuerEmails().includes(actor.email!.toLowerCase());

/* ----------------------------- PINs ------------------------------------- */

// No 0/O/1/I/L so a PIN read off a printed slip can't be mistyped.
const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const randomChars = (n: number) => Array.from({ length: n }, () => ALPHABET[randomInt(ALPHABET.length)]).join("");

/** 12 random characters shown as XXXX-XXXX-XXXX (about 59 bits). */
export function generatePin(): string {
  const raw = randomChars(12);
  return `${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8)}`;
}

export const normalizePin = (pin: string) => String(pin || "").toUpperCase().replace(/[^A-Z0-9]/g, "");

export const hashPin = (pin: string) =>
  createHash("sha256")
    .update(normalizePin(pin) + (process.env.SCRATCH_CARD_PIN_PEPPER || ""))
    .digest("hex");

export const generateSerial = () => `GMC-${randomChars(8)}`;

/* ----------------------------- State ------------------------------------ */

export interface CardState {
  id: string;
  serial: string;
  status: "issued" | "active" | "exhausted" | "revoked";
  source: "online" | "offline" | "complimentary";
  viewsAllowed: number;
  viewsUsed: number;
  viewsLeft: number;
  unlimited: boolean;
}

const toState = (c: any): CardState => ({
  id: c.id,
  serial: c.serial,
  status: c.status === "exhausted" ? "active" : c.status,
  source: c.source,
  viewsAllowed: c.views_allowed,
  viewsUsed: c.views_used,
  viewsLeft: Math.max(0, c.views_allowed - c.views_used),
  unlimited: true,
});

/**
 * Only the newest card controls access for this term. Including revoked cards
 * in the lookup prevents older five-view cards from reactivating after revocation.
 */
export async function getCardState(
  service: SupabaseClient,
  studentId: string,
  sessionId: string,
  termCode: string
): Promise<CardState | null> {
  const { data, error } = await service
    .from("scratch_cards")
    .select("id, serial, status, source, views_allowed, views_used")
    .eq("student_id", studentId)
    .eq("academic_session_id", sessionId)
    .eq("term_code", termCode)
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  return data && data.status !== "revoked" ? toState(data) : null;
}

/** Whether `student` has a published TR for this enrollment + term, and the snapshot if so. */
export async function getPublishedTr(service: SupabaseClient, enrollmentId: string, termCode: string) {
  const { data } = await service
    .from("result_snapshots")
    .select("snapshot_data, published_at")
    .eq("enrollment_id", enrollmentId)
    .eq("term", termCode)
    .eq("report_type", "TR")
    .order("published_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  return data ? { ...(data.snapshot_data as object), publishedAt: data.published_at } : null;
}

/** The student's enrollment for a session name, with the session id the cards are keyed on. */
export async function findEnrollment(service: SupabaseClient, studentId: string, sessionName: string) {
  const { data } = await service
    .from("student_enrollments")
    .select("id, academic_session_id, academic_sessions(name)")
    .eq("student_id", studentId);
  const match = (data || []).find((e: any) => {
    const s = Array.isArray(e.academic_sessions) ? e.academic_sessions[0] : e.academic_sessions;
    return s?.name === sessionName;
  });
  return match ? { enrollmentId: match.id as string, sessionId: match.academic_session_id as string } : null;
}

/* ------------------------------ Views ----------------------------------- */

/** Checks term access without modifying historical counters. Exhausted legacy cards remain valid. */
export async function spendView(service: SupabaseClient, cardId: string) {
  const { data: card, error } = await service.from("scratch_cards")
    .select("id, status, views_used, views_allowed").eq("id", cardId).maybeSingle();
  if (error) throw error;
  if (!card || !["active", "exhausted"].includes(card.status)) return null;
  return { viewsUsed: card.views_used as number, viewsAllowed: card.views_allowed as number };

}

/** True when a charged view on this card by this account happened inside the grace window. */
export async function withinGrace(service: SupabaseClient, cardId: string, viewerAuthId: string) {
  if (GRACE_MINUTES <= 0) return false;
  const since = new Date(Date.now() - GRACE_MINUTES * 60_000).toISOString();
  const { data } = await service
    .from("scratch_card_views")
    .select("id")
    .eq("card_id", cardId)
    .eq("viewer_auth_id", viewerAuthId)
    .gte("created_at", since)
    .limit(1);
  return Boolean(data?.length);
}

/* ----------------------------- Payments --------------------------------- */

/**
 * Online card sales have their own switch (Dev Tools -> App Settings, falling back to the
 * SCRATCH_CARD_ONLINE_ENABLED env flag) so they can run while school-fee payments and the
 * fee-based portal lock (NEXT_PUBLIC_PAYMENTS_ENABLED) stay off. Also needs the Paystack secret key.
 */
export async function onlineCardSalesEnabled(service: SupabaseClient) {
  if (!scratchCardSecret()) return false;
  return (await getCardSettings(service)).onlineEnabled;
}

/** Records the order at today's price. The order keeps that price even if the setting changes later. */
export async function createPurchase(
  service: SupabaseClient,
  p: { studentId: string; sessionId: string; termCode: string }
) {
  const { data: latest, error: lookupError } = await service.from("scratch_card_purchases")
    .select("reference, status")
    .eq("student_id", p.studentId)
    .eq("academic_session_id", p.sessionId)
    .eq("term_code", p.termCode)
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (lookupError) throw lookupError;
  if (latest?.status === "pending") return null;
  if (await getCardState(service, p.studentId, p.sessionId, p.termCode)) return null;

  // Concurrent requests that read the same previous attempt cannot insert two orders.
  const key = createHash("sha256")
    .update(JSON.stringify([p.studentId, p.sessionId, p.termCode, latest?.reference]))
    .digest("hex");
  const reference = `${REF_PREFIX.card}-CARD-${key}`;
  const { price } = await getCardSettings(service);
  const { error } = await service.from("scratch_card_purchases").insert({
    reference,
    student_id: p.studentId,
    academic_session_id: p.sessionId,
    term_code: p.termCode,
    amount: price,
    status: "pending",
  });
  if (error?.code === "23505") return null;
  if (error) throw error;
  return { reference, amount: price };
}

/**
 * Turns a Paystack payment that Paystack itself confirmed into an active card. Safe to call any
 * number of times for the same reference (browser callback, webhook and recovery all do): the
 * purchase row and the unique payment_reference on the card make it idempotent.
 */
export async function applyCardPayment(
  service: SupabaseClient,
  txn: PaystackTransaction,
  expected?: { studentId?: string }
): Promise<{ ok: true; status: string } | { ok: false; status: number; error: string }> {
  if (txn.status !== "success" || txn.currency !== "NGN") {
    return { ok: false, status: 422, error: "This payment has not been confirmed in NGN." };
  }
  const reference = txn.reference || "";
  if (!reference.startsWith(`${REF_PREFIX.card}-`)) {
    return { ok: false, status: 422, error: "This payment is not a scratch card payment." };
  }

  const { data: purchase, error: orderError } = await service.from("scratch_card_purchases").select("*").eq("reference", reference).maybeSingle();
  if (orderError) throw orderError;
  if (!purchase) return { ok: false, status: 404, error: "No scratch card order matches this payment." };
  if (expected?.studentId && purchase.student_id !== expected.studentId) {
    return { ok: false, status: 403, error: "This payment belongs to another student." };
  }
  if (purchase.status === "success" || purchase.status === "duplicate") return { ok: true, status: purchase.status };

  // Paystack must have charged exactly the card price.
  if (Number(txn.amount) !== Math.round(Number(purchase.amount) * 100)) {
    return { ok: false, status: 422, error: "The amount paid does not match the scratch card price." };
  }

  const { viewsAllowed } = await getCardSettings(service);
  const { data: card, error } = await service
    .from("scratch_cards")
    .insert({
      serial: generateSerial(),
      student_id: purchase.student_id,
      academic_session_id: purchase.academic_session_id,
      term_code: purchase.term_code,
      views_allowed: viewsAllowed,
      source: "online",
      status: "active",
      payment_reference: reference,
      amount_paid: purchase.amount,
      activated_at: new Date().toISOString(),
    })
    .select("id")
    .single();

  if (error) {
    // 23505 on payment_reference: a concurrent request (e.g. the webhook) already created the card.
    const { data: existing, error: lookupError } = await service.from("scratch_cards").select("id").eq("payment_reference", reference).maybeSingle();
    if (lookupError) throw lookupError;
    if (existing) {
      await confirmCardPurchase(service, txn, purchase.student_id, existing.id);
      return { ok: true, status: "success" };
    }
    // Otherwise the open-card index fired: the student already holds a card for this term (for
    // example the school issued one while the payment was in flight). Money was taken, so flag it
    // for the admin to refund or credit instead of silently losing it.
    if (error.code === "23505" && error.message.includes("uq_scratch_card_open")) {
      await confirmCardPurchase(service, txn, purchase.student_id, null);
      return { ok: true, status: "duplicate" };
    }
    throw error;
  }

  await confirmCardPurchase(service, txn, purchase.student_id, card.id);
  return { ok: true, status: "success" };
}

async function confirmCardPurchase(
  service: SupabaseClient,
  txn: PaystackTransaction,
  studentId: string,
  cardId: string | null,
) {
  const reference = txn.reference!;
  const { data, error } = await service.from("scratch_card_purchases")
    .update({
      status: cardId ? "success" : "duplicate",
      card_id: cardId,
      updated_at: txn.paid_at || new Date().toISOString(),
    })
    .eq("reference", reference)
    .in("status", ["pending", "failed"])
    .select("term_code, academic_sessions(name)");
  if (error) throw error;
  const purchase = data?.[0];
  if (!purchase) return;

  try {
    const { data: student, error: studentError } = await service.from("students")
      .select("name, guardian_email").eq("id", studentId).maybeSingle();
    if (studentError) throw studentError;
    const email = student?.guardian_email?.trim() || txn.customer?.email?.trim();
    if (!email) return;
    const session = Array.isArray(purchase.academic_sessions) ? purchase.academic_sessions[0] : purchase.academic_sessions;
    const amount = (Number(txn.amount) / 100).toLocaleString("en-NG", { style: "currency", currency: "NGN" });
    const historyUrl = "https://www.gracemarkportal.com.ng/student/scratch-card-payment";
    await sendCustomEmail({
      toEmail: email,
      subject: "GraceMark Academy — Scratch card payment receipt",
      message: [
        "GraceMark Academy received your terminal result scratch card payment.",
        `Student: ${student?.name || ""}`,
        `Term: ${purchase.term_code?.replace(/^term(\d+)$/i, "Term $1")} · ${session?.name || ""}`,
        `Amount paid: ${amount}`,
        `Payment reference: ${reference}`,
        cardId
          ? `View or print the receipt: ${historyUrl}?reference=${encodeURIComponent(reference)}`
          : `View payment history: ${historyUrl}`,
      ].join("\n"),
    });
  } catch (err) {
    console.warn("Scratch card receipt email failed:", reference, err instanceof Error ? err.message : "Unknown error");
  }
}

export function isUnpaidCheckoutStatus(status?: string) {
  return ["abandoned", "failed", "cancelled", "canceled"].includes(status?.trim().toLowerCase() || "");
}

export async function closeUnpaidCardPurchase(
  service: SupabaseClient,
  reference: string,
  studentId?: string,
  createdBefore?: string,
) {
  let order = service.from("scratch_card_purchases")
    .update({ status: "failed", updated_at: new Date().toISOString() })
    .eq("reference", reference)
    .eq("status", "pending")
    .is("card_id", null);
  if (studentId) order = order.eq("student_id", studentId);
  if (createdBefore) order = order.lt("created_at", createdBefore);
  const { data, error } = await order.select("id").maybeSingle();
  if (error) throw error;
  return data?.id ?? null;
}

/** Reconciles a known purchase without interpreting a gateway error as a cancellation. */
export async function reconcileCardPurchase(service: SupabaseClient, reference: string, studentId?: string) {
  try {
    // Compute the cutoff before verifying so a slow lookup cannot expire a new attempt.
    const initializationCutoff = new Date(Date.now() - 120_000).toISOString();
    const result = await inspectPaystackReference(reference);
    if (result.kind === "missing") {
      // Leave time for the initial gateway request to finish before accepting a missing reference.
      await closeUnpaidCardPurchase(service, reference, studentId, initializationCutoff);
    } else if (result.kind === "transaction") {
      if (result.txn.status === "success") {
        await applyCardPayment(service, result.txn, { studentId });
      } else if (isUnpaidCheckoutStatus(result.txn.status)) {
        await closeUnpaidCardPurchase(service, reference, studentId);
      }
    }
  } catch (err) {
    console.warn("Scratch card payment recovery failed:", reference, (err as Error)?.message);
  }
}

export async function recoverPendingPurchases(service: SupabaseClient, studentId: string, sessionId: string, termCode: string) {
  const pending = () => service.from("scratch_card_purchases")
    .select("reference")
    .eq("student_id", studentId)
    .eq("academic_session_id", sessionId)
    .eq("term_code", termCode)
    .eq("status", "pending")
    .order("created_at", { ascending: false });

  const { data, error } = await pending();
  if (error) throw error;
  if (!data?.length) return null;
  if (!secretForReference("GMC-legacy")) return data[0].reference;

  for (let offset = 0; offset < data.length; offset += 10) {
    await Promise.all(data.slice(offset, offset + 10).map(row => reconcileCardPurchase(service, row.reference, studentId)));
  }
  const { data: remaining, error: refreshError } = await pending().limit(1);
  if (refreshError) throw refreshError;
  return remaining?.[0]?.reference ?? null;
}
