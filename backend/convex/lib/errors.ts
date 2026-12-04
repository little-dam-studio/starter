import { ConvexError } from "convex/values";

/**
 * The only error shapes clients ever see: `{ code, message, ...extra }`.
 * Keep messages generic. Never echo ids, other users' data, or internal
 * state back to the caller.
 */
export type AppErrorCode =
  | "UNAUTHENTICATED"
  | "USER_NOT_SYNCED"
  | "NOT_FOUND"
  | "INVALID_INPUT"
  | "RATE_LIMITED";

export function appError(
  code: AppErrorCode,
  message?: string,
  extra?: { retryAfter?: number },
) {
  return new ConvexError({ code, message: message ?? code, ...extra });
}
