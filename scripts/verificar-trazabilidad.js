require("dotenv").config({ quiet: true });
const assert = require("node:assert/strict");
const { setTimeout: sleep } = require("node:timers/promises");
const { pool } = require("../src/db");

const origin = "http://127.0.0.1:3002/api";
const invoice = { clienteId: 1, detalles: [{ trackId: 1, cantidad: 1 }] };
const expectedCodes = {
  400: "VALIDATION_ERROR", 401: "AUTHENTICATION_REQUIRED", 403: "ACCESS_DENIED",
  404: "RESOURCE_NOT_FOUND", 409: "BUSINESS_CONFLICT", 429: "RATE_LIMIT_EXCEEDED", 503: "SERVICE_UNAVAILABLE",
};
let count = 0;

async function call(method, path, status, { token, body } = {}) {
  const response = await fetch(origin + path, {
    method,
    headers: { "Content-Type": "application/json", ...(token && { Authorization: "Bearer " + token }) },
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: "error", signal: AbortSignal.timeout(15000),
  });
  count++;
  assert.equal(response.status, status, method + " " + path);
  const data = await response.json();
  const id = response.headers.get("X-Request-Id");
  assert.match(id, /^[0-9a-f-]{36}$/);
  if (status >= 400) {
    assert.equal(data.requestId, id);
    assert.equal(data.status, status);
    assert.equal(data.code, expectedCodes[status]);
  }
  return { data, id, response };
}

async function login(role) {
  const username = process.env["LAB_" + role + "_USERNAME"];
  const password = process.env["LAB_" + role + "_PASSWORD"];
  assert.ok(username && password, "Configura las cuentas LAB_*");
  const { data } = await call("POST", "/auth/login", 200, { body: { username, password } });
  assert.equal(data.user.role, role);
  return { token: data.token };
}

async function snapshot() {
  const { rows } = await pool.query(
    'SELECT (SELECT COUNT(*) FROM "Invoice") AS invoice, (SELECT COUNT(*) FROM "InvoiceLine") AS lines, ' +
    '(SELECT COUNT(*) FROM "InvoicePayment") AS payments, ' +
    '(SELECT md5(jsonb_agg(to_jsonb(t) ORDER BY "InvoiceId")::text) FROM "Invoice" t) AS invoice_hash, ' +
    '(SELECT md5(jsonb_agg(to_jsonb(t) ORDER BY "InvoiceLineId")::text) FROM "InvoiceLine" t) AS line_hash, ' +
    '(SELECT md5(jsonb_agg(to_jsonb(t) ORDER BY "InvoicePaymentId")::text) FROM "InvoicePayment" t) AS payment_hash');
  return rows[0];
}

async function verify() {
  const baseline = await snapshot();
  const admin = await login("ADMIN");
  const reader = await login("CONSULTOR");
  const endpoint = "/registros-tecnicos";
  const policy = await call("GET", endpoint + "?limit=1", 200, admin);
  assert.ok(policy.response.headers.get("RateLimit-Policy").includes('"api";q=120;w=60'));
  const getLogs = async (id, event) => {
    const filters = new URLSearchParams({ requestId: id, ...(event && { event }) });
    const { data } = await call("GET", endpoint + "?" + filters, 200, admin);
    assert.ok(Array.isArray(data.registros));
    for (const row of data.registros) {
      assert.equal(row.requestId, id);
      assert.doesNotMatch(JSON.stringify(row), /postgres:\/\/|private-canary|password|stack|cause|SELECT |Authorization|Bearer /);
      assert.ok(!JSON.stringify(row).includes(admin.token) && !JSON.stringify(row).includes(reader.token));
    }
    return data.registros;
  };
  const evidence = async (result, status, operation) => {
    const records = await getLogs(result.id, "http.request.error");
    assert.equal(records.length, 1);
    const [record] = records;
    assert.equal(record.status, status);
    assert.equal(record.code, expectedCodes[status]);
    assert.equal(record.operation, operation);
    assert.equal(record.level, status >= 500 ? "error" : "warn");
    console.log("EVIDENCIA", JSON.stringify({ response: result.data, record }));
    return record;
  };

  const beforePaid = await call("GET", "/facturas/432", 200, admin);
  assert.equal(beforePaid.data.factura.Pagada, true);
  const created = await call("POST", "/facturas", 201, { ...admin, body: invoice });
  const id = created.data.factura.facturaId;
  assert.ok(Number.isInteger(id) && id > 432);
  const path = "/facturas/" + id;
  let wait = 6000;
  let notBefore = Date.now() + wait;
  const configure = available => call("POST", "/verificaciones/proveedor", 200, { ...admin, body: { available } });

  try {
    assert.ok(created.response.headers.get("RateLimit-Policy").includes('"write";q=4;w=6'));
    const beforeRejected = await snapshot();
    const audit = async () => (await call("GET", "/auditoria", 200, admin)).data.eventos
      .filter(row => ["AUDITORIA", "NOTIFICACION"].includes(row.tipo));
    const beforeAudit = await audit();
    const commit = (await getLogs(created.id, "database.transaction.commit"))[0];
    assert.equal(commit.outcome, "committed");
    assert.equal(commit.operation, "invoice.create");
    assert.notEqual(commit.requestId, commit.transactionId);
    assert.ok(beforeAudit.some(row => row.facturaId === id && row.requestId === created.id));
    console.log("COMMIT", JSON.stringify({ status: created.response.status, requestId: created.id, record: commit }));

    const invalid = await call("POST", "/facturas", 400, { ...admin, body: { ...invoice, detallePrivado: "private-canary" } });
    await evidence(invalid, 400, "invoice.create");
    await evidence(await call("GET", endpoint, 401), 401, "system.technical_logs");
    await evidence(await call("GET", endpoint, 403, reader), 403, "system.technical_logs");
    await evidence(await call("GET", "/facturas/2147483647?privado=private-canary", 404, admin), 404, "invoice.detail");
    const conflict = await call("POST", "/facturas/432/pago", 409, admin);
    await evidence(conflict, 409, "invoice.payment");
    assert.equal((await getLogs(conflict.id, "dependency.payment.failure")).length, 0);

    try {
      await configure(false);
      const unavailable = await call("POST", path + "/pago", 503, admin);
      await evidence(unavailable, 503, "invoice.payment");
      const [external] = await getLogs(unavailable.id, "dependency.payment.failure");
      assert.equal(external.externalStatus, 503);
      assert.equal(external.reason, "unavailable");
      console.log("DEPENDENCIA", JSON.stringify(external));
    } finally {
      await configure(true);
    }

    const limited = await call("POST", path + "/pago", 429, admin);
    wait = Number(limited.response.headers.get("Retry-After")) * 1000;
    assert.ok(wait >= 1000 && wait <= 6000);
    notBefore = Date.now() + wait;
    const limitLog = await evidence(limited, 429, "invoice.payment");
    assert.equal(limitLog.policy, "write");
    assert.equal(limitLog.retryAfter * 1000, wait);
    assert.equal((await getLogs(limited.id, "dependency.payment.failure")).length, 0);
    assert.equal((await getLogs(limited.id, "database.transaction.commit")).length, 0);

    const afterRejected = await snapshot();
    assert.deepEqual(afterRejected, beforeRejected);
    assert.deepEqual(await audit(), beforeAudit);
    console.log("ANTES_RECHAZOS", JSON.stringify(beforeRejected));
    console.log("DESPUES_RECHAZOS", JSON.stringify(afterRejected));

    const atomicity = await call("POST", "/verificaciones/atomicidad", 200, admin);
    assert.equal(atomicity.data.resultado.atomicidadComprobada, true);
    const [rollback] = await getLogs(atomicity.id, "database.transaction.rollback");
    assert.equal(rollback.outcome, "rolled_back");
    assert.equal(rollback.errorType, "InjectedFailure");
    console.log("ROLLBACK", JSON.stringify({ status: 200, requestId: atomicity.id, record: rollback }));

    const consistency = await call("POST", "/verificaciones/consistencia", 200, admin);
    assert.equal(consistency.data.resultado.consistente, true);
    const rows = await getLogs(consistency.id, "database.transaction.rollback");
    assert.ok(rows.some(row => row.sqlState === "23503"));
    assert.ok(rows.some(row => row.sqlState === "23514"));
    console.log("SQLSTATE", consistency.id, "23503", "23514");
  } finally {
    await sleep(Math.max(0, notBefore - Date.now()) + 100);
    await call("DELETE", path, 200, admin);
  }
  assert.deepEqual(await snapshot(), baseline);
  assert.equal((await call("GET", "/facturas/432", 200, admin)).data.factura.ReferenciaPago, beforePaid.data.factura.ReferenciaPago);
  console.log("FINAL", JSON.stringify(baseline));
  console.log("APROBADAS", count, "solicitudes HTTP; temporal eliminada", id);
}

verify().catch(error => {
  console.error("Integración incompleta:", error.message);
  process.exitCode = 1;
}).finally(() => pool.end());
