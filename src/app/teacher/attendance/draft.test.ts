import assert from "node:assert/strict";
import { test } from "node:test";
import { changedDailyMarks, changedManualTotals } from "./draft";

test("a saved morning roll call sends only the edited session", () => {
  const baseline = { am: null, pm: null };
  assert.deepEqual(changedDailyMarks({ am: true, pm: null }, baseline), {
    am_present: true,
    expected_am: null,
  });
  assert.deepEqual(changedDailyMarks({ am: true, pm: false }, { am: true, pm: null }), {
    pm_present: false,
    expected_pm: null,
  });
});

test("undo sends nothing and clearing a saved mark sends an explicit null", () => {
  const baseline = { am: false, pm: null };
  assert.deepEqual(changedDailyMarks(baseline, baseline), {});
  assert.deepEqual(changedDailyMarks({ am: null, pm: null }, baseline), {
    am_present: null,
    expected_am: false,
  });
});

test("only changed manual totals are eligible to save", () => {
  const baseline = { timesOpened: 20, timesPresent: 0 };
  assert.equal(changedManualTotals({ ...baseline }, baseline), false);
  assert.equal(changedManualTotals({ timesOpened: 0, timesPresent: 0 }, baseline), true);
  assert.equal(changedManualTotals({ timesOpened: 20, timesPresent: 1 }, baseline), true);
});
