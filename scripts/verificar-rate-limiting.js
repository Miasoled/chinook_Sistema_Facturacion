require("dotenv").config({ quiet: true });
const assert = require("node:assert/strict");
const { setTimeout: sleep } = require("node:timers/promises");
const { pool } = require("../src/db");

const base = "http://127.0.0.1:3002/api";
const invoice = { clienteId: 1, detalles: [{ trackId: 1, cantidad: 1 }] };
let total = 0;

async function call(path, { token, method = "GET", body, headers } = {}) {
  const response = await fetch(base + path, {
    method,
    headers: { "Content-Type": "application/json", ...(token && { Authorization: "Bearer " + token }), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: "error", signal: AbortSignal.timeout(10000),
  });
  total++;
  const data = await response.json();
  const id = response.headers.get("X-Request-Id");
  assert.match(id, /^[0-9a-f-]{36}$/);
  if (response.status >= 400) {
    assert.equal(data.status, response.status);
    assert.equal(data.requestId, id);
  }
  return { response, data, id, path };
}

function check(result, status, label, policy) {
  const { response, data, id, path } = result;
  assert.equal(response.status, status, path + " " + label);
  const retry = Number(response.headers.get("Retry-After"));
  const rate = response.headers.get("RateLimit");
  const policies = response.headers.get("RateLimit-Policy");
  if (status === 429) {
    assert.equal(data.code, "RATE_LIMIT_EXCEEDED");
    assert.equal(data.message, "Se ha superado el límite de solicitudes. Inténtelo nuevamente más tarde.");
    assert.deepEqual(Object.keys(data).sort(), ["code", "message", "requestId", "status"]);
    assert.ok(Number.isInteger(retry) && retry >= 1 && retry <= 4);
    assert.ok(rate.includes('"' + policy + '";r=0;t=' + retry));
    assert.doesNotMatch(rate + policies, /pk=/);
  } else assert.equal(response.headers.get("Retry-After"), null);
  if (label) {
    const safe = status >= 400 ? data : data.token ? { user: { role: data.user.role }, token: "[redactado]" }
      : data.user ? { user: { role: data.user.role } } : { transaccion: data.transaccion, facturaId: data.factura?.facturaId };
    console.log("HTTP", label, status, JSON.stringify({
      requestId: id, retryAfter: response.headers.get("Retry-After"), rateLimit: rate,
      rateLimitPolicy: policies, body: safe,
    }));
  }
  return retry;
}

async function snapshot() {
  const { rows } = await pool.query(
    'SELECT (SELECT COUNT(*) FROM "Invoice") AS invoice, (SELECT COUNT(*) FROM "InvoiceLine") AS line, ' +
    '(SELECT COUNT(*) FROM "InvoicePayment") AS payment, ' +
    '(SELECT md5(jsonb_agg(to_jsonb(t) ORDER BY "InvoiceId")::text) FROM "Invoice" t) AS invoice_hash, ' +
    '(SELECT md5(jsonb_agg(to_jsonb(t) ORDER BY "InvoiceLineId")::text) FROM "InvoiceLine" t) AS line_hash, ' +
    '(SELECT md5(jsonb_agg(to_jsonb(t) ORDER BY "InvoicePaymentId")::text) FROM "InvoicePayment" t) AS payment_hash');
  return rows[0];
}

function credentials(role) {
  const username = process.env["LAB_" + role + "_USERNAME"];
  const password = process.env["LAB_" + role + "_PASSWORD"];
  assert.ok(username && password, "Configura las cuentas de laboratorio");
  return { username, password };
}

async function verify() {
  const initial = await snapshot();
  const login = body => call("/auth/login", { method: "POST", body });
  const adminCredentials = credentials("ADMIN");
  const initialLogin = await login(adminCredentials);
  check(initialLogin, 200, "inicio autorizado");
  const admin = { token: initialLogin.data.token };
  const me = () => call("/auth/me", admin);
  const first = await me();
  check(first, 200, "acceso dentro de cuota");
  assert.ok(first.response.headers.get("RateLimit-Policy").includes('"api";q=5;w=2'), "Usa el contenedor aislado con la política documentada");

  const invalid = await login({ ...adminCredentials, password: "incorrecta-local" });
  check(invalid, 401, "credenciales inválidas dentro de cuota");
  check(await login({ username: "fase4-no-existe", password: "incorrecta-local" }), 401);
  const loginRetry = check(await login(adminCredentials), 429, "inicio bloqueado", "login");
  await sleep(loginRetry * 1000 + 120);
  check(await login(adminCredentials), 200, "inicio recuperado");
  const readerLogin = await login(credentials("CONSULTOR"));
  check(readerLogin, 200);
  const reader = { token: readerLogin.data.token };

  for (let n = 0; n < 5; n++) check(await me(), 200);
  const readRetry = check(await call("/auth/me", { ...admin, headers: {
    "X-Forwarded-For": "198.51.100.9", "X-Real-IP": "198.51.100.8", "X-Usuario": "otra-cuenta",
  } }), 429, "API bloqueada", "api");
  check(await call("/auth/me", reader), 200, "otro usuario conserva acceso");
  await sleep(readRetry * 1000 + 120);
  check(await me(), 200, "API recuperada");

  const created = await call("/facturas", { ...admin, method: "POST", body: invoice });
  check(created, 201, "alta temporal permitida");
  const id = created.data.factura.facturaId;
  assert.ok(Number.isInteger(id) && id > 432);
  const path = "/facturas/" + id;
  const state = () => call("/pagos/estado", admin);
  const audit = () => call("/auditoria", admin);
  try {
    const beforeRejected = await snapshot();
    const oldProvider = await state();
    const oldAudit = await audit();
    const writeretry = check(await call(path + "/pago", { ...admin, method: "POST" }), 429, "cobro bloqueado antes de negocio", "write");
    const afterRejected = await snapshot();
    assert.deepEqual(afterRejected, beforeRejected);
    console.log("ANTES_RECHAZO", JSON.stringify(beforeRejected));
    console.log("DESPUES_RECHAZO", JSON.stringify(afterRejected));
    await sleep(writeretry * 1000 + 120);
    const newProvider = await state();
    const newAudit = await audit();
    check(oldProvider, 200);
    check(newProvider, 200);
    check(oldAudit, 200);
    check(newAudit, 200);
    assert.equal(oldProvider.data.proveedor.requestsReceived, newProvider.data.proveedor.requestsReceived);
    assert.equal(oldProvider.data.circuitBreaker.fallos, newProvider.data.circuitBreaker.fallos);
    assert.deepEqual(oldAudit.data.eventos, newAudit.data.eventos);

    const task = "/verificaciones/atomicidad";
    check(await call(task, { ...reader, method: "POST" }), 403);
    const verified = await call(task, { ...admin, method: "POST" });
    check(verified, 200);
    assert.equal(verified.data.resultado.atomicidadComprobada, true);
    check(await call("/verificaciones/consistencia", { ...admin, method: "POST" }), 429, "laboratorio bloqueado", "lab");
  } finally {
    let deleted = await call(path, { ...admin, method: "DELETE" });
    if (deleted.response.status === 429) {
      const retry = Number(deleted.response.headers.get("Retry-After"));
      await sleep(retry * 1000 + 120);
      deleted = await call(path, { ...admin, method: "DELETE" });
    }
    check(deleted, 200);
  }
  const final = await snapshot();
  assert.deepEqual(initial, final);
  console.log("BASE_Y_FINAL", JSON.stringify(final));
  console.log("APROBADAS", total, "solicitudes HTTP; factura temporal eliminada", id);
}

verify().catch(error => {
  console.error("Integración incompleta:", error.message);
  process.exitCode = 1;
}).finally(() => pool.end());
