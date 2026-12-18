const assert = require("node:assert/strict");
const { randomBytes } = require("node:crypto");
const { once } = require("node:events");
const { readFileSync } = require("node:fs");
const { setTimeout: sleep } = require("node:timers/promises");
const { runInNewContext } = require("node:vm");
const { after, test } = require("node:test");
const jwt = require("jsonwebtoken");
const { createApp } = require("../server");
const { readRateLimits } = require("../src/config/rateLimits");
const { pool } = require("../src/db");
const { AuthService } = require("../src/services/authService");
const { createAccessTokens } = require("../src/infrastructure/accessTokens");
const { AcidVerificationService } = require("../src/services/acidVerificationService");
const { PaymentAdapter } = require("../src/patterns/paymentAdapter");
const { PaymentProviderClient } = require("../src/infrastructure/paymentProviderClient");

const credentials = randomBytes(20).toString("base64url");
const identities = [
  { id: 1, username: "admin-lab", role: "ADMIN", active: true, hash: "fixture" },
  { id: 2, username: "lector-lab", role: "CONSULTOR", active: true, hash: "fixture" },
];
const invoice = { clienteId: 1, detalles: [{ trackId: 1, cantidad: 1 }] };
after(() => pool.end());

async function start(t, rateLimitEnv = {}, { verificationEnabled = true, verifyPassword } = {}) {
  const secret = randomBytes(32);
  const tokens = createAccessTokens({ JWT_SECRET: secret.toString("base64") });
  const users = {
    findById: t.mock.fn(async id => identities.find(user => user.id === id)),
    findByUsername: async name => identities.find(user => user.username === name),
  };
  const passwords = { verifyPassword: t.mock.fn(verifyPassword ?? (async (value, hash) => value === credentials && !!hash)) };
  const auth = new AuthService({ users, passwords, tokens });
  const server = createApp({ auth, verificationEnabled, rateLimitEnv }).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise(resolve => server.close(resolve)));
  const admin = tokens.issue(1);
  const reader = tokens.issue(2);
  const anotherAdmin = jwt.sign({}, secret, {
    subject: "1", issuer: "chinook-facturacion", audience: "chinook-api", expiresIn: 300, jwtid: "another",
  });
  async function request(path, { method = "GET", token, body, headers } = {}) {
    const result = await fetch("http://127.0.0.1:" + server.address().port + path, {
      method,
      headers: { "Content-Type": "application/json", ...(token && { Authorization: "Bearer " + token }), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { result, data: result.headers.get("Content-Type")?.includes("json") ? await result.json() : await result.text() };
  }
  function login(username = "admin-lab", password = "incorrecta") {
    return request("/api/auth/login", { method: "POST", body: { username, password } });
  }
  return { request, login, admin, reader, anotherAdmin, users, passwords };
}

function rateLimited({ result, data }, policy, maxSeconds) {
  assert.equal(result.status, 429);
  assert.equal(data.status, 429);
  assert.equal(data.code, "RATE_LIMIT_EXCEEDED");
  assert.equal(data.message, "Se ha superado el límite de solicitudes. Inténtelo nuevamente más tarde.");
  assert.match(data.requestId, /^[0-9a-f-]{36}$/);
  assert.equal(result.headers.get("X-Request-Id"), data.requestId);
  assert.deepEqual(Object.keys(data).sort(), ["code", "message", "requestId", "status"]);
  const retry = Number(result.headers.get("Retry-After"));
  assert.ok(Number.isInteger(retry) && retry >= 1 && retry <= maxSeconds);
  assert.ok(result.headers.get("RateLimit").includes('"' + policy + '";r=0;t=' + retry));
  assert.ok(result.headers.get("RateLimit-Policy").includes('"' + policy + '";q='));
  assert.doesNotMatch(result.headers.get("RateLimit") + result.headers.get("RateLimit-Policy"), /pk=/);
  assert.equal(result.headers.get("X-RateLimit-Remaining"), null);
  return retry;
}

test("cuota API, último acceso permitido, renovación e identidades independientes", async t => {
  const { request, admin, reader, anotherAdmin } = await start(t, {
    RATE_LIMIT_API_MAX: "2", RATE_LIMIT_API_WINDOW_MS: "1000",
  });
  for (const expected of [1, 0]) {
    const allowed = await request("/api/auth/me", { token: admin });
    assert.equal(allowed.result.status, 200);
    assert.ok(allowed.result.headers.get("RateLimit").includes('"api";r=' + expected));
  }
  const spoof = { "X-Usuario": "otro", "X-Role": "ADMIN", "X-Forwarded-For": "198.51.100.2", "X-Real-IP": "198.51.100.3" };
  const blocked = await request("/api/auth/me?userId=999", { token: anotherAdmin, headers: spoof });
  const retry = rateLimited(blocked, "api", 1);
  rateLimited(await request("/api/auth/me", { token: admin }), "api", 1);
  assert.equal((await request("/api/auth/me", { token: reader })).result.status, 200);
  await sleep(retry * 1000 + 30);
  assert.equal((await request("/api/auth/me", { token: admin })).result.status, 200);
});

test("cuota IP temprana limita consultas a usuarios; ignora cabeceras y excluye health y estáticos", async t => {
  const { request, admin, users } = await start(t, { RATE_LIMIT_API_IP_MAX: "2" });
  assert.equal((await request("/api/auth/me")).result.status, 401);
  assert.equal((await request("/api/auth/me", { token: admin })).result.status, 200);
  rateLimited(await request("/api/auth/me", { token: admin, headers: {
    "X-Forwarded-For": "198.51.100.4", "X-Real-IP": "198.51.100.5", "X-Usuario": "otra-cuenta",
  } }), "api-ip", 60);
  assert.equal(users.findById.mock.callCount(), 1);
  for (const path of ["/", "/app.js", "/api/health"]) {
    const response = await request(path);
    assert.equal(response.result.status, 200);
    assert.equal(response.result.headers.get("RateLimit"), null);
  }
});

test("login: cuota IP compartida entre nombres y recuperación después de expirar", async t => {
  const { login, passwords } = await start(t, {
    RATE_LIMIT_LOGIN_IP_MAX: "2", RATE_LIMIT_LOGIN_IP_WINDOW_MS: "1000",
  });
  const invalid = await login();
  const missing = await login("cuenta-inexistente");
  assert.equal(invalid.result.status, 401);
  assert.equal(missing.result.status, 401);
  assert.equal(invalid.data.message, missing.data.message);
  const retry = rateLimited(await login("otro-nombre"), "login", 1);
  rateLimited(await login("admin-lab", credentials), "login", 1);
  assert.equal(passwords.verifyPassword.mock.callCount(), 2);
  await sleep(retry * 1000 + 30);
  assert.equal((await login("admin-lab", credentials)).result.status, 200);
});

test("login: cuota por cuenta normalizada e intentos exitosos no borran fallos ajenos", async t => {
  const { login } = await start(t, {
    RATE_LIMIT_LOGIN_ACCOUNT_MAX: "2", RATE_LIMIT_LOGIN_IP_MAX: "10",
  });
  for (const username of ["admin-lab", "fantasma-lab"]) {
    assert.equal((await login(username)).result.status, 401);
    assert.equal((await login("lector-lab", credentials)).result.status, 200);
    assert.equal((await login(username)).result.status, 401);
    rateLimited(await login(username.toUpperCase()), "login", 900);
  }
  assert.equal((await login("lector-lab", credentials)).result.status, 200);
});

test("login: una ráfaga concurrente queda acotada antes de la derivación", async t => {
  let release;
  const hold = new Promise(resolve => { release = resolve; });
  const log = t.mock.method(console, "warn", () => {});
  const { request, login, passwords, admin } = await start(t, {
    RATE_LIMIT_LOGIN_BURST_MAX: "2", RATE_LIMIT_LOGIN_IP_MAX: "3",
  }, { verifyPassword: async () => { await hold; return false; } });
  const calls = [login("admin-lab", credentials), request("/api/auth/login", {
    method: "POST", token: admin, body: { username: "otro-usuario", password: credentials },
  }), login("otro-usuario", credentials)];
  try {
    rateLimited(await Promise.race(calls), "login-burst", 60);
  } finally { release(); }
  assert.deepEqual((await Promise.all(calls)).map(x => x.result.status).sort(), [401, 401, 429]);
  assert.equal(passwords.verifyPassword.mock.callCount(), 2);
  rateLimited(await login(), "login-burst", 60);
  // La Fase 5 conserva individualmente ambos rechazos de una prueba acotada.
  const limits = log.mock.calls.filter(call => JSON.parse(call.arguments[0]).status === 429);
  assert.equal(limits.length, 2);
  const messages = JSON.stringify(log.mock.calls.map(call => call.arguments));
  for (const privateValue of [credentials, admin, "otro-usuario"]) assert.ok(!messages.includes(privateValue));
});

test("reserva concurrente de fallos por IP y cuenta antes de completar la verificación", async t => {
  let release;
  const hold = new Promise(resolve => { release = resolve; });
  const { login, passwords } = await start(t, {
    RATE_LIMIT_LOGIN_IP_MAX: "2", RATE_LIMIT_LOGIN_ACCOUNT_MAX: "2",
  }, { verifyPassword: async () => { await hold; return false; } });
  const calls = Array.from({ length: 3 }, () => login());
  try {
    rateLimited(await Promise.race(calls), "login", 900);
  } finally { release(); }
  assert.deepEqual((await Promise.all(calls)).map(x => x.result.status).sort(), [401, 401, 429]);
  assert.equal(passwords.verifyPassword.mock.callCount(), 2);
});

test("escritura 429 antes de transacción, proveedor y eventos; no modifica el Circuit Breaker", async t => {
  const { request, admin, reader } = await start(t, { RATE_LIMIT_WRITE_MAX: "1" });
  const transaction = t.mock.method(pool, "connect", async () => ({
    async query(sql) {
      if (sql.includes('FROM "Customer"')) return { rows: [{}] };
      if (sql.includes('FROM "Track"')) return { rows: [{ TrackId: 1, UnitPrice: "0.99", Name: "Prueba" }] };
      if (sql.includes('INSERT INTO "Invoice"')) return { rows: [{ InvoiceId: 901, Total: "0.99" }] };
      return { rowCount: 1 };
    },
    release() {},
  }));
  const pay = t.mock.method(PaymentAdapter.prototype, "pay", () => assert.fail("Proveedor inesperado"));
  t.mock.method(PaymentProviderClient.prototype, "getStatus", async () => ({ available: true, requestsReceived: 0 }));
  assert.equal((await request("/api/facturas", { method: "POST", body: invoice, token: reader })).result.status, 403);
  assert.equal((await request("/api/facturas", { method: "POST", body: invoice, token: admin })).result.status, 201);
  const audit = async () => (await request("/api/auditoria", { token: admin })).data.eventos;
  const state = async () => (await request("/api/pagos/estado", { token: admin })).data.circuitBreaker.fallos;
  const before = await audit();
  const failures = await state();
  rateLimited(await request("/api/facturas/901/pago", { method: "POST", token: admin }), "write", 60);
  assert.equal(transaction.mock.callCount(), 1);
  assert.equal(pay.mock.callCount(), 0);
  assert.deepEqual(await audit(), before);
  assert.equal(await state(), failures);
});

test("laboratorio comparte una cuota aparte, conserva permisos y activación", async t => {
  const { request, admin, reader } = await start(t, { RATE_LIMIT_LAB_MAX: "1", RATE_LIMIT_WRITE_MAX: "1" });
  const task = t.mock.method(AcidVerificationService.prototype, "verifyAtomicity", async () => ({ atomicidadComprobada: true }));
  const path = "/api/verificaciones/atomicidad";
  assert.equal((await request(path, { method: "POST", token: reader })).result.status, 403);
  assert.equal((await request(path, { method: "POST", token: admin })).result.status, 200);
  rateLimited(await request("/api/verificaciones/consistencia", { method: "POST", token: admin }), "lab", 60);
  assert.equal(task.mock.callCount(), 1);
  assert.equal((await request("/api/facturas", { method: "POST", token: admin, body: {} })).result.status, 400);
  const disabled = await start(t, {}, { verificationEnabled: false });
  assert.equal((await disabled.request(path, { method: "POST", token: disabled.admin })).result.status, 404);
});

test("validación de entorno e independencia del almacenamiento entre aplicaciones", async t => {
  for (const raw of ["", "0", "-1", "1.5", "1e3", " 3", "10001"]) {
    assert.throws(() => readRateLimits({ RATE_LIMIT_API_MAX: raw }), /RATE_LIMIT_API_MAX/);
  }
  for (const raw of ["999", "3600001", "0x1000"]) {
    assert.throws(() => readRateLimits({ RATE_LIMIT_API_WINDOW_MS: raw }), /RATE_LIMIT_API_WINDOW_MS/);
  }
  const env = { RATE_LIMIT_API_MAX: "1" };
  const original = await start(t, env);
  assert.equal((await original.request("/api/auth/me", { token: original.admin })).result.status, 200);
  rateLimited(await original.request("/api/auth/me", { token: original.admin }), "api", 60);
  const independent = await start(t, env);
  assert.equal((await independent.request("/api/auth/me", { token: independent.admin })).result.status, 200);
});

test("lector del frontend interpreta Retry-After y una respuesta 429 conserva la sesión", async () => {
  const file = readFileSync("public/app.js", "utf8");
  const read = file.slice(0, file.indexOf("const botonesNavegacion"));
  const request = file.slice(file.indexOf("let tokenAcceso"), file.indexOf("const acceso ="));
  const context = {
    URL, Headers,
    window: { location: { origin: "http://localhost", replace() { assert.fail("Sesión cerrada por 429"); } } },
    fetch: async () => Response.json({ message: "Cuota agotada." }, { status: 429, headers: { "Retry-After": "3" } }),
  };
  const browser = runInNewContext(read + request + '\ntokenAcceso = "sesion"; ({ solicitarApi, leerErrorApi, token: () => tokenAcceso });', context);
  const error = await browser.leerErrorApi(await browser.solicitarApi("/api/facturas"));
  assert.equal(error.status, 429);
  assert.match(error.message, /Cuota agotada.*3 s/);
  assert.equal(browser.token(), "sesion");
});
