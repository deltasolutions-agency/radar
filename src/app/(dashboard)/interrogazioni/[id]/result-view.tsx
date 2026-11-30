import Link from "next/link";
import { formatEur } from "@/lib/format";
import { formatPercent } from "@/lib/costs";
import type { Cell, Kpi, QueryResult, RowTone, Section } from "@/lib/interrogazioni/types";
import { ResultChart } from "./result-chart";

const KPI_TONE: Record<NonNullable<Kpi["tone"]>, string> = {
  good: "text-emerald-700",
  warn: "text-amber-700",
  bad: "text-red-700",
};

const ROW_TONE: Record<RowTone, string> = {
  bad: "bg-red-50/70",
  warn: "bg-amber-50/70",
  muted: "text-slate-400",
};

function formatDay(ymd: string): string {
  return ymd.split("-").reverse().join("/");
}

function CellView({ c }: { c: Cell }) {
  switch (c.t) {
    case "money":
      return <span className={c.v < 0 ? "text-red-700" : undefined}>{formatEur(c.v)}</span>;
    case "int":
      return <>{c.v}</>;
    case "pct":
      return <>{c.v === null ? "—" : formatPercent(c.v)}</>;
    case "date":
      return <span className="font-mono text-[13px]">{formatDay(c.v)}</span>;
    default:
      return (
        <>
          {c.href ? (
            <Link href={c.href} className="font-medium text-ink hover:underline">
              {c.v}
            </Link>
          ) : (
            c.v
          )}
          {c.hint ? <span className="block text-xs text-slate-400">{c.hint}</span> : null}
        </>
      );
  }
}

function SectionTable({ s }: { s: Section }) {
  return (
    <div className="card overflow-hidden">
      {s.title ? <h2 className="mono-label border-b border-line px-5 py-3">{s.title}</h2> : null}
      {s.rows.length === 0 ? (
        <p className="px-5 py-6 text-sm text-slate-500">{s.empty ?? "Nessun dato."}</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-line text-left">
                {s.columns.map((c, i) => (
                  <th
                    key={i}
                    className={`whitespace-nowrap px-4 py-2.5 font-mono text-xs font-medium uppercase tracking-wide text-slate-500 ${c.align === "right" ? "text-right" : ""}`}
                  >
                    {c.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {s.rows.map((r, ri) => (
                <tr key={ri} className={`border-b border-line/70 last:border-0 ${r.tone ? ROW_TONE[r.tone] : ""}`}>
                  {r.cells.map((c, ci) => (
                    <td
                      key={ci}
                      className={`px-4 py-2.5 align-top ${s.columns[ci]?.align === "right" ? "whitespace-nowrap text-right tabular-nums" : ""}`}
                    >
                      <CellView c={c} />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
            {s.total ? (
              <tfoot>
                <tr className="border-t-2 border-line bg-canvas/60 font-semibold">
                  {s.total.map((c, ci) => (
                    <td
                      key={ci}
                      className={`px-4 py-2.5 ${s.columns[ci]?.align === "right" ? "whitespace-nowrap text-right tabular-nums" : ""}`}
                    >
                      <CellView c={c} />
                    </td>
                  ))}
                </tr>
              </tfoot>
            ) : null}
          </table>
        </div>
      )}
    </div>
  );
}

export function ResultView({ result }: { result: QueryResult }) {
  if (result.prompt) {
    return <p className="card px-5 py-6 text-sm text-slate-500">{result.prompt}</p>;
  }
  return (
    <div className="space-y-6">
      {result.kpis.length ? (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {result.kpis.map((k) => (
            <div key={k.label} className="card p-5">
              <div className="mono-label">{k.label}</div>
              <div className={`mt-2 text-2xl font-semibold tabular-nums ${k.tone ? KPI_TONE[k.tone] : ""}`}>
                <CellView c={k.value} />
              </div>
              {k.hint ? <div className="mt-1 text-xs text-slate-500">{k.hint}</div> : null}
            </div>
          ))}
        </div>
      ) : null}

      {result.chart && result.chart.data.some((d) => d.values.some((v) => v !== 0)) ? (
        <div className="card p-5">
          <h2 className="mono-label mb-2">{result.chart.title}</h2>
          <ResultChart chart={result.chart} />
        </div>
      ) : null}

      {result.sections.map((s, i) => (
        <SectionTable key={i} s={s} />
      ))}

      {result.notes.length ? (
        <ul className="space-y-1 text-xs text-slate-500">
          {result.notes.map((n, i) => (
            <li key={i}>· {n}</li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
