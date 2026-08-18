import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { ids } from "@social-man/shared";

import { PostgresPrivacyRepository } from "../../api/src/postgres-privacy-repository.js";
import { PostgresPrivacyProcessingRepository } from "./postgres-privacy-repository.js";

const databaseUrl = process.env["SOCIAL_MAN_TEST_DATABASE_URL"];
const userId = "8a100000-0000-4000-8000-000000000001";
const workspaceId = "8a100000-0000-4000-8000-000000000002";

function asRole(url: string, role: string): string {
  const parsed = new URL(url);
  parsed.searchParams.set("options", `-c role=${role}`);
  return parsed.toString();
}

describe.skipIf(databaseUrl === undefined)(
  "PostgreSQL privacy lifecycle",
  () => {
    const owner = new Pool({ connectionString: databaseUrl });
    const app = new Pool({
      connectionString:
        databaseUrl === undefined
          ? undefined
          : asRole(databaseUrl, "socialman_app"),
    });
    const worker = new Pool({
      connectionString:
        databaseUrl === undefined
          ? undefined
          : asRole(databaseUrl, "socialman_worker"),
    });
    const actor = {
      userId: ids.user(userId),
      workspaceId: ids.workspace(workspaceId),
    };

    beforeAll(async () => {
      await owner.query(`DELETE FROM "workspaces" WHERE "id" = $1::uuid`, [
        workspaceId,
      ]);
      await owner.query(`DELETE FROM "users" WHERE "id" = $1::uuid`, [userId]);
      await owner.query(
        `
          INSERT INTO "users" (
            "id", "email", "normalizedEmail", "displayName", "status", "updatedAt"
          ) VALUES ($1::uuid, 'privacy-test@example.invalid',
            'privacy-test@example.invalid', 'Privacy Test', 'ACTIVE', NOW())
        `,
        [userId],
      );
      await owner.query(
        `
          INSERT INTO "workspaces" (
            "id", "slug", "name", "ownerId", "updatedAt"
          ) VALUES ($1::uuid, 'privacy-integration', 'Privacy Integration', $2::uuid, NOW())
        `,
        [workspaceId, userId],
      );
      await owner.query(
        `
          INSERT INTO "workspace_members" (
            "id", "workspaceId", "userId", "role", "status", "updatedAt"
          ) VALUES ('8a100000-0000-4000-8000-000000000003', $1::uuid,
            $2::uuid, 'OWNER', 'ACTIVE', NOW())
        `,
        [workspaceId, userId],
      );
    });

    afterAll(async () => {
      await owner.query(`DELETE FROM "workspaces" WHERE "id" = $1::uuid`, [
        workspaceId,
      ]);
      await owner.query(`DELETE FROM "users" WHERE "id" = $1::uuid`, [userId]);
      await Promise.all([owner.end(), app.end(), worker.end()]);
    });

    it("executes export and deletion leases under restricted runtime roles", async () => {
      const apiRepository = new PostgresPrivacyRepository(app);
      const workerRepository = new PostgresPrivacyProcessingRepository(worker);

      const initial = await apiRepository.getOverview(actor);
      expect(initial.workspaceSlug).toBe("privacy-integration");

      const policy = await apiRepository.updateRetention(
        actor,
        {
          rawPayloadDays: 14,
          commentRetentionDays: 365,
          analyticsRetentionDays: 365,
          aiPayloadDays: 30,
          notificationDays: 90,
          auditDays: 730,
          outboxDays: 14,
          exportAvailabilityDays: 3,
          backupMaximumDays: 21,
        },
        "privacy-integration-retention",
      );
      expect(policy.exportAvailabilityDays).toBe(3);

      const requestedExport = await apiRepository.requestExport(
        actor,
        "privacy-integration-export",
      );
      const exports = await workerRepository.claimExports("worker", 1, 60_000);
      expect(exports).toHaveLength(1);
      expect(exports[0]).toMatchObject({
        id: requestedExport.id,
        workspaceId,
        availabilityDays: 3,
      });
      const lease = exports[0];
      if (lease === undefined) throw new Error("Expected privacy export lease");
      const header = await workerRepository.loadExportHeader(lease);
      expect(header.workspace).toMatchObject({ slug: "privacy-integration" });
      expect(
        await workerRepository.listExportRows(lease, "brands", null, 10),
      ).toEqual([]);
      expect(
        await workerRepository.failExport(lease, {
          retry: false,
          category: "UNKNOWN_ERROR",
          safeMessage: "Integration test failure",
          retryAt: null,
        }),
      ).toBe(true);

      const deletion = await apiRepository.requestDeletion(
        actor,
        "privacy-integration",
        "privacy-integration-deletion",
      );
      await owner.query(
        `UPDATE "workspace_deletion_requests" SET "scheduledFor" = NOW() - INTERVAL '1 minute' WHERE "id" = $1::uuid`,
        [deletion.id],
      );
      const deletions = await workerRepository.claimDeletions(
        "worker",
        1,
        60_000,
      );
      expect(deletions).toHaveLength(1);
      const deletionLease = deletions[0];
      if (deletionLease === undefined) {
        throw new Error("Expected privacy deletion lease");
      }
      expect(
        await workerRepository.failDeletion(deletionLease, {
          retry: false,
          category: "UNKNOWN_ERROR",
          safeMessage: "Integration test failure",
          retryAt: null,
        }),
      ).toBe(true);
      await apiRepository.cancelDeletion(actor, "privacy-integration-cancel");
      expect((await apiRepository.getOverview(actor)).deletion).toBeNull();
    });
  },
);
