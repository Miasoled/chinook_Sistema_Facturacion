# Chinook Billing System

Chinook Billing is an academic distributed application for browsing the Chinook catalog, creating and managing invoices, processing simulated payments, and demonstrating authentication, authorization, database transactions, resilience, and observability.

## Features and architecture

- Node.js 24, Express 5, PostgreSQL 16, Docker Compose, and a vanilla JavaScript frontend.
- Local username/password authentication with PostgreSQL-backed ADMIN and CONSULTOR roles.
- Optional Google OpenID Connect, GitHub OAuth 2.0, and Auth0 identity provider flows.
- Invoice CRUD, customer and track catalogs, payment adapter, circuit breaker, and audit events.
- ACID exercises for atomicity, consistency, isolation, and concurrent payment.
- Optional error laboratory, technical logs, request correlation, rate limiting, and database outage demonstrations.
- A separate simulated payment service; it does not process real payments.

```mermaid
flowchart LR
  Browser[Browser UI] -->|same-origin HTTPS / HTTP localhost| Express[Express API]
  Express --> Auth[Local JWT and provider authentication]
  Auth --> Users[(PostgreSQL users, OAuth identities, revoked tokens)]
  Express --> Billing[Invoice and payment services]
  Billing --> Chinook[(Chinook PostgreSQL data)]
  Billing -->|HTTP| Pay[Simulated payment provider]
```

## Requirements and startup

- Docker Desktop with Docker Compose.
- Node.js 24 for local scripts and tests.

Copy the template, set new local database passwords, and generate a JWT signing key with at least 32 random bytes:

```powershell
Copy-Item .env.example .env
node -e "console.log(require('node:crypto').randomBytes(32).toString('base64'))"
```

Put the generated value in `JWT_SECRET` in `.env`. Do not publish `.env` or its provider credentials. Start the full application:

```powershell
docker compose up --build
```

Open <http://localhost:3000>. pgAdmin is at <http://localhost:5051>. PostgreSQL is published locally on port `5433`; containers use `postgres:5432`. Docker stores database data in a named volume. `docker compose down` preserves that data.

To run the Node service outside Docker, install dependencies and use the existing database configuration:

```powershell
npm.cmd ci
node server.js
```

## Local accounts

The local login accepts `username` and `password` at `POST /api/auth/login`. Laboratory accounts are created by `node scripts/crear-usuarios-lab.js`. Configure `LAB_ADMIN_USERNAME`, `LAB_ADMIN_PASSWORD`, `LAB_CONSULTOR_USERNAME`, and `LAB_CONSULTOR_PASSWORD` in `.env`; set the local database variables to the running PostgreSQL instance first.

The `AppUser` table is separate from Chinook's customer data. Passwords use asynchronous scrypt with a random salt. Existing local ADMIN and CONSULTOR records remain intact. The API continues to return its existing `{ token, user }` local-login contract. Local tokens are signed using HS256 and contain a unique `jti`; the API validates signature, algorithm, issuer, audience, subject, issued-at time, expiry, and revocation status. A local JWT issued before the `jti` requirement is deployed will be rejected; sign in again to receive a current token.

## External identity providers

All provider credentials are optional. A provider is enabled only when its required environment settings exist. Missing Google, GitHub, or Auth0 credentials leave local authentication available.

Provider routes are:

| Provider | Start | Callback |
|---|---|---|
| Google | `GET /identity/google` | `GET /identity/google/callback` |
| GitHub | `GET /identity/github` | `GET /identity/github/callback` |
| Auth0 | `GET /identity/auth0` | `GET /identity/auth0/callback` |

The browser uses an application JWT in an `HttpOnly`, `SameSite=Lax` session cookie after social sign-in. Each authorization flow is bound to a provider-specific HttpOnly cookie and one-time state entry. The application does not put provider tokens in the browser URL or JavaScript storage. Cookie-authenticated write requests require the matching `X-CSRF-Token` header. Logout revokes the application token in PostgreSQL; replaying that token receives 401. Local Bearer-token requests remain supported.

Verified subjects use explicit server-side enrollment. A successful provider sign-in shows the verified provider subject if it has not been enrolled. Add the exact value to `IDENTITY_SUBJECTS`, restart the application, and retry. Example syntax (replace the illustrative values):

```env
IDENTITY_SUBJECTS=google:<verified-subject>,github:<numeric-id>,auth0:<verified-subject>
```

The first enrolled login creates a separate application account with role `CONSULTOR`. External providers never grant ADMIN. An administrator can change a persistent role through the existing trusted server-side database procedure.

Google uses an authorization-code flow with state, PKCE, a nonce, and a verified Google ID Token. GitHub uses the OAuth authorization-code flow with state and PKCE; the stable numeric GitHub user ID is the identity key, and private or unavailable email remains optional. Auth0 uses Authorization Code with PKCE, verifies the OIDC ID Token, retrieves the profile, and requests an API Access Token for `AUTH0_AUDIENCE`. The API separately validates Auth0 Access Tokens using RS256 and cached JWKS keys. It rejects ID Tokens when the API audience does not match.

Auth0 token authorization requires explicit permissions. Enable RBAC for the API and include permissions in the Access Token. The API recognizes `read:chinook`, `write:chinook`, and `read:audit`; it continues to enforce local ADMIN/CONSULTOR role rules as well. A valid identity without the required permission receives 403.

### Environment settings

| Variable | Purpose |
|---|---|
| `APP_ORIGIN` | Application origin; local default is `http://localhost:3000` |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Google OAuth web client credentials |
| `GOOGLE_REDIRECT_URI` | Google callback; local default `http://localhost:3000/identity/google/callback` |
| `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` | GitHub OAuth App credentials |
| `GITHUB_REDIRECT_URI` | GitHub callback; local default `http://localhost:3000/identity/github/callback` |
| `AUTH0_DOMAIN`, `AUTH0_CLIENT_ID`, `AUTH0_CLIENT_SECRET` | Auth0 tenant and Regular Web Application credentials |
| `AUTH0_AUDIENCE` | Exact Auth0 API identifier, for example `https://chinook-api` |
| `AUTH0_REDIRECT_URI` | Auth0 callback; local default `http://localhost:3000/identity/auth0/callback` |
| `IDENTITY_SUBJECTS` | Comma-separated provider-prefixed enrollment list |
| `OAUTH_TIMEOUT_MS` | Provider request timeout from 100 to 30000 ms; default 5000 |
| `JWT_SECRET`, `JWT_TTL_SECONDS`, `JWT_ISSUER`, `JWT_AUDIENCE` | Local application JWT settings |

For GitHub, set the OAuth App homepage URL to `http://localhost:3000`, authorization callback URL to `http://localhost:3000/identity/github/callback`, and authorize only `read:user` and `user:email`.

For Auth0, create a **Regular Web Application**. Add `http://localhost:3000/identity/auth0/callback` to Allowed Callback URLs, `http://localhost:3000` to Allowed Logout URLs and Allowed Web Origins, set the API identifier to the same value as `AUTH0_AUDIENCE`, enable RS256, enable RBAC, and add the API permissions `read:chinook`, `write:chinook`, and `read:audit` to the Access Token. Assign only the roles and permissions needed by each user.

### Existing database migration

Migration `database/006_oauth_identities.sql` creates `OAuthIdentity` and `RevokedAccessToken` idempotently. It does not drop tables or modify existing records. Apply it to an existing Docker database without resetting the volume:

```powershell
docker compose run --rm database-init
docker compose up -d --build --no-deps app
```

The initialization script detects and preserves an existing Chinook database, then applies numbered migrations including `006`.

## Protected API and role matrix

| Resource or action | ADMIN | CONSULTOR | Anonymous |
|---|---:|---:|---:|
| Profile, invoices, customers, tracks | 200 | 200 | 401 |
| Audit, provider administration, laboratory endpoints | 200 | 403 | 401 |
| Create, edit, delete, or pay an invoice | Success | 403 | 401 |

Main routes include `GET /api/auth/me`, `POST /api/auth/logout`, `GET /api/facturas`, `GET /api/clientes`, `GET /api/canciones`, and `GET /api/auditoria`. `/api/health`, `/api/ready`, and local login are public; business routes remain protected. Role checks run in the backend regardless of frontend visibility.

`GET /identity/providers` reports which external providers are configured. `GET /identity/me` returns a safe session summary for the UI. `POST /identity/logout` invalidates the current cookie-backed session; `/api/auth/logout` remains available to the local Bearer client.

## Frontend and security demonstration

The existing vanilla JavaScript dashboard remains in place. Its login form provides local and configured-provider buttons. OAuth session restoration uses the HttpOnly cookie. The Authentication and Security panel displays server-verified claims and signature status but never displays a raw token. Its test panel issues real requests for profile, invoice, audit, missing-authentication, and invalid-token cases.

The UI does not store OAuth credentials or application session cookies in `localStorage`. External profile images are displayed only for HTTPS URLs. Frontend controls do not replace backend authorization.

## Existing labs and operational controls

- `ENABLE_VERIFICATIONS=true` enables ACID, concurrent-payment, and payment-provider verification routes. These may create and remove temporary invoices or change the simulated provider; use a practice environment.
- `ENABLE_ERROR_LAB=true` enables additional ADMIN-only failure scenarios when verifications are enabled.
- `ENABLE_TECHNICAL_LOGS=true` enables the ADMIN-only `GET /api/registros-tecnicos` endpoint. Structured logs use `X-Request-Id`, exclude tokens, passwords, request bodies, SQL parameters, and raw causes. Its in-memory recent-event buffer resets on restart.
- Rate limits include per-connection IP, API, login burst, login failure by IP/account, writes, and lab calls. Settings use `RATE_LIMIT_<POLICY>_MAX` and `RATE_LIMIT_<POLICY>_WINDOW_MS`. Counters are per process and reset when it restarts.
- The payment Circuit Breaker distinguishes upstream 502/503/504 failures from database and validation errors. A timeout does not imply that a real remote payment was rolled back.
- PostgreSQL pool and statement timeouts are configured with `DB_POOL_MAX`, `DB_CONNECT_TIMEOUT_MS`, `DB_STATEMENT_TIMEOUT_MS`, and `DB_QUERY_TIMEOUT_MS`. `GET /api/health` checks Express; `GET /api/ready` checks PostgreSQL.
- `docker-compose.persistence.yml` and the persistence scripts support an isolated PostgreSQL recovery demonstration. They use a separate project and data volume.

The API keeps its centralized error contract `{ status, code, message, requestId }` and `X-Request-Id`. Existing domain identifiers, routes, roles, and payment/laboratory behavior remain available.

## Tests and Postman

Run the regression and OAuth tests with:

```powershell
npm test
npm run test:auth
node scripts/verify-token-authentication.js
```

OAuth tests use mocked provider responses and ephemeral signing keys; they do not prove live provider configuration. No real credentials are needed to run them.

Import `postman/Chinook-Authentication.postman_collection.json` and `postman/Chinook-Local.postman_environment.json`. Fill in local account variables in your private Postman environment. Browser redirects for Google, GitHub, and Auth0 must be tested in a browser. For an expired-token demonstration, restart the app with `JWT_TTL_SECONDS=1`, log in, wait two seconds, and call a protected route; restore the normal TTL afterwards.

Other available verification scripts include:

```powershell
node scripts/verificar-autenticacion.js
node scripts/verificar-rate-limiting.js
node scripts/verificar-trazabilidad.js
node scripts/verificar-persistencia.js
node scripts/verificar-laboratorio.js
```

Run stateful laboratory scripts sequentially and follow their prompts. They can create temporary records and use the isolated payment service.

## Documentation

- [Authentication implementation](docs/authentication-implementation.md)
- [Authentication evidence guide](docs/authentication-evidence-guide.md)
- [Technical analysis](docs/technical-analysis.md)
- [Postman collection](postman/Chinook-Authentication.postman_collection.json)

## Known limitations

- GitHub and Auth0 live credentials must be created and configured by the developer. Google configuration may also need its consent-screen and authorized redirect settings verified.
- The OAuth state/PKCE transaction store is in process memory and is designed for this single-instance Docker setup. A multi-instance deployment needs a shared, expiring server-side flow store and shared session-signing configuration.
- OAuth subjects are enrolled with an environment allowlist, while application role mapping is stored in PostgreSQL. Review and update both through trusted server-side administration.
- Technical logs and rate-limit counters are process-local; they are not a distributed telemetry or shared rate-limit store.
- OAuth browser flows and live Auth0 API behavior require manual verification with real provider registrations. Tests use mocks.

## Official references

- [Google OpenID Connect](https://developers.google.com/identity/openid-connect/openid-connect)
- [GitHub OAuth App authorization](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/authorizing-oauth-apps)
- [GitHub authenticated user email endpoint](https://docs.github.com/en/rest/users/emails)
- [OpenID Connect Core 1.0](https://openid.net/specs/openid-connect-core-1_0.html)
- [RFC 7636: PKCE](https://www.rfc-editor.org/rfc/rfc7636)
- [RFC 7519: JSON Web Token](https://www.rfc-editor.org/rfc/rfc7519)
- [RFC 9700: OAuth 2.0 Security Best Current Practice](https://www.rfc-editor.org/rfc/rfc9700)
