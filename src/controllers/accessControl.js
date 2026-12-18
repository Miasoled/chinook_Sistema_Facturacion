const { UnauthorizedError, ForbiddenError } = require("../domain/errors");
const { setLogContext } = require("../infrastructure/logger");

function cookieMap(req) {
  const values = req.headersDistinct.cookie;
  if (!Array.isArray(values) || values.length !== 1) return {};
  return Object.fromEntries(values[0].split(";").map(value => value.trim().split(/=(.*)/s).slice(0, 2)).filter(pair => pair.length === 2));
}

function authenticate(auth) {
  return async (req, res, next) => {
    const header = req.get("Authorization");
    const match = req.headersDistinct.authorization?.length === 1 && header?.length <= 4096 && /^Bearer ([A-Za-z0-9_.-]+)$/i.exec(header);
    const cookies = cookieMap(req);
    const cookieToken = cookies.chinook_session;
    const token = header === undefined ? cookieToken : match?.[1];
    if (typeof token !== "string" || !token || token.length > 4096) {
      setLogContext({ reason: header === undefined ? "missing_token" : "invalid_token" });
      throw new UnauthorizedError("A valid authentication credential is required.");
    }
    if (!match && !["GET", "HEAD", "OPTIONS"].includes(req.method)) {
      const csrfHeader = req.headers["x-csrf-token"];
      if (typeof csrfHeader !== "string" || !cookies.chinook_csrf || csrfHeader !== cookies.chinook_csrf) {
        throw new ForbiddenError("CSRF validation failed.");
      }
    }
    req.authToken = token;
    req.authSource = match ? "bearer" : "cookie";
    req.user = await auth.authenticate(token);
    setLogContext({ userId: req.user.id, role: req.user.role });
    next();
  };
}

function authorize(...roles) {
  return (req, res, next) => {
    if (!req.user) throw new UnauthorizedError("A valid authentication credential is required.");
    if (!roles.includes(req.user.role)) {
      setLogContext({ reason: "insufficient_role" });
      throw new ForbiddenError("You do not have permission to perform this operation.");
    }
    if (req.user.authProvider === "auth0") {
      const required = req.path === "/auditoria" ? "read:audit" :
        (["POST", "PUT", "PATCH", "DELETE"].includes(req.method) ? "write:chinook" : "read:chinook");
      if (!req.user.permissions?.includes(required)) {
        setLogContext({ reason: "insufficient_permission" });
        throw new ForbiddenError("The Auth0 access token does not grant the required API permission.");
      }
    }
    next();
  };
}

module.exports = { authenticate, authorize, cookieMap };
