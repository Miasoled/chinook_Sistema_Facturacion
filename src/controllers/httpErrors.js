const { randomUUID } = require("node:crypto");
const { DomainError, INTERNAL_ERROR_MESSAGE, ValidationError, NotFoundError } = require("../domain/errors");
const { runRequest, log, errorFields } = require("../infrastructure/logger");
const { postgresFailure, postgresLogFields } = require("../infrastructure/postgres/postgresErrorMapper");

function identifyRequest(req, res, next) {
  req.requestId = randomUUID();
  res.setHeader("X-Request-Id", req.requestId);
  runRequest(req.app.locals.technicalLogger, req.requestId, req.method, next);
}

function routeNotFound(req, res, next) {
  next(new NotFoundError("La ruta solicitada no existe"));
}

function handleError(error, req, res, next) {
  let failure = postgresFailure(error);
  if (error?.type === "entity.parse.failed" && error.status === 400) {
    failure = new ValidationError("El contenido JSON no es válido", { cause: error });
  } else if (error?.type === "entity.too.large" && error.status === 413) {
    failure = new DomainError("El cuerpo de la solicitud supera el límite permitido", 413, "PAYLOAD_TOO_LARGE");
  } else if (error?.status === 415 && ["charset.unsupported", "encoding.unsupported"].includes(error.type)) {
    failure = new DomainError("La codificación de la solicitud no es compatible", 415, "UNSUPPORTED_MEDIA_TYPE");
  } else if (error instanceof URIError && error.status === 400) {
    failure = new ValidationError("La URL contiene una codificación inválida", { cause: error });
  }

  const known = failure instanceof DomainError;
  const status = known ? failure.statusCode : 500;
  const code = known ? failure.code : "INTERNAL_SERVER_ERROR";
  log(status >= 500 ? "error" : "warn", "http.request.error", {
    ...errorFields(error), ...(failure !== error && postgresLogFields(error)),
    errorType: errorFields(failure).errorType, status, code,
  });
  if (res.headersSent) return res.destroy();
  if (status === 401) res.setHeader("WWW-Authenticate", 'Bearer realm="chinook"');

  const response = {
    status,
    code,
    message: known ? failure.publicMessage : INTERNAL_ERROR_MESSAGE,
    requestId: req.requestId,
  };
  if (failure instanceof ValidationError && failure.details !== undefined) response.details = failure.details;
  return res.status(status).json(response);
}

module.exports = { identifyRequest, routeNotFound, handleError };
