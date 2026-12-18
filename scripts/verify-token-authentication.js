require("dotenv").config({ quiet: true });
const assert = require("node:assert/strict");
const jwt = require("jsonwebtoken");
const { randomUUID } = require("node:crypto");

const base = "http://localhost:3000";

async function request(label, path, expected, { token, body, method = "GET" } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body) headers["Content-Type"] = "application/json";
  const response = await fetch(base + path, {
    method, headers, body: body && JSON.stringify(body), redirect: "error", signal: AbortSignal.timeout(10000),
  });
  console.log(`${label} | ${method} ${path} | HTTP ${response.status}`);
  assert.equal(response.status, expected, label);
  if (expected === 401) assert.match(response.headers.get("www-authenticate"), /^Bearer/);
  return response.status === 204 ? null : response.json();
}

async function verify() {
  const username = process.env.LAB_CONSULTOR_USERNAME;
  const password = process.env.LAB_CONSULTOR_PASSWORD;
  assert.ok(username && password && process.env.JWT_SECRET, "Configure the local lab credentials and JWT secret.");
  await request("Missing credential", "/api/facturas", 401);
  const { token } = await request("Local sign-in", "/api/auth/login", 200, { method: "POST", body: { username, password } });
  try {
    await request("Valid credential", "/api/facturas", 200, { token });
    await request("Valid credential", "/api/clientes", 200, { token });
    const { security } = await request("Verified JWT", "/identity/me", 200, { token });
    assert.equal(security.signatureVerified, true);
    const { iss, aud, sub, iat, exp } = security.payload;
    console.log("Header", JSON.stringify(security.header));
    console.log("Payload", JSON.stringify({ iss, aud, sub, iat, exp }));
    console.log("Signature segment present and verified by the API");
    await request("Malformed credential", "/api/facturas", 401, { token: "invalid" });
    const [header, payload, signature] = token.split(".");
    const changed = { ...JSON.parse(Buffer.from(payload, "base64url")), evidenceMarker: "modified" };
    const modified = `${header}.${Buffer.from(JSON.stringify(changed)).toString("base64url")}.${signature}`;
    await request("Modified payload", "/api/facturas", 401, { token: modified });
    const sign = (issuer, audience, iat) => jwt.sign({ iat }, Buffer.from(process.env.JWT_SECRET, "base64"), {
      algorithm: "HS256", issuer, audience, subject: sub, expiresIn: 30, jwtid: randomUUID(),
    });
    const now = Math.floor(Date.now() / 1000);
    await request("Expired credential", "/api/facturas", 401, { token: sign(iss, aud, now - 60) });
    await request("Wrong audience", "/api/facturas", 401, { token: sign(iss, "different-api", now) });
    await request("Wrong issuer", "/api/facturas", 401, { token: sign("different-issuer", aud, now) });
    await request("Insufficient role", "/api/auditoria", 403, { token });
  } finally {
    await request("Logout", "/api/auth/logout", 204, { token, method: "POST" });
  }
  await request("Replay after logout", "/api/facturas", 401, { token });
}

verify().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
