"use client";

import { useEffect, useState } from "react";
import AttendanceOverview from "@/components/shared/AttendanceOverview";
import { supabase } from "@/lib/supabase/client";

export default function AdminAttendancePage() {
  const [classes, setClasses] = useState<{ id: string; name: string }[]>([]);
  const [classId, setClassId] = useState("");
  const [active, setActive] = useState<{ session: string; term: string }>();
  const [error, setError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const [response, list] = await Promise.all([
          fetch("/api/terms", { signal: controller.signal }),
          supabase.from("classes").select("id, name").order("name").abortSignal(controller.signal),
        ]);
        const data = await response.json();
        if (!response.ok || !data.ok || !data.current_session || !data.current_term) {
          throw new Error("Active academic term is unavailable.");
        }
        if (list.error) throw new Error("Could not load classes.");
        if (controller.signal.aborted) return;
        setClasses(list.data ?? []);
        setClassId(list.data?.[0]?.id ?? "");
        setActive({ session: data.current_session, term: data.current_term });
      } catch (error) {
        if (!controller.signal.aborted) setError(error instanceof Error ? error.message : "Could not load attendance.");
      }
    }
    void load();
    return () => controller.abort();
  }, []);

  return (
    <div className="mx-auto max-w-7xl space-y-4">
      <h1 className="text-xl font-bold text-slate-900">Attendance</h1>
      {error ? <p role="alert" className="text-sm text-rose-700">{error}</p> : !active ? (
        <p role="status" className="text-sm text-slate-600">Loading classes…</p>
      ) : (
        <>
          <div className="flex flex-wrap items-end gap-4 rounded-2xl border border-slate-200 bg-white p-4">
            <label className="text-sm font-medium text-slate-700">
              Class
              <select className="mt-1 block min-w-40 rounded-lg border border-slate-200 bg-white px-3 py-2"
                value={classId} onChange={(event) => setClassId(event.target.value)}>
                {classes.length === 0 && <option value="">No classes available</option>}
                {classes.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
              </select>
            </label>
            <p className="py-2 text-sm text-slate-600">{active.session} · {active.term.toUpperCase()}</p>
          </div>
          <AttendanceOverview classId={classId} session={active.session} term={active.term} />
        </>
      )}
    </div>
  );
}
