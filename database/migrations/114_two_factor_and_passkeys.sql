-- Migration 114: tables for two-factor sign-in and passkeys.
--
-- lib/auth.ts has loaded Better Auth's twoFactor plugin for a long time, but
-- its table was never created by init.sql or a migration (the CLI step that
-- would create it is not part of the container start). This adds it, and the
-- table the passkey plugin needs, in the shape Better Auth 1.6 expects
-- (@better-auth/passkey and better-auth/plugins/two-factor schema.mjs).
--
-- Re-runnable: IF NOT EXISTS throughout, so an install where someone ran
-- `npm run db:migrate` by hand is left as it is.
--
-- Foreign keys follow session/account: plain references to "user", no
-- cascade. These rows are credentials, not history, and an account is
-- disabled rather than deleted.

CREATE TABLE IF NOT EXISTS public."twoFactor" (
    id text PRIMARY KEY,
    secret text NOT NULL,
    "backupCodes" text NOT NULL,
    "userId" text NOT NULL REFERENCES public."user"(id),
    verified boolean DEFAULT true,
    "failedVerificationCount" integer DEFAULT 0,
    "lockedUntil" timestamp without time zone
);

CREATE INDEX IF NOT EXISTS "twoFactor_userId_idx" ON public."twoFactor" ("userId");
CREATE INDEX IF NOT EXISTS "twoFactor_secret_idx" ON public."twoFactor" (secret);

CREATE TABLE IF NOT EXISTS public.passkey (
    id text PRIMARY KEY,
    name text,
    "publicKey" text NOT NULL,
    "userId" text NOT NULL REFERENCES public."user"(id),
    "credentialID" text NOT NULL,
    counter integer NOT NULL,
    "deviceType" text NOT NULL,
    "backedUp" boolean NOT NULL,
    transports text,
    "createdAt" timestamp without time zone DEFAULT now(),
    aaguid text
);

CREATE INDEX IF NOT EXISTS "passkey_userId_idx" ON public.passkey ("userId");
CREATE INDEX IF NOT EXISTS "passkey_credentialID_idx" ON public.passkey ("credentialID");
