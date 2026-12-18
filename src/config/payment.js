const PAYMENT_MODES = Object.freeze(["NORMAL", "INVALID_RESPONSE", "UNAVAILABLE", "TIMEOUT"]);

function readPaymentTimeout(env) {
  const raw = env.PAYMENT_TIMEOUT_MS ?? "3000";
  const value = Number(raw);
  if (!/^[1-9][0-9]*$/.test(raw) || value < 100 || value > 5000) {
    throw new Error("PAYMENT_TIMEOUT_MS debe ser un entero de 100 a 5000.");
  }
  return value;
}

module.exports = { PAYMENT_MODES, readPaymentTimeout };
