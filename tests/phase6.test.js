const assert = require("node:assert/strict");
const { EventEmitter, once } = require("node:events");
const { randomUUID } = require("node:crypto");
const { test, after } = require("node:test");
const { pool } = require("../src/db");
const { createApp } = require("../server");
const { readPostgresSettings } = require("../src/config/postgres");
const { ConflictError, ValidationError } = require("../src/domain/errors");
const { observePostgresError, postgresFailure } = require("../src/infrastructure/postgres/postgresErrorMapper");
const { PostgresTransactionManager } = require("../src/infrastructure/postgres/transactionManager");
const { createLogger, runRequest } = require("../src/infrastructure/logger");
const { PaymentAdapter } = require("../src/patterns/paymentAdapter");
const { regressionAuth } = require("./helpers/auth");

after(() => pool.end());
const sensitive = "SELECT password postgres://user:secret@host";
const errorWith = (code, fields) => Object.assign(new Error(sensitive), { code, ...fields });
const pgError = (code, table, constraint) => errorWith(code, { schema: "public", table, constraint });
const classify = (error, stage = "work") => postgresFailure(observePostgresError(error, stage));

test("clasificación de restricciones explícitas y SQLSTATE de programación", () => {
  const restricted = [
    [pgError("23505", "InvoicePayment", "InvoicePayment_InvoiceId_key"), ConflictError, 409],
    [pgError("23503", "Invoice", "FK_InvoiceCustomerId"), ConflictError, 409],
    [pgError("23503", "InvoiceLine", "FK_InvoiceLineTrackId"), ConflictError, 409],
    [pgError("23503", "InvoicePayment", "InvoicePayment_InvoiceId_fkey"), ConflictError, 409],
    [pgError("23514", "InvoiceLine", "ck_invoiceline_quantity_positive"), ValidationError, 400],
  ];
  for (const [error, type, status] of restricted) {
    const mapped = classify(error);
    assert.ok(mapped instanceof type);
    assert.equal(mapped.statusCode, status);
    assert.equal(mapped.cause, error);
    assert.ok(!mapped.publicMessage.includes(sensitive));
  }
  for (const error of [
    pgError("23505", "Invoice", "PK_Invoice"), pgError("23503", "InvoiceLine", "FK_InvoiceLineInvoiceId"),
    pgError("23514", "Invoice", "ck_invoice_total_nonnegative"),
    pgError("23514", "InvoiceLine", "ck_invoiceline_unitprice_nonnegative"),
    errorWith("23502"), errorWith("22001"), errorWith("22003"), errorWith("22P02"), errorWith("42601"), errorWith("ZZ999"),
  ]) assert.equal(classify(error), error);
});

test("conexión, bloqueo y cancelación se clasifican solo desde PostgreSQL", () => {
  for (const code of ["08000", "08006", "08P01", "57P01", "57P02", "57P03", "53300", "ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "EPIPE"]) {
    const raw = errorWith(code);
    assert.equal(postgresFailure(raw), raw);
    assert.equal(classify(raw).code, "DATABASE_UNAVAILABLE");
  }
  for (const code of ["40001", "40P01", "55P03"]) assert.equal(classify(errorWith(code)).code, "DATABASE_BUSY");
  assert.equal(classify(errorWith("57014")).code, "DATABASE_QUERY_CANCELLED");
  assert.equal(classify(new Error("Query read timeout")).code, "DATABASE_QUERY_CANCELLED");
  assert.equal(classify(new Error("timeout exceeded when trying to connect"), "acquire").code, "DATABASE_UNAVAILABLE");
  assert.equal(classify(errorWith("08007")).code, "TRANSACTION_OUTCOME_UNKNOWN");
  assert.equal(classify(errorWith("ECONNRESET"), "commit").code, "TRANSACTION_OUTCOME_UNKNOWN");
  assert.equal(classify(errorWith("57014"), "commit").code, "DATABASE_QUERY_CANCELLED");
});

test("configuración válida del pool y límites de espera", () => {
  assert.deepEqual(readPostgresSettings({}), { max: 10, connectionTimeoutMillis: 5000, statement_timeout: 8000, query_timeout: 10000 });
  for (const env of [
    { DB_POOL_MAX: "0" }, { DB_POOL_MAX: "101" }, { DB_CONNECT_TIMEOUT_MS: "1e3" },
    { DB_CONNECT_TIMEOUT_MS: "60001" }, { DB_QUERY_TIMEOUT_MS: "8000" }, { DB_STATEMENT_TIMEOUT_MS: "3.5" },
  ]) assert.throws(() => readPostgresSettings(env), /PostgreSQL|TIMEOUT/);
});

function capture() {
  const lines = [];
  return {
    lines,
    logger: createLogger({ LOG_LEVEL: "debug" }, (_, line) => lines.push(line)),
    entries: () => lines.map(line => JSON.parse(line)),
  };
}

function transaction(onQuery, onConnect) {
  const statements = [];
  const releases = [];
  const client = new EventEmitter();
  client.query = async (...args) => {
    statements.push(args[0]);
    return onQuery?.(...args);
  };
  client.release = discard => releases.push(discard);
  const manager = new PostgresTransactionManager({
    connect: async () => { await onConnect?.(); return client; },
  });
  return { manager, client, statements, releases };
}

test("fallo del pool y desconexión de cliente activo se descartan sin COMMIT", async () => {
  const acquire = new Error("timeout exceeded when trying to connect");
  const unavailable = errorWith("ECONNRESET");
  const waiting = transaction(null, () => { throw acquire; });
  const disconnected = transaction();
  const { logger, entries } = capture();
  await runRequest(logger, randomUUID(), "POST", async () => {
    await assert.rejects(waiting.manager.run(async () => assert.fail()), error => error === acquire);
    await assert.rejects(disconnected.manager.run(async () => {
      disconnected.client.emit("error", unavailable);
      return "no debe confirmarse";
    }), error => error === unavailable);
  });
  assert.deepEqual(disconnected.statements, ["BEGIN"]);
  assert.deepEqual(disconnected.releases, [true]);
  assert.equal(disconnected.client.listenerCount("error"), 0);
  assert.equal(postgresFailure(unavailable).code, "DATABASE_UNAVAILABLE");
  assert.ok(entries().some(row => row.stage === "acquire" && row.code === "DATABASE_UNAVAILABLE"));
  assert.ok(entries().some(row => row.event === "database.connection.discard"));
  assert.ok(!entries().some(row => row.event === "database.transaction.commit"));
});

test("resultado incierto de COMMIT conserva la causa, correlación y no ejecuta ROLLBACK", async () => {
  for (const failure of [errorWith("ECONNRESET"), errorWith("08007"), new Error("Query read timeout")]) {
    const { logger, entries } = capture();
    const fixture = transaction(sql => { if (sql === "COMMIT") throw failure; });
    const id = randomUUID();
    await runRequest(logger, id, "POST", () => assert.rejects(fixture.manager.run(async () => 1), error => error === failure));
    assert.deepEqual(fixture.statements, ["BEGIN", "COMMIT"]);
    assert.deepEqual(fixture.releases, [true]);
    assert.equal(postgresFailure(failure).code, "TRANSACTION_OUTCOME_UNKNOWN");
    const uncertain = entries().find(row => row.event === "database.transaction.uncertain");
    assert.equal(uncertain.requestId, id);
    assert.equal(uncertain.outcome, "unknown");
    assert.ok(uncertain.transactionId);
    assert.ok(!entries().some(row => /rollback|\.commit$/.test(row.event)));
  }
});

test("una excepción SQL ordinaria revierte; un fallo de rollback conserva la original", async () => {
  for (const badRollback of [false, true]) {
    const original = pgError("23514", "InvoiceLine", "ck_invoiceline_quantity_positive");
    const fixture = transaction(sql => {
      if (sql === "sentencia") throw original;
      if (sql === "ROLLBACK" && badRollback) throw errorWith("EPIPE");
    });
    const { logger, entries } = capture();
    await runRequest(logger, randomUUID(), "POST", () =>
      assert.rejects(fixture.manager.run(tx => tx.query("sentencia")), error => error === original));
    assert.deepEqual(fixture.statements, ["BEGIN", "sentencia", "ROLLBACK"]);
    assert.deepEqual(fixture.releases, [badRollback]);
    assert.equal(postgresFailure(original).statusCode, 400);
    const event = entries().find(row => row.event === (badRollback ? "database.transaction.rollback_failure" : "database.transaction.rollback"));
    assert.equal(event.outcome, badRollback ? "failed" : "rolled_back");
    assert.ok(!entries().some(row => row.event === "database.transaction.rollback" && badRollback));
  }
});

async function http(t, app) {
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise(resolve => server.close(resolve)));
  return async (path, options) => {
    const response = await fetch("http://127.0.0.1:" + server.address().port + path, options);
    return { response, body: await response.json() };
  };
}

test("indisponibilidad durante autenticación responde 503 correlacionado y health permanece 200", async t => {
  const { logger, entries, lines } = capture();
  const { auth, headers } = regressionAuth();
  const rejected = errorWith("ECONNREFUSED");
  const { authenticate } = auth;
  let offline = true;
  auth.authenticate = async function (token) {
    if (offline) throw observePostgresError(rejected, "query");
    return authenticate.call(this, token);
  };
  const query = t.mock.method(pool, "query", async () => {
    if (offline) throw observePostgresError(rejected, "query");
    return { rows: [{}] };
  });
  const request = await http(t, createApp({ auth, logger }));
  const health = await request("/api/health");
  assert.equal(health.response.status, 200);
  assert.equal(query.mock.callCount(), 0);
  for (const route of ["/api/facturas", "/api/ready"]) {
    const { response, body } = await request(route, { headers });
    assert.equal(response.status, 503);
    assert.equal(body.status, 503);
    assert.equal(body.code, "DATABASE_UNAVAILABLE");
    assert.equal(response.headers.get("WWW-Authenticate"), null);
    assert.equal(response.headers.get("X-Request-Id"), body.requestId);
    const event = entries().find(row => row.requestId === body.requestId && row.event === "http.request.error");
    assert.equal(event.systemCode, "ECONNREFUSED");
    assert.equal(event.status, 503);
    assert.ok(!JSON.stringify(body).includes(sensitive));
  }
  offline = false;
  assert.equal((await request("/api/auth/me", { headers })).response.status, 200);
  assert.equal((await request("/api/ready")).response.status, 200);
  assert.ok(!lines.join("").includes(sensitive));
});

test("cobro con COMMIT incierto no se reintenta ni emite confirmación", async t => {
  const { auth, headers } = regressionAuth();
  const { logger, entries } = capture();
  const statements = [];
  const requestedPay = t.mock.method(PaymentAdapter.prototype, "pay", async () => ({ aprobado: true, codigo: "ref" }));
  t.mock.method(pool, "connect", async () => ({
    async query(sql) {
      statements.push(sql);
      if (sql === "COMMIT") throw errorWith("ECONNRESET");
      if (sql.includes('INSERT INTO "InvoicePayment"')) return { rows: [{ PaidAt: "2026-01-01" }] };
      if (sql.includes('FROM "InvoicePayment"')) return { rows: [] };
      if (sql.includes('FROM "Invoice"')) return { rows: [{ Total: "1.00" }] };
      return {};
    },
    release(discard) { assert.equal(discard, true); },
  }));
  const request = await http(t, createApp({ auth, logger }));
  const { response, body } = await request("/api/facturas/1000/pago", { method: "POST", headers });
  assert.equal(response.status, 503);
  assert.equal(body.code, "TRANSACTION_OUTCOME_UNKNOWN");
  assert.equal(body.requestId, response.headers.get("X-Request-Id"));
  assert.equal(requestedPay.mock.callCount(), 1);
  assert.equal(statements.filter(sql => sql === "COMMIT").length, 1);
  assert.ok(!statements.includes("ROLLBACK"));
  const records = (await request("/api/auditoria", { headers })).body.eventos.filter(row => row.facturaId === 1000);
  assert.ok(records.some(row => row.tipo === "RECHAZO"));
  assert.ok(!records.some(row => ["AUDITORIA", "NOTIFICACION"].includes(row.tipo)));
  assert.ok(entries().some(row => row.event === "database.transaction.uncertain" && row.requestId === body.requestId));
});
