import { describe, expect, it } from "vitest";

import { domainEventEnvelopeSchema } from "./events.js";

describe("domainEventEnvelopeSchema", () => {
  it("accepts a versioned tenant event", () => {
    const result = domainEventEnvelopeSchema.safeParse({
      id: "00000000-0000-4000-8000-000000000001",
      name: "content.created",
      schemaVersion: 1,
      occurredAt: "2026-08-15T12:00:00.000Z",
      workspaceId: "00000000-0000-4000-8000-000000000002",
      correlationId: "correlation-1",
      payload: { contentId: "content-1" },
    });

    expect(result.success).toBe(true);
  });

  it("rejects unknown event names and non-positive schema versions", () => {
    const result = domainEventEnvelopeSchema.safeParse({
      id: "00000000-0000-4000-8000-000000000001",
      name: "platform.did_something_unversioned",
      schemaVersion: 0,
      occurredAt: "2026-08-15T12:00:00.000Z",
      workspaceId: "00000000-0000-4000-8000-000000000002",
      correlationId: "correlation-1",
      payload: {},
    });

    expect(result.success).toBe(false);
  });
});
