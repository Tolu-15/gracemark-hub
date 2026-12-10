import { isAttendanceWeekday } from "./attendanceDate";

export type AttendanceStatus = "Recorded" | "Partial" | "Missing";
export type SessionMarks = { am: boolean | null; pm: boolean | null };
export type AttendanceOverviewDay = {
  date: string;
  status: AttendanceStatus;
  present: number;
  absent: number;
  unmarked: number;
  marks: Record<string, SessionMarks>;
};

export function isAttendanceMonth(month: string) {
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(month) && !month.startsWith("0000-");
}

export function monthEnd(month: string) {
  const last = new Date(month + "-01T00:00:00Z");
  last.setUTCMonth(last.getUTCMonth() + 1, 0);
  return month + "-" + last.getUTCDate();
}

export function buildAttendanceOverview(
  month: string,
  start: string | null | undefined,
  end: string | null | undefined,
  roster: { studentId: string; enrollmentId: string }[],
  marksByDate: Map<string, Record<string, SessionMarks>>,
  today = new Intl.DateTimeFormat("sv-SE", { timeZone: "Africa/Lagos" }).format(new Date())
) {
  const days: AttendanceOverviewDay[] = [];
  const calendarConfigured = Boolean(start && end);
  const lastDay = Number(monthEnd(month).slice(-2));
  for (let day = 1; day <= lastDay; day++) {
    const date = month + "-" + String(day).padStart(2, "0");
    if (!isAttendanceWeekday(date)) continue;
    const saved = marksByDate.get(date);
    const expected = start && end && date >= start && date <= end && date <= today;
    if (!saved && (!expected || !roster.length)) continue;

    const marks: Record<string, SessionMarks> = {};
    let present = 0;
    let absent = 0;
    for (const student of roster) {
      const mark = saved?.[student.enrollmentId];
      if (!mark) continue;
      marks[student.studentId] = mark;
      present += Number(mark.am === true) + Number(mark.pm === true);
      absent += Number(mark.am === false) + Number(mark.pm === false);
    }
    const unmarked = roster.length * 2 - present - absent;
    const status = present + absent === 0 ? "Missing" : unmarked > 0 ? "Partial" : "Recorded";
    days.push({ date, status, present, absent, unmarked, marks });
  }
  return { calendarConfigured, days };
}
