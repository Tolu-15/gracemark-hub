"use client";
import React, { useState, useEffect } from "react";
import { supabase, getAuthHeaders } from "@/lib/supabase/client";
import { formatCurrency, getStudentCurrentInvoice } from "@/lib/schoolFinance";
import type { Books } from "@/lib/feeBooks";
export default function ManualPayment({
  students,
  loadData,
}: {
  students: Books["students"];
  loadData: () => void;
}) {
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [formData, setFormData] = useState({
    student_id: "",
    amount: "",
    payment_gateway: "cash",
    notes: "",
  });
  const [saving, setSaving] = useState(false);
  const [summary, setSummary] = useState<{
    studentId: string;
    currentTermAmount: number;
    balanceBroughtForward: number;
    outstandingBalance: number;
  } | null>(null);
  const studentId = formData.student_id;
  useEffect(() => {
    if (!studentId || !isModalOpen) return;
    let cancelled = false;
    getStudentCurrentInvoice(studentId).then((fin) => {
      if (!cancelled && fin) setSummary({ ...fin, studentId });
    });
    return () => {
      cancelled = true;
    };
  }, [studentId, isModalOpen]);

  async function handleRecordPayment(e: React.FormEvent) {
    e.preventDefault();
    if (!formData.student_id || !formData.amount) {
      alert("Please select a student and enter an amount.");
      return;
    }

    if (
      !confirm(
        "Post " +
          formatCurrency(formData.amount) +
          " to " +
          students.find((s) => s.id === studentId)?.name +
          "?",
      )
    )
      return;
    setSaving(true);
    try {
      const body = JSON.stringify({
        student_id: formData.student_id,
        amount: Number(formData.amount),
        method: formData.payment_gateway,
        notes: formData.notes,
      });
      const {
        data: { session },
      } = await supabase.auth.getSession();
      if (!session)
        throw new Error("Sign in again before recording a payment.");
      const fingerprint = await crypto.subtle.digest(
        "SHA-256",
        new TextEncoder().encode(body),
      );
      const digest = Array.from(new Uint8Array(fingerprint), (byte) =>
        byte.toString(16).padStart(2, "0"),
      ).join("");
      const storageKey = `manual-payment:${session.user.id}:${digest}`;
      const requestKey =
        sessionStorage.getItem(storageKey) || crypto.randomUUID();
      sessionStorage.setItem(storageKey, requestKey);
      // The server finds/creates the invoice, records the payment and applies the fee-lock policy.
      const res = await fetch("/api/admin/finance/manual-payment", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": requestKey,
          ...(await getAuthHeaders()),
        },
        body,
      });
      const json = await res.json();
      if (!res.ok || !json.ok)
        throw new Error(json.error || "Could not record payment.");
      sessionStorage.removeItem(storageKey);

      setIsModalOpen(false);
      setSummary(null);
      setFormData({
        student_id: "",
        amount: "",
        payment_gateway: "cash",
        notes: "",
      });
      alert(
        `Payment recorded. Receipt ${json.receipt_number}. Remaining balance ${formatCurrency(json.outstanding_balance)}.`,
      );
      loadData();
    } catch (err: any) {
      alert("Error recording payment: " + err.message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div>
      <button
        className="rounded-lg bg-slate-900 text-white px-3 py-2 font-semibold"
        onClick={() => setIsModalOpen(true)}
      >
        Record manual payment
      </button>
      {/* Record Payment Modal */}
      {isModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-950/55 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-2xl max-w-md max-h-[90dvh] overflow-auto w-full p-6 shadow-2xl space-y-4">
            <h3 className="text-lg font-bold text-slate-900">
              Record Offline / Manual Payment
            </h3>

            <form
              onSubmit={handleRecordPayment}
              className="space-y-4 text-xs font-medium text-slate-700"
            >
              <div>
                <label className="block text-slate-500 font-semibold mb-1">
                  Select Student
                </label>
                <select
                  required
                  value={formData.student_id}
                  onChange={(e) => {
                    setSummary(null);
                    setFormData({
                      ...formData,
                      student_id: e.target.value,
                      amount: "",
                    });
                  }}
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-xl focus:outline-none"
                >
                  <option value="">Choose student…</option>
                  {students.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name} ({s.admission})
                    </option>
                  ))}
                </select>
              </div>

              {summary && summary.studentId === studentId && (
                <div
                  className="space-y-1 bg-slate-50 p-3 rounded-xl"
                  role="status"
                >
                  <p className="flex justify-between">
                    Balance brought forward{" "}
                    <strong>
                      {formatCurrency(summary.balanceBroughtForward)}
                    </strong>
                  </p>
                  <p className="flex justify-between">
                    This term’s fees{" "}
                    <strong>{formatCurrency(summary.currentTermAmount)}</strong>
                  </p>
                  <p className="flex justify-between text-slate-950">
                    Outstanding balance{" "}
                    <strong>
                      {formatCurrency(summary.outstandingBalance)}
                    </strong>
                  </p>
                  {summary.balanceBroughtForward > 0 && (
                    <p className="pt-1 text-amber-800">
                      This payment will cover the oldest unpaid fees first.
                    </p>
                  )}
                </div>
              )}
              <div>
                <label className="block text-slate-500 font-semibold mb-1">
                  Amount Paid (₦)
                </label>
                <input
                  type="number"
                  min="0.01"
                  step="0.01"
                  required
                  value={formData.amount}
                  onChange={(e) =>
                    setFormData({ ...formData, amount: e.target.value })
                  }
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-xl focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-slate-500 font-semibold mb-1">
                  Payment Method
                </label>
                <select
                  value={formData.payment_gateway}
                  onChange={(e) =>
                    setFormData({
                      ...formData,
                      payment_gateway: e.target.value,
                    })
                  }
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-xl focus:outline-none"
                >
                  <option value="cash">Cash in School</option>
                  <option value="bank_transfer">Direct Bank Transfer</option>
                  <option value="pos">POS Terminal</option>
                </select>
              </div>

              <div>
                <label className="block text-slate-500 font-semibold mb-1">
                  Notes / Teller #
                </label>
                <input
                  type="text"
                  value={formData.notes}
                  onChange={(e) =>
                    setFormData({ ...formData, notes: e.target.value })
                  }
                  placeholder="Optional reference notes…"
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-xl focus:outline-none"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-200">
                <button
                  type="button"
                  onClick={() => {
                    setSummary(null);
                    setIsModalOpen(false);
                  }}
                  className="px-4 py-2 border border-slate-300 rounded-xl hover:bg-slate-100 transition"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-4 py-2 bg-slate-900 text-white rounded-xl hover:bg-slate-800 transition font-semibold"
                >
                  {saving ? "Recording…" : "Confirm Payment"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
