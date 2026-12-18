# Technical analysis

## 1. What is the difference between authentication and authorization?

Authentication establishes which user or external identity presented valid proof. In this application, local passwords are verified by `AuthService`, Google identity is established from a verified OIDC ID Token, GitHub identity from the authenticated profile and numeric ID, and Auth0 identity from verified tokens and a matching subject. Authorization determines what an authenticated user may do. `accessControl.js` applies ADMIN/CONSULTOR role checks, and Auth0 API Access Tokens also need the permission relevant to the route. A successful provider login does not automatically grant ADMIN.

## 2. How do OAuth 2.0 and OpenID Connect differ?

OAuth 2.0 is an authorization framework for obtaining limited access to a resource server. OpenID Connect layers an identity protocol on OAuth 2.0, adding authentication requests, an ID Token, and identity claims. Google and Auth0 flows request the `openid` scope and validate an ID Token. GitHub's OAuth App authorization flow supplies a user profile through its API and does not issue an OIDC ID Token in this implementation. See [OpenID Connect Core](https://openid.net/specs/openid-connect-core-1_0.html).

## 3. What is the difference between an ID Token and an Access Token?

An ID Token is an OIDC assertion intended for the client and identifies the authenticated subject; its audience is the OAuth client ID. An Access Token is a credential presented to a resource server and is intended for the API audience, with scope or permission claims used for authorization. Auth0 API middleware validates the configured API audience and rejects an ID Token whose audience is the client ID. Google ID Tokens are used only to establish identity, not to authorize Chinook API access.

## 4. Why should a signed JWT not be considered encrypted information?

A signed JWS protects integrity and issuer authenticity; its Base64URL header and payload are readable. The local application uses HS256 signatures, and Auth0 uses RS256 signatures. Neither is encryption. The UI therefore shows selected, verified header/payload claims but never the raw credential. Sensitive secrets do not belong in JWT claims. RFC 7519 distinguishes signed/integrity-protected JWS from encrypted JWE.

## 5. Which security checks must an API perform before accepting a JWT?

It must use a trusted key and an explicit accepted algorithm; verify the signature; validate issuer and intended audience; check expiration and not-before where present; require a valid subject and relevant application claims; then check token revocation, role, and endpoint permissions. The local HS256 verifier requires `sub`, `iss`, `aud`, integer `iat`/`exp`, and a unique `jti`. Auth0 verification accepts only RS256, obtains the `kid` from the configured issuer's JWKS, and validates issuer, audience, subject, issued-at, and expiration. Authorization then checks PostgreSQL account state, ADMIN/CONSULTOR, persistent revocation, and Auth0 permissions. RFC 7519 defines registered claims; [RFC 8725](https://www.rfc-editor.org/rfc/rfc8725) gives JWT best practices.

## 6. What happens when a JWT is modified or used after expiration?

A modification changes the signed bytes, so signature verification fails and the API returns 401. An expired credential also returns 401. After logout, the application stores its `jti` in `RevokedAccessToken`, so replay returns 401 even before the original expiry. A valid credential without a required role or Auth0 permission receives 403 instead.

## 7. What are the differences between locally generated JWTs and tokens issued by Auth0?

Local application JWTs are issued by this Express application using a private Base64-encoded HS256 secret, configured issuer/audience, numeric AppUser subject, short configurable lifetime, and UUID `jti`. Their roles are loaded from PostgreSQL and logout revocation is persisted locally. Auth0 API Access Tokens are issued by the configured tenant for `AUTH0_AUDIENCE`, are validated using RS256 and Auth0's public JWKS keys, and carry the Auth0 subject plus optional permissions. Auth0 Access Tokens are not replaced with local verification in direct API requests. For browser sign-in, the app validates the provider response and creates its own short-lived HttpOnly application-session cookie after enrollment and permission checks.

## 8. Which security mechanisms were implemented, and what risks do they help mitigate?

- State, short expiration, and one-time flow consumption mitigate OAuth CSRF and callback replay.
- PKCE S256 ties code redemption to the initiating flow and mitigates intercepted/injected authorization codes. [RFC 7636](https://www.rfc-editor.org/rfc/rfc7636) defines the verifier/challenge exchange.
- Google/Auth0 nonce checks mitigate ID Token replay.
- Verified provider subject IDs avoid account linking by mutable or unverified email.
- `IDENTITY_SUBJECTS` prevents an arbitrary provider identity from receiving business access; new linked users default to CONSULTOR.
- Fixed algorithm/issuer/audience verification, JWKS key selection, expiry, and `jti` checks reject invalid credentials and token replay.
- HttpOnly, SameSite=Lax cookies keep provider/application credentials out of JavaScript storage; CSRF double-submit checks protect cookie-authenticated write methods.
- PostgreSQL token revocation invalidates application JWTs after logout.
- Role and permission middleware prevents frontend visibility from becoming an authorization boundary.
- Provider secrets remain server-side in `.env`; logs and user responses do not include authorization codes, provider tokens, or raw application JWTs.
- Existing request limits, structured logs, and centralized errors remain active.

## 9. What technical difficulties occurred during integration, and how were they resolved?

The repository already had a local login contract and business routes that depend on the ADMIN/CONSULTOR roles. The integration therefore keeps local Bearer JWTs and attaches OAuth subjects to separate AppUser records instead of using provider email as the account key. Provider sign-in is gated by an explicit subject allowlist and new accounts receive CONSULTOR, preserving the existing authorization boundary. The frontend's token was previously held in memory, so OAuth browser sessions use an HttpOnly cookie with an additional CSRF header while the middleware continues to accept Bearer tokens. Logout needed replay invalidation beyond clearing browser state, so a numbered PostgreSQL migration adds durable `jti` revocation. Auth0 needs two distinct token-validation paths: OIDC ID Token verification for login and API Access Token verification for protected resources. They are separated by audience and purpose. These are implementation constraints observed in the repository; no claim is made that live provider setup or browser login has been verified.

The first browser smoke test revealed that the shared request helper accepted only `/api/` paths. Local login succeeded at the API, but the browser could not request `/identity/me` to complete sign-in. The helper now permits the two same-origin identity session routes. Auth0 logout also uses a single navigation so that reloading Chinook cannot interrupt the provider logout redirect.

## Implemented versus live verification

The automated tests cover provider URL construction, flow state handling, code exchange behavior, identity verification checks, Auth0 RSA/JWKS validation, authorization, cookies, CSRF, and revocation. A separate HTTP run against Docker Compose and PostgreSQL verified local sign-in, invoices and customers with a valid credential, rejection of missing, malformed, modified and expired credentials, issuer and audience checks, audit denial for CONSULTOR, and replay rejection after logout. Google, GitHub and Auth0 consent screens and end-to-end callbacks still require verification with configured accounts. See the [evidence guide](authentication-evidence-guide.md).
