import type { ReactNode } from "react";
import { redirect } from "next/navigation";
import { ADMISSIONS_OPEN } from "@/lib/features";

export default function AdmissionLayout({ children }: { children: ReactNode }) {
  if (!ADMISSIONS_OPEN) redirect("/");
  return children;
}
