import type { ApiActor } from "./apiAuth";
import { monthEnd } from "./attendanceOverview";
import { isAttendanceWeekday } from "./attendanceDate";

export async function loadDailyAttendance(
  service: ApiActor["service"],
  enrollmentIds: string[],
  term: string,
  selectedDate?: string | null,
  overviewMonth?: string
) {
  const dayMarks = new Map<string, { am: boolean | null; pm: boolean | null }>();
  const presentCounts = new Map<string, number>();
  const markedCounts = new Map<string, number>();
  const dates = new Set<string>();
  const sessions = new Set<string>();
  const overviewMarks = new Map<string, Record<string, { am: boolean | null; pm: boolean | null }>>();
  const pageSize = 500;

  if (!enrollmentIds.length) return { dayMarks, presentCounts, markedCounts, dates, overviewMarks, sessionsRecorded: 0 };

  for (let offset = 0; ; offset += pageSize) {
    let query = service
      .from("attendance_records")
      .select("enrollment_id, am_present, pm_present, date")
      .in("enrollment_id", enrollmentIds)
      .eq("term", term);
    if (overviewMonth) query = query.gte("date", overviewMonth + "-01").lte("date", monthEnd(overviewMonth));
    const { data: rows, error } = await query
      .order("enrollment_id")
      .order("date")
      .range(offset, offset + pageSize - 1);
    if (error) throw error;

    for (const row of rows || []) {
      if (!isAttendanceWeekday(row.date)) continue;
      const amMarked = typeof row.am_present === "boolean";
      const pmMarked = typeof row.pm_present === "boolean";
      const marked = Number(amMarked) + Number(pmMarked);
      if (!marked) continue;
      if (overviewMonth) {
        const marks = overviewMarks.get(row.date) ?? {};
        marks[row.enrollment_id] = { am: row.am_present, pm: row.pm_present };
        overviewMarks.set(row.date, marks);
      }
      dates.add(row.date);
      if (amMarked) sessions.add(row.date + "/am");
      if (pmMarked) sessions.add(row.date + "/pm");
      const present = Number(row.am_present === true) + Number(row.pm_present === true);
      markedCounts.set(row.enrollment_id, (markedCounts.get(row.enrollment_id) ?? 0) + marked);
      presentCounts.set(row.enrollment_id, (presentCounts.get(row.enrollment_id) ?? 0) + present);
      if (row.date === selectedDate) {
        dayMarks.set(row.enrollment_id, { am: row.am_present, pm: row.pm_present });
      }
    }
    if (!rows || rows.length < pageSize) break;
  }
  return { dayMarks, presentCounts, markedCounts, dates, overviewMarks, sessionsRecorded: sessions.size };
}
