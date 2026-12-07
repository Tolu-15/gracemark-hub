import type { ApiActor } from "./apiAuth";
import { isAttendanceWeekday } from "./attendanceDate";

export async function loadDailyAttendance(
  service: ApiActor["service"],
  enrollmentIds: string[],
  term: string,
  selectedDate?: string | null
) {
  const dayMarks = new Map<string, { am: boolean; pm: boolean }>();
  const presentCounts = new Map<string, number>();
  const dates = new Set<string>();
  const pageSize = 500;

  if (!enrollmentIds.length) return { dayMarks, presentCounts, dates };

  for (let offset = 0; ; offset += pageSize) {
    const { data: rows, error } = await service
      .from("attendance_records")
      .select("enrollment_id, am_present, pm_present, date")
      .in("enrollment_id", enrollmentIds)
      .eq("term", term)
      .order("enrollment_id")
      .order("date")
      .range(offset, offset + pageSize - 1);
    if (error) throw error;

    for (const row of rows || []) {
      if (!isAttendanceWeekday(row.date)) continue;
      dates.add(row.date);
      const present = Number(row.am_present) + Number(row.pm_present);
      presentCounts.set(row.enrollment_id, (presentCounts.get(row.enrollment_id) ?? 0) + present);
      if (row.date === selectedDate) {
        dayMarks.set(row.enrollment_id, { am: row.am_present, pm: row.pm_present });
      }
    }
    if (!rows || rows.length < pageSize) break;
  }
  return { dayMarks, presentCounts, dates };
}
