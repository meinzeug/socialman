import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { ids } from "@social-man/shared";

import { PostgresWorkspaceRepository } from "./postgres-workspace-repository.js";

const databaseUrl = process.env["SOCIAL_MAN_TEST_DATABASE_URL"];
const userId = "6a100000-0000-4000-8000-000000000001";
const workspaceId = "6a100000-0000-4000-8000-000000000002";
const accountId = "6a100000-0000-4000-8000-000000000003";
const contentId = "6a100000-0000-4000-8000-000000000004";
const variantId = "6a100000-0000-4000-8000-000000000005";
const threadId = "6a100000-0000-4000-8000-000000000006";
const commentId = "6a100000-0000-4000-8000-000000000007";
const providerId = "6a100000-0000-4000-8000-000000000008";

function asRole(url: string, role: string): string {
  const parsed = new URL(url);
  parsed.searchParams.set("options", `-c role=${role}`);
  return parsed.toString();
}

describe.skipIf(databaseUrl === undefined)(
  "PostgreSQL brand profiles and editable content variants",
  () => {
    const owner = new Pool({ connectionString: databaseUrl });
    const app = new Pool({
      connectionString:
        databaseUrl === undefined
          ? undefined
          : asRole(databaseUrl, "socialman_app"),
    });
    const repository = new PostgresWorkspaceRepository(app);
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
          ) VALUES ($1::uuid, 'brand-content@example.invalid',
            'brand-content@example.invalid', 'Brand Content Test', 'ACTIVE', NOW())
        `,
        [userId],
      );
      await owner.query(
        `
          INSERT INTO "workspaces" ("id", "slug", "name", "ownerId", "updatedAt")
          VALUES ($1::uuid, 'brand-content-integration', 'Brand Content Integration',
            $2::uuid, NOW())
        `,
        [workspaceId, userId],
      );
      await owner.query(
        `
          INSERT INTO "ai_provider_configs" (
            "id", "workspaceId", "name", "providerType", "model", "enabled", "updatedAt"
          ) VALUES ($1::uuid, $2::uuid, 'Brand Snapshot AI', 'DETERMINISTIC_MOCK',
            'brand-snapshot-test', true, NOW())
        `,
        [providerId, workspaceId],
      );
    });

    afterAll(async () => {
      await owner.query(`DELETE FROM "workspaces" WHERE "id" = $1::uuid`, [
        workspaceId,
      ]);
      await owner.query(`DELETE FROM "users" WHERE "id" = $1::uuid`, [userId]);
      await Promise.all([owner.end(), app.end()]);
    });

    it("audits brand voice changes and updates master plus variants atomically", async () => {
      const created = await repository.createBrand(actor, {
        name: "Wissensmarke",
        description: "Erklärt komplexe Themen",
        language: "de-DE",
        tone: "sachlich",
        doSay: ["Quellen nennen"],
        dontSay: ["Spekulieren"],
        systemPrompt: "Antworte präzise und belege Fakten.",
        responseExamples: ["Die Quelle findest du in der Beschreibung."],
        correlationId: "brand-create-integration",
      });
      expect(created).toMatchObject({
        language: "de-DE",
        doSay: ["Quellen nennen"],
      });

      const updatedBrand = await repository.updateBrand(actor, created.id, {
        name: "Wissensmarke",
        description: "Erklärt komplexe Themen verständlich",
        language: "de-DE",
        tone: "freundlich-sachlich",
        doSay: ["Quellen nennen", "Unsicherheit benennen"],
        dontSay: ["Spekulieren"],
        systemPrompt: "Antworte präzise, freundlich und belege Fakten.",
        responseExamples: ["Gute Frage – die Primärquelle ist verlinkt."],
        correlationId: "brand-update-integration",
      });
      expect(updatedBrand.tone).toBe("freundlich-sachlich");

      const platform = await owner.query<{ readonly id: string }>(
        `SELECT "id"::text AS "id" FROM "platforms" WHERE "slug" = 'mock'`,
      );
      const platformId = platform.rows[0]?.id;
      if (platformId === undefined)
        throw new Error("Seeded mock platform is required");
      await owner.query(
        `
          INSERT INTO "social_accounts" (
            "id", "workspaceId", "brandId", "platformId", "providerAccountId",
            "displayName", "accountType", "status", "updatedAt"
          ) VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, 'brand-content-account',
            'Brand Content Account', 'DEMO', 'ACTIVE', NOW())
        `,
        [accountId, workspaceId, created.id, platformId],
      );
      await owner.query(
        `
          INSERT INTO "comment_threads" (
            "id", "workspaceId", "socialAccountId", "platformThreadId",
            "lastActivityAt", "updatedAt"
          ) VALUES ($1::uuid, $2::uuid, $3::uuid, 'brand-snapshot-thread', NOW(), NOW())
        `,
        [threadId, workspaceId, accountId],
      );
      await owner.query(
        `
          INSERT INTO "comments" (
            "id", "workspaceId", "socialAccountId", "commentThreadId",
            "platformCommentId", "authorPlatformId", "authorName", "text",
            "publishedAt", "updatedAt"
          ) VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, 'brand-snapshot-comment',
            'brand-snapshot-author', 'Fragender Mensch', 'Wo ist die Quelle?', NOW(), NOW())
        `,
        [commentId, workspaceId, accountId, threadId],
      );

      const firstAnalysis = await repository.requestCommentAnalysis(actor, {
        commentId,
        correlationId: "brand-snapshot-first",
      });
      await repository.updateBrand(actor, created.id, {
        name: "Wissensmarke",
        description: "Erklärt komplexe Themen verständlich",
        language: "de-DE",
        tone: "humorvoll",
        doSay: ["Quellen nennen"],
        dontSay: ["Spekulieren"],
        systemPrompt: "Antworte nun humorvoll.",
        responseExamples: [
          "Gute Frage – hier kommt die Quelle mit einem Augenzwinkern.",
        ],
        correlationId: "brand-update-after-analysis",
      });
      const secondAnalysis = await repository.requestCommentAnalysis(actor, {
        commentId,
        correlationId: "brand-snapshot-second",
      });
      expect(secondAnalysis.id).not.toBe(firstAnalysis.id);
      const snapshots = await owner.query<{
        readonly id: string;
        readonly inputSnapshot: Record<string, unknown>;
        readonly brandPolicy: Record<string, unknown>;
      }>(
        `SELECT "id"::text AS "id", "inputSnapshot", "brandPolicy"
          FROM "ai_analyses" WHERE "id" IN ($1::uuid, $2::uuid) ORDER BY "createdAt", "id"`,
        [firstAnalysis.id, secondAnalysis.id],
      );
      const firstSnapshot = snapshots.rows.find(
        (row) => row.id === firstAnalysis.id,
      );
      const secondSnapshot = snapshots.rows.find(
        (row) => row.id === secondAnalysis.id,
      );
      expect(firstSnapshot).toMatchObject({
        inputSnapshot: {
          authorName: "Fragender Mensch",
          commentText: "Wo ist die Quelle?",
          platform: "mock",
        },
        brandPolicy: {
          tone: "freundlich-sachlich",
          systemPrompt: "Antworte präzise, freundlich und belege Fakten.",
        },
      });
      expect(secondSnapshot).toMatchObject({
        brandPolicy: {
          tone: "humorvoll",
          systemPrompt: "Antworte nun humorvoll.",
        },
      });
      await owner.query(
        `
          INSERT INTO "content_items" (
            "id", "workspaceId", "brandId", "createdById", "status", "title",
            "text", "version", "updatedAt"
          ) VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, 'DRAFT',
            'Master alt', 'Mastertext alt', 1, NOW())
        `,
        [contentId, workspaceId, created.id, userId],
      );
      await owner.query(
        `
          INSERT INTO "content_variants" (
            "id", "workspaceId", "contentItemId", "socialAccountId", "kind",
            "title", "text", "platformFields", "validationErrors", "version", "updatedAt"
          ) VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, 'TEXT',
            'Variante alt', 'Variantentext alt', '{}'::jsonb, '[]'::jsonb, 1, NOW())
        `,
        [variantId, workspaceId, contentId, accountId],
      );

      const content = await repository.updateContent(actor, {
        contentId,
        expectedVersion: 1,
        title: "Master neu",
        text: "Mastertext neu",
        variants: [
          {
            id: variantId,
            expectedVersion: 1,
            title: "Plattformspezifisch",
            text: "Kurze Caption #wissen",
            platformFields: { visibility: "PUBLIC" },
          },
        ],
        correlationId: "content-variant-integration",
      });
      expect(content).toMatchObject({
        title: "Master neu",
        text: "Mastertext neu",
        version: 2,
        variants: [
          {
            id: variantId,
            title: "Plattformspezifisch",
            text: "Kurze Caption #wissen",
            platformFields: { visibility: "PUBLIC" },
            version: 2,
          },
        ],
      });
      await expect(
        repository.removeBrand(actor, created.id, "brand-delete-blocked"),
      ).rejects.toMatchObject({ category: "VALIDATION_ERROR" });

      await owner.query(`DELETE FROM "content_items" WHERE "id" = $1::uuid`, [
        contentId,
      ]);
      await owner.query(`DELETE FROM "comments" WHERE "id" = $1::uuid`, [
        commentId,
      ]);
      await owner.query(`DELETE FROM "comment_threads" WHERE "id" = $1::uuid`, [
        threadId,
      ]);
      await owner.query(`DELETE FROM "social_accounts" WHERE "id" = $1::uuid`, [
        accountId,
      ]);
      await repository.removeBrand(
        actor,
        created.id,
        "brand-delete-integration",
      );
      expect(await repository.listBrands(actor)).toEqual([]);
      const audits = await owner.query<{ readonly action: string }>(
        `SELECT "action" FROM "audit_logs" WHERE "workspaceId" = $1::uuid AND "resourceType" = 'brand' ORDER BY "occurredAt"`,
        [workspaceId],
      );
      expect(audits.rows.map((row) => row.action)).toEqual([
        "brand.created",
        "brand.updated",
        "brand.updated",
        "brand.deleted",
      ]);
    });
  },
);
