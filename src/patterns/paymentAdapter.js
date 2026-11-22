const { ServiceUnavailableError, ValidationError } = require("../domain/errors");

// Adapter: traduce el contrato interno PaymentGateway.pay(amount, invoiceId)
// a la API del proveedor externo (POST /executeTransaction { value, code, invoiceId }).
class PaymentAdapter {
  constructor(baseUrl, fetchImplementation = fetch) {
    this.baseUrl = baseUrl;
    this.fetch = fetchImplementation;
  }

  async pay(amount, invoiceId = null) {
    const valor = Number(amount);
    if (!Number.isFinite(valor) || valor <= 0) throw new ValidationError("El importe debe ser positivo");

    let respuesta;
    try {
      respuesta = await this.fetch(`${this.baseUrl}/executeTransaction`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ value: valor, code: "CHINOOK", invoiceId }),
        signal: AbortSignal.timeout(3000),
      });
    } catch (error) {
      throw new ServiceUnavailableError(`No se pudo contactar al proveedor de pagos (${error.message})`);
    }

    if (!respuesta.ok) throw new ServiceUnavailableError(`Proveedor de pagos respondió HTTP ${respuesta.status}`);

    const datos = await respuesta.json();
    if (datos.success !== true) throw new ServiceUnavailableError("El proveedor rechazó la operación");

    return {
      aprobado: true,
      codigo: datos.transactionCode,
      monto: datos.amount,
      facturaId: datos.invoiceId ?? invoiceId,
    };
  }
}

module.exports = { PaymentAdapter };
