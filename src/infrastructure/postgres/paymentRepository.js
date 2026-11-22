class PaymentRepository {
  constructor(database) { this.database = database; }

  async findByInvoice(client, invoiceId) {
    const result = await client.query(
      `SELECT "InvoicePaymentId", "InvoiceId", "Amount", "ProviderReference", "PaidAt"
       FROM "InvoicePayment" WHERE "InvoiceId" = $1`, [invoiceId]);
    return result.rows[0] || null;
  }

  async insert(client, { invoiceId, amount, reference }) {
    const result = await client.query(
      `INSERT INTO "InvoicePayment" ("InvoiceId", "Amount", "ProviderReference")
       VALUES ($1, $2, $3) RETURNING "InvoicePaymentId", "PaidAt"`,
      [invoiceId, amount, reference]);
    return result.rows[0];
  }

  async countByInvoice(invoiceId) {
    const result = await this.database.query(
      `SELECT COUNT(*)::int AS total FROM "InvoicePayment" WHERE "InvoiceId" = $1`, [invoiceId]);
    return result.rows[0].total;
  }

  // Solo para limpiar las facturas temporales de la verificación de concurrencia.
  async deleteByInvoice(client, invoiceId) {
    const result = await client.query(`DELETE FROM "InvoicePayment" WHERE "InvoiceId" = $1`, [invoiceId]);
    return result.rowCount;
  }
}

module.exports = { PaymentRepository };
