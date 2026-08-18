import { describe, expect, it, vi } from "vitest";

import type {
  PlatformAdapter,
  PlatformCallContext,
  PublishResult,
} from "@social-man/platform-core";
import { MockPlatformAdapter } from "@social-man/platform-mock";
import {
  LocalKeyEncryptionKeyProvider,
  TransientSecretVault,
  type EncryptedSecret,
} from "@social-man/oauth-core";
import { ids } from "@social-man/shared";

import {
  PublishingProcessor,
  type PublishingFailure,
  type PublishingRepository,
  type PublishingTargetLease,
} from "./publishing-processor.js";
import type { RateLimitManager } from "./rate-limit-manager.js";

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
  media: [],
  thumbnail: null,
  providerOperationState: null,
};

function createRepository(
  targets: readonly PublishingTargetLease[] = [target],
) {
  return {
    claimDueTargets: vi.fn().mockResolvedValue(targets),
    completePublished: vi.fn().mockResolvedValue(true),
    completeFailed: vi.fn().mockResolvedValue(true),
    checkpointProviderOperation: vi.fn().mockResolvedValue(true),
    deferForRateLimit: vi.fn().mockResolvedValue(true),
  } satisfies PublishingRepository;
}

function createProcessor(
  repository: ReturnType<typeof createRepository>,
  adapters: ReadonlyMap<string, PlatformAdapter>,
  mediaUrlSigner?: {
    createDownloadUrl(
      key: string,
      expiresInSeconds: number,
    ): Promise<{ readonly url: string; readonly expiresAt: Date }>;
  },
  operationStateVault?: TransientSecretVault,
  rateLimitManager?: RateLimitManager,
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
    ...(mediaUrlSigner === undefined ? {} : { mediaUrlSigner }),
    ...(operationStateVault === undefined ? {} : { operationStateVault }),
    ...(rateLimitManager === undefined ? {} : { rateLimitManager }),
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
      rateLimited: 0,
      failed: 0,
      staleCompletions: 0,
    });
    expect(repository.completePublished).toHaveBeenCalledWith(
      target,
      expect.objectContaining({
        status: "PUBLISHED",
      }) as PublishResult,
    );
    const completionCalls = repository.completePublished.mock
      .calls as unknown as [PublishingTargetLease, PublishResult][];
    expect(completionCalls[0]?.[1].platformPostId).toMatch(
      /^mock-post-[a-f0-9]{24}$/u,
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

  it("creates a short-lived media URL immediately before adapter publishing", async () => {
    const mediaTarget: PublishingTargetLease = {
      ...target,
      media: [
        {
          mediaAssetId: "4514d9d2-eb90-4fa8-b158-c180a9621d63",
          storageKey: "workspaces/w/media/a/original",
          mimeType: "video/mp4",
          sha256: "a".repeat(64),
          sizeBytes: 1_024,
          width: 1080,
          height: 1920,
          durationSeconds: 12,
        },
      ],
    };
    const repository = createRepository([mediaTarget]);
    const adapter = new MockPlatformAdapter({
      now: () => new Date("2026-08-18T12:00:00.000Z"),
    });
    const signer = {
      createDownloadUrl: vi.fn().mockResolvedValue({
        url: "https://storage.example.test/signed-media",
        expiresAt: new Date("2026-08-18T12:15:00.000Z"),
      }),
    };
    const processor = createProcessor(
      repository,
      new Map([["mock", adapter]]),
      signer,
    );

    await processor.processDue(new AbortController().signal);
    const posts = await adapter.posts.list(
      {
        workspaceId: ids.workspace(target.workspaceId),
        accountId: ids.account(target.socialAccountId),
        requestId: "verify",
        correlationId: "verify",
        deadline: new Date("2026-08-18T12:01:00.000Z"),
        signal: new AbortController().signal,
      },
      { limit: 10 },
    );

    expect(signer.createDownloadUrl).toHaveBeenCalledWith(
      "workspaces/w/media/a/original",
      900,
    );
    expect(posts.items[0]?.raw).toMatchObject({ mediaCount: 1 });
  });

  it("honors a provider-specific media pull window", async () => {
    const mediaTarget: PublishingTargetLease = {
      ...target,
      media: [
        {
          mediaAssetId: "4514d9d2-eb90-4fa8-b158-c180a9621d63",
          storageKey: "workspaces/w/media/a/original",
          mimeType: "image/jpeg",
          sha256: "a".repeat(64),
          sizeBytes: 1_024,
          width: 1080,
          height: 1080,
          durationSeconds: null,
        },
      ],
    };
    const repository = createRepository([mediaTarget]);
    const base = new MockPlatformAdapter();
    const adapter: PlatformAdapter = {
      metadata: base.metadata,
      capabilities: base.capabilities,
      getCapabilities: (callContext) => base.getCapabilities(callContext),
      publishing: {
        ...base.publishing,
        mediaUrlTtlSeconds: 3_600,
      },
    };
    const signer = {
      createDownloadUrl: vi.fn().mockResolvedValue({
        url: "https://storage.example.test/signed-media",
        expiresAt: new Date("2026-08-18T13:00:00.000Z"),
      }),
    };
    const processor = createProcessor(
      repository,
      new Map([["mock", adapter]]),
      signer,
    );

    await processor.processDue(new AbortController().signal);

    expect(signer.createDownloadUrl).toHaveBeenCalledWith(
      "workspaces/w/media/a/original",
      3_600,
    );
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

  it("defers before provider I/O when the central quota is exhausted", async () => {
    const repository = createRepository();
    const base = new MockPlatformAdapter();
    const publish = vi.fn(base.publishing.publish);
    const resetAt = new Date("2026-08-19T07:00:00.000Z");
    const adapter: PlatformAdapter = {
      metadata: base.metadata,
      capabilities: base.capabilities,
      getCapabilities: base.getCapabilities.bind(base),
      publishing: {
        getQuotaRequirements: () => [
          {
            bucketKey: "mock:test:publish",
            quotaType: "publish.daily",
            scope: "DEPLOYMENT",
            units: 1,
            limit: 1,
            windowStartedAt: "2026-08-18T07:00:00.000Z",
            resetAt: resetAt.toISOString(),
            sourceUrl: "https://example.test/quota",
          },
        ],
        publish,
        getPublishStatus: base.publishing.getPublishStatus,
      },
    };
    const rateLimitManager: RateLimitManager = {
      reserve: vi.fn().mockResolvedValue({
        allowed: false,
        resetAt,
        quotaTypes: ["publish.daily"],
      }),
    };
    const processor = createProcessor(
      repository,
      new Map([["mock", adapter]]),
      undefined,
      undefined,
      rateLimitManager,
    );

    const result = await processor.processDue(new AbortController().signal);

    expect(result.rateLimited).toBe(1);
    expect(repository.deferForRateLimit).toHaveBeenCalledWith(target, resetAt, [
      "publish.daily",
    ]);
    expect(publish).not.toHaveBeenCalled();
    expect(repository.completeFailed).not.toHaveBeenCalled();
  });

  it("encrypts a provider checkpoint before allowing external continuation", async () => {
    const repository = createRepository();
    const base = new MockPlatformAdapter();
    const publish = vi.fn(
      async (context: PlatformCallContext): Promise<PublishResult> => {
        await context.checkpointProviderOperation?.({
          kind: "provider-session",
          uploadUrl: "https://provider.example/session-secret",
        });
        return {
          status: "PUBLISHED",
          platformPostId: "provider-post-1",
          platformUrl: null,
          providerRequestId: null,
          raw: {},
        };
      },
    );
    const adapter: PlatformAdapter = {
      metadata: base.metadata,
      capabilities: base.capabilities,
      connections: base.connections,
      getCapabilities: base.getCapabilities.bind(base),
      publishing: {
        publish,
        getPublishStatus: base.publishing.getPublishStatus,
      },
    };
    const keys = new LocalKeyEncryptionKeyProvider(
      Buffer.alloc(32, 4).toString("base64"),
    );
    const vault = new TransientSecretVault(keys);
    const processor = createProcessor(
      repository,
      new Map([["mock", adapter]]),
      undefined,
      vault,
    );

    await processor.processDue(new AbortController().signal);

    const checkpointCalls = repository.checkpointProviderOperation.mock
      .calls as unknown as readonly [PublishingTargetLease, EncryptedSecret][];
    const encrypted = checkpointCalls[0]?.[1];
    if (encrypted === undefined)
      throw new Error("Checkpoint was not persisted");
    const plaintext = await vault.decrypt(
      encrypted,
      `publishing-target:${target.workspaceId}:${target.id}`,
    );
    expect(plaintext).toContain("provider-session");
    expect(plaintext).not.toBe("https://provider.example/session-secret");
    expect(
      repository.checkpointProviderOperation.mock.invocationCallOrder[0],
    ).toBeLessThan(
      repository.completePublished.mock.invocationCallOrder[0] ??
        Number.MAX_SAFE_INTEGER,
    );
  });
});
