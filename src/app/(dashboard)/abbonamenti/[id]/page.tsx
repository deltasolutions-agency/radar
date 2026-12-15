import Link from "next/link";
import { NotifyPendingBanner } from "./notify-pending-banner";
import {
  renewalChargePriceCents,
  renewalIncreaseLabel,
} from "@/lib/renewal-price";
import { getAdminSession } from "@/lib/auth";
import { ReconcileUnlockButton } from "../reconcile-unlock-button";
import { EndClientLabel } from "@/components/end-client-label";
import { notFound } from "next/navigation";
import { prisma } from "@/lib/prisma";
import {
  ActivationStateBadge,
  SubscriptionStatusBadge,
  PaymentStatusBadge,
} from "@/components/badges";
import { CancelActivationButton, FirstPaymentPanel } from "../first-payment-panel";
import { addVatToNet } from "@/lib/vat";
import { romeYmd } from "@/lib/rome-time";
import { DeleteButton } from "@/components/delete-button";
import { CeaseButton } from "../cease-button";
import { PaymentDialogButton } from "../payment-dialog";
import { ReactivateButton } from "../reactivate-button";
import { RegenerateLinkButton } from "../regenerate-link-button";
import { RefundButton } from "../refund-button";
import { PaymentDeleteButton } from "../payment-delete-button";
import { AutoChargeRequestPanel } from "../auto-charge-request-panel";
import { AutoChargeItemBadge } from "../auto-charge-item-badge";
import { ServiceFeeToggle } from "../service-fee-toggle";
import { ForceDeleteSection } from "../force-delete-section";
import { SubscriptionCostsCard } from "../subscription-costs-card";
import { PreferredMethodEditor } from "../preferred-method-editor";
import {
  isReceiptPubliclyAccessible,
  getReceiptExpiryDate,
} from "@/lib/receipt-access";
import { formatEur, formatDate, formatDateTime } from "@/lib/format";
import {
  formatBillingPeriod,
  PAYMENT_METHOD_LABELS,
  PAYMENT_STATUS_LABELS,
  type SubscriptionStatusValue,
  type BillingPeriodValue,
  type PaymentMethodValue,
  type PaymentStatusValue,
} from "@/lib/validations";

export const dynamic = "force-dynamic";

const SUB_TABS = {
  servizi: "Servizi",
  amministrazione: "Amministrazione",
  pagamenti: "Storico pagamenti",
} as const;
type SubTab = keyof typeof SUB_TABS;

export default async function AbbonamentoDettaglioPage({
  params,
  searchParams,
}: {
  params: { id: string };
  searchParams: {
    payment?: string;
    setup?: string;
    primoPagamento?: string;
    attivazione?: string;
    tab?: string;
    pagamentoServizio?: string;
  };
}) {
  const tab: SubTab = searchParams.tab && searchParams.tab in SUB_TABS ? (searchParams.tab as SubTab) : "servizi";
  const isAdmin = !!(await getAdminSession());
  const sub = await prisma.subscription.findUnique({
    where: { id: params.id },
    include: {
      client: true,
      items: {
        include: {
          service: true,
          _count: { select: { paymentItems: true } },
        },
        orderBy: { endDate: "asc" },
      },
      payments: {
        include: {
          receipt: true,
          items: {
            include: { subscriptionItem: { include: { service: true } } },
          },
        },
        orderBy: { createdAt: "desc" },
      },
    },
  });
  if (!sub) notFound();
  // Altri abbonamenti dello stesso cliente (es. quello del Cloud dalla console).
  const siblings = await prisma.subscription.findMany({
    where: { clientId: sub.clientId, id: { not: sub.id } },
    select: { id: true, consoleManaged: true, createdAt: true },
    orderBy: { createdAt: "asc" },
  });

  const clientName = sub.client.ragioneSociale?.trim()
    ? sub.client.ragioneSociale
    : sub.client.name;
  const hasPayments = sub.payments.length > 0;
  const isActive = sub.activationState === "ACTIVE";
  const isPending = sub.activationState === "PENDING_FIRST_PAYMENT";
  const isCard = sub.preferredPaymentMethod === "CARTA";

  // Primo pagamento: prezzi iniziali (nessun aumento) delle righe non cessate.
  const activationLines = sub.items.filter((it) => it.status !== "CESSATO");
  const activationNet = activationLines.reduce((s, it) => s + it.priceCents * it.quantity, 0);
  const activationGross = activationLines.reduce(
    (s, it) => s + addVatToNet(it.priceCents * it.quantity).grossCents,
    0,
  );
  const payableActivation = sub.payments.find(
    (p) =>
      p.kind === "ACTIVATION" &&
      (p.status === "IN_ATTESA" || (p.status === "FALLITO" && !p.note)),
  );
  const linkSentLabel = sub.firstPaymentLinkSentAt
    ? `inviato il ${formatDateTime(sub.firstPaymentLinkSentAt)}${
        payableActivation?.checkoutExpiresAt &&
        payableActivation.checkoutExpiresAt.getTime() < Date.now()
          ? " · sessione scaduta: si rigenera quando il cliente apre il link"
          : ""
      }`
    : null;
  const linkInvalidated =
    isPending && !sub.firstPaymentLinkSentAt && sub.payments.some((p) => p.kind === "ACTIVATION");

  // Attivazione con data di inizio già passata: avviso finché non ci sono
  // pagamenti successivi (l'admin decide se modificare le date).
  const activationPayment = sub.payments.find(
    (p) => p.kind === "ACTIVATION" && p.status === "CONFERMATO",
  );
  const earliestStart = sub.items.length
    ? new Date(Math.min(...sub.items.map((it) => it.startDate.getTime())))
    : null;
  const startDateWarning =
    isActive &&
    activationPayment?.paidAt &&
    earliestStart &&
    sub.payments[0]?.id === activationPayment.id &&
    earliestStart.toISOString().slice(0, 10) < romeYmd(activationPayment.paidAt)
      ? `Attivato il ${formatDate(activationPayment.paidAt)} con data di inizio già passata (${formatDate(earliestStart)}): le date sono rimaste quelle impostate. Modificale se necessario.`
      : null;

  // Servizi idonei alla richiesta di attivazione (non cessati/sospesi e non già
  // in rinnovo automatico): l'admin ne sceglie un sottoinsieme esplicito.
  const selectableAutoChargeItems = sub.items
    .filter(
      (it) =>
        it.status !== "CESSATO" &&
        it.status !== "SOSPESO" &&
        !it.autoChargeEnabled,
    )
    .map((it) => ({
      id: it.id,
      serviceName:
        it.quantity > 1 ? `${it.service.name} ×${it.quantity}` : it.service.name,
      endClientName: it.endClientName,
      // Importo del prossimo rinnovo (aumento incluso se dovuto).
      priceLabel: formatEur(renewalChargePriceCents(it) * it.quantity, it.currency),
      periodicityLabel: formatBillingPeriod(
        it.billingPeriod as BillingPeriodValue,
        it.customPeriodDays,
        "it",
        it.service.autoRenew,
      ),
    }));

  // Righe pagabili (non cessate) per il pannello pagamento.
  const payableItems = sub.items
    .filter((it) => it.status !== "CESSATO")
    .map((it) => ({
      id: it.id,
      serviceName: it.service.name,
      endClientName: it.endClientName,
      // Prezzo del prossimo rinnovo (aumento incluso se dovuto).
      priceCents: renewalChargePriceCents(it),
      quantity: it.quantity,
      currency: it.currency,
      status: it.status,
      endDate: it.endDate.toISOString().slice(0, 10),
    }));

  return (
    <div className="space-y-6">
      <div>
        <Link
          href="/abbonamenti"
          className="text-sm text-slate-500 hover:underline"
        >
          ← Abbonamenti
        </Link>
        <div className="mt-1 flex flex-wrap items-center justify-between gap-3">
          <h1 className="flex flex-wrap items-center gap-3 text-2xl font-semibold tracking-tight">
            {clientName}
            {sub.consoleManaged ? (
              <span className="inline-flex items-center rounded-md border border-violet-200 bg-violet-50 px-2 py-0.5 text-xs font-medium text-violet-700">
                Cloud
              </span>
            ) : null}
            <ActivationStateBadge state={sub.activationState} />
          </h1>
          <div className="flex items-center gap-2">
            {isActive ? (
              <PaymentDialogButton
                subscriptionId={sub.id}
                items={payableItems}
                serviceFeeEnabled={sub.serviceFeeEnabled}
                serviceFeeRateBps={sub.serviceFeeRateBps}
              />
            ) : null}
            <Link href={`/abbonamenti/${sub.id}/modifica`} className="btn-ghost">
              Modifica
            </Link>
            {!hasPayments ? (
              <DeleteButton
                endpoint={`/api/subscriptions/${sub.id}`}
                redirectTo="/abbonamenti"
                entityLabel="questo abbonamento"
              />
            ) : null}
          </div>
        </div>
      </div>

      {siblings.length > 0 ? (
        <p className="-mt-3 text-sm text-slate-500">
          Altri abbonamenti di questo cliente:{" "}
          {siblings.map((x, i) => (
            <span key={x.id}>
              {i > 0 ? " · " : ""}
              <Link href={`/abbonamenti/${x.id}`} className="text-brand hover:underline">
                {x.consoleManaged ? "Cloud" : "Servizi"} (dal {formatDate(x.createdAt)})
              </Link>
            </span>
          ))}
        </p>
      ) : null}

      {sub.notifyPending ? <NotifyPendingBanner subscriptionId={sub.id} clientId={sub.clientId} /> : null}
      {searchParams.primoPagamento === "inviato" && isPending ? (
        <p className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
          Abbonamento creato in attesa del primo pagamento: link &quot;Paga
          ora&quot; inviato al cliente.
        </p>
      ) : null}
      {searchParams.primoPagamento === "non-inviato" && isPending ? (
        <p className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
          Abbonamento creato in attesa del primo pagamento, ma il link non è
          stato inviato (vedi Log email). Usa &quot;Reinvia link primo
          pagamento&quot;.
        </p>
      ) : null}
      {searchParams.pagamentoServizio === "errore" ? (
        <p className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
          Servizio aggiunto, ma il pagamento non è stato registrato: usa il pulsante &quot;Pagamento&quot; per registrarlo.
        </p>
      ) : null}
      {searchParams.attivazione === "errore" && isPending ? (
        <p className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
          Abbonamento creato, ma il pagamento non è stato registrato: usa
          &quot;Segna come pagato&quot;.
        </p>
      ) : null}
      {startDateWarning ? (
        <p className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
          {startDateWarning}
        </p>
      ) : null}
      {sub.activationState === "CANCELLED_BEFORE_START" ? (
        <p className="rounded-lg border border-line bg-canvas px-4 py-3 text-sm text-slate-600">
          Abbonamento annullato prima del primo pagamento: escluso da cron,
          scadenze e conteggi. I dati restano consultabili.
        </p>
      ) : null}

      {isPending ? (
        <section className="card space-y-4 border-indigo-200 p-6">
          <h2 className="mono-label">Primo pagamento</h2>
          <FirstPaymentPanel
            subscriptionId={sub.id}
            netCents={activationNet}
            grossCents={activationGross}
            currency={activationLines[0]?.currency ?? "eur"}
            linkSentLabel={linkSentLabel}
            linkInvalidated={linkInvalidated}
            hasClientEmail={!!sub.client.email?.trim()}
            defaultMethod={sub.preferredPaymentMethod === "CONTANTI" ? "Contanti" : "Bonifico"}
          />
        </section>
      ) : null}

      {searchParams.payment === "success" ? (
        <p className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
          Pagamento completato con successo. La ricevuta è disponibile nello
          storico qui sotto.
        </p>
      ) : null}
      {searchParams.payment === "cancelled" ? (
        <p className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
          Pagamento annullato. Nessun addebito è stato effettuato.
        </p>
      ) : null}
      {searchParams.setup === "success" ? (
        <p className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
          Carta registrata. La conferma può richiedere qualche istante: ricarica
          la pagina se il rinnovo automatico non risulta ancora attivabile.
        </p>
      ) : null}
      {searchParams.setup === "cancelled" ? (
        <p className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
          Registrazione carta annullata.
        </p>
      ) : null}

      <nav aria-label="Sezioni dell'abbonamento" className="flex gap-1 overflow-x-auto border-b border-line text-sm">
        {(Object.keys(SUB_TABS) as SubTab[]).map((t) => {
          const count = t === "servizi" ? sub.items.length : t === "pagamenti" ? sub.payments.length : 0;
          return (
            <Link
              key={t}
              href={t === "servizi" ? `/abbonamenti/${sub.id}` : `/abbonamenti/${sub.id}?tab=${t}`}
              aria-current={tab === t ? "page" : undefined}
              className={`-mb-px inline-flex items-center gap-2 whitespace-nowrap border-b-2 px-4 py-2.5 font-medium ${
                tab === t ? "border-brand text-ink" : "border-transparent text-slate-500 hover:text-ink"
              }`}
            >
              {SUB_TABS[t]}
              {count ? <span className="rounded-full px-1.5 font-mono text-[11px] font-bold text-slate-500">{count}</span> : null}
            </Link>
          );
        })}
      </nav>

      {tab === "servizi" ? (
        <>

      {/* Righe di servizio */}
      <section className="space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="mono-label">
            Servizi ({sub.items.length})
          </h2>
          <Link
            href={`/abbonamenti/${sub.id}/righe/nuovo`}
            className="btn-ghost text-sm"
          >
            + Aggiungi servizio
          </Link>
        </div>

        {sub.items.length > 0 && isActive && isCard ? (
          <div className="card space-y-3 p-6">
            <h3 className="mono-label">Rinnovo automatico</h3>
            <AutoChargeRequestPanel
              subscriptionId={sub.id}
              items={selectableAutoChargeItems}
            />
          </div>
        ) : null}

        {sub.items.length === 0 ? (
          <div className="card px-6 py-8 text-center text-sm text-slate-500">
            Nessun servizio in questo abbonamento.{" "}
            <Link
              href={`/abbonamenti/${sub.id}/righe/nuovo`}
              className="text-brand underline"
            >
              Aggiungine uno
            </Link>
            .
          </div>
        ) : (
          <div className="grid gap-4">
            {sub.items.map((it) => (
              <div key={it.id} className="card space-y-4 p-6">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <div className="flex items-center gap-3">
                      <Link
                        href={`/servizi/${it.serviceId}`}
                        className="text-base font-medium text-ink hover:underline"
                      >
                        {it.service.name}
                      </Link>
                      {isActive ? (
                        <SubscriptionStatusBadge
                          status={it.status as SubscriptionStatusValue}
                        />
                      ) : (
                        <ActivationStateBadge state={sub.activationState} />
                      )}
                    </div>
                    <EndClientLabel name={it.endClientName} className="mt-0.5" />
                  </div>
                  <div className="flex items-center gap-3 text-sm">
                    <Link
                      href={`/abbonamenti/${sub.id}/righe/${it.id}/modifica`}
                      className="text-brand hover:underline"
                    >
                      Modifica
                    </Link>
                    {isActive ? (
                      <CeaseButton
                        itemId={it.id}
                        status={it.status}
                        className="text-slate-600 hover:underline"
                      />
                    ) : null}
                    {it._count.paymentItems === 0 ? (
                      <DeleteButton
                        endpoint={`/api/subscription-items/${it.id}`}
                        redirectTo={`/abbonamenti/${sub.id}`}
                        entityLabel="questa riga di servizio"
                        className="text-red-600 hover:underline"
                      />
                    ) : null}
                  </div>
                </div>

                {it.autoChargeReconcileAt ? (
                  <div className="space-y-2 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
                    <p className="font-medium">
                      Da riconciliare dal {formatDate(it.autoChargeReconcileAt)}: escluso
                      dall&apos;addebito automatico.
                    </p>
                    {it.autoChargeReconcileNote ? (
                      <p className="text-xs">{it.autoChargeReconcileNote}</p>
                    ) : null}
                    {isAdmin ? <ReconcileUnlockButton itemId={it.id} /> : null}
                  </div>
                ) : null}

                <dl className="grid gap-x-6 gap-y-1 sm:grid-cols-2">
                  <div className="flex gap-2 text-sm">
                    <dt className="mono-label w-28 shrink-0">Periodo</dt>
                    <dd className="text-ink">
                      {formatDate(it.startDate)} → {formatDate(it.endDate)}
                    </dd>
                  </div>
                  <div className="flex gap-2 text-sm">
                    <dt className="mono-label w-28 shrink-0">Prezzo</dt>
                    <dd className="text-ink">
                      {it.quantity > 1 ? (
                        <>
                          {formatEur(it.priceCents, it.currency)}{" "}
                          <span className="text-slate-500">× {it.quantity} =</span>{" "}
                          <span className="font-medium">
                            {formatEur(it.priceCents * it.quantity, it.currency)}
                          </span>
                        </>
                      ) : (
                        formatEur(it.priceCents, it.currency)
                      )}
                    </dd>
                  </div>
                  <div className="flex gap-2 text-sm">
                    <dt className="mono-label w-28 shrink-0">Aumento</dt>
                    <dd className="text-ink">{renewalIncreaseLabel(it)}</dd>
                  </div>
                  <div className="flex gap-2 text-sm">
                    <dt className="mono-label w-28 shrink-0">Prossimo rinnovo</dt>
                    <dd className="text-ink">
                      <span className="font-mono">
                        {formatEur(renewalChargePriceCents(it) * it.quantity, it.currency)}
                      </span>{" "}
                      <span className="text-xs text-slate-500">netti</span>
                    </dd>
                  </div>
                  <div className="flex gap-2 text-sm">
                    <dt className="mono-label w-28 shrink-0">Periodicità</dt>
                    <dd className="text-ink">
                      {formatBillingPeriod(
                        it.billingPeriod as BillingPeriodValue,
                        it.customPeriodDays,
                        "it",
                        it.service.autoRenew,
                      )}
                    </dd>
                  </div>
                  {it.notes?.trim() ? (
                    <div className="flex gap-2 text-sm">
                      <dt className="mono-label w-28 shrink-0">Note</dt>
                      <dd className="text-ink">{it.notes}</dd>
                    </div>
                  ) : null}
                </dl>

                {it.autoChargeEnabled ? (
                  <div className="border-t border-line-soft pt-4">
                    <AutoChargeItemBadge
                      itemId={it.id}
                      periodicityLabel={formatBillingPeriod(
                        it.billingPeriod as BillingPeriodValue,
                        it.customPeriodDays,
                      )}
                      autoChargeEndDateLabel={
                        it.autoChargeEndDate
                          ? formatDate(it.autoChargeEndDate)
                          : null
                      }
                    />
                  </div>
                ) : null}
              </div>
            ))}
          </div>
        )}
      </section>
        </>
      ) : null}

      {tab === "amministrazione" ? (
        <>
      {/* Contenitore: cliente + note */}
      <section className="card p-6">
        <h2 className="mono-label mb-3">Anagrafica e pagamento</h2>
        <dl>
          <div className="flex flex-col gap-0.5 border-b border-line-soft py-2 sm:flex-row sm:gap-4">
            <dt className="mono-label w-40 shrink-0 sm:pt-0.5">Cliente</dt>
            <dd className="text-sm text-ink">
              <Link
                href={`/clienti/${sub.clientId}`}
                className="text-brand hover:underline"
              >
                {sub.client.name}
              </Link>
            </dd>
          </div>
          <div className="flex flex-col gap-0.5 border-b border-line-soft py-2 sm:flex-row sm:gap-4">
            <dt className="mono-label w-40 shrink-0 sm:pt-0.5">Note</dt>
            <dd className="text-sm text-ink">
              {sub.notes?.trim() ? sub.notes : "—"}
            </dd>
          </div>
          <div className={`flex flex-col gap-0.5 py-2 sm:flex-row sm:gap-4 ${isCard ? "border-b border-line-soft" : ""}`}>
            <dt className="mono-label w-40 shrink-0 sm:pt-0.5">Metodo di pagamento</dt>
            <dd className="text-sm text-ink">
              <PreferredMethodEditor
                subscriptionId={sub.id}
                initial={sub.preferredPaymentMethod}
                autoChargeItems={sub.items.filter((it) => it.autoChargeEnabled && it.status !== "CESSATO").length}
              />
            </dd>
          </div>
          {isCard ? (
          <div className="flex flex-col gap-1 py-2 sm:flex-row sm:gap-4">
            <dt className="mono-label w-40 shrink-0 sm:pt-0.5">
              Costi di servizio
            </dt>
            <dd className="text-sm text-ink">
              <ServiceFeeToggle
                subscriptionId={sub.id}
                initialEnabled={sub.serviceFeeEnabled}
                initialRateBps={sub.serviceFeeRateBps}
              />
            </dd>
          </div>
          ) : null}
        </dl>
      </section>

      {isAdmin ? <SubscriptionCostsCard subscriptionId={sub.id} /> : null}

      <p className="font-mono text-xs text-slate-400">
        id {sub.id} · creato {formatDate(sub.createdAt)}
      </p>

      {hasPayments ? (
        <ForceDeleteSection subscriptionId={sub.id} />
      ) : null}
        </>
      ) : null}

      {tab === "pagamenti" ? (
        <>

      {/* Storico pagamenti */}
      <section className="card overflow-hidden">
        <h2 className="mono-label px-5 pt-5">Storico pagamenti</h2>
        {sub.payments.length === 0 ? (
          <div className="px-5 py-8 text-center text-sm text-slate-500">
            Nessun pagamento registrato.
          </div>
        ) : (
          <div className="overflow-x-auto">
          <table className="mt-3 w-full min-w-[46rem] text-sm">
            <thead>
              <tr className="border-b border-line text-left mono-label">
                <th className="px-5 py-3 font-medium">Data</th>
                <th className="px-5 py-3 font-medium">Servizi</th>
                <th className="px-5 py-3 font-medium">Importo</th>
                <th className="px-5 py-3 font-medium">Metodo</th>
                <th className="px-5 py-3 font-medium">Stato</th>
                <th className="px-5 py-3 font-medium">Ricevuta</th>
              </tr>
            </thead>
            <tbody>
              {sub.payments.map((p) => {
                const refundable = p.items.filter(
                  (pi) => pi.status === "CONFERMATO",
                );
                return (
                  <tr
                    key={p.id}
                    className="border-b border-line-soft align-top last:border-0"
                  >
                    <td className="px-5 py-3 text-slate-600">
                      {p.paidAt ? formatDate(p.paidAt) : formatDate(p.createdAt)}
                      {p.kind === "ACTIVATION" ? (
                        <span className="mt-0.5 block text-xs font-medium text-indigo-700">
                          Primo pagamento
                        </span>
                      ) : p.kind === "NEW_ITEM" ? (
                        <span className="mt-0.5 block text-xs font-medium text-indigo-700">
                          Nuovo servizio
                        </span>
                      ) : null}
                    </td>
                    <td className="px-5 py-3 text-slate-600">
                      <ul className="space-y-0.5">
                        {p.items.map((pi) => {
                          const refunded = pi.status === "RIMBORSATO";
                          return (
                            <li
                              key={pi.id}
                              className="flex items-center gap-1.5"
                            >
                              <span className={refunded ? "text-slate-400" : ""}>
                                {pi.subscriptionItem.service.name}
                                <EndClientLabel
                                  name={pi.subscriptionItem.endClientName}
                                />
                              </span>
                              <span
                                className={
                                  refunded
                                    ? "text-xs font-medium text-violet-600"
                                    : "text-xs text-slate-400"
                                }
                              >
                                {refunded
                                  ? "· rimborsato"
                                  : `· ${PAYMENT_STATUS_LABELS[
                                      pi.status as PaymentStatusValue
                                    ].toLowerCase()}`}
                              </span>
                            </li>
                          );
                        })}
                      </ul>
                    </td>
                    <td className="px-5 py-3 font-mono text-xs text-slate-600">
                      {formatEur(p.amountCents, p.currency)}
                    </td>
                    <td className="px-5 py-3 text-slate-600">
                      <span className="inline-flex items-center gap-1.5">
                        {PAYMENT_METHOD_LABELS[p.method as PaymentMethodValue]}
                        {p.note?.trim() ? (
                          <span
                            title={p.note}
                            aria-label={`Nota: ${p.note}`}
                            className="cursor-help text-slate-400"
                          >
                            <svg
                              xmlns="http://www.w3.org/2000/svg"
                              width="14"
                              height="14"
                              viewBox="0 0 24 24"
                              fill="none"
                              stroke="currentColor"
                              strokeWidth="2"
                              strokeLinecap="round"
                              strokeLinejoin="round"
                              aria-hidden="true"
                            >
                              <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
                            </svg>
                          </span>
                        ) : null}
                      </span>
                    </td>
                    <td className="px-5 py-3">
                      <div className="flex flex-col items-start gap-1.5">
                        <PaymentStatusBadge
                          status={p.status as PaymentStatusValue}
                        />
                        {p.method === "STRIPE" && refundable.length > 0 ? (
                          <RefundButton
                            paymentId={p.id}
                            activation={p.kind === "ACTIVATION"}
                            serviceFeeCents={
                              p.serviceFeeCents - p.refundedServiceFeeCents
                            }
                            items={refundable.map((pi) => ({
                              id: pi.id,
                              serviceName: pi.subscriptionItem.service.name,
                              endClientName: pi.subscriptionItem.endClientName,
                              amountCents: pi.amountCents,
                              currency: p.currency,
                              previousEndDateLabel: pi.previousEndDate
                                ? formatDate(pi.previousEndDate)
                                : null,
                            }))}
                          />
                        ) : null}
                        {p.kind === "ACTIVATION" &&
                        p.method === "MANUALE" &&
                        p.status === "CONFERMATO" ? (
                          <CancelActivationButton paymentId={p.id} />
                        ) : null}
                        <PaymentDeleteButton paymentId={p.id} />
                      </div>
                    </td>
                    <td className="px-5 py-3">
                      {p.receipt ? (
                        isReceiptPubliclyAccessible(p.receipt) ? (
                          <div className="flex flex-col gap-0.5">
                            <Link
                              href={`/r/${p.receipt.token}`}
                              className="text-brand hover:underline"
                              target="_blank"
                            >
                              {p.receipt.number}
                            </Link>
                            <span className="text-xs text-slate-400">
                              scade il{" "}
                              {formatDate(getReceiptExpiryDate(p.receipt))}
                            </span>
                          </div>
                        ) : (
                          <div className="flex flex-col gap-0.5">
                            <span className="text-xs text-slate-500">
                              {p.receipt.number} · Link scaduto
                            </span>
                            <ReactivateButton receiptId={p.receipt.id} />
                          </div>
                        )
                      ) : p.status === "CONFERMATO" ? (
                        <span className="text-xs text-slate-500">
                          Ricevuta in generazione — ricarica tra qualche istante
                        </span>
                      ) : p.status === "IN_ATTESA" && p.method === "STRIPE" ? (
                        p.checkoutExpiresAt &&
                        p.checkoutExpiresAt.getTime() > Date.now() ? (
                          <span className="text-xs text-slate-500">
                            Link inviato, in attesa di pagamento
                            <br />
                            (scade il {formatDate(p.checkoutExpiresAt)})
                          </span>
                        ) : (
                          <div className="flex flex-col gap-0.5">
                            <span className="text-xs text-slate-500">
                              Link scaduto
                            </span>
                            <RegenerateLinkButton paymentId={p.id} />
                          </div>
                        )
                      ) : (
                        <span className="text-slate-400">—</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          </div>
        )}
      </section>
        </>
      ) : null}


    </div>
  );
}
