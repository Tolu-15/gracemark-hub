import { NextRequest, NextResponse } from "next/server";
import { requireApiActor } from "@/lib/apiAuth";
import { logAudit } from "@/lib/audit";
import { findStudentForActor, verifyPaystackReference } from "@/lib/financeServer";
import { reconcileCardPurchase } from "@/lib/scratchCards";

const nameOf = (relation: { name: string } | { name: string }[] | null) =>
  (Array.isArray(relation) ? relation[0] : relation)?.name ?? "";

async function getFeeBreakdown(reference: string, amount: number) {
  if (!process.env.PAYSTACK_SECRET_KEY?.trim()) return null;
  const chargedKobo = Math.round(amount * 100);
  const txn = await verifyPaystackReference(reference).catch(() => null);
  if (txn?.amount !== chargedKobo || typeof txn.fees !== "number" ||
      !Number.isSafeInteger(txn.fees) || txn.fees < 0 || txn.fees > chargedKobo) return null;

  return { fee: txn.fees / 100, net: (chargedKobo - txn.fees) / 100 };
}

/** Returns the signed-in student's confirmed receipts or checks a single checkout. */
export async function POST(req: NextRequest) {
  const authorization = await requireApiActor(req, ["student"]);
  if ("response" in authorization) return authorization.response;
  const { actor } = authorization;
  const { service, authId, dbUserId } = actor;

  let reference: string;
  try {
    const body = await req.json();
    reference = typeof body?.reference === "string" ? body.reference.trim() : "";
  } catch {
    return NextResponse.json({ ok: false, error: "Invalid JSON body." }, { status: 400 });
  }

  try {
    const student = await findStudentForActor(service, authId, dbUserId);
    if (!student) return NextResponse.json({ ok: false, error: "Student record not found." }, { status: 404 });

    const purchases = () => service.from("scratch_card_purchases")
      .select("reference, status, amount, term_code, updated_at, academic_sessions(name), students(name)")
      .eq("student_id", student.id);
    const receipt = (order: {
      reference: string; amount: number | string; term_code: string; updated_at: string;
      students: { name: string } | { name: string }[] | null;
      academic_sessions: { name: string } | { name: string }[] | null;
    }) => ({
      reference: order.reference,
      student: nameOf(order.students),
      amount: Number(order.amount),
      term: order.term_code.replace(/^term(\d+)$/i, "Term $1"),
      session: nameOf(order.academic_sessions),
      paidAt: order.updated_at,
    });
    if (!reference) {
      const { data, error } = await purchases().eq("status", "success").order("updated_at", { ascending: false });
      if (error) throw error;
      return NextResponse.json({ ok: true, receipts: (data || []).map(receipt) });
    }

    const getPurchase = async () => {
      const { data, error } = await purchases().eq("reference", reference).maybeSingle();
      if (error) throw error;
      return data;
    };
    const previous = await getPurchase();
    if (!previous) return NextResponse.json({ ok: false, error: "No scratch card order matches this reference." }, { status: 404 });

    let order = previous;
    if ((previous.status === "pending" || previous.status === "failed") && process.env.PAYSTACK_SECRET_KEY?.trim()) {
      await reconcileCardPurchase(service, reference, student.id);
      order = (await getPurchase()) ?? previous;
    }
    if (order.status === "pending") {
      return NextResponse.json({ ok: false, error: "We couldn’t confirm this checkout yet. Check again shortly. If you canceled it and still see this message, ask the school to check the payment reference." }, { status: 422 });
    }
    if (order.status === "failed") {
      return NextResponse.json({ ok: true, status: "closed", session: nameOf(order.academic_sessions), term: order.term_code });
    }

    if (previous.status === "pending" || previous.status === "failed") {
      await logAudit(actor, {
        action: order.status === "duplicate" ? "scratch_card.duplicate_payment" : "scratch_card.purchase",
        entityType: "scratch_card_purchase",
        entityId: reference,
        summary: order.status === "duplicate"
          ? `Scratch card payment ${reference} succeeded but the student already held a card for that term: refund or credit needed`
          : `Scratch card bought online (${reference})`,
        metadata: { student_id: student.id, reference },
      });
    }
    if (order.status !== "success") return NextResponse.json({ ok: true, status: "received" });

    const details = receipt(order);
    const feeBreakdown = await getFeeBreakdown(details.reference, details.amount);
    return NextResponse.json({ ok: true, status: "received", receipt: { ...details, feeBreakdown } });
  } catch (err) {
    console.error("Scratch card verification error:", err);
    return NextResponse.json({ ok: false, error: "Could not load your payment details. Please try again." }, { status: 500 });
  }
}
