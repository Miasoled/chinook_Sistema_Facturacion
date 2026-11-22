-- Restores the UTF-8 customer names affected by encoding damage in the source dump.
UPDATE public."Customer" AS c
SET "FirstName" = corrected.first_name,
    "LastName" = corrected.last_name
FROM (VALUES
  (1, 'Luís', 'Gonçalves'),
  (2, 'Leonie', 'Köhler'),
  (3, 'François', 'Tremblay'),
  (4, 'Björn', 'Hansen'),
  (5, 'František', 'Wichterlová'),
  (6, 'Helena', 'Holý'),
  (34, 'João', 'Fernandes'),
  (44, 'Terhi', 'Hämäläinen'),
  (45, 'Ladislav', 'Kovács'),
  (49, 'Stanisław', 'Wójcik'),
  (50, 'Enrique', 'Muñoz'),
  (56, 'Diego', 'Gutiérrez')
) AS corrected(customer_id, first_name, last_name)
WHERE c."CustomerId" = corrected.customer_id;
