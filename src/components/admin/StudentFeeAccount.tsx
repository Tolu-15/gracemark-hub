"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { getAuthHeaders } from "@/lib/supabase/client";
import { formatCurrency as money, formatDate } from "@/lib/schoolFinance";
import { scheduleInitialLoad } from "@/lib/scheduleInitialLoad";

type Props = { student: { id: string; name: string; admission_no: string }; onClose: () => void; onChanged: () => void };

export default function StudentFeeAccount({ student, onClose, onChanged }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [invoices, setInvoices] = useState<any[]>([]);
  const [payments, setPayments] = useState<any[]>([]);
  const [summary, setSummary] = useState<{session: string; termName: string; balanceBroughtForward: number; currentTermAmount: number; totalAmount: number; amountPaid: number; outstandingBalance: number} | null>(null);
  const [adjustments, setAdjustments] = useState<any[]>([]);
  const [historyError, setHistoryError] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [loaded, setLoaded] = useState(false);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const [invoiceId, setInvoiceId] = useState("");
  const [kind, setKind] = useState("discount");
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  const [receipt, setReceipt] = useState<any>(null);

  useEffect(() => { dialog.current?.showModal(); }, []);
  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    setSummary(null);
    try {
      const headers = await getAuthHeaders();
      const [historyRes, adjustmentRes, summaryRes] = await Promise.all([
        fetch(`/api/student/finance?student_id=${encodeURIComponent(student.id)}&history=1`, { headers, cache: "no-store" }),
        fetch(`/api/admin/finance/adjustments?student_id=${encodeURIComponent(student.id)}`, { headers, cache: "no-store" }),
        fetch(`/api/student/finance?student_id=${encodeURIComponent(student.id)}`, { headers, cache: "no-store" }).catch(() => null),
      ]);
      const history = await historyRes.json();
      if (!historyRes.ok || !history.ok) throw new Error(history.error || "Could not load the student account.");
      setInvoices(history.invoices || []);
      setPayments(history.payments || []);
      setLoaded(true);
      if (summaryRes?.ok) {
        const current = await summaryRes.json().catch(() => null);
        if (current?.ok && current.finance) setSummary(current.finance);
      }
      const changes = await adjustmentRes.json();
      setHistoryError(adjustmentRes.ok ? "" : changes.error || "Adjustment history unavailable.");
      setAdjustments(adjustmentRes.ok ? changes.rows : []);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load the account.");
    } finally { setLoading(false); }
  }, [student.id]);
  useEffect(() => scheduleInitialLoad(load), [load]);

  const issued = invoices.filter(i => ["issued", "overdue", "partially_paid", "paid"].includes(i.status));
  const invoice = issued.find(i => i.id === invoiceId);
  const outstanding = issued.reduce((sum, i) => sum + Math.max(0, Math.round(Number(i.total_amount) * 100) - Math.round(Number(i.amount_paid) * 100)), 0) / 100;

  async function approve(event: React.FormEvent) {
    event.preventDefault();
    if (!invoice) return;
    setSaving(true); setMessage(""); setError("");
    try {
      const res = await fetch("/api/admin/finance/adjustments", {
        method: "POST", headers: { "Content-Type": "application/json", ...(await getAuthHeaders()) },
        body: JSON.stringify({ invoice_id: invoice.id, previous: Number(invoice.discount_amount || 0), amount: Number(amount), kind, reason }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Approval failed.");
      setMessage("Adjustment approved. The student’s balance has been updated.");
      setInvoiceId(""); setAmount(""); setReason("");
      await load(); onChanged();
    } catch (e) { setError(e instanceof Error ? e.message : "Approval failed."); }
    finally { setSaving(false); }
  }

  return <dialog ref={dialog} onCancel={event => { event.preventDefault(); if (!saving) onClose(); }}
    aria-labelledby="fee-account-title" className="w-[min(1100px,95vw)] max-h-[90vh] rounded-2xl p-0 backdrop:bg-slate-900/50">
    <style>{`@media print { body * { visibility: hidden; } #fee-receipt, #fee-receipt * { visibility: visible; } #fee-receipt { position: fixed; inset: 0; background: white; padding: 30px; } dialog:modal { position: absolute; max-height: none; overflow: visible; } }`}</style>
    <div className="p-6 space-y-6">
      <header className="flex justify-between gap-4">
        <div><h2 id="fee-account-title" className="text-xl font-bold">{student.name} — school-fee account</h2>
          <p className="text-sm text-slate-500">{student.admission_no} · All sessions and terms</p></div>
        <button autoFocus disabled={saving} onClick={onClose} className="border rounded px-3 py-2">Close</button>
      </header>
      {loading && <p role="status">Loading account…</p>}
      {error && <p role="alert" className="text-red-700">{error} <button onClick={load} className="underline">Retry</button></p>}
      {message && <p role="status" className="text-emerald-700">{message}</p>}
      {!loading && loaded && <>
        {summary ? <section className="rounded-lg border bg-slate-50 p-4">
          <h3 className="font-bold mb-2">{summary.session} · {summary.termName}</h3>
          <dl className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 text-sm">
            <div><dt>Balance brought forward</dt><dd className="font-bold text-amber-900">{money(summary.balanceBroughtForward)}</dd></div>
            <div><dt>Current term fees</dt><dd className="font-bold">{money(summary.currentTermAmount)}</dd></div>
            <div><dt>Total payable</dt><dd className="font-bold">{money(summary.totalAmount)}</dd></div>
            <div><dt>Paid towards this term</dt><dd className="font-bold">{money(summary.amountPaid)}</dd></div>
            <div><dt>Outstanding through this term</dt><dd className="font-bold">{money(summary.outstandingBalance)}</dd></div>
          </dl>
        </section> : <p className="text-sm text-slate-600">Current-period balance brought forward unavailable.</p>}
        <p className="font-semibold">Outstanding across issued bills: {money(outstanding)}</p>
        <section><h3 className="font-bold mb-2">Bills and balances</h3>
          <div className="overflow-x-auto"><table className="w-full text-sm text-left">
            <thead><tr>{["Invoice / period", "Before reduction", "Reduction", "Net billed", "Paid", "Balance", "Status"].map(h => <th className="p-2 border-b" key={h}>{h}</th>)}</tr></thead>
            <tbody>{invoices.map(i => <tr key={i.id}>
              <td className="p-2">{i.invoice_number}<br />{i.academic_session} · {i.term}</td>
              <td className="p-2">{money(Number(i.total_amount) + Number(i.discount_amount || 0))}</td>
              <td className="p-2">{money(i.discount_amount)}<br />{i.discount_kind}</td>
              <td className="p-2">{money(i.total_amount)}</td><td className="p-2">{money(i.amount_paid)}</td>
              <td className="p-2">{["cancelled", "draft"].includes(i.status) ? "—" : money(Math.max(0, Number(i.total_amount) - Number(i.amount_paid)))}</td>
              <td className="p-2">{i.status}</td>
            </tr>)}</tbody>
          </table></div>{!invoices.length && <p className="text-sm p-2">Not billed — no invoices have been issued.</p>}
        </section>
        <section><h3 className="font-bold mb-2">Payments and receipts</h3>
          <div className="overflow-x-auto"><table className="w-full text-sm text-left">
            <thead><tr>{["Date", "Receipt", "Method", "Amount", "Applied to"].map(h => <th key={h} className="p-2 border-b">{h}</th>)}</tr></thead>
            <tbody>{payments.map(p => <tr key={p.id}><td className="p-2">{formatDate(p.paid_at)}</td>
              <td className="p-2"><button className="underline text-indigo-700" onClick={() => setReceipt(p)}>{p.receipt_number || p.reference}</button></td>
              <td className="p-2">{p.channel}</td><td className="p-2">{money(p.amount)}</td>
              <td className="p-2">{p.allocations?.map((a: any, n: number) => <div key={n}>{a.session} · {a.term}: {money(a.amount)}</div>)}</td></tr>)}</tbody>
          </table></div>{!payments.length && <p className="text-sm p-2">No successful school-fee payments recorded.</p>}
        </section>
        {receipt && <section className="border rounded-lg p-4">
          <article id="fee-receipt" className="space-y-2"><h3 className="font-bold">School-fee payment receipt</h3>
            <p>{student.name} · {student.admission_no}</p><p>Receipt: {receipt.receipt_number}</p>
            <p>Reference: {receipt.reference}</p><p>{formatDate(receipt.paid_at)} · {receipt.channel}</p>
            <p>School fees credited: {money(receipt.amount)}</p>
            {receipt.gateway_response?.payer_fee_kobo > 0 && <p>Paystack charge: {money(receipt.gateway_response.payer_fee_kobo / 100)}</p>}
            <p className="font-bold">Total paid: {money(Number(receipt.amount) + Number(receipt.gateway_response?.payer_fee_kobo || 0) / 100)}</p>
            {receipt.allocations?.map((a: any, n: number) => <p key={n}>{a.session} · {a.term}: {money(a.amount)}</p>)}
          </article>
          <button className="underline mr-4 mt-3" onClick={() => window.print()}>Print receipt</button>
          <button className="underline" onClick={() => setReceipt(null)}>Close receipt</button>
        </section>}
        <section className="border rounded-lg p-4 space-y-3"><h3 className="font-bold">Approve a discount or scholarship</h3>
          <p className="text-sm text-slate-600">Set the total reduction for one bill. This replaces its previous reduction, not its payments. Enter zero to remove a reduction. Your approval and reason are recorded.</p>
          {historyError && <p role="alert" className="text-amber-800">{historyError}</p>}
          <form onSubmit={approve} className="flex flex-wrap gap-3 items-end">
            <label className="text-sm">Invoice<select required disabled={saving || !!historyError} value={invoiceId} className="block border rounded p-2" onChange={e => {
              setInvoiceId(e.target.value); const i = issued.find(row => row.id === e.target.value);
              setAmount(String(i?.discount_amount || 0)); setKind(i?.discount_kind || "discount");
            }}><option value="">Choose an issued bill</option>{issued.map(i => <option key={i.id} value={i.id}>{i.academic_session} · {i.term} · {i.invoice_number}</option>)}</select></label>
            <label className="text-sm">Type<select disabled={saving} className="block border rounded p-2" value={kind} onChange={e => setKind(e.target.value)}><option value="discount">Discount</option><option value="scholarship">Scholarship</option></select></label>
            <label className="text-sm">Total reduction (₦)<input required type="number" min="0" step="0.01" disabled={saving} value={amount} onChange={e => setAmount(e.target.value)} className="block border rounded p-2 w-40" /></label>
            <label className="text-sm w-full">Reason<textarea required minLength={3} maxLength={1000} disabled={saving} value={reason} onChange={e => setReason(e.target.value)} className="block border rounded p-2 w-full" /></label>
            <button disabled={saving || !invoice || !!historyError} className="bg-slate-900 text-white rounded px-4 py-2 disabled:opacity-40">{saving ? "Approving…" : "Approve adjustment"}</button>
          </form>
        </section>
        <section><h3 className="font-bold">Adjustment history</h3>
          {!adjustments.length && !historyError && <p className="text-sm">No adjustments recorded.</p>}
          {adjustments.map(a => <div key={a.id} className="border-b py-3 text-sm">
            <p>{formatDate(a.created_at)} · {a.payment_invoices?.invoice_number} · {a.kind}: {money(a.previous_amount)} → {money(a.amount)}</p>
            <p>{a.reason}</p><p className="text-slate-500">Approving administrator: {a.approver?.email || a.approved_by}</p>
          </div>)}
        </section>
      </>}
    </div>
  </dialog>;
}
