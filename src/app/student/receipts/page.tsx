"use client";

import React, { useEffect, useState } from "react";
import { useSearchParams, useRouter } from "next/navigation";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";
import { resolveStudentUserIdCandidates } from "@/lib/auth";
import { formatCurrency, formatDate, getStudentHistory } from "@/lib/schoolFinance";
import type { ScratchCardPaymentRecord } from "@/lib/financeServer";
import SchoolFeeReceipt from "@/components/student/SchoolFeeReceipt";
import ScratchCardPaymentRecords from "@/components/student/ScratchCardPaymentRecords";

export default function StudentReceiptsPage() {
  const searchParams = useSearchParams();
  const paymentId = searchParams.get("id");
  const reference = searchParams.get("reference");
  const router = useRouter();

  const [paymentsList, setPaymentsList] = useState<any[]>([]);
  const [receipt, setReceipt] = useState<any>(null);
  const [scratchCardPayments, setScratchCardPayments] = useState<ScratchCardPaymentRecord[] | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    async function load() {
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

        const { payments, scratchCardPayments } = std ? await getStudentHistory(std.id) : { payments: [], scratchCardPayments: null };
        setPaymentsList(payments);
        setScratchCardPayments(scratchCardPayments);
        const data = (reference ? payments.find(p => p.reference === reference) : paymentId ? payments.find((p: any) => p.id === paymentId) : null) || null;

        setReceipt(data);
      } catch (err) {
        console.error("Receipt load error:", err);
      } finally {
        setLoading(false);
      }
    }

    load();
  }, [paymentId, reference, router]);

  if (loading) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center p-8">
        <div className="w-8 h-8 border-4 border-slate-900 border-t-transparent rounded-full animate-spin mb-3"></div>
        <p className="text-sm font-medium text-slate-500">Loading receipts…</p>
      </div>
    );
  }

  const scratchRecords = (
    <div className="print:hidden">
      <ScratchCardPaymentRecords payments={scratchCardPayments} loading={false} />
    </div>
  );

  return <main className="mx-auto w-full max-w-5xl space-y-5 p-5">
    <section className={receipt ? "space-y-4 print:hidden" : "space-y-4"}>
      <h1 className="text-xl font-bold">School-fee receipts ({paymentsList.length})</h1>
      {!receipt && (paymentId || reference) && <p role="status">The requested receipt could not be found.</p>}
      {paymentsList.length ? <div className="overflow-x-auto rounded-xl border bg-white"><table className="w-full text-left text-sm">
        <thead><tr>{["Date", "Receipt number", "School fees credited", ""].map(label => <th key={label} className="p-3">{label}</th>)}</tr></thead>
        <tbody>{paymentsList.map(p => <tr key={p.id} className="border-t"><td className="p-3">{formatDate(p.payment_date)}</td>
          <td className="p-3">{p.receipt_number || p.reference}</td><td className="p-3">{formatCurrency(p.amount)}</td>
          <td className="p-3"><button className="underline" onClick={() => { setReceipt(p); requestAnimationFrame(() => document.getElementById("selected-receipt")?.scrollIntoView({ block: "start" })); }}>View receipt</button></td></tr>)}</tbody>
      </table></div> : <p>No verified school-fee receipts found.</p>}
    </section>
    {receipt && <section id="selected-receipt" aria-label="Selected school-fee receipt">
      <button className="underline print:hidden" onClick={() => { setReceipt(null); if (paymentId || reference) router.replace("/student/receipts"); window.scrollTo(0, 0); }}>Close receipt</button>
      <SchoolFeeReceipt receipt={receipt} />
    </section>}
    {scratchRecords}
  </main>;
}
