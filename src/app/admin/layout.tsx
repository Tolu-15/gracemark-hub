"use client";

import React from "react";
import { usePathname } from "next/navigation";
import AuthGuard from "@/components/shared/AuthGuard";
import PortalLayout, { NavItem } from "@/components/shared/PortalLayout";
import { useAnnouncementBadge, badgeText } from "@/components/announcements/useAnnouncementBadge";
import { usePendingActions } from "@/components/shared/usePendingActions";
import { useIsDeveloper } from "@/components/shared/useIsDeveloper";
import { useIsRestrictedAdmin } from "@/components/shared/useIsRestrictedAdmin";

// Pages a view-only admin (e.g. the proprietress) can see in the nav.
const RESTRICTED_ADMIN_HREFS = new Set([
  "/admin/dashboard",
  "/admin/historical-results",
  "/admin/leaderboard",
  "/admin/report-cards",
  "/admin/settings/change-password",
]);

const adminNavItems: NavItem[] = [
  

  {
    label: "Dashboard",
    href: "/admin/dashboard",
    icon: (
      <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth="2"
          d="M4 6a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2H6a2 2 0 01-2-2V6zM14 6a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2h-2a2 2 0 01-2-2V6zM4 16a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2H6a2 2 0 01-2-2v-2zM14 16a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2h-2a2 2 0 01-2-2v-2z"
        />
      </svg>
    ),
  },
  {
    category: "Academics & Staff",
    label: "Manage Teachers",
    href: "/admin/teachers",
  },
  {
    category: "Academics & Staff",
    label: "Teacher Gradebook",
    href: "/admin/teachers/gradebook",
  },
  {
    category: "Academics & Staff",
    label: "Teacher Mark Sheet",
    href: "/admin/teachers/score-sheet",
  },
  {
    category: "Academics & Staff",
    label: "Manage Subjects",
    href: "/admin/subjects",
  },
  {
    category: "Academics & Staff",
    label: "Class Subject Lists",
    href: "/admin/subjects/lists",
  },
  {
    category: "Academics & Staff",
    label: "Result Approvals",
    href: "/admin/approvals",
  },
  {
    category: "Academics & Staff",
    label: "Late Score Sheets",
    href: "/admin/late-sheets",
  },
  {
    category: "Academics & Staff",
    label: "Attendance",
    href: "/admin/attendance",
  },
  {
    category: "Academics & Staff",
    label: "Academic Setup",
    href: "/admin/term-setup",
  },
  {
    category: "Academics & Staff",
    label: "Results Correction",
    href: "/admin/corrections",
  },
  {
    category: "Academics & Staff",
    label: "Academic support",
    href: "/admin/academic-support"
  },
  {
    category: "Academics & Staff",
    label: "Student Remarks",
    href: "/admin/remarks",
  },
  {
    category: "Academics & Staff",
    label: "Class Promotions",
    href: "/admin/promotions",
  },
  {
    category: "Academics & Staff",
    label: "Student Results & Broadsheets",
    href: "/admin/historical-results",
  },
  {
    category: "Academics & Staff",
    label: "Leaderboard",
    href: "/admin/leaderboard",
  },
  {
    category: "Academics & Staff",
    label: "Badges",
    href: "/admin/badges",
  },
  {
    category: "Academics & Staff",
    label: "Timetable",
    href: "/admin/timetable",
  },
  {
    category: "Academics & Staff",
    label: "Announcements",
    href: "/admin/announcements",
  },
  {
    category: "Academics & Staff",
    label: "Bulk Report Cards",
    href: "/admin/report-cards",
  },
  {
    category: "Students & Portal",
    label: "Manage Students",
    href: "/admin/students",
  },
  {
    category: "Students & Portal",
    label: "Payment Status",
    href: "/admin/students/payment-status",
  },
  {
    category: "Students & Portal",
    label: "Portal Access Control",
    href: "/admin/students/access",
  },
  {
    category: "Students & Portal",
    label: "Student Logins",
    href: "/admin/students/logins",
  },
  { category: "Finance & Fees", label: "Financial Overview", href: "/admin/finance/overview" },
  { category: "Finance & Fees", label: "Fee Structures", href: "/admin/finance/fees" },
  { category: "Finance & Fees", label: "Bills and Invoices", href: "/admin/finance/invoices" },
  { category: "Finance & Fees", label: "Transaction Ledger", href: "/admin/finance/payments" },
  { category: "Finance & Fees", label: "Receipts", href: "/admin/finance/receipts" },
  { category: "Finance & Fees", label: "Refunds and Excess Payments", href: "/admin/finance/refunds" },
  { category: "Finance & Fees", label: "Payment Reconciliation", href: "/admin/finance/reconciliation" },
  { category: "Finance & Fees", label: "Outstanding Fees", href: "/admin/finance/outstanding" },
  { category: "Finance & Fees", label: "Financial Reports", href: "/admin/finance/reports" },
  { category: "Finance & Fees", label: "Financial Audit Trail", href: "/admin/finance/audit" },
  {
    category: "Finance & Fees",
    label: "Scratch Cards",
    href: "/admin/scratch-cards",
   },
  // {
  //   category: "Admissions & CBT",
  //   label: "Form Builder & QR Codes",
  //   href: "/admin/forms",
  // },
  // {
  //   category: "Admissions & CBT",
  //   label: "CBT Exam Manager",
  //   href: "/admin/exams",
  // },
  // {
  //   category: "Admissions & CBT",
  //   label: "Applicants",
  //   href: "/admin/admissions/applicants",
  // },
  // {
  //   category: "Admissions & CBT",
  //   label: "Admission Form Packages",
  //   href: "/admin/admissions/forms",
  // },
  {
    category: "Settings",
    label: "Portal Access Policy",
    href: "/admin/settings/portal-access",
  },
  {
    category: "Settings",
    label: "Database Backup & Recovery",
    href: "/admin/backup",
  },
  {
    category: "Settings",
    label: "Audit Log",
    href: "/admin/audit-log",
  },
  {
    category: "Settings",
    label: "Change Password",
    href: "/admin/settings/change-password",
  },
];

export default function AdminLayout({ children }: { children: React.ReactNode }) {
  const unread = useAnnouncementBadge();
  const { count: pendingApprovals } = usePendingActions();
  const isDeveloper = useIsDeveloper();
  const pathname = usePathname();
  const isRestricted = useIsRestrictedAdmin();
  let navItems = adminNavItems.map((i) => {
    if (i.href === "/admin/announcements") return { ...i, badge: badgeText(unread) };
    if (i.href === "/admin/approvals") return { ...i, badge: badgeText(pendingApprovals) };
    return i;
  });
  if (isRestricted) {
    navItems = navItems.filter((i) => RESTRICTED_ADMIN_HREFS.has(i.href));
  }
  if (isDeveloper && !isRestricted) {
    navItems.push({
      category: "Developer",
      label: "Dev Tools",
      href: "/admin/dev-tools",
    });
    navItems.push({
      category: "Developer",
      label: "Feedback Inbox",
      href: "/admin/dev-tools/feedback",
    });
  }
  return (
    <AuthGuard requiredRole="admin">
      <PortalLayout role="admin" navItems={navItems}>
        {isRestricted && !RESTRICTED_ADMIN_HREFS.has(pathname) ? <p>This page requires full administrator access.</p> : children}
      </PortalLayout>
    </AuthGuard>
  );
}
