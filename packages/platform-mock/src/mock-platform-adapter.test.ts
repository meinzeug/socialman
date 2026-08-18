import { ids } from "@social-man/shared";
import { inspectAdapterContract } from "@social-man/platform-core";
import { describe, expect, it } from "vitest";

import { MockPlatformAdapter } from "./mock-platform-adapter.js";

const now = new Date("2026-08-15T12:00:00.000Z");

function context(idempotencyKey?: string) {
  const base = {
    workspaceId: ids.workspace("00000000-0000-4000-8000-000000000001"),
    accountId: ids.account("00000000-0000-4000-8000-000000000002"),
    requestId: "request-1",
    correlationId: "correlation-1",
    deadline: new Date("2026-08-15T12:01:00.000Z"),
    signal: new AbortController().signal,
  } as const;

  return idempotencyKey === undefined ? base : { ...base, idempotencyKey };
}

const publishRequest = {
  targetId: ids.publishingTarget("00000000-0000-4000-8000-000000000003"),
  kind: "VIDEO",
  title: "Demo",
  text: "A deterministic demo post",
  media: [],
  thumbnail: null,
  platformFields: {},
} as const;

describe("MockPlatformAdapter contract", () => {
  it("has a coherent static and account capability contract", async () => {
    const adapter = new MockPlatformAdapter({ now: () => now });
    expect(inspectAdapterContract(adapter)).toEqual([]);
    expect(adapter.metadata.mock).toBe(true);
    await expect(adapter.getCapabilities(context())).resolves.toBe(
      adapter.capabilities,
    );
  });

  it("publishes at most once for one idempotency key", async () => {
    const adapter = new MockPlatformAdapter({ now: () => now });

    const first = await adapter.publishing.publish(
      context("target-attempt-1"),
      publishRequest,
    );
    const second = await adapter.publishing.publish(
      context("target-attempt-1"),
      publishRequest,
    );
    const posts = await adapter.posts.list(context(), { limit: 100 });

    expect(second.platformPostId).toBe(first.platformPostId);
    expect(posts.items).toHaveLength(1);
  });

  it("keeps provider IDs stable across demo worker restarts", async () => {
    const firstWorker = new MockPlatformAdapter({ now: () => now });
    const restartedWorker = new MockPlatformAdapter({ now: () => now });

    const first = await firstWorker.publishing.publish(
      context("restart-safe-target"),
      publishRequest,
    );
    const afterRestart = await restartedWorker.publishing.publish(
      context("restart-safe-target"),
      publishRequest,
    );

    expect(afterRestart.platformPostId).toBe(first.platformPostId);
  });

  it("requires idempotency on every external mutation", async () => {
    const adapter = new MockPlatformAdapter({ now: () => now });

    await expect(
      adapter.publishing.publish(context(), publishRequest),
    ).rejects.toMatchObject({
      category: "VALIDATION_ERROR",
    });
  });

  it("injects retryable failures without consuming idempotency", async () => {
    const adapter = new MockPlatformAdapter({
      now: () => now,
      injectedPublishFailures: 1,
    });

    await expect(
      adapter.publishing.publish(context("retry-target-1"), publishRequest),
    ).rejects.toMatchObject({
      category: "NETWORK_ERROR",
      retryable: true,
    });

    const result = await adapter.publishing.publish(
      context("retry-target-1"),
      publishRequest,
    );
    expect(result.status).toBe("PUBLISHED");
  });

  it("supports a human-approved reply and reversible hide", async () => {
    const adapter = new MockPlatformAdapter({ now: () => now });
    const listed = await adapter.comments.list(context(), { limit: 20 });
    const comment = listed.items[0];
    expect(comment).toBeDefined();

    const reply = await adapter.comments.reply(context("reply-1"), {
      platformCommentId: "mock-comment-1",
      text: "Die Quelle ist im Begleittext verlinkt.",
    });
    const hidden = await adapter.comments.moderate(
      context("hide-1"),
      "mock-comment-1",
      "HIDE",
    );

    expect(reply.providerState).toBe("PUBLISHED");
    expect(hidden).toMatchObject({ providerState: "HIDDEN", reversible: true });
  });

  it("deduplicates comment mutations by idempotency key", async () => {
    const adapter = new MockPlatformAdapter({ now: () => now });

    const first = await adapter.comments.reply(context("same-reply"), {
      platformCommentId: "mock-comment-1",
      text: "Eine Antwort",
    });
    const second = await adapter.comments.reply(context("same-reply"), {
      platformCommentId: "mock-comment-1",
      text: "Eine abweichende Wiederholung",
    });
    const comments = await adapter.comments.list(context(), { limit: 20 });

    expect(second).toEqual(first);
    expect(comments.items).toHaveLength(2);
  });

  it("mirrors seeded database comments only with the explicit demo option", async () => {
    const strictAdapter = new MockPlatformAdapter({ now: () => now });
    await expect(
      strictAdapter.comments.moderate(
        context("strict-hide"),
        "seeded-comment-42",
        "HIDE",
      ),
    ).rejects.toMatchObject({ providerCode: "MOCK_NOT_FOUND" });

    const demoAdapter = new MockPlatformAdapter({
      now: () => now,
      allowUnknownCommentMutations: true,
    });
    await expect(
      demoAdapter.comments.moderate(
        context("demo-hide"),
        "seeded-comment-42",
        "HIDE",
      ),
    ).resolves.toMatchObject({ providerState: "HIDDEN", reversible: true });
  });
});
