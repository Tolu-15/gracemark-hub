import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test, type TestContext } from "node:test";
import { NextRequest } from "next/server";
import { POST as webhook } from "../app/api/paystack/webhook/route";
import * as email from "./email";
import * as database from "./supabase/server";
import * as settings from "./systemSettings";

const secret = "sk_test_webhook_fixture";
const amount = 1000;

function charge(reference: string, signingKey = secret) {
  const body = JSON.stringify({ event: "charge.success", data: { reference } });
  return new NextRequest("http://localhost/api/paystack/webhook", {
    method: "POST",
    headers: { "x-paystack-signature": createHmac("sha512", signingKey).update(body).digest("hex") },
    body,
  });
}

type Row = Record<string, unknown>;

function purchase(reference: string, student: string) {
  return { reference, student_id: student, academic_session_id: "session", term_code: "term1", amount,
    status: "pending", card_id: null as string | null, academic_sessions: { name: "2026/2027" } };
}

function fixture(t: TestContext, purchases: ReturnType<typeof purchase>[]) {
  const previousKey = process.env.PAYSTACK_SECRET_KEY;
  process.env.PAYSTACK_SECRET_KEY = secret;
  t.after(() => {
    if (previousKey === undefined) delete process.env.PAYSTACK_SECRET_KEY;
    else process.env.PAYSTACK_SECRET_KEY = previousKey;
  });

  const cards: Row[] = [];
  const tables: Record<string, Row[]> = { scratch_card_purchases: purchases, scratch_cards: cards, students: [] };
  const gatewayAmounts = new Map<string, number>(purchases.map(row => [row.reference, row.amount * 100]));
  const gateway = t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    assert.equal(url.origin, "https://api.paystack.co");
    assert.ok(url.pathname.startsWith("/transaction/verify/"));
    assert.equal(new Headers(init?.headers).get("Authorization"), `Bearer ${secret}`);
    const reference = decodeURIComponent(url.pathname.split("/").at(-1) ?? "");
    const paid = gatewayAmounts.get(reference);
    return paid === undefined
      ? Response.json({ status: false }, { status: 404 })
      : Response.json({ status: true, data: {
        reference, status: "success", amount: paid, currency: "NGN", customer: { email: "parent@example.test" },
      } });
  });
  const receipt = t.mock.method(email, "sendCustomEmail", async (_params: Parameters<typeof email.sendCustomEmail>[0]) => {});
  t.mock.method(settings, "getCardSettings", async () => ({ price: amount, viewsAllowed: 1, onlineEnabled: true }));
  const blocked = new Set<string>();

  t.mock.method(database, "getServiceClient", () => ({
    from(table: string) {
      assert.ok(table in tables, `Unexpected database access to ${table}`);
      const rows = tables[table];
      const filters: ((row: Row) => boolean)[] = [];
      let update: Row | undefined;
      let insert: Row | undefined;

      function execute() {
        if (insert) {
          const value = insert;
          if (table === "scratch_cards") {
            const scope = ["student_id", "academic_session_id", "term_code"];
            if (rows.some(row => row.payment_reference === value.payment_reference)) {
              return { data: [], error: { code: "23505", message: "payment_reference unique constraint" } };
            }
            if (rows.some(row => scope.every(key => row[key] === value[key]))) {
              return { data: [], error: { code: "23505", message: "uq_scratch_card_open" } };
            }
          }
          const row = { id: `${table}-${rows.length}`, ...value };
          rows.push(row);
          return { data: [row], error: null };
        }

        const data = rows.filter(row => filters.every(filter => filter(row)));
        if (update) {
          if (data.some(row => blocked.has(String(row.reference)))) {
            return { data: [], error: { code: "XX000", message: "Payment update unavailable" } };
          }
          data.forEach(row => Object.assign(row, update));
        }
        return { data, error: null };
      }

      const query = {
        select() { return query; },
        eq(key: string, value: unknown) { filters.push(row => row[key] === value); return query; },
        in(key: string, values: unknown[]) { filters.push(row => values.includes(row[key])); return query; },
        insert(value: Row) { insert = value; return query; },
        update(value: Row) { update = value; return query; },
        async maybeSingle() {
          const { data, error } = execute();
          return { data: data[0] ?? null, error };
        },
        async single() { return query.maybeSingle(); },
        then(resolve: (result: ReturnType<typeof execute>) => unknown) {
          return Promise.resolve(execute()).then(resolve);
        },
      };
      return query;
    },
  }));
  return { cards, receipt, blocked, gateway, gatewayAmounts };
}

test("a signed Paystack webhook only acknowledges scratch-card payments the app records", async t => {
  const order = purchase("GMC-one", "pupil-one");
  const { blocked, cards, gateway, gatewayAmounts, receipt } = fixture(t, [order]);
  assert.equal((await webhook(charge(order.reference, "wrong-secret"))).status, 401);
  assert.equal(gateway.mock.callCount(), 0);

  gatewayAmounts.set("GMC-missing-order", amount * 100);
  assert.equal((await webhook(charge("GMC-missing-order"))).status, 503);
  gatewayAmounts.set(order.reference, 1);
  assert.equal((await webhook(charge(order.reference))).status, 503);
  assert.equal(order.status, "pending");
  assert.equal(cards.length, 0);

  gatewayAmounts.set(order.reference, amount * 100);
  blocked.add(order.reference);
  assert.equal((await webhook(charge(order.reference))).status, 500);
  assert.equal(order.status, "pending");
  assert.equal(receipt.mock.callCount(), 0);
  blocked.delete(order.reference);
  assert.equal((await webhook(charge(order.reference))).status, 200);
  assert.equal((await webhook(charge(order.reference))).status, 200);
  assert.equal(order.status, "success");
  assert.equal(cards.length, 1);
  assert.equal(order.card_id, cards[0].id);
  assert.equal(receipt.mock.callCount(), 1);
});

test("concurrent signed charges and webhook replays activate one card per payer", async t => {
  const purchases = Array.from({ length: 20 }, (_, i) => purchase(`GMC-${i}`, `pupil-${i}`));
  const extra = purchase("GMC-second-charge", purchases[0].student_id);
  const { cards, receipt } = fixture(t, [...purchases, extra]);
  const responses = await Promise.all(purchases.flatMap(order => [
    webhook(charge(order.reference)), webhook(charge(order.reference)),
  ]));
  assert.ok(responses.every(response => response.status === 200));
  assert.equal(cards.length, purchases.length);
  assert.equal(receipt.mock.callCount(), purchases.length);
  for (const order of purchases) {
    const card = cards.find(row => row.payment_reference === order.reference);
    assert.ok(card);
    assert.equal(card.student_id, order.student_id);
    assert.equal(order.status, "success");
    assert.equal(order.card_id, card.id);
  }

  assert.equal((await webhook(charge(extra.reference))).status, 200);
  assert.equal((await webhook(charge(extra.reference))).status, 200);
  assert.equal(extra.status, "duplicate");
  assert.equal(extra.card_id, null);
  assert.equal(cards.length, purchases.length);
  assert.equal(receipt.mock.callCount(), purchases.length + 1);
  const [{ message }] = receipt.mock.calls.at(-1)!.arguments;
  assert.match(message, /Payment reference: GMC-second-charge/);
  assert.doesNotMatch(message, /duplicate|refund|credit|\?reference=/i);
});
