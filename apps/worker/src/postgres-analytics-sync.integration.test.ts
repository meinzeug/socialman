import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type {
  AnalyticsObservation,
  AnalyticsSyncLease,
} from "./analytics-sync-processor.js";
import { PostgresAnalyticsSyncRepository } from "./postgres-analytics-sync-repository.js";

const databaseUrl = process.env["SOCIAL_MAN_TEST_DATABASE_URL"];
const ids = {
  user: "9a100000-0000-4000-8000-000000000001",
  workspace: "9a100000-0000-4000-8000-000000000002",
  brand: "9a100000-0000-4000-8000-000000000003",
  account: "9a100000-0000-4000-8000-000000000004",
  cursor: "9a100000-0000-4000-8000-000000000005",
  post: "9a100000-0000-4000-8000-000000000006",
} as const;

function asRole(url: string, role: string): string {
  const parsed = new URL(url);
  parsed.searchParams.set("options", `-c role=${role}`);
  return parsed.toString();
}

const lease: AnalyticsSyncLease = {
  id: ids.cursor,
  workspaceId: ids.workspace,
  socialAccountId: ids.account,
  platform: "mock",
  providerAccountId: "analytics-account",
  claimedBy: "worker:analytics-integration",
  stateVersion: 3,
  failureCount: 0,
};

function observations(): readonly AnalyticsObservation[] {
  return [
    {
      subjectType: "ACCOUNT",
      platformPostRecordId: null,
      platformPostId: null,
      metric: {
        providerMetric: "integration.account.views",
        normalizedName: "VIEWS",
        value: 42,
        unit: "COUNT",
        definition: "Integration-test daily account views.",
        definitionVersion: "analytics-integration-v1",
        aggregationSafe: true,
        windowStart: "2026-08-18T00:00:00.000Z",
        windowEnd: "2026-08-19T00:00:00.000Z",
        raw: { fixture: true },
      },
    },
    {
      subjectType: "POST",
      platformPostRecordId: ids.post,
      platformPostId: "analytics-post-1",
      metric: {
        providerMetric: "integration.media.comments",
        normalizedName: "COMMENTS",
        value: 7,
        unit: "COUNT",
        definition: "Integration-test lifetime post comments.",
        definitionVersion: "analytics-integration-v1",
        aggregationSafe: true,
        windowStart: "2026-08-10T12:00:00.000Z",
        windowEnd: "2026-08-19T12:00:00.000Z",
        raw: { fixture: true, providerMetric: "comments" },
      },
    },
  ];
}

describe.skipIf(databaseUrl === undefined)(
  "PostgreSQL account and post analytics persistence",
  () => {
    const owner = new Pool({ connectionString: databaseUrl });
    const worker = new Pool({
      connectionString:
        databaseUrl === undefined
          ? undefined
          : asRole(databaseUrl, "socialman_worker"),
    });
    const repository = new PostgresAnalyticsSyncRepository(worker);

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
      if (platformId === undefined) {
        throw new Error("Seeded mock platform is required");
      }
      await owner.query(
        `INSERT INTO "users" (
          "id", "email", "normalizedEmail", "displayName", "status", "updatedAt"
        ) VALUES ($1::uuid, 'analytics-integration@example.invalid',
          'analytics-integration@example.invalid', 'Analytics Test', 'ACTIVE', NOW())`,
        [ids.user],
      );
      await owner.query(
        `INSERT INTO "workspaces" ("id", "slug", "name", "ownerId", "updatedAt")
          VALUES ($1::uuid, 'analytics-integration', 'Analytics Integration',
            $2::uuid, NOW())`,
        [ids.workspace, ids.user],
      );
      await owner.query(
        `INSERT INTO "brands" ("id", "workspaceId", "name", "updatedAt")
          VALUES ($1::uuid, $2::uuid, 'Analytics Brand', NOW())`,
        [ids.brand, ids.workspace],
      );
      await owner.query(
        `INSERT INTO "social_accounts" (
          "id", "workspaceId", "brandId", "platformId", "providerAccountId",
          "displayName", "accountType", "status", "updatedAt"
        ) VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, 'analytics-account',
          'Analytics Account', 'DEMO', 'ACTIVE', NOW())`,
        [ids.account, ids.workspace, ids.brand, platformId],
      );
      await owner.query(
        `INSERT INTO "sync_cursors" (
          "id", "workspaceId", "socialAccountId", "resource", "stateVersion",
          "syncClaimedAt", "syncClaimedBy", "updatedAt"
        ) VALUES ($1::uuid, $2::uuid, $3::uuid, 'analytics', 3, NOW(), $4, NOW())`,
        [ids.cursor, ids.workspace, ids.account, lease.claimedBy],
      );
      await owner.query(
        `INSERT INTO "platform_posts" (
          "id", "workspaceId", "socialAccountId", "platformPostId",
          "contentKind", "publishedAt", "updatedAt"
        ) VALUES ($1::uuid, $2::uuid, $3::uuid, 'analytics-post-1', 'SHORT',
          '2026-08-10T12:00:00.000Z', NOW())`,
        [ids.post, ids.workspace, ids.account],
      );
    });

    afterAll(async () => {
      await owner.query(`DELETE FROM "workspaces" WHERE "id" = $1::uuid`, [
        ids.workspace,
      ]);
      await owner.query(`DELETE FROM "users" WHERE "id" = $1::uuid`, [
        ids.user,
      ]);
      await owner.query(
        `DELETE FROM "metric_definitions" WHERE "definitionVersion" =
          'analytics-integration-v1'`,
      );
      await Promise.all([owner.end(), worker.end()]);
    });

    it("selects eligible posts and commits scoped metric snapshots atomically", async () => {
      await expect(
        repository.listPostSubjects(
          lease,
          new Date("2026-08-01T00:00:00.000Z"),
          ["SHORT"],
          25,
        ),
      ).resolves.toEqual([
        expect.objectContaining({
          platformPostRecordId: ids.post,
          platformPostId: "analytics-post-1",
          contentKind: "SHORT",
        }),
      ]);

      await expect(
        repository.complete(
          lease,
          observations(),
          [ids.post],
          new Date("2026-08-19T18:00:00.000Z"),
        ),
      ).resolves.toBe(true);

      const snapshots = await owner.query<{
        readonly providerMetric: string;
        readonly scope: string;
        readonly platformPostId: string | null;
        readonly subjectKey: string;
        readonly value: string;
      }>(
        `SELECT metric."providerMetric", metric."scope",
          snapshot."platformPostId"::text AS "platformPostId",
          snapshot."subjectKey", snapshot."value"::text
        FROM "analytics_snapshots" snapshot
        JOIN "metric_definitions" metric ON metric."id" = snapshot."metricDefinitionId"
        WHERE snapshot."workspaceId" = $1::uuid
        ORDER BY metric."providerMetric"`,
        [ids.workspace],
      );
      expect(snapshots.rows).toEqual([
        {
          providerMetric: "integration.account.views",
          scope: "ACCOUNT",
          platformPostId: null,
          subjectKey: `account:${ids.account}:day:2026-08-18`,
          value: "42.00000000",
        },
        {
          providerMetric: "integration.media.comments",
          scope: "POST",
          platformPostId: ids.post,
          subjectKey: `post:${ids.post}:lifetime`,
          value: "7.00000000",
        },
      ]);
      const post = await owner.query<{ readonly lastSyncedAt: Date | null }>(
        `SELECT "lastSyncedAt" FROM "platform_posts" WHERE "id" = $1::uuid`,
        [ids.post],
      );
      expect(post.rows[0]?.lastSyncedAt).toBeInstanceOf(Date);
    });
  },
);
