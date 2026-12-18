const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const jwt = require("jsonwebtoken");
const { test } = require("node:test");
const { once } = require("node:events");
const { createOAuthConfig, isProviderConfigured } = require("../src/config/oauth");
const { GoogleAuthService } = require("../src/services/googleAuthService");
const { GitHubAuthService } = require("../src/services/githubAuthService");
const { Auth0Service } = require("../src/services/auth0Service");
const { createOAuthController } = require("../src/controllers/oauthController");
const { createAccessTokens } = require("../src/infrastructure/accessTokens");
const { AuthService } = require("../src/services/authService");
const { createApp } = require("../server");
const { authorize } = require("../src/controllers/accessControl");

function response(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

test("optional providers stay inactive without credentials and use configured callback paths", () => {
  const config = createOAuthConfig({ APP_ORIGIN: "http://localhost:3000" });
  assert.equal(isProviderConfigured("google", config), false);
  assert.equal(isProviderConfigured("github", config), false);
  assert.equal(isProviderConfigured("auth0", config), false);
  assert.equal(config.google.redirectUri, "http://localhost:3000/identity/google/callback");
  assert.equal(config.github.redirectUri, "http://localhost:3000/identity/github/callback");
  assert.equal(config.auth0.redirectUri, "http://localhost:3000/identity/auth0/callback");
});

test("Google authorization creates PKCE, state and nonce; verifies ID token and profile", async () => {
  let exchange;
  let expectedNonce;
  const client = {
    generateAuthUrl(options) { expectedNonce = options.state; return `https://accounts.google.com/auth?${new URLSearchParams(options)}`; },
    async getToken(value) { exchange = value; return { tokens: { id_token: "id-token", access_token: "provider-token" } }; },
    async verifyIdToken() { return { getPayload: () => ({ sub: "google-subject", name: "Alex Example", email: "alex@example.test", picture: "https://img.example.test/a.png", email_verified: true, nonce: nonceValue }) }; },
  };
  const config = createOAuthConfig({ APP_ORIGIN: "http://localhost:3000", GOOGLE_CLIENT_ID: "client", GOOGLE_CLIENT_SECRET: "secret" });
  const service = new GoogleAuthService(config.google, client);
  const flow = service.generateAuthorizationUrl();
  const url = new URL(flow.authorizationUrl);
  assert.equal(url.searchParams.get("code_challenge_method"), "S256");
  assert.ok(url.searchParams.get("code_challenge"));
  assert.ok(url.searchParams.get("state"));
  const nonceValue = url.searchParams.get("nonce");
  assert.ok(nonceValue);
  const profile = await service.authenticate("one-time-code", flow);
  assert.equal(exchange.code, "one-time-code");
  assert.equal(exchange.codeVerifier, flow.codeVerifier);
  assert.equal(profile.providerId, "google-subject");
  assert.equal(profile.emailVerified, true);
  assert.equal(profile.picture, "https://img.example.test/a.png");
  assert.notEqual(expectedNonce, nonceValue);
});

test("Google rejects an ID token with a mismatched nonce", async () => {
  const client = {
    async verifyIdToken() { return { getPayload: () => ({ sub: "google-subject", email_verified: true, nonce: "wrong" }) }; },
  };
  const config = createOAuthConfig({ GOOGLE_CLIENT_ID: "client", GOOGLE_CLIENT_SECRET: "secret" });
  const service = new GoogleAuthService(config.google, client);
  await assert.rejects(service.verifyIdentityToken("id-token", "expected"), /nonce/i);
});

test("GitHub uses state and PKCE, exchanges the code and accepts private email profiles", async () => {
  const calls = [];
  const fetcher = async (url, options) => {
    calls.push({ url: String(url), options });
    if (String(url).includes("access_token")) return response({ access_token: "github-secret-token" });
    if (String(url).endsWith("/user")) return response({ id: 8123, login: "alex", name: "Alex Example", email: null, avatar_url: "https://avatars.example.test/a.png" });
    return response([], 403);
  };
  const config = createOAuthConfig({ GITHUB_CLIENT_ID: "client", GITHUB_CLIENT_SECRET: "secret" });
  const service = new GitHubAuthService({ ...config.github, timeoutMs: 1000 }, fetcher);
  const flow = service.generateAuthorizationUrl();
  const url = new URL(flow.authorizationUrl);
  assert.ok(url.searchParams.get("state"));
  assert.equal(url.searchParams.get("code_challenge_method"), "S256");
  assert.equal(url.searchParams.get("scope"), "read:user user:email");
  const profile = await service.authenticate("code", flow);
  assert.equal(profile.providerId, "8123");
  assert.equal(profile.email, null);
  assert.equal(profile.emailVerified, false);
  assert.equal(calls.length, 3);
  assert.match(calls[0].options.body, new RegExp(flow.codeVerifier));
  assert.ok(calls[1].options.headers.Authorization.includes("github-secret-token"));
  assert.equal(JSON.stringify(profile).includes("github-secret-token"), false);
});

function generateSigningKey(kid) {
  const pair = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  return { ...pair, jwk: { ...pair.publicKey.export({ format: "jwk" }), kid, use: "sig", alg: "RS256" } };
}

function signedToken(key, claims, { audience = "https://chinook-api", issuer = "https://tenant.example.test/", expiresIn = 300, subject = "auth0|user" } = {}) {
  return jwt.sign(claims, key.privateKey, { algorithm: "RS256", issuer, audience, expiresIn, subject, jwtid: crypto.randomUUID(), header: { kid: key.jwk.kid } });
}

test("Auth0 validates RS256 access tokens, claims and cached JWKS keys", async () => {
  const key = generateSigningKey("key-one");
  let jwksCalls = 0;
  const config = { domain: "tenant.example.test", issuer: "https://tenant.example.test/", audience: "https://chinook-api", jwksUri: "https://tenant.example.test/.well-known/jwks.json", timeoutMs: 1000 };
  const service = new Auth0Service(config, async () => { jwksCalls += 1; return response({ keys: [key.jwk] }); });
  const token = signedToken(key, { permissions: ["read:chinook"] });
  const verified = await service.verifyAccessToken(token);
  assert.equal(verified.sub, "auth0|user");
  assert.deepEqual(verified.permissions, ["read:chinook"]);
  await service.verifyAccessToken(token);
  assert.equal(jwksCalls, 1);
  await assert.rejects(service.verifyAccessToken(signedToken(key, {}, { issuer: "https://attacker.example/" })), /issuer/i);
  await assert.rejects(service.verifyAccessToken(signedToken(key, {}, { audience: "wrong-api" })), /audience/i);
  await assert.rejects(service.verifyAccessToken(signedToken(key, {}, { expiresIn: -1 })), /expired/i);
  const idToken = signedToken(key, { nonce: "nonce" }, { audience: "auth0-client" });
  await assert.rejects(service.verifyAccessToken(idToken), /audience/i);
  const otherKey = generateSigningKey("key-one");
  await assert.rejects(service.verifyAccessToken(signedToken(otherKey, {})), /signature/i);
});

test("Auth0 refreshes JWKS for a rotated key and checks OpenID nonce", async () => {
  const first = generateSigningKey("old-key");
  const next = generateSigningKey("new-key");
  let current = [first.jwk];
  let calls = 0;
  const config = { domain: "tenant.example.test", issuer: "https://tenant.example.test/", audience: "https://chinook-api", clientId: "auth0-client", jwksUri: "https://tenant.example.test/.well-known/jwks.json", timeoutMs: 1000 };
  const service = new Auth0Service(config, async () => { calls += 1; return response({ keys: current }); });
  await service.verifyAccessToken(signedToken(first, {}));
  current = [next.jwk];
  assert.equal((await service.verifyAccessToken(signedToken(next, {}))).sub, "auth0|user");
  assert.equal(calls, 2);
  const idToken = signedToken(next, { nonce: "actual" }, { audience: "auth0-client" });
  await assert.rejects(service.verifyToken(idToken, { audience: config.clientId, nonce: "expected" }), /nonce/i);
});

test("OAuth callback is one-time, rejects state reuse and sets HttpOnly application session cookies", async () => {
  const config = createOAuthConfig({ APP_ORIGIN: "http://localhost:3000", GOOGLE_CLIENT_ID: "client", GOOGLE_CLIENT_SECRET: "secret" });
  let profileCalls = 0;
  let loginCalls = 0;
  const providers = { google: {
    generateAuthorizationUrl() { return { authorizationUrl: "https://accounts.google.test/auth?state=single-use-state", state: "single-use-state", nonce: "nonce", codeVerifier: "verifier" }; },
    async authenticate(code, flow) { profileCalls += 1; assert.equal(code, "code-value"); assert.equal(flow.nonce, "nonce"); return { provider: "google", providerId: "subject" }; },
  } };
  const controller = createOAuthController({ config, providers, auth: { async loginExternal() { loginCalls += 1; return { token: "application.jwt.token", user: { id: 5 } }; } } });
  const started = mockResponse();
  controller.start({ params: { provider: "google" } }, started);
  assert.equal(started.redirectUrl, "https://accounts.google.test/auth?state=single-use-state");
  assert.ok(started.headers.get("Set-Cookie").includes("HttpOnly"));
  assert.ok(started.headers.get("Set-Cookie").includes("SameSite=Lax"));
  const stolenState = { params: { provider: "google" }, query: { code: "code-value", state: "single-use-state" }, headersDistinct: { cookie: ["chinook_oauth_google=other-browser"] } };
  const rejected = mockResponse();
  await controller.callback(stolenState, rejected);
  assert.equal(rejected.redirectUrl, "/?oauth_error=invalid_flow");

  const restarted = mockResponse();
  controller.start({ params: { provider: "google" } }, restarted);
  const flowCookie = restarted.headers.get("Set-Cookie").split(";")[0];
  const callbackReq = { params: { provider: "google" }, query: { code: "code-value", state: "single-use-state" }, headersDistinct: { cookie: [flowCookie] } };
  const completed = mockResponse();
  await controller.callback(callbackReq, completed);
  assert.equal(completed.redirectStatus, 303);
  assert.equal(completed.redirectUrl, "/");
  assert.ok(completed.headers.get("Set-Cookie").includes("HttpOnly"));
  assert.equal(JSON.stringify(completed.body || null).includes("application.jwt.token"), false);
  const replay = mockResponse();
  await controller.callback(callbackReq, replay);
  assert.equal(replay.redirectUrl, "/?oauth_error=invalid_flow");
  assert.equal(profileCalls, 1);
  assert.equal(loginCalls, 1);
});

test("Express registers provider availability, start, callback and session routes", async t => {
  const config = createOAuthConfig({ APP_ORIGIN: "http://localhost:3000", GOOGLE_CLIENT_ID: "client", GOOGLE_CLIENT_SECRET: "secret" });
  const auth = {
    async loginExternal(profile) { return { token: "signed.application.jwt", user: { id: 9, role: "CONSULTOR" }, profile }; },
    async sessionInfo(user) { return { user, provider: "google", profile: { name: "Alex" }, security: {} }; },
    async authenticate() { return { id: 9, username: "oauth-user", role: "CONSULTOR" }; },
    async revoke() {},
  };
  const providers = { google: {
    generateAuthorizationUrl() { return { authorizationUrl: "https://accounts.google.test/auth?state=express-flow-state", state: "express-flow-state", nonce: "n", codeVerifier: "v" }; },
    async authenticate() { return { provider: "google", providerId: "subject", name: "Alex" }; },
  } };
  const app = createApp({ auth, oauthConfig: config, oauthProviders: providers, rateLimitEnv: {}, logger: require("../src/infrastructure/logger").createLogger({}, () => {}) });
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const providerStatus = await fetch(`${base}/identity/providers`);
  assert.equal(providerStatus.status, 200);
  assert.equal((await providerStatus.json()).google.enabled, true);
  const start = await fetch(`${base}/identity/google`, { redirect: "manual" });
  assert.equal(start.status, 302);
  assert.equal(start.headers.get("Location"), "https://accounts.google.test/auth?state=express-flow-state");
  const bindingCookie = start.headers.get("Set-Cookie").split(";")[0];
  const callback = await fetch(`${base}/identity/google/callback?code=code&state=express-flow-state`, { headers: { Cookie: bindingCookie }, redirect: "manual" });
  assert.equal(callback.status, 303);
  assert.equal(callback.headers.get("Location"), "/");
  assert.ok(callback.headers.get("Set-Cookie").includes("chinook_session="));
  assert.equal((await fetch(`${base}/identity/me`)).status, 401);
});

function mockResponse() {
  return {
    headers: new Map(),
    setHeader(name, value) { this.headers.set(name, value); return this; },
    append(name, value) { const old = this.headers.get(name); this.headers.set(name, old ? `${old}, ${value}` : value); return this; },
    status(code) { this.statusCode = code; return this; },
    json(value) { this.body = value; this.statusCode ||= 200; return this; },
    sendStatus(code) { this.statusCode = code; return this; },
    redirect(code, url) { this.redirectStatus = code; this.redirectUrl = url; return this; },
  };
}

test("Auth0 signed bearer tokens reach the API and logout remains available to read-only users", async t => {
  const key = generateSigningKey("test-api-key");
  const config = createOAuthConfig({
    AUTH0_DOMAIN: "tenant.example.test", AUTH0_CLIENT_ID: "auth0-client",
    AUTH0_CLIENT_SECRET: "fixture-secret", AUTH0_AUDIENCE: "https://chinook-api",
  });
  const revoked = new Set();
  const externalAuth0 = new Auth0Service(config.auth0, async () => response({ keys: [key.jwk] }));
  const auth = new AuthService({
    tokens: createAccessTokens({ JWT_SECRET: crypto.randomBytes(32).toString("base64") }),
    externalAuth0, allowedSubjects: new Set(["auth0:auth0|user"]),
    users: {
      async findByExternalIdentity() { return { id: 9, username: "test-user", role: "CONSULTOR", active: true }; },
      async isTokenRevoked(id) { return revoked.has(id); },
      async revokeToken(id) { revoked.add(id); },
    },
  });
  const logger = require("../src/infrastructure/logger").createLogger({}, () => {});
  const server = createApp({ auth, oauthConfig: config, rateLimitEnv: {}, logger }).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const send = (path, token, method = "GET") => fetch(base + path, { method, headers: { Authorization: `Bearer ${token}` } });
  const valid = signedToken(key, { permissions: ["read:chinook"] });
  const accepts = await send("/identity/me", valid);
  assert.equal(accepts.status, 200);
  assert.equal((await accepts.json()).security.tokenType, "Auth0 API Access Token");
  assert.equal((await send("/api/auth/me", signedToken(key, {}))).status, 403);
  assert.equal((await send("/api/auth/me", signedToken(key, {}, { audience: "auth0-client" }))).status, 401);
  assert.equal((await send("/api/auth/me", signedToken(key, {}, { expiresIn: -1 }))).status, 401);
  assert.equal((await send("/identity/logout?provider=auth0", valid, "POST")).status, 200);
  assert.equal((await send("/identity/me", valid)).status, 401);
});

test("local application JWT requires jti and persistent revocation blocks replay after logout", async () => {
  const tokens = createAccessTokens({ JWT_SECRET: crypto.randomBytes(32).toString("base64") });
  const revoked = new Set();
  const user = { id: 1, username: "admin", role: "ADMIN", active: true };
  const users = {
    async findById(id) { return id === user.id ? user : null; },
    async isTokenRevoked(id) { return revoked.has(id); },
    async revokeToken(id) { revoked.add(id); },
  };
  const auth = new AuthService({ users, tokens });
  const token = tokens.issue(1);
  assert.equal((await auth.authenticate(token)).role, "ADMIN");
  await auth.revoke(token);
  await assert.rejects(auth.authenticate(token), /no longer valid/i);
  const legacy = jwt.sign({}, crypto.randomBytes(32), { algorithm: "HS256", subject: "1" });
  assert.equal(tokens.claims(legacy), null);
});

test("cookie sessions require CSRF on writes and logout revocation blocks token replay", async t => {
  const tokens = createAccessTokens({ JWT_SECRET: crypto.randomBytes(32).toString("base64") });
  const revoked = new Set();
  const users = {
    async findById(id) { return { id, username: "admin", role: "ADMIN", active: true }; },
    async isTokenRevoked(id) { return revoked.has(id); },
    async revokeToken(id) { revoked.add(id); },
  };
  const auth = new AuthService({ users, tokens });
  const app = createApp({ auth, oauthConfig: createOAuthConfig({ APP_ORIGIN: "http://localhost:3000" }), oauthProviders: {} });
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise(resolve => server.close(resolve)));
  const root = `http://127.0.0.1:${server.address().port}`;
  const token = tokens.issue(1);
  const cookie = `chinook_session=${token}; chinook_csrf=csrf-value`;
  assert.equal((await fetch(`${root}/api/auth/me`, { headers: { Cookie: cookie } })).status, 200);
  assert.equal((await fetch(`${root}/api/auth/me`, { headers: { Cookie: cookie, Authorization: "Bearer !" } })).status, 401);
  assert.equal((await fetch(`${root}/api/auth/logout`, { method: "POST", headers: { Cookie: cookie } })).status, 403);
  assert.equal((await fetch(`${root}/api/auth/logout`, { method: "POST", headers: { Cookie: cookie, "X-CSRF-Token": "csrf-value" } })).status, 204);
  assert.equal((await fetch(`${root}/api/auth/me`, { headers: { Cookie: cookie } })).status, 401);
});

test("external identities require explicit enrollment and Auth0 API permissions", async () => {
  const tokens = createAccessTokens({ JWT_SECRET: crypto.randomBytes(32).toString("base64") });
  let created = null;
  const users = {
    async findById(id) { return created?.user?.id === id ? created.user : null; },
    async findByExternalIdentity(provider, subject) { return created?.provider === provider && created.subject === subject ? created.user : null; },
    async createExternalIdentity(data) {
      created = { provider: data.provider, subject: data.subject, user: { id: 7, username: "oauth-user", role: "CONSULTOR", active: true, name: data.name } };
      return created.user;
    },
  };
  const auth = new AuthService({ users, passwords: { async hashPassword() { return "randomized-password-hash"; } }, tokens, allowedSubjects: new Set(["google:verified-subject", "auth0:auth0|user"]) });
  const social = await auth.loginExternal({ provider: "google", providerId: "verified-subject", name: "Alex" });
  assert.equal(social.user.role, "CONSULTOR");
  assert.ok(social.token);
  await assert.rejects(auth.loginExternal({ provider: "github", providerId: "unlisted-id" }), /not been enrolled/i);
  await assert.rejects(auth.loginExternal({ provider: "auth0", providerId: "auth0|user", permissions: [] }), /read:chinook/i);

  const { ForbiddenError } = require("../src/domain/errors");
  assert.throws(() => authorize("ADMIN", "CONSULTOR")({ path: "/facturas", method: "GET", user: { role: "CONSULTOR", authProvider: "auth0", permissions: [] } }, {}, () => {}), ForbiddenError);
  let authorized = false;
  authorize("ADMIN", "CONSULTOR")({ path: "/facturas", method: "GET", user: { role: "CONSULTOR", authProvider: "auth0", permissions: ["read:chinook"] } }, {}, () => { authorized = true; });
  assert.equal(authorized, true);
  assert.throws(() => authorize("ADMIN")({ path: "/facturas", method: "POST", user: { role: "CONSULTOR", authProvider: "auth0", permissions: ["write:chinook"] } }, {}, () => {}), ForbiddenError);
  const auth0Session = await auth.loginExternal({ provider: "auth0", providerId: "auth0|user", permissions: ["read:chinook"] });
  const verifiedSession = await auth.authenticate(auth0Session.token);
  assert.equal(verifiedSession.authProvider, "auth0");
  assert.deepEqual(verifiedSession.permissions, ["read:chinook"]);
});

test("Auth0 token without jti can be revoked by a nonreversible token digest", async () => {
  const signingKey = generateSigningKey("auth0-key");
  const auth0Token = jwt.sign({}, signingKey.privateKey, { algorithm: "RS256", issuer: "https://tenant.example.test/", audience: "https://chinook-api", expiresIn: 300, subject: "auth0|linked", header: { kid: signingKey.jwk.kid } });
  const revoked = new Set();
  const users = {
    async findByExternalIdentity(provider, subject) { return provider === "auth0" && subject === "auth0|linked" ? { id: 8, username: "linked", role: "CONSULTOR", active: true } : null; },
    async isTokenRevoked(id) { return revoked.has(id); },
    async revokeToken(id) { revoked.add(id); },
  };
  const tokens = createAccessTokens({ JWT_SECRET: crypto.randomBytes(32).toString("base64") });
  const externalAuth0 = { async verifyAccessToken() { return { sub: "auth0|linked", exp: Math.floor(Date.now() / 1000) + 300, permissions: ["read:chinook"] }; } };
  const auth = new AuthService({ users, tokens, externalAuth0, allowedSubjects: new Set(["auth0:auth0|linked"]) });
  assert.equal((await auth.authenticate(auth0Token)).role, "CONSULTOR");
  await auth.revoke(auth0Token);
  await assert.rejects(auth.authenticate(auth0Token), error => error.name === "UnauthorizedError");
});
