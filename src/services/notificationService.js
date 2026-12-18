const { requireContract } = require("../domain/contracts");
const { log, errorFields } = require("../infrastructure/logger");

// Envía una notificación por todos los canales registrados.
// OCP: se agregan canales nuevos registrando otro Notifier, sin tocar este servicio.
// LSP: cualquier Notifier que cumpla notify(notificacion) es intercambiable.
class NotificationService {
  constructor(notifiers = []) {
    this.notifiers = [];
    this.history = [];
    notifiers.forEach(notifier => this.register(notifier));
  }

  register(notifier) {
    this.notifiers.push(requireContract("NotificationService", "Notifier", notifier));
  }

  notify(notification) {
    const results = [];
    for (const notifier of this.notifiers) {
      try {
        const result = notifier.notify(notification);
        if (!result || typeof result.canal !== "string" || result.facturaId !== notification.facturaId
          || result.estado !== "ENVIADA" || typeof result.mensaje !== "string") {
          throw new TypeError("El notificador devolvió un resultado inválido");
        }
        results.push(result);
        this.history.unshift({ ...result, fecha: new Date().toISOString() });
      } catch (error) { log("error", "notification.failure", errorFields(error)); }
    }
    this.history.length = Math.min(this.history.length, 50);
    return results;
  }

  report() {
    const channels = [...new Set(this.history.map(item => item.canal))];
    return {
      contrato: "notify(notificacion)", implementaciones: this.notifiers.map(item => item.constructor.name),
      notificaciones: [...this.history], canales: channels, total: this.history.length,
      sustitucionObservada: channels.length > 1,
    };
  }
}

module.exports = { NotificationService };
