import { describe, expect, it, vi } from "vitest";

import { BullMqOutboxPublisher } from "./bullmq-outbox-publisher.js";

describe("BullMqOutboxPublisher", () => {
  it("publishes only an outbox ID with a stable BullMQ job ID", async () => {
    const add = vi.fn(() => Promise.resolve());
    const publisher = new BullMqOutboxPublisher({
      add,
      close: () => Promise.resolve(),
    });
    const eventId = "00000000-0000-4000-8000-000000000001";

    await publisher.publish({
      id: eventId,
      name: "publish.requested",
      attemptCount: 1,
    });

    expect(add).toHaveBeenCalledWith(
      "publish.requested",
      { outboxEventId: eventId },
      expect.objectContaining({ attempts: 1, jobId: eventId }),
    );
    expect(JSON.stringify(add.mock.calls)).not.toContain("payload");
  });

  it("rejects a malformed event ID before touching Redis", async () => {
    const add = vi.fn(() => Promise.resolve());
    const publisher = new BullMqOutboxPublisher({
      add,
      close: () => Promise.resolve(),
    });

    await expect(
      publisher.publish({
        id: "not-a-uuid",
        name: "content.created",
        attemptCount: 1,
      }),
    ).rejects.toThrow();
    expect(add).not.toHaveBeenCalled();
  });

  it("rejects an unknown event name before touching Redis", async () => {
    const add = vi.fn(() => Promise.resolve());
    const publisher = new BullMqOutboxPublisher({
      add,
      close: () => Promise.resolve(),
    });

    await expect(
      publisher.publish({
        id: "00000000-0000-4000-8000-000000000001",
        name: "unknown.execute",
        attemptCount: 1,
      }),
    ).rejects.toThrow();
    expect(add).not.toHaveBeenCalled();
  });
});
