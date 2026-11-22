function respond(res, okMessage, failMessage, passed, resultado) {
  return res.status(passed ? 200 : 500).json({ mensaje: passed ? okMessage : failMessage, resultado });
}

// Verificaciones ACID sobre el código real de facturación.
function createVerificationController({ acidVerification }) {
  async function run(res, label, task) {
    try { return await task(); }
    catch (error) {
      console.error(`Error en verificación de ${label}:`, error.message);
      return res.status(500).json({ mensaje: `No se pudo completar la verificación de ${label}` });
    }
  }

  return {
    verificarAtomicidad: (req, res) => run(res, "atomicidad", async () => {
      const r = await acidVerification.verifyAtomicity();
      return respond(res, "ROLLBACK comprobado correctamente", "La verificación de atomicidad falló", r.atomicidadComprobada, r);
    }),
    verificarConsistencia: (req, res) => run(res, "consistencia", async () => {
      const r = await acidVerification.verifyConsistency();
      return respond(res, "Consistencia comprobada correctamente", "La verificación de consistencia falló", r.consistente, r);
    }),
    verificarAislamiento: (req, res) => run(res, "aislamiento", async () => {
      const r = await acidVerification.verifyIsolation();
      return respond(res, "Aislamiento comprobado correctamente", "La verificación de aislamiento falló", r.aislamientoComprobado, r);
    }),
    verificarCobroConcurrente: (req, res) => run(res, "cobro concurrente", async () => {
      const r = await acidVerification.verifyConcurrentPayment();
      return respond(res, "Solo uno de los dos cobros simultáneos se registró", "La verificación de cobro concurrente falló", r.cobroUnico, r);
    }),
  };
}

module.exports = { createVerificationController };
