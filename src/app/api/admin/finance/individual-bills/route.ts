import { NextRequest, NextResponse } from "next/server";
import { requireApiActor } from "@/lib/apiAuth";
import { parseBillCommand } from "@/lib/individualBills";

export async function GET(req: NextRequest) {
  const auth = await requireApiActor(req, ["admin"]);
  if ("response" in auth) return auth.response;
  const invoice = req.nextUrl.searchParams.get("invoice");
  if (!invoice || !/^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(invoice))
    return NextResponse.json({ error: "Choose an invoice." }, { status: 400 });
  const { data, error } = await auth.actor.service.from("audit_logs")
    .select("id,created_at,action,summary,actor_user_id,metadata")
    .eq("entity_type", "payment_invoices").eq("entity_id", invoice)
    .order("created_at", { ascending: false }).order("id");
  if (error) return NextResponse.json({ error: "Invoice history unavailable." }, { status: 503 });
  return NextResponse.json({ rows: data });
}

export async function POST(req: NextRequest) {
  const auth = await requireApiActor(req, ["admin"]);
  if ("response" in auth) return auth.response;
  const command = parseBillCommand(await req.json().catch(() => null));
  if (!command || !auth.actor.dbUserId)
    return NextResponse.json({ error: "Enter a valid invoice, amount and description." }, { status: 400 });
  const { data, error } = await auth.actor.service.rpc("manage_individual_bill", {
    p_action: command.action, p_invoice: command.invoice, p_amount: command.amount,
    p_description: command.description, p_due: command.due,
    p_expected: command.expected, p_actor: auth.actor.dbUserId,
  });
  if (error) return NextResponse.json({
    error: error.code === "P0001" ? error.message : "Could not save the invoice. Refresh and try again.",
  }, { status: 409 });
  return NextResponse.json({ ok: true, id: data });
}
