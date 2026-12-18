const { BadGatewayError, GatewayTimeoutError, ServiceUnavailableError, ValidationError } = require("../domain/errors");
const { trackPayment } = require("../infrastructure/paymentTelemetry");

// Adapter: traduce el contrato interno PaymentGateway.pay(amount, invoiceId)
// a la API del proveedor externo (POST /executeTransaction { value, code, invoiceId }).
class PaymentAdapter {
  constructor(baseUrl, fetchImplementation = fetch, timeoutMs = 3000) {
    this.baseUrl = baseUrl;
    this.fetch = fetchImplementation;
    this.timeoutMs = timeoutMs;
  }

  async pay(amount, invoiceId = null) {
    const valor = Number(amount);
    if (!Number.isFinite(valor) || valor <= 0) throw new ValidationError("El importe debe ser positivo");
    return trackPayment("pay", status => this.#execute(valor, invoiceId, status));
  }

  async #execute(valor, invoiceId, reportStatus) {
    let respuesta;
    const signal = AbortSignal.timeout(this.timeoutMs);
    try {
      respuesta = await this.fetch(`${this.baseUrl}/executeTransaction`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ value: valor, code: "CHINOOK", invoiceId }),
        signal,
      });
    } catch (cause) {
      if (signal.aborted || cause?.name === "TimeoutError") throw new GatewayTimeoutError(undefined, { cause });
      throw new ServiceUnavailableError("No se pudo contactar al proveedor de pagos", { cause });
    }

    reportStatus(respuesta.status);
    if (respuesta.status === 503) throw new ServiceUnavailableError("El proveedor de pagos no está disponible");
    if (respuesta.status === 504) throw new GatewayTimeoutError();
    if (!respuesta.ok) throw new BadGatewayError();

    let datos;
    try {
      datos = await respuesta.json();
    } catch (cause) {
      if (signal.aborted || cause?.name === "TimeoutError") throw new GatewayTimeoutError(undefined, { cause });
      throw new BadGatewayError(undefined, { cause });
    }
    if (datos?.success !== true || typeof datos.transactionCode !== "string" ||
        !/^[A-Za-z0-9._-]{1,60}$/.test(datos.transactionCode) || datos.amount !== valor ||
        (datos.invoiceId ?? null) !== invoiceId) {
      throw new BadGatewayError();
    }

    return {
      aprobado: true,
      codigo: datos.transactionCode,
      monto: datos.amount,
      facturaId: datos.invoiceId ?? invoiceId,
    };
  }
}

module.exports = { PaymentAdapter };
