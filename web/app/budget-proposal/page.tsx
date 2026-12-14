"use client";

import { AppShell } from "@/components/AppShell";
import { BudgetProposalView } from "@/components/BudgetProposalView";

export default function BudgetProposalPage() {
  return (
    <AppShell>
      <p className="mb-2 text-xs text-slate-500">
        The year&apos;s budget, built from the Job Cost and the schedule. Start on the{" "}
        <b>Dashboard</b>; below it are the month summary, the detail by project and the weekly view.
        Change the year and it recalculates. This screen changes nothing.
      </p>
      <BudgetProposalView />
    </AppShell>
  );
}
