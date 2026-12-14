/**
 * Next.js Instrumentation — runs once on server startup.
 *
 * Registers background workers (pg-boss jobs) for:
 * - Telemetry heartbeat (daily)
 * - Embedding generation (on demand)
 * - New → Open age-out sweep (every 15 min)
 * - Triage scoring + SLA checks (event-driven + cron)
 * - Retention purge (daily at 2 AM UTC)
 * - KB gap aggregation (hourly)
 * - AI session cleanup (daily at 3 AM UTC)
 */
export async function register() {
  // Only run on the server (not during build or edge runtime)
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    // Alive ping: recurring community-liveness beacon. Started FIRST and in its own
    // try/catch — deliberately BEFORE the pg-boss worker registrations below. Community
    // installs (the ones this beacon exists to count) are exactly where pg-boss can fail
    // to register on a fresh/ drifted install, and a pg-boss failure in the main try block
    // would skip everything after it. The liveness beacon must never depend on that. It is
    // setInterval-based and strictly fail-open. See lib/alive-ping.ts.
    try {
      const { startAlivePing } = await import('./lib/alive-ping')
      startAlivePing()
    } catch (err) {
      console.error('[instrumentation] Failed to start alive ping:', err)
    }

    // First-run setup token: while setup is not complete, generate (or load)
    // the one-time token and print it to the log so the operator can claim the
    // instance. See lib/first-run-token.ts.
    try {
      const { isSetupOpen } = await import('./lib/first-run-guard')
      if (await isSetupOpen()) {
        const { ensureSetupToken } = await import('./lib/first-run-token')
        ensureSetupToken()
      }
    } catch (err) {
      console.error('[instrumentation] Setup token check failed:', err)
    }

    // Core's built-in roles get the permissions lib/roles.ts gives them
    // (idempotent: a second start changes nothing). See lib/role-store.ts.
    try {
      const { syncBuiltInRolesAtStartup } = await import('./lib/role-store')
      await syncBuiltInRolesAtStartup()
    } catch (err) {
      console.error('[instrumentation] Built-in role sync failed:', err)
    }

    // The built-in All staff group exists (idempotent). See lib/groups.ts.
    try {
      const { ensureBuiltInGroupsAtStartup } = await import('./lib/groups')
      await ensureBuiltInGroupsAtStartup()
    } catch (err) {
      console.error('[instrumentation] Built-in group check failed:', err)
    }

    // Google sign-in, when configured, is a core sign-in provider row
    // (idempotent). See lib/sign-in.ts.
    try {
      const { pool } = await import('./lib/db')
      const { ensureGoogleProvider } = await import('./lib/sign-in')
      const org = await pool.query<{ id: string }>('SELECT id FROM organizations ORDER BY created_at ASC LIMIT 1')
      if (org.rows[0]) {
        const client = await pool.connect()
        try {
          await client.query('BEGIN')
          await ensureGoogleProvider(client, org.rows[0].id)
          await client.query('COMMIT')
        } catch (err) {
          await client.query('ROLLBACK').catch(() => {})
          throw err
        } finally {
          client.release()
        }
      }
    } catch (err) {
      console.error('[sign-in] Google provider check failed:', err)
    }

    // AI provider keys saved before they were sealed are sealed now (idempotent).
    try {
      const { sealStoredApiKeys } = await import('./lib/ai-provider-keys')
      const sealed = await sealStoredApiKeys()
      if (sealed > 0) console.log(`[ai-keys] sealed ${sealed} stored AI provider key(s)`)
    } catch (err) {
      console.error('[ai-keys] could not seal stored AI provider keys:', err)
    }

    // Built-in guide articles: bring an existing install up to this release
    // (new articles added, unedited ones updated, edited ones left alone).
    // Templates are not touched here; an admin adds those from Settings.
    // See lib/kb-builtin.ts.
    try {
      const { upgradeBuiltInGuideAtStartup } = await import('./lib/kb-builtin-db')
      const r = await upgradeBuiltInGuideAtStartup()
      if (r) {
        const b = r.before.guide
        const a = r.after.guide
        console.log(
          `[kb-builtin] Guide: ${a.current} of ${a.total} current, ${a.edited} edited here ` +
          `(was ${b.missing} missing, ${b.outdated} older)`,
        )
      }
    } catch (err) {
      console.error('[kb-builtin] Startup load of guide articles failed:', err)
    }

    try {
      const { registerTelemetryJob, registerEmbeddingWorker, registerSweepJobs } = await import('./lib/queue')
      const { registerTriageWorker } = await import('./lib/triage-worker')
      const { startEmailWorker } = await import('./lib/email-queue')
      const { registerRetentionPurgeJob } = await import('./lib/retention-purge')
      const { registerSignInPurgeJob } = await import('./lib/sign-in-purge')
      const { registerKbGapWorker, registerSessionCleanupWorker } = await import('./lib/kb-gap-worker')
      const { startLicenseHeartbeat } = await import('./lib/license-heartbeat')

      await registerTelemetryJob()
      await registerEmbeddingWorker()
      await registerSweepJobs()
      await registerTriageWorker()
      await startEmailWorker()
      await registerRetentionPurgeJob()
      await registerSignInPurgeJob()
      await registerKbGapWorker()
      await registerSessionCleanupWorker()
      startLicenseHeartbeat()

      // Cascade revocation boot recovery: sweep any queued cascades
      // whose commit_after has passed and commit each. Handles the
      // case where a scheduled setTimeout was killed by a process
      // restart mid-window.
      try {
        const { recoverPendingCascades } = await import('./lib/cascade-revoke')
        const result = await recoverPendingCascades()
        if (result.swept > 0) {
          console.log(
            `[cascade-recovery] Boot sweep: ${result.swept} queued, ` +
            `${result.committed} committed, ${result.failed} failed`,
          )
        }
      } catch (err) {
        console.error('[cascade-recovery] Boot sweep failed:', err)
      }

      console.log('[instrumentation] All workers registered')
    } catch (error) {
      // Worker registration failure should not prevent the app from starting
      console.error('[instrumentation] Failed to register workers:', error)
    }

    // The emergency account's sign-ins and actions are emailed to every
    // owner and admin right after they happen; this catches any row a
    // restart or a failed send left pending, at boot and every five
    // minutes. Started even when a worker above failed to register.
    try {
      const { alertRecoveryActivity } = await import('./lib/recovery')
      const { pool } = await import('./lib/db')
      setInterval(() => { void alertRecoveryActivity(pool) }, 5 * 60_000).unref()
      await alertRecoveryActivity(pool)
    } catch (err) {
      console.error('[recovery] Alert sweep failed to start:', err)
    }

    // Set-password and invitation links use BETTER_AUTH_URL only. Say so
    // at start-up when it cannot be used, instead of at the first invite.
    {
      const { configuredPublicUrl } = await import('./lib/setup-tokens')
      const url = configuredPublicUrl()
      if ('error' in url) console.error(`[config] ${url.error}`)
    }
  }
}
