import assert from "node:assert/strict";
import { test } from "node:test";
import { validateFeeItems, readFeeItems, feeItemsTotal } from "./feeItems";

test("custom items retain admin names and order with an exact total", () => {
  const items = validateFeeItems([{ name: " Books ", amount: "12000.25" }, { name: "Bus service", amount: "4500.10" }]);
  assert.deepEqual(items, [{ name: "Books", amount: 12000.25 }, { name: "Bus service", amount: 4500.10 }]);
  assert.equal(feeItemsTotal(items), 16500.35);
  assert.deepEqual(readFeeItems({ fee_items: items, tuition_amount: 16500.35, exam_levy: 999 }), items);
});

test("empty, invalid and duplicate items cannot produce a bill", () => {
  for (const value of [[], null, [{ name: "", amount: 100 }], [{ name: "Books", amount: -1 }],
    [{ name: "Books", amount: "" }], [{ name: "Books", amount: 1.001 }], [{ name: "Books", amount: Infinity }],
    [{ name: "Books", amount: 100000000 }], [{ name: "Books", amount: 20 }, { name: " books ", amount: 30 }]]) {
    assert.throws(() => validateFeeItems(value));
  }
});

test("existing schedules preserve their original nonzero items until edited", () => {
  assert.deepEqual(readFeeItems({ tuition_amount: 40000, exam_levy: 2000, development_levy: 0 }), [
    { name: "Tuition fee", amount: 40000 }, { name: "Examination levy", amount: 2000 },
  ]);
  assert.deepEqual(readFeeItems(null), []);
});
