import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveAttendanceTotals } from "./attendanceTotals";

test("attendance totals honor a managed school calendar and use weekday marks over a stale summary", () => {
  assert.deepEqual(resolveAttendanceTotals({
    managedOpened: 120,
    storedOpened: 60,
    markedSessions: 5,
    dailyPresent: 3,
    manualPresent: 0,
  }), { opened: 120, present: 3, absent: 117 });
});

test("attendance totals keep explicit zero and summary-only values", () => {
  assert.deepEqual(resolveAttendanceTotals({
    storedOpened: 0,
    termOpened: 120,
    manualPresent: 0,
  }), { opened: 0, present: 0, absent: 0 });
  assert.deepEqual(resolveAttendanceTotals({
    storedOpened: 60,
    termOpened: 120,
    manualPresent: 54,
  }), { opened: 60, present: 54, absent: 6 });
});

test("weekday marks establish the minimum unmanaged sessions opened", () => {
  const evidence = { markedSessions: 3, dailyPresent: 0, sessionsRecorded: 4 };
  assert.deepEqual(resolveAttendanceTotals(evidence), { opened: 3, present: 0, absent: 3 });
  assert.deepEqual(resolveAttendanceTotals({
    ...evidence,
    storedOpened: 1,
  }), { opened: 3, present: 0, absent: 3 });
});
