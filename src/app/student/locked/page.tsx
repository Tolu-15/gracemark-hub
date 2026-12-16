"use client";

import { PAYMENTS_ENABLED } from "@/lib/features";
import React, { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";
import { resolveStudentUserIdCandidates, signOut } from "@/lib/auth";
import { getStudentCurrentInvoice, formatCurrency } from "@/lib/schoolFinance";


export default function StudentLockedPage() {
  const router = useRouter();
  const [student, setStudent] = useState<{ name: string; admission_no: string } | null>(null);
  const [balance, setBalance] = useState<number | null>(null);
  const [broughtForward, setBroughtForward] = useState<number | null>(null);
  const [lockReason, setLockReason] = useState("");
  const [loading, setLoading] = useState(true);
  const [signingOut, setSigningOut] = useState(false);

  async function handleSignOut() {
    setSigningOut(true);
    try {
      await signOut();
    } catch (err) {
      console.error("Sign out error:", err);
    } finally {
      router.replace("/");
    }
  }

  useEffect(() => {
    async function load() {
      try {
        const supabase = getSupabaseBrowserClient();
        const { data: { user } } = await supabase.auth.getUser();

        if (!user) {
          router.push("/");
          return;
        }

        const candidateIds = await resolveStudentUserIdCandidates(user.id);
        const { data: std } = await supabase
          .from("students")
          .select("id, name, admission_no, portal_access_status, portal_lock_reason")
          .in("user_id", candidateIds)
          .maybeSingle();

        if (std) {
          setStudent(std);
          if (std.portal_lock_reason) {
            setLockReason(std.portal_lock_reason);
          }

          const fin = PAYMENTS_ENABLED ? await getStudentCurrentInvoice(std.id) : null;
          if (!PAYMENTS_ENABLED && std.portal_access_status !== "locked") {
            router.push("/student/dashboard");
            return;
          }
          if (fin) {
            setBalance(fin.outstandingBalance);
            setBroughtForward(fin.balanceBroughtForward);
            // If already fully paid and unlocked
            if (fin.outstandingBalance <= 0 && std.portal_access_status !== "locked") {
              router.push("/student/dashboard");
              return;
            }
          }
        }
      } catch (err) {
        console.error("Lock check error:", err);
      } finally {
        setLoading(false);
      }
    }

    load();
  }, [router]);

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-3xl items-center justify-between px-5 py-4">
          <span className="font-semibold">GraceMark Academy</span>
          <button type="button" onClick={handleSignOut} disabled={signingOut}
            className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium hover:bg-slate-50 disabled:opacity-50">
            {signingOut ? "Signing out…" : "Sign out"}
          </button>
        </div>
      </header>
      <main className="mx-auto max-w-3xl px-5 py-10 sm:py-16">
        <h1 className="text-3xl font-bold tracking-tight">Student finance</h1>
        {loading ? <p role="status" className="mt-4 text-slate-600">Loading account details…</p> : (
          <>
            {student && <p className="mt-2 text-sm text-slate-600">{student.name} · {student.admission_no}</p>}
            <section aria-label="Account status" className="mt-6 overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
              <div className="border-b border-slate-200 bg-amber-50 px-6 py-5">
                <h2 className="font-semibold text-amber-950">Academic access is restricted</h2>
                {lockReason && <p className="mt-1 text-sm text-amber-900">{lockReason}</p>}
                <p className="mt-2 text-sm text-amber-900">Contact the school office for help restoring access.</p>
              </div>
              {PAYMENTS_ENABLED && <div className="p-6">
                <p className="text-sm text-slate-600">Outstanding school fees</p>
                <p className="mt-1 text-2xl font-semibold">{balance === null ? "Balance unavailable" : formatCurrency(balance)}</p>
                {broughtForward !== null && <p className="mt-2 text-sm text-slate-700">Balance brought forward: <strong>{formatCurrency(broughtForward)}</strong></p>}
                <Link href="/student/school-fees" className="mt-5 inline-block rounded-lg bg-indigo-700 px-5 py-3 text-sm font-semibold text-white hover:bg-indigo-800">View fees and pay</Link>
              </div>}
            </section>
            {PAYMENTS_ENABLED && <nav aria-label="Financial records" className="mt-5 grid gap-3 sm:grid-cols-3">
              {[
                ["Payment history", "/student/payment-history"],
                ["Receipts", "/student/receipts"],
                ["Financial report", "/student/financial-report"],
              ].map(([label, href]) => (
                <Link key={href} href={href} className="flex items-center justify-between rounded-xl border border-slate-200 bg-white px-4 py-4 text-sm font-semibold hover:border-indigo-400">
                  {label}<span aria-hidden="true">→</span>
                </Link>
              ))}
            </nav>}
          </>
        )}
      </main>
    </div>
  );
}
