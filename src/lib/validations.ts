import { z } from "zod";
import { PREFERRED_METHODS } from "@/lib/preferred-payment";
import { MAX_SERVICE_FEE_BPS, MIN_SERVICE_FEE_BPS } from "@/lib/service-fee";

/**
 * Schemi di validazione condivisi tra API routes e form client.
 *
 * Le costanti degli enum sono ridefinite qui come array di stringhe (anziché
 * importate da @prisma/client) per mantenere questo modulo isomorfo: può
 * essere importato sia lato server sia in un client component senza trascinare
 * il client Prisma nel bundle del browser.
 *
 * ⚠️ Devono restare allineate agli enum in prisma/schema.prisma.
 */

export const SERVICE_TYPES = [
  "CLOUD",
  "DOMINIO",
  "HOSTING",
  "SSL",
  "PRIVACY",
  "EMAIL",
  "ALTRO",
] as const;
export type ServiceTypeValue = (typeof SERVICE_TYPES)[number];

export const BILLING_PERIODS = [
  "MENSILE",
  "ANNUALE",
  "PERSONALIZZATA",
] as const;
export type BillingPeriodValue = (typeof BILLING_PERIODS)[number];

export const CLIENT_STATUSES = ["ATTIVO", "SOSPESO", "CESSATO"] as const;
export type ClientStatusValue = (typeof CLIENT_STATUSES)[number];

/** Lingua delle comunicazioni al cliente (enum Prisma Locale). */
export const CLIENT_LOCALES = ["IT", "EN"] as const;
export type ClientLocaleValue = (typeof CLIENT_LOCALES)[number];

// Etichette leggibili per la UI.
export const SERVICE_TYPE_LABELS: Record<ServiceTypeValue, string> = {
  CLOUD: "Cloud",
  DOMINIO: "Dominio",
  HOSTING: "Hosting",
  SSL: "SSL",
  PRIVACY: "Privacy",
  EMAIL: "Email",
  ALTRO: "Altro",
};

export const BILLING_PERIOD_LABELS: Record<BillingPeriodValue, string> = {
  MENSILE: "Mensile",
  ANNUALE: "Annuale",
  PERSONALIZZATA: "Personalizzata",
};

const BILLING_PERIOD_LABELS_EN: Record<BillingPeriodValue, string> = {
  MENSILE: "Monthly",
  ANNUALE: "Yearly",
  PERSONALIZZATA: "Custom",
};

/** Periodicità leggibile: "Annuale", "Mensile" o "Ogni N giorni" (o in inglese). */
export function formatBillingPeriod(
  billingPeriod: BillingPeriodValue,
  customPeriodDays: number | null,
  lang: "it" | "en" = "it",
  /** false = servizio senza rinnovo (una tantum): si mostra "Una tantum" invece della periodicità. */
  autoRenew: boolean = true,
): string {
  if (autoRenew === false) return lang === "en" ? "One-off" : "Una tantum";
  if (billingPeriod === "PERSONALIZZATA" && customPeriodDays) {
    return lang === "en" ? `Every ${customPeriodDays} days` : `Ogni ${customPeriodDays} giorni`;
  }
  return (lang === "en" ? BILLING_PERIOD_LABELS_EN : BILLING_PERIOD_LABELS)[billingPeriod];
}

export const CLIENT_STATUS_LABELS: Record<ClientStatusValue, string> = {
  ATTIVO: "Attivo",
  SOSPESO: "Sospeso",
  CESSATO: "Cessato",
};

/** Converte "" in undefined così i campi opzionali vuoti non finiscono nel DB. */
const emptyToUndef = (v: unknown) =>
  typeof v === "string" && v.trim() === "" ? undefined : v;

const emptyToNull = (v: unknown) =>
  typeof v === "string" && v.trim() === "" ? null : v;

const optionalString = z.preprocess(
  emptyToUndef,
  z.string().trim().max(500).optional(),
);

// ──────────────────────────────────────────────────────────────────────────
// CLIENT
// ──────────────────────────────────────────────────────────────────────────

export const clientCreateSchema = z.object({
  name: z.string().trim().min(1, "Il nome è obbligatorio").max(200),
  // email è NOT NULL nello schema → obbligatoria.
  email: z.string().trim().email("Email non valida"),
  phone: optionalString,
  ragioneSociale: optionalString,
  partitaIva: optionalString,
  codiceFiscale: optionalString,
  indirizzo: optionalString,
  citta: optionalString,
  cap: optionalString,
  provincia: optionalString,
  paese: z.preprocess(
    emptyToUndef,
    z.string().trim().max(2).default("IT"),
  ),
  sdi: optionalString,
  pec: z.preprocess(
    emptyToUndef,
    z.string().trim().email("PEC non valida").max(200).optional(),
  ),
  status: z.enum(CLIENT_STATUSES).default("ATTIVO"),
  // Lingua di email, pagine di pagamento, PDF e Stripe.
  locale: z.enum(CLIENT_LOCALES, {
    errorMap: () => ({ message: "Lingua non valida" }),
  }).default("IT"),
  note: z.preprocess(emptyToUndef, z.string().trim().max(5000).optional()),
});

export const clientUpdateSchema = clientCreateSchema.partial();

export type ClientCreateInput = z.infer<typeof clientCreateSchema>;

// Modifica self-service dal cliente (pagina pubblica): sottoinsieme dei campi
// di fatturazione. L'email è ESCLUSA di proposito (non modificabile dal cliente).
export const clientSelfUpdateSchema = z.object({
  ragioneSociale: optionalString,
  partitaIva: optionalString,
  codiceFiscale: optionalString,
  indirizzo: optionalString,
  citta: optionalString,
  cap: optionalString,
  provincia: optionalString,
  sdi: optionalString,
  pec: z.preprocess(
    emptyToUndef,
    z.string().trim().email("PEC non valida").max(200).optional(),
  ),
});

export type ClientSelfUpdateInput = z.infer<typeof clientSelfUpdateSchema>;

// ──────────────────────────────────────────────────────────────────────────
// SERVICE
// ──────────────────────────────────────────────────────────────────────────

// Oggetto base, riusato sia per create (intero) sia per update (parziale).
const serviceObject = z.object({
  name: z.string().trim().min(1, "Il nome è obbligatorio").max(200),
  type: z.enum(SERVICE_TYPES, {
    errorMap: () => ({ message: "Tipo servizio non valido" }),
  }),
  description: z.preprocess(
    emptyToUndef,
    z.string().trim().max(5000).optional(),
  ),
  // Versioni inglesi (clienti EN): stringa vuota → null (si usa l'italiano).
  nameEn: z.preprocess(
    emptyToNull,
    z.string().trim().max(200).nullable().optional(),
  ),
  descriptionEn: z.preprocess(
    emptyToNull,
    z.string().trim().max(5000).nullable().optional(),
  ),
  // Importi in centesimi (interi).
  priceCents: z
    .number({ invalid_type_error: "Prezzo non valido" })
    .int("Il prezzo deve essere in centesimi (intero)")
    .min(0, "Il prezzo non può essere negativo"),
  costCents: z
    .number()
    .int()
    .min(0, "Il costo non può essere negativo")
    .default(0),
  currency: z.preprocess(
    emptyToUndef,
    z.string().trim().toLowerCase().length(3).default("eur"),
  ),
  billingPeriod: z.enum(BILLING_PERIODS, {
    errorMap: () => ({ message: "Periodicità non valida" }),
  }),
  customPeriodDays: z.number().int().positive().optional().nullable(),
  autoRenew: z.boolean().default(true),
  active: z.boolean().default(true),
  // Incremento % applicato al prezzo a ogni rinnovo (0 = nessun aumento).
  renewalIncreasePercent: z
    .number({ invalid_type_error: "Incremento non valido" })
    .int("L'incremento deve essere un intero")
    .min(0, "L'incremento non può essere negativo")
    .max(100, "L'incremento non può superare 100%")
    .default(0),
});

// Per la periodicità PERSONALIZZATA i giorni sono obbligatori.
const requireCustomDays = (s: {
  billingPeriod?: BillingPeriodValue;
  customPeriodDays?: number | null;
}) =>
  s.billingPeriod !== "PERSONALIZZATA" ||
  (s.customPeriodDays != null && s.customPeriodDays > 0);

const customDaysIssue = {
  message:
    "Per la periodicità Personalizzata indica i giorni (customPeriodDays).",
  path: ["customPeriodDays"] as (string | number)[],
};

export const serviceCreateSchema = serviceObject.refine(
  requireCustomDays,
  customDaysIssue,
);

export const serviceUpdateSchema = serviceObject
  .partial()
  .refine(requireCustomDays, customDaysIssue);

export type ServiceCreateInput = z.infer<typeof serviceCreateSchema>;

// ──────────────────────────────────────────────────────────────────────────
// SUBSCRIPTION / PAYMENT — enum & label
// ──────────────────────────────────────────────────────────────────────────

export const SUBSCRIPTION_STATUSES = [
  "ATTIVO",
  "IN_SCADENZA",
  "SCADUTO",
  "SOSPESO",
  "RINNOVATO",
  "CESSATO",
] as const;
export type SubscriptionStatusValue = (typeof SUBSCRIPTION_STATUSES)[number];

export const SUBSCRIPTION_STATUS_LABELS: Record<
  SubscriptionStatusValue,
  string
> = {
  ATTIVO: "Attivo",
  IN_SCADENZA: "In scadenza",
  SCADUTO: "Scaduto",
  SOSPESO: "Sospeso",
  RINNOVATO: "Rinnovato",
  CESSATO: "Cessato",
};

export const PAYMENT_METHODS = ["STRIPE", "MANUALE"] as const;
export type PaymentMethodValue = (typeof PAYMENT_METHODS)[number];

export const PAYMENT_METHOD_LABELS: Record<PaymentMethodValue, string> = {
  STRIPE: "Stripe",
  MANUALE: "Manuale",
};

export const PAYMENT_STATUSES = [
  "IN_ATTESA",
  "CONFERMATO",
  "FALLITO",
  "RIMBORSATO",
] as const;
export type PaymentStatusValue = (typeof PAYMENT_STATUSES)[number];

export const PAYMENT_STATUS_LABELS: Record<PaymentStatusValue, string> = {
  IN_ATTESA: "In attesa",
  CONFERMATO: "Confermato",
  FALLITO: "Fallito",
  RIMBORSATO: "Rimborsato",
};

// ──────────────────────────────────────────────────────────────────────────
// SUBSCRIPTION ITEM — schemi
// ──────────────────────────────────────────────────────────────────────────
//
// In Fase 8 un Subscription è un contenitore per un cliente; i servizi vivono
// come righe (SubscriptionItem) con propria scadenza/prezzo/stato/auto-charge.
// La creazione di un abbonamento è quindi { clientId, notes?, items: [...] }.

export const RENEWAL_INCREASE_MODES = ["EVERY_RENEWAL", "ONCE"] as const;

/** Lunghezza massima del nome cliente finale (condivisa client/server). */
export const END_CLIENT_NAME_MAX = 120;

// Oggetto base di una riga di servizio, riusato per create (intero, dentro
// l'abbonamento o aggiunto in seguito) e update (parziale).
const subscriptionItemObject = z.object({
  serviceId: z.string().trim().min(1, "Seleziona un servizio"),
  startDate: z.coerce.date({
    errorMap: () => ({ message: "Data di inizio non valida" }),
  }),
  endDate: z.coerce.date({
    errorMap: () => ({ message: "Data di scadenza non valida" }),
  }),
  priceCents: z
    .number({ invalid_type_error: "Prezzo non valido" })
    .int("Il prezzo deve essere in centesimi (intero)")
    .min(0, "Il prezzo non può essere negativo"),
  quantity: z
    .number({ invalid_type_error: "Quantità non valida" })
    .int("La quantità deve essere un numero intero")
    .min(1, "La quantità minima è 1")
    .default(1),
  currency: z.preprocess(
    emptyToUndef,
    z.string().trim().toLowerCase().length(3).default("eur"),
  ),
  billingPeriod: z.enum(BILLING_PERIODS, {
    errorMap: () => ({ message: "Periodicità non valida" }),
  }),
  customPeriodDays: z.number().int().positive().optional().nullable(),
  autoChargeEnabled: z.boolean().default(false),
  autoChargeEndDate: z.preprocess(
    emptyToUndef,
    z.coerce.date().nullable().optional(),
  ),
  notes: z.preprocess(emptyToUndef, z.string().trim().max(5000).optional()),
  // Aumento al rinnovo: modalità (default DB EVERY_RENEWAL) e override della %
  // del servizio (null = usa quella del servizio).
  renewalIncreaseMode: z
    .enum(RENEWAL_INCREASE_MODES, {
      errorMap: () => ({ message: "Modalità di aumento non valida" }),
    })
    .optional(),
  renewalIncreasePercentOverride: z
    .number({ invalid_type_error: "Percentuale non valida" })
    .int("La percentuale deve essere un intero")
    .min(0, "La percentuale non può essere negativa")
    .max(100, "La percentuale non può superare 100%")
    .nullable()
    .optional(),
  // Cliente finale (facoltativo): trim, max 120; stringa vuota → null (svuota).
  endClientName: z.preprocess(
    (v) => (typeof v === "string" && v.trim() === "" ? null : v),
    z
      .string()
      .trim()
      .max(END_CLIENT_NAME_MAX, `Massimo ${END_CLIENT_NAME_MAX} caratteri`)
      .nullable()
      .optional(),
  ),
});

// La scadenza deve essere successiva all'inizio (quando entrambe presenti).
const endAfterStart = (s: { startDate?: Date; endDate?: Date }) =>
  !s.startDate || !s.endDate || s.endDate > s.startDate;

const endAfterStartIssue = {
  message: "La scadenza deve essere successiva alla data di inizio.",
  path: ["endDate"] as (string | number)[],
};

// Per la periodicità PERSONALIZZATA i giorni sono obbligatori (come per Service).
const itemRequireCustomDays = (s: {
  billingPeriod?: BillingPeriodValue;
  customPeriodDays?: number | null;
}) =>
  s.billingPeriod !== "PERSONALIZZATA" ||
  (s.customPeriodDays != null && s.customPeriodDays > 0);

// Riga completa validata (usata sia come elemento dell'array in creazione
// abbonamento, sia come schema per aggiungere una riga a un abbonamento esistente).
const subscriptionItemInput = subscriptionItemObject
  .refine(itemRequireCustomDays, customDaysIssue)
  .refine(endAfterStart, endAfterStartIssue);

/** Aggiunta di una riga di servizio a un abbonamento già esistente. */
export const subscriptionItemCreateSchema = subscriptionItemInput;

/** Modifica di una riga di servizio esistente (tutti i campi opzionali). */
export const subscriptionItemUpdateSchema = subscriptionItemObject
  .partial()
  .extend({
    status: z.enum(SUBSCRIPTION_STATUSES).optional(),
  })
  .refine(itemRequireCustomDays, customDaysIssue)
  .refine(endAfterStart, endAfterStartIssue);

export type SubscriptionItemCreateInput = z.infer<
  typeof subscriptionItemCreateSchema
>;
export type SubscriptionItemUpdateInput = z.infer<
  typeof subscriptionItemUpdateSchema
>;

// ──────────────────────────────────────────────────────────────────────────
// SUBSCRIPTION (contenitore) — schemi
// ──────────────────────────────────────────────────────────────────────────

/** Creazione dell'abbonamento: contenitore cliente + almeno una riga servizio. */
/** Commissione personalizzata in punti base (0,01% – 20%); null = 1,5% standard. */
const serviceFeeRateBpsSchema = z
  .number({ invalid_type_error: "Percentuale commissione non valida" })
  .int("Percentuale commissione: massimo due decimali")
  .min(MIN_SERVICE_FEE_BPS, "La percentuale minima è 0,01%")
  .max(MAX_SERVICE_FEE_BPS, "La percentuale massima è 20%")
  .nullable()
  .optional();

export const subscriptionCreateSchema = z.object({
  clientId: z.string().trim().min(1, "Seleziona un cliente"),
  // Metodo preferito dal cliente: solo CARTA abilita costi di servizio,
  // rinnovo automatico e link "Paga ora".
  preferredPaymentMethod: z.enum(PREFERRED_METHODS).default("CARTA"),
  // Costi (Amministrazione → Costi) richiamati da questo abbonamento.
  costIds: z.array(z.string().trim().min(1)).max(100).optional(),
  // Quantità per costo richiamato (es. 2 siti sullo stesso hosting); default 1.
  costQuantities: z.record(z.number().int().min(1).max(999)).optional(),
  notes: z.preprocess(emptyToUndef, z.string().trim().max(5000).optional()),
  // Costo di servizio sui pagamenti Stripe (spunta a livello contenitore).
  serviceFeeEnabled: z.boolean().optional(),
  // Percentuale personalizzata in punti base (250 = 2,5%); null/assente = 1,5%.
  serviceFeeRateBps: serviceFeeRateBpsSchema,
  // Se true, dopo la creazione genera una richiesta di attivazione del rinnovo
  // automatico per tutti gli item e la integra nella mail di benvenuto (J.2/L.3).
  requestAutoCharge: z.boolean().optional(),
  // "Invia subito l'email al cliente". false = nessuna email al cliente
  // (benvenuto, link di pagamento, ricevuta): l'abbonamento resta "da
  // notificare" e si comunica dalla scheda cliente → "Invia email".
  notifyClient: z.boolean().default(true),
  // Scelta obbligatoria per i nuovi abbonamenti: "da pagare" (nasce in attesa
  // del primo pagamento) o "già pagato" (attivo subito, pagamento manuale).
  paymentMode: z.enum(["DA_PAGARE", "PAGATO"], {
    errorMap: () => ({ message: "Scegli se l'abbonamento è da pagare o già pagato" }),
  }),
  // Solo con paymentMode = PAGATO: dati del pagamento manuale di attivazione.
  manualPayment: z
    .object({
      method: z.preprocess(emptyToUndef, z.string().trim().max(60).optional()),
      paidAt: z.coerce
        .date({ errorMap: () => ({ message: "Data pagamento non valida" }) })
        .optional(),
      note: z.preprocess(emptyToUndef, z.string().trim().max(5000).optional()),
    })
    .optional(),
  items: z
    .array(subscriptionItemInput)
    .min(1, "Aggiungi almeno un servizio all'abbonamento"),
});

/** Aggiornamento del contenitore (solo metadati; le righe si gestiscono a parte). */
export const subscriptionUpdateSchema = z.object({
  notes: z.preprocess(emptyToUndef, z.string().trim().max(5000).optional()),
  preferredPaymentMethod: z.enum(PREFERRED_METHODS).optional(),
  // Costo di servizio sui pagamenti Stripe (spunta a livello contenitore).
  serviceFeeEnabled: z.boolean().optional(),
  // Percentuale personalizzata in punti base; null = torna all'1,5% standard.
  serviceFeeRateBps: serviceFeeRateBpsSchema,
});

export type SubscriptionCreateInput = z.infer<typeof subscriptionCreateSchema>;

// ──────────────────────────────────────────────────────────────────────────
// PAGAMENTO MANUALE — schema
// ──────────────────────────────────────────────────────────────────────────

/** Metodi proposti per i pagamenti manuali (salvati nella nota del pagamento). */
export const MANUAL_PAYMENT_METHODS = ["Bonifico", "Contanti", "Assegno", "Altro"] as const;

/** Pagamento manuale di ATTIVAZIONE ("Segna come pagato"): importo dai prezzi iniziali. */
export const manualActivationSchema = z.object({
  method: z.preprocess(emptyToUndef, z.string().trim().max(60).optional()),
  note: z.preprocess(emptyToUndef, z.string().trim().max(5000).optional()),
  paidAt: z.coerce
    .date({ errorMap: () => ({ message: "Data pagamento non valida" }) })
    .optional(),
});

export const manualPaymentSchema = z.object({
  amountCents: z
    .number({ invalid_type_error: "Importo non valido" })
    .int("L'importo deve essere in centesimi (intero)")
    .min(1, "L'importo deve essere maggiore di zero"),
  note: z.preprocess(emptyToUndef, z.string().trim().max(5000).optional()),
  paidAt: z.coerce
    .date({ errorMap: () => ({ message: "Data pagamento non valida" }) })
    .optional(),
});
