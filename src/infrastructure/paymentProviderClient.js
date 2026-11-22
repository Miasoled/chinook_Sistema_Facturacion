class PaymentProviderClient {
  constructor(baseUrl, fetchImplementation = fetch) {
    this.baseUrl = baseUrl;
    this.fetch = fetchImplementation;
  }
  async getStatus() {
    const response = await this.fetch(`${this.baseUrl}/status`, { signal: AbortSignal.timeout(3000) });
    if (!response.ok) throw new Error("No se pudo consultar al proveedor");
    return response.json();
  }
  async setAvailability(available) {
    const response = await this.fetch(`${this.baseUrl}/test-mode`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ available }), signal: AbortSignal.timeout(3000),
    });
    if (!response.ok) throw new Error("No se pudo configurar el proveedor");
    return response.json();
  }
}

module.exports = { PaymentProviderClient };
