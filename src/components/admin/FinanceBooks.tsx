"use client";
import { useCallback, useEffect, useMemo, useState } from "react";
import { scheduleInitialLoad } from "@/lib/scheduleInitialLoad";
import { getAuthHeaders } from "@/lib/supabase/client";
import { formatCurrency } from "@/lib/schoolFinance";
import { TERM_NAMES, kobo } from "@/lib/feeBalances";
import {
  books,
  report,
  moneyKeys,
  exportRows,
  type Books,
  type Filters,
  type Row,
} from "@/lib/feeBooks";
import ManualPayment from "./ManualPayment";
import "./finance.css";

const url = "/api/admin/finance/books";
const identity = "Student Admission Class Session Term";
const ledger =
  "Date Receipt " +
  identity +
  " Type Method Received Refunded Amount Reference Refund Status";
const attention =
  "Student Admission Original Reference Excess ExcessRefunded Remaining Date Resolution";
const history =
  "Student Admission Reference Refund Payment Amount Refunded Via Reason Initiator Initiated Administrator Completed Status Scope";
const invoice = "Invoice " + identity + " Date Billed Paid Outstanding Status";
const statement =
  "Student Admission Date Type Invoice Reference Refund Debit Credit Excess Balance";
const reports = [
  "Daily",
  "Weekly",
  "Monthly",
  "Term",
  "Session",
  "Class",
  "Source",
  "Refunds",
  "Outstanding",
  "Student statement",
];
const tabs = ["Requires Attention", "Pending Refunds", "Refund History"];
const money = (v: number) => formatCurrency(v / 100);
function value(key: string, v: string | number) {
  if (v == null || v === "") return "—";
  if (typeof v === "number" && moneyKeys.includes(key)) return money(v);
  if (["Date", "Initiated", "Completed"].includes(key))
    return new Date(v).toLocaleString("en-GB", {
      timeZone: "Africa/Lagos",
      dateStyle: "medium",
      timeStyle: "short",
    });
  return String(v);
}
async function download(rows: Row[], cols: string[], format: "csv" | "xlsx") {
  const x = await import("xlsx");
  const sheet = x.utils.aoa_to_sheet([
    cols.map((k) => (k === "ExcessRefunded" ? "Refunded" : k)),
    ...exportRows(rows, cols),
  ]);
  sheet["!cols"] = cols.map((k) => ({
    wch: ["Reference", "Refund", "Original"].includes(k) ? 48 : 24,
  }));
  const book = x.utils.book_new();
  x.utils.book_append_sheet(book, sheet, "School fees");
  x.writeFile(book, "Gracemark-fees." + format);
}

function Grid({
  records,
  fields,
  open,
  ordered = false,
}: {
  records: Row[];
  fields: string;
  open?: (row: Row) => void;
  ordered?: boolean;
}) {
  const [query, search] = useState(""),
    [sort, setSort] = useState(fields.startsWith("Period") ? "Period" : "Date"),
    [desc, reverse] = useState(true),
    [page, go] = useState(0);
  const cols = fields.split(" ");
  const rows = records.filter((r) =>
    cols.some((k) =>
      String(r[k] ?? "")
        .toLowerCase()
        .includes(query.trim().toLowerCase()),
    ),
  );
  if (!ordered)
    rows.sort(
      (a, b) =>
        (desc ? -1 : 1) *
        (moneyKeys.includes(sort)
          ? Number(a[sort] || 0) - Number(b[sort] || 0)
          : String(a[sort] ?? "").localeCompare(String(b[sort] ?? ""), "en", {
              numeric: true,
            })),
    );
  const last = Math.max(0, Math.ceil(rows.length / 20) - 1),
    index = Math.min(last, page);
  const [printing, setPrinting] = useState(false);
  useEffect(() => {
    const start = () => setPrinting(true),
      end = () => setPrinting(false);
    window.addEventListener("beforeprint", start);
    window.addEventListener("afterprint", end);
    return () => {
      window.removeEventListener("beforeprint", start);
      window.removeEventListener("afterprint", end);
    };
  }, []);
  const total: Row = {};
  if (!ordered)
    for (const k of cols)
      if (
        [
          "Gross",
          "Refunded",
          "Net",
          "Received",
          "Billed",
          "Paid",
          "Outstanding",
          "Remaining",
          "ExcessRefunded",
          "Excess",
        ].includes(k)
      )
        total[k] = rows.reduce((s, r) => s + Number(r[k] || 0), 0);
  const exported = Object.keys(total).length
    ? [...rows, { ...total, [cols[0]]: "Total" }]
    : rows;
  return (
    <section className="book-panel">
      <div className="book-tools print:hidden">
        {!ordered && (
          <input
            type="search"
            aria-label="Search records"
            placeholder="Search records"
            value={query}
            onChange={(e) => {
              search(e.target.value);
              go(0);
            }}
          />
        )}
        <span>{rows.length} records</span>
        {(["csv", "xlsx"] as const).map((ext) => (
          <button
            key={ext}
            disabled={!rows.length}
            onClick={() => void download(exported, cols, ext)}
          >
            {ext === "csv" ? "CSV" : "Excel"}
          </button>
        ))}
        <button
          onClick={() => {
            setPrinting(true);
            requestAnimationFrame(() => window.print());
          }}
        >
          Print
        </button>
      </div>
      <div className="book-scroll" tabIndex={0}>
        <table>
          <thead>
            <tr>
              {cols.map((k) => (
                <th
                  key={k}
                  aria-sort={
                    sort === k && !ordered
                      ? desc
                        ? "descending"
                        : "ascending"
                      : undefined
                  }
                >
                  {ordered ? (
                    k
                  ) : (
                    <button
                      onClick={() => {
                        setSort(k);
                        reverse(k === sort ? !desc : false);
                        go(0);
                      }}
                    >
                      {k === "ExcessRefunded" ? "Refunded" : k}
                      {sort === k ? (desc ? " ↓" : " ↑") : ""}
                    </button>
                  )}
                </th>
              ))}
              {open && <th className="print:hidden">Actions</th>}
            </tr>
          </thead>
          <tbody>
            {(printing ? rows : rows.slice(index * 20, index * 20 + 20)).map(
              (r, i) => (
                <tr key={i}>
                  {cols.map((k) => {
                    const text = value(k, r[k]);
                    return (
                      <td
                        key={k}
                        className={moneyKeys.includes(k) ? "text-right" : ""}
                      >
                        {["Status", "Resolution"].includes(k) ? (
                          <span className="book-badge" data-state={text}>
                            {text}
                          </span>
                        ) : text.length > 24 ? (
                          <button
                            className="book-ref"
                            title={text}
                            onClick={() =>
                              prompt("Full " + k + " · select to copy", text)
                            }
                          >
                            {text}
                          </button>
                        ) : (
                          text
                        )}
                      </td>
                    );
                  })}
                  {open && (
                    <td className="print:hidden">
                      <button onClick={() => open(r)}>Details</button>
                    </td>
                  )}
                </tr>
              ),
            )}
          </tbody>
          {!!rows.length && Object.keys(total).length > 0 && (
            <tfoot>
              <tr>
                {cols.map((k, i) => (
                  <td key={k} className="text-right">
                    {!i
                      ? "Total"
                      : total[k] !== undefined
                        ? value(k, total[k])
                        : ""}
                  </td>
                ))}
              </tr>
            </tfoot>
          )}
        </table>
        {!rows.length && (
          <p className="p-5 text-slate-500">No matching records.</p>
        )}
      </div>
      {last > 0 && (
        <div className="book-tools print:hidden">
          <button disabled={!index} onClick={() => go(index - 1)}>
            Previous
          </button>
          {index + 1} / {last + 1}
          <button disabled={index === last} onClick={() => go(index + 1)}>
            Next
          </button>
        </div>
      )}
    </section>
  );
}

export default function FinanceBooks({
  view,
  title,
}: {
  view: string;
  title: string;
}) {
  const [data, set] = useState<Books>(),
    [error, fail] = useState(""),
    [message, notify] = useState(""),
    [busy, wait] = useState(false);
  const [scan, setScan] = useState<Row[]>([]);
  const [nextPage, setNextPage] = useState(1);
  async function scanPage(page: number) {
    wait(true);
    try {
      const response = await fetch(url + "?scan=" + page, {
        headers: await getAuthHeaders(),
        cache: "no-store",
      });
      const result = await response.json();
      if (!response.ok) throw Error(result.error);
      setScan((old) => (page === 1 ? result.rows : [...old, ...result.rows]));
      setNextPage(result.next);
      notify(
        "Checked school Paystack page " +
          page +
          (result.next ? ". More pages available." : ". Scan complete."),
      );
    } catch (e) {
      alert(e instanceof Error ? e.message : "Could not scan payments.");
    } finally {
      wait(false);
    }
  }
  const [filter, change] = useState<Filters>({}),
    [tab, choose] = useState(tabs[0]),
    [by, group] = useState(reports[0]),
    [detail, show] = useState<Row>();
  const load = useCallback(async () => {
    fail("");
    set(undefined);
    setScan([]);
    setNextPage(1);
    try {
      const res = await fetch(url, {
        headers: await getAuthHeaders(),
        cache: "no-store",
      });
      const json = await res.json();
      if (!res.ok) throw Error(json.error);
      set(json);
    } catch (e) {
      fail(e instanceof Error ? e.message : "Could not load records.");
    }
  }, []);
  useEffect(() => {
    return scheduleInitialLoad(load);
  }, [load]);
  const model = useMemo(() => data && books(data, filter), [data, filter]);
  async function act(body: Row) {
    if (
      busy ||
      !confirm(
        body.action === "credit"
          ? "Confirm the full excess was already credited externally? No funds will be moved."
          : body.action === "verify"
            ? "Verify this reference and recover any missing receipt?"
            : "Record this refund event? This updates the books only. No funds will be transferred.",
      )
    )
      return;
    wait(true);
    try {
      const res = await fetch(
        body.action === "credit" ? "/api/payment-resolutions" : url,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...(await getAuthHeaders()),
          },
          body: JSON.stringify(body),
        },
      );
      const result = await res.json();
      if (!res.ok) throw Error(result.error);
      notify(result.message);
      show(undefined);
      await load();
    } catch (e) {
      alert(e instanceof Error ? e.message : "Refresh before retrying.");
    } finally {
      wait(false);
    }
  }
  if (error)
    return (
      <div role="alert">
        {error} <button onClick={load}>Retry</button>
      </div>
    );
  if (!data || !model)
    return (
      <div
        role="status"
        className="animate-pulse rounded-xl bg-slate-100 h-56 p-6"
      >
        Loading school accounts…
      </div>
    );
  const isStatement = view === "reports" && by === "Student statement";
  const options = {
    Session: data.bills.map((b) => b.session),
    Term: Object.values(TERM_NAMES),
    Class: data.bills.map((b) => b.class),
    Method: [...model.parts.map((p) => String(p.Method)), "paystack"],
  };
  const summary = view === "overview";
  const metricLabels: Record<string, string> = {
    Billed: "Total fees billed",
    Gross: "Gross collections",
    Online: "Online collections",
    Manual: "Manual collections",
    Refunded: "Total refunds",
    Net: "Net collections",
    Outstanding: "Outstanding fees",
    Pending: "Pending refunds",
    Unallocated: "Unallocated excess",
    "Fully paid": "Students fully paid",
    "Partially paid": "Students partially paid",
    Unpaid: "Students unpaid",
  };
  const allocations = detail
    ? model.parts.filter((p) => p.Reference === detail.Reference)
    : [];
  const details = model.events.filter((e) => e.Reference === detail?.Reference);
  const grid = (rows: Row[], fields: string, actions = true) => (
    <Grid
      key={fields + tab + by + JSON.stringify(filter)}
      records={rows}
      fields={fields}
      open={actions ? show : undefined}
    />
  );
  return (
    <div className="fee-books space-y-4">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-xs uppercase font-bold tracking-widest text-[var(--navy-500)]">
            Gracemark · School fees
          </p>
          <h1 className="text-2xl font-bold">{title}</h1>
        </div>
        <div className="book-tools print:hidden">
          {view === "payments" && (
            <ManualPayment students={data.students} loadData={load} />
          )}
          <button onClick={load}>Refresh</button>
        </div>
      </header>
      {message && <p role="status">{message}</p>}
      <div className="book-tools book-panel p-3">
        {view === "reports" && (
          <label>
            Report
            <select
              aria-label="Report"
              value={by}
              onChange={(e) => {
                group(e.target.value);
                change({ ...filter, Method: "", student: "" });
              }}
            >
              {reports.map((r) => (
                <option key={r}>{r}</option>
              ))}
            </select>
          </label>
        )}
        {isStatement && (
          <label>
            Student
            <select
              aria-label="Student"
              value={filter.student || ""}
              onChange={(e) => change({ ...filter, student: e.target.value })}
            >
              <option value="">Choose student</option>
              {data.students.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name} · {s.admission}
                </option>
              ))}
            </select>
          </label>
        )}
        {(Object.keys(options) as (keyof typeof options)[])
          .filter((k) => !isStatement || k !== "Method")
          .map((k) => (
            <label key={k}>
              {k}
              <select
                aria-label={k}
                value={filter[k] || ""}
                onChange={(e) => change({ ...filter, [k]: e.target.value })}
              >
                <option value="">All</option>
                {[...new Set(options[k])].sort().map((v) => (
                  <option key={v}>{v}</option>
                ))}
              </select>
            </label>
          ))}
        {(["from", "to"] as const).map((k) => (
          <label key={k}>
            {k}
            <input
              type="date"
              value={filter[k] || ""}
              onChange={(e) => change({ ...filter, [k]: e.target.value })}
            />
          </label>
        ))}
        <button className="print:hidden" onClick={() => change({})}>
          Clear
        </button>
      </div>
      <p className="text-xs text-slate-500">
        NGN · Lagos time ·{" "}
        {filter.Method
          ? "Current balances on invoices paid by the selected method in range."
          : "Current balances on invoices issued in range."}{" "}
        Cash flows use transaction dates and invoice periods.
      </p>
      {summary && (
        <>
          <dl className="book-panel grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4">
            {Object.entries(model.totals).map(([key, v]) => (
              <div className="border-b border-slate-100 p-4" key={key}>
                <dt className="text-slate-500">{metricLabels[key] || key}</dt>
                <dd className="font-bold text-lg">{value(key, v)}</dd>
              </div>
            ))}
          </dl>
          <h2>Monthly collections</h2>
          {grid(
            report(model.ledger, "Monthly"),
            "Period Gross Refunded Net",
            false,
          )}
        </>
      )}
      {view === "payments" && (
        <>
          {!!model.attention.length && (
            <>
              <h2>Requires attention</h2>
              {grid(model.attention, attention)}
            </>
          )}
          {grid(model.ledger, ledger)}
        </>
      )}
      {view === "receipts" &&
        grid(
          model.ledger.filter((r) => r.Status === "success"),
          ledger,
        )}
      {view === "invoices" && grid(model.issued, invoice)}
      {view === "outstanding" &&
        grid(
          model.issued.filter((b) => b.Outstanding),
          invoice,
        )}
      {view === "audit" &&
        grid(
          model.audit,
          "Date Type Student Invoice Reference Refund Administrator Status Billed Received Amount Debit Credit Reason",
        )}
      {view === "refunds" && (
        <>
          <div className="book-tools">
            {tabs.map((t) => (
              <button
                key={t}
                aria-pressed={tab === t}
                onClick={() => choose(t)}
              >
                {t}
              </button>
            ))}
          </div>
          {tab === tabs[0]
            ? grid(model.attention, attention)
            : grid(
                model.history.filter(
                  (r) => tab === tabs[2] || r.Status === "pending",
                ),
                history,
              )}
        </>
      )}
      {view === "reports" &&
        (isStatement ? (
          filter.student ? (
            <Grid
              key={JSON.stringify(filter)}
              records={model.statement}
              fields={statement}
              ordered
            />
          ) : (
            <p>Select a student to see their account.</p>
          )
        ) : by === "Refunds" ? (
          grid(model.history, history)
        ) : by === "Outstanding" ? (
          grid(
            model.issued.filter((b) => b.Outstanding),
            invoice,
          )
        ) : (
          grid(
            report([...model.selected, ...model.history], by),
            "Period Gross Refunded Net",
            false,
          )
        ))}
      {view === "reconciliation" && (
        <>
          <form
            className="book-tools"
            onSubmit={(e) => {
              e.preventDefault();
              void act({
                action: "verify",
                reference: String(
                  new FormData(e.currentTarget).get("reference"),
                ),
              });
            }}
          >
            <input
              name="reference"
              aria-label="School payment reference"
              placeholder="GMF-SCHOOL-…"
              required
            />
            <button disabled={busy}>Verify and recover</button>
          </form>
          <div className="book-tools">
            <button disabled={busy} onClick={() => scanPage(nextPage || 1)}>
              {nextPage > 1
                ? "Check Paystack page " + nextPage
                : "Check school Paystack"}
            </button>
            <span>
              Read-only · 100 successful transactions per page · independent of
              filters
            </span>
          </div>
          {!!scan.length && grid(scan, "Issue Date Reference Amount Status")}
          {grid(
            model.issues,
            "Issue Date Student Invoice Reference Amount Status",
          )}
        </>
      )}
      {detail && (
        <dialog
          ref={(d) => {
            if (d && !d.open) d.showModal();
          }}
          onCancel={() => show(undefined)}
          className="m-auto rounded-xl w-[min(95vw,48rem)] max-h-[88dvh] p-5 space-y-4 backdrop:bg-slate-950/50"
        >
          <div className="book-tools justify-between">
            <h2>Record details</h2>
            <button onClick={() => show(undefined)}>Close</button>
          </div>
          <dl>
            {Object.entries(detail)
              .filter(
                ([k, v]) =>
                  v !== "" && !["student", "id", "current"].includes(k),
              )
              .map(([k, v]) => (
                <div
                  className="flex justify-between border-b py-1 gap-4"
                  key={k}
                >
                  <dt>{k}</dt>
                  <dd className="break-all">
                    {value(k, v)}{" "}
                    {["Reference", "Refund", "Original"].includes(k) && (
                      <button
                        onClick={() => navigator.clipboard.writeText(String(v))}
                      >
                        Copy
                      </button>
                    )}
                  </dd>
                </div>
              ))}
          </dl>
          {String(detail.Reference).startsWith("GMF-") &&
            view === "reconciliation" && (
              <button
                disabled={busy}
                onClick={() =>
                  act({ action: "verify", reference: detail.Reference })
                }
              >
                Verify and recover
              </button>
            )}
          {!!details.length && (
            <>
              <h2>Refund events</h2>
              <Grid records={details} fields={history} />
            </>
          )}
          {allocations.map((p) => {
            const pending = details.find(
              (e) => e.id === p.id && e.current && e.Status === "pending",
            );
            return (
              <section key={p.id} className="book-panel p-3">
                <h2>
                  {p.Invoice} · {p.Session} · {p.Term}
                </h2>
                <p>
                  Original credit {money(+p.Credit)} · Excess {money(+p.Excess)}{" "}
                  · Refundable {money(+p.Available)}
                </p>
                {!!p.Remaining && !details.some((e) => e.id === p.id) && (
                  <button
                    disabled={busy}
                    onClick={() => {
                      const message = prompt(
                        "Enter proof of the external credit already issued for " +
                          money(+p.Remaining),
                      );
                      if (message?.trim())
                        void act({
                          action: "credit",
                          kind: "credit",
                          source: "fee",
                          id: p.id,
                          amount: +p.Remaining / 100,
                          message,
                        });
                    }}
                  >
                    Record external credit
                  </button>
                )}
                {+p.Available > 0 && (
                  <details>
                    <summary className="cursor-pointer py-2 font-bold">
                      {pending ? "Update pending refund" : "Record refund"}
                    </summary>
                    <form
                      className="book-tools"
                      onSubmit={(e) => {
                        e.preventDefault();
                        const fields = Object.fromEntries(
                          new FormData(e.currentTarget),
                        ) as Record<string, string>;
                        void act({
                          ...fields,
                          action: "refund",
                          id: p.id,
                          amount: kobo(fields.amount),
                          expected: p.Available,
                        });
                      }}
                    >
                      <p>
                        Record only. Excess is returned first. Any remainder
                        reverses invoice credit. Paystack status is verified
                        automatically.
                      </p>
                      <label>
                        Evidence
                        <select
                          name="method"
                          defaultValue={
                            pending?.Via === "Paystack" ? "paystack" : "manual"
                          }
                        >
                          <option value="manual">Manual record</option>
                          {p.Source === "Online" && (
                            <option value="paystack">Paystack lookup</option>
                          )}
                        </select>
                      </label>
                      <label>
                        Refund ID / proof
                        <input
                          required
                          name="reference"
                          minLength={3}
                          defaultValue={pending?.Refund}
                          readOnly={!!pending}
                        />
                      </label>
                      <label>
                        Amount
                        <input
                          required
                          name="amount"
                          type="number"
                          min=".01"
                          step=".01"
                          max={+p.Available / 100}
                          defaultValue={
                            pending
                              ? +pending.Amount / 100
                              : +p.Remaining / 100 || undefined
                          }
                          readOnly={!!pending}
                        />
                      </label>
                      <label>
                        Manual status
                        <select name="status">
                          <option value="pending">Pending</option>
                          <option value="completed">Already paid</option>
                          <option value="failed">Failed</option>
                        </select>
                      </label>
                      <label>
                        Reason
                        <input
                          required
                          name="reason"
                          minLength={3}
                          maxLength={500}
                        />
                      </label>
                      <button disabled={busy}>Save record</button>
                    </form>
                  </details>
                )}
              </section>
            );
          })}
        </dialog>
      )}
    </div>
  );
}
