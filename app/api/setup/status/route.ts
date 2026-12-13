import { NextResponse } from 'next/server'
import { Pool } from 'pg'
import { ensureSetupToken } from '@/lib/first-run-token'

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
})

export async function GET() {
  try {
    const userResult = await pool.query('SELECT COUNT(*) as count FROM accounts')
    const userCount = parseInt(userResult.rows[0].count, 10)

    // Has the wizard finished? (The first sign-up creates the organization
    // with a placeholder name; the wizard completes it.)
    let orgCount = 0
    try {
      const orgResult = await pool.query('SELECT COUNT(*) as count FROM organizations WHERE setup_completed_at IS NOT NULL')
      orgCount = parseInt(orgResult.rows[0].count, 10)
    } catch {
      // Table may not exist yet
    }

    // Setup still open → make sure the one-time setup token exists (and has
    // been logged). The token itself is never returned.
    if (orgCount === 0) {
      try { ensureSetupToken() } catch (err) { console.error('[setup] token init failed:', err) }
    }

    return NextResponse.json({
      setupRequired: userCount === 0,
      wizardRequired: userCount > 0 && orgCount === 0,
      userCount,
    })
  } catch (error) {
    // The database could not be read (down, restarting, recovering). Saying
    // "setup required" here sent signed-in people to the create-admin page.
    if ((error as { code?: string })?.code !== '42P01') {
      console.error('[setup] status check failed:', error)
      return NextResponse.json({ error: 'Database unavailable' }, { status: 503 })
    }
    // The accounts table does not exist yet: a brand-new database, setup is required.
    return NextResponse.json({
      setupRequired: true,
      wizardRequired: false,
      userCount: 0,
    })
  }
}
