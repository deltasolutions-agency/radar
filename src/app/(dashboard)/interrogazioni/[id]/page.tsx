import Link from "next/link";
import { notFound } from "next/navigation";
import { getAdminSession } from "@/lib/auth";
import { resolveQuery } from "@/lib/interrogazioni/queries";
import { QUERY_GROUP_LABELS } from "@/lib/interrogazioni/types";
import { QuestionForm } from "./question-form";
import { ResultView } from "./result-view";

export const dynamic = "force-dynamic";

export default async function InterrogazionePage({
  params,
  searchParams,
}: {
  params: { id: string };
  searchParams: Record<string, string | string[] | undefined>;
}) {
  if (!(await getAdminSession())) {
    return (
      <p className="rounded-lg bg-amber-50 px-4 py-3 text-sm text-amber-800">
        Sezione riservata agli amministratori.
      </p>
    );
  }
  const q = await resolveQuery(params.id, searchParams, new Date());
  if (!q) notFound();
  const result = await q.run();
  const qs = new URLSearchParams(q.values).toString();

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link href="/interrogazioni" className="text-sm text-slate-500 hover:text-ink hover:underline">
          ← Interrogazioni
        </Link>
        <span className="mono-label">{QUERY_GROUP_LABELS[q.meta.group]}</span>
      </div>

      <div className="card p-5 sm:p-6">
        <QuestionForm meta={q.meta} values={q.values} />
        <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm text-slate-500">{q.meta.description}</p>
          {!result.prompt ? (
            <a href={`/api/interrogazioni/${q.meta.id}/export${qs ? `?${qs}` : ""}`} className="btn-ghost">
              Esporta CSV
            </a>
          ) : null}
        </div>
      </div>

      <ResultView result={result} />
    </div>
  );
}
