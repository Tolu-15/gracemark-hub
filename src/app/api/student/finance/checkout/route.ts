import { NextRequest, NextResponse } from "next/server";
import { randomUUID } from "crypto";
import { requireApiActor } from "@/lib/apiAuth";
import { PAYMENTS_ENABLED } from "@/lib/features";
import { buildStudentFinance, findStudentForActor } from "@/lib/financeServer";
import { schoolFeesPublicKey } from "@/lib/paystackAccounts";

export async function POST(req: NextRequest) {
  if (!PAYMENTS_ENABLED) return NextResponse.json({ error: "Payments are disabled." }, { status: 503 });
  const auth = await requireApiActor(req, ["student"], { allowLockedStudent: true });
  if ("response" in auth) return auth.response;
  const { service, authId, dbUserId } = auth.actor;
  const body = await req.json().catch(() => null);
  const amount = body?.amount;
  const amountKobo = Math.round(amount * 100);
  if (typeof amount !== "number" || !Number.isSafeInteger(amountKobo) || amountKobo < 10000 || amountKobo / 100 !== amount) {
    return NextResponse.json({ error: "Enter an instalment of at least ₦100 with at most two decimal places." }, { status: 400 });
  }
  const student = await findStudentForActor(service, authId, dbUserId);
  if (!student) return NextResponse.json({ error: "Student profile unavailable." }, { status: 403 });
  const finance = await buildStudentFinance(service, student.id);
  if (!finance?.invoice || finance.invoice.id !== body.invoiceId || amount > finance.outstandingBalance) {
    return NextResponse.json({ error: "Refresh your invoice and check the outstanding balance." }, { status: 409 });
  }
  const publicKey = schoolFeesPublicKey();
  if (!publicKey) return NextResponse.json({ error: "School-fee checkout is unavailable." }, { status: 503 });
  const reference = "GMF-SCHOOL-" + randomUUID();
  const { error } = await service.from("school_fee_checkouts").insert({
    reference, student_id: student.id, invoice_id: finance.invoice.id,
    amount_kobo: amountKobo, mode: publicKey.startsWith("pk_live_") ? "live" : "test",
  });
  if (error) return NextResponse.json({ error: "Could not start checkout. Please try again." }, { status: 503 });
  return NextResponse.json({ reference, amountKobo, publicKey });
}
