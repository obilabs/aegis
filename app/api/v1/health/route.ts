import { ok } from '@/lib/api-reply'

// Health check endpoint for Docker container health monitoring
// Returns 200 OK if the application is running
export async function GET() {
  return ok({ status: 'ok', timestamp: new Date().toISOString() })
}
