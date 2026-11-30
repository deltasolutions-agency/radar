import "server-only";
import type {
  BillingPeriod,
  PreferredPaymentMethod,
  RenewalIncreaseMode,
  ServiceType,
  SubscriptionActivationState,
  SubscriptionStatus,
} from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { clientDisplayName } from "@/lib/cron/common";
import { annualCostCents, annualItemRevenueCents, resolveShares, toNumber } from "@/lib/costs";
import { renewalChargePriceCents, upcomingRenewalPrices } from "@/lib/renewal-price";
import { nextPeriodEnd } from "@/lib/billing-period";
import { romeYmd } from "@/lib/rome-time";
import { splitVatFromGross } from "@/lib/vat";

// Dati di base delle interrogazioni. Stesse convenzioni della dashboard:
// - prezzi NETTI (IVA esclusa); IVA e commissione solo dove si parla di incassi;
// - margini su base ANNUA (annualItemRevenueCents / annualCostCents), sugli
//   abbonamenti non annullati, come loadMargins;
// - un costo pesa su una categoria tramite Cost.category; i costi si ripartiscono
//   sugli abbonamenti con resolveShares (quote fissate + parti per unità).

export const CATEGORIES: ServiceType[] = ["HOSTING", "DOMINIO", "SSL", "EMAIL", "CLOUD", "PRIVACY", "ALTRO"];
/** Valore "tutte le categorie" nei parametri. */
export const ALL = "TUTTE";
/** Chiave dei costi senza categoria. */
export const NO_CAT = "NESSUNA";

export type PItem = {
  id: string;
  serviceId: string;
  serviceName: string;
  type: ServiceType;
  status: SubscriptionStatus;
  priceCents: number;
  quantity: number;
  billingPeriod: BillingPeriod;
  customPeriodDays: number | null;
  calendarAnchorDay: number | null;
  endDate: Date;
  endYmd: string;
  autoChargeEnabled: boolean;
  autoChargeReconcileAt: Date | null;
  endClientName: string | null;
  renewalIncreaseMode: RenewalIncreaseMode;
  renewalIncreaseAppliedAt: Date | null;
  renewalIncreasePercentOverride: number | null;
  service: { renewalIncreasePercent: number };
  annualRevenueCents: number;
};

export type PAllocation = {
  costId: string;
  costName: string;
  supplier: string | null;
  category: string; // ServiceType o NO_CAT
  general: boolean;
  quantity: number;
  units: number;
  percent: number;
  annualShareCents: number;
};

export type PSub = {
  id: string;
  clientId: string;
  clientName: string;
  activationState: SubscriptionActivationState;
  preferredPaymentMethod: PreferredPaymentMethod;
  firstPaymentLinkSentAt: Date | null;
  items: PItem[];
  allocations: PAllocation[];
};

export type PCost = {
  id: string;
  name: string;
  supplier: string | null;
  category: string;
  general: boolean;
  multiUse: boolean;
  annualCents: number;
  units: number;
  /** Quota annua non assegnata ad alcun abbonamento (costo non richiamato). */
  unassignedCents: number;
};

export type Portfolio = { subs: PSub[]; costs: PCost[] };

/** Abbonamenti (non annullati) con righe e quote dei costi attivi. */
export async function loadPortfolio(): Promise<Portfolio> {
  const [subs, costs] = await Promise.all([
    prisma.subscription.findMany({
      where: { activationState: { not: "CANCELLED_BEFORE_START" } },
      select: {
        id: true,
        clientId: true,
        activationState: true,
        preferredPaymentMethod: true,
        firstPaymentLinkSentAt: true,
        client: { select: { name: true, ragioneSociale: true } },
        items: {
          select: {
            id: true,
            serviceId: true,
            status: true,
            priceCents: true,
            quantity: true,
            billingPeriod: true,
            customPeriodDays: true,
            calendarAnchorDay: true,
            endDate: true,
            autoChargeEnabled: true,
            autoChargeReconcileAt: true,
            endClientName: true,
            renewalIncreaseMode: true,
            renewalIncreaseAppliedAt: true,
            renewalIncreasePercentOverride: true,
            service: { select: { name: true, type: true, renewalIncreasePercent: true } },
          },
          orderBy: { endDate: "asc" },
        },
      },
    }),
    prisma.cost.findMany({
      where: { active: true },
      select: {
        id: true,
        name: true,
        supplier: true,
        category: true,
        general: true,
        multiUse: true,
        amountCents: true,
        periodMonths: true,
        vatPercent: true,
        allocations: { select: { id: true, subscriptionId: true, sharePercent: true, quantity: true } },
      },
      orderBy: { name: "asc" },
    }),
  ]);

  const bySub = new Map<string, PSub>();
  for (const s of subs) {
    bySub.set(s.id, {
      id: s.id,
      clientId: s.clientId,
      clientName: clientDisplayName(s.client),
      activationState: s.activationState,
      preferredPaymentMethod: s.preferredPaymentMethod,
      firstPaymentLinkSentAt: s.firstPaymentLinkSentAt,
      allocations: [],
      items: s.items.map((it) => ({
        id: it.id,
        serviceId: it.serviceId,
        serviceName: it.service.name,
        type: it.service.type,
        status: it.status,
        priceCents: it.priceCents,
        quantity: it.quantity,
        billingPeriod: it.billingPeriod,
        customPeriodDays: it.customPeriodDays,
        calendarAnchorDay: it.calendarAnchorDay,
        endDate: it.endDate,
        endYmd: romeYmd(it.endDate),
        autoChargeEnabled: it.autoChargeEnabled,
        autoChargeReconcileAt: it.autoChargeReconcileAt,
        endClientName: it.endClientName,
        renewalIncreaseMode: it.renewalIncreaseMode,
        renewalIncreaseAppliedAt: it.renewalIncreaseAppliedAt,
        renewalIncreasePercentOverride: it.renewalIncreasePercentOverride,
        service: { renewalIncreasePercent: it.service.renewalIncreasePercent },
        annualRevenueCents: annualItemRevenueCents(it),
      })),
    });
  }

  const pcosts: PCost[] = [];
  for (const c of costs) {
    const annual = annualCostCents(c.amountCents, c.periodMonths, c.vatPercent);
    const allocs = c.allocations.map((a) => ({ ...a, sharePercent: toNumber(a.sharePercent) }));
    const { shares, unassignedPercent } = resolveShares(allocs);
    const units = allocs.reduce((s, a) => s + a.quantity, 0);
    const category = c.category ?? NO_CAT;
    for (const a of allocs) {
      const sub = bySub.get(a.subscriptionId);
      if (!sub) continue;
      const percent = shares.get(a.id) ?? 0;
      sub.allocations.push({
        costId: c.id,
        costName: c.name,
        supplier: c.supplier,
        category,
        general: c.general,
        quantity: a.quantity,
        units,
        percent,
        annualShareCents: Math.round((annual * percent) / 100),
      });
    }
    pcosts.push({
      id: c.id,
      name: c.name,
      supplier: c.supplier,
      category,
      general: c.general,
      multiUse: c.multiUse,
      annualCents: annual,
      units,
      unassignedCents: c.general ? 0 : Math.round((annual * unassignedPercent) / 100),
    });
  }

  return { subs: [...bySub.values()], costs: pcosts };
}

/** La categoria rientra nel filtro (ALL = tutte). */
export function inCat(type: string, cat: string): boolean {
  return cat === ALL || type === cat;
}

/** Ricavo e costo annui di un abbonamento limitati a una categoria. */
export function subCategoryMargin(sub: PSub, cat: string) {
  const items = sub.items.filter((it) => it.status !== "CESSATO" && inCat(it.type, cat));
  const revenueCents = items.reduce((s, it) => s + it.annualRevenueCents, 0);
  const allocs = sub.allocations.filter((a) => inCat(a.category, cat));
  const costCents = allocs.reduce((s, a) => s + a.annualShareCents, 0);
  return { items, allocs, revenueCents, costCents, marginCents: revenueCents - costCents };
}

export function marginPercent(revenue: number, margin: number): number | null {
  return revenue > 0 ? (margin / revenue) * 100 : null;
}

// ── Rinnovi futuri ─────────────────────────────────────────────────────────

export type RenewalEvent = {
  ymd: string;
  sub: PSub;
  item: PItem;
  /** Netto del rinnovo (prezzo al rinnovo × quantità), aumenti inclusi. */
  netCents: number;
  /** Prezzo netto unitario pagato a questo rinnovo e quello del periodo prima. */
  unitCents: number;
  prevUnitCents: number;
  /** n-esimo rinnovo dalla scadenza attuale (0 = il prossimo). */
  index: number;
};

/** Righe che si rinnovano: abbonamento attivo, riga non cessata né sospesa. */
export function isRenewing(sub: PSub, it: PItem): boolean {
  return sub.activationState === "ACTIVE" && it.status !== "CESSATO" && it.status !== "SOSPESO";
}

/**
 * Rinnovi con scadenza tra fromYmd e toYmd (inclusi). Ogni rinnovo cade alla
 * scadenza della riga; i successivi seguono il periodo della riga (stessa
 * regola del rinnovo reale) assumendo che i precedenti vengano pagati. Le righe
 * già scadute e non pagate non sono qui (vedi "Chi è in ritardo").
 */
export function projectRenewals(p: Portfolio, fromYmd: string, toYmd: string, cat = ALL): RenewalEvent[] {
  const out: RenewalEvent[] = [];
  for (const sub of p.subs) {
    for (const it of sub.items) {
      if (!isRenewing(sub, it) || !inCat(it.type, cat) || it.endYmd < fromYmd) continue;
      const prices = upcomingRenewalPrices(it, 40);
      let end: Date | null = it.endDate;
      for (let k = 0; end && k < prices.length; k++) {
        const ymd = romeYmd(end);
        if (ymd > toYmd) break;
        out.push({
          ymd,
          sub,
          item: it,
          netCents: prices[k] * it.quantity,
          unitCents: prices[k],
          prevUnitCents: k === 0 ? it.priceCents : prices[k - 1],
          index: k,
        });
        end = nextPeriodEnd(it, end);
      }
    }
  }
  return out.sort((a, b) => a.ymd.localeCompare(b.ymd) || a.sub.clientName.localeCompare(b.sub.clientName));
}

/** Netto del prossimo rinnovo di una riga (aumento incluso). */
export function nextRenewalNetCents(it: PItem): number {
  return renewalChargePriceCents(it) * it.quantity;
}

// ── Incassi ────────────────────────────────────────────────────────────────

export type PaymentRow = {
  id: string;
  subscriptionId: string;
  clientId: string;
  clientName: string;
  method: "STRIPE" | "MANUALE";
  paidAt: Date;
  paidYmd: string;
  /** Imponibile e IVA delle righe NON stornate (filtrate per categoria). */
  taxableCents: number;
  vatCents: number;
  /** Commissione di servizio rimasta (solo senza filtro di categoria). */
  feeCents: number;
  /** Rimborsato lordo (righe stornate della categoria + commissione resa). */
  refundedCents: number;
  refundedServices: string[];
  services: string[];
  invoiced: boolean;
  creditNoteIssued: boolean;
};

/**
 * Pagamenti incassati (anche stornati in seguito) con data tra from e to
 * (istanti). Gli importi delle righe sono LORDI: imponibile e IVA si scorporano
 * per riga come la ricevuta (create-receipt).
 */
export async function loadPayments(from: Date, to: Date, cat = ALL, clientId?: string): Promise<PaymentRow[]> {
  const payments = await prisma.payment.findMany({
    where: {
      status: { in: ["CONFERMATO", "RIMBORSATO"] },
      paidAt: { gte: from, lt: to },
      ...(clientId ? { subscription: { clientId } } : {}),
    },
    select: {
      id: true,
      subscriptionId: true,
      method: true,
      paidAt: true,
      serviceFeeCents: true,
      refundedServiceFeeCents: true,
      invoicedAt: true,
      creditNoteIssuedAt: true,
      subscription: { select: { clientId: true, client: { select: { name: true, ragioneSociale: true } } } },
      items: {
        select: {
          status: true,
          amountCents: true,
          subscriptionItem: { select: { service: { select: { name: true, type: true } } } },
        },
      },
    },
    orderBy: { paidAt: "asc" },
  });

  const rows: PaymentRow[] = [];
  for (const p of payments) {
    if (!p.paidAt) continue;
    const items = p.items.filter((i) => inCat(i.subscriptionItem.service.type, cat));
    if (items.length === 0) continue;
    let taxableCents = 0;
    let vatCents = 0;
    let refundedCents = 0;
    const refundedServices: string[] = [];
    for (const i of items) {
      if (i.status === "RIMBORSATO") {
        refundedCents += i.amountCents;
        refundedServices.push(i.subscriptionItem.service.name);
      } else if (i.status === "CONFERMATO") {
        const split = splitVatFromGross(i.amountCents);
        taxableCents += split.taxableCents;
        vatCents += split.vatCents;
      }
    }
    const allCats = cat === ALL;
    rows.push({
      id: p.id,
      subscriptionId: p.subscriptionId,
      clientId: p.subscription.clientId,
      clientName: clientDisplayName(p.subscription.client),
      method: p.method,
      paidAt: p.paidAt,
      paidYmd: romeYmd(p.paidAt),
      taxableCents,
      vatCents,
      feeCents: allCats ? Math.max(0, p.serviceFeeCents - p.refundedServiceFeeCents) : 0,
      refundedCents: refundedCents + (allCats ? p.refundedServiceFeeCents : 0),
      refundedServices,
      services: [...new Set(items.map((i) => i.subscriptionItem.service.name))],
      invoiced: !!p.invoicedAt,
      creditNoteIssued: !!p.creditNoteIssuedAt,
    });
  }
  return rows;
}

// ── Date ───────────────────────────────────────────────────────────────────

const MONTHS = ["gen", "feb", "mar", "apr", "mag", "giu", "lug", "ago", "set", "ott", "nov", "dic"];
const MONTHS_LONG = [
  "gennaio", "febbraio", "marzo", "aprile", "maggio", "giugno",
  "luglio", "agosto", "settembre", "ottobre", "novembre", "dicembre",
];

/** "2026-12" → "dic 2026" (oppure "dicembre 2026" con long). */
export function monthLabel(ym: string, long = false): string {
  const [y, m] = ym.split("-").map(Number);
  return `${(long ? MONTHS_LONG : MONTHS)[m - 1]} ${y}`;
}

/** Mesi YYYY-MM da `fromYm` per `count` mesi. */
export function monthRange(fromYm: string, count: number): string[] {
  const [y, m] = fromYm.split("-").map(Number);
  return Array.from({ length: count }, (_, i) => {
    const t = y * 12 + (m - 1) + i;
    return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, "0")}`;
  });
}

/** Giorni tra due date YYYY-MM-DD (b − a). */
export function daysBetween(aYmd: string, bYmd: string): number {
  return Math.round((Date.parse(`${bYmd}T00:00:00Z`) - Date.parse(`${aYmd}T00:00:00Z`)) / 86_400_000);
}
