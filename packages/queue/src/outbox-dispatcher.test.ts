import { describe, expect, it } from "vitest";

import {
  type ClaimedOutboxEvent,
  OutboxDispatcher,
  type OutboxRepository,
} from "./outbox-dispatcher.js";

class FakeRepository implements OutboxRepository {
  public readonly published: string[] = [];
  public readonly failed: string[] = [];

  public constructor(private readonly events: readonly ClaimedOutboxEvent[]) {}

  public claimBatch(): Promise<readonly ClaimedOutboxEvent[]> {
    return Promise.resolve(this.events);
  }

  public markPublished(eventId: string): Promise<void> {
    this.published.push(eventId);
    return Promise.resolve();
  }

  public markFailed(eventId: string): Promise<void> {
    this.failed.push(eventId);
    return Promise.resolve();
  }

  public markDeadLetter(eventId: string): Promise<void> {
    this.failed.push(`dead:${eventId}`);
    return Promise.resolve();
  }
}

describe("OutboxDispatcher", () => {
  it("marks each publication result without losing the remaining batch", async () => {
    const repository = new FakeRepository([
      { id: "event-1", name: "content.created", attemptCount: 1 },
      { id: "event-2", name: "publish.requested", attemptCount: 1 },
    ]);
    const dispatcher = new OutboxDispatcher({
      repository,
      publisher: {
        publish: (event) =>
          event.id === "event-2"
            ? Promise.reject(new Error("redis://secret"))
            : Promise.resolve(),
      },
      workerId: "worker-1",
      batchSize: 50,
      claimTtlMs: 30_000,
      maxAttempts: 10,
      now: () => new Date("2026-08-17T12:00:00Z"),
    });

    const result = await dispatcher.dispatchOnce(new AbortController().signal);

    expect(result).toEqual({
      claimed: 2,
      published: 1,
      failed: 1,
      deadLettered: 0,
    });
    expect(repository.published).toEqual(["event-1"]);
    expect(repository.failed).toEqual(["event-2"]);
  });

  it("does not claim work after cancellation", async () => {
    const repository = new FakeRepository([]);
    const dispatcher = new OutboxDispatcher({
      repository,
      publisher: { publish: () => Promise.resolve() },
      workerId: "worker-1",
      batchSize: 50,
      claimTtlMs: 30_000,
      maxAttempts: 10,
    });
    const controller = new AbortController();
    controller.abort();

    await expect(dispatcher.dispatchOnce(controller.signal)).resolves.toEqual({
      claimed: 0,
      published: 0,
      failed: 0,
      deadLettered: 0,
    });
  });

  it("moves exhausted publications to the dead-letter state", async () => {
    const repository = new FakeRepository([
      { id: "event-10", name: "publish.requested", attemptCount: 10 },
    ]);
    const dispatcher = new OutboxDispatcher({
      repository,
      publisher: { publish: () => Promise.reject(new Error("unavailable")) },
      workerId: "worker-1",
      batchSize: 50,
      claimTtlMs: 30_000,
      maxAttempts: 10,
    });

    const result = await dispatcher.dispatchOnce(new AbortController().signal);

    expect(result.deadLettered).toBe(1);
    expect(repository.failed).toEqual(["dead:event-10"]);
  });
});
