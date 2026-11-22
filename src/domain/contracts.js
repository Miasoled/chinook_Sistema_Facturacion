// Contratos pequeños (ISP) de los que dependen los servicios (DIP).
// Cada servicio verifica en su constructor que lo inyectado cumple el contrato,
// y cada verificación queda registrada como evidencia de la arquitectura real.
const CONTRACTS = Object.freeze({
  TransactionManager: ["run"],
  CustomerReader: ["findById"],
  TrackCatalog: ["findByIds"],
  InvoiceWriter: ["insert", "insertLines"],
  InvoiceEditor: ["lock", "updateLineAndTotal", "delete"],
  PaymentStore: ["findByInvoice", "insert"],
  PaymentGateway: ["pay"],
  Notifier: ["notify"],
  InvoiceEvents: ["publish", "recordAccess", "recordRejection"],
});

const bindings = new Map();

function implementationName(implementation) {
  return implementation?.constructor?.name || typeof implementation;
}

function requireContract(consumer, contractName, implementation) {
  const methods = CONTRACTS[contractName];
  if (!methods) throw new TypeError(`Contrato desconocido: ${contractName}`);
  const missing = methods.filter(method => typeof implementation?.[method] !== "function");
  if (missing.length) {
    throw new TypeError(`${consumer} requiere ${contractName}; falta: ${missing.join(", ")}`);
  }
  const implementacion = implementationName(implementation);
  bindings.set(`${consumer}|${contractName}|${implementacion}`, {
    consumidor: consumer, contrato: contractName, metodos: [...methods], implementacion,
  });
  return implementation;
}

function listBindings() {
  return [...bindings.values()];
}

module.exports = { CONTRACTS, requireContract, listBindings };
