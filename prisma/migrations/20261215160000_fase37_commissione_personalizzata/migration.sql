-- Commissione personalizzata per abbonamento: aliquota in punti base
-- (150 = 1,5%). NULL = aliquota standard 1,5%. Colonna nullable, nessun
-- dato esistente modificato.
ALTER TABLE "Subscription" ADD COLUMN "serviceFeeRateBps" INTEGER;
