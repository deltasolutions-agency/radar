import { NextResponse, type NextRequest } from "next/server";
import { withApi, requireAdmin, error } from "@/lib/api";
import { resolveQuery } from "@/lib/interrogazioni/queries";
import { resultToCsv } from "@/lib/interrogazioni/csv";
import { sentenceText } from "@/lib/interrogazioni/types";
import { romeYmd } from "@/lib/rome-time";

export const dynamic = "force-dynamic";

// GET /api/interrogazioni/<id>/export?… — solo admin. CSV della risposta con
// gli stessi parametri della pagina.
export function GET(req: NextRequest, { params }: { params: { id: string } }) {
  return withApi(async () => {
    await requireAdmin();
    const now = new Date();
    const q = await resolveQuery(params.id, Object.fromEntries(req.nextUrl.searchParams), now);
    if (!q) return error("Interrogazione non trovata", 404);
    const result = await q.run();
    const title = sentenceText(q.meta, q.values);
    return new NextResponse(resultToCsv(title, result), {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="interrogazione-${params.id}-${romeYmd(now)}.csv"`,
        "Cache-Control": "no-store",
      },
    });
  });
}
