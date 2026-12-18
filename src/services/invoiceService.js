const { NotFoundError, ValidationError } = require("../domain/errors");
const { invalidField, isRecord, MAX_LINES, MAX_TOTAL_CENTS, parseId, parseQuantity } = require("../domain/invoiceRules");
const { requireContract } = require("../domain/contracts");

function validateRequest(data) {
  if (!isRecord(data)) throw invalidField("body", "El cuerpo debe ser un objeto JSON.");
  const customerId = parseId(data.clienteId, "clienteId");
  if (!Array.isArray(data.detalles) || data.detalles.length < 1 || data.detalles.length > MAX_LINES) {
    throw invalidField("detalles", `Debes seleccionar entre 1 y ${MAX_LINES} canciones.`);
  }
  const seen = new Set();
  const tracks = Array.from(data.detalles, (line, index) => {
    const field = `detalles[${index}]`;
    if (!isRecord(line)) throw invalidField(field, "Cada detalle debe ser un objeto JSON.");
    const trackId = parseId(line.trackId, `${field}.trackId`);
    const quantity = parseQuantity(line.cantidad, `${field}.cantidad`);
    if (seen.has(trackId)) throw invalidField(`${field}.trackId`, "No puedes agregar la misma canción dos veces.");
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
      if (!customer) throw new NotFoundError("El cliente seleccionado no existe");
      const foundTracks = await this.tracks.findByIds(tracks.map(x => x.trackId), tx);
      const byId = new Map(foundTracks.map(track => [track.TrackId, track]));
      let totalCents = 0;
      const lines = tracks.map(({ trackId, quantity }) => {
        const track = byId.get(trackId);
        if (!track) throw new NotFoundError("Una de las canciones seleccionadas no existe");
        const priceCents = Math.round(Number(track.UnitPrice) * 100);
        if (!Number.isSafeInteger(priceCents) || priceCents < 0) throw new Error("Precio almacenado fuera de rango");
        const subtotalCents = priceCents * quantity;
        totalCents += subtotalCents;
        if (totalCents > MAX_TOTAL_CENTS) {
          throw invalidField("detalles", "El total de las canciones supera el importe máximo de una factura.");
        }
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
