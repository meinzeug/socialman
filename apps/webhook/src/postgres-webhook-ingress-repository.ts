import { createHash, randomUUID } from "node:crypto";

import type { Pool, PoolClient, QueryResultRow } from "pg";

import type { TransientSecretVault } from "@social-man/oauth-core";
import type { VerifiedWebhookEvent } from "@social-man/platform-core";

import type { WebhookIngressRepository, WebhookIngressResult } from "./app.js";

interface AccountRow extends QueryResultRow {
  readonly id: string;
  readonly workspaceId: string;
  readonly platformId: string;
  readonly providerAccountId: string;
}

async function rollback(client: PoolClient): Promise<void> {
  try {
    await client.query("ROLLBACK");
  } catch {
    // Preserve the original database error.
  }
}

function providerDate(value: string | null): Date | null {
  if (value === null) return null;
  const parsed = new Date(value);
  if (!Number.isFinite(parsed.getTime())) {
    throw new Error("Verified webhook event contains an invalid timestamp");
  }
  return parsed;
}

function wakesCommentSync(event: VerifiedWebhookEvent): boolean {
  if (
    event.eventType === "instagram.comments" ||
    event.eventType === "instagram.live_comments"
  ) {
    return true;
  }
  if (event.eventType !== "page.feed" || event.payload === null) return false;
  const value = event.payload["value"];
  return (
    typeof value === "object" &&
    value !== null &&
    "item" in value &&
    value.item === "comment"
  );
}

export class PostgresWebhookIngressRepository implements WebhookIngressRepository {
  public constructor(
    private readonly database: Pool,
    private readonly payloadVault: TransientSecretVault,
  ) {}

  public async ready(): Promise<void> {
    await this.database.query("SELECT 1");
  }

  public async ingest(
    platform: "facebook" | "instagram",
    events: readonly VerifiedWebhookEvent[],
    rawBody: Uint8Array,
    receivedAt: Date,
  ): Promise<WebhookIngressResult> {
    if (events.some((event) => !event.verified || event.payload === null)) {
      throw new Error("Only verified webhook events may be persisted");
    }
    const providerAccountIds = [
      ...new Set(events.map((event) => event.providerAccountId)),
    ];
    if (providerAccountIds.length === 0) {
      return { matchedAccounts: 0, storedEvents: 0, duplicateEvents: 0 };
    }
    const client = await this.database.connect();
    try {
      await client.query("BEGIN");
      const accountResult = await client.query<AccountRow>(
        `
          SELECT account."id"::text AS "id", account."workspaceId"::text AS "workspaceId",
            account."platformId"::text AS "platformId", account."providerAccountId"
          FROM "social_accounts" account
          INNER JOIN "platforms" platform ON platform."id" = account."platformId"
          WHERE platform."slug" = $1
            AND account."providerAccountId" = ANY($2::text[])
            AND account."status" IN ('ACTIVE', 'DEGRADED')
          FOR SHARE OF account
        `,
        [platform, providerAccountIds],
      );
      const accounts = new Map<string, AccountRow[]>();
      for (const account of accountResult.rows) {
        const existing = accounts.get(account.providerAccountId) ?? [];
        existing.push(account);
        accounts.set(account.providerAccountId, existing);
      }

      const bodySha256 = createHash("sha256").update(rawBody).digest("hex");
      let storedEvents = 0;
      let attemptedEvents = 0;
      for (const event of events) {
        for (const account of accounts.get(event.providerAccountId) ?? []) {
          attemptedEvents += 1;
          const eventId = randomUUID();
          const encrypted = await this.payloadVault.encrypt(
            JSON.stringify(event.payload),
            `webhook-event:${account.workspaceId}:${eventId}`,
          );
          const inserted = await client.query(
            `
              INSERT INTO "webhook_events" (
                "id", "workspaceId", "platformId", "socialAccountId",
                "providerEventId", "eventType", "deduplicationKey", "bodySha256",
                "signatureVersion", "signatureVerified", "providerOccurredAt", "receivedAt",
                "processingStatus", "rawPayload", "rawPayloadCiphertext", "rawPayloadNonce",
                "rawPayloadTag", "rawPayloadKeyVersion", "processedAt"
              ) VALUES (
                $1::uuid, $2::uuid, $3::uuid, $4::uuid,
                $5, $6, $7, $8,
                'sha256', true, $9, $10,
                'PROCESSED', NULL, $11, $12,
                $13, $14, NOW()
              )
              ON CONFLICT ("workspaceId", "socialAccountId", "deduplicationKey")
              DO NOTHING
              RETURNING "id"
            `,
            [
              eventId,
              account.workspaceId,
              account.platformId,
              account.id,
              event.providerEventId,
              event.eventType,
              event.deduplicationMaterial,
              bodySha256,
              providerDate(event.providerOccurredAt),
              receivedAt,
              Buffer.from(encrypted.ciphertext),
              Buffer.from(encrypted.nonce),
              Buffer.from(encrypted.tag),
              encrypted.keyVersion,
            ],
          );
          if (inserted.rowCount !== 1) continue;
          storedEvents += 1;

          if (wakesCommentSync(event)) {
            await client.query(
              `
                INSERT INTO "sync_cursors" (
                  "id", "workspaceId", "socialAccountId", "resource", "nextSyncAt",
                  "lastFullSyncedAt", "createdAt", "updatedAt"
                ) VALUES ($1::uuid, $2::uuid, $3::uuid, 'comments', NOW(), NULL, NOW(), NOW())
                ON CONFLICT ("socialAccountId", "resource") DO UPDATE SET
                  "cursor" = NULL, "highWaterAt" = NULL, "lastFullSyncedAt" = NULL,
                  "nextSyncAt" = NOW(), "cycleStartedAt" = NULL,
                  "syncClaimedAt" = NULL, "syncClaimedBy" = NULL,
                  "stateVersion" = "sync_cursors"."stateVersion" + 1,
                  "updatedAt" = NOW()
              `,
              [randomUUID(), account.workspaceId, account.id],
            );
          }
          await client.query(
            `
              INSERT INTO "outbox_events" (
                "id", "workspaceId", "name", "schemaVersion", "aggregateType",
                "aggregateId", "correlationId", "payload", "createdAt"
              ) VALUES (
                $1::uuid, $2::uuid, 'webhook.received', 1, 'webhook_event',
                $3::uuid, $4, $5::jsonb, NOW()
              )
            `,
            [
              randomUUID(),
              account.workspaceId,
              eventId,
              `webhook:${eventId}`,
              JSON.stringify({
                webhookEventId: eventId,
                socialAccountId: account.id,
                platform,
                eventType: event.eventType,
              }),
            ],
          );
        }
      }
      await client.query("COMMIT");
      return {
        matchedAccounts: accountResult.rowCount ?? 0,
        storedEvents,
        duplicateEvents: attemptedEvents - storedEvents,
      };
    } catch (error) {
      await rollback(client);
      throw error;
    } finally {
      client.release();
    }
  }
}
