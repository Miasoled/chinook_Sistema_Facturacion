const { invalidField } = require("../domain/invoiceRules");
const { parsePage, rejectUnknownFields } = require("./requestValidation");

function createTrackController({ tracks }) {
  return async function listarCanciones(req, res) {
    const params = req.query;
    rejectUnknownFields(params, ["buscar", "pagina"], "query");
    const search = params.buscar === undefined ? "" : params.buscar;
    if (typeof search !== "string" || search.includes("\0")) {
      throw invalidField("buscar", "La búsqueda debe contener un único texto válido.");
    }
    const query = search.trim();
    if (query.length > 100) throw invalidField("buscar", "La búsqueda es demasiado extensa");
    const limit = 20;
    const requestedPage = parsePage(params.pagina, limit);
    const firstPage = await tracks.search({ query, limit, offset: 0 });
    const totalPages = Math.max(1, Math.ceil(firstPage.total / limit));
    const page = Math.min(requestedPage, totalPages);
    const result = page === 1 ? firstPage : await tracks.search({ query, limit, offset: (page - 1) * limit });
    return res.status(200).json({ mensaje: "Catálogo consultado correctamente", total: result.total, pagina: page, totalPaginas: totalPages, limite: limit, canciones: result.tracks });
  };
}

module.exports = { createTrackController };
