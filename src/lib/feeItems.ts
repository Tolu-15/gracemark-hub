export interface FeeItem {
  name: string;
  amount: number;
}

export function validateFeeItems(value: unknown): FeeItem[] {
  if (!Array.isArray(value) || !value.length || value.length > 100) {
    throw new Error("Add between 1 and 100 fee items.");
  }
  const names = new Set<string>();
  let total = 0;
  const items = value.map(item => {
    const name = typeof item?.name === "string" ? item.name.trim() : "";
    if (!name || name.length > 100) throw new Error("Each fee item needs a name of up to 100 characters.");
    const key = name.toLowerCase();
    if (names.has(key)) throw new Error("Use a different name for each fee item.");
    names.add(key);
    const amount = typeof item.amount === "number" || typeof item.amount === "string" ? Number(item.amount) : NaN;
    const cents = Math.round(amount * 100);
    if (!Number.isFinite(amount) || cents <= 0 || cents / 100 !== amount) {
      throw new Error("Enter a positive amount with no more than two decimal places for each item.");
    }
    total += cents;
    return { name, amount };
  });
  if (total > 9999999999) throw new Error("The total fee cannot exceed ₦99,999,999.99.");
  return items;
}

export function feeItemsTotal(items: FeeItem[]) {
  return items.reduce((total, item) => total + Math.round(Number(item.amount) * 100), 0) / 100;
}

/** Preserve the meaning of schedules created before custom items were supported. */
export function readFeeItems(fee: {
  fee_items?: unknown; tuition_amount?: number | string; development_levy?: number | string; exam_levy?: number | string;
} | null | undefined): FeeItem[] {
  if (!fee) return [];
  if (fee.fee_items != null) return validateFeeItems(fee.fee_items);
  return [
    { name: "Tuition fee", amount: Number(fee.tuition_amount || 0) },
    { name: "Development levy", amount: Number(fee.development_levy || 0) },
    { name: "Examination levy", amount: Number(fee.exam_levy || 0) },
  ].filter(item => item.amount > 0);
}
