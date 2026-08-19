import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { PostgresOAuthRefreshRepository } from "./postgres-oauth-refresh-repository.js";

const databaseUrl = process.env["SOCIAL_MAN_TEST_DATABASE_URL"];
const ids = {
  user: "8a100000-0000-4000-8000-000000000001",
  workspace: "8a100000-0000-4000-8000-000000000002",
  brand: "8a100000-0000-4000-8000-000000000003",
  account: "8a100000-0000-4000-8000-000000000004",
  credential: "8a100000-0000-4000-8000-000000000005",
} as const;

function asRole(url: string, role: string): string {
  const parsed = new URL(url);
  parsed.searchParams.set("options", `-c role=${role}`);
  return parsed.toString();
}

describe.skipIf(databaseUrl === undefined)(
  "PostgreSQL proactive OAuth expiry warnings",
  () => {
    const owner = new Pool({ connectionString: databaseUrl });
    const worker = new Pool({
      connectionString:
        databaseUrl === undefined
          ? undefined
          : asRole(databaseUrl, "socialman_worker"),
    });
    const repository = new PostgresOAuthRefreshRepository(worker);

    beforeAll(async () => {
      await owner.query(`DELETE FROM "workspaces" WHERE "id" = $1::uuid`, [
        ids.workspace,
      ]);
      await owner.query(`DELETE FROM "users" WHERE "id" = $1::uuid`, [
        ids.user,
      ]);
      const platform = await owner.query<{ readonly id: string }>(
        `SELECT "id"::text AS "id" FROM "platforms" WHERE "slug" = 'mock'`,
      );
      const platformId = platform.rows[0]?.id;
      if (platformId === undefined)
        throw new Error("Seeded mock platform is required");
      await owner.query(
        `INSERT INTO "users" (
          "id", "email", "normalizedEmail", "displayName", "status", "updatedAt"
        ) VALUES ($1::uuid, 'oauth-expiry@example.invalid',
          'oauth-expiry@example.invalid', 'OAuth Expiry Test', 'ACTIVE', NOW())`,
        [ids.user],
      );
      await owner.query(
        `INSERT INTO "workspaces" ("id", "slug", "name", "ownerId", "updatedAt")
          VALUES ($1::uuid, 'oauth-expiry-integration', 'OAuth Expiry Integration',
            $2::uuid, NOW())`,
        [ids.workspace, ids.user],
      );
      await owner.query(
        `INSERT INTO "brands" ("id", "workspaceId", "name", "updatedAt")
          VALUES ($1::uuid, $2::uuid, 'OAuth Brand', NOW())`,
        [ids.brand, ids.workspace],
      );
      await owner.query(
        `INSERT INTO "social_accounts" (
          "id", "workspaceId", "brandId", "platformId", "providerAccountId",
          "displayName", "accountType", "status", "updatedAt"
        ) VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, 'oauth-expiry-account',
          'Expiry Channel', 'BUSINESS', 'ACTIVE', NOW())`,
        [ids.account, ids.workspace, ids.brand, platformId],
      );
      await owner.query(
        `INSERT INTO "oauth_credentials" (
          "id", "workspaceId", "socialAccountId", "accessTokenCiphertext",
          "accessTokenNonce", "accessTokenTag", "refreshTokenCiphertext",
          "refreshTokenNonce", "refreshTokenTag", "wrappedDataKey", "keyVersion",
          "accessExpiresAt", "refreshExpiresAt", "updatedAt"
        ) VALUES ($1::uuid, $2::uuid, $3::uuid, decode('01', 'hex'),
          decode('02', 'hex'), decode('03', 'hex'), decode('04', 'hex'),
          decode('05', 'hex'), decode('06', 'hex'), decode('07', 'hex'), 'test-v1',
          NOW() + INTERVAL '30 minutes', NOW() + INTERVAL '10 days', NOW())`,
        [ids.credential, ids.workspace, ids.account],
      );
    });

    afterAll(async () => {
      await owner.query(`DELETE FROM "workspaces" WHERE "id" = $1::uuid`, [
        ids.workspace,
      ]);
      await owner.query(`DELETE FROM "users" WHERE "id" = $1::uuid`, [
        ids.user,
      ]);
      await Promise.all([owner.end(), worker.end()]);
    });

    it("creates one deduplicated warning and matching system audit", async () => {
      await expect(
        repository.createExpiryWarnings(
          30 * 24 * 60 * 60_000,
          3 * 24 * 60 * 60_000,
        ),
      ).resolves.toBe(1);
      await expect(
        repository.createExpiryWarnings(
          30 * 24 * 60 * 60_000,
          3 * 24 * 60 * 60_000,
        ),
      ).resolves.toBe(0);

      const warnings = await owner.query<{
        readonly type: string;
        readonly severity: string;
        readonly dedupeKey: string | null;
      }>(
        `SELECT "type", "severity"::text AS "severity", "dedupeKey"
          FROM "notifications" WHERE "workspaceId" = $1::uuid`,
        [ids.workspace],
      );
      expect(warnings.rows).toEqual([
        expect.objectContaining({
          type: "ACCOUNT_REFRESH_TOKEN_EXPIRING",
          severity: "WARNING",
        }),
      ]);
      expect(warnings.rows[0]?.dedupeKey).toContain(ids.credential);
      const audits = await owner.query(
        `SELECT 1 FROM "audit_logs" WHERE "workspaceId" = $1::uuid
          AND "action" = 'account.token_expiry_warning'`,
        [ids.workspace],
      );
      expect(audits.rowCount).toBe(1);
    });
  },
);
