/* Contratos y flujos que comparten el panel y la verificación HTTP. */
function crearPruebasLaboratorio(call, sleep = ms => new Promise(resolve => setTimeout(resolve, ms))) {
  const invoice = { clienteId: 1, detalles: [{ trackId: 1, cantidad: 1 }] };
  const post = (path, body) => call(path, { method: "POST", body });
  const status = () => call("/api/pagos/estado");
  const configure = mode => post("/api/verificaciones/proveedor", { mode });
  const verify = name => post("/api/verificaciones/" + name);
  const expected = {
    400: "VALIDATION_ERROR", 401: "AUTHENTICATION_REQUIRED", 403: "ACCESS_DENIED", 404: "RESOURCE_NOT_FOUND",
    409: "BUSINESS_CONFLICT", 429: "RATE_LIMIT_EXCEEDED", 500: "INTERNAL_SERVER_ERROR",
    502: "BAD_GATEWAY", 503: "SERVICE_UNAVAILABLE", 504: "GATEWAY_TIMEOUT",
  };

  function requireStatus(result, code, semantic = expected[code]) {
    if (result.status !== code || !/^[0-9a-f-]{36}$/i.test(result.requestId ?? "") ||
      (semantic && (result.data?.status !== code || result.data.code !== semantic || result.data.requestId !== result.requestId))) {
      const error = new Error("Respuesta inesperada de " + result.path + " (HTTP " + result.status + ").");
      error.result = result;
      throw error;
    }
    return result;
  }

  async function recover() {
    const configured = requireStatus(await configure("NORMAL"), 200);
    let circuit = configured.data.circuitBreaker;
    if (circuit.estado === "OPEN") {
      await sleep(circuit.tiempoRecuperacion + 100);
      circuit = requireStatus(await status(), 200).data.circuitBreaker;
    }
    if (circuit.estado !== "CLOSED" || circuit.fallos > 0) {
      circuit = requireStatus(await verify("proveedor/sondeo"), 200).data.circuitBreaker;
    }
    if (circuit.estado !== "CLOSED" || circuit.fallos !== 0) throw new Error("El circuito no se recuperó.");
    return circuit.estado;
  }

  async function payment(mode, code) {
    const before = await recover();
    const created = requireStatus(await post("/api/facturas", invoice), 201);
    const id = created.data.factura.facturaId;
    if (!Number.isInteger(id) || id <= 412) throw new Error("Factura temporal inválida.");
    const path = "/api/facturas/" + id;
    let result, detail, failures, restored, removed;
    try {
      const configured = requireStatus(await configure(mode), 200);
      if (configured.data.proveedor.mode !== mode) throw new Error("El proveedor no confirmó el modo.");
      result = await post(path + "/pago");
      detail = requireStatus(await call(path), 200);
      if (detail.data.factura.Pagada !== false) throw new Error("La factura temporal contiene un pago.");
      failures = requireStatus(await status(), 200).data.circuitBreaker.fallos;
      requireStatus(result, code);
      if (failures !== 1) throw new Error("El fallo externo no se contabilizó exactamente una vez.");
    } finally {
      try {
        restored = await recover();
      } finally {
        // Una segunda eliminación solo se intenta si la primera fue rechazada por la cuota.
        removed = await call(path, { method: "DELETE" });
        const retry = Number(removed.retryAfter);
        if (removed.status === 429 && retry > 0 && retry <= 60) {
          await sleep(retry * 1000 + 100);
          removed = await call(path, { method: "DELETE" });
        }
        requireStatus(removed, 200);
      }
    }
    requireStatus(await call(path), 404);
    return { result, evidence: {
      modo: mode, temporal: id, pagoLocal: detail.data.factura.Pagada, circuitoInicial: before,
      fallosObservados: failures, circuitoFinal: restored, temporalEliminada: removed.status === 200,
    } };
  }

  async function conflict() {
    const paid = requireStatus(await call("/api/facturas/432"), 200);
    if (paid.data.factura.Pagada !== true) throw new Error("La factura 432 no está pagada. Se canceló la prueba.");
    return {
      result: requireStatus(await post("/api/facturas/432/pago"), 409),
      evidence: { factura: 432, pagoPrevioVerificado: true },
    };
  }

  async function quota() {
    const path = "/api/auth/login";
    const invalid = () => call(path, { method: "POST", body: { username: "cuota-evidencia", password: "clave-invalida-de-prueba" }, token: null });
    const observed = [];
    let result;
    for (let i = 0; i < 4; i++) {
      result = await invalid();
      observed.push(result.status);
      if (result.status === 429) break;
      requireStatus(result, 401);
    }
    requireStatus(result, 429);
    const retry = Number(result.retryAfter);
    if (!Number.isInteger(retry) || retry < 1 || retry > 10) throw new Error("Use las cuotas reducidas del laboratorio local.");
    await sleep(retry * 1000 + 120);
    const renewed = requireStatus(await invalid(), 401);
    const session = requireStatus(await call("/api/auth/me"), 200);
    return { result, evidence: { httpPorIntento: observed, trasVentana: renewed.status, sesionAdministrativa: session.status } };
  }

  async function forbidden(credentials) {
    if (!credentials?.username || !credentials.password) throw new Error("Ingrese las credenciales de un CONSULTOR.");
    const login = await call("/api/auth/login", { method: "POST", body: credentials, token: null });
    if (login.status !== 200 || login.data.user?.role !== "CONSULTOR") throw new Error("Se requiere una cuenta CONSULTOR válida.");
    const result = await call("/api/registros-tecnicos", { token: login.data.token });
    return { result: requireStatus(result, 403), evidence: { rolVerificado: login.data.user.role } };
  }

  async function persistence(id) {
    if (id === "BD-01") {
      const result = requireStatus(await verify("consistencia"), 200);
      const r = result.data.resultado;
      if (!r.consistente || r.clasificacionClaveForanea?.sqlState !== "23503" || r.cantidadCero?.clasificacion?.sqlState !== "23514") {
        throw new Error("La verificación de restricciones no se confirmó.");
      }
      return { result, evidence: {
        claveForanea: r.clasificacionClaveForanea, check: r.cantidadCero.clasificacion,
        transaccion: r.transaccion, facturasAntes: r.facturasAntes, facturasDespues: r.facturasDespues, huerfanas: r.facturasHuerfanas,
      } };
    }
    if (id === "BD-02") {
      const result = requireStatus(await verify("atomicidad"), 200);
      const r = result.data.resultado;
      if (!r.atomicidadComprobada || r.facturasPersistidas !== 0 || r.detallesPersistidos !== 0) {
        throw new Error("No se confirmó la ausencia de escrituras parciales.");
      }
      return { result, evidence: { temporal: r.facturaTemporalId, operacion: r.operacion, excepcionProvocada: r.falloSimulado,
        transaccion: r.transaccion, cabecerasPosteriores: r.facturasPersistidas, detallesPosteriores: r.detallesPersistidos } };
    }
    const isolation = requireStatus(await verify("aislamiento"), 200);
    const paymentResult = requireStatus(await verify("cobro-concurrente"), 200);
    const i = isolation.data.resultado;
    const p = paymentResult.data.resultado;
    if (!i.aislamientoComprobado || !p.cobroUnico || p.pagosRegistrados !== 1) throw new Error("La concurrencia no se confirmó.");
    return { result: paymentResult, extra: [isolation], evidence: {
      rondaFinalA: i.usuarioA, rondaFinalB: i.usuarioB, cantidades: i.cantidadesFinales, total: i.totalFinal,
      totalSegunDetalles: i.totalSegunDetalles, cobros: [p.clienteA.codigoHttp, p.clienteB.codigoHttp], pagosPersistidos: p.pagosRegistrados,
    } };
  }

  async function run(id, credentials) {
    switch (id) {
      case "HTTP-400": return { result: requireStatus(await post("/api/facturas", {
        ...invoice, detalles: [{ trackId: 1, cantidad: 0 }],
      }), 400), evidence: { cantidad: 0 } };
      case "HTTP-401": return { result: requireStatus(await call("/api/auth/me", { token: null }), 401) };
      case "HTTP-403": return forbidden(credentials);
      case "HTTP-404": return { result: requireStatus(await call("/api/facturas/2147483647"), 404) };
      case "HTTP-409": return conflict();
      case "HTTP-429": return quota();
      case "HTTP-500": return { result: requireStatus(await verify("error-inesperado"), 500) };
      case "HTTP-502": return payment("INVALID_RESPONSE", 502);
      case "HTTP-503": return payment("UNAVAILABLE", 503);
      case "HTTP-504": return payment("TIMEOUT", 504);
      case "BD-01":
      case "BD-02":
      case "BD-03": return persistence(id);
      default: throw new Error("Escenario no admitido.");
    }
  }

  return { run, requireStatus, recover };
}

if (typeof module !== "undefined" && module.exports) module.exports = { crearPruebasLaboratorio };
