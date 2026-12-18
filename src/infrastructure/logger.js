const { AsyncLocalStorage } = require("node:async_hooks");
const { performance } = require("node:perf_hooks");

const context = new AsyncLocalStorage();
const levels = ["debug", "info", "warn", "error", "fatal"];
const messages = Object.freeze({
  "http.request.error": "La solicitud terminó con un error.",
  "security.login.success": "Inicio de sesión confirmado.",
  "security.logout": "Cierre de sesión solicitado.",
  "security.rate_limit.suppressed":
    "Se omitieron rechazos repetidos de esta política.",
  "database.connected": "Conexión inicial con PostgreSQL verificada.",
  "database.availability.recovered":
    "PostgreSQL volvió a responder a una consulta.",
  "database.pool.error": "Error de conexión inactiva.",
  "database.query.failure": "Falló una consulta a PostgreSQL.",
  "database.transaction.begin": "Transacción iniciada.",
  "database.transaction.commit": "Transacción confirmada.",
  "database.transaction.rollback": "Transacción revertida.",
  "database.transaction.failure": "Falló una etapa de la transacción.",
  "database.transaction.uncertain":
    "No se pudo confirmar el resultado de la transacción.",
  "database.transaction.rollback_failure":
    "Falló la reversión de la transacción.",
  "database.connection.discard": "Conexión descartada.",
  "database.connection.release_failure": "Falló la liberación de la conexión.",
  "database.verification.cleanup_failure":
    "Falló la limpieza de una verificación.",
  "dependency.payment.start": "Inició una llamada al proveedor.",
  "dependency.payment.success": "El proveedor respondió correctamente.",
  "dependency.payment.failure": "Falló la llamada al proveedor.",
  "dependency.circuit.transition": "Cambió el estado del circuito.",
  "dependency.circuit.rejected":
    "El circuito impidió una llamada al proveedor.",
  "observer.subscriber.failure": "Falló un suscriptor de facturación.",
  "notification.sent": "Se ejecutó una notificación.",
  "notification.failure": "Falló un canal de notificación.",
  "service.started": "Aplicación iniciada.",
  "service.start_failure": "No se pudo iniciar la aplicación.",
});
const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const methods = new Set([
  "GET",
  "HEAD",
  "POST",
  "PUT",
  "DELETE",
  "PATCH",
  "OPTIONS",
]);
const role = new Set(["ADMIN", "CONSULTOR"]);
const codes = new Set([
  "VALIDATION_ERROR",
  "AUTHENTICATION_REQUIRED",
  "ACCESS_DENIED",
  "RESOURCE_NOT_FOUND",
  "BUSINESS_CONFLICT",
  "RATE_LIMIT_EXCEEDED",
  "INTERNAL_SERVER_ERROR",
  "BAD_GATEWAY",
  "SERVICE_UNAVAILABLE",
  "GATEWAY_TIMEOUT",
  "CIRCUIT_OPEN",
  "VERIFICATION_FAILED",
  "PAYLOAD_TOO_LARGE",
  "UNSUPPORTED_MEDIA_TYPE",
  "DATABASE_UNAVAILABLE",
  "DATABASE_BUSY",
  "DATABASE_QUERY_CANCELLED",
  "TRANSACTION_OUTCOME_UNKNOWN",
]);
const reasons = new Set([
  "credentials_rejected",
  "inactive_user",
  "unknown_user",
  "invalid_token",
  "expired_token",
  "missing_token",
  "insufficient_role",
  "invalid_response",
  "unavailable",
  "timeout",
  "unexpected",
]);
const types = new Set([
  "DomainError",
  "ValidationError",
  "UnauthorizedError",
  "ForbiddenError",
  "NotFoundError",
  "ConflictError",
  "TooManyRequestsError",
  "BadGatewayError",
  "ServiceUnavailableError",
  "GatewayTimeoutError",
  "Error",
  "TypeError",
  "RangeError",
  "SyntaxError",
  "URIError",
  "DatabaseError",
  "InjectedFailure",
  "CircuitOpenError",
]);
const operation =
  /^(?:auth\.(?:login|me|logout)|invoice\.(?:list|detail|create|edit|delete|payment)|catalog\.(?:customers|tracks)|provider\.(?:status|configure|probe)|lab\.(?:atomicity|consistency|isolation|concurrent_payment|unexpected)|system\.(?:health|readiness|configuration|architecture|audit|technical_logs)|http\.unmatched)$/;
const routes =
  /^\/api\/(?:\*|health|ready|auth\/(?:login|me|logout)|clientes|canciones|facturas(?:\/:id(?:\/pago)?)?|pagos\/estado|auditoria|arquitectura\/solid|configuracion|registros-tecnicos|verificaciones\/(?:atomicidad|consistencia|aislamiento|cobro-concurrente|error-inesperado|proveedor(?:\/sondeo)?))$/;
const policies = new Set([
  "api-ip",
  "api",
  "login-burst",
  "login-ip",
  "login-account",
  "write",
  "lab",
]);
const bounded = (value, max) =>
  Number.isSafeInteger(value) && value >= 0 && value <= max;
const matches = (value, pattern) =>
  typeof value === "string" && value.length <= 100 && pattern.test(value);

function structuredFields(fields) {
  return {
    requestId: matches(fields.requestId, uuid) ? fields.requestId : undefined,
    transactionId: matches(fields.transactionId, uuid)
      ? fields.transactionId
      : undefined,
    method: methods.has(fields.method) ? fields.method : undefined,
    route: matches(fields.route, routes) ? fields.route : undefined,
    operation: matches(fields.operation, operation)
      ? fields.operation
      : undefined,
    userId: bounded(fields.userId, 2147483647) ? fields.userId : undefined,
    role: role.has(fields.role) ? fields.role : undefined,
    status:
      bounded(fields.status, 599) && fields.status >= 100
        ? fields.status
        : undefined,
    externalStatus:
      bounded(fields.externalStatus, 599) && fields.externalStatus >= 100
        ? fields.externalStatus
        : undefined,
    durationMs: bounded(fields.durationMs, 86400000)
      ? fields.durationMs
      : undefined,
    code: codes.has(fields.code) ? fields.code : undefined,
    errorType: types.has(fields.errorType) ? fields.errorType : undefined,
    sqlState: matches(fields.sqlState, /^[A-Z0-9]{5}$/)
      ? fields.sqlState
      : undefined,
    systemCode: matches(
      fields.systemCode,
      /^(?:ECONNREFUSED|ECONNRESET|ECONNABORTED|ETIMEDOUT|EPIPE|EHOSTUNREACH|ENETUNREACH|ENOTFOUND|EAI_AGAIN)$/,
    )
      ? fields.systemCode
      : undefined,
    reason: reasons.has(fields.reason) ? fields.reason : undefined,
    policy: policies.has(fields.policy) ? fields.policy : undefined,
    retryAfter: bounded(fields.retryAfter, 3600)
      ? fields.retryAfter
      : undefined,
    suppressed: bounded(fields.suppressed, Number.MAX_SAFE_INTEGER)
      ? fields.suppressed
      : undefined,
    stage: ["acquire", "begin", "work", "commit", "rollback"].includes(
      fields.stage,
    )
      ? fields.stage
      : undefined,
    outcome: [
      "committed",
      "rolled_back",
      "failed",
      "discarded",
      "unknown",
    ].includes(fields.outcome)
      ? fields.outcome
      : undefined,
    dependencyOperation: ["pay", "status", "configure"].includes(
      fields.dependencyOperation,
    )
      ? fields.dependencyOperation
      : undefined,
    circuitState: ["OPEN", "HALF-OPEN", "CLOSED"].includes(fields.circuitState)
      ? fields.circuitState
      : undefined,
  };
}

function createLogger(
  env = {},
  sink = (level, line) => {
    console[level === "fatal" ? "error" : level === "info" ? "log" : level](
      line,
    );
  },
) {
  const level = env.LOG_LEVEL ?? "info";
  const maximum = env.LOG_RECENT_MAX_ENTRIES ?? "500";
  const enabled = env.ENABLE_TECHNICAL_LOGS ?? "false";
  if (
    !levels.includes(level) ||
    !/^[1-9]\d{0,3}$/.test(maximum) ||
    Number(maximum) > 2000 ||
    !["true", "false"].includes(enabled)
  )
    throw new Error("Configuración LOG_* o ENABLE_TECHNICAL_LOGS inválida.");
  const capacity = Number(maximum);
  const ring = [];
  let stored = 0;
  const samples = new Map();

  function write(severity, event, fields) {
    const entry = {
      timestamp: new Date().toISOString(),
      level: severity,
      service: "chinook-api",
      event,
      ...structuredFields(fields),
      message: messages[event],
    };
    const line = JSON.stringify(entry);
    if (Buffer.byteLength(line) > 2048) return;
    if (enabled === "true") ring[stored++ % capacity] = JSON.parse(line);
    sink(severity, line);
  }

  return {
    enabled: enabled === "true",
    log(severity, event, fields = {}) {
      try {
        const rank = levels.indexOf(severity);
        if (
          rank < 0 ||
          rank < levels.indexOf(level) ||
          !Object.hasOwn(messages, event)
        )
          return;
        if (fields.status === 429 && policies.has(fields.policy)) {
          const now = performance.now();
          const sample = samples.get(fields.policy);
          if (!sample || now >= sample.until) {
            samples.set(fields.policy, {
              until: now + 30000,
              count: 1,
              suppressed: 0,
            });
            if (sample?.suppressed)
              write("warn", "security.rate_limit.suppressed", {
                policy: fields.policy,
                suppressed: sample.suppressed,
              });
          } else if (++sample.count > 20) {
            sample.suppressed++;
            return;
          }
        }
        write(severity, event, fields);
      } catch {
        // La salida diagnóstica nunca cambia el resultado de una operación.
      }
    },
    recent(filters) {
      const records = [];
      for (
        let i = 0;
        i < Math.min(stored, capacity) && records.length < filters.limit;
        i++
      ) {
        const row = ring[(stored - 1 - i) % capacity];
        if (
          ["requestId", "level", "status", "event"].every(
            (key) => filters[key] === undefined || filters[key] === row[key],
          )
        ) {
          records.push({ ...row });
        }
      }
      return records;
    },
  };
}

const fallback = createLogger();
let processLogger = fallback;
function setProcessLogger(logger) {
  processLogger = logger;
}
function getRequestId() {
  return context.getStore()?.requestId;
}

function runRequest(logger, requestId, method, next) {
  return context.run(
    { logger, requestId, method, started: performance.now() },
    next,
  );
}

function setLogContext(fields) {
  const current = context.getStore();
  if (current)
    Object.assign(
      current,
      Object.fromEntries(
        Object.entries(structuredFields(fields)).filter(
          ([, value]) => value !== undefined,
        ),
      ),
    );
}

function log(level, event, fields = {}) {
  const current = context.getStore();
  const activeLogger = current?.logger ?? processLogger;
  try {
    activeLogger.log(level, event, {
      ...current,
      durationMs: current
        ? Math.round(performance.now() - current.started)
        : undefined,
      ...fields,
    });
  } catch {
    // Un logger inyectado también puede fallar.
  }
}

function errorFields(error) {
  const name = error?.name;
  const databaseError = error?.constructor?.name === "DatabaseError";
  const code = error?.code;
  const sqlState =
    matches(code, /^[A-Z0-9]{5}$/) && (databaseError || /^\d/.test(code))
      ? code
      : undefined;
  return {
    errorType: databaseError
      ? "DatabaseError"
      : types.has(name)
        ? name
        : "Error",
    sqlState,
  };
}

module.exports = {
  createLogger,
  setProcessLogger,
  getRequestId,
  runRequest,
  setLogContext,
  log,
  errorFields,
  levels,
  messages,
  uuid,
};
