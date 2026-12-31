import { NextRequest, NextResponse } from "next/server";
import { randomUUID } from "crypto";
import { requireApiActor } from "@/lib/apiAuth";
import { PAYMENTS_ENABLED } from "@/lib/features";
import { buildStudentFinance } from "@/lib/financeServer";
import { resolveStudentRecord } from "@/lib/cbtAuth";
import { schoolFeesSecret } from "@/lib/paystackAccounts";
import { paymentReceiptEmail } from "@/lib/guardianEmail";

export async function POST(req: NextRequest) {
  if (!PAYMENTS_ENABLED) return NextResponse.json({ error: "Payments are disabled." }, { status: 503 });
  const auth = await requireApiActor(req, ["student"], { allowLockedStudent: true });
  if ("response" in auth) return auth.response;
  const { service, email: accountEmail } = auth.actor;
  const body = await req.json().catch(() => null);
  const amount = body?.amount;
  const amountKobo = Math.round(amount * 100);
  if (typeof amount !== "number" || !Number.isSafeInteger(amountKobo) || amountKobo < 10000 || amountKobo / 100 !== amount) {
    return NextResponse.json({ error: "Enter an instalment of at least ₦100 with at most two decimal places." }, { status: 400 });
  }

  try {
    const student = await resolveStudentRecord(auth.actor);
    if (!student) return NextResponse.json({ error: "Student profile unavailable." }, { status: 403 });
    const finance = await buildStudentFinance(service, student.id);
    const individual = finance?.individualBills.find(b => b.id === body?.invoiceId);
    const individualDue = individual && ["issued", "overdue", "partially_paid"].includes(individual.status)
      ? Math.max(0, Math.round(Number(individual.total_amount) * 100) - Math.round(Number(individual.amount_paid) * 100)) / 100 : 0;
    const isIndividual = !!individual;
    if (!finance || (!isIndividual && !finance.invoice) || (isIndividual ? amount > individualDue :
        finance.invoice?.id !== body.invoiceId || amount > finance.outstandingBalance)) {
      return NextResponse.json({ error: "Refresh your invoice and check the outstanding balance." }, { status: 409 });
    }

    const secret = schoolFeesSecret();
    const mode = secret.startsWith("sk_live_") ? "live" : secret.startsWith("sk_test_") ? "test" : null;
    if (!mode) return NextResponse.json({ error: "School-fee payment configuration is unavailable. Contact the school." }, { status: 503 });

    const { data: profile, error: profileError } = await service.from("students")
      .select("guardian_email").eq("id", student.id).maybeSingle();
    if (profileError || !profile) return NextResponse.json({ error: "Could not load payment details." }, { status: 503 });
    const email = paymentReceiptEmail(profile.guardian_email, accountEmail || "");
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return NextResponse.json({ error: "A valid receipt email is required. Contact the school to update your email." }, { status: 422 });
    }

    const invoiceId = isIndividual ? individual!.id : finance.invoice!.id;
    const reference = "GMF-SCHOOL-" + randomUUID();
    // Live payments must return to the public portal, not a protected Vercel preview.
    const returnUrl = new URL("/student/school-fees", mode === "live" ? "https://gracemarkportal.com.ng" : req.nextUrl.origin);
    const callbackUrl = new URL(returnUrl);
    callbackUrl.searchParams.set("reference", reference);
    const response = await fetch("https://api.paystack.co/transaction/initialize", {
      method: "POST",
      headers: { Authorization: `Bearer ${secret}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        email, amount: amountKobo, currency: "NGN", reference,
        channels: ["bank_transfer", "bank"],
        callback_url: callbackUrl.toString(),
        metadata: JSON.stringify({
          purpose: "school_fees", student_id: student.id, invoice_id: invoiceId,
          academic_session: individual?.academic_session || finance.session, term: finance.termCode, cancel_action: returnUrl.toString(),
        }),
      }),
      cache: "no-store",
      signal: AbortSignal.timeout(15000),
    });
    const gateway = await response.json().catch(() => null);
    if (!response.ok || gateway?.status !== true) {
      // Do not log raw provider messages or credentials.
      console.error("School-fee Paystack initialization rejected", { status: response.status });
      const invalidCredentials = response.status === 401 || response.status === 403 ||
        gateway?.code === "invalid_key" || gateway?.code === "invalid_secret_key";
      return NextResponse.json({
        error: invalidCredentials
          ? "Paystack rejected the school's payment credentials. Please contact the school."
          : "Paystack could not initialize your payment. Please try again or contact the school.",
      }, { status: 502 });
    }
    const checkout = gateway.data;
    if (!checkout || checkout.reference !== reference ||
        typeof checkout.access_code !== "string" || !/^[a-zA-Z0-9_-]+$/.test(checkout.access_code) ||
        typeof checkout.authorization_url !== "string") {
      return NextResponse.json({ error: "Paystack returned an invalid checkout response." }, { status: 502 });
    }
    const url = new URL(checkout.authorization_url);
    if (url.origin !== "https://checkout.paystack.com" || url.username || url.password) {
      return NextResponse.json({ error: "Paystack returned an invalid checkout link." }, { status: 502 });
    }
    // Never expose the payment access code before its immutable ownership record is saved.
    const { error } = await service.from("school_fee_checkouts").insert({
      reference, student_id: student.id, invoice_id: invoiceId,
      amount_kobo: amountKobo, mode,
    });
    if (error) return NextResponse.json({ error: "Could not save the checkout. Please try again." }, { status: 503 });

    return NextResponse.json({
      reference, amountKobo, accessCode: checkout.access_code, authorizationUrl: url.href,
    }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    console.error("School-fee checkout initialization failed");
    return NextResponse.json({ error: "Could not start the payment. Please try again or contact the school." }, { status: 502 });
  }
}
