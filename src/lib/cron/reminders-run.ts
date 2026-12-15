import "server-only";
import type { NotificationStatus } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import {
  buildAutoChargeUpcomingEmail,
  buildCronSummaryEmail,
  buildReminderEmail,
  type ClientRenewalInfo,
  type EmailContent,
} from "@/lib/email-templates";
import { createCheckoutPayment, toCheckoutItem } from "@/lib/payment-checkout";
import { renewalChargePriceCents } from "@/lib/renewal-price";
import { logUnsentEmail, sendEmail } from "@/lib/send-email";
import { purgeOldEmailLogs } from "@/lib/email-log-retention";
import {
  loadReminderTemplates,
  type ReminderTemplatesByLang,
} from "@/lib/reminder-settings";
import { langOf, localizedServiceName, type Lang } from "@/lib/i18n";
import { formatDate, formatEur } from "@/lib/format";
import { withEndClient } from "@/lib/end-client";
import { itemSummary, serviceLabel, type CronResult } from "@/lib/cron/common";
import {
  BLOCKING,
  NO_EMAIL_RECIPIENT,
  REMINDER_RECOVERY_DAYS,
  groupServicesLabel,
  milestoneLabel,
  milestoneLogKey,
  planReminders,
  type PlannedGroup,
  type ReminderPlan,
} from "@/lib/cron/reminders-plan";
import {
  planFirstPaymentReminders,
  type FirstPaymentPlan,
} from "@/lib/cron/first-payment-plan";
import { firstPaymentDetail, runFirstPaymentActions } from "@/lib/cron/first-payment-run";

function groupDetail(g: PlannedGroup, extra: Record<string, unknown> = {}) {
  return {
    subscriptionId: g.subscriptionId,
    client: g.clientName,
    services: groupServicesLabel(g),
    recipient: g.clientEmail,
    note: milestoneLabel(g),
    milestone: g.type,
    offset: g.offset,
    daysLate: g.daysLate,
    dueDate: g.endDate.toISOString().slice(0, 10),
    items: g.items.map((it) => ({
      id: it.id,
      service: serviceLabel(it),
      endClientName: it.endClientName,
    })),
    netCents: g.amounts.netCents,
    grossCents: g.amounts.grossCents,
    cessation: g.isCessation,
    ...extra,
  };
}

/** Righe con "scade oggi" non inviato perché coperte dall'addebito delle 9:00. */
function autoChargeTodayDetails(plan: ReminderPlan) {
  return plan.autoChargeToday.map((it) => ({
    outcome: "SKIPPED_AUTOCHARGE_TODAY",
    ...itemSummary(it),
    note: "scade oggi: coperta dall'addebito automatico delle 9:00",
  }));
}

/** Arretrati: milestone non inviata da oltre la finestra di recupero. */
function backlogDetails(plan: ReminderPlan) {
  return plan.backlog.map((b) => ({
    outcome: "BACKLOG",
    ...itemSummary(b.item),
    milestone: b.type,
    offset: b.offset,
    daysLate: b.daysLate,
    note: `${milestoneLabel(b)} non inviata da ${b.daysLate} gg`,
  }));
}

/** Esito dry-run: il piano, senza invii/addebiti/scritture. */
function dryRunResult(plan: ReminderPlan, firstPayment: FirstPaymentPlan): CronResult {
  return {
    dryRun: true,
    candidates: plan.candidates,
    sent: 0,
    skipped: plan.alreadySent + plan.autoChargeToday.length + firstPayment.alreadySent,
    failed: 0,
    wouldSend: plan.groups.length + firstPayment.actions.length,
    pendingFirstPayment: firstPayment.pending.length,
    statusChanges: plan.statusChanges.length,
    backlog: plan.backlog.length,
    details: [
      ...plan.groups.map((g) =>
        groupDetail(g, {
          outcome: g.clientEmail ? "WOULD_SEND" : "NO_EMAIL",
          wouldCreatePaymentLink:
            g.kind === "REMINDER" && !g.autoCharge && !!g.clientEmail && !g.reusablePayToken && !!process.env.APP_URL,
          wouldCreateAutoChargeRequest:
            g.kind === "REMINDER" && !g.autoCharge && !!g.clientEmail && !g.isCessation && !g.reusableAutoChargeToken && !!process.env.APP_URL,
        }),
      ),
      ...firstPayment.actions.map((a) =>
        firstPaymentDetail(a, { outcome: a.blocked ?? "WOULD_SEND" }),
      ),
      ...autoChargeTodayDetails(plan),
      ...backlogDetails(plan),
    ],
  };
}

/** Link di pagamento (riuso o nuovo Payment) per le righe del gruppo. */
async function ensurePayUrl(
  g: PlannedGroup,
  appUrl: string,
): Promise<{ url: string } | { error: string }> {
  if (g.reusablePayToken) return { url: `${appUrl}/pay/${g.reusablePayToken}` };
  try {
    const result = await createCheckoutPayment(
      {
        subscriptionId: g.subscriptionId,
        clientEmail: g.clientEmail,
        serviceFeeEnabled: g.serviceFeeEnabled,
        items: g.items.map(toCheckoutItem),
      },
      appUrl,
      { sendToClient: false, trigger: "CRON" },
    );
    return { url: `${appUrl}/pay/${result.payment.payToken}` };
  } catch (e) {
    // Senza link il cliente non potrebbe pagare: l'email NON parte (vedi run).
    console.error(`[cron reminders] link pagamento fallito (sub ${g.subscriptionId}):`, e);
    return { error: e instanceof Error ? e.message : String(e) };
  }
}

/** Link di attivazione rinnovo automatico (riuso o nuova richiesta) per il gruppo. */
async function ensureAutoChargeUrl(g: PlannedGroup, appUrl: string): Promise<string> {
  const token =
    g.reusableAutoChargeToken ??
    (
      await prisma.autoChargeRequest.create({
        data: { clientId: g.clientId, itemIds: g.items.map((it) => it.id) },
        select: { token: true },
      })
    ).token;
  return `${appUrl}/attiva-rinnovo/${token}`;
}

/**
 * Contenuto dell'email al cliente per il gruppo. Per le righe senza rinnovo
 * automatico serve il link di pagamento: se non è disponibile (APP_URL assente
 * o errore Stripe) viene restituito `payLinkError` e l'email NON va inviata.
 */
async function buildGroupEmail(
  g: PlannedGroup,
  templates: ReminderTemplatesByLang,
): Promise<{ content: EmailContent; payLinkError?: string }> {
  // Lingua del cliente destinatario (tutte le righe del gruppo sono dello
  // stesso abbonamento, quindi dello stesso cliente).
  const lang: Lang = langOf(g.items[0]?.subscription.client.locale);
  const items = g.items.map((it) => ({
    serviceName: localizedServiceName(it.service, lang),
    endClientName: it.endClientName,
  }));
  if (g.kind === "PREAVVISO") {
    // Importi calcolati come il cron auto-charge (groupAmounts).
    return {
      content: buildAutoChargeUpcomingEmail({
        items,
        endDate: g.endDate,
        netCents: g.amounts.netCents,
        vatCents: g.amounts.vatCents,
        serviceFeeCents: g.amounts.serviceFeeCents,
        totalCents: g.amounts.totalCents,
        currency: g.currency,
        lang,
      }),
    };
  }
  let clientRenewal: ClientRenewalInfo | undefined;
  let payLinkError: string | undefined;
  if (!g.autoCharge) {
    const appUrl = process.env.APP_URL;
    const pay = appUrl ? await ensurePayUrl(g, appUrl) : { error: "APP_URL non configurato" };
    if ("error" in pay) payLinkError = pay.error;
    clientRenewal = {
      // Netto del PROSSIMO rinnovo (aumento incluso se dovuto).
      itemNetCents: g.items.map((it) => renewalChargePriceCents(it) * it.quantity),
      currency: g.currency,
      serviceFeeEnabled: g.serviceFeeEnabled,
      serviceFeeRateBps: g.serviceFeeRateBps,
      terms: g.items.map((it) => ({
        serviceName: localizedServiceName(it.service, lang),
        billingPeriod: it.billingPeriod,
        priceLocked: it.renewalIncreaseMode === "ONCE",
      })),
      payUrl: "url" in pay ? pay.url : null,
      // Richiesta di attivazione creata solo se l'email partirà davvero.
      autoChargeUrl:
        appUrl && !g.isCessation && !payLinkError ? await ensureAutoChargeUrl(g, appUrl) : null,
    };
  }
  const content = buildReminderEmail(
    g.type,
    {
      subscriptionId: g.subscriptionId,
      clientName: g.clientName,
      items,
      endDate: g.endDate,
      diffDays: g.diffDays,
    },
    // Override SOLO della lingua del cliente: un testo IT non arriva mai a un
    // cliente EN (senza override EN valgono i default EN).
    { audience: "client", clientRenewal, override: templates[lang][g.type], lang },
  );
  return { content, payLinkError };
}

/** Registra l'esito per ogni riga del gruppo (NotificationLog per milestone). */
async function logGroupOutcome(
  g: PlannedGroup,
  status: NotificationStatus,
  recipient: string,
  resendId: string | undefined,
  error: string | undefined,
): Promise<void> {
  const dedupeKey = milestoneLogKey(g.endDate, g.offset);
  for (const it of g.items) {
    await prisma.notificationLog.upsert({
      where: {
        subscriptionItemId_type_dedupeKey: {
          subscriptionItemId: it.id,
          type: g.type,
          dedupeKey,
        },
      },
      create: {
        subscriptionItemId: it.id,
        type: g.type,
        status,
        recipient,
        resendId,
        error,
        dedupeKey,
      },
      update: { status, recipient, resendId: resendId ?? null, error: error ?? null, sentAt: new Date() },
    });
  }
}

/** Esegue (o simula, con dryRun) il cron reminder. */
export async function runReminders({
  now,
  dryRun,
}: {
  now: Date;
  dryRun: boolean;
}): Promise<CronResult> {
  const plan = await planReminders(now);
  // Solleciti del primo pagamento (abbonamenti "da pagare" in attesa).
  const firstPaymentPlan = await planFirstPaymentReminders(now);
  if (dryRun) return dryRunResult(plan, firstPaymentPlan);

  // ── 1. Ricalcolo status ────────────────────────────────────────────────────
  let statusUpdated = 0;
  for (const c of plan.statusChanges) {
    try {
      await prisma.subscriptionItem.updateMany({
        where: { id: c.id, status: { notIn: [...BLOCKING] } },
        data: { status: c.to },
      });
      statusUpdated++;
    } catch (e) {
      console.error(`[cron reminders] ricalcolo status fallito per item ${c.id}:`, e);
    }
  }

  // ── 2. Invii per gruppo + cessazioni ───────────────────────────────────────
  const templates = await loadReminderTemplates();
  let sent = 0;
  let skipped = plan.alreadySent + plan.autoChargeToday.length;
  let failed = 0;
  let cessations = 0;
  const details: Record<string, unknown>[] = [];
  const summarySent: string[] = [];
  const summaryErrors: string[] = [];
  const summaryCessations: string[] = [];

  for (const g of plan.groups) {
    const line = `${g.clientName} · ${groupServicesLabel(g)} · ${milestoneLabel(g)} · scadenza ${formatDate(g.endDate)}`;
    try {
      if (!g.clientEmail) {
        await logGroupOutcome(g, "FALLITA", NO_EMAIL_RECIPIENT, undefined, "Cliente senza indirizzo email");
        failed++;
        summaryErrors.push(`${line} → cliente senza email`);
        details.push(groupDetail(g, { outcome: "NO_EMAIL" }));
      } else {
        const { content, payLinkError } = await buildGroupEmail(g, templates);
        const logMeta = {
          type: g.kind === "PREAVVISO" ? ("AUTOCHARGE_NOTICE" as const) : ("REMINDER" as const),
          trigger: "CRON" as const,
          clientId: g.clientId,
          subscriptionId: g.subscriptionId,
          dueDate: g.endDate,
          itemIds: g.items.map((it) => it.id),
        };
        if (payLinkError) {
          // Nessun modo di pagare → l'email non parte. Registrata come FAILED
          // (Log email + CronRun + riepilogo admin); la milestone resta da
          // inviare e viene ritentata alla prossima esecuzione.
          const error = `link di pagamento non creato: ${payLinkError}`;
          const logId = await logUnsentEmail(content, g.clientEmail, logMeta, error);
          await logGroupOutcome(g, "FALLITA", g.clientEmail, undefined, error);
          failed++;
          summaryErrors.push(`${line} → ${g.clientEmail}: email NON inviata, ${error}`);
          details.push(groupDetail(g, { outcome: "PAY_LINK_FAILED", error, emailLogId: logId }));
        } else {
          const res = await sendEmail(content, g.clientEmail, {
            ...logMeta,
            dedupeKey: g.emailDedupeKey,
          });
          await logGroupOutcome(g, res.status, g.clientEmail, res.resendId, res.error);
          if (res.skipped) {
            skipped++;
            details.push(groupDetail(g, { outcome: "SKIPPED", emailLogId: res.logId }));
          } else if (res.ok) {
            sent++;
            summarySent.push(`${line} → ${g.clientEmail}`);
            details.push(groupDetail(g, { outcome: "SENT", emailLogId: res.logId }));
          } else {
            failed++;
            summaryErrors.push(`${line} → ${g.clientEmail}: ${res.error ?? "errore"}`);
            details.push(groupDetail(g, { outcome: "FAILED", error: res.error, emailLogId: res.logId }));
          }
        }
      }

      // Cessazione: indipendente dall'esito dell'email, idempotente sullo stato.
      if (g.isCessation) {
        const r = await prisma.subscriptionItem.updateMany({
          where: { id: { in: g.items.map((it) => it.id) }, status: { notIn: [...BLOCKING] } },
          data: { status: "CESSATO" },
        });
        if (r.count > 0) {
          cessations += r.count;
          summaryCessations.push(line);
        }
      }
    } catch (e) {
      // Un errore su un gruppo non blocca gli altri.
      const msg = e instanceof Error ? e.message : String(e);
      console.error(`[cron reminders] errore gruppo (sub ${g.subscriptionId}):`, e);
      failed++;
      summaryErrors.push(`${line}: ${msg}`);
      details.push(groupDetail(g, { outcome: "ERROR", error: msg }));
    }
  }

  // ── 2b. Solleciti primo pagamento (nessuna cessazione automatica) ─────────
  const fp = await runFirstPaymentActions(firstPaymentPlan);
  sent += fp.sent;
  failed += fp.failed;
  skipped += fp.skipped;
  details.push(...fp.details);

  const backlogLines = plan.backlog.map(
    (b) =>
      `${b.item.subscription.client.ragioneSociale?.trim() || b.item.subscription.client.name} · ${withEndClient(serviceLabel(b.item), b.item.endClientName)} · ${milestoneLabel(b)} non inviata da ${b.daysLate} gg · scadenza ${formatDate(b.item.endDate)} · ${formatEur(renewalChargePriceCents(b.item) * b.item.quantity, b.item.currency)} netti`,
  );
  details.push(...autoChargeTodayDetails(plan));
  details.push(...backlogDetails(plan));

  // ── 3. Riepilogo admin (solo se qualcosa è partito o è fallito) ───────────
  if (sent + failed > 0) {
    await sendEmail(
      buildCronSummaryEmail({
        subject: `[Radar] Riepilogo reminder ${formatDate(now)}: ${sent} inviati${failed ? `, ${failed} errori` : ""}`,
        title: "Riepilogo cron reminder",
        intro: `Esecuzione del ${now.toLocaleString("it-IT", { timeZone: "Europe/Rome" })}: ${sent} email inviate, ${failed} errori, ${skipped} già inviate/saltate.`,
        sections: [
          { heading: "Email inviate", lines: summarySent },
          { heading: "Errori", lines: summaryErrors },
          { heading: "Servizi cessati per morosità", lines: summaryCessations },
          { heading: "Solleciti primo pagamento", lines: fp.summarySent },
          { heading: "Errori solleciti primo pagamento", lines: fp.summaryErrors },
          {
            heading: `Arretrati esclusi (milestone non inviata da più di ${REMINDER_RECOVERY_DAYS} giorni — nessuna email)`,
            lines: backlogLines,
          },
        ],
      }),
      undefined,
      { type: "ADMIN_SUMMARY", trigger: "CRON" },
    );
  }

  // ── 4. Retention EmailLog ──────────────────────────────────────────────────
  let emailLogsPurged = 0;
  try {
    emailLogsPurged = await purgeOldEmailLogs(now);
  } catch (e) {
    console.error("[cron reminders] retention EmailLog fallita:", e);
  }

  return {
    dryRun: false,
    candidates: plan.candidates,
    sent,
    skipped,
    failed,
    statusUpdated,
    cessations,
    backlog: plan.backlog.length,
    emailLogsPurged,
    details,
  };
}
