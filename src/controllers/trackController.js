function createTrackController({ tracks }) {
  return async function listarCanciones(req, res) {
    const query = String(req.query.buscar || "").trim();
    const requestedPage = Number(req.query.pagina || 1);
    if (!Number.isSafeInteger(requestedPage) || requestedPage < 1) return res.status(400).json({ mensaje: "La página solicitada no es válida" });
    if (query.length > 100) return res.status(400).json({ mensaje: "La búsqueda es demasiado extensa" });
    try {
      const limit = 20;
      const firstPage = await tracks.search({ query, limit, offset: 0 });
      const totalPages = Math.max(1, Math.ceil(firstPage.total / limit));
      const page = Math.min(requestedPage, totalPages);
      const result = page === 1 ? firstPage : await tracks.search({ query, limit, offset: (page - 1) * limit });
      return res.status(200).json({ mensaje: "Catálogo consultado correctamente", total: result.total, pagina: page, totalPaginas: totalPages, limite: limit, canciones: result.tracks });
    } catch (error) {
      console.error("Error al consultar canciones:", error.message);
      return res.status(500).json({ mensaje: "No fue posible consultar el catálogo" });
    }
  };
}

module.exports = { createTrackController };
