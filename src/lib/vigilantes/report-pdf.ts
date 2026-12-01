import { readFile } from "fs/promises";
import { join } from "path";
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFImage, type PDFPage, type RGB } from "pdf-lib";

// Report PDF di Vigilantes su carta intestata Delta Solutions Agency.
// Riporta SOLO ciò che il monitoraggio ha rilevato (anagrafica, esito dei
// controlli, criticità, aggiornamenti, componenti): nessuna indicazione sugli
// interventi da fare. Generato in memoria con pdf-lib (niente browser/LibreOffice).

// ── Dati in ingresso ───────────────────────────────────────────────────────

export type ReportSeverity = "CRITICAL" | "WARNING" | "INFO";

export type VigilantesReportData = {
  generatedAt: Date;
  reportNumber: string; // es. "VIG-2026-0012"
  client: {
    name: string;
    ragioneSociale?: string | null;
    partitaIva?: string | null;
    codiceFiscale?: string | null;
    address?: string | null;
    email?: string | null;
  } | null;
  site: {
    name: string;
    url: string;
    wpVersion?: string | null;
    phpVersion?: string | null;
    dbVersion?: string | null;
    server?: string | null;
    https?: boolean | null;
    pluginVersion?: string | null;
    monitoredSince: Date;
    lastCheckAt?: Date | null;
    deepScan: boolean;
  };
  checks: { label: string; outcome: "ok" | "problem" | "info" | "off"; detail: string }[];
  findings: {
    severity: ReportSeverity;
    category: string;
    title: string;
    since: Date;
    /** Data in cui l'admin ne ha preso visione (resta comunque aperta). */
    acknowledgedAt?: Date | null;
    files: string[];
    moreFiles?: number;
  }[];
  updates: {
    name: string;
    type: string;
    current: string;
    available: string;
    active: boolean;
    since?: Date | null;
  }[];
  components: { name: string; type: string; version: string; active: boolean | null; autoUpdate: boolean }[];
};

// ── Stile (dal preventivo su carta intestata) ──────────────────────────────

const INK = hex("#12161F");
const BLUE = hex("#2B7FFF");
const GREY = hex("#6B7280");
const LINE = hex("#E5E7EB");
const ZEBRA = hex("#F6F7FB");
const WHITE = rgb(1, 1, 1);
const SEV: Record<ReportSeverity, { label: string; fg: RGB; bg: RGB }> = {
  CRITICAL: { label: "Critico", fg: hex("#B91C1C"), bg: hex("#FEE2E2") },
  WARNING: { label: "Attenzione", fg: hex("#A16207"), bg: hex("#FEF3C7") },
  INFO: { label: "Info", fg: hex("#475569"), bg: hex("#F1F5F9") },
};
const OUTCOME: Record<"ok" | "problem" | "info" | "off", { label: string; fg: RGB; bg: RGB }> = {
  ok: { label: "OK", fg: hex("#047857"), bg: hex("#D1FAE5") },
  problem: { label: "Rilevato", fg: hex("#B91C1C"), bg: hex("#FEE2E2") },
  info: { label: "Info", fg: hex("#1D4ED8"), bg: hex("#DBEAFE") },
  off: { label: "Non attivo", fg: hex("#475569"), bg: hex("#F1F5F9") },
};

const PAGE_W = 595.28;
const PAGE_H = 841.89;
const MX = 56; // margine laterale
const TOP = PAGE_H - 108; // sotto il logo
const BOTTOM = 100; // sopra il piè di pagina
const CONTENT_W = PAGE_W - MX * 2;

const FOOTER_LINES = [
  "DELTA SOLUTIONS AGENCY di Andrea Trinca",
  "Via Courmayeur 79 - 00135 - Roma",
  "P.IVA 13983231005",
  "www.deltasolutions.agency | andrea@deltasolutions.agency",
];
const DISCLAIMER =
  "Il presente report riporta esclusivamente quanto rilevato dall'ultimo scanning di monitoraggio alla data indicata. Le segnalazioni sui file sono il risultato di controlli e confronti con le versioni originali: non costituiscono di per sé la prova di una compromissione né l'indicazione di interventi da eseguire. Sarà quindi ora necessario lo studio approfondito dei singoli file citati nel presente report.";

const LOGO_PATH = join(process.cwd(), "public", "logo-delta-solutions-print.png");

// ── Utilità ────────────────────────────────────────────────────────────────

function hex(h: string): RGB {
  const n = Number.parseInt(h.slice(1), 16);
  return rgb(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255);
}

/** Helvetica standard = WinAnsi: sostituisce i caratteri non rappresentabili. */
function safe(s: string): string {
  return s
    .replace(/[→]/g, "->")
    .replace(/[✓✔]/g, "OK")
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/[^\x20-\x7E -ÿ€–—…•·]/g, "?");
}

const dt = (d: Date) =>
  new Intl.DateTimeFormat("it-IT", { timeZone: "Europe/Rome", day: "2-digit", month: "2-digit", year: "numeric" }).format(d);
const dtTime = (d: Date) =>
  new Intl.DateTimeFormat("it-IT", {
    timeZone: "Europe/Rome",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(d);

/** Spezza il testo in righe che stanno in `width`; spezza anche le parole lunghe (percorsi). */
function wrap(text: string, font: PDFFont, size: number, width: number): string[] {
  const out: string[] = [];
  for (const para of safe(text).split("\n")) {
    let line = "";
    for (const word of para.split(" ")) {
      const candidate = line ? `${line} ${word}` : word;
      if (font.widthOfTextAtSize(candidate, size) <= width) {
        line = candidate;
        continue;
      }
      if (line) out.push(line);
      // Parola più lunga della riga: spezzala a caratteri.
      let w = word;
      while (font.widthOfTextAtSize(w, size) > width) {
        let i = w.length;
        while (i > 1 && font.widthOfTextAtSize(w.slice(0, i), size) > width) i--;
        out.push(w.slice(0, i));
        w = w.slice(i);
      }
      line = w;
    }
    out.push(line);
  }
  return out;
}

// ── Motore di impaginazione ────────────────────────────────────────────────

type Fonts = { regular: PDFFont; bold: PDFFont; mono: PDFFont };

class Layout {
  page!: PDFPage;
  y = TOP;
  pages: PDFPage[] = [];
  constructor(
    private doc: PDFDocument,
    readonly f: Fonts,
    private logo: PDFImage | null,
  ) {
    this.newPage();
  }

  newPage() {
    this.page = this.doc.addPage([PAGE_W, PAGE_H]);
    this.pages.push(this.page);
    this.y = TOP;
    // Intestazione: logo centrato, come sul preventivo.
    if (this.logo) {
      const w = 190;
      const h = (w * this.logo.height) / this.logo.width;
      this.page.drawImage(this.logo, { x: (PAGE_W - w) / 2, y: PAGE_H - 40 - h, width: w, height: h });
    } else {
      const t = "Delta Solutions";
      this.page.drawText(t, { x: (PAGE_W - this.f.bold.widthOfTextAtSize(t, 20)) / 2, y: PAGE_H - 70, size: 20, font: this.f.bold, color: INK });
    }
  }

  ensure(h: number) {
    if (this.y - h < BOTTOM) this.newPage();
  }

  text(s: string, opts: { size?: number; font?: PDFFont; color?: RGB; x?: number; width?: number; gap?: number } = {}) {
    const size = opts.size ?? 9.5;
    const font = opts.font ?? this.f.regular;
    const lh = size * 1.35;
    for (const line of wrap(s, font, size, opts.width ?? CONTENT_W)) {
      this.ensure(lh);
      this.page.drawText(line, { x: opts.x ?? MX, y: this.y - size, size, font, color: opts.color ?? INK });
      this.y -= lh;
    }
    this.y -= opts.gap ?? 0;
  }

  heading(s: string) {
    this.ensure(48);
    this.y -= 14;
    this.page.drawText(safe(s.toUpperCase()), { x: MX, y: this.y - 11, size: 11, font: this.f.bold, color: INK });
    this.y -= 18;
    this.page.drawLine({ start: { x: MX, y: this.y }, end: { x: MX + CONTENT_W, y: this.y }, thickness: 1.2, color: BLUE });
    this.y -= 10;
  }

  pill(x: number, yTop: number, label: string, fg: RGB, bg: RGB, size = 7.5) {
    const w = this.f.bold.widthOfTextAtSize(label, size) + 10;
    this.page.drawRectangle({ x, y: yTop - size - 5, width: w, height: size + 6, color: bg });
    this.page.drawText(label, { x: x + 5, y: yTop - size - 2, size, font: this.f.bold, color: fg });
    return w;
  }

  /**
   * Tabella con intestazione scura e righe alterne; le celle vanno a capo e
   * l'intestazione si ripete a ogni cambio pagina.
   */
  table(
    cols: { title: string; width: number; align?: "left" | "right" }[],
    rows: { cells: (string | { text: string; font?: PDFFont; color?: RGB; pill?: { fg: RGB; bg: RGB } })[] }[],
    size = 8.5,
  ) {
    const pad = 6;
    const lh = size * 1.35;
    const total = cols.reduce((s, c) => s + c.width, 0);
    const widths = cols.map((c) => (c.width / total) * CONTENT_W);
    const drawHeader = () => {
      const h = lh + pad * 2;
      this.ensure(h + lh + pad * 2);
      this.page.drawRectangle({ x: MX, y: this.y - h, width: CONTENT_W, height: h, color: INK });
      let x = MX;
      cols.forEach((c, i) => {
        const t = safe(c.title);
        const tx = c.align === "right" ? x + widths[i] - pad - this.f.bold.widthOfTextAtSize(t, size) : x + pad;
        this.page.drawText(t, { x: tx, y: this.y - pad - size, size, font: this.f.bold, color: WHITE });
        x += widths[i];
      });
      this.y -= h;
    };
    drawHeader();
    rows.forEach((row, r) => {
      const cells = row.cells.map((c) => (typeof c === "string" ? { text: c } : c));
      const lines = cells.map((c, i) => (c.pill ? [safe(c.text)] : wrap(c.text, c.font ?? this.f.regular, size, widths[i] - pad * 2)));
      const h = Math.max(...lines.map((l) => l.length)) * lh + pad * 2;
      if (this.y - h < BOTTOM) {
        this.newPage();
        drawHeader();
      }
      if (r % 2 === 1) this.page.drawRectangle({ x: MX, y: this.y - h, width: CONTENT_W, height: h, color: ZEBRA });
      this.page.drawLine({ start: { x: MX, y: this.y - h }, end: { x: MX + CONTENT_W, y: this.y - h }, thickness: 0.5, color: LINE });
      let x = MX;
      cells.forEach((c, i) => {
        if (c.pill) {
          this.pill(x + pad, this.y - pad + 1, safe(c.text), c.pill.fg, c.pill.bg);
        } else {
          lines[i].forEach((ln, k) => {
            const font = c.font ?? this.f.regular;
            const tx = cols[i].align === "right" ? x + widths[i] - pad - font.widthOfTextAtSize(ln, size) : x + pad;
            this.page.drawText(ln, { x: tx, y: this.y - pad - size - k * lh, size, font, color: c.color ?? INK });
          });
        }
        x += widths[i];
      });
      this.y -= h;
    });
    this.y -= 6;
  }

  /** Coppie etichetta/valore su due colonne affiancate. */
  facts(left: [string, string][], right: [string, string][], titles: [string, string]) {
    const colW = (CONTENT_W - 18) / 2;
    const labelW = 92;
    const size = 9;
    const lh = size * 1.4;
    const measure = (rows: [string, string][]) =>
      rows.reduce((s, [, v]) => s + Math.max(1, wrap(v || "—", this.f.regular, size, colW - labelW - 14).length) * lh + 3, 0);
    const h = Math.max(measure(left), measure(right)) + 34;
    this.ensure(h);
    const top = this.y;
    [left, right].forEach((rows, idx) => {
      const x0 = MX + idx * (colW + 18);
      this.page.drawRectangle({ x: x0, y: top - h, width: colW, height: h, borderColor: LINE, borderWidth: 0.8, color: WHITE });
      this.page.drawText(safe(titles[idx]), { x: x0 + 10, y: top - 18, size: 9.5, font: this.f.bold, color: BLUE });
      let y = top - 32;
      for (const [k, v] of rows) {
        this.page.drawText(safe(k), { x: x0 + 10, y: y - size, size: 8, font: this.f.regular, color: GREY });
        const vl = wrap(v || "—", this.f.regular, size, colW - labelW - 14);
        vl.forEach((ln, i) => this.page.drawText(ln, { x: x0 + 10 + labelW, y: y - size - i * lh, size, font: this.f.regular, color: INK }));
        y -= Math.max(1, vl.length) * lh + 3;
      }
    });
    this.y = top - h - 8;
  }

  /** Riquadri numerici del riepilogo. */
  stats(items: { label: string; value: string; color: RGB }[]) {
    const gap = 10;
    const w = (CONTENT_W - gap * (items.length - 1)) / items.length;
    const h = 52;
    this.ensure(h + 6);
    items.forEach((it, i) => {
      const x = MX + i * (w + gap);
      this.page.drawRectangle({ x, y: this.y - h, width: w, height: h, borderColor: LINE, borderWidth: 0.8, color: WHITE });
      this.page.drawText(safe(it.label.toUpperCase()), { x: x + 9, y: this.y - 16, size: 7, font: this.f.regular, color: GREY });
      this.page.drawText(safe(it.value), { x: x + 9, y: this.y - 40, size: 17, font: this.f.bold, color: it.color });
    });
    this.y -= h + 8;
  }
}

async function loadLogo(doc: PDFDocument): Promise<PDFImage | null> {
  try {
    return await doc.embedPng(await readFile(LOGO_PATH));
  } catch {
    return null;
  }
}

// ── Documento ──────────────────────────────────────────────────────────────

export async function buildVigilantesReportPdf(d: VigilantesReportData): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.setTitle(`Report Vigilantes ${d.site.name} - ${dt(d.generatedAt)}`);
  doc.setAuthor("Delta Solutions Agency");
  doc.setCreator("Radar · Vigilantes");
  const f: Fonts = {
    regular: await doc.embedFont(StandardFonts.Helvetica),
    bold: await doc.embedFont(StandardFonts.HelveticaBold),
    mono: await doc.embedFont(StandardFonts.Courier),
  };
  const L = new Layout(doc, f, await loadLogo(doc));

  // Titolo
  L.text("Report di monitoraggio del sito web", { size: 17, font: f.bold, gap: 2 });
  L.text(`${d.site.name} · rilevazione del ${dtTime(d.site.lastCheckAt ?? d.generatedAt)}`, { size: 10.5, color: BLUE, gap: 2 });
  L.text(`Report N. ${d.reportNumber} del ${dt(d.generatedAt)} · servizio Vigilantes`, { size: 8.5, color: GREY, gap: 4 });

  // Anagrafica
  L.heading("Anagrafica");
  const c = d.client;
  L.facts(
    [
      ["Ragione sociale", c?.ragioneSociale || c?.name || "—"],
      ["Referente", c?.ragioneSociale ? c.name : "—"],
      ["P.IVA", c?.partitaIva || "—"],
      ["Codice fiscale", c?.codiceFiscale || "—"],
      ["Indirizzo", c?.address || "—"],
      ["Email", c?.email || "—"],
    ],
    [
      ["Sito", d.site.name],
      ["Indirizzo web", d.site.url],
      ["WordPress", d.site.wpVersion || "—"],
      ["PHP", d.site.phpVersion || "—"],
      ["Database", d.site.dbVersion || "—"],
      ["Server", [d.site.server, d.site.https === true ? "HTTPS attivo" : d.site.https === false ? "senza HTTPS" : null].filter(Boolean).join(" · ") || "—"],
      ["Monitorato dal", dt(d.site.monitoredSince)],
      ["Ultimo controllo", d.site.lastCheckAt ? dtTime(d.site.lastCheckAt) : "—"],
      ["Scansione approfondita", d.site.deepScan ? "attiva" : "non attiva"],
    ],
    ["Cliente", "Sito web"],
  );

  // Riepilogo
  L.heading("Riepilogo");
  const crit = d.findings.filter((x) => x.severity === "CRITICAL").length;
  const activeUpd = d.updates.filter((u) => u.active).length;
  L.stats([
    { label: "Segnalazioni critiche", value: String(crit), color: crit ? SEV.CRITICAL.fg : INK },
    { label: "Altre segnalazioni", value: String(d.findings.length - crit), color: INK },
    { label: "Aggiornamenti", value: String(d.updates.length), color: d.updates.length ? hex("#B45309") : INK },
    { label: "Componenti", value: String(d.components.length), color: INK },
  ]);
  if (d.updates.length) {
    L.text(`Di cui ${activeUpd} aggiornament${activeUpd === 1 ? "o" : "i"} su componenti attivi.`, { size: 8.5, color: GREY, gap: 2 });
  }

  // Controlli
  L.heading("Esito dei controlli");
  L.table(
    [
      { title: "Controllo", width: 34 },
      { title: "Esito", width: 18 },
      { title: "Dettaglio", width: 60 },
    ],
    d.checks.map((ch) => ({
      cells: [
        { text: ch.label, font: f.bold },
        { text: OUTCOME[ch.outcome].label, pill: OUTCOME[ch.outcome] },
        ch.detail,
      ],
    })),
  );

  // Segnalazioni
  L.heading(`Segnalazioni rilevate (${d.findings.length})`);
  if (d.findings.length === 0) {
    L.text("Nessuna segnalazione aperta alla data della rilevazione.", { color: GREY });
  }
  for (const fi of d.findings) {
    L.ensure(60);
    L.y -= 4;
    const pw = L.pill(MX, L.y, SEV[fi.severity].label, SEV[fi.severity].fg, SEV[fi.severity].bg);
    L.page.drawText(safe(fi.category.toUpperCase()), { x: MX + pw + 8, y: L.y - 9, size: 7.5, font: f.regular, color: GREY });
    L.y -= 16;
    L.text(fi.title, { size: 10, font: f.bold, gap: 1 });
    L.text(
      `Rilevata dal ${dtTime(fi.since)}${fi.files.length ? ` · ${fi.files.length + (fi.moreFiles ?? 0)} file` : ""}${
        fi.acknowledgedAt ? ` · presa visione il ${dt(fi.acknowledgedAt)}` : ""
      }`,
      {
      size: 8,
      color: GREY,
      gap: 3,
    });
    for (const file of fi.files) L.text(`•  ${file}`, { size: 7.5, font: f.mono, x: MX + 8, width: CONTENT_W - 8 });
    if (fi.moreFiles) L.text(`… e altri ${fi.moreFiles} file`, { size: 7.5, color: GREY, x: MX + 8 });
    L.y -= 6;
    L.ensure(4);
    L.page.drawLine({ start: { x: MX, y: L.y }, end: { x: MX + CONTENT_W, y: L.y }, thickness: 0.5, color: LINE });
    L.y -= 4;
  }

  // Aggiornamenti
  L.heading(`Aggiornamenti disponibili (${d.updates.length})`);
  if (d.updates.length === 0) {
    L.text("Tutti i componenti risultano aggiornati alla data della rilevazione.", { color: GREY });
  } else {
    L.table(
      [
        { title: "Componente", width: 40 },
        { title: "Tipo", width: 14 },
        { title: "Installata", width: 15 },
        { title: "Disponibile", width: 15 },
        { title: "Stato", width: 14 },
        { title: "Disponibile dal", width: 17 },
      ],
      d.updates.map((u) => ({
        cells: [
          { text: u.name, font: f.bold },
          u.type,
          u.current,
          { text: u.available, color: BLUE, font: f.bold },
          u.type === "Core" ? "—" : u.active ? "Attivo" : "Non attivo",
          u.since ? dt(u.since) : "—",
        ],
      })),
    );
  }

  // Componenti
  L.heading(`Componenti installati (${d.components.length})`);
  L.table(
    [
      { title: "Nome", width: 46 },
      { title: "Tipo", width: 14 },
      { title: "Versione", width: 14 },
      { title: "Stato", width: 14 },
      { title: "Auto-update", width: 18 },
    ],
    d.components.map((cp) => ({
      cells: [cp.name, cp.type, cp.version, cp.active === null ? "—" : cp.active ? "Attivo" : "Non attivo", cp.autoUpdate ? "Sì" : "No"],
    })),
    8,
  );

  // Nota finale
  L.y -= 6;
  L.text("Nota", { size: 9, font: f.bold, gap: 1 });
  L.text(DISCLAIMER, { size: 8, color: GREY });

  // Piè di pagina su tutte le pagine + numerazione
  const total = L.pages.length;
  L.pages.forEach((p, i) => {
    const size = 7.5;
    FOOTER_LINES.forEach((line, k) => {
      const w = f.regular.widthOfTextAtSize(line, size);
      p.drawText(line, { x: (PAGE_W - w) / 2, y: 66 - k * 10, size, font: f.regular, color: INK });
    });
    const pg = `Pagina ${i + 1} di ${total}`;
    p.drawLine({ start: { x: MX, y: 26 }, end: { x: PAGE_W - MX, y: 26 }, thickness: 0.5, color: LINE });
    p.drawText(pg, { x: PAGE_W - MX - f.regular.widthOfTextAtSize(pg, 7), y: 15, size: 7, font: f.regular, color: GREY });
    const ref = safe(`Report Vigilantes · ${d.site.name} · ${dt(d.generatedAt)}`);
    p.drawText(ref, { x: MX, y: 15, size: 7, font: f.regular, color: GREY });
  });

  return doc.save();
}
