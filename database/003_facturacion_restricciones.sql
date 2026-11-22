-- Reglas de consistencia garantizadas por PostgreSQL, además de la validación
-- de la aplicación: aunque alguien se salte la API, la base rechaza datos inválidos.
-- Idempotente: solo crea cada restricción si todavía no existe.
BEGIN;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ck_invoiceline_quantity_positive') THEN
    ALTER TABLE public."InvoiceLine"
      ADD CONSTRAINT ck_invoiceline_quantity_positive CHECK ("Quantity" > 0);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ck_invoiceline_unitprice_nonnegative') THEN
    ALTER TABLE public."InvoiceLine"
      ADD CONSTRAINT ck_invoiceline_unitprice_nonnegative CHECK ("UnitPrice" >= 0);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ck_invoice_total_nonnegative') THEN
    ALTER TABLE public."Invoice"
      ADD CONSTRAINT ck_invoice_total_nonnegative CHECK ("Total" >= 0);
  END IF;
END
$$;

COMMIT;
