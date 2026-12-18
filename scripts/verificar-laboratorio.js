require("dotenv").config({ quiet: true });
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { performance } = require("node:perf_hooks");
const { pool } = require("../src/db");
const { crearPruebasLaboratorio } = require("../public/error-lab-workflows");

const base = "http://127.0.0.1:3002";
let administrator;
let checked = 0;

function credentials(role) {
  const username = process.env["LAB_" + role + "_USERNAME"];
  const password = process.env["LAB_" + role + "_PASSWORD"];
  assert.ok(username && password, "Configure las cuentas locales LAB_*");
  return { username, password };
}

async function call(path, { method = "GET", body, token = administrator } = {}) {
  const start = performance.now();
  const response = await fetch(base + path, {
    method, headers: { ...(token && { Authorization: "Bearer " + token }), "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(20000), redirect: "error",
  });
  checked++;
  const data = await response.json();
  const requestId = response.headers.get("X-Request-Id");
  if (response.status >= 400) assert.equal(data.requestId, requestId);
  return { path, method, status: response.status, data, requestId, durationMs: Math.round(performance.now() - start),
    retryAfter: response.headers.get("Retry-After") };
}

async function snapshot() {
  const { rows } = await pool.query(
    'SELECT (SELECT COUNT(*) FROM "Invoice") AS facturas, (SELECT COUNT(*) FROM "InvoiceLine") AS detalles, ' +
    '(SELECT COUNT(*) FROM "InvoicePayment") AS pagos, ' +
    '(SELECT md5(jsonb_agg(to_jsonb(t) ORDER BY "InvoiceId")::text) FROM "Invoice" t) AS facturas_huella, ' +
    '(SELECT md5(jsonb_agg(to_jsonb(t) ORDER BY "InvoiceLineId")::text) FROM "InvoiceLine" t) AS detalles_huella, ' +
    '(SELECT md5(jsonb_agg(to_jsonb(t) ORDER BY "InvoicePaymentId")::text) FROM "InvoicePayment" t) AS pagos_huella');
  return rows[0];
}

const lab = crearPruebasLaboratorio(call);
const safe = result => ({ method: result.method, endpoint: result.path, status: result.status, requestId: result.requestId,
  code: result.data.code, message: result.data.message, durationMs: result.durationMs, retryAfter: result.retryAfter });

async function logs(result) {
  const response = lab.requireStatus(await call("/api/registros-tecnicos?requestId=" + encodeURIComponent(result.requestId)), 200);
  assert.ok(response.data.registros.length > 0, "Registros por UUID: " + result.path);
  for (const row of response.data.registros) {
    assert.equal(row.requestId, result.requestId);
    assert.doesNotMatch(JSON.stringify(row), /SELECT |postgres:\/\/|Authorization|Bearer |clave-invalida|stack/);
    assert.ok(!JSON.stringify(row).includes(administrator));
  }
  if (result.status >= 400) {
    assert.equal(response.data.registros.filter(row =>
      row.event === "http.request.error" && row.status === result.status && row.code === result.data.code).length, 1);
  }
  return response.data.registros;
}

async function checkBreaker() {
  const api = "/api/verificaciones/proveedor";
  const query = () => call("/api/pagos/estado");
  const mode = (value) => call(api, { method: "POST", body: { mode: value } });
  const before = lab.requireStatus(await query(), 200).data.circuitBreaker;
  assert.equal(before.estado, "CLOSED");
  assert.equal(before.fallos, 0);
  const created = lab.requireStatus(await call("/api/facturas", {
    method: "POST", body: { clienteId: 1, detalles: [{ trackId: 1, cantidad: 1 }] },
  }), 201);
  const id = created.data.factura.facturaId;
  assert.ok(Number.isInteger(id) && id > 412);
  const path = "/api/facturas/" + id;
  try {
    lab.requireStatus(await mode("UNAVAILABLE"), 200);
    for (let i = 0; i < before.umbral; i++) {
      lab.requireStatus(await call(path + "/pago", { method: "POST" }), 503);
    }
    const open = lab.requireStatus(await query(), 200).data;
    assert.equal(open.circuitBreaker.estado, "OPEN");
    const blocked = lab.requireStatus(await call(path + "/pago", { method: "POST" }), 503, "CIRCUIT_OPEN");
    assert.equal((await query()).data.proveedor.requestsReceived, open.proveedor.requestsReceived);
    assert.ok((await logs(blocked)).some(row => row.event === "dependency.circuit.rejected"));
    lab.requireStatus(await mode("NORMAL"), 200);
    await new Promise(resolve => setTimeout(resolve, before.tiempoRecuperacion + 100));
    const recovering = lab.requireStatus(await query(), 200).data.circuitBreaker;
    assert.equal(recovering.estado, "HALF-OPEN");
    const recovered = lab.requireStatus(await call(api + "/sondeo", { method: "POST" }), 200).data.circuitBreaker;
    assert.equal(recovered.estado, "CLOSED");
    assert.equal(recovered.fallos, 0);
    const invoice = lab.requireStatus(await call(path), 200).data.factura;
    assert.equal(invoice.Pagada, false);
    console.log("CIRCUITO", JSON.stringify({ estados: [before.estado, open.circuitBreaker.estado, recovering.estado, recovered.estado],
      fallosAlAbrir: open.circuitBreaker.fallos, llamadasAdicionalesEnOpen: 0, bloqueo: safe(blocked) }));
  } finally {
    try {
      await lab.recover();
    } finally {
      lab.requireStatus(await call(path, { method: "DELETE" }), 200);
    }
  }
}

async function verify() {
  const baseline = await snapshot();
  const session = lab.requireStatus(await call("/api/auth/login", { method: "POST", body: credentials("ADMIN"), token: null }), 200);
  administrator = session.data.token;
  assert.equal(session.data.user.role, "ADMIN");
  const config = lab.requireStatus(await call("/api/configuracion"), 200).data;
  assert.ok(config.gestionErroresHabilitada && config.registrosTecnicosHabilitados);
  await lab.recover();
  const paid = lab.requireStatus(await call("/api/facturas/432"), 200).data.factura;
  assert.equal(paid.Pagada, true);
  try {
    for (const id of ["HTTP-400", "HTTP-401", "HTTP-403", "HTTP-404", "HTTP-409", "HTTP-429", "HTTP-500",
      "HTTP-502", "HTTP-503", "HTTP-504", "BD-01", "BD-02", "BD-03"]) {
      const outcome = await lab.run(id, id === "HTTP-403" ? credentials("CONSULTOR") : undefined);
      const records = await logs(outcome.result);
      if (id === "HTTP-500") assert.ok(records.some(row => row.errorType === "TypeError"));
      if (["HTTP-502", "HTTP-503", "HTTP-504"].includes(id)) {
        assert.ok(records.some(row => row.event === "dependency.payment.failure" && row.status === outcome.result.status));
        assert.ok(records.some(row => row.event === "database.transaction.rollback" && row.outcome === "rolled_back"));
      }
      if (id === "BD-01") assert.deepEqual([...new Set(records.filter(row => row.sqlState).map(row => row.sqlState))].sort(), ["23503", "23514"]);
      if (id === "BD-02") assert.ok(records.some(row => row.event === "database.transaction.rollback" && row.errorType === "InjectedFailure"));
      for (const extra of outcome.extra ?? []) await logs(extra);
      console.log("CASO", JSON.stringify({ id, ...safe(outcome.result), comprobaciones: outcome.evidence,
        extra: (outcome.extra ?? []).map(safe), eventos: records.map(({ event, sqlState, externalStatus, transactionId }) =>
          ({ event, sqlState, externalStatus, transactionId })) }));
    }
    await checkBreaker();
  } finally {
    await lab.recover();
  }
  const final = await snapshot();
  assert.deepEqual(final, baseline);
  assert.equal((await call("/api/facturas/432")).data.factura.ReferenciaPago, paid.ReferenciaPago);
  console.log("INTEGRIDAD", JSON.stringify({ antes: baseline, después: final, factura432Conservada: true }));
  console.log("HTTP_LOCAL", checked);
  if (process.argv.includes("--outage")) {
    const result = execFileSync(process.execPath, ["scripts/verificar-persistencia.js", "--outage"], {
      encoding: "utf8", timeout: 90000, stdio: ["ignore", "pipe", "pipe"],
    });
    const evidence = result.split(/\r?\n/).find(line => line.startsWith("BD-04 "));
    assert.ok(evidence, "No se obtuvo evidencia de BD-04");
    console.log(evidence);
  } else {
    console.log("BD-04 no ejecutada. Use --outage con el proyecto aislado preparado.");
  }
}

verify().catch(error => {
  console.error("Verificación incompleta:", error.message);
  process.exitCode = 1;
}).finally(() => pool.end());
