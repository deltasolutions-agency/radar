import Link from "next/link";
import { notFound } from "next/navigation";
import { loadComposerData } from "@/lib/client-message";
import { EmailComposer } from "./email-composer";

export const dynamic = "force-dynamic";

// Scheda cliente → "Invia email": una mail per uno o più abbonamenti.
export default async function ClienteEmailPage({
  params,
  searchParams,
}: {
  params: { id: string };
  searchParams: { abbonamenti?: string };
}) {
  const data = await loadComposerData(params.id);
  if (!data) notFound();

  // Preselezione: dall'URL (?abbonamenti=a,b) oppure quelli "da notificare".
  const fromUrl = (searchParams.abbonamenti ?? "").split(",").filter(Boolean);
  const valid = new Set(data.subs.map((s) => s.id));
  const preselected = fromUrl.filter((id) => valid.has(id));
  const initial = preselected.length ? preselected : data.subs.filter((s) => s.notifyPending).map((s) => s.id);

  return (
    <div className="space-y-6">
      <div>
        <Link href={`/clienti/${data.client.id}`} className="text-sm text-slate-500 hover:underline">
          ← {data.client.name}
        </Link>
        <h1 className="mt-1 text-2xl font-semibold tracking-tight">Invia email al cliente</h1>
        <p className="mt-1 text-sm text-slate-500">
          Una sola mail per uno o più abbonamenti: scegli cosa includere, guarda l&apos;anteprima e invia.
        </p>
      </div>
      {!data.client.email ? (
        <p className="rounded-lg bg-amber-50 px-4 py-3 text-sm text-amber-800">
          Il cliente non ha un indirizzo email: aggiungilo da Modifica.
        </p>
      ) : (
        <EmailComposer
          client={data.client}
          subs={data.subs}
          receipts={data.receipts}
          defaultSubject={data.defaultSubject}
          initialSelected={initial}
        />
      )}
    </div>
  );
}
