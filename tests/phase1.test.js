const assert = require("node:assert/strict");
const { once } = require("node:events");
const { readFileSync } = require("node:fs");
const { runInNewContext } = require("node:vm");
const { after, before, test } = require("node:test");
const express = require("express");
const errors = require("../src/domain/errors");
const {
  identifyRequest,
  handleError,
} = require("../src/controllers/httpErrors");
const { PaymentAdapter } = require("../src/patterns/paymentAdapter");
const {
  PaymentProviderClient,
} = require("../src/infrastructure/paymentProviderClient");
const { CircuitBreaker } = require("../src/patterns/circuitBreaker");
const {
  PostgresTransactionManager,
} = require("../src/infrastructure/postgres/transactionManager");
const {
  AcidVerificationService,
} = require("../src/services/acidVerificationService");

process.env.ENABLE_VERIFICATIONS = "true";
const { createApp } = require("../server");
const { regressionAuth } = require("./helpers/auth");
const session = regressionAuth();
const app = createApp({ auth: session.auth, verificationEnabled: true });
const { pool } = require("../src/db");
const secret = "password=private-token postgres://host SELECT secret";
const cases = [
  [400, "VALIDATION_ERROR", errors.ValidationError],
  [401, "AUTHENTICATION_REQUIRED", errors.UnauthorizedError],
  [403, "ACCESS_DENIED", errors.ForbiddenError],
  [404, "RESOURCE_NOT_FOUND", errors.NotFoundError],
  [409, "BUSINESS_CONFLICT", errors.ConflictError],
  [429, "RATE_LIMIT_EXCEEDED", errors.TooManyRequestsError],
  [500, "INTERNAL_SERVER_ERROR", Error],
  [502, "BAD_GATEWAY", errors.BadGatewayError],
  [503, "SERVICE_UNAVAILABLE", errors.ServiceUnavailableError],
  [504, "GATEWAY_TIMEOUT", errors.GatewayTimeoutError],
];

const harness = express();
harness.use(identifyRequest);
for (const [status, , Constructor] of cases) {
  harness.get("/" + status, async () => {
    if (Constructor === Error)
      throw Object.assign(new Error(secret), {
        statusCode: 403,
        detail: secret,
      });
    throw new Constructor(undefined, {
      cause: new Error(secret),
      details: status === 400 ? { field: "cantidad" } : { private: secret },
    });
  });
}
harness.use(handleError);

let realRoutes;
let errorHarness;

async function listen(application) {
  const server = application.listen(0, "127.0.0.1");
  await once(server, "listening");
  return { server, url: "http://127.0.0.1:" + server.address().port };
}

before(async () => {
  realRoutes = await listen(app);
  errorHarness = await listen(harness);
});

after(async () => {
  await Promise.all(
    [realRoutes, errorHarness].map(
      ({ server }) => new Promise((resolve) => server.close(resolve)),
    ),
  );
  await pool.end();
});

async function expectError(response, status, code, hasDetails = false) {
  assert.equal(response.status, status);
  const body = await response.json();
  assert.equal(body.status, status);
  assert.equal(body.code, code);
  assert.equal(typeof body.message, "string");
  assert.match(
    body.requestId,
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
  );
  assert.equal(response.headers.get("x-request-id"), body.requestId);
  assert.deepEqual(
    Object.keys(body).sort(),
    hasDetails
      ? ["code", "details", "message", "requestId", "status"]
      : ["code", "message", "requestId", "status"],
  );
  assert.doesNotMatch(
    JSON.stringify(body),
    /private-token|postgres:\/\/|SELECT secret/,
  );
  return body;
}

function api(path, options = {}) {
  return fetch(realRoutes.url + path, {
    ...options,
    headers: { ...session.headers, ...options.headers },
  });
}

for (const [status, code, Constructor] of cases) {
  test("HTTP aislado " + status + " " + code, async () => {
    const response = await fetch(errorHarness.url + "/" + status);
    const body = await expectError(response, status, code, status === 400);
    if (status === 400) assert.deepEqual(body.details, { field: "cantidad" });
    if (status === 500)
      assert.equal(body.message, errors.INTERNAL_ERROR_MESSAGE);
    if ([409, 500].includes(status))
      console.log("X-Request-Id:", body.requestId, JSON.stringify(body));
    if (Constructor !== Error) {
      const cause = new Error(secret);
      const error = new Constructor(undefined, { cause });
      assert.ok(error instanceof errors.DomainError);
      assert.equal(error.name, Constructor.name);
      assert.equal(error.statusCode, status);
      assert.equal(error.code, code);
      assert.equal(error.cause, cause);
    }
  });
}

test("HTTP aplicación: JSON malformado y UUID propio por solicitud", async () => {
  const response = await api("/api/facturas", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Request-Id": secret },
    body: '{"private-token":',
  });
  const invalid = await expectError(response, 400, "VALIDATION_ERROR");
  const missing = await expectError(
    await fetch(realRoutes.url + "/api/desconocida"),
    404,
    "RESOURCE_NOT_FOUND",
  );
  assert.notEqual(invalid.requestId, missing.requestId);
});

test("HTTP aplicación: rechaza cuerpos grandes, codificaciones inválidas y URL malformada", async () => {
  const url = "/api/facturas";
  for (const [body, mediaType, status, code] of [
    [
      JSON.stringify("x".repeat(33000)),
      "application/json",
      413,
      "PAYLOAD_TOO_LARGE",
    ],
    [
      "{}",
      "application/json; charset=iso-8859-1",
      415,
      "UNSUPPORTED_MEDIA_TYPE",
    ],
  ]) {
    const response = await api(url, {
      method: "POST",
      headers: { "Content-Type": mediaType },
      body,
    });
    await expectError(response, status, code);
  }
  await expectError(await api(url + "/%FF"), 400, "VALIDATION_ERROR");
});

test("HTTP aplicación: identificación de actor y validaciones de entrada existentes", async () => {
  for (const path of ["/api/facturas?pagina=-1", "/api/canciones?pagina=-1"]) {
    const body = await expectError(
      await api(path),
      400,
      "VALIDATION_ERROR",
      true,
    );
    assert.equal(body.details[0].field, "pagina");
  }
  for (const [path, headers, status, code] of [
    ["/api/facturas", {}, 401, "AUTHENTICATION_REQUIRED"],
    ["/api/facturas", session.headers, 400, "VALIDATION_ERROR"],
    ["/api/verificaciones/proveedor", session.headers, 400, "VALIDATION_ERROR"],
  ]) {
    const response = await fetch(realRoutes.url + path, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: "{}",
    });
    const body = await expectError(response, status, code, status === 400);
    if (status === 400)
      assert.equal(
        body.details[0].field,
        path === "/api/facturas" ? "clienteId" : "available",
      );
  }
});

test("HTTP aplicación: éxito y fallo de PostgreSQL simulado", async (t) => {
  const query = t.mock.method(pool, "query", async () => ({ rows: [] }));
  const response = await api("/api/clientes");
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    mensaje: "Clientes consultados correctamente",
    total: 0,
    clientes: [],
  });
  await expectError(await api("/api/facturas/123"), 404, "RESOURCE_NOT_FOUND");
  query.mock.mockImplementation(async () => {
    throw new Error(secret);
  });
  await expectError(await api("/api/clientes"), 500, "INTERNAL_SERVER_ERROR");
});

test("HTTP aplicación: verificación fallida sin publicar su informe", async (t) => {
  t.mock.method(
    AcidVerificationService.prototype,
    "verifyAtomicity",
    async () => ({
      atomicidadComprobada: false,
      resultadoInterno: secret,
    }),
  );
  const response = await api("/api/verificaciones/atomicidad", {
    method: "POST",
  });
  await expectError(response, 500, "VERIFICATION_FAILED");
});

test("HTTP aplicación: auditoría de escritura fallida sin datos técnicos", async (t) => {
  t.mock.method(pool, "connect", async () => {
    throw new Error(secret);
  });
  const response = await api("/api/facturas", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      clienteId: 1,
      detalles: [{ trackId: 1, cantidad: 1 }],
    }),
  });
  await expectError(response, 500, "INTERNAL_SERVER_ERROR");
  const audit = await (await api("/api/auditoria")).json();
  assert.ok(
    audit.eventos.some(
      (event) =>
        event.tipo === "RECHAZO" &&
        event.mensaje.includes(errors.INTERNAL_ERROR_MESSAGE),
    ),
  );
  assert.doesNotMatch(
    JSON.stringify(audit),
    /private-token|postgres:\/\/|SELECT secret/,
  );
});

test("Unidad: lector de errores del navegador y respuesta alternativa", async () => {
  const source = readFileSync("public/app.js", "utf8");
  const reader = runInNewContext(
    source.slice(0, source.indexOf("const botonesNavegacion")) +
      "\nleerErrorApi",
  );
  assert.equal(
    (
      await reader(
        Response.json(
          { message: "Mensaje de la API", mensaje: secret },
          { status: 409 },
        ),
      )
    ).message,
    "Mensaje de la API",
  );
  assert.equal(
    (await reader(new Response("HTML", { status: 503 }))).message,
    "Error HTTP 503",
  );
});

test("Unidad: clasificación de fallos del proveedor de pagos", async () => {
  for (const [fetchStub, Expected] of [
    [async () => new Response(secret), errors.BadGatewayError],
    [
      async () => new Response(secret, { status: 503 }),
      errors.ServiceUnavailableError,
    ],
    [
      async () => new Response(secret, { status: 504 }),
      errors.GatewayTimeoutError,
    ],
    [
      async () => {
        throw new DOMException(secret, "TimeoutError");
      },
      errors.GatewayTimeoutError,
    ],
    [
      async () => {
        throw new TypeError(secret);
      },
      errors.ServiceUnavailableError,
    ],
  ]) {
    const adapter = new PaymentAdapter("http://provider.test", fetchStub);
    const admin = new PaymentProviderClient("http://provider.test", fetchStub);
    const check = (error) =>
      error instanceof Expected && !error.publicMessage.includes(secret);
    await assert.rejects(adapter.pay(1, 5), check);
    await assert.rejects(admin.getStatus(), check);
  }
  const invalid = new PaymentProviderClient("http://provider.test", async () =>
    Response.json({ available: true }),
  );
  await assert.rejects(invalid.setAvailability(false), errors.BadGatewayError);
});

test("Unidad: Circuit Breaker cuenta 502/503/504 y excluye validación y conflictos", async () => {
  let failure;
  let calls = 0;
  const breaker = new CircuitBreaker(
    {
      async pay() {
        calls++;
        throw failure;
      },
    },
    { umbral: 3 },
  );
  for (const Expected of [errors.ValidationError, errors.ConflictError]) {
    failure = new Expected();
    await assert.rejects(breaker.pay(1), Expected);
    assert.equal(breaker.obtenerEstado().fallos, 0);
  }
  for (const [i, Expected] of [
    errors.BadGatewayError,
    errors.ServiceUnavailableError,
    errors.GatewayTimeoutError,
  ].entries()) {
    failure = new Expected();
    await assert.rejects(breaker.pay(1), Expected);
    assert.equal(breaker.obtenerEstado().fallos, i + 1);
  }
  assert.equal(breaker.obtenerEstado().estado, "OPEN");
  await assert.rejects(breaker.pay(1), errors.ServiceUnavailableError);
  assert.equal(calls, 5);
});

test("Unidad: rollback fallido descarta la conexión y conserva el error original", async () => {
  const calls = [];
  const original = new Error("Fallo de la operación");
  const transaction = new PostgresTransactionManager({
    async connect() {
      return {
        async query(sql) {
          calls.push(sql);
          if (sql === "ROLLBACK") throw new Error(secret);
        },
        release(discard) {
          calls.push(discard);
        },
      };
    },
  });
  await assert.rejects(
    transaction.run(async () => {
      throw original;
    }),
    (error) => error === original,
  );
  assert.deepEqual(calls, ["BEGIN", "ROLLBACK", true]);
});
