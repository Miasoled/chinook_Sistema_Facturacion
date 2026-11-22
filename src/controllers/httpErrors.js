const { DomainError } = require("../domain/errors");

// Traduce errores de dominio a respuestas HTTP; el resto se registra y se oculta al cliente.
function sendError(res, error, context, fallbackMessage = "Ocurrió un error interno") {
  if (error instanceof DomainError) return res.status(error.statusCode).json({ mensaje: error.message });
  console.error(`${context}:`, error.message);
  return res.status(500).json({ mensaje: fallbackMessage });
}

module.exports = { sendError };
