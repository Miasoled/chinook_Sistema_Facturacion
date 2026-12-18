const defaults = {
  API_IP: [600, 60000],
  API: [120, 60000],
  LOGIN_BURST: [30, 60000],
  LOGIN_IP: [5, 900000],
  LOGIN_ACCOUNT: [5, 900000],
  WRITE: [30, 60000],
  LAB: [10, 60000],
};

function positiveInteger(env, name, fallback, min, max) {
  const raw = env[name];
  if (raw === undefined) return fallback;
  if (!/^[1-9][0-9]*$/.test(raw) || Number(raw) < min || Number(raw) > max) {
    throw new Error(`Configuración inválida: ${name} debe ser un entero decimal entre ${min} y ${max}.`);
  }
  return Number(raw);
}

function readRateLimits(env) {
  return Object.fromEntries(Object.entries(defaults).map(([name, [limit, windowMs]]) => [
    name,
    {
      limit: positiveInteger(env, `RATE_LIMIT_${name}_MAX`, limit, 1, 10000),
      windowMs: positiveInteger(env, `RATE_LIMIT_${name}_WINDOW_MS`, windowMs, 1000, 3600000),
    },
  ]));
}

module.exports = { readRateLimits };
