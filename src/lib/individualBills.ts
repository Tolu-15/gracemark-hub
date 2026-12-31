export type BillAction = "create" | "edit" | "cancel" | "override";
export type BillCommand = {
  action: BillAction; invoice: string; amount: number | null;
  description: string | null; due: string | null; expected: string | null;
};

const uuid = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;
export function parseBillCommand(value: unknown): BillCommand | null {
  if (!value || typeof value !== "object") return null;
  const b = value as Record<string, unknown>;
  if (!["create", "edit", "cancel", "override"].includes(String(b.action)) ||
      typeof b.invoice !== "string" || !uuid.test(b.invoice)) return null;
  const action = b.action as BillAction;
  const amount = b.amount == null ? null : b.amount;
  if (amount !== null && (typeof amount !== "number" || !Number.isFinite(amount) ||
      amount < 0 || amount > 99999999.99 || Math.round(amount * 100) / 100 !== amount)) return null;
  if ((action === "create" || action === "edit") && (amount === null || amount <= 0 ||
      typeof b.description !== "string" || b.description.trim().length < 3 || b.description.trim().length > 500)) return null;
  if (b.due != null && (typeof b.due !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(b.due) ||
      !Number.isFinite(Date.parse(b.due)) || new Date(b.due).toISOString().slice(0, 10) !== b.due)) return null;
  if (action !== "create" && (typeof b.expected !== "string" || !Number.isFinite(Date.parse(b.expected)))) return null;
  return { action, invoice: b.invoice, amount: amount as number | null,
    description: typeof b.description === "string" ? b.description.trim() : null,
    due: typeof b.due === "string" ? b.due : null,
    expected: action === "create" ? null : String(b.expected) };
}

export function billOutstanding(b: { total_amount: number | string; amount_paid: number | string; status: string }) {
  if (!["issued", "overdue", "partially_paid", "paid"].includes(b.status)) return 0;
  return Math.max(0, Math.round(Number(b.total_amount) * 100) - Math.round(Number(b.amount_paid) * 100)) / 100;
}
