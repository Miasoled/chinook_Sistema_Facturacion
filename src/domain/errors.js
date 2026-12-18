const INTERNAL_ERROR_MESSAGE = "Ocurrió un error interno en el servidor.";

class DomainError extends Error {
  // El mensaje y los detalles deben prepararse para su publicación.
  constructor(publicMessage, statusCode, code, { cause, details } = {}) {
    super(publicMessage, { cause });
    this.name = this.constructor.name;
    this.statusCode = statusCode;
    this.code = code;
    this.publicMessage = publicMessage;
    this.details = details;
  }
}

class ValidationError extends DomainError {
  constructor(message = "La solicitud no es válida", options) {
    super(message, 400, "VALIDATION_ERROR", options);
  }
}

class UnauthorizedError extends DomainError {
  constructor(message = "Se requiere identificar al usuario", options) {
    super(message, 401, "AUTHENTICATION_REQUIRED", options);
  }
}

class ForbiddenError extends DomainError {
  constructor(message = "Acceso denegado", options) {
    super(message, 403, "ACCESS_DENIED", options);
  }
}

class NotFoundError extends DomainError {
  constructor(message = "El recurso solicitado no existe", options) {
    super(message, 404, "RESOURCE_NOT_FOUND", options);
  }
}

class ConflictError extends DomainError {
  constructor(message = "La operación entra en conflicto con el estado del recurso", options) {
    super(message, 409, "BUSINESS_CONFLICT", options);
  }
}

class TooManyRequestsError extends DomainError {
  constructor(message = "Se recibieron demasiadas solicitudes", options) {
    super(message, 429, "RATE_LIMIT_EXCEEDED", options);
  }
}

class BadGatewayError extends DomainError {
  constructor(message = "La respuesta del proveedor no es válida", options) {
    super(message, 502, "BAD_GATEWAY", options);
  }
}

class ServiceUnavailableError extends DomainError {
  constructor(message = "El servicio no está disponible temporalmente", options) {
    super(message, 503, "SERVICE_UNAVAILABLE", options);
  }
}

class GatewayTimeoutError extends DomainError {
  constructor(message = "El proveedor no respondió a tiempo", options) {
    super(message, 504, "GATEWAY_TIMEOUT", options);
  }
}

class CircuitOpenError extends ServiceUnavailableError {
  constructor(message = "El circuito bloquea temporalmente las llamadas al proveedor.") {
    super(message);
    this.code = "CIRCUIT_OPEN";
  }
}

module.exports = {
  DomainError,
  INTERNAL_ERROR_MESSAGE,
  ValidationError,
  UnauthorizedError,
  ForbiddenError,
  NotFoundError,
  ConflictError,
  TooManyRequestsError,
  BadGatewayError,
  ServiceUnavailableError,
  GatewayTimeoutError,
  CircuitOpenError,
};
