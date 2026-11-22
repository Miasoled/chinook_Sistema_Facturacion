function createCustomerController({ customers }) {
  return async function listarClientes(req, res) {
    try {
      const rows = await customers.list();
      return res.status(200).json({ mensaje: "Clientes consultados correctamente", total: rows.length, clientes: rows });
    } catch (error) {
      console.error("Error al consultar clientes:", error.message);
      return res.status(500).json({ mensaje: "No se pudieron consultar los clientes" });
    }
  };
}

module.exports = { createCustomerController };
