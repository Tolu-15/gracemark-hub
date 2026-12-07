import assert from "node:assert/strict";
import test from "node:test";
import { isAttendanceWeekday } from "./attendanceDate";

test("attendance accepts weekdays and rejects weekends and invalid calendar dates", () => {
  for (const day of ["2026-12-04", "2026-12-07", "2024-02-29"]) {
    assert.equal(isAttendanceWeekday(day), true, day);
  }
  for (const day of ["2026-12-05", "2026-12-06", "2026-02-30", "2026-12-07T00:00Z", "", null]) {
    assert.equal(isAttendanceWeekday(day), false, String(day));
  }
});
