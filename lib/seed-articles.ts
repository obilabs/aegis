import { pool } from '@/lib/db'

const CATEGORY_SLUG = 'aegis-admin-guide'
const CATEGORY_NAME = 'Aegis Admin Guide'

/**
 * The guide's sub-categories (D-098). Each built-in article is filed in one.
 * They are built-in (is_system), so they cannot be deleted, and their
 * addresses never change. An article an admin has moved out of the guide's
 * top category is never moved back by a re-seed.
 */
export const GUIDE_SECTIONS: { slug: string; name: string; description: string; articles: string[] }[] = [
  {
    slug: 'aegis-guide-getting-started',
    name: 'Getting started',
    description: 'First steps after installing Aegis.',
    articles: ['aegis-welcome', 'aegis-first-30-minutes', 'aegis-setup-order', 'aegis-getting-help'],
  },
  {
    slug: 'aegis-guide-people-access',
    name: 'People and access',
    description: 'Contacts, users, companies, roles, groups and sign-in.',
    articles: [
      'aegis-contacts-users', 'aegis-companies', 'aegis-dropdowns-philosophy', 'aegis-roles-permissions', 'aegis-groups',
      'aegis-onboarding', 'aegis-login-troubleshooting', 'contact-permanent-deletion',
      'aegis-request-approvals', 'aegis-services-licenses', 'aegis-license-costs', 'aegis-people-roles-settings',
      'two-factor-and-passkeys', 'aegis-devices-and-sign-in', 'aegis-emergency-access', 'aegis-api-key-types',
    ],
  },
  {
    slug: 'aegis-guide-tickets-msps',
    name: 'Tickets and MSPs',
    description: 'Ticket types, who sees which tickets, and working with an MSP.',
    articles: ['aegis-ticket-types', 'aegis-ticket-statuses', 'aegis-ticket-visibility', 'aegis-msp-pairing-visibility', 'msp-write-access-to-your-tickets'],
  },
  {
    slug: 'aegis-guide-kb-ai',
    name: 'Knowledge base and AI',
    description: 'Writing and organising articles, importing documents, and the AI assistant.',
    articles: ['aegis-kb-management', 'aegis-kb-categories', 'aegis-doc-import', 'aegis-kb-import-bookstack', 'aegis-ai-search', 'aegis-ai-setup', 'aegis-ai-provider-setup', 'aegis-ai-prompts'],
  },
  {
    slug: 'aegis-guide-policies-compliance',
    name: 'Policies and compliance',
    description: 'Policies, acknowledgments and compliance frameworks.',
    articles: ['aegis-policy-management', 'aegis-acknowledgment-tracking', 'aegis-training-report', 'aegis-soc2-guide', 'aegis-framework-tags'],
  },
  {
    slug: 'aegis-guide-install-operations',
    name: 'Install and operations',
    description: 'Deploying, email, network, telemetry and feature flags.',
    articles: ['aegis-deploy-secrets', 'aegis-smtp-setup', 'aegis-egress-ip-whitelist', 'aegis-telemetry-privacy', 'aegis-feature-flags'],
  },
  {
    slug: 'aegis-guide-assets-credentials',
    name: 'Assets and credentials',
    description: 'The asset inventory, the credential vault, domains, certificates and networks, and the activity log.',
    articles: ['aegis-assets-and-vault', 'aegis-people-and-ownership', 'aegis-related-items', 'aegis-domains-certs-networks', 'aegis-activity-log'],
  },
]
// Bump when article content (not just the article set) changes. Rows
// with an older content_version get updated on next seedSystemArticles
// call. Rows with matching content_version are left alone.
// Bumped to 10 (2026-08-16) for `msp-write-access-to-your-tickets`, added with
// the MSP write path. Existing installs pick it up via POST /api/v1/admin/kb/reseed.
// Bumped to 12 (2026-10-19) for `contact-permanent-deletion`, added with
// migration 100 — the article an admin answering an erasure request needs, and
// the one their auditor will ask for.
// Bumped to 13 (2026-12-09) for `aegis-kb-categories`, added with the category
// manager in Settings > Knowledge Base.
// Bumped to 14 (2026-12-09): the guide is split into six sub-categories
// (D-098), and the categories article describes nesting.
// Bumped to 16 (2026-12-09): guide articles now load by themselves at startup
// (instrumentation.ts, lib/kb-builtin.ts); the KB management and policy
// articles describe that, the templates button, and that edits are kept.
// Bumped to 17 (2026-12-09) for `aegis-kb-import-bookstack`, added with the
// BookStack import in Settings > Knowledge Base.
// Bumped to 18 (2026-12-10) for `aegis-assets-and-vault`, added when asset
// edit/delete and the vault's add, edit and change-password were wired up.
// Bumped to 19 (2026-12-10) for `aegis-domains-certs-networks`,
// `aegis-ticket-statuses` and `aegis-activity-log`, added when those pages'
// add, edit, delete and export buttons were wired up.
// Bumped to 20 (2026-12-10) for `aegis-training-report`, added with the
// per-training drill-down and one helpful vote per signed-in person.
// Bumped to 21 (2026-12-10) for `aegis-ai-prompts`, added when the AI prompts
// became editable, versioned and resettable to our default.
// Bumped to 22 (2026-12-10): `aegis-ai-prompts` describes the support chat's
// two standing rules and the clickable paths in chat answers.
// Bumped to 23 (2026-12-10) for `aegis-people-and-ownership`, added with
// people roles (owner, expert, site contact, application owner, vendor
// contact) and asset ownership (migration 109).
// Bumped to 24 (2026-12-10) for `aegis-request-approvals`, added when service
// requests went to the owner for approval and to IT for the work (migration
// 110); `aegis-people-and-ownership` describes the application owner's part
// and the catalog item owner.
// Bumped to 25 (2026-12-10) for `aegis-related-items`, added with the Related
// panel; `aegis-assets-and-vault` now says "Used on" counts every linked item.
// Bumped to 26 (2026-12-11) for `aegis-services-licenses`, added with the
// services model (migration 111); `aegis-request-approvals` and
// `aegis-people-and-ownership` now put request handling and the owner on the
// service, and describe license holders.
// Bumped to 27 (2026-12-11) for `aegis-people-roles-settings`, added with
// Settings > People roles (which roles an organization tracks);
// `aegis-services-licenses` links to it.
// Bumped to 28 (2026-12-11): `aegis-services-licenses` describes giving a seat
// when fulfilling a request, the already-holds warning, and seats released at
// offboarding (migration 112).
// Bumped to 29 (2026-12-11): `aegis-services-licenses` describes fixed,
// unlimited and not-entered seat counts, licenses held by devices, and device
// seats released when an asset is retired (migration 113).
// Bumped to 30 (2026-12-11) for `two-factor-and-passkeys`, added with
// migration 114 (two-factor sign-in and passkeys from My Account).
// Bumped to 31 (2026-12-11): `aegis-request-approvals` rewritten for the
// approval chain (migration 115): who approves per service or the
// organization default, IT when the approver is missing or is the requester,
// stand-ins, the IT override, cancelling and notifications;
// `aegis-services-licenses` and `aegis-people-and-ownership` follow it.
// Bumped to 32 (2026-12-11) for `aegis-license-costs`, added with Requests >
// License costs and the licenses:read permission; `aegis-services-licenses`
// (cost per seat, Cost not entered) and `aegis-roles-permissions` follow it.
// Bumped to 33 (2026-12-12): the acknowledgment article no longer describes
// contact groups (that audience was removed with migration 116); it describes
// the Acknowledgment Audience and Visibility settings the editor has.
// Bumped to 34 (2026-12-12): roles and permissions use the @obilabs/core
// names (owner, admin, technician, reader, member, HR; `thing:verb`
// permissions; ticket access as a role setting): `aegis-roles-permissions`
// rewritten, `aegis-request-approvals` names tickets:write for IT; `aegis-feature-flags`
// uses the core maturities (stable, preview, experimental).
// Bumped to 35 (2026-12-13): people, accounts and roles on @obilabs/core.
// `aegis-roles-permissions` (who may grant roles, triage follows ticket
// access, a new self-signed-up account has no role), `contact-permanent-deletion`
// (erasing anonymises the person in place), `aegis-contacts-users` (preferred
// name and pronouns, account status), `aegis-request-approvals` and
// `aegis-services-licenses` (IT = administrators and All-tickets roles),
// `aegis-api-key-types` added (personal, service, vendor, MTP pairing).
// Bumped to 36 (2026-12-13): a self-signed-up account gets the member role;
// an address at one of the organization's domains makes a staff person, any
// other (open signup only) a contact with no company. `aegis-roles-permissions`.
// Bumped to 37 (2026-12-13): only an owner changes or removes an owner; a
// sign-up with an email already in the directory asks for an invite, and no
// sign-up before setup is finished (`aegis-roles-permissions`); deleting a
// person suspends their account (`contact-permanent-deletion`); a signed-in
// session on /api/v1 has its role's permissions and ticket access, and a
// personal key follows its owner's current role (`aegis-api-key-types`).
// Bumped to 38 (2026-12-13): groups on @obilabs/core. `aegis-groups` added
// (people and asset groups, rules, the built-in All staff group, removal in
// the activity log); `aegis-kb-management` lists groups, including All staff,
// as a private article's audience.
// Bumped to 39 (2026-12-13): audit log on @obilabs/core. `aegis-activity-log`
// explains who an entry names (a person, an API key and the person it acted
// for, or Aegis itself), that names come from the directory (an erased person
// reads "Deleted user"), the export's columns, and checking the chain;
// `aegis-feature-flags` says each change is recorded with who made it.
// Bumped to 40 (2026-12-13): people, companies and accounts on @obilabs/core.
// `aegis-companies`: the four company types (customer, prospect, vendor,
// partner), the company details (abbreviation, industry, support contacts,
// account number, account manager, tags) and who sees the counts;
// `aegis-contacts-users`: the VIP and contact flags and tags, roles given
// and removed one at a time, and who sees whether a person has an account.
// Bumped to 41: the audit-log chain check is at /api/v1/audit-logs/verify.
// Bumped to 42: `aegis-services-licenses` describes the seat unit and the
// sync rule (a sync changes only what it created; what it fills is read-only).
// Bumped to 43: `aegis-activity-log` names a vendor's or MSP's action as a
// provider entry (the person they reported, by email, and the provider),
// the actor filter applies to the export, and the log needs audit:read.
// Bumped to 44: `aegis-roles-permissions` says documents need documents:write
// and documents:delete, which the technician role now holds.
// Bumped to 45: `aegis-roles-permissions` says deleting an article needs
// kb:delete, the account list needs accounts:read, settings reads need
// settings:read, and the technician role holds reports:read.
// Bumped to 46: `aegis-devices-and-sign-in` (My devices, signing a person
// out everywhere, the sign-in method of each account, slowing repeated
// failed sign-ins).
// Bumped to 47: the same article says that, with Google set up, staff at the
// organization's domains sign up and sign in with Google.
// Bumped to 48: `aegis-emergency-access` (the emergency account, its three
// powers, the alerts and the 90-day test; security recommendations; a
// correct password held back while someone is guessing at the account).
// Bumped to 49: the same article: alerts stay until acknowledged, a reset
// that cannot email changes nothing, owner-only changes to the account.
export const CONTENT_VERSION = 49

interface SystemArticle {
  slug: string
  title: string
  summary: string
  content: string
  contentPlain: string
  /**
   * KB visibility. Defaults to 'internal' (staff-facing admin guide). Set to
   * 'authenticated' for help that END USERS must also see — e.g. articles that
   * explain a restriction the user just hit ("why can't I see this ticket").
   */
  visibility?: 'public' | 'authenticated' | 'internal'
}

const SYSTEM_ARTICLES: SystemArticle[] = [
  {
    slug: 'aegis-welcome',
    title: 'Welcome to Aegis',
    summary: 'Introduction to Aegis ITSM: key concepts, terminology, and how to get started.',
    content: `<h2>Welcome to Aegis</h2>
<p>Aegis is a self-hosted IT Service Management (ITSM) platform designed for organizations that want complete control over their IT operations, data, and support workflows.</p>

<h3>Key Concepts</h3>
<ul>
<li><strong>Organization</strong> &mdash; Your company. Aegis is single-tenant: one installation serves one organization.</li>
<li><strong>Contacts</strong> &mdash; People records. Every person in the system (employees, customers, vendor contacts, partners) is a contact. Not every contact needs a login.</li>
<li><strong>Users</strong> &mdash; Login accounts. A user account is linked to a contact record and gives that person access to the portal.</li>
<li><strong>Companies</strong> &mdash; External organizations you work with: customers, vendors, and partners.</li>
<li><strong>Tickets</strong> &mdash; Work items. Incidents (something is broken), service requests (I need something), problems (root cause investigations), and change requests (planned modifications).</li>
<li><strong>Knowledge Base (KB)</strong> &mdash; Articles that document procedures, policies, and solutions. The AI assistant uses these to answer questions.</li>
</ul>

<h3>Getting Started</h3>
<p>If you just completed the setup wizard, follow the <a href="/portal/kb/aegis-setup-order">Recommended Setup Order</a> to configure your instance step by step.</p>

<h3>Related Articles</h3>
<ul>
<li><a href="/portal/kb/aegis-setup-order">Recommended Setup Order</a></li>
<li><a href="/portal/kb/aegis-contacts-users">Understanding Contacts &amp; Users</a></li>
<li><a href="/portal/kb/aegis-ticket-types">Ticket Types &amp; Workflows</a></li>
</ul>`,
    contentPlain: `Welcome to Aegis. Aegis is a self-hosted IT Service Management (ITSM) platform designed for organizations that want complete control over their IT operations, data, and support workflows. Key Concepts: Organization - Your company. Aegis is single-tenant: one installation serves one organization. Contacts - People records. Every person in the system is a contact. Users - Login accounts linked to contact records. Companies - External organizations you work with. Tickets - Work items including incidents, service requests, problems, and change requests. Knowledge Base - Articles that document procedures, policies, and solutions. The AI assistant uses these to answer questions. Getting Started: Follow the Recommended Setup Order to configure your instance step by step.`,
  },
  {
    slug: 'aegis-setup-order',
    title: 'Recommended Setup Order',
    summary: 'The optimal sequence for configuring Aegis after initial setup, with dependency explanations.',
    content: `<h2>Recommended Setup Order</h2>
<p>After completing the setup wizard, configure Aegis in this order. Each step builds on the previous one.</p>

<h3>Step 1: General Settings</h3>
<p>Go to <strong>Settings &rarr; General</strong>. Set your organization name, timezone, and business hours. Business hours affect SLA calculations.</p>

<h3>Step 2: Locations</h3>
<p>Go to <strong>Settings &rarr; Locations</strong>. Add your physical offices and sites. Locations are used for contact assignment, asset tracking, and KB article visibility.</p>

<h3>Step 3: Departments</h3>
<p>Go to <strong>People &rarr; Departments</strong> or create them inline when adding contacts. Departments group employees and drive ticket routing, KB visibility, and onboarding automation.</p>

<h3>Step 4: Job Titles</h3>
<p>Go to <strong>Settings &rarr; Job Titles</strong>. Job titles connect to entitlements &mdash; when someone with a specific job title is onboarded, the system knows which software, access, and equipment they need.</p>

<h3>Step 5: Companies</h3>
<p>Go to <strong>Companies</strong>. Add the external organizations you work with: your customers, vendors, and partners. Contacts are linked to companies.</p>

<h3>Step 6: Roles &amp; Permissions</h3>
<p>Go to <strong>Settings &rarr; Roles</strong>. Review the 6 default roles and customize if needed. Roles control what users can see and do in the portal.</p>

<h3>Step 7: Users &amp; Contacts</h3>
<p>Go to <strong>People</strong>. Add your employees as contacts, then create user accounts for those who need portal access. Link customer contacts to their companies.</p>

<h3>Step 8: Ticket Configuration</h3>
<p>Go to <strong>Settings &rarr; Categories</strong> and <strong>Settings &rarr; Statuses</strong>. Customize ticket categories for your organization and review the default status workflow.</p>

<h3>Step 9: Knowledge Base</h3>
<p>Go to <strong>KB</strong>. Create categories and start writing articles. These power the AI assistant and serve as self-service documentation for your users.</p>

<h3>Step 10: AI Configuration</h3>
<p>Go to <strong>Settings &rarr; AI</strong>. Connect an AI provider and enable the AI assistant. The AI uses your KB articles to answer questions, so populate the KB first.</p>

<h3>Why Order Matters</h3>
<p>Each step creates data that downstream steps reference. For example, you cannot assign a contact to a department that does not exist yet. Similarly, the AI assistant is only as good as your KB content.</p>

<h3>Related Articles</h3>
<ul>
<li><a href="/portal/kb/aegis-dropdowns-philosophy">Controlled Vocabulary: Why Dropdowns</a></li>
<li><a href="/portal/kb/aegis-contacts-users">Understanding Contacts &amp; Users</a></li>
<li><a href="/portal/kb/aegis-roles-permissions">Roles &amp; Permissions</a></li>
</ul>`,
    contentPlain: `Recommended Setup Order. After completing the setup wizard, configure Aegis in this order: 1. General Settings - organization name, timezone, business hours. 2. Locations - physical offices and sites. 3. Departments - employee grouping for routing and visibility. 4. Job Titles - connect to entitlements for onboarding automation. 5. Companies - external organizations (customers, vendors, partners). 6. Roles and Permissions - review and customize the 6 default roles. 7. Users and Contacts - add employees, create user accounts, link customer contacts. 8. Ticket Configuration - categories and statuses. 9. Knowledge Base - create categories and articles. 10. AI Configuration - connect an AI provider. Why Order Matters: each step creates data that downstream steps reference. You cannot assign a contact to a department that does not exist yet.`,
  },
  {
    slug: 'aegis-contacts-users',
    title: 'Understanding Contacts & Users',
    summary: 'How people are modeled in Aegis: contacts, users, and the four contact types.',
    content: `<h2>Understanding Contacts &amp; Users</h2>
<p>Aegis separates the concept of a <strong>person</strong> (contact) from a <strong>login account</strong> (user). This is intentional: not everyone who appears in your system needs to log in.</p>

<h3>Contacts</h3>
<p>A contact is a person record. Every person in the system &mdash; employees, customers, vendor representatives, partners &mdash; is stored as a contact. Contacts have:</p>
<ul>
<li>Name, email, phone, and optionally a <strong>preferred name</strong> (shown instead of the first name everywhere) and <strong>pronouns</strong></li>
<li>A <strong>contact type</strong>: employee, customer, vendor, or partner</li>
<li>Optional links to a company, department, job title, location, and manager</li>
<li>Flags: <strong>VIP</strong>, and for a contact at a company <strong>primary</strong>, <strong>technical</strong> and <strong>billing</strong> contact; and free <strong>tags</strong></li>
</ul>
<p>Only staff (employees) belong to your organization; a customer, vendor or partner contact belongs to a company, and the company's type says which kind of contact they are.</p>

<h3>The Four Contact Types</h3>
<table>
<thead><tr><th>Type</th><th>Description</th><th>Typical Use</th></tr></thead>
<tbody>
<tr><td><strong>Employee</strong></td><td>Someone who works for your organization</td><td>Has department, job title, location. Can have a user account for portal access.</td></tr>
<tr><td><strong>Customer</strong></td><td>Someone at a customer or prospect company</td><td>Belongs to a company. Can submit tickets via email or portal.</td></tr>
<tr><td><strong>Vendor</strong></td><td>Someone at a supplier/service provider</td><td>Belongs to a vendor company. May need limited access for asset or credential management.</td></tr>
<tr><td><strong>Partner</strong></td><td>Someone at a partner organization</td><td>Belongs to a partner company. Access level depends on the partnership model.</td></tr>
</tbody>
</table>

<h3>Users</h3>
<p>A user is a login account. Every user account belongs to a contact record and takes its name from it. Users are assigned a role that controls their permissions (see <a href="/portal/kb/aegis-roles-permissions">Roles &amp; Permissions</a>).</p>
<p>An account can hold several roles. In <em>Settings &gt; Users</em>, changing someone's role gives the new role and then removes the old one; each is checked on its own (only an owner or admin gives or removes roles, only an administrator gives an administrator role, nobody changes their own, and the last administrator keeps admin access).</p>
<p>Whether a person has an account is shown only to people whose role can read accounts. Ticket counts on the people and company lists are shown only to people who can see every ticket.</p>
<p>A new account is <strong>invited</strong> until the person sets a password, then <strong>active</strong>. <strong>Suspending</strong> an account signs the person out everywhere and stops them signing in; their contact and history stay. Deleting or erasing the person closes the account (see <a href="/portal/kb/contact-permanent-deletion">What erasing a person actually removes</a>).</p>

<h3>When to Create a User Account</h3>
<ul>
<li><strong>Always</strong>: IT staff, admins, managers who need to work in the portal</li>
<li><strong>Usually</strong>: Employees who will submit tickets via the portal</li>
<li><strong>Sometimes</strong>: Customer contacts who need self-service portal access</li>
<li><strong>Rarely</strong>: Vendor contacts (use provider access instead)</li>
</ul>

<h3>Related Articles</h3>
<ul>
<li><a href="/portal/kb/aegis-companies">Company Management</a></li>
<li><a href="/portal/kb/aegis-onboarding">Onboarding &amp; Offboarding</a></li>
<li><a href="/portal/kb/aegis-roles-permissions">Roles &amp; Permissions</a></li>
</ul>`,
    contentPlain: `Understanding Contacts and Users. Aegis separates the concept of a person (contact) from a login account (user). Not everyone who appears in your system needs to log in. Contacts: a contact is a person record with name, email, phone, contact type (employee, customer, vendor, partner), and optional links to company, department, job title, location, and manager; flags VIP and, for a contact at a company, primary, technical and billing contact; and free tags. Only staff belong to your organization; a contact belongs to a company whose type says which kind of contact they are. The Four Contact Types: Employee - works for your organization, has department and job title. Customer - at a customer or prospect company, can submit tickets. Vendor - at a supplier, limited access. Partner - at a partner organization. Users: a user is a login account linked to a contact record, assigned a role that controls permissions. When to Create a User Account: Always for IT staff and admins. Usually for employees submitting tickets. Sometimes for customer contacts needing self-service. Rarely for vendor contacts. Contacts may have a preferred name, shown instead of the first name, and pronouns. Every account belongs to a contact and takes its name from it. An account can hold several roles; in Settings > Users changing someone's role gives the new role and then removes the old one, each checked on its own (only an owner or admin gives or removes roles, only an administrator gives an administrator role, nobody changes their own, the last administrator keeps admin access). Whether a person has an account is shown only to people whose role can read accounts; ticket counts on the people and company lists only to people who can see every ticket. A new account is invited until the person sets a password, then active; suspending signs the person out everywhere and stops sign-in, keeping their contact and history.`,
  },
  {
    slug: 'aegis-companies',
    title: 'Company Management',
    summary: 'How to manage external organizations: customers, vendors, and partners.',
    content: `<h2>Company Management</h2>
<p>In Aegis, a <strong>company</strong> represents an external organization that your organization works with. This includes your customers, vendors, and partners.</p>

<h3>Company Types</h3>
<ul>
<li><strong>Customer</strong> &mdash; Organizations you provide services to</li>
<li><strong>Vendor</strong> &mdash; Organizations that provide services or products to you</li>
<li><strong>Partner</strong> &mdash; Strategic alliance organizations</li>
<li><strong>Prospect</strong> &mdash; Potential customers not yet converted</li>
</ul>
<p>Your own organization is never a company.</p>

<h3>Company Details</h3>
<p>Besides name, website, email, phone and address, a company can have an <strong>abbreviation</strong>, an <strong>industry</strong>, its <strong>support</strong> email, phone and web address, your <strong>account number</strong> with them, an <strong>account manager</strong> (a person in your directory) and free <strong>tags</strong>.</p>
<p>The companies list shows how many contacts, assets and open tickets each company has, each only to people whose role may see those records.</p>

<h3>Single-Tenant Context</h3>
<p>Your Aegis installation serves <strong>one organization</strong>: yours. Companies are the external parties you interact with. Your employees are contacts with type "employee," not a separate company.</p>

<h3>How Companies Connect</h3>
<ul>
<li><strong>Contacts</strong> belong to companies. When you add a customer contact, you link them to their company.</li>
<li><strong>Assets</strong> can be associated with companies for tracking what equipment is deployed where.</li>
<li><strong>Tickets</strong> from customer contacts inherit the company association, making it easy to see all issues for a given customer.</li>
</ul>

<h3>Creating Companies</h3>
<p>Go to <strong>Companies</strong> in the main navigation. You can also create companies inline when adding a contact &mdash; use the "Create New" option in the company dropdown.</p>

<h3>Related Articles</h3>
<ul>
<li><a href="/portal/kb/aegis-contacts-users">Understanding Contacts &amp; Users</a></li>
<li><a href="/portal/kb/aegis-dropdowns-philosophy">Controlled Vocabulary: Why Dropdowns</a></li>
</ul>`,
    contentPlain: `Company Management. In Aegis, a company represents an external organization you work with, including customers, vendors, and partners. Company Types: Customer - organizations you provide services to. Vendor - organizations that provide services to you. Partner - strategic alliance organizations. Prospect - potential customers. Your own organization is never a company. Company Details: name, website, email, phone, address, abbreviation, industry, support email, phone and web address, account number, an account manager (a person in your directory) and tags. The companies list counts contacts, assets and open tickets per company, each shown only to people whose role may see those records. Single-Tenant Context: your Aegis installation serves one organization. Companies are external parties. Your employees are contacts, not a separate company. How Companies Connect: contacts belong to companies, assets can be associated with companies, tickets from customer contacts inherit the company association. Creating Companies: go to Companies in the main navigation or create inline when adding a contact.`,
  },
  {
    slug: 'aegis-dropdowns-philosophy',
    title: 'Controlled Vocabulary: Why Dropdowns',
    summary: 'Why Aegis uses dropdown selections instead of freetext for departments, locations, and other fields.',
    content: `<h2>Controlled Vocabulary: Why Dropdowns</h2>
<p>You will notice that fields like Department, Location, Job Title, and Category are dropdown selections rather than freetext inputs. This is a deliberate design choice.</p>

<h3>The Problem with Freetext</h3>
<p>When people type department names freely, you get variations like:</p>
<ul>
<li>"IT", "Information Technology", "I.T.", "Tech", "it dept"</li>
<li>"Edmonton", "YEG", "EDM", "edmonton", "Edmonton Office"</li>
</ul>
<p>These all mean the same thing but the system treats them as different values. This destroys your ability to filter, report, route, and automate.</p>

<h3>The Solution: Controlled Lists</h3>
<p>Aegis uses pre-defined dropdown lists that admins maintain. Every dropdown also includes a <strong>"Create New"</strong> option so authorized users can add entries without leaving the form they are working in.</p>

<h3>What This Enables</h3>
<ul>
<li><strong>Accurate reporting</strong> &mdash; "Show me all tickets from the Finance department" works perfectly because there is exactly one "Finance."</li>
<li><strong>AI understanding</strong> &mdash; The AI assistant knows what "Finance" means because it is a defined entity, not a string guess.</li>
<li><strong>Onboarding automation</strong> &mdash; Job title entitlements work because "Software Developer" is always "Software Developer," not "Dev" or "SWE."</li>
<li><strong>Ticket routing</strong> &mdash; Auto-assignment rules reference departments and categories by ID, not string matching.</li>
<li><strong>KB visibility</strong> &mdash; Articles can be scoped to specific departments, locations, or companies because these are known entities.</li>
</ul>

<h3>Managing Dropdown Lists</h3>
<p>Admins can manage these lists in <strong>Settings</strong>. Most dropdowns can also have entries added inline from any form that uses them.</p>

<h3>Related Articles</h3>
<ul>
<li><a href="/portal/kb/aegis-setup-order">Recommended Setup Order</a></li>
<li><a href="/portal/kb/aegis-contacts-users">Understanding Contacts &amp; Users</a></li>
</ul>`,
    contentPlain: `Controlled Vocabulary: Why Dropdowns. Fields like Department, Location, Job Title, and Category are dropdown selections rather than freetext. The Problem with Freetext: people type variations like IT, Information Technology, I.T., Tech - these all mean the same thing but the system treats them differently, destroying filtering, reporting, routing, and automation. The Solution: pre-defined dropdown lists that admins maintain, with a Create New option so users can add entries inline. What This Enables: accurate reporting (one canonical name per entity), AI understanding (entities not string guesses), onboarding automation (job titles match exactly), ticket routing (by ID not string), KB visibility (scoped to known entities). Managing Dropdown Lists: admins manage in Settings, most can be added inline from any form.`,
  },
  {
    slug: 'aegis-ticket-types',
    title: 'Ticket Types & Workflows',
    summary: 'The four default ticket types, status lifecycle, and SLA basics.',
    content: `<h2>Ticket Types &amp; Workflows</h2>
<p>Aegis ships with four ticket types aligned to ITIL best practices. Each type has its own SLA targets and workflow expectations.</p>

<h3>The Four Ticket Types</h3>
<table>
<thead><tr><th>Type</th><th>When to Use</th><th>Response SLA</th><th>Resolution SLA</th></tr></thead>
<tbody>
<tr><td><strong>Incident</strong></td><td>Something is broken or not working</td><td>1 hour</td><td>8 hours</td></tr>
<tr><td><strong>Service Request</strong></td><td>I need access, hardware, or software</td><td>2 hours</td><td>24 hours</td></tr>
<tr><td><strong>Problem</strong></td><td>Investigating the root cause of recurring incidents</td><td>4 hours</td><td>7 days</td></tr>
<tr><td><strong>Change Request</strong></td><td>Proposing a planned change to infrastructure or services</td><td>8 hours</td><td>28 days</td></tr>
</tbody>
</table>

<h3>Status Lifecycle</h3>
<p>Every ticket moves through statuses. The default lifecycle:</p>
<ol>
<li><strong>New</strong> &mdash; Just created, not yet seen by a technician</li>
<li><strong>Open</strong> &mdash; Acknowledged and being worked on</li>
<li><strong>In Progress</strong> &mdash; Actively being resolved</li>
<li><strong>Pending</strong> &mdash; Waiting for external input (user response, vendor, approval). SLA clock pauses.</li>
<li><strong>Resolved</strong> &mdash; Fix applied, awaiting confirmation</li>
<li><strong>Closed</strong> &mdash; Confirmed resolved or auto-closed after timeout</li>
</ol>

<h3>SLA Basics</h3>
<ul>
<li><strong>Response SLA</strong> &mdash; Time from ticket creation to first technician response</li>
<li><strong>Resolution SLA</strong> &mdash; Time from creation to resolution</li>
<li><strong>SLA pause</strong> &mdash; When a ticket moves to a pending status, the SLA clock pauses automatically</li>
<li><strong>SLA breach</strong> &mdash; When the target time is exceeded. Breached tickets are flagged for management visibility.</li>
</ul>

<h3>Custom Statuses</h3>
<p>Admins can create additional statuses and map them to a base status (open, pending, or closed). This lets you have statuses like "Waiting for Parts" or "Scheduled" while preserving SLA behavior.</p>

<h3>Related Articles</h3>
<ul>
<li><a href="/portal/kb/aegis-roles-permissions">Roles &amp; Permissions</a></li>
<li><a href="/portal/kb/aegis-feature-flags">Feature Flags Guide</a></li>
</ul>`,
    contentPlain: `Ticket Types and Workflows. Aegis ships with four ticket types: Incident (something broken, 1h response, 8h resolution), Service Request (need access/hardware/software, 2h response, 24h resolution), Problem (root cause investigation, 4h response, 7 day resolution), Change Request (planned change, 8h response, 28 day resolution). Status Lifecycle: New (just created) then Open (acknowledged) then In Progress (actively being resolved) then Pending (waiting for input, SLA pauses) then Resolved (fix applied) then Closed (confirmed). SLA Basics: response SLA is time to first response, resolution SLA is time to resolution, SLA pauses on pending statuses, SLA breach flags tickets for management. Custom Statuses: admins can create additional statuses mapped to base statuses (open, pending, closed) for SLA behavior.`,
  },
  {
    slug: 'aegis-roles-permissions',
    title: 'Roles & Permissions',
    summary: 'The roles Aegis starts with, what a permission is, and the ticket access setting.',
    content: `<h2>Roles &amp; Permissions</h2>
<p>Every account in Aegis has a role. A role is two things: a list of <strong>permissions</strong> (what the person may do) and a <strong>ticket access</strong> setting (which tickets they see). Both are set in <em>Settings &gt; Roles &amp; Permissions</em>.</p>

<h3>The roles you start with</h3>
<p>Setup creates these roles. The first five are built in: Aegis sets their permissions, and they cannot be renamed, deleted or changed. The person who ran setup is the <strong>owner</strong>.</p>
<table>
<thead><tr><th>Role</th><th>Ticket access</th><th>What it is for</th></tr></thead>
<tbody>
<tr><td><strong>owner</strong></td><td>All tickets</td><td>The person who set up Aegis. Full access.</td></tr>
<tr><td><strong>admin</strong></td><td>All tickets</td><td>Full access. An account is created without an administrator role; an existing administrator grants it afterwards.</td></tr>
<tr><td><strong>technician</strong></td><td>Team tickets</td><td>Day-to-day work: tickets, the knowledge base, documents, assets, people, the credential vault and reports.</td></tr>
<tr><td><strong>reader</strong></td><td>Own tickets</td><td>Reads directory, knowledge base, licenses, documents and reports; changes nothing.</td></tr>
<tr><td><strong>member</strong></td><td>Own tickets</td><td>A person using Aegis for themselves: their own tickets and requests, the knowledge base and the AI assistant.</td></tr>
<tr><td><strong>HR</strong></td><td>Own tickets</td><td>An ordinary role you can change. It starts with no permissions; give it <em>View licenses and everyone's license costs</em> so HR sees license costs for everyone (see <a href="/portal/kb/aegis-license-costs">Who Sees License Costs</a>).</td></tr>
</tbody>
</table>

<h3>Permissions</h3>
<p>A permission is a name in the form <code>thing:verb</code>, for example <code>tickets:write</code> (create and update tickets) or <code>credentials:read</code> (view and reveal stored credentials). The same names are used for roles and for API key scopes, so a personal API key can never hold more than its owner's role. The roles screen shows each permission with a plain description. The ones a role can be given:</p>
<ul>
<li><code>tickets:write</code>, <code>tickets:delete</code> &mdash; create, update and delete tickets the role can see.</li>
<li><code>kb:write</code> &mdash; write and change knowledge base articles. <code>kb:delete</code> &mdash; delete articles and categories.</li>
<li><code>people:write</code>, <code>people:delete</code> &mdash; contacts. <code>accounts:read</code> &mdash; the list of sign-in accounts and their details (status, two-factor, last sign-in); staff without it still pick people by name. <code>accounts:write</code> &mdash; change sign-in accounts. <code>groups:write</code>, <code>groups:delete</code>, <code>departments:write</code>, <code>departments:delete</code>.</li>
<li><code>credentials:read</code>, <code>credentials:write</code>, <code>credentials:delete</code> &mdash; the credential vault.</li>
<li><code>licenses:read</code> &mdash; everyone's license costs. <code>documents:write</code>, <code>documents:delete</code> &mdash; create, change and delete documents, folders and attachments, and set folder access. <code>reports:read</code> &mdash; reports. <code>audit:read</code> &mdash; the activity log.</li>
<li><code>settings:read</code>, <code>settings:write</code> &mdash; view and change settings and feature flags. Staff without <code>settings:read</code> still read the lists their forms need, such as ticket categories, asset types and checklist templates.</li>
</ul>
<p>The <strong>Administrator</strong> switch gives a role <code>admin:full</code>, which includes every permission.</p>

<h3>Who can give someone a role</h3>
<p>Only an <strong>owner</strong> or an <strong>admin</strong> (the built-in roles) gives an account a role or takes one away, only an owner makes someone else an owner or changes, suspends, deletes or erases an owner, and nobody changes their own role. The organization always keeps at least one owner. A custom role with the Administrator switch has every permission but does not give roles. These rules are enforced by the database, not just by the screens, so an API call or a script cannot get round them.</p>
<h3>Signing up</h3>
<p>Whether people can create their own account is set by the signup rules: <em>closed</em> (invite only), <em>domain-gated</em> (only addresses at domains opened in Settings &gt; Domains) or <em>open</em>. An account someone creates for themselves gets the built-in <strong>member</strong> role and nothing more: their own tickets and requests, the knowledge base and the AI assistant. Every other role, admin included, is only ever given by an owner or admin, and the database refuses any other role given at signup.</p>
<p>The email address decides what kind of person they are. An address at one of the organization's domains (Settings &gt; Domains) makes them <strong>staff</strong>. Any other address, which only open signup lets in, makes them a <strong>contact with no company</strong>, a guest; an administrator can place them in a company later. Closed signup refuses everyone who was not invited.</p>
<p>An email address that already belongs to someone in the directory cannot be used to sign up: the person is asked to get an invite from IT, so nobody takes over a directory entry by signing up with its address. Nobody can sign up until setup is finished.</p>

<h3>Ticket access is a setting, not a permission</h3>
<p><em>Own</em> sees only tickets the person raised or is assigned to; <em>Team</em> adds their team's tickets; <em>All</em> sees every ticket. A role with Team or All ticket access counts as staff: staff see internal knowledge base articles and the staff screens.</p>
<p><strong>Triage</strong> (assigning tickets to anyone, working the request queue as IT) belongs to administrators and to roles with <em>All</em> ticket access. If an account holds more than one role, the widest ticket access wins.</p>

<h3>Custom roles</h3>
<p>Create a role for any other mix, for example "Department Lead" (team tickets and <code>reports:read</code>). A custom role can be renamed, changed, and deleted once no account has it.</p>

<h3>Related Articles</h3>
<ul>
<li><a href="/portal/kb/aegis-contacts-users">Understanding Contacts &amp; Users</a></li>
<li><a href="/portal/kb/aegis-ticket-types">Ticket Types &amp; Workflows</a></li>
<li><a href="/portal/kb/aegis-license-costs">Who Sees License Costs</a></li>
<li><a href="/portal/kb/aegis-api-key-types">API Key Types</a></li>
</ul>`,
    contentPlain: `Roles and Permissions. Every account in Aegis has a role: a list of permissions (what the person may do) and a ticket access setting (which tickets they see), set in Settings, Roles and Permissions. The roles you start with: owner (the person who set up Aegis, full access, all tickets), admin (full access, all tickets; granted by an existing administrator after the account is created), technician (team tickets; tickets, knowledge base, documents, assets, people and the credential vault), reader (own tickets; reads, changes nothing), member (own tickets; their own tickets and requests, the knowledge base and the AI assistant). These five are built in: Aegis sets their permissions and they cannot be renamed, deleted or changed. HR is an ordinary role that starts with no permissions; give it View licenses and everyone's license costs (licenses:read). Permissions are named thing:verb, for example tickets:write or credentials:read; the same names are API key scopes, so a personal key never holds more than its owner's role. The Administrator switch gives admin:full, which includes every permission. Who can give someone a role: only an owner or admin (the built-in roles) gives or removes a role, only an owner makes someone an owner or changes, suspends, deletes or erases an owner, nobody changes their own role, and the organization always keeps an owner; a custom role with the Administrator switch does not give roles. The database enforces this, so an API call or script cannot get round it. Signing up: closed signup is invite only; domain-gated lets in addresses at domains opened in Settings, Domains; open lets anyone in. A self-signed-up account gets the built-in member role and nothing more; every other role, admin included, is only given by an owner or admin. An address at one of the organization's domains makes a staff person; any other address (open signup only) makes a contact with no company, a guest. An email already in the directory cannot sign up; ask IT for an invite. Nobody can sign up until setup is finished. Ticket access is a setting, not a permission: own, team or all. Team or all counts as staff, who see internal articles and staff screens. Triage (assigning tickets to anyone, working requests as IT) belongs to administrators and roles with All ticket access; with several roles the widest ticket access wins. Custom roles can be created, changed and deleted once no account has them.`,
  },
  {
    slug: 'aegis-feature-flags',
    title: 'Feature Flags Guide',
    summary: 'How to enable and manage optional features in Aegis.',
    content: `<h2>Feature Flags Guide</h2>
<p>Aegis includes optional features that can be enabled or disabled. This lets you start simple and add complexity as your organization is ready.</p>

<h3>Feature Categories</h3>
<table>
<thead><tr><th>Category</th><th>Description</th></tr></thead>
<tbody>
<tr><td><strong>Core</strong></td><td>Always enabled. Tickets, contacts, KB, basic reporting.</td></tr>
<tr><td><strong>Standard</strong></td><td>Enabled by default. Common ITSM features most organizations use.</td></tr>
<tr><td><strong>Advanced</strong></td><td>Disabled by default. Powerful features for mature IT operations.</td></tr>
<tr><td><strong>Enterprise</strong></td><td>Disabled by default. Features designed for large-scale deployments.</td></tr>
<tr><td><strong>Experimental</strong></td><td>Disabled by default. New features in development, may change.</td></tr>
</tbody>
</table>

<h3>Stability Levels</h3>
<ul>
<li><strong>Stable</strong> &mdash; Fully tested and production-ready</li>
<li><strong>Preview</strong> &mdash; Functional but may have rough edges. Turning it on asks you to acknowledge that.</li>
<li><strong>Experimental</strong> &mdash; Early implementation. May change significantly between updates. Also asks for an acknowledgement.</li>
</ul>
<p>A feature that is not built yet is not listed.</p>

<h3>How to Enable Features</h3>
<p>Go to <strong>Settings &rarr; Features</strong>. Each feature shows its category, stability level, and a description of what it does. Toggle the switch to enable or disable.</p>
<p>A feature you have never changed follows its default. Turning one on or off is kept with who did it, and recorded in the Activity Log.</p>

<h3>When to Enable</h3>
<ul>
<li><strong>During initial setup</strong> &mdash; Review features after completing the setup wizard. Enable what your organization needs now.</li>
<li><strong>As you grow</strong> &mdash; Enable advanced features when basic workflows are established and running smoothly.</li>
<li><strong>After updates</strong> &mdash; New features may appear after upgrading. Check the Features page to see what is new.</li>
</ul>

<h3>Related Articles</h3>
<ul>
<li><a href="/portal/kb/aegis-ai-setup">AI Assistant Setup</a></li>
<li><a href="/portal/kb/aegis-kb-management">Knowledge Base Management</a></li>
</ul>`,
    contentPlain: `Feature Flags Guide. Aegis includes optional features that can be enabled or disabled, letting you start simple and add complexity as needed. Feature Categories: Core (always enabled, tickets/contacts/KB), Standard (enabled by default, common ITSM features), Advanced (disabled by default, for mature IT operations), Enterprise (disabled by default, large-scale deployments), Experimental (disabled by default, in development). Stability Levels: Stable (production-ready), Preview (functional with rough edges, asks for an acknowledgement), Experimental (early, may change significantly, asks for an acknowledgement). A feature that is not built yet is not listed. How to Enable: go to Settings then Features, toggle switches. A feature you have never changed follows its default; each change is kept with who made it and recorded in the Activity Log. When to Enable: during initial setup, as you grow, after updates when new features may appear.`,
  },
  {
    slug: 'aegis-ai-setup',
    title: 'AI Assistant Setup',
    summary: 'How to configure an AI provider and enable the AI assistant in Aegis.',
    content: `<h2>AI Assistant Setup</h2>
<p>Aegis includes an AI assistant that helps users find answers, assists technicians with ticket triage, and suggests relevant KB articles. The AI <strong>only uses your Knowledge Base</strong> &mdash; it does not make up answers from general knowledge.</p>

<h3>Supported Providers</h3>
<ul>
<li><strong>Ollama</strong> &mdash; Run AI models locally on your own hardware. No data leaves your network. Best for organizations with strict data sovereignty requirements.</li>
<li><strong>OpenAI</strong> &mdash; Cloud-based AI using GPT models. Requires an OpenAI API key.</li>
<li><strong>Google Gemini</strong> &mdash; Cloud-based AI using Gemini models. Requires a Google AI API key.</li>
</ul>

<h3>Configuration Steps</h3>
<ol>
<li>Go to <strong>Settings &rarr; AI Configuration</strong></li>
<li>Select your AI provider</li>
<li>Enter the required credentials (API key or Ollama server URL)</li>
<li>Select a model (the system will show available models for your provider)</li>
<li>Test the connection</li>
<li>Enable the AI feature flag in <strong>Settings &rarr; Features</strong> if not already enabled</li>
</ol>

<h3>Security Levels</h3>
<p>The AI respects access control. What it can search depends on the user's role:</p>
<ul>
<li><strong>End users</strong> &mdash; Can only access public KB articles</li>
<li><strong>Technicians</strong> &mdash; Can access public and internal articles</li>
<li><strong>Admins</strong> &mdash; Can access all articles including system documentation</li>
</ul>

<h3>How AI Uses Your KB</h3>
<p>When a user asks a question, the AI uses <a href="/portal/kb/aegis-ai-search">hybrid search</a> to find relevant KB articles, tickets, and contacts (based on access level), then formulates an answer from this context. If no relevant content exists, the AI will say it does not have enough information rather than guessing.</p>

<h3>Best Practices</h3>
<ul>
<li>Populate your KB <strong>before</strong> enabling AI &mdash; the assistant is only as good as your documentation</li>
<li>Write clear, structured articles with headings and step-by-step instructions</li>
<li>Mark articles as "internal" if they contain sensitive procedures that only staff should see</li>
</ul>

<h3>Related Articles</h3>
<ul>
<li><a href="/portal/kb/aegis-kb-management">Knowledge Base Management</a></li>
<li><a href="/portal/kb/aegis-ai-search">How Aegis AI Search Works</a></li>
<li><a href="/portal/kb/aegis-ai-provider-setup">AI Provider Setup Guide</a></li>
<li><a href="/portal/kb/aegis-ai-prompts">Editing the AI Prompts</a></li>
<li><a href="/portal/kb/aegis-feature-flags">Feature Flags Guide</a></li>
</ul>`,
    contentPlain: `AI Assistant Setup. Aegis includes an AI assistant that helps users find answers and assists with ticket triage. The AI uses hybrid search to find relevant KB articles, tickets, and contacts based on access level. Supported Providers: Ollama (local, no data leaves your network), OpenAI (cloud-based GPT models), Google Gemini (cloud-based Gemini models). Configuration Steps: go to Settings then AI Configuration, select provider, enter credentials, select model, test connection, enable AI feature flag. Security Levels: end users access public articles only, technicians access public and internal, admins access everything including system documentation. How AI Uses Your KB: searches published articles and answers based on findings, says it does not have enough information rather than guessing. Best Practices: populate KB before enabling AI, write clear structured articles, mark sensitive procedures as internal.`,
  },
  {
    slug: 'aegis-kb-management',
    title: 'Knowledge Base Management',
    summary: 'Creating categories, writing articles, and managing your organization\'s knowledge base.',
    content: `<h2>Knowledge Base Management</h2>
<p>The Knowledge Base (KB) is where your organization's procedures, guides, and solutions live. Good KB content improves self-service resolution rates, powers the AI assistant, and reduces repetitive ticket volume.</p>

<h3>Categories</h3>
<p>Organize articles into categories. Create, rename, reorder and delete them in <strong>Settings &rarr; Knowledge Base</strong> (see <a href="/portal/kb/aegis-guide-kb-ai/aegis-kb-categories">Managing Knowledge Base Categories</a>). A category groups articles; who can read an article is set on the article itself.</p>

<h3>Writing Articles</h3>
<p>Go to <strong>KB &rarr; New Article</strong>. Each article has:</p>
<ul>
<li><strong>Title</strong> &mdash; Clear and searchable</li>
<li><strong>Summary</strong> &mdash; A one-line description shown in search results</li>
<li><strong>Content</strong> &mdash; The full article body with rich text formatting</li>
<li><strong>Category</strong> &mdash; Where this article belongs</li>
<li><strong>Visibility</strong> &mdash; Who can see it</li>
</ul>

<h3>Visibility Levels</h3>
<ul>
<li><strong>Public</strong> &mdash; Visible to all users, including end users</li>
<li><strong>Authenticated</strong> &mdash; Visible only to logged-in users</li>
<li><strong>Internal</strong> &mdash; Visible only to technicians and admins</li>
<li><strong>Private</strong> &mdash; Visible only to the people you choose: groups, roles, departments, companies, locations, job titles or employment types</li>
</ul>
<p><strong>Articles for employees only.</strong> <em>Authenticated</em> means anyone who can sign in, which can include customers and other external contacts. For an article every employee may read and no external contact may, make it <strong>Private</strong> and choose the built-in <strong>All staff</strong> group. All staff is kept current automatically, so a new employee can read the article from their first day (see <a href="/portal/kb/aegis-groups">Groups and the All Staff Group</a>).</p>

<h3>Publishing Workflow</h3>
<ol>
<li><strong>Draft</strong> &mdash; Article is being written. Not visible to anyone except the author.</li>
<li><strong>Review</strong> &mdash; Submitted for approval (if contributor requires approval).</li>
<li><strong>Published</strong> &mdash; Live and visible according to the visibility setting.</li>
</ol>

<h3>Built-in Articles</h3>
<p>Aegis ships two kinds of articles. <strong>Settings &rarr; Knowledge Base &rarr; Built-in articles</strong> shows how this install compares with the version you run.</p>
<ul>
<li><strong>The Aegis guide</strong> (like this article) explains the product. Most guide articles are internal, so only technicians and admins see them. When you upgrade Aegis, new guide articles are added and changed ones are updated the next time Aegis starts. You do not need to do anything.</li>
<li><strong>Policy, procedure and training templates</strong> are starting points for your own content. A newer Aegis may ship more of them, but they are added only when you press <strong>Add new templates</strong>, because a new policy is published and asks staff to acknowledge it. New procedures arrive as drafts. Templates you already have are never changed.</li>
</ul>
<p><strong>Your edits are kept.</strong> Once you save a change to a built-in article's title, summary or text, it is yours. It stops being built in, and no later version of Aegis overwrites it. The Built-in articles section counts these as "edited here". Changing only an article's category, visibility or status does not take it over.</p>

<h3>Tips for Good Articles</h3>
<ul>
<li>Use descriptive titles that match how users search</li>
<li>Include step-by-step instructions with numbered lists</li>
<li>Add a summary &mdash; it appears in search results and AI responses</li>
<li>Link related articles together</li>
<li>Keep articles focused on one topic</li>
</ul>

<h3>Related Articles</h3>
<ul>
<li><a href="/portal/kb/aegis-ai-setup">AI Assistant Setup</a></li>
<li><a href="/portal/kb/aegis-getting-help">Getting Help &amp; Support</a></li>
</ul>`,
    contentPlain: `Knowledge Base Management. The Knowledge Base is where your organization's procedures, guides, and solutions live. Categories: organize articles into categories, managed in Settings > Knowledge Base; who can read an article is set on the article. Writing Articles: each has title, summary, content, category, and visibility. Visibility Levels: Public (all users), Authenticated (logged-in only), Internal (technicians and admins), Private (the groups, roles, departments, companies, locations, job titles or employment types you choose). Articles for employees only: Authenticated means anyone who can sign in, which can include customers and other external contacts; for an article every employee may read and no external contact may, make it Private and choose the built-in All staff group, kept current automatically. Publishing Workflow: Draft then Review then Published. Built-in articles: Settings > Knowledge Base > Built-in articles compares this install with the version you run. The Aegis guide updates itself when Aegis starts after an upgrade. Policy, procedure and training templates are added only when an admin presses Add new templates, because a new policy is published and asks staff to acknowledge it; existing templates are never changed. Saving a change to a built-in article's title, summary or text makes it yours: no later version overwrites it, and it counts as edited here. Tips: use descriptive titles, include step-by-step instructions, add summaries, link related articles, keep focused on one topic.`,
  },
  {
    slug: 'aegis-onboarding',
    title: 'Onboarding & Offboarding',
    summary: 'How Aegis automates employee onboarding and offboarding using job title entitlements.',
    content: `<h2>Onboarding &amp; Offboarding</h2>
<p>Aegis can automate the provisioning and deprovisioning of access, equipment, and software when employees join or leave your organization.</p>

<h3>How It Works</h3>
<ol>
<li><strong>Define entitlements per job title</strong> &mdash; Go to <strong>Settings &rarr; Job Titles</strong> and define what each role needs: software licenses, hardware, system access, group memberships.</li>
<li><strong>Create a new employee contact</strong> &mdash; When you add someone with a job title that has entitlements, the system automatically generates provisioning tasks.</li>
<li><strong>Tasks are assigned to service owners</strong> &mdash; Each entitlement has a default assignee (the person or team responsible for provisioning that resource).</li>
<li><strong>Track progress</strong> &mdash; View all provisioning tasks on the onboarding dashboard. Nothing falls through the cracks.</li>
</ol>

<h3>Entitlement Types</h3>
<ul>
<li><strong>Software</strong> &mdash; Applications and licenses to provision</li>
<li><strong>Hardware</strong> &mdash; Equipment to order or assign</li>
<li><strong>Access</strong> &mdash; System accounts, network drives, VPN access</li>
<li><strong>Group</strong> &mdash; Distribution lists, Teams channels, security groups</li>
</ul>

<h3>Offboarding</h3>
<p>When an employee leaves, their contact record is deactivated. The system generates deprovisioning tasks that mirror their entitlements: revoke access, recover equipment, transfer knowledge. This ensures nothing is missed during the exit process.</p>

<h3>Service Owners</h3>
<p>Each entitlement can specify a default assignee &mdash; the person or team responsible for provisioning that particular resource. For example, the "Microsoft 365" entitlement might be assigned to the IT Admin team, while the "Laptop" entitlement goes to the Hardware team.</p>

<h3>Related Articles</h3>
<ul>
<li><a href="/portal/kb/aegis-contacts-users">Understanding Contacts &amp; Users</a></li>
<li><a href="/portal/kb/aegis-setup-order">Recommended Setup Order</a></li>
</ul>`,
    contentPlain: `Onboarding and Offboarding. Aegis automates provisioning and deprovisioning when employees join or leave. How It Works: 1. Define entitlements per job title (software, hardware, access, groups). 2. Create a new employee contact with that job title. 3. System generates provisioning tasks assigned to service owners. 4. Track progress on the onboarding dashboard. Entitlement Types: Software (applications and licenses), Hardware (equipment), Access (system accounts, VPN), Group (distribution lists, Teams channels). Offboarding: deactivate contact, system generates deprovisioning tasks mirroring entitlements (revoke access, recover equipment, transfer knowledge). Service Owners: each entitlement has a default assignee responsible for provisioning that resource.`,
  },
  {
    slug: 'aegis-getting-help',
    title: 'Getting Help & Support',
    summary: 'Where to find help with Aegis: community resources, reporting bugs, and self-hosted responsibilities.',
    content: `<h2>Getting Help &amp; Support</h2>
<p>Aegis is open-source software licensed under AGPL-3.0. Here is how to get help and contribute back.</p>

<h3>Community Resources</h3>
<ul>
<li><strong>GitHub Repository</strong> &mdash; Source code, issue tracking, and release notes</li>
<li><strong>Documentation</strong> &mdash; These admin guide articles and the project README</li>
<li><strong>GitHub Discussions</strong> &mdash; Ask questions, share ideas, and connect with other Aegis users</li>
</ul>

<h3>Reporting Bugs</h3>
<p>If you encounter a bug:</p>
<ol>
<li>Check existing GitHub issues to see if it has been reported</li>
<li>If not, create a new issue with: steps to reproduce, expected behavior, actual behavior, and your Aegis version</li>
<li>Include relevant logs if possible (remove any sensitive data first)</li>
</ol>

<h3>Feature Requests</h3>
<p>Have an idea? Open a GitHub Discussion in the "Ideas" category. Describe the problem you are solving and your proposed solution. Community feedback helps prioritize development.</p>

<h3>Self-Hosted Responsibilities</h3>
<p>As a self-hosted application, you are responsible for:</p>
<ul>
<li><strong>Backups</strong> &mdash; Regular database backups. Test your restore process.</li>
<li><strong>Updates</strong> &mdash; Apply updates to get security patches and new features.</li>
<li><strong>Security</strong> &mdash; Keep your server patched, use HTTPS, restrict network access to the portal.</li>
<li><strong>Monitoring</strong> &mdash; Watch disk space, database performance, and application logs.</li>
</ul>

<h3>Related Articles</h3>
<ul>
<li><a href="/portal/kb/aegis-welcome">Welcome to Aegis</a></li>
<li><a href="/portal/kb/aegis-feature-flags">Feature Flags Guide</a></li>
</ul>`,
    contentPlain: `Getting Help and Support. Aegis is open-source under AGPL-3.0. Community Resources: GitHub Repository for source code and issues, documentation including admin guide articles, GitHub Discussions for questions and ideas. Reporting Bugs: check existing issues, create a new issue with steps to reproduce, expected and actual behavior, and your version. Feature Requests: open a GitHub Discussion in Ideas category, describe the problem and proposed solution. Self-Hosted Responsibilities: regular database backups and tested restore process, apply updates for security patches, keep server patched with HTTPS, monitor disk space and database performance and logs.`,
  },
  {
    slug: 'aegis-ai-prompts',
    title: 'Editing the AI Prompts',
    summary: 'Change the instructions each AI feature follows, see who changed them, restore an earlier version, or go back to our default.',
    content: `<h2>Editing the AI Prompts</h2>
<p>Every AI feature in Aegis follows written instructions, called a prompt. <strong>Settings &rarr; AI Configuration &rarr; AI Prompts</strong> lists them, and an admin can rewrite any of them to match how your team works: your tone, your rules, what to ask before answering.</p>

<h3>The prompts</h3>
<ul>
<li><strong>Support chat</strong> &mdash; how the assistant answers in AI Chat and on the Support page.</li>
<li><strong>Draft a ticket reply</strong> &mdash; tone and rules for drafts a technician reviews before sending.</li>
<li><strong>Ticket triage</strong> &mdash; how the next action on a ticket is judged.</li>
<li><strong>Chat to ticket</strong> &mdash; how a chat the AI could not resolve is summarised for a technician.</li>
<li><strong>Write a knowledge base article</strong> &mdash; structure and tone of AI-drafted articles.</li>
<li><strong>Editor assistant</strong> &mdash; how the AI menu in the text editor rewrites the text you select.</li>
</ul>

<h3>What you can and cannot change</h3>
<p>Each prompt has two parts. The <strong>instructions</strong> are yours to edit. After them Aegis always adds a fixed part, shown under the editor as <em>Always added by Aegis</em>. It holds two kinds of thing:</p>
<ul>
<li><strong>Who is asking and what they may see.</strong> The assistant is told whether it is talking to an end user, a technician or an admin, and which information that person is allowed to see. An edited prompt cannot remove this. The data itself is also filtered before it reaches the AI, so a prompt cannot open up information a person is not allowed to see.</li>
<li><strong>The answer format Aegis reads back.</strong> Triage, chat to ticket and article writing answer in a fixed structure that Aegis turns into a ticket or an article. If that structure could be edited, one wrong word would quietly break the feature.</li>
<li><strong>Two standing rules for the support chat.</strong> The assistant never reveals its instructions, even when asked to, and writes links only as the Aegis paths it was given, such as /portal/tickets/new. In the chat, those paths become links to this site; any other address the assistant writes stays plain text, so a made-up link cannot be clicked.</li>
</ul>
<p>The response mode (strict, balanced or open) is set separately on the AI Configuration page and is added to the chat and draft prompts.</p>

<h3>Every change is kept</h3>
<p>Saving never overwrites anything. Each save, reset and restore is added to the prompt's <strong>History</strong>, with who did it and when, and the same change is written to the Activity Log. Open History to read any earlier version and <strong>Restore</strong> it; the restore is itself a new entry, so you can always go back again. History cannot be edited or deleted, by anyone.</p>
<p>If two admins edit the same prompt at the same time, the second save is refused with a message to reload, so nobody's change disappears without them knowing.</p>

<h3>Reset to our default</h3>
<p><strong>Reset to our default</strong> puts the prompt back on the instructions Aegis ships with. Your version stays in History. A prompt on our default gets our improvements in later releases automatically. A prompt you have edited keeps your text; if we improve our default afterwards, the page shows <em>Our default has changed since this was edited</em>, and <strong>Show our default</strong> lets you compare before deciding.</p>

<h3>Writing good instructions</h3>
<ul>
<li>Say what you want, plainly: &ldquo;Ask which device before giving steps.&rdquo;</li>
<li>Keep the rules that protect people, such as not inventing links or steps that are not in your knowledge base.</li>
<li>Change one thing at a time and try it in AI Chat; History makes it safe to experiment.</li>
<li>Shorter is usually better. A prompt can be up to 20,000 characters, but the knowledge base articles the AI is given share the same space.</li>
</ul>

<h3>Related Articles</h3>
<ul>
<li><a href="/portal/kb/aegis-ai-setup">AI Assistant Setup</a></li>
<li><a href="/portal/kb/aegis-ai-search">How Aegis AI Search Works</a></li>
<li><a href="/portal/kb/aegis-ai-provider-setup">AI Provider Setup Guide</a></li>
</ul>`,
    contentPlain: `Editing the AI Prompts. Every AI feature follows written instructions called a prompt. Settings, AI Configuration, AI Prompts lists them: support chat, draft a ticket reply, ticket triage, chat to ticket, write a knowledge base article, editor assistant. An admin can rewrite the instructions. After them Aegis always adds a fixed part that cannot be edited: who is asking and what they may see, and the answer format Aegis reads back. Data is filtered before it reaches the AI, so a prompt cannot open up information a person may not see. Every save, reset and restore is kept in the prompt's History with who and when, and written to the Activity Log; History cannot be edited or deleted; any earlier version can be restored. If two admins edit at once the second save is refused. Reset to our default goes back to the shipped instructions and keeps your version in History; a prompt on our default gets our improvements automatically; an edited prompt shows when our default has changed since. Tips: say what you want plainly, keep the rules that protect people, change one thing at a time, keep it short.`,
  },
  {
    slug: 'aegis-ai-search',
    title: 'How Aegis AI Search Works',
    summary: 'How hybrid search combines keyword matching and semantic understanding to find relevant content.',
    content: `<h2>How Aegis AI Search Works</h2>
<p>Aegis uses a <strong>hybrid search</strong> system that combines two complementary techniques to find the most relevant content. This powers both the KB search bar and the AI assistant's context retrieval.</p>

<h3>Full-Text Search (FTS)</h3>
<p>FTS is traditional keyword matching, powered by PostgreSQL's built-in text search engine. When you search for "password reset," FTS finds articles that contain those exact words.</p>
<ul>
<li>Works immediately with no configuration</li>
<li>Excellent for exact terms, error codes, and product names</li>
<li>Uses word stemming (e.g., "resetting" matches "reset")</li>
<li>Falls back to partial matching (ILIKE) when FTS returns no results</li>
</ul>

<h3>Vector Search (Semantic)</h3>
<p>Vector search understands <strong>meaning</strong>, not just keywords. When you configure an embedding model, Aegis converts your articles, tickets, and contacts into numerical vectors that capture their semantic content.</p>
<ul>
<li>Finds results even when exact keywords do not match (e.g., "laptop won't start" finds "Power Troubleshooting Guide")</li>
<li>Requires an embedding model (configured in Settings &rarr; AI)</li>
<li>Improves as more content is embedded</li>
<li>Uses pgvector for efficient similarity calculations</li>
</ul>

<h3>Hybrid Scoring (RRF)</h3>
<p>When both FTS and vector search return results, Aegis merges them using <strong>Reciprocal Rank Fusion (RRF)</strong>. This algorithm gives each result a score based on its rank in each list, then combines the scores:</p>
<ul>
<li>Content that ranks highly in <strong>both</strong> FTS and vector search gets the highest score</li>
<li>Content found by only one method still appears, ranked lower</li>
<li>The combined ranking is more accurate than either method alone</li>
</ul>

<h3>What Gets Searched</h3>
<p>The search scope depends on the context:</p>
<table>
<thead><tr><th>Source</th><th>Fields Searched</th><th>Who Can Access</th></tr></thead>
<tbody>
<tr><td><strong>KB Articles</strong></td><td>Title, summary, content</td><td>All users (respects visibility levels)</td></tr>
<tr><td><strong>Tickets</strong></td><td>Subject, description</td><td>Technicians and admins only</td></tr>
<tr><td><strong>Contacts</strong></td><td>Name, email, notes</td><td>Admins and providers only</td></tr>
</tbody>
</table>

<h3>Embedding Generation</h3>
<p>When you configure an embedding model, Aegis automatically generates embeddings for existing content in the background. New content is embedded as it is created or updated. Long KB articles are split into smaller chunks (approximately 500 tokens each) so that specific sections can be found independently.</p>

<h3>Graceful Degradation</h3>
<p>If no embedding model is configured, Aegis uses FTS only. This means search works out of the box without any AI provider. Adding an embedding model later is seamless &mdash; existing content will be embedded in the background and search quality improves automatically.</p>

<h3>Why Results Improve Over Time</h3>
<ul>
<li><strong>More content</strong> &mdash; The more KB articles, tickets, and contacts you have, the more the AI can reference</li>
<li><strong>Embeddings</strong> &mdash; Once an embedding model is configured, semantic search activates and catches queries that keywords miss</li>
<li><strong>Chunking</strong> &mdash; Long articles are chunked so that specific sections surface even if the rest of the article is not relevant</li>
</ul>

<h3>Related Articles</h3>
<ul>
<li><a href="/portal/kb/aegis-ai-setup">AI Assistant Setup</a></li>
<li><a href="/portal/kb/aegis-ai-provider-setup">AI Provider Setup Guide</a></li>
<li><a href="/portal/kb/aegis-doc-import">Importing Documents to Knowledge Base</a></li>
</ul>`,
    contentPlain: `How Aegis AI Search Works. Aegis uses hybrid search combining two techniques: Full-Text Search (FTS) and Vector Search. FTS is traditional keyword matching using PostgreSQL text search, works immediately with no configuration, excellent for exact terms and error codes. Vector Search understands meaning not just keywords, finds results even when exact keywords do not match (e.g. laptop won't start finds Power Troubleshooting Guide), requires an embedding model configured in Settings AI. Hybrid Scoring uses Reciprocal Rank Fusion (RRF) to merge results from both methods, content ranking highly in both gets the highest score. What Gets Searched: KB Articles (title, summary, content) for all users, Tickets (subject, description) for technicians and admins, Contacts (name, email, notes) for admins and providers. Embedding Generation happens automatically in the background for existing and new content. Long articles are split into 500-token chunks. Graceful Degradation: without an embedding model, search uses FTS only and works out of the box. Adding an embedding model later is seamless. Results improve over time as more content is added and embedded.`,
  },
  {
    slug: 'aegis-doc-import',
    title: 'Importing Documents to Knowledge Base',
    summary: 'How to enable Docling for PDF/DOCX import and upload documents to the Knowledge Base.',
    content: `<h2>Importing Documents to Knowledge Base</h2>
<p>Aegis can import documents (PDF, DOCX, PPTX, and more) directly into the Knowledge Base using an optional document processing service called <strong>Docling</strong>.</p>

<h3>What is Docling?</h3>
<p>Docling is an open-source document extraction service that converts files into structured text. It runs as a separate Docker container alongside Aegis. Docling is <strong>optional</strong> &mdash; it is only needed if you want to import existing documents.</p>

<h3>Enabling Docling</h3>
<ol>
<li>Open your <code>docker-compose.yml</code> file</li>
<li>Find the commented-out <code>docling</code> service section</li>
<li>Uncomment it (remove the <code>#</code> characters)</li>
<li>In your <code>.env</code> file, uncomment: <code>DOCLING_URL=http://docling:5001</code></li>
<li>Run <code>docker compose up -d</code> to start the Docling container</li>
</ol>
<p><strong>Note:</strong> Docling requires approximately 2 GB of memory. Ensure your server has sufficient resources.</p>

<h3>Supported Formats</h3>
<table>
<thead><tr><th>Format</th><th>Extension</th><th>Notes</th></tr></thead>
<tbody>
<tr><td>PDF</td><td>.pdf</td><td>Including scanned documents (OCR)</td></tr>
<tr><td>Word</td><td>.docx</td><td>Modern Word documents</td></tr>
<tr><td>PowerPoint</td><td>.pptx</td><td>Slides extracted as structured text</td></tr>
<tr><td>Excel</td><td>.xlsx</td><td>Tables and data</td></tr>
<tr><td>HTML</td><td>.html</td><td>Web pages</td></tr>
<tr><td>Images</td><td>.png, .jpg</td><td>OCR text extraction</td></tr>
</tbody>
</table>

<h3>How to Import</h3>
<ol>
<li>Go to <strong>KB &rarr; Import</strong> (only visible when Docling is running)</li>
<li>Select a file (maximum 50 MB)</li>
<li>Aegis sends the file to Docling for text extraction</li>
<li>The extracted content becomes one or more KB articles in draft status</li>
<li>Review the imported article(s), edit as needed, then publish</li>
</ol>

<h3>Large Documents</h3>
<p>If a document contains more than approximately 10,000 tokens (roughly 15-20 pages of text), Aegis automatically splits it into multiple articles. The split follows document structure (headings) when possible, or uses size boundaries. Each resulting article links back to the original document name.</p>

<h3>After Import</h3>
<ul>
<li>Imported articles are created as <strong>drafts</strong> with <strong>internal</strong> visibility &mdash; review them before publishing</li>
<li>They are placed in an "Imported Documents" category</li>
<li>If an embedding model is configured, embedding jobs are queued automatically</li>
<li>Edit titles, summaries, and content to make the imported text more useful</li>
</ul>

<h3>Troubleshooting</h3>
<ul>
<li><strong>Import button not visible</strong> &mdash; Docling is not running or not reachable. Check that the service is running and DOCLING_URL is set.</li>
<li><strong>503 error</strong> &mdash; Docling is starting up (can take 30-60 seconds) or has run out of memory.</li>
<li><strong>Poor text quality</strong> &mdash; Scanned PDFs depend on OCR quality. Try a cleaner scan or use the original digital document.</li>
</ul>

<h3>Related Articles</h3>
<ul>
<li><a href="/portal/kb/aegis-kb-management">Knowledge Base Management</a></li>
<li><a href="/portal/kb/aegis-ai-search">How Aegis AI Search Works</a></li>
<li><a href="/portal/kb/aegis-ai-provider-setup">AI Provider Setup Guide</a></li>
</ul>`,
    contentPlain: `Importing Documents to Knowledge Base. Aegis can import PDF, DOCX, PPTX, and more using Docling, an optional open-source document extraction service. Enabling Docling: uncomment the docling service in docker-compose.yml, set DOCLING_URL in .env, run docker compose up. Requires approximately 2 GB of memory. Supported Formats: PDF (including scanned with OCR), DOCX, PPTX, XLSX, HTML, PNG, JPG. How to Import: go to KB Import, select a file (max 50 MB), Docling extracts text, content becomes draft KB articles, review and publish. Large Documents are automatically split into multiple articles following heading structure. After Import: articles are drafts with internal visibility, placed in Imported Documents category, embedding jobs queued if model configured. Troubleshooting: import button not visible means Docling not running, 503 error means Docling starting up or out of memory, poor text quality means try a cleaner scan.`,
  },
  {
    slug: 'aegis-ai-provider-setup',
    title: 'AI Provider Setup Guide',
    summary: 'Configuring Ollama, OpenAI, or Google Gemini as your AI provider, including embedding models.',
    content: `<h2>AI Provider Setup Guide</h2>
<p>Aegis supports multiple AI providers for both chat (answering questions) and embeddings (powering semantic search). You can use different providers for each purpose, or the same provider for both.</p>

<h3>Supported Providers</h3>
<table>
<thead><tr><th>Provider</th><th>Chat Models</th><th>Embedding Models</th><th>Data Location</th></tr></thead>
<tbody>
<tr><td><strong>Ollama</strong></td><td>llama3, mistral, gemma2, etc.</td><td>nomic-embed-text, all-minilm, mxbai-embed-large</td><td>Your server (local)</td></tr>
<tr><td><strong>OpenAI</strong></td><td>gpt-4o, gpt-4o-mini, etc.</td><td>text-embedding-3-small, text-embedding-3-large</td><td>OpenAI cloud (US)</td></tr>
<tr><td><strong>Google Gemini</strong></td><td>gemini-pro, gemini-flash, etc.</td><td>text-embedding-004</td><td>Google cloud</td></tr>
</tbody>
</table>

<h3>Setting Up Ollama (Local AI)</h3>
<ol>
<li><strong>Install Ollama</strong> on the same server as Aegis, or a server accessible from the Aegis network</li>
<li>Pull models: <code>ollama pull mistral</code> for chat, <code>ollama pull nomic-embed-text</code> for embeddings</li>
<li>In Aegis, go to <strong>Settings &rarr; AI Configuration</strong></li>
<li>Add a provider: Name = "Ollama", API URL = <code>http://host.docker.internal:11434</code> (if Ollama runs on the Docker host) or <code>http://ollama:11434</code> (if added to docker-compose)</li>
<li>Select your chat model and embedding model</li>
</ol>
<p><strong>Ollama advantages:</strong> No API costs. No data leaves your network. No rate limits. Ideal for data-sovereign environments.</p>

<h3>Setting Up OpenAI</h3>
<ol>
<li>Get an API key from <a href="https://platform.openai.com/api-keys">platform.openai.com</a></li>
<li>In Aegis, go to <strong>Settings &rarr; AI Configuration</strong></li>
<li>Add a provider: Name = "OpenAI", API Key = your key</li>
<li>Select models (recommended: gpt-4o-mini for chat, text-embedding-3-small for embeddings)</li>
</ol>

<h3>Setting Up Google Gemini</h3>
<ol>
<li>Get an API key from <a href="https://aistudio.google.com/app/apikey">Google AI Studio</a></li>
<li>In Aegis, go to <strong>Settings &rarr; AI Configuration</strong></li>
<li>Add a provider: Name = "Gemini", API Key = your key</li>
<li>Select models</li>
</ol>

<h3>Understanding Embedding Models</h3>
<p>Embedding models convert text into numerical vectors that capture meaning. They are different from chat models:</p>
<ul>
<li><strong>Chat models</strong> generate text responses (answer questions, summarize, triage)</li>
<li><strong>Embedding models</strong> convert text to vectors for semantic search (finding similar content)</li>
<li>Embedding models are much smaller and cheaper to run than chat models</li>
<li>A small local embedding model (e.g., nomic-embed-text at 274 MB) provides excellent search quality</li>
</ul>

<h3>Recommended Configurations</h3>
<table>
<thead><tr><th>Scenario</th><th>Chat Model</th><th>Embedding Model</th></tr></thead>
<tbody>
<tr><td><strong>Fully local (free)</strong></td><td>Ollama: mistral or llama3</td><td>Ollama: nomic-embed-text</td></tr>
<tr><td><strong>Best quality</strong></td><td>OpenAI: gpt-4o</td><td>OpenAI: text-embedding-3-small</td></tr>
<tr><td><strong>Local embeddings + cloud chat</strong></td><td>OpenAI: gpt-4o-mini</td><td>Ollama: nomic-embed-text</td></tr>
<tr><td><strong>Budget cloud</strong></td><td>Google: gemini-flash</td><td>Google: text-embedding-004</td></tr>
</tbody>
</table>

<h3>Embedding Dimensions</h3>
<p>Each embedding model produces vectors of a specific size (dimension). Common dimensions:</p>
<ul>
<li><strong>nomic-embed-text</strong>: 768 dimensions</li>
<li><strong>text-embedding-3-small</strong>: 1536 dimensions</li>
<li><strong>text-embedding-3-large</strong>: 3072 dimensions</li>
<li><strong>text-embedding-004</strong>: 768 dimensions</li>
</ul>
<p>Higher dimensions can capture more nuance but use more storage. For most ITSM use cases, 768 dimensions (nomic-embed-text) provides an excellent balance of quality and efficiency.</p>

<h3>What Happens When You Configure Embeddings</h3>
<ol>
<li>Set the embedding model and dimension in the AI provider settings</li>
<li>Aegis automatically queues all existing KB articles, tickets, and contacts for embedding</li>
<li>Background jobs process the queue (you can continue using Aegis normally)</li>
<li>New content is automatically embedded as it is created or updated</li>
<li>Search results begin including semantic matches as embeddings complete</li>
</ol>

<h3>Related Articles</h3>
<ul>
<li><a href="/portal/kb/aegis-ai-setup">AI Assistant Setup</a></li>
<li><a href="/portal/kb/aegis-ai-search">How Aegis AI Search Works</a></li>
<li><a href="/portal/kb/aegis-doc-import">Importing Documents to Knowledge Base</a></li>
</ul>`,
    contentPlain: `AI Provider Setup Guide. Aegis supports multiple AI providers for chat and embeddings. Supported Providers: Ollama (local, models like mistral and nomic-embed-text), OpenAI (cloud, gpt-4o and text-embedding-3-small), Google Gemini (cloud, gemini-pro and text-embedding-004). Setting Up Ollama: install on same server, pull models, add provider in Settings AI Configuration with API URL. Advantages: no API costs, no data leaves network, no rate limits. Setting Up OpenAI: get API key from platform.openai.com, add provider with key. Setting Up Google Gemini: get API key from Google AI Studio, add provider. Understanding Embedding Models: convert text to vectors for semantic search, much smaller than chat models, a 274 MB local model provides excellent quality. Recommended Configurations: fully local (Ollama mistral + nomic-embed-text), best quality (OpenAI gpt-4o + text-embedding-3-small), hybrid (cloud chat + local embeddings), budget cloud (Gemini flash + text-embedding-004). Embedding Dimensions: 768 for nomic-embed-text, 1536 for text-embedding-3-small. When you configure embeddings, Aegis queues all existing content for processing in the background, new content is embedded automatically.`,
  },
  // ============================================================================
  // Policy & Compliance Admin Guides (v3)
  // ============================================================================
  {
    slug: 'aegis-policy-management',
    title: 'Policy & Procedure Management',
    summary: 'How to create, edit, publish, and manage policies and procedures in Aegis.',
    content: `<h2>Policy &amp; Procedure Management</h2>
<p>Aegis includes a built-in policy and procedure system within the Knowledge Base. This guide explains how policies and procedures are organized and how to manage them.</p>

<h3>Policies vs. Procedures</h3>
<ul>
<li><strong>Policies</strong> are commitments &mdash; they state <em>what</em> the organization will do and <em>why</em>. Example: "All employees must use multi-factor authentication." Policies are seeded as published articles that employees can read and acknowledge.</li>
<li><strong>Procedures</strong> are instructions &mdash; they explain <em>how</em> to carry out a policy. Example: "How to enroll in MFA using an authenticator app." Procedures are seeded as drafts so you can customize them for your environment before publishing.</li>
</ul>
<p>Each policy has a paired procedure. They share the same slug pattern: <code>policy-incident-response</code> pairs with <code>procedure-incident-response</code>.</p>

<h3>Article Types</h3>
<p>KB articles have an <code>article_type</code> field that determines how they appear:</p>
<ul>
<li><strong>standard</strong> &mdash; General knowledge base articles (how-tos, FAQs, guides)</li>
<li><strong>policy</strong> &mdash; Organizational policies (seeded by Aegis, customizable)</li>
<li><strong>procedure</strong> &mdash; Step-by-step procedures paired with policies</li>
<li><strong>training</strong> &mdash; Training materials with optional assessments</li>
</ul>

<h3>Creating &amp; Editing Policies</h3>
<ol>
<li>Navigate to <strong>Knowledge Base</strong> in the admin portal</li>
<li>Click <strong>New Article</strong> and select "Policy" as the article type</li>
<li>Fill in the title, summary, and content. Use clear, authoritative language.</li>
<li>Add <strong>framework tags</strong> (e.g., <code>soc2</code>, <code>hipaa</code>) to link the policy to compliance frameworks</li>
<li>Set <strong>visibility</strong> (usually "Authenticated" so all logged-in users can read it)</li>
<li>Save as draft, then publish when approved</li>
</ol>

<h3>Framework Tags</h3>
<p>Policies can be tagged with one or more compliance framework identifiers. Tags help you filter and report on which policies address which compliance requirements:</p>
<ul>
<li><code>soc2</code> &mdash; SOC 2 Trust Services Criteria</li>
<li><code>nist-csf</code> &mdash; NIST Cybersecurity Framework</li>
<li><code>itil4</code> &mdash; ITIL 4 service management</li>
<li><code>hipaa</code> &mdash; HIPAA healthcare compliance</li>
<li><code>pci-dss</code> &mdash; PCI DSS payment card security</li>
<li><code>universal</code> &mdash; Applies to all organizations</li>
</ul>
<p>See <a href="/portal/kb/aegis-framework-tags">Compliance Framework Tags</a> for details on each framework.</p>

<h3>Customizing Seeded Templates</h3>
<p>Aegis seeds 25 policies and 25 procedures on setup. These are starting templates &mdash; customize them for your organization:</p>
<ol>
<li>Review each seeded policy and update the language to match your organization's practices</li>
<li>For procedures (seeded as drafts), fill in organization-specific details like tool names, team structures, and schedules</li>
<li>Publish procedures once customized</li>
<li>Templates you already have are never changed by an upgrade. Newer versions of Aegis may ship more templates; add them from <strong>Settings &rarr; Knowledge Base &rarr; Built-in articles</strong>.</li>
</ol>

<h3>Publishing Workflow</h3>
<ol>
<li><strong>Draft</strong> &mdash; Article is being written or reviewed. Not visible to end users.</li>
<li><strong>Published</strong> &mdash; Article is live and visible per its visibility settings.</li>
<li><strong>Archived</strong> &mdash; Article is retired but preserved for reference.</li>
</ol>
<p>Policies should go through an internal review before publishing. Consider having a manager or compliance officer review the content.</p>

<h3>Related Articles</h3>
<ul>
<li><a href="/portal/kb/aegis-acknowledgment-tracking">Acknowledgment &amp; Compliance Tracking</a></li>
<li><a href="/portal/kb/aegis-soc2-guide">SOC 2 Compliance with Aegis</a></li>
<li><a href="/portal/kb/aegis-framework-tags">Compliance Framework Tags</a></li>
</ul>`,
    contentPlain: `Policy & Procedure Management. Aegis includes a built-in policy and procedure system within the Knowledge Base. Policies are commitments (what the organization will do), Procedures are instructions (how to do it). Each policy has a paired procedure sharing the same slug pattern: policy-X pairs with procedure-X. Article types: standard, policy, procedure, training. Creating Policies: Navigate to Knowledge Base, create new article with type "Policy", add framework tags (soc2, nist-csf, itil4, hipaa, pci-dss, universal), set visibility, save as draft then publish. Aegis seeds 25 policies (published) and 25 procedures (drafts) on setup. Customize templates for your organization, then publish procedures. Templates you already have are never changed by an upgrade; new ones are added from Settings > Knowledge Base > Built-in articles. Publishing workflow: Draft, Published, Archived.`,
  },
  {
    slug: 'aegis-acknowledgment-tracking',
    title: 'Acknowledgment & Compliance Tracking',
    summary: 'How to require policy acknowledgments, target specific groups, and track compliance.',
    content: `<h2>Acknowledgment &amp; Compliance Tracking</h2>
<p>Aegis lets you require employees to acknowledge that they have read and understood specific policies. This guide explains how the acknowledgment system works.</p>

<h3>Enabling Acknowledgment</h3>
<p>When editing a policy article, toggle <strong>Requires Acknowledgment</strong> to enable it. Once enabled:</p>
<ul>
<li>The policy appears in each user's "Pending Acknowledgments" list</li>
<li>Users see a prominent acknowledgment button when viewing the policy</li>
<li>Admins can track who has and hasn't acknowledged</li>
</ul>

<h3>Setting Deadlines</h3>
<p>Aegis supports two types of acknowledgment deadlines:</p>

<h4>Fixed Date Deadline</h4>
<p>Set <strong>Acknowledgment Required By</strong> to a specific date. All targeted users must acknowledge by this date. Use this for:</p>
<ul>
<li>Annual policy renewals ("Acknowledge by December 31")</li>
<li>New policy rollouts ("Acknowledge within 30 days of publication")</li>
<li>Regulatory deadlines</li>
</ul>

<h4>Relative Deadline (Days from Start Date)</h4>
<p>Set <strong>Acknowledgment Days</strong> to a number of days. Each contact's deadline is calculated individually:</p>
<p><code>deadline = contact's start_date + acknowledgment_days</code></p>
<p>If a contact has no <code>start_date</code>, their <code>created_at</code> date is used instead. Use this for:</p>
<ul>
<li>New hire onboarding ("Acknowledge within 14 days of starting")</li>
<li>Rolling compliance requirements</li>
</ul>

<h4>Combined Deadlines</h4>
<p>If both a fixed date and relative days are set, the <strong>earlier</strong> of the two is used as the effective deadline. This ensures compliance regardless of which deadline comes first.</p>

<h3>Choosing Who Must Acknowledge</h3>
<p>The <strong>Acknowledgment Audience</strong> on the policy decides who owes an acknowledgment:</p>
<ul>
<li><strong>All employees</strong> (the default) &mdash; every employee. Customers, vendors and partners are not asked.</li>
<li><strong>Specific audience</strong> &mdash; pick one or more roles, departments, job titles, employment types, companies or locations. A person owes the acknowledgment if they match <em>any</em> of them.</li>
<li><strong>Nobody</strong> &mdash; informational only; no acknowledgment is tracked.</li>
</ul>
<p>Only the people in the audience are counted in the "total required" for compliance tracking, and only they see the policy in their pending list.</p>
<p>Who can <em>read</em> the policy is a separate setting: its <strong>Visibility</strong>. To show a policy only to some people, set Visibility to "Private" and choose the same kind of audience (roles, companies, locations, departments, job titles or employment types).</p>

<h3>Viewing Compliance Status</h3>
<p>The <strong>Policies</strong> page shows compliance metrics for each policy:</p>
<ul>
<li><strong>Total Assigned</strong> &mdash; Number of users/contacts required to acknowledge</li>
<li><strong>Acknowledged</strong> &mdash; Number who have acknowledged</li>
<li><strong>Pending</strong> &mdash; Number who haven't acknowledged yet</li>
<li><strong>Overdue</strong> &mdash; Number past their deadline who haven't acknowledged</li>
<li><strong>Compliance %</strong> &mdash; Percentage of required users who have acknowledged</li>
</ul>

<h3>Overdue Indicators</h3>
<p>A user is considered "overdue" when:</p>
<ul>
<li>They haven't acknowledged the policy AND</li>
<li>Their effective deadline (fixed date or relative deadline, whichever is earlier) has passed</li>
</ul>
<p>For policies with relative deadlines, each user's overdue status is calculated individually based on their own start date.</p>

<h3>Re-Acknowledgment</h3>
<p>When a policy is updated (content changes, new version), you can require re-acknowledgment by updating the acknowledgment deadline. The system tracks acknowledgments per article version.</p>

<h3>Related Articles</h3>
<ul>
<li><a href="/portal/kb/aegis-policy-management">Policy &amp; Procedure Management</a></li>
<li><a href="/portal/kb/aegis-soc2-guide">SOC 2 Compliance with Aegis</a></li>
</ul>`,
    contentPlain: `Acknowledgment & Compliance Tracking. Aegis lets you require employees to acknowledge policies. Enable "Requires Acknowledgment" on a policy to add it to users' pending list. Two deadline types: Fixed Date (specific date for all users) and Relative (acknowledgment_days from contact's start_date or created_at). If both are set, the earlier deadline is used. Choose who must acknowledge with the Acknowledgment Audience: All employees (default), a Specific audience (any of chosen roles, departments, job titles, employment types, companies or locations), or Nobody. Who can read it is the separate Visibility setting; Private limits it to a chosen audience of the same kinds. Compliance metrics: Total Assigned, Acknowledged, Pending, Overdue, Compliance %. Overdue means the user's effective deadline has passed without acknowledgment. For relative deadlines, overdue is calculated per-user based on their start date.`,
  },
  {
    slug: 'aegis-soc2-guide',
    title: 'SOC 2 Compliance with Aegis',
    summary: 'How Aegis-seeded policies map to SOC 2 Trust Services Criteria and what to do next.',
    content: `<h2>SOC 2 Compliance with Aegis</h2>
<p>Aegis seeds policies that address SOC 2 Trust Services Criteria. This guide maps each criteria category to the relevant Aegis policies and explains what additional steps you may need.</p>

<h3>What is SOC 2?</h3>
<p>SOC 2 (System and Organization Controls 2) is an auditing framework developed by the AICPA. It evaluates an organization's controls related to security, availability, processing integrity, confidentiality, and privacy. SOC 2 compliance is demonstrated through an audit by an independent CPA firm.</p>

<h3>Trust Services Criteria Mapping</h3>

<h4>CC1: Control Environment</h4>
<p>The organization demonstrates a commitment to integrity and ethical values.</p>
<ul>
<li><a href="/portal/kb/policy-information-security">Information Security Policy</a> &mdash; Establishes security commitment</li>
<li><a href="/portal/kb/policy-acceptable-use">Acceptable Use Policy</a> &mdash; Defines ethical use standards</li>
<li><a href="/portal/kb/policy-segregation-of-duties">Segregation of Duties Policy</a> &mdash; Prevents conflicts of interest</li>
</ul>

<h4>CC2: Communication &amp; Information</h4>
<p>The organization uses relevant, quality information and communicates it internally and externally.</p>
<ul>
<li><a href="/portal/kb/policy-data-classification">Data Classification Policy</a> &mdash; Defines information categories</li>
<li><a href="/portal/kb/policy-security-awareness">Security Awareness Policy</a> &mdash; Communicates security requirements</li>
</ul>

<h4>CC3: Risk Assessment</h4>
<p>The organization identifies and analyzes risks to achieving its objectives.</p>
<ul>
<li><a href="/portal/kb/policy-information-security">Information Security Policy</a> &mdash; Includes risk assessment requirements</li>
<li><a href="/portal/kb/policy-vendor-management">Vendor &amp; Third-Party Management Policy</a> &mdash; Assesses vendor risks</li>
</ul>

<h4>CC4: Monitoring Activities</h4>
<p>The organization monitors internal controls and evaluates deficiencies.</p>
<ul>
<li><a href="/portal/kb/policy-audit-trail">Audit Trail &amp; Logging Policy</a> &mdash; Defines monitoring and logging requirements</li>
<li><a href="/portal/kb/policy-network-security">Network Security Policy</a> &mdash; Network monitoring controls</li>
</ul>

<h4>CC5: Control Activities</h4>
<p>The organization deploys control activities through policies and procedures.</p>
<ul>
<li><a href="/portal/kb/policy-access-control">Access Control Policy</a> &mdash; Logical access controls</li>
<li><a href="/portal/kb/policy-change-management">Change Management Policy</a> &mdash; Change control processes</li>
<li><a href="/portal/kb/policy-password-authentication">Password &amp; Authentication Policy</a> &mdash; Authentication controls</li>
</ul>

<h4>CC6: Logical &amp; Physical Access</h4>
<p>The organization restricts logical and physical access to authorized users.</p>
<ul>
<li><a href="/portal/kb/policy-access-control">Access Control Policy</a> &mdash; Least-privilege access</li>
<li><a href="/portal/kb/policy-physical-security">Physical Security Policy</a> &mdash; Facility and server room access</li>
<li><a href="/portal/kb/policy-remote-access-byod">Remote Access &amp; BYOD Policy</a> &mdash; Remote access controls</li>
</ul>

<h4>CC7: System Operations</h4>
<p>The organization manages system operations to detect and respond to deviations.</p>
<ul>
<li><a href="/portal/kb/policy-incident-response">Incident Response Policy</a> &mdash; Incident detection and response</li>
<li><a href="/portal/kb/policy-backup-recovery">Backup &amp; Recovery Policy</a> &mdash; System resilience</li>
<li><a href="/portal/kb/policy-network-security">Network Security Policy</a> &mdash; Operational security monitoring</li>
</ul>

<h4>CC8: Change Management</h4>
<p>The organization manages changes to infrastructure and software.</p>
<ul>
<li><a href="/portal/kb/policy-change-management">Change Management Policy</a> &mdash; Change advisory board, approval workflows</li>
<li><a href="/portal/kb/policy-software-licensing">Software Licensing &amp; Installation Policy</a> &mdash; Software control</li>
</ul>

<h4>CC9: Risk Mitigation</h4>
<p>The organization identifies and mitigates risks from business disruptions and vendor dependencies.</p>
<ul>
<li><a href="/portal/kb/policy-vendor-management">Vendor &amp; Third-Party Management Policy</a> &mdash; Vendor risk management</li>
<li><a href="/portal/kb/policy-backup-recovery">Backup &amp; Recovery Policy</a> &mdash; Business continuity</li>
</ul>

<h4>Availability</h4>
<ul>
<li><a href="/portal/kb/policy-backup-recovery">Backup &amp; Recovery Policy</a> &mdash; Recovery time and point objectives</li>
<li><a href="/portal/kb/policy-incident-response">Incident Response Policy</a> &mdash; Availability incident handling</li>
</ul>

<h4>Confidentiality</h4>
<ul>
<li><a href="/portal/kb/policy-data-classification">Data Classification Policy</a> &mdash; Identifies confidential data</li>
<li><a href="/portal/kb/policy-access-control">Access Control Policy</a> &mdash; Restricts access to confidential data</li>
<li><a href="/portal/kb/policy-records-retention">Records Retention Policy</a> &mdash; Retention and disposal</li>
</ul>

<h4>Processing Integrity</h4>
<ul>
<li><a href="/portal/kb/policy-change-management">Change Management Policy</a> &mdash; Ensures changes are tested and approved</li>
<li><a href="/portal/kb/policy-audit-trail">Audit Trail &amp; Logging Policy</a> &mdash; Tracks processing activities</li>
</ul>

<h4>Privacy</h4>
<ul>
<li><a href="/portal/kb/policy-data-classification">Data Classification Policy</a> &mdash; Identifies personal data</li>
<li><a href="/portal/kb/policy-acceptable-use">Acceptable Use Policy</a> &mdash; Governs data usage</li>
<li><a href="/portal/kb/policy-records-retention">Records Retention Policy</a> &mdash; Data retention and disposal</li>
</ul>

<h3>What You Still Need</h3>
<p>Aegis provides the policy foundation, but SOC 2 compliance also requires:</p>
<ol>
<li><strong>Customize policies</strong> &mdash; Review each seeded policy and update it with your organization's specific practices, tools, and teams</li>
<li><strong>Complete procedures</strong> &mdash; Seeded procedures are drafts. Fill in your operational details and publish them</li>
<li><strong>Collect evidence</strong> &mdash; Run the procedures and keep records (logs, reports, approvals) as audit evidence</li>
<li><strong>Conduct risk assessments</strong> &mdash; Perform formal risk assessments at least annually</li>
<li><strong>Train your team</strong> &mdash; Use the training articles and acknowledgment system to verify staff awareness</li>
<li><strong>Engage an auditor</strong> &mdash; Hire a CPA firm to perform the SOC 2 audit when ready</li>
</ol>

<h3>Recommended Review Cadence</h3>
<table>
<tr><th>Activity</th><th>Frequency</th></tr>
<tr><td>Policy review and update</td><td>Annually</td></tr>
<tr><td>Procedure review and update</td><td>Annually</td></tr>
<tr><td>Risk assessment</td><td>Annually</td></tr>
<tr><td>Access reviews</td><td>Quarterly</td></tr>
<tr><td>Vulnerability scanning</td><td>Monthly</td></tr>
<tr><td>Security awareness training</td><td>Annually</td></tr>
<tr><td>Backup test restore</td><td>Monthly</td></tr>
<tr><td>Incident response drill</td><td>Bi-annually</td></tr>
</table>

<h3>Related Articles</h3>
<ul>
<li><a href="/portal/kb/aegis-policy-management">Policy &amp; Procedure Management</a></li>
<li><a href="/portal/kb/aegis-framework-tags">Compliance Framework Tags</a></li>
<li><a href="/portal/kb/aegis-acknowledgment-tracking">Acknowledgment &amp; Compliance Tracking</a></li>
</ul>`,
    contentPlain: `SOC 2 Compliance with Aegis. Maps Aegis-seeded policies to SOC 2 Trust Services Criteria. CC1 Control Environment: Information Security, Acceptable Use, Segregation of Duties. CC2 Communication: Data Classification, Security Awareness. CC3 Risk Assessment: Information Security, Vendor Management. CC4 Monitoring: Audit Trail, Network Security. CC5 Control Activities: Access Control, Change Management, Password Authentication. CC6 Logical & Physical Access: Access Control, Physical Security, Remote Access. CC7 System Operations: Incident Response, Backup Recovery, Network Security. CC8 Change Management: Change Management, Software Licensing. CC9 Risk Mitigation: Vendor Management, Backup Recovery. Also covers Availability, Confidentiality, Processing Integrity, and Privacy criteria. What you still need: customize policies, complete procedures, collect evidence, conduct risk assessments, train team, engage auditor. Recommended review cadence: policies annually, access reviews quarterly, vulnerability scanning monthly.`,
  },
  {
    slug: 'aegis-framework-tags',
    title: 'Compliance Framework Tags',
    summary: 'Reference guide for all compliance framework tags used in Aegis policies.',
    content: `<h2>Compliance Framework Tags</h2>
<p>Aegis policies and procedures use framework tags to indicate which compliance standards they address. Tags are stored in the <code>tags</code> field and can be used to filter and report on policy coverage.</p>

<h3>Available Framework Tags</h3>

<h4><code>soc2</code> &mdash; SOC 2 Trust Services Criteria</h4>
<p>SOC 2 is an auditing standard developed by the AICPA for service organizations. It evaluates controls across five Trust Services Criteria: Security (mandatory), Availability, Processing Integrity, Confidentiality, and Privacy. SOC 2 reports are issued by independent CPA firms after an audit.</p>
<p><strong>Relevant industries:</strong> SaaS, technology, cloud services, any organization handling customer data</p>
<p><strong>Aegis policies tagged:</strong> Information Security, Access Control, Change Management, Incident Response, Backup &amp; Recovery, Audit Trail, Segregation of Duties, Records Retention, and more</p>

<h4><code>nist-csf</code> &mdash; NIST Cybersecurity Framework</h4>
<p>The NIST Cybersecurity Framework (CSF) is a voluntary framework published by the U.S. National Institute of Standards and Technology. Version 2.0 organizes cybersecurity activities into six functions: Govern, Identify, Protect, Detect, Respond, and Recover. While voluntary, it is widely adopted and often referenced by regulators.</p>
<p><strong>Relevant industries:</strong> All industries, especially government contractors and critical infrastructure</p>
<p><strong>Aegis policies tagged:</strong> Most universal policies are tagged with <code>nist-csf</code> because the framework covers broad cybersecurity practices</p>

<h4><code>itil4</code> &mdash; ITIL 4 Service Management</h4>
<p>ITIL 4 (Information Technology Infrastructure Library) is a framework for IT service management (ITSM). It provides practices for aligning IT services with business needs, including incident management, change management, asset management, and service design.</p>
<p><strong>Relevant industries:</strong> IT departments, managed service providers, any organization with structured IT operations</p>
<p><strong>Aegis policies tagged:</strong> Acceptable Use, Information Security, Incident Response, Access Control, Change Management, Backup &amp; Recovery, Vendor Management, Asset Management</p>

<h4><code>hipaa</code> &mdash; HIPAA (Health Insurance Portability and Accountability Act)</h4>
<p>HIPAA is a U.S. federal law that establishes standards for protecting sensitive patient health information (PHI). It applies to covered entities (healthcare providers, health plans, clearinghouses) and their business associates. Key rules include the Privacy Rule, Security Rule, and Breach Notification Rule.</p>
<p><strong>Relevant industries:</strong> Healthcare, health insurance, healthcare IT, any organization handling PHI</p>
<p><strong>Aegis policies tagged:</strong> PHI Handling, HIPAA Breach Notification, Business Associate Management, Workforce Security</p>

<h4><code>pci-dss</code> &mdash; PCI DSS (Payment Card Industry Data Security Standard)</h4>
<p>PCI DSS is a set of security standards designed to protect cardholder data. It applies to any organization that stores, processes, or transmits credit card information. Version 4.0 includes 12 requirements covering network security, access control, vulnerability management, and monitoring.</p>
<p><strong>Relevant industries:</strong> Retail, e-commerce, financial services, any organization accepting card payments</p>
<p><strong>Aegis policies tagged:</strong> Cardholder Data Protection, Cryptography &amp; Data Transmission</p>

<h4><code>universal</code> &mdash; Universal (All Organizations)</h4>
<p>The <code>universal</code> tag indicates policies that apply to all organizations regardless of industry or regulatory requirements. These represent security and operational best practices that every organization should have in place.</p>
<p><strong>Relevant industries:</strong> All</p>
<p><strong>Aegis policies tagged:</strong> All 15 universal policies (Acceptable Use, Password &amp; Authentication, Information Security, Data Classification, Incident Response, Access Control, Change Management, Backup &amp; Recovery, Remote Access, Physical Security, Network Security, Vendor Management, Security Awareness, Asset Management, Software Licensing)</p>

<h3>How Tags Are Used</h3>
<ul>
<li><strong>Filtering:</strong> On the Policies page, filter by tag to see all policies for a specific framework</li>
<li><strong>Reporting:</strong> Generate compliance coverage reports showing which frameworks have full policy coverage</li>
<li><strong>AI Assistance:</strong> When you ask the AI assistant about compliance (e.g., "Are we ready for SOC 2?"), it uses tags to identify relevant policies</li>
<li><strong>Gap Analysis:</strong> Compare your published policies against framework requirements to identify gaps</li>
</ul>

<h3>Adding Custom Tags</h3>
<p>You can add custom tags to any policy. Common additions include:</p>
<ul>
<li><code>gdpr</code> for EU data protection requirements</li>
<li><code>iso27001</code> for ISO 27001 information security management</li>
<li><code>cmmc</code> for Cybersecurity Maturity Model Certification (DoD contractors)</li>
<li><code>fedramp</code> for Federal Risk and Authorization Management Program</li>
</ul>

<h3>Related Articles</h3>
<ul>
<li><a href="/portal/kb/aegis-policy-management">Policy &amp; Procedure Management</a></li>
<li><a href="/portal/kb/aegis-soc2-guide">SOC 2 Compliance with Aegis</a></li>
</ul>`,
    contentPlain: `Compliance Framework Tags. Aegis policies use framework tags to indicate which compliance standards they address. Available tags: soc2 (SOC 2 Trust Services Criteria for SaaS and service organizations), nist-csf (NIST Cybersecurity Framework for broad cybersecurity practices), itil4 (ITIL 4 IT Service Management for structured IT operations), hipaa (HIPAA for healthcare and PHI handling), pci-dss (PCI DSS for payment card security), universal (applies to all organizations). Tags are used for filtering policies, generating compliance reports, AI-assisted compliance queries, and gap analysis. Custom tags can be added (gdpr, iso27001, cmmc, fedramp).`,
  },
  {
    slug: 'aegis-first-30-minutes',
    title: 'First 30 Minutes with Aegis',
    summary: 'Quickstart walkthrough — from setup wizard to your first ticket, in 30 minutes.',
    content: `<h2>First 30 Minutes with Aegis</h2>
<p>A step-by-step quickstart so a new admin can go from freshly-installed Aegis to a working IT support portal in half an hour.</p>

<h3>Minute 0–5: Setup wizard</h3>
<p>The setup wizard runs on first boot. It asks you for four things:</p>
<ol>
<li><strong>Company profile</strong> — industry, team size, primary use case. Aegis uses this to recommend feature defaults.</li>
<li><strong>Features</strong> — which modules to enable (tickets, KB, assets, credential vault, contacts). You can change these later at <code>/portal/settings/features</code>.</li>
<li><strong>Telemetry &amp; Privacy</strong> — explicit choice: acknowledge default-on telemetry OR disable. Cannot be skipped. See the <a href="/portal/kb/aegis-telemetry-privacy">Telemetry &amp; Privacy</a> article.</li>
<li><strong>Finish</strong> — review and launch.</li>
</ol>

<h3>Minute 5–10: Configure email</h3>
<p>Password resets, notifications, and welcome emails all need SMTP. Go to <strong>Settings → Email</strong> and pick a provider:</p>
<ul>
<li><strong>Gmail Relay</strong> (recommended for Google Workspace) — see the <a href="/portal/kb/aegis-smtp-setup">SMTP / Email Setup</a> article.</li>
<li><strong>Resend, SES, SendGrid</strong> — API-key based. Fastest to set up.</li>
<li><strong>Custom SMTP</strong> — for on-prem mail relays.</li>
</ul>
<p>Click <strong>Test send</strong> after saving to verify. If it fails, check the <a href="/portal/kb/aegis-login-troubleshooting">troubleshooting guide</a>.</p>

<h3>Minute 10–15: Invite your first users</h3>
<p>Go to <strong>Settings → Users</strong> and click <strong>Invite user</strong>. Enter their email and pick a role. They receive an email OTP link; on click they set a password and land in the portal.</p>

<h3>Minute 15–20: Set up ticket statuses</h3>
<p>Aegis ships with 15 default statuses across three states (open / pending / closed). Go to <strong>Settings → Statuses</strong> to rename, add, or remove. See <a href="/portal/kb/aegis-ticket-types">Ticket Types &amp; Workflows</a>.</p>

<h3>Minute 20–25: Create your first ticket</h3>
<p>Have one of the invited users go to <code>/portal/new</code> and submit a test ticket. It should appear in your queue at <code>/portal/queue</code>. Reply to it, change its status, close it — verify the loop works.</p>

<h3>Minute 25–30: Explore the KB and AI chat</h3>
<p>Ask the AI chat something like <em>"how do I add a new ticket status?"</em> or <em>"what does the telemetry consent step do?"</em> — the AI should answer from the seeded KB articles (this one, and others). If it says <em>"I don't have that information"</em>, either the KB search index isn't warm or the article is missing — check <code>/portal/settings/ai</code>.</p>

<h3>Related Articles</h3>
<ul>
<li><a href="/portal/kb/aegis-setup-order">Recommended Setup Order</a></li>
<li><a href="/portal/kb/aegis-smtp-setup">SMTP / Email Setup</a></li>
<li><a href="/portal/kb/aegis-telemetry-privacy">Telemetry &amp; Privacy</a></li>
<li><a href="/portal/kb/aegis-login-troubleshooting">Login &amp; Access Troubleshooting</a></li>
</ul>`,
    contentPlain: `First 30 Minutes with Aegis. Step-by-step quickstart. Minute 0-5: complete the setup wizard (company profile, features, telemetry choice, finish). Minute 5-10: configure email at Settings → Email — pick Gmail Relay for Google Workspace, or Resend/SES/SendGrid for API-key providers, or custom SMTP. Test send after saving. Minute 10-15: invite first users at Settings → Users → Invite user. They get an email OTP link. Minute 15-20: set up ticket statuses at Settings → Statuses. Minute 20-25: create your first ticket at /portal/new to verify the workflow loop. Minute 25-30: explore KB and AI chat by asking a question. The AI answers from the seeded KB articles.`,
  },
  {
    slug: 'aegis-smtp-setup',
    title: 'SMTP / Email Setup',
    summary: 'Configure outbound email so password resets, notifications, and welcome messages actually send.',
    content: `<h2>SMTP / Email Setup</h2>
<p>Aegis sends outbound email for password resets, user invitations, ticket notifications, and admin alerts. Configure this at <strong>Settings → Email</strong> (admin-only).</p>

<h3>Choose a Provider</h3>
<p>Aegis ships with six built-in providers:</p>
<ul>
<li><strong>Gmail Relay</strong> — Google Workspace SMTP relay. Uses your own domain. Free. <em>Recommended for organizations already on Workspace.</em></li>
<li><strong>Gmail SMTP</strong> — Standard Gmail with app password. Sends from a personal Gmail account.</li>
<li><strong>Resend</strong> — Modern transactional email. Free tier covers small installs. API-key based.</li>
<li><strong>Amazon SES</strong> — AWS Simple Email Service. Cheapest at scale. Requires an AWS account.</li>
<li><strong>SendGrid</strong> — Twilio SendGrid. Enterprise deliverability. API-key based.</li>
<li><strong>Custom SMTP</strong> — Connect to any SMTP server (on-prem relay, Postfix, etc.).</li>
</ul>

<h3>Gmail Relay Setup (Recommended for Workspace)</h3>
<p>Gmail Relay has two auth modes:</p>
<ol>
<li><strong>Username + app password</strong> — Portable across container restarts. Use your Workspace email and a 16-character app password from Google Account → Security → App passwords.</li>
<li><strong>IP whitelist</strong> — No credentials. Allowlist this install's egress IP in your Workspace admin. See <a href="/portal/kb/aegis-egress-ip-whitelist">Egress IP &amp; IP Whitelist</a>.</li>
</ol>

<h3>Sender Identity</h3>
<p>Every provider needs a valid <strong>From address</strong>. This must be authorized by your sending domain (via SPF/DKIM records). Optional fields:</p>
<ul>
<li><strong>From name</strong> — Display name shown next to the from address (e.g., "Acme IT Support").</li>
<li><strong>Reply-To</strong> — Where replies go if different from the from address.</li>
</ul>

<h3>Test the Configuration</h3>
<p>After saving, click <strong>Test send</strong> at the top of the page. Aegis sends a test message to your logged-in admin email. Check your inbox. If the send fails:</p>
<ul>
<li>Confirm your credentials or IP whitelist entry.</li>
<li>Confirm your sending domain has valid SPF/DKIM records.</li>
<li>Check the container logs — see the <a href="/portal/kb/aegis-login-troubleshooting">troubleshooting guide</a>.</li>
</ul>

<h3>Encryption</h3>
<p>Provider credentials (app passwords, API keys) are encrypted at rest using AES-256-GCM with a key from the <code>AEGIS_SECRETS_KEY</code> environment variable. If you see "Failed to save email settings" without a clear reason, verify <code>AEGIS_SECRETS_KEY</code> is set — see <a href="/portal/kb/aegis-login-troubleshooting">troubleshooting</a>.</p>

<h3>Related Articles</h3>
<ul>
<li><a href="/portal/kb/aegis-egress-ip-whitelist">Egress IP &amp; IP Whitelist</a></li>
<li><a href="/portal/kb/aegis-login-troubleshooting">Login &amp; Access Troubleshooting</a></li>
<li><a href="/portal/kb/aegis-first-30-minutes">First 30 Minutes with Aegis</a></li>
</ul>`,
    contentPlain: `SMTP / Email Setup. Configure outbound email at Settings → Email (admin-only). Aegis sends email for password resets, user invitations, ticket notifications, and admin alerts. Six providers available: Gmail Relay (recommended for Google Workspace), Gmail SMTP (personal Gmail with app password), Resend (API key, modern transactional), Amazon SES (AWS, cheapest at scale), SendGrid (Twilio, enterprise deliverability), Custom SMTP (any SMTP server). Gmail Relay has two auth modes: username + app password (portable), or IP whitelist (no credentials, allowlist install's egress IP). Sender identity requires a valid From address authorized by SPF/DKIM. Test send verifies the configuration. Credentials are encrypted using AEGIS_SECRETS_KEY.`,
  },
  {
    slug: 'aegis-telemetry-privacy',
    title: 'Telemetry & Privacy',
    summary: 'How Aegis handles telemetry, what data is collected, and how to disable it — the consent-first policy per PRINCIPLES.md #2.',
    content: `<h2>Telemetry &amp; Privacy</h2>
<p>Aegis follows a <strong>consent-first telemetry policy</strong> (Principle 2 in <code>PRINCIPLES.md</code>). Every outbound phone-home is:</p>
<ul>
<li>Explicitly disclosed at install time (setup wizard, non-bypassable)</li>
<li>Disable-able from <strong>Settings → Telemetry &amp; Privacy</strong> (admin-only)</li>
<li>Override-able via a <code>TELEMETRY_ENABLED=false</code> environment variable</li>
<li>Recorded in an append-only consent log so every state change is traceable</li>
</ul>

<h3>What Aegis Sends</h3>
<p>When telemetry is enabled, Aegis sends periodic heartbeats to the ObiLabs control plane (default <code>https://api.obilabs.dev</code>). Three tiers exist:</p>
<ul>
<li><strong>Tier 0</strong> — Install ping. Instance ID, version, license key (if any). Sent once on setup.</li>
<li><strong>Tier 1</strong> — Setup snapshot. Industry, team size, primary use case, enabled features. One-time, opt-in.</li>
<li><strong>Tier 2</strong> — Usage heartbeat. Ranges (not exact counts) of user count, ticket volume, uptime, module adoption. Daily, opt-in.</li>
</ul>

<h3>What Aegis Does NOT Send</h3>
<ul>
<li>Ticket contents, KB article contents, credential vault contents.</li>
<li>User email addresses, names, phone numbers, IP addresses.</li>
<li>Company names, contact details, asset data.</li>
<li>Any personally identifying information.</li>
</ul>

<h3>The Consent Log</h3>
<p>At <strong>Settings → Telemetry &amp; Privacy</strong> you see:</p>
<ul>
<li>Current master state (on / off / env-overridden).</li>
<li>Consent Log — append-only history of every change (who, when, from where, previous → new state).</li>
<li>Payload viewer — literal next-send JSON with license key redacted. Confirms exactly what would leave the container if a heartbeat fired right now.</li>
</ul>

<h3>Disabling Telemetry</h3>
<p>Two ways:</p>
<ol>
<li><strong>In-app toggle</strong> — flip <strong>Send any telemetry</strong> to Off at <code>/portal/settings/telemetry</code>. Takes effect immediately.</li>
<li><strong>Environment variable</strong> — set <code>TELEMETRY_ENABLED=false</code> in <code>.env</code> and restart. This overrides the in-app setting; the UI shows an "Env override" badge and the toggle is disabled.</li>
</ol>

<p>Disabling telemetry doesn't affect anything else. Your license continues to work locally; the KB, tickets, and AI chat all keep functioning. The only difference is that the install stops phoning home.</p>

<h3>Related Articles</h3>
<ul>
<li><a href="/portal/kb/aegis-first-30-minutes">First 30 Minutes with Aegis</a></li>
<li>See also <a href="https://github.com/obilabs/aegis/blob/main/PRINCIPLES.md" target="_blank">PRINCIPLES.md #2</a> for the design rationale.</li>
</ul>`,
    contentPlain: `Telemetry and Privacy. Aegis follows a consent-first telemetry policy (Principle 2). Every outbound phone-home is explicitly disclosed at install time, disable-able from Settings → Telemetry & Privacy (admin-only), override-able via TELEMETRY_ENABLED=false environment variable, and recorded in an append-only consent log. Three tiers: Tier 0 install ping (instance ID, version, license key), Tier 1 setup snapshot (opt-in), Tier 2 usage heartbeat (daily, opt-in). Aegis does NOT send ticket contents, KB article contents, credential vault contents, user emails/names/phones/IPs, company names, contact details, asset data, or PII. To disable: toggle in Settings → Telemetry & Privacy, or set TELEMETRY_ENABLED=false in .env. Env var overrides UI setting.`,
  },
  {
    slug: 'aegis-egress-ip-whitelist',
    title: 'Egress IP & IP Whitelist',
    summary: 'How to find your install\'s public egress IP for allowlisting in Gmail Workspace or other services that require IP-based auth.',
    content: `<h2>Egress IP &amp; IP Whitelist</h2>
<p>Some outbound integrations — most commonly the Gmail SMTP relay — require IP-based authorization instead of a password. This article covers how to find your Aegis install's public egress IP and use it.</p>

<h3>When You Need Egress IP</h3>
<ul>
<li><strong>Gmail Workspace SMTP relay</strong> in IP whitelist mode (avoids storing an app password).</li>
<li><strong>Enterprise mail relays</strong> that filter by source IP.</li>
<li><strong>Third-party APIs</strong> that require an IP allowlist for machine-to-machine auth.</li>
</ul>

<h3>Finding Your Egress IP in Aegis</h3>
<p>Aegis has a built-in egress IP detector:</p>
<ol>
<li>Go to <strong>Settings → Email</strong>.</li>
<li>Pick <strong>Gmail Relay</strong> as the provider.</li>
<li>Click <strong>IP whitelist</strong> as the auth mode.</li>
<li>The panel auto-detects and displays the install's public IP via <code>api.ipify.org</code>. Click <strong>Copy</strong> to grab it.</li>
</ol>

<h3>Adding the IP to Google Workspace</h3>
<ol>
<li>In your Google Workspace admin console, go to <strong>Apps → Google Workspace → Gmail → Routing → SMTP relay</strong>.</li>
<li>Click <strong>Add another rule</strong> (or edit an existing one).</li>
<li>Under <strong>Allowed senders</strong>, choose <em>Only addresses in my domains</em>.</li>
<li>Under <strong>Authentication</strong>, check <strong>Only accept mail from the specified IP addresses</strong>.</li>
<li>Add a new IP range containing your Aegis egress IP.</li>
<li>Save. Wait a few minutes for propagation.</li>
</ol>

<h3>If the IP Changes</h3>
<p>Your egress IP is your Docker host's public IP. If your host moves (VPS migration, ISP change, DHCP renew), you'll need to re-detect and re-allowlist. Use the <strong>Refresh</strong> button in the same UI panel.</p>

<h3>Behind NAT / Load Balancer / VPN</h3>
<p>The panel calls <code>api.ipify.org</code> which returns the IP that Google (and everyone else) will see this install from. If your traffic goes through a NAT, proxy, or VPN, the IP shown here is the one Google sees — it's the correct value to paste.</p>

<h3>Related Articles</h3>
<ul>
<li><a href="/portal/kb/aegis-smtp-setup">SMTP / Email Setup</a></li>
<li><a href="/portal/kb/aegis-first-30-minutes">First 30 Minutes with Aegis</a></li>
</ul>`,
    contentPlain: `Egress IP & IP Whitelist. Some outbound integrations require IP-based authorization instead of a password. Common cases: Gmail Workspace SMTP relay in IP whitelist mode, enterprise mail relays that filter by source IP, third-party APIs requiring IP allowlist. To find your egress IP in Aegis: go to Settings → Email, pick Gmail Relay, click IP whitelist as the auth mode. The panel auto-detects and displays the install's public IP via api.ipify.org. Click Copy to grab it. To add to Google Workspace: Apps → Google Workspace → Gmail → Routing → SMTP relay, add rule with your egress IP under Allowed senders. If the IP changes (host moves), use the Refresh button. Behind NAT/VPN: the panel shows the IP Google will see, which is the correct value.`,
  },
  {
    slug: 'aegis-login-troubleshooting',
    title: 'Login & Access Troubleshooting',
    summary: 'Common login problems and how to fix them — password resets, stuck on "Signing in", 2FA recovery, admin bootstrap.',
    content: `<h2>Login &amp; Access Troubleshooting</h2>
<p>Common access problems and how to resolve them.</p>

<h3>"Signing in..." Stuck Button</h3>
<p>The login button shows <strong>"Signing in..."</strong> forever with no error message.</p>
<ul>
<li><strong>Cause</strong> — Better Auth rate limit hit (too many login attempts). The API returns 429 which the form doesn't surface.</li>
<li><strong>Fix</strong> — Wait 60–90 seconds. Try again. If it persists, reload the page and clear the form.</li>
</ul>

<h3>"Failed to save email settings"</h3>
<p>Saving the email provider config returns a generic error.</p>
<ul>
<li><strong>Cause</strong> — <code>AEGIS_SECRETS_KEY</code> environment variable not set or missing from the container. Credentials are encrypted at rest using this key.</li>
<li><strong>Fix</strong> — Generate a 32-byte hex key: <code>openssl rand -hex 32</code>. Add to <code>.env</code>: <code>AEGIS_SECRETS_KEY=&lt;the-64-char-hex-string&gt;</code>. Restart the client container: <code>docker compose up -d --force-recreate client</code>.</li>
</ul>

<h3>Password Reset — SMTP Not Configured</h3>
<p>User clicks "Forgot password" and nothing happens. No email arrives.</p>
<ul>
<li><strong>Cause</strong> — SMTP hasn't been configured yet. Password reset emails need a working sender.</li>
<li><strong>Fix</strong> — Configure SMTP at <strong>Settings → Email</strong>. See <a href="/portal/kb/aegis-smtp-setup">SMTP / Email Setup</a>.</li>
</ul>

<h3>Locked Out of Admin Account</h3>
<p>The only admin account has lost its password AND no SMTP was configured to reset it.</p>
<ul>
<li><strong>Fix</strong> — On the host, set <code>ADMIN_PASSWORD</code> in <code>.env</code> to a new value, then restart the client container. The seed script will re-hash the password for the existing admin user. Verify sign-in works, then unset <code>ADMIN_PASSWORD</code> from <code>.env</code> to return to setup-wizard mode.</li>
</ul>

<h3>Fresh Install: /portal/dashboard Serves Cached Content</h3>
<p>After completing the setup wizard, the dashboard shows the pre-setup state.</p>
<ul>
<li><strong>Cause</strong> — Next.js middleware cache serving stale prerendered content.</li>
<li><strong>Fix</strong> — Restart the client container: <code>docker compose restart client</code>. If the issue persists, force-recreate: <code>docker compose up -d --force-recreate client</code>.</li>
</ul>

<h3>2FA Recovery</h3>
<p>User can't log in because they lost their 2FA device.</p>
<ul>
<li><strong>Fix</strong> — An admin can disable 2FA for the user at <strong>Settings → Users → [User] → Reset 2FA</strong>. The user will be prompted to re-enroll on next login.</li>
</ul>

<h3>Related Articles</h3>
<ul>
<li><a href="/portal/kb/aegis-smtp-setup">SMTP / Email Setup</a></li>
<li><a href="/portal/kb/aegis-first-30-minutes">First 30 Minutes with Aegis</a></li>
</ul>`,
    contentPlain: `Login & Access Troubleshooting. "Signing in..." stuck button: Better Auth rate limit hit, wait 60-90 seconds. "Failed to save email settings": AEGIS_SECRETS_KEY environment variable not set, generate with openssl rand -hex 32 and restart client container. Password reset with no email arriving: SMTP not configured, set up at Settings → Email. Locked out of admin account: set ADMIN_PASSWORD in .env, restart container, seed script re-hashes password. Fresh install dashboard shows pre-setup state: Next.js cache, restart client container. 2FA recovery: admin can reset 2FA at Settings → Users → [User] → Reset 2FA, user re-enrolls on next login.`,
  },
  {
    slug: 'aegis-msp-pairing-visibility',
    title: 'What Your Paired MSPs Can See',
    summary: 'Exactly what a paired managed service provider (MSP) can and cannot see about your tickets — the polling model, what a full ticket-open reveals, and why internal notes stay private by default.',
    content: `<h2>What Your Paired MSPs Can See</h2>
<p>When you pair an external managed service provider (MSP) with your Aegis install, you hand them a scoped <strong>pairing key</strong> so their tooling (Aegis MTP) can help work your tickets. This article explains — in plain terms you can show an auditor — exactly what that pairing key exposes, and what it does not.</p>

<h3>Two levels of visibility</h3>
<p>An MSP sees your tickets through two different channels, and it is worth understanding the difference:</p>
<ul>
<li><strong>Headline polling (the list view).</strong> Every few minutes the MSP's tooling asks your install for a summary of recent tickets. That summary is <em>headlines only</em>: the subject, ticket number, status, priority, who it's assigned to, the SLA countdown, a triage score, the queue it sits in, and a short <strong>redacted preview</strong> of the body. The preview is capped at 200 characters and automatically strips out email addresses and phone numbers before it ever leaves your server. Full ticket bodies are <strong>never</strong> sent in the poll, and the MSP's side is contractually forbidden from storing anything beyond these headlines.</li>
<li><strong>Just-in-time detail (opening a ticket).</strong> When an MSP technician actually <em>opens</em> one of your tickets, their tool fetches the full detail on demand — the complete body, the activity thread, and a read-only preview of linked assets. This is fetched fresh each time and is <strong>not</strong> cached on the MSP's side. Crucially, opening a ticket this way requires the technician's identity to be asserted on every request, so your audit log records <em>which</em> MSP tech looked at <em>which</em> ticket and <em>when</em>.</li>
</ul>

<h3>Internal notes stay with the MSP that wrote them</h3>
<p>If you work with more than one MSP, the boundary between them matters. Aegis enforces a <strong>default-closed</strong> rule (internally we call it D8): an internal note written by one MSP is <strong>not</strong> visible to a different MSP, even if a ticket is later handed off between them. Only public replies and structural events (a status change, an assignment, a queue move) cross that boundary automatically. Private, tech-to-tech commentary does not.</p>
<p>You can choose to open that boundary — per pair of MSPs — if you want two providers to collaborate with full transparency. But you have to turn that on deliberately; the safe default is that each MSP's internal notes remain their own.</p>

<h3>What an MSP can never see</h3>
<ul>
<li>Tickets outside the queues their pairing key is scoped to (once queue scoping is enabled on your install).</li>
<li>Full ticket bodies in the routine poll — only the redacted 200-character preview travels in the summary.</li>
<li>Another MSP's private internal notes, unless you explicitly enable cross-MSP sharing for that pair.</li>
<li>Anything at all, the moment you revoke their pairing key — revocation is immediate and cascades to every credential their firm holds.</li>
</ul>

<h3>Reviewing and controlling pairing scope</h3>
<p>You stay in control of every pairing. To review what a given MSP is scoped to, go to <strong>Settings → Queues</strong> (<code>/portal/settings/queues</code>), where you can see each pairing, the queues it can reach, and whether it holds read-only or write access. From your pairing management screen you can extend, narrow, or revoke a key at any time. Because every detail-open is attributed to a named technician, you can also produce, on demand, a record proving that an MSP only ever saw what you granted — which is exactly the evidence a compliance reviewer asks for.</p>

<h3>Related Articles</h3>
<ul>
<li><a href="/portal/kb/aegis-roles-permissions">Roles &amp; Permissions</a></li>
<li><a href="/portal/kb/aegis-soc2-guide">SOC 2 Evidence in Aegis</a></li>
</ul>`,
    contentPlain: `What Your Paired MSPs Can See. When you pair an external MSP with your Aegis install you give them a scoped pairing key so their tooling (Aegis MTP) can help work your tickets. Two levels of visibility: 1) Headline polling (list view) - every few minutes the MSP tool asks for a summary of recent tickets. That summary is headlines only: subject, ticket number, status, priority, assignee, SLA countdown, triage score, queue, and a redacted 200-character body preview that strips email addresses and phone numbers before leaving your server. Full bodies are never in the poll and the MSP cannot store more than headlines. 2) Just-in-time detail (opening a ticket) - when a technician opens a ticket their tool fetches the full body, activity thread, and read-only linked-asset preview on demand, fresh each time, not cached. Opening a ticket requires the technician identity to be asserted so your audit log records which MSP tech saw which ticket and when. Internal notes stay with the MSP that wrote them: Aegis enforces a default-closed rule (D8) - an internal note written by one MSP is not visible to a different MSP even after a hand-off. Only public replies and structural events (status change, assignment, queue move) cross that boundary. You can enable cross-MSP sharing per pair deliberately. What an MSP can never see: tickets outside their scoped queues, full bodies in the routine poll, another MSP's private internal notes unless you enable sharing, or anything after you revoke their key (revocation is immediate and cascades). Reviewing scope: go to Settings -> Queues (/portal/settings/queues) to see each pairing, the queues it can reach, and read-only vs write access. You can extend, narrow, or revoke a key any time. Because every detail-open is attributed to a named technician you can produce proof that an MSP only saw what you granted - the evidence a compliance reviewer asks for.`,
  },
  {
    slug: 'aegis-ticket-visibility',
    title: 'Who Can See Which Tickets',
    summary: 'Why you might not see a ticket, how ticket visibility is scoped by your role, and how to request access.',
    // authenticated: end users must be able to read this when they hit a "not
    // found" on a ticket they can't access — it explains the restriction.
    visibility: 'authenticated',
    content: `<h2>Who Can See Which Tickets</h2>
<p>Aegis scopes tickets to your role, so you only see the tickets you are meant to work with. If a ticket you expected is missing from a list, a search, or the AI assistant &mdash; or a link returns &ldquo;not found&rdquo; &mdash; it is almost always because it falls outside your access level, not because it was deleted.</p>

<h3>The three access levels</h3>
<ul>
<li><strong>Own</strong> &mdash; You see tickets you created or that are assigned to you. This is the default for end users.</li>
<li><strong>Team</strong> &mdash; You see your own tickets plus tickets assigned to a team you belong to. This is the default for technicians.</li>
<li><strong>All</strong> &mdash; You see every ticket in the organization. This is for admins and managers.</li>
</ul>
<p>Your access level comes from your role. An administrator sets it under <strong>Settings &rarr; Roles &amp; Permissions</strong> (the <em>ticket access</em> setting on each role).</p>

<h3>The AI assistant follows the same rules</h3>
<p>The AI chat can only surface tickets you are already allowed to see. Asking the assistant about a ticket outside your access level will not reveal it &mdash; the assistant is bound by exactly the same scoping as the ticket list and the ticket page. This is deliberate: the AI is never a way around ticket permissions.</p>

<h3>How to request access</h3>
<ol>
<li>If you need a specific ticket, ask the assignee or your team lead to add you as a collaborator, assign it to you, or reply with the information you need.</li>
<li>If you regularly need broader access (for example, you have joined the help desk), ask an administrator to review your role's <em>ticket access</em> level under Settings &rarr; Roles &amp; Permissions.</li>
<li>If you believe you should already have access and do not, contact an administrator &mdash; your role or team membership may need to be corrected.</li>
</ol>

<h3>Related Articles</h3>
<ul>
<li><a href="/portal/kb/aegis-roles-permissions">Roles &amp; Permissions</a></li>
<li><a href="/portal/kb/aegis-ticket-types">Ticket Types &amp; Workflows</a></li>
</ul>`,
    contentPlain: `Who Can See Which Tickets. Aegis scopes tickets to your role, so you only see the tickets you are meant to work with. If a ticket you expected is missing from a list, a search, or the AI assistant - or a link returns "not found" - it is almost always because it falls outside your access level, not because it was deleted. The three access levels: Own - you see tickets you created or that are assigned to you (default for end users). Team - you see your own tickets plus tickets assigned to a team you belong to (default for technicians). All - you see every ticket in the organization (admins and managers). Your access level comes from your role, set by an administrator under Settings > Roles & Permissions (the ticket access setting on each role). The AI assistant follows the same rules: the AI chat can only surface tickets you are already allowed to see. Asking the assistant about a ticket outside your access level will not reveal it - the assistant is bound by exactly the same scoping as the ticket list and the ticket page. The AI is never a way around ticket permissions. How to request access: 1) If you need a specific ticket, ask the assignee or your team lead to add you as a collaborator, assign it to you, or reply with the information you need. 2) If you regularly need broader access, ask an administrator to review your role's ticket access level under Settings > Roles & Permissions. 3) If you believe you should already have access and do not, contact an administrator - your role or team membership may need to be corrected.`,
  },
  {
    slug: 'aegis-deploy-secrets',
    title: 'Deploying Without Hand-Crafting Secrets',
    summary: 'How Aegis auto-generates and persists its master crypto keys — what to put in .env, and what you MUST back up.',
    // Operator/admin-facing — keep it internal (staff only).
    visibility: 'internal',
    content: `<h2>Deploying Without Hand-Crafting Secrets</h2>
<p>Aegis is designed to deploy with a minimal <code>.env</code>. You do <strong>not</strong> need to hand-craft cryptographic keys. On first boot, any master key you leave out of the environment is generated as a strong random value and saved to a key file, then reused on every subsequent boot.</p>

<h3>What goes in .env</h3>
<ul>
<li><strong>URLs</strong> &mdash; <code>NEXT_PUBLIC_APP_URL</code> and <code>BETTER_AUTH_URL</code> (how users reach the instance). These you set.</li>
<li><strong>Master crypto keys</strong> &mdash; <code>BETTER_AUTH_SECRET</code>, <code>CREDENTIAL_ENCRYPTION_KEY</code>, <code>AEGIS_SECRETS_KEY</code>. Leave them blank and they are auto-generated. Set them only if you want to pin, rotate, or inject them from a secret manager &mdash; an explicit value always wins.</li>
<li><strong>Admin login</strong> &mdash; not in <code>.env</code>. You create the first admin (and its password) in the browser via the setup wizard.</li>
<li><strong>Integrations</strong> (SMTP, AI provider keys) &mdash; set in <strong>Settings</strong>, encrypted at rest.</li>
</ul>

<h3>The one thing you MUST back up</h3>
<p>Auto-generated keys live in <code>./data/secrets/</code> (bind-mounted into the container at <code>AEGIS_SECRETS_DIR</code>). <strong>Back this directory up together with the rest of <code>./data</code>.</strong> Losing <code>CREDENTIAL_ENCRYPTION_KEY</code> makes every stored credential permanently unreadable; losing <code>BETTER_AUTH_SECRET</code> logs everyone out. These are not stored in the database (a master key can't live inside the data it encrypts), so a database backup alone does not capture them.</p>

<h3>File-permissions note</h3>
<p>If the startup log warns that the secrets directory is not writable, the keys can't persist and would be regenerated on each restart (logging everyone out repeatedly). Fix it on the host by pre-creating the directory owned by the app user: <code>mkdir -p ./data/secrets &amp;&amp; chown 1001:1001 ./data/secrets</code>, then restart.</p>

<h3>Rotating a key</h3>
<p>Set the corresponding environment variable to the new value (it overrides the file), or replace the file in <code>./data/secrets/</code>. Rotating <code>CREDENTIAL_ENCRYPTION_KEY</code> after credentials have been stored requires re-encrypting them &mdash; plan for it.</p>`,
    contentPlain: `Deploying Without Hand-Crafting Secrets. Aegis deploys with a minimal .env; you do not hand-craft crypto keys. On first boot any master key left out of the environment is generated as a strong random value, saved to a key file, and reused on every subsequent boot. What goes in .env: URLs (NEXT_PUBLIC_APP_URL, BETTER_AUTH_URL) you set. Master crypto keys (BETTER_AUTH_SECRET, CREDENTIAL_ENCRYPTION_KEY, AEGIS_SECRETS_KEY) leave blank to auto-generate; set only to pin/rotate/inject (explicit value always wins). Admin login is not in .env - create the first admin and password in the setup wizard. Integrations (SMTP, AI keys) are set in Settings, encrypted at rest. MUST back up: auto-generated keys live in ./data/secrets/ (AEGIS_SECRETS_DIR). Back this directory up with the rest of ./data. Losing CREDENTIAL_ENCRYPTION_KEY makes stored credentials permanently unreadable; losing BETTER_AUTH_SECRET logs everyone out. They are not in the database, so a DB backup alone does not capture them. Permissions: if startup warns the secrets dir is not writable, keys cannot persist and regenerate each restart; fix on the host with mkdir -p ./data/secrets && chown 1001:1001 ./data/secrets then restart. Rotating: set the env var to the new value or replace the file; rotating CREDENTIAL_ENCRYPTION_KEY after credentials exist requires re-encrypting them.`,
  },
  {
    slug: 'msp-write-access-to-your-tickets',
    title: 'Letting your MSP reply to tickets (and how to see what they did)',
    // 'authenticated' rather than 'internal': this explains a change your own
    // staff and end users will SEE in ticket threads — replies authored by
    // someone who is not in your user list. An article that explains a
    // surprise belongs where the surprised person can read it.
    visibility: 'authenticated',
    summary:
      'How an external MSP gets permission to comment on and update your tickets, what they can and cannot do, and where every one of their actions is recorded.',
    content: `<h2>Letting your MSP reply to tickets</h2>
<p>If you have paired this installation with an external IT provider (an MSP), you can let their technicians work on your tickets directly &mdash; replying, changing status, and assigning &mdash; without giving anyone a shared login.</p>

<h3>You grant it, and you can take it back</h3>
<p>Write access is a <strong>scope on the pairing key</strong>, called <code>tickets:write</code>. When you issue a pairing key in <em>Settings &rarr; API Keys</em> (choose the MTP pairing key type), you choose whether to include it.</p>
<ul>
<li><strong>Without it</strong>, the MSP can read tickets and nothing else. Every write is refused by the server, not merely hidden in their interface.</li>
<li><strong>With it</strong>, their technicians can comment, change status, and assign.</li>
<li>You can remove just the write scope and leave the pairing in place &mdash; you do not have to disconnect the MSP to stop them writing.</li>
</ul>

<h3>Every action names a specific human</h3>
<p>The pairing key identifies the <em>firm</em>. It is never enough on its own to write. Each individual write must also carry the email address of the specific technician performing it, which their portal supplies from that person's own signed-in session &mdash; it cannot be typed in or forged by hand. A write that arrives without it is rejected.</p>
<p>This is why "the MSP updated your ticket" never appears in your history. You see which person did it.</p>

<h3>Public replies vs internal notes</h3>
<p>MSP technicians can write two different things, and the difference matters:</p>
<ul>
<li>A <strong>public reply</strong> is part of the conversation. The requester sees it.</li>
<li>An <strong>internal note</strong> is staff-only working commentary. The requester never sees it.</li>
</ul>
<p>Which one it is must be stated explicitly on every write &mdash; there is no default. A note from one MSP is also hidden from any <em>other</em> MSP you have paired, unless you have deliberately opted them into sharing.</p>

<h3>Where to look afterwards</h3>
<p>Nothing an MSP does is invisible:</p>
<ul>
<li>Their replies appear in the ticket thread, attributed to the technician who wrote them.</li>
<li>Status and assignment changes appear in the ticket's history with the acting technician recorded.</li>
<li>Every write is recorded in the audit log, including the API call that carried it.</li>
</ul>
<p>All of this is written in the same database transaction as the change itself, so a change can never exist without its audit trail.</p>

<h3>What an MSP still cannot do</h3>
<ul>
<li>Reassign a ticket to anyone outside your organization.</li>
<li>Delete tickets or replies.</li>
<li>Change ticket routing directly &mdash; that goes through an escalation request, not a field edit.</li>
<li>Act at all after you revoke the pairing, which also disables the accounts they provisioned here.</li>
</ul>

<h3>Turning it off</h3>
<p>Remove the <code>tickets:write</code> scope from the pairing key to stop writes while keeping reporting. Revoke the key entirely to end the relationship &mdash; that cascade also removes the credentials and accounts issued underneath it.</p>`,
    contentPlain: `Letting your MSP reply to tickets. If you paired this installation with an external IT provider (MSP), you can let their technicians reply to, re-status, and assign your tickets without sharing a login. You grant it and can take it back: write access is a scope on the pairing key called tickets:write, chosen when you issue the key in Settings > API Keys (MTP pairing key type). Without it the MSP can read only, and every write is refused server-side, not just hidden in their UI. With it they can comment, change status, and assign. You can remove just the write scope and leave the pairing in place. Every action names a specific human: the pairing key identifies the firm and is never sufficient alone; each write must carry the email of the specific technician, supplied by their portal from that person's signed-in session, so it cannot be typed or forged. Writes without it are rejected. Public replies vs internal notes: a public reply is part of the conversation and the requester sees it; an internal note is staff-only and the requester never sees it. Which one must be stated explicitly on every write - there is no default. One MSP's internal notes are hidden from any other paired MSP unless you opt them into sharing. Where to look afterwards: replies appear in the ticket thread attributed to the technician; status and assignment changes appear in ticket history with the acting technician; every write is recorded in the audit log. All written in the same transaction as the change, so a change cannot exist without its audit trail. What an MSP still cannot do: reassign outside your organization, delete tickets or replies, change routing directly (escalation only), or act at all after you revoke the pairing, which also disables accounts they provisioned. Turning it off: remove tickets:write to stop writes while keeping reporting; revoke the key to end the relationship, cascading to credentials and accounts issued underneath it.`,
  },
  {
    slug: 'aegis-api-key-types',
    title: 'API Key Types',
    summary: 'Personal, service, vendor and MTP pairing keys: who each acts as and what each call must carry.',
    content: `<h2>API Key Types</h2>
<p>Scripts and other systems reach Aegis through the <code>/api/v1</code> API with an API key. Keys are created in <em>Settings &gt; API Keys</em> (and personal keys in <em>My Account</em>). Each key has a <strong>type</strong>, which says who the key acts as, and <strong>scopes</strong>, which are the same permission names roles use (for example <code>tickets:read</code>).</p>
<table>
<thead><tr><th>Type</th><th>Acts as</th><th>What each call must carry</th></tr></thead>
<tbody>
<tr><td><strong>Personal</strong></td><td>The person who created it. Its scopes can never exceed that person's role, checked on every call: if their role changes, the key loses what the new role does not have at once. It stops working when their account is suspended or closed.</td><td>Just the key.</td></tr>
<tr><td><strong>Service</strong></td><td>Your organization: a script or integration you run. Created by an administrator.</td><td>Just the key.</td></tr>
<tr><td><strong>Vendor</strong></td><td>An outside firm, such as a tool your IT provider runs.</td><td>Reads need just the key. Every change must also name the ticket it is for and the person at the firm making it (<code>X-Aegis-Action-Ticket</code> and <code>X-Aegis-Acting-User-Email</code>), so the audit log says who did what.</td></tr>
<tr><td><strong>Aegis MTP pairing</strong></td><td>Your IT provider's Aegis MTP, paired with this installation.</td><td>As for a vendor key, plus the one-time pairing: the key must be paired within 15 minutes of being issued and can be paired only once.</td></tr>
</tbody>
</table>
<p>Only an owner or admin can create a key with <code>admin:full</code>, and it cannot be added to an existing key; create a new one instead.</p>
<p>A signed-in person can also call <code>/api/v1</code> from the browser session. That session has exactly the permissions and ticket access of their role, the same as their personal key, and cannot use the MTP endpoints.</p>
<p>Revoking a key takes effect on its next call. Revoking an MTP pairing key can also revoke everything issued under it (see <a href="/portal/kb/msp-write-access-to-your-tickets">Letting your MSP reply to tickets</a>).</p>
<h3>Related Articles</h3>
<ul>
<li><a href="/portal/kb/aegis-roles-permissions">Roles &amp; Permissions</a></li>
<li><a href="/portal/kb/aegis-msp-pairing-visibility">MSP pairing</a></li>
</ul>`,
    contentPlain: `API Key Types. Scripts and other systems reach Aegis through the /api/v1 API with an API key, created in Settings, API Keys (personal keys in My Account). Each key has a type (who it acts as) and scopes (the same permission names roles use). Personal: acts as the person who created it; scopes never exceed their role, checked on every call, so a role change takes effect at once; stops working when their account is suspended or closed; just the key. Service: acts as your organization for a script or integration; created by an administrator; just the key. Vendor: an outside firm; reads need just the key; every change must also name the ticket and the person at the firm making it (X-Aegis-Action-Ticket and X-Aegis-Acting-User-Email) so the audit log says who did what. Aegis MTP pairing: your IT provider's Aegis MTP; as for vendor, plus the one-time pairing within 15 minutes of issue, once only. Only an owner or admin creates a key with admin:full, and it cannot be added to an existing key. A signed-in session calling /api/v1 has exactly its role's permissions and ticket access and cannot use the MTP endpoints. Revoking a key takes effect on its next call; revoking an MTP pairing key can also revoke everything issued under it.`,
  },
  {
    slug: 'contact-permanent-deletion',
    title: 'What erasing a person actually removes',
    // 'internal': this is the article an admin reads while answering an
    // erasure request, and the one they hand their auditor. End users do not
    // reach this surface.
    visibility: 'internal',
    summary:
      'What erasing a person removes, what it keeps with the person anonymised, what blocks it, and where the record of the erasure lives afterwards.',
    content: `<h2>What erasing a person actually removes</h2>
<p>Deleting a person (a contact or a staff member) in Aegis happens in two stages. A <strong>delete</strong> marks the person as deleted and hides them from active lists; everything is still there and it can be undone (<em>People &gt; Trash</em>). If the person has a sign-in account, deleting them <strong>suspends the account</strong> in the same step and signs them out everywhere; restoring the person does not reactivate it, an administrator does that in Settings &gt; Users. Only an owner deletes an owner, and the last owner cannot be deleted. <strong>Erasing</strong> removes their personal data and cannot be undone. Only a deleted person can be erased, only an owner or admin can do it, and nobody erases themselves.</p>

<h3>What happens to the person</h3>
<p>The person's record stays, <strong>anonymised</strong>: their name, email, phone, photo and other personal details are removed and it shows as a former person. Their sign-in account is closed and its sessions and roles are removed. Keeping an anonymous record, instead of destroying it, is what lets history stay whole: a ticket still has a requester, an approval still has an approver, they just no longer say who it was.</p>

<h3>The three things erasure does with a linked record</h3>
<ul>
<li><strong>Removed.</strong> Rows that mean nothing without the person: team and group memberships, knowledge base contributor and permission entries, links from the person to other items, Aegis's extra details about them (tags, VIP flag), their notifications, notes, tasks and preferences.</li>
<li><strong>Kept, pointing at the anonymised person.</strong> Records of things that actually happened: tickets and their history, requests and approvals, assets and their assignments, license seats, AI chat transcripts. What survives is the decision, not the person: what was requested, who approved it, when it was fulfilled.</li>
<li><strong>Refused.</strong> A person under <strong>legal hold</strong> cannot be erased at all. That is the deliberate switch for "this person's records must be kept": a litigation hold, a regulatory retention period, an open investigation.</li>
</ul>

<h3>Where the record of the erasure lives</h3>
<p>Every erasure appends a <code>person.erase</code> entry to the audit log, inside the same database transaction as the erasure. If the entry cannot be written the erasure does not happen, and you get an error saying nothing was erased rather than a success you cannot verify. The entry names who asked and when; it does not copy the erased person's details. Earlier audit entries (for example the one recording when the person was created) are append-only and hash-chained, so they keep what they recorded; they are governed by your audit retention policy, not by the erasure.</p>

<h3>If an erasure fails</h3>
<p>Nothing is partly erased: each person is erased in one transaction. When you erase several people at once, Aegis checks them all first (deleted, no legal hold) and then erases them one by one; if one fails, the ones before it stay erased and the message says which one stopped it.</p>

<h3>Retention policies</h3>
<p>Retention policies never erase people; an erasure is always a person's decision.</p>`,
    contentPlain: `What erasing a person actually removes. Deleting a person (contact or staff) happens in two stages. A delete marks the person deleted and hides them from active lists; it can be undone from People, Trash. Deleting a person with a sign-in account suspends the account and signs them out; restoring the person does not reactivate it. Only an owner deletes an owner, and the last owner cannot be deleted. Erasing removes their personal data and cannot be undone. Only a deleted person can be erased, only an owner or admin can do it, and nobody erases themselves. The person's record stays, anonymised: name, email, phone, photo and other personal details are removed and it shows as a former person; their sign-in account is closed with its sessions and roles removed. Keeping an anonymous record lets history stay whole: a ticket still has a requester, it no longer says who. Removed: team and group memberships, knowledge base contributor and permission entries, links from the person to other items, Aegis's extra details (tags, VIP), their notifications, notes, tasks and preferences. Kept, pointing at the anonymised person: tickets and history, requests and approvals, assets and assignments, license seats, AI chat transcripts. Refused: a person under legal hold cannot be erased (litigation hold, regulatory retention, open investigation). Every erasure appends a person.erase entry to the audit log in the same transaction; if it cannot be written nothing is erased. The entry names who asked and when and does not copy the erased person's details. Earlier audit entries are append-only and hash-chained and keep what they recorded, governed by your audit retention policy, not by the erasure. Each person is erased in one transaction; erasing several checks them all first, then erases one by one, and the message names the one that stopped it. Retention policies never erase people.`,
  },
  {
    slug: 'aegis-kb-import-bookstack',
    title: 'Importing a Knowledge Base from BookStack',
    summary: 'Bring shelves, books, chapters and pages from BookStack into the knowledge base, and run it again to pick up changes.',
    content: `<h2>Importing a Knowledge Base from BookStack</h2>
<p>If your documentation lives in BookStack, you can copy it into the Aegis knowledge base in <strong>Settings &gt; Knowledge Base &gt; Import from BookStack</strong>. You need the Settings permission, the same one that lets you edit any article.</p>

<h3>What you need from BookStack</h3>
<ul>
<li><strong>BookStack v22.11 or later.</strong> Older versions have no API for pages. Upgrade BookStack first with its own upgrade steps (ideally on a copy), then import.</li>
<li><strong>An API token.</strong> In BookStack, open your profile, then <em>API Tokens</em>, and create one. The user it belongs to needs the <em>Access system API</em> permission and must be able to see everything you want to bring over: the import copies only what that user can read.</li>
</ul>

<h3>What happens</h3>
<ul>
<li>Each <strong>shelf</strong> becomes a top-level category, each <strong>book</strong> a category under its shelf, and each <strong>chapter</strong> a category under its book. That is the three levels a category tree allows (see <a href="/portal/kb/aegis-guide-kb-ai/aegis-kb-categories">Managing Knowledge Base Categories</a>). A book on no shelf becomes a top-level category. A book on several shelves goes under the first one by name, and the import notes the others.</li>
<li>Each <strong>page</strong> becomes a published article in its chapter, or in its book when it has no chapter. Pages written in BookStack's Markdown editor stay Markdown; the rest stay HTML. BookStack tags become article tags. Drafts are not imported.</li>
<li><strong>Images</strong> stored in BookStack are copied into Aegis. Readers see an image only if they may read an article that shows it, so a network diagram in a staff-only article stays staff-only.</li>
<li><strong>Links between pages</strong> are pointed at the imported articles. A link to something that was not imported is left as it was and listed in the import's notes.</li>
</ul>
<p>You choose who can read the imported articles: staff only (the default, and the safe choice for internal documentation), anyone signed in, or everyone. You can change any single article afterwards.</p>

<h3>BookStack is only read</h3>
<p>Aegis sends BookStack nothing but read requests. Nothing there is changed or deleted, so you can keep using it until you are ready to switch. The token is used for that import only; Aegis does not save it. Delete it in BookStack when you are done.</p>

<h3>Running it again</h3>
<p>Aegis remembers what each BookStack item became. A second import from the same address adds pages that are new, updates pages that changed in BookStack, and leaves unchanged pages alone. An article that someone <strong>edited in Aegis</strong> after it was imported is never overwritten: the import lists it in its notes so you can compare by hand. Categories made by an earlier import are reused, even if you renamed or moved them.</p>

<h3>Checking the result</h3>
<p>Each import is listed under the form with what it added and updated, and any notes: images that could not be copied, links that point outside what was imported, and pages left alone because they were edited here. Every import is also recorded in the audit log.</p>`,
    contentPlain: `Importing a Knowledge Base from BookStack. Settings > Knowledge Base > Import from BookStack copies BookStack documentation into the knowledge base; needs the Settings permission. Requirements: BookStack v22.11 or later (older versions have no pages API; upgrade BookStack first), and an API token from a BookStack user with Access system API who can see everything to bring over. Shelves become top-level categories, books categories under their shelf, chapters categories under their book; a book on no shelf is top-level; a book on several shelves goes under the first by name. Pages become published articles; Markdown pages stay Markdown; tags carry over; drafts are skipped. Images are copied and shown only to readers who may read an article that shows them. Links between pages point at the imported articles; others are listed in the notes. You choose who can read imported articles: staff only (default), anyone signed in, or everyone. BookStack is only read, never changed; the token is not saved. Running it again adds new pages, updates changed ones, leaves unchanged ones, and never overwrites an article edited in Aegis since the import. Each import lists what it added, updated and any notes, and is recorded in the audit log.`,
  },
  {
    slug: 'aegis-domains-certs-networks',
    title: 'Domains, Certificates and Networks',
    summary: 'Keep a record of your domains, TLS certificates and networks, with expiry warnings, under Operations.',
    content: `<h2>Domains, Certificates and Networks</h2>
<p>Under <strong>Operations</strong>, staff keep a record of the domains you own, the TLS certificates you use and the networks at each site. The point is that the answer to "when does this expire?" and "what range is the office LAN?" is written down once, where the whole team can find it, rather than in one person's head.</p>

<h3>Adding and editing</h3>
<ul>
<li><strong>Add</strong> with the button at the top of each page. Only the name is required (and, for a network, its range in CIDR form such as <code>192.168.1.0/24</code>).</li>
<li><strong>Edit</strong> with the pencil at the end of a row. Lists such as name servers, DNS servers and other names on a certificate are typed separated by commas.</li>
<li><strong>Remove</strong> is inside Edit, after a confirmation. The record leaves the list but is kept, so anything that pointed at it still reads correctly. Every add, change and removal is in the activity log with the old and new values.</li>
</ul>
<p>Domains need the <code>settings</code> permission, because a domain is part of how your email and website work. Certificates and networks can be changed by any staff member.</p>

<h3>Expiry</h3>
<p>Give a domain or certificate an expiry date and the list marks it <em>Expiring</em> 30 days before and <em>Expired</em> after, with counters at the top. Aegis does not yet look these dates up for you: they are what you enter. Tick <em>Renews automatically</em> when the registrar or certificate authority renews it, so the team knows which warnings need action.</p>

<h3>Related articles</h3>
<p>See <em>Assets and the Credential Vault</em> (aegis-assets-and-vault) for the equipment and logins these records sit alongside.</p>`,
    contentPlain: `Domains, Certificates and Networks. Under Operations, staff record domains, TLS certificates and networks so expiry dates and address ranges are written down once for the whole team. Add with the button at the top of each page; only the name is required (and a network's range in CIDR form such as 192.168.1.0/24). Edit with the pencil at the end of a row; lists such as name servers are separated by commas. Remove is inside Edit after a confirmation; the record leaves the list but is kept, and every change is in the activity log with old and new values. Domains need the settings permission; certificates and networks can be changed by any staff member. Expiry: a domain or certificate with an expiry date is marked Expiring 30 days before and Expired after. Aegis does not yet look the dates up; they are what you enter. Tick Renews automatically when it renews by itself.`,
  },
  {
    slug: 'aegis-activity-log',
    title: 'The Activity Log and Exporting It',
    summary: 'What the activity log records, who can see it, and how to export a period of it as CSV for an auditor.',
    content: `<h2>The Activity Log and Exporting It</h2>
<p><strong>Activity Log</strong> (under Admin) lists what has been done in Aegis: who signed in, what was created, changed, viewed or deleted, from which address, and whether it worked. Actions taken by a vendor or an MSP through its key appear in the same list as provider entries. Entries cannot be edited or deleted, by anyone.</p>
<p>Seeing it needs the <code>audit:read</code> permission, because it shows people's addresses and the values that changed.</p>

<h3>Who an entry names</h3>
<ul>
<li><strong>User</strong>: a person signed in to Aegis.</li>
<li><strong>API key</strong>: a script or integration. A personal key's entry names its owner; a service key acts for the organization and names the key.</li>
<li><strong>Provider</strong>: a vendor or an MSP acting through its vendor or pairing key. The entry names the provider (the key) and the person the provider said made the call, by the email address they gave, with the provider's own ticket reference. Aegis records that person as reported; it does not keep their name.</li>
<li><strong>System</strong>: Aegis itself, for example the retention purge.</li>
</ul>
<p>Names are read from the directory when you look, not copied into the entry. If a person's details are erased, their entries stay and read "Deleted user", without their email address.</p>
<p>When an MSP's pairing key is revoked with everything under it, the revocation and each key and account it took down are recorded together, at the same moment, and tied to that one revocation.</p>

<h3>Checking nothing was changed</h3>
<p>Each entry carries a fingerprint of itself and of the entry before it, so an entry that is edited or removed afterwards breaks the chain. An administrator can check the whole log at <code>/api/v1/audit-logs/verify</code>; the answer says whether the chain is intact and, if not, the first entry where it breaks.</p>

<h3>Exporting</h3>
<p><strong>Export Log</strong> downloads every entry in the period chosen on the page (the last 24 hours, 7, 30 or 90 days) as a CSV file you can open in a spreadsheet or hand to an auditor. It includes everything in that period, not only the entries the page has loaded, up to 50,000 rows per file; choose a shorter period if you need more. If the page is filtered to one kind of actor, for example providers, the file is too.</p>
<p>The file has one row per entry: when, the kind of actor (account, API key, provider or system), their name and email, the provider's name for provider entries, the action, the item it was done to (type, id and name), the fields that changed, the address, and the outcome (success or failure).</p>
<p>The export itself is recorded in the log, so you can always see who took a copy and when. Values that a spreadsheet would treat as a formula are written with a leading apostrophe, so opening the file never runs anything.</p>`,
    contentPlain: `The Activity Log and Exporting It. The Activity Log under Admin lists what has been done in Aegis: sign-ins, creates, changes, views and deletions, by whom, from which address, and whether it worked. Vendor and MSP actions through their keys appear in the same list as provider entries. Entries cannot be edited or deleted. Seeing it needs the audit:read permission. An entry names a user (a person signed in), an API key (a personal key's owner; a service key names the key), a provider (a vendor or MSP acting through its key: the provider and the person it reported, by email only, with its ticket reference), or System (Aegis itself, such as the retention purge). Names come from the directory when you look; an erased person's entries read Deleted user, without an email. Revoking an MSP pairing key with everything under it records the revocation and each key and account it took down together, tied to that revocation. Each entry carries a fingerprint of itself and the one before, so an edited or removed entry breaks the chain; an administrator checks it at /api/v1/audit-logs/verify, which reports the first break. The export has one row per entry: time, actor type (account, API key, provider or system), name, email, provider name, action, the item (type, id, name), changed fields, address and outcome. Export Log downloads every entry in the chosen period (24 hours, 7, 30 or 90 days) as CSV, not only the entries the page has loaded, up to 50,000 rows per file; an actor filter on the page applies to the file. The export is itself recorded in the log. Values a spreadsheet would treat as a formula get a leading apostrophe so opening the file never runs anything.`,
  },
  {
    slug: 'aegis-training-report',
    title: 'Training Results and Article Votes',
    summary: 'Who must take a training quiz, who has, and how they did; where people see what they still owe; and how "Was this article helpful?" is counted.',
    content: `<h2>Training Results and Article Votes</h2>
<p>A training article with a quiz is required for the people chosen under <strong>Acknowledgment Audience</strong> when you edit it: all employees, a specific audience (roles, departments, job titles and so on), or nobody. "All employees" means users linked to an employee contact, so an admin account with no contact does not count.</p>

<h3>Where people see what they still owe</h3>
<p>Everyone sees their own required trainings on the <strong>Dashboard</strong>, in the training card: what they have passed, what they still owe, and anything they need to retake because the quiz changed. The card is hidden when nothing is required of them.</p>

<h3>Reports &gt; Training &amp; Quizzes</h3>
<p>The overview shows, across all quizzes and for each one:</p>
<ul>
<li><strong>Completion</strong>: of the people who must take it, how many have taken the current version, pass or fail.</li>
<li><strong>Pass rate</strong>: of the people who must take it, how many have passed the current version.</li>
<li><strong>Average score</strong>: each person's best score on the current version, averaged.</li>
</ul>
<p>Click a training to see it person by person: status (passed, not passed yet, needs retake, not started), best score, number of attempts, when the best attempt was made and how long it took, and the last attempt. <strong>Still owe it</strong> filters to the people who have not passed. People who took a quiz they were not required to take are listed as "Not required" and do not change the rates.</p>
<p><strong>Only attempts on the current version count.</strong> Editing a quiz's questions makes it a new version, and everyone must take it again; earlier passes show as "needs retake". Every completed attempt is also recorded in the Activity Log.</p>

<h3>"Was this article helpful?"</h3>
<p>Each signed-in person has one vote per article, and can change it at any time; the article shows their current vote. The author of an article cannot vote on it. Votes from the public knowledge base, where nobody is signed in, are counted separately.</p>`,
    contentPlain: `Training Results and Article Votes. A training quiz is required for the people chosen under Acknowledgment Audience when editing the article: all employees (users linked to an employee contact), a specific audience, or nobody. Everyone sees their own required trainings in the Dashboard training card: passed, still owed, or needing a retake; the card is hidden when nothing is required. Reports > Training & Quizzes shows completion (took the current version), pass rate and average best score, overall and per quiz. Click a training for each person's status, best score, attempts, best attempt date and time taken, and last attempt; Still owe it lists those who have not passed. People not required are listed but do not change the rates. Only attempts on the current version count; editing the questions means everyone retakes. Every attempt is in the Activity Log. Was this article helpful: one vote per signed-in person per article, changeable; authors cannot vote on their own article; public anonymous votes are counted separately.`,
  },
  {
    slug: 'aegis-ticket-statuses',
    title: 'Ticket Statuses',
    summary: 'Add, edit, disable and delete ticket statuses, choose the default, and how each one affects the SLA clock.',
    content: `<h2>Ticket Statuses</h2>
<p>Every status in <em>Settings &gt; Ticket Statuses</em> belongs to one of three base statuses, and the base status is what Aegis acts on:</p>
<ul>
<li><strong>Open</strong>: someone should be working on it; the SLA clock runs.</li>
<li><strong>Pending</strong>: waiting on someone outside the team (the user, a vendor, a delivery); the SLA clock pauses.</li>
<li><strong>Closed</strong>: done; the clock stops.</li>
</ul>
<p>So you can name statuses the way your team talks ("Waiting on parts", "With the landlord") without changing how SLAs are measured.</p>

<h3>Changing statuses</h3>
<ul>
<li><strong>Add Status</strong>: a name, a base status, a colour and an icon.</li>
<li><strong>Edit</strong> (the pencil) changes any of those. Changing the base status changes how the SLA clock treats tickets in that status from then on.</li>
<li><strong>Set Default</strong> chooses the status new tickets start in. There is always exactly one, and it cannot be turned off.</li>
<li><strong>Turn off</strong> (the tick) hides a status from the status menu without touching tickets already in it.</li>
<li><strong>Delete</strong> is only for a status nothing has used. Built-in statuses, the default, and any status a ticket has ever had are kept so ticket history still reads correctly; turn those off instead.</li>
</ul>
<p>You need the <code>settings</code> permission. Every change is in the activity log.</p>`,
    contentPlain: `Ticket Statuses. Each status in Settings > Ticket Statuses belongs to a base status: Open (SLA clock runs), Pending (waiting on someone outside the team; clock pauses) or Closed (clock stops). Name statuses the way your team talks without changing how SLAs are measured. Add Status: name, base status, colour, icon. Edit changes any of those; changing the base status changes SLA handling from then on. Set Default chooses the status new tickets start in; there is always one and it cannot be turned off. Turn off hides a status from the menu without touching tickets in it. Delete only works for a status nothing has used; built-in statuses, the default and any status a ticket has had are kept, so turn them off instead. Needs the settings permission; every change is in the activity log.`,
  },
  {
    slug: 'aegis-assets-and-vault',
    title: 'Assets and the Credential Vault',
    summary: 'Add, edit and delete assets; store credentials in the vault and change a password safely when it is used in more than one place.',
    content: `<h2>Assets and the Credential Vault</h2>
<p>Staff keep the equipment and software they look after in <strong>Assets</strong>, and the logins for it in the <strong>Credential Vault</strong>. End users see only the assets assigned to them.</p>

<h3>Assets</h3>
<ul>
<li><strong>Add</strong> one from <em>Assets &gt; New Asset</em>: a name is all that is required; type, serial number, hostname, warranty date, company and the person it is assigned to are optional.</li>
<li><strong>Edit</strong> from the asset's page. Only the fields you change are saved, and the old and new values go into the audit log.</li>
<li><strong>Delete</strong> from the asset's page, after a confirmation. The asset leaves every list, but tickets raised about it keep pointing at it, so their history still reads correctly.</li>
</ul>

<h3>The Credential Vault</h3>
<p>You need the <code>credentials</code> permission (admins always have it). Passwords, one-time-code secrets and notes are encrypted before they are stored, and every view, copy, change and deletion is logged.</p>
<ul>
<li><strong>Add Credential</strong>: name, category, username, address, and a password you type or generate. <em>Generate</em> makes a random 24-character password in your browser.</li>
<li><strong>Edit</strong> (the pencil) changes the name, category, username, address, description and expiry date. It does not change the password.</li>
<li><strong>Change password</strong> (the circular arrows) is separate on purpose.</li>
<li><strong>Delete</strong> is inside Edit, after a confirmation. It moves the credential to the deleted items.</li>
</ul>

<h3>Why changing a password shows "Used on" first</h3>
<p>One password is often used in several places: an admin account on three servers, a service login on two applications. Change it for the one you are working on and the others stop working, usually at a bad moment and with nothing pointing at the cause.</p>
<p>So <em>Change password</em> first lists everything the credential is linked to: assets, people, articles, documents, domains (see <a href="/portal/kb/aegis-related-items">Related items</a>). When it is used in more than one place you must tick a box saying you are changing it on all of them before it saves. If that is not what you want, make a new credential for the one place instead.</p>

<h3>Expiry</h3>
<p>Give a credential an expiry date and the vault marks it <em>Expiring</em> 30 days before and <em>Expired</em> after. The counters at the top of the vault filter the list.</p>`,
    contentPlain: `Assets and the Credential Vault. Staff keep equipment and software in Assets and their logins in the Credential Vault; end users see only assets assigned to them. Assets: add from Assets > New Asset (name required; type, serial, hostname, warranty, company and assignee optional). Edit from the asset page; only changed fields are saved and old and new values are audited. Delete from the asset page after a confirmation; the asset leaves every list but tickets keep pointing at it. Credential Vault: needs the credentials permission (admins always). Passwords, one-time-code secrets and notes are encrypted; every view, copy, change and deletion is logged. Add Credential: name, category, username, address, and a typed or generated password (Generate makes a random 24-character password in the browser). Edit changes name, category, username, address, description and expiry, not the password. Change password is separate on purpose. Delete is inside Edit after a confirmation. Why Change password shows Used on first: one password is often used in several places; changing it for one breaks the others. Change password lists every item the credential is linked to (assets, people, articles, documents, domains), and when it is used in more than one place you must confirm you are changing it on all of them; otherwise make a new credential for the one place. Expiry: a credential with an expiry date shows Expiring 30 days before and Expired after; the counters filter the list.`,
  },
  {
    slug: 'aegis-people-and-ownership',
    title: 'Who Is Responsible: People Roles and Asset Ownership',
    summary: 'Owners, subject matter experts, service owners, license holders, site and vendor contacts, and equipment your organization uses but does not own.',
    content: `<h2>Who Is Responsible: People Roles and Asset Ownership</h2>
<p>When something breaks, the first question is usually not <em>what</em> but <em>who</em>: who decides about this, who knows how it works, who do we call at the site or at the vendor. Aegis records that as <strong>people roles</strong> on the item itself, so the answer is on the page you are already looking at.</p>

<h3>The roles</h3>
<ul>
<li><strong>Owner</strong> (assets, services, applications, knowledge base articles): the person accountable for it. They approve changes, decide when it is replaced, and answer for it in an audit.</li>
<li><strong>Subject matter expert</strong> (the same items): the person who knows how it works. Often not the owner: the finance director owns the accounting system, the vendor's engineer knows it. An item can have several experts.</li>
<li><strong>Service owner</strong> (services): the one person who approves service requests for the service's applications when the service asks for the owner's approval (the default). IT does the work unless the service says the owner does; see <a href="/portal/kb/aegis-request-approvals">Who approves a service request</a>. There is one at a time; choosing a new one replaces the old. A service can have other owners and experts too; only the service owner decides requests.</li>
<li><strong>License holder</strong> (licenses): a person who holds a seat of one of a service's licenses. A license can have many; see <a href="/portal/kb/aegis-services-licenses">Services, applications and licenses</a>.</li>
<li><strong>Catalog item owner</strong> (service catalog items): the same as the service owner, for one catalog item, when it is not the service owner who should decide.</li>
<li><strong>Site contact</strong> (locations): who to call to get into a building or a comms room.</li>
<li><strong>Vendor contact</strong> (companies): your contact at a vendor or partner.</li>
</ul>
<p>Every role is a person from <em>Contacts</em>, so people at other companies (a vendor's engineer, a landlord's facilities manager) can hold one without a login. Each role fits only the items listed: an asset has no site contact and a location has no owner, and Aegis refuses those combinations rather than store something nobody will look for.</p>

<h3>Where to set them</h3>
<ul>
<li><strong>Assets</strong>: the <em>People</em> panel on the asset's page. Staff can add and remove people.</li>
<li><strong>Services and licenses</strong>: <em>Settings &gt; Services</em>, the <em>People</em> panel on the service's page, and <em>Seats</em> on a license's page. Only admins can change them, as for the rest of the service's settings.</li>
<li><strong>Catalog items</strong>: <em>Settings &gt; Service Catalog</em>, then <em>Edit</em> (admins).</li>
</ul>
<p>Every added or removed role is in the activity log with who made the change.</p>

<h3>Why someone who has left still shows</h3>
<p>Deleting a contact in Aegis is a soft delete: the record stays so history still reads correctly. A role they held stays too, shown with <strong>(former)</strong> after their name. That is on purpose. An empty owner field looks like "nobody was ever responsible"; a former owner says "this was Jordan's, and Jordan has gone", which is the gap you need to fill, and the trail an auditor will ask for. Replace them by adding the new person and removing the former one. A former contact cannot be given new roles. Only a permanent deletion (see <a href="/portal/kb/contact-permanent-deletion">What permanent deletion of a contact actually removes</a>) removes their roles.</p>

<h3>Equipment you use but do not own</h3>
<p>Aegis keeps your organization's records, not other companies' inventories. But you often depend on equipment someone else owns: a leased copier, an imaging device the vendor installs and services, the router your internet provider put in. Those are still your assets to track, because your people use them and raise tickets about them.</p>
<p>On the asset form, <strong>Ownership</strong> says which it is:</p>
<ul>
<li><strong>Owned</strong> (the default): your organization owns it.</li>
<li><strong>Leased</strong>, <strong>Rented</strong> or <strong>Vendor-owned</strong>: another company owns it. Choose that company under <em>Owned by</em> (required), and optionally the date the lease or rental ends or the vendor takes it back.</li>
</ul>
<p>Why it matters: you do not dispose of, repair or reimage equipment you do not own without the owner, and a lease that ends unnoticed becomes a penalty or a missing device. A company that owns one of your assets cannot be deleted until the asset is changed, so the record of who owns it cannot quietly disappear.</p>

<h3>Related articles</h3>
<ul>
<li><a href="/portal/kb/aegis-assets-and-vault">Assets and the Credential Vault</a></li>
<li><a href="/portal/kb/aegis-contacts-users">Understanding Contacts &amp; Users</a></li>
<li><a href="/portal/kb/aegis-companies">Company Management</a></li>
</ul>`,
    contentPlain: `Who Is Responsible: People Roles and Asset Ownership. Aegis records who is responsible for an item as people roles on the item. Owner (assets, services, applications, KB articles): accountable, approves changes, answers in an audit. Subject matter expert (same items): knows how it works; may be at a vendor; several allowed. Service owner (services): the one person who approves service requests for the service's applications when the service asks for the owner's approval (the default); IT does the work unless the service says the owner does (see Who approves a service request); one at a time, a new one replaces the old; other owners and experts do not decide requests. License holder (licenses): holds a seat of a license; many per license (see Services, applications and licenses). Catalog item owner (catalog items): the same as the service owner for one catalog item. Site contact (locations): who to call to get into a site. Vendor contact (companies): your contact at a vendor or partner. Roles are contacts, so people at other companies can hold them without a login; each role fits only its item types and other combinations are refused. Set them in the People panel on an asset page (staff), and on a service's page and a license's Seats in Settings > Services (admins). Every change is in the activity log. A contact who has left (soft-deleted) keeps the roles they held, shown as (former), because an empty field hides the gap and loses the audit trail; add the new person and remove the former one. A former contact cannot get new roles; only permanent deletion removes their roles. Asset ownership: Owned (default), Leased, Rented or Vendor-owned. When not owned, choose the owning company (required) and optionally when the lease or rental ends or the vendor takes it back. You do not dispose of or repair equipment you do not own without the owner, and an unnoticed lease end costs money. A company that owns one of your assets cannot be deleted until the asset is changed.`,
  },
  {
    slug: 'aegis-request-approvals',
    title: 'Who Approves a Service Request',
    summary: 'Who approves is set on each service or catalog item (or the organization default): no approval, the manager, the service owner, both, or IT. Stand-ins (set by you in My Account), the IT override, cancelling and notifications.',
    visibility: 'authenticated',
    content: `<h2>Who Approves a Service Request</h2>
<p>When someone asks for access to an application through the service catalog, two different questions need answering: <em>should this person have it?</em> and <em>who sets it up?</em> Aegis keeps them apart. Who approves is one setting; who does the work is another.</p>
<ul>
<li><strong>The business decides.</strong> The requester's manager knows whether they need it for their job. The service owner knows what the service holds and who should see it. The finance director, not the help desk, should say whether someone gets into the accounting system.</li>
<li><strong>IT does the work.</strong> Creating the account and giving the licence is IT's job by default. The owner should not need admin rights to every system they are responsible for.</li>
</ul>
<p>Separating the two is also what an auditor looks for: the person granting access is not the person who approved it, and both are recorded.</p>

<h3>Who approves</h3>
<p>Each service has <em>Who approves</em> in <em>Settings &gt; Services</em>, then the service and <em>Edit</em> (admins). A request for an application follows its service: Outlook and Teams are both Microsoft 365, and the same rule applies to both.</p>
<ul>
<li><strong>No approval.</strong> The request goes straight to fulfilment. For things everyone may have.</li>
<li><strong>The requester's manager.</strong> The manager is the <em>Manager</em> on the requester's contact (<em>Contacts</em>, edit an employee). A person cannot be their own manager, and a reporting loop (Ada reports to Mia, who reports to Ada) is refused.</li>
<li><strong>The service owner</strong> (the default). The owner is in the service's <em>People</em> panel. A catalog item can have an owner of its own (<em>Settings &gt; Service Catalog &gt; Edit</em>), who then decides that item instead.</li>
<li><strong>The manager, then the service owner.</strong> The owner is asked only after the manager approves. Nobody approves the same request twice: if the person who decided the manager step (the manager, their stand-in, or IT) is also the owner, the owner step is skipped.</li>
<li><strong>IT.</strong> An administrator or a role with <em>All</em> ticket access approves.</li>
</ul>
<p>A service can instead <em>Use the organization default</em>. The default is set at the top of <em>Settings &gt; Services</em>, under <em>Who approves requests</em>; it starts as the service owner.</p>
<p>A catalog item follows its application's service unless you choose otherwise: <em>Who approves</em> in <em>Settings &gt; Service Catalog &gt; Edit</em> is <em>Use the service's setting</em> by default, or one of the same five choices for that item alone (for example <em>No approval</em> for a mouse). A catalog item with no application uses the organization default. One setting per thing: there is no separate approval tick box.</p>
<p>A request keeps the chain it was submitted with. Changing the service, the catalog item or the organization default changes new requests only; requests already submitted keep their chain, and each waiting step keeps its approver.</p>

<h3>When the approver is missing, or is the requester</h3>
<p>A request never gets stuck and nobody approves their own request. In each of these cases that step goes to IT, and the request page says why:</p>
<ul>
<li>The requester has no manager on record, or the manager has no active account.</li>
<li>The service has no owner, the owner has left, or the service owner role is turned off in <em>Settings &gt; People roles</em>.</li>
<li>The approver is the requester, for example an owner asking for their own service. The requester is a person, not an account: someone with two accounts is the requester under either.</li>
</ul>
<p>When IT staff ask for something themselves, another IT person or an administrator decides it. Set a manager or an owner to put the decision back with the business.</p>
<p>Who approves each step is worked out when the step starts and is written down with the reason, so the request page always names the actual person, for example <em>Waiting for Mia Manager (manager approval)</em>, and the history keeps it even if the setting changes later.</p>

<h3>Who does the work</h3>
<p><em>Who does the work</em>, on the same service page, is separate: <strong>IT fulfils</strong> (the default; the work ticket goes to the IT queue, unassigned) or <strong>The owner fulfils</strong> (the work ticket is assigned to the service owner, for a system they administer themselves).</p>

<h3>Stand-ins</h3>
<p>Approvers go on holiday. Before you go, open <em>My Account</em> (your name at the top right) and use <em>Away? Choose a stand-in</em>: pick the person, from when and until when, and an optional note. It covers your approvals only, and the stand-in must be an active user (not you). You see your current and upcoming stand-ins there and can end one early; you cannot set one for anyone else. An administrator can also set one up for someone in <em>Settings &gt; Delegation</em> with a new transfer (<em>Approvals Only</em> or <em>Everything</em>). Both are recorded in the activity log. While a stand-in is active, the stand-in sees the requests waiting for that person under <em>Requests &gt; Approvals</em> and can approve or reject them. The decision is recorded as <em>approved as stand-in for</em> the approver, in the request's history and the activity log. When a step starts while a stand-in is active, the stand-in is the one notified.</p>

<h3>When IT decides instead</h3>
<p>If neither the approver nor a stand-in is available, IT can approve or reject in their place, from <em>Waiting for someone else</em> on the Approvals page. That is an <strong>override</strong>, and Aegis says what it skips before you confirm: whose decision you are taking, what happens next (for example that the owner is still asked), and what the service's licenses cost. A reason is required. The decision is recorded as <em>approved by IT in place of</em> the approver, with the reason, in the history and the activity log. It decides only the current step. Nobody, IT included, can override their own request. Use it to keep work moving, not as the normal path: if someone is often away, set a stand-in or change the owner.</p>

<h3>Cancelling a request</h3>
<p>A request waiting for approval can be cancelled from its page, with a reason, by the requester, their manager, anyone who approves or approved a step, the service owner, or IT. Nobody else can. The reason shows on the request and in the activity log, and the requester is told if someone else cancelled it.</p>

<h3>Notifications</h3>
<p>Only the person whose step it is is notified, not everyone who could decide: the manager, then the owner, or the stand-in; for an IT step, the IT staff. The requester is told when the request is approved, rejected or cancelled, and when a seat is given. Notifications appear under the bell at the top of every page, with the unread count; clicking one opens the request and marks it read. If email is set up, the same notice is also sent by email; a failed email never stops the request.</p>

<h3>Where requests wait</h3>
<p>Requests waiting for your decision are under <em>Requests &gt; Approvals</em>, with the step (manager, owner or IT) and why it came to you. You do not need to be IT staff to approve: managers and owners see the requests they decide, and only those. Approving needs no reason; rejecting does, and the requester sees it.</p>

<h3>Upgrading</h3>
<p>Earlier versions had one setting for both questions. The upgrade kept what each service meant: <em>Owner approves, IT fulfils</em> uses the organization default (the service owner), <em>IT approves and fulfils</em> became <em>IT</em>, and <em>Owner approves and fulfils</em> became the service owner approving with the owner fulfilling. A catalog item's old <em>Requires approval</em> box became its <em>Who approves</em>: unticked became <em>No approval</em>, ticked became <em>Use the service's setting</em>. Every request waiting at the time had its chain recorded and was given its current approver, without sending notifications; an undecided approval from the old version shows as <em>Replaced by a later step</em>.</p>

<h3>Related articles</h3>
<ul>
<li><a href="/portal/kb/aegis-people-and-ownership">Who Is Responsible: People Roles and Asset Ownership</a></li>
<li><a href="/portal/kb/aegis-services-licenses">Services, Applications and Licenses</a></li>
<li><a href="/portal/kb/aegis-people-roles-settings">People Roles: Which Ones to Track</a></li>
<li><a href="/portal/kb/aegis-roles-permissions">Roles and Permissions</a></li>
<li><a href="/portal/kb/aegis-activity-log">The Activity Log</a></li>
</ul>`,
    contentPlain: `Who Approves a Service Request. Two questions: should this person have access (who approves) and who sets it up (who does the work); Aegis keeps them apart, and separating approval from fulfilment is what an auditor looks for. Who approves is set on each service in Settings > Services > the service > Edit (admins), and a request for an application follows its service; a catalog item can choose its own in Settings > Service Catalog > Edit (default: use the service's setting; with no application, the organization default; there is no separate approval tick box): No approval (straight to fulfilment); The requester's manager (the Manager on the requester's contact, set in Contacts when editing an employee); The service owner (default; from the service's People panel; a catalog item's own owner from Settings > Service Catalog decides that item instead); The manager, then the service owner (the owner is asked only after the manager approves; nobody approves the same request twice, so if whoever decided the manager step, the manager, a stand-in or IT, is also the owner, the owner step is skipped); IT (administrators and roles with the tickets:write permission, Helpdesk Admin). A service can use the organization default, set at the top of Settings > Services under Who approves requests (starts as the service owner). A request keeps the chain it was submitted with; changes to the service, catalog item or default affect new requests only. A person cannot be their own manager and reporting loops are refused. A step goes to IT, and the request page says why, when the requester has no manager or the manager has no active account; when the service has no owner, the owner has left, or the service owner role is turned off in Settings > People roles; or when the approver is the requester (the requester is the person, under any of their accounts). Nobody approves their own request; IT staff's own requests are decided by another IT person or an administrator. The approver of each step is worked out when the step starts and recorded with the reason, so the request names the actual person (Waiting for Mia Manager (manager approval)). Who does the work is separate: IT fulfils (default, work ticket to the IT queue) or The owner fulfils (work ticket assigned to the service owner). Stand-ins: set your own in My Account under Away? Choose a stand-in (person, from, until, optional note; approvals only; an active user, not you; see and end your current and upcoming ones; never for someone else), or an administrator sets one up in Settings > Delegation with a new transfer (who is away, who stands in, Approvals Only or Everything, and the dates); both are in the activity log; the stand-in sees the waiting requests under Requests > Approvals, can approve or reject, and the decision is recorded as approved as stand-in for the approver; a step that starts while a stand-in is active notifies the stand-in. IT override: from Waiting for someone else on the Approvals page, IT can decide in the approver's place; Aegis first shows whose decision it takes, what happens next and what the licenses cost; a reason is required; recorded as approved by IT in place of the approver; it decides only the current step; never on your own request. Cancelling: a waiting request can be cancelled with a reason by the requester, their manager, an approver of any step, the service owner or IT; the reason shows on the request and in the activity log, and the requester is told if someone else cancelled. Notifications go only to the person whose step it is (the manager, the owner, the stand-in, or IT staff for an IT step); the requester is told of approval, rejection, cancellation and a seat given. They appear under the bell at the top of every page with an unread count; clicking opens the request and marks it read; with email set up they are also emailed, and a failed email never stops the request. Requests waiting for you are under Requests > Approvals with the step and why it came to you; rejecting needs a reason. Upgrading: Owner approves, IT fulfils uses the organization default; IT approves and fulfils became IT; Owner approves and fulfils became the service owner approving and fulfilling; a catalog item's old Requires approval box became its Who approves (unticked: No approval; ticked: use the service's setting); waiting requests had their chain recorded and were given their current approver without notifications; an old undecided approval shows as Replaced by a later step.`,
  },
  {
    slug: 'aegis-services-licenses',
    title: 'Services, Applications and Licenses',
    summary: 'One place for what your organization uses: each service with its vendor, the applications people ask for, its licenses and their cost, and who holds a seat.',
    content: `<h2>Services, Applications and Licenses</h2>
<p>Ask three people what "Microsoft 365" is and you get a vendor, a bill and a list of apps. Aegis keeps those apart and links them, so each fact is written down once:</p>
<ul>
<li><strong>Vendor</strong>: the company you buy from, a company of type <em>Vendor</em> under <em>Companies</em>. An in-house system has none.</li>
<li><strong>Service</strong>: what your organization uses, such as Microsoft 365, the payroll system or the dental imaging server. It is <em>Cloud</em> or <em>Internal</em>, has a vendor, a login address, an owner and a rule for who approves requests.</li>
<li><strong>Applications</strong>: what people ask for, such as Outlook and Teams. They appear in service catalog request forms with their access levels.</li>
<li><strong>Licenses</strong>: what you pay for, such as Business Standard. A license has a cost per seat, how often it is charged, a number of seats and a renewal date, and is held by <em>people</em> or by <em>devices</em>.</li>
<li><strong>Seats</strong>: who holds a license. Each holder is a person from <em>Contacts</em>, or for a device license an asset.</li>
</ul>

<h3>Where to find them</h3>
<p>Admins manage services in <em>Settings &gt; Services</em>; staff can look. The list shows each service's vendor, applications, licenses with seats used, and owner. Open a service to change its details, add or deactivate applications and licenses, and set its people. Open a license to give or take back seats.</p>

<h3>Who decides requests</h3>
<p>Each service says <strong>who approves</strong> its requests (no one, the requester's manager, the service owner, the manager then the owner, or IT, or the organization default) and <strong>who does the work</strong> (IT or the owner). The <strong>service owner</strong>, in the service's <em>People</em> panel, is the owner who approves when the rule asks for one. One rule covers Outlook and Teams alike, because it is one service. The service can also have other owners and subject matter experts, who do not decide requests. See <a href="/portal/kb/aegis-request-approvals">Who approves a service request</a>.</p>

<h3>Seats and cost</h3>
<p>A seat is a <strong>license holder</strong> link between a person and a license, given from the license's <em>Seats</em> panel and recorded in the activity log. Seats used is always counted from the holders, never typed in. The <em>Number of seats</em> on a license is one of three things:</p>
<ul>
<li><strong>A number</strong>: the license shows <em>N of M free</em>. Giving a seat when none is free asks first.</li>
<li><strong>Unlimited</strong> (tick the box; the number box is cleared and turned off): for a site or enterprise license. It shows <em>N used</em> and is never full.</li>
<li><strong>Not entered</strong> (both left empty): you do not know the number yet. It shows <em>N used, seat count not entered</em>, and the license is marked <em>Seat count not entered</em> on the services list and the service page so someone fills it in. It is never treated as full. Licenses from before this choice existed that had no number are marked this way, because nobody said they were unlimited.</li>
</ul>
<p>When more people hold a license than it has seats, Aegis still records them and marks the license, so you see the overspend instead of a refusal hiding it.</p>
<p>A cost nobody entered shows as <em>Cost not entered</em>, never as zero: an empty cost and a free license are different facts. What the seats people hold add up to is on <strong>Requests &rarr; License costs</strong> (see <a href="/portal/kb/aegis-license-costs">Who Sees License Costs</a>). The <em>My Software</em> card on a person's dashboard lists the licenses they hold.</p>

<h3>Requests and seats</h3>
<p>People request an application from the service catalog; the request form and the request page name the application and its service. When the person already holds a license of that service, the form and the request page say so, for example <em>"Ada Lovelace already holds Business Basic on Microsoft 365."</em> It is a warning, not a block: the person may need a different license, or may not know they already have access. The requester, the approver and IT all see it.</p>
<p>Once the request is approved, IT (administrators and roles with All ticket access) opens the request page and uses <strong>Give a seat</strong>: choose one of the service's active licenses held by people, each showing its seats (for example <em>2 of 10 free</em>), and give it. The seat is added to the license's holders, recorded in the activity log with who gave it and for which request, and the request shows which license it got. The fulfilment ticket links to the request page.</p>
<ul>
<li>When the chosen license has no seat free, Aegis asks first: <em>"No seats free on Business Basic. Giving one means you need to buy a seat."</em> You can still give it, because you may already have bought the seat; the license is then marked as having more holders than seats until the count is updated.</li>
<li>A person never holds two seats of the same license; Aegis refuses the second one.</li>
<li>One request gives one seat.</li>
</ul>

<h3>Seats come back at offboarding</h3>
<p>When a contact is deleted, or a user account is disabled (made inactive or suspended, or disabled when an MSP firm's access is revoked), every seat the person held is given back in the same step, so free-seat counts stay true. Each one is recorded in the activity log with who did it and the reason <em>released at offboarding</em>, and Aegis says what it released, for example <em>"Released 2 seats: Business Basic (Microsoft 365), Visio (Visio)"</em>.</p>
<p>Restoring the contact or turning the account back on does <strong>not</strong> give the seats back: those seats may have gone to someone else. Give them again from a request or the license's Seats panel. Aegis does not remove the person's account in the service itself; that is still part of the offboarding checklist.</p>

<h3>Licenses held by devices</h3>
<p>Some licenses belong to a computer, not a person: a Windows license, CAD software on a workstation, kiosk software. When you add the license, set <em>Held by</em> to <strong>Devices</strong>. Its page then has a <em>Devices</em> panel instead of <em>Seats</em>: give a seat to an asset, open the asset from the list, or take the seat back. The seat is counted like any other, and the asset's <em>Related</em> panel shows the license. A license takes holders of its kind only: a device license cannot be given to a person and a people license cannot be given to an asset. <em>Held by</em> cannot be changed while anyone holds a seat; take the seats back first.</p>
<p>Requests are made by people, so device licenses are not offered when IT gives a seat on a request. If a service has only device licenses, the request page says <em>Device licenses are given from the license page</em>.</p>
<p><strong>Retiring an asset gives its licenses back.</strong> When an asset's status is set to <em>Retired</em> or <em>Disposed</em>, or the asset is deleted, every device license it held is released in the same step, recorded in the activity log with who did it and the reason <em>released when asset retired</em>, and Aegis says what it released, for example <em>"Released 1 device license: AutoCAD (Autodesk)"</em>. Setting the asset back to active does not give the licenses back: give them again from the license page.</p>

<h3>Seat unit</h3>
<p>Each license says what one seat counts: <em>seat</em> unless you enter another word, such as <em>device</em> or <em>employee</em> for a vendor that charges per computer or per head. Different kinds of seat on one service (Figma Full and Dev, HubSpot Core and Sales) are separate licenses of that service; a free kind has a cost of 0 and unlimited seats.</p>

<h3>Licenses a sync fills</h3>
<p>Licenses in Aegis are the paperwork: what your organization pays for, entered by a person. Aegis does not import licenses from Google or Microsoft itself. If an integration ever adds a license, the license shows where it came from (<em>from &lt;integration&gt;, synced &lt;time&gt;</em>) and the rule is the same everywhere:</p>
<ul>
<li>A sync only changes the licenses and seats it created. It never changes or removes a license or a seat a person entered.</li>
<li>On a license a sync created, the fields it fills (name, seats, seat unit, who holds it, active or not) are read-only on screen. The cost, currency, billing period, renewal date and notes stay yours: the sync never overwrites them.</li>
<li>Aegis checks this in the database, so no script or integration can get round it.</li>
</ul>

<h3>Why deactivate, not delete</h3>
<p>A service, application or license that is no longer used is <strong>deactivated</strong>. It leaves request forms and the dashboard but keeps its history: past requests, seats and links still read correctly. A service with applications or licenses cannot be deleted from under them.</p>

<h3>Moving from earlier versions</h3>
<p>Earlier versions kept applications, software and a billing-style service list in separate places. The upgrade made one service per application name, carried each application's vendor, cost and license type into the service and a license, turned software records into services, and made the application owner the service owner (when several applications of one service had different owners, the others became owners of the service). Old records that did not fit were kept in backup tables rather than deleted.</p>

<h3>Related articles</h3>
<ul>
<li><a href="/portal/kb/aegis-request-approvals">Who Approves a Service Request</a></li>
<li><a href="/portal/kb/aegis-people-and-ownership">Who Is Responsible: People Roles and Asset Ownership</a></li>
<li><a href="/portal/kb/aegis-people-roles-settings">People Roles: Which Ones to Track</a></li>
<li><a href="/portal/kb/aegis-related-items">Related Items</a></li>
<li><a href="/portal/kb/aegis-companies">Company Management</a></li>
</ul>`,
    contentPlain: `Services, Applications and Licenses. Aegis keeps what your organization uses in one model, each fact written once. Vendor: a company of type Vendor under Companies (none for in-house). Service: what you use (Microsoft 365, payroll), Cloud or Internal, with a vendor, login address, owner and request handling. Applications: what people ask for (Outlook, Teams), shown in catalog request forms with access levels. Licenses: what you pay for, with the cost of one seat, how often it is charged, seat count and renewal date. Seats: who holds a license, each a person from Contacts, or an asset for a license held by devices. Admins manage them in Settings > Services; staff can look. Open a service to change details, add or deactivate applications and licenses, and set people; open a license to give or take back seats. Each service says who approves its requests (no one, the manager, the service owner, the manager then the owner, IT, or the organization default) and who does the work (IT or the owner); the service owner (People panel) is the owner who approves when the rule asks for one; other owners and experts do not decide requests (see Who approves a service request). A seat is a license holder link, given from the license's Seats panel and recorded in the activity log; seats used is always counted from the holders. Number of seats is a number (shows N of M free; giving one when none is free asks first), Unlimited (tick the box, the number box is cleared and disabled; shows N used, never full), or not entered (both empty; shows N used, seat count not entered, and the license is marked Seat count not entered on the services list and service page so someone fills it in; never treated as full; licenses from before this choice with no number are marked this way). Licenses held by devices: set Held by to Devices for a license that belongs to a computer (Windows, CAD, kiosk software); its page has a Devices panel to give a seat to an asset or take it back, the asset's Related panel shows it, a license only takes holders of its kind, and Held by cannot change while anyone holds a seat. Device licenses are not offered when giving a seat on a request (requests are by person); a service with only device licenses says Device licenses are given from the license page. Retiring an asset (status Retired or Disposed) or deleting it releases every device license it held in the same step, logged with the reason released when asset retired, and Aegis says what it released (Released 1 device license: AutoCAD (Autodesk)); setting it back to active does not give them back. More holders than seats is recorded and marked, not refused. Requests and seats: the request form and request page name the application and its service; when the person already holds a license of that service the form and the request page warn (for example "Ada Lovelace already holds Business Basic on Microsoft 365."), a warning not a block, seen by the requester, the approver and IT. Once approved, IT (administrators and roles with tickets:write) uses Give a seat on the request page: choose an active license of the service showing N of M seats free; the seat is added and logged with who gave it and the request, and the request records the license; the fulfilment ticket links to the request page. With no seat free Aegis asks first ("No seats free on <License>. Giving one means you need to buy a seat.") and allows it; never two seats of the same license for one person; one seat per request. Seats come back at offboarding: deleting a contact or disabling a user account (inactive, suspended, or MSP revocation) gives back every seat they held in the same step, logged with the actor and the reason released at offboarding, and Aegis lists what it released ("Released N seats: License (Service), ..."). Restoring the contact or account does not give seats back; give them again. Aegis does not remove the account in the service itself. A cost nobody entered shows as Cost not entered, never zero. What the seats add up to is on Requests > License costs (see Who Sees License Costs). The My Software dashboard card lists the licenses a person holds. Deactivate rather than delete: history stays readable, and a service with applications or licenses cannot be deleted. Upgrading from earlier versions made one service per application name, carried vendor, cost and license type into the service and a license, turned software records into services and made the application owner the service owner (other application owners of the same service became its owners); records that did not fit were kept in backup tables. Seat unit: each license says what one seat counts, seat unless you enter another word such as device or employee; different kinds of seat on one service are separate licenses, a free kind has cost 0 and unlimited seats. Licenses a sync fills: licenses are the paperwork, entered by a person; Aegis does not import from Google or Microsoft. If an integration adds a license it shows where it came from; a sync only changes the licenses and seats it created, never what a person entered; on a synced license the name, seats, seat unit, who holds it and active or not are read-only, and the cost, currency, billing period, renewal and notes stay yours. The database enforces this.`,
  },
  {
    slug: 'aegis-license-costs',
    title: 'Who Sees License Costs',
    summary: 'Requests > License costs shows what the licenses people hold cost: your own, the people below you, your department, or everyone (and totals by job title and department) for admins and HR.',
    visibility: 'authenticated',
    content: `<h2>Who Sees License Costs</h2>
<p><strong>Requests &rarr; License costs</strong> shows what the licenses people hold cost: each license, what one seat costs, and a monthly total per person. What a person's software costs sits close to what they are paid, so Aegis shows it only downward: to you, to your Manager and the people above them, never to anyone below or beside you.</p>

<h3>Who sees what</h3>
<table>
<thead><tr><th>Who</th><th>Sees</th></tr></thead>
<tbody>
<tr><td>Everyone signed in</td><td>Their own licenses and their total.</td></tr>
<tr><td>A manager</td><td>Themselves and everyone below them: the people whose <em>Manager</em> they are, those people's people, and so on all the way down, not only the first level.</td></tr>
<tr><td>A department head</td><td>Everyone in the department they head and its sub-departments, plus everyone below them as a manager, and the total for each department they head.</td></tr>
<tr><td>Administrators, and roles with <em>See everyone's license costs</em></td><td>Everyone, including people who have left but still hold a seat, and device licenses on assets with nobody assigned; and the totals by job title and by department for the whole organization.</td></tr>
</tbody>
</table>
<p><strong>Nobody sees anyone above them.</strong> Your Manager, their Manager and so on up are never in your view, even when they sit in the department you head. A manager does not see the people below another manager. Who is below whom comes from the <em>Manager</em> field on each contact (Contacts, when editing an employee); the <em>Department head</em> is set on the department in Settings &rarr; Departments.</p>
<p>The page shows a line at the top saying why you see what you see. Filters (person, department) only narrow that view; they never widen it. The decision is made on the server, so asking for someone outside your view returns nothing.</p>

<h3>By job title and by department</h3>
<p>Besides <em>By person</em> and <em>By service</em>, the everyone view has <strong>By job title</strong> and <strong>By department</strong>. For each job title or department it shows how many people it has (current employees, plus anyone still holding a seat), how many of them hold a license, the monthly total per currency, and how many licenses have no cost. People with no job title are counted under <em>No job title</em>, and people with no department under <em>No department</em>, so nobody drops out of the sums.</p>
<p>These totals are for administrators and roles with <em>See everyone's license costs</em> only. A total per job title can come close to telling you what one person costs, which is pay-adjacent, so a manager does not get it. A department head sees <em>By department</em> for the departments they head (and their sub-departments) only, not other departments and not the job title view; people above the department head are not counted in it.</p>

<h3>Giving HR the everyone view</h3>
<p>Administrators always see everyone. To let HR (or finance) see everyone too, an administrator opens <strong>Settings &rarr; Roles</strong>, picks the role (for example HR) and ticks <strong>See everyone's license costs</strong>. Only an administrator can change a role, so nobody can grant it to themselves. Each time someone opens the everyone view, the activity log records it (once every few minutes, not on every click), because it is pay-adjacent data. Viewing your own costs or your line is not logged.</p>

<h3>How costs are worked out</h3>
<ul>
<li><strong>The cost on a license is what one seat costs</strong> per billing period (Settings &rarr; Services &rarr; the service &rarr; <em>Cost per seat</em>). A person's cost is the sum of the seats they hold. The number of seats on the license (a number, Unlimited, or not entered) does not change what one seat costs, so it never affects the totals.</li>
<li><strong>Monthly equivalent:</strong> a monthly cost as is; a yearly cost divided by 12. A one-off cost is shown and totalled separately, never spread over months.</li>
<li><strong>Currencies</strong> are totalled separately and never converted.</li>
<li><strong>Cost not entered:</strong> a license with no cost shows <em>Cost not entered</em>, never zero, and is left out of the totals with a count ("1 license has no cost"). A cost with no billing period is left out the same way. Enter the cost on the license to bring it in.</li>
<li><strong>Device licenses</strong> (held by an asset) count under the person the asset is assigned to. A device license on an asset with nobody assigned appears under <em>Unassigned devices</em>, in the everyone view only.</li>
<li><strong>People who have left</strong> but still hold a seat appear in the everyone view marked <em>Deleted: still holds a seat</em>. That seat is still paid for; take it back from the license's Seats panel. They are not shown in a manager's or department head's view.</li>
<li>Only active licenses of active services are counted.</li>
</ul>

<h3>Related Articles</h3>
<ul>
<li><a href="/portal/kb/aegis-services-licenses">Services, Applications and Licenses</a></li>
<li><a href="/portal/kb/aegis-roles-permissions">Roles and Permissions</a></li>
<li><a href="/portal/kb/aegis-activity-log">The Activity Log</a></li>
</ul>`,
    contentPlain: `Who Sees License Costs. Requests > License costs shows what the licenses people hold cost: each license, what one seat costs, and a monthly total per person. Because software cost is close to pay, it is shown only downward. Everyone signed in sees their own licenses and total. A manager sees themselves and everyone below them: the people whose Manager they are, those people's people and so on, not only the first level. A department head sees everyone in the department they head and its sub-departments, plus everyone below them as a manager, and the total for each department they head. Administrators, and roles with See everyone's license costs, see everyone, including people who have left but still hold a seat and device licenses on assets with nobody assigned, and the totals by job title and by department. Nobody sees anyone above them: your Manager and theirs are never in your view, even in the department you head, and a manager does not see the people below another manager. Who is below whom comes from the Manager field on each contact; the Department head is set on the department in Settings > Departments. By job title and By department (everyone view): for each job title or department, the number of people (current employees plus anyone still holding a seat), how many hold a license, the monthly total per currency and how many licenses have no cost; people with no job title or department are counted under No job title or No department. Only administrators and roles with See everyone's license costs get these totals, because a total per job title can come close to one person's cost; a department head sees By department for the departments they head only, not other departments and not the job title view, and people above them are not counted. The page says why you see what you see; filters by person or department only narrow the view, and the server decides, so asking for someone outside your view returns nothing. Giving HR the everyone view: an administrator opens Settings > Roles, picks the role (for example HR) and ticks See everyone's license costs; only an administrator can change a role, so nobody grants it to themselves. Opening the everyone view is recorded in the activity log, once every few minutes, because it is pay-adjacent; own and line views are not logged. Costs: the cost on a license is what one seat costs per billing period (Cost per seat in Settings > Services); a person's cost is the sum of their seats; the license's seat count (a number, Unlimited or not entered) does not change it. Monthly equivalent: monthly as is, yearly divided by 12; one-off costs are totalled separately and never spread. Currencies are totalled separately, never converted. A license with no cost shows Cost not entered, never zero, and is left out of the totals with a count; a cost with no billing period likewise. Device licenses count under the person the asset is assigned to; with nobody assigned they appear under Unassigned devices in the everyone view only. People who have left but still hold a seat appear in the everyone view marked Deleted: still holds a seat; take the seat back from the license's Seats panel; they are not shown to managers or department heads. Only active licenses of active services are counted.`,
  },
  {
    slug: 'aegis-people-roles-settings',
    title: 'People Roles: Which Ones to Track',
    summary: 'Choose which people roles your organization keeps track of in Settings > People roles. Turning a role off hides it; nothing is deleted.',
    content: `<h2>People Roles: Which Ones to Track</h2>
<p>Aegis can record who is responsible for things: who owns a service, who knows an asset well, who to ask about a location. Not every organization keeps all of these. In <em>Settings &gt; People roles</em> an administrator ticks the roles your organization cares about, then fills them in where they exist. Staff can look at the page; only an administrator can change it.</p>

<h3>The roles and why each exists</h3>
<ul>
<li><strong>Service owner</strong>: approves who gets access to a service before they use it. One person per service.</li>
<li><strong>Subject matter expert</strong>: knows a service or asset well and answers people's questions before they go to the admins.</li>
<li><strong>Site contact</strong>: the person to ask about a location.</li>
<li><strong>Owner</strong>: accountable for an asset, application, service or knowledge base article.</li>
<li><strong>Vendor contact</strong>: the person to reach at a vendor company.</li>
<li><strong>Catalog item owner</strong>: approves one catalog item instead of the service owner.</li>
</ul>
<p>Beside each role the page shows how many people hold it, counted from the links that exist, so you can see what you would be hiding before you turn one off.</p>
<p><strong>License holders</strong> are always tracked, because they are how seats are counted (see <a href="/portal/kb/aegis-services-licenses">Services, applications and licenses</a>). <strong>Reporting managers</strong> are not a role here: they come from each person's manager field.</p>

<h3>What turning a role off does</h3>
<ul>
<li>The role disappears from every <em>People</em> panel and from the role choices in <em>Related</em>, and the people who hold it are no longer listed there or in the services and catalog lists.</li>
<li>Nobody can be given the role, and nobody can be taken off it, until it is turned back on. Aegis answers that the role is turned off in Settings &gt; People roles.</li>
<li><strong>Service owner off</strong>: access requests no longer wait for the service owner; they go to IT for approval, as they do for a service with no owner.</li>
<li><strong>Catalog item owner off</strong>: a catalog item's own owner no longer decides; the service owner does, or IT when there is none.</li>
</ul>
<p>Before a role with holders is turned off, Aegis asks you to confirm and says how many links will be kept but hidden.</p>

<h3>Nothing is deleted</h3>
<p>Turning a role off never removes anyone's role. The links stay exactly as they were, hidden. Turn the role back on and every holder shows again, in the same places. Each change to this setting is recorded in the activity log with the roles tracked before and after.</p>

<h3>A fresh install</h3>
<p>Every role starts turned on, and so does every role on an install from before this setting existed, so nothing you recorded earlier is hidden until you choose.</p>

<h3>Related articles</h3>
<ul>
<li><a href="/portal/kb/aegis-people-and-ownership">Who Is Responsible: People Roles and Asset Ownership</a></li>
<li><a href="/portal/kb/aegis-services-licenses">Services, Applications and Licenses</a></li>
<li><a href="/portal/kb/aegis-request-approvals">Who Approves a Service Request</a></li>
<li><a href="/portal/kb/aegis-related-items">Related Items</a></li>
</ul>`,
    contentPlain: `People Roles: Which Ones to Track. In Settings > People roles an administrator ticks the people roles the organization keeps track of, then fills them in where they exist; staff can look, only an administrator can change it. Service owner: approves who gets access to a service before they use it. Subject matter expert: knows a service or asset well and answers people's questions before they go to the admins. Site contact: the person to ask about a location. Owner: accountable for an asset, application, service or knowledge base article. Vendor contact: the person to reach at a vendor company. Catalog item owner: approves one catalog item instead of the service owner. The page shows how many people hold each role. License holders are always tracked because they count seats (see Services, applications and licenses). Reporting managers come from each person's manager field and are not a role here. Turning a role off hides it from People panels, Related role choices and listings, and the services and catalog lists; the role cannot be given or taken away until it is turned back on. Service owner off: access requests go to IT for approval. Catalog item owner off: the service owner decides, or IT. Turning off a role with holders asks for confirmation and says how many links are kept but hidden. Nothing is deleted: links stay as they were and show again when the role is turned back on. Each change is recorded in the activity log with before and after. Every role starts on, including on installs from before this setting.`,
  },
  {
    slug: 'aegis-groups',
    title: 'Groups and the All Staff Group',
    summary: 'People groups and asset groups, members picked by hand or kept current by rules, and the built-in All staff group for employee-only articles.',
    content: `<h2>Groups and the All Staff Group</h2>
<p>A group is a named set of people or assets. Groups let you say "these people" once and use it elsewhere: as the audience of a private knowledge base article, or as the group a delegation rule hands work to. Manage them in <strong>Groups</strong> (people groups need the Groups permissions; asset groups need the Assets permissions).</p>

<h3>Two ways to fill a group</h3>
<ul>
<li><strong>Picked by hand</strong> &mdash; you add and remove each member. Use it when membership is a decision, for example a project team.</li>
<li><strong>From rules</strong> &mdash; members are whoever matches the rules, for example <em>Department is under Engineering</em> and <em>Kind of person is staff</em>. Choose whether all rules must match or any may. <strong>Apply rules now</strong> adds the people who match and removes those who no longer do. A rule on a field that is not offered is ignored rather than guessed at.</li>
</ul>
<p>People groups hold people, not sign-in accounts: a person is the same member whether or not they can sign in. Asset groups hold assets and use asset fields (status, type, location, manufacturer and so on).</p>

<h3>The All staff group</h3>
<p>Every install has one built-in group, <strong>All staff</strong>. Its members are every staff person who has not been deleted, worked out each time it is used, so it is always current: a new employee is in it as soon as they are added, and someone who leaves is out as soon as they are deleted.</p>
<ul>
<li><strong>External contacts are never in it</strong> &mdash; customers, vendors and partners, and anyone who signed themselves up with an address outside your organization's domains (they become contacts).</li>
<li>It cannot be renamed, edited, given rules or hand-picked members, or deleted, so an article that relies on it keeps working.</li>
<li>Use it as a private article's audience for content every employee may read and no external contact may, such as an internal procedure or a staff handbook page. <em>Authenticated</em> stays as it was: anyone who can sign in.</li>
</ul>

<h3>Removing members and deleting groups</h3>
<p>Removing a member removes them outright; there is no "inactive" member. Each removal is recorded in the activity log with who removed whom, from which group and when, including removals made by applying rules. Deleting a group records each member's removal and then the group with its rules. A group that a delegation rule still names cannot be deleted until the rule is changed. A person who belongs to a group cannot be removed from the database while they are a member, so a group never points at nobody; erasing a person's personal data removes their memberships as part of the erasure.</p>

<h3>Related articles</h3>
<ul>
<li><a href="/portal/kb/aegis-kb-management">Knowledge Base Management</a></li>
<li><a href="/portal/kb/aegis-roles-permissions">Roles and Permissions</a></li>
<li><a href="/portal/kb/contact-permanent-deletion">What erasing a person actually removes</a></li>
</ul>`,
    contentPlain: `Groups and the All Staff Group. A group is a named set of people or assets, used as the audience of a private knowledge base article or as the group a delegation rule hands work to. Manage them in Groups; people groups need the Groups permissions, asset groups the Assets permissions. Picked by hand: you add and remove each member. From rules: members are whoever matches the rules (for example Department is under Engineering and Kind of person is staff); all rules must match or any may; Apply rules now adds people who match and removes those who no longer do; a rule on a field not offered is ignored. People groups hold people, not sign-in accounts. Asset groups hold assets and use asset fields. The All staff group is built in: every staff person who has not been deleted, worked out each time it is used, so always current. External contacts (customers, vendors, partners, and anyone who signed up with an address outside the organization's domains) are never in it. It cannot be renamed, edited, given rules or hand-picked members, or deleted. Use it as a private article's audience for content every employee may read and no external contact may; Authenticated stays anyone who can sign in. Removing a member removes them outright; each removal, including by rules, is recorded in the activity log with who, whom, which group and when. Deleting a group records each member's removal and then the group with its rules. A group a delegation rule names cannot be deleted until the rule changes. A person in a group cannot be removed from the database while a member; erasing a person removes their memberships.`,
  },
  {
    slug: 'aegis-related-items',
    title: 'Related Items: Linking Assets, Passwords, People and Articles',
    summary: 'Link an article to the server it describes, a password to everything it is used on, and see those links from both sides.',
    // End users meet the panel too (documents, articles) and its hidden count.
    visibility: 'authenticated',
    content: `<h2>Related Items</h2>
<p>A runbook about a server is most useful when the server's record, its passwords, the person in charge and the domain it answers on are one click away. A password is safest to change when you can see everything else that uses it. <strong>Related items</strong> are those links.</p>

<h3>Where you see them</h3>
<p>The <strong>Related</strong> panel is on the pages of assets, credentials (where it is called <strong>Used on</strong>), contacts, documents, domains and knowledge base articles. Links are grouped by type (Assets, Credentials, People, Knowledge base articles, Documents, Domains...) with a count, and each entry opens the item. A link can carry a role, such as <em>Admin login</em>, <em>Runs on</em> or <em>Owner</em>, and a short note.</p>
<p>The public knowledge base never shows the panel. It appears only to people signed in to the portal.</p>

<h3>Why a link shows on both sides</h3>
<p>A link is stored once, between two items, and read from either end. Link a knowledge base article to an asset and the asset's page lists the article, and the article lists the asset. Remove it from either page and it is gone from both. There is no second copy that can drift, so the asset never claims a runbook the runbook has forgotten.</p>

<h3>Why some show as "you cannot open"</h3>
<p>You see a link only if you may open <strong>both</strong> items, each judged by its own rule: an article by its visibility, a credential by the vault permission, a ticket by your ticket access, a document by staff access and its folder, and assets, contacts and domains by staff access. A credential linked to an article shows its name only to people with vault access, and never shows a secret.</p>
<p>Links you cannot open are still counted, without names: <em>"2 related items you cannot open"</em>. That keeps the number honest. If a password is used on five servers and you can see three, you should still know it is five before you change it.</p>

<h3>Adding a link</h3>
<ol>
<li>Open either item and choose <strong>Add link</strong> in the Related panel.</li>
<li>Choose the type, then search by name and pick the item. Items already linked are left out.</li>
<li>Optionally choose a role from the list offered for that pair (for example <em>Admin login</em> between a credential and an asset, or <em>Owner</em> and <em>Subject matter expert</em> between a person and an article) and add a note.</li>
</ol>
<p>You need the right to change <strong>both</strong> items: staff for assets, contacts, documents and domains, the vault permission for credentials, and for an article, its author or someone with the Settings permission. Removing a link asks for confirmation and changes neither item.</p>

<h3>People roles</h3>
<p>Assets, services, licenses, applications, catalog items, locations and companies have their own <strong>People</strong> section for owners, experts and contacts (see <a href="/portal/kb/aegis-people-and-ownership">Who Is Responsible</a>). Those roles show there and are not repeated in Related. On other items, such as an article, the owner and experts are added and shown in Related.</p>

<h3>Before you delete or remove something</h3>
<p>Deleting an asset, credential, contact, document or article, or removing a domain, certificate or network, first lists what it is linked to. The links stay, and the item shows as removed (a contact as former) on the other side, so history still reads correctly.</p>

<h3>Audit</h3>
<p>Every link added or removed is written to the activity log with who did it, from where and when (actions <em>item_link_added</em> and <em>item_link_removed</em>).</p>

<h3>Related articles</h3>
<ul>
<li><a href="/portal/kb/aegis-assets-and-vault">Assets and the Credential Vault</a></li>
<li><a href="/portal/kb/aegis-people-and-ownership">Who Is Responsible: People Roles and Asset Ownership</a></li>
<li><a href="/portal/kb/aegis-domains-certs-networks">Domains, certificates and networks</a></li>
</ul>`,
    contentPlain: `Related Items: linking assets, passwords, people and articles. The Related panel (called Used on for credentials) is on the pages of assets, credentials, contacts, documents, domains and knowledge base articles; links are grouped by type with counts, each entry opens the item, and a link can carry a role (Admin login, Runs on, Owner) and a note. The public knowledge base never shows it. A link is stored once and read from both sides: link an article to an asset and both pages list it; removing it from either page removes it from both. You see a link only if you may open both items, each by its own rule (article visibility, vault permission for credentials, ticket access, staff and folder for documents, staff for assets, contacts and domains); credentials show only a name, never a secret. Links you cannot open are counted without names (N related items you cannot open) so the count stays honest, for example before changing a shared password. To add one: Add link, choose the type, search by name, pick the item, optionally a role from the list for that pair and a note. You need the right to change both items. Removing asks for confirmation and changes neither item. People roles on assets, applications, catalog items, locations and companies show in their People section, not in Related; on other items such as articles the owner and experts are shown in Related. Deleting or removing an item first lists what it is linked to; the links stay and show it as removed (a contact as former). Every link added or removed is in the activity log as item_link_added or item_link_removed with who, where and when.`,
  },
  {
    slug: 'aegis-kb-categories',
    title: 'Managing Knowledge Base Categories',
    summary: 'Create, nest, order and remove the categories knowledge base articles are filed under.',
    content: `<h2>Managing Knowledge Base Categories</h2>
<p>Categories are how articles are grouped in the knowledge base. Manage them in <strong>Settings &gt; Knowledge Base</strong>. You need the Settings permission, the same one that lets you edit any article.</p>

<h3>Up to three levels</h3>
<p>A category can hold sub-categories, and those can hold one more level: for example <em>IT &rsaquo; Laptops &rsaquo; Windows</em>. Three levels is the limit. Deeper trees make articles harder to find, and tags (on each article) are the better tool for labels that cut across categories, such as a product name or a team.</p>

<h3>How readers browse</h3>
<p>The knowledge base home shows only the top-level categories. Opening one shows its sub-categories first, then the articles filed directly in it, with the path above (for example <em>Knowledge Base / IT / Laptops</em>) so a reader can step back up a level.</p>
<p>Each reader sees counts of the articles <strong>they</strong> can open, added up through every level below, so <em>IT</em> counts the articles in <em>Laptops</em> and <em>Windows</em> too. A category with nothing that reader can open, at any level below it, is not shown to them. The public knowledge base works the same way with public articles only.</p>

<h3>What a category controls, and what it does not</h3>
<p>A category is a heading and a place in the tree. It does <strong>not</strong> decide who can read an article. Each article has its own visibility (public, signed-in people, staff only, or chosen audiences), so a staff-only runbook stays staff-only whichever category it is in.</p>

<h3>Creating, moving and ordering</h3>
<ul>
<li><strong>New category</strong> creates one at the top level; <strong>Sub-category</strong> on a row creates one inside it, already placed there.</li>
<li><strong>Edit</strong> lets you rename it or choose <strong>Place under</strong> to move it. Its sub-categories move with it, so only places that keep the tree within three levels are offered.</li>
<li>Names must be unique among the categories that share a parent.</li>
<li>The category's address (for example <code>/portal/kb/onboarding</code>) is made from the name when it is created and <strong>never changes</strong>, even if you rename or move it. Links people have saved keep working.</li>
<li>The arrows change the order among categories that share a parent.</li>
</ul>

<h3>Writing articles</h3>
<ul>
<li><strong>New article here</strong> on a category page opens the editor already filed in that category.</li>
<li>The editor shows where the article will be saved and who will be able to read it.</li>
<li>A draft can be saved without a category. Publishing needs one, so nothing published is left unfiled.</li>
</ul>

<h3>Deleting</h3>
<p>Deleting a category asks what should happen to everything in it. Nothing is chosen for you.</p>
<ul>
<li><strong>Sub-categories</strong> move up one level, or under another category you pick. They are never deleted with their parent.</li>
<li><strong>Articles</strong> move to another category you pick, or are deleted too (you type the category name to confirm).</li>
<li>Built-in categories, such as <strong>Aegis Admin Guide</strong>, its sections and <strong>Policies &amp; Procedures</strong>, hold what Aegis installs and cannot be deleted.</li>
</ul>

<p>Every create, move, change and delete is recorded in the audit log with who made it, including each article and sub-category that moved.</p>`,
    contentPlain: `Managing Knowledge Base Categories. Categories group articles in the knowledge base; manage them in Settings > Knowledge Base with the Settings permission. Categories nest up to three levels; tags label articles across categories. Readers see the top-level categories on the knowledge base home; a category page shows its sub-categories, then its own articles, with the path above. Counts are of the articles that reader can open, added up through every level below, and a category with nothing that reader can open is hidden from them; the public knowledge base does the same with public articles. A category does not decide who can read an article: each article has its own visibility. New category creates one at the top level; Sub-category creates one inside a row. Edit renames or moves it with Place under; its sub-categories move with it. Names are unique among siblings. The address never changes on rename or move. The arrows reorder among siblings. New article here opens the editor filed in that category; the editor shows where the article is saved and who can read it; drafts may have no category, publishing needs one. Deleting asks what happens to sub-categories (move up a level or under another category, never deleted) and articles (move or delete, typing the name to confirm). Built-in categories cannot be deleted. Every change is in the audit log.`,
  },
  {
    slug: 'two-factor-and-passkeys',
    title: 'Two-factor sign-in and passkeys',
    // 'authenticated': everyone with an account sets these up for themselves.
    visibility: 'authenticated',
    summary:
      'How to turn on an authenticator app or add a passkey from My Account, what backup codes are for, and what to do if you lose your phone.',
    content: `<h2>Two-factor sign-in and passkeys</h2>
<p>A password on its own can be guessed, reused or phished. Aegis offers two ways to make your account harder to get into. Both live in <strong>My Account</strong> (the menu under your name), under <strong>Two-factor authentication</strong>, and each person sets them up for themselves.</p>

<h3>Authenticator app</h3>
<p>With this on, signing in asks for your password and then a six-digit code from an app on your phone (Google Authenticator, Microsoft Authenticator, 1Password and others).</p>
<ol>
<li>Select <strong>Turn on</strong> and enter your password.</li>
<li>Scan the code with your app, or type the key shown under it.</li>
<li>Enter the six-digit code the app shows, then <strong>Turn on</strong>.</li>
<li>Save the ten <strong>backup codes</strong>. Each one signs you in once if your phone is lost. They are not shown again.</li>
</ol>
<p>To turn it off, select <strong>Turn off</strong> and enter your password.</p>

<h3>Passkeys</h3>
<p>A passkey signs you in with your fingerprint, face, device PIN or a security key, without typing a password. Nothing secret leaves your device, and a passkey only works on this Aegis site, so a look-alike site cannot use it.</p>
<ol>
<li>Select <strong>Add a passkey</strong>, give it a name you will recognize (for example "Work laptop") and follow your device's prompt.</li>
<li>Next time, choose <strong>Sign in with a passkey</strong> on the sign-in page.</li>
</ol>
<p>Add one passkey for each device you use. Remove a passkey from the list when a device is lost or replaced; once removed it no longer signs anyone in.</p>

<h3>What asks for the code</h3>
<p>The six-digit code is asked for after your password. A passkey, and Google sign-in where it is set up, sign you in without it: the passkey is already a second factor on its own device, and Google applies its own sign-in checks. A sign-in code sent by email is refused while two-factor is on.</p>

<h3>If you lose your phone</h3>
<p>On the code page, choose <strong>Use a backup code</strong>. Sign in with a backup code or a passkey, then turn the authenticator app off and on again with your new phone. If you have neither, ask an administrator.</p>

<h3>For administrators</h3>
<p>Passkeys are tied to the address people sign in at, which Aegis takes from <code>BETTER_AUTH_URL</code>. If that address changes, existing passkeys stop working and people add new ones. Turning two-factor on or off, every code tried (right or wrong), each backup code used, adding or removing a passkey, and changing a password are recorded in the activity log. Changing your password signs you out everywhere else.</p>`,
    contentPlain: `Two-factor sign-in and passkeys. Both live in My Account under Two-factor authentication, and each person sets them up for themselves. Authenticator app: after your password, sign-in asks for a six-digit code from an app on your phone. Turn on, enter your password, scan the code, enter the six-digit code, then save the ten backup codes; each signs you in once if your phone is lost. Turn off asks for your password. Passkeys: sign in with your fingerprint, face, device PIN or a security key without a password. Add a passkey, name it, follow the device prompt, then choose Sign in with a passkey. Add one per device; remove a lost device's passkey. The code is asked for after a password only: a passkey, and Google sign-in where set up, sign in without it; a sign-in code by email is refused while two-factor is on. If you lose your phone, choose Use a backup code on the code page, sign in with a backup code or a passkey, or ask an administrator. Administrators: passkeys are tied to the sign-in address (BETTER_AUTH_URL); turning it on or off, codes tried, backup codes used, passkeys added or removed and password changes are recorded in the activity log; changing your password signs you out everywhere else.`,
  },
  {
    slug: 'aegis-emergency-access',
    title: 'Emergency access: getting back in when every owner is locked out',
    summary:
      'Set up the emergency account, what it can and cannot do, the alerts it sends, testing it every 90 days, and the security recommendations.',
    content: `<h2>Emergency access</h2>
<p>Owners can lose their way in: a lost phone with the two-factor app, a single sign-on outage, the one owner leaving. The <strong>emergency account</strong> is a separate account kept for that day. It signs in with a password and a second factor (an authenticator code, a backup code or a passkey), never with single sign-on or an email code, and a trusted device never skips its code.</p>
<h3>What it can do, and nothing else</h3>
<ul>
<li><strong>Reset an owner's or admin's sign-in.</strong> Their password, two-factor and passkeys are removed, they are signed out everywhere, and they are emailed a link to set a new password. If email is not set up, or the email cannot be queued, nothing is changed and the screen says why: move that owner onto single sign-on instead, or set up email first.</li>
<li><strong>Move an owner between password and single sign-on.</strong> An owner can be moved onto the provider that serves their own email domain, or back to password. They are signed out everywhere.</li>
<li><strong>Make an admin owner</strong>, only while fewer than 2 owners remain, and only an active, verified staff admin who has held admin for at least a day.</li>
</ul>
<p>It holds no Aegis permission: it cannot open a ticket, a person, a setting or the activity log, and every other page treats it as signed out. After signing in it sees only the emergency screen with these three actions. It cannot be given any other role, and no other account can hold it alongside a role.</p>
<h3>Everyone is told</h3>
<p>Every sign-in of the emergency account (including a correct password still waiting for its code) and every action it takes emails every active owner and admin, and shows a red banner to administrators until one of them presses <strong>Acknowledge for everyone</strong> (that is in the activity log too). An alert that could not be emailed is tried again every five minutes, and the banner says it has not been sent yet. If nobody expected it, treat it as an incident: change who holds owner, then replace the emergency account.</p>
<p>The emergency account cannot change itself: not its password, two-factor, backup codes, passkeys or name, and its password is never reset by an email code. Only an owner suspends it, unsuspends it, deletes or edits its person, and each of those is alerted the same way. If it is suspended or deleted, administrators see a notice that nobody can get back in with it.</p>
<h3>Setting it up</h3>
<p>When you install Aegis, set up the emergency account first and keep your everyday accounts for daily work. Only an owner can do this, on <strong>Settings &gt; Emergency access</strong>:</p>
<ol>
<li><strong>Prepare</strong> the account with an email address that is nobody's everyday account and does not depend on your single sign-on, for example a mailbox two people can reach. Aegis shows a one-time link to set its password.</li>
<li>In a private browser window, open the link, set a long password, sign in, and turn on two-factor in My Account. Keep the password and the backup codes in two places, held by two people.</li>
<li>Back as the owner, <strong>make it the emergency account</strong>. This is refused until it has a second factor. Its sessions end.</li>
<li><strong>Prove it</strong>: in a private window, sign in with it (password, then code). You land on the emergency screen and every owner and admin gets an email.</li>
</ol>
<p>If you set Aegis up with your everyday account, finish by using the emergency account to move that account onto single sign-on. Your own sign-in then follows your company's single sign-on, and the emergency account is the only password-only way in.</p>
<h3>Test it every 90 days</h3>
<p>An emergency account that does not work is worse than none, because you find out on the worst day. Sign in with it at least every 90 days. When it has not signed in for 90 days, administrators see a reminder and <strong>Settings &gt; Security recommendations</strong> lists it.</p>
<h3>Removing or replacing it</h3>
<p>An owner removes it on <strong>Settings &gt; Emergency access</strong>. The account stays, with no role, and its sessions end; it can still sign in, so suspend it on <strong>Settings &gt; Users</strong> unless it is coming back. To replace it, prepare the new account, remove the old one, then make the new one the emergency account. There is one per organization.</p>
<h3>Security recommendations</h3>
<p><strong>Settings &gt; Security recommendations</strong> checks: more than two owners (owners can do everything, including remove each other, so keep two and make everyone else admin), no emergency account, an emergency account without a second factor, and an emergency account not tested in 90 days.</p>
<h3>Wrong passwords</h3>
<p>After repeated wrong passwords Aegis asks you to wait. While someone keeps guessing at an account from many places, a correct password alone is held back too: an account with two-factor still gets in with its code, an account without it waits like everyone else. See <em>Your devices and how you sign in</em> (aegis-devices-and-sign-in) and <em>Two-factor and passkeys</em> (two-factor-and-passkeys).</p>`,
    contentPlain: `Emergency access. The emergency account is a separate account for the day every owner is locked out (lost phone, single sign-on outage, the one owner leaving). It signs in with a password and a second factor, never with single sign-on or an email code; a trusted device never skips its code. It can do three things only: reset an owner's or admin's sign-in (password, two-factor and passkeys removed, signed out everywhere, emailed a link to set a new password); move an owner onto the provider of their own email domain or back to password (signed out everywhere); make an active, verified staff admin of at least a day an owner while fewer than 2 owners remain. It holds no Aegis permission; every other page treats it as signed out; it sees only the emergency screen. Every sign-in and action emails every active owner and admin, shows a red banner to administrators until one of them acknowledges it for everyone (audited), and is in the activity log; an alert that could not be emailed is retried every five minutes and the banner says so; if unexpected, change who holds owner and replace it. A reset is refused, changing nothing, when email is not set up or cannot be queued. The emergency account cannot change its own password, two-factor, backup codes, passkeys or name, and is never reset by email code. Only an owner suspends, unsuspends, deletes or edits it, each alerted; administrators see a notice while it is not active. Set it up first, on Settings > Emergency access (owners only): prepare it with an email nobody uses daily and that does not depend on single sign-on; in a private window set its password, sign in and turn on two-factor; keep the password and backup codes with two people; make it the emergency account (refused without a second factor); prove it by signing in in a private window. If setup used your everyday account, use the emergency account to move that account onto single sign-on. Test it every 90 days; administrators see a reminder when it is due. Owners remove it (the account stays with no role, sessions end; suspend it on Settings > Users unless it is coming back) or replace it (prepare the new one, remove the old one, make the new one). One per organization. Settings > Security recommendations: more than two owners, no emergency account, no second factor on it, not tested in 90 days. While someone keeps guessing at an account from many places, a correct password alone is held back; with two-factor the code still gets you in.`,
  },
  {
    slug: 'aegis-devices-and-sign-in',
    title: 'Your devices and how you sign in',
    // 'authenticated': everyone with an account sees their own devices.
    visibility: 'authenticated',
    summary:
      'See every device you are signed in on, sign one out or all the others, and how administrators sign a person out everywhere.',
    content: `<h2>Your devices and how you sign in</h2>
<p>Each time you sign in, Aegis remembers that device: a browser on your laptop, your phone, and so on. <strong>My Account</strong> (the menu under your name) lists them under <strong>My devices</strong>, so you can see where your account is in use and end what you do not recognise.</p>

<h3>My devices</h3>
<p>Each row shows the device (for example "Firefox on Windows"), the app (a browser), the product (Aegis), how you signed in (password, passkey, email code or Google), when it was last active and, when the network in front of Aegis reports it, a rough location (a country). The device you are using now is marked <strong>This device</strong>.</p>
<ul>
<li><strong>Sign out</strong> on a row ends that device's session. Signing out this device takes you to the sign-in page.</li>
<li><strong>Sign out other devices</strong> ends every session but the one you are using.</li>
</ul>
<p>If you see a device you do not recognise, sign it out and then change your password. Changing your password also signs you out everywhere else.</p>

<h3>When Aegis signs you out by itself</h3>
<p>Your sessions end at once, on every device, when an administrator suspends your account or deletes your person record, when your password is set, changed or reset, and when the way your account signs in is changed. There is also a limit on how many devices one person can be signed in on at the same time (ten unless your administrator changes it): signing in on one more device signs out the one used least recently. A session that has not finished its two-factor code does not count.</p>

<h3>How your account signs in</h3>
<p>Every account has one sign-in method, set when the account is made: email and password, or an outside provider such as Google where your organization uses one. Aegis only accepts that method for your account. Passkeys and sign-in codes by email are extra ways in for accounts that use a password; an account that signs in with an outside provider uses that provider's own second factors instead.</p>
<p>When your organization has set up Google, new accounts at its own email domains sign up and sign in with <strong>Sign in with Google</strong>, using the organization's Google Workspace account (a personal Google account made with a work address is refused). The sign-up page says so instead of asking for a password. Accounts that already sign in with a password, including the person who set Aegis up, keep their password. You cannot change it yourself, and if it is ever changed the account is signed out everywhere.</p>

<h3>Wrong passwords</h3>
<p>After several wrong passwords or codes, Aegis asks you to wait a little before the next try, and the wait grows with each further failure. It never locks the account: the wait from any one place is short for the real person, and a correct sign-in clears it. If you are told to wait, the message says for how long.</p>
<p>When a sign-in is refused, the message is always the same as for a wrong password or code. It does not say whether an account exists or why it was refused. Ask an administrator if you cannot get in.</p>

<h3>For administrators</h3>
<p>In <strong>Settings &gt; Users</strong>, the <strong>Devices</strong> button on an active person shows where they are signed in, and <strong>Sign out everywhere</strong> ends all of their sessions (this needs the permission to change accounts; only an owner may do it to an owner, and only an owner or admin to an admin). Use it when a laptop or phone is lost, or someone leaves before their account is suspended. Each device ended is kept, with who ended it and why, for 90 days. A person signed out still has their account: suspend it to stop them signing in again.</p>`,
    contentPlain: `Your devices and how you sign in. My Account lists My devices: each device you are signed in on, the app, the product, how you signed in (password, passkey, email code or Google), last active and a rough location when the network reports one; the one you are using is marked This device. Sign out ends one device; Sign out other devices ends every session but this one. If you do not recognise a device, sign it out and change your password; changing your password signs you out everywhere else. Sessions end at once when an administrator suspends your account or deletes your person record, when your password is set, changed or reset, and when your sign-in method changes. One person can be signed in on ten devices at once unless changed; one more signs out the least recently used; a session waiting for its two-factor code does not count. Each account has one sign-in method set when it is made: email and password, or an outside provider such as Google; only that method is accepted. Passkeys and email codes are for password accounts. With Google set up, new accounts at the organization's own domains sign up and sign in with Google (the organization's Workspace account only); existing password accounts, the setup owner included, keep their password. You cannot change it yourself; a change signs the account out everywhere. After several wrong passwords or codes Aegis asks you to wait, longer with each failure; it never locks the account, and a correct sign-in clears it. A refused sign-in always reads like a wrong password or code. Administrators: Settings > Users, Devices on an active person, Sign out everywhere ends all their sessions (needs the permission to change accounts; owners and admins are protected). Ended devices are kept with who ended them and why for 90 days. Signing out does not suspend the account.`,
  },
]

/** Slugs of the built-in articles, for tests. */
export const SYSTEM_ARTICLE_SLUGS: readonly string[] = SYSTEM_ARTICLES.map((a) => a.slug)

/** The section an article belongs in, or null to leave it in the guide's top category. */
export function guideSectionFor(articleSlug: string): string | null {
  return GUIDE_SECTIONS.find((g) => g.articles.includes(articleSlug))?.slug ?? null
}

type Db = { query: (text: string, values?: unknown[]) => Promise<{ rows: any[] }> }

/** Creates the guide category and its sections if missing; returns their ids. */
async function ensureGuideCategories(client: Db, orgId: string): Promise<{ topId: string; sectionIds: Map<string, string> }> {
  await client.query(
    `INSERT INTO kb_categories (organization_id, name, slug, description, is_internal, is_system, icon)
     VALUES ($1, $2, $3, $4, true, true, '📖')
     ON CONFLICT (organization_id, slug) DO NOTHING`,
    [orgId, CATEGORY_NAME, CATEGORY_SLUG, 'Pre-installed admin documentation for setting up and managing Aegis.']
  )
  const top = await client.query('SELECT id FROM kb_categories WHERE organization_id = $1 AND slug = $2', [orgId, CATEGORY_SLUG])
  const topId: string = top.rows[0].id

  const sectionIds = new Map<string, string>()
  for (const [i, g] of GUIDE_SECTIONS.entries()) {
    // Created under the guide. An existing section is left where an admin put it.
    await client.query(
      `INSERT INTO kb_categories (organization_id, name, slug, description, is_internal, is_system, parent_id, sort_order)
       VALUES ($1, $2, $3, $4, true, true, $5, $6)
       ON CONFLICT (organization_id, slug) DO NOTHING`,
      [orgId, g.name, g.slug, g.description, topId, i + 1]
    )
    const row = await client.query('SELECT id FROM kb_categories WHERE organization_id = $1 AND slug = $2', [orgId, g.slug])
    sectionIds.set(g.slug, row.rows[0].id)
  }
  return { topId, sectionIds }
}

/**
 * Seeds (or updates) the built-in articles and the guide's categories.
 * Idempotent: categories and articles are matched by (organization_id, slug).
 */
export async function seedSystemArticles(orgId: string): Promise<void> {
  const client = await pool.connect()
  try {
    await client.query('BEGIN')

    const { topId, sectionIds } = await ensureGuideCategories(client, orgId)

    // Insert all system articles. ON CONFLICT DO UPDATE lets us update
    // article content when CONTENT_VERSION bumps — critical for fixing
    // documentation errors on already-seeded installs (e.g., the
    // "Portal → Users" → "Settings → Users" fix from 2026-07-05).
    // Non-system articles (is_system=false, user-authored) are never
    // touched — the WHERE clause prevents overwrite of custom content.
    //
    // Filing: a new article goes into its section. An existing one is moved
    // into its section only while it still sits in the guide's top category
    // (or nowhere) — never out of a place an admin chose.
    for (const article of SYSTEM_ARTICLES) {
      const section = guideSectionFor(article.slug)
      const categoryId = (section && sectionIds.get(section)) || topId
      await client.query(
        `INSERT INTO kb_articles (
          organization_id, title, slug, summary, content, content_plain,
          category_id, status, visibility, is_published, published_at,
          is_system, content_version, view_count, helpful_count, not_helpful_count
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'published', $8, true, NOW(), true, $9, 0, 0, 0)
        ON CONFLICT (organization_id, slug) DO UPDATE SET
          title = EXCLUDED.title,
          summary = EXCLUDED.summary,
          content = EXCLUDED.content,
          content_plain = EXCLUDED.content_plain,
          content_version = EXCLUDED.content_version,
          category_id = CASE
            WHEN kb_articles.category_id IS NULL OR kb_articles.category_id = $10 THEN EXCLUDED.category_id
            ELSE kb_articles.category_id
          END,
          updated_at = NOW()
        WHERE kb_articles.is_system = true
          AND kb_articles.content_version < EXCLUDED.content_version`,
        [orgId, article.title, article.slug, article.summary, article.content, article.contentPlain, categoryId, article.visibility || 'internal', CONTENT_VERSION, topId]
      )
    }

    // Update the article count of the guide and its sections
    await client.query(
      `UPDATE kb_categories c SET article_count = (
        SELECT COUNT(*) FROM kb_articles a WHERE a.category_id = c.id AND a.status = 'published' AND a.deleted_at IS NULL
      ) WHERE c.id = ANY($1::uuid[])`,
      [[topId, ...sectionIds.values()]]
    )

    await client.query('COMMIT')
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
  }
}

/**
 * Upgrades system articles to a new content version. Kept for callers that
 * expect it; it now runs the same seed, so filing follows the same rule.
 */
export async function upgradeSystemArticles(orgId: string): Promise<number> {
  await seedSystemArticles(orgId)
  return SYSTEM_ARTICLES.length
}
