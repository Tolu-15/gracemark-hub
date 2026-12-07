interface AttendanceTotalsInput {
  managedOpened?: number | null;
  storedOpened?: number | null;
  termOpened?: number | null;
  sessionsRecorded?: number;
  markedSessions?: number;
  dailyPresent?: number;
  manualPresent?: number | null;
}

export const DEFAULT_ATTENDANCE_SESSIONS = 120;

export function resolveAttendanceTotals({
  managedOpened,
  storedOpened,
  termOpened,
  sessionsRecorded = 0,
  markedSessions,
  dailyPresent,
  manualPresent,
}: AttendanceTotalsInput) {
  const present = dailyPresent ?? manualPresent ?? 0;
  const fallbackOpened = markedSessions ?? (sessionsRecorded || DEFAULT_ATTENDANCE_SESSIONS);
  const unmanagedOpened = storedOpened ?? termOpened ?? fallbackOpened;
  const opened = managedOpened ?? (dailyPresent === undefined
    ? unmanagedOpened
    : Math.max(unmanagedOpened, markedSessions ?? 0, present));
  return { opened, present, absent: Math.max(0, opened - present) };
}
