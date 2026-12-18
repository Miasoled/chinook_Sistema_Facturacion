const { randomBytes } = require("node:crypto");
const { createAccessTokens } = require("../../src/infrastructure/accessTokens");
const { AuthService } = require("../../src/services/authService");

function regressionAuth() {
  const tokens = createAccessTokens({ JWT_SECRET: randomBytes(32).toString("base64") });
  const user = { id: 1, username: "admin-regresion", role: "ADMIN", active: true };
  const users = { findById: async id => id === user.id ? user : null };
  const auth = new AuthService({ users, tokens });
  return { auth, headers: { Authorization: `Bearer ${tokens.issue(user.id)}` } };
}

module.exports = { regressionAuth };
