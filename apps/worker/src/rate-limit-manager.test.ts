import type { Pool } from "pg";
import { describe, expect, it, vi } from "vitest";

import type { PlatformAdapter } from "@social-man/platform-core";
import { MockPlatformAdapter } from "@social-man/platform-mock";
import { ids } from "@social-man/shared";

import {
  PostgresRateLimitManager,
  bestEffortObserveRateLimits,
  type RateLimitManager,
} from "./rate-limit-manager.js";

const workspaceId = "80e33247-6d86-443f-b8c5-06358af9700f";
const socialAccountId = "9b7039c2-93c2-4980-bae5-0c65f803498e";

describe("PostgresRateLimitManager observations", () => {
  it("stores a workspace/account-scoped projection from validated headers", async () => {
    const query = vi.fn().mockResolvedValue({ rowCount: 1, rows: [] });
    const manager = new PostgresRateLimitManager({ query } as unknown as Pool);

    await manager.observe({
      workspaceId,
      socialAccountId,
      platform: "instagram",
      statuses: [
        {
          bucketKey: "meta:app:call_count",
          limit: 100,
          remaining: 72,
          resetAt: null,
          observedAt: "2026-08-18T12:00:00.000Z",
          source: "HEADER",
        },
      ],
    });

    expect(query).toHaveBeenCalledOnce();
    const parameters = query.mock.calls[0]?.[1] as readonly unknown[];
    expect(parameters).toEqual(
      expect.arrayContaining([
        workspaceId,
        socialAccountId,
        "instagram",
        "meta:app:call_count",
        100,
        72,
        "HEADER",
      ]),
    );
    expect(parameters[4]).toMatch(
      /^workspace:80e33247-6d86-443f-b8c5-06358af9700f:account:/u,
    );
  });

  it("rejects invalid provider telemetry before database I/O", async () => {
    const query = vi.fn();
    const manager = new PostgresRateLimitManager({ query } as unknown as Pool);

    await expect(
      manager.observe({
        workspaceId,
        socialAccountId,
        platform: "instagram",
        statuses: [
          {
            bucketKey: "bad bucket",
            limit: 100,
            remaining: 101,
            resetAt: null,
            observedAt: "invalid",
            source: "HEADER",
          },
        ],
      }),
    ).rejects.toMatchObject({ category: "VALIDATION_ERROR" });
    expect(query).not.toHaveBeenCalled();
  });

  it("never converts telemetry persistence failure into provider failure", async () => {
    const adapter = new MockPlatformAdapter();
    const rateAware: PlatformAdapter = {
      metadata: adapter.metadata,
      capabilities: adapter.capabilities,
      getCapabilities: (context) => adapter.getCapabilities(context),
      rateLimits: {
        getStatus: vi.fn().mockResolvedValue([
          {
            bucketKey: "mock:window",
            limit: 10,
            remaining: 5,
            resetAt: null,
            observedAt: "2026-08-18T12:00:00.000Z",
            source: "HEADER" as const,
          },
        ]),
      },
    };
    const observe = vi
      .fn()
      .mockRejectedValue(new Error("database unavailable"));
    const manager: RateLimitManager = {
      reserve: vi.fn().mockResolvedValue({ allowed: true }),
      observe,
    };
    const context = {
      workspaceId: ids.workspace(workspaceId),
      accountId: ids.account(socialAccountId),
      requestId: "request-1",
      correlationId: "correlation-1",
      deadline: new Date("2026-08-18T12:01:00.000Z"),
      signal: new AbortController().signal,
    };

    await expect(
      bestEffortObserveRateLimits(manager, rateAware, context, {
        workspaceId,
        socialAccountId,
        platform: "mock",
      }),
    ).resolves.toBeUndefined();
    expect(observe).toHaveBeenCalledOnce();
  });
});
