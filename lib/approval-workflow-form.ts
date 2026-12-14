/**
 * The approval-workflow form (Settings > Approval workflows) and its API.
 * POST /api/v1/settings/approval-workflows replies { data: <the new row> };
 * after a create the form switches to editing that workflow so steps can be
 * added. Client-safe (no database).
 */

/** The id of the workflow a create reply holds, or null when it holds none. */
export function createdWorkflowId(reply: unknown): string | null {
  const id = (reply as { id?: unknown } | null)?.id
  return typeof id === 'string' && id.length > 0 ? id : null
}
