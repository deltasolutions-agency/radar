-- Fase 36: notifiche al cliente.
-- Abbonamento creato senza inviare email al cliente: resta "da notificare"
-- finché non viene incluso in una email dalla scheda cliente (o archiviato).
ALTER TABLE "subscriptions" ADD COLUMN "notifyPending" BOOLEAN NOT NULL DEFAULT false;
-- Email composta dall'admin dalla scheda cliente.
ALTER TYPE "EmailLogType" ADD VALUE 'CLIENT_MESSAGE';
