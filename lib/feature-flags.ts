/**
 * The organization's feature choices, stored in core `feature_flags`.
 *
 * The registry (every feature, its maturity and default) is code:
 * FEATURES in lib/features.ts, checked by core's defineFeatures() here. The
 * table stores only the organization's on/off choice (`is_enabled`, with who
 * changed it in `updated_by`). A feature with no stored choice uses its
 * default; a key the registry does not define is off.
 */
import { defineFeatures, type Feature as CoreFeature, type FeatureDefinition } from '@obilabs/core'
import { pool } from '@/lib/db'
import { FEATURES } from '@/lib/features'

/** FEATURES in core's shape; throws at startup on a bad or repeated key. */
export const FEATURE_DEFINITIONS: readonly FeatureDefinition[] = defineFeatures(
  Object.values(FEATURES).map(f => ({
    feature_key: f.key,
    name: f.name,
    description: f.description,
    maturity: f.maturity,
    default_enabled: f.defaultEnabled,
  })),
)

type Db = { query: (sql: string, params?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }> }

/** The stored choices: feature_key → is_enabled. */
export async function featureChoices(orgId: string, db: Db = pool): Promise<Map<string, boolean>> {
  const r = await db.query(
    `SELECT feature_key, is_enabled FROM feature_flags WHERE organization_id = $1`,
    [orgId],
  )
  return new Map(r.rows.map(row => [String(row.feature_key), row.is_enabled === true]))
}

/** Whether a feature is on for the organization: its choice, else its default. */
export async function isFeatureOn(orgId: string, featureKey: string, db: Db = pool): Promise<boolean> {
  const r = await db.query(
    `SELECT is_enabled FROM feature_flags WHERE organization_id = $1 AND feature_key = $2`,
    [orgId, featureKey],
  )
  if (r.rows.length > 0) return r.rows[0].is_enabled === true
  return FEATURES[featureKey]?.defaultEnabled ?? false
}

/** Stores the organization's choice for a feature this build defines. */
export async function setFeature(
  orgId: string,
  featureKey: string,
  enabled: boolean,
  actorId: string,
  db: Db = pool,
): Promise<void> {
  if (!Object.prototype.hasOwnProperty.call(FEATURES, featureKey)) {
    throw new Error(`Unknown feature: ${featureKey}`)
  }
  await db.query(
    `INSERT INTO feature_flags (organization_id, feature_key, is_enabled, updated_by)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (organization_id, feature_key)
     DO UPDATE SET is_enabled = EXCLUDED.is_enabled, updated_by = EXCLUDED.updated_by`,
    [orgId, featureKey, enabled, actorId],
  )
}

/** Every feature in core's reply shape (features.list): the registry with the choices applied. */
export function featureList(choices: Map<string, boolean> = new Map()): CoreFeature[] {
  return Object.values(FEATURES).map(f => ({
    feature_key: f.key,
    name: f.name,
    description: f.description ?? null,
    maturity: f.maturity,
    is_enabled: choices.get(f.key) ?? f.defaultEnabled,
  }))
}
