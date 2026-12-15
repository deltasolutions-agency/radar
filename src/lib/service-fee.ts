/**
 * Costo di servizio Radar sui pagamenti Stripe (solo carta), calcolato sul
 * LORDO dei servizi. Aliquota standard 1,5%; ogni abbonamento può avere una
 * percentuale personalizzata (Subscription.serviceFeeRateBps) che la sostituisce.
 *
 * Le aliquote sono in punti base (1 bp = 0,01%): 150 = 1,5%.
 */
export const DEFAULT_SERVICE_FEE_BPS = 150;
/** Limiti della percentuale personalizzata: 0,01% – 20%. */
export const MIN_SERVICE_FEE_BPS = 1;
export const MAX_SERVICE_FEE_BPS = 2000;

/** Aliquota effettiva: personalizzata se presente, altrimenti 1,5%. */
export function effectiveServiceFeeBps(rateBps?: number | null): number {
  return rateBps ?? DEFAULT_SERVICE_FEE_BPS;
}

/**
 * Costo di servizio sul totale dei servizi, in centesimi interi.
 * Arrotondato al centesimo con Math.round (calcolo in interi, nessun residuo
 * di float). Applicabile SOLO ai pagamenti Stripe e SOLO se il contenitore ha
 * Subscription.serviceFeeEnabled = true.
 */
export function computeServiceFeeCents(
  servicesTotalCents: number,
  enabled: boolean,
  rateBps?: number | null,
): number {
  if (!enabled || servicesTotalCents <= 0) return 0;
  return Math.round((servicesTotalCents * effectiveServiceFeeBps(rateBps)) / 10000);
}

/** "1,5%", "2,25%" — solo per l'interfaccia admin (mai nelle comunicazioni al cliente). */
export function formatServiceFeeRate(rateBps?: number | null): string {
  const pct = effectiveServiceFeeBps(rateBps) / 100;
  return `${pct.toLocaleString("it-IT", { maximumFractionDigits: 2 })}%`;
}

/**
 * Percentuale digitata dall'admin ("2,5", "2.5", "2,5%") → punti base.
 * null se non valida o fuori dai limiti.
 */
export function parseServiceFeePercent(input: string): number | null {
  const s = input.trim().replace("%", "").replace(",", ".").trim();
  if (!/^\d{1,2}(\.\d{1,2})?$/.test(s)) return null;
  const bps = Math.round(parseFloat(s) * 100);
  if (bps < MIN_SERVICE_FEE_BPS || bps > MAX_SERVICE_FEE_BPS) return null;
  return bps;
}
