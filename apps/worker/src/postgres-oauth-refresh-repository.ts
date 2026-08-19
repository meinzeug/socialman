import { randomUUID } from "node:crypto";

import type { Pool, PoolClient, QueryResultRow } from "pg";

import type { TokenEnvelope } from "@social-man/oauth-core";

import type {
  OAuthRefreshLease,
  OAuthRefreshRepository,
} from "./oauth-refresh-processor.js";

interface RefreshRow extends QueryResultRow {
  readonly credentialId: string;
  readonly workspaceId: string;
  readonly accountId: string;
  readonly providerAccountId: string;
  readonly platformSlug: string;
  readonly attemptNumber: number;
  readonly accessTokenCiphertext: Buffer;
  readonly accessTokenNonce: Buffer;
  readonly accessTokenTag: Buffer;
  readonly refreshTokenCiphertext: Buffer;
  readonly refreshTokenNonce: Buffer;
  readonly refreshTokenTag: Buffer;
  readonly wrappedDataKey: Buffer;
  readonly keyVersion: string;
  readonly tokenType: string | null;
  readonly grantedScopes: string[];
  readonly accessExpiresAt: Date | null;
  readonly refreshExpiresAt: Date | null;
}

interface ExpiryWarningRow extends QueryResultRow {
  readonly id: string;
  readonly workspaceId: string;
  readonly accountId: string;
  readonly type: string;
}

function envelope(row: RefreshRow): TokenEnvelope {
  return {
    accessToken: {
      ciphertext: new Uint8Array(row.accessTokenCiphertext),
      nonce: new Uint8Array(row.accessTokenNonce),
      tag: new Uint8Array(row.accessTokenTag),
    },
    refreshToken: {
      ciphertext: new Uint8Array(row.refreshTokenCiphertext),
      nonce: new Uint8Array(row.refreshTokenNonce),
      tag: new Uint8Array(row.refreshTokenTag),
    },
    wrappedDataKey: new Uint8Array(row.wrappedDataKey),
    keyVersion: row.keyVersion,
  };
}

function lease(row: RefreshRow): OAuthRefreshLease {
  return {
    credentialId: row.credentialId,
    workspaceId: row.workspaceId,
    accountId: row.accountId,
    providerAccountId: row.providerAccountId,
    platformSlug: row.platformSlug,
    attemptNumber: row.attemptNumber,
    envelope: envelope(row),
    tokenType: row.tokenType,
    grantedScopes: row.grantedScopes,
    accessExpiresAt: row.accessExpiresAt,
    refreshExpiresAt: row.refreshExpiresAt,
  };
}

async function rollback(client: PoolClient): Promise<void> {
  try {
    await client.query("ROLLBACK");
  } catch {
    // Preserve the original database error.
  }
}

export class PostgresOAuthRefreshRepository implements OAuthRefreshRepository {
  public constructor(private readonly database: Pool) {}

  public async createExpiryWarnings(
    refreshTokenWarningMs: number,
    accessTokenWarningMs: number,
  ): Promise<number> {
    const client = await this.database.connect();
    try {
      await client.query("BEGIN");
      const inserted = await client.query<ExpiryWarningRow>(
        `
          WITH candidates AS (
            SELECT credential."id", credential."workspaceId", account."id" AS "accountId",
              account."displayName", platform."displayName" AS "platformName",
              credential."refreshExpiresAt" AS "expiry",
              'ACCOUNT_REFRESH_TOKEN_EXPIRING'::text AS "type",
              'refresh'::text AS "tokenKind"
            FROM "oauth_credentials" credential
            INNER JOIN "social_accounts" account
              ON account."id" = credential."socialAccountId"
            INNER JOIN "platforms" platform ON platform."id" = account."platformId"
            WHERE credential."revokedAt" IS NULL
              AND credential."refreshTokenCiphertext" IS NOT NULL
              AND credential."refreshExpiresAt" IS NOT NULL
              AND credential."refreshExpiresAt" <= NOW() + ($1::bigint * INTERVAL '1 millisecond')
              AND account."status" IN ('ACTIVE', 'DEGRADED')
            UNION ALL
            SELECT credential."id", credential."workspaceId", account."id" AS "accountId",
              account."displayName", platform."displayName" AS "platformName",
              credential."accessExpiresAt" AS "expiry",
              'ACCOUNT_ACCESS_TOKEN_EXPIRING'::text AS "type",
              'access'::text AS "tokenKind"
            FROM "oauth_credentials" credential
            INNER JOIN "social_accounts" account
              ON account."id" = credential."socialAccountId"
            INNER JOIN "platforms" platform ON platform."id" = account."platformId"
            WHERE credential."revokedAt" IS NULL
              AND credential."refreshTokenCiphertext" IS NULL
              AND credential."accessExpiresAt" IS NOT NULL
              AND credential."accessExpiresAt" <= NOW() + ($2::bigint * INTERVAL '1 millisecond')
              AND account."status" IN ('ACTIVE', 'DEGRADED')
          )
          INSERT INTO "notifications" (
            "id", "workspaceId", "severity", "status", "type", "title",
            "message", "actionUrl", "resourceType", "resourceId", "dedupeKey"
          )
          SELECT gen_random_uuid(), candidate."workspaceId",
            CASE WHEN candidate."expiry" <= NOW()
              THEN 'ERROR'::"NotificationSeverity"
              ELSE 'WARNING'::"NotificationSeverity" END,
            'UNREAD', candidate."type",
            CASE WHEN candidate."expiry" <= NOW()
              THEN 'Plattform-Token ist abgelaufen'
              ELSE 'Plattform-Token läuft bald ab' END,
            candidate."platformName" || ' · ' || candidate."displayName" ||
              CASE WHEN candidate."expiry" <= NOW()
                THEN ' muss neu autorisiert werden.'
                ELSE ' läuft am ' || to_char(candidate."expiry" AT TIME ZONE 'UTC',
                  'YYYY-MM-DD HH24:MI "UTC"') || ' ab.' END,
            '/accounts', 'social_account', candidate."accountId"::text,
            'oauth-expiry:' || candidate."id"::text || ':' || candidate."tokenKind" || ':' ||
              extract(epoch FROM candidate."expiry")::bigint::text
          FROM candidates candidate
          ON CONFLICT ("workspaceId", "dedupeKey") DO NOTHING
          RETURNING "id"::text AS "id", "workspaceId"::text AS "workspaceId",
            "resourceId" AS "accountId", "type"
        `,
        [refreshTokenWarningMs, accessTokenWarningMs],
      );
      for (const warning of inserted.rows) {
        await client.query(
          `
            INSERT INTO "audit_logs" (
              "id", "workspaceId", "actorType", "action", "resourceType",
              "resourceId", "correlationId", "reason", "metadata"
            ) VALUES ($1::uuid, $2::uuid, 'SYSTEM', 'account.token_expiry_warning',
              'social_account', $3, $4, 'Proactive OAuth expiry warning', $5::jsonb)
          `,
          [
            randomUUID(),
            warning.workspaceId,
            warning.accountId,
            `oauth-expiry-warning:${warning.id}`,
            JSON.stringify({ notificationType: warning.type }),
          ],
        );
      }
      await client.query("COMMIT");
      return inserted.rowCount ?? 0;
    } catch (error) {
      await rollback(client);
      throw error;
    } finally {
      client.release();
    }
  }

  public async claimDue(
    workerId: string,
    limit: number,
    staleAfterMs: number,
    refreshBeforeMs: number,
  ): Promise<readonly OAuthRefreshLease[]> {
    const result = await this.database.query<RefreshRow>(
      `
        WITH candidates AS (
          SELECT credential."id"
          FROM "oauth_credentials" credential
          INNER JOIN "social_accounts" account
            ON account."id" = credential."socialAccountId"
          INNER JOIN "platforms" platform ON platform."id" = account."platformId"
          WHERE credential."revokedAt" IS NULL
            AND credential."refreshTokenCiphertext" IS NOT NULL
            AND credential."refreshTokenNonce" IS NOT NULL
            AND credential."refreshTokenTag" IS NOT NULL
            AND credential."accessExpiresAt" IS NOT NULL
            AND credential."accessExpiresAt" <= NOW() + ($4 * INTERVAL '1 millisecond')
            AND (credential."refreshNextAttemptAt" IS NULL OR credential."refreshNextAttemptAt" <= NOW())
            AND (credential."refreshClaimedAt" IS NULL
              OR credential."refreshClaimedAt" < NOW() - ($3 * INTERVAL '1 millisecond'))
            AND account."status" IN ('ACTIVE', 'DEGRADED')
            AND platform."enabled"
          ORDER BY credential."accessExpiresAt" ASC, credential."id" ASC
          LIMIT $2
          FOR UPDATE OF credential SKIP LOCKED
        ), claimed AS (
          UPDATE "oauth_credentials" credential
          SET "refreshClaimedAt" = NOW(), "refreshClaimedBy" = $1,
            "refreshAttemptCount" = credential."refreshAttemptCount" + 1,
            "updatedAt" = NOW()
          FROM candidates
          WHERE credential."id" = candidates."id"
          RETURNING credential.*
        )
        SELECT claimed."id"::text AS "credentialId",
          claimed."workspaceId"::text AS "workspaceId",
          account."id"::text AS "accountId", account."providerAccountId",
          platform."slug" AS "platformSlug",
          claimed."refreshAttemptCount" AS "attemptNumber",
          claimed."accessTokenCiphertext", claimed."accessTokenNonce",
          claimed."accessTokenTag", claimed."refreshTokenCiphertext",
          claimed."refreshTokenNonce", claimed."refreshTokenTag",
          claimed."wrappedDataKey", claimed."keyVersion", claimed."tokenType",
          account."grantedScopes", claimed."accessExpiresAt", claimed."refreshExpiresAt"
        FROM claimed
        INNER JOIN "social_accounts" account ON account."id" = claimed."socialAccountId"
        INNER JOIN "platforms" platform ON platform."id" = account."platformId"
        ORDER BY claimed."accessExpiresAt" ASC, claimed."id" ASC
      `,
      [workerId, limit, staleAfterMs, refreshBeforeMs],
    );
    return result.rows.map(lease);
  }

  public async completeSuccess(
    input: Parameters<OAuthRefreshRepository["completeSuccess"]>[0],
  ): Promise<boolean> {
    const refresh = input.envelope.refreshToken;
    if (refresh === null) {
      throw new Error("Refreshed OAuth envelope requires a refresh token");
    }
    const client = await this.database.connect();
    try {
      await client.query("BEGIN");
      const updated = await client.query(
        `
          UPDATE "oauth_credentials" SET
            "accessTokenCiphertext" = $3, "accessTokenNonce" = $4,
            "accessTokenTag" = $5, "refreshTokenCiphertext" = $6,
            "refreshTokenNonce" = $7, "refreshTokenTag" = $8,
            "wrappedDataKey" = $9, "keyVersion" = $10, "tokenType" = $11,
            "accessExpiresAt" = $12, "refreshExpiresAt" = $13,
            "rotatedAt" = NOW(), "refreshClaimedAt" = NULL,
            "refreshClaimedBy" = NULL, "refreshAttemptCount" = 0,
            "refreshNextAttemptAt" = NULL, "refreshLastError" = NULL,
            "updatedAt" = NOW()
          WHERE "id" = $1::uuid AND "refreshClaimedBy" = $2
        `,
        [
          input.lease.credentialId,
          input.workerId,
          Buffer.from(input.envelope.accessToken.ciphertext),
          Buffer.from(input.envelope.accessToken.nonce),
          Buffer.from(input.envelope.accessToken.tag),
          Buffer.from(refresh.ciphertext),
          Buffer.from(refresh.nonce),
          Buffer.from(refresh.tag),
          Buffer.from(input.envelope.wrappedDataKey),
          input.envelope.keyVersion,
          input.tokens.tokenType,
          input.tokens.accessExpiresAt,
          input.tokens.refreshExpiresAt,
        ],
      );
      if (updated.rowCount !== 1) {
        await client.query("ROLLBACK");
        return false;
      }
      await client.query(
        `
          UPDATE "social_accounts" SET "status" = 'ACTIVE',
            "grantedScopes" = $2::text[], "tokenStatusReason" = NULL,
            "updatedAt" = NOW()
          WHERE "id" = $1::uuid
        `,
        [input.lease.accountId, input.tokens.grantedScopes],
      );
      await client.query(
        `
          INSERT INTO "audit_logs" (
            "id", "workspaceId", "actorType", "action", "resourceType",
            "resourceId", "correlationId", "reason", "metadata"
          ) VALUES ($1::uuid, $2::uuid, 'SYSTEM', 'account.token_refreshed',
            'social_account', $3::uuid, $4, 'OAuth token refreshed', $5::jsonb)
        `,
        [
          randomUUID(),
          input.lease.workspaceId,
          input.lease.accountId,
          input.correlationId,
          JSON.stringify({
            platform: input.lease.platformSlug,
            refreshTokenRotated: input.refreshTokenRotated,
          }),
        ],
      );
      await client.query(
        `
          INSERT INTO "outbox_events" (
            "id", "workspaceId", "name", "schemaVersion", "aggregateType",
            "aggregateId", "correlationId", "payload"
          ) VALUES ($1::uuid, $2::uuid, 'account.token_refreshed', 1,
            'social_account', $3::uuid, $4, $5::jsonb)
        `,
        [
          randomUUID(),
          input.lease.workspaceId,
          input.lease.accountId,
          input.correlationId,
          JSON.stringify({ accountId: input.lease.accountId }),
        ],
      );
      await client.query("COMMIT");
      return true;
    } catch (error) {
      await rollback(client);
      throw error;
    } finally {
      client.release();
    }
  }

  public async completeFailure(
    input: Parameters<OAuthRefreshRepository["completeFailure"]>[0],
  ): Promise<boolean> {
    const client = await this.database.connect();
    try {
      await client.query("BEGIN");
      const updated = await client.query(
        `
          UPDATE "oauth_credentials" SET "refreshClaimedAt" = NULL,
            "refreshClaimedBy" = NULL, "refreshNextAttemptAt" = $3,
            "refreshLastError" = $4, "updatedAt" = NOW()
          WHERE "id" = $1::uuid AND "refreshClaimedBy" = $2
        `,
        [
          input.lease.credentialId,
          input.workerId,
          input.nextAttemptAt,
          input.safeReason.slice(0, 160),
        ],
      );
      if (updated.rowCount !== 1) {
        await client.query("ROLLBACK");
        return false;
      }
      await client.query(
        `
          UPDATE "social_accounts" SET "status" = $2::"AccountStatus",
            "tokenStatusReason" = $3, "updatedAt" = NOW()
          WHERE "id" = $1::uuid
        `,
        [
          input.lease.accountId,
          input.reauthorizationRequired
            ? "REAUTHORIZATION_REQUIRED"
            : "DEGRADED",
          input.safeReason,
        ],
      );
      if (input.reauthorizationRequired) {
        await client.query(
          `
            INSERT INTO "notifications" (
              "id", "workspaceId", "severity", "status", "type", "title",
              "message", "actionUrl", "resourceType", "resourceId"
            ) VALUES ($1::uuid, $2::uuid, 'ERROR', 'UNREAD',
              'ACCOUNT_REAUTHORIZATION_REQUIRED', 'Account neu autorisieren',
              $3, '/accounts', 'social_account', $4::uuid)
          `,
          [
            randomUUID(),
            input.lease.workspaceId,
            `${input.lease.platformSlug} muss neu autorisiert werden.`,
            input.lease.accountId,
          ],
        );
      }
      await client.query(
        `
          INSERT INTO "audit_logs" (
            "id", "workspaceId", "actorType", "action", "resourceType",
            "resourceId", "correlationId", "reason", "metadata"
          ) VALUES ($1::uuid, $2::uuid, 'SYSTEM', 'account.token_refresh_failed',
            'social_account', $3::uuid, $4, $5, $6::jsonb)
        `,
        [
          randomUUID(),
          input.lease.workspaceId,
          input.lease.accountId,
          input.correlationId,
          input.safeReason,
          JSON.stringify({
            attemptNumber: input.lease.attemptNumber,
            reauthorizationRequired: input.reauthorizationRequired,
          }),
        ],
      );
      await client.query("COMMIT");
      return true;
    } catch (error) {
      await rollback(client);
      throw error;
    } finally {
      client.release();
    }
  }
}
