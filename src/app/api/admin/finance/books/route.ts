import { NextRequest, NextResponse } from "next/server";
import { requireApiActor } from "@/lib/apiAuth";
import { logAudit } from "@/lib/audit";
import {
  applySchoolFeePayment,
  inspectPaystackReference,
} from "@/lib/financeServer";
import { schoolFeesSecret, secretForReference } from "@/lib/paystackAccounts";
import { PAYMENTS_ENABLED } from "@/lib/features";

const fail = (error: string, status = 409) =>
  NextResponse.json({ error }, { status });
export async function GET(req: NextRequest) {
  const auth = await requireApiActor(req, ["admin"]);
  if ("response" in auth) return auth.response;
  const page = Number(req.nextUrl.searchParams.get("scan"));
  if (page) {
    if (!Number.isSafeInteger(page) || page < 1 || !schoolFeesSecret())
      return fail("School verification unavailable.", 422);
    try {
      const response = await fetch(
        "https://api.paystack.co/transaction?status=success&perPage=100&page=" +
          page,
        {
          headers: { Authorization: "Bearer " + schoolFeesSecret() },
          cache: "no-store",
          signal: AbortSignal.timeout(8000),
        },
      );
      const json = await response.json();
      if (!response.ok || !json.status || !Array.isArray(json.data))
        return fail("Paystack scan unavailable.", 503);
      type Charge = {
        reference: string;
        status: string;
        paid_at: string;
        currency: string;
        amount: number;
        requested_amount?: number;
      };
      const fees: Charge[] = json.data.filter(
        (t: Charge) =>
          t.status === "success" &&
          /^GMF-SCHOOL-[a-zA-Z0-9-]+$/.test(t.reference),
      );
      const records = fees.length
        ? await auth.actor.service
            .from("payment_transactions")
            .select("payment_reference,amount,status,gateway_response")
            .in(
              "payment_reference",
              fees.map((t) => t.reference),
            )
        : { data: [], error: null };
      if (records.error) return fail("Could not compare receipts.", 503);
      const rows = fees.flatMap((t) => {
        const tx = records.data.find(
          (row) => row.payment_reference === t.reference,
        );
        const Amount = t.requested_amount ?? t.amount;
        if (
          tx?.status === "success" &&
          t.currency === "NGN" &&
          Math.round(
            Number(tx.gateway_response?.fee_payment?.amount ?? tx.amount) * 100,
          ) === Amount
        )
          return [];
        return [
          {
            Reference: t.reference,
            Date: t.paid_at,
            Amount,
            Status: t.status,
            Issue: tx
              ? "Verify amount or status"
              : "Successful payment missing",
          },
        ];
      });
      return NextResponse.json({
        rows,
        next: json.meta?.pageCount > page ? page + 1 : 0,
      });
    } catch {
      return fail("Could not compare school Paystack records.", 503);
    }
  }
  const { data, error } = await auth.actor.service.rpc("fee_books");
  return error || !data
    ? fail("Finance records unavailable. Check the accounting migration.", 503)
    : NextResponse.json(data, {
        headers: { "Cache-Control": "private, no-store" },
      });
}

export async function POST(req: NextRequest) {
  const auth = await requireApiActor(req, ["admin"]);
  if ("response" in auth) return auth.response;
  const { service, dbUserId } = auth.actor;
  const b = await req.json().catch(() => null);
  const reference = String(b?.reference || "").trim();
  try {
    if (b?.action === "verify" && /^GMF-[a-zA-Z0-9-]{1,100}$/.test(reference)) {
      if (!PAYMENTS_ENABLED) return fail("School payments disabled.", 403);
      const result = await inspectPaystackReference(reference);
      if (result.kind !== "transaction")
        return fail(
          result.kind === "missing"
            ? "Reference not found at Paystack."
            : "Verification unavailable.",
          422,
        );
      if (result.txn.status !== "success")
        return fail("Paystack has not confirmed this payment.", 422);
      const posted = await applySchoolFeePayment(service, result.txn);
      await logAudit(auth.actor, {
        action: "finance.verify",
        summary: posted.ok
          ? "Verified fee receipt"
          : "Fee payment requires review",
        metadata: { reference },
      });
      if (!posted.ok) return fail(posted.error);
      return NextResponse.json({
        message: "Verified receipt " + posted.receipt_number,
      });
    }
    if (
      b?.action !== "refund" ||
      !/^.{3,100}$/.test(reference) ||
      !Number.isSafeInteger(b.amount) ||
      b.amount <= 0 ||
      !Number.isSafeInteger(b.expected) ||
      typeof b.reason !== "string" ||
      !["manual", "paystack"].includes(b.method) ||
      !["pending", "failed", "completed"].includes(b.status)
    )
      return fail("Invalid refund record.", 400);
    let status = b.status;
    if (b.method === "paystack") {
      const { data: tx } = await service
        .from("payment_transactions")
        .select("payment_reference,gateway_response")
        .eq("id", b.id)
        .eq("gateway", "paystack")
        .single();
      const ref =
        tx?.gateway_response?.fee_payment?.reference || tx?.payment_reference;
      const key = ref?.startsWith("GMF-") && secretForReference(ref);
      if (!key || !/^\d+$/.test(reference))
        return fail(
          "A numeric Paystack refund ID and school payment are required.",
        );
      // Read-only evidence. Never request a transfer.
      const response = await fetch(
        "https://api.paystack.co/refund/" + reference,
        {
          headers: { Authorization: "Bearer " + key },
          cache: "no-store",
          signal: AbortSignal.timeout(8000),
        },
      );
      const json = await response.json();
      const r = json?.data;
      if (
        !response.ok ||
        json.status !== true ||
        String(r?.id) !== reference ||
        r?.transaction?.reference !== ref ||
        r.currency !== "NGN" ||
        r.amount !== b.amount ||
        ![
          "processed",
          "failed",
          "pending",
          "processing",
          "needs-attention",
        ].includes(r.status)
      )
        return fail("Paystack refund evidence does not match this allocation.");
      status =
        r.status === "processed"
          ? "completed"
          : r.status === "failed"
            ? "failed"
            : "pending";
    }
    const { error } = await service.rpc("record_fee_refund", {
      p_tx: b.id,
      p_reference: reference,
      p_method: b.method,
      p_status: status,
      p_amount: b.amount / 100,
      p_expected: b.expected / 100,
      p_reason: b.reason,
      p_actor: dbUserId,
    });
    if (error)
      return fail(
        "Refund not saved. Check the reference, pending refunds and remaining amount, then refresh.",
      );
    return NextResponse.json({
      message:
        "Refund recorded as " +
        status +
        ". No money was transferred by the portal.",
    });
  } catch {
    return fail(
      "Could not confirm this operation. Refresh before retrying.",
      503,
    );
  }
}
