function createCustomerController({ customers }) {
  return async function listarClientes(req, res) {
    const rows = await customers.list();
    return res.status(200).json({ mensaje: "Clientes consultados correctamente", total: rows.length, clientes: rows });
  };
}

module.exports = { createCustomerController };
