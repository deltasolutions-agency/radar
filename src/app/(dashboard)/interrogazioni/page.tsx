import Link from "next/link";
import { getAdminSession } from "@/lib/auth";
import { listQueries } from "@/lib/interrogazioni/queries";
import { QUERY_GROUP_LABELS, sentenceParts, type QueryGroup } from "@/lib/interrogazioni/types";

export const dynamic = "force-dynamic";

// Catalogo delle domande pre-formate, raggruppate per tema.
export default async function InterrogazioniPage() {
  if (!(await getAdminSession())) {
    return (
      <p className="rounded-lg bg-amber-50 px-4 py-3 text-sm text-amber-800">
        Sezione riservata agli amministratori.
      </p>
    );
  }
  const queries = listQueries();
  const groups = Object.keys(QUERY_GROUP_LABELS) as QueryGroup[];

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Interrogazioni</h1>
        <p className="mt-1 text-sm text-slate-500">
          Domande pronte su margini, fatturazione e incassi. Scegli una domanda e cambia i valori evidenziati.
        </p>
      </div>

      {groups.map((g) => {
        const list = queries.filter((q) => q.group === g);
        if (!list.length) return null;
        return (
          <section key={g}>
            <h2 className="mono-label mb-3">{QUERY_GROUP_LABELS[g]}</h2>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {list.map((q) => (
                <Link
                  key={q.id}
                  href={`/interrogazioni/${q.id}`}
                  className="card group flex flex-col gap-2 p-5 transition hover:border-slate-300 hover:shadow-sm"
                >
                  <span className="text-[15px] font-medium leading-snug text-ink">
                    {sentenceParts(q.sentence).map((p, i) =>
                      typeof p === "string" ? (
                        <span key={i}>{p}</span>
                      ) : (
                        <span key={i} className="rounded bg-brand/10 px-1 text-brand">
                          …
                        </span>
                      ),
                    )}
                  </span>
                  <span className="text-xs text-slate-500">{q.description}</span>
                </Link>
              ))}
            </div>
          </section>
        );
      })}
    </div>
  );
}
