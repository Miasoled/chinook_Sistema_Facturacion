const { performance } = require("node:perf_hooks");
const { DomainError } = require("../domain/errors");
const { log, errorFields } = require("./logger");

async function trackPayment(dependencyOperation, work) {
  const start = performance.now();
  let externalStatus;
  const timing = () => ({ dependencyOperation, externalStatus, durationMs: Math.round(performance.now() - start) });
  log("debug", "dependency.payment.start", { dependencyOperation });
  try {
    const result = await work(status => { externalStatus = status; });
    log("info", "dependency.payment.success", timing());
    return result;
  } catch (error) {
    const known = error instanceof DomainError;
    const code = known ? error.code : "INTERNAL_SERVER_ERROR";
    const status = known ? error.statusCode : 500;
    const reason = status === 502 ? "invalid_response" : status === 503 ? "unavailable" : status === 504 ? "timeout" : "unexpected";
    log("error", "dependency.payment.failure", { ...timing(), ...errorFields(error), status, code, reason });
    throw error;
  }
}

module.exports = { trackPayment };
