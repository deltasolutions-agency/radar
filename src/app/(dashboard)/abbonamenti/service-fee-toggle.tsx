"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import {
  DEFAULT_SERVICE_FEE_BPS,
  formatServiceFeeRate,
  parseServiceFeePercent,
} from "@/lib/service-fee";

/** "2,5" a partire dai punti base, per precompilare il campo. */
function bpsToInput(bps: number | null): string {
  if (bps == null) return "";
  return (bps / 100).toLocaleString("it-IT", { maximumFractionDigits: 2, useGrouping: false });
}

/**
 * Costi di servizio dell'abbonamento (Subscription.serviceFeeEnabled +
 * serviceFeeRateBps). Il toggle salva IMMEDIATAMENTE (PATCH diretta); con il
 * toggle acceso si sceglie l'aliquota: standard 1,5% oppure personalizzata
 * (sostituisce l'1,5%), salvata con il pulsante "Salva".
 */
export function ServiceFeeToggle({
  subscriptionId,
  initialEnabled,
  initialRateBps,
}: {
  subscriptionId: string;
  initialEnabled: boolean;
  initialRateBps: number | null;
}) {
  const router = useRouter();
  const [enabled, setEnabled] = useState(initialEnabled);
  const [rateBps, setRateBps] = useState<number | null>(initialRateBps);
  const [custom, setCustom] = useState(initialRateBps != null);
  const [input, setInput] = useState(bpsToInput(initialRateBps));
  const [pending, setPending] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function patch(body: Record<string, unknown>): Promise<boolean> {
    setPending(true);
    setSaved(false);
    setError(null);
    try {
      const res = await fetch(`/api/subscriptions/${subscriptionId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const b = await res.json().catch(() => ({}));
        setError(b.error ?? "Salvataggio non riuscito");
        setPending(false);
        return false;
      }
      setPending(false);
      setSaved(true);
      router.refresh();
      setTimeout(() => setSaved(false), 2500);
      return true;
    } catch {
      setError("Errore di rete");
      setPending(false);
      return false;
    }
  }

  async function onToggle(next: boolean) {
    // Aggiornamento ottimistico; rollback in caso di errore.
    setEnabled(next);
    if (!(await patch({ serviceFeeEnabled: next }))) setEnabled(!next);
  }

  async function chooseStandard() {
    setCustom(false);
    if (rateBps == null) return;
    if (await patch({ serviceFeeRateBps: null })) setRateBps(null);
    else setCustom(true);
  }

  async function saveCustom() {
    const bps = parseServiceFeePercent(input);
    if (bps == null) {
      setError("Percentuale non valida: da 0,01 a 20, massimo due decimali");
      return;
    }
    if (bps === rateBps) return;
    if (await patch({ serviceFeeRateBps: bps })) {
      setRateBps(bps);
      setInput(bpsToInput(bps));
    }
  }

  return (
    <div>
      <label className="inline-flex cursor-pointer items-center gap-2.5">
        <span className="relative inline-block h-6 w-11 shrink-0">
          <input
            type="checkbox"
            className="peer sr-only"
            checked={enabled}
            disabled={pending}
            onChange={(e) => onToggle(e.target.checked)}
          />
          <span className="absolute inset-0 rounded-full bg-slate-300 transition peer-checked:bg-brand peer-disabled:opacity-60" />
          <span className="absolute left-0.5 top-0.5 h-5 w-5 rounded-full bg-white shadow transition peer-checked:translate-x-5" />
        </span>
        <span className="text-sm text-ink">
          {enabled ? `Attivi · ${formatServiceFeeRate(rateBps)}` : "Disattivi"}
        </span>
        {pending ? (
          <span className="text-xs text-slate-400">Salvataggio…</span>
        ) : saved ? (
          <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-600">
            <svg
              width="13"
              height="13"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="3"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M20 6L9 17l-5-5" />
            </svg>
            Salvato
          </span>
        ) : null}
      </label>

      {enabled ? (
        <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
          <label className="inline-flex items-center gap-1.5">
            <input
              type="radio"
              name={`fee-rate-${subscriptionId}`}
              checked={!custom}
              disabled={pending}
              onChange={chooseStandard}
            />
            Standard {formatServiceFeeRate(DEFAULT_SERVICE_FEE_BPS)}
          </label>
          <label className="inline-flex items-center gap-1.5">
            <input
              type="radio"
              name={`fee-rate-${subscriptionId}`}
              checked={custom}
              disabled={pending}
              onChange={() => setCustom(true)}
            />
            Personalizzata
          </label>
          {custom ? (
            <span className="inline-flex items-center gap-1.5">
              <input
                type="text"
                inputMode="decimal"
                className="field w-20 py-1 text-right font-mono"
                placeholder="2,5"
                value={input}
                disabled={pending}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    saveCustom();
                  }
                }}
              />
              <span className="text-slate-500">%</span>
              <button
                type="button"
                className="btn-ghost px-2.5 py-1 text-xs"
                disabled={pending}
                onClick={saveCustom}
              >
                Salva
              </button>
            </span>
          ) : null}
        </div>
      ) : null}

      {error ? (
        <p className="mt-1 text-xs font-medium text-red-600">{error}</p>
      ) : null}
      <p className="mt-1 text-xs text-slate-500">
        Se attivo, aggiunge un costo di servizio ai pagamenti con carta di questo
        abbonamento: 1,5% standard oppure una percentuale personalizzata. Al
        cliente la voce compare senza percentuale.
      </p>
    </div>
  );
}
