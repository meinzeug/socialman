import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  CredentialVault,
  LocalKeyEncryptionKeyProvider,
} from "@social-man/oauth-core";
import { ids } from "@social-man/shared";

import { PostgresAISettingsRepository } from "./postgres-ai-settings-repository.js";

const databaseUrl = process.env["SOCIAL_MAN_TEST_DATABASE_URL"];
const userId = "9a100000-0000-4000-8000-000000000001";
const workspaceId = "9a100000-0000-4000-8000-000000000002";

function asRole(url: string, role: string): string {
  const parsed = new URL(url);
  parsed.searchParams.set("options", `-c role=${role}`);
  return parsed.toString();
}

describe.skipIf(databaseUrl === undefined)(
  "PostgreSQL AI provider settings",
  () => {
    const owner = new Pool({ connectionString: databaseUrl });
    const app = new Pool({
      connectionString:
        databaseUrl === undefined
          ? undefined
          : asRole(databaseUrl, "socialman_app"),
    });
    const vault = new CredentialVault(
      new LocalKeyEncryptionKeyProvider(
        Buffer.alloc(32, 17).toString("base64"),
      ),
    );
    const repository = new PostgresAISettingsRepository(
      app,
      vault,
      ["https://models.example.test/v1"],
      false,
    );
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
          ) VALUES ($1::uuid, 'ai-test@example.invalid',
            'ai-test@example.invalid', 'AI Test', 'ACTIVE', NOW())
        `,
        [userId],
      );
      await owner.query(
        `
          INSERT INTO "workspaces" (
            "id", "slug", "name", "ownerId", "updatedAt"
          ) VALUES ($1::uuid, 'ai-integration', 'AI Integration', $2::uuid, NOW())
        `,
        [workspaceId, userId],
      );
      await owner.query(
        `
          INSERT INTO "workspace_members" (
            "id", "workspaceId", "userId", "role", "status", "updatedAt"
          ) VALUES ('9a100000-0000-4000-8000-000000000003', $1::uuid,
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
      await Promise.all([owner.end(), app.end()]);
    });

    it("encrypts credentials, preserves them on update and enables one provider", async () => {
      const openAI = await repository.create(
        actor,
        {
          name: "OpenAI",
          providerType: "OPENAI",
          endpoint: null,
          model: "gpt-5-mini",
          temperature: 0.2,
          maxOutputTokens: 1_000,
          timeoutMs: 30_000,
          apiKey: "sk-integration-secret",
          enabled: true,
          monthlyBudgetMicros: 10_000_000,
          budgetCurrency: "EUR",
          inputPriceMicrosPerMillion: 150_000,
          outputPriceMicrosPerMillion: 600_000,
          pricingCurrency: "EUR",
          pricingVersion: "integration-v1",
        },
        "ai-integration-create",
      );
      expect(openAI).toMatchObject({
        providerType: "OPENAI",
        endpoint: "https://api.openai.com/v1",
        hasCredential: true,
        enabled: true,
      });

      const beforeUpdate = await owner.query<{
        readonly ciphertext: Buffer;
        readonly auditMetadata: unknown;
      }>(
        `
          SELECT config."credentialCiphertext" AS ciphertext,
            audit."metadata" AS "auditMetadata"
          FROM "ai_provider_configs" AS config
          INNER JOIN "audit_logs" AS audit
            ON audit."resourceId" = config."id"::text AND audit."action" = 'ai.provider_created'
          WHERE config."id" = $1::uuid
        `,
        [openAI.id],
      );
      const persisted = beforeUpdate.rows[0];
      if (persisted === undefined)
        throw new Error("Expected persisted provider");
      expect(persisted.ciphertext.toString("utf8")).not.toContain(
        "sk-integration-secret",
      );
      expect(JSON.stringify(persisted.auditMetadata)).not.toContain(
        "sk-integration-secret",
      );

      await repository.update(
        actor,
        openAI.id,
        {
          name: "OpenAI primary",
          providerType: "OPENAI",
          endpoint: null,
          model: "gpt-5-mini",
          temperature: 0.1,
          maxOutputTokens: 2_000,
          timeoutMs: 45_000,
          enabled: true,
          monthlyBudgetMicros: 10_000_000,
          budgetCurrency: "EUR",
          inputPriceMicrosPerMillion: 150_000,
          outputPriceMicrosPerMillion: 600_000,
          pricingCurrency: "EUR",
          pricingVersion: "integration-v1",
        },
        "ai-integration-update",
      );
      const afterUpdate = await owner.query<{ readonly ciphertext: Buffer }>(
        `SELECT "credentialCiphertext" AS ciphertext FROM "ai_provider_configs" WHERE "id" = $1::uuid`,
        [openAI.id],
      );
      expect(afterUpdate.rows[0]?.ciphertext).toEqual(persisted.ciphertext);

      const openRouter = await repository.create(
        actor,
        {
          name: "OpenRouter",
          providerType: "OPENROUTER",
          endpoint: null,
          model: "openai/gpt-5-mini",
          temperature: 0,
          maxOutputTokens: 1_000,
          timeoutMs: 30_000,
          apiKey: "or-integration-secret",
          enabled: true,
          monthlyBudgetMicros: null,
          budgetCurrency: null,
          inputPriceMicrosPerMillion: null,
          outputPriceMicrosPerMillion: null,
          pricingCurrency: null,
          pricingVersion: null,
        },
        "ai-integration-create-router",
      );
      expect(openRouter.enabled).toBe(true);
      await expect(
        repository.create(
          actor,
          {
            name: "OpenRouter",
            providerType: "OPENROUTER",
            endpoint: null,
            model: "openai/gpt-5-mini",
            temperature: 0,
            maxOutputTokens: 1_000,
            timeoutMs: 30_000,
            apiKey: "duplicate-secret",
            enabled: false,
            monthlyBudgetMicros: null,
            budgetCurrency: null,
            inputPriceMicrosPerMillion: null,
            outputPriceMicrosPerMillion: null,
            pricingCurrency: null,
            pricingVersion: null,
          },
          "ai-integration-duplicate",
        ),
      ).rejects.toMatchObject({ category: "VALIDATION_ERROR" });
      expect(await repository.list(actor)).toEqual([
        expect.objectContaining({ id: openRouter.id, enabled: true }),
        expect.objectContaining({ id: openAI.id, enabled: false }),
      ]);

      await repository.remove(actor, openAI.id, "ai-integration-delete");
      expect((await repository.list(actor)).map((item) => item.id)).toEqual([
        openRouter.id,
      ]);
    });
  },
);
