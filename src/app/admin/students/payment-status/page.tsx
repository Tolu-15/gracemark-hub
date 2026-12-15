"use client";

import { scheduleInitialLoad } from "@/lib/scheduleInitialLoad";
import React, { useState, useEffect, useCallback } from "react";
import { supabase } from "@/lib/supabase/client";
import { ClassRecord } from "@/types/database";
import { getCurrentAcademicSessionAndTerm, getInvoicesByStudent } from "@/lib/schoolFinance";
import { feeBalance, studentFeeStatus, TERM_NAMES } from "@/lib/feeBalances";
import { getAcademicSessions } from "@/lib/academicSessions";
import StudentFeeAccount from "@/components/admin/StudentFeeAccount";

interface StudentPaymentItem {
  id: string;
  name: string;
  admission_no: string;
  class_id?: string;
  className?: string;
  broughtForward: number;
  currentTerm: number;
  total_amount: number;
  amount_paid: number;
  balance: number;
  status: ReturnType<typeof studentFeeStatus>;
}

export default function AdminPaymentStatusPage() {
  const [items, setItems] = useState<StudentPaymentItem[]>([]);
  const [classes, setClasses] = useState<ClassRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [session, setSession] = useState("");
  const [term, setTerm] = useState("term1");
  const [sessions, setSessions] = useState<string[]>([]);
  const [selected, setSelected] = useState<StudentPaymentItem | null>(null);
  const loadSequence = React.useRef(0);
  const period = TERM_NAMES[term] + " · " + session;
  const [failed, setFailed] = useState(false);
  const [filterClass, setFilterClass] = useState("");
  const [filterStatus, setFilterStatus] = useState("");
  const [searchQuery, setSearchQuery] = useState("");

  const loadData = useCallback(async () => {
    const sequence = ++loadSequence.current;
    setLoading(true);
    try {
      setFailed(false);
      const [classesRes, studentsResCanonical, invMap, active, academicSessions] = await Promise.all([
        supabase.from("classes").select("id, name").order("name"),
        supabase.from("students").select("id, full_name, admission_no, current_class_id, classes:current_class_id(name)").order("full_name"),
        getInvoicesByStudent(),
        getCurrentAcademicSessionAndTerm(),
        getAcademicSessions(),
      ]);
      if (sequence !== loadSequence.current) return;
      const names = [...new Set([...academicSessions.map(s => s.name), active.session].filter(Boolean))].sort().reverse();
      setSessions(names);
      if (!session) {
        if (!names.length) throw new Error("No academic session configured.");
        setSession(active.session || names[0]);
        setTerm(active.termCode);
        return;
      }

      let rawStudents: any[] = (studentsResCanonical.data as any[]) || [];
      if (studentsResCanonical.error) {
        const { data: legacyStds, error: legacyError } = await supabase
          .from("students")
          .select("id, name, admission_no, class_id, classes:class_id(name)")
          .order("name");
        if (legacyError) throw legacyError;
        rawStudents = (legacyStds as any[]) || [];
      }

      if (sequence !== loadSequence.current) return;
      if (classesRes.error) throw classesRes.error;
      setClasses(classesRes.data || []);

      const list: StudentPaymentItem[] = (rawStudents || []).map((s: any) => {
        const summary = feeBalance(invMap.get(s.id) || [], session, term);
        const { totalAmount: total, amountPaid: paid, outstandingBalance: balance } = summary;
        const status = studentFeeStatus(summary);

        return {
          id: s.id,
          name: s.full_name || s.name || "Student",
          admission_no: s.admission_no || "",
          class_id: s.current_class_id || s.class_id || "",
          className: s.classes?.name || "Unassigned",
          broughtForward: summary.balanceBroughtForward,
          currentTerm: summary.currentTermAmount,
          total_amount: total,
          amount_paid: paid,
          balance,
          status,
        };
      });

      setItems(list);
    } catch (err) {
      if (sequence !== loadSequence.current) return;
      setFailed(true);
      console.error("Payment status load error:", err);
    } finally {
      if (sequence === loadSequence.current) setLoading(false);
    }
  }, [session, term]);

  useEffect(() => scheduleInitialLoad(loadData), [loadData]);

  const filteredItems = items.filter((item) => {
    if (filterClass && item.class_id !== filterClass) return false;
    if (filterStatus && item.status !== filterStatus) return false;
    if (searchQuery) {
      const q = searchQuery.toLowerCase();
      const matchName = item.name.toLowerCase().includes(q);
      const matchAdm = item.admission_no.toLowerCase().includes(q);
      return matchName || matchAdm;
    }
    return true;
  });

  return (
    <div className="space-y-6 max-w-7xl mx-auto">
      <div className="bg-white border border-slate-200/80 rounded-2xl p-4 sm:p-6 shadow-xs">
        <h2 className="text-xl font-bold text-slate-900 tracking-tight">
          Student Fees & Payment Status
        </h2>
        <p className="text-xs sm:text-sm text-slate-500 mt-0.5">
          {period} · Current recorded balances for bills through this period; includes earlier unpaid fees.
        </p>
      </div>

      <div className="flex flex-wrap gap-4 rounded-xl bg-white border p-4">
        <label className="text-sm">Session <select aria-label="Academic session" className="border rounded p-2 ml-2" value={session} onChange={e => setSession(e.target.value)}>
          {sessions.map(name => <option key={name}>{name}</option>)}
        </select></label>
        <label className="text-sm">Term <select aria-label="Academic term" className="border rounded p-2 ml-2" value={term} onChange={e => setTerm(e.target.value)}>
          {Object.entries(TERM_NAMES).map(([code, name]) => <option key={code} value={code}>{name}</option>)}
        </select></label>
      </div>
      {/* Filters */}
      <div className="bg-white border border-slate-200/80 rounded-2xl p-4 shadow-xs flex flex-wrap items-center gap-3">
        <div className="relative flex-1 min-w-[240px]">
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search by student name or admission number…"
            className="w-full px-3.5 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs text-slate-800 focus:outline-none focus:ring-1 focus:ring-slate-900 focus:bg-white"
          />
        </div>

        <div className="w-48 shrink-0">
          <select
            value={filterClass}
            onChange={(e) => setFilterClass(e.target.value)}
            className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-semibold text-slate-800 focus:outline-none focus:ring-1 focus:ring-slate-900 focus:bg-white"
          >
            <option value="">All Classes</option>
            {classes.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </div>

        <div className="w-44 shrink-0">
          <select
            value={filterStatus}
            onChange={(e) => setFilterStatus(e.target.value)}
            className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-semibold text-slate-800 focus:outline-none focus:ring-1 focus:ring-slate-900 focus:bg-white"
          >
            <option value="">All Payment Statuses</option>
            <option value="FULLY PAID">Fully Paid</option>
            <option value="PARTIALLY PAID">Partially Paid</option>
            <option value="UNPAID">Unpaid</option>
            <option value="NOT BILLED">Not billed</option>
          </select>
        </div>
      </div>

      {/* Payment Table */}
      <div className="bg-white border border-slate-200/80 rounded-2xl shadow-xs overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                <th className="px-6 py-3.5">Student</th>
                <th className="px-4 py-3.5">Admission No</th>
                <th className="px-4 py-3.5">Current class</th>
                <th className="px-4 py-3.5">Balance brought forward</th>
                <th className="px-4 py-3.5">This term’s fees</th>
                <th className="px-4 py-3.5">Total billed</th>
                <th className="px-4 py-3.5">Paid towards this term</th>
                <th className="px-4 py-3.5">Outstanding Balance</th>
                <th className="px-6 py-3.5 text-right">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-xs text-slate-700">
              {loading ? (
                <tr>
                  <td colSpan={9} className="px-6 py-12 text-center text-slate-400">
                    Loading student fee statuses…
                  </td>
                </tr>
              ) : failed ? (
                <tr><td colSpan={9} role="alert" className="p-6 text-center text-red-700">Could not load student balances. Please refresh.</td></tr>
              ) : filteredItems.length === 0 ? (
                <tr>
                  <td colSpan={9} className="px-6 py-12 text-center text-slate-400">
                    No records match your filter.
                  </td>
                </tr>
              ) : (
                filteredItems.map((item) => (
                  <tr key={item.id} className="hover:bg-slate-50/60 transition-colors">
                    <td className="px-6 py-3.5 font-bold text-slate-900">
                      <button className="text-left underline text-indigo-700 hover:text-indigo-900" onClick={() => setSelected(item)}>{item.name}</button>
                    </td>
                    <td className="px-4 py-3.5 font-mono text-slate-600 font-medium">
                      {item.admission_no}
                    </td>
                    <td className="px-4 py-3.5 font-semibold text-slate-800">
                      {item.className}
                    </td>
                    <td className="px-4 py-3.5 font-semibold text-amber-700">
                      ₦{item.broughtForward.toLocaleString("en-NG", { minimumFractionDigits: 2 })}
                    </td>
                    <td className="px-4 py-3.5">
                      ₦{item.currentTerm.toLocaleString("en-NG", { minimumFractionDigits: 2 })}
                    </td>
                    <td className="px-4 py-3.5 font-semibold text-slate-900">
                      ₦{item.total_amount.toLocaleString("en-NG", { minimumFractionDigits: 2 })}
                    </td>
                    <td className="px-4 py-3.5 text-emerald-600 font-semibold">
                      ₦{item.amount_paid.toLocaleString("en-NG", { minimumFractionDigits: 2 })}
                    </td>
                    <td className="px-4 py-3.5 text-amber-600 font-semibold">
                      ₦{item.balance.toLocaleString("en-NG", { minimumFractionDigits: 2 })}
                    </td>
                    <td className="px-6 py-3.5 text-right">
                      <span
                        className={`inline-flex px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wide border ${item.status === "FULLY PAID"
                            ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                            : item.status === "PARTIALLY PAID"
                              ? "bg-amber-50 text-amber-700 border-amber-200"
                              : item.status === "NOT BILLED" ? "bg-slate-50 text-slate-600 border-slate-200" : "bg-rose-50 text-rose-700 border-rose-200"
                          }`}
                      >
                        {item.status}
                      </span>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
      {selected && <StudentFeeAccount student={selected} onClose={() => setSelected(null)} onChanged={loadData} />}
    </div>
  );
}
