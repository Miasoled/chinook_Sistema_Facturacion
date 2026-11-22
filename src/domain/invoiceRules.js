const { ValidationError } = require("./errors");

// La base Chinook trae 412 facturas históricas que no deben alterarse.
const ORIGINAL_INVOICE_LIMIT = 412;
const MAX_LINES = 20;
const MIN_QUANTITY = 1;
const MAX_QUANTITY = 10;

function parseId(value, label) {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id < 1) throw new ValidationError(`${label} no válido`);
  return id;
}

function parseQuantity(value) {
  const quantity = Number(value);
  if (!Number.isSafeInteger(quantity) || quantity < MIN_QUANTITY || quantity > MAX_QUANTITY) {
    throw new ValidationError(`La cantidad debe estar entre ${MIN_QUANTITY} y ${MAX_QUANTITY}`);
  }
  return quantity;
}

function isOriginalInvoice(invoiceId) {
  return invoiceId <= ORIGINAL_INVOICE_LIMIT;
}

// Una factura solo es editable si no es histórica y aún no fue cobrada.
function isEditable(invoiceId, paid) {
  return !isOriginalInvoice(invoiceId) && !paid;
}

module.exports = {
  ORIGINAL_INVOICE_LIMIT, MAX_LINES, MIN_QUANTITY, MAX_QUANTITY,
  parseId, parseQuantity, isOriginalInvoice, isEditable,
};
