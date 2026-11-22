-- Registro de cobros de facturas.
-- Consistencia: un único cobro por factura (UNIQUE), importe positivo (CHECK)
-- y una factura cobrada no puede eliminarse (FOREIGN KEY ... ON DELETE RESTRICT).
BEGIN;

CREATE TABLE IF NOT EXISTS public."InvoicePayment" (
    "InvoicePaymentId" integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    "InvoiceId" integer NOT NULL UNIQUE
        REFERENCES public."Invoice" ("InvoiceId") ON DELETE RESTRICT,
    "Amount" numeric(10,2) NOT NULL CHECK ("Amount" > 0),
    "ProviderReference" character varying(60) NOT NULL,
    "PaidAt" timestamp without time zone NOT NULL DEFAULT NOW()
);

COMMIT;
