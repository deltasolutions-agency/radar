import type { NextRequest } from "next/server";
import { z } from "zod";
import { json, error, withApi, requireSession } from "@/lib/api";
import { composeClientMessage } from "@/lib/client-message";

type Params = { params: { id: string } };

const schema = z.object({
  mode: z.enum(["preview", "send"]),
  subscriptionIds: z.array(z.string().trim().min(1)).max(50),
  subject: z.string().trim().min(1, "Scrivi l'oggetto").max(200),
  message: z.string().max(10_000).default(""),
  include: z.object({
    services: z.boolean(),
    payments: z.boolean(),
    billing: z.boolean(),
    letter: z.boolean(),
  }),
  receiptPaymentIds: z.array(z.string().trim().min(1)).max(100).default([]),
});

// POST /api/clients/[id]/message — anteprima (nessun effetto) o invio della
// email composta dalla scheda cliente.
export function POST(req: NextRequest, { params }: Params) {
  return withApi(async () => {
    await requireSession();
    const data = schema.parse(await req.json());
    const out = await composeClientMessage(params.id, data, data.mode === "send");
    if (!out.ok) return error(out.error, 400);
    return json({
      sent: !!out.sent,
      to: out.to,
      subject: out.content.subject,
      html: out.content.html,
      attachments: out.attachments,
      warnings: out.warnings,
    });
  });
}
