const crypto = require("node:crypto");
const jwt = require("jsonwebtoken");

class Auth0Service {
  constructor(config, fetchImplementation = fetch) {
    this.config = config;
    this.fetch = fetchImplementation;
    this.jwks = new Map();
    this.jwksExpiresAt = 0;
  }

  generateAuthorizationUrl() {
    const state = crypto.randomBytes(32).toString("base64url");
    const nonce = crypto.randomBytes(32).toString("base64url");
    const codeVerifier = crypto.randomBytes(32).toString("base64url");
    const codeChallenge = crypto.createHash("sha256").update(codeVerifier).digest("base64url");
    const url = new URL(this.config.authorizationUrl);
    url.search = new URLSearchParams({ response_type: "code", response_mode: "query", client_id: this.config.clientId,
      redirect_uri: this.config.redirectUri, scope: [...this.config.scopes, "write:chinook", "read:audit"].join(" "),
      audience: this.config.audience, state, nonce, code_challenge: codeChallenge, code_challenge_method: "S256" }).toString();
    return { authorizationUrl: url.toString(), state, nonce, codeVerifier };
  }

  async authenticate(code, flow = {}) {
    const response = await this.fetch(this.config.tokenUrl, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ grant_type: "authorization_code", client_id: this.config.clientId, client_secret: this.config.clientSecret,
        code, redirect_uri: this.config.redirectUri, code_verifier: flow.codeVerifier, audience: this.config.audience }),
      signal: AbortSignal.timeout(this.config.timeoutMs || 5000),
    });
    if (!response.ok) throw new Error("Auth0 rejected the authorization code.");
    const tokens = await response.json();
    if (typeof tokens.access_token !== "string" || typeof tokens.id_token !== "string") throw new Error("Auth0 did not return required tokens.");
    const idClaims = await this.verifyToken(tokens.id_token, { audience: this.config.clientId, nonce: flow.nonce });
    if (typeof idClaims.sub !== "string" || !idClaims.sub) throw new Error("Auth0 ID token subject is missing.");
    const profileResponse = await this.fetch(this.config.userInfoUrl, { headers: { Authorization: `Bearer ${tokens.access_token}` }, signal: AbortSignal.timeout(this.config.timeoutMs || 5000) });
    if (!profileResponse.ok) throw new Error("Auth0 user profile request failed.");
    const profile = await profileResponse.json();
    if (profile.sub !== idClaims.sub) throw new Error("Auth0 profile subject does not match the verified ID token.");
    const accessClaims = await this.verifyToken(tokens.access_token, { audience: this.config.audience });
    return {
      provider: "auth0", providerId: idClaims.sub, subject: idClaims.sub,
      name: profile.name || profile.nickname || null, email: profile.email || null,
      picture: profile.picture || null, emailVerified: profile.email_verified === true,
      permissions: Array.isArray(accessClaims.permissions) ? accessClaims.permissions : [],
      accessToken: tokens.access_token,
      claims: { iss: accessClaims.iss, aud: accessClaims.aud, iat: accessClaims.iat, exp: accessClaims.exp, scope: accessClaims.scope || "", permissions: Array.isArray(accessClaims.permissions) ? accessClaims.permissions : [] },
    };
  }

  async verifyAccessToken(token) {
    const claims = await this.verifyToken(token, { audience: this.config.audience });
    if (typeof claims.sub !== "string" || !claims.sub) throw new Error("Auth0 access token subject is missing.");
    if (claims.iss !== this.config.issuer) throw new Error("Auth0 access token issuer is invalid.");
    return claims;
  }

  async verifyToken(token, { audience, nonce } = {}) {
    if (!this.config.issuer || !audience) throw new Error("Auth0 verification is not configured.");
    const decoded = jwt.decode(token, { complete: true });
    if (!decoded || decoded.header.alg !== "RS256" || typeof decoded.header.kid !== "string") throw new Error("JWT algorithm or key identifier is invalid.");
    const key = await this.getSigningKey(decoded.header.kid);
    const claims = jwt.verify(token, key, { algorithms: ["RS256"], issuer: this.config.issuer, audience });
    const now = Math.floor(Date.now() / 1000);
    if (typeof claims.sub !== "string" || !claims.sub || !Number.isInteger(claims.iat) || claims.iat > now + 5 || !Number.isInteger(claims.exp) || claims.exp <= claims.iat) throw new Error("JWT required claims are missing.");
    if (nonce !== undefined && claims.nonce !== nonce) throw new Error("Auth0 nonce validation failed.");
    Object.defineProperty(claims, "header", { value: decoded.header, enumerable: false });
    return claims;
  }

  async getSigningKey(kid, force = false) {
    if (!force && Date.now() < this.jwksExpiresAt && this.jwks.has(kid)) return this.jwks.get(kid);
    const response = await this.fetch(this.config.jwksUri, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(this.config.timeoutMs || 5000) });
    if (!response.ok) throw new Error("Auth0 JWKS endpoint is unavailable.");
    const data = await response.json();
    if (!Array.isArray(data.keys)) throw new Error("Auth0 JWKS response is invalid.");
    const keys = new Map();
    for (const item of data.keys) {
      if (item.kty === "RSA" && item.use === "sig" && item.alg === "RS256" && typeof item.kid === "string") {
        keys.set(item.kid, crypto.createPublicKey({ key: item, format: "jwk" }));
      }
    }
    this.jwks = keys;
    this.jwksExpiresAt = Date.now() + 5 * 60 * 1000;
    const selected = this.jwks.get(kid);
    if (!selected) throw new Error("Auth0 signing key was not found.");
    return selected;
  }
}

module.exports = { Auth0Service };
