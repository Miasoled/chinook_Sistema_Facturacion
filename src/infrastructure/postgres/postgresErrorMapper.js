const {
  DomainError,
  ConflictError,
  ValidationError,
} = require("../../domain/errors");

const failures = new WeakMap();
const connectionStates = new Set(["57P01", "57P02", "57P03", "53300"]);
const busyStates = new Set(["40001", "40P01", "55P03"]);
const networkCodes = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "ECONNABORTED",
  "ETIMEDOUT",
  "EPIPE",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "ENOTFOUND",
  "EAI_AGAIN",
]);
const driverDisconnects = new Set([
  "Connection terminated unexpectedly",
  "Connection terminated",
  "Connection terminated due to connection timeout",
  "timeout exceeded when trying to connect",
  "Client has encountered a connection error and is not queryable",
]);

function connectionLost(error) {
  if (
    typeof error?.code === "string" &&
    (networkCodes.has(error.code) ||
      /^08[A-Z0-9]{3}$/.test(error.code) ||
      connectionStates.has(error.code))
  )
    return true;
  if (driverDisconnects.has(error?.message) && !error?.code) return true;
  return (
    error instanceof AggregateError &&
    error.errors.length > 0 &&
    error.errors.every((item) => networkCodes.has(item?.code))
  );
}

function readTimeout(error) {
  return !error?.code && error?.message === "Query read timeout";
}

function classify(error, stage) {
  const cause = { cause: error };
  if (
    error.code === "08007" ||
    (stage === "commit" && (connectionLost(error) || readTimeout(error)))
  ) {
    return new DomainError(
      "No se pudo confirmar el resultado de la transacción. Verifique su estado antes de repetir la operación.",
      503,
      "TRANSACTION_OUTCOME_UNKNOWN",
      cause,
    );
  }
  if (connectionLost(error)) {
    return new DomainError(
      "La base de datos no se encuentra disponible temporalmente.",
      503,
      "DATABASE_UNAVAILABLE",
      cause,
    );
  }
  if (busyStates.has(error.code)) {
    return new DomainError(
      "La base de datos está ocupada temporalmente.",
      503,
      "DATABASE_BUSY",
      cause,
    );
  }
  if (error.code === "57014" || readTimeout(error)) {
    return new DomainError(
      "La consulta a la base de datos se canceló o excedió su tiempo de espera.",
      503,
      "DATABASE_QUERY_CANCELLED",
      cause,
    );
  }
  if (error.schema !== "public") return error;
  if (
    error.code === "23505" &&
    error.table === "InvoicePayment" &&
    error.constraint === "InvoicePayment_InvoiceId_key"
  ) {
    return new ConflictError("La factura ya tiene un pago registrado.", cause);
  }
  if (
    error.code === "23503" &&
    ((error.table === "Invoice" &&
      error.constraint === "FK_InvoiceCustomerId") ||
      (error.table === "InvoiceLine" &&
        error.constraint === "FK_InvoiceLineTrackId") ||
      (error.table === "InvoicePayment" &&
        error.constraint === "InvoicePayment_InvoiceId_fkey"))
  ) {
    return new ConflictError(
      "La operación entra en conflicto con un recurso relacionado.",
      cause,
    );
  }
  if (
    error.code === "23514" &&
    error.table === "InvoiceLine" &&
    error.constraint === "ck_invoiceline_quantity_positive"
  ) {
    return new ValidationError("La cantidad del detalle no es válida.", cause);
  }
  return error;
}

function observePostgresError(error, stage) {
  if (!(error instanceof Error) || error instanceof DomainError) return error;
  if (!failures.has(error)) failures.set(error, classify(error, stage));
  return error;
}

function postgresFailure(error) {
  return failures.get(error) ?? error;
}

function damagedConnection(error) {
  return failures.has(error) && (connectionLost(error) || readTimeout(error));
}

function postgresLogFields(error) {
  const publicError = postgresFailure(error);
  return {
    code:
      publicError instanceof DomainError
        ? publicError.code
        : "INTERNAL_SERVER_ERROR",
    ...(failures.has(error) &&
      networkCodes.has(error?.code) && { systemCode: error.code }),
  };
}

module.exports = {
  observePostgresError,
  postgresFailure,
  damagedConnection,
  postgresLogFields,
};
