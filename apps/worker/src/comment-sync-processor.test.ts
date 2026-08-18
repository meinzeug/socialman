import { describe, expect, it, vi } from "vitest";

import type {
  PlatformAdapter,
  ProviderQuotaRequirement,
} from "@social-man/platform-core";
import { MockPlatformAdapter } from "@social-man/platform-mock";
import { PlatformError } from "@social-man/platform-core";

import {
  CommentSyncProcessor,
  type CommentSyncFailure,
  type CommentSyncLease,
  type CommentSyncRepository,
} from "./comment-sync-processor.js";
import type { RateLimitManager } from "./rate-limit-manager.js";

const lease: CommentSyncLease = {
  id: "00000000-0000-4000-8000-000000000001",
  workspaceId: "00000000-0000-4000-8000-000000000002",
  socialAccountId: "00000000-0000-4000-8000-000000000003",
  platform: "mock",
  claimedBy: "worker:test",
  stateVersion: 2,
  cursor: null,
  highWaterAt: null,
  fullScan: true,
  cycleStartedAt: new Date("2026-08-18T12:00:00.000Z"),
  failureCount: 0,
};

function repository() {
  return {
    claimDue: vi.fn().mockResolvedValue([lease]),
    completePage: vi.fn().mockResolvedValue(true),
    fail: vi.fn().mockResolvedValue(true),
    deferForRateLimit: vi.fn().mockResolvedValue(true),
  } satisfies CommentSyncRepository;
}

const allowQuota: RateLimitManager = {
  reserve: () => Promise.resolve({ allowed: true }),
};

function processor(
  adapter: PlatformAdapter,
  repo: ReturnType<typeof repository>,
  rateLimitManager: RateLimitManager = allowQuota,
): CommentSyncProcessor {
  return new CommentSyncProcessor({
    repository: repo,
    adapters: new Map([["mock", adapter]]),
    rateLimitManager,
    workerId: "worker:test",
    batchSize: 10,
    pageSize: 50,
    staleAfterMs: 60_000,
    fullResyncAfterMs: 86_400_000,
    callTimeoutMs: 5_000,
    syncIntervalMs: 60_000,
    now: () => new Date("2026-08-18T12:00:00.000Z"),
    random: () => 0.5,
  });
}

function withReadQuota(
  mock: MockPlatformAdapter,
  requirement: ProviderQuotaRequirement,
): PlatformAdapter {
  return {
    metadata: mock.metadata,
    capabilities: mock.capabilities,
    getCapabilities: (context) => mock.getCapabilities(context),
    comments: {
      ...mock.comments,
      getListQuotaRequirements: () => [requirement],
    },
  };
}

describe("CommentSyncProcessor", () => {
  it("persists an adapter page and completes the sync cycle", async () => {
    const repo = repository();
    const result = await processor(
      new MockPlatformAdapter({
        now: () => new Date("2026-08-18T11:00:00.000Z"),
      }),
      repo,
    ).processDue(new AbortController().signal);

    expect(result).toEqual({
      claimed: 1,
      pages: 1,
      comments: 1,
      completedCycles: 1,
      retried: 0,
      rateLimited: 0,
      failed: 0,
      staleCompletions: 0,
    });
    expect(repo.completePage).toHaveBeenCalledWith(
      lease,
      [expect.objectContaining({ platformCommentId: "mock-comment-1" })],
      null,
      new Date("2026-08-18T12:01:00.000Z"),
    );
  });

  it("defers a lease before the provider call when quota is exhausted", async () => {
    const repo = repository();
    const mock = new MockPlatformAdapter();
    const requirement: ProviderQuotaRequirement = {
      bucketKey: "mock:comments",
      quotaType: "comments.read.daily",
      scope: "DEPLOYMENT",
      units: 1,
      limit: 1,
      windowStartedAt: "2026-08-18T00:00:00.000Z",
      resetAt: "2026-08-19T00:00:00.000Z",
      sourceUrl: "https://example.invalid/quota",
    };
    const list = vi.fn(mock.comments.list);
    const adapter = withReadQuota(mock, requirement);
    if (adapter.comments !== undefined) {
      adapter.comments.list = list;
    }
    const resetAt = new Date(requirement.resetAt);

    const result = await processor(adapter, repo, {
      reserve: () =>
        Promise.resolve({
          allowed: false,
          resetAt,
          quotaTypes: [requirement.quotaType],
        }),
    }).processDue(new AbortController().signal);

    expect(result.rateLimited).toBe(1);
    expect(repo.deferForRateLimit).toHaveBeenCalledWith(lease, resetAt);
    expect(list).not.toHaveBeenCalled();
  });

  it("uses bounded retry decisions for safe provider read failures", async () => {
    const repo = repository();
    const mock = new MockPlatformAdapter();
    const adapter: PlatformAdapter = {
      metadata: mock.metadata,
      capabilities: mock.capabilities,
      getCapabilities: (context) => mock.getCapabilities(context),
      comments: {
        list: () =>
          Promise.reject(
            new PlatformError("NETWORK_ERROR", "provider unavailable", {
              retryable: true,
            }),
          ),
      },
    };

    const result = await processor(adapter, repo).processDue(
      new AbortController().signal,
    );

    expect(result.retried).toBe(1);
    const calls = repo.fail.mock.calls as unknown as [
      CommentSyncLease,
      CommentSyncFailure,
    ][];
    expect(calls[0]?.[1]).toMatchObject({
      category: "NETWORK_ERROR",
      safeMessage: "Comment synchronization will be retried",
    });
  });
});
