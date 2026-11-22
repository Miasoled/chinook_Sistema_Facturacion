
BEGIN;

-- Secuencia de identificadores para Invoice
CREATE SEQUENCE IF NOT EXISTS public.chinook_invoice_id_seq
AS integer;

ALTER SEQUENCE public.chinook_invoice_id_seq
OWNED BY public."Invoice"."InvoiceId";

ALTER TABLE public."Invoice"
ALTER COLUMN "InvoiceId"
SET DEFAULT nextval('public.chinook_invoice_id_seq'::regclass);

-- Secuencia de identificadores para InvoiceLine
CREATE SEQUENCE IF NOT EXISTS public.chinook_invoice_line_id_seq
AS integer;

ALTER SEQUENCE public.chinook_invoice_line_id_seq
OWNED BY public."InvoiceLine"."InvoiceLineId";

ALTER TABLE public."InvoiceLine"
ALTER COLUMN "InvoiceLineId"
SET DEFAULT nextval('public.chinook_invoice_line_id_seq'::regclass);

-- Ajustar las secuencias a los datos existentes
SELECT setval(
    'public.chinook_invoice_id_seq',
    COALESCE((SELECT MAX("InvoiceId") FROM public."Invoice"), 1),
    (SELECT COUNT(*) > 0 FROM public."Invoice")
);

SELECT setval(
    'public.chinook_invoice_line_id_seq',
    COALESCE((SELECT MAX("InvoiceLineId") FROM public."InvoiceLine"), 1),
    (SELECT COUNT(*) > 0 FROM public."InvoiceLine")
);

COMMIT;
