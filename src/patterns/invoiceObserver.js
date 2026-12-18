const { EventEmitter } = require("node:events");
const { log, errorFields, getRequestId } = require("../infrastructure/logger");

// Observer: los eventos se publican DESPUÉS del COMMIT; los suscriptores
// (auditoría y notificaciones) reaccionan sin que los casos de uso los conozcan.
const INVOICE_EVENTS = Object.freeze({
  CREATED: "FACTURA_CONFIRMADA",
  UPDATED: "FACTURA_ACTUALIZADA",
  DELETED: "FACTURA_ELIMINADA",
  PAID: "FACTURA_PAGADA",
});

const SUBJECTS = {
  [INVOICE_EVENTS.CREATED]: "Factura confirmada",
  [INVOICE_EVENTS.UPDATED]: "Factura actualizada",
  [INVOICE_EVENTS.DELETED]: "Factura eliminada",
  [INVOICE_EVENTS.PAID]: "Factura cobrada",
};

class InvoiceObserver {
  constructor({ notificationService }) {
    this.emitter = new EventEmitter();
    this.history = [];

    // Suscriptor 1: auditoría de todas las operaciones confirmadas.
    for (const event of Object.values(INVOICE_EVENTS)) {
      this.subscribe(event, (payload, actor) => {
        this.record("AUDITORIA", `${SUBJECTS[event]} (${event}) por ${actor?.usuario ?? "sistema"}`, payload.facturaId, actor);
      });
    }

    // Suscriptor 2: notificación al cliente cuando la factura se emite o se cobra.
    for (const event of [INVOICE_EVENTS.CREATED, INVOICE_EVENTS.PAID]) {
      this.subscribe(event, (payload, actor) => {
        const results = notificationService.notify({
          facturaId: payload.facturaId, total: payload.total, asunto: SUBJECTS[event],
        });
        this.record("NOTIFICACION", `${SUBJECTS[event]}: ${results.length} canales notificados`, payload.facturaId, actor);
      });
    }
  }

  subscribe(event, handler) {
    // Un suscriptor con errores no debe afectar a los demás ni a la operación ya confirmada.
    this.emitter.on(event, (payload, actor) => {
      try { handler(payload, actor); } catch (error) { log("error", "observer.subscriber.failure", errorFields(error)); }
    });
  }

  record(type, message, invoiceId = null, actor = null) {
    this.history.unshift({
      tipo: type, mensaje: message, facturaId: invoiceId,
      usuarioId: actor?.id ?? null, usuario: actor?.usuario ?? null, ip: null,
      requestId: getRequestId() ?? null, fecha: new Date().toISOString(),
    });
    this.history.length = Math.min(this.history.length, 100);
  }

  publish(event, payload, actor = null) {
    this.emitter.emit(event, payload, actor);
  }

  recordAccess(message, invoiceId = null, actor = null) { this.record("PROXY", message, invoiceId, actor); }

  recordRejection(message, invoiceId = null, actor = null) { this.record("RECHAZO", message, invoiceId, actor); }

  listEvents() { return [...this.history]; }

  listSubscriptions() {
    return Object.values(INVOICE_EVENTS).map(event => ({ evento: event, suscriptores: this.emitter.listenerCount(event) }));
  }
}

module.exports = { InvoiceObserver, INVOICE_EVENTS };
