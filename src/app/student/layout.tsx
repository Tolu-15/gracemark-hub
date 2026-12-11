"use client";

import React from "react";
import { usePathname } from "next/navigation";
import Link from "next/link";
import { isAllowedFinancialPath } from "@/lib/guard";
import AuthGuard, { useStudentLock } from "@/components/shared/AuthGuard";
import PortalLayout, { NavItem } from "@/components/shared/PortalLayout";
import { PAYMENTS_ENABLED } from "@/lib/features";
import { useAnnouncementBadge, badgeText } from "@/components/announcements/useAnnouncementBadge";

const studentNavItems: NavItem[] = [
  
  {
    label: "Results Dashboard",
    href: "/student/dashboard",
    icon: (
      <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth="2"
          d="M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z"
        />
      </svg>
    ),
  },
  {
    label: "My Assessments",
    href: "/student/assessments",
    icon: (
      <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth="2"
          d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2m-3 7h3m-3 4h3m-6-4h.01M9 16h.01"
        />
      </svg>
    ),
  },
  {
    label: "Report Sheet",
    href: "/student/result",
    icon: (
      <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth="2"
          d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z"
        />
      </svg>
    ),
  },
  // {
  //   label: "Performance Summary",
  //   href: "/student/summary-notavailable",
  //   icon: (
  //     <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
  //       <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M7 16l4-4 3 3 5-6M5 21h14a2 2 0 002-2V5a2 2 0 00-2-2H5a2 2 0 00-2 2v14a2 2 0 002 2z" />
  //     </svg>
  //   ),
  // },
  {
    label: "My Badges",
    href: "/student/badges",
    icon: (
      <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth="2"
          d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z"
        />
      </svg>
    ),
  },
  { label: "Result corrections", href: "/student/corrections" },
  {
    label: "Bio Profile",
    href: "/student/profile",
    icon: (
      <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth="2"
          d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z"
        />
      </svg>
    ),
  },
  {
    category: "School",
    label: "Class Timetable",
    href: "/student/timetable",
  },
  {
    category: "School",
    label: "Announcements",
    href: "/student/announcements",
  },
  {
    category: "Fees & Financials",
    label: "School Fees",
    href: "/student/school-fees",
    disabled: !PAYMENTS_ENABLED,
  },
  {
    category: "Fees & Financials",
    label: "Payment History",
    href: "/student/payment-history",
  },
  {
    category: "Fees & Financials",
    label: "Payment Receipts",
    href: "/student/receipts",
  },
  {
    category: "Fees & Financials",
    label: "Financial Report",
    href: "/student/financial-report",
  },
  {
    category: "Account",
    label: "Change Password",
    href: "/student/change-password",
  },
];

export default function StudentLayout({ children }: { children: React.ReactNode }) {
  return (
    <AuthGuard requiredRole="student">
      <StudentShell>{children}</StudentShell>
    </AuthGuard>
  );
}

function StudentShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const locked = useStudentLock();
  if (pathname === "/student/locked") return <>{children}</>;
  if (locked) {
    if (!isAllowedFinancialPath(pathname || "")) return null;
    return (
      <div className="min-h-screen bg-slate-50">
        <nav aria-label="Student finance" className="print:hidden bg-white border-b border-slate-200 px-5 py-4">
          <Link href="/student/locked" className="font-semibold text-sm text-indigo-700 hover:underline">← Finance overview</Link>
        </nav>
        {children}
      </div>
    );
  }
  return <StudentPortal>{children}</StudentPortal>;
}

function StudentPortal({ children }: { children: React.ReactNode }) {
  const unread = useAnnouncementBadge();
  const navItems = studentNavItems.map((i) => (i.href === "/student/announcements" ? { ...i, badge: badgeText(unread) } : i));
  return <PortalLayout role="student" navItems={navItems}>{children}</PortalLayout>;
}
