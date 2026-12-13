/**
 * Where Better Auth's two-factor and passkey plugins keep their data: core's
 * `two_factor` and `passkeys` tables. Every plugin field needs a column;
 * lib/auth-plugin-schema.test.ts checks each one against the core SQL, so a
 * plugin upgrade that adds a field fails there, not at sign-in.
 */
export const TWO_FACTOR_SCHEMA = {
  twoFactor: {
    modelName: 'two_factor',
    fields: {
      userId: 'account_id',
      backupCodes: 'backup_codes',
      failedVerificationCount: 'failed_verification_count',
      lockedUntil: 'locked_until',
    },
  },
  user: {
    fields: { twoFactorEnabled: 'two_factor_enabled' },
  },
}

export const PASSKEY_SCHEMA = {
  passkey: {
    modelName: 'passkeys',
    fields: {
      userId: 'account_id',
      publicKey: 'public_key',
      credentialID: 'credential_id',
      deviceType: 'device_type',
      backedUp: 'backed_up',
      createdAt: 'created_at',
    },
  },
}
