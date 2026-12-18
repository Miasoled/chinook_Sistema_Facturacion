const assert = require("node:assert/strict");
const { randomBytes, randomUUID } = require("node:crypto");
const { once } = require("node:events");
const { test, after } = require("node:test");
const { setTimeout: sleep } = require("node:timers/promises");
const express = require("express");
const jwt = require("jsonwebtoken");
const { createApp } = require("../server");
const { pool } = require("../src/db");
const { identifyRequest, handleError } = require("../src/controllers/httpErrors");
const { createLogger, runRequest, setLogContext, log } = require("../src/infrastructure/logger");
const { PostgresTransactionManager } = require("../src/infrastructure/postgres/transactionManager");
const { PaymentAdapter } = require("../src/patterns/paymentAdapter");
const { CircuitBreaker } = require("../src/patterns/circuitBreaker");
const { createAccessTokens } = require("../src/infrastructure/accessTokens");
const { AuthService } = require("../src/services/authService");
const { ConflictError } = require("../src/domain/errors");

const secret = "postgres://user:password@internal/path";
const jwtSecret = randomBytes(32);
const tokens = createAccessTokens({ JWT_SECRET: jwtSecret.toString("base64") });
const users = {
  async findById(id) {
    return { id, username: "cuenta", role: id === 2 ? "CONSULTOR" : "ADMIN", active: id !== 3 };
  },
  async findByUsername() { return null; },
};
const auth = new AuthService({ users, tokens, passwords: { verifyPassword: async () => false } });
const admin = tokens.issue(1);
const reader = tokens.issue(2);
const errors = { 400: "VALIDATION_ERROR", 401: "AUTHENTICATION_REQUIRED", 403: "ACCESS_DENIED",
  404: "RESOURCE_NOT_FOUND", 409: "BUSINESS_CONFLICT", 429: "RATE_LIMIT_EXCEEDED",
  500: "INTERNAL_SERVER_ERROR", 502: "BAD_GATEWAY", 503: "SERVICE_UNAVAILABLE", 504: "GATEWAY_TIMEOUT" };
after(() => pool.end());

function logging(options = {}) {
  const lines = [];
  const logger = createLogger({ ENABLE_TECHNICAL_LOGS: "true", LOG_LEVEL: "debug", ...options }, (_, line) => lines.push(line));
  return { logger, lines, entries: () => lines.map(line => JSON.parse(line)) };
}

async function listen(t, app) {
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise(resolve => server.close(resolve)));
  return async (path, { token, method = "GET", body } = {}) => {
    const res = await fetch("http://127.0.0.1:" + server.address().port + path, {
      method, headers: { ...(token && { Authorization: "Bearer " + token }), "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = res.status === 204 ? undefined : await res.json();
    if (res.status >= 400) {
      assert.equal(data.status, res.status);
      assert.equal(data.code, errors[res.status]);
      assert.equal(data.requestId, res.headers.get("X-Request-Id"));
    }
    return { res, data, id: res.headers.get("X-Request-Id") };
  };
}

test("JSON con esquema limitado, retención y sanitización por selección", () => {
  const { logger, lines, entries } = logging({ LOG_RECENT_MAX_ENTRIES: "2" });
  for (const status of [400, 401, 403]) {
    logger.log("warn", "http.request.error", {
      status, code: errors[status], requestId: randomUUID(), route: "/api/" + secret,
      operation: "invoice.create", userId: 1, durationMs: 5,
      message: secret + "\n{\"level\":\"fatal\"}", cause: { Authorization: admin, passwords: [secret] },
      passwordHash: "scrypt$32768$8$1$" + secret, stack: secret.repeat(1000),
    });
  }
  assert.equal(entries().length, 3);
  for (const row of entries()) {
    assert.match(row.timestamp, /Z$/);
    assert.equal(row.level, "warn");
    assert.equal(row.event, "http.request.error");
    assert.equal(row.operation, "invoice.create");
    assert.equal(row.route, undefined);
    assert.equal(row.cause, undefined);
  }
  assert.ok(lines.every(line => Buffer.byteLength(line) <= 2048 && !line.includes("\n")));
  assert.doesNotMatch(lines.join(""), /postgres:|scrypt\$|Authorization|passwordHash|fatal/);
  assert.ok(!lines.join("").includes(admin));
  assert.deepEqual(logger.recent({ limit: 100 }).map(row => row.status), [403, 401]);
  for (const config of [{ LOG_RECENT_MAX_ENTRIES: "0" }, { LOG_RECENT_MAX_ENTRIES: "2001" },
    { LOG_LEVEL: "verbose" }, { ENABLE_TECHNICAL_LOGS: "yes" }]) {
    assert.throws(() => createLogger(config), /Configuración/);
  }
});

test("errores HTTP correlacionados, autenticación y endpoint administrativo protegido", async t => {
  const { logger, entries } = logging();
  const request = await listen(t, createApp({ auth, logger, verificationEnabled: false }));
  const expired = jwt.sign({}, jwtSecret, {
    issuer: "chinook-facturacion", audience: "chinook-api", subject: "1", expiresIn: -1,
  });
  const cases = [
    ["/api/facturas/abc", 400, { token: admin }, "invoice.detail"],
    ["/api/registros-tecnicos", 401, {}, "system.technical_logs", "missing_token"],
    ["/api/registros-tecnicos", 403, { token: reader }, "system.technical_logs", "insufficient_role"],
    ["/api/auth/me", 401, { token: expired }, "auth.me", "expired_token"],
    ["/api/auth/me", 401, { token: "abc" }, "auth.me", "invalid_token"],
    ["/api/auth/me", 401, { token: tokens.issue(3) }, "auth.me", "inactive_user"],
    ["/api/auth/login", 401, { method: "POST", body: { username: "irrelevante", password: secret } }, "auth.login", "credentials_rejected"],
    ["/api/oculto?password=" + encodeURIComponent(secret), 404, { token: admin }, "http.unmatched"],
  ];
  for (const [path, status, options, operation, reason] of cases) {
    const failed = await request(path, options);
    assert.equal(failed.res.status, status);
    const result = await request("/api/registros-tecnicos?requestId=" + failed.id + "&level=warn&status=" + status + "&event=http.request.error", { token: admin });
    assert.equal(result.res.status, 200);
    assert.equal(result.data.registros.length, 1);
    const [record] = result.data.registros;
    assert.equal(record.requestId, failed.id);
    assert.equal(record.status, status);
    assert.equal(record.operation, operation);
    assert.equal(record.reason, reason);
    assert.equal(record.level, "warn");
    assert.ok(record.durationMs >= 0);
    assert.doesNotMatch(JSON.stringify(record), /postgres:|irrelevante|password|stack/);
  }
  for (const query of ["file=secret", "requestId=nope", "level=error&level=warn", "limit=101", "event=unknown", "status=099"]) {
    assert.equal((await request("/api/registros-tecnicos?" + query, { token: admin })).res.status, 400);
  }
  assert.equal(entries().filter(row => row.operation === "system.technical_logs" && row.status === 200).length, 0);
  const disabled = await listen(t, createApp({ auth, logger: logging({ ENABLE_TECHNICAL_LOGS: "false" }).logger }));
  assert.equal((await disabled("/api/registros-tecnicos", { token: admin })).res.status, 404);
});

test("contexto asíncrono concurrente conserva rutas, identidad, rollback y un error terminal", async t => {
  const { logger, entries, lines } = logging();
  const app = express();
  app.locals.technicalLogger = logger;
  app.use(identifyRequest);
  const database = new PostgresTransactionManager({
    connect: async () => ({ async query() {}, release() {} }),
  });
  const rejected = Object.assign(new Error(secret + "\nAuthorization: Bearer " + admin, { cause: { password: secret } }), { code: "23503" });
  app.get("/ok", async (req, res) => {
    setLogContext({ operation: "invoice.create", route: "/api/facturas", userId: 1 });
    await database.run(() => sleep(15));
    res.json({ ok: true });
  });
  app.get("/conflict", async () => {
    setLogContext({ operation: "invoice.edit", route: "/api/facturas/:id", userId: 2 });
    await database.run(async () => { await sleep(4); throw new ConflictError(); });
  });
  app.get("/database", async () => {
    setLogContext({ operation: "invoice.payment", route: "/api/facturas/:id/pago", userId: 11 });
    await database.run(async () => { await sleep(8); throw rejected; });
  });
  app.use(handleError);
  const request = await listen(t, app);
  const results = await Promise.all(["/ok", "/conflict", "/database"].map(path => request(path)));
  assert.equal(new Set(results.map(result => result.id)).size, 3);
  const byId = id => entries().filter(row => row.requestId === id);
  const [ok, conflict, failure] = results;
  assert.ok(byId(ok.id).some(row => row.event === "database.transaction.commit" && row.userId === 1));
  for (const [requestResult, status, userId, operation] of [[conflict, 409, 2, "invoice.edit"], [failure, 500, 11, "invoice.payment"]]) {
    const logs = byId(requestResult.id);
    const rollback = logs.find(row => row.event === "database.transaction.rollback");
    assert.ok(rollback.transactionId);
    assert.notEqual(rollback.transactionId, requestResult.id);
    assert.equal(rollback.outcome, "rolled_back");
    assert.ok(logs.every(row => row.operation === operation && row.userId === userId));
    assert.equal(logs.filter(row => row.event === "http.request.error" && row.status === status).length, 1);
  }
  assert.equal(byId(failure.id).find(row => row.event === "database.transaction.rollback").sqlState, "23503");
  assert.doesNotMatch(lines.join("") + JSON.stringify(failure.data), /postgres:|Authorization/);
  assert.ok(!lines.join("").includes(admin));
});

test("inicio y cierre de sesión registran la identidad verificada sin credenciales", async t => {
  const { logger, entries, lines } = logging();
  const fixture = new AuthService({
    users: { ...users, findByUsername: () => users.findById(1) },
    tokens, passwords: { verifyPassword: async () => true },
  });
  const request = await listen(t, createApp({ auth: fixture, logger }));
  const session = await request("/api/auth/login", { method: "POST", body: { username: "cuenta", password: secret } });
  assert.equal(session.res.status, 200);
  const logout = await request("/api/auth/logout", { method: "POST", token: session.data.token });
  assert.equal(logout.res.status, 204);
  for (const [result, event] of [[session, "security.login.success"], [logout, "security.logout"]]) {
    assert.ok(entries().some(row => row.requestId === result.id && row.event === event && row.role === "ADMIN" && row.userId === 1));
  }
  assert.ok(!lines.join("").includes(session.data.token));
  assert.ok(!lines.join("").includes(secret));
});

test("acceso al pool, COMMIT y rollback fallidos, descarte y fallo del logger", async () => {
  const { logger, entries } = logging();
  const primary = Object.assign(new Error(secret), { code: "40001" });
  const secondary = Object.assign(new Error("SQL no registrado"), { code: "40P01" });
  let discard;
  const database = new PostgresTransactionManager({
    connect: async () => ({
      async query(command) {
        if (command === "COMMIT") throw primary;
        if (command === "ROLLBACK") throw secondary;
      },
      release(value) { discard = value; },
    }),
  });
  await runRequest(logger, randomUUID(), "POST", () => assert.rejects(database.run(async () => "no confirmado"), error => error === primary));
  assert.equal(discard, true);
  const rows = entries();
  assert.ok(rows.some(row => row.event === "database.transaction.rollback_failure" && row.sqlState === "40P01"));
  assert.ok(rows.some(row => row.event === "database.transaction.failure" && row.stage === "commit" && row.sqlState === "40001"));
  assert.ok(rows.some(row => row.event === "database.connection.discard"));
  assert.ok(!rows.some(row => ["database.transaction.commit", "database.transaction.rollback"].includes(row.event)));

  const disconnected = new PostgresTransactionManager({ connect: async () => { throw new Error(secret); } });
  await runRequest(logger, randomUUID(), "POST", () => assert.rejects(disconnected.run(async () => assert.fail())));
  assert.ok(entries().some(row => row.event === "database.transaction.failure" && row.stage === "acquire"));

  const statements = [];
  const available = new PostgresTransactionManager({
    connect: async () => ({ async query(command) { statements.push(command); }, release() {} }),
  });
  const broken = { log() { throw new Error("sink"); } };
  assert.equal(await runRequest(broken, randomUUID(), "POST", () => available.run(async () => 42)), 42);
  assert.deepEqual(statements, ["BEGIN", "COMMIT"]);
  await runRequest(broken, randomUUID(), "POST", () => assert.rejects(available.run(async () => { throw primary; }), error => error === primary));
  assert.deepEqual(statements, ["BEGIN", "COMMIT", "BEGIN", "ROLLBACK"]);

  const rollbackOnCommit = new PostgresTransactionManager({
    connect: async () => ({
      async query() { return { command: "ROLLBACK" }; }, release() {},
    }),
  });
  const id = randomUUID();
  await runRequest(logger, id, "POST", () => assert.rejects(rollbackOnCommit.run(async () => 42)));
  const reverted = entries().filter(row => row.requestId === id);
  assert.ok(reverted.some(row => row.event === "database.transaction.rollback" && row.stage === "commit"));
  assert.ok(!reverted.some(row => row.event === "database.transaction.commit"));
});

test("dependencias 502/503/504 correlacionadas sin datos originales del proveedor", async t => {
  const { logger, entries, lines } = logging();
  const app = express();
  app.locals.technicalLogger = logger;
  app.use(identifyRequest);
  const sources = {
    502: async () => Response.json({ password: secret }),
    503: async () => new Response(secret, { status: 503 }),
    504: async () => { throw new DOMException(secret, "TimeoutError"); },
  };
  for (const [status, source] of Object.entries(sources)) {
    const adapter = new PaymentAdapter("http://provider", source);
    app.post("/" + status, async () => {
      setLogContext({ operation: "invoice.payment", route: "/api/facturas/:id/pago" });
      await adapter.pay(1, 1);
    });
  }
  app.use(handleError);
  const request = await listen(t, app);
  for (const [status, reason] of [[502, "invalid_response"], [503, "unavailable"], [504, "timeout"]]) {
    const failure = await request("/" + status, { method: "POST" });
    assert.equal(failure.res.status, status);
    const rows = entries().filter(row => row.requestId === failure.id);
    assert.ok(rows.some(row => row.event === "dependency.payment.failure" && row.status === status && row.reason === reason));
    assert.equal(rows.filter(row => row.event === "http.request.error").length, 1);
  }
  assert.doesNotMatch(lines.join(""), /postgres:|provider\/|password/);
});

test("circuito registra transiciones y bloqueo, los conflictos no son fallos externos", async () => {
  const { logger, entries } = logging();
  let available = false;
  const adapter = new PaymentAdapter("http://provider", async () => available
    ? Response.json({ success: true, amount: 1, invoiceId: 1, transactionCode: "sim" })
    : new Response(secret, { status: 503 }));
  const circuit = new CircuitBreaker(adapter, { umbral: 1, tiempoRecuperacion: 0 });
  await runRequest(logger, randomUUID(), "POST", async () => {
    await assert.rejects(circuit.pay(1, 1));
    circuit.tiempoRecuperacion = Infinity;
    await assert.rejects(circuit.pay(1, 1));
    available = true;
    circuit.tiempoRecuperacion = 0;
    await circuit.pay(1, 1);
    const conflict = new CircuitBreaker({ async pay() { throw new ConflictError(); } });
    await assert.rejects(conflict.pay(1, 1), ConflictError);
    assert.equal(conflict.obtenerEstado().fallos, 0);
  });
  assert.ok(entries().some(row => row.event === "dependency.circuit.rejected" && row.circuitState === "OPEN"));
  assert.deepEqual(entries().filter(row => row.event === "dependency.circuit.transition").map(row => row.circuitState), ["OPEN", "HALF-OPEN", "CLOSED"]);
  assert.equal(entries().filter(row => row.event === "dependency.payment.failure").length, 1);
});

test("429 acotados conservan correlación individual al inicio de una ráfaga", async t => {
  const { logger, entries } = logging({ LOG_RECENT_MAX_ENTRIES: "25" });
  const request = await listen(t, createApp({ auth, logger, rateLimitEnv: { RATE_LIMIT_API_MAX: "1" } }));
  assert.equal((await request("/api/auth/me", { token: admin })).res.status, 200);
  const ids = [];
  for (let i = 0; i < 25; i++) {
    const result = await request("/api/auth/me", { token: admin });
    assert.equal(result.res.status, 429);
    ids.push(result.id);
    assert.ok(Number(result.res.headers.get("Retry-After")) > 0);
  }
  const records = entries().filter(row => row.status === 429);
  assert.equal(records.length, 20);
  assert.deepEqual(records.map(row => row.requestId), ids.slice(0, 20));
  assert.ok(records.every(row => row.policy === "api" && row.retryAfter > 0 && row.level === "warn"));
  assert.ok(logger.recent({ limit: 100 }).length <= 25);
});
