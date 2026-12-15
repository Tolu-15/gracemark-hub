import { NextRequest, NextResponse } from "next/server";
import { requireApiActor } from "@/lib/apiAuth";
import { buildStudentFinance, evaluatePortalAccess, recordFeePayment } from "@/lib/financeServer";
import { kobo } from "@/lib/feeBalances";
import { randomUUID } from "crypto";

/** Record a cash or bank payment against the student's outstanding invoices. */
export async function POST(req: NextRequest) {
  const authorization = await requireApiActor(req, ["admin"]);
  if ("response" in authorization) return authorization.response;
  const { service, dbUserId } = authorization.actor;

  const body = await req.json().catch(() => null);
  const studentId = String(body?.student_id || "");
  const amount = Number(body?.amount);
  const method = body?.method || "cash";
  if (!["cash","bank_transfer","pos"].includes(method)) {
    return NextResponse.json({ ok: false, error: "Choose a manual payment method." }, { status: 400 });
  }
  const key = req.headers.get("Idempotency-Key");
  if (key !== null && !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(key)) {
    return NextResponse.json({ ok: false, error: "Invalid payment request identifier." }, { status: 400 });
  }
  if (!studentId || !Number.isFinite(amount) || amount <= 0 || kobo(amount) / 100 !== amount) {
    return NextResponse.json({ ok: false, error: "A student and a positive amount are required." }, { status: 400 });
  }

  try {
    const fin = await buildStudentFinance(service, studentId);
    if (!fin) return NextResponse.json({ ok: false, error: "Student not found." }, { status: 404 });
    const result = await recordFeePayment(service, {
      studentId, invoiceId: fin.invoice?.id,
      reference: `MAN-${key || randomUUID()}`, amount,
      gateway: "manual",
      response: { method, notes: String(body?.notes || "").slice(0, 500) },
      verifiedBy: dbUserId,
    });
    if (!result.ok) return NextResponse.json(result, { status: result.status });

    await evaluatePortalAccess(service, studentId);
    const after = await buildStudentFinance(service, studentId);
    return NextResponse.json({ ok: true, receipt_number: result.receipt, outstanding_balance: after?.outstandingBalance ?? null });
  } catch {
    return NextResponse.json({ ok: false, error: "Could not confirm payment. Refresh and check the ledger before retrying." }, { status: 500 });
  }
}
