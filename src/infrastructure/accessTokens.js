const jwt = require("jsonwebtoken");
const { randomUUID } = require("node:crypto");

function createAccessTokens(env) {
  const encoded = env.JWT_SECRET ?? "";
  const secret = Buffer.from(encoded, "base64");
  if (secret.length < 32 || secret.toString("base64") !== encoded) {
    throw new Error("JWT_SECRET debe contener al menos 32 bytes aleatorios codificados en Base64.");
  }
  const expiresIn = Number(env.JWT_TTL_SECONDS ?? 900);
  if (!Number.isInteger(expiresIn) || expiresIn < 1 || expiresIn > 3600) {
    throw new Error("JWT_TTL_SECONDS debe ser un entero entre 1 y 3600.");
  }
  const issuer = env.JWT_ISSUER ?? "chinook-facturacion";
  const audience = env.JWT_AUDIENCE ?? "chinook-api";
  if (!issuer.trim() || !audience.trim()) throw new Error("JWT_ISSUER y JWT_AUDIENCE requieren valores válidos.");

  return {
    issue(userId, { provider, permissions } = {}) {
      const claims = {};
      if (["google", "github", "auth0"].includes(provider)) claims.provider = provider;
      if (provider === "auth0" && Array.isArray(permissions)) claims.permissions = permissions.filter(value => ["read:chinook", "write:chinook", "read:audit"].includes(value));
      return jwt.sign(claims, secret, {
        algorithm: "HS256", issuer, audience, expiresIn, subject: String(userId), jwtid: randomUUID(),
      });
    },
    claims(token, onReject = () => {}) {
      let claims;
      try {
        const verified = jwt.verify(token, secret, { algorithms: ["HS256"], issuer, audience, maxAge: expiresIn, complete: true });
        claims = verified.payload;
        Object.defineProperty(claims, "header", { value: verified.header, enumerable: false });
      } catch (error) {
        if (error instanceof jwt.JsonWebTokenError) {
          onReject(error instanceof jwt.TokenExpiredError ? "expired_token" : "invalid_token");
          return null;
        }
        throw error;
      }
      const now = Math.floor(Date.now() / 1000);
      if (!Number.isInteger(claims?.iat) || claims.iat > now + 5 || !Number.isInteger(claims?.exp) || claims.exp <= claims.iat || claims.exp - claims.iat > expiresIn + 5 || typeof claims.jti !== "string" ||
          !/^[A-Za-z0-9_-]{1,128}$/.test(claims.jti) || typeof claims.sub !== "string" || !/^[1-9][0-9]{0,9}$/.test(claims.sub)) {
        onReject("invalid_token");
        return null;
      }
      const id = Number(claims.sub);
      if (id > 2147483647) { onReject("invalid_token"); return null; }
      return claims;
    },
    subject(token, onReject = () => {}) {
      const claims = this.claims(token, onReject);
      return claims ? Number(claims.sub) : null;
    },
  };
}

module.exports = { createAccessTokens };
