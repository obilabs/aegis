# Aegis - AI Agent Instructions

**Single-tenant ITSM platform.** One organization per installation.

> **This repo was split out of the monorepo in 2026-08.** There is no parent
> `CLAUDE.md` above it. The universal security rules, terminology table and
> `PRINCIPLES.md` live in the **obilabs-platform** repo
> (`D:/personal-projects/obilabs/obilabs-platform`), as do
> `docs/compliance/legal-review-todo.md` and the openspec archive. Every "see
> root CLAUDE.md" pointer below means that repo.

## Commits and identity

These are org-wide standing rules (canonical: the private `obilabs/north-star` repo,
`PRINCIPLES.md` → Engineering). They are repeated here because this is where an agent
working in Aegis looks.

- Commit as `Michael Agu <36439190+openmoto@users.noreply.github.com>` (or your own
  GitHub noreply address). Never a personal webmail address: GitHub push protection
  and the shared hygiene workflow reject it.
- **No AI co-author trailers** (`Co-authored-by: Claude …`) and no "Generated with
  Claude Code" lines in commits or PR bodies. AI is a tool, not a per-commit author;
  AI-assisted development is disclosed once, in the README. `.claude/settings.json`
  in this repo turns that attribution off — keep it committed.
- Work on a branch and land it through a pull request. Never commit to, force-push or
  `git branch -f` `main`.
- This is a public repository: commit messages, PR titles and PR bodies use routine
  engineering wording. Never narrate a security finding in public; the reasoning
  lives in the private north-star repo.


## What Aegis IS

- Internal IT support for employees
- External product support for customers (NO billing)
- Self-hosted ITSM with data sovereignty
- Knowledge base with AI search
- Asset and inventory management
- Credential vault (AES-256 encrypted)
- Time tracking for reporting (export to external billing)

## The purpose every feature is judged by

**Aegis exists to reduce the admin's cognitive load** — in tickets, the
knowledge base, assets and everywhere else. Before adding a field, a setting or
a confirmation, apply these rules:

- **Default from context.** Fill a choice from where the person started and
  what Aegis already knows (creating inside a category files it there; a
  ticket from a known contact carries their company and location). Ask only
  when nothing sensible can be inferred.
- **Show the consequence, not another question.** Prefer a line that says what
  will happen ("Visible to: HR staff") over a dialog that asks the person to
  think it through.
- **Ask a person only where a mistake would expose something or cannot be
  undone** (widening access, deleting content, contacting a customer). Then
  make the choice explicit, with no pre-selected answer.
- **AI is optional and only proposes.** Everything works with no AI provider.
  When one is configured, it suggests with its reason, using what Aegis knows
  (categories, tags, departments, companies, similar records), not the text
  alone. It never widens access by itself.
- **A setting that saves nothing is worse than no setting.** Don't ship
  switches or screens with no storage behind them.

## What Aegis is NOT

- Billing/invoicing platform (that's aegis-mtp)
- Multi-tenant platform (that's aegis-mtp)
- RMM agent (that's aegis-rmm)
- MDM solution (that's aegis-mdm)

**If you see multi-tenant patterns, remove them.**

## Docker Testing

Two build paths, and the **tag tells you which one produced an image**. See
`obilabs-platform/CLAUDE.md` for the full rationale.

**Inner loop — build from source.** Fastest, costs nothing, and does not depend
on GitHub Actions being available (on 2026-08-21 it was not: the account hit its
billing limit and every build across all repos failed for four hours).

```bash
V=local-$(git rev-parse --short HEAD)
AEGIS_VERSION=$V docker compose build aegis
AEGIS_VERSION=$V docker compose up -d
docker compose logs -f aegis
```

The `local-` prefix is deliberate: an untagged local build takes the compose
default `0.1.0` and silently shadows the CI image of that name in your daemon,
so you test one artifact and ship another. Never `docker push` a `local-*` tag.

**Testing a CI build — pin `sha-<commit>`, never `latest`.**

```bash
AEGIS_VERSION=sha-<commit> docker compose pull && docker compose up -d
```

`AEGIS_VERSION` defaults to `0.1.0`, and **that default is a trap.** Since the
immutable-tag policy landed here, `main` publishes only `edge` and `sha-*`;
`latest` and `0.1.0` both froze at commit `283b4a1` on 2026-08-17 and have not
moved since (verified 2026-08-21 against the GHCR API). There are no `v*` tags in
this repo, so nothing will ever move them again. Pulling either SUCCEEDS and
gives you stale code with nothing reporting a problem — Verification Rule 2 in
its purest form. Set the var explicitly, every time.

**Wiping:** `docker compose down -v` wipes **nothing** here — Aegis uses bind
mounts, so `rm -rf ./data` is the only true wipe. And `--rmi all` deletes your
local build along with everything else; omit it in the inner loop.

## Database

- **Fresh install: the `@obilabs/core` SQL first, then `database/init.sql`.**
  The entrypoint runs `apply-core.mjs` (`scripts/apply-core.mjs`, records
  `core/NNN` in `schema_migrations`) and then `init.sql`; see
  `database/README.md`. `init.sql` is COMPLETE on its own: every old
  migration is folded in and `database/migrations/` is empty. Nothing from
  before the core move is carried over (no data-move code, no legacy copies);
  a database from an earlier build is refused at start.

  **People and accounts are core's tables.** `people` (staff and contacts),
  `accounts` (a person's sign-in; the Better Auth user), `roles` /
  `role_permissions` / `account_roles`, `companies`, `departments`,
  `job_titles`, `employment_types`, `locations` (country > region > city >
  site), `organizations`, `api_keys`, and Better Auth's `auth_sessions`,
  `auth_accounts`, `auth_verifications`, `two_factor`, `passkeys`. Columns
  only Aegis needs live in side tables keyed to the core row:
  `aegis_person_details`, `aegis_account_details`,
  `aegis_account_preferences`, `aegis_organization_details` (instance id,
  telemetry tier, settings), `aegis_api_key_details`,
  `aegis_person_embeddings`. A role's ticket access is core's
  `roles.ticket_access` (0.5.0). Never add a column or
  trigger to a core table: the CI `check-core` job fails.

  **Regenerating init.sql:** build a database (core SQL + current init.sql),
  change it, then `pg_dump --schema-only --no-owner --no-privileges
  --exclude-schema=pgboss <db> | node scripts/build-init-sql.mjs`. The
  script drops every core object from the dump. Always
  `--exclude-schema=pgboss`: pg-boss creates its own schema at runtime.
  DDL appended after the dump must be schema-qualified (`public.x`).

  **No unused tables.** Do not add a table without the code that uses it,
  and do not keep a safety copy of a table a change retires.
- **Migrations:** `database/migrations/` (empty today; applied by
  docker-entrypoint.sh after init.sql). Before v1.0.0, prefer changing
  init.sql.
- **Better Auth** uses core's tables (model and field mapping in
  `lib/auth.ts`). There is no `db:migrate`; never run the Better Auth CLI
  against this database. When upgrading `@obilabs/core`, a new required
  column with no default on `accounts` or an `auth_*` table must be declared
  in `lib/auth.ts`, or Better Auth's schema check stops all sign-in.

```typescript
import { pool, query, queryOne } from '@/lib/db';
```

## Related items (`item_links`, migration 107)

Every link between two items (asset, credential, contact, KB article, document,
ticket, ...) is one row in `item_links`, stored once in canonical order and read
from both sides. Read and write it ONLY through `lib/item-links.ts`
(`addLink`, `removeLinks`, `listLinks`, `countLinkedItems`); the order lives
there and in the table's CHECK. Triggers refuse a link across organizations or
client companies and audit every add and remove (pass `actor` so the audit row
names the person). A hard-deleted Aegis item's links are removed by a trigger
on that item's table; core tables carry no Aegis trigger, so hard-deleting a
location calls `removeAllLinksOf()` in the same transaction, and erasing a
person (`aegis_erase_person`) removes their 'contact' ends. Do not add a new
per-pair join table. Design: `docs/design/related-items.md`. Migration 108 moved
`asset_tickets` in too; a ticket's assets (ticket page, MTP `related_assets`) are
read through `lib/ticket-links.ts`.

Migration 109 adds **people roles**: `owner`, `sme`, `site_contact`,
`vendor_contact` (and `application_owner`, replaced by `service_owner` in 111), a fixed list (`PEOPLE_ROLES` in
`lib/item-types.ts`, mirrored by `item_link_people_role_types()`), each allowed
only between a contact and the item types listed there; every other role stays
free text. Use `listPeople` / `addPerson` / `removePerson` (API:
`/api/v1/items/[type]/[id]/people`). A soft-deleted contact keeps their
roles and shows as "(former)". `applications.owner_id` is gone.
`lib/item-types.ts` holds the types and roles without the database, for client
components.

Migration 110 adds the `catalog_item` type and the `catalog_item_owner` role
(`catalog_items.owner_id` is gone the same way), and request handling
on the service since 111. Migration 115 splits it: `services.approval_chain`
(who approves: `none` / `manager` / `service_owner` / `manager_then_owner` /
`it`; NULL = the organization default in
`aegis_organization_details.settings.request_approval_chain`, default `service_owner`) and
`services.request_handling` (who fulfils: `it_fulfils` / `owner_fulfils`).
`catalog_items.approval_chain` (same values; NULL = its service's, or the
organization default without an application) replaced
`catalog_items.requires_approval`; the portal APIs return a derived
`requires_approval` (`ITEM_CHAIN_SQL`). The chain is fixed at submit in
`service_requests.approval_chain`; read that, never the live setting, for a
submitted request. The requester is their contact: any account of
`requester_id` is the requester (`samePerson`).
The rules (no self-approval, missing approver or role off goes to IT with a
reason, nobody approves twice, compared by who decided (`decided_by`), stand-ins from `delegation_transfers`
(created only through `lib/stand-ins.ts`: Settings > Delegation, or the
person's own in My Account),
IT override with a reason, who may cancel) are pure functions in
`lib/request-routing.ts` (`resolveStep`, `nextStep`, `decideStep`,
`mayCancel`, `ROUTING_JOIN`, `fulfilmentAssignee`). Each step is resolved when
it starts and stored in `request_approvals` (`approver_kind`, `approver_id`,
NULL for IT, `route_reason`, `decided_by`, `delegated_from`; one waiting step
per request); never re-resolve a waiting step. Submit, decide and cancel go
only through `lib/request-decisions.ts`, which audits each and writes
notifications (`lib/notifications.ts`: only the person whose step it is, plus
the requester's outcomes; email after commit, never failing the request).
Every account has a person (`accounts.person_id`), and
`service_requests.requester_id` is a person.
`people.reports_to_id` is checked by `checkReportsTo()`
(`lib/people-directory.ts`, calling `aegis_check_reports_to`): no self, no
loop, a current person of the same organization.

Migration 111 is the **services model**: Vendor (`companies`) > `services`
(cloud / internal, vendor, `request_handling`, login URL) > `applications`
(`service_id` NOT NULL; what people request) and `licenses` (cost,
billing period, `seat_count`, renewal; seat kinds since 113, below). Item types
`service` and `license` replace `software` and `system`. The service owner is
the one `service_owner` link (resolved by `serviceOwnerUserId()`); a seat is a
`license_holder` link, so seats used is a count of links, never a stored
number. Read and write through `lib/services.ts` and
`/api/v1/settings/services/*` (Settings > Services). The old `software`,
`saas_services`, `user_service_access`, `service_owners` and the billing-style
`services` tables are gone (111 kept copies of those that held rows;
116 dropped the copies). Do not bring any of them back.

Migration 113: `licenses.seat_limit` is `fixed` (seat_count set),
`unlimited` or `not_entered` (CHECK keeps the two in step; never treat
not_entered as full), and `assigned_to` is `people` (license_holder contacts)
or `devices` (`device_license` links from assets, a fixed link role refused on
any other pair and on a license of the other kind by `item_link_check`).
Seats used is `SEATS_USED` and every seat display is `seatsLabel()`
(`lib/services-display.ts`). Retiring (`RETIRED_ASSET_STATUSES`) or deleting an
asset must call `releaseDeviceSeatsOfAssets()` in the same transaction;
`lib/device-seat-release-guard.test.ts` enforces it.

**Licenses are the paperwork** (what the organization pays for, entered by a
person); Helios keeps what Google and Microsoft report (`platform_licenses`),
and Aegis imports from neither. `licenses.seat_unit` is what one seat counts
(default `seat`). `licenses.source` and `item_links.source` (seat links
only) are `manual` (default) or the name of the integration that created the
row, with `external_id` and `last_synced_at`. **The sync rule** is enforced
by triggers (`licenses_sync_rule()`, `item_links_sync_rule()`): a sync is a
transaction that runs `SET LOCAL aegis.sync_source = '<integration>'`; it
adds, changes and removes only rows and seat links of its own source, never
a manual one, and never the fields a person enters (service, cost, currency,
billing period, renewal, notes). A person cannot change the fields a sync
fills (`SYNC_FILLED_LICENSE_FIELDS` in `lib/services-display.ts`, kept in
step with the trigger by `lib/license-sync-rule.test.ts`); the screen shows
them read-only. Source never changes. The license catalogue holds no prices.

**Which people roles are tracked** (Settings > People roles) is stored once, in
`aegis_organization_details.settings.people_roles_tracked`; a missing key means all.
`license_holder` is always tracked. Read it only through
`lib/people-role-settings.ts` (`trackedRoles`, `getTrackedRoles`, and
`roleTrackedSql` for queries such as `ROUTING_JOIN` and the owner lists). An
untracked role is hidden from People, Related and lists and refused on add and
remove; its links are never deleted. Routing ignores an untracked
`service_owner` / `catalog_item_owner`, so the request falls to IT.

The **Related panel** (`components/items/RelatedPanel.tsx`, API
`/api/v1/items/[type]/[id]/related`) shows an item's links grouped by type.
Who may see and change each type is decided once, in `lib/related-items.ts`,
with that type's own rule (KB visibility predicate, credentials permissions, folder
access, ticket access, staff); a link to anything the viewer cannot open is only
counted (`hidden`). People roles of items with a People section (asset,
service, license, application, catalog item, location, company) stay out of Related. A credential's "Used on
(N)" is the panel's `total` (list: `countRelatedItems`); delete and remove
confirmations use `LinkedItemsSummary`. Never add a second count.

## API Routes

**Every API route is under `/api/v1`**: the portal's own, settings, setup,
KB, AI, admin, features, support, files, health and the OpenAPI document
alike. One versioned surface, so a later `/api/v2` can be served and tested
beside it. The only exception is Better Auth at `/api/auth/*` (its catch-all
handler, nothing else). `lib/api-route-location.test.ts` fails on a route
anywhere else. No old-path redirects or aliases.

| Routes | Auth |
|--------|------|
| `/api/v1/*` | Session cookie, API key or Bearer token, per handler |
| `/api/auth/*` | Better Auth |

**Reply shapes are core's** (`@obilabs/core`): success `{ data }`, lists
`{ data, next_cursor }` honouring `limit` (1..500) and `cursor`, errors
`{ error: { code, message, details? } }` (core `errorReply`). Reply only
through `lib/api-reply.ts` (`ok`, `listReply` / `pageOf` after
`readListQuery`, `fail` and its shorthands); a core endpoint reads its body
with `readCoreBody` (core `parseCoreBody`) and answers the `CORE_ENDPOINTS`
shape, checked by a contract test with `parseCoreReply`
(`app/api/v1/features/features.contract.test.ts`). The shared guards
(`lib/access.ts`, `lib/require-admin.ts`, `lib/first-run-guard.ts`) refuse
with `guardRefusal` (the error shape). A request that cannot get a database connection
(`lib/db-availability.ts`: the pools wait 10 s) is a 503 `unavailable`, not a
500: the guards answer it, and a handler passes the caught error to
`serverError(message, error)`. `lib/api-v1-replies.test.ts` fails on a bare
`NextResponse.json` in a v1 route and calls every handler to check the
shapes; the MTP endpoints keep their own shape (wire contract).
`requireScope` refusals keep the old shape for MTP; a v1 handler on core
shapes converts them with `asCoreError`. Pages read replies with `lib/api-client.ts` (`api`, `apiPage`,
`apiAll`, `ApiError`), which returns `data` and throws the error shape.

**Access.** Every handler checks access (`lib/route-guards.test.ts`; the
handlers that need no guard are in `lib/route-access-allowed.ts` with the
reason). Integration endpoints call `requireScope`, which checks a session's
role permissions exactly like a key's scopes; a session or personal key sees
only the tickets its role's ticket access allows, and a session never
reaches `/api/v1/mtp/*`. `lib/v1-session-access.test.ts` calls every v1
handler as a member and fails if one answers, unless it is public, limited
to the caller's own rows, or listed there as a member's (with the reason).

**Tickets** are one surface for the portal and integrations
(`lib/ticket-list.ts`): `GET/POST /api/v1/tickets` and
`GET /api/v1/tickets/counts` take a session (any account; rows by its role's
ticket access, so a member sees and raises only their own) or a key holding
the scope (`checkScope`; a personal key also limited by its owner's ticket
access, an organization key sees the organization). The rows always go
through `getTicketAccessFilter`; never a second filter. The rest of
`/api/v1/tickets/[id]/*`, the queue, backlog, ticket statuses and types, and
tasks are browser-session handlers: a ticket outside the caller's access is
404, internal notes stay hidden from end users, reassignment and triage need
`hasTriage`. A team backlog item ends `done` or `dropped`; dropping needs a
reason (`drop_reason`, a CHECK on the table and a 400 in the API).

**Knowledge base and documents** are browser-session handlers under
`/api/v1/kb/*`, `/api/v1/documents/*`, `/api/v1/policies/*`,
`/api/v1/categories` (ticket categories) and `/api/v1/media`. The signed-in
KB home and search (`/api/v1/kb`, `/api/v1/kb/search`) and the anonymous
public site (`/api/v1/kb/public`, `/api/v1/kb/public/search`, public
articles only) are separate handlers. What a signed-in viewer may read is
decided only by `lib/kb-visibility.ts` or its database twin
`search_kb_articles_for_user()`. A document in a restricted
folder goes through `lib/folder-access.ts`. `app/api/v1/kb/kb-access.db.test.ts`
(CI database job) calls the handlers against a real database as a guest, a
member and a technician.

**Assets, records, credentials, requests** are under `/api/v1/assets`,
`/api/v1/applications`, `/api/v1/catalog`, `/api/v1/requests/*`,
`/api/v1/license-costs`, `/api/v1/credentials/*`, `/api/v1/domains`,
`/api/v1/certificates`, `/api/v1/networks`, `/api/v1/providers`,
`/api/v1/locations` and `/api/v1/items/[type]/[id]/{people,related}`.
`GET /api/v1/assets` is one list for the portal and integrations: a session
gets the portal's staff check, a key needs `assets:read` (a personal key's
owner must also be staff); writes and the asset detail take a session only.
`GET /api/v1/locations` is core's `locations.list` (`?type=site` for the
pickers); `POST /api/v1/locations/sites` makes a site from a name, city and
country. Each handler keeps its checks: the vault needs the credentials
permissions and audits every reveal, request decisions go only through
`lib/request-decisions.ts`, links only through `lib/item-links.ts` with
visibility from `lib/related-items.ts`.

**Portal and settings** endpoints are browser-session handlers.
Administration is under `/api/v1/settings/*`; where `@obilabs/core` names
the resource the route takes core's path: `/api/v1/roles`,
`/api/v1/api-keys`, `/api/v1/audit-logs` (the activity log, its export and
`/verify`), `/api/v1/job-titles/{id}` and
`/api/v1/settings/{email,telemetry}`. The job-title, email, telemetry and
audit-log `/verify` routes answer core's bodies
(`app/api/v1/settings/settings.contract.test.ts`); telemetry's tier, effective
consent and logs are Aegis's, at `/api/v1/settings/telemetry/details`. Roles
(`app/api/v1/roles/roles.contract.test.ts`) and the audit-log list
(`app/api/v1/audit-logs/audit-logs.contract.test.ts`) answer core's shapes
too; API keys keep Aegis's fields inside the core envelope until core has the
key details in `aegis_api_key_details`. The caller's own things are
`/api/v1/me/*` (personal keys, stand-ins), `/api/v1/notes`,
`/api/v1/notifications`, `/api/v1/dashboard/*` and `/api/v1/banners`;
`/api/v1/people/trash`, `/api/v1/people/bulk/*` and
`/api/v1/people/{id}/{restore,purge,legal-hold,impact}` are the deleted
people (administrators). Also `/api/v1/reports/*`, `/api/v1/operations/*`,
`/api/v1/search` and `/api/v1/ai/disclaimer`.

## Feature Flags (Already Built)

System in `lib/features.ts`. Categories: core, standard, advanced, enterprise, experimental. Maturity is `FeatureMaturity` from `@obilabs/core`: stable, preview, experimental (preview and experimental ask for an acknowledgement before they turn on). A feature that is not built is not in the list: there is no "coming soon".

- The registry is code (`FEATURES`, checked by core's `defineFeatures()` in
  `lib/feature-flags.ts`); the organization's choices are core's
  `feature_flags` rows (`is_enabled`, `updated_by`). No row = the feature's
  default. Read with `isFeatureOn()`, write with `setFeature()`; there is no
  registry table.
- API: core's `features.list` (`GET /api/v1/features`) and
  `features.update` (`PATCH /api/v1/features/{feature_key}`,
  `{ is_enabled }`, administrators only). The settings page asks for the
  preview / experimental acknowledgement before it sends the change.
- Single-tenant: flags apply to the one organization in this install

## AI Chat Security (Already Built)

System in `lib/ai-chat-security.ts`. Enforces data access policies per context level.

| Context | Access Level |
|---------|-------------|
| `end_user` | Own tickets + public KB |
| `technician` | All tickets + assets |
| `admin` | Full system access |
| `provider` | Scoped by contract |

Chat types: `user_support`, `admin_support`, `general`

## People Model

**People** (core `people`) are every person record: `person_type` is
`staff` (employees) or `contact` (customers, vendors, partners; only a
contact has a `company_id`). An **account** (core `accounts`) is a person's
sign-in; its `name` is copied from the person. Preferred name and pronouns
are on the person; display a person with `person_display_name(p)` /
`personNameSql`.

**The API is core's** (`lib/directory-sql.ts` builds the reply rows):
`/api/v1/people` (people.*; reading needs `people:read`, writing
`people:write` / `people:delete`), `/api/v1/companies` and
`/api/v1/departments` (staff; department changes `departments:write` /
`departments:delete`), `/api/v1/accounts` (the account list needs
`accounts:read`; staff pickers use `/api/v1/accounts/names`: id, person,
name and email of active or invited accounts; one account is your own or
`accounts:read`; roles, suspend and unsuspend need
`accounts:write` and the rules in `lib/account-changes.ts`) and
`/api/v1/accounts/invitations` (Aegis: person, role, MSP origin, one-time
set-password link). A person's `account_id` is filled only for a caller
with `accounts:read`. Derived figures are never in a core shape: they come
from counts endpoints beside the lists (`/api/v1/people/counts`,
`/api/v1/tickets/counts?by=person|company` for callers who see every
ticket, `/api/v1/assets/counts?by=company`). Seats given back by a delete
or suspension travel in the `X-Aegis-Released-Seats` header
(`lib/released-seats.ts`). VIP, primary, technical and billing flags and
tags are core columns on `people`; abbreviation, industry, support
contacts, account number and the account manager (`account_manager_id`, a
person) are core columns on `companies`.

**Companies** hold every outside organization: `customer`, `prospect`,
`vendor`, `partner` (core's `company_type`). The organization itself is not
a company (there is no `internal` company).

**Deleting** a person is a soft delete (`deleted_at`), only through
`lib/person-delete.ts` (`softDeletePerson`): in one transaction it also
suspends the person's account (sessions ended, `account.suspend` audited).
Only an owner deletes, changes or erases an owner, only an owner or admin an
admin, and the last owner stays (`lib/account-guard.ts`, `aegis_erase_person`).
An account's person is fixed at creation. **Erasing** their
personal data goes only through `lib/person-erasure.ts` →
`aegis_erase_person()`: refuses a legal hold, clears the Aegis-only rows
about the person, then core's `erase_person` anonymises them, closes their
account and writes the audit row. History keeps pointing at the
anonymised person. `lib/person-erasure.test.ts` fails if a new table
references people without being listed as kept or cleared.

**Account status** is core's: `invited`, `active`, `suspended` (with
`suspended_at` and a reason), `locked`, `deleted`. Only `active` signs in
(`lib/account-status.ts`); suspending ends the account's sessions (core
marks them ended, never deletes them). Blocking replaces Better Auth's
admin plugin, which is gone (no impersonation).

**Sign-in (core 0.8.0).** `lib/auth.ts` runs core's checks before Better
Auth signs anyone in, for password, email code, passkey and Google
(`lib/sign-in.ts`): the throttle (`core_sign_in_attempt`, one atomic call
that counts the attempt, never paired with `core_record_sign_in_failure`;
a 429 with Retry-After; while `second_factor_only` applies, a password
without a second factor and every email code answer exactly like a wait,
right or wrong) and `core_sign_in_refusal` (inactive account, disabled
provider, an account pinned to another method), each reading like a wrong
password or an unknown email. Passkeys and email codes are only for
accounts pinned to the password provider. Every session names
`product = 'aegis'`, its client kind, method and device; the cookie cache
is off and bearer tokens must be signed. A person's devices are
`/api/v1/sessions` (end one, end the others) and an administrator's
`/api/v1/accounts/{id}/sessions` (end all); core ends sessions on
suspension, password change, re-pin and provider disable, so code never
deletes from `auth_sessions`. Google is a core `sign_in_providers` row
(`social_google`, key `google`, made at startup from `GOOGLE_CLIENT_ID` /
`GOOGLE_CLIENT_SECRET`), and with it each internal organization domain gets
an internal rule pinning NEW accounts to Google (`ensureGoogleProvider`:
startup, setup, adding a domain; existing accounts and the setup owner keep
their pin). A Google sign-in for an internal domain needs the ID token's
`hd` to equal the email's domain and a verified email
(`googleProfileRefused`, core README step 9); every Google refusal lands on
`/signin` with one message. Google needs that `hd` check for every
sign-in, an internal rule covers its exact domain only (no subdomains), an
account links one Google identity only, and a password sign-up at a Google
domain is refused before anything is written. The caller's address (throttle,
Better Auth's rate limit) is `clientAddress`: the X-Forwarded-For entry
`AEGIS_TRUSTED_PROXY_HOPS` from the right (default 1, the bundled nginx), set
by the auth route as `x-aegis-client-ip`. Email-code resets, checks and
requests take the throttle too, and a refused password sign-in does the same
hash work as a wrong one. An administrator's password reset needs
`passwords:write` and `core_may_act_on_account`, and is audited.
Invitation and set-password links use `BETTER_AUTH_URL` only, never a
request header (`configuredPublicUrl` in `lib/setup-tokens.ts`); a local
address in production makes no link (start-up says why) unless
`AEGIS_ALLOW_LOCAL_URL=true`. `lib/sign-in.db.test.ts` drives each refusal.
Every session records the second factor it was completed with
(`auth_sessions.second_factor`, Better Auth field `secondFactor`).

**The emergency account (core's `recovery` role, `lib/recovery.ts`).** One
per organization, exclusive (no other role), pinned to password, two-factor
required; a trusted device never skips its code. Set up, removed and replaced
only by an owner on Settings > Emergency access (`/api/v1/recovery`); role
pickers never offer it (`setAccountRoles` refuses it). `auth.api.getSession`
is wrapped (`withoutRecoverySessions`) so its session is nobody to every
handler; only `requireRecoverySession` (`lib/recovery-guard.ts`, using
`getSessionIncludingRecovery`) reads it, for its list and three powers
(`/api/v1/recovery/accounts/{id}/{reset-sign-in,sign-in-provider,owner}`,
each passing the session id to core). Its screen is `/portal/recovery`. Every
recovery audit row is emailed once to every owner and admin
(`aegis_recovery_alerts` claims it, one transaction per row, committed only
when every email was queued; swept after each action, at startup and every
five minutes) and shown as a banner until an administrator acknowledges it
(`aegis_recovery_acknowledgements`, audited `recovery_alert.acknowledge`).
A reset of an owner's sign-in changes nothing unless its set-password email
is queued in the same transaction. Its session is refused on every Better
Auth endpoint except reading the session and signing out (`hooks.before`),
it gets no email code to reset its password, and only an owner suspends,
unsuspends, deletes, edits or erases it or its person (`lib/account-guard.ts`;
each a recovery audit row, alerted). The 90-day test reminder and
`/api/v1/security-recommendations` come from core. The access matrix has it
as a caller refused everywhere but its own routes.

Customers CAN submit tickets. No invoicing -- export time entries for external billing.

## Groups

**People groups are core's** `groups` / `group_members` / `group_rules`
(`membership_type` `assigned` | `dynamic`, `rule_logic` `and` | `or`). A
member is a person (`person_id`, RESTRICT), never an account. There is no
`is_active` and no stored member count: inactive means removed. Members are
added and removed ONLY through `aegis_add_group_member` /
`aegis_remove_group_member` (hard DELETE plus an `audit_logs` row holding the
removed row); `aegis_evaluate_group` applies the rules through them, and
`aegis_delete_group` removes each member audited before deleting.
`lib/groups-static.test.ts` fails on any other DELETE from `group_members`.
Rule fields are a whitelist (`aegis_group_rule_fields()`, mirrored by
`lib/group-fields.ts`; `lib/group-fields.test.ts`).

**All staff** is the one built-in group (`groups.builtin_key = 'all_staff'`,
guarded by a row in `aegis_builtin_group_guards`; created by
`ensureBuiltInGroups` at setup and every startup). Its members are computed,
never stored: every `staff` person not deleted. Read any group's members with
`aegis_group_person_ids(group)` and a person's groups with
`aegis_person_group_ids(person)`; never read `group_members` directly for
membership. It cannot be deleted (RESTRICT from `aegis_builtin_group_guards`, and
`aegis_delete_group` refuses); renaming and editing are refused in the routes
(`lib/group-routes.ts`), because core tables take no Aegis trigger. A KB
article's group audience is `kb_articles.visible_to_groups` (private
visibility), checked in both `search_kb_articles_for_user` and
`kbVisibilityPredicate`.

**Asset groups stay Aegis-only**: `aegis_asset_groups`,
`aegis_asset_group_members`, `aegis_asset_group_rules`, same functions with
`asset` in the name. Routes for both kinds are one set of handlers
(`lib/group-routes.ts`) under `/api/v1/groups` (core's group, member and
rule shapes) and `/api/v1/asset-groups`; each route file checks the
permission first.

## MTP pairing model (unified into api_keys 2026-06-09)

External MSPs running Aegis MTP poll this client via `/api/v1/mtp/*`
with a bearer key issued from the unified `/portal/settings/api-keys` page
(key type "Aegis MTP pairing"). There is no `/portal/settings/integrations/mtp`.
Storage: core's `api_keys` table with `key_type = 'mtp_pairing'`.

Two security gates protect the key:

1. **Time-bounded pairing window.** Issuance opens a 15-min window
   (`api_keys.pairing_window_expires_at`). Outside the window,
   `/handshake` refuses with 401 even if the key is otherwise valid.
   An `extendPairingWindow()` helper exists in `lib/mtp-pairings.ts` but NO HTTP
   route exposes it — today an expired window means issuing a new key.
2. **Single-use binding.** The first successful `/handshake` atomically
   sets `paired_at` + `paired_from_ip` + `paired_user_agent`.
   Subsequent `/handshake` calls refuse with `kind: 'already_paired'`.

**Why both gates and not just one:** the window stops a key that's been
sitting in someone's inbox for a week from being used at all; the
single-use binding stops a key that's already in legitimate use from
being re-paired by an attacker who got it later. Together they bound the
attack surface to roughly "a key intercepted IN FLIGHT and paired before
the legitimate MTP did" — much narrower than the original "anyone with
the key, forever" model.

**Every other `/api/v1/mtp/*` endpoint needs a paired key.**
`validateApiRequest` (`lib/api-auth.ts`) refuses a pairing key whose
`paired_at` is NULL with 403 `not_paired`, before any scope check; only
`/handshake` (which does not go through it) takes an unpaired key. So an
unpaired key, inside its window or after it closed, reads and writes
nothing, and revoking it (Settings > API keys) is all that is left to do.
Once paired, the window no longer matters: the MTP polls until the key
is revoked or expires. `/api/v1/mtp/*` takes **only** `mtp_pairing`
keys: a personal, service or vendor key gets 403
`forbidden_for_key_type` whatever its scopes, and a session gets 403
`forbidden_for_session` (`lib/key-type-paths.ts`,
`PATH_PREFIX_KEY_TYPE`). `app/api/v1/mtp/mtp-key-access.db.test.ts`
covers both. MTP always handshakes before it stores a client, and polls
only stored clients.

**Extended poll response + JIT detail endpoint (added 2026-07-20,
`mtp-poller-extension-sla-triage`).** The list response
(`/api/v1/mtp/tickets`) is now an ADDITIVE superset: each recent ticket
also carries `sla_first_response_deadline`, `sla_resolution_deadline`,
`sla_status` (computed per request), `triage_score`, `body_preview`
(HTML-stripped, email/phone-redacted, 200 chars), `queue_id`,
`queue_name`, and `escalation_context`. All new fields are nullable —
`queue_*` and `escalation_context` stay null until
`msp-label-scoped-visibility` (Phase B) ships `ticket_queues` /
`ticket_queue_transitions`. Never rename or remove an existing field
here; legacy MTP installs must keep parsing (wire-compat is indefinite).

New endpoint `GET /api/v1/mtp/tickets/[id]` is the JIT single-ticket
detail view. It returns the list-shape fields PLUS `body` (full),
`thread` (comments + internal notes + status/assignment/queue events,
`?thread_limit` default 20 / cap 100, oldest-first), `related_assets`
(≤10, `{name, warranty_expire, is_important}`), and `available_actions`
(server-computed booleans). The minimal write path SHIPPED
2026-08-16, so `comment` / `status` / `assign` compute TRUE when the pairing key
holds `tickets:write`; `escalate` and `close` stay false until Phase B ships
queues and the close grant. Do not assume these are always false — pairing keys
can already write.. Two rules that differ from the list endpoint:
- It requires actor-assertion headers **even though it's a read** —
  `requireScope(req, 'tickets:read', { requireActorAssertion: true })`
  → 412 `missing-action-context` when absent. A full body/thread pull
  must be attributable to a specific MSP tech.
- Thread visibility is filtered server-side via
  `lib/mtp-thread-filter.ts#filterThreadForCaller` (D8: another MSP's
  internal notes are hidden by default). `lib/mtp-available-actions.ts#computeAvailableActions`
  computes the action set. Out-of-org / (Phase B) out-of-queue tickets
  return **404, not 403** — never leak existence.

**Wire format:** pairing keys use the standard `aegis_*` prefix —
same format as every other API key. The `key_type` column on
api_keys is what distinguishes a pairing key from a personal /
service / vendor key. There is no separate prefix
namespace.

**For agents:** when modifying anything in `lib/mtp-pairings.ts`,
preserve the atomic-claim pattern in `completeHandshake()`. Two
concurrent handshakes (legit MTP + attacker who has the key) MUST end
with exactly one paired_at set, not two. The `WHERE paired_at IS NULL
AND pairing_window_expires_at > NOW()` predicate inside the UPDATE is
the race-prevention mechanism — don't refactor it into a SELECT-then-
UPDATE pattern. This survived the migration 092 storage move and
MUST continue to survive any future refactor.

**`paired_from_ip` is advisory, not authenticated.** It comes from
leftmost X-Forwarded-For (or X-Real-IP), which an upstream proxy can
forge. Surface it in audit views as "claimed source IP," don't use it
as an authorization input. The real auth check is the bearer token +
single-use binding.

**Don't reintroduce `mtp_pairings`** as a separate table. The
unification (api-keys-mtp-unification, 2026-06-09) merged it into
`api_keys`. Adding a parallel table reintroduces the two-surface
ergonomic mess we just fixed.

## Ticket Status Mapping

All statuses map to three core states: `open | pending | closed`. Workflow rules use `mapped_state`, not frontend status names. Organizations define custom statuses mapped to these three states.

Priorities: `low` (5d), `medium` (2d), `high` (1d), `urgent` (4h), `critical` (1h)

## Key Files

| File | Purpose |
|------|---------|
| `lib/auth.ts` | Better Auth config on core's tables (email, Google SSO, 2FA, passkeys, bearer, email OTP; no admin plugin). New accounts go through `lib/new-account.ts`. API keys are CUSTOM, see `lib/api-keys.ts` / `lib/api-auth.ts` |
| `lib/roles.ts` | Roles: `STARTING_ROLES` (core built-in roles + HR), shape `{ permissions, ticket_access }`, `permits()`, `canTriage()`, the SQL helpers (`roleShapeSql`, `accountIsAdminSql`, `accountCanTriageSql`). Client-safe (no DB) |
| `lib/role-store.ts` | Every write to roles and grants: `saveRolePermissions`, `syncBuiltInRoles` (setup and every startup), `grantBootstrapOwner`, `grantSignupDefaultRole`, `setAccountRoles` |
| `lib/person-erasure.ts` | Erasing a person (`aegis_erase_person`) and its refusals |
| `lib/groups.ts`, `lib/group-routes.ts` | People groups (core) and asset groups: the built-in All staff group, the route handlers for both kinds |
| `lib/permissions.ts` | RBAC checks against the database: `hasPermission(userId, 'thing:verb')`, ticket access levels |
| `lib/sla.ts` | SLA clock computation (read-only, works with DB trigger) |
| `lib/db.ts` | Pool + query helpers (`pool`, `query`, `queryOne`) |
| `lib/features.ts` | Feature flag registry and evaluation |
| `lib/ai-chat-security.ts` | AI access control by context level |
| `lib/email-queue.ts` | Email queue (pg-boss); worker dispatches via `@obilabs/email` |
| `lib/email-settings.ts` | Email provider config (encrypted), `sendViaConfiguredProvider`, audit |
| `lib/support-prompt.ts` | AI support prompt templates |
| `lib/api-auth.ts` | External request validation (Bearer + session); returns `ApiAuthContext` with `keyType` + `permissions: AegisPermission[]` (a session's role permissions; a personal key's scopes cut to its owner's role) |
| `lib/require-scope.ts` | THE chokepoint for every key-authenticated `/api/v1/*` handler; enforces core's `hasPermission()` AND the actor headers for vendor and MTP pairing keys |
| `lib/api-reply.ts` | Every v1 reply in core's shapes (`ok`, `listReply`, `fail`, `readListQuery`, `readCoreBody`, `guardRefusal`) |
| `lib/api-client.ts` | The pages' side: `api()` returns `data`, throws `ApiError` from the error shape; `apiAll()` follows `next_cursor` |
| `lib/api-key-scopes.ts` | `userMaxScopes()`, `personalKeysForUser()`, `intersectScopes()`; `PERSONAL_KEY_QUOTA=5` |
| `components/ui/Button.tsx` | THE button primitive. Variants: primary / secondary / danger / ghost. `whitespace-nowrap` + `flex-shrink-0` baked in — text can't wrap. |
| `components/ui/Modal.tsx` | THE modal primitive. Top-anchored scroll pattern baked in (no `items-center` escape hatch — that's the cut-off bug). Sub-components: `Modal.Header` / `Modal.Body` / `Modal.Footer`. |
| `components/ui/Badge.tsx` | THE badge primitive. Semantic tones: brand / blue / amber / red / slate / purple / emerald. |
| `components/VendorFooter.tsx` | Outbound help link to apps/web. No funding or payment prompts (lib/no-funding-asks.test.ts). Driven by `NEXT_PUBLIC_VENDOR_URL`. Hidden on standalone pages. |
| `middleware.ts` | Route protection and auth |

## Email — provider abstraction (added 2026-05-13)

Outbound email uses `@obilabs/email` (published npm package) — six pluggable
providers (gmail-relay default, gmail-smtp, resend, ses, sendgrid,
smtp). Config stored in `email_settings` (one row per org, AES-256-GCM
envelope encrypted via `AEGIS_SECRETS_KEY`). Worker in
`lib/email-queue.ts` dispatches every send through
`sendViaConfiguredProvider()` in `lib/email-settings.ts`. Every attempt
records to `email_attempts`.

- **Don't** add a new provider here. `@obilabs/email` is a PUBLISHED npm package
  (a dependency of this repo, not a workspace folder) — new providers go in its
  own repo. Vendoring a copy here would fork the provider abstraction.
- **Don't** read SMTP_* env vars (deprecated; 30-day grace, then removed)
- **Don't** call provider SDKs directly — always go through `getProvider().sendEmail()`
- **Do** fail-loud user-facing flows when `isEmailConfigured()` returns false (see `lib/auth.ts` forget-password handling for the pattern)

## UI primitives (added 2026-06-09)

apps/aegis has three canonical UI components in `components/ui/`:

- **`<Button>`** — `variant` (primary / secondary / danger / ghost),
  `size` (sm / md / lg), `leftIcon`, `rightIcon`, `isLoading`.
  Forbidden to roll your own `<button>` with
  `bg-brand-600 hover:bg-brand-700 ...` — use this. The component bakes
  in `whitespace-nowrap flex-shrink-0` so the wrap bug Mike hit on
  2026-06-05 can't recur.

- **`<Modal>`** — `open`, `onClose`, `size` (sm/md/lg/xl),
  `closeOnEscape`, `closeOnBackdrop`. Sub-components:
  `<Modal.Header>` / `<Modal.Body>` / `<Modal.Footer>` for consistent
  spacing. Forbidden to roll your own `fixed inset-0 bg-black/50 ...`
  wrapper — use this. The top-anchored scroll pattern is baked in
  (no `items-center` escape hatch); reviving the cut-off bug requires
  patching the primitive directly.

- **`<Badge>`** — `tone` (brand / blue / amber / red / slate / purple
  / emerald) + `leftIcon`. Replaces the ad-hoc TYPE_COLOR /
  CONTEXT_COLOR / PERMISSION_COLOR maps.

Usage:
```tsx
import { Button } from '@/components/ui/Button'
import { Modal } from '@/components/ui/Modal'
import { Badge } from '@/components/ui/Badge'

<Button leftIcon={<PlusIcon />} onClick={open}>Create</Button>

<Modal open={isOpen} onClose={close} size="lg">
  <Modal.Header>...</Modal.Header>
  <Modal.Body>...</Modal.Body>
  <Modal.Footer>...</Modal.Footer>
</Modal>

<Badge tone="amber">Pending</Badge>
```

Migration status (2026-06-09): the api-keys admin + account pages
were migrated as the canonical reference. Remaining sites
(`settings/company-email`, `settings/domains`,
`settings/kb-contributors`, `settings/knowledge-base`,
`setup/wizard`, plus 11 modal sites and assorted badge sites) are
follow-up work. New code MUST use the primitives starting now.

## Portal navigation + vendor outbound links (added 2026-06-09)

apps/aegis is the self-hosted ITSM portal. Owner-facing surfaces
(licensing, marketing pages) live in apps/web at the
vendor URL — NOT here. To link from apps/aegis to apps/web for
those concerns, use the `VendorFooter` component already wired into
`app/portal/layout.tsx`, driven by `NEXT_PUBLIC_VENDOR_URL` (default
`https://api.obilabs.dev`). Set the env var to an empty string to
hide the footer entirely on air-gapped installs.

- **Don't** add `/portal/billing` — billing is MTP scope, not
  apps/aegis. The pattern was deleted 2026-06-09.
- **Don't** add `/portal/instances` — instances belong on apps/web
  (owner's licensing surface). Deleted 2026-06-09.
- **Don't** add `/portal/vendors` — vendors were merged into
  `companies` per the people model rework; the vendors entity no
  longer exists as a distinct route. Deleted 2026-06-09.
- **Don't** add a Settings landing tile whose `href` doesn't resolve
  to a real `page.tsx`. The CI gate
  `Verify Settings landing links resolve` in `.github/workflows/ci.yml`
  catches this — if you add a tile for a feature still in flight,
  the page MUST exist as at least a stub first. (The gate ran in
  `build-aegis.yml` before the repo split, i.e. only on push-to-main;
  it now runs per-PR, since a gate that fires after merge has already
  let the bug in.)
- **Do** use `VendorFooter` for any outbound link from apps/aegis
  to apps/web. Never hardcode `https://api.obilabs.dev` in a
  component — the env var is the source of truth.

## API keys — typed + scoped (added 2026-06-05)

Every `api_keys` row (core table) has a `key_type`:

| Type | Owner | Audit contract |
|------|-------|----------------|
| `personal` | `account_id` (set) | Bearer key acts as the account, only while it is active; scopes capped by `userMaxScopes()` at issuance and again at every use (a demoted owner's key loses the dropped scopes at once) |
| `service` | org-owned | Bearer key acts for the organization (scripts, integrations); no actor headers |
| `vendor` | org-owned | An outside firm's key. Every write/delete REQUIRES `X-Aegis-Action-Ticket` + `X-Aegis-Acting-User-Email` per call |
| `mtp_pairing` | org-owned | Bespoke handshake + single-use binding (see "MTP pairing model"). Writes/deletes need the same two headers as `vendor`; reads are header-free |

Aegis-only key columns (`parent_key_id`, `ai_context_level`, provider
fields) are in `aegis_api_key_details`.

Scope vocabulary is the Aegis permission list in `@obilabs/core`
(`AEGIS_PERMISSIONS`, `thing:verb` shape, e.g. `people:read`, `ai:write`):
the same names a role holds, so a personal key is capped by its owner's
role. Validate with `AegisPermissionSchema` (`lib/roles.ts`). Old names
(`users:read`, `ai_chat`, `ticket_read`) are refused; never reintroduce them.

**Roles.** Core's `roles`, `role_permissions` (core permission names) and
`account_roles` (an account may hold several; the widest wins). Ticket
access (`own` / `team` / `all`) is core's `roles.ticket_access` (NULL reads
as `own`; the starting roles set it), not a permission; triage = `admin:full` or ticket access `all` (`canTriage`).
Administrator = holds `admin:full`. The starting roles (core's built-in
owner, admin, technician, reader, member, plus HR as an ordinary role) are
defined once in `lib/roles.ts`; `syncBuiltInRoles` gives the built-ins those
permissions at setup and every startup. The person who runs setup is the
owner (core's one bootstrap grant). A self-signup gets its email domain's
default role from core's `sign_in_domains` (member when no rule names one;
a default other than member needs a verified email, else member when the
rule allows it), never admin or owner (`grantSignupDefaultRole`, from
Better Auth's `user.create.after`; core allows the default without a
granter). No sign-up
before setup is complete; an email already on a person in the directory is
refused (ask IT for an invite), except a person left by an unfinished
sign-up (`aegis_person_details.signup_pending`). Its email
domain decides the person: core's rule for the domain (internal = staff,
external = a contact with no company), else one of `organization_domains` =
staff, any other (open signup only) = a contact with no company. `lib/signup-member.db.test.ts`
covers it. Built-in roles cannot be renamed,
deleted or changed. **Only an active owner or admin grants roles, only an
owner grants owner, nobody grants themselves** (core triggers; a custom role
holding `admin:full` does not count). Check a permission with
`requirePermission(request, 'thing:verb')` (routes) or
`hasPermission(userId, 'thing:verb')`; `lib/roles.test.ts` fails on a name
core does not know. Audit actions are `thing.verb`
(`lib/audit-action-names.test.ts`).

**Audit log** is core's `audit_logs` (append-only, hash-chained by core's
triggers). Write through `lib/audit.ts` only: `logAudit()` (fire and
forget) or `logAuditOnClient()` inside a transaction. The actor is an
`account`, an `api_key` (personal or service key; no email stored), a
`provider` (a vendor or MTP pairing key: actor_id the key, actor_email the
person the provider reported, plus the action ticket; build it with
`apiAuditActor()`), or `system`. MSP and vendor actions are ordinary
`audit_logs` rows; there is no separate provider log. Names are never
stored; the Activity Log (`lib/activity-log.ts`) reads them with core's
`audit_log_actor_name()` / `audit_log_actor_email()` /
`audit_log_provider_name()` / `audit_log_changed_fields()`. See
`docs/AUDIT_LOG_INTEGRITY.md`.

**Don't:**
- Inline-check `permissions.includes(...)` in a v1 handler. Use
  `requireScope(req, 'tickets:read')` — `hasPermission()` resolves the
  `admin:full` wildcard there and nowhere else.

**Do:**
- Reach for `lib/api-key-scopes.ts` helpers for any user/scope-ceiling
  reasoning. `intersectScopes()` is the single place scope-capping
  logic lives.
- Surface dropped scopes in API responses so callers know which
  requested scopes were clipped.

## FK design — never orphan identity references (added 2026-07-03)

Per `PRINCIPLES.md` #8 (References never orphan): FOREIGN KEY columns
pointing at organizations, people, accounts or companies (and
`providers`) MUST use `ON DELETE RESTRICT` or `NO ACTION`, never
`ON DELETE SET NULL` and never `ON DELETE CASCADE`.
`database/tests/restrict-and-roles.integration.test.sql` fails on any other.

Rationale: deletion of an identity entity is a soft-delete
(`deleted_at` timestamp). The row survives; queries filter it out from
active-user lists; references remain intact so history reads as
"Created by John Smith (former user)" instead of NULL or "[deleted]".
Erasure is an explicit admin action that anonymises the person in place
(`aegis_erase_person`, see People Model) — see
`docs/compliance/legal-review-todo.md` for the jurisdictional context.

Examples of correct patterns already in the codebase:

- `tickets.created_by → accounts(id) ON DELETE RESTRICT` ✓
- `provider_audit_log.provider_id → providers(id) ON DELETE RESTRICT` ✓

**Don't:**

- Add `ON DELETE SET NULL` on a FK to `organizations`, `people`,
  `accounts`, `companies`, or `providers`.
- Write a migration that adds `ON DELETE CASCADE` to any FK pointing
  at an identity entity — deleting a user should never delete their
  historical tickets or KB contributions.
- Use `session.user.id` or similar in a Zod schema without also
  filtering out ghosts (`WHERE deleted_at IS NULL`) at the query
  layer.

**Do:**

- Add `deleted_at TIMESTAMPTZ NULL` to any new identity-shaped table, and
  list any new reference to people in `lib/person-erasure.ts` (kept or
  cleared).
- When adding a FK to an identity entity, use `ON DELETE RESTRICT`
  and let the admin resolve references at delete time.
- Include ghosts in JOIN-driven display queries so history renders
  the person's former display fields.

## Docker Compose — one file, no drift (added 2026-07-03)

`apps/aegis/docker-compose.yml` is the SAME file on prod as it is in
the repo. Every difference between environments lives in `.env` via
the documented knobs (`BIND_HOST`, `PORT`, `AEGIS_VERSION`,
`POSTGRES_PASSWORD`, secrets, etc.). Prod deploy = `scp docker-compose.yml`
followed by `docker compose down && docker compose up -d`.

**Why:** the compose drift caused a silent-fail bug on 2026-06-14
(AEGIS_SECRETS_KEY not forwarded → email save returned 500 without a
clear reason). Enforcing "prod = repo" means any env var we add to the
repo compose flows into prod automatically on the next pull, and there
is one file to reason about.

**Don't:**
- Edit `~/aegis/docker-compose.yml` on prod directly. Change the repo
  copy, PR the change, then redeploy.
- Add a service that only exists on prod (use compose profiles instead
  — see `docling` for the pattern).
- Hard-code a LAN IP or host-specific value in the compose file. Use
  `${BIND_HOST}` / other env knobs and set them per-host in `.env`.

**Do:**
- Add new operator-tunable values as `${VAR:-default}` in the compose
  file, then document in `env.example`.
- Use `./data/{postgres,redis,minio}` bind mounts (root CLAUDE.md
  rule) — never named volumes. `docker compose down` doesn't touch
  the data dirs; `rm -rf ./data` is the only true wipe.
- Use hyphenated container names (`aegis-nginx`, `aegis`,
  etc.) — matches the root CLAUDE.md `{project}-{service}` convention.

## Admin seeding (two-mode pattern, added 2026-06-14)

`ADMIN_PASSWORD` is the routing knob between two deploy flows:

- **Empty (default):** `scripts/seed-admin.mjs` exits without seeding.
  Operator lands at `/portal/setup` in the browser, creates the first
  admin inline. No admin secret in `.env`.
- **Set:** Admin is seeded from `ADMIN_EMAIL`/`ADMIN_PASSWORD`/
  `ADMIN_NAME`; a seeding error exits non-zero and stops the container
  (CI's "Admin seeded from ADMIN_PASSWORD" step). Sign-in works immediately; first browser visit jumps
  straight to the org wizard.

There is no `ChangeMe123!` fallback — leaving `ADMIN_PASSWORD` empty
means "I'll set it in the browser," not "seed me an insecure default."
The pre-2026-06-14 default was a security hazard and is gone.

**First-run setup token (added 2026-09-13).** While setup is not complete,
claiming the instance needs a one-time token (`lib/first-run-token.ts`):
generated at startup by `instrumentation.ts` (or on the first
`/api/v1/setup/status` call), logged as `setup token: …`, saved to
`${AEGIS_SECRETS_DIR}/setup-token`, pre-settable via `AEGIS_SETUP_TOKEN`.
The first `/sign-up/email` (hooks.before, zero accounts) and
`/api/v1/setup/complete` require it in the `x-aegis-setup-token` header
(constant-time compare); `complete` deletes it once every default is in
place. Setup stays open until then, so a failed `complete` can be sent again
(`lib/setup-complete.ts`). The first sign-up creates the
organization (placeholder name), the person and the account; `complete`
names the organization, sets `setup_completed_at`, creates the starting roles
and makes that account the owner. Don't add a first-run
endpoint that skips `requireSetupToken()`.

**Don't:**
- Reintroduce a default password fallback. Empty MUST mean "skip seed."
- Wire ADMIN_PASSWORD into any other surface — it's purely a deploy-
  time bootstrap. Once the admin exists, the value is irrelevant.

**Do:**
- Surface both modes in `env.example` + `README.md` so operators
  understand the choice.
- Remember the telemetry consent step in the wizard is non-bypassable
  in either mode — pre-seeding does NOT skip it.

## Telemetry consent (added 2026-06-11)

Aegis phones home via two paths today:

- `lib/license-heartbeat.ts` (recurring `/api/instances/validate` to
  apps/web every 20 min — also doubles as heartbeat-audit appender)
- `lib/telemetry.ts` (`sendTelemetry()` — tier-based opt-in: Tier 0
  install ping, Tier 1 setup snapshot, Tier 2 usage heartbeat)

Both senders are gated by `lib/telemetry-consent.ts`:
`getEffectiveTelemetryState()` resolves `TELEMETRY_ENABLED=false` env >
`telemetry_settings.enabled` DB row > default-on. When the gate returns
off, NO payload is sent — including Tier 0 install pings that used to
fire unconditionally.

State changes write to `telemetry_consent_log` (append-only per
Principle 6). Migration 094 backfills existing organizations with a
`retroactive_pre_consent_release` source so the log is never silent
about pre-feature installs.

**Don't:**
- Add a new outbound telemetry path without calling
  `getEffectiveTelemetryState()` first. Both existing senders enforce
  this; new ones must too.
- Change the heartbeat / telemetry payload shape without paired updates
  to `apps/web/app/privacy/page.tsx` (operator must be able to audit
  the wire format).
- UPDATE or DELETE rows in `telemetry_consent_log` — append-only.

**Do:**
- Use `setTelemetryEnabled()` for any consent-state change so the log
  row is written atomically.
- Treat `TELEMETRY_ENABLED=false` as binding — it represents the
  operator who deployed the container, beats any in-app setting.
- Reference `PRINCIPLES.md` #2 in obilabs-platform (consent-first
  telemetry) when reviewing related changes.

## Cascade revocation (added 2026-07-05)

An MSP firm's `mtp_pairing` key can be revoked in one action, and
that cascade takes down every downstream credential the MSP holds:
child api_keys they issued to their techs, user accounts provisioned
for MSP staff, and every Better Auth session for those users. Ships
what NIST 800-53 PS-4 + SOC 2 CC7.2 + ISO 27001 A.16.1 have asked for
since 2014 and what no MSP platform offers as a primitive — see
`openspec/changes/archive/2026-07-05-msp-cascade-revocation/` (once
archived) and migration 093 for the schema surface.

**Model:**

- `aegis_api_key_details.parent_key_id` — nullable FK. Child keys issued
  under an MSP tech point at the pairing.
- `aegis_account_details.user_origin` — `msp_provisioned` (created by the
  MSP for their staff — cascade DISABLES), `customer_native` (default —
  cascade IGNORES), `customer_linked_to_msp` (customer employee who uses MSP
  SSO — cascade LEAVES THE ACCOUNT, SSO surface dies).
- `aegis_account_details.msp_pairing_key_id` — set when the account is
  provisioned by / linked to an MSP pairing.
- `aegis_account_details.key_version` — bumped on cascade so JWT-bearer
  paths (future) reject pre-cascade tokens without waiting for TTL.
- `cascade_revocation_queue` — 60-second undo window; visible-banner
  pattern beats muscle-memory "are-you-sure?" modals (design D7).
- `aegis_audit_cascades (audit_log_id, cascade_id)` — each child cascade
  row in core `audit_logs` is linked to its `cascade_revocation_queue` row,
  whose `cascade_audit_id` is the parent event. One transaction, one
  traceable audit chain.
- Disabling an account = core status `suspended` (with the reason) and its
  sessions ended by core. `lib/cascade-revoke.test.ts` holds the
  one-transaction contract.

**Depth cap:** 1. A pairing key can have children; children cannot
have grandchildren. Enforced by `trg_api_keys_flat_cascade` trigger
(the design's belt-and-suspenders CHECK-subquery pattern doesn't work
in Postgres — see migration 093 rationale). The Okta transitive-lockout
pattern cannot recur.

**Guards:**

- Self-DoS: if the caller's own account is `msp_provisioned` under
  the pairing being revoked, `/revoke-cascade` refuses with 409
  `self-dos-guard` and tells them to re-auth as a native admin first.
- Skip-undo: opt-in via `skip_undo: true` for mid-incident-response;
  requires typing REVOKE in the modal's second confirm.
- Boot recovery: `recoverPendingCascades()` in instrumentation.ts
  sweeps queued cascades whose `commit_after` has passed. Handles the
  case where the scheduled setTimeout died with the process.

**Don't:**

- Bypass the trigger by raw-SQL UPDATE of `parent_key_id` — the
  trigger catches it, but don't rely on that. Use the API surface.
- Cascade-disable `customer_linked_to_msp` users. They're customer
  employees who happen to use the MSP's SSO. Their SSO breaks; their
  account stays. Not a bug — design D3.
- Add deeper cascade levels (grandchildren) — the depth cap is
  enforced for a reason (design D2, referencing Okta post-mortems).
- Call `commitCascade({ queueId })` outside `lib/cascade-revoke.ts`.
  It's designed as one atomic transaction; splitting it defeats the
  audit-log-then-revoke invariant.
- Log audit events for cascade children via `logAudit()` (async
  fire-and-forget). Cascade log rows are INSERTed inside the same
  transaction as the row they describe with `logAuditOnClient(client, …)`,
  which returns the row id, and linked in `aegis_audit_cascades`.

**Do:**

- Use the "Provisioning MSP firm" dropdown on `/portal/settings/users`
  when inviting an MSP tech. That sets `user_origin='msp_provisioned'`
  + `msp_pairing_key_id` in one shot; cascade Just Works from there.
- Reach for `previewCascade()` before opening any confirmation UI —
  it's cheap and gives the exact scope the modal needs.
- Preserve the atomic-claim contract of `commitCascade()` — BEGIN,
  log parent, revoke parent, revoke+log each child key, disable+log
  each MSP user + bump key_version, kill sessions, mark queue
  committed, COMMIT. Any refactor MUST keep those steps in one
  transaction.

## Do NOT

- Add multi-tenant features
- Add billing/invoicing (MTP scope; route `/portal/billing` was deleted 2026-06-09)
- Add `/portal/instances` (apps/web territory; route deleted 2026-06-09)
- Add funding, payment or "support us" prompts anywhere in the product (ObiLabs takes none; `lib/no-funding-asks.test.ts` fails the build)
- Add `/portal/vendors` (vendors merged into companies per people model; route deleted 2026-06-09)
- Add a Settings landing tile whose href doesn't resolve to a real page.tsx (CI gate catches it)
- Hardcode the vendor URL — use `NEXT_PUBLIC_VENDOR_URL` via the `VendorFooter` component
- Roll your own `<button>` with the `bg-brand-600 hover:bg-brand-700` class string — use `<Button>` from `components/ui/Button.tsx`
- Roll your own `<div className="fixed inset-0 bg-black/50 ...">` modal wrapper — use `<Modal>` from `components/ui/Modal.tsx`
- Use `tenant` terminology
- Put an API route outside `/api/v1/` — every route is versioned; only Better Auth's catch-all stays at `/api/auth/*` (`lib/api-route-location.test.ts`)
- Add an old-path redirect or alias for a moved route
- Build a JSON reply by hand in a v1 route — use `lib/api-reply.ts` (core shapes; `lib/api-v1-replies.test.ts`)
- Rename or remove a field of an `/api/v1/mtp/*` reply (wire contract with MTP installs)
- Assume `lib/ai/` directory exists (it does not)
- Create dependencies to aegis-mtp or other apps
- Use `dangerouslySetInnerHTML` or assign `innerHTML` directly — render rich text with `<SafeHtml>` (`components/SafeHtml.tsx`), which applies `toSafeHtml` from `lib/article-render.ts`; `lib/safe-html-usage.test.ts` enforces it
- Let account creation carry an admin role, or let a non-admin grant/change admin access — the policy is `lib/role-grants.ts` plus core's grant triggers (Principle 1), covered by `app/api/v1/accounts/role-grants.test.ts`
- Name a retired table (`users`, `contacts`, `"user"`, `"session"`, `"account"`, `user_roles`, `audit_log`, `organization_feature_flags`, `feature_registry`) in SQL — `lib/core-table-names.test.ts` fails
- Add a column or trigger to a core table — put it on an `aegis_*` side table (`check-core` fails)

## KB seeding is part of every user-facing feature (added 2026-07-18)

Every user-facing feature (admin surface, portal UI, new
workflow) MUST ship with at least one KB seed article added
to `lib/seed-articles.ts`. Non-negotiable for launch: the
recursive-design promise (KB + AI chat = self-supporting
product) breaks if features ship without explanatory content.

**When to add a KB article:**
- New admin surface (queues, rules, MSP scope, etc.)
- New concept the customer's admin or end-user must understand
  (escalation semantics, public vs internal notes, actor
  assertion)
- Compliance / audit story worth documenting for the
  customer's auditor (cascade revocation, MSP scoping proof)

**Do NOT ship a spec whose "Do" tasks include user-facing UI
without a corresponding KB seed article task.** The pattern is
established: bump `CONTENT_VERSION` in `seed-articles.ts`;
existing installs load new and changed guide articles by
themselves at the next startup (`instrumentation.ts` →
`lib/kb-builtin-db.ts`). Policy, procedure and training templates
are insert-only and are added only from the Built-in articles
section of Settings > Knowledge Base (`POST /api/v1/admin/kb/reseed`,
`what: templates`),
because a new policy asks staff to acknowledge it. Fresh installs
get everything on `/api/v1/setup/complete`. An admin who edits a
built-in article's title, summary or text takes it over
(`is_system` becomes false) and no seed overwrites it again.

**Article style:**
- Concise (500-1500 words is right; 3000+ is a book)
- Explain WHY not just HOW
- Cross-reference other seeded articles by slug
- `is_system: true` for all seeded articles. (There is no
  `is_reply_template` column — reply templates are unbuilt.)

## Do

- Keep single-organization focus
- Use `organization` terminology
- Support both internal (employee) and external (customer) tickets
- Follow database schema in `init.sql` / migrations
- Use feature flags for experimental features
- Log all sensitive actions to audit trail
