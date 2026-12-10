"use client";

import { Suspense, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { getAuthHeaders } from "@/lib/supabase/client";

interface Receipt {
  reference: string;
  student: string;
  amount: number;
  feeBreakdown?: { fee: number; net: number } | null;
  term: string;
  session: string;
  paidAt: string;
}

const money = new Intl.NumberFormat("en-NG", { style: "currency", currency: "NGN" });
const date = new Intl.DateTimeFormat("en-NG", { dateStyle: "medium", timeZone: "Africa/Lagos" });
const receiptUrl = (reference: string) => "/student/scratch-card-payment?reference=" + encodeURIComponent(reference);

export default function ScratchCardPayment() {
  return <Suspense fallback={<p>Loading payment details…</p>}><PaymentStatus /></Suspense>;
}

function PaymentStatus() {
  const reference = useSearchParams().get("reference")?.trim() || "";
  return <PaymentDetails key={reference} reference={reference} />;
}

function PaymentDetails({ reference }: { reference: string }) {
  const router = useRouter();
  const loading = reference ? "Loading payment details…" : "Loading payment history…";
  const [message, setMessage] = useState(loading);
  const [attempt, setAttempt] = useState(0);
  const [canRetry, setCanRetry] = useState(false);
  const [showReference, setShowReference] = useState(Boolean(reference));
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const [receipts, setReceipts] = useState<Receipt[]>([]);

  useEffect(() => {
    const controller = new AbortController();

    async function verify() {
      try {
        const response = await fetch("/api/student/scratch-card/verify", {
          method: "POST",
          headers: { "Content-Type": "application/json", ...(await getAuthHeaders()) },
          body: JSON.stringify({ reference }),
          signal: controller.signal,
        });
        const result = await response.json();
        if (controller.signal.aborted) return;

        if (!response.ok || !result.ok) {
          setMessage(result.error || "Could not load payment details. Please try again.");
          setCanRetry(response.status !== 404);
          return;
        }
        if (result.status === "closed") {
          const params = new URLSearchParams();
          if (result.session) params.set("session", result.session);
          if (result.term) params.set("term", result.term);
          setShowReference(false);
          setMessage("Returning to your results…");
          router.replace(params.size ? "/student/result?" + params : "/student/result");
        } else if (result.status === "received") {
          setShowReference(false);
          setReceipt(result.receipt ?? null);
          setMessage(result.receipt
            ? "Payment confirmed. You can now view and print your terminal result."
            : "Payment received. You can return to your results.");
        } else {
          setReceipts(result.receipts);
          setMessage(result.receipts.length ? "" : "Your confirmed scratch card payments will appear here.");
        }
      } catch {
        if (controller.signal.aborted) return;
        setMessage("We couldn't reach the payment service. Check your connection and try again.");
        setCanRetry(true);
      }
    }
    void verify();
    return () => controller.abort();
  }, [attempt, reference, router]);

  function checkAgain() {
    setCanRetry(false);
    setMessage(loading);
    setAttempt(value => value + 1);
  }

  return (
    <main className="mx-auto max-w-xl space-y-5 rounded-2xl border border-slate-200 bg-white p-6">
      <h1 className="text-xl font-bold text-slate-900">{reference ? "Scratch card payment" : "Scratch card payment history"}</h1>
      {message && <p role="status" className="text-sm text-slate-700">{message}</p>}
      {receipt ? (
        <>
          <style>{`
            @media print {
              body * { visibility: hidden; }
              #scratch-card-receipt, #scratch-card-receipt * { visibility: visible; }
              #scratch-card-receipt { position: fixed; inset: 0; height: fit-content; border: 0; }
            }
          `}</style>
          <article id="scratch-card-receipt" className="space-y-4 rounded-xl border border-slate-200 p-5">
            <header>
              <p className="text-sm text-slate-600">GraceMark Academy</p>
              <h2 className="text-lg font-bold">Scratch card payment receipt</h2>
            </header>
            <dl className="space-y-2 text-sm">
              <div><dt className="font-semibold">Student</dt><dd>{receipt.student}</dd></div>
              <div><dt className="font-semibold">Term and session</dt><dd>{receipt.term} · {receipt.session}</dd></div>
              <div><dt className="font-semibold">Amount paid</dt><dd>{money.format(receipt.amount)}</dd></div>
              {receipt.feeBreakdown ? (
                <>
                  <div><dt className="font-semibold">Paystack fee</dt><dd>{money.format(receipt.feeBreakdown.fee)}</dd></div>
                  <div><dt className="font-semibold">Net after Paystack fee</dt><dd>{money.format(receipt.feeBreakdown.net)}</dd></div>
                </>
              ) : (
                <div><dt className="font-semibold">Paystack fee</dt><dd>Unavailable</dd></div>
              )}
              <div><dt className="font-semibold">Payment date</dt><dd>{date.format(new Date(receipt.paidAt))}</dd></div>
              <div><dt className="font-semibold">Payment reference</dt><dd className="break-all font-mono">{receipt.reference}</dd></div>
            </dl>
          </article>
        </>
      ) : showReference ? (
        <p className="select-all break-all font-mono text-sm">{reference}</p>
      ) : receipts.length > 0 && (
        <ul className="divide-y divide-slate-200 rounded-lg border border-slate-200">
          {receipts.map(item => (
            <li key={item.reference} className="flex flex-wrap items-center justify-between gap-2 p-3 text-sm">
              <span>{item.term} · {item.session} · {money.format(item.amount)} · {date.format(new Date(item.paidAt))}</span>
              <Link className="font-semibold underline" href={receiptUrl(item.reference)}>View receipt</Link>
            </li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap items-center gap-4">
        {canRetry && (
          <button type="button" onClick={checkAgain} className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white">
            Check again
          </button>
        )}
        {receipt && (
          <button type="button" onClick={() => window.print()} className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white">
            Print or save as PDF
          </button>
        )}
        {reference && <Link className="text-sm font-semibold underline" href="/student/scratch-card-payment">Payment history</Link>}
        <Link className="text-sm font-semibold underline" href="/student/result">Go to my results</Link>
      </div>
    </main>
  );
}
