# Aegis - Database Schema

A fresh install is built in two steps, in this order:

1. **The core SQL** from `@obilabs/core` (`node_modules/@obilabs/core/sql/core`):
   organizations, people, accounts, roles, role_permissions, account_roles,
   companies, departments, job titles, locations, API keys, the Better Auth
   tables (`auth_*`, `two_factor`, `passkeys`) and the person-erasure
   function. `scripts/apply-core.mjs` applies it and records each file as
   `core/NNN` in `schema_migrations`.
2. **`database/init.sql`**: everything Aegis adds (tickets, assets, KB,
   services, ...) and its side tables keyed to the core rows
   (`aegis_person_details`, `aegis_account_details`,
   `aegis_account_preferences`, `aegis_organization_details`,
   `aegis_api_key_details`, ...).

`docker-entrypoint.sh` does both on an empty database; nothing is run by
hand. The CI `check-core` job fails if `init.sql` changes, drops or replaces
anything the core owns.

```bash
# By hand (what the entrypoint does)
psql -c 'CREATE EXTENSION IF NOT EXISTS vector'
DATABASE_URL=... node scripts/apply-core.mjs
psql -v ON_ERROR_STOP=1 -f database/init.sql
```

## Rules

- **Single organization.** One organization per installation.
- **References never orphan.** Every foreign key to organizations, people,
  accounts or companies is `ON DELETE RESTRICT` (or NO ACTION).
  `database/tests/restrict-and-roles.integration.test.sql` fails on any other.
- **Deleting a person is a soft delete** (`people.deleted_at`). Erasing their
  personal data is `aegis_erase_person(person, erased_by)`: it refuses a legal
  hold, clears the Aegis-only rows about the person and then calls core's
  `erase_person`, which anonymises the person, closes their account and
  writes the audit row. History (tickets, approvals, ...) keeps pointing at
  the anonymised person.
- **Roles** are core's `roles` / `role_permissions` / `account_roles`; a
  role's ticket access (own / team / all) is core's `roles.ticket_access`
  (NULL reads as own; the starting roles set it). Core's
  triggers decide who may grant a role.

## Regenerating init.sql

Build a database with the core SQL and the current `init.sql`, make the
change there, then:

```bash
pg_dump --schema-only --no-owner --no-privileges --exclude-schema=pgboss <db> \
  | node scripts/build-init-sql.mjs
```

The script replaces the dump section of `init.sql` and leaves out every
object the core SQL creates. Always `--exclude-schema=pgboss`: pg-boss
creates its own schema at runtime.

`init.sql` is never edited by hand. CI rebuilds the schema, pipes its dump
into `node scripts/build-init-sql.mjs --check` and fails on any difference.
The output leaves out the lines that change between runs (the `\restrict`
key and the pg_dump version), so the same schema always gives the same file.

## Tests

`database/tests/*.integration.test.sql` run against a fresh install in the CI
`database` job. Each runs inside a transaction that is rolled back.
