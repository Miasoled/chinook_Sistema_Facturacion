# Authentication evidence guide

Capture real results from your own local run. Do not fabricate screenshots. Use a clean browser profile for social sign-in and hide credentials, provider tokens, cookies, authorization codes, database passwords, and `.env` values in every image. Do not open raw authorization headers in screenshots.

| Figure | Title | Exact action or endpoint | Expected result to verify | Suggested screenshot | Hide |
|---|---|---|---|---|---|
| 1 | Local application startup | Run `docker compose up --build` and open `http://localhost:3000` | Express and required containers start; login screen loads | Docker output and sign-in page | Environment values and container secrets |
| 2 | Configured provider availability | Request `GET /identity/providers` | JSON marks each provider enabled only when configured | Browser Network response | All credentials |
| 3 | Google authorization request | Click Google; inspect the outbound authorization request in browser Network before completing it | Authorization request has configured callback, state, nonce, OpenID scopes and PKCE S256 challenge | Authorization URL parameter names only | Client secret, any code/token, full state/nonce/verifier |
| 4 | Google callback and application session | Complete Google sign-in using an enrolled test identity | Redirect returns to the dashboard; session profile shows Google and CONSULTOR | Dashboard and `/identity/me` result | Email if private, cookie values, tokens |
| 5 | Google cancellation | Start Google login and cancel at the provider | UI returns with a cancellation message and no session | Sign-in page | Provider account details |
| 6 | GitHub authorization request | Click GitHub and inspect the authorization request | Scope is limited to `read:user user:email`; state and PKCE S256 are present | Provider consent screen with scope names | Client credentials, state and code |
| 7 | GitHub profile and private email | Complete GitHub login with a verified enrolled account; optionally use an account with private/unavailable email | Profile uses numeric GitHub ID; no verified email is tolerated | Dashboard with fallback when email is absent | Access token and personal email unless permitted |
| 8 | Auth0 Regular Web Application | Show Auth0 Application type and callback/logout/origin settings | Type is Regular Web Application and local URLs match README | Auth0 settings view | Client secret, tenant user data |
| 9 | Auth0 API permissions | Show API identifier, RS256, RBAC, and assigned permissions | API contains `read:chinook`, `write:chinook`, `read:audit` | Auth0 API settings | Any secrets or tokens |
| 10 | Auth0 verified session | Complete Auth0 login with an enrolled account and required read permission | Callback redirects to UI; profile provider is Auth0 and app role is CONSULTOR | Dashboard and security panel | ID/Access Tokens, cookie values |
| 11 | Provider enrollment | Authenticate once using a verified subject absent from `IDENTITY_SUBJECTS` | Enrollment page shows only the provider-prefixed subject; no tokens appear | Enrollment page | Codes, cookies, provider tokens |
| 12 | Add an enrolled subject | Add the exact verified subject to `.env`, restart app, and retry login | Provider login succeeds and creates a CONSULTOR identity link | Account/profile view | `.env` contents, password, tokens |
| 13 | JWT validation panel | Sign in locally and open Authentication and Security | Header/payload are a safe verified subset; server reports signature verification and expiration | Security panel | Raw credential/signature |
| 14 | Anonymous protected route | Without a session, request `GET /api/facturas` | HTTP 401 with the existing centralized error shape and request ID | Postman response | None beyond private host details |
| 15 | Authenticated reads | Sign in as ADMIN and CONSULTOR; call `GET /api/auth/me`, `/api/facturas`, `/api/clientes`, `/api/canciones` | HTTP 200 for both authorized roles | Postman results | Bearer values |
| 16 | Role-based audit check | Call `GET /api/auditoria` as CONSULTOR and ADMIN | CONSULTOR receives 403; ADMIN receives 200 | Postman status and response | Tokens and audit PII |
| 17 | Invalid/modified token | Use Postman Invalid token and Modified token requests | Both return 401; no business data is returned | Postman response | Token variable and Authorization header |
| 18 | Expired token | Run app with `JWT_TTL_SECONDS=1`, login, wait two seconds, then call a protected route | HTTP 401; normal API behavior returns after restoring the usual TTL | Postman status | Login token and secret configuration |
| 19 | Logout and replay | Login, send `POST /api/auth/logout`, then reuse the same token for `GET /api/facturas` | Logout returns 204; replay returns 401 because `jti` was revoked | Two Postman responses | Authorization header |
| 20 | Cookie CSRF and session | In the browser, submit a cookie-authenticated state change without `X-CSRF-Token`, then with the matching frontend header via normal UI | Missing header is 403; the UI request with CSRF header proceeds to the normal role/business check | Network status only | Cookie and CSRF values |
| 21 | Provider permission denial | Use a valid Auth0 API Access Token without the permission required by the endpoint | HTTP 403; authentication itself remains valid | Postman response | Entire access token |
| 22 | Regression suites | Run `node --test tests/*.test.js` | Record actual pass/fail/skip totals from the current execution | Terminal summary | Environment values and account passwords |
| 23 | Migration preservation | Run `docker compose run --rm database-init` on an initialized test database | Migration completes without dropping the existing Chinook volume or data | Terminal output and existing record check | Database password |

## Manual provider URLs

- Google redirect URI: `http://localhost:3000/identity/google/callback`
- GitHub Homepage URL: `http://localhost:3000`
- GitHub Authorization callback URL: `http://localhost:3000/identity/github/callback`
- Auth0 Allowed Callback URL: `http://localhost:3000/identity/auth0/callback`
- Auth0 Allowed Logout URL and Allowed Web Origin: `http://localhost:3000`

Use the Chinook browser sign-in to verify its registered callbacks and application session. Use Postman to verify direct Bearer requests separately.

## Reproduce the observed local API checks

Start Compose and seed the configured lab users with `node scripts/crear-usuarios-lab.js` if needed. Then run `node scripts/verify-token-authentication.js` against localhost port 3000. The script uses the local CONSULTOR account, issues no business writes, and prints HTTP status codes plus selected JWT claims. It exercises successful access to invoices and customers, missing and malformed credentials, payload tampering, expiry, issuer, audience, role denial, logout and replay. The invalid issuer, audience and expiration cases use credentials signed with the local lab key so that each claim is checked independently.

Run `npm run test:auth` for the automated provider checks. The Auth0 HTTP test uses a generated RSA key and a fixture JWKS response against the running Express application. Record this as a controlled integration test and capture a separate live Auth0 result.

## Obtain a user Access Token for the live Auth0 API test

1. In the Auth0 dashboard, create a dedicated Native Application for manual Postman tests. Enable the same user connection as the Regular Web Application. Register the desktop Postman callback shown by the authorization form, such as `https://oauth.pstmn.io/v1/browser-callback`. If the API uses a restrictive application access policy, grant that client user access to the API.
2. In Postman select **OAuth 2.0**, **Authorization Code (With PKCE)**, **Authorize using browser**, and **SHA-256**. Use the Native Application's client ID and the tenant's `/authorize` and `/oauth/token` URLs. Request `openid profile email read:chinook` and supply the exact `AUTH0_AUDIENCE` identifier as an authorization-request parameter named `audience`.
3. Authenticate with the same enrolled user and connection used in the Chinook browser sign-in. The browser sign-in must create the PostgreSQL identity link before sending a direct Bearer request. Save the Access Token only in the local secret value of `auth0AccessToken`, then run **Auth0 API access token**. Expect 200. Call `GET /identity/me` with that same token to capture verified RS256 metadata.
4. Use the OIDC ID Token from the response as the local secret value of `auth0IdToken`, then run **Auth0 wrong audience**. Expect 401. To demonstrate missing permissions while keeping the identity link, remove `read:chinook` from the test user, obtain a fresh Access Token, and verify 403 before restoring the permission.
5. Keep token syncing disabled and omit token responses, authorization headers and private profile values from all screenshots and exports. [Postman OAuth 2.0 documentation](https://learning.postman.com/docs/use/send-requests/authorization/oauth-20).
