import { scratchCardSecret } from "@/lib/paystackAccounts";
import { NextRequest, NextResponse } from "next/server";
import { requireApiActor } from "@/lib/apiAuth";
import { findStudentForActor } from "@/lib/financeServer";
import { isTermCode } from "@/lib/serverContext";
import {
  createPurchase,
  findEnrollment,
  getCardState,
  getPublishedTr,
  onlineCardSalesEnabled,
  recoverPendingPurchases,
} from "@/lib/scratchCards";

/**
 * POST { session, term }
 * Starts an online purchase: records a pending order and initializes Paystack checkout server-side and returns its
 * checkout URL. The card itself is only created after Paystack confirms the payment
 * (browser callback, webhook or recovery), never from this request.
 */
export async function POST(req: NextRequest) {
  const authorization = await requireApiActor(req, ["student"]);
  if ("response" in authorization) return authorization.response;
  const { service, authId, dbUserId, email } = authorization.actor;
  if (!(await onlineCardSalesEnabled(service))) {
    return NextResponse.json(
      { ok: false, error: "Online payment is not available yet. Please buy a card from the school office." },
      { status: 503 }
    );
  }

  let body: { session?: string; term?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: "Invalid JSON body." }, { status: 400 });
  }
  const session = String(body.session || "").trim();
  const term = String(body.term || "").trim();
  if (!session || !isTermCode(term)) return NextResponse.json({ ok: false, error: "Session and term are required." }, { status: 400 });

  try {
    const student = await findStudentForActor(service, authId, dbUserId);
    if (!student) return NextResponse.json({ ok: false, error: "Student record not found." }, { status: 404 });

    const enrollment = await findEnrollment(service, student.id, session);
    if (!enrollment || !(await getPublishedTr(service, enrollment.enrollmentId, term))) {
      return NextResponse.json({ ok: false, error: "The terminal result has not been published yet." }, { status: 409 });
    }

    const pendingReference = await recoverPendingPurchases(service, student.id, enrollment.sessionId, term);
    const existing = await getCardState(service, student.id, enrollment.sessionId, term);
    if (existing && (existing.status === "active" || existing.status === "issued")) {
      return NextResponse.json({ ok: false, hasCard: true, error: "You already have a scratch card for this term." }, { status: 409 });
    }
    if (pendingReference) {
      return NextResponse.json({ ok: false, pendingReference, error: "Online checkout is unavailable for this term right now. Please try again shortly." }, { status: 409 });
    }

    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return NextResponse.json({ ok: false, error: "A valid email is required for Paystack. Please contact the school to update your account email." }, { status: 422 });
    }
    const purchase = await createPurchase(service, { studentId: student.id, sessionId: enrollment.sessionId, termCode: term });
    if (!purchase) {
      return NextResponse.json({ ok: false, error: "A checkout is already opening. Please try again shortly." }, { status: 409 });
    }
    const { reference, amount } = purchase;
    const returnUrl = new URL("/student/scratch-card-payment", req.url);
    const cancelUrl = new URL("/student/result", req.url);
    cancelUrl.searchParams.set("session", session);
    cancelUrl.searchParams.set("term", term);
    const response = await fetch("https://api.paystack.co/transaction/initialize", {
      method: "POST",
      headers: { Authorization: `Bearer ${scratchCardSecret()}`, "Content-Type": "application/json" },
      body: JSON.stringify({ email, amount: Math.round(amount * 100), currency: "NGN", channels:["bank_transfer"], reference,
        callback_url: returnUrl.toString(),
        metadata: { purpose: "scratch_card", student_id: student.id, session, term, cancel_action: cancelUrl.toString() } }),
      cache: "no-store",
      signal: AbortSignal.timeout(20000),
    });
    const checkout = await response.json().catch(() => null);
    if (!response.ok || !checkout?.status || !checkout.data?.authorization_url) {
      console.error("Scratch card Paystack initialization failed:", checkout?.message || response.status);
      if (response.status >= 400 && response.status < 500 && checkout?.status === false) {
        await service.from("scratch_card_purchases").update({ status: "failed", updated_at: new Date().toISOString() })
          .eq("reference", reference).eq("status", "pending").throwOnError();
      }
      return NextResponse.json({ ok: false, error: "Paystack could not start checkout. Please try again or contact the school." }, { status: 502 });
    }
    const checkoutUrl = new URL(checkout.data.authorization_url);
    if (checkoutUrl.protocol !== "https:" || checkoutUrl.hostname !== "checkout.paystack.com") throw new Error("Invalid checkout URL");
    return NextResponse.json({ ok: true, reference, authorizationUrl: checkoutUrl.toString() });

  } catch (err: any) {
    console.error("Scratch card start error:", err);
    return NextResponse.json({ ok: false, error: "Could not start the payment. Please try again." }, { status: 500 });
  }
}
