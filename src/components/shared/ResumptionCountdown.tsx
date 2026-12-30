"use client";

import { useEffect, useState } from "react";

const RESUMPTION_AT = new Date("2027-01-04T00:00:00+01:00").getTime();

type Remaining = { days: number; hours: number; minutes: number; seconds: number };

function getRemaining(now: number): Remaining {
  const totalSeconds = Math.max(0, Math.floor((RESUMPTION_AT - now) / 1000));
  return {
    days: Math.floor(totalSeconds / 86400),
    hours: Math.floor((totalSeconds % 86400) / 3600),
    minutes: Math.floor((totalSeconds % 3600) / 60),
    seconds: totalSeconds % 60,
  };
}

function pad(value: number) {
  return String(value).padStart(2, "0");
}

export default function ResumptionCountdown({ compact = false }: { compact?: boolean }) {
  const [now, setNow] = useState<number | null>(null);

  useEffect(() => {
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  const hasResumed = now !== null && now >= RESUMPTION_AT;
  const remaining = getRemaining(now ?? RESUMPTION_AT);

  return (
    <section
      aria-label="School resumption countdown"
      className={`w-full rounded-2xl border border-amber-200/80 bg-gradient-to-br from-[#071120] via-[#10233d] to-[#172d4a] text-white shadow-lg ${compact ? "p-3 sm:p-3.5" : "p-4 sm:p-5"}`}
    >
      <div className="flex items-center justify-between gap-3">
        <div>
          <p className="text-[10px] sm:text-xs font-bold uppercase tracking-[0.18em] text-amber-300">
            Gracemark Academy
          </p>
          <h2 className={`mt-1 font-bold ${compact ? "text-sm sm:text-base" : "text-base sm:text-lg"}`}>
            {hasResumed ? "Welcome Back to School!" : "School Resumption Countdown"}
          </h2>
          <p className={`mt-1 text-slate-300 ${compact ? "text-[10px] sm:text-[11px]" : "text-xs"}`}>
            {hasResumed
              ? "We wish every student a successful and rewarding term."
              : "A new term, a fresh opportunity to excel."}
          </p>
        </div>
        <div className="hidden sm:flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-amber-300/30 bg-white/10 text-amber-300" aria-hidden="true">
          <svg viewBox="0 0 24 24" fill="none" className="h-5 w-5" stroke="currentColor" strokeWidth="1.7">
            <rect x="3.5" y="5" width="17" height="16" rx="2" />
            <path d="M7.5 3v4M16.5 3v4M3.5 9.5h17M8 13h3M8 16h3" strokeLinecap="round" />
          </svg>
        </div>
      </div>

      {!hasResumed && (
        <div className={`grid grid-cols-4 ${compact ? "mt-2.5 gap-1.5" : "mt-4 gap-2"}`} aria-live="off">
          {([
            ["Days", remaining.days],
            ["Hours", remaining.hours],
            ["Minutes", remaining.minutes],
            ["Seconds", remaining.seconds],
          ] as const).map(([label, value]) => (
            <div key={label} className={`rounded-xl border border-white/10 bg-white/[0.08] px-1 text-center ${compact ? "py-1.5" : "py-2.5"}`}>
              <div className={`font-extrabold tabular-nums tracking-tight ${compact ? "text-base sm:text-lg" : "text-xl sm:text-2xl"}`}>{label === "Days" ? value : pad(value)}</div>
              <div className="mt-0.5 text-[9px] sm:text-[10px] font-semibold uppercase tracking-wider text-slate-300">{label}</div>
            </div>
          ))}
        </div>
      )}

      <div className={`flex items-center gap-2 border-t border-white/10 text-slate-200 ${compact ? "mt-2 pt-2 text-[10px] sm:text-[11px]" : "mt-3 pt-3 text-xs"}`}>
        <svg viewBox="0 0 24 24" fill="none" className="h-4 w-4 shrink-0 text-amber-300" stroke="currentColor" strokeWidth="1.8">
          <rect x="3.5" y="5" width="17" height="16" rx="2" />
          <path d="M7.5 3v4M16.5 3v4M3.5 9.5h17" strokeLinecap="round" />
        </svg>
        <span>Resumption: <strong className="font-semibold text-white">Monday, 4 January 2027</strong></span>
        <span className="ml-auto text-[10px] text-slate-400">West Africa Time</span>
      </div>
    </section>
  );
}
