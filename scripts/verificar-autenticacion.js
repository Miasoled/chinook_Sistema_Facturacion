// Integración local. Solo opera sobre una factura creada por esta ejecución y
// usa las verificaciones existentes para limpiar el cobro concurrente.
require("dotenv").config({ quiet: true });
const assert = require("node:assert/strict");
const { pool } = require("../src/db");

const port = process.env.APP_TEST_PORT ?? "3000";
if (!["3000", "3002"].includes(port)) throw new Error("Use un puerto local de laboratorio.");
const base = "http://127.0.0.1:" + port + "/api";
const invoice = { clienteId: 1, detalles: [{ trackId: 1, cantidad: 1 }] };
let count = 0;

async function request(method, path, status, { token, body, headers, example, code } = {}) {
  const response = await fetch(base + path, {
    method,
    headers: { "Content-Type": "application/json", ...(token && { Authorization: "Bearer " + token }), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(20000),
    redirect: "error",
  });
  assert.equal(response.status, status, method + " " + path);
  count++;
  const data = response.status === 204 ? undefined : await response.json();
  const requestId = response.headers.get("x-request-id");
  assert.match(requestId, /^[0-9a-f-]{36}$/);
  assert.equal(response.headers.get("cache-control"), "no-store");
  if (status >= 400) {
    const expected = { 400: "VALIDATION_ERROR", 401: "AUTHENTICATION_REQUIRED", 403: "ACCESS_DENIED",
      404: "RESOURCE_NOT_FOUND", 409: "BUSINESS_CONFLICT", 503: "SERVICE_UNAVAILABLE" };
    assert.equal(data.status, status);
    assert.equal(data.code, code ?? expected[status]);
    assert.equal(data.requestId, requestId);
    assert.equal(typeof data.message, "string");
    if (status === 401) assert.match(response.headers.get("www-authenticate"), /^Bearer/);
  }
  if (example) {
    const safe = status >= 400 ? data : path === "/auth/login"
      ? { user: data.user, token: "[redactado]" }
      : { facturaId: data.factura.facturaId, transaccion: data.transaccion };
    console.log("EJEMPLO", example, "HTTP", status, "X-Request-Id", requestId, JSON.stringify(safe));
  }
  return data;
}

async function snapshot() {
  const result = await pool.query(
    'SELECT (SELECT COUNT(*) FROM "Invoice") AS facturas, (SELECT COUNT(*) FROM "InvoiceLine") AS detalles, ' +
    '(SELECT COUNT(*) FROM "InvoicePayment") AS pagos, ' +
    '(SELECT md5(jsonb_agg(to_jsonb(t) ORDER BY "InvoiceId")::text) FROM "Invoice" t) AS facturas_huella, ' +
    '(SELECT md5(jsonb_agg(to_jsonb(t) ORDER BY "InvoiceLineId")::text) FROM "InvoiceLine" t) AS detalles_huella, ' +
    '(SELECT md5(jsonb_agg(to_jsonb(t) ORDER BY "InvoicePaymentId")::text) FROM "InvoicePayment" t) AS pagos_huella');
  return result.rows[0];
}

function credentials(role) {
  const username = process.env["LAB_" + role + "_USERNAME"];
  const password = process.env["LAB_" + role + "_PASSWORD"];
  assert.ok(username && password, "Faltan credenciales LAB_*");
  return { username, password };
}

async function verify() {
  const baseline = await snapshot();
  const names = [credentials("ADMIN").username, credentials("CONSULTOR").username];
  const accounts = await pool.query(
    'SELECT "Role" AS rol, "Active" AS activa, starts_with("PasswordHash", $2) AS scrypt ' +
    'FROM public."AppUser" WHERE "Username" = ANY($1::text[]) ORDER BY "Role"',
    [names, "scrypt$32768$8$1$"]);
  assert.deepEqual(accounts.rows, [
    { rol: "ADMIN", activa: true, scrypt: true }, { rol: "CONSULTOR", activa: true, scrypt: true },
  ]);
  console.log("CUENTAS", JSON.stringify(accounts.rows));
  const admin = await request("POST", "/auth/login", 200, { body: credentials("ADMIN"), example: "login" });
  const reader = await request("POST", "/auth/login", 200, { body: credentials("CONSULTOR") });
  const a = { token: admin.token };
  const c = { token: reader.token };
  assert.equal(admin.user.role, "ADMIN");
  assert.equal(reader.user.role, "CONSULTOR");
  assert.equal((await request("GET", "/configuracion", 200, a)).verificacionesHabilitadas, true);
  const paid = await request("GET", "/facturas/432", 200, a);
  assert.equal(paid.factura.Pagada, true);
  for (const session of [a, c]) {
    for (const path of ["/clientes", "/canciones?pagina=2", "/facturas?pagina=2", "/facturas/1"]) {
      await request("GET", path, 200, session);
    }
  }
  assert.deepEqual((await request("GET", "/auth/me?role=ADMIN", 200, { ...c, headers: {
    "X-Usuario": admin.user.username, "X-Role": "ADMIN",
  } })).user, reader.user);

  const state = () => request("GET", "/pagos/estado", 200, a);
  const providerBefore = await state();
  assert.equal(providerBefore.proveedor.available, true);
  assert.equal(providerBefore.circuitBreaker.estado, "CLOSED");
  const audit = () => request("GET", "/auditoria", 200, a);
  const auditBefore = await audit();
  await request("GET", "/clientes", 401, { example: "sin credenciales" });
  await request("POST", "/facturas", 401, { body: invoice, headers: { "X-Usuario": admin.user.username } });
  await request("GET", "/facturas", 401, { token: "invalido", example: "token invalido" });
  await request("POST", "/auth/login", 401, { body: { ...credentials("ADMIN"), password: "incorrecta" }, example: "login rechazado" });
  await request("POST", "/facturas", 403, { ...c, body: { ...invoice, role: "ADMIN" }, example: "permiso insuficiente" });
  await request("PUT", "/facturas/1", 403, { ...c, body: { detalleId: 1, cantidad: 1 } });
  await request("DELETE", "/facturas/1", 403, c);
  await request("POST", "/facturas/432/pago", 403, c);
  await request("GET", "/auditoria", 403, c);
  await request("POST", "/verificaciones/atomicidad", 403, c);
  await request("POST", "/verificaciones/proveedor", 403, { ...c, body: { available: false } });
  const rejected = await snapshot();
  assert.deepEqual(rejected, baseline);
  assert.deepEqual(await audit(), auditBefore);
  const providerAfter = await state();
  assert.equal(providerAfter.proveedor.requestsReceived, providerBefore.proveedor.requestsReceived);
  assert.equal(providerAfter.circuitBreaker.fallos, providerBefore.circuitBreaker.fallos);
  console.log("ANTES", JSON.stringify(baseline));
  console.log("DESPUES_RECHAZOS", JSON.stringify(rejected));

  const created = await request("POST", "/facturas", 201, { ...a, body: invoice, example: "alta autorizada",
    headers: { "X-Usuario": reader.user.username } });
  const id = created.factura.facturaId;
  assert.ok(id > 432);
  const path = "/facturas/" + id;
  try {
    const detail = await request("GET", path, 200, c);
    await request("PUT", path, 200, { ...a, body: { detalleId: detail.detalles[0].InvoiceLineId, cantidad: 2 } });
    const observed = (await audit()).eventos.filter(event => event.facturaId === id);
    assert.ok(observed.some(event => event.tipo === "AUDITORIA"));
    assert.ok(observed.every(event => event.usuarioId === admin.user.id && event.usuario === admin.user.username));
    await request("POST", "/facturas", 400, { ...a, body: { ...invoice, clienteId: true } });
    await request("GET", "/facturas/2147483647", 404, a);
    await request("POST", "/facturas/432/pago", 409, a);
    await request("GET", "/arquitectura/solid", 200, a);
    for (const [endpoint, key] of [["atomicidad","atomicidadComprobada"], ["consistencia","consistente"], ["aislamiento","aislamientoComprobado"]]) {
      assert.equal((await request("POST", "/verificaciones/" + endpoint, 200, a)).resultado[key], true);
      console.log("ACID", endpoint, "aprobada");
    }
    const configure = available => request("POST", "/verificaciones/proveedor", 200, { ...a, body: { available } });
    try {
      await configure(false);
      for (let i = 0; i < providerBefore.circuitBreaker.umbral; i++) await request("POST", path + "/pago", 503, a);
      const open = await state();
      assert.equal(open.circuitBreaker.estado, "OPEN");
      await request("POST", path + "/pago", 503, { ...a, code: "CIRCUIT_OPEN" });
      assert.equal((await state()).proveedor.requestsReceived, open.proveedor.requestsReceived);
    } finally {
      await configure(true);
    }
    await new Promise(resolve => setTimeout(resolve, providerBefore.circuitBreaker.tiempoRecuperacion + 150));
    assert.equal((await state()).circuitBreaker.estado, "HALF-OPEN");
    const concurrent = (await request("POST", "/verificaciones/cobro-concurrente", 200, a)).resultado;
    assert.equal(concurrent.cobroUnico, true);
    assert.equal(concurrent.pagosRegistrados, 1);
    await request("GET", "/facturas/" + concurrent.facturaTemporal, 404, a);
    assert.equal((await state()).circuitBreaker.estado, "CLOSED");
    console.log("ACID cobro-concurrente aprobado", concurrent.clienteA.codigoHttp, concurrent.clienteB.codigoHttp, "temporal", concurrent.facturaTemporal);
  } finally {
    await request("DELETE", path, 200, a);
    await request("GET", path, 404, a);
  }
  await request("POST", "/auth/logout", 204, c);
  await request("GET", "/auth/me", 401);
  const final = await snapshot();
  assert.deepEqual(final, baseline);
  console.log("FINAL", JSON.stringify(final));
  console.log("APROBADAS", count, "solicitudes HTTP; factura temporal eliminada", id);
}

verify().catch(() => {
  console.error("La integración no se completó. Revisa los servicios, la configuración del laboratorio y los checkpoints anteriores.");
  process.exitCode = 1;
}).finally(() => pool.end());
