"use client";

import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { formatEur } from "@/lib/format";
import type { Chart } from "@/lib/interrogazioni/types";

/** Barre in euro (valori in centesimi), una serie per colore. */
export function ResultChart({ chart }: { chart: Chart }) {
  const data = chart.data.map((d) => ({
    label: d.label,
    ...Object.fromEntries(chart.series.map((s, i) => [s.label, (d.values[i] ?? 0) / 100])),
  }));
  return (
    <ResponsiveContainer width="100%" height={260}>
      <BarChart data={data} margin={{ top: 8, right: 8, left: 8, bottom: 0 }}>
        <CartesianGrid vertical={false} stroke="#e7e2d8" />
        <XAxis dataKey="label" tickLine={false} axisLine={false} tick={{ fontSize: 12, fill: "#64748b" }} />
        <YAxis
          tickLine={false}
          axisLine={false}
          width={70}
          tick={{ fontSize: 12, fill: "#64748b" }}
          tickFormatter={(v: number) => `${Math.round(v).toLocaleString("it-IT")} €`}
        />
        <Tooltip
          formatter={(v) => formatEur(Math.round(Number(v) * 100))}
          cursor={{ fill: "rgba(43,127,255,0.06)" }}
        />
        {chart.series.length > 1 ? <Legend wrapperStyle={{ fontSize: 12 }} /> : null}
        {chart.series.map((s) => (
          <Bar key={s.label} dataKey={s.label} fill={s.color} radius={[4, 4, 0, 0]} maxBarSize={44} />
        ))}
      </BarChart>
    </ResponsiveContainer>
  );
}
