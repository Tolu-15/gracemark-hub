"use client";

import React, { useEffect, useState } from "react";
import SchoolFeeReceipt from "@/components/student/SchoolFeeReceipt";
import Script from "next/script";
import { useRouter } from "next/navigation";
import { getSupabaseBrowserClient, getAuthHeaders } from "@/lib/supabase/client";
import { resolveStudentUserIdCandidates } from "@/lib/auth";
import { getStudentCurrentInvoice, getStudentHistory, formatCurrency } from "@/lib/schoolFinance";
import type { FeeItem } from "@/lib/feeItems";

// Paystack's cross-origin checkout needs explicit clipboard-write delegation.
// Only grant it to official checkout origins, never to unrelated frames.
function allowPaystackClipboard() {
  const origins = ["https://standard.paystack.co", "https://checkout.paystack.com"];
  for (const frame of document.querySelectorAll<HTMLIFrameElement>("iframe[src]")) {
    let origin: string;
    try {
      origin = new URL(frame.src, window.location.href).origin;
    } catch {
      continue;
    }
    if (!origins.includes(origin)) continue;
    const directives = (frame.getAttribute("allow") || "")
      .split(";")
      .map((directive) => directive.trim())
      .filter(Boolean)
      .filter((directive) => directive.split(/\s+/)[0] !== "clipboard-write");
    directives.push(`clipboard-write ${origins.join(" ")}`);
    const allow = directives.join("; ");
    if (frame.getAttribute("allow") !== allow) frame.setAttribute("allow", allow);
  }
}

export default function StudentSchoolFeesPage() {
  const router = useRouter();
  const [student, setStudent] = useState<any>(null);
  const [financeData, setFinanceData] = useState<any>(null);
  const [payAmount, setPayAmount] = useState<number | "">("");
  const [billAmounts, setBillAmounts] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [paying, setPaying] = useState(false);
  const [paymentMsg, setPaymentMsg] = useState("");
  const [hostedCheckout, setHostedCheckout] = useState("");
  const paymentInFlight = React.useRef(false);
  const verifyingRef = React.useRef(false);
  const returnChecked = React.useRef(false);

  useEffect(() => {
    // InlineJS creates its iframe dynamically, including on repeat checkout attempts.
    const observer = new MutationObserver(allowPaystackClipboard);
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["src"],
    });
    allowPaystackClipboard();
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    async function init() {
      try {
        const supabase = getSupabaseBrowserClient();
        const { data: { user } } = await supabase.auth.getUser();

        if (!user) {
          router.push("/");
          return;
        }

        const candidateIds = await resolveStudentUserIdCandidates(user.id);
        const { data: std } = await supabase
          .from("students")
          .select("id")
          .in("user_id", candidateIds)
          .maybeSingle();

        if (!std) throw new Error("Student profile not found.");

        const fin = await getStudentCurrentInvoice(std.id);
        if (!fin) throw new Error("Could not load the fee balance.");
        setStudent(fin.student);
        setFinanceData(fin);
        if (fin && fin.outstandingBalance > 0) {
          setPayAmount(fin.outstandingBalance);
        }
      } catch (err: any) {
        console.error("Fees init error:", err);
      } finally {
        setLoading(false);
      }
    }

    init();
  }, [router]);

  const [stage, setStage] = useState<"verifying" | "generating" | "ready" | "error" | null>(null);
  const [receipt, setReceipt] = useState<any>(null);
  const [pendingRef, setPendingRef] = useState("");
  const [issue, setIssue] = useState("");
  const dialog = React.useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (stage && !dialog.current?.open) dialog.current?.showModal();
    if (!stage && dialog.current?.open) dialog.current.close();
  }, [stage]);

  async function verifySchoolFeePayment(response: { reference: string }) {
    const reference = response.reference;
    if (verifyingRef.current) return;
    verifyingRef.current = true;
    paymentInFlight.current = true;
    setPaying(true);
    setPendingRef(reference);
    setStage("verifying");
    setPaymentMsg("");
    try {
      const res = await fetch("/api/verify-paystack-payment", {
        method: "POST", headers: { "Content-Type": "application/json", ...(await getAuthHeaders()) },
        body: JSON.stringify({ reference }),
      });
      const verified = await res.json();
      if (!res.ok || !(verified.ok || verified.success)) throw new Error(verified.error || "Payment verification is pending.");
      setStage("generating");
      const [history, updated] = await Promise.all([getStudentHistory(student.id), getStudentCurrentInvoice(student.id)]);
      const paid = history.payments.find(p => p.reference === reference);
      if (!paid) throw new Error("Payment verified. The receipt is still loading.");
      setReceipt(paid);
      setHostedCheckout("");
      setPendingRef("");
      const returnUrl = new URL(window.location.href);
      if ([returnUrl.searchParams.get("reference"), returnUrl.searchParams.get("trxref")].includes(reference)) {
        returnUrl.searchParams.delete("reference");
        returnUrl.searchParams.delete("trxref");
        window.history.replaceState(window.history.state, "", returnUrl.toString());
      }
      if (updated) { setFinanceData(updated); setPayAmount(updated.outstandingBalance || ""); }
      else { setPayAmount(""); setPaymentMsg("Refresh to see your updated balance."); }
      setStage("ready");
    } catch (error) {
      setIssue(error instanceof Error ? error.message : "Could not load the payment status.");
      setStage("error");
    } finally { verifyingRef.current = false; paymentInFlight.current = false; setPaying(false); }
  }

  // Hosted checkout and external bank authorization may return after a reload.
  useEffect(() => {
    if (!student?.id || !financeData || returnChecked.current) return;
    returnChecked.current = true;
    const params = new URLSearchParams(window.location.search);
    const reference = params.get("reference") || params.get("trxref") || "";
    if (/^GMF-SCHOOL-[A-Za-z0-9.=-]+$/.test(reference) && reference.length <= 128) {
      void verifySchoolFeePayment({ reference });
    }
  // Only recover once after the student and their fees have loaded.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [student?.id, financeData]);

  const handlePaystackPayment = async (billId?: string, billAmount?: number) => {
    if (paymentInFlight.current || hostedCheckout || pendingRef) return;
    const amount = Number(billId ? billAmount : payAmount);
    if (!Number.isFinite(amount) || amount < 100 || Math.round(amount * 100) / 100 !== amount) {
      alert("Please enter a valid amount (minimum ₦100).");
      return;
    }
    if (!billId && !financeData?.invoice?.id) {
      alert("No invoice is available to pay against yet. Please contact the school.");
      return;
    }
    const selected = billId ? financeData?.individualBills?.find((b: any) => b.id === billId) : null;
    const limit = billId ? (selected ? Math.max(0, Number(selected.total_amount) - Number(selected.amount_paid)) : 0) : Number(financeData.outstandingBalance || 0);
    if (amount > Math.round(limit * 100) / 100) {
      alert("The amount cannot be more than your outstanding balance.");
      return;
    }

    paymentInFlight.current = true;
    setPaying(true);
    setPaymentMsg("Initiating secure payment gateway...");

    try {
      const start = await fetch("/api/student/finance/checkout", {
        method: "POST", headers: { "Content-Type": "application/json", ...(await getAuthHeaders()) },
        body: JSON.stringify({ invoiceId: billId || financeData.invoice.id, amount }),
      });
      const checkout = await start.json();
      if (!start.ok) throw new Error(checkout.error || "Could not start school-fee checkout.");
      const { accessCode, reference, authorizationUrl } = checkout;
      const hosted = new URL(authorizationUrl);
      if (hosted.origin !== "https://checkout.paystack.com" || hosted.username || hosted.password ||
          typeof accessCode !== "string" || !/^GMF-SCHOOL-[A-Za-z0-9.=-]+$/.test(reference)) {
        throw new Error("Invalid payment checkout response.");
      }
      setPendingRef(reference);
      setHostedCheckout(hosted.href);
      const close = (message: string) => {
        if (verifyingRef.current) return;
        paymentInFlight.current = false;
        setPaying(false);
        setPaymentMsg(message);
      };
      try {
        const Popup = (window as any).PaystackPop;
        // A V1 script from another route may still be present. In that case
        // use the same initialized hosted checkout instead of creating a new one.
        if (typeof Popup !== "function") {
          window.location.assign(hosted.href);
          return;
        }
        const popup = new Popup();
        if (typeof popup.resumeTransaction !== "function") {
          window.location.assign(hosted.href);
          return;
        }
        let completed = false;
        popup.resumeTransaction(accessCode, {
          onSuccess: () => {
            completed = true;
            void verifySchoolFeePayment({ reference });
          },
          onCancel: () => {
            if (!completed) close("Checkout closed. You can resume the same checkout or check your payment status.");
          },
          onError: () => {
            if (!completed) close("The payment window could not open. Continue using the secure Paystack link below.");
          },
        });
        allowPaystackClipboard();
      } catch {
        close("The payment window could not open. Continue using the secure Paystack link below.");
      }
    } catch (err: any) {
      console.error("Payment setup error:", err);
      setPaymentMsg(err.message || "Failed to launch Paystack.");
      paymentInFlight.current = false;
      setPaying(false);
    }
  };

  if (loading) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center p-8">
        <div className="w-8 h-8 border-4 border-slate-900 border-t-transparent rounded-full animate-spin mb-3"></div>
        <p className="text-sm font-medium text-slate-500">Loading School Fees...</p>
      </div>
    );
  }

  if (!financeData) {
    return <p role="alert" className="p-6">We could not load your fees. Please refresh or contact the school office.</p>;
  }
  const fee = financeData.feeStructure;

  return (
    <>
      <dialog ref={dialog} aria-label="School-fee payment" onCancel={e => { e.preventDefault(); if (stage === "ready" || stage === "error") setStage(null); }}
        className="max-h-[90vh] w-[min(95vw,44rem)] overflow-auto rounded-xl p-5 backdrop:bg-slate-900/50 print:max-h-none print:overflow-visible">
        {stage === "ready" ? <SchoolFeeReceipt receipt={receipt} /> : <p role="status" className="font-semibold">
          {stage === "verifying" ? "Verifying your payment…" : stage === "generating" ? "Generating your receipt…" : issue}
        </p>}
        {stage === "error" && <div className="my-3"><p className="text-sm">Payment reference: {pendingRef}</p>
          <button className="underline" onClick={() => void verifySchoolFeePayment({ reference: pendingRef })}>Check payment again</button></div>}
        {(stage === "ready" || stage === "error") && <button className="mt-4 rounded border px-4 py-2 print:hidden" onClick={() => setStage(null)}>Close</button>}
      </dialog>
      <Script src="https://js.paystack.co/v2/inline.js" strategy="lazyOnload" />
      <div className="flex-1 flex flex-col min-h-0 overflow-y-auto print:hidden">
        <header className="bg-white border-b border-slate-200 px-6 py-4 flex items-center justify-between sticky top-0 z-20 shrink-0">
          <div>
            <h1 className="text-xl font-bold text-slate-900">School Fees</h1>
            <p className="text-xs text-slate-500">View school fees, individual bills and outstanding balances.</p>
          </div>
          <div className="text-xs font-semibold text-slate-700 bg-slate-100 px-3 py-1.5 rounded-lg">
            {student?.name || "Student"}
          </div>
        </header>

        <div className="p-3 sm:p-6 max-w-4xl mx-auto w-full space-y-6 flex-1">
          <div className="bg-white rounded-2xl border border-slate-200 p-4 sm:p-6 shadow-sm space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-100 pb-5">
              <div>
                <span className="text-xs font-bold text-indigo-600 uppercase tracking-wider">
                  {financeData?.session ? `${financeData.session} • ` : ""}{financeData?.termName || "First Term"}
                </span>
                <h2 className="text-xl font-extrabold text-slate-900 mt-0.5">
                  {financeData?.className || "Class"} Fee Breakdown
                </h2>
              </div>
              <div>
                <span
                  className={`px-3 py-1 rounded-full text-xs font-extrabold uppercase ${
                    financeData?.status === "FULLY PAID"
                      ? "bg-emerald-100 text-emerald-800"
                      : financeData?.status === "PARTIALLY PAID"
                      ? "bg-amber-100 text-amber-800"
                      : "bg-rose-100 text-rose-800"
                  }`}
                >
                  {financeData.totalAmount === 0 && !financeData.invoice ? "No fees due" : financeData.status}
                </span>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-5 gap-4">
              <div className="bg-amber-50/60 p-4 rounded-xl border border-amber-100">
                <span className="text-xs font-semibold text-amber-800 uppercase tracking-wider">Balance brought forward</span>
                <p className="text-2xl font-extrabold text-amber-900 mt-1">{formatCurrency(financeData.balanceBroughtForward)}</p>
              </div>
              <div className="bg-slate-50 p-4 rounded-xl border border-slate-100">
                <span className="text-xs font-semibold text-slate-500 uppercase tracking-wider">Current term fees</span>
                <p className="text-2xl font-extrabold text-slate-900 mt-1">{formatCurrency(financeData.currentTermAmount)}</p>
              </div>
              <div className="bg-slate-50 p-4 rounded-xl border border-slate-100">
                <span className="text-xs font-semibold text-slate-500 uppercase tracking-wider">
                  Total payable
                </span>
                <p className="text-2xl font-extrabold text-slate-900 mt-1">
                  {formatCurrency(financeData?.totalAmount)}
                </p>
              </div>
              <div className="bg-emerald-50/60 p-4 rounded-xl border border-emerald-100">
                <span className="text-xs font-semibold text-emerald-600 uppercase tracking-wider">Paid towards this term</span>
                <p className="text-2xl font-extrabold text-emerald-700 mt-1">
                  {formatCurrency(financeData?.amountPaid)}
                </p>
              </div>
              <div className="bg-rose-50/60 p-4 rounded-xl border border-rose-100">
                <span className="text-xs font-semibold text-rose-600 uppercase tracking-wider">
                  Outstanding Balance
                </span>
                <p className="text-2xl font-extrabold text-rose-700 mt-1">
                  {formatCurrency(financeData?.outstandingBalance)}
                </p>
              </div>
            </div>

            <div className="border border-slate-200 rounded-xl overflow-hidden">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 font-semibold uppercase">
                  <tr>
                    <th className="px-5 py-3">Fee Item</th>
                    <th className="px-5 py-3 text-right">Amount (₦)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  <tr className="bg-amber-50 text-amber-950">
                      <td className="px-5 py-3 font-bold">
                        Balance brought forward
                        {financeData.previousBalances.map((item: {session: string; term: string; balance: number}, i: number) => (
                          <span key={i} className="block font-normal mt-1">
                            {item.term} · {item.session}
                            {financeData.previousBalances.length > 1 && " · " + formatCurrency(item.balance)}
                          </span>
                        ))}
                      </td>
                      <td className="px-5 py-3 text-right font-mono font-bold">
                        {formatCurrency(financeData.balanceBroughtForward)}
                      </td>
                    </tr>
                  {fee?.fee_items.map((item: FeeItem, index: number) => (
                    <tr key={index}>
                      <td className="px-5 py-3 font-medium text-slate-800">{item.name}</td>
                      <td className="px-5 py-3 text-right font-mono font-semibold">{formatCurrency(item.amount)}</td>
                    </tr>
                  ))}
                  {financeData.invoice?.fee_override_amount != null && (
                    <tr><td className="px-5 py-3">Individual fee adjustment</td>
                      <td className="px-5 py-3 text-right">{formatCurrency(Number(financeData.invoice.fee_override_amount) - Number(fee?.total_amount || 0))}</td></tr>
                  )}
                  {Number(financeData.invoice?.discount_amount || 0) > 0 && (
                    <tr className="text-emerald-700"><td className="px-5 py-3">Approved {financeData.invoice.discount_kind || "discount"}</td>
                      <td className="px-5 py-3 text-right">−{formatCurrency(financeData.invoice.discount_amount)}</td></tr>
                  )}
                  <tr className="bg-slate-50 font-bold text-slate-900">
                    <td className="px-5 py-3">{financeData.termName} total including individual bills</td>
                    <td className="px-5 py-3 text-right font-mono">{formatCurrency(financeData.currentTermAmount)}</td>
                  </tr>
                  <tr className="font-bold text-slate-950">
                      <td className="px-5 py-3">Total including balance brought forward</td>
                      <td className="px-5 py-3 text-right font-mono">{formatCurrency(financeData.totalAmount)}</td>
                    </tr>
                </tbody>
              </table>
            </div>

            {pendingRef && !paying && stage !== "ready" && (
              <div className="rounded-lg border border-amber-200 p-3 text-sm space-y-2">
                <p>Already transferred? Check this payment before starting another. Reference: {pendingRef}</p>
                <div className="flex flex-wrap gap-3">
                  {hostedCheckout && <a className="underline font-semibold" href={hostedCheckout}>Continue on Paystack</a>}
                  <button type="button" className="underline font-semibold" onClick={() => void verifySchoolFeePayment({ reference: pendingRef })}>Check payment status</button>
                  <button type="button" className="underline" onClick={() => { if (window.confirm("Only discard this checkout if you have not paid. Have you confirmed no money was sent?")) { setHostedCheckout(""); setPendingRef(""); setPaymentMsg(""); } }}>Discard unpaid checkout</button>
                </div>
              </div>
            )}
            {paymentMsg && (
              <div className="p-3 bg-indigo-50 border border-indigo-200 text-indigo-700 rounded-lg text-xs font-medium">
                {paymentMsg}
              </div>
            )}
            {fee?.due_date && (
              <p className="text-sm font-medium text-slate-700">
                Payment deadline · {new Date(fee.due_date + "T00:00:00").toLocaleDateString("en-NG", { day: "numeric", month: "long", year: "numeric" })}
              </p>
            )}

            {financeData.outstandingBalance > 0 && financeData.outstandingBalance < 100 && (
              <p className="text-sm text-amber-800">Please pay the remaining balance at the school office. Online payments start at ₦100.</p>
            )}
            {financeData.outstandingBalance >= 100 && financeData.invoice?.bill_kind !== "individual" && <div className="bg-slate-900 text-white rounded-xl p-5 flex flex-wrap items-center justify-between gap-4">
              <div>
                <h3 className="font-bold text-base">Make School Fee Payment</h3>
                <p className="text-xs text-slate-300">
                  {financeData.balanceBroughtForward > 0
                    ? "You can pay in full or in instalments. Payments go towards the oldest unpaid fees first."
                    : "You can pay the full outstanding balance or make partial payments."}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-3 w-full sm:w-auto">
                <input
                  type="number"
                  min="100"
                  step="0.01"
                  max={financeData.outstandingBalance}
                  aria-label="Amount to pay in naira"
                  value={payAmount}
                  onChange={(e) => setPayAmount(e.target.value === "" ? "" : Number(e.target.value))}
                  placeholder="Amount to pay"
                  className="px-3 py-2 bg-slate-800 text-white border border-slate-700 rounded-lg text-xs w-36 outline-none focus:border-yellow-500"
                />
                <button
                  onClick={() => void handlePaystackPayment()}
                  disabled={paying || !!hostedCheckout || !!pendingRef || !financeData.invoice || Number(payAmount) <= 0 || Number(payAmount) > financeData.outstandingBalance}
                  className="px-5 py-2.5 bg-yellow-500 hover:bg-yellow-400 disabled:opacity-50 text-slate-950 font-bold text-xs rounded-lg transition-colors shadow-md whitespace-nowrap"
                >
                  {paying ? "Processing..." : "Pay via Paystack"}
                </button>
              </div>
            </div>}
          </div>
          {!!financeData.individualBills?.length && <section className="bg-white rounded-xl border p-5 space-y-3">
            <h2 className="font-bold text-lg">Individual bills</h2>
            {financeData.individualBills.map((b: any) => {
              const due = ["issued", "overdue", "partially_paid"].includes(b.status)
                ? Math.max(0, Math.round(Number(b.total_amount) * 100) - Math.round(Number(b.amount_paid) * 100)) / 100 : 0;
              const amount = billAmounts[b.id] ?? String(due);
              return <article key={b.id} className="border rounded-lg p-3 space-y-2">
                <h3 className="font-semibold">{b.description}</h3>
                <p className="text-xs text-slate-600">{b.invoice_number} · {b.academic_session} · {b.term} · {String(b.status).replaceAll("_", " ")}</p>
                <p className="text-sm">Billed {formatCurrency(b.total_amount)} · Paid {formatCurrency(b.amount_paid)} · Outstanding {formatCurrency(due)}</p>
                {b.due_date && <p className="text-xs">Due {b.due_date}</p>}
                {due >= 100 && <div className="flex flex-wrap gap-2">
                  <input aria-label={"Amount for " + b.description} type="number" min="100" max={due} step="0.01" value={amount}
                    className="border rounded p-2 w-32" onChange={e => setBillAmounts(old => ({ ...old, [b.id]: e.target.value }))} />
                  <button className="rounded bg-slate-900 text-white px-3 py-2" disabled={paying || !!pendingRef || Number(amount) < 100 || Number(amount) > due}
                    onClick={() => void handlePaystackPayment(b.id, Number(amount))}>Pay this bill</button>
                </div>}
                {due > 0 && due < 100 && <p className="text-xs">Please pay this balance at the school office.</p>}
              </article>;
            })}
          </section>}
        </div>
      </div>
    </>
  );
}
