const { invalidField, MAX_TOTAL_CENTS } = require("../../domain/invoiceRules");

class InvoiceRepository {
  constructor(database) { this.database = database; }

  async insert(client, { customerId, customer, total }) {
    const result = await client.query(
      `INSERT INTO "Invoice" ("CustomerId", "InvoiceDate", "BillingAddress",
         "BillingCity", "BillingState", "BillingCountry", "BillingPostalCode", "Total")
       VALUES ($1, NOW(), $2, $3, $4, $5, $6, $7)
       RETURNING "InvoiceId", "InvoiceDate", "Total"`,
      [customerId, customer.Address, customer.City, customer.State,
        customer.Country, customer.PostalCode, total]);
    return result.rows[0];
  }

  async insertLines(client, invoiceId, lines) {
    const result = await client.query(
      `INSERT INTO "InvoiceLine" ("InvoiceId", "TrackId", "UnitPrice", "Quantity")
       SELECT $1::integer, data."TrackId", data."UnitPrice", data."Quantity"
       FROM UNNEST($2::integer[], $3::numeric[], $4::integer[])
       AS data("TrackId", "UnitPrice", "Quantity") RETURNING "InvoiceLineId"`,
      [invoiceId, lines.map(x => x.trackId),
        lines.map(x => (x.priceCents / 100).toFixed(2)), lines.map(x => x.quantity)]);
    if (result.rowCount !== lines.length) throw new Error("No se registraron todos los detalles");
  }

  async list({ limit, offset }) {
    const count = await this.database.query(`SELECT COUNT(*)::int AS total FROM "Invoice"`);
    const invoices = await this.database.query(
      `SELECT i."InvoiceId", i."InvoiceDate", i."Total", i."BillingCountry",
              c."CustomerId", c."FirstName", c."LastName",
              COUNT(il."InvoiceLineId")::int AS "CantidadDetalles",
              EXISTS (SELECT 1 FROM "InvoicePayment" p WHERE p."InvoiceId" = i."InvoiceId") AS "Pagada"
       FROM "Invoice" i JOIN "Customer" c ON c."CustomerId" = i."CustomerId"
       LEFT JOIN "InvoiceLine" il ON il."InvoiceId" = i."InvoiceId"
       GROUP BY i."InvoiceId", c."CustomerId" ORDER BY i."InvoiceId" DESC
       LIMIT $1 OFFSET $2`, [limit, offset]);
    return { total: count.rows[0].total, invoices: invoices.rows };
  }

  async findDetail(id) {
    const invoice = await this.database.query(
      `SELECT i."InvoiceId", i."InvoiceDate", i."Total", i."BillingAddress",
              i."BillingCity", i."BillingCountry", c."CustomerId", c."FirstName",
              c."LastName", c."Email",
              p."ProviderReference" AS "ReferenciaPago", p."PaidAt" AS "FechaPago"
       FROM "Invoice" i
       JOIN "Customer" c ON c."CustomerId" = i."CustomerId"
       LEFT JOIN "InvoicePayment" p ON p."InvoiceId" = i."InvoiceId"
       WHERE i."InvoiceId" = $1`, [id]);
    if (!invoice.rowCount) return null;
    const lines = await this.database.query(
      `SELECT il."InvoiceLineId", il."TrackId", t."Name" AS "Cancion",
              il."UnitPrice", il."Quantity", il."UnitPrice" * il."Quantity" AS "Subtotal"
       FROM "InvoiceLine" il JOIN "Track" t ON t."TrackId" = il."TrackId"
       WHERE il."InvoiceId" = $1 ORDER BY il."InvoiceLineId"`, [id]);
    return { invoice: invoice.rows[0], lines: lines.rows };
  }

  // Bloqueo pesimista: serializa ediciones, eliminaciones y cobros de una misma factura.
  async lock(client, invoiceId) {
    const result = await client.query(
      `SELECT "InvoiceId", "Total" FROM "Invoice" WHERE "InvoiceId" = $1 FOR UPDATE`, [invoiceId]);
    return result.rows[0] || null;
  }

  async updateLineAndTotal(client, { invoiceId, lineId, quantity }) {
    const updated = await client.query(
      `UPDATE "InvoiceLine" SET "Quantity" = $1
       WHERE "InvoiceLineId" = $2 AND "InvoiceId" = $3 RETURNING "InvoiceLineId"`,
      [quantity, lineId, invoiceId]);
    if (!updated.rowCount) return false;
    const total = await client.query(
      `SELECT COALESCE(SUM("UnitPrice" * "Quantity"), 0.00) AS total
       FROM "InvoiceLine" WHERE "InvoiceId" = $1`, [invoiceId]);
    const amount = total.rows[0].total;
    if (Math.round(Number(amount) * 100) > MAX_TOTAL_CENTS) {
      throw invalidField("cantidad", "La cantidad supera el importe máximo de una factura.");
    }
    await client.query(`UPDATE "Invoice" SET "Total" = $1 WHERE "InvoiceId" = $2`,
      [amount, invoiceId]);
    return amount;
  }

  async delete(client, invoiceId) {
    const lines = await client.query(`DELETE FROM "InvoiceLine" WHERE "InvoiceId" = $1`, [invoiceId]);
    await client.query(`DELETE FROM "Invoice" WHERE "InvoiceId" = $1`, [invoiceId]);
    return lines.rowCount;
  }

  // Consultas de verificación de integridad (usadas por la verificación ACID).
  async countAll() {
    const result = await this.database.query(`SELECT COUNT(*)::int AS total FROM "Invoice"`);
    return result.rows[0].total;
  }

  async countPersisted(invoiceId) {
    const result = await this.database.query(
      `SELECT (SELECT COUNT(*)::int FROM "Invoice" WHERE "InvoiceId" = $1) AS invoices,
              (SELECT COUNT(*)::int FROM "InvoiceLine" WHERE "InvoiceId" = $1) AS lines`, [invoiceId]);
    return result.rows[0];
  }

  async countWithoutCustomer() {
    const result = await this.database.query(
      `SELECT COUNT(*)::int AS total FROM "Invoice" i
       LEFT JOIN "Customer" c ON c."CustomerId" = i."CustomerId"
       WHERE c."CustomerId" IS NULL`);
    return result.rows[0].total;
  }

  async countTotalMismatches(invoiceId) {
    const result = await this.database.query(
      `SELECT i."Total", COALESCE(SUM(il."UnitPrice" * il."Quantity"), 0)::numeric(10,2) AS "TotalDetalles"
       FROM "Invoice" i LEFT JOIN "InvoiceLine" il ON il."InvoiceId" = i."InvoiceId"
       WHERE i."InvoiceId" = $1 GROUP BY i."InvoiceId"`, [invoiceId]);
    return result.rows[0] || null;
  }
}

module.exports = { InvoiceRepository };
