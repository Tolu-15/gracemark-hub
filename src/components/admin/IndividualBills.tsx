"use client";
import { useState } from "react";
import { getAuthHeaders } from "@/lib/supabase/client";
import { formatCurrency as money } from "@/lib/schoolFinance";
import { billOutstanding, type BillAction } from "@/lib/individualBills";
import type { Books } from "@/lib/feeBooks";

type Bill = Books["bills"][number];
type Form = { action: BillAction; bill?: Bill; anchor: string; amount: string; description: string; due: string };

export default function IndividualBills({ data, onChanged }: { data: Books; onChanged: () => Promise<void> }) {
  const [form, setForm] = useState<Form | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [history, setHistory] = useState<{ bill: Bill; rows: any[] } | null>(null);
  const students = new Map(data.students.map(s => [s.id, s]));
  const anchors = data.bills.filter(b => b.bill_kind !== "individual" && !["draft", "cancelled"].includes(b.status));
  const individual = data.bills.filter(b => b.bill_kind === "individual")
    .sort((a, b) => b.issued_at.localeCompare(a.issued_at));
  function open(action: BillAction, bill?: Bill) {
    setMessage(""); setHistory(null);
    setForm({ action, bill, anchor: bill?.id || "", amount: action === "override"
      ? String(bill?.fee_override_amount ?? "") : String(bill ? Number(bill.total_amount) + Number(bill.discount_amount || 0) : ""),
      description: bill?.description || "", due: bill?.due_date || "" });
  }
  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!form) return;
    if (form.action === "cancel" && !window.confirm("Cancel this unpaid invoice? The record will remain in the ledger.")) return;
    setBusy(true); setMessage("");
    try {
      const res = await fetch("/api/admin/finance/individual-bills", {
        method: "POST", headers: { "Content-Type": "application/json", ...(await getAuthHeaders()) },
        body: JSON.stringify({ action: form.action, invoice: form.anchor,
          amount: form.amount === "" ? null : Number(form.amount), description: form.description || null,
          due: form.due || null, expected: form.bill?.updated_at || null }),
      });
      const json = await res.json();
      if (!res.ok) throw Error(json.error || "Could not save.");
      setForm(null); setMessage("Invoice saved."); await onChanged();
    } catch (e) { setMessage(e instanceof Error ? e.message : "Could not save."); }
    finally { setBusy(false); }
  }
  async function showHistory(bill: Bill) {
    setBusy(true); setMessage("");
    try {
      const res = await fetch("/api/admin/finance/individual-bills?invoice=" + encodeURIComponent(bill.id),
        { headers: await getAuthHeaders(), cache: "no-store" });
      const json = await res.json();
      if (!res.ok) throw Error(json.error || "Could not load history.");
      setHistory({ bill, rows: json.rows }); setForm(null);
    } catch (e) { setMessage(e instanceof Error ? e.message : "Could not load history."); }
    finally { setBusy(false); }
  }
  const label = (b: Bill) => `${students.get(b.student_id)?.name || "Student"} · ${students.get(b.student_id)?.admission || ""} · ${b.session} · ${b.term} · ${b.invoice_number}`;
  return <section className="book-panel space-y-4 p-4">
    <div className="flex flex-wrap justify-between items-center gap-3">
      <div><h2 className="text-lg font-bold">Individual student bills</h2>
        <p className="text-sm text-slate-600">Manage additional charges and individual school-fee overrides.</p></div>
      <div className="book-tools"><button disabled={busy} onClick={() => open("create")}>Create bill</button>
        <button disabled={busy} onClick={() => open("override")}>Override student fee</button></div>
    </div>
    {message && <p role="status">{message}</p>}
    {form && <form onSubmit={save} className="space-y-3 rounded-lg border p-4">
      <h3 className="font-bold">{({ create: "Create individual bill", edit: "Edit individual bill", cancel: "Cancel individual bill", override: "Override school fee" })[form.action]}</h3>
      {!form.bill && <label className="block text-sm">Student and billing period
        <select required className="block w-full border rounded p-2" value={form.anchor}
          onChange={e => setForm({ ...form, anchor: e.target.value })}>
          <option value="">Choose an issued school-fee invoice</option>
          {anchors.map(b => <option key={b.id} value={b.id}>{label(b)}</option>)}
        </select>
        <span className="text-xs text-slate-500">The selected invoice supplies the enrollment and period.</span>
      </label>}
      {form.bill && <p className="text-sm">{label(form.bill)}</p>}
      {(form.action === "create" || form.action === "edit") && <>
        <label className="block text-sm">Description
          <textarea required minLength={3} maxLength={500} className="block w-full border rounded p-2"
            placeholder="e.g. Replacement of lost mathematics textbook" value={form.description}
            onChange={e => setForm({ ...form, description: e.target.value })} /></label>
        <label className="block text-sm">Due date
          <input type="date" className="block border rounded p-2" value={form.due}
            onChange={e => setForm({ ...form, due: e.target.value })} /></label>
      </>}
      {form.action !== "cancel" && <label className="block text-sm">
        {form.action === "override" ? "Individual fee before discounts (₦)" : "Charge before discounts (₦)"}
        <input type="number" required={form.action !== "override"} min={form.action === "override" ? "0" : "0.01"}
          max="99999999.99" step="0.01" className="block border rounded p-2" value={form.amount}
          onChange={e => setForm({ ...form, amount: e.target.value })} />
        {form.action === "override" && <span className="text-xs text-slate-500">Leave blank to restore the class fee.</span>}
      </label>}
      {form.action === "cancel" && <p>Only bills without payment history or unresolved checkouts can be cancelled.</p>}
      <div className="book-tools"><button disabled={busy}>{busy ? "Saving…" : "Confirm"}</button>
        <button type="button" disabled={busy} onClick={() => setForm(null)}>Close</button></div>
    </form>}
    {history && <section className="border rounded p-3">
      <div className="flex justify-between"><h3 className="font-bold">History · {history.bill.invoice_number}</h3>
        <button onClick={() => setHistory(null)}>Close</button></div>
      {!history.rows.length && <p>No audit entries recorded.</p>}
      {history.rows.map(r => <div key={r.id} className="border-t py-2 text-sm">
        <p>{new Date(r.created_at).toLocaleString("en-GB", { timeZone: "Africa/Lagos" })} · {r.summary}</p>
        <p>Administrator · {r.actor_user_id || "System"}</p>
        {r.metadata?.description && <p>{r.metadata.description}</p>}
        {r.metadata?.amount != null && <p>Amount · {money(r.metadata.amount)}</p>}
      </div>)}
    </section>}
    <div className="overflow-x-auto"><table className="w-full text-left text-sm">
      <thead><tr>{["Student / invoice", "Description", "Billed", "Paid", "Balance", "Status", "Actions"].map(h =>
        <th key={h} className="border-b p-2">{h}</th>)}</tr></thead>
      <tbody>{individual.map(b => <tr key={b.id} className="border-b">
        <td className="p-2">{students.get(b.student_id)?.name}<br /><span className="text-xs">{b.invoice_number} · {b.session} · {b.term}</span></td>
        <td className="p-2">{b.description}</td><td className="p-2">{money(b.total_amount)}</td>
        <td className="p-2">{money(b.amount_paid)}</td><td className="p-2">{money(billOutstanding(b))}</td>
        <td className="p-2">{b.status.replaceAll("_", " ")}</td>
        <td className="p-2"><div className="book-tools">
          {b.status !== "cancelled" && <button disabled={busy} onClick={() => open("edit", b)}>Edit</button>}
          {!["cancelled", "paid", "partially_paid"].includes(b.status) && <button disabled={busy} onClick={() => open("cancel", b)}>Cancel</button>}
          <button disabled={busy} onClick={() => void showHistory(b)}>History</button>
        </div></td>
      </tr>)}</tbody>
    </table>{!individual.length && <p className="p-3 text-sm">No individual bills yet.</p>}</div>
    {anchors.some(b => b.fee_override_amount != null) && <section><h3 className="font-bold">Active fee overrides</h3>
      {anchors.filter(b => b.fee_override_amount != null).map(b => <div key={b.id} className="flex flex-wrap gap-3 border-t py-2 text-sm">
        <span>{label(b)} · {money(b.fee_override_amount)}</span>
        <button onClick={() => open("override", b)}>Change</button>
        <button onClick={() => void showHistory(b)}>History</button></div>)}</section>}
  </section>;
}
