import { describe, expect, it, vi } from "vitest";

import type { PlatformAdapter, PublishResult } from "@social-man/platform-core";
import { MockPlatformAdapter } from "@social-man/platform-mock";

import {
  PublishingProcessor,
  type PublishingFailure,
  type PublishingRepository,
  type PublishingTargetLease,
} from "./publishing-processor.js";

const target: PublishingTargetLease = {
  id: "9946af01-5160-4fb5-9ccb-607478a21b86",
  workspaceId: "f3677b3f-06be-4345-a3ae-a2f111b8a74a",
  socialAccountId: "ee728468-bab6-40f2-ab7f-dd32a39f35eb",
  platform: "mock",
  stateVersion: 2,
  attemptNumber: 1,
  maxAttempts: 5,
  idempotencyKey: "publish:9946af01-5160-4fb5-9ccb-607478a21b86",
  correlationId: "publishing-flow-1",
  kind: "VIDEO",
  title: "Demo video",
  text: "A platform-specific demo caption",
  platformFields: { mock: true },
};

function createRepository(
  targets: readonly PublishingTargetLease[] = [target],
) {
  return {
    claimDueTargets: vi.fn().mockResolvedValue(targets),
    completePublished: vi.fn().mockResolvedValue(true),
    completeFailed: vi.fn().mockResolvedValue(true),
  } satisfies PublishingRepository;
}

function createProcessor(
  repository: ReturnType<typeof createRepository>,
  adapters: ReadonlyMap<string, PlatformAdapter>,
) {
  return new PublishingProcessor({
    repository,
    adapters,
    workerId: "worker:test",
    batchSize: 10,
    staleAfterMs: 60_000,
    callTimeoutMs: 5_000,
    now: () => new Date("2026-08-18T12:00:00.000Z"),
    random: () => 0.5,
  });
}

describe("publishing processor", () => {
  it("publishes a claimed target through its adapter and persists the result", async () => {
    const repository = createRepository();
    const adapter = new MockPlatformAdapter({
      now: () => new Date("2026-08-18T12:00:00.000Z"),
    });
    const processor = createProcessor(repository, new Map([["mock", adapter]]));

    const result = await processor.processDue(new AbortController().signal);

    expect(result).toEqual({
      claimed: 1,
      published: 1,
      retried: 0,
      reconciling: 0,
      failed: 0,
      staleCompletions: 0,
    });
    expect(repository.completePublished).toHaveBeenCalledWith(
      target,
      expect.objectContaining({
        status: "PUBLISHED",
        platformPostId: "mock-post-1",
      }) as PublishResult,
    );
    expect(repository.completeFailed).not.toHaveBeenCalled();
  });

  it("uses bounded retry scheduling for retryable platform failures", async () => {
    const repository = createRepository();
    const adapter = new MockPlatformAdapter({ injectedPublishFailures: 1 });
    const processor = createProcessor(repository, new Map([["mock", adapter]]));

    const result = await processor.processDue(new AbortController().signal);

    expect(result.retried).toBe(1);
    expect(repository.completeFailed).toHaveBeenCalledWith(
      target,
      expect.objectContaining({
        category: "NETWORK_ERROR",
        nextStatus: "RETRYING",
        retryable: true,
        safeMessage: "Platform publishing request failed",
      }) as PublishingFailure,
    );
    const failureCalls = repository.completeFailed.mock.calls as unknown as [
      PublishingTargetLease,
      PublishingFailure,
    ][];
    const failure = failureCalls[0]?.[1];
    expect(failure?.nextAttemptAt?.toISOString()).toBe(
      "2026-08-18T12:00:00.500Z",
    );
  });

  it("fails closed when a platform adapter is not registered", async () => {
    const repository = createRepository();
    const processor = createProcessor(repository, new Map());

    const result = await processor.processDue(new AbortController().signal);

    expect(result.failed).toBe(1);
    expect(repository.completeFailed).toHaveBeenCalledWith(target, {
      category: "PLATFORM_ERROR",
      providerCode: null,
      safeMessage: "Publishing is unavailable for this platform adapter",
      retryable: false,
      nextStatus: "FAILED",
      nextAttemptAt: null,
    });
  });

  it("does not claim work after shutdown is requested", async () => {
    const repository = createRepository();
    const processor = createProcessor(repository, new Map());
    const controller = new AbortController();
    controller.abort();

    const result = await processor.processDue(controller.signal);

    expect(result.claimed).toBe(0);
    expect(repository.claimDueTargets).not.toHaveBeenCalled();
  });
});
