const { OAuth2Client } = require("google-auth-library");
const crypto = require("node:crypto");

/**
 * Google OAuth 2.0 and OpenID Connect service.
 * Handles authorization, token exchange and identity verification.
 */

class GoogleAuthService {
  constructor(config, client) {
    this.config = config;

    this.client = client || new OAuth2Client(
      config.clientId,
      config.clientSecret,
      config.redirectUri,
    );
  }

  /**
   * Checks whether Google authentication is configured.
   */
  isConfigured() {
    return Boolean(
      this.config.clientId &&
      this.config.clientSecret &&
      this.config.redirectUri,
    );
  }

  /**
   * Generates a cryptographically secure random value.
   */
  generateRandomValue() {
    return crypto.randomBytes(32).toString("base64url");
  }

  /**
   * Generates the authorization URL using PKCE,
   * state and nonce parameters.
   */
  generateAuthorizationUrl() {
    if (!this.isConfigured()) {
      throw new Error("Google authentication is not configured.");
    }

    const state = this.generateRandomValue();
    const nonce = this.generateRandomValue();
    const codeVerifier = this.generateRandomValue();

    const codeChallenge = crypto
      .createHash("sha256")
      .update(codeVerifier)
      .digest("base64url");

    const authorizationUrl = new URL(
      this.client.generateAuthUrl({
        access_type: "online",
        scope: this.config.scopes,
        prompt: "select_account",
        state,
        code_challenge: codeChallenge,
        code_challenge_method: "S256",
      }),
    );

    authorizationUrl.searchParams.set("nonce", nonce);

    return {
      authorizationUrl: authorizationUrl.toString(),
      state,
      nonce,
      codeVerifier,
    };
  }

  /**
   * Exchanges the authorization code for Google tokens.
   */
  async exchangeAuthorizationCode(code, codeVerifier) {
    if (!code || !codeVerifier) {
      throw new Error("Missing authorization code or PKCE verifier.");
    }

    const { tokens } = await this.client.getToken({
      code,
      codeVerifier,
      redirect_uri: this.config.redirectUri,
    });

    if (!tokens.id_token || !tokens.access_token) {
      throw new Error("Google did not return the required tokens.");
    }

    return tokens;
  }

  /**
   * Verifies the ID token signature, audience,
   * issuer, expiration and nonce.
   */
  async verifyIdentityToken(idToken, expectedNonce) {
    if (!idToken || !expectedNonce) {
      throw new Error("Missing ID token or expected nonce.");
    }

    const ticket = await this.client.verifyIdToken({
      idToken,
      audience: this.config.clientId,
    });

    const payload = ticket.getPayload();

    if (!payload || !payload.sub) {
      throw new Error("Invalid Google identity.");
    }

    if (payload.nonce !== expectedNonce) {
      throw new Error("Invalid authentication nonce.");
    }

    if (payload.email_verified !== true) {
      throw new Error("Google email is not verified.");
    }

    return {
      provider: "google",
      providerId: payload.sub,
      name: payload.name || null,
      email: payload.email || null,
      picture: payload.picture || null,
      emailVerified: payload.email_verified,
    };
  }

  /**
   * Completes the Google authentication process.
   */
  async authenticate(code, flow) {
    if (!flow || !flow.codeVerifier || !flow.nonce) {
      throw new Error("Invalid authentication flow.");
    }

    const tokens = await this.exchangeAuthorizationCode(
      code,
      flow.codeVerifier,
    );

    const profile = await this.verifyIdentityToken(tokens.id_token, flow.nonce);

    return profile;
  }
}

module.exports = { GoogleAuthService };
