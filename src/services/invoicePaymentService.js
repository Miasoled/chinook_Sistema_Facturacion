const { NotFoundError, ConflictError } = require("../domain/errors");
const { parseId } = require("../domain/invoiceRules");
const { requireContract } = require("../domain/contracts");

// Caso de uso: cobrar una factura a través del proveedor externo.
// La factura se bloquea (FOR UPDATE) mientras se cobra, de modo que dos cobros
// simultáneos de la misma factura se serializan y el segundo es rechazado.
// El pago se registra en la misma transacción: si falla el registro, se hace ROLLBACK.
class InvoicePaymentService {
  constructor({ transactionManager, invoices, payments, paymentGateway }) {
    this.transactionManager = requireContract("InvoicePaymentService", "TransactionManager", transactionManager);
    this.invoices = requireContract("InvoicePaymentService", "InvoiceEditor", invoices);
    this.payments = requireContract("InvoicePaymentService", "PaymentStore", payments);
    this.paymentGateway = requireContract("InvoicePaymentService", "PaymentGateway", paymentGateway);
  }

  async pay(invoiceValue) {
    const invoiceId = parseId(invoiceValue, "id");
    return this.transactionManager.run(async (tx) => {
      const invoice = await this.invoices.lock(tx, invoiceId);
      if (!invoice) throw new NotFoundError("La factura no existe");
      if (await this.payments.findByInvoice(tx, invoiceId)) throw new ConflictError("La factura ya fue cobrada");
      const amount = Number(invoice.Total);
      if (!Number.isFinite(amount) || amount <= 0) throw new ConflictError("La factura no tiene un importe cobrable");

      const charge = await this.paymentGateway.pay(amount, invoiceId);
      const payment = await this.payments.insert(tx, {
        invoiceId, amount: invoice.Total, reference: charge.codigo,
      });
      return {
        facturaId: invoiceId, monto: invoice.Total, transaccion: "COMMIT",
        pago: { ...charge, fecha: payment.PaidAt },
      };
    });
  }
}

module.exports = { InvoicePaymentService };
