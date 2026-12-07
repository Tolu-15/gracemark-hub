import assert from "node:assert/strict";
import { test } from "node:test";
import { discardRejectedAttendance, enqueue, flushQueue, getQueue, isNetworkFailure } from "./offlineQueue";
import { supabase } from "./supabase/client";

test("offline score saves survive failed retries and sync in order for the signed-in teacher", async t => {
  const storage = new Map<string, string>();
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
  } });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, "localStorage", original);
    else Reflect.deleteProperty(globalThis, "localStorage");
  });
  let owner = "teacher-a";
  t.mock.method(supabase.auth, "getSession", async () => ({ data: { session: { user: { id: owner }, access_token: owner + "-token" } } }));
  const score = (id: number) => ({ url: "/api/results/save", method: "POST", body: JSON.stringify({ id }), label: "Score sheet" });
  await enqueue(owner, score(1));
  await enqueue(owner, score(2));
  let status = 503;
  const sent: string[] = [];
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    assert.equal(new Headers(init.headers).get("authorization"), "Bearer teacher-a-token");
    sent.push(String(init.body));
    return Response.json({ error: "Sheet is locked" }, { status });
  });
  owner = "teacher-b";
  await flushQueue();
  assert.equal(sent.length, 0);
  owner = "teacher-a";
  await flushQueue();
  assert.equal(getQueue(owner).length, 2);
  status = 409;
  await flushQueue();
  assert.equal(getQueue(owner)[0].lastError, "Sheet is locked");
  status = 200;
  await flushQueue();
  assert.deepEqual(sent.slice(-2), [score(1).body, score(2).body]);
  assert.deepEqual(getQueue(owner), []);
});

test("offline attendance preserves conflicts, safely resumes guarded saves, and confirms server success", async t => {
  const storage = new Map<string, string>();
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
  } });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, "localStorage", original);
    else Reflect.deleteProperty(globalThis, "localStorage");
  });
  const owner = "teacher";
  t.mock.method(supabase.auth, "getSession", async () => ({
    data: { session: { user: { id: owner }, access_token: "teacher-token" } },
  }));
  const mark = (records: unknown[], action = "save_daily") => ({
    url: "/api/teacher/attendance", method: "POST", body: JSON.stringify({ action, records }), label: "Attendance",
  });
  const legacy = await enqueue(owner, mark([{ student_id: "pupil", am_present: true, pm_present: true }]));
  const morning = await enqueue(owner, mark([{ student_id: "pupil", am_present: true, expected_am: null }]));
  const afternoon = await enqueue(owner, mark([{ student_id: "pupil", pm_present: false, expected_pm: null }]));
  const summary = await enqueue(owner, mark([{
    student_id: "other", times_opened: 120, times_present: 3, expected_opened: null, expected_present: null,
  }], "save_summary"));
  let result = () => Response.json({ error: "Marks have changed" }, { status: 409 });
  const sent: unknown[] = [];
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    sent.push(init.body);
    return result();
  });
  await flushQueue();
  assert.equal(sent.length, 0);
  assert.match(getQueue(owner)[0].lastError ?? "", /without a saved baseline/);
  await discardRejectedAttendance(legacy.id);
  await Promise.all([flushQueue(), flushQueue()]);
  assert.deepEqual(sent, [morning.body]);
  assert.equal(getQueue(owner)[0].lastError, "Marks have changed");

  result = () => new Response("<html>Sign in</html>", { status: 200 });
  await flushQueue();
  assert.deepEqual(getQueue(owner).map((item) => item.id), [morning.id, afternoon.id, summary.id]);
  assert.match(getQueue(owner)[0].lastError ?? "", /Could not confirm/);

  result = () => Response.json({ ok: true });
  await Promise.all([flushQueue(), flushQueue()]);
  assert.deepEqual(sent.slice(-3), [morning.body, afternoon.body, summary.body]);
  assert.deepEqual(getQueue(owner), []);
});

test("offline classification distinguishes fetch failures from invalid server JSON", () => {
  assert.equal(isNetworkFailure(new TypeError("Failed to fetch")), true);
  assert.equal(isNetworkFailure(new DOMException("Timed out", "TimeoutError")), true);
  assert.equal(isNetworkFailure(new SyntaxError("Invalid JSON")), false);
  assert.equal(isNetworkFailure(new Error("Server rejected attendance")), false);
});
