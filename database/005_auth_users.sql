CREATE TABLE IF NOT EXISTS public."AppUser" (
  "UserId" integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  "Username" varchar(40) NOT NULL UNIQUE CHECK ("Username" ~ '^[a-z0-9._-]{2,40}$'),
  "PasswordHash" text NOT NULL CHECK (length("PasswordHash") > 0),
  "Role" text NOT NULL CHECK ("Role" IN ('ADMIN', 'CONSULTOR')),
  "Active" boolean NOT NULL DEFAULT true,
  "CreatedAt" timestamptz NOT NULL DEFAULT now()
);
