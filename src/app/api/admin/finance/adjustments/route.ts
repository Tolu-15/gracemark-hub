import { NextRequest, NextResponse } from "next/server";
import { requireApiActor } from "@/lib/apiAuth";
import { fetchAll } from "@/lib/fetchAll";

export async function GET(req: NextRequest) {
  const auth = await requireApiActor(req, ["admin"]);
  if ("response" in auth) return auth.response;
  const student = req.nextUrl.searchParams.get("student_id");
  if (!student) return NextResponse.json({ error: "Student is required." }, { status: 400 });
  try {
    const rows = await fetchAll((from, to) => auth.actor.service.from("student_fee_adjustments")
      .select("*, payment_invoices!inner(student_id, invoice_number), approver:users!approved_by(email)")
      .eq("payment_invoices.student_id", student).order("created_at", { ascending: false }).order("id").range(from, to));
    return NextResponse.json({ rows });
  } catch {
    return NextResponse.json({ error: "Adjustment history is unavailable. Check that the student fee adjustments migration is applied." }, { status: 503 });
  }
}

export async function POST(req: NextRequest) {
  const auth = await requireApiActor(req, ["admin"]);
  if ("response" in auth) return auth.response;
  const b = await req.json().catch(() => null);
  if (!b || typeof b.invoice_id !== "string" || !/^[\da-f-]{36}$/i.test(b.invoice_id) ||
    typeof b.amount !== "number" || !Number.isFinite(b.amount) || b.amount < 0 || Math.round(b.amount * 100) / 100 !== b.amount ||
    typeof b.previous !== "number" || !Number.isFinite(b.previous) || b.previous < 0 ||
    !["discount", "scholarship"].includes(b.kind) || typeof b.reason !== "string" || b.reason.trim().length < 3 || b.reason.length > 1000) {
    return NextResponse.json({ error: "Choose an invoice, a valid reduction amount and a reason." }, { status: 400 });
  }
  const { error } = await auth.actor.service.rpc("approve_student_fee_adjustment", {
    p_invoice: b.invoice_id, p_previous: b.previous, p_amount: b.amount,
    p_kind: b.kind, p_reason: b.reason.trim(), p_actor: auth.actor.dbUserId,
  });
  if (error) return NextResponse.json({ error: error.code === "P0001" ? error.message : "Could not approve the adjustment. Check that the database migration is applied, then refresh and try again." }, { status: 409 });
  return NextResponse.json({ ok: true });
}
