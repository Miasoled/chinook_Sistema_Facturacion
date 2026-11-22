const express = require("express");

const app = express();
const PORT = 3001;

app.disable("x-powered-by");
app.use(express.json());

let servicioDisponible = true;
let solicitudesRecibidas = 0;

// Simular un proveedor con una interfaz diferente
app.post("/executeTransaction", (req, res) => {
  solicitudesRecibidas += 1;

  if (!servicioDisponible) {
    return res.status(503).json({
      success: false,
      message: "Proveedor temporalmente no disponible",
    });
  }

  const { value, code, invoiceId = null } = req.body;

  if (
    typeof value !== "number" ||
    !Number.isFinite(value) ||
    value <= 0 ||
    typeof code !== "string"
  ) {
    return res.status(400).json({
      success: false,
      message: "Datos de pago inválidos",
    });
  }

  return res.status(200).json({
    success: true,
    transactionCode: `SIM-${solicitudesRecibidas}`,
    amount: value,
    invoiceId,
    status: "APPROVED",
  });
});

// Cambiar disponibilidad para las pruebas
app.post("/test-mode", (req, res) => {
  if (typeof req.body.available !== "boolean") {
    return res.status(400).json({
      message: "available debe ser booleano",
    });
  }

  servicioDisponible = req.body.available;

  return res.json({
    available: servicioDisponible,
  });
});

app.get("/status", (req, res) => {
  res.json({
    available: servicioDisponible,
    requestsReceived: solicitudesRecibidas,
  });
});

app.listen(PORT, "0.0.0.0", () => {
  console.log(`Proveedor simulado iniciado en puerto ${PORT}`);
});
