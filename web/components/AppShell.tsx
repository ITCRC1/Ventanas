"use client";

import { BotonMasterFile } from "@/components/BotonMasterFile";
import { IndicadorGuardado } from "@/components/IndicadorGuardado";
import { useLogout, useMe } from "@/lib/hooks";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { type ReactNode, useEffect, useRef, useState } from "react";

type NavLink = { href: string; label: string; hint?: string; perm?: string };
type NavItem = NavLink | { label: string; items: NavLink[]; perm?: string };

// Barra agrupada por flujo de trabajo: primero el resumen, despues lo del
// proyecto, lo que se le pide a corporativo, las facturas y lo bancario.
//
// ⚠️ El Dashboard va PRIMERO (pedido del owner, 2026-11-09). Es la pantalla que
// se abre para saber como viene la cosa; tenerla tercera obligaba a pasar por
// Job Cost y Timeline para llegar al resumen.
//
// El Cronograma sigue fuera del menú (redundante con la edición semanal de Job
// Cost); la ruta /schedule sigue viva.
const NAV: NavItem[] = [
  { href: "/dashboard", label: "Dashboard", hint: "Executive summary", perm: "view.dashboard" },
  {
    href: "/job-cost",
    label: "Job Cost",
    hint: "Budget, spend and forecast by project",
    perm: "view.jobcost",
  },
  {
    label: "Timeline",
    items: [
      {
        href: "/timeline",
        label: "Timeline",
        hint: "Roll-up by category",
        perm: "view.timeline",
      },
      {
        href: "/timeline-detail",
        label: "Timeline Detail",
        hint: "Week by week, per task",
        perm: "view.timeline.detail",
      },
    ],
  },
  {
    href: "/reporting",
    label: "Reporting",
    hint: "Reports to print or export",
    perm: "view.reporting",
  },
  {
    href: "/planning",
    label: "Planning",
    hint: "Prepare and approve what's coming",
    perm: "view.planning",
  },
  // ⚠️ Las dos van SUELTAS en la barra, no dentro de un desplegable.
  // 2026-11-09: las agrupé bajo «Budget» y el owner no encontró la grilla
  // —«no sé dónde lo estás poniendo»—. Donde antes había un enlace directo
  // aparecía un menú cerrado: no hay motivo para abrirlo si uno busca una
  // pestaña nueva. Una pantalla que hay que descubrir es una pantalla que
  // nadie usa.
  {
    href: "/budget-proposal",
    // Owner, 2026-12-14: «renombrarla como Budget 2027». La ruta NO cambia:
    // renombrarla rompería los enlaces que ya circulan y el permiso sigue
    // siendo `view.budget`. El año del rótulo es el que se presenta hoy; la
    // pantalla sigue sirviendo cualquier año desde su selector.
    label: "Budget 2027",
    hint: "El presupuesto del año: tablero, meses, semanas y detalle",
    perm: "view.budget",
  },
  // La grilla vive como sub-tab DENTRO de Budget Proposal (pedido del owner,
  // 2026-11-09: «debe ser un sub tab en Budget»). La ruta /budget-grid sigue
  // existiendo para quien tenga el link, pero no ocupa un lugar en la barra.
  {
    label: "Payments",
    items: [
      {
        href: "/payments",
        label: "Short Term Payments",
        hint: "The batch sent to corporate",
        perm: "view.payments",
      },
      {
        href: "/disbursements",
        label: "Disbursements",
        hint: "Build and submit the batch",
        perm: "view.disbursements",
      },
      {
        href: "/credit",
        label: "Credits",
        hint: "Credit balance and adjustments",
        perm: "view.credits",
      },
    ],
  },
  {
    label: "Invoices",
    items: [
      {
        href: "/invoice-receipts",
        label: "Invoice Receipts",
        hint: "Inbox — invoices by email",
        perm: "view.invoices.receipts",
      },
      {
        href: "/invoices-applied",
        label: "Invoices Applied",
        hint: "Invoiced vs spent, by project",
        perm: "view.invoices.applied",
      },
      {
        href: "/match-review",
        label: "Match Review",
        hint: "Confirm the suggested matches",
        perm: "view.invoices.match",
      },
      {
        href: "/ledger-invoices",
        label: "Ledger + Invoices",
        hint: "Which lines have no invoice",
        perm: "view.invoices.ledger",
      },
      {
        href: "/invoices",
        label: "Invoices (manual)",
        hint: "Invoices captured by hand",
        perm: "view.invoices.manual",
      },
      // Un proveedor con contratos por etapas: lo que importa no es el total
      // de la factura sino sus LINEAS, porque una sola trae el cierre de un
      // contrato y el arranque de otro.
      {
        href: "/dehc-invoices",
        label: "DEHC Invoices",
        hint: "Every line DEHC bills, with its PDF",
        perm: "view.invoices.dehc",
      },
    ],
  },
  { href: "/ledger", label: "Ledger", hint: "Every payment, as in the Excel", perm: "view.ledger" },
  {
    label: "Banking",
    items: [
      {
        href: "/bank",
        label: "Banks",
        hint: "Statements and reconciliation",
        perm: "view.banking",
      },
      {
        href: "/bank-reconciliation",
        label: "Bank Reconciliation",
        hint: "LAFISE statement vs Ledger, Short Payments & invoices",
        perm: "view.banking.recon",
      },
      {
        href: "/us-wires",
        label: "US Wire Transfers",
        hint: "Owner contributions",
        perm: "view.banking.wires",
      },
    ],
  },
  // La bitacora del proyecto. Va antes de Admin porque se consulta, no se
  // administra, y sin `perm`: leerla puede cualquiera con sesion. Escribir
  // pide `blog.post`, y eso lo resuelve la propia pantalla.
  {
    href: "/blog",
    label: "Blog",
    hint: "Project log — findings, numbered and permanent",
    perm: "view.blog",
  },
  { href: "/admin", label: "Admin", hint: "Profiles & users", perm: "admin.users" },
];

// Ruta → permiso que la protege (más específica primero). Espeja el NAV para el
// guard: si el usuario entra por URL a algo que su perfil no ve, se le redirige.
const ROUTE_PERM = (
  [
    ["/job-cost", "view.jobcost"],
    ["/schedule", "view.jobcost"],
    ["/timeline-detail", "view.timeline.detail"],
    ["/timeline", "view.timeline"],
    ["/dashboard", "view.dashboard"],
    ["/reporting", "view.reporting"],
    ["/planning", "view.planning"],
    // ⚠️ `/budget-grid` va ANTES que `/budget-proposal`: el buscador usa
    // startsWith y el primero que coincide gana. Al reves, la grilla caeria en
    // la regla de la propuesta y se abriria con permiso de solo lectura —
    // cuando es la unica pantalla de presupuesto que ESCRIBE.
    ["/budget-grid", "schedule.edit"],
    ["/budget-proposal", "view.budget"],
    ["/payments", "view.payments"],
    ["/disbursements", "view.disbursements"],
    ["/credit", "view.credits"],
    ["/invoice-receipts", "view.invoices.receipts"],
    ["/invoices-applied", "view.invoices.applied"],
    ["/match-review", "view.invoices.match"],
    ["/ledger-invoices", "view.invoices.ledger"],
    ["/dehc-invoices", "view.invoices.dehc"],
    ["/invoices", "view.invoices.manual"],
    ["/ledger", "view.ledger"],
    ["/bank-reconciliation", "view.banking.recon"],
    ["/bank", "view.banking"],
    ["/us-wires", "view.banking.wires"],
    ["/blog", "view.blog"],
    ["/admin", "admin.users"],
  ] as [string, string][]
).sort((a, b) => b[0].length - a[0].length);

function requiredPerm(pathname: string): string | null {
  const hit = ROUTE_PERM.find(([prefix]) => pathname.startsWith(prefix));
  return hit ? hit[1] : null;
}

// Primera ruta del menú que el perfil puede ver (para aterrizar tras login o al
// caer en una página bloqueada). null = el perfil no ve nada.
function firstAllowedRoute(perms: string[]): string | null {
  const can = (p?: string) => !p || perms.includes(p);
  for (const n of NAV) {
    if (isGroup(n)) {
      // ⚠️ El primer HIJO permitido, no el primero a secas: desde que cada
      // sub-pestana tiene su permiso, el grupo puede verse por el tercero.
      const abierto = n.items.find((i) => can(i.perm));
      if (abierto) return abierto.href;
    } else if (can(n.perm)) {
      return n.href;
    }
  }
  return null;
}

const isGroup = (n: NavItem): n is { label: string; items: NavLink[] } => "items" in n;

function Dropdown({
  label,
  items,
  pathname,
  open,
  onToggle,
  onClose,
}: {
  label: string;
  items: NavLink[];
  pathname: string;
  open: boolean;
  onToggle: () => void;
  onClose: () => void;
}) {
  const active = items.some((i) => i.href === pathname);
  return (
    <div className="relative">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        className={`flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm transition ${
          active || open
            ? "bg-white/15 font-medium text-white"
            : "text-brand-200 hover:bg-white/10 hover:text-white"
        }`}
      >
        {label}
        <span
          aria-hidden
          className={`text-[8px] leading-none transition-transform ${open ? "rotate-180" : ""}`}
        >
          ▼
        </span>
      </button>
      {open ? (
        <div className="absolute left-0 z-50 mt-1.5 w-72 overflow-hidden rounded-lg border border-slate-200 bg-white py-1 shadow-pop">
          {items.map((i) => (
            <Link
              key={i.href}
              href={i.href}
              onClick={onClose}
              className={`block border-l-2 px-3 py-2 transition-colors ${
                pathname === i.href
                  ? "border-brand-700 bg-brand-50"
                  : "border-transparent hover:bg-slate-50"
              }`}
            >
              <span
                className={`block text-sm ${
                  pathname === i.href ? "font-semibold text-brand-700" : "text-slate-700"
                }`}
              >
                {i.label}
              </span>
              {i.hint ? (
                <span className="mt-0.5 block text-mini text-slate-400">{i.hint}</span>
              ) : null}
            </Link>
          ))}
        </div>
      ) : null}
    </div>
  );
}

// Nombre de la pantalla actual, para el encabezado de contexto bajo la barra.
function currentLabel(pathname: string): string | null {
  for (const n of NAV) {
    if (isGroup(n)) {
      const hit = n.items.find((i) => i.href === pathname);
      if (hit) return `${n.label} · ${hit.label}`;
    } else if (n.href === pathname) {
      return n.label;
    }
  }
  return null;
}

export function AppShell({ children }: { children: ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const me = useMe();
  const logout = useLogout();
  const [openMenu, setOpenMenu] = useState<string | null>(null);
  const navRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (me.isError) router.replace(`/login?next=${encodeURIComponent(pathname)}`);
  }, [me.isError, router, pathname]);

  // ⚠️ Clave temporal: no se entra a ningun lado hasta cambiarla. La columna
  // `must_change` existia en la base desde la migracion 0043 y nadie la leia,
  // asi que una clave puesta por el administrador podia quedar para siempre.
  useEffect(() => {
    if (me.data?.must_change && pathname !== "/cuenta") router.replace("/cuenta");
  }, [me.data?.must_change, pathname, router]);

  // Guard por perfil: si la ruta actual pide un permiso que el perfil no tiene,
  // redirigir a la primera sección que sí puede ver.
  useEffect(() => {
    if (!me.data) return;
    const perms = me.data.permissions ?? [];
    const need = requiredPerm(pathname);
    if (need && !perms.includes(need)) {
      const first = firstAllowedRoute(perms);
      if (first && first !== pathname) router.replace(first);
    }
  }, [me.data, pathname, router]);

  // Cerrar el menú al hacer clic afuera o con Escape (al navegar lo cierra el
  // onClick de cada enlace).
  useEffect(() => {
    if (!openMenu) return;
    const onDown = (e: MouseEvent) => {
      if (navRef.current && !navRef.current.contains(e.target as Node)) setOpenMenu(null);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpenMenu(null);
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [openMenu]);

  if (me.isLoading) {
    return <div className="p-8 text-sm text-slate-500">Loading…</div>;
  }
  if (!me.data) return null;

  const perms = me.data.permissions ?? [];
  const can = (p?: string) => !p || perms.includes(p);
  // ⚠️ Un grupo se muestra si el perfil ve ALGUNA de sus pantallas, y con solo
  // esas. Antes el grupo tenia su propio permiso y abria las seis de golpe:
  // no habia forma de dar Invoice Receipts sin dar tambien Match Review.
  // Owner, 2026-11-10: «puede que tenga acceso a un sub tab pero no a todos».
  const visibleNav: NavItem[] = NAV.flatMap((n): NavItem[] => {
    if (!isGroup(n)) return can(n.perm) ? [n] : [];
    const items = n.items.filter((i) => can(i.perm));
    return items.length ? [{ ...n, items }] : [];
  });
  const need = requiredPerm(pathname);
  const blocked = need !== null && !perms.includes(need);

  const here = currentLabel(pathname);
  const initials = (me.data.full_name || "?")
    .split(" ")
    .slice(0, 2)
    .map((w) => w[0])
    .join("")
    .toUpperCase();

  return (
    <div className="min-h-screen bg-slate-50">
      <header className="sticky top-0 z-40 bg-brand-700 text-white print:hidden">
        <div className="flex items-center gap-4 px-5 py-2">
          {/* Marca */}
          <Link href="/job-cost" className="flex shrink-0 items-center gap-2.5">
            <span className="flex h-8 w-8 items-center justify-center rounded-md bg-white/15 text-sm font-bold">
              V
            </span>
            <span className="leading-tight">
              <span className="block text-sm font-semibold tracking-tight">Dashboard Ventanas</span>
              <span className="block text-micro uppercase tracking-[0.12em] text-brand-300">
                Project financial control
              </span>
            </span>
          </Link>

          <span className="h-8 w-px shrink-0 bg-white/15" />

          {/* Navegación agrupada */}
          <div ref={navRef} className="flex flex-1 flex-wrap items-center gap-0.5">
            {visibleNav.map((n) =>
              isGroup(n) ? (
                <Dropdown
                  key={n.label}
                  label={n.label}
                  items={n.items}
                  pathname={pathname}
                  open={openMenu === n.label}
                  onToggle={() => setOpenMenu(openMenu === n.label ? null : n.label)}
                  onClose={() => setOpenMenu(null)}
                />
              ) : (
                <Link
                  key={n.href}
                  href={n.href}
                  title={n.hint}
                  onClick={() => setOpenMenu(null)}
                  className={`rounded-md px-3 py-1.5 text-sm transition ${
                    pathname === n.href
                      ? "bg-white/15 font-medium text-white"
                      : "text-brand-200 hover:bg-white/10 hover:text-white"
                  }`}
                >
                  {n.label}
                </Link>
              ),
            )}
          </div>

          {/* Usuario */}
          <div className="flex shrink-0 items-center gap-3">
            {/* Estado de guardado del tab que esté abierto. Sale del cliente
                HTTP, no de la vista: cualquier pantalla queda cubierta. */}
            <IndicadorGuardado />
            {/* "Bajar todo": el libro completo. En la barra y no dentro de un
                tab — el archivo que resume TODO no puede estar escondido. */}
            <BotonMasterFile />
            <button
              type="button"
              onClick={() => router.push("/cuenta")}
              title="My account — change password"
              className="flex items-center gap-2 rounded-md px-1 py-0.5 transition hover:bg-white/10"
            >
              <span className="flex h-8 w-8 items-center justify-center rounded-full bg-white/15 text-xs font-semibold">
                {initials}
              </span>
              <span className="hidden leading-tight text-left sm:block">
                <span className="block text-xs font-medium">{me.data.full_name}</span>
                <span className="block text-micro uppercase tracking-wide text-brand-300">
                  {me.data.role}
                </span>
              </span>
            </button>
            <button
              type="button"
              className="rounded-md border border-white/25 px-3 py-1 text-xs text-white transition hover:border-white/50 hover:bg-white/10"
              onClick={async () => {
                await logout.mutateAsync();
                router.replace("/login");
              }}
            >
              Sign out
            </button>
          </div>
        </div>
      </header>

      {/* Dónde estoy. El separador ' · ' se dibuja aparte para que el grupo pese
          menos que la pantalla concreta. */}
      {here ? (
        <div className="border-b border-slate-200 bg-white px-6 py-2.5 print:hidden">
          <span className="flex items-baseline gap-1.5 text-sm">
            {here.includes(" · ") ? (
              <>
                <span className="text-slate-400">{here.split(" · ")[0]}</span>
                <span aria-hidden className="text-slate-300">
                  /
                </span>
                <span className="font-semibold text-slate-800">{here.split(" · ")[1]}</span>
              </>
            ) : (
              <span className="font-semibold text-slate-800">{here}</span>
            )}
          </span>
        </div>
      ) : null}

      <main className="p-6">
        {blocked ? (
          <div className="card mx-auto max-w-md p-8 text-center">
            <p className="text-lg font-semibold text-slate-700">This section is not available</p>
            <p className="mt-1 text-sm text-slate-500">
              Your profile ({me.data.role}) doesn&apos;t include access to this page.
            </p>
          </div>
        ) : (
          children
        )}
      </main>
    </div>
  );
}
