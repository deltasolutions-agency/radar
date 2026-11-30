import "server-only";
import { prisma } from "@/lib/prisma";
import { sendEmail, type EmailAttachment } from "@/lib/send-email";
import {
  buildClientMessageEmail,
  type ClientMessagePayment,
  type ClientMessageReceipt,
  type EmailContent,
  type WelcomeEmailItem,
} from "@/lib/email-templates";
import { billingDataFor, ensureDataEditToken } from "@/lib/client-data";
import { buildWelcomeLetterPdf } from "@/lib/welcome-letter-pdf";
import { WELCOME_CLIENT_SELECT } from "@/lib/welcome-email";
import { langOf, localizedServiceName, tr, type Lang } from "@/lib/i18n";
import { splitVatFromGross } from "@/lib/vat";
import { canRegenerateCheckout } from "@/lib/payment-checkout";
import { activationNetCents, markFirstPaymentLinkSent, prepareFirstPaymentLink } from "@/lib/activation";
import { clientDisplayName } from "@/lib/cron/common";
import { romeYmd } from "@/lib/rome-time";

// Email composta dall'admin dalla scheda cliente ("Invia email"): oggetto e
// testo liberi + blocchi scelti (servizi, link di pagamento, ricevute, dati di
// fatturazione, lettera PDF) per uno o più abbonamenti dello stesso cliente.
// L'anteprima non ha effetti; l'invio prepara i link di pagamento, registra la
// mail nel Log e toglie il segno "da notificare" dagli abbonamenti inclusi.

/** Giorni a ritroso per le ricevute proposte. */
const RECEIPTS_DAYS = 180;

const SUB_INCLUDE = {
  items: { include: { service: true }, orderBy: { endDate: "asc" as const } },
  payments: {
    where: {
      OR: [
        // Link di rinnovo ancora pagabili.
        { kind: "RENEWAL" as const, method: "STRIPE" as const, status: { in: ["IN_ATTESA" as const, "FALLITO" as const] } },
        // Pagamenti incassati recenti con ricevuta.
        { status: { in: ["CONFERMATO" as const, "RIMBORSATO" as const] }, paidAt: { gte: new Date(Date.now() - RECEIPTS_DAYS * 86_400_000) } },
      ],
    },
    include: {
      receipt: { include: { lines: true } },
      items: { include: { subscriptionItem: { include: { service: true } } } },
    },
    orderBy: { createdAt: "desc" as const },
  },
};

async function loadClient(clientId: string) {
  return prisma.client.findUnique({
    where: { id: clientId },
    select: { ...WELCOME_CLIENT_SELECT, status: true },
  });
}

async function loadSubs(clientId: string, ids?: string[]) {
  return prisma.subscription.findMany({
    where: {
      clientId,
      activationState: { not: "CANCELLED_BEFORE_START" },
      ...(ids ? { id: { in: ids } } : {}),
    },
    include: SUB_INCLUDE,
    orderBy: { createdAt: "asc" },
  });
}
type LoadedSub = Awaited<ReturnType<typeof loadSubs>>[number];

/** Pagamento di rinnovo con link ancora valido (o rigenerabile da /pay). */
async function renewalLink(sub: LoadedSub) {
  for (const p of sub.payments) {
    if (p.kind !== "RENEWAL" || p.method !== "STRIPE") continue;
    if (p.status === "FALLITO" && p.note) continue;
    if (p.status !== "IN_ATTESA" && p.status !== "FALLITO") continue;
    const expired = !p.checkoutExpiresAt || p.checkoutExpiresAt.getTime() < Date.now();
    if (!expired || (await canRegenerateCheckout(p.id))) return p;
  }
  return null;
}

/** Cosa si può pagare con un link per l'abbonamento (null = nessun link). */
async function payableOf(sub: LoadedSub, lang: Lang) {
  const items = sub.items.filter((it) => it.status !== "CESSATO");
  if (sub.activationState === "PENDING_FIRST_PAYMENT") {
    if (sub.preferredPaymentMethod !== "CARTA" || items.length === 0) return null;
    return {
      kind: "ACTIVATION" as const,
      paymentId: null as string | null,
      payToken: null as string | null,
      netCents: items.reduce((s, it) => s + activationNetCents(it), 0),
      currency: items[0].currency,
      label: items.map((it) => localizedServiceName(it.service, lang)).join(", "),
    };
  }
  const p = await renewalLink(sub);
  if (!p) return null;
  return {
    kind: "RENEWAL" as const,
    paymentId: p.id as string | null,
    payToken: p.payToken as string | null,
    netCents: p.items.reduce((s, pi) => s + splitVatFromGross(pi.amountCents).taxableCents, 0),
    currency: p.currency,
    label: p.items.map((pi) => localizedServiceName(pi.subscriptionItem.service, lang)).join(", "),
  };
}

function receiptsOf(sub: LoadedSub) {
  return sub.payments.filter((p) => p.receipt).map((p) => ({ payment: p, receipt: p.receipt! }));
}

// ── Dati per la pagina ─────────────────────────────────────────────────────

export type ComposerSub = {
  id: string;
  label: string;
  state: "ACTIVE" | "PENDING_FIRST_PAYMENT";
  method: string;
  notifyPending: boolean;
  items: { name: string; endYmd: string; netCents: number; currency: string; status: string }[];
  payable: { kind: "ACTIVATION" | "RENEWAL"; netCents: number; currency: string } | null;
  /** Perché non c'è un link di pagamento (testo per l'admin). */
  noLinkReason: string | null;
};

export type ComposerReceipt = {
  paymentId: string;
  subscriptionId: string;
  number: string;
  paidYmd: string;
  totalCents: number;
  currency: string;
  label: string;
  /** Conferma con ricevuta già inviata al cliente in automatico. */
  sentToClient: boolean;
};

export async function loadComposerData(clientId: string) {
  const client = await loadClient(clientId);
  if (!client) return null;
  const lang = langOf(client.locale);
  const subs = await loadSubs(clientId);

  const composerSubs: ComposerSub[] = [];
  const receipts: ComposerReceipt[] = [];
  for (const s of subs) {
    const items = s.items.filter((it) => it.status !== "CESSATO");
    const payable = await payableOf(s, lang);
    const names = [...new Set(items.map((it) => it.service.name))];
    composerSubs.push({
      id: s.id,
      label: names.slice(0, 3).join(", ") + (names.length > 3 ? ` +${names.length - 3}` : "") || "Nessun servizio attivo",
      state: s.activationState === "PENDING_FIRST_PAYMENT" ? "PENDING_FIRST_PAYMENT" : "ACTIVE",
      method: s.preferredPaymentMethod,
      notifyPending: s.notifyPending,
      items: items.map((it) => ({
        name: it.quantity > 1 ? `${it.service.name} ×${it.quantity}` : it.service.name,
        endYmd: romeYmd(it.endDate),
        netCents: it.priceCents * it.quantity,
        currency: it.currency,
        status: it.status,
      })),
      payable: payable ? { kind: payable.kind, netCents: payable.netCents, currency: payable.currency } : null,
      noLinkReason: payable
        ? null
        : s.preferredPaymentMethod !== "CARTA"
          ? "paga con bonifico/contanti"
          : s.activationState === "ACTIVE"
            ? "nessun link di rinnovo in attesa (crealo dal dettaglio abbonamento)"
            : "nessun servizio da attivare",
    });
    for (const { payment, receipt } of receiptsOf(s)) {
      receipts.push({
        paymentId: payment.id,
        subscriptionId: s.id,
        number: receipt.number,
        paidYmd: romeYmd(receipt.paidAt),
        totalCents: receipt.amountCents,
        currency: receipt.currency,
        label: receipt.lines.map((l) => l.serviceName).join(", "),
        sentToClient: false,
      });
    }
  }
  // Conferme con ricevuta già inviate al cliente (NotificationLog "-client").
  if (receipts.length) {
    const sent = await prisma.notificationLog.findMany({
      where: {
        type: "CONFERMA_ACQUISTO",
        status: "INVIATA",
        dedupeKey: { in: receipts.map((r) => `${r.paymentId}-client`) },
      },
      select: { dedupeKey: true },
    });
    const sentSet = new Set(sent.map((x) => x.dedupeKey));
    for (const r of receipts) r.sentToClient = sentSet.has(`${r.paymentId}-client`);
  }
  receipts.sort((a, b) => b.paidYmd.localeCompare(a.paidYmd));

  return {
    client: {
      id: client.id,
      name: clientDisplayName(client),
      email: client.email,
      locale: client.locale,
      welcomeSent: !!client.welcomeEmailSentAt,
    },
    subs: composerSubs,
    receipts,
    defaultSubject: tr(lang, {
      it: "Aggiornamento sui tuoi servizi — Delta Solutions Agency",
      en: "Update on your services — Delta Solutions Agency",
    }),
  };
}

// ── Composizione e invio ───────────────────────────────────────────────────

export type ComposeInput = {
  subscriptionIds: string[];
  subject: string;
  message: string;
  include: { services: boolean; payments: boolean; billing: boolean; letter: boolean };
  receiptPaymentIds: string[];
};

export type ComposeOutcome =
  | { ok: true; content: EmailContent; to: string; attachments: string[]; warnings: string[] }
  | { ok: false; error: string };

/**
 * Prepara la mail. In anteprima (send=false) nessun effetto: i link di
 * pagamento mostrano un indirizzo segnaposto. All'invio crea i link mancanti,
 * invia, e aggiorna flag e date di invio.
 */
export async function composeClientMessage(
  clientId: string,
  input: ComposeInput,
  send: boolean,
): Promise<ComposeOutcome & { sent?: boolean }> {
  const client = await loadClient(clientId);
  if (!client) return { ok: false, error: "Cliente non trovato" };
  if (!client.email) return { ok: false, error: "Il cliente non ha un indirizzo email" };
  const lang = langOf(client.locale);
  const appUrl = process.env.APP_URL ?? "";
  const subs = await loadSubs(clientId, input.subscriptionIds);
  if (subs.length !== new Set(input.subscriptionIds).size) {
    return { ok: false, error: "Uno o più abbonamenti non appartengono al cliente" };
  }
  const warnings: string[] = [];

  // Servizi.
  const services: WelcomeEmailItem[] = input.include.services
    ? subs.flatMap((s) =>
        s.items
          .filter((it) => it.status !== "CESSATO")
          .map((it) => ({
            serviceName: localizedServiceName(it.service, lang),
            endClientName: it.endClientName,
            priceCents: it.priceCents,
            quantity: it.quantity,
            currency: it.currency,
            billingPeriod: it.billingPeriod,
            customPeriodDays: it.customPeriodDays,
            endDate: it.endDate,
            autoRenew: it.service.autoRenew,
          })),
      )
    : [];

  // Link di pagamento.
  const payments: ClientMessagePayment[] = [];
  const activationLinks: { subscriptionId: string; paymentId: string }[] = [];
  const renewalPaymentIds: string[] = [];
  if (input.include.payments) {
    for (const s of subs) {
      const payable = await payableOf(s, lang);
      if (!payable) continue;
      let payUrl = `${appUrl}/pay/anteprima`;
      if (payable.kind === "RENEWAL") {
        if (send) {
          payUrl = `${appUrl}/pay/${payable.payToken}`;
          renewalPaymentIds.push(payable.paymentId!);
        }
      } else if (send) {
        const prepared = await prepareFirstPaymentLink(s.id, "MANUAL");
        if ("error" in prepared) {
          return { ok: false, error: `Link di pagamento non creato (${payable.label}): ${prepared.error}` };
        }
        payUrl = prepared.payUrl;
        activationLinks.push({ subscriptionId: s.id, paymentId: prepared.payment.id });
      }
      payments.push({ label: payable.label, kind: payable.kind, netCents: payable.netCents, currency: payable.currency, payUrl });
    }
  }

  // Ricevute scelte (solo di questi abbonamenti).
  const receiptRows = subs.flatMap(receiptsOf).filter((r) => input.receiptPaymentIds.includes(r.payment.id));
  if (receiptRows.length !== new Set(input.receiptPaymentIds).size) {
    warnings.push("Alcune ricevute scelte non appartengono agli abbonamenti selezionati e sono state escluse.");
  }
  const receipts: ClientMessageReceipt[] = receiptRows.map(({ receipt }) => ({
    number: receipt.number,
    label: receipt.lines.map((l) => l.serviceName).join(", "),
    paidAt: receipt.paidAt,
    totalCents: receipt.amountCents,
    currency: receipt.currency,
    url: `${appUrl}/r/${receipt.token}`,
  }));

  // Dati di fatturazione (il token si crea solo all'invio).
  let billing: { data: ReturnType<typeof billingDataFor>; url: string } | null = null;
  if (input.include.billing) {
    const token = send ? await ensureDataEditToken(client) : client.dataEditToken ?? "anteprima";
    billing = { data: billingDataFor(client, lang), url: `${appUrl}/i-tuoi-dati/${token}` };
  }

  if (!input.message.trim() && !services.length && !payments.length && !receipts.length && !billing && !input.include.letter) {
    return { ok: false, error: "La mail è vuota: scrivi un testo o includi almeno un contenuto" };
  }

  const content = buildClientMessageEmail({
    clientName: clientDisplayName(client),
    subject: input.subject,
    message: input.message,
    services,
    payments,
    receipts,
    billing,
    letterAttached: input.include.letter,
    lang,
  });

  const attachments: EmailAttachment[] = [];
  if (input.include.letter) {
    const filename = lang === "en" ? "Welcome_DeltaSolutions_Radar.pdf" : "Lettera_DeltaSolutions_Radar.pdf";
    if (send) {
      try {
        attachments.push({ filename, content: await buildWelcomeLetterPdf(client.name, lang) });
      } catch (e) {
        console.error(`[client-message] lettera PDF non generata (client ${client.id}):`, e);
        return { ok: false, error: "Lettera PDF non generata: riprova o togli l'allegato" };
      }
    } else {
      attachments.push({ filename, content: Buffer.alloc(0) });
    }
  }

  if (!send) {
    return { ok: true, content, to: client.email, attachments: attachments.map((a) => a.filename), warnings };
  }

  const res = await sendEmail(content, client.email, {
    type: "CLIENT_MESSAGE",
    trigger: "MANUAL",
    clientId: client.id,
    subscriptionId: subs.length === 1 ? subs[0].id : null,
    itemIds: subs.flatMap((s) => s.items.map((it) => it.id)),
  }, attachments.length ? attachments : undefined);
  if (res.status !== "INVIATA") {
    return { ok: false, error: `Invio non riuscito: ${res.error ?? "vedi Log email"}` };
  }

  // Effetti dell'invio riuscito.
  const now = new Date();
  await prisma.subscription.updateMany({
    where: { id: { in: subs.map((s) => s.id) }, notifyPending: true },
    data: { notifyPending: false },
  });
  for (const l of activationLinks) await markFirstPaymentLinkSent(l.subscriptionId, l.paymentId);
  if (renewalPaymentIds.length) {
    await prisma.payment.updateMany({ where: { id: { in: renewalPaymentIds } }, data: { linkSentAt: now } });
  }
  if (receiptRows.length) {
    // Accesso pubblico di 10 giorni dalla mail.
    await prisma.receipt.updateMany({
      where: { id: { in: receiptRows.map((r) => r.receipt.id) } },
      data: { publicAccessResetAt: now },
    });
  }
  if (input.include.letter && !client.welcomeEmailSentAt) {
    // Lettera inviata: il benvenuto automatico non ripartirà.
    await prisma.client.update({ where: { id: client.id }, data: { welcomeEmailSentAt: now } });
  }

  return { ok: true, sent: true, content, to: client.email, attachments: attachments.map((a) => a.filename), warnings };
}
