// Attendance dates are calendar dates, so classify them independently of the device time zone.
export function isAttendanceWeekday(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith("0000-")) {
    return false;
  }
  const date = new Date(value + "T00:00:00Z");
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
    return false;
  }
  const day = date.getUTCDay();
  return day >= 1 && day <= 5;
}
