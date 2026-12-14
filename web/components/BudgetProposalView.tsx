"use client";

// Presupuesto anual por semana, con el JOB COST como estándar.
//
// Regla de la pantalla: **ninguna línea del Job Cost queda afuera.** Las 78
// salen, tengan remanente o no. Una línea que no aparece es una línea que nadie
// revisa, y en un presupuesto eso es justo lo que no se puede permitir.
//
// El remanente de cada línea se parte en cuatro tramos que tienen que sumarlo:
//   VENCIDO    la semana ya pasó y sigue sin gastarse
//   ARRASTRE   de hoy a fin del año en curso
//   PLAN       dentro del año que se presupuesta
//   POSTERIOR  más adelante
// y la propuesta es VENCIDO + ARRASTRE + PLAN. El control "sin ubicar" avisa si
// queda remanente que el cronograma no pone en ningún año.
//
// ⚠️ TRES SUB-TABS, no una tabla de sesenta columnas.
//
// Owner, 2026-11-08: *«quiero que haya varios sub tabs dentro del tab para
// hacerlo fácil de leer»*. Antes esto era el bloque de plata y las 52 semanas
// en la misma tabla: había que barrer a lo ancho para leer una línea, y el
// encabezado de mes quedaba lejos de la cifra. Ahora:
//
//   Datos      lo que la línea tiene y cómo se reparte el remanente
//   Mes a mes  enero a diciembre (o por semana, si hace falta el detalle)
//   Budget     cómo va quedando el año, por sección
//
// Las tres leen el MISMO payload y respetan el filtro de líneas cerradas, así
// que no pueden contradecirse: no hay tres cálculos, hay tres vistas.

import { Fragment, useMemo, useState } from "react";

import { api } from "@/lib/api";
import { type BudgetProposalRow, useBudgetProposal, useMe } from "@/lib/hooks";

import { BudgetGridView } from "./BudgetGridView";

const MES = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];

type Vista = "tablero" | "resumen" | "meses" | "semanas" | "datos" | "anio" | "grid";

/** Los tramos del remanente: qué son, de dónde salen y cómo se leen por línea.
 *
 * ⚠️ `de` NO es decoración: es el único lugar donde queda escrito, para quien
 * lea la pantalla, por qué un monto vale lo que vale. Un número que no se puede
 * abrir es un número que hay que creer, y este reporte va al dueño.
 *
 * `linea` devuelve lo que esa línea aporta al tramo. La suma de los aportes
 * TIENE que dar el total de arriba — el panel lo muestra y así se puede
 * verificar sin salir de la pantalla. */
const TRAMOS = {
  remanente: {
    etq: "Job Cost remaining",
    de: "Budget Revised − Spend, line by line, from v_wbs_financials: the same view that feeds the Job Cost. It is what is left to spend.",
    linea: (f: BudgetProposalRow) => f.remaining,
    cls: "text-slate-900",
  },
  vencido: {
    etq: "Overdue (week already passed)",
    de: "Money the schedule put in a week that has already passed (after the Forecast cut-off but before today) and is still unspent. It did not vanish — it needs to be moved somewhere.",
    linea: (f: BudgetProposalRow) => f.vencido,
    cls: "text-red-700",
  },
  arrastre: {
    // ⚠️ El rotulo cambia con el año elegido, porque el numero cambia de
    // significado. El calculo es «todo lo planeado ANTES del año presupuestado
    // que todavia no paso». Con el año siguiente eso es exactamente «lo que
    // queda de este año» —son los unicos dias que caben en el medio—. Con 2028
    // son TAMBIEN los doce meses de 2027: $4,735,479 bajo un rotulo que dice
    // «this year» es una mentira de cuatro millones y medio.
    etq: "Carry-over from this year",
    de: "What the schedule holds from today to December 31 of the current year and has not been spent yet. As weeks pass without being executed this amount does NOT vanish: it migrates to «Overdue». On December 31 it reaches zero.",
    linea: (f: BudgetProposalRow) => f.arrastre,
    cls: "text-amber-700",
  },
  plan: {
    etq: "Plan",
    de: "What the schedule already holds inside the year being budgeted. It comes from schedule_cell, week by week.",
    linea: (f: BudgetProposalRow) => f.plan_total,
    cls: "text-slate-900",
  },
  posterior: {
    etq: "After",
    de: "What the schedule puts in later years. It is not part of this year's proposal, but it is shown so the remaining adds up.",
    linea: (f: BudgetProposalRow) => f.posterior,
    cls: "text-slate-500",
  },
  sin_ubicar: {
    etq: "Unplaced",
    de: "Remaining − (overdue + carry-over + plan + after). It has to be zero: if it is not, there is money pending that the schedule puts in NO year at all, and then the budget is incomplete.",
    linea: (f: BudgetProposalRow) =>
      f.remaining - (f.vencido + f.arrastre + f.plan_total + f.posterior),
    cls: "text-emerald-700",
  },
} as const;

type Tramo = keyof typeof TRAMOS;

function usd(n: number | null | undefined): string {
  if (!n) return "—";
  return n.toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 0,
  });
}

/** Los doce meses de una línea, sumando sus semanas. */
function porMes(f: BudgetProposalRow): number[] {
  const m = Array(12).fill(0) as number[];
  for (const [w, v] of Object.entries(f.propuesta ?? {})) {
    const i = Number(w.slice(5, 7)) - 1;
    if (i >= 0 && i < 12) m[i] += Number(v) || 0;
  }
  return m;
}

export function BudgetProposalView() {
  const ahora = new Date().getFullYear();
  const [anio, setAnio] = useState(ahora + 1);
  const [soloConMonto, setSoloConMonto] = useState(false);
  // ⚠️ Arranca en el RESUMEN, no en Line Data. Esta pantalla se le muestra a
  // los dueños (owner, 2026-12-14: «es para presentar a los dueños»), y lo
  // primero que se ve no puede ser la grilla de trabajo.
  const [vista, setVista] = useState<Vista>("tablero");
  const [abierto, setAbierto] = useState<Tramo | null>(null);
  const q = useBudgetProposal(anio);
  const d = q.data;
  // ⚠️ La grilla ESCRIBE. El resto de esta pantalla es de solo lectura, asi
  // que el cuarto sub-tab solo aparece para quien puede editar el
  // cronograma: mostrarselo a un viewer seria ofrecerle algo que la API le
  // va a rechazar.
  const me = useMe();
  const puedeEditar = (me.data?.permissions ?? []).includes("schedule.edit");

  const bandas = useMemo(() => {
    const out: { mes: number; desde: number; hasta: number }[] = [];
    (d?.semanas ?? []).forEach((w, i) => {
      const m = Number(w.slice(5, 7)) - 1;
      const u = out[out.length - 1];
      if (u && u.mes === m) u.hasta = i;
      else out.push({ mes: m, desde: i, hasta: i });
    });
    return out;
  }, [d?.semanas]);

  /** Las lineas agrupadas por SECCION del WBS -- las mismas once del Job Cost,
   *  0 a 10, en el mismo orden y con los mismos nombres.
   *
   *  ⚠️ Antes agrupaba por `category`, que daba OCHO grupos con otros nombres
   *  («Overhead», «CFIA Condo», «Setena D1»...). Mismos datos, dos arboles
   *  distintos: saltar del Job Cost a este tab obligaba a recomponer el mapa de
   *  cabeza, y el owner lo pidio explicito -- «ni mas ni menos».
   *
   *  El orden sale del payload, que ya viene ordenado por seccion: un Map de JS
   *  conserva el orden de insercion, asi que no hace falta reordenar aca. */
  const porCat = useMemo(() => {
    const m = new Map<string, BudgetProposalRow[]>();
    for (const f of d?.filas ?? []) {
      if (soloConMonto && f.propuesta_total < 0.5 && f.remaining < 0.5) continue;
      const k = f.seccion === null ? "—" : `${f.seccion} ${f.seccion_titulo}`.trim();
      const a = m.get(k);
      if (a) a.push(f);
      else m.set(k, [f]);
    }
    return [...m.entries()];
  }, [d?.filas, soloConMonto]);

  if (q.isLoading) return <p className="text-sm text-slate-500">Calculating the budget…</p>;
  if (q.isError || !d)
    return <p className="text-sm text-red-700">Could not calculate the budget.</p>;

  const t = d.totales;
  const mostradas = porCat.reduce((s, [, ls]) => s + ls.length, 0);
  // ⚠️ El editable va SEGUNDO, no último. Es el que se usa a diario; dejarlo al
  // final lo escondía detrás de tres vistas de solo lectura.
  //
  // Y cada uno lleva su color: antes el que no estaba activo era gris sobre
  // blanco y no se leía como un botón —el owner no los encontraba—. El de
  // edición va en azul porque es el único que ESCRIBE: conviene que se
  // distinga de un vistazo de los que solo muestran.
  // Los tres primeros son los de PRESENTACION, en el orden en que se cuenta
  // el presupuesto a un dueño: cuánto es y cuándo sale, después en qué, y al
  // final el detalle semanal. Line Data y la grilla son de trabajo y van
  // atrás.
  //
  // ⚠️ El editable sigue existiendo solo para quien puede escribir: enseñarle
  // el botón a un viewer es ofrecerle algo que la API le va a rechazar.
  const TABS: [Vista, string, string, string][] = [
    ["tablero", "Dashboard", `The ${anio} figures at a glance`, "bg-[#1161AA] ring-[#163C5E]"],
    [
      "resumen",
      "Month Summary",
      `${anio} month by month, with the year total`,
      "bg-[#1161AA] ring-[#163C5E]",
    ],
    [
      "meses",
      "Month by Month",
      `Every Job Cost line, January to December ${anio}`,
      "bg-teal-600 ring-teal-700",
    ],
    ["semanas", "By Week", `The 52 weeks of ${anio}, line by line`, "bg-teal-600 ring-teal-700"],
    [
      "datos",
      "Line Data",
      "Budget, spent, and how the remaining splits",
      "bg-slate-600 ring-slate-700",
    ],
    ["anio", "By Section", "The year by WBS section", "bg-slate-600 ring-slate-700"],
    ...(puedeEditar
      ? ([
          [
            "grid",
            `✎ Edit ${anio}`,
            `Edit ${anio} with ${anio - 1} beside it`,
            "bg-[#1161AA] ring-[#0E5490]",
          ],
        ] as [Vista, string, string, string][])
      : []),
  ];

  return (
    <div className="space-y-3">
      <div className="rounded-lg border border-teal-200 bg-teal-50/60">
        <div className="flex flex-wrap items-center justify-between gap-3 px-3 py-2">
          <div className="flex flex-wrap items-center gap-3">
            <label className="flex items-center gap-2 text-xs font-semibold text-teal-900">
              Year
              <select
                value={anio}
                onChange={(e) => setAnio(Number(e.target.value))}
                className="rounded border border-teal-300 bg-white px-2 py-1 text-sm font-bold text-teal-900"
              >
                {[ahora, ahora + 1, ahora + 2, ahora + 3].map((y) => (
                  <option key={y} value={y}>
                    {y}
                  </option>
                ))}
              </select>
            </label>
            <span className="text-xl font-bold text-teal-900 tabular">{usd(t.propuesta)}</span>
            <span className="text-xs text-teal-700">
              {anio} proposal · {mostradas} of {t.lineas} Job Cost lines
            </span>
          </div>
          <div className="flex items-center gap-2">
            <label className="flex items-center gap-1 text-xs text-teal-800">
              <input
                type="checkbox"
                checked={soloConMonto}
                onChange={(e) => setSoloConMonto(e.target.checked)}
              />
              Hide closed lines
            </label>
            <button
              type="button"
              onClick={() => void api.abrir(`/budget-proposal/export.xlsx?anio=${anio}`, true)}
              className="rounded border border-emerald-600 bg-emerald-50 px-2.5 py-1 text-xs font-semibold text-emerald-700 hover:bg-emerald-100"
            >
              ⬇ Excel
            </button>
          </div>
        </div>

        {/* Los cuatro tramos del remanente, y el control de que cierren.
            Cada uno se abre: muestra de dónde sale y qué líneas lo componen. */}
        <div
          className={`grid grid-cols-2 gap-x-4 gap-y-1 border-t border-teal-200 bg-white/60 px-3 py-2 text-xs ${
            vista === "grid" ? "sm:grid-cols-6" : "sm:grid-cols-5"
          }`}
        >
          {(
            [
              ["remanente", t.remanente],
              ["vencido", t.vencido],
              ["arrastre", t.arrastre],
              ["plan", t.plan],
              ["posterior", t.posterior],
              // Unplaced es un control del cronograma, no una cifra del año:
              // sale solo mientras se edita. En las vistas de presentación
              // era un número rojo que el dueño no sabe leer.
              ...(vista === "grid" ? ([["sin_ubicar", t.sin_ubicar]] as [Tramo, number][]) : []),
            ] as [Tramo, number][]
          ).map(([k, v]) => {
            const tr = TRAMOS[k];
            const et =
              k === "plan" || k === "posterior"
                ? `${tr.etq} ${anio}`
                : k === "arrastre" && anio > ahora + 1
                  ? // Con un año lejano esto ya no es «lo que queda de este año»:
                    // son todos los años que hay en el medio. Se dice asi.
                    `Pending before ${anio}`
                  : tr.etq;
            const cls = k === "sin_ubicar" && Math.abs(v) > 5 ? "text-red-700" : tr.cls;
            return (
              <button
                key={k}
                type="button"
                onClick={() => setAbierto(abierto === k ? null : k)}
                title="Click to see where it comes from and which lines make it up"
                className={`rounded px-1 py-0.5 text-left transition hover:bg-teal-100/70 ${
                  abierto === k ? "bg-teal-100 ring-1 ring-teal-400" : ""
                }`}
              >
                <div className="uppercase tracking-wide text-slate-400">
                  {et} <span className="text-teal-600">▾</span>
                </div>
                <div className={`tabular font-bold ${cls}`}>{usd(v)}</div>
              </button>
            );
          })}
        </div>
      </div>

      {abierto ? (
        <Desglose
          tramo={abierto}
          anio={anio}
          filas={d.filas}
          total={d.totales[abierto === "remanente" ? "remanente" : abierto]}
          onCerrar={() => setAbierto(null)}
        />
      ) : null}

      {/* Los sub-tabs. Todas las vistas leen el mismo payload. */}
      <div className="flex flex-wrap items-center gap-2">
        {TABS.map(([k, etq, ayuda, color]) => {
          const activo = vista === k;
          return (
            <button
              key={k}
              type="button"
              onClick={() => setVista(k)}
              title={ayuda}
              className={`rounded-md px-4 py-2 text-sm font-bold transition ${
                activo
                  ? `${color} text-white shadow ring-2 ring-offset-1`
                  : "bg-slate-100 text-slate-700 ring-1 ring-slate-300 hover:bg-slate-200"
              }`}
            >
              {etq}
            </button>
          );
        })}
      </div>

      {/* La grilla trae su propio contenedor y su propio scroll: meterla dentro
          de este le pondria dos barras y dos bordes. */}
      <div
        className={
          vista === "grid"
            ? ""
            : vista === "resumen" || vista === "tablero"
              ? ""
              : "max-h-[68vh] overflow-auto rounded-lg border border-slate-200 bg-white"
        }
      >
        {vista === "tablero" ? (
          <Tablero d={d} porCat={porCat} />
        ) : vista === "resumen" ? (
          <ResumenPorMes d={d} porCat={porCat} />
        ) : vista === "datos" ? (
          <TablaDatos d={d} porCat={porCat} />
        ) : vista === "meses" ? (
          <TablaMeses d={d} porCat={porCat} bandas={bandas} porSemana={false} />
        ) : vista === "semanas" ? (
          <TablaMeses d={d} porCat={porCat} bandas={bandas} porSemana={true} />
        ) : vista === "anio" ? (
          <TablaAnio d={d} porCat={porCat} />
        ) : (
          <BudgetGridView anio={anio} />
        )}
      </div>
    </div>
  );
}

/* ── Dashboard del año: las cifras de un vistazo ──────────────────────────
 *
 * Owner, 2026-12-14: «métricas tipo dashboard del budget 2027». Es lo primero
 * que se abre, así que responde las cuatro preguntas que hace un dueño antes
 * de mirar un número: cuánto es, cuándo sale, en qué se va, y qué queda fuera.
 *
 * ⚠️ SOLO el año elegido. Nada de acumulados del proyecto: eso vive en el
 * Dashboard general y mezclarlos acá es como se lee mal una cifra.
 *
 * Todo sale del mismo payload que las otras vistas: ni un número se recalcula
 * por su cuenta.                                                            */

function Kpi({
  rotulo,
  valor,
  nota,
  tono = "normal",
}: {
  rotulo: string;
  valor: string;
  nota?: string;
  tono?: "normal" | "fuerte" | "aviso";
}) {
  const piel =
    tono === "fuerte"
      ? "border-[#163C5E] bg-[#1161AA] text-white"
      : tono === "aviso"
        ? "border-amber-300 bg-amber-50 text-amber-900"
        : "border-slate-200 bg-white text-slate-800";
  const sec =
    tono === "fuerte" ? "text-white/70" : tono === "aviso" ? "text-amber-700" : "text-slate-500";
  return (
    <div className={`rounded-lg border px-4 py-3 ${piel}`}>
      <div className={`text-[11px] font-semibold uppercase tracking-wide ${sec}`}>{rotulo}</div>
      <div className="tabular mt-0.5 text-2xl font-bold">{valor}</div>
      {nota ? <div className={`mt-0.5 text-xs ${sec}`}>{nota}</div> : null}
    </div>
  );
}

const ALTO_BARRAS = 72; // px — ver la nota en la gráfica mes a mes

function Tablero({
  d,
  porCat,
}: {
  d: NonNullable<ReturnType<typeof useBudgetProposal>["data"]>;
  porCat: [string, BudgetProposalRow[]][];
}) {
  const t = d.totales;
  const filas = d.filas ?? [];
  const meses = filas.reduce(
    (acc, f) => porMes(f).map((v, i) => acc[i] + v),
    Array(12).fill(0) as number[],
  );
  const total = meses.reduce((a, b) => a + b, 0);
  const conMonto = meses.filter((v) => v > 0.5).length;
  const iPico = meses.indexOf(Math.max(...meses));
  const trimestres = [0, 1, 2, 3].map((q) =>
    meses.slice(q * 3, q * 3 + 3).reduce((a, b) => a + b, 0),
  );
  const lineas = filas
    .filter((f) => f.propuesta_total > 0.5)
    .sort((a, b) => b.propuesta_total - a.propuesta_total);
  const top5 = lineas.slice(0, 5);
  const concentracion = total ? (top5.reduce((s, f) => s + f.propuesta_total, 0) / total) * 100 : 0;
  const secciones = porCat
    .map(([cat, ls]) => ({ cat, total: ls.reduce((s, f) => s + f.propuesta_total, 0) }))
    .filter((x) => x.total > 0.5)
    .sort((a, b) => b.total - a.total);
  const pico = Math.max(...meses, 1);
  const picoQ = Math.max(...trimestres, 1);

  return (
    <div className="space-y-2">
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
        <Kpi
          rotulo={`${d.anio} Budget`}
          valor={usd(total)}
          nota={`${lineas.length} lines with activity`}
          tono="fuerte"
        />
        <Kpi
          rotulo="Monthly average"
          valor={usd(conMonto ? total / conMonto : 0)}
          nota={`${conMonto} of 12 months with outflow`}
        />
        <Kpi
          rotulo="Peak month"
          valor={usd(meses[iPico])}
          nota={`${MES[iPico]} · ${total ? ((meses[iPico] / total) * 100).toFixed(0) : 0}% of the year`}
        />
      </div>

      <div className="grid gap-2 lg:grid-cols-2">
        {/* Cuándo sale la plata */}
        <div className="rounded border border-slate-200 bg-white p-2.5">
          <div className="mb-1.5 text-xs font-bold text-slate-800">By quarter</div>
          {trimestres.map((v, i) => (
            <div key={`Q${i + 1}`} className="mb-1">
              <div className="flex items-baseline justify-between text-xs">
                <span className="font-semibold text-slate-600">
                  Q{i + 1} · {MES[i * 3]}–{MES[i * 3 + 2]}
                </span>
                <span className="tabular font-semibold text-slate-800">
                  {usd(v)}
                  <span className="ml-2 font-normal text-slate-400">
                    {total ? `${((v / total) * 100).toFixed(0)}%` : ""}
                  </span>
                </span>
              </div>
              <div className="mt-0.5 h-2 rounded-sm bg-slate-100">
                <div
                  className="h-2 rounded-sm bg-[#1161AA]"
                  style={{ width: `${(v / picoQ) * 100}%` }}
                />
              </div>
            </div>
          ))}
        </div>

        {/* Mes a mes, compacto */}
        <div className="rounded border border-slate-200 bg-white p-2.5">
          <div className="mb-1.5 text-xs font-bold text-slate-800">Month by month</div>
          {/* ⚠️ El alto de la barra va en PIXELES, no en %. Un alto en % se
              resuelve contra el padre, y el padre de cada barra es una columna
              flex sin alto propio: el porcentaje daba cero y la gráfica salía
              en blanco. */}
          <div className="flex items-end gap-1" style={{ height: ALTO_BARRAS + 14 }}>
            {meses.map((v, i) => (
              <div key={MES[i]} className="flex flex-1 flex-col items-center gap-1">
                <div
                  title={`${MES[i]}: ${usd(v)}`}
                  className={`w-full rounded-t-sm ${i === iPico ? "bg-[#163C5E]" : "bg-[#1161AA]"}`}
                  style={{ height: Math.max((v / pico) * ALTO_BARRAS, v ? 2 : 0) }}
                />
                <span className="text-[9px] text-slate-500">{MES[i].slice(0, 1)}</span>
              </div>
            ))}
          </div>
        </div>
      </div>

      <div className="grid gap-2 lg:grid-cols-2">
        {/* En qué se va */}
        <div className="rounded border border-slate-200 bg-white p-2.5">
          <div className="mb-1.5 text-xs font-bold text-slate-800">Where the year goes</div>
          {secciones.slice(0, 7).map((r) => (
            <div key={r.cat} className="mb-1 flex items-center gap-2 text-[11px]">
              <span className="w-44 shrink-0 truncate font-semibold text-teal-900" title={r.cat}>
                {r.cat}
              </span>
              <div className="h-2 flex-1 rounded-sm bg-slate-100">
                <div
                  className="h-2 rounded-sm bg-teal-600"
                  style={{ width: `${(r.total / (secciones[0]?.total || 1)) * 100}%` }}
                />
              </div>
              <span className="tabular w-24 shrink-0 text-right font-semibold">{usd(r.total)}</span>
            </div>
          ))}
          {secciones.length > 7 ? (
            <div className="mt-2 text-xs text-slate-400">
              and {secciones.length - 7} more sections
            </div>
          ) : null}
        </div>

        {/* Las cinco que mandan */}
        <div className="rounded border border-slate-200 bg-white p-2.5">
          <div className="mb-1 text-sm font-bold text-slate-800">The five biggest</div>
          <div className="mb-3 text-xs text-slate-500">
            They hold <b>{concentracion.toFixed(0)}%</b> of the {d.anio} budget.
          </div>
          <table className="w-full text-xs">
            <tbody>
              {top5.map((f) => (
                <tr key={f.wbs_code} className="border-b border-slate-100">
                  <td className="py-1.5 pr-2 font-mono text-slate-400">{f.wbs_code}</td>
                  <td className="py-1.5 pr-2 font-semibold text-slate-700">{f.title}</td>
                  <td className="tabular py-1.5 text-right font-bold">{usd(f.propuesta_total)}</td>
                  <td className="tabular w-12 py-1.5 text-right text-slate-400">
                    {total ? `${((f.propuesta_total / total) * 100).toFixed(0)}%` : ""}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

/* ── Resumen por mes: la vista que se le muestra a los dueños ──────────────
 *
 * Owner, 2026-12-14: «es para presentar a los dueños». Por eso NO es una
 * grilla: es el año contado en tres pasos —cuánto es, cuándo sale, en qué se
 * va— con los números grandes y sin columnas que haya que descifrar.
 *
 * Lee el MISMO payload que las demás vistas. Ni un número se calcula aparte:
 * si alguna vez difiere de «Por mes y proyecto», es que alguien duplicó la
 * cuenta.                                                                   */

function ResumenPorMes({
  d,
  porCat,
}: {
  d: NonNullable<ReturnType<typeof useBudgetProposal>["data"]>;
  porCat: [string, BudgetProposalRow[]][];
}) {
  const t = d.totales;
  const meses = (d.filas ?? []).reduce(
    (acc, f) => porMes(f).map((v, i) => acc[i] + v),
    Array(12).fill(0) as number[],
  );
  const total = meses.reduce((a, b) => a + b, 0);
  const pico = Math.max(...meses, 1);
  // Las secciones con plata, de mayor a menor: a un dueño le importa en qué se
  // va el año, no el orden del WBS.
  const secciones = porCat
    .map(([cat, ls]) => ({
      cat,
      total: ls.reduce((s, f) => s + f.propuesta_total, 0),
      n: ls.length,
    }))
    .filter((x) => x.total > 0.5)
    .sort((a, b) => b.total - a.total);

  return (
    <div className="space-y-2">
      {/* El número del año en UNA linea: antes ocupaba un bloque de tres y
          empujaba las tablas fuera de la pantalla. */}
      <div className="flex flex-wrap items-baseline gap-x-3 rounded border border-[#163C5E] bg-[#1161AA] px-2 py-0.5 text-white">
        <span className="text-[10px] font-semibold uppercase tracking-wide text-white/70">
          {d.anio} Budget
        </span>
        <span className="tabular text-xl font-bold">{usd(total)}</span>
        <span className="text-[11px] text-white/70">
          {t.lineas} Job Cost lines · {secciones.length} sections with activity
        </span>
      </div>

      {/* Las dos tablas, lado a lado: juntas entran en una pantalla. */}
      <div className="grid gap-2 lg:grid-cols-2">
        <div className="overflow-hidden rounded border border-slate-200 bg-white">
          <table className="w-full border-collapse text-xs">
            <thead>
              <tr className="bg-slate-100 text-slate-700">
                <th className="px-2 py-1 text-left font-semibold">Month</th>
                <th className="px-2 py-1 text-right font-semibold">Amount</th>
                <th className="px-2 py-1 text-right font-semibold">% of year</th>
                <th className="px-2 py-1 text-left font-semibold">&nbsp;</th>
              </tr>
            </thead>
            <tbody>
              {meses.map((v, i) => (
                <tr key={MES[i]} className="border-b border-slate-100">
                  <td className="px-2 py-0.5 font-semibold text-slate-700">{MES[i]}</td>
                  <td className="tabular px-2 py-0.5 text-right font-semibold">
                    {v ? usd(v) : "—"}
                  </td>
                  <td className="tabular px-2 py-0.5 text-right text-slate-500">
                    {v && total ? `${((v / total) * 100).toFixed(1)}%` : ""}
                  </td>
                  <td className="w-1/2 px-2 py-0.5">
                    <div
                      className="h-2 rounded-sm bg-[#1161AA]"
                      style={{ width: `${Math.max((v / pico) * 100, v ? 1 : 0)}%` }}
                    />
                  </td>
                </tr>
              ))}
              <tr className="bg-[#1161AA] font-bold text-white">
                <td className="px-2 py-1">TOTAL {d.anio}</td>
                <td className="tabular px-2 py-1 text-right">{usd(total)}</td>
                <td className="px-2 py-1 text-right">100%</td>
                <td />
              </tr>
            </tbody>
          </table>
        </div>

        {/* En qué se va el año. */}
        <div className="overflow-hidden rounded border border-slate-200 bg-white">
          <table className="w-full border-collapse text-xs">
            <thead>
              <tr className="bg-slate-100 text-slate-700">
                <th className="px-2 py-1 text-left font-semibold">Section</th>
                <th className="px-2 py-1 text-right font-semibold">Lines</th>
                <th className="px-2 py-1 text-right font-semibold">{d.anio} amount</th>
                <th className="px-2 py-1 text-right font-semibold">% of year</th>
              </tr>
            </thead>
            <tbody>
              {secciones.map((r) => (
                <tr key={r.cat} className="border-b border-slate-100 hover:bg-slate-50">
                  <td className="px-2 py-0.5 font-semibold text-teal-900">{r.cat.toUpperCase()}</td>
                  <td className="tabular px-2 py-0.5 text-right text-slate-400">{r.n}</td>
                  <td className="tabular px-2 py-0.5 text-right font-semibold">{usd(r.total)}</td>
                  <td className="tabular px-2 py-0.5 text-right text-slate-500">
                    {total ? `${((r.total / total) * 100).toFixed(1)}%` : ""}
                  </td>
                </tr>
              ))}
              <tr className="bg-slate-800 font-bold text-white">
                <td className="px-2 py-1">TOTAL</td>
                <td className="tabular px-2 py-1 text-right">
                  {secciones.reduce((s, r) => s + r.n, 0)}
                </td>
                <td className="tabular px-2 py-1 text-right">{usd(total)}</td>
                <td className="px-2 py-1 text-right">100%</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

/* ── El desglose de un tramo: de dónde sale y qué líneas lo componen ────── */

function Desglose({
  tramo,
  anio,
  filas,
  total,
  onCerrar,
}: {
  tramo: Tramo;
  anio: number;
  filas: BudgetProposalRow[];
  total: number;
  onCerrar: () => void;
}) {
  const tr = TRAMOS[tramo];
  const aportes = filas
    .map((f) => ({ f, v: Math.round(tr.linea(f) * 100) / 100 }))
    .filter((x) => Math.abs(x.v) > 0.005)
    .sort((a, b) => Math.abs(b.v) - Math.abs(a.v));
  const suma = Math.round(aportes.reduce((s, x) => s + x.v, 0) * 100) / 100;
  // ⚠️ Si la suma de los aportes no da el total de arriba, lo decimos. Es el
  // único control que tiene quien lee: sin esto, el panel sería una lista
  // bonita que nadie puede contrastar contra nada.
  const cuadra = Math.abs(suma - total) < 0.5;

  return (
    <div className="rounded-lg border border-teal-300 bg-white">
      <div className="flex flex-wrap items-center gap-2 border-b border-teal-200 bg-teal-50 px-3 py-2">
        <span className="text-sm font-bold text-teal-900">
          {tramo === "plan" || tramo === "posterior"
            ? `${tr.etq} ${anio}`
            : tramo === "arrastre" && anio > new Date().getFullYear() + 1
              ? `Pending before ${anio}`
              : tr.etq}
        </span>
        <span className="tabular text-sm font-bold text-teal-900">{usd(total)}</span>
        <span className="text-xs text-teal-700">
          {aportes.length} line{aportes.length === 1 ? "" : "s"}
        </span>
        <button
          type="button"
          onClick={onCerrar}
          className="ml-auto rounded px-2 py-0.5 text-xs font-semibold text-teal-800 hover:bg-teal-100"
        >
          ✕ Close
        </button>
      </div>
      <p className="border-b border-slate-100 px-3 py-2 text-xs text-slate-600">
        <b>Where it comes from:</b> {tr.de}
      </p>
      {aportes.length === 0 ? (
        <p className="px-3 py-3 text-xs text-slate-500">
          No line contributes to this tranche — that is why it reads {usd(total)}.
        </p>
      ) : (
        <div className="max-h-[42vh] overflow-auto">
          <table className="w-full text-xs">
            <thead className="sticky top-0 bg-slate-100 text-left text-slate-500">
              <tr>
                <th className="px-3 py-1">WBS</th>
                <th className="px-3 py-1">Task</th>
                <th className="px-3 py-1">Section</th>
                <th className="px-3 py-1 text-right">Amount</th>
                <th className="px-3 py-1 text-right">% of total</th>
              </tr>
            </thead>
            <tbody>
              {aportes.map(({ f, v }) => (
                <tr key={f.wbs_code} className="border-b border-slate-50">
                  <td className="px-3 py-0.5 font-mono text-xs">{f.wbs_code}</td>
                  <td className="px-3 py-0.5">{f.title}</td>
                  {/* La columna dice «Section», asi que muestra la SECCION del
                      WBS y no la categoria. Decian cosas distintas desde que el
                      tab paso a agrupar por seccion. */}
                  <td className="px-3 py-0.5 text-slate-400">
                    {f.seccion === null ? "—" : `${f.seccion} ${f.seccion_titulo}`.trim()}
                  </td>
                  <td className="tabular px-3 py-0.5 text-right font-semibold">{usd(v)}</td>
                  <td className="tabular px-3 py-0.5 text-right text-slate-400">
                    {total ? `${Math.round((v / total) * 1000) / 10}%` : "—"}
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot className="sticky bottom-0 border-t-2 border-slate-700 bg-[#D8F4E6] font-bold">
              <tr>
                <td className="px-3 py-1" colSpan={3}>
                  SUM OF THE {aportes.length} LINE{aportes.length === 1 ? "" : "S"}
                </td>
                <td className="tabular px-3 py-1 text-right">{usd(suma)}</td>
                <td
                  className={`px-3 py-1 text-right text-xs ${
                    cuadra ? "text-emerald-700" : "text-red-700"
                  }`}
                >
                  {cuadra ? "✓ matches" : `≠ by ${usd(Math.round((suma - total) * 100) / 100)}`}
                </td>
              </tr>
            </tfoot>
          </table>
        </div>
      )}
    </div>
  );
}

/* ── 1 · Datos: lo que la línea tiene y cómo se reparte el remanente ─────── */

function TablaDatos({
  d,
  porCat,
}: {
  d: NonNullable<ReturnType<typeof useBudgetProposal>["data"]>;
  porCat: [string, BudgetProposalRow[]][];
}) {
  const t = d.totales;
  const COLS = [
    ["Budget", "budget_revised", "text-slate-500"],
    ["Spent", "spend", "text-slate-500"],
    ["Remaining", "remaining", "font-semibold"],
    ["Overdue", "vencido", "bg-red-50 font-semibold text-red-700"],
    ["Carry-over", "arrastre", "bg-amber-50 text-amber-800"],
    [`Plan ${d.anio}`, "plan_total", ""],
    [`After ${d.anio}`, "posterior", "text-slate-500"],
    ["PROPOSAL", "propuesta_total", "bg-emerald-50 font-bold text-emerald-900"],
  ] as const;

  return (
    <table className="w-full border-collapse text-xs">
      <thead className="sticky top-0 z-10">
        <tr className="bg-[#005C40] text-white">
          <th className="px-2 py-1 text-left">WBS</th>
          <th className="px-2 py-1 text-left">Task</th>
          {COLS.map(([etq]) => (
            <th key={etq} className="px-2 py-1 text-right">
              {etq}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {porCat.map(([cat, ls]) => {
          const sum = (k: string) => ls.reduce((s, f) => s + (Number(f[k as never]) || 0), 0);
          return (
            <Fragment key={cat}>
              <tr className="bg-[#F0F1EB]">
                <td colSpan={2 + COLS.length} className="px-2 py-1 font-semibold text-teal-900">
                  {cat.toUpperCase()}
                </td>
              </tr>
              {ls.map((f) => {
                const cerrada = f.remaining < 0.5 && f.propuesta_total < 0.5;
                return (
                  <tr
                    key={f.wbs_code}
                    className={`border-b border-slate-100 hover:bg-slate-50 ${
                      cerrada ? "text-slate-400" : ""
                    }`}
                  >
                    <td className="px-2 font-mono text-xs">{f.wbs_code}</td>
                    <td className="px-2">
                      {f.title}
                      {f.ritmo_ledger ? (
                        <span
                          className="ml-1 rounded bg-amber-100 px-1 text-xs font-medium text-amber-800"
                          title={`The LEDGER pays ${usd(f.ritmo_ledger)} a month on this line. Informative: it does not move the budget.`}
                        >
                          ledger {usd(f.ritmo_ledger)}/mo
                        </span>
                      ) : null}
                    </td>
                    {COLS.map(([etq, k, cls]) => (
                      <td key={etq} className={`tabular px-2 text-right ${cls}`}>
                        {usd(Number(f[k as never]))}
                      </td>
                    ))}
                  </tr>
                );
              })}
              <tr className="bg-[#D8F4E6] font-semibold">
                <td className="px-2" />
                <td className="px-2">Subtotal {cat}</td>
                {COLS.map(([etq, k]) => (
                  <td key={etq} className="tabular px-2 text-right">
                    {usd(sum(k))}
                  </td>
                ))}
              </tr>
            </Fragment>
          );
        })}
        <tr className="bg-[#005C40] font-bold text-white">
          <td className="px-2" />
          <td className="px-2">TOTAL {d.anio}</td>
          {[
            t.budget_revised,
            t.spend,
            t.remanente,
            t.vencido,
            t.arrastre,
            t.plan,
            t.posterior,
            t.propuesta,
          ].map((v, i) => (
            <td key={COLS[i][0]} className="tabular px-2 text-right">
              {usd(v)}
            </td>
          ))}
        </tr>
      </tbody>
    </table>
  );
}

/* ── 2 · Mes a mes: enero a diciembre, o la semana si hace falta ─────────── */

function TablaMeses({
  d,
  porCat,
  bandas,
  porSemana,
}: {
  d: NonNullable<ReturnType<typeof useBudgetProposal>["data"]>;
  porCat: [string, BudgetProposalRow[]][];
  bandas: { mes: number; desde: number; hasta: number }[];
  porSemana: boolean;
}) {
  const ncols = porSemana ? d.semanas.length : 12;
  const celdas = (f: BudgetProposalRow) =>
    porSemana ? d.semanas.map((w) => Number(f.propuesta[w]) || 0) : porMes(f);
  const suma = (ls: BudgetProposalRow[]) =>
    ls.reduce(
      (acc, f) => celdas(f).map((v, i) => (acc[i] ?? 0) + v),
      Array(ncols).fill(0) as number[],
    );

  return (
    <table className="border-collapse text-xs">
      <thead className="sticky top-0 z-10">
        <tr className="bg-[#005C40] text-white">
          <th className="sticky left-0 z-20 bg-[#005C40] px-2 py-1 text-left">WBS</th>
          <th className="px-2 py-1 text-left">Task</th>
          {/* Referencia del Job Cost, antes de los meses: de dónde sale el
              remanente que el año reparte. Variance = Revised − Spent. */}
          <th className="border-l border-white/30 bg-[#004932] px-2 py-1 text-right">
            Budget revised
          </th>
          <th className="bg-[#004932] px-2 py-1 text-right">Spent</th>
          <th className="border-r border-white/30 bg-[#004932] px-2 py-1 text-right">Variance</th>
          {porSemana
            ? bandas.map((b) => (
                <th
                  key={`${b.mes}-${b.desde}`}
                  colSpan={b.hasta - b.desde + 1}
                  className="border-l border-white/30 px-1 py-1 text-center text-xs"
                >
                  {MES[b.mes]}
                </th>
              ))
            : MES.map((m) => (
                <th key={m} className="border-l border-white/20 px-2 py-1 text-right">
                  {m}
                </th>
              ))}
          <th className="bg-[#151916] px-2 py-1 text-right">TOTAL</th>
        </tr>
      </thead>
      <tbody>
        {porCat.map(([cat, ls]) => (
          <Fragment key={cat}>
            <tr className="bg-[#F0F1EB]">
              <td colSpan={6 + ncols} className="px-2 py-1 font-semibold text-teal-900">
                {cat.toUpperCase()}
              </td>
            </tr>
            {ls.map((f) => {
              const vs = celdas(f);
              const cerrada = f.remaining < 0.5 && f.propuesta_total < 0.5;
              return (
                <tr
                  key={f.wbs_code}
                  className={`border-b border-slate-100 hover:bg-slate-50 ${
                    cerrada ? "text-slate-400" : ""
                  }`}
                >
                  <td
                    className={`sticky left-0 z-10 px-2 font-mono text-xs ${
                      cerrada ? "bg-slate-50" : "bg-white"
                    }`}
                  >
                    {f.wbs_code}
                  </td>
                  <td className="whitespace-nowrap px-2">{f.title}</td>
                  <td className="tabular border-l border-slate-200 bg-slate-50/70 px-2 text-right text-slate-600">
                    {f.budget_revised ? usd(f.budget_revised) : ""}
                  </td>
                  <td className="tabular bg-slate-50/70 px-2 text-right text-slate-600">
                    {f.spend ? usd(f.spend) : ""}
                  </td>
                  <td
                    className={`tabular border-r border-slate-200 bg-slate-50/70 px-2 text-right font-semibold ${
                      // ⚠️ Rojo solo si una línea de GASTO se pasó. Property
                      // Sale es un ingreso: presupuesto negativo y variance
                      // negativa por diseño, y pintarla de rojo la haría
                      // parecer un sobregiro de 480,000 delante del dueño.
                      f.budget_revised > 0.5 && f.remaining < -0.5
                        ? "text-red-600"
                        : "text-slate-700"
                    }`}
                  >
                    {f.remaining ? usd(f.remaining) : ""}
                  </td>
                  {vs.map((v, i) => (
                    <td key={i} className={`tabular px-2 text-right ${porSemana ? "text-xs" : ""}`}>
                      {v ? usd(v) : ""}
                    </td>
                  ))}
                  <td className="tabular bg-amber-50 px-2 text-right font-bold">
                    {usd(f.propuesta_total)}
                  </td>
                </tr>
              );
            })}
            <tr className="bg-[#D8F4E6] font-semibold">
              <td className="sticky left-0 z-10 bg-[#D8F4E6] px-2" />
              <td className="whitespace-nowrap px-2">Subtotal {cat}</td>
              <td className="tabular border-l border-white/40 px-2 text-right">
                {usd(ls.reduce((x, f) => x + f.budget_revised, 0))}
              </td>
              <td className="tabular px-2 text-right">
                {usd(ls.reduce((x, f) => x + f.spend, 0))}
              </td>
              <td className="tabular border-r border-white/40 px-2 text-right">
                {usd(ls.reduce((x, f) => x + f.remaining, 0))}
              </td>
              {suma(ls).map((v, i) => (
                <td key={i} className="tabular px-2 text-right">
                  {v ? usd(v) : ""}
                </td>
              ))}
              <td className="tabular px-2 text-right">
                {usd(ls.reduce((s, f) => s + f.propuesta_total, 0))}
              </td>
            </tr>
          </Fragment>
        ))}
        <tr className="bg-[#005C40] font-bold text-white">
          <td className="sticky left-0 z-10 bg-[#005C40] px-2" />
          <td className="whitespace-nowrap px-2">TOTAL {d.anio}</td>
          <td className="tabular border-l border-white/40 px-2 text-right">
            {usd(d.totales.budget_revised)}
          </td>
          <td className="tabular px-2 text-right">{usd(d.totales.spend)}</td>
          <td className="tabular border-r border-white/40 px-2 text-right">
            {usd(d.totales.remanente)}
          </td>
          {suma(porCat.flatMap(([, ls]) => ls)).map((v, i) => (
            <td key={i} className="tabular px-2 text-right">
              {v ? usd(v) : ""}
            </td>
          ))}
          <td className="tabular px-2 text-right">{usd(d.totales.propuesta)}</td>
        </tr>
      </tbody>
    </table>
  );
}

/* ── 3 · Budget: cómo va quedando el año, por sección ────────────────────── */

function TablaAnio({
  d,
  porCat,
}: {
  d: NonNullable<ReturnType<typeof useBudgetProposal>["data"]>;
  porCat: [string, BudgetProposalRow[]][];
}) {
  const t = d.totales;
  const filas = porCat.map(([cat, ls]) => ({
    cat,
    n: ls.length,
    meses: ls.reduce(
      (acc, f) => porMes(f).map((v, i) => acc[i] + v),
      Array(12).fill(0) as number[],
    ),
    total: ls.reduce((s, f) => s + f.propuesta_total, 0),
  }));
  const gran = filas.reduce(
    (acc, r) => acc.map((v, i) => v + r.meses[i]),
    Array(12).fill(0) as number[],
  );

  return (
    <table className="w-full border-collapse text-xs">
      <thead className="sticky top-0 z-10">
        <tr className="bg-[#1161AA] text-white">
          <th className="px-2 py-1 text-left">Section</th>
          <th className="px-2 py-1 text-right">Lines</th>
          {MES.map((m) => (
            <th key={m} className="border-l border-white/20 px-2 py-1 text-right">
              {m}
            </th>
          ))}
          <th className="bg-[#151916] px-2 py-1 text-right">TOTAL {d.anio}</th>
        </tr>
      </thead>
      <tbody>
        {filas.map((r) => (
          <tr key={r.cat} className="border-b border-slate-100 hover:bg-slate-50">
            <td className="px-2 py-1 font-semibold text-teal-900">{r.cat.toUpperCase()}</td>
            <td className="tabular px-2 text-right text-slate-400">{r.n}</td>
            {r.meses.map((v, i) => (
              <td key={i} className="tabular px-2 text-right">
                {v ? usd(v) : ""}
              </td>
            ))}
            <td className="tabular bg-amber-50 px-2 text-right font-bold">{usd(r.total)}</td>
          </tr>
        ))}
        <tr className="bg-[#1161AA] font-bold text-white">
          <td className="px-2 py-1">TOTAL {d.anio}</td>
          <td className="tabular px-2 text-right">{filas.reduce((s, r) => s + r.n, 0)}</td>
          {gran.map((v, i) => (
            <td key={i} className="tabular px-2 text-right">
              {v ? usd(v) : ""}
            </td>
          ))}
          <td className="tabular px-2 text-right">{usd(t.propuesta)}</td>
        </tr>
      </tbody>
    </table>
  );
}
