import "server-only";
import { prisma } from "@/lib/prisma";
import { addVatToNet } from "@/lib/vat";
import { addMonthsYmd } from "@/lib/costs";
import { formatEur } from "@/lib/format";
import { effectiveIncreasePercent } from "@/lib/renewal-price";
import { romeDayStart, romeYmd } from "@/lib/rome-time";
import { clientDisplayName, serviceLabel } from "@/lib/cron/common";
import { getDashboardSettings } from "@/lib/dashboard-finance";
import { PREFERRED_METHOD_LABELS } from "@/lib/preferred-payment";
import {
  BILLING_PERIOD_LABELS,
  SERVICE_TYPE_LABELS,
  SUBSCRIPTION_STATUS_LABELS,
} from "@/lib/validations";
import {
  ALL,
  CATEGORIES,
  NO_CAT,
  daysBetween,
  inCat,
  isRenewing,
  loadPayments,
  loadPortfolio,
  marginPercent,
  monthLabel,
  monthRange,
  nextRenewalNetCents,
  projectRenewals,
  subCategoryMargin,
  type PItem,
  type PSub,
  type PaymentRow,
  type RenewalEvent,
} from "./data";
import type {
  Cell,
  Kpi,
  ParamOption,
  QueryGroup,
  QueryMeta,
  QueryResult,
  Section,
} from "./types";

// ──────────────────────────────────────────────────────────────────────────
// Registro delle interrogazioni. Ogni domanda: frase con parametri a tendina +
// funzione di calcolo deterministica. Per aggiungerne una basta un elemento
// in QUERIES.
// ──────────────────────────────────────────────────────────────────────────

type Values = Record<string, string>;
type Ctx = { now: Date; today: string };

type ParamSpec = {
  key: string;
  label: string;
  /** Valore iniziale ("" = nessuna scelta: la domanda chiede di scegliere). */
  default: string;
  options: ParamOption[] | (() => Promise<ParamOption[]>);
  searchable?: boolean;
};

type QueryDef = {
  id: string;
  group: QueryGroup;
  sentence: string;
  description: string;
  params: ParamSpec[];
  run: (v: Values, ctx: Ctx) => Promise<QueryResult>;
};

// ── Celle ──────────────────────────────────────────────────────────────────

const txt = (v: string, href?: string, hint?: string): Cell => ({ t: "text", v, href, hint });
const eur = (v: number): Cell => ({ t: "money", v });
const int = (v: number): Cell => ({ t: "int", v });
const pct = (v: number | null): Cell => ({ t: "pct", v });
const day = (v: string): Cell => ({ t: "date", v });

const subHref = (s: { id: string }) => `/abbonamenti/${s.id}`;
const clientHref = (s: { clientId: string }) => `/clienti/${s.clientId}`;
const yesNo = (b: boolean) => (b ? "Sì" : "No");

function itemName(it: PItem): string {
  const base = serviceLabel({ quantity: it.quantity, service: { name: it.serviceName } });
  return it.endClientName ? `${base} — ${it.endClientName}` : base;
}

function marginKpis(revenue: number, cost: number, warn: number, alert: number): Kpi[] {
  const margin = revenue - cost;
  const p = marginPercent(revenue, margin);
  const tone = margin < 0 || (p !== null && p < alert) ? "bad" : p !== null && p < warn ? "warn" : "good";
  return [
    { label: "Ricavo annuo (netto)", value: eur(revenue) },
    { label: "Costi annui ripartiti", value: eur(cost) },
    { label: "Margine annuo", value: eur(margin), tone },
    { label: "Margine %", value: pct(p), tone },
  ];
}

function marginTone(revenue: number, margin: number, warn: number, alert: number) {
  const p = marginPercent(revenue, margin);
  if (margin < 0 || (p !== null && p < alert)) return "bad" as const;
  if (p !== null && p < warn) return "warn" as const;
  return undefined;
}

const NOTE_ANNUAL =
  "Base annua: ricavi e costi in corso riportati a 12 mesi. Prezzi netti (IVA esclusa), commissione di servizio esclusa. Abbonamenti non annullati, come i margini della Dashboard.";

// ── Parametri ricorrenti ───────────────────────────────────────────────────

const CAT_WORDS: Record<string, string> = {
  HOSTING: "hosting",
  DOMINIO: "domini",
  SSL: "SSL",
  EMAIL: "email",
  CLOUD: "cloud",
  PRIVACY: "privacy",
  ALTRO: "servizi «Altro»",
};

function catParam(allLabel: string | null, def = "HOSTING"): ParamSpec {
  return {
    key: "categoria",
    label: "Categoria",
    default: def,
    options: [
      ...(allLabel ? [{ value: ALL, label: allLabel }] : []),
      ...CATEGORIES.map((c) => ({ value: c, label: CAT_WORDS[c] })),
    ],
  };
}

const catName = (c: string) => (c === ALL ? "tutti i servizi" : CAT_WORDS[c] ?? c);
const catLabel = (c: string) =>
  c === NO_CAT ? "Senza categoria" : SERVICE_TYPE_LABELS[c as keyof typeof SERVICE_TYPE_LABELS] ?? c;

const MONTHS_PARAM: ParamSpec = {
  key: "mesi",
  label: "Orizzonte",
  default: "6",
  options: [
    { value: "1", label: "1 mese" },
    { value: "3", label: "3 mesi" },
    { value: "6", label: "6 mesi" },
    { value: "12", label: "12 mesi" },
  ],
};

const PERIODS = {
  "mese-corrente": "questo mese",
  "mese-scorso": "il mese scorso",
  "anno-corrente": "quest'anno",
  "anno-scorso": "l'anno scorso",
  "ultimi-12": "negli ultimi 12 mesi",
} as const;

const PERIOD_PARAM: ParamSpec = {
  key: "periodo",
  label: "Periodo",
  default: "anno-corrente",
  options: Object.entries(PERIODS).map(([value, label]) => ({ value, label })),
};

/** Intervallo [from, to) in Europe/Rome per un periodo. */
function periodRange(key: string, today: string): { from: Date; to: Date; fromYm: string; months: number } {
  const ym = today.slice(0, 7);
  const y = Number(today.slice(0, 4));
  const ymd = (s: string) => romeDayStart(s);
  switch (key) {
    case "mese-corrente":
      return { from: ymd(`${ym}-01`), to: ymd(addMonthsYmd(`${ym}-01`, 1)), fromYm: ym, months: 1 };
    case "mese-scorso": {
      const start = addMonthsYmd(`${ym}-01`, -1);
      return { from: ymd(start), to: ymd(`${ym}-01`), fromYm: start.slice(0, 7), months: 1 };
    }
    case "anno-scorso":
      return { from: ymd(`${y - 1}-01-01`), to: ymd(`${y}-01-01`), fromYm: `${y - 1}-01`, months: 12 };
    case "ultimi-12": {
      const start = addMonthsYmd(`${ym}-01`, -11);
      return { from: ymd(start), to: ymd(addMonthsYmd(`${ym}-01`, 1)), fromYm: start.slice(0, 7), months: 12 };
    }
    default:
      return { from: ymd(`${y}-01-01`), to: ymd(`${y + 1}-01-01`), fromYm: `${y}-01`, months: 12 };
  }
}

async function clientOptions(): Promise<ParamOption[]> {
  const clients = await prisma.client.findMany({
    select: { id: true, name: true, ragioneSociale: true },
  });
  return clients
    .map((c) => ({ value: c.id, label: clientDisplayName(c) }))
    .sort((a, b) => a.label.localeCompare(b.label, "it"));
}

// ── Sezioni comuni ─────────────────────────────────────────────────────────

/** Note sui costi della categoria non richiamati / senza categoria. */
function costNotes(p: Awaited<ReturnType<typeof loadPortfolio>>, cat: string, subsWithCat: PSub[]): string[] {
  const notes: string[] = [];
  const unassigned = p.costs
    .filter((c) => !c.general && inCat(c.category, cat) && c.unassignedCents > 0)
    .reduce((s, c) => s + c.unassignedCents, 0);
  if (unassigned > 0) {
    notes.push(
      `${formatEur(unassigned)}/anno di costi ${cat === ALL ? "" : `${catName(cat)} `}non sono richiamati in nessun abbonamento e qui non pesano: collegali agli abbonamenti per un margine reale.`,
    );
  }
  if (cat !== ALL) {
    const uncategorized = new Set(
      subsWithCat.flatMap((s) => s.allocations.filter((a) => a.category === NO_CAT).map((a) => a.costName)),
    );
    if (uncategorized.size > 0) {
      notes.push(
        `Costi senza categoria richiamati in questi abbonamenti, quindi esclusi: ${[...uncategorized].join(", ")}. Assegna una categoria per includerli.`,
      );
    }
  }
  if (cat === ALL) {
    const general = p.costs.filter((c) => c.general).reduce((s, c) => s + c.annualCents, 0);
    if (general > 0) notes.push(`Costi generali esclusi (non legati agli abbonamenti): ${formatEur(general)}/anno.`);
  }
  return notes;
}

/** Tabella per mese di un elenco di rinnovi: n, netto, IVA, lordo. */
function renewalsByMonth(events: RenewalEvent[], months: string[]): Section {
  const rows = months.map((ym) => {
    const ev = events.filter((e) => e.ymd.startsWith(ym));
    const net = ev.reduce((s, e) => s + e.netCents, 0);
    const vat = ev.reduce((s, e) => s + addVatToNet(e.netCents).vatCents, 0);
    return { cells: [txt(monthLabel(ym, true)), int(ev.length), eur(net), eur(vat), eur(net + vat)], tone: ev.length ? undefined : ("muted" as const) };
  });
  const net = events.reduce((s, e) => s + e.netCents, 0);
  const vat = events.reduce((s, e) => s + addVatToNet(e.netCents).vatCents, 0);
  return {
    title: "Per mese",
    columns: [
      { label: "Mese" },
      { label: "Rinnovi", align: "right" },
      { label: "Netto", align: "right" },
      { label: "IVA 22%", align: "right" },
      { label: "Lordo", align: "right" },
    ],
    rows,
    total: [txt("Totale"), int(events.length), eur(net), eur(vat), eur(net + vat)],
  };
}

function renewalsDetail(events: RenewalEvent[]): Section {
  return {
    title: "Dettaglio",
    columns: [
      { label: "Scadenza" },
      { label: "Cliente" },
      { label: "Servizio" },
      { label: "Metodo" },
      { label: "Rinnovo auto" },
      { label: "Netto", align: "right" },
    ],
    rows: events.map((e) => ({
      cells: [
        day(e.ymd),
        txt(e.sub.clientName, subHref(e.sub)),
        txt(itemName(e.item), undefined, e.index > 0 ? `${e.index + 1}° rinnovo da oggi` : undefined),
        txt(PREFERRED_METHOD_LABELS[e.sub.preferredPaymentMethod]),
        txt(yesNo(e.item.autoChargeEnabled)),
        eur(e.netCents),
      ],
    })),
    empty: "Nessun rinnovo nel periodo.",
  };
}

function renewalKpis(events: RenewalEvent[]): Kpi[] {
  const net = events.reduce((s, e) => s + e.netCents, 0);
  const vat = events.reduce((s, e) => s + addVatToNet(e.netCents).vatCents, 0);
  return [
    { label: "Rinnovi", value: int(events.length) },
    { label: "Netto da fatturare", value: eur(net) },
    { label: "IVA 22%", value: eur(vat) },
    { label: "Lordo", value: eur(net + vat) },
  ];
}

function overdueCount(p: Awaited<ReturnType<typeof loadPortfolio>>, today: string, cat: string): number {
  return p.subs.reduce(
    (n, s) => n + s.items.filter((it) => isRenewing(s, it) && inCat(it.type, cat) && it.endYmd < today).length,
    0,
  );
}

function paymentsSummary(rows: PaymentRow[]) {
  return rows.reduce(
    (t, r) => ({
      taxable: t.taxable + r.taxableCents,
      vat: t.vat + r.vatCents,
      fee: t.fee + r.feeCents,
      refunded: t.refunded + r.refundedCents,
    }),
    { taxable: 0, vat: 0, fee: 0, refunded: 0 },
  );
}

// ──────────────────────────────────────────────────────────────────────────
// LE DOMANDE
// ──────────────────────────────────────────────────────────────────────────

const QUERIES: QueryDef[] = [
  // ── MARGINI ──────────────────────────────────────────────────────────────
  {
    id: "margine-categoria",
    group: "margini",
    sentence: "Quanto margine ho su {categoria}?",
    description: "Ricavi, costi ripartiti e margine su base annua, cliente per cliente.",
    params: [catParam("tutto")],
    async run(v) {
      const cat = v.categoria;
      const [p, settings] = await Promise.all([loadPortfolio(), getDashboardSettings()]);
      const { marginWarnPercent: warn, marginAlertPercent: alert } = settings;
      type Agg = { clientId: string; name: string; services: Set<string>; revenue: number; cost: number };
      const byClient = new Map<string, Agg>();
      const subsWithCat: PSub[] = [];
      for (const s of p.subs) {
        const m = subCategoryMargin(s, cat);
        if (m.revenueCents === 0 && m.costCents === 0) continue;
        if (m.items.length) subsWithCat.push(s);
        const a = byClient.get(s.clientId) ?? { clientId: s.clientId, name: s.clientName, services: new Set(), revenue: 0, cost: 0 };
        m.items.forEach((it) => a.services.add(it.serviceName));
        a.revenue += m.revenueCents;
        a.cost += m.costCents;
        byClient.set(s.clientId, a);
      }
      const list = [...byClient.values()].sort((a, b) => b.revenue - a.revenue);
      const revenue = list.reduce((s, a) => s + a.revenue, 0);
      const cost = list.reduce((s, a) => s + a.cost, 0);
      const noCost = list.filter((a) => a.revenue > 0 && a.cost === 0).length;
      const notes = [NOTE_ANNUAL, ...costNotes(p, cat, subsWithCat)];
      if (noCost > 0) {
        notes.push(
          `${noCost} ${noCost === 1 ? "cliente non ha" : "clienti non hanno"} costi ${cat === ALL ? "" : `${catName(cat)} `}collegati: ${noCost === 1 ? "il suo margine risulta" : "il loro margine risulta"} 100%.`,
        );
      }
      return {
        kpis: marginKpis(revenue, cost, warn, alert),
        sections: [
          {
            title: "Per cliente",
            columns: [
              { label: "Cliente" },
              { label: "Servizi" },
              { label: "Ricavo annuo", align: "right" },
              { label: "Costi annui", align: "right" },
              { label: "Margine", align: "right" },
              { label: "Margine %", align: "right" },
            ],
            rows: list.map((a) => ({
              cells: [
                txt(a.name, clientHref(a)),
                txt([...a.services].join(", ") || "—"),
                eur(a.revenue),
                eur(a.cost),
                eur(a.revenue - a.cost),
                pct(marginPercent(a.revenue, a.revenue - a.cost)),
              ],
              tone: marginTone(a.revenue, a.revenue - a.cost, warn, alert),
            })),
            total: [txt("Totale"), txt(""), eur(revenue), eur(cost), eur(revenue - cost), pct(marginPercent(revenue, revenue - cost))],
            empty: `Nessun abbonamento con ${catName(cat)}.`,
          },
        ],
        notes,
      };
    },
  },
  {
    id: "margine-per-categoria",
    group: "margini",
    sentence: "Qual è il margine di ogni categoria di servizi?",
    description: "Confronto tra hosting, domini, SSL, email… su base annua.",
    params: [],
    async run() {
      const [p, settings] = await Promise.all([loadPortfolio(), getDashboardSettings()]);
      const { marginWarnPercent: warn, marginAlertPercent: alert } = settings;
      const rows: Section["rows"] = [];
      const chartData: { label: string; values: number[] }[] = [];
      let revenue = 0;
      let cost = 0;
      for (const c of CATEGORIES) {
        let r = 0;
        let k = 0;
        for (const s of p.subs) {
          const m = subCategoryMargin(s, c);
          r += m.revenueCents;
          k += m.costCents;
        }
        if (r === 0 && k === 0) continue;
        revenue += r;
        cost += k;
        rows.push({
          cells: [txt(catLabel(c)), eur(r), eur(k), eur(r - k), pct(marginPercent(r, r - k))],
          tone: marginTone(r, r - k, warn, alert),
        });
        chartData.push({ label: catLabel(c), values: [r, k] });
      }
      const uncategorized = p.subs.reduce(
        (s, sub) => s + sub.allocations.filter((a) => a.category === NO_CAT).reduce((t, a) => t + a.annualShareCents, 0),
        0,
      );
      if (uncategorized > 0) {
        cost += uncategorized;
        rows.push({ cells: [txt("Costi senza categoria"), eur(0), eur(uncategorized), eur(-uncategorized), pct(null)], tone: "warn" });
      }
      return {
        kpis: marginKpis(revenue, cost, warn, alert),
        chart: {
          title: "Ricavi e costi annui per categoria",
          data: chartData,
          series: [
            { label: "Ricavi", color: "#2b7fff" },
            { label: "Costi", color: "#8b5cf6" },
          ],
        },
        sections: [
          {
            columns: [
              { label: "Categoria" },
              { label: "Ricavo annuo", align: "right" },
              { label: "Costi annui", align: "right" },
              { label: "Margine", align: "right" },
              { label: "Margine %", align: "right" },
            ],
            rows,
            total: [txt("Totale"), eur(revenue), eur(cost), eur(revenue - cost), pct(marginPercent(revenue, revenue - cost))],
            empty: "Nessun dato.",
          },
        ],
        notes: [
          NOTE_ANNUAL,
          "Un costo pesa sulla categoria impostata nel costo (es. un hosting Hostinger su Hosting), anche se l'abbonamento contiene altri servizi.",
          ...costNotes(p, ALL, []),
        ],
      };
    },
  },
  {
    id: "abbonamenti-meno-redditizi",
    group: "margini",
    sentence: "Quali abbonamenti rendono meno su {categoria}?",
    description: "Abbonamenti ordinati dal margine % più basso, con le soglie della Dashboard.",
    params: [catParam("tutto", ALL)],
    async run(v) {
      const cat = v.categoria;
      const [p, settings] = await Promise.all([loadPortfolio(), getDashboardSettings()]);
      const { marginWarnPercent: warn, marginAlertPercent: alert } = settings;
      const list = p.subs
        .map((s) => ({ s, m: subCategoryMargin(s, cat) }))
        .filter(({ m }) => m.revenueCents > 0 || m.costCents > 0)
        .map(({ s, m }) => ({ s, m, p: marginPercent(m.revenueCents, m.marginCents) ?? -Infinity }))
        .sort((a, b) => a.p - b.p || a.m.marginCents - b.m.marginCents);
      const below = list.filter((x) => marginTone(x.m.revenueCents, x.m.marginCents, warn, alert)).length;
      return {
        kpis: [
          { label: "Abbonamenti", value: int(list.length) },
          { label: `Sotto il ${warn}%`, value: int(below), tone: below ? "warn" : "good" },
          { label: "In perdita", value: int(list.filter((x) => x.m.marginCents < 0).length), tone: list.some((x) => x.m.marginCents < 0) ? "bad" : "good" },
        ],
        sections: [
          {
            columns: [
              { label: "Abbonamento" },
              { label: "Servizi" },
              { label: "Ricavo annuo", align: "right" },
              { label: "Costi annui", align: "right" },
              { label: "Margine", align: "right" },
              { label: "Margine %", align: "right" },
            ],
            rows: list.map(({ s, m }) => ({
              cells: [
                txt(s.clientName, subHref(s)),
                txt([...new Set(m.items.map((it) => it.serviceName))].join(", ") || "—"),
                eur(m.revenueCents),
                eur(m.costCents),
                eur(m.marginCents),
                pct(marginPercent(m.revenueCents, m.marginCents)),
              ],
              tone: marginTone(m.revenueCents, m.marginCents, warn, alert),
            })),
            empty: "Nessun abbonamento.",
          },
        ],
        notes: [
          NOTE_ANNUAL,
          `Giallo sotto il ${warn}%, rosso sotto il ${alert}% o in perdita (soglie della Dashboard).`,
        ],
      };
    },
  },
  {
    id: "ripartizione-costo",
    group: "margini",
    sentence: "Come si divide il costo {costo}?",
    description: "Quota annua del costo su ogni abbonamento che lo richiama.",
    params: [
      {
        key: "costo",
        label: "Costo",
        default: "",
        searchable: true,
        async options() {
          const costs = await prisma.cost.findMany({
            where: { active: true },
            select: { id: true, name: true, supplier: true },
            orderBy: { name: "asc" },
          });
          return costs.map((c) => ({ value: c.id, label: c.supplier ? `${c.name} · ${c.supplier}` : c.name }));
        },
      },
    ],
    async run(v) {
      if (!v.costo) return { kpis: [], sections: [], notes: [], prompt: "Scegli un costo." };
      const p = await loadPortfolio();
      const cost = p.costs.find((c) => c.id === v.costo);
      if (!cost) return { kpis: [], sections: [], notes: [], prompt: "Costo non trovato o dismesso." };
      const cat = cost.category === NO_CAT ? ALL : cost.category;
      const linked = p.subs
        .map((s) => ({ s, a: s.allocations.find((a) => a.costId === cost.id) }))
        .filter((x): x is { s: PSub; a: NonNullable<typeof x.a> } => !!x.a);
      const notes: string[] = [
        "Importi annui al netto dell'IVA detraibile. Il costo si divide per unità tra gli abbonamenti che lo richiamano (salvo quote fissate).",
      ];
      if (cost.general) notes.push("È un costo generale: non si richiama negli abbonamenti e pesa solo sul margine complessivo.");
      notes.push(
        cost.category === NO_CAT
          ? "Il costo non ha categoria: il ricavo confrontato è quello dell'intero abbonamento."
          : `Il ricavo confrontato è quello dei servizi ${catName(cost.category)} dell'abbonamento.`,
      );
      return {
        kpis: [
          { label: "Costo annuo netto", value: eur(cost.annualCents) },
          { label: "Unità che lo usano", value: int(cost.units) },
          { label: "Quota per unità", value: eur(cost.units ? Math.round(cost.annualCents / cost.units) : 0) },
          { label: "Non ripartito", value: eur(cost.unassignedCents), tone: cost.unassignedCents > 0 ? "warn" : "good" },
        ],
        sections: [
          {
            columns: [
              { label: "Abbonamento" },
              { label: "Unità", align: "right" },
              { label: "Quota", align: "right" },
              { label: "Costo annuo", align: "right" },
              { label: "Ricavo annuo", align: "right" },
              { label: "Margine", align: "right" },
            ],
            rows: linked.map(({ s, a }) => {
              const revenue = subCategoryMargin(s, cat).revenueCents;
              return {
                cells: [
                  txt(s.clientName, subHref(s)),
                  int(a.quantity),
                  pct(a.percent),
                  eur(a.annualShareCents),
                  eur(revenue),
                  eur(revenue - a.annualShareCents),
                ],
                tone: revenue - a.annualShareCents < 0 ? ("bad" as const) : undefined,
              };
            }),
            empty: "Il costo non è richiamato in nessun abbonamento.",
          },
        ],
        notes,
      };
    },
  },
  {
    id: "abbonamenti-senza-costi",
    group: "margini",
    sentence: "Quali abbonamenti con {categoria} non hanno costi collegati?",
    description: "Abbonamenti il cui margine risulta 100% perché manca il costo.",
    params: [catParam("qualsiasi servizio")],
    async run(v) {
      const cat = v.categoria;
      const p = await loadPortfolio();
      const list = p.subs
        .map((s) => ({ s, m: subCategoryMargin(s, cat) }))
        .filter(({ m }) => m.items.length > 0 && m.allocs.length === 0)
        .sort((a, b) => b.m.revenueCents - a.m.revenueCents);
      const revenue = list.reduce((s, x) => s + x.m.revenueCents, 0);
      return {
        kpis: [
          { label: "Abbonamenti", value: int(list.length), tone: list.length ? "warn" : "good" },
          { label: "Ricavo annuo coinvolto", value: eur(revenue) },
        ],
        sections: [
          {
            columns: [{ label: "Abbonamento" }, { label: "Servizi" }, { label: "Ricavo annuo", align: "right" }],
            rows: list.map(({ s, m }) => ({
              cells: [txt(s.clientName, subHref(s)), txt(m.items.map(itemName).join(", ")), eur(m.revenueCents)],
            })),
            empty: "Tutti gli abbonamenti hanno almeno un costo collegato.",
          },
        ],
        notes: [
          cat === ALL
            ? "Abbonamenti senza alcun costo richiamato."
            : `Abbonamenti con ${catName(cat)} senza un costo di categoria ${catLabel(cat)} richiamato.`,
          "Collega i costi dall'abbonamento o da Amministrazione → Costi.",
        ],
      };
    },
  },

  // ── FATTURAZIONE E SCADENZE ──────────────────────────────────────────────
  {
    id: "quando-fatturo",
    group: "fatturazione",
    sentence: "Quando fatturo {categoria} nei prossimi {mesi}?",
    description: "Rinnovi in arrivo mese per mese, con netto, IVA e lordo.",
    params: [catParam("tutti i servizi"), MONTHS_PARAM],
    async run(v, { today }) {
      const cat = v.categoria;
      const months = Number(v.mesi);
      const to = addMonthsYmd(today, months);
      const p = await loadPortfolio();
      const events = projectRenewals(p, today, to, cat);
      const monthList = monthRange(today.slice(0, 7), months + 1).filter((ym) => ym <= to.slice(0, 7));
      const byMonth = renewalsByMonth(events, monthList);
      const overdue = overdueCount(p, today, cat);
      const notes = [
        "Ogni rinnovo cade alla scadenza della riga; i successivi seguono il periodo della riga, con gli aumenti previsti, supponendo che i precedenti vengano pagati.",
        "IVA al 22% sul netto; commissione di servizio (solo carta) esclusa. Esclusi gli abbonamenti in attesa del primo pagamento e le righe cessate o sospese.",
      ];
      if (overdue > 0) notes.push(`${overdue} rinnovi già scaduti e non pagati non sono inclusi: vedi «Chi è in ritardo con i pagamenti?».`);
      return {
        kpis: renewalKpis(events),
        chart: {
          title: "Netto da fatturare per mese",
          data: monthList.map((ym) => ({
            label: monthLabel(ym),
            values: [events.filter((e) => e.ymd.startsWith(ym)).reduce((s, e) => s + e.netCents, 0)],
          })),
          series: [{ label: "Netto", color: "#2b7fff" }],
        },
        sections: [byMonth, renewalsDetail(events)],
        notes,
      };
    },
  },
  {
    id: "incasso-previsto-mese",
    group: "fatturazione",
    sentence: "Quanto incasso è previsto a {mese}?",
    description: "Rinnovi del mese divisi per metodo di pagamento preferito.",
    params: [
      {
        key: "mese",
        label: "Mese",
        default: "",
        options: [],
      },
    ],
    async run(v, { today }) {
      const ym = v.mese || today.slice(0, 7);
      const start = `${ym}-01`;
      const from = start < today ? today : start;
      const end = addMonthsYmd(start, 1);
      const last = new Date(Date.parse(`${end}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
      const p = await loadPortfolio();
      const events = projectRenewals(p, from, last);
      const methods = ["CARTA", "BONIFICO", "CONTANTI"] as const;
      const rows = methods.map((m) => {
        const ev = events.filter((e) => e.sub.preferredPaymentMethod === m);
        const net = ev.reduce((s, e) => s + e.netCents, 0);
        const vat = ev.reduce((s, e) => s + addVatToNet(e.netCents).vatCents, 0);
        const auto = ev.filter((e) => e.item.autoChargeEnabled).length;
        return {
          cells: [txt(PREFERRED_METHOD_LABELS[m]), int(ev.length), int(auto), eur(net), eur(vat), eur(net + vat)],
          tone: ev.length ? undefined : ("muted" as const),
        };
      });
      const k = renewalKpis(events);
      const notes = [
        "Previsione dai rinnovi in scadenza nel mese (aumenti inclusi). IVA al 22%; commissione di servizio (solo carta) esclusa.",
      ];
      if (from !== start) notes.push(`Mese in corso: conteggiati solo i rinnovi da oggi (${from.split("-").reverse().join("/")}) in poi; quelli già scaduti sono in «Chi è in ritardo».`);
      return {
        kpis: k,
        sections: [
          {
            title: "Per metodo di pagamento preferito",
            columns: [
              { label: "Metodo" },
              { label: "Rinnovi", align: "right" },
              { label: "Di cui automatici", align: "right" },
              { label: "Netto", align: "right" },
              { label: "IVA 22%", align: "right" },
              { label: "Lordo", align: "right" },
            ],
            rows,
          },
          renewalsDetail(events),
        ],
        notes,
      };
    },
  },
  {
    id: "scadenze-senza-rinnovo-automatico",
    group: "fatturazione",
    sentence: "Quali scadenze dei prossimi {giorni} non hanno il rinnovo automatico?",
    description: "L'elenco dei rinnovi da sollecitare o incassare a mano.",
    params: [
      {
        key: "giorni",
        label: "Giorni",
        default: "30",
        options: [
          { value: "7", label: "7 giorni" },
          { value: "15", label: "15 giorni" },
          { value: "30", label: "30 giorni" },
          { value: "60", label: "60 giorni" },
        ],
      },
    ],
    async run(v, { today }) {
      const days = Number(v.giorni);
      const to = new Date(Date.parse(`${today}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
      const p = await loadPortfolio();
      const list = p.subs
        .flatMap((s) => s.items.map((it) => ({ s, it })))
        .filter(({ s, it }) => isRenewing(s, it) && !it.autoChargeEnabled && it.endYmd >= today && it.endYmd <= to)
        .sort((a, b) => a.it.endYmd.localeCompare(b.it.endYmd));
      const net = list.reduce((t, x) => t + nextRenewalNetCents(x.it), 0);
      return {
        kpis: [
          { label: "Scadenze", value: int(list.length) },
          { label: "Netto da incassare", value: eur(net) },
          { label: "Lordo (IVA 22%)", value: eur(addVatToNet(net).grossCents) },
        ],
        sections: [
          {
            columns: [
              { label: "Scadenza" },
              { label: "Tra", align: "right" },
              { label: "Cliente" },
              { label: "Servizio" },
              { label: "Metodo" },
              { label: "Netto rinnovo", align: "right" },
            ],
            rows: list.map(({ s, it }) => {
              const left = daysBetween(today, it.endYmd);
              return {
                cells: [
                  day(it.endYmd),
                  txt(left === 0 ? "oggi" : `${left} gg`),
                  txt(s.clientName, subHref(s)),
                  txt(itemName(it)),
                  txt(PREFERRED_METHOD_LABELS[s.preferredPaymentMethod]),
                  eur(nextRenewalNetCents(it)),
                ],
                tone: left <= 7 ? ("warn" as const) : undefined,
              };
            }),
            empty: "Tutte le scadenze del periodo hanno il rinnovo automatico.",
          },
        ],
        notes: ["Righe attive senza addebito automatico con scadenza nel periodo. Importo del prossimo rinnovo, aumenti inclusi."],
      };
    },
  },
  {
    id: "rinnovi-con-aumento",
    group: "fatturazione",
    sentence: "Quali rinnovi dei prossimi {mesi} hanno un aumento?",
    description: "Prezzo prima e dopo il rinnovo, per le righe con aumento %.",
    params: [MONTHS_PARAM],
    async run(v, { today }) {
      const to = addMonthsYmd(today, Number(v.mesi));
      const p = await loadPortfolio();
      const events = projectRenewals(p, today, to).filter((e) => e.unitCents > e.prevUnitCents);
      const diff = events.reduce((s, e) => s + (e.unitCents - e.prevUnitCents) * e.item.quantity, 0);
      return {
        kpis: [
          { label: "Rinnovi con aumento", value: int(events.length) },
          { label: "Maggior incasso netto", value: eur(diff), tone: "good" },
        ],
        sections: [
          {
            columns: [
              { label: "Scadenza" },
              { label: "Cliente" },
              { label: "Servizio" },
              { label: "Aumento" },
              { label: "Prima", align: "right" },
              { label: "Dopo", align: "right" },
              { label: "Differenza", align: "right" },
            ],
            rows: events.map((e) => ({
              cells: [
                day(e.ymd),
                txt(e.sub.clientName, subHref(e.sub)),
                txt(itemName(e.item)),
                txt(
                  `+${effectiveIncreasePercent(e.item)}% ${e.item.renewalIncreaseMode === "ONCE" ? "una volta (poi bloccato)" : "a ogni rinnovo"}`,
                ),
                eur(e.prevUnitCents * e.item.quantity),
                eur(e.unitCents * e.item.quantity),
                eur((e.unitCents - e.prevUnitCents) * e.item.quantity),
              ],
            })),
            empty: "Nessun rinnovo con aumento nel periodo.",
          },
        ],
        notes: ["Importi netti per riga (prezzo × quantità). L'aumento si paga già al rinnovo indicato."],
      };
    },
  },

  // ── INCASSI ──────────────────────────────────────────────────────────────
  {
    id: "ritardi-pagamento",
    group: "incassi",
    sentence: "Chi è in ritardo con i pagamenti?",
    description: "Rinnovi scaduti non pagati e primi pagamenti in attesa.",
    params: [],
    async run(_v, { today }) {
      const p = await loadPortfolio();
      const overdue = p.subs
        .flatMap((s) => s.items.map((it) => ({ s, it })))
        .filter(({ s, it }) => isRenewing(s, it) && it.endYmd < today)
        .sort((a, b) => a.it.endYmd.localeCompare(b.it.endYmd));
      const net = overdue.reduce((t, x) => t + nextRenewalNetCents(x.it), 0);
      const pending = p.subs
        .filter((s) => s.activationState === "PENDING_FIRST_PAYMENT")
        .map((s) => {
          const items = s.items.filter((it) => it.status !== "CESSATO");
          const sentYmd = s.firstPaymentLinkSentAt ? romeYmd(s.firstPaymentLinkSentAt) : null;
          return { s, items, sentYmd, net: items.reduce((t, it) => t + it.priceCents * it.quantity, 0) };
        })
        .sort((a, b) => (a.sentYmd ?? "9").localeCompare(b.sentYmd ?? "9"));
      const pendingNet = pending.reduce((t, x) => t + x.net, 0);
      return {
        kpis: [
          { label: "Rinnovi scaduti", value: int(overdue.length), tone: overdue.length ? "bad" : "good" },
          { label: "Netto scaduto", value: eur(net), tone: net ? "bad" : "good" },
          { label: "Primi pagamenti in attesa", value: int(pending.length), tone: pending.length ? "warn" : "good" },
          { label: "Netto in attesa", value: eur(pendingNet) },
        ],
        sections: [
          {
            title: "Rinnovi scaduti e non pagati",
            columns: [
              { label: "Scaduto il" },
              { label: "Ritardo", align: "right" },
              { label: "Cliente" },
              { label: "Servizio" },
              { label: "Rinnovo auto" },
              { label: "Netto", align: "right" },
              { label: "Lordo", align: "right" },
            ],
            rows: overdue.map(({ s, it }) => {
              const late = daysBetween(it.endYmd, today);
              const n = nextRenewalNetCents(it);
              return {
                cells: [
                  day(it.endYmd),
                  txt(`${late} gg`),
                  txt(s.clientName, subHref(s)),
                  txt(itemName(it)),
                  txt(it.autoChargeReconcileAt ? "Da riconciliare" : yesNo(it.autoChargeEnabled)),
                  eur(n),
                  eur(addVatToNet(n).grossCents),
                ],
                tone: late > 7 ? ("bad" as const) : ("warn" as const),
              };
            }),
            empty: "Nessun rinnovo scaduto. 🎉",
          },
          {
            title: "Primi pagamenti in attesa",
            columns: [
              { label: "Link inviato il" },
              { label: "Da", align: "right" },
              { label: "Cliente" },
              { label: "Servizi" },
              { label: "Netto", align: "right" },
            ],
            rows: pending.map(({ s, items, sentYmd, net: n }) => ({
              cells: [
                sentYmd ? day(sentYmd) : txt("link non inviato"),
                txt(sentYmd ? `${daysBetween(sentYmd, today)} gg` : "—"),
                txt(s.clientName, subHref(s)),
                txt(items.map(itemName).join(", ")),
                eur(n),
              ],
            })),
            empty: "Nessun abbonamento in attesa del primo pagamento.",
          },
        ],
        notes: [
          "Righe attive con scadenza passata e non ancora rinnovate (le righe sospese sono escluse). Importo del rinnovo con eventuali aumenti; lordo con IVA 22%, senza commissione.",
        ],
      };
    },
  },
  {
    id: "incassato-periodo",
    group: "incassi",
    sentence: "Quanto ho incassato da {categoria} {periodo}?",
    description: "Imponibile, IVA e commissioni incassati, mese per mese.",
    params: [catParam("tutti i servizi", ALL), PERIOD_PARAM],
    async run(v, { today }) {
      const cat = v.categoria;
      const range = periodRange(v.periodo, today);
      const rows = await loadPayments(range.from, range.to, cat);
      const months = monthRange(range.fromYm, range.months).filter((ym) => ym <= today.slice(0, 7));
      const t = paymentsSummary(rows);
      const allCats = cat === ALL;
      const monthRows = months.map((ym) => {
        const r = rows.filter((x) => x.paidYmd.startsWith(ym));
        const s = paymentsSummary(r);
        return {
          cells: [
            txt(monthLabel(ym, true)),
            int(r.length),
            eur(s.taxable),
            eur(s.vat),
            ...(allCats ? [eur(s.fee)] : []),
            eur(s.taxable + s.vat + s.fee),
            eur(s.refunded),
          ],
          tone: r.length ? undefined : ("muted" as const),
        };
      });
      const methodRows = (["STRIPE", "MANUALE"] as const).map((m) => {
        const r = rows.filter((x) => x.method === m);
        const s = paymentsSummary(r);
        return {
          cells: [txt(m === "STRIPE" ? "Stripe (carta)" : "Manuale (bonifico/contanti)"), int(r.length), eur(s.taxable), eur(s.taxable + s.vat + s.fee)],
        };
      });
      const feeCol = allCats ? [{ label: "Commissioni", align: "right" as const }] : [];
      return {
        kpis: [
          { label: "Imponibile incassato", value: eur(t.taxable) },
          { label: "IVA incassata", value: eur(t.vat) },
          ...(allCats ? [{ label: "Commissioni di servizio", value: eur(t.fee) }] : []),
          { label: "Rimborsato (lordo)", value: eur(t.refunded), tone: t.refunded ? ("warn" as const) : undefined },
        ],
        chart: {
          title: "Imponibile incassato per mese",
          data: months.map((ym) => ({
            label: monthLabel(ym),
            values: [rows.filter((x) => x.paidYmd.startsWith(ym)).reduce((s, x) => s + x.taxableCents, 0)],
          })),
          series: [{ label: "Imponibile", color: "#2b7fff" }],
        },
        sections: [
          {
            title: "Per mese",
            columns: [
              { label: "Mese" },
              { label: "Pagamenti", align: "right" },
              { label: "Imponibile", align: "right" },
              { label: "IVA", align: "right" },
              ...feeCol,
              { label: "Incassato", align: "right" },
              { label: "Rimborsato", align: "right" },
            ],
            rows: monthRows,
            total: [
              txt("Totale"),
              int(rows.length),
              eur(t.taxable),
              eur(t.vat),
              ...(allCats ? [eur(t.fee)] : []),
              eur(t.taxable + t.vat + t.fee),
              eur(t.refunded),
            ],
          },
          {
            title: "Per metodo",
            columns: [
              { label: "Metodo" },
              { label: "Pagamenti", align: "right" },
              { label: "Imponibile", align: "right" },
              { label: "Incassato", align: "right" },
            ],
            rows: methodRows,
          },
        ],
        notes: [
          "Pagamenti confermati per data d'incasso, al netto degli storni. Imponibile e IVA scorporati riga per riga come nelle ricevute.",
          ...(allCats ? [] : ["Con una categoria scelta la commissione di servizio non è attribuibile e resta esclusa."]),
        ],
      };
    },
  },
  {
    id: "storni-periodo",
    group: "incassi",
    sentence: "Quali storni ci sono sui pagamenti incassati {periodo}?",
    description: "Rimborsi e note di credito da emettere.",
    params: [PERIOD_PARAM],
    async run(v, { today }) {
      const range = periodRange(v.periodo, today);
      const rows = (await loadPayments(range.from, range.to)).filter((r) => r.refundedCents > 0);
      const total = rows.reduce((s, r) => s + r.refundedCents, 0);
      const toIssue = rows.filter((r) => r.invoiced && !r.creditNoteIssued).length;
      return {
        kpis: [
          { label: "Pagamenti stornati", value: int(rows.length) },
          { label: "Totale rimborsato (lordo)", value: eur(total) },
          { label: "Note di credito da emettere", value: int(toIssue), tone: toIssue ? "bad" : "good" },
        ],
        sections: [
          {
            columns: [
              { label: "Pagato il" },
              { label: "Cliente" },
              { label: "Servizi stornati" },
              { label: "Metodo" },
              { label: "Rimborsato", align: "right" },
              { label: "Nota di credito" },
            ],
            rows: rows.map((r) => ({
              cells: [
                day(r.paidYmd),
                txt(r.clientName, subHref({ id: r.subscriptionId })),
                txt(r.refundedServices.join(", ") || "solo commissione"),
                txt(r.method === "STRIPE" ? "Stripe" : "Manuale"),
                eur(r.refundedCents),
                txt(r.creditNoteIssued ? "Emessa" : r.invoiced ? "Da emettere" : "Non serve (non fatturato)"),
              ],
              tone: r.invoiced && !r.creditNoteIssued ? ("warn" as const) : undefined,
            })),
            empty: "Nessuno storno nel periodo.",
          },
        ],
        notes: ["Radar non registra la data dello storno: i pagamenti sono filtrati per data d'incasso. Importi lordi, commissione resa inclusa."],
      };
    },
  },

  // ── CLIENTI ──────────────────────────────────────────────────────────────
  {
    id: "valore-cliente",
    group: "clienti",
    sentence: "Quanto vale {cliente} in un anno?",
    description: "Ricavi, costi e margine del cliente, servizio per servizio.",
    params: [{ key: "cliente", label: "Cliente", default: "", searchable: true, options: clientOptions }],
    async run(v, { now }) {
      if (!v.cliente) return { kpis: [], sections: [], notes: [], prompt: "Scegli un cliente." };
      const [p, settings, payments] = await Promise.all([
        loadPortfolio(),
        getDashboardSettings(),
        loadPayments(new Date(now.getTime() - 365 * 86_400_000), now, ALL, v.cliente),
      ]);
      const subs = p.subs.filter((s) => s.clientId === v.cliente);
      const items = subs.flatMap((s) => s.items.filter((it) => it.status !== "CESSATO").map((it) => ({ s, it })));
      const allocs = subs.flatMap((s) => s.allocations.map((a) => ({ s, a })));
      const revenue = items.reduce((t, x) => t + x.it.annualRevenueCents, 0);
      const cost = allocs.reduce((t, x) => t + x.a.annualShareCents, 0);
      const collected = paymentsSummary(payments);
      const pendingSubs = subs.filter((s) => s.activationState === "PENDING_FIRST_PAYMENT").length;
      return {
        kpis: [
          ...marginKpis(revenue, cost, settings.marginWarnPercent, settings.marginAlertPercent),
          { label: "Incassato ultimi 12 mesi (imponibile)", value: eur(collected.taxable) },
        ],
        sections: [
          {
            title: "Servizi",
            columns: [
              { label: "Servizio" },
              { label: "Categoria" },
              { label: "Periodicità" },
              { label: "Scadenza" },
              { label: "Stato" },
              { label: "Ricavo annuo", align: "right" },
            ],
            rows: items.map(({ s, it }) => ({
              cells: [
                txt(itemName(it), subHref(s)),
                txt(catLabel(it.type)),
                txt(BILLING_PERIOD_LABELS[it.billingPeriod]),
                day(it.endYmd),
                txt(SUBSCRIPTION_STATUS_LABELS[it.status]),
                eur(it.annualRevenueCents),
              ],
              tone: s.activationState === "PENDING_FIRST_PAYMENT" ? ("muted" as const) : undefined,
            })),
            total: [txt("Totale"), txt(""), txt(""), txt(""), txt(""), eur(revenue)],
            empty: "Nessun servizio attivo.",
          },
          {
            title: "Costi richiamati",
            columns: [
              { label: "Costo" },
              { label: "Categoria" },
              { label: "Unità", align: "right" },
              { label: "Quota", align: "right" },
              { label: "Costo annuo", align: "right" },
            ],
            rows: allocs.map(({ a }) => ({
              cells: [
                txt(a.supplier ? `${a.costName} · ${a.supplier}` : a.costName, `/amministrazione/costi/${a.costId}`),
                txt(catLabel(a.category)),
                int(a.quantity),
                pct(a.percent),
                eur(a.annualShareCents),
              ],
            })),
            total: [txt("Totale"), txt(""), txt(""), txt(""), eur(cost)],
            empty: "Nessun costo collegato: il margine risulta 100%.",
          },
        ],
        notes: [
          NOTE_ANNUAL,
          ...(pendingSubs ? [`${pendingSubs} abbonamento/i in attesa del primo pagamento (righe in grigio) sono inclusi nel ricavo annuo.`] : []),
        ],
      };
    },
  },
  {
    id: "clienti-con-servizio",
    group: "clienti",
    sentence: "Quali clienti hanno {servizio}?",
    description: "Elenco dei clienti per categoria o per singolo servizio a listino.",
    params: [
      {
        key: "servizio",
        label: "Servizio",
        default: "cat:HOSTING",
        searchable: true,
        async options() {
          const services = await prisma.service.findMany({
            select: { id: true, name: true, type: true },
            orderBy: { name: "asc" },
          });
          return [
            ...CATEGORIES.map((c) => ({ value: `cat:${c}`, label: `un servizio ${catLabel(c)}`, group: "Categorie" })),
            ...services.map((s) => ({ value: `svc:${s.id}`, label: s.name, group: catLabel(s.type) })),
          ];
        },
      },
    ],
    async run(v) {
      const [kind, id] = v.servizio.split(":");
      const p = await loadPortfolio();
      const match = (it: PItem) => (kind === "cat" ? it.type === id : it.serviceId === id);
      const list = p.subs
        .flatMap((s) => s.items.filter((it) => it.status !== "CESSATO" && match(it)).map((it) => ({ s, it })))
        .sort((a, b) => a.s.clientName.localeCompare(b.s.clientName, "it") || a.it.endYmd.localeCompare(b.it.endYmd));
      const clients = new Set(list.map((x) => x.s.clientId)).size;
      const revenue = list.reduce((t, x) => t + x.it.annualRevenueCents, 0);
      return {
        kpis: [
          { label: "Clienti", value: int(clients) },
          { label: "Servizi", value: int(list.length) },
          { label: "Ricavo annuo (netto)", value: eur(revenue) },
        ],
        sections: [
          {
            columns: [
              { label: "Cliente" },
              { label: "Servizio" },
              { label: "Scadenza" },
              { label: "Stato" },
              { label: "Rinnovo auto" },
              { label: "Ricavo annuo", align: "right" },
            ],
            rows: list.map(({ s, it }) => ({
              cells: [
                txt(s.clientName, clientHref(s)),
                txt(itemName(it), subHref(s)),
                day(it.endYmd),
                txt(s.activationState === "PENDING_FIRST_PAYMENT" ? "In attesa di pagamento" : SUBSCRIPTION_STATUS_LABELS[it.status]),
                txt(yesNo(it.autoChargeEnabled)),
                eur(it.annualRevenueCents),
              ],
              tone: it.status === "SCADUTO" ? ("bad" as const) : it.status === "SOSPESO" ? ("muted" as const) : undefined,
            })),
            empty: "Nessun cliente con questo servizio.",
          },
        ],
        notes: ["Righe non cessate di abbonamenti non annullati."],
      };
    },
  },
  {
    id: "clienti-per-metodo",
    group: "clienti",
    sentence: "Quali clienti pagano con {metodo}?",
    description: "Abbonamenti per metodo di pagamento preferito.",
    params: [
      {
        key: "metodo",
        label: "Metodo",
        default: "BONIFICO",
        options: [
          { value: "CARTA", label: "carta" },
          { value: "BONIFICO", label: "bonifico" },
          { value: "CONTANTI", label: "contanti" },
        ],
      },
    ],
    async run(v, { today }) {
      const p = await loadPortfolio();
      const list = p.subs
        .filter((s) => s.preferredPaymentMethod === v.metodo)
        .map((s) => {
          const items = s.items.filter((it) => it.status !== "CESSATO");
          const next = items.map((it) => it.endYmd).filter((d) => d >= today).sort()[0] ?? null;
          return {
            s,
            items,
            next,
            revenue: items.reduce((t, it) => t + it.annualRevenueCents, 0),
            auto: items.filter((it) => it.autoChargeEnabled).length,
          };
        })
        .filter((x) => x.items.length > 0)
        .sort((a, b) => a.s.clientName.localeCompare(b.s.clientName, "it"));
      return {
        kpis: [
          { label: "Clienti", value: int(new Set(list.map((x) => x.s.clientId)).size) },
          { label: "Abbonamenti", value: int(list.length) },
          { label: "Ricavo annuo (netto)", value: eur(list.reduce((t, x) => t + x.revenue, 0)) },
        ],
        sections: [
          {
            columns: [
              { label: "Cliente" },
              { label: "Servizi" },
              { label: "Prossima scadenza" },
              { label: "Rinnovi auto", align: "right" },
              { label: "Ricavo annuo", align: "right" },
            ],
            rows: list.map((x) => ({
              cells: [
                txt(x.s.clientName, subHref(x.s)),
                txt(x.items.map(itemName).join(", ")),
                x.next ? day(x.next) : txt("—"),
                int(x.auto),
                eur(x.revenue),
              ],
            })),
            empty: "Nessun abbonamento con questo metodo.",
          },
        ],
        notes: ["Metodo di pagamento preferito impostato sull'abbonamento. Abbonamenti non annullati con almeno una riga non cessata."],
      };
    },
  },
];

// ── Accesso al registro ────────────────────────────────────────────────────

/** Opzioni del mese (incasso previsto): mese corrente + 11. */
function monthOptions(today: string): ParamOption[] {
  return monthRange(today.slice(0, 7), 12).map((ym) => ({ value: ym, label: monthLabel(ym, true) }));
}

export function listQueries(): { id: string; group: QueryGroup; sentence: string; description: string }[] {
  return QUERIES.map(({ id, group, sentence, description }) => ({ id, group, sentence, description }));
}

export function hasQuery(id: string): boolean {
  return QUERIES.some((q) => q.id === id);
}

/**
 * Metadati della domanda con le opzioni risolte e i valori scelti (validati:
 * un valore non in elenco torna al default).
 */
export async function resolveQuery(
  id: string,
  search: Record<string, string | string[] | undefined>,
  now: Date,
): Promise<{ meta: QueryMeta; values: Values; run: () => Promise<QueryResult> } | null> {
  const def = QUERIES.find((q) => q.id === id);
  if (!def) return null;
  const today = romeYmd(now);
  const params = await Promise.all(
    def.params.map(async (ps) => {
      let options = typeof ps.options === "function" ? await ps.options() : ps.options;
      let fallback = ps.default;
      if (def.id === "incasso-previsto-mese" && ps.key === "mese") {
        options = monthOptions(today);
        fallback = today.slice(0, 7);
      }
      const raw = search[ps.key];
      const value = typeof raw === "string" && options.some((o) => o.value === raw) ? raw : fallback;
      return { meta: { key: ps.key, label: ps.label, options, searchable: ps.searchable }, value };
    }),
  );
  const values = Object.fromEntries(params.map((x) => [x.meta.key, x.value]));
  return {
    meta: {
      id: def.id,
      group: def.group,
      sentence: def.sentence,
      description: def.description,
      params: params.map((x) => x.meta),
    },
    values,
    run: () => def.run(values, { now, today }),
  };
}

