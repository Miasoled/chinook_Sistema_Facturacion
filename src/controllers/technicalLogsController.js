const { invalidField } = require("../domain/invoiceRules");
const { rejectUnknownFields } = require("./requestValidation");
const { levels, messages, uuid } = require("../infrastructure/logger");

function createTechnicalLogsController(logger) {
  return (req, res) => {
    const query = req.query;
    rejectUnknownFields(query, ["requestId", "level", "status", "event", "limit"], "query");
    const { requestId, level, status, event, limit } = query;
    if (requestId !== undefined && (typeof requestId !== "string" || !uuid.test(requestId))) {
      throw invalidField("requestId", "Se requiere un UUID de solicitud válido.");
    }
    if (level !== undefined && !levels.includes(level)) throw invalidField("level", "Nivel no admitido.");
    if (status !== undefined && (typeof status !== "string" || !/^[1-5][0-9]{2}$/.test(status))) {
      throw invalidField("status", "Se requiere un código HTTP válido.");
    }
    if (event !== undefined && (typeof event !== "string" || !Object.hasOwn(messages, event))) {
      throw invalidField("event", "Evento no admitido.");
    }
    if (limit !== undefined && (typeof limit !== "string" || !/^(?:[1-9][0-9]?|100)$/.test(limit))) {
      throw invalidField("limit", "El límite debe ser un entero entre 1 y 100.");
    }
    return res.json({ registros: logger.recent({
      requestId: requestId?.toLowerCase(), level, event, status: status === undefined ? undefined : Number(status),
      limit: limit === undefined ? 25 : Number(limit),
    }) });
  };
}

module.exports = { createTechnicalLogsController };
