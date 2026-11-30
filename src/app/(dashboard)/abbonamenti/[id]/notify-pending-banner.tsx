"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";

/** Avviso "da notificare": il cliente non ha ancora ricevuto email per questo abbonamento. */
export function NotifyPendingBanner({ subscriptionId, clientId }: { subscriptionId: string; clientId: string }) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function dismiss() {
    setPending(true);
    setError(null);
    const res = await fetch(`/api/subscriptions/${subscriptionId}/notify-dismiss`, { method: "POST" }).catch(() => null);
    if (!res?.ok) {
      setError("Operazione non riuscita");
      setPending(false);
      return;
    }
    router.refresh();
  }

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
      <span>
        <b className="font-semibold">Da notificare:</b> il cliente non ha ancora ricevuto email per questo abbonamento
        (né link di pagamento né ricevuta).
      </span>
      <span className="flex items-center gap-3">
        {error ? <span className="text-xs text-red-700">{error}</span> : null}
        <button
          type="button"
          onClick={dismiss}
          disabled={pending}
          className="text-xs text-amber-800 hover:underline disabled:opacity-60"
          title="Togli l'avviso senza inviare nulla (es. cliente già avvisato a voce)"
        >
          Segna come notificato
        </button>
        <Link href={`/clienti/${clientId}/email?abbonamenti=${subscriptionId}`} className="btn-primary !py-1.5">
          Invia email
        </Link>
      </span>
    </div>
  );
}
