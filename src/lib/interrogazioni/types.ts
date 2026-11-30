// Interrogazioni: domande pre-formate con parametri a tendina e risposta
// calcolata (nessuna AI). Tipi condivisi tra server (calcolo) e client (UI):
// tutto qui è serializzabile.

/** Cella di una tabella risultato. Gli importi sono in centesimi. */
export type Cell =
  | { t: "text"; v: string; href?: string; hint?: string }
  | { t: "money"; v: number }
  | { t: "int"; v: number }
  | { t: "pct"; v: number | null }
  | { t: "date"; v: string }; // YYYY-MM-DD

export type Column = { label: string; align?: "right" };

export type RowTone = "bad" | "warn" | "muted";

export type Section = {
  title?: string;
  columns: Column[];
  rows: { cells: Cell[]; tone?: RowTone }[];
  /** Riga dei totali (facoltativa), stessa lunghezza delle colonne. */
  total?: Cell[];
  /** Testo mostrato quando non ci sono righe. */
  empty?: string;
};

export type Kpi = {
  label: string;
  value: Cell;
  tone?: "good" | "bad" | "warn";
  hint?: string;
};

/** Grafico a barre: valori in centesimi, una barra per serie. */
export type Chart = {
  title: string;
  data: { label: string; values: number[] }[];
  series: { label: string; color: string }[];
};

export type QueryResult = {
  kpis: Kpi[];
  sections: Section[];
  chart?: Chart;
  /** Avvertenze sui dati (es. costi non ripartiti, convenzioni usate). */
  notes: string[];
  /** Messaggio al posto del risultato (es. "scegli un cliente"). */
  prompt?: string;
};

export type ParamOption = { value: string; label: string; group?: string };

export type ParamMeta = {
  key: string;
  label: string;
  options: ParamOption[];
  /** Tendina con ricerca (elenchi lunghi: clienti, costi, servizi). */
  searchable?: boolean;
};

export type QueryGroup = "margini" | "fatturazione" | "incassi" | "clienti";

export const QUERY_GROUP_LABELS: Record<QueryGroup, string> = {
  margini: "Margini",
  fatturazione: "Fatturazione e scadenze",
  incassi: "Incassi",
  clienti: "Clienti",
};

/** Dati di una domanda passati alla UI (senza la funzione di calcolo). */
export type QueryMeta = {
  id: string;
  group: QueryGroup;
  /** Frase con segnaposto {chiave} per i parametri. */
  sentence: string;
  description: string;
  params: ParamMeta[];
};

/** Spezza la frase in testo e segnaposto: "Margine su {categoria}?" → ["Margine su ", {param}, "?"]. */
export function sentenceParts(sentence: string): (string | { param: string })[] {
  const out: (string | { param: string })[] = [];
  const re = /\{(\w+)\}/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(sentence))) {
    if (m.index > last) out.push(sentence.slice(last, m.index));
    out.push({ param: m[1] });
    last = m.index + m[0].length;
  }
  if (last < sentence.length) out.push(sentence.slice(last));
  return out;
}

/** Frase con i parametri sostituiti dalle etichette scelte (titoli, CSV). */
export function sentenceText(meta: QueryMeta, values: Record<string, string>): string {
  return sentenceParts(meta.sentence)
    .map((p) => {
      if (typeof p === "string") return p;
      const param = meta.params.find((x) => x.key === p.param);
      return param?.options.find((o) => o.value === values[p.param])?.label ?? "…";
    })
    .join("");
}
