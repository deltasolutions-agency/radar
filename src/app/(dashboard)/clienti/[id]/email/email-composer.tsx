"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { formatEur } from "@/lib/format";
import { PREFERRED_METHOD_LABELS, type PreferredMethod } from "@/lib/preferred-payment";
import type { ComposerReceipt, ComposerSub } from "@/lib/client-message";

type Include = { services: boolean; payments: boolean; billing: boolean; letter: boolean };

const day = (ymd: string) => ymd.split("-").reverse().join("/");

export function EmailComposer({
  client,
  subs,
  receipts,
  defaultSubject,
  initialSelected,
}: {
  client: { id: string; name: string; email: string; locale: string; welcomeSent: boolean };
  subs: ComposerSub[];
  receipts: ComposerReceipt[];
  defaultSubject: string;
  initialSelected: string[];
}) {
  const router = useRouter();
  const [selected, setSelected] = useState<Set<string>>(new Set(initialSelected));
  const [include, setInclude] = useState<Include>({
    services: true,
    payments: true,
    billing: false,
    letter: !client.welcomeSent,
  });
  const [receiptSel, setReceiptSel] = useState<Set<string>>(
    new Set(receipts.filter((r) => !r.sentToClient).map((r) => r.paymentId)),
  );
  const [subject, setSubject] = useState(defaultSubject);
  const [message, setMessage] = useState("");

  const [preview, setPreview] = useState<{ html: string; attachments: string[]; warnings: string[] } | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [sentTo, setSentTo] = useState<string | null>(null);

  const visibleReceipts = useMemo(() => receipts.filter((r) => selected.has(r.subscriptionId)), [receipts, selected]);
  const selectedSubs = subs.filter((s) => selected.has(s.id));
  const anyPayable = selectedSubs.some((s) => s.payable);

  const body = useMemo(
    () => ({
      subscriptionIds: [...selected],
      subject,
      message,
      include: { ...include, payments: include.payments && anyPayable },
      receiptPaymentIds: visibleReceipts.filter((r) => receiptSel.has(r.paymentId)).map((r) => r.paymentId),
    }),
    [selected, subject, message, include, anyPayable, visibleReceipts, receiptSel],
  );

  // Anteprima aggiornata a ogni modifica (con un piccolo ritardo).
  const seq = useRef(0);
  useEffect(() => {
    setConfirming(false);
    const n = ++seq.current;
    const t = setTimeout(async () => {
      setLoading(true);
      try {
        const res = await fetch(`/api/clients/${client.id}/message`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ...body, mode: "preview" }),
        });
        const out = await res.json().catch(() => ({}));
        if (n !== seq.current) return;
        if (!res.ok) {
          setPreview(null);
          setPreviewError(out.error ?? "Anteprima non disponibile");
        } else {
          setPreview({ html: out.html, attachments: out.attachments ?? [], warnings: out.warnings ?? [] });
          setPreviewError(null);
        }
      } catch {
        if (n === seq.current) setPreviewError("Errore di rete");
      } finally {
        if (n === seq.current) setLoading(false);
      }
    }, 500);
    return () => clearTimeout(t);
  }, [body, client.id]);

  async function send() {
    setSending(true);
    setSendError(null);
    try {
      const res = await fetch(`/api/clients/${client.id}/message`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...body, mode: "send" }),
      });
      const out = await res.json().catch(() => ({}));
      if (!res.ok || !out.sent) {
        setSendError(out.error ?? "Invio non riuscito");
        setSending(false);
        setConfirming(false);
        return;
      }
      setSentTo(out.to);
      router.refresh();
    } catch {
      setSendError("Errore di rete");
      setSending(false);
      setConfirming(false);
    }
  }

  function toggle<T>(set: Set<T>, v: T): Set<T> {
    const next = new Set(set);
    if (next.has(v)) next.delete(v);
    else next.add(v);
    return next;
  }

  if (sentTo) {
    return (
      <div className="card space-y-3 p-6">
        <p className="text-sm text-emerald-800">
          Email inviata a <b>{sentTo}</b>. La trovi nel Log email; gli abbonamenti inclusi non sono più &quot;da notificare&quot;.
        </p>
        <div className="flex gap-2">
          <Link href={`/clienti/${client.id}`} className="btn-primary">
            Torna al cliente
          </Link>
          <Link href="/log?tab=email" className="btn-ghost">
            Log email
          </Link>
        </div>
      </div>
    );
  }

  const canSend = !!preview && !previewError && subject.trim().length > 0 && !loading;

  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.05fr)]">
      <div className="space-y-6">
        {/* Abbonamenti */}
        <section className="card p-5">
          <h2 className="mono-label mb-3">Abbonamenti da includere</h2>
          {subs.length === 0 ? (
            <p className="text-sm text-slate-500">Il cliente non ha abbonamenti.</p>
          ) : (
            <ul className="space-y-2">
              {subs.map((s) => (
                <li key={s.id}>
                  <label
                    className={`flex cursor-pointer items-start gap-3 rounded-lg border p-3 text-sm transition ${
                      selected.has(s.id) ? "border-brand/40 bg-brand/5" : "border-line bg-white hover:border-slate-300"
                    }`}
                  >
                    <input
                      type="checkbox"
                      className="mt-0.5"
                      checked={selected.has(s.id)}
                      onChange={() => setSelected(toggle(selected, s.id))}
                    />
                    <span className="min-w-0 flex-1">
                      <span className="flex flex-wrap items-center gap-2">
                        <span className="font-medium text-ink">{s.label}</span>
                        {s.notifyPending ? (
                          <span className="rounded-md border border-amber-200 bg-amber-50 px-1.5 py-0.5 text-xs font-medium text-amber-800">
                            Da notificare
                          </span>
                        ) : null}
                        {s.state === "PENDING_FIRST_PAYMENT" ? (
                          <span className="rounded-md border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-xs text-slate-600">
                            In attesa di pagamento
                          </span>
                        ) : null}
                        <span className="text-xs text-slate-500">
                          {PREFERRED_METHOD_LABELS[s.method as PreferredMethod] ?? s.method}
                        </span>
                      </span>
                      <span className="mt-1 block text-xs text-slate-500">
                        {s.items.map((it) => `${it.name} (scad. ${day(it.endYmd)})`).join(" · ") || "—"}
                      </span>
                      <span className="mt-1 block text-xs">
                        {s.payable ? (
                          <span className="text-brand">
                            Link: {s.payable.kind === "ACTIVATION" ? "primo pagamento" : "rinnovo in attesa"} ·{" "}
                            {formatEur(s.payable.netCents, s.payable.currency)} + IVA
                          </span>
                        ) : (
                          <span className="text-slate-400">Nessun link di pagamento: {s.noLinkReason}</span>
                        )}
                      </span>
                    </span>
                    <Link
                      href={`/abbonamenti/${s.id}`}
                      className="shrink-0 text-xs text-slate-400 hover:text-ink hover:underline"
                      onClick={(e) => e.stopPropagation()}
                    >
                      apri
                    </Link>
                  </label>
                </li>
              ))}
            </ul>
          )}
        </section>

        {/* Contenuti */}
        <section className="card space-y-2.5 p-5">
          <h2 className="mono-label mb-1">Cosa mettere nella mail</h2>
          <Check
            checked={include.services}
            onChange={(v) => setInclude({ ...include, services: v })}
            label="Riepilogo dei servizi"
            hint="Servizi, periodicità, scadenze e prezzi netti degli abbonamenti scelti."
          />
          <Check
            checked={include.payments && anyPayable}
            disabled={!anyPayable}
            onChange={(v) => setInclude({ ...include, payments: v })}
            label="Link di pagamento"
            hint={
              anyPayable
                ? "Un pulsante \"Paga ora\" per ogni abbonamento con un pagamento da fare. I link si creano all'invio."
                : "Nessun abbonamento scelto ha un pagamento con carta da fare."
            }
          />
          <Check
            checked={include.billing}
            onChange={(v) => setInclude({ ...include, billing: v })}
            label="Dati di fatturazione"
            hint="I dati del cliente con il link per verificarli o correggerli."
          />
          <Check
            checked={include.letter}
            onChange={(v) => setInclude({ ...include, letter: v })}
            label="Lettera di benvenuto PDF in allegato"
            hint={client.welcomeSent ? "Il cliente l'ha già ricevuta con il benvenuto." : "Il cliente non ha ancora ricevuto il benvenuto."}
          />
        </section>

        {/* Ricevute */}
        {visibleReceipts.length ? (
          <section className="card p-5">
            <h2 className="mono-label mb-3">Ricevute (ultimi 6 mesi)</h2>
            <ul className="space-y-1.5">
              {visibleReceipts.map((r) => (
                <li key={r.paymentId}>
                  <label className="flex cursor-pointer items-start gap-2.5 text-sm">
                    <input
                      type="checkbox"
                      className="mt-0.5"
                      checked={receiptSel.has(r.paymentId)}
                      onChange={() => setReceiptSel(toggle(receiptSel, r.paymentId))}
                    />
                    <span>
                      <span className="font-mono text-xs">{r.number}</span> · {day(r.paidYmd)} ·{" "}
                      {formatEur(r.totalCents, r.currency)}
                      <span className="block text-xs text-slate-500">
                        {r.label}
                        {r.sentToClient ? " · già inviata al cliente" : " · mai inviata al cliente"}
                      </span>
                    </span>
                  </label>
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        {/* Testo */}
        <section className="card space-y-4 p-5">
          <div>
            <label htmlFor="subject" className="field-label">
              Oggetto
            </label>
            <input id="subject" className="field" value={subject} onChange={(e) => setSubject(e.target.value)} maxLength={200} />
          </div>
          <div>
            <label htmlFor="message" className="field-label">
              Messaggio
            </label>
            <textarea
              id="message"
              className="field min-h-[160px]"
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              maxLength={10000}
              placeholder="Scrivi qui il testo. Il saluto «Ciao …» e la firma vengono aggiunti in automatico."
            />
            <p className="mt-1 text-xs text-slate-500">
              Lingua del cliente: {client.locale === "EN" ? "inglese" : "italiano"} (titoli e blocchi della mail). Una riga
              vuota crea un nuovo paragrafo.
            </p>
          </div>
        </section>
      </div>

      {/* Anteprima + invio */}
      <div className="lg:sticky lg:top-[80px] lg:self-start">
        <div className="card overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-5 py-3">
            <div className="min-w-0 text-sm">
              <div className="mono-label">Anteprima</div>
              <div className="truncate text-slate-600">
                A: <b className="text-ink">{client.email}</b>
                {preview?.attachments.length ? <> · 📎 {preview.attachments.join(", ")}</> : null}
              </div>
            </div>
            {loading ? <span className="text-xs text-slate-400">Aggiorno…</span> : null}
          </div>
          {previewError ? (
            <p className="px-5 py-8 text-sm text-slate-500">{previewError}</p>
          ) : preview ? (
            <iframe
              title="Anteprima email"
              srcDoc={`<html><body style="margin:0;padding:16px;background:#f4f1ea">${preview.html}</body></html>`}
              className="h-[560px] w-full bg-canvas"
              sandbox=""
            />
          ) : (
            <p className="px-5 py-8 text-sm text-slate-400">Preparo l&apos;anteprima…</p>
          )}
          {preview?.warnings.length ? (
            <ul className="border-t border-line px-5 py-2 text-xs text-amber-800">
              {preview.warnings.map((w) => (
                <li key={w}>{w}</li>
              ))}
            </ul>
          ) : null}
          <div className="flex flex-wrap items-center justify-end gap-3 border-t border-line px-5 py-3">
            {sendError ? <span className="mr-auto text-sm text-red-700">{sendError}</span> : null}
            {confirming ? (
              <>
                <span className="text-sm text-slate-600">Inviare a {client.email}?</span>
                <button type="button" className="btn-ghost" onClick={() => setConfirming(false)} disabled={sending}>
                  Annulla
                </button>
                <button type="button" className="btn-primary" onClick={send} disabled={sending}>
                  {sending ? "Invio…" : "Conferma invio"}
                </button>
              </>
            ) : (
              <button type="button" className="btn-primary" disabled={!canSend} onClick={() => setConfirming(true)}>
                Invia email
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function Check({
  checked,
  onChange,
  label,
  hint,
  disabled,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
  hint: string;
  disabled?: boolean;
}) {
  return (
    <label className={`flex items-start gap-2.5 text-sm ${disabled ? "opacity-60" : "cursor-pointer"}`}>
      <input type="checkbox" className="mt-0.5" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span>
        {label}
        <span className="mt-0.5 block text-xs text-slate-500">{hint}</span>
      </span>
    </label>
  );
}
