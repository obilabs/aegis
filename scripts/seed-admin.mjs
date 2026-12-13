#!/usr/bin/env node
/**
 * Aegis - Admin Seed Script
 *
 * Creates the first admin user on fresh installs from env vars:
 *   ADMIN_EMAIL    (default: admin@aegis.local — only used IF ADMIN_PASSWORD is set)
 *   ADMIN_PASSWORD (REQUIRED to opt into seeding; if empty, the operator
 *                   creates the admin in-browser at /portal/setup instead)
 *   ADMIN_NAME     (default: Aegis Administrator)
 *   DATABASE_URL   (required)
 *
 * Two deploy modes:
 *
 *   1. Interactive (RECOMMENDED for individual operators): leave
 *      ADMIN_PASSWORD empty. This script exits early without seeding.
 *      The operator hits /portal/setup in a browser, picks their email
 *      + password, then walks through the wizard (including the
 *      telemetry consent step from PRINCIPLES.md #2).
 *
 *   2. Headless (for CI/CD / scripted deployments): set ADMIN_PASSWORD.
 *      The script seeds the admin so signing in works immediately.
 *      NOTE: the operator who sets ADMIN_PASSWORD is consenting that
 *      the first browser visit will land directly in the org wizard
 *      (which still includes the telemetry consent step — that's
 *      non-bypassable, by design).
 *
 * Uses the same scrypt hashing as Better Auth so the seeded password
 * works for sign-in. Idempotent — skips if any account already exists.
 *
 * When ADMIN_PASSWORD is set and seeding fails, the script exits non-zero
 * (the entrypoint runs under `set -e`, so the container does not start
 * half-configured). CI runs it against a fresh database with ADMIN_PASSWORD
 * set and checks the account exists.
 */

import { scrypt, randomBytes, randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import pg from 'pg';

const scryptAsync = promisify(scrypt);

// Must match Better Auth's scrypt config exactly (@noble/hashes/scrypt params)
const SCRYPT_CONFIG = { N: 16384, r: 16, p: 1, maxmem: 128 * 16384 * 16 * 2 };

// Stored lowercase, as Better Auth looks emails up.
const ADMIN_EMAIL = (process.env.ADMIN_EMAIL || 'admin@aegis.local').trim().toLowerCase();
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';
const ADMIN_NAME = process.env.ADMIN_NAME || 'Aegis Administrator';
const DATABASE_URL = process.env.DATABASE_URL;

if (!DATABASE_URL) {
  console.error('  ERROR: DATABASE_URL not set');
  process.exit(1);
}

// ADMIN_PASSWORD empty → interactive mode: operator creates admin at
// /portal/setup. We exit cleanly so the entrypoint doesn't fail.
if (!ADMIN_PASSWORD) {
  console.log('  ADMIN_PASSWORD not set — skipping seed.');
  console.log('  On first visit, browse to /portal/setup to create your admin.');
  process.exit(0);
}

async function hashPassword(password) {
  const salt = randomBytes(16).toString('hex');
  // IMPORTANT: Better Auth passes password and salt as strings to @noble/hashes/scrypt,
  // which treats them as UTF-8. Node's crypto.scrypt does the same with string inputs.
  // We must NOT decode the hex salt to binary (Buffer.from(salt, 'hex') = 16 bytes),
  // but instead pass it as the hex string itself (32 UTF-8 bytes) to match Better Auth.
  const derivedKey = await scryptAsync(
    password.normalize('NFKC'),
    salt,
    64,
    SCRYPT_CONFIG
  );
  return `${salt}:${derivedKey.toString('hex')}`;
}

async function main() {
  const pool = new pg.Pool({ connectionString: DATABASE_URL });

  try {
    // Only on a database with no account yet.
    const { rows } = await pool.query('SELECT COUNT(*) as count FROM accounts');
    const userCount = parseInt(rows[0].count, 10);

    if (userCount > 0) {
      console.log(`  Accounts already exist (${userCount}), skipping admin seed.`);
      return;
    }

    // Hash the password using scrypt (same as Better Auth)
    const hashedPassword = await hashPassword(ADMIN_PASSWORD);
    const [firstName, ...rest] = ADMIN_NAME.trim().split(/\s+/);
    const lastName = rest.join(' ') || null;

    // The same rows a first-run sign-up makes (lib/new-account.ts): the
    // organization (named by the setup wizard), the person, an active
    // account and its password. The wizard makes this account the owner.
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      let org = await client.query('SELECT id FROM organizations ORDER BY created_at LIMIT 1');
      if (!org.rows[0]) {
        org = await client.query(`INSERT INTO organizations (name) VALUES ('Aegis') RETURNING id`);
      }
      const orgId = org.rows[0].id;
      const person = await client.query(
        `INSERT INTO people (organization_id, person_type, first_name, last_name, email)
         VALUES ($1, 'staff', $2, $3, $4) RETURNING id`,
        [orgId, firstName || 'Admin', lastName, ADMIN_EMAIL]
      );
      const accountId = randomUUID();
      await client.query(
        `INSERT INTO accounts (id, organization_id, person_id, email, email_verified, status)
         VALUES ($1, $2, $3, $4, true, 'active')`,
        [accountId, orgId, person.rows[0].id, ADMIN_EMAIL]
      );
      // provider_account_id is the account id as text: its own parameter,
      // since one parameter cannot be both uuid and text.
      await client.query(
        `INSERT INTO auth_accounts (id, account_id, provider_id, provider_account_id, password)
         VALUES ($1, $2, 'credential', $3, $4)`,
        [randomUUID(), accountId, accountId, hashedPassword]
      );
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }

    console.log(`  Admin created: ${ADMIN_EMAIL}`);
  } catch (err) {
    // ADMIN_PASSWORD asked for an admin: not getting one is an error.
    console.error(`  ERROR: admin seed failed (${err.code ?? 'no code'}): ${err.message}`);
    console.error('  No admin was created. Fix the error, or unset ADMIN_PASSWORD and use /portal/setup.');
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}

main();
