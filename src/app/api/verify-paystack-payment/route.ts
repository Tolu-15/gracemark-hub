import { PAYMENTS_ENABLED } from "@/lib/features";
import { NextRequest, NextResponse } from "next/server";
import { requireApiActor } from "@/lib/apiAuth";
import { applySchoolFeePayment, findStudentForActor, verifyPaystackReference } from "@/lib/financeServer";

/** Student confirms a school-fee payment; Paystack (not the browser) decides whether it counts. */
export async function POST(req: NextRequest) {
  if (!PAYMENTS_ENABLED) return NextResponse.json({ error: "Not available." }, { status: 503 });
  const authorization = await requireApiActor(req, ["student"], { allowLockedStudent: true });
  if ("response" in authorization) return authorization.response;
  const { service, authId, dbUserId } = authorization.actor;

  let body: { reference?: string; invoice_id?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }
  const reference = typeof body?.reference === "string" ? body.reference.trim() : "";
  const invoiceId = typeof body?.invoice_id === "string" ? body.invoice_id.trim() : undefined;
  if (!/^GMF-SCHOOL-[A-Za-z0-9.=-]+$/.test(reference) || reference.length > 128) {
    return NextResponse.json({ error: "A valid school-fee payment reference is required." }, { status: 400 });
  }

  try {
    const student = await findStudentForActor(service, authId, dbUserId);
    if (!student) return NextResponse.json({ error: "Student profile not found." }, { status: 403 });

    // A return from hosted checkout can occur after the active invoice changes.
    // Resolve the original invoice from the immutable, student-owned checkout.
    const { data: checkout, error } = await service.from("school_fee_checkouts")
      .select("invoice_id,student_id").eq("reference", reference).eq("student_id", student.id).maybeSingle();
    if (error) throw error;
    if (!checkout || (invoiceId && invoiceId !== checkout.invoice_id)) {
      return NextResponse.json({ error: "This payment does not match your school-fee checkout." }, { status: 404 });
    }
    const txn = await verifyPaystackReference(reference);
    if (!txn) return NextResponse.json({ error: "Paystack could not confirm this payment." }, { status: 422 });

    const result = await applySchoolFeePayment(service, txn, { invoiceId: checkout.invoice_id, studentId: student.id });
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });
    return NextResponse.json({ ...result, verified: true });
  } catch (error: any) {
    console.error("Paystack verification error:", error);
    const notConfigured = /not configured/i.test(error?.message || "");
    return NextResponse.json(
      { error: notConfigured ? error.message : "Payment verification failed." },
      { status: notConfigured ? 503 : 500 }
    );
  }
}
