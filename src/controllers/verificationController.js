const { DomainError } = require("../domain/errors");
const { readJsonBody } = require("./requestValidation");

function respond(res, okMessage, failMessage, passed, resultado) {
  if (!passed) throw new DomainError(failMessage, 500, "VERIFICATION_FAILED");
  return res.status(200).json({ mensaje: okMessage, resultado });
}

// Verificaciones ACID sobre el código real de facturación.
function createVerificationController({ acidVerification }) {
  return {
    verificarAtomicidad: async (req, res) => {
      readJsonBody(req, [], { optional: true });
      const r = await acidVerification.verifyAtomicity();
      return respond(res, "ROLLBACK comprobado correctamente", "La verificación de atomicidad falló", r.atomicidadComprobada, r);
    },
    verificarConsistencia: async (req, res) => {
      readJsonBody(req, [], { optional: true });
      const r = await acidVerification.verifyConsistency();
      return respond(res, "Consistencia comprobada correctamente", "La verificación de consistencia falló", r.consistente, r);
    },
    verificarAislamiento: async (req, res) => {
      readJsonBody(req, [], { optional: true });
      const r = await acidVerification.verifyIsolation();
      return respond(res, "Aislamiento comprobado correctamente", "La verificación de aislamiento falló", r.aislamientoComprobado, r);
    },
    verificarCobroConcurrente: async (req, res) => {
      readJsonBody(req, [], { optional: true });
      const r = await acidVerification.verifyConcurrentPayment();
      return respond(res, "Solo uno de los dos cobros simultáneos se registró", "La verificación de cobro concurrente falló", r.cobroUnico, r);
    },
  };
}

module.exports = { createVerificationController };
