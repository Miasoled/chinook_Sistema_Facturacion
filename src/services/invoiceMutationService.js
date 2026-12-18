const { NotFoundError, ConflictError } = require("../domain/errors");
const { invalidField, isRecord, parseId, parseQuantity, isOriginalInvoice, ORIGINAL_INVOICE_LIMIT } = require("../domain/invoiceRules");
const { requireContract } = require("../domain/contracts");

// Casos de uso: editar un detalle y eliminar una factura.
// Ambos bloquean la factura (SELECT ... FOR UPDATE) para aislar operaciones concurrentes.
class InvoiceMutationService {
  constructor({ transactionManager, invoices, payments }) {
    this.transactionManager = requireContract("InvoiceMutationService", "TransactionManager", transactionManager);
    this.invoices = requireContract("InvoiceMutationService", "InvoiceEditor", invoices);
    this.payments = requireContract("InvoiceMutationService", "PaymentStore", payments);
  }

  async lockEditable(tx, invoiceId) {
    const invoice = await this.invoices.lock(tx, invoiceId);
    if (!invoice) throw new NotFoundError("La factura no existe");
    if (isOriginalInvoice(invoiceId)) {
      throw new ConflictError(`No se pueden modificar las facturas originales de Chinook (1-${ORIGINAL_INVOICE_LIMIT})`);
    }
    if (await this.payments.findByInvoice(tx, invoiceId)) {
      throw new ConflictError("La factura ya fue cobrada y no se puede modificar");
    }
    return invoice;
  }

  async editLine(invoiceValue, data) {
    const invoiceId = parseId(invoiceValue, "id");
    if (!isRecord(data)) throw invalidField("body", "El cuerpo debe ser un objeto JSON.");
    const lineId = parseId(data.detalleId, "detalleId");
    const quantity = parseQuantity(data.cantidad);
    return this.transactionManager.run(async (tx) => {
      await this.lockEditable(tx, invoiceId);
      const total = await this.invoices.updateLineAndTotal(tx, { invoiceId, lineId, quantity });
      if (total === false) throw new NotFoundError("El detalle no existe en esta factura");
      return { facturaId: invoiceId, detalleId: lineId, cantidad: quantity, total, transaccion: "COMMIT" };
    });
  }

  async delete(invoiceValue) {
    const invoiceId = parseId(invoiceValue, "id");
    return this.transactionManager.run(async (tx) => {
      const invoice = await this.lockEditable(tx, invoiceId);
      const deletedLines = await this.invoices.delete(tx, invoiceId);
      return {
        facturaId: invoiceId, total: invoice.Total, detallesEliminados: deletedLines,
        mensaje: "Factura eliminada correctamente", transaccion: "COMMIT",
      };
    });
  }
}

module.exports = { InvoiceMutationService };
