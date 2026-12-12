/**
 * Which emailed codes need a working email path before they are "sent".
 *
 * Password reset and sign-in by email code are the whole flow: with email not
 * set up, the code never arrives, so the person must be told at once instead
 * of being shown "Code sent" (the queue fails it in the background). Email
 * verification after sign-up is a nicety: the person already proved control
 * with a password or session, so it is queued regardless.
 */
export type EmailOtpType = 'sign-in' | 'email-verification' | 'forget-password' | string

export function emailOtpUnavailableMessage(type: EmailOtpType, emailConfigured: boolean): string | null {
  if (emailConfigured) return null
  if (type === 'forget-password') {
    return 'Password reset is currently unavailable. Your administrator needs to configure email at Settings → Email.'
  }
  if (type === 'sign-in') {
    return 'Sign-in by email code is unavailable because email is not set up. Sign in with your password.'
  }
  return null
}
