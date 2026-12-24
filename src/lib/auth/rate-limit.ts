/**
 * better-auth's rate limiter, counted in Postgres. The default store is a Map
 * in the server process. Vercel runs several instances and replaces them
 * often, so each one counted sign-in attempts on its own; a table gives them
 * one count. Only HTTP calls to /api/auth are counted, never our server-side
 * auth.api.getSession lookups.
 */
export const rateLimitOptions = {
  storage: "database" as const,
  customRules: {
    // Rows are keyed by IP and path, and this path (the link in a reset email)
    // contains the token, which must not be stored. Nothing is lost: every
    // guess would get a counter of its own. Asking for a link and setting the
    // new password have fixed paths and stay limited.
    "/reset-password/*": false as const,
  },
};
