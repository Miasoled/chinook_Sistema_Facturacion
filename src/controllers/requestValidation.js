const { invalidField, isRecord, MAX_ID, parseId } = require("../domain/invoiceRules");

function rejectUnknownFields(value, allowed, field) {
  if (Object.keys(value).some(key => !allowed.includes(key))) {
    throw invalidField(field, "La solicitud incluye campos no admitidos.");
  }
}

function readJsonBody(req, allowed, { optional = false } = {}) {
  const body = req.body;
  const length = req.headers["content-length"];
  const hasPayload = req.headers["transfer-encoding"] || (length !== undefined && !/^0+$/.test(length));
  if (!hasPayload && optional) return undefined;
  if (!hasPayload || !isRecord(body)) throw invalidField("body", "El cuerpo debe ser un objeto JSON.");
  rejectUnknownFields(body, allowed, "body");
  return body;
}

function parseRouteId(value) {
  // La conversión se aplica solo a texto decimal, sin espacios ni otros formatos.
  return parseId(typeof value === "string" && /^[0-9]+$/.test(value) ? Number(value) : NaN, "id");
}

function parsePage(value, limit) {
  if (value === undefined) return 1;
  const page = typeof value === "string" && /^[0-9]+$/.test(value) ? Number(value) : NaN;
  // Las consultas de conteo devuelven un integer de PostgreSQL.
  if (!Number.isSafeInteger(page) || page < 1 || page > Math.ceil(MAX_ID / limit)) {
    throw invalidField("pagina", "La página debe ser un entero positivo dentro del rango admitido.");
  }
  return page;
}

module.exports = { parseRouteId, parsePage, readJsonBody, rejectUnknownFields };
