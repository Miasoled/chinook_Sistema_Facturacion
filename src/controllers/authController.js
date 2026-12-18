const { invalidField } = require("../domain/invoiceRules");
const { USERNAME_PATTERN } = require("../domain/userRoles");
const { readJsonBody } = require("./requestValidation");
const { log } = require("../infrastructure/logger");

function createAuthController(auth) {
  return {
    async login(req, res) {
      const { username, password } = readJsonBody(req, ["username", "password"]);
      if (typeof username !== "string" || !USERNAME_PATTERN.test(username)) {
        throw invalidField("username", "Introduce un usuario válido de 2 a 40 caracteres.");
      }
      if (typeof password !== "string" || password.length < 1 || password.length > 128) {
        throw invalidField("password", "Introduce una contraseña de 1 a 128 caracteres.");
      }
      const result = await auth.login(username, password);
      log("info", "security.login.success", { userId: result.user.id, role: result.user.role, status: 200 });
      return res.json(result);
    },
    me(req, res) {
      const { id, username, role } = req.user;
      return res.json({ user: { id, username, role } });
    },
    async logout(req, res) {
      await auth.revoke?.(req.authToken);
      res.append("Set-Cookie", "chinook_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0");
      res.append("Set-Cookie", "chinook_csrf=; Path=/; SameSite=Lax; Max-Age=0");
      log("info", "security.logout", { status: 204 });
      return res.sendStatus(204);
    },
  };
}

module.exports = { createAuthController };
