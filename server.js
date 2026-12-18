require("dotenv").config({ quiet: true });

const express = require("express");
const path = require("node:path");

const { pool, verificarConexion } = require("./src/db");
const { postgresFailure } = require("./src/infrastructure/postgres/postgresErrorMapper");
const { identifyRequest, routeNotFound, handleError } = require("./src/controllers/httpErrors");
const { authenticate, authorize } = require("./src/controllers/accessControl");
const { createAuthController } = require("./src/controllers/authController");
const { ADMIN, CONSULTOR } = require("./src/domain/userRoles");
const { readRateLimits } = require("./src/config/rateLimits");
const { createRateLimits } = require("./src/controllers/rateLimits");
const { createLogger, setProcessLogger, setLogContext, log, errorFields } = require("./src/infrastructure/logger");
const { createTechnicalLogsController } = require("./src/controllers/technicalLogsController");
const { createOAuthController } = require("./src/controllers/oauthController");
const { createOAuthConfig } = require("./src/config/oauth");
const { GoogleAuthService } = require("./src/services/googleAuthService");
const { GitHubAuthService } = require("./src/services/githubAuthService");
const { Auth0Service } = require("./src/services/auth0Service");

const {
  customerController: listarClientes,
  trackController: listarCanciones,
  invoiceController: {
    listarFacturas, obtenerDetalleFactura, registrarFactura,
    actualizarDetalleFactura, borrarFactura, pagarFactura,
  },
  paymentController: { obtenerEstado, configurarProveedor, sondearProveedor },
  auditController: listarAuditoria,
  architectureController: consultarSolid,
  createAuthService,
  verificationController: {
    verificarAtomicidad, verificarConsistencia, verificarAislamiento, verificarCobroConcurrente,
  },
} = require("./src/container");

function createApp({
  auth = createAuthService(process.env),
  verificationEnabled = process.env.ENABLE_VERIFICATIONS === "true",
  errorLabEnabled = process.env.ENABLE_ERROR_LAB === "true",
  rateLimitEnv = process.env,
  logger = createLogger(process.env),
  oauthConfig = createOAuthConfig(process.env),
  oauthProviders,
} = {}) {
  const errorLab = verificationEnabled && errorLabEnabled;
  const app = express();
  const api = express.Router();
  const parseJson = express.json({ limit: "32kb" });
  const checkToken = authenticate(auth);
  const limits = createRateLimits(readRateLimits(rateLimitEnv));
  const commercial = [limits.early, checkToken, authorize(ADMIN, CONSULTOR), limits.api];
  const admin = [limits.early, checkToken, authorize(ADMIN), limits.api];
  const adminWrite = [...admin, limits.write, parseJson];
  const adminLab = [...admin, limits.lab, parseJson];
  const session = createAuthController(auth);
  const providers = oauthProviders || {
    google: new GoogleAuthService(oauthConfig.google),
    github: new GitHubAuthService({ ...oauthConfig.github, timeoutMs: oauthConfig.timeoutMs }),
    auth0: new Auth0Service({ ...oauthConfig.auth0, timeoutMs: oauthConfig.timeoutMs }),
  };
  const identity = createOAuthController({ auth, config: oauthConfig, providers, sessionTtlSeconds: Number(process.env.JWT_TTL_SECONDS || 900) });
  const register = (method, route, operation, ...handlers) => {
    api[method](route, (req, res, next) => {
      setLogContext({ route: "/api" + route, operation });
      next();
    }, ...handlers);
  };
  const registerIdentity = (method, route, operation, ...handlers) => {
    app[method](route, (req, res, next) => {
      setLogContext({ route, operation });
      res.setHeader("Cache-Control", "no-store");
      next();
    }, ...handlers);
  };

  app.locals.technicalLogger = logger;
  app.disable("x-powered-by");
  app.set("trust proxy", false);
  app.use(identifyRequest);
  api.use((req, res, next) => {
    setLogContext({ route: "/api/*", operation: "http.unmatched" });
    res.setHeader("Cache-Control", "no-store");
    next();
  });

  register("get", "/health", "system.health", (req, res) => res.json({ estado: "ok", aplicacion: "Chinook Facturación" }));
  register("get", "/ready", "system.readiness", limits.early, async (req, res) => {
    await pool.query("SELECT 1");
    res.json({ estado: "ok" });
  });
  register("post", "/auth/login", "auth.login", limits.loginBurst, parseJson, limits.loginFailures, session.login);
  register("get", "/auth/me", "auth.me", commercial, session.me);
  register("post", "/auth/logout", "auth.logout", limits.early, checkToken, limits.api, session.logout);

  registerIdentity("get", "/identity/providers", "identity.providers", limits.early, limits.api, identity.providers);
  registerIdentity("get", "/identity/me", "identity.me", limits.early, checkToken, authorize(ADMIN, CONSULTOR), limits.api, identity.me);
  registerIdentity("post", "/identity/logout", "identity.logout", limits.early, checkToken, limits.api, identity.logout);
  registerIdentity("get", "/identity/:provider", "identity.start", limits.early, limits.api, identity.start);
  registerIdentity("get", "/identity/:provider/callback", "identity.callback", limits.early, limits.api, identity.callback);

  register("get", "/clientes", "catalog.customers", commercial, listarClientes);
  register("get", "/canciones", "catalog.tracks", commercial, listarCanciones);
  register("get", "/facturas", "invoice.list", commercial, listarFacturas);
  register("get", "/facturas/:id", "invoice.detail", commercial, obtenerDetalleFactura);
  register("post", "/facturas", "invoice.create", adminWrite, registrarFactura);
  register("put", "/facturas/:id", "invoice.edit", adminWrite, actualizarDetalleFactura);
  register("delete", "/facturas/:id", "invoice.delete", adminWrite, borrarFactura);
  register("post", "/facturas/:id/pago", "invoice.payment", adminWrite, pagarFactura);

  register("get", "/pagos/estado", "provider.status", admin, obtenerEstado);
  register("get", "/auditoria", "system.audit", admin, listarAuditoria);
  register("get", "/arquitectura/solid", "system.architecture", admin, consultarSolid);
  register("get", "/configuracion", "system.configuration", admin, (req, res) => res.json({
    verificacionesHabilitadas: verificationEnabled, gestionErroresHabilitada: errorLab, registrosTecnicosHabilitados: logger.enabled,
  }));
  if (logger.enabled) {
    register("get", "/registros-tecnicos", "system.technical_logs", admin, createTechnicalLogsController(logger));
  }

  if (verificationEnabled) {
    register("post", "/verificaciones/atomicidad", "lab.atomicity", adminLab, verificarAtomicidad);
    register("post", "/verificaciones/consistencia", "lab.consistency", adminLab, verificarConsistencia);
    register("post", "/verificaciones/aislamiento", "lab.isolation", adminLab, verificarAislamiento);
    register("post", "/verificaciones/cobro-concurrente", "lab.concurrent_payment", adminLab, verificarCobroConcurrente);
    register("post", "/verificaciones/proveedor", "provider.configure", adminLab, (req, res) => configurarProveedor(req, res, errorLab));
    if (errorLab) {
      register("post", "/verificaciones/proveedor/sondeo", "provider.probe", adminLab, sondearProveedor);
      register("post", "/verificaciones/error-inesperado", "lab.unexpected", adminLab, async () => {
        const incomplete = await Promise.resolve(undefined);
        return incomplete.total;
      });
    }
  }

  api.use(limits.early, routeNotFound);
  app.use("/api", api);
  app.use(express.static(path.join(__dirname, "public")));
  app.use(routeNotFound);
  app.use(handleError);
  return app;
}

async function iniciarServidor() {
  let app;
  try {
    app = createApp();
  } catch {
    log("fatal", "service.start_failure");
    process.exitCode = 1;
    return;
  }
  setProcessLogger(app.locals.technicalLogger);
  try {
    await verificarConexion();
  } catch (error) {
    if (postgresFailure(error)?.code !== "DATABASE_UNAVAILABLE") throw error;
  }

  const PORT = process.env.PORT || 3000;
  app.listen(PORT, "0.0.0.0", error => {
    if (error) {
      log("fatal", "service.start_failure", errorFields(error));
      process.exitCode = 1;
      return;
    }
    log("info", "service.started");
  });
}

if (require.main === module) {
  iniciarServidor().catch(error => {
    log("fatal", "service.start_failure", errorFields(error));
    process.exitCode = 1;
  });
}

module.exports = { createApp };
