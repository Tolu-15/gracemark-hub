import assert from "node:assert/strict";
import { test } from "node:test";
import { createHmac } from "node:crypto";
import { NextRequest } from "next/server";
import { secretForReference, schoolFeesPublicKey } from "./paystackAccounts";
import { inspectPaystackReference, getPaystackPublicKey } from "./financeServer";
import { POST as webhook } from "../app/api/paystack/webhook/route";
import * as db from "./supabase/server";

function keys(t: import("node:test").TestContext) {
  const values = {
    PAYSTACK_SECRET_KEY: "sk_test_old",
    PAYSTACK_SCRATCH_CARD_SECRET_KEY: "sk_test_card",
    PAYSTACK_SCRATCH_CARD_PUBLIC_KEY: "pk_test_card",
    PAYSTACK_SCHOOL_FEES_SECRET_KEY: "sk_test_school",
    PAYSTACK_SCHOOL_FEES_PUBLIC_KEY: "pk_test_school",
  };
  for (const [name, value] of Object.entries(values)) {
    const old = process.env[name];
    process.env[name] = value;
    t.after(() => { if (old === undefined) delete process.env[name]; else process.env[name] = old; });
  }
}

test("new checkouts select separate accounts and never fall back to the old key", async t => {
  keys(t);
  assert.equal(await getPaystackPublicKey(null), "pk_test_school");
  assert.equal(secretForReference("GMF-SCHOOL-one"), "sk_test_school");
  assert.equal(secretForReference("GMC-CARD-one"), "sk_test_card");
  assert.equal(secretForReference("GMF-old"), "sk_test_old");
  assert.equal(secretForReference("GMC-old"), "sk_test_old");
  delete process.env.PAYSTACK_SCHOOL_FEES_SECRET_KEY;
  assert.equal(schoolFeesPublicKey(), "");
  assert.equal(secretForReference("GMF-SCHOOL-one"), "");
  delete process.env.PAYSTACK_SCRATCH_CARD_SECRET_KEY;
  assert.equal(secretForReference("GMC-CARD-one"), "");
  process.env.PAYSTACK_SCHOOL_FEES_SECRET_KEY = "sk_live_school";
  assert.equal(schoolFeesPublicKey(), "");
});

test("verification uses exactly the account assigned to the reference, including old payments", async t => {
  keys(t);
  const expected = new Map([
    ["GMF-SCHOOL-one", "sk_test_school"],
    ["GMC-CARD-one", "sk_test_card"],
    ["GMF-old", "sk_test_old"],
    ["GMC-old", "sk_test_old"],
  ]);
  const fetch = t.mock.method(globalThis, "fetch", async (url: string | URL | Request, init?: RequestInit) => {
    const reference = String(url).split("/").at(-1)!;
    assert.equal(new Headers(init?.headers).get("Authorization"), "Bearer " + expected.get(reference));
    return Response.json({ status: true, data: { reference, status: "success", amount: 100000, currency: "NGN" } });
  });
  for (const reference of expected.keys()) assert.equal((await inspectPaystackReference(reference)).kind, "transaction");
  assert.equal(fetch.mock.callCount(), 4);
  delete process.env.PAYSTACK_SCHOOL_FEES_SECRET_KEY;
  await assert.rejects(inspectPaystackReference("GMF-SCHOOL-one"), /not configured/);
  assert.equal(fetch.mock.callCount(), 4);
});

test("a webhook signed by the other account is rejected before verification or recording", async t => {
  keys(t);
  t.mock.method(db, "getServiceClient", () => ({}) as any);
  const fetch = t.mock.method(globalThis, "fetch", async () => { throw new Error("Must not contact gateway"); });
  for (const [reference, secret] of [
    ["GMF-SCHOOL-one", "sk_test_card"],
    ["GMC-CARD-one", "sk_test_school"],
    ["GMF-SCHOOL-one", "sk_test_old"],
  ]) {
    const body = JSON.stringify({ event: "charge.success", data: { reference } });
    const req = new NextRequest("http://localhost/api/paystack/webhook", {
      method: "POST", body,
      headers: { "x-paystack-signature": createHmac("sha512", secret).update(body).digest("hex") },
    });
    assert.equal((await webhook(req)).status, 401);
  }
  assert.equal(fetch.mock.callCount(), 0);
});
