const { createHash } = require("node:crypto");
const { performance } = require("node:perf_hooks");
const { rateLimit, ipKeyGenerator } = require("express-rate-limit");
const { TooManyRequestsError } = require("../domain/errors");
const { USERNAME_PATTERN } = require("../domain/userRoles");
const { setLogContext } = require("../infrastructure/logger");

const publicMessage = "Se ha superado el límite de solicitudes. Inténtelo nuevamente más tarde.";
const ip = req => ipKeyGenerator(req.ip ?? req.socket.remoteAddress ?? "desconocida", 56);
const user = req => req.user?.id === undefined ? ip(req) : `user:${req.user.id}`;

function headers(res, name, config, remaining, milliseconds) {
  const seconds = Math.max(0, Math.ceil(milliseconds / 1000));
  res.append("RateLimit-Policy", `"${name}";q=${config.limit};w=${Math.ceil(config.windowMs / 1000)}`);
  res.append("RateLimit", `"${name}";r=${remaining};t=${seconds}`);
  return seconds;
}

// Cada entrada conserva su generación, incluso si una solicitud termina
// después de que la ventana se haya reemplazado.
function failureWindows(config) {
  const entries = new Map();
  const capacity = 10000;
  return function current(key, now) {
    for (const [storedKey, entry] of entries) {
      if (entry.until > now) break;
      entries.delete(storedKey);
    }
    const existing = entries.get(key);
    if (existing) return existing;
    if (entries.size >= capacity) {
      return { hits: config.limit, until: entries.values().next().value.until };
    }
    const entry = { hits: 0, until: now + config.windowMs };
    entries.set(key, entry);
    return entry;
  };
}

function createRateLimits(config) {
  function reject(req, res, next, name, milliseconds) {
    const retryAfter = Math.max(1, Math.ceil(milliseconds / 1000));
    setLogContext({ policy: name, retryAfter });
    res.setHeader("Retry-After", String(retryAfter));
    next(new TooManyRequestsError(publicMessage));
  }

  function quota(name, settings, keyGenerator) {
    // El middleware cuenta y expira las ventanas. Las cabeceras se componen
    // aquí para omitir identificadores de partición y distinguir cada política.
    const middleware = rateLimit({
      ...settings,
      keyGenerator,
      legacyHeaders: false,
      standardHeaders: false,
      validate: { xForwardedForHeader: false }, // trust proxy permanece desactivado.
      handler(req, res, next) {
        const wait = Math.max(1, req.rateLimit.resetTime.getTime() - Date.now());
        headers(res, name, settings, 0, wait);
        reject(req, res, next, name, wait);
      },
    });
    return (req, res, next) => middleware(req, res, error => {
      if (error) return next(error);
      const { remaining, resetTime } = req.rateLimit;
      headers(res, name, settings, remaining, resetTime.getTime() - Date.now());
      return next();
    });
  }

  const loginIp = failureWindows(config.LOGIN_IP);
  const loginAccount = failureWindows(config.LOGIN_ACCOUNT);

  function loginFailures(req, res, next) {
    const now = performance.now();
    const username = typeof req.body?.username === "string" ? req.body.username.trim().toLowerCase() : "";
    const policies = [[loginIp(ip(req), now), config.LOGIN_IP, "login-ip"]];
    if (USERNAME_PATTERN.test(username)) {
      const key = createHash("sha256").update(username).digest("base64url");
      policies.push([loginAccount(key, now), config.LOGIN_ACCOUNT, "login-account"]);
    }
    // La comprobación y la reserva no ceden el control entre ambas cuotas.
    let blocked;
    for (const policy of policies) {
      const [entry, settings] = policy;
      if (entry.hits >= settings.limit && (!blocked || entry.until > blocked[0].until)) blocked = policy;
    }
    if (blocked) {
      const [entry, settings, name] = blocked;
      headers(res, "login", settings, 0, entry.until - now);
      return reject(req, res, next, name, entry.until - now);
    }
    for (const [entry] of policies) entry.hits++;
    res.once("finish", () => {
      if (res.statusCode !== 401) {
        for (const [entry] of policies) entry.hits--;
      }
    });
    return next();
  }

  return {
    early: quota("api-ip", config.API_IP, ip),
    api: quota("api", config.API, user),
    loginBurst: quota("login-burst", config.LOGIN_BURST, () => "global"),
    loginFailures,
    write: quota("write", config.WRITE, user),
    lab: quota("lab", config.LAB, user),
  };
}

module.exports = { createRateLimits };
