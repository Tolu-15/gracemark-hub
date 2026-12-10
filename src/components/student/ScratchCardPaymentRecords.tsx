import Link from "next/link";
import type { ScratchCardPaymentRecord } from "@/lib/financeServer";
import { formatCurrency, formatDate } from "@/lib/schoolFinance";

export default function ScratchCardPaymentRecords({ payments, loading }: {
  payments: ScratchCardPaymentRecord[] | null;
  loading: boolean;
}) {
  return (
    <section className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-6 py-4">
        <h2 className="text-sm font-bold text-slate-900">Terminal Result Scratch Card Payments</h2>
        {payments && payments.length > 0 && (
          <span className="text-xs font-semibold text-slate-700">
            Total paid {formatCurrency(payments.reduce((total, payment) => total + payment.amount, 0))}
          </span>
        )}
      </header>
      {loading ? (
        <p role="status" className="p-5 text-sm text-slate-500">Loading scratch card payments…</p>
      ) : !payments?.length ? (
        <p className="p-5 text-sm text-slate-600">
          {payments ? "No scratch card payments recorded." : "Could not load scratch card payments."}
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 text-slate-600">
              <tr>
                <th scope="col" className="px-5 py-3">Payment reference</th>
                <th scope="col" className="px-5 py-3">Session and term</th>
                <th scope="col" className="px-5 py-3">Payment date</th>
                <th scope="col" className="px-5 py-3 text-right">Amount paid</th>
                <th scope="col" className="px-5 py-3 text-right">Receipt</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {payments.map(payment => (
                <tr key={payment.reference}>
                  <td className="break-all px-5 py-3 font-mono text-slate-700">{payment.reference}</td>
                  <td className="px-5 py-3 text-slate-700">{payment.session} · {payment.term}</td>
                  <td className="px-5 py-3 text-slate-700">{formatDate(payment.paidAt)}</td>
                  <td className="whitespace-nowrap px-5 py-3 text-right font-semibold tabular-nums">{formatCurrency(payment.amount)}</td>
                  <td className="whitespace-nowrap px-5 py-3 text-right">
                    <Link
                      className="font-semibold text-indigo-700 underline"
                      href={"/student/scratch-card-payment?reference=" + encodeURIComponent(payment.reference)}
                    >
                      View receipt
                    </Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
