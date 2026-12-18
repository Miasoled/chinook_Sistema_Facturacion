const { NotFoundError } = require("../domain/errors");
const { invalidField, isEditable, isRecord } = require("../domain/invoiceRules");
const { parseRouteId, parsePage, readJsonBody, rejectUnknownFields } = require("./requestValidation");

function actorFrom(req) {
  return { id: req.user.id, usuario: req.user.username };
}

// Controlador HTTP de facturación. Las lecturas van al repositorio;
// toda operación que modifica facturas pasa por el Proxy.

function createInvoiceController({ invoices, invoiceProxy }) {
  async function listarFacturas(req, res) {
    const limit = 10;
    const query = req.query;
    rejectUnknownFields(query, ["pagina"], "query");
    const page = parsePage(query.pagina, limit);
    const result = await invoices.list({ limit, offset: (page - 1) * limit });
    const pages = Math.max(1, Math.ceil(result.total / limit));
    if (page > pages) throw invalidField("pagina", "La página solicitada no existe");
    const facturas = result.invoices.map(item => ({ ...item, Editable: isEditable(item.InvoiceId, item.Pagada) }));
    return res.status(200).json({ mensaje: "Facturas consultadas correctamente", total: result.total, pagina: page, totalPaginas: pages, limite: limit, facturas });
  }

  async function obtenerDetalleFactura(req, res) {
    const id = parseRouteId(req.params.id);
    const result = await invoices.findDetail(id);
    if (!result) throw new NotFoundError("La factura no existe");
    const pagada = Boolean(result.invoice.ReferenciaPago);
    const factura = { ...result.invoice, Pagada: pagada, Editable: isEditable(id, pagada) };
    return res.status(200).json({ mensaje: "Detalle consultado correctamente", factura, detalles: result.lines });
  }

  async function registrarFactura(req, res) {
    const body = readJsonBody(req, ["clienteId", "detalles"]);
    if (Array.isArray(body.detalles)) {
      body.detalles.forEach((line, index) => {
        if (isRecord(line)) rejectUnknownFields(line, ["trackId", "cantidad"], `detalles[${index}]`);
      });
    }
    const factura = await invoiceProxy.create(body, actorFrom(req));
    return res.status(201).json({ mensaje: "Factura registrada correctamente", transaccion: "COMMIT", factura });
  }

  async function actualizarDetalleFactura(req, res) {
    const id = parseRouteId(req.params.id);
    const body = readJsonBody(req, ["detalleId", "cantidad"]);
    const resultado = await invoiceProxy.editLine(id, body, actorFrom(req));
    return res.status(200).json({ mensaje: "Factura actualizada correctamente", resultado });
  }

  async function borrarFactura(req, res) {
    const id = parseRouteId(req.params.id);
    readJsonBody(req, [], { optional: true });
    return res.status(200).json(await invoiceProxy.delete(id, actorFrom(req)));
  }

  async function pagarFactura(req, res) {
    const id = parseRouteId(req.params.id);
    readJsonBody(req, [], { optional: true });
    const resultado = await invoiceProxy.pay(id, actorFrom(req));
    return res.status(200).json({ mensaje: "Cobro aprobado y registrado", resultado });
  }

  return { listarFacturas, obtenerDetalleFactura, registrarFactura, actualizarDetalleFactura, borrarFactura, pagarFactura };
}

module.exports = { createInvoiceController };
