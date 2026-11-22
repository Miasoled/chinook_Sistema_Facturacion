// Estado operativo del canal de pagos (Circuit Breaker + proveedor externo).
function createPaymentController({ circuitBreaker, providerAdmin }) {
  async function providerStatus() {
    try { return await providerAdmin.getStatus(); }
    catch (error) { return { available: false, error: error.message }; }
  }

  async function obtenerEstado(req, res) {
    return res.json({ circuitBreaker: circuitBreaker.obtenerEstado(), proveedor: await providerStatus() });
  }

  // Solo para el entorno de verificación: simula la caída o recuperación del proveedor.
  async function configurarProveedor(req, res) {
    if (typeof req.body?.available !== "boolean") return res.status(400).json({ mensaje: "available debe ser booleano" });
    try {
      await providerAdmin.setAvailability(req.body.available);
      return res.json({
        mensaje: req.body.available ? "Proveedor disponible" : "Proveedor fuera de servicio",
        circuitBreaker: circuitBreaker.obtenerEstado(), proveedor: await providerStatus(),
      });
    } catch (error) {
      return res.status(503).json({ mensaje: error.message });
    }
  }

  return { obtenerEstado, configurarProveedor };
}

module.exports = { createPaymentController };
