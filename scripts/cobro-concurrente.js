// Demostración de concurrencia con dos clientes HTTP reales.
// Dos clientes (cliente-A y cliente-B) intentan cobrar la MISMA factura al mismo tiempo
// a través de la API autenticada (Proxy → InvoicePaymentService → PostgreSQL).
// Resultado esperado: uno recibe 200 (COMMIT) y el otro 409 (ya fue cobrada).
//
// Uso (Node 24, cuenta ADMIN configurada en .env):
//   node scripts/cobro-concurrente.js            → crea una factura nueva y la cobra dos veces
//   node scripts/cobro-concurrente.js 415        → usa una factura existente pendiente de cobro
// Variable opcional: APP_URL (por defecto http://localhost:3000)

require("dotenv").config({ quiet: true });
const baseUrl = new URL(process.env.APP_URL || "http://localhost:3000");
const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(baseUrl.hostname);
const BASE_URL = baseUrl.origin;

async function call(method, path, token, body) {
  const started = Date.now();
  const response = await fetch(`${BASE_URL}${path}`, {
    method,
    headers: { "Content-Type": "application/json", ...(token && { Authorization: `Bearer ${token}` }) },
    redirect: "error",
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await response.json().catch(() => ({}));
  return { status: response.status, data, ms: Date.now() - started };
}

async function createInvoice(token) {
  const result = await call("POST", "/api/facturas", token, {
    clienteId: 1, detalles: [{ trackId: 5, cantidad: 1 }],
  });
  if (result.status !== 201) throw new Error(`No se pudo crear la factura: ${result.data.message}`);
  return result.data.factura.facturaId;
}

async function main() {
  if (baseUrl.username || baseUrl.password ||
      (baseUrl.protocol !== "https:" && !(loopback && baseUrl.protocol === "http:"))) {
    throw new Error("APP_URL requiere HTTPS fuera de localhost.");
  }
  const { LAB_ADMIN_USERNAME: username, LAB_ADMIN_PASSWORD: password } = process.env;
  if (!username || !password) throw new Error("Configura LAB_ADMIN_USERNAME y LAB_ADMIN_PASSWORD.");
  const login = await call("POST", "/api/auth/login", null, { username, password });
  if (login.status !== 200 || login.data.user?.role !== "ADMIN") throw new Error("Se requiere una cuenta ADMIN válida.");
  const token = login.data.token;
  const invoiceId = process.argv[2] ?? await createInvoice(token);
  console.log(`Factura en disputa: ${invoiceId}`);
  console.log("Lanzando dos cobros simultáneos...\n");

  const [a, b] = await Promise.all([
    call("POST", `/api/facturas/${encodeURIComponent(invoiceId)}/pago`, token),
    call("POST", `/api/facturas/${encodeURIComponent(invoiceId)}/pago`, token),
  ]);

  for (const [name, r] of [["cliente-A", a], ["cliente-B", b]]) {
    const detail = r.status === 200 ? `referencia ${r.data.resultado.pago.codigo}` : r.data.message;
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
