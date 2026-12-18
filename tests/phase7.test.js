const assert = require("node:assert/strict");
const { randomBytes } = require("node:crypto");
const { once } = require("node:events");
const { test } = require("node:test");
const { createApp } = require("../server");
const { createAccessTokens } = require("../src/infrastructure/accessTokens");
const { createLogger } = require("../src/infrastructure/logger");
const { AuthService } = require("../src/services/authService");
const { CircuitBreaker } = require("../src/patterns/circuitBreaker");
const { PaymentAdapter } = require("../src/patterns/paymentAdapter");
const { BadGatewayError, ConflictError, GatewayTimeoutError, ServiceUnavailableError } = require("../src/domain/errors");
const { readPaymentTimeout } = require("../src/config/payment");
const { crearPruebasLaboratorio } = require("../public/error-lab-workflows");

async function appFor(t, settings) {
  const tokens = createAccessTokens({ JWT_SECRET: randomBytes(32).toString("base64") });
  const auth = new AuthService({ tokens, users: { async findById(id) {
    return { id, role: id === 1 ? "ADMIN" : "CONSULTOR", username: "prueba", active: true };
  } } });
  const logs = [];
  const logger = createLogger({}, (_, line) => logs.push(JSON.parse(line)));
  const app = createApp({ ...settings, auth, logger });
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise(resolve => server.close(resolve)));
  const call = (path, id, method = "POST", body) => fetch("http://127.0.0.1:" + server.address().port + path, {
    method, headers: { ...(id && { Authorization: "Bearer " + tokens.issue(id) }), "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { call, logs };
}

test("500 genuino se registra como TypeError; solo ADMIN, con cuota y sin afectar salud", async t => {
  const url = "/api/verificaciones/error-inesperado";
  const { call, logs } = await appFor(t, {
    verificationEnabled: true, errorLabEnabled: true, rateLimitEnv: { RATE_LIMIT_LAB_MAX: "1" },
  });
  assert.equal((await call(url)).status, 401);
  assert.equal((await call(url, 2)).status, 403);
  const response = await call(url, 1);
  assert.equal(response.status, 500);
  const body = await response.json();
  assert.deepEqual(body, {
    status: 500, code: "INTERNAL_SERVER_ERROR", message: "Ocurrió un error interno en el servidor.",
    requestId: response.headers.get("X-Request-Id"),
  });
  assert.equal(logs.find(row => row.requestId === body.requestId).errorType, "TypeError");
  assert.equal((await call(url, 1)).status, 429);
  assert.equal((await call("/api/health", undefined, "GET")).status, 200);
});

test("diagnósticos deshabilitados por defecto y cambios de modo protegidos", async t => {
  const normal = await appFor(t, { verificationEnabled: false, errorLabEnabled: true });
  for (const path of ["/api/verificaciones/error-inesperado", "/api/verificaciones/proveedor",
    "/api/verificaciones/proveedor/sondeo", "/api/registros-tecnicos"]) {
    assert.equal((await normal.call(path, 1, path.endsWith("registros-tecnicos") ? "GET" : "POST")).status, 404);
  }
  const lab = await appFor(t, { verificationEnabled: true, errorLabEnabled: true });
  const path = "/api/verificaciones/proveedor";
  assert.equal((await lab.call(path, 2, "POST", { mode: "TIMEOUT" })).status, 403);
  assert.equal((await lab.call(path, 1, "POST", { mode: "TIMEOUT", available: true })).status, 400);
  const legacy = await appFor(t, { verificationEnabled: true });
  assert.equal((await legacy.call(path, 1, "POST", { mode: "TIMEOUT" })).status, 400);
});

test("Adapter rechaza comprobantes incompletos, IDs ajenos e importe distinto", async () => {
  const valid = { success: true, transactionCode: "SIM-1", invoiceId: 10, amount: 1 };
  for (const patch of [{ invoiceId: undefined }, { invoiceId: 9 }, { amount: 2 }, { transactionCode: "x".repeat(61) }]) {
    await assert.rejects(new PaymentAdapter("http://localhost", async () => Response.json({ ...valid, ...patch })).pay(1, 10), BadGatewayError);
  }
  assert.equal((await new PaymentAdapter("http://localhost", async () => Response.json(valid)).pay(1, 10)).codigo, "SIM-1");
  for (const value of ["0", "6000", "2e3", "-1"]) assert.throws(() => readPaymentTimeout({ PAYMENT_TIMEOUT_MS: value }));
});

test("el circuito cuenta 502/503/504, detiene llamadas en OPEN y admite un solo sondeo HALF-OPEN", async () => {
  let release, calls = 0;
  const failures = [new BadGatewayError(), new ServiceUnavailableError(), new GatewayTimeoutError()];
  const circuit = new CircuitBreaker({ async pay() {
    calls++;
    if (calls <= 3) throw failures[calls - 1];
    return new Promise(resolve => { release = resolve; });
  } }, { umbral: 3, tiempoRecuperacion: 60 });
  for (const [i, failure] of failures.entries()) {
    await assert.rejects(circuit.pay(1, 10), error => error === failure);
    assert.equal(circuit.fallos, i + 1);
  }
  assert.equal(circuit.estado, "OPEN");
  await assert.rejects(circuit.pay(1, 10), { code: "CIRCUIT_OPEN" });
  assert.equal(calls, 3);
  circuit.abiertoDesde -= 61;
  assert.equal(circuit.obtenerEstado().estado, "HALF-OPEN");
  const probe = circuit.pay(1, 10);
  await assert.rejects(circuit.pay(1, 10), { code: "CIRCUIT_OPEN" });
  assert.equal(calls, 4);
  release({ aprobado: true });
  await probe;
  assert.equal(circuit.estado, "CLOSED");
  assert.equal(circuit.fallos, 0);
  const business = new CircuitBreaker({ async pay() { throw new ConflictError(); } });
  await assert.rejects(business.pay(1), ConflictError);
  assert.equal(business.fallos, 0);
});

test("el flujo de evidencias rechaza un UUID inconsistente y no inventa un 429", async () => {
  const id = "4fc7f013-1716-40e3-95d5-c424514bf665";
  let count = 0;
  const lab = crearPruebasLaboratorio(async path => {
    count++;
    return { path, status: 401, requestId: id, data: { status: 401, code: "AUTHENTICATION_REQUIRED", requestId: id } };
  }, () => assert.fail("No se debe reintentar una prueba sin 429"));
  const response = await lab.run("HTTP-401");
  assert.equal(response.result.requestId, id);
  assert.throws(() => lab.requireStatus({ ...response.result, data: { ...response.result.data, requestId: "distinto" } }, 401));
  await assert.rejects(lab.run("HTTP-429"), /HTTP 401/);
  assert.equal(count, 5);
});
