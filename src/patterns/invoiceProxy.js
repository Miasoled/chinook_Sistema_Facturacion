const { requireContract } = require("../domain/contracts");
const { UnauthorizedError } = require("../domain/errors");
const { INVOICE_EVENTS } = require("./invoiceObserver");

const USER_PATTERN = /^[\p{L}\p{N} ._-]{2,40}$/u;

// Proxy: única puerta de entrada a las operaciones que modifican facturas.
//  Cliente        → InvoiceController (HTTP)
//  Proxy          → InvoiceProxy (valida acceso, registra quién/cuándo, publica eventos)
//  Servicio real  → InvoiceService, InvoiceMutationService, InvoicePaymentService
// Expone la misma interfaz que los servicios reales (create, editLine, delete, pay)
// más el actor que ejecuta la operación.
class InvoiceProxy {
  constructor({ invoiceService, invoiceMutations, invoicePayments, events }) {
    this.invoiceService = invoiceService;
    this.invoiceMutations = invoiceMutations;
    this.invoicePayments = invoicePayments;
    this.events = requireContract("InvoiceProxy", "InvoiceEvents", events);
  }

  // Validación de acceso: toda operación de escritura debe identificar a su usuario.
  authorize(operation, invoiceId, actor) {
    const usuario = String(actor?.usuario ?? "").trim();
    if (!USER_PATTERN.test(usuario)) {
      const ip = actor?.ip || "desconocida";
      this.events.recordRejection(`${operation} sin usuario identificado (IP ${ip})`, invoiceId, { usuario: null, ip });
      throw new UnauthorizedError("Identifica al usuario que ejecuta la operación (2 a 40 caracteres)");
    }
    return { usuario, ip: actor?.ip || "desconocida" };
  }

  async intercept(operation, invoiceId, actor, run, onCommit) {
    const who = this.authorize(operation, invoiceId, actor);
    const startedAt = new Date().toISOString();
    this.events.recordAccess(`${operation} solicitada por ${who.usuario} (IP ${who.ip})`, invoiceId, who);
    console.log(`[PROXY] ${startedAt} ${who.usuario}: ${operation}${invoiceId ? ` factura ${invoiceId}` : ""}`);
    let result;
    try {
      result = await run();
    } catch (error) {
      this.events.recordRejection(`${operation} rechazada: ${error.message}`, invoiceId, who);
      throw error;
    }
    // run() solo resuelve después del COMMIT; aquí la operación ya es durable.
    onCommit(result, who);
    return result;
  }

  create(data, actor) {
    return this.intercept("Registrar factura", null, actor,
      () => this.invoiceService.create(data),
      (invoice, who) => this.events.publish(INVOICE_EVENTS.CREATED, invoice, who));
  }

  editLine(invoiceId, data, actor) {
    return this.intercept("Actualizar detalle", Number(invoiceId) || null, actor,
      () => this.invoiceMutations.editLine(invoiceId, data),
      (result, who) => this.events.publish(INVOICE_EVENTS.UPDATED, result, who));
  }

  delete(invoiceId, actor) {
    return this.intercept("Eliminar factura", Number(invoiceId) || null, actor,
      () => this.invoiceMutations.delete(invoiceId),
      (result, who) => this.events.publish(INVOICE_EVENTS.DELETED, result, who));
  }

  pay(invoiceId, actor) {
    return this.intercept("Cobrar factura", Number(invoiceId) || null, actor,
      () => this.invoicePayments.pay(invoiceId),
      (result, who) => this.events.publish(INVOICE_EVENTS.PAID, { facturaId: result.facturaId, total: result.monto }, who));
  }
}

module.exports = { InvoiceProxy };
