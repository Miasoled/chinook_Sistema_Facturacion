// Auditoría real de facturación: eventos registrados por el Proxy y los observadores.
function createAuditController({ observer }) {
  return function listarAuditoria(req, res) {
    const eventos = observer.listEvents();
    return res.status(200).json({
      mensaje: "Auditoría de facturación", total: eventos.length,
      suscripciones: observer.listSubscriptions(), eventos,
    });
  };
}

module.exports = { createAuditController };
