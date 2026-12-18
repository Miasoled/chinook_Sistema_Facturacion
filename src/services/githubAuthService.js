const crypto = require("node:crypto");

class GitHubAuthService {
  constructor(config, fetchImplementation = fetch) { this.config = config; this.fetch = fetchImplementation; }

  generateAuthorizationUrl() {
    const state = crypto.randomBytes(32).toString("base64url");
    const codeVerifier = crypto.randomBytes(32).toString("base64url");
    return { authorizationUrl: this.authorizationUrl(state, codeVerifier), state, codeVerifier };
  }

  authorizationUrl(state, codeVerifier) {
    if (typeof state !== "string" || typeof codeVerifier !== "string") throw new Error("GitHub OAuth state and PKCE verifier are required.");
    const codeChallenge = crypto.createHash("sha256").update(codeVerifier).digest("base64url");
    const url = new URL("https://github.com/login/oauth/authorize");
    url.search = new URLSearchParams({
      client_id: this.config.clientId, redirect_uri: this.config.redirectUri,
      scope: this.config.scopes.join(" "), state, code_challenge: codeChallenge, code_challenge_method: "S256",
    }).toString();
    return url.toString();
  }

  async authenticate(code, flow = {}) {
    if (!code || code.length > 2048) throw new Error("Invalid GitHub authorization code.");
    const tokenResponse = await this.fetch("https://github.com/login/oauth/access_token", {
      method: "POST", headers: { Accept: "application/json", "Content-Type": "application/json" },
      body: JSON.stringify({ code, client_id: this.config.clientId, client_secret: this.config.clientSecret, redirect_uri: this.config.redirectUri, code_verifier: flow.codeVerifier }),
      signal: AbortSignal.timeout(this.config.timeoutMs || 5000),
    });
    if (!tokenResponse.ok) throw new Error("GitHub rejected the authorization code.");
    const token = await tokenResponse.json();
    if (typeof token.access_token !== "string" || token.error) throw new Error("GitHub did not issue an access token.");
    const headers = { Authorization: `Bearer ${token.access_token}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" };
    const userResponse = await this.fetch("https://api.github.com/user", { headers, signal: AbortSignal.timeout(this.config.timeoutMs || 5000) });
    if (!userResponse.ok) throw new Error("GitHub profile request failed.");
    const user = await userResponse.json();
    if (!Number.isSafeInteger(user.id) || user.id < 1) throw new Error("GitHub profile has no valid stable identifier.");
    const emailResponse = await this.fetch("https://api.github.com/user/emails", { headers, signal: AbortSignal.timeout(this.config.timeoutMs || 5000) });
    let email = null;
    if (emailResponse.ok) {
      const emails = await emailResponse.json();
      if (Array.isArray(emails)) email = emails.find(item => item.primary === true && item.verified === true)?.email || null;
    }
    return { provider: "github", providerId: String(user.id), subject: String(user.id), name: user.name || user.login || null, email, picture: user.avatar_url || null, emailVerified: Boolean(email), permissions: [] };
  }
}

module.exports = { GitHubAuthService };
