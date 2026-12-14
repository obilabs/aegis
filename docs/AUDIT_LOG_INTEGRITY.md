# Audit log integrity

Aegis writes its audit trail to `audit_logs`, the shared table from
`@obilabs/core` (`sql/core/006_audit_logs.sql`, applied before
`database/init.sql`). The table is **append-only and tamper-evident, enforced
by the database**, not by application discipline. Core owns the mechanism and
its SQL header is the authoritative reference; this page is the operator view
for Aegis.

## What is enforced

| Operation | What happens |
|---|---|
| `INSERT` | Allowed. Core's `BEFORE INSERT` trigger sets `created_at`, assigns `chain_seq`, sets `hash_version = 1`, links `previous_hash` to the preceding row and computes `record_hash`. Callers cannot set any of these. |
| `UPDATE` | **Rejected** by `audit_logs_reject_update_delete` with SQLSTATE 23000 (`audit_logs is append-only: UPDATE refused`). |
| `DELETE` | **Rejected** by the same trigger. |
| `TRUNCATE` | **Rejected** by `audit_logs_reject_truncate`. |

A role that owns the table can disable a trigger, so the hash chain is what
makes tampering that gets past the trigger **detectable afterwards**.

Aegis adds one table of its own, `aegis_audit_cascades` (below), with the
same append-only triggers.

### Table privileges

Before the move to core, Aegis also revoked `UPDATE`, `DELETE` and `TRUNCATE`
on its own audit table. Core's tables carry core's privileges only (the
`check-core` CI job compares them), so Aegis no longer revokes anything on
`audit_logs`. If you run the application as its own non-superuser role, you
can take those privileges back yourself:

```sql
REVOKE UPDATE, DELETE, TRUNCATE ON TABLE audit_logs FROM aegis_app;
```

## Who a row names

| Who acted | `actor_type` | `actor_id` | `actor_email` | Also recorded |
|---|---|---|---|---|
| A signed-in person | `account` | the account | the account's email | |
| A personal API key | `api_key` | the key | none (the owner is read through the key) | `changes_after._audit.key_type` |
| A service key | `api_key` | the key | none | `key_type` |
| A vendor key | `provider` | the key | the person named in `X-Aegis-Acting-User-Email`, as reported | `_audit.action_ticket` (`X-Aegis-Action-Ticket`), `key_type` |
| An MTP pairing key | `provider` | the key | the MSP person named in `X-Aegis-Acting-User-Email`, as reported | `_audit.action_ticket`, `key_type` |
| Aegis itself (retention purge, rules with no actor) | `system` | none | none | |

`provider` is core's actor type (0.5.0) for an outside firm acting through a
vendor or MTP pairing key; core checks on insert that `actor_id` is such a key
of the row's organization. Provider actions are ordinary rows: append-only
and in the hash chain. There is no separate provider log.

Names are not stored. The Activity Log (`GET /api/v1/audit-logs`, core
`audit_logs.list`) reads them with core's read-time functions
`audit_log_actor_name()`, `audit_log_actor_email()`,
`audit_log_provider_name()` and `audit_log_changed_fields()`: an account (or
a personal key's owner) through `person_display_name()`, so the history of an
erased person reads "Deleted user" with no email; a provider as the email it
reported, with the key's name as `provider_name`. A failed action is
`outcome = 'failure'`, with the reason in `changes_after._audit.error`.

### Cascade revocation

When a pairing key is revoked with its cascade, the parent row
(`api_key.revoke_cascade`) and one row per child key and MSP account are
written in the same transaction as the revocation. Each child row is linked
to the cascade in `aegis_audit_cascades (audit_log_id, cascade_id)`, and the
cascade's queue row points at the parent (`cascade_revocation_queue.cascade_audit_id`).

## Verifying the chain

**SQL** (any install, no app needed):

```bash
docker exec aegis-db psql -U aegis -d aegis -c "SELECT * FROM verify_audit_logs_chain();"
```

**HTTP**, admin session required: `GET /api/v1/audit-logs/verify`.

**TypeScript**: `verifyAuditChain()` in `lib/audit-chain.ts`.

The result reports the **first** break:

| Field | Meaning |
|---|---|
| `ok` | Every row verified. |
| `checked_rows` | Rows inspected. |
| `first_break_id` / `first_break_seq` | The row where verification stopped. |
| `first_break_reason` | Why: the row's hash does not match (it was edited) or its link does not match (a row before it was removed or altered). |

## Limits (state these honestly, do not oversell)

- **A superuser can still tamper.** Disabling the trigger or
  `session_replication_role = replica` gets past the guard. The chain makes
  it detectable, not impossible.
- **Deleting the newest row(s) is undetectable** by a self-contained chain:
  there is no successor left to point at the missing hash. Detecting that
  needs an external anchor. Not implemented.
- **Nothing watches the verifier.** It answers when asked.
- **Backups are not covered.** Restoring an older dump rewinds history, and
  the chain still verifies because it is internally consistent.

## Cost

Appends are serialised by an advisory transaction lock. Nothing in Aegis
writes audit rows in a tight loop; the retention purge writes one row per
batch.

## Tests

- `database/tests/audit-immutability.integration.test.sql` (the `database`
  CI job): appends chain and the caller's chain fields are overwritten;
  UPDATE, DELETE and TRUNCATE are refused; no role is granted those
  privileges explicitly; an edited row and a deleted row are caught by the
  verifier; the field encoding is unambiguous; every payload field changes
  the hash; `aegis_audit_cascades` refuses changes and requires a real audit
  row.
- `lib/audit-logs.db.test.ts`: the actor of a session, personal key, vendor
  key and MTP pairing key row; the cascade's linked rows in one transaction,
  and none when it fails; the Activity Log names; chain verification.
