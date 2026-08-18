import type { ErrorCategory } from "@social-man/shared";

export type RetryDecision =
  | { readonly action: "RECONCILE" }
  | { readonly action: "RETRY_AT"; readonly retryAt: Date }
  | { readonly action: "DEAD_LETTER" }
  | { readonly action: "DO_NOT_RETRY" };

export interface RetryContext {
  readonly category: ErrorCategory;
  readonly retryable: boolean;
  readonly attempt: number;
  readonly maxAttempts: number;
  readonly now: Date;
  readonly retryAfter?: Date;
  readonly baseDelayMs: number;
  readonly maxDelayMs: number;
  readonly random?: () => number;
}

export function exponentialBackoffWithFullJitter(
  attempt: number,
  baseDelayMs: number,
  maxDelayMs: number,
  random: () => number = Math.random,
): number {
  const safeAttempt = Math.max(1, attempt);
  const ceiling = Math.min(
    maxDelayMs,
    baseDelayMs * 2 ** Math.min(safeAttempt - 1, 30),
  );
  return Math.floor(Math.max(0, Math.min(random(), 1)) * ceiling);
}

export function decideRetry(context: RetryContext): RetryDecision {
  if (context.attempt >= context.maxAttempts) {
    return { action: "DEAD_LETTER" };
  }
  if (context.category === "OUTCOME_UNKNOWN") {
    return { action: "RECONCILE" };
  }
  if (!context.retryable) {
    return { action: "DO_NOT_RETRY" };
  }
  if (context.category === "RATE_LIMIT" && context.retryAfter !== undefined) {
    return { action: "RETRY_AT", retryAt: context.retryAfter };
  }
  const delay = exponentialBackoffWithFullJitter(
    context.attempt,
    context.baseDelayMs,
    context.maxDelayMs,
    context.random,
  );
  return {
    action: "RETRY_AT",
    retryAt: new Date(context.now.getTime() + delay),
  };
}
