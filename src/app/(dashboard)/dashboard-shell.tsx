"use client";

import { useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { logoutAction } from "./actions";
import type { NavLayout } from "@/lib/nav-layout";

const LOGO_URL =
  "/logo-delta-solutions.png";

type IconProps = { className?: string };

function IconDashboard({ className }: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <rect x="3" y="3" width="7" height="9" rx="1" />
      <rect x="14" y="3" width="7" height="5" rx="1" />
      <rect x="14" y="12" width="7" height="9" rx="1" />
      <rect x="3" y="16" width="7" height="5" rx="1" />
    </svg>
  );
}
function IconClienti({ className }: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
      <circle cx="9" cy="7" r="4" />
      <path d="M22 21v-2a4 4 0 0 0-3-3.87" />
      <path d="M16 3.13a4 4 0 0 1 0 7.75" />
    </svg>
  );
}
function IconServizi({ className }: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z" />
      <path d="M3.27 6.96 12 12.01l8.73-5.05" />
      <path d="M12 22.08V12" />
    </svg>
  );
}
function IconAbbonamenti({ className }: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <path d="M21 2v6h-6" />
      <path d="M3 12a9 9 0 0 1 15-6.7L21 8" />
      <path d="M3 22v-6h6" />
      <path d="M21 12a9 9 0 0 1-15 6.7L3 16" />
    </svg>
  );
}
function IconImpostazioni({ className }: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
    </svg>
  );
}

function IconAmministrazione({ className }: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <path d="M3 3v18h18" />
      <path d="M7 15l4-4 3 3 5-6" />
      <path d="M15 8h4v4" />
    </svg>
  );
}

function IconVigilantes({ className }: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
      <path d="m9 12 2 2 4-4" />
    </svg>
  );
}

function IconInterrogazioni({ className }: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <circle cx="11" cy="11" r="7" />
      <path d="m21 21-4.3-4.3" />
      <path d="M9.2 9a2 2 0 1 1 2.8 1.8c-.6.3-1 .8-1 1.4" />
      <path d="M11 14.5h.01" />
    </svg>
  );
}

function IconLog({ className }: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
      <path d="M14 2v6h6" />
      <path d="M8 13h8" />
      <path d="M8 17h8" />
      <path d="M8 9h2" />
    </svg>
  );
}

const LINKS = [
  { href: "/dashboard", label: "Dashboard", Icon: IconDashboard },
  { href: "/clienti", label: "Clienti", Icon: IconClienti },
  { href: "/servizi", label: "Servizi", Icon: IconServizi },
  { href: "/abbonamenti", label: "Abbonamenti", Icon: IconAbbonamenti },
  { href: "/amministrazione", label: "Amministrazione", Icon: IconAmministrazione, adminOnly: true },
  { href: "/interrogazioni", label: "Interrogazioni", Icon: IconInterrogazioni, adminOnly: true },
  { href: "/vigilantes", label: "Vigilantes", Icon: IconVigilantes, adminOnly: true },
  { href: "/impostazioni", label: "Impostazioni", Icon: IconImpostazioni },
  { href: "/log", label: "Log", Icon: IconLog },
];

function isActive(pathname: string, href: string): boolean {
  // Pagamenti vive dentro Amministrazione (anche il vecchio /pagamenti).
  if (href === "/amministrazione" && (pathname === "/pagamenti" || pathname.startsWith("/pagamenti/"))) return true;
  return pathname === href || pathname.startsWith(`${href}/`);
}

/** Menu in alto: riquadri icona + etichetta, centrati. */
function TopNav({ isAdmin }: { isAdmin: boolean }) {
  const pathname = usePathname();
  return (
    <nav aria-label="Menu principale" className="border-b border-line bg-white/60">
      <div className="mx-auto flex max-w-7xl gap-2 overflow-x-auto px-4 py-3 sm:justify-center sm:px-6 lg:flex-wrap">
        {LINKS.filter((l) => isAdmin || !("adminOnly" in l)).map(({ href, label, Icon }) => {
          const active = isActive(pathname, href);
          return (
            <Link
              key={href}
              href={href}
              aria-current={active ? "page" : undefined}
              className={
                active
                  ? "flex h-[68px] w-[104px] shrink-0 flex-col items-center justify-center gap-1.5 rounded-xl bg-brand-gradient text-xs font-medium text-white shadow-sm"
                  : "flex h-[68px] w-[104px] shrink-0 flex-col items-center justify-center gap-1.5 rounded-xl border border-line bg-white text-xs font-medium text-slate-600 transition hover:border-slate-300 hover:text-ink"
              }
            >
              <Icon className="h-5 w-5" />
              {label}
            </Link>
          );
        })}
      </div>
    </nav>
  );
}

function NavLinks({
  isAdmin,
  onNavigate,
}: {
  isAdmin: boolean;
  onNavigate?: () => void;
}) {
  const pathname = usePathname();
  return (
    <nav className="flex flex-col gap-1">
      {LINKS.filter((l) => isAdmin || !("adminOnly" in l)).map(({ href, label, Icon }) => {
        const active = isActive(pathname, href);
        return (
          <Link
            key={href}
            href={href}
            onClick={onNavigate}
            aria-current={active ? "page" : undefined}
            className={
              active
                ? "flex items-center gap-3 rounded-lg bg-brand-gradient px-3 py-2.5 text-sm font-medium text-white"
                : "flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium text-slate-600 transition hover:bg-canvas hover:text-ink"
            }
          >
            <Icon className="h-[18px] w-[18px] shrink-0" />
            {label}
          </Link>
        );
      })}
    </nav>
  );
}

export function DashboardShell({
  userLabel,
  isAdmin,
  navLayout,
  children,
}: {
  navLayout: NavLayout;
  userLabel: string;
  /** Mostra le voci riservate agli admin (es. Pagamenti). */
  isAdmin: boolean;
  children: React.ReactNode;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const pathname = usePathname();
  const top = navLayout === "top";
  const switchHref = `/api/nav-layout?mode=${top ? "sidebar" : "top"}&back=${encodeURIComponent(pathname)}`;

  return (
    <div className="min-h-screen">
      {/* Header: logo + Radar a sinistra, profilo a destra (niente nav qui) */}
      <header className="sticky top-0 z-30 border-b border-line bg-white/80 backdrop-blur">
        <div className="flex items-center justify-between gap-4 px-4 py-3 sm:px-6">
          <div className="flex min-w-0 items-center gap-2.5">
            <button
              type="button"
              className={`-ml-1 inline-flex h-9 w-9 items-center justify-center rounded-lg text-slate-600 hover:bg-canvas lg:hidden ${top ? "hidden" : ""}`}
              aria-label="Apri menu"
              aria-expanded={menuOpen}
              onClick={() => setMenuOpen(true)}
            >
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                <path d="M3 6h18M3 12h18M3 18h18" />
              </svg>
            </button>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={LOGO_URL} alt="Delta Solutions" className="h-7 w-auto" />
            <div className="leading-tight">
              <span className="text-base font-semibold">Radar</span>
              <span className="mono-label ml-2 hidden sm:inline">
                Delta Solutions
              </span>
            </div>
          </div>
          <div className="flex items-center gap-3">
            <a
              href={switchHref}
              className="hidden text-xs font-medium text-slate-500 hover:text-ink hover:underline lg:inline"
              title="Cambia la disposizione del menu (scelta salvata in questo browser)"
            >
              {top ? "Menu laterale" : "Menu in alto"}
            </a>
            <span className="hidden text-sm text-slate-600 sm:inline">
              {userLabel}
            </span>
            <form action={logoutAction}>
              <button type="submit" className="btn-ghost">
                Esci
              </button>
            </form>
          </div>
        </div>
      </header>

      {top ? (
        <>
          <TopNav isAdmin={isAdmin} />
          <main className="mx-auto w-full max-w-7xl px-4 py-8 sm:px-6">{children}</main>
        </>
      ) : (
        <div className="mx-auto flex w-full max-w-7xl">
          {/* Sidebar desktop: sticky sotto l'header */}
          <aside className="sticky top-[61px] hidden h-[calc(100vh-61px)] w-60 shrink-0 overflow-y-auto border-r border-line px-3 py-5 lg:block">
            <NavLinks isAdmin={isAdmin} />
          </aside>

          <main className="min-w-0 flex-1 px-4 py-8 sm:px-6">{children}</main>
        </div>
      )}

      {/* Drawer mobile */}
      {menuOpen && !top ? (
        <div
          className="fixed inset-0 z-40 lg:hidden"
          role="dialog"
          aria-modal="true"
        >
          <div
            className="absolute inset-0 bg-black/40"
            onClick={() => setMenuOpen(false)}
          />
          <div className="absolute inset-y-0 left-0 flex w-72 max-w-[85%] flex-col bg-white shadow-xl">
            <div className="flex items-center justify-between border-b border-line px-4 py-3">
              <div className="flex items-center gap-2.5">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={LOGO_URL} alt="Delta Solutions" className="h-6 w-auto" />
                <span className="text-sm font-semibold">Radar</span>
              </div>
              <button
                type="button"
                className="inline-flex h-9 w-9 items-center justify-center rounded-lg text-slate-600 hover:bg-canvas"
                aria-label="Chiudi menu"
                onClick={() => setMenuOpen(false)}
              >
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                  <path d="M18 6 6 18M6 6l12 12" />
                </svg>
              </button>
            </div>
            <div className="overflow-y-auto px-3 py-4">
              <NavLinks isAdmin={isAdmin} onNavigate={() => setMenuOpen(false)} />
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
