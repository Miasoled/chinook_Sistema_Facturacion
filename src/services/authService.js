const { UnauthorizedError, ForbiddenError } = require("../domain/errors");
const { ADMIN, CONSULTOR } = require("../domain/userRoles");
const { setLogContext } = require("../infrastructure/logger");
const { randomBytes, createHash } = require("node:crypto");
const jwt = require("jsonwebtoken");

function identity(user) {
  if (user?.active !== true || ![ADMIN, CONSULTOR].includes(user.role)) return null;
  return Object.freeze({ id: user.id, username: user.username, role: user.role });
}

class AuthService {
  constructor({ users, passwords, tokens, externalAuth0, allowedSubjects = new Set() }) {
    this.users = users;
    this.passwords = passwords;
    this.tokens = tokens;
    this.externalAuth0 = externalAuth0;
    this.allowedSubjects = allowedSubjects;
  }

  async login(username, password) {
    const stored = await this.users.findByUsername(username);
    const valid = await this.passwords.verifyPassword(password, stored?.hash);
    const user = identity(stored);
    if (!valid || !user) {
      setLogContext({ reason: stored?.active === false ? "inactive_user" : "credentials_rejected" });
      throw new UnauthorizedError("Las credenciales no son válidas.");
    }
    return { token: this.tokens.issue(user.id), user };
  }

  async authenticate(token) {
    const claims = this.tokens.claims ? this.tokens.claims(token, reason => setLogContext({ reason })) : null;
    const subject = claims ? Number(claims.sub) : this.tokens.subject?.(token, reason => setLogContext({ reason }));
    if (subject) {
      if (claims && this.users.isTokenRevoked && await this.users.isTokenRevoked(claims.jti)) {
        setLogContext({ reason: "revoked_token" });
        throw new UnauthorizedError("Authentication credential is no longer valid.");
      }
      const stored = await this.users.findById(subject);
      const user = identity(stored);
      if (stored && !user) setLogContext({ reason: stored.active === false ? "inactive_user" : "unknown_user" });
      if (user) return addAuthContext(user, claims?.provider || "local", claims,
        claims?.provider === "auth0" && Array.isArray(claims.permissions) ? claims.permissions : []);
    }

    const decoded = typeof token === "string" ? jwt.decode(token, { complete: true }) : null;
    if (this.externalAuth0 && decoded?.header?.alg === "RS256" && typeof decoded.header.kid === "string") {
      try {
        const claims = await this.externalAuth0.verifyAccessToken(token);
        if (!this.allowedSubjects.has(`auth0:${claims.sub}`)) throw new UnauthorizedError();
        const tokenId = claims.jti || tokenDigest(token);
        if (this.users.isTokenRevoked && await this.users.isTokenRevoked(tokenId)) throw new UnauthorizedError();
        const stored = await this.users.findByExternalIdentity("auth0", claims.sub);
        const user = identity(stored);
        if (user) return addAuthContext(user, "auth0", claims, Array.isArray(claims.permissions) ? claims.permissions : []);
      } catch (error) {
        if (error instanceof UnauthorizedError) throw error;
      }
    }
    throw new UnauthorizedError("A valid authentication credential is required.");
  }

  async loginExternal(profile) {
    const provider = profile?.provider;
    const subject = profile?.providerId || profile?.subject;
    if (!provider || typeof subject !== "string" || !this.allowedSubjects.has(`${provider}:${subject}`)) {
      setLogContext({ reason: "external_identity_not_enrolled" });
      throw new ForbiddenError("This external identity has not been enrolled by an administrator.");
    }
    if (provider === "auth0" && !profile.permissions?.includes("read:chinook")) {
      throw new ForbiddenError("The Auth0 identity is missing the read:chinook permission.");
    }
    let stored = await this.users.findByExternalIdentity(provider, subject);
    if (!stored) {
      const passwordHash = await this.passwords.hashPassword(randomBytes(48).toString("base64url"));
      stored = await this.users.createExternalIdentity({ provider, subject, name: profile.name, email: profile.email, picture: profile.picture, passwordHash });
    }
    const user = identity(stored);
    if (!user) throw new UnauthorizedError("The external identity is linked to an inactive account.");
    return { token: this.tokens.issue(user.id, { provider, permissions: provider === "auth0" ? profile.permissions : [] }), user, profile: {
      provider, name: stored.name || profile.name || null,
      email: stored.email || profile.email || null, picture: stored.picture || profile.picture || null,
    } };
  }

  async revoke(token) {
    if (!token) return;
    const claims = this.tokens.claims?.(token);
    if (claims && this.users.revokeToken) await this.users.revokeToken(claims.jti, claims.exp);
    else if (this.externalAuth0 && jwt.decode(token, { complete: true })?.header?.alg === "RS256") {
      const externalClaims = await this.externalAuth0.verifyAccessToken(token).catch(() => null);
      if (externalClaims && this.users.revokeToken) {
        await this.users.revokeToken(externalClaims.jti || tokenDigest(token), externalClaims.exp);
      }
    }
  }

  async sessionInfo(user) {
    const external = this.users.findExternalForUser ? await this.users.findExternalForUser(user.id) : null;
    const claims = user.tokenClaims || {};
    return {
      user,
      provider: external?.provider || user.authProvider || "local",
      profile: external ? { name: external.name, email: external.email, picture: external.picture } : null,
      security: {
        tokenType: user.authProvider === "auth0" && claims.iss === this.externalAuth0?.config.issuer ? "Auth0 API Access Token" : "Application JWT",
        algorithm: claims.header?.alg || "HS256",
        issuer: claims.iss || null,
        audience: claims.aud || null,
        subject: claims.sub || String(user.id),
        issuedAt: claims.iat || null,
        expiresAt: claims.exp || null,
        permissions: user.permissions || [],
        signatureVerified: true,
        header: claims.header ? { alg: claims.header.alg, typ: claims.header.typ || "JWT", kid: claims.header.kid } : null,
        payload: Object.fromEntries(["iss", "aud", "sub", "iat", "exp", "jti", "scope", "permissions"].filter(key => claims[key] !== undefined).map(key => [key, claims[key]])),
      },
    };
  }
}

function tokenDigest(token) {
  return createHash("sha256").update(token).digest("hex");
}

function addAuthContext(user, provider, claims, permissions) {
  const result = { ...user };
  Object.defineProperties(result, {
    authProvider: { value: provider, enumerable: false },
    permissions: { value: permissions, enumerable: false },
    tokenClaims: { value: claims, enumerable: false },
  });
  return Object.freeze(result);
}

module.exports = { AuthService };
