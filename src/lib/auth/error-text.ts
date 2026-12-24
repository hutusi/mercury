import type { Dictionary } from "@/lib/i18n/dictionaries";

/** What the auth client returns as `error`; a 429 carries a status but no code. */
type AuthError = { status?: number; code?: string };

/**
 * Dictionary text for a better-auth error. Its own `message` is always
 * English, so it is never shown: codes we don't know get the fallback.
 */
export function authErrorText(
  error: AuthError,
  t: Dictionary,
  fallback: string = t.auth.genericError,
): string {
  if (error.status === 429) return t.auth.tooManyAttempts;
  switch (error.code) {
    case "INVALID_EMAIL_OR_PASSWORD":
      return t.auth.invalidCredentials;
    case "INVALID_EMAIL":
      return t.auth.invalidEmail;
    case "PASSWORD_TOO_SHORT":
      return t.auth.passwordHint;
    case "PASSWORD_TOO_LONG":
      return t.auth.passwordTooLong;
    case "USER_ALREADY_EXISTS":
    case "USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL":
      return t.auth.emailTaken;
    // Only the change-password form checks a password on its own.
    case "INVALID_PASSWORD":
      return t.settings.wrongPassword;
    case "SESSION_NOT_FRESH":
      return t.settings.sessionNotFresh;
    case "FAILED_TO_UNLINK_LAST_ACCOUNT":
      return t.settings.lastMethodHint;
    // Our own gate on /link-social (ADR 0028).
    case "EMAIL_NOT_VERIFIED":
      return t.settings.verifyToLinkHint;
    default:
      return fallback;
  }
}
