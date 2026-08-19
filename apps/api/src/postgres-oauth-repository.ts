import { randomUUID } from "node:crypto";

import type { Pool, PoolClient, QueryResultRow } from "pg";

import type {
  OAuthRepository,
  OAuthStateRecord,
  StoredOAuthCredential,
} from "@social-man/oauth-core";
import { DomainError } from "@social-man/shared";

interface StateRow extends QueryResultRow {
  readonly id: string;
  readonly workspaceId: string;
  readonly userId: string;
  readonly brandId: string;
  readonly platformSlug: string;
  readonly redirectUri: string;
  readonly codeVerifierCiphertext: Buffer;
  readonly codeVerifierNonce: Buffer;
  readonly codeVerifierTag: Buffer;
  readonly codeVerifierKeyVersion: string;
  readonly expiresAt: Date;
}

interface CredentialRow extends QueryResultRow {
  readonly accountId: string;
  readonly platformSlug: string;
  readonly providerAccountId: string;
  readonly accessTokenCiphertext: Buffer;
  readonly accessTokenNonce: Buffer;
  readonly accessTokenTag: Buffer;
  readonly refreshTokenCiphertext: Buffer | null;
  readonly refreshTokenNonce: Buffer | null;
  readonly refreshTokenTag: Buffer | null;
  readonly wrappedDataKey: Buffer;
  readonly keyVersion: string;
}

async function rollback(client: PoolClient): Promise<void> {
  try {
    await client.query("ROLLBACK");
  } catch {
    // Preserve the original database error.
  }
}

function stateRecord(row: StateRow): OAuthStateRecord {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    userId: row.userId,
    brandId: row.brandId,
    platformSlug: row.platformSlug,
    redirectUri: row.redirectUri,
    codeVerifier: {
      ciphertext: new Uint8Array(row.codeVerifierCiphertext),
      nonce: new Uint8Array(row.codeVerifierNonce),
      tag: new Uint8Array(row.codeVerifierTag),
      keyVersion: row.codeVerifierKeyVersion,
    },
    expiresAt: row.expiresAt,
  };
}

function credentialRecord(
  row: CredentialRow,
  workspaceId: string,
): StoredOAuthCredential {
  const hasRefresh = row.refreshTokenCiphertext !== null;
  if (
    hasRefresh !== (row.refreshTokenNonce !== null) ||
    hasRefresh !== (row.refreshTokenTag !== null)
  ) {
    throw new Error("Stored OAuth credential envelope is inconsistent");
  }
  return {
    accountId: row.accountId,
    workspaceId,
    platformSlug: row.platformSlug,
    providerAccountId: row.providerAccountId,
    envelope: {
      accessToken: {
        ciphertext: new Uint8Array(row.accessTokenCiphertext),
        nonce: new Uint8Array(row.accessTokenNonce),
        tag: new Uint8Array(row.accessTokenTag),
      },
      refreshToken:
        row.refreshTokenCiphertext === null ||
        row.refreshTokenNonce === null ||
        row.refreshTokenTag === null
          ? null
          : {
              ciphertext: new Uint8Array(row.refreshTokenCiphertext),
              nonce: new Uint8Array(row.refreshTokenNonce),
              tag: new Uint8Array(row.refreshTokenTag),
            },
      wrappedDataKey: new Uint8Array(row.wrappedDataKey),
      keyVersion: row.keyVersion,
    },
  };
}

export class PostgresOAuthRepository implements OAuthRepository {
  public constructor(private readonly database: Pool) {}

  public async createAuthorizationState(
    input: OAuthStateRecord & { readonly stateHash: string },
  ): Promise<void> {
    await this.withContext(input.workspaceId, input.userId, async (client) => {
      await client.query(
        `
          INSERT INTO "oauth_authorization_states" (
            "id", "workspaceId", "userId", "brandId", "platformSlug", "stateHash",
            "codeVerifierCiphertext", "codeVerifierNonce", "codeVerifierTag",
            "codeVerifierKeyVersion", "redirectUri", "expiresAt"
          ) VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5, $6,
            $7, $8, $9, $10, $11, $12)
        `,
        [
          input.id,
          input.workspaceId,
          input.userId,
          input.brandId,
          input.platformSlug,
          input.stateHash,
          Buffer.from(input.codeVerifier.ciphertext),
          Buffer.from(input.codeVerifier.nonce),
          Buffer.from(input.codeVerifier.tag),
          input.codeVerifier.keyVersion,
          input.redirectUri,
          input.expiresAt,
        ],
      );
    });
  }

  public async claimAuthorizationState(input: {
    readonly stateHash: string;
    readonly stateId: string;
    readonly workspaceId: string;
    readonly userId: string;
    readonly now: Date;
  }): Promise<OAuthStateRecord | undefined> {
    return this.withContext(input.workspaceId, input.userId, async (client) => {
      const result = await client.query<StateRow>(
        `
            UPDATE "oauth_authorization_states"
            SET "claimedAt" = $5
            WHERE "id" = $1::uuid AND "workspaceId" = $2::uuid
              AND "userId" = $3::uuid AND "stateHash" = $4
              AND "expiresAt" > $5 AND "claimedAt" IS NULL AND "consumedAt" IS NULL
            RETURNING "id"::text, "workspaceId"::text, "userId"::text,
              "brandId"::text, "platformSlug", "redirectUri",
              "codeVerifierCiphertext", "codeVerifierNonce", "codeVerifierTag",
              "codeVerifierKeyVersion", "expiresAt"
          `,
        [
          input.stateId,
          input.workspaceId,
          input.userId,
          input.stateHash,
          input.now,
        ],
      );
      const row = result.rows[0];
      return row === undefined ? undefined : stateRecord(row);
    });
  }

  public async completeAuthorization(
    input: Parameters<OAuthRepository["completeAuthorization"]>[0],
  ): Promise<readonly string[]> {
    return this.withContext(input.workspaceId, null, async (client) => {
      const flow = await client.query(
        `
          SELECT 1 FROM "oauth_authorization_states"
          WHERE "id" = $1::uuid AND "claimedAt" IS NOT NULL AND "consumedAt" IS NULL
          FOR UPDATE
        `,
        [input.stateId],
      );
      if (flow.rowCount !== 1) {
        throw new DomainError(
          "AUTH_ERROR",
          "OAuth authorization is no longer active",
        );
      }
      const accountIds: string[] = [];
      for (const identity of input.identities) {
        const encrypted = input.envelopes.find(
          (item) => item.providerAccountId === identity.providerAccountId,
        );
        if (encrypted === undefined) {
          throw new Error(
            "Credential envelope is missing for discovered account",
          );
        }
        const account = await client.query<{ readonly id: string }>(
          `
            INSERT INTO "social_accounts" (
              "id", "workspaceId", "brandId", "platformId", "providerAccountId",
              "displayName", "username", "accountType", "status", "grantedScopes",
              "tokenStatusReason", "createdAt", "updatedAt"
            )
            SELECT $1::uuid, $2::uuid, $3::uuid, platform."id", $4, $5, $6, $7,
              'ACTIVE', $8::text[], NULL, NOW(), NOW()
            FROM "platforms" platform
            WHERE platform."slug" = $9 AND platform."enabled"
            ON CONFLICT ("workspaceId", "platformId", "providerAccountId")
            DO UPDATE SET "displayName" = EXCLUDED."displayName",
              "username" = EXCLUDED."username", "accountType" = EXCLUDED."accountType",
              "status" = 'ACTIVE', "grantedScopes" = EXCLUDED."grantedScopes",
              "tokenStatusReason" = NULL, "updatedAt" = NOW()
            RETURNING "id"::text
          `,
          [
            randomUUID(),
            input.workspaceId,
            input.brandId,
            identity.providerAccountId,
            identity.displayName,
            identity.username,
            identity.accountType,
            encrypted.tokens.grantedScopes,
            input.platformSlug,
          ],
        );
        const accountId = account.rows[0]?.id;
        if (accountId === undefined) {
          throw new DomainError(
            "VALIDATION_ERROR",
            "Platform integration is disabled or unavailable",
          );
        }
        accountIds.push(accountId);
        const refresh = encrypted.envelope.refreshToken;
        await client.query(
          `
            INSERT INTO "oauth_credentials" (
              "id", "workspaceId", "socialAccountId", "accessTokenCiphertext",
              "accessTokenNonce", "accessTokenTag", "refreshTokenCiphertext",
              "refreshTokenNonce", "refreshTokenTag", "wrappedDataKey", "keyVersion",
              "tokenType", "accessExpiresAt", "refreshExpiresAt", "rotatedAt",
              "revokedAt", "createdAt", "updatedAt"
            ) VALUES ($1::uuid, $2::uuid, $3::uuid, $4, $5, $6, $7, $8, $9,
              $10, $11, $12, $13, $14, NOW(), NULL, NOW(), NOW())
            ON CONFLICT ("socialAccountId") DO UPDATE SET
              "accessTokenCiphertext" = EXCLUDED."accessTokenCiphertext",
              "accessTokenNonce" = EXCLUDED."accessTokenNonce",
              "accessTokenTag" = EXCLUDED."accessTokenTag",
              "refreshTokenCiphertext" = EXCLUDED."refreshTokenCiphertext",
              "refreshTokenNonce" = EXCLUDED."refreshTokenNonce",
              "refreshTokenTag" = EXCLUDED."refreshTokenTag",
              "wrappedDataKey" = EXCLUDED."wrappedDataKey",
              "keyVersion" = EXCLUDED."keyVersion", "tokenType" = EXCLUDED."tokenType",
              "accessExpiresAt" = EXCLUDED."accessExpiresAt",
              "refreshExpiresAt" = EXCLUDED."refreshExpiresAt", "rotatedAt" = NOW(),
              "revokedAt" = NULL, "updatedAt" = NOW()
          `,
          [
            randomUUID(),
            input.workspaceId,
            accountId,
            Buffer.from(encrypted.envelope.accessToken.ciphertext),
            Buffer.from(encrypted.envelope.accessToken.nonce),
            Buffer.from(encrypted.envelope.accessToken.tag),
            refresh === null ? null : Buffer.from(refresh.ciphertext),
            refresh === null ? null : Buffer.from(refresh.nonce),
            refresh === null ? null : Buffer.from(refresh.tag),
            Buffer.from(encrypted.envelope.wrappedDataKey),
            encrypted.envelope.keyVersion,
            encrypted.tokens.tokenType,
            encrypted.tokens.accessExpiresAt,
            encrypted.tokens.refreshExpiresAt,
          ],
        );
        await client.query(
          `
            UPDATE "notifications" SET "status" = 'READ', "readAt" = NOW()
            WHERE "resourceType" = 'social_account' AND "resourceId" = $1
              AND "type" IN (
                'ACCOUNT_REFRESH_TOKEN_EXPIRING', 'ACCOUNT_ACCESS_TOKEN_EXPIRING',
                'ACCOUNT_REAUTHORIZATION_REQUIRED'
              ) AND "status" = 'UNREAD'
          `,
          [accountId],
        );
        if (identity.capabilities !== undefined) {
          await client.query(
            `DELETE FROM "account_capabilities" WHERE "socialAccountId" = $1::uuid`,
            [accountId],
          );
          for (const capability of identity.capabilities) {
            await client.query(
              `
                INSERT INTO "account_capabilities" (
                  "id", "workspaceId", "socialAccountId", "key", "status",
                  "available", "requiredScopes", "missingScopes", "restrictions",
                  "reason", "sourceUrl", "sourceVerifiedAt", "checkedAt"
                ) VALUES ($1::uuid, $2::uuid, $3::uuid, $4,
                  $5::"CapabilityStatus", $6, $7::text[], $8::text[], $9::jsonb,
                  $10, $11, $12::date, NOW())
              `,
              [
                randomUUID(),
                input.workspaceId,
                accountId,
                capability.key,
                capability.status,
                capability.available,
                capability.requiredScopes,
                capability.missingScopes,
                JSON.stringify(capability.restrictions),
                capability.reason,
                capability.sourceUrl,
                capability.sourceVerifiedAt,
              ],
            );
          }
          const syncResources = [
            ["COMMENTS_READ", "comments"],
            ["ANALYTICS_READ", "analytics"],
          ] as const;
          for (const [capabilityKey, resource] of syncResources) {
            if (
              !identity.capabilities.some(
                (capability) =>
                  capability.key === capabilityKey && capability.available,
              )
            ) {
              continue;
            }
            await client.query(
              `
                INSERT INTO "sync_cursors" (
                  "id", "workspaceId", "socialAccountId", "resource", "nextSyncAt"
                ) VALUES ($1::uuid, $2::uuid, $3::uuid, $4, NOW())
                ON CONFLICT ("socialAccountId", "resource") DO UPDATE SET
                  "nextSyncAt" = LEAST(
                    COALESCE("sync_cursors"."nextSyncAt", NOW()), NOW()
                  ),
                  "lastError" = NULL, "updatedAt" = NOW()
              `,
              [randomUUID(), input.workspaceId, accountId, resource],
            );
          }
        }
        await client.query(
          `
            INSERT INTO "audit_logs" (
              "id", "workspaceId", "actorType", "action", "resourceType", "resourceId",
              "correlationId", "reason", "metadata"
            ) VALUES ($1::uuid, $2::uuid, 'USER', 'account.connected',
              'social_account', $3::uuid, $4, $5, $6::jsonb)
          `,
          [
            randomUUID(),
            input.workspaceId,
            accountId,
            input.correlationId,
            `OAuth ${input.platformSlug} authorization completed`,
            JSON.stringify({
              platform: input.platformSlug,
              scopes: encrypted.tokens.grantedScopes,
            }),
          ],
        );
        await client.query(
          `
            INSERT INTO "outbox_events" (
              "id", "workspaceId", "name", "schemaVersion", "aggregateType",
              "aggregateId", "correlationId", "payload"
            ) VALUES ($1::uuid, $2::uuid, 'account.connected', 1,
              'social_account', $3::uuid, $4, $5::jsonb)
          `,
          [
            randomUUID(),
            input.workspaceId,
            accountId,
            input.correlationId,
            JSON.stringify({ accountId, platform: input.platformSlug }),
          ],
        );
      }
      await client.query(
        `UPDATE "oauth_authorization_states" SET "consumedAt" = NOW(), "failureReason" = NULL WHERE "id" = $1::uuid`,
        [input.stateId],
      );
      return accountIds;
    });
  }

  public async failAuthorization(
    stateId: string,
    workspaceId: string,
    safeReason: string,
  ): Promise<void> {
    await this.withContext(workspaceId, null, async (client) => {
      await client.query(
        `
          UPDATE "oauth_authorization_states"
          SET "consumedAt" = NOW(), "failureReason" = $2
          WHERE "id" = $1::uuid AND "consumedAt" IS NULL
        `,
        [stateId, safeReason.slice(0, 160)],
      );
    });
  }

  public async getCredential(
    workspaceId: string,
    accountId: string,
  ): Promise<StoredOAuthCredential | undefined> {
    return this.withContext(workspaceId, null, async (client) => {
      const result = await client.query<CredentialRow>(
        `
          SELECT account."id"::text AS "accountId", platform."slug" AS "platformSlug",
            account."providerAccountId", credential."accessTokenCiphertext",
            credential."accessTokenNonce", credential."accessTokenTag",
            credential."refreshTokenCiphertext", credential."refreshTokenNonce",
            credential."refreshTokenTag", credential."wrappedDataKey", credential."keyVersion"
          FROM "social_accounts" account
          INNER JOIN "platforms" platform ON platform."id" = account."platformId"
          INNER JOIN "oauth_credentials" credential
            ON credential."socialAccountId" = account."id"
          WHERE account."id" = $1::uuid AND credential."revokedAt" IS NULL
        `,
        [accountId],
      );
      const row = result.rows[0];
      return row === undefined ? undefined : credentialRecord(row, workspaceId);
    });
  }

  public async getCredentialByProvider(
    workspaceId: string,
    platformSlug: string,
    providerAccountId: string,
  ): Promise<StoredOAuthCredential | undefined> {
    return this.withContext(workspaceId, null, async (client) => {
      const result = await client.query<CredentialRow>(
        `
          SELECT account."id"::text AS "accountId", platform."slug" AS "platformSlug",
            account."providerAccountId", credential."accessTokenCiphertext",
            credential."accessTokenNonce", credential."accessTokenTag",
            credential."refreshTokenCiphertext", credential."refreshTokenNonce",
            credential."refreshTokenTag", credential."wrappedDataKey", credential."keyVersion"
          FROM "social_accounts" account
          INNER JOIN "platforms" platform ON platform."id" = account."platformId"
          INNER JOIN "oauth_credentials" credential
            ON credential."socialAccountId" = account."id"
          WHERE platform."slug" = $1 AND account."providerAccountId" = $2
            AND credential."revokedAt" IS NULL
        `,
        [platformSlug, providerAccountId],
      );
      const row = result.rows[0];
      return row === undefined ? undefined : credentialRecord(row, workspaceId);
    });
  }

  public async disconnectAccount(input: {
    readonly workspaceId: string;
    readonly accountId: string;
    readonly userId: string;
    readonly providerRevoked: boolean;
    readonly correlationId: string;
  }): Promise<boolean> {
    return this.withContext(input.workspaceId, input.userId, async (client) => {
      const disconnected = await client.query(
        `
          UPDATE "social_accounts" SET "status" = 'DISCONNECTED',
            "tokenStatusReason" = 'Disconnected by user', "updatedAt" = NOW()
          WHERE "id" = $1::uuid AND "status" <> 'DISCONNECTED'
        `,
        [input.accountId],
      );
      if (disconnected.rowCount !== 1) return false;
      await client.query(
        `DELETE FROM "oauth_credentials" WHERE "socialAccountId" = $1::uuid`,
        [input.accountId],
      );
      await client.query(
        `UPDATE "notifications" SET "status" = 'READ', "readAt" = NOW()
          WHERE "resourceType" = 'social_account' AND "resourceId" = $1
            AND "status" = 'UNREAD'`,
        [input.accountId],
      );
      await client.query(
        `
          INSERT INTO "audit_logs" (
            "id", "workspaceId", "actorUserId", "actorType", "action",
            "resourceType", "resourceId", "correlationId", "reason", "metadata"
          ) VALUES ($1::uuid, $2::uuid, $3::uuid, 'USER', 'account.disconnected',
            'social_account', $4::uuid, $5, 'Account disconnected by user', $6::jsonb)
        `,
        [
          randomUUID(),
          input.workspaceId,
          input.userId,
          input.accountId,
          input.correlationId,
          JSON.stringify({ providerRevoked: input.providerRevoked }),
        ],
      );
      await client.query(
        `
          INSERT INTO "outbox_events" (
            "id", "workspaceId", "name", "schemaVersion", "aggregateType",
            "aggregateId", "correlationId", "payload"
          ) VALUES ($1::uuid, $2::uuid, 'account.disconnected', 1,
            'social_account', $3::uuid, $4, $5::jsonb)
        `,
        [
          randomUUID(),
          input.workspaceId,
          input.accountId,
          input.correlationId,
          JSON.stringify({
            accountId: input.accountId,
            providerRevoked: input.providerRevoked,
          }),
        ],
      );
      return true;
    });
  }

  private async withContext<Result>(
    workspaceId: string,
    userId: string | null,
    operation: (client: PoolClient) => Promise<Result>,
  ): Promise<Result> {
    const client = await this.database.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        "SELECT set_config('app.current_workspace_id', $1, true)",
        [workspaceId],
      );
      if (userId !== null) {
        await client.query(
          "SELECT set_config('app.current_user_id', $1, true)",
          [userId],
        );
      }
      const result = await operation(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await rollback(client);
      throw error;
    } finally {
      client.release();
    }
  }
}
