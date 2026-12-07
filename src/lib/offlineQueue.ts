"use client";

import { supabase } from "@/lib/supabase/client";

const queuePrefix = "gm_offline_queue_v2:";
const queueKey = (owner: string) => queuePrefix + owner;
const attendanceUrl = "/api/teacher/attendance";

/** Call from the catch around fetch itself. */
export function isNetworkFailure(err: unknown): boolean {
  return err instanceof TypeError || (err instanceof DOMException && err.name === "TimeoutError");
}

export interface QueuedRequest {
  id: string;
  url: string;
  method: string;
  body: string;
  /** Description shown in the pending sync banner. */
  label: string;
  queuedAt: string;
  lastError?: string;
}

function readQueue(owner: string): QueuedRequest[] {
  try {
    const raw = localStorage.getItem(queueKey(owner));
    const queue = raw ? JSON.parse(raw) : [];
    return Array.isArray(queue) ? queue : [];
  } catch {
    return [];
  }
}

function writeQueue(owner: string, queue: QueuedRequest[]) {
  localStorage.setItem(queueKey(owner), JSON.stringify(queue));
  notify();
}

type Listener = () => void;
const listeners = new Set<Listener>();
function notify() {
  listeners.forEach((cb) => cb());
}

/** Subscribes to pending saves and changes to their sync status. */
export function onQueueChange(cb: Listener): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

export function getQueue(owner?: string): QueuedRequest[] {
  return owner ? readQueue(owner) : [];
}

export async function enqueue(owner: string | undefined, req: Pick<QueuedRequest, "url" | "method" | "body" | "label">): Promise<QueuedRequest> {
  if (!owner) throw new Error("Sign in before saving work offline.");
  const item = { ...req, id: `${Date.now()}-${Math.random().toString(36).slice(2)}`, queuedAt: new Date().toISOString() };
  await changeQueue(owner, (queue) => [...queue, item]);
  return item;
}

let activeFlush: Promise<void> | undefined;

async function withQueueLock(key: string, action: () => void | Promise<void>): Promise<void> {
  if (typeof navigator !== "undefined" && navigator.locks) {
    return navigator.locks.request(key, action);
  }
  return action();
}

const replayLock = "gracemark-offline-save-replay";

function changeQueue(owner: string, update: (queue: QueuedRequest[]) => QueuedRequest[]): Promise<void> {
  return withQueueLock(queueKey(owner), () => writeQueue(owner, update(readQueue(owner))));
}

function canReplayAttendance(req: QueuedRequest): boolean {
  try {
    const { action, records } = JSON.parse(req.body);
    if (!Array.isArray(records) || !records.length) return false;
    if (action === "save_summary") {
      return records.every((row) => row && "expected_opened" in row && "expected_present" in row);
    }
    return action === "save_daily" && records.every((row) => row &&
      ("am_present" in row || "pm_present" in row) &&
      (!("am_present" in row) || "expected_am" in row) &&
      (!("pm_present" in row) || "expected_pm" in row));
  } catch {
    return false;
  }
}

async function setQueueError(owner: string, req: QueuedRequest, lastError: string) {
  if (req.lastError === lastError) return;
  await changeQueue(owner, (queue) => queue.map((item) => item.id === req.id ? { ...item, lastError } : item));
}

/** Replays saves in order with the active user's current credentials. Rejected
 * saves stay on the device. Concurrent callers wait for the same replay. */
export function flushQueue(): Promise<void> {
  activeFlush ??= withQueueLock(replayLock, replayQueue)
    .catch(() => { /* A browser lock can be unavailable while this tab is inactive. */ })
    .finally(() => { activeFlush = undefined; });
  return activeFlush;
}

async function replayQueue(): Promise<void> {
  let replayOwner: string | undefined;
  try {
    for (;;) {
      const { data: { session } } = await supabase.auth.getSession();
      const owner = session?.user.id;
      if (!owner || !session.access_token || (replayOwner && replayOwner !== owner)) break;
      replayOwner = owner;
      const [req] = readQueue(owner);
      if (!req) break;
      const isAttendance = req.url === attendanceUrl;
      if (isAttendance && !canReplayAttendance(req)) {
        await setQueueError(owner, req, "This attendance save was queued without a saved baseline. Review the register before re-entering these marks.");
        break;
      }

      const headers = { "Content-Type": "application/json", Authorization: `Bearer ${session.access_token}` };
      const res = await fetch(req.url, { method: req.method, headers, body: req.body });
      if (res.status === 401 || res.status === 429 || res.status >= 500) break;
      if (!res.ok || isAttendance) {
        const response = await res.json().catch(() => null);
        if (!res.ok || response?.ok !== true) {
          const error = typeof response?.error === "string" ? response.error : `Could not confirm the save with the server (${res.status}).`;
          await setQueueError(owner, req, error);
          break;
        }
      }
      await changeQueue(owner, (queue) => queue.filter((item) => item.id !== req.id));
    }
  } catch {
    // Credentials or connectivity may be temporarily unavailable. Keep the queue intact.
  }
}

export async function discardRejectedAttendance(id: string): Promise<void> {
  await activeFlush;
  await withQueueLock(replayLock, async () => {
    const { data: { session } } = await supabase.auth.getSession();
    if (!session?.user.id) return;
    await changeQueue(session.user.id, (queue) => queue.filter((item) =>
      !(item.id === id && item.url === attendanceUrl && item.lastError)
    ));
  });
}

if (typeof window !== "undefined") {
  window.addEventListener("online", () => void flushQueue());
  window.addEventListener("storage", (event) => {
    if (event.key === null || event.key.startsWith(queuePrefix)) notify();
  });
}
