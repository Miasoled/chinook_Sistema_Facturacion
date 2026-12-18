const assert = require("node:assert/strict");
const { randomBytes, randomUUID } = require("node:crypto");
const { once } = require("node:events");
const { after, before, test } = require("node:test");
const jwt = require("jsonwebtoken");
const { createApp } = require("../server");
const { pool } = require("../src/db");
const { createAccessTokens } = require("../src/infrastructure/accessTokens");
const passwords = require("../src/infrastructure/passwords");
const { AuthService } = require("../src/services/authService");
const { PaymentAdapter } = require("../src/patterns/paymentAdapter");
const { PaymentProviderClient } = require("../src/infrastructure/paymentProviderClient");

const secret = randomBytes(32);
const password = randomBytes(24).toString("base64url");
const users = [
  { id: 1, username: "admin-lab", role: "ADMIN", active: true },
  { id: 2, username: "consultor-lab", role: "CONSULTOR", active: true },
  { id: 3, username: "inactivo-lab", role: "ADMIN", active: false },
];
const repository = {
  async findByUsername(username) { return users.find(user => user.username === username); },
  async findById(id) { return users.find(user => user.id === id); },
};
const tokens = createAccessTokens({ JWT_SECRET: secret.toString("base64") });
const auth = new AuthService({ users: repository, passwords, tokens });
const invoice = { clienteId: 1, detalles: [{ trackId: 1, cantidad: 1 }] };

async function listen(verificationEnabled) {
  const server = createApp({ auth, verificationEnabled }).listen(0, "127.0.0.1");
  await once(server, "listening");
  return server;
}
let lab, standard, admin, reader;
async function request(path, { method = "GET", token, body, headers } = {}, server = lab) {
  const response = await fetch("http://127.0.0.1:" + server.address().port + "/api" + path, {
    method,
    headers: { "Content-Type": "application/json", ...(token && { Authorization: "Bearer " + token }), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = response.status === 204 ? undefined : await response.json();
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.match(response.headers.get("x-request-id"), /^[0-9a-f-]{36}$/);
  if (data?.requestId) assert.equal(data.requestId, response.headers.get("x-request-id"));
  return { status: response.status, data, response };
}
function login(username, key = password, extra = {}) {
  return request("/auth/login", { method: "POST", body: { username, password: key, ...extra } });
}
before(async () => {
  await Promise.all(users.map(async user => { user.hash = await passwords.hashPassword(password); }));
  [lab, standard] = await Promise.all([listen(true), listen(false)]);
  admin = (await login(users[0].username)).data.token;
  reader = (await login(users[1].username)).data.token;
});
after(async () => {
  await Promise.all([lab, standard].filter(Boolean).map(server => new Promise(resolve => server.close(resolve))));
  await pool.end();
});

function publicError(result, status, code) {
  assert.equal(result.status, status);
  assert.equal(result.data.status, status);
  assert.equal(result.data.code, code);
  assert.equal(result.data.requestId, result.response.headers.get("x-request-id"));
  assert.deepEqual(Object.keys(result.data).sort(), ["code", "message", "requestId", "status"]);
  if (status === 401) assert.match(result.response.headers.get("www-authenticate"), /^Bearer/);
}

test("configuración JWT obligatoria y scrypt con sales distintas", async () => {
  assert.throws(() => createAccessTokens({}), /JWT_SECRET/);
  assert.throws(() => createAccessTokens({ JWT_SECRET: "weak" }), /JWT_SECRET/);
  assert.throws(() => createAccessTokens({ JWT_SECRET: secret.toString("base64"), JWT_TTL_SECONDS: "0" }), /JWT_TTL_SECONDS/);
  assert.notEqual(users[0].hash, users[1].hash);
  assert.match(users[0].hash, /^scrypt\$32768\$8\$1\$/);
  assert.ok(!users[0].hash.includes(password));
});

test("inicio de sesión y consulta de identidad para ambos roles", async () => {
  for (const stored of users.slice(0, 2)) {
    const result = await login(stored.username);
    assert.equal(result.status, 200);
    assert.deepEqual(Object.keys(result.data).sort(), ["token", "user"]);
    const publicUser = { id: stored.id, username: stored.username, role: stored.role };
    assert.deepEqual(result.data.user, publicUser);
    const claims = jwt.decode(result.data.token);
    assert.deepEqual(Object.keys(claims).sort(), ["aud", "exp", "iat", "iss", "jti", "sub"]);
    assert.equal(claims.sub, String(stored.id));
    assert.deepEqual((await request("/auth/me", { token: result.data.token })).data, { user: publicUser });
  }
});

test("usuario inexistente, clave incorrecta e inactivo comparten el mismo error", async () => {
  const failures = [
    await login("no-existe"), await login(users[0].username, password + "x"), await login(users[2].username),
  ];
  for (const failure of failures) {
    publicError(failure, 401, "AUTHENTICATION_REQUIRED");
    assert.equal(failure.data.message, "Las credenciales no son válidas.");
    assert.ok(!JSON.stringify(failure.data).includes(password));
  }
});

test("el inicio de sesión rechaza campos ausentes, tipos, longitudes y roles declarados", async () => {
  for (const body of [{}, { username: "admin-lab" }, { password }, { username: [], password },
    { username: "admin-lab", password: 12 }, { username: "a".repeat(41), password },
    { username: "admin-lab", password: "a".repeat(129) }, { username: "admin-lab", password, role: "ADMIN" }]) {
    const result = await request("/auth/login", { method: "POST", body });
    assert.equal(result.status, 400);
    assert.equal(result.data.code, "VALIDATION_ERROR");
    assert.ok(!JSON.stringify(result.data).includes(password));
  }
});

test("token ausente, malformado, expirado, alterado y firmado con parámetros incorrectos", async () => {
  const opts = { issuer: "chinook-facturacion", audience: "chinook-api", subject: "1", expiresIn: 900 };
  const sign = (overrides = {}, key = secret) => jwt.sign({}, key, { ...opts, ...overrides });
  const parts = reader.split(".");
  const tampered = [parts[0], Buffer.from(JSON.stringify({ ...jwt.decode(reader), sub: "1", role: "ADMIN" })).toString("base64url"), parts[2]].join(".");
  const noSignature = Buffer.from('{"alg":"none","typ":"JWT"}').toString("base64url") + "." + parts[1] + ".";
  for (const token of [undefined, "texto", sign({ expiresIn: -2 }), sign({}, randomBytes(32)), tampered,
    sign({ issuer: "incorrecto" }), sign({ audience: "incorrecta" }), sign({ algorithm: "HS512" }), noSignature,
    jwt.sign({}, secret, { issuer: opts.issuer, audience: opts.audience, subject: opts.subject }), sign({ subject: "999" })]) {
    publicError(await request("/auth/me", { token }), 401, "AUTHENTICATION_REQUIRED");
  }
});

test("una cuenta desactivada pierde acceso con un JWT anterior", async () => {
  users[0].active = false;
  try {
    publicError(await request("/auth/me", { token: admin }), 401, "AUTHENTICATION_REQUIRED");
  } finally { users[0].active = true; }
});

test("ambos roles consultan, los metadatos del cliente no cambian su identidad", async t => {
  t.mock.method(pool, "query", async () => ({ rows: [] }));
  for (const token of [admin, reader]) {
    assert.equal((await request("/clientes", { token })).status, 200);
  }
  const me = await request("/auth/me?role=ADMIN", { token: reader, headers: { "X-Usuario": "admin-lab", "X-Role": "ADMIN" } });
  assert.equal(me.data.user.role, "CONSULTOR");
  assert.equal(me.data.user.username, "consultor-lab");
  const signedWithRole = jwt.sign({ role: "ADMIN" }, secret, {
    issuer: "chinook-facturacion", audience: "chinook-api", expiresIn: 60, subject: "2", jwtid: randomUUID(),
  });
  publicError(await request("/auditoria", { token: signedWithRole }), 403, "ACCESS_DENIED");
});

test("401 y 403 bloquean escrituras, diagnósticos, verificaciones y proveedor", async t => {
  const connect = t.mock.method(pool, "connect", () => assert.fail("Transacción no autorizada"));
  const query = t.mock.method(pool, "query", () => assert.fail("Consulta de negocio no autorizada"));
  const pay = t.mock.method(PaymentAdapter.prototype, "pay", () => assert.fail("Cobro no autorizado"));
  const provider = t.mock.method(PaymentProviderClient.prototype, "setAvailability", () => assert.fail("Cambio no autorizado"));
  t.mock.method(PaymentProviderClient.prototype, "getStatus", async () => ({ available: true, requestsReceived: 0 }));
  const before = (await request("/auditoria", { token: admin })).data.eventos;
  const breaker = (await request("/pagos/estado", { token: admin })).data.circuitBreaker;
  const spoof = { "X-Usuario": "admin-lab", "X-Role": "ADMIN" };
  publicError(await request("/facturas", { method: "POST", headers: spoof, body: invoice }), 401, "AUTHENTICATION_REQUIRED");
  for (const [method, path] of [
    ["POST","/facturas"], ["PUT","/facturas/433"], ["DELETE","/facturas/433"], ["POST","/facturas/433/pago"],
    ["GET","/auditoria"], ["GET","/pagos/estado"], ["GET","/configuracion"], ["GET","/arquitectura/solid"],
    ...["atomicidad","consistencia","aislamiento","cobro-concurrente","proveedor"].map(name => ["POST", "/verificaciones/" + name]),
  ]) {
    const body = ["POST", "PUT"].includes(method) ? { ...invoice, role: "ADMIN" } : undefined;
    publicError(await request(path + "?role=ADMIN", { method, token: reader, headers: spoof, body }), 403, "ACCESS_DENIED");
  }
  for (const spy of [connect, query, pay, provider]) assert.equal(spy.mock.callCount(), 0);
  assert.deepEqual((await request("/auditoria", { token: admin })).data.eventos, before);
  assert.equal((await request("/pagos/estado", { token: admin })).data.circuitBreaker.fallos, breaker.fallos);
});

test("administrador crea una factura y el Observer usa el sujeto verificado", async t => {
  const executed = [];
  t.mock.method(pool, "connect", async () => ({
    async query(sql) {
      executed.push(sql);
      if (sql.includes('FROM "Customer"')) return { rows: [{}] };
      if (sql.includes('FROM "Track"')) return { rows: [{ TrackId: 1, UnitPrice: "0.99", Name: "Prueba" }] };
      if (sql.includes('INSERT INTO "Invoice"')) return { rows: [{ InvoiceId: 900, Total: "0.99" }] };
      return { rowCount: 1 };
    },
    release() {},
  }));
  const result = await request("/facturas", { method: "POST", token: admin, body: invoice, headers: { "X-Usuario": "otro" } });
  assert.equal(result.status, 201);
  assert.equal(result.data.transaccion, "COMMIT");
  assert.equal(executed.at(-1), "COMMIT");
  const audit = await request("/auditoria", { token: admin });
  const created = audit.data.eventos.filter(event => event.facturaId === 900);
  assert.ok(created.some(event => event.tipo === "AUDITORIA"));
  assert.ok(created.every(event => event.usuarioId === 1 && event.usuario === "admin-lab"));
  const count = executed.length;
  const invalid = await request("/facturas", { method: "POST", token: admin, body: { ...invoice, clienteId: true } });
  assert.equal(invalid.status, 400);
  assert.equal(executed.length, count);
});

test("laboratorio deshabilitado incluso con ADMIN y cierre de sesión sin revocación", async () => {
  const config = await request("/configuracion", { token: admin }, standard);
  assert.equal(config.data.verificacionesHabilitadas, false);
  publicError(await request("/verificaciones/atomicidad", { method: "POST", token: admin }, standard), 404, "RESOURCE_NOT_FOUND");
  assert.equal((await request("/auth/logout", { method: "POST", token: reader })).status, 204);
  assert.equal((await request("/auth/me", { token: reader })).status, 200);
});

test("un fallo de la consulta de usuario sigue siendo 500 y no registra el token", async t => {
  const log = t.mock.method(console, "error", () => {});
  t.mock.method(repository, "findById", async () => { throw new Error("error sensible con " + admin); });
  const failure = await request("/auth/me", { token: admin });
  publicError(failure, 500, "INTERNAL_SERVER_ERROR");
  assert.equal(log.mock.callCount(), 1);
  assert.ok(!JSON.stringify(log.mock.calls[0].arguments).includes(admin));
  assert.ok(!JSON.stringify(failure.data).includes(admin));
});
