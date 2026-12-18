(() => {
  const panel = document.getElementById("gestion-errores");
  const scenarios = [
    ["HTTP-400", "Cantidad inválida", "Envía una cantidad igual a cero."],
    ["HTTP-401", "Credenciales ausentes", "Consulta la sesión sin el token del administrador."],
    ["HTTP-403", "Permisos insuficientes", "Usa una sesión CONSULTOR temporal. La sesión ADMIN permanece abierta."],
    ["HTTP-404", "Factura inexistente", "Consulta un identificador válido y comprueba el 404."],
    ["HTTP-409", "Conflicto de negocio", "Comprueba que la factura 432 esté pagada antes de intentar cobrarla de nuevo."],
    ["HTTP-429", "Cuota agotada", "En el puerto 3002, realiza hasta cuatro intentos inválidos y verifica la recuperación tras Retry-After."],
    ["HTTP-500", "Excepción inesperada", "Ejecuta una verificación que provoca un TypeError sin escribir en la base."],
    ["HTTP-502", "Respuesta inválida", "El proveedor omite la confirmación del pago de una factura temporal."],
    ["HTTP-503", "Proveedor indisponible", "El proveedor rechaza el cobro temporal por indisponibilidad."],
    ["HTTP-504", "Timeout del proveedor", "El proveedor demora la respuesta sin crear un cargo."],
    ["BD-01", "Restricciones PostgreSQL", "Comprueba los SQLSTATE de clave foránea y CHECK."],
    ["BD-02", "Atomicidad y ROLLBACK", "Comprueba qué se insertó antes del fallo y qué quedó después."],
    ["BD-03", "Concurrencia", "Comprueba las ediciones concurrentes y el único pago permitido."],
    ["BD-04", "Caída y recuperación de PostgreSQL", "Usa el proyecto del puerto 3003. Detén únicamente su PostgreSQL desde Docker después de registrar la línea base."],
  ];
  const cards = new Map();
  let running = false;
  let outage = [];
  let logsEnabled = false;
  const feedback = panel.querySelector("[data-lab-feedback]");
  const readerForm = panel.querySelector("[data-reader-form]");

  async function call(path, { method = "GET", body, token } = {}) {
    if (!/^\/api\//.test(path) || new URL(path, location.origin).origin !== location.origin) throw new Error("Ruta no admitida.");
    const start = performance.now();
    const headers = body === undefined ? {} : { "Content-Type": "application/json" };
    const options = { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(20000) };
    let response;
    if (token === undefined) response = await solicitarApi(path, options);
    else {
      if (token) headers.Authorization = "Bearer " + token;
      response = await fetch(path, { ...options, cache: "no-store", redirect: "error", credentials: "omit" });
    }
    const data = await response.json();
    return {
      path, method, status: response.status, data, durationMs: Math.round(performance.now() - start),
      timestamp: new Date().toISOString(), requestId: response.headers.get("X-Request-Id"),
      retryAfter: response.headers.get("Retry-After"), rateLimit: response.headers.get("RateLimit"),
      rateLimitPolicy: response.headers.get("RateLimit-Policy"),
    };
  }

  const lab = crearPruebasLaboratorio(call);
  const uiText = (tag, value, className) => {
    const element = document.createElement(tag);
    element.textContent = value;
    if (className) element.className = className;
    return element;
  };

  function summary() {
    const values = [...cards.values()].map(card => card.state);
    const done = values.filter(state => state === "Completado").length;
    const failures = values.filter(state => state === "Fallido").length;
    panel.querySelector("[data-lab-summary]").textContent =
      "Obligatorios " + values.length + " · Ejecutados " + (done + failures) +
      " · Satisfactorios " + done + " · Fallidos " + failures + " · Pendientes " + (values.length - done - failures);
  }

  function display(card, state, message) {
    card.state = state;
    card.indicator.textContent = state;
    card.indicator.dataset.state = state;
    if (message !== undefined) card.output.textContent = message;
    summary();
  }

  function observed(response) {
    return {
      método: response.method, endpoint: response.path, http: response.status, código: response.data.code,
      mensaje: response.data.message, duraciónMs: response.durationMs, fecha: response.timestamp,
      "X-Request-Id": response.requestId, requestId: response.data.requestId,
      "Retry-After": response.retryAfter ?? undefined, RateLimit: response.status === 429 ? response.rateLimit : undefined,
      "RateLimit-Policy": response.status === 429 ? response.rateLimitPolicy : undefined,
    };
  }

  async function logsFor(requestId) {
    if (!logsEnabled) return { disponible: false, motivo: "Habilite ENABLE_TECHNICAL_LOGS para consultar evidencias." };
    const result = await call("/api/registros-tecnicos?requestId=" + encodeURIComponent(requestId) + "&limit=15");
    if (result.status !== 200) return { disponible: false, http: result.status, mensaje: result.data.message };
    return result.data.registros;
  }

  async function exclusive(task) {
    if (running) return;
    running = true;
    panel.querySelectorAll("button").forEach(button => { button.disabled = true; });
    feedback.textContent = "";
    try { await task(); }
    catch (error) { feedback.textContent = error.message; }
    finally {
      running = false;
      panel.querySelectorAll("button").forEach(button => { button.disabled = false; });
    }
  }

  async function runScenario(id, credentials) {
    const card = cards.get(id);
    display(card, "En ejecución", "");
    try {
      const outcome = await lab.run(id, credentials);
      const checks = [outcome.result, ...(outcome.extra ?? [])];
      const records = [];
      for (const result of checks) records.push(await logsFor(result.requestId));
      display(card, "Completado", JSON.stringify({
        esperado: card.expected, observado: checks.map(observed), comprobaciones: outcome.evidence,
        registrosTécnicos: records,
      }, null, 2));
    } catch (error) {
      display(card, "Fallido", JSON.stringify({
        esperado: card.expected, observado: error.result && [observed(error.result)], mensaje: error.message,
      }, null, 2));
    }
  }

  async function stepOutage() {
    const card = cards.get("BD-04");
    if (location.port !== "3003") {
      display(card, "Pendiente", "Abra la aplicación aislada en localhost:3003 con la sesión ADMIN activa.");
      return;
    }
    if (outage.length === 3) outage = [];
    const step = outage.length;
    const expected = step === 1 ? 503 : 200;
    display(card, "En ejecución");
    let result;
    try {
      result = await call("/api/facturas?pagina=1");
      const [live, ready] = await Promise.all([call("/api/health"), call("/api/ready")]);
      lab.requireStatus(result, expected, expected === 503 ? "DATABASE_UNAVAILABLE" : undefined);
      lab.requireStatus(live, 200);
      lab.requireStatus(ready, expected, expected === 503 ? "DATABASE_UNAVAILABLE" : undefined);
      const total = result.data.total;
      if (step === 2 && total !== outage[0].totalFacturas) throw new Error("El total de facturas difiere de la línea base.");
      outage.push({ ...observed(result), express: live.status, disponibilidadPostgreSQL: ready.status, totalFacturas: total });
      const instruction = step === 0 ? "Detenga solo PostgreSQL del proyecto aislado según el comando indicado y vuelva a pulsar."
        : step === 1 ? "Restablezca PostgreSQL, espere el estado healthy y pulse de nuevo." : "Recuperación comprobada.";
      display(card, step === 2 ? "Completado" : "Pendiente", JSON.stringify({
        esperado: "200 → 503 → 200", observado: outage, siguiente: instruction,
        registrosTécnicos: step === 2 ? await logsFor(outage[1]["X-Request-Id"]) : undefined,
      }, null, 2));
    } catch (error) {
      display(card, "Fallido", JSON.stringify({ esperado: expected, observado: result && observed(result), mensaje: error.message, comprobacionesPrevias: outage }, null, 2));
    }
  }

  for (const [id, title, description] of scenarios) {
    const container = document.createElement("article");
    container.className = "error-lab-card";
    const indicator = uiText("span", "Pendiente", "error-lab-state");
    const output = uiText("pre", "", "error-lab-output");
    const expected = id.startsWith("HTTP") ? Number(id.slice(5)) : id === "BD-04" ? "200 → 503 → 200" : "200, con diagnóstico interno";
    const button = uiText("button", id === "BD-04" ? "Registrar comprobación" : id === "HTTP-403" ? "Usar cuenta consultora" : "Ejecutar", "btn-secondary");
    button.type = "button";
    button.addEventListener("click", () => {
      if (id === "HTTP-403") {
        readerForm.hidden = false;
        readerForm.elements.username.focus();
        return;
      }
      if (id === "HTTP-429" && location.port !== "3002") {
        display(cards.get(id), "Pendiente", "Use el puerto 3002 con la cuota reducida.");
        return;
      }
      if (["HTTP-502", "HTTP-503", "HTTP-504"].includes(id) && location.port !== "3002") {
        display(cards.get(id), "Pendiente", "Use el proveedor aislado del puerto 3002.");
        return;
      }
      void exclusive(() => id === "BD-04" ? stepOutage() : runScenario(id));
    });
    container.append(uiText("h3", id + " · " + title), uiText("p", description),
      uiText("p", "HTTP esperado " + expected), indicator, button, output);
    if (id === "HTTP-403") {
      readerForm.hidden = true;
      container.insertBefore(readerForm, output);
    }
    panel.querySelector(id.startsWith("HTTP") ? "[data-lab-http]" : "[data-lab-db]").append(container);
    cards.set(id, { indicator, output, state: "Pendiente", expected });
  }
  summary();

  readerForm.addEventListener("submit", event => {
    event.preventDefault();
    if (running) return;
    const form = new FormData(readerForm);
    const credentials = { username: form.get("username"), password: form.get("password") };
    readerForm.reset();
    void exclusive(() => runScenario("HTTP-403", credentials));
  });

  panel.querySelector("[data-lab-dependencies]").addEventListener("click", () => void exclusive(async () => {
    const [live, ready, pay] = await Promise.all([call("/api/health"), call("/api/ready"), call("/api/pagos/estado")]);
    panel.querySelector("[data-lab-dependency-result]").textContent = JSON.stringify({
      express: live.status, postgresql: ready.status,
      proveedor: pay.status === 200 ? pay.data.proveedor : { http: pay.status, mensaje: pay.data.message },
      circuito: pay.data.circuitBreaker?.estado, fallos: pay.data.circuitBreaker?.fallos,
    }, null, 2);
  }));

  const logForm = panel.querySelector("[data-log-form]");
  logForm.addEventListener("submit", event => {
    event.preventDefault();
    void exclusive(async () => {
      const query = new URLSearchParams();
      for (const [field, value] of new FormData(logForm)) if (value.trim()) query.set(field, value.trim());
      const { status, data } = await call("/api/registros-tecnicos?" + query);
      const area = panel.querySelector("[data-log-rows]");
      area.replaceChildren();
      if (status !== 200) throw new Error(data.message || "No se pudieron consultar los registros.");
      for (const record of data.registros) {
        const row = document.createElement("tr");
        for (const field of ["timestamp", "level", "event", "operation", "status", "code", "errorType",
          "sqlState", "requestId", "transactionId", "durationMs"]) {
          row.append(uiText("td", record[field] ?? "—"));
        }
        area.append(row);
      }
      feedback.textContent = data.registros.length + " registros encontrados.";
    });
  });

  document.addEventListener("chinook:sesion", async () => {
    if (!esAdministrador()) return;
    try {
      const settings = await call("/api/configuracion");
      if (settings.status !== 200 || settings.data.gestionErroresHabilitada !== true) return;
      logsEnabled = settings.data.registrosTecnicosHabilitados === true;
      document.querySelectorAll("[data-error-lab]").forEach(element => { element.hidden = false; });
    } catch {
      // El módulo permanece oculto si el servidor no confirma su habilitación.
    }
  });
})();
