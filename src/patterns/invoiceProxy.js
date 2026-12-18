const { requireContract } = require("../domain/contracts");
const { DomainError, INTERNAL_ERROR_MESSAGE, UnauthorizedError } = require("../domain/errors");
const { INVOICE_EVENTS } = require("./invoiceObserver");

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

  // Las credenciales y permisos se verifican antes de entrar al controlador.
  requireActor(operation, invoiceId, actor) {
    if (!Number.isInteger(actor?.id) || actor.id < 1 || typeof actor.usuario !== "string" || !actor.usuario) {
      this.events.recordRejection(`${operation} sin usuario identificado`, invoiceId);
      throw new UnauthorizedError("Se requiere autenticación válida.");
    }
    return { id: actor.id, usuario: actor.usuario };
  }

  async intercept(operation, invoiceId, actor, run, onCommit) {
    const who = this.requireActor(operation, invoiceId, actor);
    this.events.recordAccess(`${operation} solicitada por ${who.usuario}`, invoiceId, who);
    let result;
    try {
      result = await run();
    } catch (error) {
      const message = error instanceof DomainError ? error.publicMessage : INTERNAL_ERROR_MESSAGE;
      this.events.recordRejection(`${operation} rechazada: ${message}`, invoiceId, who);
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
    return this.intercept("Actualizar detalle", invoiceId, actor,
      () => this.invoiceMutations.editLine(invoiceId, data),
      (result, who) => this.events.publish(INVOICE_EVENTS.UPDATED, result, who));
  }

  delete(invoiceId, actor) {
    return this.intercept("Eliminar factura", invoiceId, actor,
      () => this.invoiceMutations.delete(invoiceId),
      (result, who) => this.events.publish(INVOICE_EVENTS.DELETED, result, who));
  }

  pay(invoiceId, actor) {
    return this.intercept("Cobrar factura", invoiceId, actor,
      () => this.invoicePayments.pay(invoiceId),
      (result, who) => this.events.publish(INVOICE_EVENTS.PAID, { facturaId: result.facturaId, total: result.monto }, who));
  }
}

module.exports = { InvoiceProxy };
