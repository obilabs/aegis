import { OpenApiGeneratorV3 } from '@asteasolutions/zod-to-openapi'
import { registry } from './registry'

// Side-effect imports: register all routes into the registry
import './v1-routes'
import './portal-routes'
import './v1-portal-routes'

export function getOpenApiSpec() {
  const generator = new OpenApiGeneratorV3(registry.definitions)

  return generator.generateDocument({
    openapi: '3.0.3',
    info: {
      title: 'Aegis ITSM API',
      version: '1.0.0',
      description:
        'REST API for Aegis — a self-hosted IT Service Management platform. ' +
        'Every endpoint is under `/api/v1/*` and takes an API key or a session, per endpoint. ' +
        'Endpoints on the @obilabs/core shapes reply `{ data }`, lists `{ data, next_cursor }`, errors `{ error: { code, message } }`.',
      contact: {
        name: 'ObiLabs',
        url: 'https://obilabs.dev',
      },
      license: {
        name: 'AGPL-3.0',
        url: 'https://www.gnu.org/licenses/agpl-3.0.html',
      },
    },
    servers: [{ url: '/', description: 'Current instance' }],
    tags: [
      { name: 'Tickets', description: 'Tickets, the queue and their counts' },
      { name: 'People', description: 'People, companies, departments and people groups (core shapes)' },
      { name: 'Accounts', description: 'Accounts, their roles and invitations' },
      { name: 'Assets', description: 'External assets API (v1)' },
      { name: 'Portal', description: 'Dashboard, notes, notifications, reports, search and your own keys (session)' },
      { name: 'Settings', description: 'Administration: settings, roles, API keys and the audit log (session)' },
      { name: 'AI', description: 'AI chat and suggestions' },
      { name: 'Features', description: 'Feature flags (core shapes)' },
    ],
  })
}
