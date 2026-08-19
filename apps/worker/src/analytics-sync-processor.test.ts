import { describe, expect, it, vi } from "vitest";

import type { PlatformAdapter } from "@social-man/platform-core";
import { MockPlatformAdapter } from "@social-man/platform-mock";

import {
  AnalyticsSyncProcessor,
  type AnalyticsSyncLease,
  type AnalyticsSyncRepository,
} from "./analytics-sync-processor.js";
import type { RateLimitManager } from "./rate-limit-manager.js";

const lease: AnalyticsSyncLease = {
  id: "00000000-0000-4000-8000-000000000001",
  workspaceId: "00000000-0000-4000-8000-000000000002",
  socialAccountId: "00000000-0000-4000-8000-000000000003",
  platform: "mock",
  providerAccountId: "mock-account",
  claimedBy: "worker:test",
  stateVersion: 2,
  failureCount: 0,
};

function repository() {
  return {
    claimDue: vi.fn().mockResolvedValue([lease]),
    listPostSubjects: vi.fn().mockResolvedValue([]),
    complete: vi.fn().mockResolvedValue(true),
    fail: vi.fn().mockResolvedValue(true),
    deferForRateLimit: vi.fn().mockResolvedValue(true),
  } satisfies AnalyticsSyncRepository;
}

function processor(
  adapter: PlatformAdapter,
  repo: ReturnType<typeof repository>,
  rateLimitManager: RateLimitManager = {
    reserve: () => Promise.resolve({ allowed: true }),
  },
  metricsByPlatform?: Readonly<Record<string, readonly string[]>>,
  lookbackDaysByPlatform?: Readonly<Record<string, number>>,
  postAnalyticsByPlatform?: ConstructorParameters<
    typeof AnalyticsSyncProcessor
  >[0]["postAnalyticsByPlatform"],
): AnalyticsSyncProcessor {
  return new AnalyticsSyncProcessor({
    repository: repo,
    adapters: new Map([["mock", adapter]]),
    rateLimitManager,
    workerId: "worker:test",
    batchSize: 4,
    staleAfterMs: 60_000,
    callTimeoutMs: 5_000,
    syncIntervalMs: 21_600_000,
    lookbackDays: 30,
    metrics: ["views"],
    ...(metricsByPlatform === undefined ? {} : { metricsByPlatform }),
    ...(lookbackDaysByPlatform === undefined ? {} : { lookbackDaysByPlatform }),
    ...(postAnalyticsByPlatform === undefined
      ? {}
      : { postAnalyticsByPlatform }),
    now: () => new Date("2026-08-18T12:00:00.000Z"),
    random: () => 0.5,
  });
}

describe("AnalyticsSyncProcessor", () => {
  it("persists the completed daily account report", async () => {
    const repo = repository();
    const mock = new MockPlatformAdapter({
      now: () => new Date("2026-08-18T12:00:00.000Z"),
    });
    const query = vi.fn(mock.analytics.query);
    const adapter: PlatformAdapter = {
      metadata: mock.metadata,
      capabilities: mock.capabilities,
      getCapabilities: (context) => mock.getCapabilities(context),
      analytics: { query },
    };

    const result = await processor(adapter, repo).processDue(
      new AbortController().signal,
    );

    expect(query).toHaveBeenCalledWith(
      expect.any(Object),
      expect.objectContaining({
        subjectType: "ACCOUNT",
        startAt: "2026-07-19T00:00:00.000Z",
        endAt: "2026-08-17T00:00:00.000Z",
        metrics: ["views"],
      }),
    );
    expect(result).toMatchObject({
      claimed: 1,
      completed: 1,
      observations: 1,
    });
    expect(repo.complete).toHaveBeenCalledWith(
      lease,
      expect.any(Array),
      [],
      new Date("2026-08-18T18:00:00.000Z"),
    );
  });

  it("defers before provider I/O when the safety budget is exhausted", async () => {
    const repo = repository();
    const mock = new MockPlatformAdapter({
      now: () => new Date("2026-08-18T12:00:00.000Z"),
    });
    const query = vi.fn(mock.analytics.query);
    const adapter: PlatformAdapter = {
      metadata: mock.metadata,
      capabilities: mock.capabilities,
      getCapabilities: (context) => mock.getCapabilities(context),
      analytics: {
        query,
        getQuotaRequirements: () => [
          {
            bucketKey: "mock:analytics",
            quotaType: "analytics.daily",
            scope: "DEPLOYMENT",
            units: 1,
            limit: 1,
            windowStartedAt: "2026-08-18T00:00:00.000Z",
            resetAt: "2026-08-19T00:00:00.000Z",
            sourceUrl: "https://example.invalid/analytics",
          },
        ],
      },
    };
    const resetAt = new Date("2026-08-19T00:00:00.000Z");

    const result = await processor(adapter, repo, {
      reserve: () =>
        Promise.resolve({
          allowed: false,
          resetAt,
          quotaTypes: ["analytics.daily"],
        }),
    }).processDue(new AbortController().signal);

    expect(result.rateLimited).toBe(1);
    expect(repo.deferForRateLimit).toHaveBeenCalledWith(lease, resetAt);
    expect(query).not.toHaveBeenCalled();
  });

  it("uses the adapter-specific metric vocabulary", async () => {
    const repo = repository();
    const mock = new MockPlatformAdapter();
    const query = vi.fn(mock.analytics.query);
    const adapter: PlatformAdapter = {
      metadata: mock.metadata,
      capabilities: mock.capabilities,
      getCapabilities: (context) => mock.getCapabilities(context),
      analytics: { query },
    };

    await processor(
      adapter,
      repo,
      undefined,
      {
        mock: ["reach", "profile_views"],
      },
      { mock: 7 },
    ).processDue(new AbortController().signal);

    expect(query).toHaveBeenCalledWith(
      expect.any(Object),
      expect.objectContaining({
        metrics: ["reach", "profile_views"],
        startAt: "2026-08-11T00:00:00.000Z",
      }),
    );
  });

  it("queries bounded post analytics and persists account and post subjects separately", async () => {
    const repo = repository();
    repo.listPostSubjects.mockResolvedValueOnce([
      {
        platformPostRecordId: "00000000-0000-4000-8000-000000000004",
        platformPostId: "provider-post-1",
        contentKind: "SHORT",
        publishedAt: new Date("2026-08-10T15:00:00.000Z"),
      },
    ]);
    const mock = new MockPlatformAdapter({
      now: () => new Date("2026-08-18T12:00:00.000Z"),
    });
    const query = vi.fn(mock.analytics.query);
    const adapter: PlatformAdapter = {
      metadata: mock.metadata,
      capabilities: mock.capabilities,
      getCapabilities: (context) => mock.getCapabilities(context),
      analytics: { query },
    };

    const result = await processor(
      adapter,
      repo,
      undefined,
      undefined,
      undefined,
      {
        mock: {
          metrics: ["shares", "comments"],
          contentKinds: ["SHORT"],
          lookbackDays: 90,
          maxPostsPerCycle: 25,
        },
      },
    ).processDue(new AbortController().signal);

    expect(repo.listPostSubjects).toHaveBeenCalledWith(
      lease,
      new Date("2026-05-20T12:00:00.000Z"),
      ["SHORT"],
      25,
    );
    expect(query).toHaveBeenNthCalledWith(2, expect.any(Object), {
      subjectType: "POST",
      platformPostId: "provider-post-1",
      startAt: "2026-08-10T15:00:00.000Z",
      endAt: "2026-08-18T12:00:00.000Z",
      metrics: ["shares", "comments"],
    });
    expect(repo.complete).toHaveBeenCalledWith(
      lease,
      expect.arrayContaining([
        expect.objectContaining({ subjectType: "ACCOUNT" }),
        expect.objectContaining({
          subjectType: "POST",
          platformPostRecordId: "00000000-0000-4000-8000-000000000004",
          platformPostId: "provider-post-1",
        }),
      ]),
      ["00000000-0000-4000-8000-000000000004"],
      new Date("2026-08-18T18:00:00.000Z"),
    );
    expect(result).toMatchObject({ completed: 1, observations: 3 });
  });
});
