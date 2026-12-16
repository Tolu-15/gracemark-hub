import assert from "node:assert/strict";
import test from "node:test";
import { guardianPromptDismissed, dismissGuardianEmailPrompt, resetGuardianEmailPrompt, paymentReceiptEmail } from "./guardianEmail";

test("skip lasts for the visit, is isolated by user, and resets on sign-in", () => {
  const values = new Map<string, string>();
  const original = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
  Object.defineProperty(globalThis, "sessionStorage", { configurable: true, value: {
    getItem: (k: string) => values.get(k) ?? null,
    setItem: (k: string, v: string) => values.set(k, v),
    removeItem: (k: string) => values.delete(k),
  } });
  try {
    assert.equal(guardianPromptDismissed("student-a"), false);
    dismissGuardianEmailPrompt("student-a");
    assert.equal(guardianPromptDismissed("student-a"), true);
    assert.equal(guardianPromptDismissed("student-b"), false);
    resetGuardianEmailPrompt("student-a");
    assert.equal(guardianPromptDismissed("student-a"), false);
  } finally {
    if (original) Object.defineProperty(globalThis, "sessionStorage", original);
    else Reflect.deleteProperty(globalThis, "sessionStorage");
  }
});

test("school checkout prefers the saved guardian address and retains account fallback", () => {
  assert.equal(paymentReceiptEmail(" parent@example.com ", "login@example.com"), "parent@example.com");
  for (const missing of [null, undefined, "", "invalid"]) {
    assert.equal(paymentReceiptEmail(missing, "login@example.com"), "login@example.com");
  }
});
