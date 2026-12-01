import "server-only";
import { prisma } from "@/lib/prisma";
import { formatClientAddress } from "@/lib/address";
import { ALERT_KIND_LABELS, type AlertKindValue } from "@/lib/vigilantes/meta";
import type { ReportSeverity, VigilantesReportData } from "@/lib/vigilantes/report-pdf";

// Dati del report PDF di Vigilantes, letti dal database e dall'ultimo report
// inviato dal plugin. Solo quanto rilevato: niente consigli.

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string | null => (v === null || v === undefined || v === "" ? null : String(v));
const num = (v: unknown) => new Intl.NumberFormat("it-IT").format(Number(v) || 0);
const unixDate = (v: unknown) =>
  typeof v === "number" && v > 0
    ? new Intl.DateTimeFormat("it-IT", {
        timeZone: "Europe/Rome",
        day: "2-digit",
        month: "2-digit",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      }).format(new Date(v * 1000))
    : null;

/** Massimo di file elencati per segnalazione (il resto diventa "… e altri N"). */
const MAX_FILES = 15;

function listOf(v: unknown): { list: string[]; total: number } {
  if (Array.isArray(v)) return { list: v.map(String), total: v.length };
  const o = obj(v);
  const list = arr(o.list).map(String);
  return { list, total: typeof o.total === "number" ? o.total : list.length };
}

/** File citati da una segnalazione, con il totale reale. */
export function filesOf(kind: string, details: unknown): { files: string[]; total: number } {
  const d = obj(details);
  const parts: { list: string[]; total: number }[] = [];
  if (kind === "CORE_INTEGRITY") {
    for (const [k, label] of [
      ["unknown", "estraneo"],
      ["modified", "modificato"],
      ["missing", "mancante"],
    ] as const) {
      const l = listOf(d[k]);
      parts.push({ list: l.list.map((f) => `${f}  (${label})`), total: l.total });
    }
  } else if (kind === "UPLOADS_PHP") {
    parts.push(listOf(d.files));
  } else if (kind === "PLUGIN_INTEGRITY") {
    for (const p of arr(d.plugins).map(obj)) {
      const prefix = `wp-content/plugins/${String(p.slug ?? "").split("/")[0]}/`;
      for (const [k, label] of [
        ["modified", "modificato"],
        ["unknown", "estraneo"],
      ] as const) {
        const l = listOf(p[k]);
        parts.push({ list: l.list.map((f) => `${prefix}${f}  (${label})`), total: l.total });
      }
    }
  } else if (kind === "MALWARE_SUSPECT") {
    const findings = arr(d.findings).map(obj);
    parts.push({
      list: findings.map(
        (f) => `${String(f.file ?? "")}${typeof f.line === "number" ? `:${f.line}` : ""}  (${String(f.label ?? f.rule ?? "")})`,
      ),
      total: typeof d.total === "number" ? d.total : findings.length,
    });
  }
  const all = parts.flatMap((p) => p.list);
  const total = parts.reduce((s, p) => s + p.total, 0);
  return { files: all, total: Math.max(total, all.length) };
}

export async function loadVigilantesReportData(siteId: string, now = new Date()): Promise<VigilantesReportData | null> {
  const site = await prisma.wpSite.findUnique({
    where: { id: siteId },
    include: {
      client: true,
      components: { orderBy: [{ type: "asc" }, { name: "asc" }] },
      alerts: { where: { resolvedAt: null }, orderBy: { openedAt: "desc" } },
    },
  });
  if (!site) return null;

  const report = obj(site.report);
  const env = obj(report.env);
  const sec = obj(report.security);
  const integrity = obj(sec.integrity);
  const uploads = obj(sec.uploads_php);
  const malware = obj(sec.malware);
  const pluginIntegrity = obj(sec.plugin_integrity);
  const agent = obj(report.agent);
  const admins = arr(report.admins).map(obj);

  const checks: VigilantesReportData["checks"] = [
    {
      label: "PHP nella cartella uploads",
      outcome: arr(uploads.files).length > 0 ? "problem" : uploads.checked_at ? "ok" : "off",
      detail: uploads.checked_at
        ? arr(uploads.files).length > 0
          ? `${num(arr(uploads.files).length)} file PHP trovati in wp-content/uploads`
          : "Nessun file PHP in wp-content/uploads"
        : "Non ancora verificato",
    },
    {
      label: "File del core WordPress",
      outcome: integrity.ok === false ? "problem" : integrity.ok === true ? "ok" : "off",
      detail:
        integrity.ok === true
          ? "Identici all'originale"
          : integrity.ok === false
            ? "Diversi dall'originale (vedi segnalazioni)"
            : str(integrity.error) ?? "Non ancora verificato",
    },
    site.deepScan
      ? {
          label: "Codice sospetto",
          outcome: arr(malware.findings).length > 0 ? "problem" : malware.checked_at ? "ok" : "off",
          detail: malware.checked_at
            ? `${num(arr(malware.findings).length)} segnalazioni su ${num(malware.scanned)} file analizzati · ${unixDate(malware.checked_at)}`
            : malware.complete === false
              ? "Scansione in corso alla data della rilevazione"
              : "Scansione non ancora eseguita",
        }
      : { label: "Codice sospetto", outcome: "off", detail: "Scansione approfondita non attiva" },
    site.deepScan
      ? {
          label: "Plugin di wordpress.org",
          outcome: arr(pluginIntegrity.plugins).length > 0 ? "problem" : pluginIntegrity.checked_at ? "ok" : "off",
          detail: pluginIntegrity.checked_at
            ? `${num(pluginIntegrity.checked)} verificati, ${num(arr(pluginIntegrity.plugins).length)} diversi dall'originale, ${num(
                pluginIntegrity.skipped,
              )} non verificabili (premium o non presenti su wordpress.org)`
            : "Verifica non ancora eseguita",
        }
      : { label: "Plugin di wordpress.org", outcome: "off", detail: "Scansione approfondita non attiva" },
    {
      label: "Blocco disattivazione plugin",
      outcome: agent.loader === true ? "ok" : agent.loader === false ? "problem" : "off",
      detail: agent.loader === true ? "Attivo (loader in mu-plugins)" : agent.loader === false ? "Assente" : "Non disponibile",
    },
    {
      label: "Amministratori",
      outcome: "info",
      detail: admins.length ? `${admins.length} account: ${admins.map((a) => String(a.login ?? "?")).join(", ")}` : "Non disponibile",
    },
    {
      label: "Modifica file da pannello",
      outcome: "info",
      detail: env.disallow_file_edit === true ? "Disabilitata" : "Consentita",
    },
    {
      label: "Errori PHP visibili ai visitatori",
      outcome: env.debug_display === true ? "problem" : env.debug_display === false ? "ok" : "off",
      detail: env.debug_display === true ? "Visibili" : env.debug_display === false ? "Non visibili" : "Non disponibile",
    },
  ];

  const isUpdate = (k: string) => k.endsWith("_UPDATE");
  const rank: Record<string, number> = { CRITICAL: 3, WARNING: 2, INFO: 1 };
  const findings = site.alerts
    .filter((a) => !isUpdate(a.kind))
    .sort((a, b) => (rank[b.severity] ?? 0) - (rank[a.severity] ?? 0))
    .map((a) => {
      const { files, total } = filesOf(a.kind, a.details);
      return {
        severity: a.severity as ReportSeverity,
        category: ALERT_KIND_LABELS[a.kind as AlertKindValue] ?? a.kind,
        title: a.title,
        since: a.openedAt,
        acknowledgedAt: a.acknowledgedAt,
        files: files.slice(0, MAX_FILES),
        moreFiles: Math.max(0, total - Math.min(files.length, MAX_FILES)),
      };
    });

  const typeLabel = (t: string) => (t === "CORE" ? "Core" : t === "PLUGIN" ? "Plugin" : "Tema");
  const updates = site.components
    .filter((c) => c.newVersion)
    .sort((a, b) => Number(b.type === "CORE") - Number(a.type === "CORE") || Number(b.active) - Number(a.active))
    .map((c) => ({
      name: c.name,
      type: typeLabel(c.type),
      current: c.version ?? "—",
      available: c.newVersion!,
      active: c.type === "CORE" || c.active,
      since: c.updateSince,
    }));
  const components = site.components.map((c) => ({
    name: c.name,
    type: typeLabel(c.type),
    version: c.version ?? "—",
    active: c.type === "CORE" ? null : c.active,
    autoUpdate: c.autoUpdate,
  }));

  const ymd = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Rome" }).format(now).replace(/-/g, "");
  const cl = site.client;
  return {
    generatedAt: now,
    reportNumber: `VIG-${ymd}-${site.id.slice(-6).toUpperCase()}`,
    client: cl
      ? {
          name: cl.name,
          ragioneSociale: cl.ragioneSociale,
          partitaIva: cl.partitaIva,
          codiceFiscale: cl.codiceFiscale,
          address: formatClientAddress(cl),
          email: cl.email,
        }
      : null,
    site: {
      name: site.name,
      url: site.url,
      wpVersion: site.wpVersion,
      phpVersion: site.phpVersion ?? str(env.php),
      dbVersion: str(env.mysql),
      server: str(env.server),
      https: typeof env.https === "boolean" ? env.https : null,
      pluginVersion: site.pluginVersion,
      monitoredSince: site.createdAt,
      lastCheckAt: site.lastReportAt ?? site.lastCheckAt,
      deepScan: site.deepScan,
    },
    checks,
    findings,
    updates,
    components,
  };
}
