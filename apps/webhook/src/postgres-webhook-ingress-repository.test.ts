import type { Pool } from "pg";
import { describe, expect, it, vi } from "vitest";

import {
  LocalKeyEncryptionKeyProvider,
  TransientSecretVault,
} from "@social-man/oauth-core";

import { PostgresWebhookIngressRepository } from "./postgres-webhook-ingress-repository.js";

const workspaceId = "80e33247-6d86-443f-b8c5-06358af9700f";
const event = {
  verified: true,
  providerAccountId: "page-1",
  providerEventId: "comment-1",
  providerOccurredAt: "2026-08-18T12:00:00.000Z",
  eventType: "page.feed",
  deduplicationMaterial: "a".repeat(64),
  payload: {
    object: "page",
    value: { item: "comment", message: "personal content" },
  },
  rejectionReason: null,
} as const;

function repository(inserted: boolean) {
  const query = vi.fn().mockImplementation((sql: string) => {
    if (sql.includes('FROM "social_accounts"')) {
      return Promise.resolve({
        rowCount: 1,
        rows: [
          {
            id: "9b7039c2-93c2-4980-bae5-0c65f803498e",
            workspaceId,
            platformId: "f7229de1-e2b7-44e9-b80c-970c12bd2544",
            providerAccountId: "page-1",
          },
        ],
      });
    }
    if (sql.includes('INSERT INTO "webhook_events"')) {
      return Promise.resolve({ rowCount: inserted ? 1 : 0, rows: [] });
    }
    return Promise.resolve({ rowCount: 1, rows: [] });
  });
  const release = vi.fn();
  const database = {
    connect: vi.fn().mockResolvedValue({ query, release }),
    query: vi.fn().mockResolvedValue({ rowCount: 1, rows: [] }),
  } as unknown as Pool;
  const vault = new TransientSecretVault(
    new LocalKeyEncryptionKeyProvider(Buffer.alloc(32, 7).toString("base64")),
  );
  return {
    subject: new PostgresWebhookIngressRepository(database, vault),
    query,
    release,
  };
}

describe("PostgresWebhookIngressRepository", () => {
  it("encrypts verified payloads and wakes comment reconciliation", async () => {
    const { subject, query, release } = repository(true);

    await expect(
      subject.ingest("facebook", [event], Buffer.from("raw body"), new Date()),
    ).resolves.toEqual({
      matchedAccounts: 1,
      storedEvents: 1,
      duplicateEvents: 0,
    });

    const webhookInsert = query.mock.calls.find(([sql]) =>
      String(sql).includes('INSERT INTO "webhook_events"'),
    );
    expect(webhookInsert).toBeDefined();
    expect(String(webhookInsert?.[0])).toContain('"rawPayload"');
    expect(String(webhookInsert?.[0])).toContain("NULL");
    const parameters = webhookInsert?.[1] as readonly unknown[];
    expect(parameters.some((value) => value === "personal content")).toBe(
      false,
    );
    expect(parameters[10]).toBeInstanceOf(Buffer);
    expect(
      query.mock.calls.some(([sql]) =>
        String(sql).includes('INSERT INTO "sync_cursors"'),
      ),
    ).toBe(true);
    expect(
      query.mock.calls.some(([sql]) =>
        String(sql).includes("'webhook.received'"),
      ),
    ).toBe(true);
    expect(release).toHaveBeenCalledOnce();
  });

  it("deduplicates before scheduling work or emitting an outbox event", async () => {
    const { subject, query } = repository(false);

    await expect(
      subject.ingest("facebook", [event], Buffer.from("raw body"), new Date()),
    ).resolves.toEqual({
      matchedAccounts: 1,
      storedEvents: 0,
      duplicateEvents: 1,
    });
    expect(
      query.mock.calls.some(([sql]) =>
        String(sql).includes('INSERT INTO "sync_cursors"'),
      ),
    ).toBe(false);
    expect(
      query.mock.calls.some(([sql]) =>
        String(sql).includes('INSERT INTO "outbox_events"'),
      ),
    ).toBe(false);
  });

  it("does not spend comment quota for unrelated Page feed changes", async () => {
    const { subject, query } = repository(true);

    await subject.ingest(
      "facebook",
      [{ ...event, payload: { object: "page", value: { item: "post" } } }],
      Buffer.from("raw body"),
      new Date(),
    );

    expect(
      query.mock.calls.some(([sql]) =>
        String(sql).includes('INSERT INTO "sync_cursors"'),
      ),
    ).toBe(false);
  });

  it("rejects unverified input before opening a transaction", async () => {
    const { subject, query } = repository(true);

    await expect(
      subject.ingest(
        "facebook",
        [{ ...event, verified: false }],
        Buffer.from("raw body"),
        new Date(),
      ),
    ).rejects.toThrow("Only verified");
    expect(query).not.toHaveBeenCalled();
  });
});
