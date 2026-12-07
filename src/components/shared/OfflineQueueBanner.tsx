"use client";

import { useState } from "react";
import { discardRejectedAttendance, flushQueue } from "@/lib/offlineQueue";
import { useOfflineQueue } from "./useOfflineQueue";

/** Shows saves waiting to sync and keeps rejected attendance saves recoverable. */
export default function OfflineQueueBanner() {
  const queue = useOfflineQueue();
  const [working, setWorking] = useState(false);
  const [actionError, setActionError] = useState("");
  if (!queue.length) return null;
  const rejected = queue.find((item) => item.lastError);

  async function retry(discardId?: string) {
    setWorking(true);
    setActionError("");
    try {
      if (discardId) await discardRejectedAttendance(discardId);
      await flushQueue();
    } catch {
      setActionError("Could not access the pending saves on this device.");
    } finally {
      setWorking(false);
    }
  }

  return (
    <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-xs font-semibold flex flex-wrap items-center gap-2">
      <span className="w-2 h-2 rounded-full bg-amber-500 shrink-0" />
      <span role="status">
        {actionError || (rejected
          ? `${rejected.label} could not sync. ${rejected.lastError} The changes remain on this device.`
          : `${queue.length} change${queue.length === 1 ? "" : "s"} pending sync on this device.`)}
      </span>
      <button type="button" className="underline disabled:opacity-50" disabled={working} onClick={() => void retry()}>
        {working ? "Syncing…" : "Retry sync"}
      </button>
      {rejected?.url === "/api/teacher/attendance" && (
        <button type="button" className="underline disabled:opacity-50" disabled={working} onClick={() => {
          if (window.confirm("Discard this rejected attendance save from this device? Review the date in the register and re-enter any marks you still need.")) {
            void retry(rejected.id);
          }
        }}>
          Discard rejected save
        </button>
      )}
    </div>
  );
}
