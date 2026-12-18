require("dotenv").config({ quiet: true });
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { performance } = require("node:perf_hooks");
const { setTimeout: sleep } = require("node:timers/promises");
const { Pool } = require("pg");

const outage = process.argv.includes("--outage");
const base = "http://127.0.0.1:" + (outage ? 3003 : 3002) + "/api";
const db = new Pool({
  host: "127.0.0.1", port: outage ? 5434 : 5433, user: "chinook_user", database: "chinook",
  password: process.env.POSTGRES_PASSWORD ?? process.env.DB_PASSWORD, connectionTimeoutMillis: 5000,
});
// pg descarta las conexiones inactivas al detener PostgreSQL.
db.on("error", () => {});
const project = ["compose", "-p", "chinook-persistencia67", "-f", "docker-compose.yml", "-f", "docker-compose.persistence.yml"];
const docker = args => execFileSync("docker", args, { encoding: "utf8", timeout: 45000, stdio: ["ignore", "pipe", "pipe"] }).trim();
const compose = args => docker([...project, ...args]);

async function call(path, { token, method = "GET", body, expected = 200 } = {}) {
  const start = performance.now();
  const response = await fetch(base + path, {
    method, headers: { "Content-Type": "application/json", ...(token && { Authorization: "Bearer " + token }) },
    body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(15000), redirect: "error",
  });
  const data = await response.json();
  const id = response.headers.get("X-Request-Id");
  const durationMs = Math.round(performance.now() - start);
  assert.equal(response.status, expected, method + " " + path);
  assert.match(id, /^[0-9a-f-]{36}$/);
  if (expected >= 400) {
    assert.equal(data.requestId, id);
    assert.equal(data.status, expected);
    assert.doesNotMatch(JSON.stringify(data), /postgres:\/\/|ECONN|EPIPE|SELECT |stack|cause/);
  }
  return { response, data, id, durationMs };
}

async function login() {
  const { LAB_ADMIN_USERNAME: username, LAB_ADMIN_PASSWORD: password } = process.env;
  assert.ok(username && password, "Configure la cuenta ADMIN local.");
  const { data } = await call("/auth/login", { method: "POST", body: { username, password } });
  assert.equal(data.user.role, "ADMIN");
  return { token: data.token };
}

async function snapshot() {
  const { rows } = await db.query(
    'SELECT (SELECT COUNT(*) FROM "Invoice") AS invoices, (SELECT COUNT(*) FROM "InvoiceLine") AS lines, ' +
    '(SELECT COUNT(*) FROM "InvoicePayment") AS payments, ' +
    '(SELECT md5(jsonb_agg(to_jsonb(t) ORDER BY "InvoiceId")::text) FROM "Invoice" t) AS invoices_hash, ' +
    '(SELECT md5(jsonb_agg(to_jsonb(t) ORDER BY "InvoiceLineId")::text) FROM "InvoiceLine" t) AS lines_hash, ' +
    '(SELECT md5(jsonb_agg(to_jsonb(t) ORDER BY "InvoicePaymentId")::text) FROM "InvoicePayment" t) AS payments_hash, ' +
    '(SELECT COUNT(*) FROM "AppUser") AS accounts');
  return rows[0];
}

async function records(auth, id, event) {
  const query = new URLSearchParams({ requestId: id, ...(event && { event }) });
  const { data } = await call("/registros-tecnicos?" + query, auth);
  assert.ok(Array.isArray(data.registros));
  for (const row of data.registros) {
    assert.equal(row.requestId, id);
    assert.doesNotMatch(JSON.stringify(row), /postgres:\/\/|Authorization|Bearer |SELECT |stack|secret/);
    assert.ok(!JSON.stringify(row).includes(auth.token));
  }
  return data.registros;
}

async function verifyPersistence() {
  const auth = await login();
  const baseline = await snapshot();
  assert.equal((await call("/facturas/432", auth)).data.factura.Pagada, true);
  const verify = name => call("/verificaciones/" + name, { ...auth, method: "POST" });
  const consistency = await verify("consistencia");
  const result = consistency.data.resultado;
  assert.equal(result.consistente, true);
  assert.deepEqual(result.clasificacionClaveForanea, { sqlState: "23503", status: 409, code: "BUSINESS_CONFLICT" });
  assert.deepEqual(result.cantidadCero.clasificacion, { sqlState: "23514", status: 400, code: "VALIDATION_ERROR" });
  const consistencyLogs = await records(auth, consistency.id, "database.transaction.rollback");
  for (const state of ["23503", "23514"]) {
    const row = consistencyLogs.find(entry => entry.sqlState === state);
    assert.ok(row?.transactionId);
    assert.equal(row.code, state === "23503" ? "BUSINESS_CONFLICT" : "VALIDATION_ERROR");
  }
  console.log("BD-01", JSON.stringify({ http: 200, requestId: consistency.id,
    fk: result.clasificacionClaveForanea, check: result.cantidadCero.clasificacion,
    registros: consistencyLogs.filter(row => row.sqlState).map(row => ({ transactionId: row.transactionId, sqlState: row.sqlState, outcome: row.outcome })) }));

  const commercialEvents = async () => (await call("/auditoria", auth)).data.eventos.filter(row => ["AUDITORIA", "NOTIFICACION"].includes(row.tipo));
  const before = await snapshot();
  const beforeEvents = await commercialEvents();
  const atomic = await verify("atomicidad");
  const r = atomic.data.resultado;
  assert.equal(r.atomicidadComprobada, true);
  assert.deepEqual([r.facturasPersistidas, r.detallesPersistidos], [0, 0]);
  await call("/facturas/" + r.facturaTemporalId, { ...auth, expected: 404 });
  const after = await snapshot();
  assert.deepEqual(after, before);
  assert.deepEqual(await commercialEvents(), beforeEvents);
  const [rollback] = await records(auth, atomic.id, "database.transaction.rollback");
  assert.equal(rollback.outcome, "rolled_back");
  console.log("BD-02", JSON.stringify({ requestId: atomic.id, http: 200, facturaTemporal: r.facturaTemporalId,
    persisted: [r.facturasPersistidas, r.detallesPersistidos], before, after, rollback }));

  const isolation = await verify("aislamiento");
  const i = isolation.data.resultado;
  assert.equal(i.aislamientoComprobado, true);
  assert.equal(i.totalFinal, i.totalSegunDetalles);
  const concurrent = await verify("cobro-concurrente");
  const c = concurrent.data.resultado;
  assert.equal(c.cobroUnico, true);
  assert.equal(c.pagosRegistrados, 1);
  assert.deepEqual([c.clienteA.codigoHttp, c.clienteB.codigoHttp].sort(), [200, 409]);
  await call("/facturas/" + c.facturaTemporal, { ...auth, expected: 404 });
  await call("/facturas/" + i.facturaTemporal, { ...auth, expected: 404 });
  assert.deepEqual(await snapshot(), baseline);
  console.log("BD-03", JSON.stringify({ http: 200, requestIdAislamiento: isolation.id, requestIdCobro: concurrent.id,
    rondas: i.rondasConcurrentes, cantidades: i.cantidadesFinales, total: i.totalFinal, detalle: i.totalSegunDetalles,
    intentos: [c.clienteA.codigoHttp, c.clienteB.codigoHttp], pagos: c.pagosRegistrados, temporalEliminada: c.facturaTemporal }));
  console.log("BASE_Y_FINAL", JSON.stringify(baseline));
}

async function verifyOutage() {
  const pgId = compose(["ps", "-q", "postgres"]);
  const appId = compose(["ps", "-q", "app"]);
  assert.ok(pgId && appId, "Inicia el proyecto aislado antes de ejecutar la prueba.");
  assert.equal(docker(["inspect", "--format", '{{index .Config.Labels "com.docker.compose.project"}}', pgId]), "chinook-persistencia67");
  assert.equal(docker(["inspect", "--format", "{{.State.Health.Status}}", pgId]), "healthy");
  const appStarted = docker(["inspect", "--format", "{{.State.StartedAt}}", appId]);
  const baseline = await snapshot();
  const auth = await login();
  const path = "/facturas?pagina=1";
  const before = await call(path, auth);
  await call("/ready");
  let failure, ready, life, outageLog, queryLog, recoveryMs;
  try {
    compose(["stop", "-t", "5", "postgres"]);
    assert.equal(docker(["inspect", "--format", "{{.State.Running}}", pgId]), "false");
    failure = await call(path, { ...auth, expected: 503 });
    assert.equal(failure.data.code, "DATABASE_UNAVAILABLE");
    assert.equal(failure.response.headers.get("WWW-Authenticate"), null);
    ready = await call("/ready", { expected: 503 });
    assert.equal(ready.data.code, "DATABASE_UNAVAILABLE");
    life = await call("/health");
    assert.equal(docker(["inspect", "--format", "{{.State.StartedAt}}", appId]), appStarted);
    const logs = compose(["logs", "--no-log-prefix", "--tail=80", "app"]).split(/\r?\n/).flatMap(line => {
      try { return [JSON.parse(line)]; } catch { return []; }
    }).filter(row => row.requestId === failure.id);
    outageLog = logs.find(row => row.event === "http.request.error");
    queryLog = logs.find(row => row.event === "database.query.failure");
    assert.equal(outageLog?.code, "DATABASE_UNAVAILABLE");
    assert.equal(queryLog?.code, "DATABASE_UNAVAILABLE");
    assert.equal(outageLog.operation, "invoice.list");
    assert.equal(outageLog.userId, undefined); // El fallo ocurre antes de establecer la identidad.
    assert.doesNotMatch(JSON.stringify(logs), /postgres:\/\/|Authorization|Bearer |SELECT |stack/);
  } finally {
    const start = performance.now();
    compose(["start", "postgres"]);
    while (docker(["inspect", "--format", "{{.State.Health.Status}}", pgId]) !== "healthy") {
      if (performance.now() - start > 30000) throw new Error("PostgreSQL aislado inició, pero no quedó saludable en 30 segundos.");
      await sleep(250);
    }
    recoveryMs = Math.round(performance.now() - start);
  }

  assert.equal(docker(["inspect", "--format", "{{.State.Health.Status}}", pgId]), "healthy");
  assert.equal(docker(["inspect", "--format", "{{.State.StartedAt}}", appId]), appStarted);
  const restored = await call(path, auth);
  assert.equal(restored.data.total, before.data.total);
  assert.deepEqual(await snapshot(), baseline);
  assert.ok((await records(auth, failure.id, "http.request.error")).some(row => row.code === "DATABASE_UNAVAILABLE"));
  assert.ok((await records(auth, restored.id, "database.availability.recovered")).length === 1);
  console.log("BD-04", JSON.stringify({ antes: { http: 200, durationMs: before.durationMs, requestId: before.id },
    fallo: { http: 503, durationMs: failure.durationMs, body: failure.data, report: outageLog, query: queryLog },
    durante: { health: life.response.status, ready: ready.response.status, startedAtSinCambio: true },
    recuperacion: { postgres: "healthy", recoveryMs, http: 200, durationMs: restored.durationMs, requestId: restored.id },
    baseYFinal: baseline }));
}

(outage ? verifyOutage() : verifyPersistence()).catch(error => {
  console.error("Comprobación incompleta:", error.message);
  process.exitCode = 1;
}).finally(() => db.end());
