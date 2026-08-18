import { describe, expect, it } from "vitest";

import { MockPlatformAdapter } from "@social-man/platform-mock";

import {
  ModerationProcessor,
  type ModerationFailure,
  type ModerationLease,
  type ModerationRepository,
} from "./moderation-processor.js";

function lease(overrides: Partial<ModerationLease> = {}): ModerationLease {
  return {
    id: "00000000-0000-4000-8000-000000000001",
    workspaceId: "00000000-0000-4000-8000-000000000002",
    commentId: "00000000-0000-4000-8000-000000000003",
    socialAccountId: "00000000-0000-4000-8000-000000000004",
    platform: "mock",
    platformCommentId: "mock-comment-1",
    action: "HIDE",
    requestedPayload: {},
    idempotencyKey: "moderation-test-1",
    stateVersion: 2,
    attemptNumber: 1,
    maxAttempts: 5,
    ...overrides,
  };
}

class FakeRepository implements ModerationRepository {
  public completed = 0;
  public failure: ModerationFailure | undefined;

  public constructor(private readonly leases: readonly ModerationLease[]) {}

  public claimDueActions(): Promise<readonly ModerationLease[]> {
    return Promise.resolve(this.leases);
  }

  public completeAction(): Promise<boolean> {
    this.completed += 1;
    return Promise.resolve(true);
  }

  public failAction(
    _lease: ModerationLease,
    failure: ModerationFailure,
  ): Promise<boolean> {
    this.failure = failure;
    return Promise.resolve(true);
  }
}

describe("ModerationProcessor", () => {
  it("executes an approved action only through the platform adapter", async () => {
    const repository = new FakeRepository([lease()]);
    const processor = new ModerationProcessor({
      repository,
      adapters: new Map([["mock", new MockPlatformAdapter()]]),
      workerId: "test-worker",
      batchSize: 10,
      staleAfterMs: 60_000,
      callTimeoutMs: 5_000,
    });

    const result = await processor.processDue(new AbortController().signal);

    expect(result).toMatchObject({ claimed: 1, completed: 1, failed: 0 });
    expect(repository.completed).toBe(1);
  });

  it("rejects a reply without validated text", async () => {
    const repository = new FakeRepository([lease({ action: "REPLY" })]);
    const processor = new ModerationProcessor({
      repository,
      adapters: new Map([["mock", new MockPlatformAdapter()]]),
      workerId: "test-worker",
      batchSize: 10,
      staleAfterMs: 60_000,
      callTimeoutMs: 5_000,
    });

    const result = await processor.processDue(new AbortController().signal);

    expect(result.failed).toBe(1);
    expect(repository.failure?.category).toBe("VALIDATION_ERROR");
  });
});
