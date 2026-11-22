const { sendError } = require("./httpErrors");
const { isEditable } = require("../domain/invoiceRules");

// Datos de quien ejecuta la operación; el Proxy decide si son válidos.
// El frontend envía el usuario codificado con encodeURIComponent.
function actorFrom(req) {
  let usuario = req.get("X-Usuario") ?? "";
  try { usuario = decodeURIComponent(usuario); } catch { usuario = ""; }
  return { usuario, ip: req.ip };
}

// Controlador HTTP de facturación. Las lecturas van al repositorio;
// toda operación que modifica facturas pasa por el Proxy.

function createInvoiceController({ invoices, invoiceProxy }) {
  async function listarFacturas(req, res) {
    const page = Number(req.query.pagina || 1);
    if (!Number.isSafeInteger(page) || page < 1) return res.status(400).json({ mensaje: "La página solicitada no es válida" });
    try {
      const limit = 10;
      const result = await invoices.list({ limit, offset: (page - 1) * limit });
      const pages = Math.max(1, Math.ceil(result.total / limit));
      if (page > pages) return res.status(400).json({ mensaje: "La página solicitada no existe" });
      const facturas = result.invoices.map(item => ({ ...item, Editable: isEditable(item.InvoiceId, item.Pagada) }));
      return res.status(200).json({ mensaje: "Facturas consultadas correctamente", total: result.total, pagina: page, totalPaginas: pages, limite: limit, facturas });
    } catch (error) {
      return sendError(res, error, "Error al consultar facturas", "No fue posible consultar las facturas");
    }
  }

  async function obtenerDetalleFactura(req, res) {
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id) || id < 1) return res.status(400).json({ mensaje: "El identificador no es válido" });
    try {
      const result = await invoices.findDetail(id);
      if (!result) return res.status(404).json({ mensaje: "La factura no existe" });
      const pagada = Boolean(result.invoice.ReferenciaPago);
      const factura = { ...result.invoice, Pagada: pagada, Editable: isEditable(id, pagada) };
      return res.status(200).json({ mensaje: "Detalle consultado correctamente", factura, detalles: result.lines });
    } catch (error) {
      return sendError(res, error, "Error al consultar detalle", "No fue posible consultar el detalle");
    }
  }

  async function registrarFactura(req, res) {
    try {
      const factura = await invoiceProxy.create(req.body, actorFrom(req));
      return res.status(201).json({ mensaje: "Factura registrada correctamente", transaccion: "COMMIT", factura });
    } catch (error) {
      return sendError(res, error, "Error al registrar factura", "No fue posible registrar la factura");
    }
  }

  async function actualizarDetalleFactura(req, res) {
    try {
      const resultado = await invoiceProxy.editLine(req.params.id, req.body, actorFrom(req));
      return res.status(200).json({ mensaje: "Factura actualizada correctamente", resultado });
    } catch (error) {
      return sendError(res, error, "Error al actualizar factura");
    }
  }

  async function borrarFactura(req, res) {
    try {
      return res.status(200).json(await invoiceProxy.delete(req.params.id, actorFrom(req)));
    } catch (error) {
      return sendError(res, error, "Error al eliminar factura");
    }
  }

  async function pagarFactura(req, res) {
    try {
      const resultado = await invoiceProxy.pay(req.params.id, actorFrom(req));
      return res.status(200).json({ mensaje: "Cobro aprobado y registrado", resultado });
    } catch (error) {
      return sendError(res, error, "Error al cobrar factura", "No fue posible cobrar la factura");
    }
  }

  return { listarFacturas, obtenerDetalleFactura, registrarFactura, actualizarDetalleFactura, borrarFactura, pagarFactura };
}

module.exports = { createInvoiceController };
