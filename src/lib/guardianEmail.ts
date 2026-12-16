// Dismissal lasts until the next successful sign-in in this browser tab.
const key = (userId: string) => `gma_guardian_email_visit_${userId}`;
export function guardianPromptDismissed(userId: string) {
  try { return sessionStorage.getItem(key(userId)) === "1"; } catch { return false; }
}
export function dismissGuardianEmailPrompt(userId: string) {
  try { sessionStorage.setItem(key(userId), "1"); } catch { /* Storage may be disabled. */ }
}
export function resetGuardianEmailPrompt(userId: string) {
  try { sessionStorage.removeItem(key(userId)); } catch { /* Login must still succeed. */ }
}
export function paymentReceiptEmail(guardianEmail: string | null | undefined, accountEmail: string) {
  const email = guardianEmail?.trim() || "";
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : accountEmail;
}
