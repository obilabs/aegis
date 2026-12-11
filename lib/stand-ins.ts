/**
 * Stand-ins: someone who decides another person's approvals while they are
 * away. A stand-in is a row of delegation_transfers (the table behind
 * Settings > Delegation > Transfers); lib/request-routing.ts STAND_IN_ACTIVE
 * says when one counts.
 *
 * Two ways in, one set of rules:
 *
 *   - Settings > Delegation (administrators) creates a transfer for anyone.
 *   - My Account > "Away? Choose a stand-in" creates the person's OWN
 *     transfer of approvals only, and ends only their own.
 *
 * Both go through createStandIn / endStandIn, which check the people and
 * dates and write the audit row in the same transaction.
 */
import { pool } from '@/lib/db'
import { logAuditOnClient } from '@/lib/audit'
import { STAND_IN_ACTIVE } from '@/lib/request-routing'

type Refusal = { ok: false; status: number; error: string }

export interface NewStandIn {
  orgId: string
  /** The person who is away. */
  delegatorId: string
  /** The person who decides in their place. */
  delegateId: string
  /** 'approvals' for My Account; Settings > Delegation may pick others. */
  delegationType: string
  actions: string[] | null
  startsAt: string
  endsAt: string
  notifyOnAction: boolean
  reason: string | null
  /** Who pressed the button. */
  createdBy: string
  /** My Account: the person sets their own; no overlapping approval stand-in. */
  selfService: boolean
  actorIp?: string | null
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** A transfer of approvals (whatever the time): what STAND_IN_ACTIVE checks, without the dates. */
const COVERS_APPROVALS = `(dt.delegation_type IN ('approvals', 'all')
    OR (dt.delegation_type = 'specific_actions' AND 'approve_for' = ANY(dt.actions)))`

/** Check the people and dates, then insert the transfer and its audit row together. */
export async function createStandIn(input: NewStandIn): Promise<{ ok: true; row: Record<string, unknown> } | Refusal> {
  const refuse = (status: number, error: string): Refusal => ({ ok: false, status, error })
  if (!UUID_RE.test(input.delegatorId) || !UUID_RE.test(input.delegateId)) return refuse(400, 'Choose who is away and who stands in')
  if (input.delegatorId === input.delegateId) {
    return refuse(400, input.selfService ? 'You cannot be your own stand-in' : 'Delegator and delegate must be different users')
  }
  const starts = new Date(input.startsAt)
  const ends = new Date(input.endsAt)
  if (Number.isNaN(starts.getTime()) || Number.isNaN(ends.getTime())) return refuse(400, 'Choose a start and an end')
  if (starts >= ends) return refuse(400, 'Start date must be before end date')
  if (input.selfService && ends.getTime() <= Date.now()) return refuse(400, 'The end is already past')

  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    // Both people are accounts of this organization; the stand-in is active.
    const people = await client.query(
      `SELECT u.id, u.status, u.disabled_at, COALESCE(NULLIF(btrim(concat_ws(' ', u.first_name, u.last_name)), ''), u.email) AS name
         FROM users u WHERE u.organization_id = $1 AND u.id = ANY($2::uuid[])`,
      [input.orgId, [input.delegatorId, input.delegateId]],
    )
    const away = people.rows.find(r => r.id === input.delegatorId)
    const standIn = people.rows.find(r => r.id === input.delegateId)
    if (!away) { await client.query('ROLLBACK'); return refuse(400, 'That person is not in this organization') }
    if (!standIn || standIn.status !== 'active' || standIn.disabled_at) {
      await client.query('ROLLBACK')
      return refuse(400, 'The stand-in must be an active user')
    }
    if (input.selfService) {
      // One approval stand-in at a time, so it is clear who decides.
      await client.query(`SELECT pg_advisory_xact_lock(hashtext('stand_in:' || $1::text))`, [input.delegatorId])
      const overlap = await client.query(
        `SELECT 1 FROM delegation_transfers dt
          WHERE dt.organization_id = $1 AND dt.delegator_id = $2 AND dt.is_active = true AND ${COVERS_APPROVALS}
            AND dt.starts_at < $4 AND dt.ends_at > $3`,
        [input.orgId, input.delegatorId, starts.toISOString(), ends.toISOString()],
      )
      if (overlap.rows.length > 0) {
        await client.query('ROLLBACK')
        return refuse(409, 'You already have a stand-in for part of that time. End it first.')
      }
    }
    const res = await client.query(
      `INSERT INTO delegation_transfers (
         organization_id, delegator_id, delegate_id, delegation_type, actions,
         starts_at, ends_at, notify_on_action, reason, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       RETURNING *`,
      [input.orgId, input.delegatorId, input.delegateId, input.delegationType, input.actions,
       starts.toISOString(), ends.toISOString(), input.notifyOnAction, input.reason, input.createdBy],
    )
    const row = res.rows[0]
    await logAuditOnClient(client, {
      orgId: input.orgId, userId: input.createdBy,
      action: 'stand_in_created', actionCategory: 'create',
      entityType: 'delegation_transfers', entityId: row.id,
      entityName: `${standIn.name} stands in for ${away.name}`,
      newValues: {
        delegator_id: input.delegatorId, delegate_id: input.delegateId,
        delegation_type: input.delegationType, actions: input.actions,
        starts_at: starts.toISOString(), ends_at: ends.toISOString(),
        reason: input.reason, set_by: input.selfService ? 'self' : 'administrator',
      },
      actorIp: input.actorIp ?? null,
    })
    await client.query('COMMIT')
    return { ok: true, row }
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {})
    throw err
  } finally {
    client.release()
  }
}

/**
 * End a stand-in (it stops counting at once; the row stays as history).
 * With `ownOnly`, only a transfer where the actor is the person away.
 */
export async function endStandIn(opts: {
  orgId: string
  id: string
  actorId: string
  ownOnly: boolean
  actorIp?: string | null
}): Promise<{ ok: true } | Refusal> {
  if (!UUID_RE.test(opts.id)) return { ok: false, status: 404, error: 'Stand-in not found' }
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const res = await client.query(
      `UPDATE delegation_transfers dt SET is_active = false
        WHERE dt.id = $1 AND dt.organization_id = $2 AND dt.is_active = true
          AND ($4::boolean = false OR dt.delegator_id = $3)
        RETURNING dt.id, dt.delegator_id, dt.delegate_id, dt.starts_at, dt.ends_at`,
      [opts.id, opts.orgId, opts.actorId, opts.ownOnly],
    )
    if (res.rowCount !== 1) {
      await client.query('ROLLBACK')
      return { ok: false, status: 404, error: 'Stand-in not found' }
    }
    const r = res.rows[0]
    await logAuditOnClient(client, {
      orgId: opts.orgId, userId: opts.actorId,
      action: 'stand_in_ended', actionCategory: 'update',
      entityType: 'delegation_transfers', entityId: r.id,
      oldValues: { is_active: true },
      newValues: {
        is_active: false, delegator_id: r.delegator_id, delegate_id: r.delegate_id,
        ended_by: opts.ownOnly ? 'self' : 'administrator',
      },
      actorIp: opts.actorIp ?? null,
    })
    await client.query('COMMIT')
    return { ok: true }
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {})
    throw err
  } finally {
    client.release()
  }
}

const name = (a: string) => `COALESCE(NULLIF(btrim(concat_ws(' ', ${a}.first_name, ${a}.last_name)), ''), ${a}.email)`

/**
 * For My Account: the person's own approval stand-ins that are current or
 * upcoming (set by them or by an administrator), the people they stand in
 * for now, and the active users they may choose from.
 */
export async function myStandIns(orgId: string, userId: string) {
  const mine = await pool.query(
    `SELECT dt.id, dt.delegate_id, ${name('d')} AS delegate_name, dt.starts_at, dt.ends_at, dt.reason,
            (dt.created_by IS DISTINCT FROM dt.delegator_id) AS set_by_admin,
            ${STAND_IN_ACTIVE} AS active_now
       FROM delegation_transfers dt
       JOIN users d ON d.id = dt.delegate_id
      WHERE dt.organization_id = $1 AND dt.delegator_id = $2 AND dt.is_active = true
        AND dt.ends_at > now() AND ${COVERS_APPROVALS}
      ORDER BY dt.starts_at`,
    [orgId, userId],
  )
  const forOthers = await pool.query(
    `SELECT dt.id, ${name('a')} AS delegator_name, dt.starts_at, dt.ends_at
       FROM delegation_transfers dt
       JOIN users a ON a.id = dt.delegator_id
      WHERE dt.organization_id = $1 AND dt.delegate_id = $2 AND dt.is_active = true
        AND dt.ends_at > now() AND ${COVERS_APPROVALS}
      ORDER BY dt.starts_at`,
    [orgId, userId],
  )
  const people = await pool.query(
    `SELECT u.id, ${name('u')} AS name, u.email
       FROM users u
      WHERE u.organization_id = $1 AND u.id <> $2 AND u.status = 'active' AND u.disabled_at IS NULL
      ORDER BY 2`,
    [orgId, userId],
  )
  return { standIns: mine.rows, standingInFor: forOthers.rows, people: people.rows }
}
