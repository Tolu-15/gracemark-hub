import { secretForReference } from "@/lib/paystackAccounts";
import { PAYMENTS_ENABLED } from "@/lib/features";
import { createHmac, timingSafeEqual } from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { getServiceClient } from "@/lib/supabase/server";
import {
  REF_PREFIX,
  applyAdmissionPayment,
  applySchoolFeePayment,
  verifyPaystackReference,
} from "@/lib/financeServer";
import { applyCardPayment } from "@/lib/scratchCards";

/**
 * Paystack webhook. Records payments even when the payer closes the tab before the
 * browser callback runs. Set the URL in Paystack: https://<your-domain>/api/paystack/webhook
 *
 * Scratch card sales and school-fee/admission payments have separate switches. Whatever is
 * switched off is acknowledged and ignored, so Paystack stops retrying and nothing is recorded.
 */
export async function POST(req: NextRequest) {
  const service = getServiceClient();
  if (!service) return NextResponse.json({ error: "Not configured." }, { status: 503 });

  const raw = await req.text();
  let event: any;
  try { event = JSON.parse(raw); } catch {
    return NextResponse.json({ error: "Bad payload." }, { status: 400 });
  }
  const reference = String(event?.data?.reference || "");
  const secret = secretForReference(reference);
  if (!secret) return NextResponse.json({ error: "Payment account is not configured." }, { status: 503 });
  const expected = createHmac("sha512", secret).update(raw).digest("hex");
  const given = req.headers.get("x-paystack-signature") || "";
  const a = Buffer.from(expected);
  const b = Buffer.from(given);
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    return NextResponse.json({ error: "Invalid signature." }, { status: 401 });
  }

  if (event?.event !== "charge.success") return NextResponse.json({ ok: true });

  try {
    // Re-verify with Paystack rather than trusting the payload alone.
    const txn = await verifyPaystackReference(reference);
    if (!txn) return NextResponse.json({ error: "Payment is not confirmed yet." }, { status: 503 });

    if (reference.startsWith(`${REF_PREFIX.card}-`)) {
      const result = await applyCardPayment(service, txn);
      if (!result.ok) {
        // A 200 would stop Paystack redelivery before the charge is recorded.
        console.error("Paystack scratch card payment was verified but could not be recorded:", {
          reference,
          status: result.status,
          reason: result.error,
        });
        return NextResponse.json({ error: "Scratch card payment could not be recorded." }, { status: 503 });
      }
    } else if (PAYMENTS_ENABLED) {
      if (reference.startsWith("GMF-")) {
        const result = await applySchoolFeePayment(service, txn);
        if (!result.ok) return NextResponse.json({ error: "School fee payment could not be recorded." }, { status: 503 });
      }
      else if (reference.startsWith(`${REF_PREFIX.admission}-`)) await applyAdmissionPayment(service, txn);
    }
    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error("Paystack webhook error:", err);
    // 500 makes Paystack retry.
    return NextResponse.json({ error: "Processing failed." }, { status: 500 });
  }
}
