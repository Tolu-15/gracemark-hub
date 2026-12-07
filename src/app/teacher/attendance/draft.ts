export type AttendanceMark = boolean | null;

export interface DailyMarks {
  am: AttendanceMark;
  pm: AttendanceMark;
}

export function changedDailyMarks(marks: DailyMarks, saved: DailyMarks) {
  return {
    ...(marks.am === saved.am ? {} : { am_present: marks.am, expected_am: saved.am }),
    ...(marks.pm === saved.pm ? {} : { pm_present: marks.pm, expected_pm: saved.pm }),
  };
}

export interface ManualTotals {
  timesPresent: number;
  timesOpened: number;
}

export function changedManualTotals(totals: ManualTotals, saved: ManualTotals) {
  return totals.timesOpened !== saved.timesOpened || totals.timesPresent !== saved.timesPresent;
}
