const {
  BadGatewayError,
  GatewayTimeoutError,
  ServiceUnavailableError,
} = require("../domain/errors");
const { trackPayment } = require("./paymentTelemetry");
const { PAYMENT_MODES } = require("../config/payment");

class PaymentProviderClient {
  constructor(baseUrl, fetchImplementation = fetch, timeoutMs = 3000) {
    this.baseUrl = baseUrl;
    this.fetch = fetchImplementation;
    this.timeoutMs = timeoutMs;
  }
  async getStatus() {
    return trackPayment("status", async (report) => {
      const data = await this.request("/status", undefined, report);
      if (
        typeof data?.available !== "boolean" ||
        !Number.isSafeInteger(data.requestsReceived) ||
        data.requestsReceived < 0
      ) {
        throw new BadGatewayError();
      }
      const mode = data.mode ?? (data.available ? "NORMAL" : "UNAVAILABLE");
      if (
        !PAYMENT_MODES.includes(mode) ||
        data.available !== (mode !== "UNAVAILABLE")
      )
        throw new BadGatewayError();
      return {
        available: data.available,
        mode,
        requestsReceived: data.requestsReceived,
      };
    });
  }
  async setAvailability(available) {
    return trackPayment("configure", async (report) => {
      const data = await this.request(
        "/test-mode",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ available }),
        },
        report,
      );
      if (data?.available !== available) throw new BadGatewayError();
      return data;
    });
  }

  async setMode(mode) {
    return trackPayment("configure", async (report) => {
      const data = await this.request(
        "/test-mode",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ mode }),
        },
        report,
      );
      if (data?.mode !== mode || data.available !== (mode !== "UNAVAILABLE"))
        throw new BadGatewayError();
      return data;
    });
  }

  async request(path, options, reportStatus = () => {}) {
    const signal = AbortSignal.timeout(this.timeoutMs);
    let response;
    try {
      response = await this.fetch(`${this.baseUrl}${path}`, {
        ...options,
        signal,
      });
    } catch (cause) {
      if (signal.aborted || cause?.name === "TimeoutError")
        throw new GatewayTimeoutError(undefined, { cause });
      throw new ServiceUnavailableError(
        "No se pudo contactar al proveedor de pagos",
        { cause },
      );
    }
    reportStatus(response.status);
    if (response.status === 503)
      throw new ServiceUnavailableError(
        "El proveedor de pagos no está disponible",
      );
    if (response.status === 504) throw new GatewayTimeoutError();
    if (!response.ok) throw new BadGatewayError();
    try {
      return await response.json();
    } catch (cause) {
      if (signal.aborted || cause?.name === "TimeoutError")
        throw new GatewayTimeoutError(undefined, { cause });
      throw new BadGatewayError(undefined, { cause });
    }
  }
}

module.exports = { PaymentProviderClient };
