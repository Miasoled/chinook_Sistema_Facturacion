const { ValidationError } = require("../domain/errors");
const { MAX_LINES, parseId, parseQuantity } = require("../domain/invoiceRules");
const { requireContract } = require("../domain/contracts");

function validateRequest(data) {
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new ValidationError("La solicitud debe ser un objeto");
  const customerId = Number(data.clienteId);
  if (!Number.isSafeInteger(customerId) || customerId < 1) throw new ValidationError("El cliente no es válido");
  if (!Array.isArray(data.detalles) || data.detalles.length < 1 || data.detalles.length > MAX_LINES) {
    throw new ValidationError(`Debes seleccionar entre 1 y ${MAX_LINES} canciones`);
  }
  const seen = new Set();
  const tracks = data.detalles.map((line) => {
    if (!line || typeof line !== "object" || Array.isArray(line)) throw new ValidationError("Cada detalle debe ser un objeto válido");
    const trackId = parseId(line.trackId, "Identificador de canción");
    const quantity = parseQuantity(line.cantidad);
    if (seen.has(trackId)) throw new ValidationError("No puedes agregar la misma canción dos veces");
    seen.add(trackId);
    return { trackId, quantity };
  });
  return { customerId, tracks };
}

// Caso de uso: registrar una factura completa (cabecera + detalles) en una sola transacción.
class InvoiceService {
  constructor({ transactionManager, customers, tracks, invoices }) {
    this.transactionManager = requireContract("InvoiceService", "TransactionManager", transactionManager);
    this.customers = requireContract("InvoiceService", "CustomerReader", customers);
    this.tracks = requireContract("InvoiceService", "TrackCatalog", tracks);
    this.invoices = requireContract("InvoiceService", "InvoiceWriter", invoices);
  }

  async create(input) {
    const { customerId, tracks } = validateRequest(input);
    return this.transactionManager.run(async (tx) => {
      const customer = await this.customers.findById(customerId, tx);
      if (!customer) throw new ValidationError("El cliente seleccionado no existe");
      const foundTracks = await this.tracks.findByIds(tracks.map(x => x.trackId), tx);
      const byId = new Map(foundTracks.map(track => [track.TrackId, track]));
      let totalCents = 0;
      const lines = tracks.map(({ trackId, quantity }) => {
        const track = byId.get(trackId);
        if (!track) throw new ValidationError(`La canción ${trackId} no existe`);
        const priceCents = Math.round(Number(track.UnitPrice) * 100);
        if (!Number.isSafeInteger(priceCents) || priceCents < 0) throw new ValidationError("El precio de la canción no es válido");
        const subtotalCents = priceCents * quantity;
        totalCents += subtotalCents;
        if (!Number.isSafeInteger(totalCents)) throw new ValidationError("El total de la factura no es válido");
        return { trackId, quantity, name: track.Name, priceCents, subtotalCents };
      });
      const invoice = await this.invoices.insert(tx, { customerId, customer, total: (totalCents / 100).toFixed(2) });
      await this.invoices.insertLines(tx, invoice.InvoiceId, lines);
      // El COMMIT lo ejecuta el TransactionManager al terminar este bloque.
      return {
        facturaId: invoice.InvoiceId, clienteId: customerId, fecha: invoice.InvoiceDate,
        total: invoice.Total,
        detalles: lines.map(line => ({ trackId: line.trackId, nombre: line.name,
          cantidad: line.quantity, precio: (line.priceCents / 100).toFixed(2),
          subtotal: (line.subtotalCents / 100).toFixed(2) })),
      };
    });
  }
}

module.exports = { InvoiceService, ValidationError, validateRequest };
