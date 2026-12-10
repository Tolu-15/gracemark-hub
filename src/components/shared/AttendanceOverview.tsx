"use client";

import { useEffect, useState } from "react";
import { getAuthHeaders } from "@/lib/supabase/client";
import type { AttendanceOverviewDay, AttendanceStatus } from "@/lib/attendanceOverview";

type Overview = {
  calendarConfigured: boolean;
  students: { studentId: string; name: string; admissionNo: string }[];
  days: AttendanceOverviewDay[];
};

const statusStyles: Record<AttendanceStatus, string> = {
  Recorded: "bg-emerald-50 text-emerald-800",
  Partial: "bg-amber-50 text-amber-900",
  Missing: "bg-rose-50 text-rose-800",
};
const field = "mt-1 block w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm";
const dateFormat = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" });
const markLabel = (mark?: boolean | null) => mark === true ? "✓ Present" : mark === false ? "Absent" : "Unmarked";

export default function AttendanceOverview({ classId, session, term, refresh }: {
  classId: string;
  session: string;
  term: string;
  refresh?: unknown;
}) {
  const [month, setMonth] = useState(() => new Intl.DateTimeFormat("sv-SE", { timeZone: "Africa/Lagos" }).format(new Date()).slice(0, 7));
  const [status, setStatus] = useState("All");
  const [student, setStudent] = useState("");
  const [retry, setRetry] = useState(0);
  const [result, setResult] = useState<{ key: string; data?: Overview; error?: string }>();
  const query = new URLSearchParams({ class_id: classId, session, term, overview_month: month }).toString();
  const key = query + "&refresh=" + retry;
  const canLoad = Boolean(classId && session && term && month);

  useEffect(() => {
    if (!canLoad) return;
    const controller = new AbortController();
    async function load() {
      try {
        const response = await fetch("/api/teacher/attendance?" + query, {
          headers: await getAuthHeaders(), signal: controller.signal, cache: "no-store",
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "Could not load attendance.");
        if (!controller.signal.aborted) setResult({ key, data });
      } catch (error) {
        if (!controller.signal.aborted) {
          setResult({ key, error: error instanceof Error ? error.message : "Could not load attendance." });
        }
      }
    }
    void load();
    return () => controller.abort();
  }, [canLoad, key, query, refresh]);

  const current = canLoad && result?.key === key ? result : undefined;
  const data = current?.data;
  const selectedStudent = data?.students.some((item) => item.studentId === student) ? student : "";
  const rows = data?.days.filter((day) => status === "All" || day.status === status) ?? [];

  return (
    <section className="space-y-4 rounded-2xl border border-slate-200 bg-white p-4 sm:p-6" aria-label="Attendance Overview">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-bold text-slate-900">Attendance Overview</h2>
        <button type="button" disabled={!canLoad} onClick={() => setRetry((value) => value + 1)}
          className="rounded-lg border border-slate-200 px-3 py-1.5 text-sm font-medium disabled:opacity-50">
          Refresh
        </button>
      </div>
      <div className="grid gap-3 sm:grid-cols-3">
        <label className="text-sm font-medium">
          Month
          <input type="month" className={field} value={month} onChange={(event) => setMonth(event.target.value)} />
        </label>
        <label className="text-sm font-medium">
          Class date status
          <select className={field} value={status} onChange={(event) => setStatus(event.target.value)}>
            <option value="All">All dates</option>
            {Object.keys(statusStyles).map((value) => <option key={value}>{value}</option>)}
          </select>
        </label>
        <label className="text-sm font-medium">
          Student
          <select className={field} value={selectedStudent} onChange={(event) => setStudent(event.target.value)}>
            <option value="">Whole class</option>
            {data?.students.map(({ studentId, name, admissionNo }) => (
              <option key={studentId} value={studentId}>{name}{admissionNo ? " (" + admissionNo + ")" : ""}</option>
            ))}
          </select>
        </label>
      </div>
      {!canLoad && <p className="text-sm text-slate-600">Select a class and month to view attendance.</p>}
      {canLoad && !current && <p role="status" className="text-sm text-slate-600">Loading saved attendance…</p>}
      {current?.error && <p role="alert" className="text-sm text-rose-700">{current.error}</p>}
      {data && (
        <>
          <p className="text-sm text-slate-600">
            {data.calendarConfigured
              ? "Missing dates are weekdays within the term. Check holidays and school closures when reviewing gaps."
              : "Term start and end dates are needed to identify missing weekdays. Showing dates with saved marks."}
          </p>
          {rows.length === 0 ? <p className="text-sm text-slate-600">No dates match this view.</p> : (
            <div className="overflow-x-auto">
              <table className="w-full whitespace-nowrap text-left text-sm">
                <thead className="bg-slate-50 text-slate-700">
                  <tr>
                    <th scope="col" className="px-3 py-2">Date</th>
                    <th scope="col" className="px-3 py-2">Class status</th>
                    <th scope="col" className="px-3 py-2">{selectedStudent ? "AM" : "Attendance sessions"}</th>
                    {selectedStudent && <th scope="col" className="px-3 py-2">PM</th>}
                  </tr>
                </thead>
                <tbody>
                  {rows.map(({ date, status: dayStatus, present, absent, unmarked, marks }) => (
                    <tr key={date} className="border-b border-slate-100">
                      <th scope="row" className="px-3 py-2 font-medium">{dateFormat.format(new Date(date))}</th>
                      <td className="px-3 py-2"><span className={"rounded-full px-2 py-1 text-xs font-semibold " + statusStyles[dayStatus]}>{dayStatus}</span></td>
                      {selectedStudent ? (
                        <>
                          <td className="px-3 py-2">{markLabel(marks[selectedStudent]?.am)}</td>
                          <td className="px-3 py-2">{markLabel(marks[selectedStudent]?.pm)}</td>
                        </>
                      ) : (
                        <td className="px-3 py-2">
                          {dayStatus === "Missing" ? "No attendance saved" : present + " present · " + absent + " absent · " + unmarked + " unmarked"}
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </section>
  );
}
