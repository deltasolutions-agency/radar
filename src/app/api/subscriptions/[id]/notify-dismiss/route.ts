import type { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import { json, error, withApi, requireSession } from "@/lib/api";

type Params = { params: { id: string } };

// POST /api/subscriptions/[id]/notify-dismiss — toglie il segno "da notificare"
// senza inviare nulla (es. cliente avvisato a voce). Registrato in AdminActionLog.
export function POST(_req: NextRequest, { params }: Params) {
  return withApi(async () => {
    const session = await requireSession();
    const sub = await prisma.subscription.findUnique({
      where: { id: params.id },
      select: { id: true, notifyPending: true },
    });
    if (!sub) return error("Abbonamento non trovato", 404);
    if (!sub.notifyPending) return json({ ok: true });
    await prisma.$transaction([
      prisma.subscription.update({ where: { id: sub.id }, data: { notifyPending: false } }),
      prisma.adminActionLog.create({
        data: {
          userId: session.sub,
          userEmail: session.email,
          action: "SUBSCRIPTION_NOTIFY_DISMISS",
          entityType: "Subscription",
          entityId: sub.id,
        },
      }),
    ]);
    return json({ ok: true });
  });
}
