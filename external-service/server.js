const express = require("express");

const app = express();
const PORT = 3001;

app.disable("x-powered-by");
app.use(express.json({ limit: "4kb" }));

const modes = ["NORMAL", "INVALID_RESPONSE", "UNAVAILABLE", "TIMEOUT"];
const timeoutMs = Number(process.env.PAYMENT_TIMEOUT_MS ?? 3000);
if (!Number.isInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 5000) throw new Error("Configuración de timeout inválida");
let mode = "NORMAL";
let solicitudesRecibidas = 0;

// Simular un proveedor con una interfaz diferente
app.post("/executeTransaction", (req, res) => {
  solicitudesRecibidas += 1;

  if (mode === "UNAVAILABLE") {
    return res.status(503).json({
      success: false,
      message: "Proveedor temporalmente no disponible",
    });
  }

  if (mode === "INVALID_RESPONSE") return res.json({ success: true });
  if (mode === "TIMEOUT") {
    // No se genera referencia ni se procesa un cargo en este modo.
    const timer = setTimeout(() => res.status(504).json({ success: false }), timeoutMs + 750);
    res.once("close", () => clearTimeout(timer));
    return;
  }

  const { value, code, invoiceId = null } = req.body ?? {};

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
  if (process.env.ENABLE_PROVIDER_SIMULATION !== "true") return res.sendStatus(404);
  const { available, mode: requested } = req.body ?? {};
  if (requested === undefined ? typeof available !== "boolean" : available !== undefined || !modes.includes(requested)) {
    return res.status(400).json({
      message: "Indique un modo o disponibilidad válida",
    });
  }

  mode = requested ?? (available ? "NORMAL" : "UNAVAILABLE");

  return res.json({
    available: mode !== "UNAVAILABLE",
    mode,
  });
});

app.get("/status", (req, res) => {
  res.json({
    available: mode !== "UNAVAILABLE",
    mode,
    requestsReceived: solicitudesRecibidas,
  });
});

app.listen(PORT, "0.0.0.0", () => {
  console.log(`Proveedor simulado iniciado en puerto ${PORT}`);
});
