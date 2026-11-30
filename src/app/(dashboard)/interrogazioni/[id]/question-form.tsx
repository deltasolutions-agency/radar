"use client";

import { useTransition } from "react";
import { usePathname, useRouter } from "next/navigation";
import { SearchSelect } from "@/components/search-select";
import { sentenceParts, type ParamMeta, type QueryMeta } from "@/lib/interrogazioni/types";

/** La domanda come frase: i parametri sono tendine dentro il testo. */
export function QuestionForm({ meta, values }: { meta: QueryMeta; values: Record<string, string> }) {
  const router = useRouter();
  const pathname = usePathname();
  const [pending, startTransition] = useTransition();

  function change(key: string, value: string) {
    const next = new URLSearchParams({ ...values, [key]: value });
    startTransition(() => router.replace(`${pathname}?${next.toString()}`, { scroll: false }));
  }

  return (
    <div className="flex flex-wrap items-center gap-x-1.5 gap-y-2 text-xl font-semibold leading-relaxed tracking-tight sm:text-2xl">
      {sentenceParts(meta.sentence).map((p, i) => {
        if (typeof p === "string") return <span key={i}>{p}</span>;
        const param = meta.params.find((x) => x.key === p.param);
        if (!param) return null;
        return <ParamInput key={i} param={param} value={values[param.key] ?? ""} onChange={(v) => change(param.key, v)} />;
      })}
      {pending ? <span className="ml-2 text-sm font-normal text-slate-400">Calcolo…</span> : null}
    </div>
  );
}

function ParamInput({ param, value, onChange }: { param: ParamMeta; value: string; onChange: (v: string) => void }) {
  if (param.searchable) {
    return (
      <SearchSelect
        ariaLabel={param.label}
        value={value}
        onChange={(v) => v && onChange(v)}
        options={param.options.map((o) => ({ value: o.value, label: o.label, hint: o.group }))}
        allowEmpty={false}
        placeholder={`Scegli: ${param.label.toLowerCase()}…`}
        className="min-w-[240px] text-base font-normal"
      />
    );
  }
  const groups = [...new Set(param.options.map((o) => o.group).filter(Boolean))] as string[];
  return (
    <select
      aria-label={param.label}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      className="cursor-pointer rounded-lg border border-brand/30 bg-brand/10 px-2 py-0.5 text-brand outline-none transition hover:border-brand/60 focus:ring-2 focus:ring-brand/25"
    >
      {groups.length
        ? groups.map((g) => (
            <optgroup key={g} label={g}>
              {param.options
                .filter((o) => o.group === g)
                .map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
            </optgroup>
          ))
        : param.options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
    </select>
  );
}
