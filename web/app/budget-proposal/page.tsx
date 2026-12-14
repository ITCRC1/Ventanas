"use client";

import { AppShell } from "@/components/AppShell";
import { BudgetProposalView } from "@/components/BudgetProposalView";

export default function BudgetProposalPage() {
  return (
    <AppShell>
      <p className="mb-2 text-xs text-slate-500">
        El presupuesto del año, armado desde el Job Cost y el cronograma. Empieza por el{" "}
        <b>Dashboard</b>; abajo están el resumen por mes, el detalle por proyecto y la vista
        semanal. Cambiá el año y se recalcula. Esta pantalla no modifica nada.
      </p>
      <BudgetProposalView />
    </AppShell>
  );
}
