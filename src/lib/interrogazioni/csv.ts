import "server-only";
import { csvAmount } from "@/lib/payments-csv";
import type { Cell, QueryResult } from "./types";

// CSV di un risultato (stesso formato dell'export Pagamenti: ";" e virgola
// decimale, BOM UTF-8 per Excel). Numeri chiave in testa, poi le tabelle.

function esc(v: string): string {
  return /[;"\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

function cellText(c: Cell): string {
  switch (c.t) {
    case "money":
      return csvAmount(c.v);
    case "int":
      return String(c.v);
    case "pct":
      return c.v === null ? "" : c.v.toFixed(2).replace(".", ",");
    case "date":
      return c.v.split("-").reverse().join("/");
    default:
      return c.v;
  }
}

export function resultToCsv(title: string, r: QueryResult): string {
  const lines: string[][] = [[title], []];
  for (const k of r.kpis) lines.push([k.label, cellText(k.value)]);
  for (const s of r.sections) {
    lines.push([]);
    if (s.title) lines.push([s.title]);
    lines.push(s.columns.map((c) => c.label));
    for (const row of s.rows) lines.push(row.cells.map(cellText));
    if (s.total) lines.push(s.total.map(cellText));
  }
  if (r.notes.length) {
    lines.push([]);
    for (const n of r.notes) lines.push([n]);
  }
  return "﻿" + lines.map((l) => l.map(esc).join(";")).join("\r\n") + "\r\n";
}
