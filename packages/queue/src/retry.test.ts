import { describe, expect, it } from "vitest";

import { decideRetry, exponentialBackoffWithFullJitter } from "./retry.js";

describe("retry policy", () => {
  it("uses bounded full-jitter exponential backoff", () => {
    expect(exponentialBackoffWithFullJitter(1, 1_000, 60_000, () => 0.5)).toBe(
      500,
    );
    expect(exponentialBackoffWithFullJitter(100, 1_000, 60_000, () => 1)).toBe(
      60_000,
    );
  });

  it("reconciles uncertain external outcomes instead of retrying blindly", () => {
    expect(
      decideRetry({
        category: "OUTCOME_UNKNOWN",
        retryable: true,
        attempt: 1,
        maxAttempts: 5,
        now: new Date("2026-08-17T12:00:00Z"),
        baseDelayMs: 1_000,
        maxDelayMs: 60_000,
      }),
    ).toEqual({ action: "RECONCILE" });
  });

  it("stops at the explicit attempt limit", () => {
    expect(
      decideRetry({
        category: "NETWORK_ERROR",
        retryable: true,
        attempt: 5,
        maxAttempts: 5,
        now: new Date("2026-08-17T12:00:00Z"),
        baseDelayMs: 1_000,
        maxDelayMs: 60_000,
      }),
    ).toEqual({ action: "DEAD_LETTER" });
  });

  it("also stops reconciliation at the explicit attempt limit", () => {
    expect(
      decideRetry({
        category: "OUTCOME_UNKNOWN",
        retryable: true,
        attempt: 5,
        maxAttempts: 5,
        now: new Date("2026-08-17T12:00:00Z"),
        baseDelayMs: 1_000,
        maxDelayMs: 60_000,
      }),
    ).toEqual({ action: "DEAD_LETTER" });
  });
});
