import { NextResponse } from "next/server";
import { withApi, error, requireAdmin } from "@/lib/api";
import { loadVigilantesReportData } from "@/lib/vigilantes/report-data";
import { buildVigilantesReportPdf } from "@/lib/vigilantes/report-pdf";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = { params: { id: string } };

// GET /api/vigilantes/sites/[id]/report — report PDF di quanto rilevato dal
// monitoraggio (carta intestata Delta Solutions Agency). Solo admin.
export function GET(req: Request, { params }: Params) {
  return withApi(async () => {
    await requireAdmin();
    const data = await loadVigilantesReportData(params.id);
    if (!data) return error("Sito non trovato", 404);
    const pdf = await buildVigilantesReportPdf(data);
    const day = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Rome" }).format(data.generatedAt);
    const slug = data.site.name.toLowerCase().replace(/[^a-z0-9.-]+/g, "-").replace(/^-+|-+$/g, "") || "sito";
    const inline = new URL(req.url).searchParams.get("view") === "1";
    return new NextResponse(Buffer.from(pdf), {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `${inline ? "inline" : "attachment"}; filename="Report-Vigilantes-${slug}-${day}.pdf"`,
        "Cache-Control": "no-store",
      },
    });
  });
}
