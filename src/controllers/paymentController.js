const { ConflictError, DomainError } = require("../domain/errors");
const { PAYMENT_MODES } = require("../config/payment");
const { invalidField } = require("../domain/invoiceRules");
const { readJsonBody } = require("./requestValidation");

// Estado operativo del canal de pagos (Circuit Breaker + proveedor externo).
function createPaymentController({ circuitBreaker, providerAdmin }) {
  async function providerStatus() {
    try { return await providerAdmin.getStatus(); }
    catch (error) {
      if (!(error instanceof DomainError)) throw error;
      return { available: false, error: error.publicMessage };
    }
  }

  async function obtenerEstado(req, res) {
    return res.json({ circuitBreaker: circuitBreaker.obtenerEstado(), proveedor: await providerStatus() });
  }

  // Solo para el entorno de verificación: simula la caída o recuperación del proveedor.
  async function configurarProveedor(req, res, allowModes) {
    const { available, mode } = readJsonBody(req, allowModes === true ? ["available", "mode"] : ["available"]);
    if (mode !== undefined) {
      if (available !== undefined || !PAYMENT_MODES.includes(mode)) throw invalidField("mode", "Indique un único modo admitido.");
      await providerAdmin.setMode(mode);
    } else {
      if (typeof available !== "boolean") throw invalidField("available", "available debe ser booleano");
      await providerAdmin.setAvailability(available);
    }
    return res.json({
      mensaje: "Configuración del proveedor aplicada.",
      circuitBreaker: circuitBreaker.obtenerEstado(), proveedor: await providerStatus(),
    });
  }

  async function sondearProveedor(req, res) {
    readJsonBody(req, [], { optional: true });
    const provider = await providerAdmin.getStatus();
    if (provider.mode !== "NORMAL") throw new ConflictError("Restaure el modo NORMAL antes de sondear el circuito.");
    // Sin factura asociada ni acceso al repositorio de pagos.
    await circuitBreaker.pay(1, null);
    return res.json({ circuitBreaker: circuitBreaker.obtenerEstado() });
  }

  return { obtenerEstado, configurarProveedor, sondearProveedor };
}

module.exports = { createPaymentController };
