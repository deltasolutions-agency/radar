import Link from "next/link";
import { notFound } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { ClientStatusBadge } from "@/components/badges";
import { DeleteButton } from "@/components/delete-button";
import { formatDate } from "@/lib/format";
import { formatClientAddress } from "@/lib/address";
import type { ClientStatusValue } from "@/lib/validations";
import { RequestDataUpdateButton } from "./request-data-update-button";
import { LocaleBadge } from "../locale-badge";
import { LOCALE_LABELS } from "@/lib/i18n";
import { SITE_HEALTH, siteHealth } from "@/lib/vigilantes/meta";

export const dynamic = "force-dynamic";

function Row({ label, value }: { label: string; value?: string | null }) {
  return (
    <div className="flex flex-col gap-0.5 border-b border-line-soft py-2 last:border-0 sm:flex-row sm:gap-4">
      <dt className="mono-label w-40 shrink-0 sm:pt-0.5">{label}</dt>
      <dd className="text-sm text-ink">{value?.trim() ? value : "—"}</dd>
    </div>
  );
}

export default async function ClienteDettaglioPage({
  params,
}: {
  params: { id: string };
}) {
  const client = await prisma.client.findUnique({
    where: { id: params.id },
    include: {
      _count: { select: { subscriptions: true } },
      subscriptions: {
        where: { activationState: { not: "CANCELLED_BEFORE_START" } },
        orderBy: { createdAt: "asc" },
        select: {
          id: true,
          activationState: true,
          notifyPending: true,
          preferredPaymentMethod: true,
          items: {
            where: { status: { not: "CESSATO" } },
            orderBy: { endDate: "asc" },
            select: { endDate: true, quantity: true, service: { select: { name: true } } },
          },
        },
      },
      wpSites: {
        orderBy: { name: "asc" },
        select: {
          id: true,
          name: true,
          url: true,
          enabled: true,
          lastReportAt: true,
          alerts: { where: { resolvedAt: null }, select: { kind: true, severity: true } },
        },
      },
    },
  });
  if (!client) notFound();

  const address = formatClientAddress(client) ?? "";

  return (
    <div className="space-y-6">
      <div>
        <Link href="/clienti" className="text-sm text-slate-500 hover:underline">
          ← Clienti
        </Link>
        <div className="mt-1 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <h1 className="text-2xl font-semibold tracking-tight">
              {client.name}
            </h1>
            <ClientStatusBadge status={client.status as ClientStatusValue} />
            <LocaleBadge locale={client.locale} />
          </div>
          <div className="flex items-center gap-2">
            <Link href={`/clienti/${client.id}/email`} className="btn-primary">
              Invia email
            </Link>
            <RequestDataUpdateButton clientId={client.id} />
            <Link href={`/clienti/${client.id}/modifica`} className="btn-ghost">
              Modifica
            </Link>
            <DeleteButton
              endpoint={`/api/clients/${client.id}`}
              redirectTo="/clienti"
              entityLabel={`il cliente "${client.name}"`}
            />
          </div>
        </div>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <section className="card p-6">
          <h2 className="mono-label mb-3">Contatto</h2>
          <dl>
            <Row label="Nome / Referente" value={client.name} />
            <Row label="Email" value={client.email} />
            <Row label="Telefono" value={client.phone} />
            <Row label="Lingua comunicazioni" value={LOCALE_LABELS[client.locale]} />
          </dl>
        </section>

        <section className="card p-6">
          <h2 className="mono-label mb-3">Fatturazione</h2>
          <dl>
            <Row label="Ragione sociale" value={client.ragioneSociale} />
            <Row label="Partita IVA" value={client.partitaIva} />
            <Row label="Codice fiscale" value={client.codiceFiscale} />
            <Row label="Indirizzo" value={address} />
            <Row label="Codice SDI" value={client.sdi} />
            <Row label="PEC" value={client.pec} />
          </dl>
        </section>
      </div>

      {client.note?.trim() ? (
        <section className="card p-6">
          <h2 className="mono-label mb-3">Note</h2>
          <p className="whitespace-pre-wrap text-sm text-ink">{client.note}</p>
        </section>
      ) : null}

      {client.wpSites.length > 0 ? (
        <section className="card p-6">
          <h2 className="mono-label mb-3">Siti WordPress (Vigilantes)</h2>
          <ul className="divide-y divide-line-soft">
            {client.wpSites.map((s) => {
              const h = SITE_HEALTH[siteHealth(s, s.alerts)];
              return (
                <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                  <Link href={`/vigilantes/${s.id}`} className="text-sm font-medium text-ink hover:underline">
                    {s.name}
                    <span className="ml-2 font-mono text-xs font-normal text-slate-500">
                      {s.url.replace(/^https?:\/\//, "")}
                    </span>
                  </Link>
                  <span className={`inline-flex rounded-md border px-2 py-0.5 text-xs font-medium ${h.style}`}>
                    {h.label}
                  </span>
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}

      <section className="card p-6">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 className="mono-label">Abbonamenti</h2>
          {client.subscriptions.some((x) => x.notifyPending) ? (
            <Link href={`/clienti/${client.id}/email`} className="text-sm font-medium text-amber-800 hover:underline">
              {client.subscriptions.filter((x) => x.notifyPending).length} da notificare → Invia email
            </Link>
          ) : null}
        </div>
        {client.subscriptions.length === 0 ? (
          <p className="text-sm text-slate-500">Nessun abbonamento.</p>
        ) : (
          <ul className="divide-y divide-line-soft">
            {client.subscriptions.map((x) => (
              <li key={x.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-sm">
                <Link href={`/abbonamenti/${x.id}`} className="font-medium text-ink hover:underline">
                  {x.items.map((it) => (it.quantity > 1 ? `${it.service.name} ×${it.quantity}` : it.service.name)).join(", ") ||
                    "Nessun servizio attivo"}
                </Link>
                <span className="flex flex-wrap items-center gap-2 text-xs">
                  {x.notifyPending ? (
                    <span className="rounded-md border border-amber-200 bg-amber-50 px-2 py-0.5 font-medium text-amber-800">
                      Da notificare
                    </span>
                  ) : null}
                  {x.activationState === "PENDING_FIRST_PAYMENT" ? (
                    <span className="rounded-md border border-slate-200 bg-slate-50 px-2 py-0.5 text-slate-600">
                      In attesa di pagamento
                    </span>
                  ) : null}
                  {x.items[0] ? (
                    <span className="font-mono text-slate-500">scad. {formatDate(x.items[0].endDate)}</span>
                  ) : null}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <p className="font-mono text-xs text-slate-400">
        id {client.id} · creato {formatDate(client.createdAt)} ·{" "}
        {client._count.subscriptions} abbonamenti
      </p>
    </div>
  );
}
