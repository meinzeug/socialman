import { randomUUID } from "node:crypto";

import type { Pool, QueryResultRow } from "pg";

import type { CredentialVault, OAuthProvider } from "@social-man/oauth-core";

import {
  storedTokenEnvelope,
  type StoredCredentialEnvelopeRow,
} from "./postgres-platform-credential-provider.js";

interface RevocationCredentialRow extends StoredCredentialEnvelopeRow {
  readonly accountId: string;
}

export class PrivacyCredentialRevoker {
  public constructor(
    private readonly database: Pool,
    private readonly vault: CredentialVault,
    private readonly providers: ReadonlyMap<string, OAuthProvider>,
    private readonly timeoutMs = 30_000,
  ) {}

  public async disconnectAccount(input: {
    readonly workspaceId: string;
    readonly accountId: string;
    readonly userId: string;
    readonly correlationId: string;
  }): Promise<void> {
    const result = await this.database.query<
      RevocationCredentialRow & QueryResultRow
    >(
      `
        SELECT account."id"::text AS "accountId", platform."slug" AS "platformSlug",
          account."providerAccountId", account."status"::text AS "accountStatus",
          credential."accessExpiresAt", credential."accessTokenCiphertext",
          credential."accessTokenNonce", credential."accessTokenTag",
          credential."refreshTokenCiphertext", credential."refreshTokenNonce",
          credential."refreshTokenTag", credential."wrappedDataKey", credential."keyVersion"
        FROM "social_accounts" AS account
        INNER JOIN "platforms" AS platform ON platform."id" = account."platformId"
        INNER JOIN "oauth_credentials" AS credential
          ON credential."socialAccountId" = account."id"
        WHERE account."id" = $1::uuid AND account."workspaceId" = $2::uuid
          AND credential."revokedAt" IS NULL
      `,
      [input.accountId, input.workspaceId],
    );
    const credential = result.rows[0];
    if (credential === undefined) return;
    const provider = this.providers.get(credential.platformSlug);
    let providerRevoked = false;
    if (provider?.revokeToken !== undefined) {
      const binding = `${input.workspaceId}:${credential.platformSlug}:${credential.providerAccountId}`;
      const tokens = await this.vault.decryptTokens(
        binding,
        storedTokenEnvelope(credential),
      );
      await provider.revokeToken({
        accessToken: tokens.accessToken,
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      providerRevoked = true;
    }
    const client = await this.database.connect();
    try {
      await client.query("BEGIN");
      const deleted = await client.query(
        `DELETE FROM "oauth_credentials" WHERE "socialAccountId" = $1::uuid AND "workspaceId" = $2::uuid`,
        [input.accountId, input.workspaceId],
      );
      if (deleted.rowCount === 1) {
        await client.query(
          `
            UPDATE "social_accounts"
            SET "status" = 'DISCONNECTED',
              "tokenStatusReason" = 'Disconnected for workspace deletion',
              "updatedAt" = NOW()
            WHERE "id" = $1::uuid AND "workspaceId" = $2::uuid
          `,
          [input.accountId, input.workspaceId],
        );
        await client.query(
          `
            INSERT INTO "audit_logs" (
              "id", "workspaceId", "actorUserId", "actorType", "action",
              "resourceType", "resourceId", "correlationId", "reason", "metadata"
            ) VALUES ($1::uuid, $2::uuid, $3::uuid, 'SYSTEM',
              'privacy.account_disconnected', 'social_account', $4::uuid, $5,
              'Workspace deletion', $6::jsonb)
          `,
          [
            randomUUID(),
            input.workspaceId,
            input.userId,
            input.accountId,
            input.correlationId,
            JSON.stringify({ providerRevoked }),
          ],
        );
      }
      await client.query("COMMIT");
    } catch (error) {
      try {
        await client.query("ROLLBACK");
      } catch {
        // Preserve the original transaction failure.
      }
      throw error;
    } finally {
      client.release();
    }
  }
}
