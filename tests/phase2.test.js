const assert = require("node:assert/strict");
const { once } = require("node:events");
const { after, before, test } = require("node:test");

process.env.ENABLE_VERIFICATIONS = "true";
const { createApp } = require("../server");
const { regressionAuth } = require("./helpers/auth");
const session = regressionAuth();
// Estas pruebas concentran la matriz de entradas inválidas en un único actor.
const app = createApp({
  auth: session.auth, verificationEnabled: true,
  rateLimitEnv: { RATE_LIMIT_API_MAX: "1000", RATE_LIMIT_WRITE_MAX: "1000" },
});
const { pool } = require("../src/db");
const { PaymentAdapter } = require("../src/patterns/paymentAdapter");
const { PaymentProviderClient } = require("../src/infrastructure/paymentProviderClient");
const { InvoiceService } = require("../src/services/invoiceService");
const { InvoiceMutationService } = require("../src/services/invoiceMutationService");
const { ValidationError } = require("../src/domain/errors");

const valid = { clienteId: 1, detalles: [{ trackId: 1, cantidad: 1 }] };
const invoiceUrl = "/api/facturas";
const noBody = Symbol("sin cuerpo");
const privateValue = "private-token postgres://example SELECT secret";
const statuses = { 400: "VALIDATION_ERROR", 404: "RESOURCE_NOT_FOUND", 409: "BUSINESS_CONFLICT" };
let server;
let origin;

before(async () => {
  server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  origin = "http://127.0.0.1:" + server.address().port;
});

after(async () => {
  await new Promise(resolve => server.close(resolve));
  await pool.end();
});

async function call(method, path, input = noBody) {
  const response = await fetch(origin + path, {
    method,
    headers: { ...session.headers, "Content-Type": "application/json" },
    body: input === noBody ? undefined : JSON.stringify(input),
  });
  return { response, body: await response.json() };
}

async function expectError(method, path, status, input, field) {
  const { response, body } = await call(method, path, input);
  assert.equal(response.status, status, JSON.stringify({ method, path, input, body }));
  assert.equal(body.status, status);
  assert.equal(body.code, statuses[status]);
  assert.match(body.requestId, /^[0-9a-f-]{36}$/);
  assert.equal(response.headers.get("x-request-id"), body.requestId);
  assert.equal(typeof body.message, "string");
  assert.deepEqual(Object.keys(body).sort(), field
    ? ["code", "details", "message", "requestId", "status"]
    : ["code", "message", "requestId", "status"]);
  if (field) {
    assert.deepEqual(body.details, [{ field, message: body.message }]);
  }
  assert.doesNotMatch(JSON.stringify(body), /private-token|postgres:\/\/|SELECT secret/);
  return body;
}

function forbidDatabase(t) {
  const unexpected = () => { throw new Error("No debía llegar a PostgreSQL"); };
  const query = t.mock.method(pool, "query", unexpected);
  const connect = t.mock.method(pool, "connect", unexpected);
  t.after(() => {
    assert.equal(query.mock.callCount(), 0);
    assert.equal(connect.mock.callCount(), 0);
  });
}

function transaction(t, execute) {
  const statements = [];
  let released = 0;
  t.mock.method(pool, "connect", async () => ({
    async query(sql, params) {
      statements.push(sql);
      if (["BEGIN", "COMMIT", "ROLLBACK"].includes(sql)) return {};
      return execute(sql, params);
    },
    release(discard) {
      assert.equal(discard, false);
      released++;
    },
  }));
  return { statements, released: () => released };
}

function invoiceLock(sql, params) {
  assert.match(sql, /FOR UPDATE/);
  const [id] = params;
  return { rows: id === 999 ? [] : [{ InvoiceId: id, Total: id === 500 ? "0.00" : "1.98" }] };
}

const malformedIds = [null, true, false, [], [1], {}, "", " ", "1", "12abc", "1e2", "0x10", 0, -1, 1.5, 2147483648];
const malformedQuantities = [null, true, false, 0, -1, 1.5, "", " ", "2", "2abc", "1e1", [], [2], {}, 11];

test("identificadores de ruta inválidos se rechazan antes de consultar o pagar", async (t) => {
  forbidDatabase(t);
  for (const id of ["0", "-1", "1.5", "true", "[1]", "{}", " ", "12abc", "1e2", "0x10", "2147483648", "1\n"]) {
    const path = invoiceUrl + "/" + encodeURIComponent(id);
    await expectError("GET", path, 400, noBody, "id");
    await expectError("POST", path + "/pago", 400, noBody, "id");
  }
});

test("identificadores JSON estrictos de cliente, canción y detalle", async (t) => {
  forbidDatabase(t);
  for (const value of malformedIds) {
    await expectError("POST", invoiceUrl, 400, { ...valid, clienteId: value }, "clienteId");
    await expectError("POST", invoiceUrl, 400, { ...valid, detalles: [{ trackId: value, cantidad: 1 }] }, "detalles[0].trackId");
    await expectError("PUT", invoiceUrl + "/500", 400, { detalleId: value, cantidad: 1 }, "detalleId");
  }
});

test("cantidades estrictas en registro y edición", async (t) => {
  forbidDatabase(t);
  for (const cantidad of malformedQuantities) {
    await expectError("POST", invoiceUrl, 400, { ...valid, detalles: [{ trackId: 1, cantidad }] }, "detalles[0].cantidad");
    await expectError("PUT", invoiceUrl + "/500", 400, { detalleId: 1, cantidad }, "cantidad");
  }
});

test("cuerpo, campos requeridos, estructura y duplicados", async (t) => {
  forbidDatabase(t);
  for (const [input, field] of [
    [noBody, "body"], [[], "body"], [{ detalles: valid.detalles }, "clienteId"],
    [{ clienteId: 1 }, "detalles"], [{ ...valid, detalles: {} }, "detalles"],
    [{ ...valid, detalles: [] }, "detalles"],
    [{ ...valid, detalles: Array.from({ length: 21 }, (_, i) => ({ trackId: i + 1, cantidad: 1 })) }, "detalles"],
    [{ ...valid, detalles: [null] }, "detalles[0]"],
    [{ ...valid, detalles: [{ cantidad: 1 }] }, "detalles[0].trackId"],
    [{ ...valid, detalles: [{ trackId: 1 }] }, "detalles[0].cantidad"],
    [{ ...valid, detalles: [...valid.detalles, ...valid.detalles] }, "detalles[1].trackId"],
  ]) {
    await expectError("POST", invoiceUrl, 400, input, field);
  }
  await expectError("PUT", invoiceUrl + "/500", 400, { cantidad: 1 }, "detalleId");
  await expectError("PUT", invoiceUrl + "/500", 400, { detalleId: 1 }, "cantidad");
});

test("rechaza campos adicionales, atributos protegidos e importes en cobro", async (t) => {
  forbidDatabase(t);
  t.mock.method(PaymentProviderClient.prototype, "getStatus", async () => ({ available: true, requestsReceived: 0 }));
  const adapter = t.mock.method(PaymentAdapter.prototype, "pay", () => { throw new Error("Cobro inesperado"); });
  const before = (await call("GET", "/api/pagos/estado")).body.circuitBreaker.fallos;
  for (const key of ["precio", "total", "facturaId", "pagada", "referencia", privateValue, "__proto__"]) {
    await expectError("POST", invoiceUrl, 400, { ...valid, [key]: privateValue }, "body");
  }
  await expectError("POST", invoiceUrl, 400,
    { ...valid, detalles: [{ ...valid.detalles[0], precioUnitario: 0.01 }] }, "detalles[0]");
  await expectError("PUT", invoiceUrl + "/500", 400, { detalleId: 1, cantidad: 1, total: 0.01 }, "body");
  await expectError("DELETE", invoiceUrl + "/500", 400, { facturaId: 1 }, "body");
  await expectError("POST", invoiceUrl + "/500/pago", 400, { importe: 0.01 }, "body");
  assert.equal((await call("GET", "/api/pagos/estado")).body.circuitBreaker.fallos, before);
  assert.equal(adapter.mock.callCount(), 0);
});

test("consultas ambiguas, repetidas y fuera de rango no llegan a PostgreSQL", async (t) => {
  forbidDatabase(t);
  for (const value of ["", "-1", "0", "1.5", "true", "abc", "1e2", "0x10", "999999999999999999999", "1&pagina=2", "%20"]) {
    await expectError("GET", invoiceUrl + "?pagina=" + value, 400, noBody, "pagina");
    await expectError("GET", "/api/canciones?pagina=" + value, 400, noBody, "pagina");
  }
  await expectError("GET", "/api/canciones?buscar=rock&buscar=jazz", 400, noBody, "buscar");
  await expectError("GET", "/api/canciones?buscar=%00", 400, noBody, "buscar");
  await expectError("GET", "/api/canciones?buscar=" + "x".repeat(101), 400, noBody, "buscar");
  await expectError("GET", invoiceUrl + "?pagina[]=1", 400, noBody, "query");
});

test("paginación omitida, segunda página, página vacía y reglas de páginas inexistentes", async (t) => {
  const mock = t.mock.method(pool, "query", async (sql, params) => {
    if (sql.includes('COUNT(*)::int')) return { rows: [{ total: sql.includes('"Invoice"') ? 12 : 0 }] };
    if (sql.includes('FROM "Invoice"')) {
      assert.deepEqual(params, [10, params[1]]);
      assert.ok([0, 10, 20].includes(params[1]));
    } else assert.deepEqual(params, ["ningunresultado", 20, 0]);
    return { rows: [] };
  });
  const first = await call("GET", invoiceUrl);
  assert.equal(first.response.status, 200);
  assert.deepEqual(first.body, {
    mensaje: "Facturas consultadas correctamente", total: 12, pagina: 1, totalPaginas: 2, limite: 10, facturas: [],
  });
  assert.equal((await call("GET", invoiceUrl + "?pagina=2")).body.pagina, 2);
  await expectError("GET", invoiceUrl + "?pagina=3", 400, noBody, "pagina");
  const empty = await call("GET", "/api/canciones?buscar=ningunresultado&pagina=2");
  assert.equal(empty.response.status, 200);
  assert.deepEqual(empty.body.canciones, []);
  assert.equal(empty.body.pagina, 1);
  assert.ok(mock.mock.calls.some(({ arguments: [, params] }) => params?.[1] === 10));
});

test("id válido, detalle correcto y recurso inexistente", async (t) => {
  t.mock.method(pool, "query", async (sql, params) => {
    assert.equal(params.length, 1);
    if (sql.includes('FROM "Invoice"')) {
      if (params[0] === 2147483647) return { rowCount: 0 };
      assert.equal(params[0], 501);
      return { rowCount: 1, rows: [{ InvoiceId: 501, ReferenciaPago: null }] };
    }
    return { rows: [] };
  });
  const found = await call("GET", invoiceUrl + "/501");
  assert.equal(found.response.status, 200);
  assert.equal(found.body.factura.Editable, true);
  await expectError("GET", invoiceUrl + "/2147483647", 404, noBody);
});

test("registro válido con cantidades límite usa exclusivamente precios del catálogo", async (t) => {
  const tx = transaction(t, (sql, params) => {
    if (sql.includes('FROM "Customer"')) return { rows: [{ Address: "Prueba" }] };
    if (sql.includes('FROM "Track"')) {
      assert.deepEqual(params, [[1, 2]]);
      return { rows: [{ TrackId: 1, Name: "Una", UnitPrice: "0.99" }, { TrackId: 2, Name: "Dos", UnitPrice: "1.25" }] };
    }
    if (sql.includes('INSERT INTO "Invoice"')) {
      assert.equal(params[6], "13.49");
      return { rows: [{ InvoiceId: 501, Total: params[6] }] };
    }
    assert.deepEqual(params, [501, [1, 2], ["0.99", "1.25"], [1, 10]]);
    return { rowCount: 2 };
  });
  const { response, body } = await call("POST", invoiceUrl, {
    clienteId: 1, detalles: [{ trackId: 1, cantidad: 1 }, { trackId: 2, cantidad: 10 }],
  });
  assert.equal(response.status, 201);
  assert.equal(body.transaccion, "COMMIT");
  assert.equal(body.factura.total, "13.49");
  assert.equal(tx.statements.at(-1), "COMMIT");
  assert.equal(tx.released(), 1);
});

test("cliente o canción inexistentes hacen rollback sin INSERT ni confirmación", async (t) => {
  const tx = transaction(t, (sql, params) => {
    if (sql.includes('FROM "Customer"')) return { rows: params[0] === 999 ? [] : [{}] };
    assert.match(sql, /FROM "Track"/);
    return { rows: [] };
  });
  const audit = async () => (await call("GET", "/api/auditoria")).body.eventos.filter(event => ["AUDITORIA", "NOTIFICACION"].includes(event.tipo));
  const original = await audit();
  await expectError("POST", invoiceUrl, 404, { ...valid, clienteId: 999 });
  await expectError("POST", invoiceUrl, 404, valid);
  assert.deepEqual(await audit(), original);
  assert.equal(tx.statements.filter(sql => sql === "ROLLBACK").length, 2);
  assert.equal(tx.released(), 2);
  assert.ok(!tx.statements.some(sql => /INSERT|COMMIT/.test(sql)));
});

test("edición y eliminación: 404 si falta la factura, 409 si es histórica o pagada", async (t) => {
  const tx = transaction(t, (sql, params) => {
    if (sql.includes('FROM "InvoicePayment"')) return { rows: [{ ProviderReference: "SIM-1" }] };
    return invoiceLock(sql, params);
  });
  for (const [id, status] of [[999, 404], [1, 409], [432, 409]]) {
    await expectError("PUT", invoiceUrl + "/" + id, status, { detalleId: 1, cantidad: 1 });
    await expectError("DELETE", invoiceUrl + "/" + id, status, noBody);
  }
  assert.equal(tx.statements.filter(sql => sql === "ROLLBACK").length, 6);
  assert.equal(tx.released(), 6);
});

test("detalle ausente o ajeno devuelve el mismo 404 con búsqueda vinculada a la factura", async (t) => {
  const tx = transaction(t, (sql, params) => {
    if (sql.includes('FROM "InvoicePayment"')) return { rows: [] };
    if (sql.includes('UPDATE "InvoiceLine"')) {
      assert.equal(params[2], 501);
      assert.match(sql, /"InvoiceLineId" = \$2 AND "InvoiceId" = \$3/);
      return { rowCount: 0 };
    }
    return invoiceLock(sql, params);
  });
  for (const detalleId of [1, 2147483647]) {
    await expectError("PUT", invoiceUrl + "/501", 404, { detalleId, cantidad: 10 });
  }
  assert.equal(tx.statements.filter(sql => sql === "ROLLBACK").length, 2);
  assert.equal(tx.released(), 2);
});

test("edición cuyo total supera numeric(10,2) revierte también el detalle", async (t) => {
  const tx = transaction(t, (sql, params) => {
    if (sql.includes('FROM "InvoicePayment"')) return { rows: [] };
    if (sql.includes('UPDATE "InvoiceLine"')) return { rowCount: 1 };
    if (sql.includes("SUM(")) return { rows: [{ total: "100000000.00" }] };
    return invoiceLock(sql, params);
  });
  await expectError("PUT", invoiceUrl + "/501", 400, { detalleId: 1, cantidad: 10 }, "cantidad");
  assert.ok(tx.statements.some(sql => sql.includes('UPDATE "InvoiceLine"')));
  assert.ok(!tx.statements.some(sql => sql.includes('UPDATE "Invoice"')));
  assert.equal(tx.statements.at(-1), "ROLLBACK");
  assert.equal(tx.released(), 1);
});

test("verificaciones rechazan cuerpos imprevistos y available exige un booleano", async (t) => {
  forbidDatabase(t);
  const admin = t.mock.method(PaymentProviderClient.prototype, "setAvailability", () => {
    throw new Error("Configuración inesperada");
  });
  await expectError("POST", "/api/verificaciones/atomicidad", 400, { extra: true }, "body");
  await expectError("POST", "/api/verificaciones/proveedor", 400, { available: "false" }, "available");
  await expectError("POST", "/api/verificaciones/proveedor", 400, { available: false, extra: 1 }, "body");
  assert.equal(admin.mock.callCount(), 0);
});

test("pago: factura ausente, duplicado e importe no cobrable evitan llamadas al proveedor", async (t) => {
  const adapter = t.mock.method(PaymentAdapter.prototype, "pay", () => { throw new Error("Cobro inesperado"); });
  const tx = transaction(t, (sql, params) => {
    if (sql.includes('FROM "InvoicePayment"')) return { rows: params[0] === 432 ? [{}] : [] };
    return invoiceLock(sql, params);
  });
  for (const [id, status] of [[999, 404], [432, 409], [500, 409]]) {
    await expectError("POST", invoiceUrl + "/" + id + "/pago", status, noBody);
  }
  assert.equal(adapter.mock.callCount(), 0);
  assert.equal(tx.statements.filter(sql => sql === "ROLLBACK").length, 3);
  assert.equal(tx.released(), 3);
});

test("pago válido entrega al Adapter el importe y el id de la factura bloqueada", async (t) => {
  const adapter = t.mock.method(PaymentAdapter.prototype, "pay", async (amount, id) => ({
    aprobado: true, monto: amount, facturaId: id, codigo: "SIM-1",
  }));
  const tx = transaction(t, (sql, params) => {
    if (sql.includes('FROM "InvoicePayment"')) return { rows: [] };
    if (sql.includes('INSERT INTO "InvoicePayment"')) {
      assert.deepEqual(params, [501, "1.98", "SIM-1"]);
      return { rows: [{ PaidAt: "fecha" }] };
    }
    return invoiceLock(sql, params);
  });
  const { response, body } = await call("POST", invoiceUrl + "/501/pago");
  assert.equal(response.status, 200);
  assert.deepEqual(adapter.mock.calls[0].arguments, [1.98, 501]);
  assert.equal(body.resultado.pago.codigo, "SIM-1");
  assert.equal(body.resultado.transaccion, "COMMIT");
  assert.equal(tx.released(), 1);
});

test("servicios rechazan entradas inválidas si se invocan fuera de HTTP", async () => {
  const never = () => assert.fail("No debía iniciar transacción");
  const transactionManager = { run: never };
  const invoices = { insert: never, insertLines: never, lock: never, updateLineAndTotal: never, delete: never };
  const creation = new InvoiceService({
    transactionManager, invoices, customers: { findById: never }, tracks: { findByIds: never },
  });
  const mutation = new InvoiceMutationService({ transactionManager, invoices, payments: { findByInvoice: never, insert: never } });
  await assert.rejects(creation.create({ ...valid, clienteId: [1] }), ValidationError);
  await assert.rejects(mutation.editLine(501, { detalleId: 1, cantidad: "10" }), ValidationError);
});
