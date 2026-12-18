const { ValidationError } = require("./errors");

// La base Chinook trae 412 facturas históricas que no deben alterarse.
const ORIGINAL_INVOICE_LIMIT = 412;
const MAX_LINES = 20;
const MIN_QUANTITY = 1;
const MAX_QUANTITY = 10;
const MAX_ID = 2147483647;
const MAX_TOTAL_CENTS = 9999999999; // Invoice.Total es numeric(10,2).

function invalidField(field, message) {
  return new ValidationError(message, { details: [{ field, message }] });
}

function parseId(value, field) {
  if (!Number.isInteger(value) || value < 1 || value > MAX_ID) {
    throw invalidField(field, "El identificador debe ser un entero entre 1 y 2147483647.");
  }
  return value;
}

function parseQuantity(value, field = "cantidad") {
  if (!Number.isInteger(value) || value < MIN_QUANTITY || value > MAX_QUANTITY) {
    throw invalidField(field, `La cantidad debe ser un número entero entre ${MIN_QUANTITY} y ${MAX_QUANTITY}.`);
  }
  return value;
}

function isRecord(value) {
  return value !== null && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype;
}

function isOriginalInvoice(invoiceId) {
  return invoiceId <= ORIGINAL_INVOICE_LIMIT;
}

// Una factura solo es editable si no es histórica y aún no fue cobrada.
function isEditable(invoiceId, paid) {
  return !isOriginalInvoice(invoiceId) && !paid;
}

module.exports = {
  ORIGINAL_INVOICE_LIMIT, MAX_LINES, MIN_QUANTITY, MAX_QUANTITY, MAX_ID, MAX_TOTAL_CENTS,
  invalidField, isRecord, parseId, parseQuantity, isOriginalInvoice, isEditable,
};
