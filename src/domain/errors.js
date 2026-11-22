// Errores de dominio: cada uno sabe qué código HTTP le corresponde,
// así los controladores no dependen de servicios concretos para clasificarlos.
class DomainError extends Error {
  constructor(message, statusCode) {
    super(message);
    this.name = this.constructor.name;
    this.statusCode = statusCode;
  }
}

class ValidationError extends DomainError {
  constructor(message) { super(message, 400); }
}

class UnauthorizedError extends DomainError {
  constructor(message) { super(message, 401); }
}

class NotFoundError extends DomainError {
  constructor(message) { super(message, 404); }
}

class ConflictError extends DomainError {
  constructor(message) { super(message, 409); }
}

class ServiceUnavailableError extends DomainError {
  constructor(message) { super(message, 503); }
}

module.exports = { DomainError, ValidationError, UnauthorizedError, NotFoundError, ConflictError, ServiceUnavailableError };
