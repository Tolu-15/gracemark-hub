/** Server-side account selection. New school payments never use the shared key. */
export function scratchCardSecret() {
  return process.env.PAYSTACK_SCRATCH_CARD_SECRET_KEY?.trim() || "";
}

export function schoolFeesSecret() {
  return process.env.PAYSTACK_SCHOOL_FEES_SECRET_KEY?.trim() || "";
}

export function secretForReference(reference: string) {
  if (reference.startsWith("GMF-SCHOOL-")) return schoolFeesSecret();
  if (reference.startsWith("GMC-CARD-")) return scratchCardSecret();
  // Before separation all payments used the owner's account. Keep that credential
  // for delayed callbacks, recovery and existing admissions, never new school fees.
  if (reference.startsWith("GMF-") || reference.startsWith("GMA-")) {
    return process.env.PAYSTACK_SECRET_KEY?.trim() || "";
  }
  if (reference.startsWith("GMC-")) {
    return process.env.PAYSTACK_SECRET_KEY?.trim() || scratchCardSecret();
  }
  return "";
}

export function schoolFeesPublicKey() {
  const publicKey = process.env.PAYSTACK_SCHOOL_FEES_PUBLIC_KEY?.trim() || "";
  const secretKey = schoolFeesSecret();
  const mode = publicKey.startsWith("pk_live_") ? "live" : publicKey.startsWith("pk_test_") ? "test" : "";
  return mode && secretKey.startsWith(`sk_${mode}_`) ? publicKey : "";
}
