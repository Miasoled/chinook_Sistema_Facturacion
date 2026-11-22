require("dotenv").config();

const express = require("express");
const path = require("node:path");

const { verificarConexion } = require("./src/db");

const {
  customerController: listarClientes,
  trackController: listarCanciones,
  invoiceController: {
    listarFacturas, obtenerDetalleFactura, registrarFactura,
    actualizarDetalleFactura, borrarFactura, pagarFactura,
  },
  paymentController: { obtenerEstado, configurarProveedor },
  auditController: listarAuditoria,
  architectureController: consultarSolid,
  verificationController: {
    verificarAtomicidad, verificarConsistencia, verificarAislamiento, verificarCobroConcurrente,
  },
} = require("./src/container");

const app = express();
const PORT = process.env.PORT || 3000;

// Seguridad
app.disable("x-powered-by");
app.use(express.json({ limit: "32kb" }));

// Interfaz web
app.use(express.static(path.join(__dirname, "public")));

// Clientes y catálogo
app.get("/api/clientes", listarClientes);
app.get("/api/canciones", listarCanciones);

// Facturación (las escrituras pasan por el Proxy → casos de uso → transacción)
app.get("/api/facturas", listarFacturas);
app.get("/api/facturas/:id", obtenerDetalleFactura);
app.post("/api/facturas", registrarFactura);
app.put("/api/facturas/:id", actualizarDetalleFactura);
app.delete("/api/facturas/:id", borrarFactura);
app.post("/api/facturas/:id/pago", pagarFactura);

// Operación del sistema
app.get("/api/pagos/estado", obtenerEstado);
app.get("/api/auditoria", listarAuditoria);
app.get("/api/arquitectura/solid", consultarSolid);

// Verificaciones ACID: crean y eliminan facturas temporales, y permiten simular
// la caída del proveedor de pagos. Solo se habilitan en entornos de práctica.
if (process.env.ENABLE_VERIFICATIONS === "true") {
  app.post("/api/verificaciones/atomicidad", verificarAtomicidad);
  app.post("/api/verificaciones/consistencia", verificarConsistencia);
  app.post("/api/verificaciones/aislamiento", verificarAislamiento);
  app.post("/api/verificaciones/cobro-concurrente", verificarCobroConcurrente);
  app.post("/api/verificaciones/proveedor", configurarProveedor);
}

app.get("/api/configuracion", (req, res) => {
  res.status(200).json({ verificacionesHabilitadas: process.env.ENABLE_VERIFICATIONS === "true" });
});

// Estado de la aplicación
app.get("/api/health", (req, res) => {
  res.status(200).json({
    estado: "ok",
    aplicacion: "Chinook Facturación",
  });
});

// Errores de formato JSON
app.use((error, req, res, next) => {
  if (error instanceof SyntaxError && error.status === 400 && "body" in error) {
    return res.status(400).json({
      mensaje: "El contenido JSON no es válido",
    });
  }

  return next(error);
});

async function iniciarServidor() {
  await verificarConexion();

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Servidor ejecutándose en http://localhost:${PORT}`);
  });
}

iniciarServidor().catch((error) => {
  console.error("No se pudo iniciar la aplicación:", error.message);

  process.exitCode = 1;
});
