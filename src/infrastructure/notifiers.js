// Implementaciones concretas del contrato Notifier: notify(notificacion).
class ConsoleNotifier {
  notify(notification) {
    const message = `${notification.asunto}. Factura ${notification.facturaId}. Total: $${notification.total}`;
    console.log(`[NOTIFICACIÓN] ${message}`);
    return { canal: "CONSOLA", facturaId: notification.facturaId, estado: "ENVIADA", mensaje: message };
  }
}

class MemoryNotifier {
  constructor() { this.notifications = []; }

  notify(notification) {
    const result = {
      canal: "MEMORIA", facturaId: notification.facturaId, estado: "ENVIADA",
      mensaje: `${notification.asunto}: notificación almacenada para la factura ${notification.facturaId}`,
    };
    this.notifications.unshift({ ...result, fecha: new Date().toISOString() });
    this.notifications.length = Math.min(this.notifications.length, 50);
    return result;
  }

  list() { return [...this.notifications]; }
}

module.exports = { ConsoleNotifier, MemoryNotifier };
