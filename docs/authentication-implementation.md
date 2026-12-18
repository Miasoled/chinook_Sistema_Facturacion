# Authentication implementation

## Scope

The authentication layer keeps the existing local login, Express API, PostgreSQL-backed roles, invoice services, middleware, rate limits, centralized error handling, and audit path. External providers supply verified identities; they do not set an application role. External subjects must be explicitly enrolled in `IDENTITY_SUBJECTS`. A newly enrolled identity receives a `CONSULTOR` application account.

## Components

| Component | Responsibility |
|---|---|
| `src/config/oauth.js` | Reads optional provider configuration, callback URLs, allowlisted subjects, and timeout settings. |
| `src/services/googleAuthService.js` | Uses the existing `google-auth-library` client for code exchange and Google ID Token verification. Checks issuer/audience via the library, `nonce`, and verified email; returns the provider subject and safe profile fields. |
| `src/services/githubAuthService.js` | Builds authorization requests with state and PKCE S256, exchanges the code, requests `/user`, optionally reads a verified primary email, and returns the numeric GitHub ID as the subject. |
| `src/services/auth0Service.js` | Performs Auth0 code/PKCE exchange, validates the ID Token and nonce, retrieves `/userinfo`, validates API Access Tokens as RS256 JWTs, and caches public keys from JWKS. |
| `src/controllers/oauthController.js` | Starts and consumes short-lived one-time authorization flows, handles cancellation and provider errors, creates the application session, and exposes provider status, session information, and logout. |
| `src/services/authService.js` | Preserves local authentication, applies the external subject allowlist, creates CONSULTOR-only linked accounts, validates access credentials, and coordinates revocation. |
| `src/infrastructure/accessTokens.js` | Issues HS256 application JWTs with unique `jti` and validates algorithm, signature, issuer, audience, subject, `iat`, `exp`, and token identifier. |
| `src/infrastructure/postgres/userRepository.js` | Reads/writes application users, provider identity links, and revoked token identifiers. |
| `src/controllers/accessControl.js` | Accepts the existing Bearer token or an HttpOnly application-session cookie, verifies cookie CSRF tokens for writes, and enforces roles and Auth0 permissions. |
| `database/006_oauth_identities.sql` | Adds idempotent identity-link and token-revocation tables without changing existing accounts or business records. |

## Authentication sequence

```mermaid
sequenceDiagram
  actor User
  participant UI as Browser UI
  participant API as Express OAuth controller
  participant Provider as Google / GitHub / Auth0
  participant DB as PostgreSQL
  User->>UI: Choose configured provider
  UI->>API: GET /identity/{provider}
  API->>API: Generate one-time state, PKCE verifier and (OIDC) nonce
  API->>Provider: Redirect to authorization endpoint
  Provider-->>API: Callback with code and state
  API->>API: Check state, expiry and one-time use
  API->>Provider: Exchange code using PKCE verifier
  Provider-->>API: Provider tokens and verified identity
  API->>API: Verify identity and enrollment allowlist
  API->>DB: Find or create linked CONSULTOR user
  API-->>UI: HttpOnly application JWT cookie and CSRF cookie
  UI->>API: Protected API request
  API->>DB: Check user, role and revocation
  API-->>UI: Authorized data or 401/403
```

## Provider behavior

### Google

`GoogleAuthService.generateAuthorizationUrl()` creates a state, nonce, and PKCE verifier. The controller holds the transaction in a bounded, expiring in-memory map and binds it to a provider-specific HttpOnly `SameSite=Lax` browser cookie; only the PKCE challenge goes to Google. On callback, the controller compares the state and browser binding, then consumes the flow before calling `authenticate`. The service exchanges the code through `google-auth-library`, verifies the signed Google ID Token for the configured client, compares the nonce, and returns `sub`, name, email, picture, and email-verification status. The stable `sub`, not email, links the application account.

### GitHub

The service requests only `read:user user:email`, state, and PKCE S256. It exchanges the code with the original verifier, requests the authenticated profile, and uses the numeric `id`. It queries `/user/emails` for the primary verified address. If the email endpoint is unavailable or the account has no verified email, the profile keeps email empty; authentication identity remains the GitHub numeric ID. GitHub OAuth Apps do not issue an OIDC ID Token in this flow.

### Auth0

The service requests `openid profile email` and the configured API audience with PKCE, state, and nonce. It exchanges the code with the confidential client secret and code verifier. The ID Token is verified against the client ID and nonce; `/userinfo` must return the same `sub`. The API Access Token is separately verified against the API identifier. API token verification requires `RS256`, a configured `kid`, a key from the configured Auth0 JWKS URI, exact issuer, audience, expiration, issued-at, and nonempty subject. The ID Token cannot be used in place of an API Access Token because its audience is the client ID, not the API identifier.

The JWKS cache lasts five minutes and refreshes if a previously unseen `kid` appears. Authorization checks `permissions` from a verified Auth0 Access Token. `read:chinook` gates business reads, `write:chinook` gates writes, and `read:audit` gates audit access; existing role checks still apply. The Auth0 login callback also requires `read:chinook` before creating an application session.

## Session and logout

Provider callback success creates an application-signed JWT and returns it in the `chinook_session` HttpOnly cookie. A separate random `chinook_csrf` cookie is readable by the same-origin frontend, which sends it as `X-CSRF-Token` for cookie-authenticated POST/PUT/PATCH/DELETE requests. Cookies use `SameSite=Lax`, an explicit path, a max age matching `JWT_TTL_SECONDS`, and `Secure` for HTTPS/production. Lax allows the browser to complete the top-level redirect back from an identity provider; unsafe methods additionally require the CSRF token.

Local login preserves its existing Bearer-token response contract. The vanilla frontend keeps that local token only in memory. Both credential styles are accepted by the same middleware. Logout inserts the signed token's `jti` and expiration into `RevokedAccessToken` before clearing the cookies. Every protected request checks persistent revocation. Expired revocation rows are removed during subsequent revoke operations.

`GET /identity/me` returns a verified, safe session summary. The security panel receives only the JWT header and a selected set of claims; it never receives the complete credential or signature bytes. For a direct Auth0 Access Token request the verification result is based on actual RS256 verification, not on decoding.

## Authorization and identity enrollment

`IDENTITY_SUBJECTS` is a comma-separated allowlist such as `google:subject,github:12345,auth0:google-oauth2|subject`. The callback validates the provider response first. If a verified subject is not listed, the application displays the provider-prefixed subject in an enrollment page, without displaying any provider token. The administrator adds the exact subject to `.env` and restarts the service. The next login creates the identity link and a new application user with role `CONSULTOR`.

The external identity table has a provider/subject primary key and a foreign key to `AppUser`. It never links accounts by email. Local ADMIN assignments remain persistent database state. Existing role and protected route checks are still authoritative; an Auth0 permission never promotes a CONSULTOR to ADMIN.

## Database update

`database/initialize.sh` applies migrations `001` through `006`. To apply the latest idempotent initialization to an existing Docker database without removing its volume:

```powershell
docker compose run --rm database-init
docker compose up -d --build --no-deps app
```

The initializer checks for the existing Chinook schema and preserves it. Migration `006` creates only `OAuthIdentity`, its index, `RevokedAccessToken`, and its index.

## Tests and limitations

`tests/oauth.test.js` uses mocked provider responses and ephemeral RSA signing keys. It covers Google PKCE and nonce checks, GitHub private-email handling, Auth0 RS256/issuer/audience/expiry/JWKS rotation, one-time callbacks, enrollment gating, CSRF, logout revocation, and replay rejection. It does not contact Google, GitHub, or a live Auth0 tenant.

The bounded OAuth transaction map is process-local. It is suitable for the existing single Express container; restarts invalidate pending flows. A multi-instance deployment must replace it with a shared expiring store and ensure callback routing reaches the stored flow. Provider-specific binding cookies prevent a callback created in another browser from being accepted. Revocation records are persistent in PostgreSQL. Technical logs and rate-limit counters remain process-local according to the pre-existing architecture.

## References

- [Google OpenID Connect](https://developers.google.com/identity/openid-connect/openid-connect)
- [GitHub OAuth App authorization and PKCE](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/authorizing-oauth-apps)
- [GitHub user email endpoint](https://docs.github.com/en/rest/users/emails)
- [OpenID Connect Core](https://openid.net/specs/openid-connect-core-1_0.html)
- [RFC 7636: PKCE](https://www.rfc-editor.org/rfc/rfc7636)
- [RFC 7519: JWT](https://www.rfc-editor.org/rfc/rfc7519)
- [RFC 9700: OAuth 2.0 Security Best Current Practice](https://www.rfc-editor.org/rfc/rfc9700)
