CREATE TABLE IF NOT EXISTS public."OAuthIdentity" (
  "Provider" text NOT NULL CHECK ("Provider" IN ('google', 'github', 'auth0')),
  "Subject" text NOT NULL CHECK (length("Subject") BETWEEN 1 AND 255),
  "UserId" integer NOT NULL REFERENCES public."AppUser" ("UserId") ON DELETE CASCADE,
  "Name" text,
  "Email" text,
  "Picture" text,
  "CreatedAt" timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY ("Provider", "Subject")
);

CREATE INDEX IF NOT EXISTS "OAuthIdentity_UserId_idx" ON public."OAuthIdentity" ("UserId");

CREATE TABLE IF NOT EXISTS public."RevokedAccessToken" (
  "TokenId" text PRIMARY KEY CHECK (length("TokenId") BETWEEN 1 AND 128),
  "ExpiresAt" timestamptz NOT NULL,
  "RevokedAt" timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS "RevokedAccessToken_ExpiresAt_idx" ON public."RevokedAccessToken" ("ExpiresAt");
