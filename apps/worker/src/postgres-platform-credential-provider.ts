import type { Pool, QueryResultRow } from "pg";

import type { CredentialVault, TokenEnvelope } from "@social-man/oauth-core";
import {
  PlatformError,
  type PlatformCallContext,
} from "@social-man/platform-core";
import type { YouTubeCredentialProvider } from "@social-man/platform-youtube";

export interface StoredCredentialEnvelopeRow extends QueryResultRow {
  readonly platformSlug: string;
  readonly providerAccountId: string;
  readonly accountStatus: string;
  readonly accessExpiresAt: Date | null;
  readonly accessTokenCiphertext: Buffer;
  readonly accessTokenNonce: Buffer;
  readonly accessTokenTag: Buffer;
  readonly refreshTokenCiphertext: Buffer | null;
  readonly refreshTokenNonce: Buffer | null;
  readonly refreshTokenTag: Buffer | null;
  readonly wrappedDataKey: Buffer;
  readonly keyVersion: string;
}

export function storedTokenEnvelope(
  row: StoredCredentialEnvelopeRow,
): TokenEnvelope {
  const hasRefresh = row.refreshTokenCiphertext !== null;
  if (
    hasRefresh !== (row.refreshTokenNonce !== null) ||
    hasRefresh !== (row.refreshTokenTag !== null)
  ) {
    throw new PlatformError(
      "AUTH_ERROR",
      "Stored platform credential is invalid",
    );
  }
  return {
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
  };
}

export class PostgresPlatformCredentialProvider implements YouTubeCredentialProvider {
  public constructor(
    private readonly database: Pool,
    private readonly vault: CredentialVault,
    private readonly now: () => Date = () => new Date(),
  ) {}

  public async getCredential(context: PlatformCallContext): Promise<{
    readonly accessToken: string;
    readonly providerAccountId: string;
  }> {
    const result = await this.database.query<StoredCredentialEnvelopeRow>(
      `
        SELECT platform."slug" AS "platformSlug", account."providerAccountId",
          account."status"::text AS "accountStatus", credential."accessExpiresAt",
          credential."accessTokenCiphertext", credential."accessTokenNonce",
          credential."accessTokenTag", credential."refreshTokenCiphertext",
          credential."refreshTokenNonce", credential."refreshTokenTag",
          credential."wrappedDataKey", credential."keyVersion"
        FROM "social_accounts" account
        INNER JOIN "platforms" platform ON platform."id" = account."platformId"
        INNER JOIN "oauth_credentials" credential
          ON credential."socialAccountId" = account."id"
        WHERE account."id" = $1::uuid AND account."workspaceId" = $2::uuid
          AND credential."revokedAt" IS NULL
      `,
      [context.accountId, context.workspaceId],
    );
    const row = result.rows[0];
    if (
      row === undefined ||
      (row.accountStatus !== "ACTIVE" && row.accountStatus !== "DEGRADED")
    ) {
      throw new PlatformError(
        "AUTH_ERROR",
        "Platform account credential is unavailable",
      );
    }
    if (
      row.accessExpiresAt !== null &&
      row.accessExpiresAt.getTime() <= this.now().getTime() + 30_000
    ) {
      throw new PlatformError(
        "TOKEN_EXPIRED",
        "Platform access token requires refresh",
        { retryable: true },
      );
    }
    const binding = `${context.workspaceId}:${row.platformSlug}:${row.providerAccountId}`;
    const tokens = await this.vault.decryptTokens(
      binding,
      storedTokenEnvelope(row),
    );
    return {
      accessToken: tokens.accessToken,
      providerAccountId: row.providerAccountId,
    };
  }
}
