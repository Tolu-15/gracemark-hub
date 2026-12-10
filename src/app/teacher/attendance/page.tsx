"use client";

import { resolveAttendanceTotals } from "@/lib/attendanceTotals";
import { isAttendanceWeekday } from "@/lib/attendanceDate";
import { scheduleInitialLoad } from "@/lib/scheduleInitialLoad";
import React, { useState, useEffect, useCallback } from "react";
import { supabase, getAuthHeaders } from "@/lib/supabase/client";
import { enqueue, flushQueue, getQueue, isNetworkFailure, type QueuedRequest } from "@/lib/offlineQueue";
import AttendanceOverview from "@/components/shared/AttendanceOverview";
import OfflineQueueBanner from "@/components/shared/OfflineQueueBanner";
import { useOfflineQueue } from "@/components/shared/useOfflineQueue";
import { changedDailyMarks, changedManualTotals, type AttendanceMark, type DailyMarks, type ManualTotals } from "./draft";

const ATTENDANCE_URL = "/api/teacher/attendance";

interface AttendanceScope {
  class_id: string;
  term: string;
  session: string;
}

interface StudentAttendance extends DailyMarks, ManualTotals {
  student_id: string;
  name: string;
  admission_no: string;
  savedMarks: DailyMarks;
  savedTotals: ManualTotals;
  expectedOpened: number | null;
  expectedPresent: number | null;
  dailyPresentCount: number;
  hasDailyRecords: boolean;
}

function AttendanceMarkInput({ label, mark, disabled, onChange }: {
  label: string;
  mark: AttendanceMark;
  disabled: boolean;
  onChange: (mark: AttendanceMark) => void;
}) {
  return (
    <select
      aria-label={label}
      value={mark === null ? "" : String(mark)}
      disabled={disabled}
      onChange={(event) => onChange(event.target.value === "" ? null : event.target.value === "true")}
      className="px-2 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-800"
    >
      <option value="">Unrecorded</option>
      <option value="true">Present</option>
      <option value="false">Absent</option>
    </select>
  );
}

function restorePendingAttendance(
  students: StudentAttendance[],
  queue: QueuedRequest[],
  scope: AttendanceScope,
  date: string,
) {
  const byStudent = new Map(students.map((student) => [student.student_id, student]));
  for (const request of queue) {
    if (request.url !== ATTENDANCE_URL || request.method !== "POST" || request.lastError) continue;
    try {
      const { action, records } = JSON.parse(request.body);
      for (const record of records || []) {
        if (record.class_id !== scope.class_id || record.term !== scope.term || record.session !== scope.session) continue;
        const student = byStudent.get(record.student_id);
        if (!student) continue;
        if (action === "save_daily" && record.date === date) {
          const changesAm = "am_present" in record;
          const changesPm = "pm_present" in record;
          if (changesAm && !("expected_am" in record)) continue;
          if (changesPm && !("expected_pm" in record)) continue;
          if (changesAm) student.am = record.am_present;
          if (changesPm) student.pm = record.pm_present;
          student.savedMarks = { am: student.am, pm: student.pm };
        }
        if (action === "save_summary" && !student.hasDailyRecords && "expected_opened" in record && "expected_present" in record) {
          student.timesOpened = record.times_opened;
          student.timesPresent = record.times_present;
          student.savedTotals = { timesOpened: student.timesOpened, timesPresent: student.timesPresent };
          student.expectedOpened = student.timesOpened;
          student.expectedPresent = student.timesPresent;
        }
      }
    } catch {
      // The queue banner reports requests that could not be replayed.
    }
  }
}

export default function TeacherAttendancePage() {
  const [classes, setClasses] = useState<{ id: string; name: string }[]>([]);
  const [selectedClass, setSelectedClass] = useState("");
  const [activeTab, setActiveTab] = useState<"summary" | "daily">("summary");
  
  const [termInfo, setTermInfo] = useState<{ session: string; term: string; sessionId: string | null } | null>(null);
  const [termError, setTermError] = useState(false);
  const currentSession = termInfo?.session ?? "";
  const currentTerm = termInfo?.term ?? "";
  const currentSessionId = termInfo?.sessionId ?? null;
  const [classesLoaded, setClassesLoaded] = useState(false);
  const [classError, setClassError] = useState<string | null>(null);
  const [managedDays, setManagedDays] = useState<number | null>(null);
  const [recordedSessions, setRecordedSessions] = useState(0);
  const [defaultTimesOpened, setDefaultTimesOpened] = useState(120);

  const [selectedDate, setSelectedDate] = useState(() => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  });

  const dailyRegisterOpen = isAttendanceWeekday(selectedDate);
  const [students, setStudents] = useState<StudentAttendance[]>([]);
  const registerKey = JSON.stringify([selectedClass, selectedDate, currentTerm, currentSession]);
  const [loadedRegisterKey, setLoadedRegisterKey] = useState("");
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const registerReady = registerKey === loadedRegisterKey && !loading && !loadError;
  const exceedsTermTotal = managedDays !== null && recordedSessions > managedDays;
  const hasManualTotals = students.some((student) => !student.hasDailyRecords);
  const hasSummaryEdits = students.some((student) => !student.hasDailyRecords && changedManualTotals(student, student.savedTotals));
  const hasDailyEdits = students.some((student) => Object.keys(changedDailyMarks(student, student.savedMarks)).length > 0);
  const [saving, setSaving] = useState(false);
  const [saveStatus, setSaveStatus] = useState<{ type: "success" | "error"; text: string } | null>(null);
  const loadRequest = React.useRef<AbortController | null>(null);
  const queue = useOfflineQueue();
  const pendingAttendance = queue.filter((request) => request.url === ATTENDANCE_URL).length;
  const previousPending = React.useRef(0);

  const loadTermInfo = useCallback(async () => {
    setTermError(false);
    try {
      const res = await fetch("/api/terms");
      const data = await res.json();
      if (!res.ok || !data.ok || !data.current_term || !data.current_session) {
        throw new Error("Active academic term is unavailable.");
      }
      setTermInfo({
        session: data.current_session,
        term: data.current_term,
        sessionId: data.active_session_id ?? null,
      });
    } catch {
      setTermError(true);
    }
  }, []);

  useEffect(() => scheduleInitialLoad(loadTermInfo), [loadTermInfo]);

  const loadClasses = useCallback(async () => {
    if (!currentSession) return;
    setClassError(null);
    setClassesLoaded(false);
    try {
      const { data: sessionData } = await supabase.auth.getSession();
      const user = sessionData?.session?.user;
      if (!user) throw new Error("Sign in again to load your classes.");

      const { data: profile, error: profileError } = await supabase
        .from("users")
        .select("id")
        .eq("auth_id", user.id)
        .maybeSingle();
      if (profileError) throw profileError;
      const teacherIds = [...new Set([user.id, profile?.id || user.id])];

      let assignments = supabase
        .from("class_teacher_assignments")
        .select("class_id, classes(id, name)")
        .in("teacher_user_id", teacherIds)
        .eq("status", "active");
      if (currentSessionId) assignments = assignments.eq("academic_session_id", currentSessionId);

      const [assigned, direct] = await Promise.all([
        assignments,
        supabase.from("classes").select("id, name").in("class_teacher_id", teacherIds),
      ]);
      if (assigned.error && direct.error) throw assigned.error;
      const byId = new Map<string, { id: string; name: string }>();
      for (const row of assigned.data ?? []) {
        const cls = Array.isArray(row.classes) ? row.classes[0] : row.classes;
        if (cls?.name) byId.set(cls.id, cls);
      }
      for (const cls of direct.data ?? []) byId.set(cls.id, cls);

      const list = [...byId.values()];
      setClasses(list);
      setSelectedClass((current) => byId.has(current) ? current : list[0]?.id || "");
      setClassesLoaded(true);
    } catch {
      setClassError("Could not load your classes.");
    }
  }, [currentSession, currentSessionId]);

  const loadAttendance = useCallback(async () => {
    if (!selectedClass || !currentTerm || !currentSession) return;
    loadRequest.current?.abort();
    const request = new AbortController();
    loadRequest.current = request;
    setLoading(true);
    setLoadError(null);
    try {
      const query = new URLSearchParams({
        class_id: selectedClass, term: currentTerm, session: currentSession, date: selectedDate,
      });
      const res = await fetch(`${ATTENDANCE_URL}?${query}`, {
        headers: await getAuthHeaders(),
        signal: request.signal,
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || "Failed to load attendance.");
      const { data: sessionData } = await supabase.auth.getSession();
      if (request.signal.aborted) return;

      setManagedDays(data.managedDays ?? null);
      setRecordedSessions(data.totalSessionsRecorded ?? 0);
      const serverOpened = data.managedDays ?? data.students?.[0]?.timesOpened ?? 120;
      setDefaultTimesOpened(serverOpened);
      const nextStudents: StudentAttendance[] = (data.students || []).map((student: {
        student_id: string;
        name: string;
        admission_no: string;
        am: AttendanceMark;
        pm: AttendanceMark;
        timesOpened: number;
        timesPresent: number;
        dailyPresentCount?: number;
        hasDailyRecords?: boolean;
        savedSummaryOpened?: number | null;
        savedSummaryPresent?: number | null;
      }) => {
        const savedMarks = { am: student.am ?? null, pm: student.pm ?? null };
        const savedTotals = { timesPresent: student.timesPresent ?? 0, timesOpened: student.timesOpened ?? serverOpened };
        return {
          student_id: student.student_id,
          name: student.name,
          admission_no: student.admission_no,
          ...savedMarks,
          ...savedTotals,
          savedMarks,
          savedTotals,
          expectedOpened: student.savedSummaryOpened ?? null,
          expectedPresent: student.savedSummaryPresent ?? null,
          dailyPresentCount: student.dailyPresentCount ?? 0,
          hasDailyRecords: student.hasDailyRecords ?? false,
        };
      });
      restorePendingAttendance(
        nextStudents, getQueue(sessionData.session?.user.id),
        { class_id: selectedClass, term: currentTerm, session: currentSession }, selectedDate,
      );
      setStudents(nextStudents);
      setLoadedRegisterKey(registerKey);
    } catch (err) {
      if (!request.signal.aborted) {
        setLoadError(err instanceof Error ? err.message : "Failed to load attendance.");
      }
    } finally {
      if (!request.signal.aborted) setLoading(false);
    }
  }, [selectedClass, selectedDate, currentTerm, currentSession, registerKey]);

  useEffect(() => scheduleInitialLoad(loadClasses), [loadClasses]);

  useEffect(() => {
    const cancel = scheduleInitialLoad(loadAttendance);
    return () => {
      cancel();
      loadRequest.current?.abort();
    };
  }, [loadAttendance]);

  useEffect(() => {
    const synced = previousPending.current > 0 && pendingAttendance === 0;
    previousPending.current = pendingAttendance;
    if (synced && !saving && !hasDailyEdits && !hasSummaryEdits) return scheduleInitialLoad(loadAttendance);
  }, [pendingAttendance, saving, hasDailyEdits, hasSummaryEdits, loadAttendance]);

  useEffect(() => {
    if (!hasDailyEdits && !hasSummaryEdits) return;
    function protectDraft(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = "";
    }
    window.addEventListener("beforeunload", protectDraft);
    return () => window.removeEventListener("beforeunload", protectDraft);
  }, [hasDailyEdits, hasSummaryEdits]);

  function changeRegister(change: () => void) {
    if ((hasDailyEdits || hasSummaryEdits) && !window.confirm("Discard unsaved attendance changes?")) return;
    setSaveStatus(null);
    setStudents((previous) => previous.map((student) => ({ ...student, ...student.savedMarks, ...student.savedTotals })));
    change();
  }

  function markAllSessions(marks: Partial<DailyMarks>) {
    setStudents((previous) => previous.map((student) => ({ ...student, ...marks })));
  }

  function resetDay() {
    setStudents((previous) => previous.map((student) => ({ ...student, ...student.savedMarks })));
  }

  function markSession(studentId: string, session: "am" | "pm", mark: AttendanceMark) {
    setStudents((previous) => previous.map((student) =>
      student.student_id === studentId ? { ...student, [session]: mark } : student
    ));
  }

  function handleMarkAllFullSummary() {
    setStudents((previous) => previous.map((student) =>
      student.hasDailyRecords ? student : { ...student, timesPresent: student.timesOpened }
    ));
  }

  function handleSetClassTimesOpened(timesOpened: number) {
    setDefaultTimesOpened(timesOpened);
    setStudents((previous) => previous.map((student) => student.hasDailyRecords ? student : {
      ...student,
      timesOpened,
      timesPresent: Math.min(student.timesPresent, timesOpened),
    }));
  }

  function editManualTotals(studentId: string, changes: Partial<ManualTotals>) {
    setStudents((previous) => previous.map((student) => student.student_id === studentId
      ? { ...student, ...changes } : student));
  }

  async function saveAttendance(mode: "daily" | "summary") {
    if (saving || !registerReady) return;
    const scope = { class_id: selectedClass, term: currentTerm, session: currentSession };
    const records = mode === "daily"
      ? students.flatMap((student) => {
          const patch = changedDailyMarks(student, student.savedMarks);
          return Object.keys(patch).length
            ? [{ student_id: student.student_id, ...scope, date: selectedDate, ...patch }]
            : [];
        })
      : students.filter((student) => !student.hasDailyRecords && changedManualTotals(student, student.savedTotals))
          .map((student) => ({
            student_id: student.student_id,
            ...scope,
            times_opened: student.timesOpened,
            times_present: student.timesPresent,
            expected_opened: student.expectedOpened,
            expected_present: student.expectedPresent,
          }));
    if (!records.length || (mode === "daily" && !dailyRegisterOpen)) return;

    setSaving(true);
    setSaveStatus(null);
    const method = "POST";
    const body = JSON.stringify({ action: mode === "daily" ? "save_daily" : "save_summary", records, ...scope });
    const label = mode === "daily" ? `Daily attendance — ${selectedDate}` : `Term attendance summary — ${currentTerm}`;
    const saveBaseline = () => {
      const editedStudents = new Set(records.map((record) => record.student_id));
      setStudents((previous) => previous.map((student) => {
        if (!editedStudents.has(student.student_id)) return student;
        return mode === "daily"
          ? { ...student, savedMarks: { am: student.am, pm: student.pm } }
          : {
              ...student,
              savedTotals: { timesOpened: student.timesOpened, timesPresent: student.timesPresent },
              expectedOpened: student.timesOpened,
              expectedPresent: student.timesPresent,
            };
      }));
    };

    try {
      const { data: sessionData } = await supabase.auth.getSession();
      const userId = sessionData.session?.user.id;
      if (!userId) throw new Error("Sign in again to save attendance.");

      const queueSave = async () => {
        await enqueue(userId, { url: ATTENDANCE_URL, method, body, label });
        saveBaseline();
        setSaveStatus({ type: "success", text: "Attendance is saved on this device and waiting to sync." });
      };

      if (!navigator.onLine || getQueue(userId).some((request) => request.url === ATTENDANCE_URL)) {
        await queueSave();
        if (navigator.onLine) {
          await flushQueue();
          await loadAttendance();
        }
        return;
      }

      const headers = { "Content-Type": "application/json", ...(await getAuthHeaders()) };
      let res: Response;
      try {
        res = await fetch(ATTENDANCE_URL, { method, headers, body });
      } catch (err) {
        if (!isNetworkFailure(err)) throw err;
        await queueSave();
        return;
      }
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.ok !== true) throw new Error(data.error || "Failed to save attendance.");

      saveBaseline();
      setSaveStatus({
        type: "success",
        text: mode === "daily" ? `Daily register for ${selectedDate} saved.` : "Term attendance summary saved.",
      });
      await loadAttendance();
    } catch (err) {
      setSaveStatus({ type: "error", text: err instanceof Error ? err.message : "Failed to save attendance." });
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-6 max-w-7xl mx-auto">
      <OfflineQueueBanner />
      {/* Header */}
      <div className="bg-white border border-slate-200/80 rounded-2xl p-4 sm:p-6 shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <h2 className="text-xl font-bold text-slate-900 tracking-tight">
              Class Attendance
            </h2>
            <span className="px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-indigo-50 text-indigo-700 border border-indigo-200">
              {currentSession} • {currentTerm.toUpperCase()}
            </span>
          </div>
          <p className="text-xs sm:text-sm text-slate-500 mt-1">
            {activeTab === "summary"
              ? "Enter term totals for students without daily marks. Saved daily marks determine the other totals."
              : "Daily Register: record morning (AM) and afternoon (PM) attendance."}
          </p>
        </div>

        {/* Tab Switcher & Save Action */}
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center bg-slate-100 p-1 rounded-xl">
            <button
              type="button"
              disabled={saving}
              onClick={() => activeTab !== "summary" && changeRegister(() => setActiveTab("summary"))}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                activeTab === "summary"
                  ? "bg-white text-slate-900 shadow-xs"
                  : "text-slate-600 hover:text-slate-900"
              }`}
            >
              ⚡ Fast Term Summary
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={() => activeTab !== "daily" && changeRegister(() => setActiveTab("daily"))}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                activeTab === "daily"
                  ? "bg-white text-slate-900 shadow-xs"
                  : "text-slate-600 hover:text-slate-900"
              }`}
            >
              Daily Register
            </button>
          </div>

          <button
            type="button"
            onClick={() => void saveAttendance(activeTab)}
            disabled={saving || !registerReady || students.length === 0 || (activeTab === "daily" ? !dailyRegisterOpen || !hasDailyEdits : !hasSummaryEdits)}
            className="px-4 py-2 bg-slate-900 hover:bg-slate-800 text-white rounded-xl text-xs font-bold shadow-xs transition-colors cursor-pointer disabled:opacity-50 flex items-center gap-2"
          >
            {saving ? (
              <>
                <svg className="animate-spin h-3.5 w-3.5 text-white" viewBox="0 0 24 24">
                  <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" fill="none" />
                  <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8H4z" />
                </svg>
                Saving…
              </>
            ) : activeTab === "summary" ? (
              "Save Term Totals"
            ) : (
              "Save Daily Register"
            )}
          </button>
        </div>
      </div>

      {/* Notifications */}
      {saveStatus && (
        <div
          role={saveStatus.type === "error" ? "alert" : "status"}
          className={`p-3.5 rounded-xl text-xs font-semibold flex items-center gap-2 ${
            saveStatus.type === "error"
              ? "bg-rose-50 text-rose-700 border border-rose-200"
              : "bg-emerald-50 text-emerald-700 border border-emerald-200"
          }`}
        >
          <span>{saveStatus.type === "error" ? "⚠️" : "✓"}</span>
          <span>{saveStatus.text}</span>
          {saveStatus.type === "error" && (
            <button
              type="button"
              className="underline"
              onClick={() => changeRegister(() => void loadAttendance())}
            >
              Reload attendance
            </button>
          )}
        </div>
      )}

      {/* Controls Bar */}
      <div className="bg-white border border-slate-200/80 rounded-2xl p-4 shadow-xs flex flex-wrap items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-4">
          <div className="flex flex-col gap-1">
            <label htmlFor="attendance-class" className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
              Select Class
            </label>
            <select
              id="attendance-class"
              value={selectedClass}
              disabled={saving}
              onChange={(e) => changeRegister(() => setSelectedClass(e.target.value))}
              className="px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-semibold text-slate-800 focus:outline-none focus:ring-1 focus:ring-slate-900 min-w-[160px]"
            >
              {classes.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </div>

          {activeTab === "daily" ? (
            <div className="flex flex-col gap-1">
              <label htmlFor="attendance-date" className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                Attendance Date
              </label>
              <input
                id="attendance-date"
                type="date"
                value={selectedDate}
                disabled={saving}
                onChange={(e) => changeRegister(() => setSelectedDate(e.target.value))}
                className="px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-semibold text-slate-800 focus:outline-none focus:ring-1 focus:ring-slate-900"
              />
            </div>
          ) : (
            <div className="flex flex-col gap-1">
              <label htmlFor="attendance-opened" className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                School Sessions Opened (Term Total)
              </label>
              <div className="flex items-center gap-2">
                <input
                  id="attendance-opened"
                  type="number"
                  min="0"
                  max="250"
                  step="1"
                  disabled={saving || !registerReady}
                  readOnly={managedDays !== null || !hasManualTotals}
                  value={defaultTimesOpened}
                  onChange={(e) => handleSetClassTimesOpened(Math.max(0, Math.min(250, Math.trunc(Number(e.target.value)))))}
                  className="w-24 px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-semibold text-slate-800 focus:outline-none focus:ring-1 focus:ring-slate-900"
                />
                <span className="text-[11px] text-slate-500 font-medium">
                  {managedDays === null ? "sessions per term" : "Set in Academic Setup"}
                </span>
              </div>
            </div>
          )}
        </div>

        {/* Quick action buttons */}
        <div className="flex flex-wrap items-center gap-2">
          {activeTab === "daily" ? (
            <>
              <button
                type="button"
                onClick={() => markAllSessions({ am: true })}
                disabled={!dailyRegisterOpen || !registerReady || saving}
                className="disabled:opacity-50 px-3.5 py-1.5 bg-emerald-50 text-emerald-800 rounded-xl text-xs font-semibold border border-emerald-200"
              >
                Mark All AM Present
              </button>
              <button
                type="button"
                onClick={() => markAllSessions({ pm: true })}
                disabled={!dailyRegisterOpen || !registerReady || saving}
                className="disabled:opacity-50 px-3.5 py-1.5 bg-emerald-50 text-emerald-800 rounded-xl text-xs font-semibold border border-emerald-200"
              >
                Mark All PM Present
              </button>
              <button
                type="button"
                onClick={() => markAllSessions({ am: true, pm: true })}
                disabled={!dailyRegisterOpen || !registerReady || saving}
                className="disabled:opacity-50 px-3.5 py-1.5 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 rounded-xl text-xs font-semibold border border-emerald-200 transition-colors cursor-pointer"
              >
                Mark All Present (Full Day)
              </button>
              <button
                type="button"
                onClick={() => markAllSessions({ am: false, pm: false })}
                disabled={!dailyRegisterOpen || !registerReady || saving}
                className="disabled:opacity-50 px-3.5 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-xs font-semibold transition-colors cursor-pointer"
              >
                Mark All Absent
              </button>
              <button
                type="button"
                onClick={resetDay}
                disabled={!dailyRegisterOpen || !registerReady || !hasDailyEdits || saving}
                className="px-3.5 py-1.5 text-slate-700 rounded-xl text-xs font-semibold border border-slate-200 disabled:opacity-50"
              >
                Undo Unsaved Marks
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                onClick={handleMarkAllFullSummary}
                disabled={!registerReady || saving || !hasManualTotals}
                className="disabled:opacity-50 px-3.5 py-1.5 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 rounded-xl text-xs font-semibold border border-emerald-200 transition-colors cursor-pointer"
              >
                Set All to 100% Present
              </button>
              <div className="text-[11px] text-slate-400 italic">
                Applies to manual totals
              </div>
            </>
          )}
        </div>
      </div>

      {registerReady && (
        <div className={`rounded-xl border px-4 py-3 text-xs ${
          exceedsTermTotal ? "border-amber-200 bg-amber-50 text-amber-900" : "border-slate-200 bg-white text-slate-700"
        }`}>
          <dl className="flex flex-wrap gap-x-6 gap-y-1">
            <div className="flex items-baseline gap-2">
              <dt>Class sessions recorded (AM + PM)</dt>
              <dd className="font-bold tabular-nums">{recordedSessions}</dd>
            </div>
            <div className="flex items-baseline gap-2">
              <dt>Configured term sessions</dt>
              <dd className="font-bold tabular-nums">{managedDays ?? "Not set"}</dd>
            </div>
          </dl>
          {exceedsTermTotal && (
            <p className="mt-1 font-semibold" role="status">
              Recorded sessions exceed the configured term total. Review the register and the term total in Academic Setup.
            </p>
          )}
        </div>
      )}

      {selectedClass && (
        <AttendanceOverview classId={selectedClass} session={currentSession} term={currentTerm} refresh={saveStatus} />
      )}

      {/* Main Table */}
      <div className="bg-white border border-slate-200/80 rounded-2xl shadow-xs overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse min-w-[700px]">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                <th className="px-5 py-4 w-12 text-center">#</th>
                <th className="px-5 py-4">Student</th>
                <th className="px-4 py-4">Admission No</th>

                {activeTab === "daily" ? (
                  <>
                    <th className="px-6 py-4 text-center min-w-[130px]">Morning (AM)</th>
                    <th className="px-6 py-4 text-center min-w-[130px]">Afternoon (PM)</th>
                    <th className="px-6 py-4 text-center min-w-[150px]">Selected Date</th>
                    <th className="px-6 py-4 text-center">Term Sessions Present</th>
                    <th className="px-6 py-4 text-center">Term Sessions Opened</th>
                  </>
                ) : (
                  <>
                    <th className="px-4 py-4 text-center">Sessions Opened</th>
                    <th className="px-4 py-4 text-center">Sessions Present</th>
                    <th className="px-4 py-4 text-center">Sessions Absent</th>
                    <th className="px-6 py-4 text-center">Attendance %</th>
                    <th className="px-4 py-4 text-center">Quick Adjust</th>
                  </>
                )}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-xs text-slate-700">
              {activeTab === "daily" && !dailyRegisterOpen ? (
                <tr>
                  <td colSpan={8} className="px-6 py-12 text-center text-slate-500">
                    Choose a date from Monday through Friday to record attendance.
                  </td>
                </tr>
              ) : termError || classError || loadError ? (
                <tr>
                  <td colSpan={8} className="px-6 py-12 text-center text-slate-500">
                    <span>{termError ? "Could not load the active academic term." : classError ?? loadError}</span>{" "}
                    <button type="button" className="underline" onClick={termError ? loadTermInfo : classError ? loadClasses : loadAttendance}>
                      Retry
                    </button>
                  </td>
                </tr>
              ) : !registerReady ? (
                <tr>
                  <td colSpan={8} className="px-6 py-12 text-center text-slate-400">
                    {!classesLoaded || selectedClass ? "Loading attendance…" : "No classes assigned for this session."}
                  </td>
                </tr>
              ) : students.length === 0 ? (
                <tr>
                  <td colSpan={8} className="px-6 py-12 text-center text-slate-400">
                    No students found in this class.
                  </td>
                </tr>
              ) : (
                students.map((s, idx) => {
                  const hasTermTotal = s.hasDailyRecords || s.expectedOpened !== null || changedManualTotals(s, s.savedTotals);
                  const { absent } = resolveAttendanceTotals({
                    storedOpened: s.timesOpened, manualPresent: s.timesPresent,
                  });
                  const pct = hasTermTotal && s.timesOpened > 0
                    ? Math.round((s.timesPresent / s.timesOpened) * 1000) / 10 : null;
                  const sessionsPresent = Number(s.am === true) + Number(s.pm === true);
                  const markedSessions = Number(s.am !== null) + Number(s.pm !== null);
                  const edited = Object.keys(changedDailyMarks(s, s.savedMarks)).length > 0;

                  return (
                    <tr key={s.student_id} className="hover:bg-slate-50/70 transition-colors">
                      <td className="px-5 py-4 text-slate-400 font-mono text-[11px] text-center">
                        {idx + 1}
                      </td>
                      <td className="px-5 py-4 font-bold text-slate-900">
                        {s.name}
                      </td>
                      <td className="px-4 py-4 font-mono text-slate-600 font-medium">
                        {s.admission_no}
                      </td>

                      {activeTab === "daily" ? (
                        <>
                          <td className="px-6 py-4 text-center">
                            <AttendanceMarkInput
                              label={`Morning attendance for ${s.name}`}
                              mark={s.am}
                              disabled={saving}
                              onChange={(mark) => markSession(s.student_id, "am", mark)}
                            />
                          </td>
                          <td className="px-6 py-4 text-center">
                            <AttendanceMarkInput
                              label={`Afternoon attendance for ${s.name}`}
                              mark={s.pm}
                              disabled={saving}
                              onChange={(mark) => markSession(s.student_id, "pm", mark)}
                            />
                          </td>
                          <td className="px-6 py-4 text-center">
                            {markedSessions === 0 ? "Unrecorded" : `${sessionsPresent} present · ${markedSessions} marked`}
                            {edited && <span className="block text-slate-500">Unsaved</span>}
                          </td>
                          <td className="px-6 py-4 text-center font-bold text-slate-900 text-sm">
                            {s.dailyPresentCount}
                          </td>
                          <td className="px-6 py-4 text-center text-slate-500 font-medium">
                            {s.timesOpened}
                          </td>
                        </>
                      ) : (
                        <>
                          <td className="px-4 py-4 text-center">
                            <input
                              aria-label={`Sessions opened for ${s.name}`}
                              type="number"
                              min="0"
                              max="250"
                              step="1"
                              disabled={saving}
                              readOnly={managedDays !== null || s.hasDailyRecords}
                              value={s.timesOpened}
                              onChange={(e) => {
                                const timesOpened = Math.max(0, Math.min(250, Math.trunc(Number(e.target.value))));
                                editManualTotals(s.student_id, { timesOpened, timesPresent: Math.min(s.timesPresent, timesOpened) });
                              }}
                              className="w-20 px-2 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-center font-medium text-slate-800 focus:ring-1 focus:ring-slate-900"
                            />
                          </td>
                          <td className="px-4 py-4 text-center">
                            <input
                              aria-label={`Sessions present for ${s.name}`}
                              type="number"
                              min="0"
                              max={s.timesOpened}
                              step="1"
                              disabled={saving}
                              readOnly={s.hasDailyRecords}
                              value={s.timesPresent}
                              onChange={(e) => {
                                const timesPresent = Math.min(s.timesOpened, Math.max(0, Math.trunc(Number(e.target.value))));
                                editManualTotals(s.student_id, { timesPresent });
                              }}
                              className="w-20 px-2 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-center font-bold text-slate-900 focus:ring-1 focus:ring-slate-900"
                            />
                          </td>
                          <td className="px-4 py-4 text-center font-medium text-slate-500">
                            {hasTermTotal ? absent : "—"}
                          </td>
                          <td className="px-6 py-4 text-center">
                            {pct === null ? "—" : <span
                              className={`px-2.5 py-1 rounded-full text-[11px] font-bold ${
                                pct >= 85
                                  ? "bg-emerald-50 text-emerald-700 border border-emerald-200"
                                  : pct >= 70
                                  ? "bg-amber-50 text-amber-700 border border-amber-200"
                                  : "bg-rose-50 text-rose-700 border border-rose-200"
                              }`}
                            >
                              {pct}%
                            </span>}
                          </td>
                          <td className="px-4 py-4 text-center">
                            {s.hasDailyRecords ? "Daily Register" : <div className="flex items-center justify-center gap-1.5">
                              <button
                                type="button"
                                title="Minus 1 session"
                                disabled={saving}
                                onClick={() => editManualTotals(s.student_id, { timesPresent: Math.max(0, s.timesPresent - 1) })}
                                className="px-2.5 py-1 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg text-xs font-bold cursor-pointer"
                              >
                                -1
                              </button>
                              <button
                                type="button"
                                title="Full Attendance"
                                disabled={saving}
                                onClick={() => editManualTotals(s.student_id, { timesPresent: s.timesOpened })}
                                className="px-2.5 py-1 bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200 rounded-lg text-xs font-bold cursor-pointer"
                              >
                                100%
                              </button>
                            </div>}
                          </td>
                        </>
                      )}
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
