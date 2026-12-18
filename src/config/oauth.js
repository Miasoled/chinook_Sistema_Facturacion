const providers = ["google", "github", "auth0"];

function createOAuthConfig(env = process.env) {
  const appOrigin = env.APP_ORIGIN || "http://localhost:3000";
  const origin = new URL(appOrigin);
  if (!/^https?:$/.test(origin.protocol)) throw new Error("APP_ORIGIN must use HTTP or HTTPS.");
  const timeoutMs = Number(env.OAUTH_TIMEOUT_MS || 5000);
  if (!Number.isInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 30000) throw new Error("OAUTH_TIMEOUT_MS must be from 100 to 30000.");
  const domain = (env.AUTH0_DOMAIN || "").replace(/^https?:\/\//, "").replace(/\/$/, "");
  if (domain && !/^[A-Za-z0-9.-]+$/.test(domain)) throw new Error("AUTH0_DOMAIN is invalid.");
  const redirect = (key, name) => env[key] || new URL(`/identity/${name}/callback`, origin).toString();
  return Object.freeze({
    appOrigin: origin.origin,
    timeoutMs,
    cookieSecure: origin.protocol === "https:" || env.NODE_ENV === "production",
    stateTtlMs: 10 * 60 * 1000,
    allowedSubjects: new Set((env.IDENTITY_SUBJECTS || "").split(",").map(value => value.trim()).filter(Boolean)),
    google: Object.freeze({ clientId: env.GOOGLE_CLIENT_ID || "", clientSecret: env.GOOGLE_CLIENT_SECRET || "", redirectUri: redirect("GOOGLE_REDIRECT_URI", "google"), scopes: ["openid", "profile", "email"] }),
    github: Object.freeze({ clientId: env.GITHUB_CLIENT_ID || "", clientSecret: env.GITHUB_CLIENT_SECRET || "", redirectUri: redirect("GITHUB_REDIRECT_URI", "github"), scopes: ["read:user", "user:email"] }),
    auth0: Object.freeze({
      domain, clientId: env.AUTH0_CLIENT_ID || "", clientSecret: env.AUTH0_CLIENT_SECRET || "", audience: env.AUTH0_AUDIENCE || "",
      issuer: domain ? `https://${domain}/` : "", authorizationUrl: domain ? `https://${domain}/authorize` : "",
      tokenUrl: domain ? `https://${domain}/oauth/token` : "", userInfoUrl: domain ? `https://${domain}/userinfo` : "",
      jwksUri: domain ? `https://${domain}/.well-known/jwks.json` : "", redirectUri: redirect("AUTH0_REDIRECT_URI", "auth0"), scopes: ["openid", "profile", "email", "read:chinook"],
    }),
  });
}

function isProviderConfigured(provider, config) {
  const item = config?.[provider];
  if (!item?.clientId || !item.clientSecret || !item.redirectUri) return false;
  return provider !== "auth0" || Boolean(item.domain && item.audience);
}

module.exports = { createOAuthConfig, isProviderConfigured, PROVIDERS: providers };
