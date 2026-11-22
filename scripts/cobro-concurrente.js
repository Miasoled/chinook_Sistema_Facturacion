// Demostración de concurrencia con dos clientes HTTP reales.
// Dos clientes (cliente-A y cliente-B) intentan cobrar la MISMA factura al mismo tiempo
// a través de la API pública (Proxy → InvoicePaymentService → PostgreSQL).
// Resultado esperado: uno recibe 200 (COMMIT) y el otro 409 (ya fue cobrada).
//
// Uso (Node 18 o superior, sin dependencias):
//   node scripts/cobro-concurrente.js            → crea una factura nueva y la cobra dos veces
//   node scripts/cobro-concurrente.js 415        → usa una factura existente pendiente de cobro
// Variable opcional: APP_URL (por defecto http://localhost:3000)

const BASE_URL = process.env.APP_URL || "http://localhost:3000";

async function call(method, path, user, body) {
  const started = Date.now();
  const response = await fetch(`${BASE_URL}${path}`, {
    method,
    headers: { "Content-Type": "application/json", "X-Usuario": encodeURIComponent(user) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await response.json().catch(() => ({}));
  return { status: response.status, data, ms: Date.now() - started };
}

async function createInvoice() {
  const result = await call("POST", "/api/facturas", "script-concurrencia", {
    clienteId: 1, detalles: [{ trackId: 5, cantidad: 1 }],
  });
  if (result.status !== 201) throw new Error(`No se pudo crear la factura: ${result.data.mensaje}`);
  return result.data.factura.facturaId;
}

async function main() {
  const invoiceId = process.argv[2] ? Number(process.argv[2]) : await createInvoice();
  console.log(`Factura en disputa: ${invoiceId}`);
  console.log("Lanzando dos cobros simultáneos...\n");

  const [a, b] = await Promise.all([
    call("POST", `/api/facturas/${invoiceId}/pago`, "cliente-A"),
    call("POST", `/api/facturas/${invoiceId}/pago`, "cliente-B"),
  ]);

  for (const [name, r] of [["cliente-A", a], ["cliente-B", b]]) {
    const detail = r.status === 200 ? `referencia ${r.data.resultado.pago.codigo}` : r.data.mensaje;
    console.log(`${name}: HTTP ${r.status} en ${r.ms} ms → ${detail}`);
  }

  const approved = [a, b].filter(r => r.status === 200).length;
  const rejected = [a, b].filter(r => r.status === 409).length;
  console.log("");
  if (approved === 1 && rejected === 1) {
    console.log("Resultado correcto: la factura se cobró exactamente una vez.");
    console.log("El segundo cobro esperó el bloqueo FOR UPDATE y encontró el pago ya registrado.");
  } else {
    console.log("Resultado inesperado. Revisa que el proveedor de pagos esté disponible y la factura pendiente.");
    process.exitCode = 1;
  }
  console.log("Consulta /api/auditoria o la sección Arquitectura y ACID para ver ambos intentos.");
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
