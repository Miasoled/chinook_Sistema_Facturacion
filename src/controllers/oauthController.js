const { randomBytes, timingSafeEqual } = require("node:crypto");
const { PROVIDERS, isProviderConfigured } = require("../config/oauth");

function createOAuthController({ config, providers, auth, sessionTtlSeconds = 900 }) {
  const flows = new Map();

  function cookie(value, { httpOnly, maxAge }) {
    return `${httpOnly ? "chinook_session" : "chinook_csrf"}=${value}; Path=/; SameSite=Lax; Max-Age=${maxAge}${httpOnly ? "; HttpOnly" : ""}${config.cookieSecure ? "; Secure" : ""}`;
  }

  function clearCookies(res) {
    res.append("Set-Cookie", cookie("", { httpOnly: true, maxAge: 0 }));
    res.append("Set-Cookie", cookie("", { httpOnly: false, maxAge: 0 }));
  }

  function readCookie(req, name) {
    const values = req.headersDistinct?.cookie;
    if (!Array.isArray(values) || values.length !== 1) return "";
    for (const entry of values[0].split(";")) {
      const part = entry.trim();
      if (part.startsWith(`${name}=`)) return part.slice(name.length + 1);
    }
    return "";
  }

  function setFlowCookie(res, provider, value, maxAge) {
    const flags = [`chinook_oauth_${provider}=${value}`, `Path=/identity/${provider}`, "HttpOnly", "SameSite=Lax", `Max-Age=${maxAge}`];
    if (config.cookieSecure) flags.push("Secure");
    res.append("Set-Cookie", flags.join("; "));
  }

  function available(provider) {
    return PROVIDERS.includes(provider) && providers[provider] && isProviderConfigured(provider, config);
  }

  function htmlEscape(value) {
    return String(value).replace(/[&<>"']/g, character => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" })[character]);
  }

  return {
    providers(req, res) {
      res.setHeader("Cache-Control", "no-store");
      return res.json(Object.fromEntries(PROVIDERS.map(provider => [provider, { enabled: Boolean(available(provider)) }])));
    },

    start(req, res) {
      const provider = req.params.provider;
      if (!available(provider)) return res.status(404).json({ message: "This identity provider is not configured." });
      for (const [key, value] of flows) if (value.expiresAt <= Date.now()) flows.delete(key);
      if (flows.size >= 1000) return res.status(503).json({ message: "Too many authentication flows are active. Try again shortly." });
      const service = providers[provider];
      if (typeof service.generateAuthorizationUrl !== "function") return res.status(503).json({ message: "The identity provider could not start authentication." });
      const flow = service.generateAuthorizationUrl();
      const state = flow?.state;
      if (!state || typeof flow.authorizationUrl !== "string" || !/^[A-Za-z0-9_-]{16,128}$/.test(state)) return res.status(503).json({ message: "The identity provider could not start authentication." });
      const binding = randomBytes(32).toString("base64url");
      flows.set(state, { provider, flow, binding, expiresAt: Date.now() + config.stateTtlMs });
      setFlowCookie(res, provider, binding, Math.ceil(config.stateTtlMs / 1000));
      res.setHeader("Cache-Control", "no-store");
      return res.redirect(302, flow.authorizationUrl);
    },

    async callback(req, res) {
      res.setHeader("Cache-Control", "no-store");
      const provider = req.params.provider;
      const state = typeof req.query.state === "string" ? req.query.state : "";
      const stored = flows.get(state);
      const binding = PROVIDERS.includes(provider) ? readCookie(req, `chinook_oauth_${provider}`) : "";
      const validBinding = stored && typeof binding === "string" && binding.length === stored.binding.length &&
        /^[A-Za-z0-9_-]+$/.test(binding) && timingSafeEqual(Buffer.from(binding), Buffer.from(stored.binding));
      if (!available(provider) || !stored || stored.provider !== provider || stored.expiresAt <= Date.now() || !validBinding) {
        flows.delete(state);
        if (PROVIDERS.includes(provider)) setFlowCookie(res, provider, "", 0);
        const error = req.query.error === "access_denied" ? "cancelled" : "invalid_flow";
        return res.redirect(302, `/?oauth_error=${error}`);
      }
      flows.delete(state);
      setFlowCookie(res, provider, "", 0);
      if (req.query.error || typeof req.query.code !== "string" || req.query.code.length > 2048) {
        return res.redirect(302, "/?oauth_error=cancelled");
      }
      let profile;
      try {
        profile = await providers[provider].authenticate(req.query.code, stored.flow);
        const result = await auth.loginExternal(profile);
        const csrf = randomBytes(32).toString("base64url");
        res.append("Set-Cookie", cookie(result.token, { httpOnly: true, maxAge: sessionTtlSeconds }));
        res.append("Set-Cookie", cookie(csrf, { httpOnly: false, maxAge: sessionTtlSeconds }));
        return res.redirect(303, "/");
      } catch (error) {
        if (error?.statusCode === 403 && error?.publicMessage?.includes("not been enrolled")) {
          const subject = profile.providerId || profile.subject;
          const identity = `${profile.provider}:${subject}`;
          res.status(403).type("html");
          return res.send(`<!doctype html><html lang="en"><meta charset="utf-8"><title>Identity enrollment required</title><main><h1>Identity enrollment required</h1><p>Ask an administrator to add this verified subject to <code>IDENTITY_SUBJECTS</code>:</p><p><code>${htmlEscape(identity)}</code></p><p>No provider token is shown on this page.</p><a href="/">Return to the sign-in page</a></main></html>`);
        }
        if (error?.statusCode === 403) return res.redirect(303, "/?oauth_error=not_authorized");
        return res.redirect(303, "/?oauth_error=provider_error");
      }
    },

    async me(req, res) {
      const data = await auth.sessionInfo(req.user);
      res.setHeader("Cache-Control", "no-store");
      return res.json(data);
    },

    async logout(req, res) {
      await auth.revoke(req.authToken);
      clearCookies(res);
      res.setHeader("Cache-Control", "no-store");
      const url = config.auth0.domain && isProviderConfigured("auth0", config)
        ? new URL("/v2/logout", `https://${config.auth0.domain}`) : null;
      if (url) {
        url.searchParams.set("client_id", config.auth0.clientId);
        url.searchParams.set("returnTo", config.appOrigin);
      }
      if (url && req.query.provider === "auth0") return res.json({ logoutUrl: url.toString() });
      return res.sendStatus(204);
    },
  };
}

module.exports = { createOAuthController };
