import { randomUUID } from "node:crypto";

import type { Pool, PoolClient, QueryResultRow } from "pg";

import {
  resolveAIProviderEndpoint,
  type AIProviderType,
} from "@social-man/ai-core";
import type { CredentialVault, TokenEnvelope } from "@social-man/oauth-core";
import { DomainError } from "@social-man/shared";

import type {
  AIProviderConfigInput,
  AIProviderConfigView,
  AISettingsActor,
  AISettingsRepository,
} from "./ai-settings-routes.js";

interface ConfigRow extends QueryResultRow {
  readonly id: string;
  readonly name: string;
  readonly providerType: AIProviderType;
  readonly endpoint: string | null;
  readonly model: string;
  readonly temperature: number;
  readonly maxOutputTokens: number;
  readonly timeoutMs: number;
  readonly hasCredential: boolean;
  readonly enabled: boolean;
  readonly monthlyBudgetMicros: string | null;
  readonly budgetCurrency: string | null;
  readonly inputPriceMicrosPerMillion: string | null;
  readonly outputPriceMicrosPerMillion: string | null;
  readonly pricingCurrency: string | null;
  readonly pricingVersion: string | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

function view(row: ConfigRow): AIProviderConfigView {
  return {
    ...row,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function binding(workspaceId: string, configId: string): string {
  return `${workspaceId}:ai-provider:${configId}`;
}

function envelopeValues(envelope: TokenEnvelope | null) {
  return envelope === null
    ? [null, null, null, null, null]
    : [
        Buffer.from(envelope.accessToken.ciphertext),
        Buffer.from(envelope.accessToken.nonce),
        Buffer.from(envelope.accessToken.tag),
        Buffer.from(envelope.wrappedDataKey),
        envelope.keyVersion,
      ];
}

async function rollback(client: PoolClient): Promise<void> {
  try {
    await client.query("ROLLBACK");
  } catch {
    // Preserve the original database error.
  }
}

function databaseCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("code" in error)) {
    return undefined;
  }
  return typeof error.code === "string" ? error.code : undefined;
}

export class PostgresAISettingsRepository implements AISettingsRepository {
  public constructor(
    private readonly database: Pool,
    private readonly credentialVault: CredentialVault,
    private readonly allowedCustomEndpoints: readonly string[],
    private readonly allowDeterministicProvider: boolean,
  ) {}

  public async list(
    actor: AISettingsActor,
  ): Promise<readonly AIProviderConfigView[]> {
    return await this.withContext(actor, "read", async (client) => {
      const result = await client.query<ConfigRow>(`
        SELECT "id"::text AS "id", "name", "providerType", "endpoint", "model",
          "temperature", "maxOutputTokens", "timeoutMs",
          ("credentialCiphertext" IS NOT NULL) AS "hasCredential", "enabled",
          "monthlyBudgetMicros"::text AS "monthlyBudgetMicros", "budgetCurrency",
          "inputPriceMicrosPerMillion"::text AS "inputPriceMicrosPerMillion",
          "outputPriceMicrosPerMillion"::text AS "outputPriceMicrosPerMillion",
          "pricingCurrency", "pricingVersion",
          "createdAt", "updatedAt"
        FROM "ai_provider_configs"
        ORDER BY "enabled" DESC, "createdAt" ASC, "id" ASC
      `);
      return result.rows.map(view);
    });
  }

  public async create(
    actor: AISettingsActor,
    input: AIProviderConfigInput,
    correlationId: string,
  ): Promise<AIProviderConfigView> {
    return await this.withContext(actor, "write", async (client) => {
      this.assertProviderAllowed(input.providerType);
      if (
        (input.providerType === "OPENAI" ||
          input.providerType === "OPENROUTER") &&
        input.apiKey === undefined
      ) {
        throw new DomainError(
          "VALIDATION_ERROR",
          "AI provider API key is required",
        );
      }
      const configId = randomUUID();
      const endpoint = resolveAIProviderEndpoint({
        providerType: input.providerType,
        configuredEndpoint: input.endpoint,
        allowedCustomEndpoints: this.allowedCustomEndpoints,
      });
      const envelope =
        input.apiKey === undefined
          ? null
          : await this.credentialVault.encryptTokens(
              binding(actor.workspaceId, configId),
              input.apiKey,
              null,
            );
      if (input.enabled) await this.disableCurrent(client);
      const result = await client.query<ConfigRow>(
        `
          INSERT INTO "ai_provider_configs" (
            "id", "workspaceId", "name", "providerType", "endpoint", "model",
            "temperature", "maxOutputTokens", "timeoutMs", "credentialCiphertext",
            "credentialNonce", "credentialTag", "wrappedDataKey", "keyVersion",
            "enabled", "monthlyBudgetMicros", "budgetCurrency", "updatedAt"
            , "inputPriceMicrosPerMillion", "outputPriceMicrosPerMillion",
            "pricingCurrency", "pricingVersion"
          ) VALUES (
            $1::uuid, $2::uuid, $3, $4, $5, $6, $7, $8, $9,
            $10, $11, $12, $13, $14, $15, $16::bigint, $17, NOW(),
            $18::bigint, $19::bigint, $20, $21
          )
          RETURNING "id"::text AS "id", "name", "providerType", "endpoint", "model",
            "temperature", "maxOutputTokens", "timeoutMs",
            ("credentialCiphertext" IS NOT NULL) AS "hasCredential", "enabled",
            "monthlyBudgetMicros"::text AS "monthlyBudgetMicros", "budgetCurrency",
            "inputPriceMicrosPerMillion"::text AS "inputPriceMicrosPerMillion",
            "outputPriceMicrosPerMillion"::text AS "outputPriceMicrosPerMillion",
            "pricingCurrency", "pricingVersion",
            "createdAt", "updatedAt"
        `,
        [
          configId,
          actor.workspaceId,
          input.name,
          input.providerType,
          endpoint,
          input.model,
          input.temperature,
          input.maxOutputTokens,
          input.timeoutMs,
          ...envelopeValues(envelope),
          input.enabled,
          input.monthlyBudgetMicros,
          input.budgetCurrency,
          input.inputPriceMicrosPerMillion,
          input.outputPriceMicrosPerMillion,
          input.pricingCurrency,
          input.pricingVersion,
        ],
      );
      await this.audit(
        client,
        actor,
        correlationId,
        "ai.provider_created",
        configId,
        input,
      );
      const row = result.rows[0];
      if (row === undefined)
        throw new Error("AI provider insert returned no row");
      return view(row);
    });
  }

  public async update(
    actor: AISettingsActor,
    providerConfigId: string,
    input: AIProviderConfigInput,
    correlationId: string,
  ): Promise<AIProviderConfigView> {
    return await this.withContext(actor, "write", async (client) => {
      this.assertProviderAllowed(input.providerType);
      const current = await client.query<
        { readonly hasCredential: boolean } & QueryResultRow
      >(
        `SELECT ("credentialCiphertext" IS NOT NULL) AS "hasCredential" FROM "ai_provider_configs" WHERE "id" = $1::uuid FOR UPDATE`,
        [providerConfigId],
      );
      const existing = current.rows[0];
      if (existing === undefined) {
        throw new DomainError("VALIDATION_ERROR", "AI provider not found");
      }
      const endpoint = resolveAIProviderEndpoint({
        providerType: input.providerType,
        configuredEndpoint: input.endpoint,
        allowedCustomEndpoints: this.allowedCustomEndpoints,
      });
      if (
        input.apiKey === undefined &&
        !existing.hasCredential &&
        (input.providerType === "OPENAI" || input.providerType === "OPENROUTER")
      ) {
        throw new DomainError(
          "VALIDATION_ERROR",
          "AI provider API key is required",
        );
      }
      const replaceCredential =
        input.apiKey !== undefined ||
        input.providerType === "DETERMINISTIC_MOCK";
      const envelope =
        input.apiKey === undefined
          ? undefined
          : await this.credentialVault.encryptTokens(
              binding(actor.workspaceId, providerConfigId),
              input.apiKey,
              null,
            );
      if (input.enabled) await this.disableCurrent(client, providerConfigId);
      const result = await client.query<ConfigRow>(
        `
          UPDATE "ai_provider_configs" SET
            "name" = $3, "providerType" = $4, "endpoint" = $5, "model" = $6,
            "temperature" = $7, "maxOutputTokens" = $8, "timeoutMs" = $9,
            "credentialCiphertext" = CASE WHEN $10::boolean THEN $11 ELSE "credentialCiphertext" END,
            "credentialNonce" = CASE WHEN $10::boolean THEN $12 ELSE "credentialNonce" END,
            "credentialTag" = CASE WHEN $10::boolean THEN $13 ELSE "credentialTag" END,
            "wrappedDataKey" = CASE WHEN $10::boolean THEN $14 ELSE "wrappedDataKey" END,
            "keyVersion" = CASE WHEN $10::boolean THEN $15 ELSE "keyVersion" END,
            "enabled" = $16, "monthlyBudgetMicros" = $17::bigint,
            "budgetCurrency" = $18,
            "inputPriceMicrosPerMillion" = $19::bigint,
            "outputPriceMicrosPerMillion" = $20::bigint,
            "pricingCurrency" = $21, "pricingVersion" = $22,
            "updatedAt" = NOW()
          WHERE "id" = $1::uuid AND "workspaceId" = $2::uuid
          RETURNING "id"::text AS "id", "name", "providerType", "endpoint", "model",
            "temperature", "maxOutputTokens", "timeoutMs",
            ("credentialCiphertext" IS NOT NULL) AS "hasCredential", "enabled",
            "monthlyBudgetMicros"::text AS "monthlyBudgetMicros", "budgetCurrency",
            "inputPriceMicrosPerMillion"::text AS "inputPriceMicrosPerMillion",
            "outputPriceMicrosPerMillion"::text AS "outputPriceMicrosPerMillion",
            "pricingCurrency", "pricingVersion",
            "createdAt", "updatedAt"
        `,
        [
          providerConfigId,
          actor.workspaceId,
          input.name,
          input.providerType,
          endpoint,
          input.model,
          input.temperature,
          input.maxOutputTokens,
          input.timeoutMs,
          replaceCredential,
          ...envelopeValues(envelope ?? null),
          input.enabled,
          input.monthlyBudgetMicros,
          input.budgetCurrency,
          input.inputPriceMicrosPerMillion,
          input.outputPriceMicrosPerMillion,
          input.pricingCurrency,
          input.pricingVersion,
        ],
      );
      const row = result.rows[0];
      if (row === undefined)
        throw new Error("AI provider update returned no row");
      await this.audit(
        client,
        actor,
        correlationId,
        "ai.provider_updated",
        providerConfigId,
        input,
      );
      return view(row);
    });
  }

  public async remove(
    actor: AISettingsActor,
    providerConfigId: string,
    correlationId: string,
  ): Promise<void> {
    await this.withContext(actor, "write", async (client) => {
      const inUse = await client.query(
        `
          SELECT 1 FROM "ai_analyses" WHERE "providerConfigId" = $1::uuid
          UNION ALL
          SELECT 1 FROM "ai_usage_records" WHERE "providerConfigId" = $1::uuid
          LIMIT 1
        `,
        [providerConfigId],
      );
      if (inUse.rowCount !== 0) {
        throw new DomainError(
          "VALIDATION_ERROR",
          "AI provider has audit history and can only be disabled",
        );
      }
      const removed = await client.query(
        `DELETE FROM "ai_provider_configs" WHERE "id" = $1::uuid AND "workspaceId" = $2::uuid`,
        [providerConfigId, actor.workspaceId],
      );
      if (removed.rowCount !== 1) {
        throw new DomainError("VALIDATION_ERROR", "AI provider not found");
      }
      await this.audit(
        client,
        actor,
        correlationId,
        "ai.provider_deleted",
        providerConfigId,
        {},
      );
    });
  }

  private assertProviderAllowed(providerType: AIProviderType): void {
    if (
      providerType === "DETERMINISTIC_MOCK" &&
      !this.allowDeterministicProvider
    ) {
      throw new DomainError(
        "PERMISSION_ERROR",
        "Deterministic AI provider is only available in demo mode",
      );
    }
  }

  private async disableCurrent(
    client: PoolClient,
    exceptId?: string,
  ): Promise<void> {
    await client.query(
      `UPDATE "ai_provider_configs" SET "enabled" = false, "updatedAt" = NOW() WHERE "enabled" = true AND ($1::uuid IS NULL OR "id" <> $1::uuid)`,
      [exceptId ?? null],
    );
  }

  private async audit(
    client: PoolClient,
    actor: AISettingsActor,
    correlationId: string,
    action: string,
    resourceId: string,
    input: AIProviderConfigInput | Readonly<Record<string, never>>,
  ): Promise<void> {
    const { apiKey: _apiKey, ...safeInput } = input;
    void _apiKey;
    await client.query(
      `
        INSERT INTO "audit_logs" (
          "id", "workspaceId", "actorUserId", "actorType", "action",
          "resourceType", "resourceId", "correlationId", "metadata"
        ) VALUES ($1::uuid, $2::uuid, $3::uuid, 'USER', $4,
          'ai_provider_config', $5::uuid, $6, $7::jsonb)
      `,
      [
        randomUUID(),
        actor.workspaceId,
        actor.userId,
        action,
        resourceId,
        correlationId,
        JSON.stringify(safeInput),
      ],
    );
  }

  private async withContext<Result>(
    actor: AISettingsActor,
    mode: "read" | "write",
    operation: (client: PoolClient) => Promise<Result>,
  ): Promise<Result> {
    const client = await this.database.connect();
    try {
      await client.query(mode === "read" ? "BEGIN READ ONLY" : "BEGIN");
      await client.query("SELECT set_config('app.current_user_id', $1, true)", [
        actor.userId,
      ]);
      await client.query(
        "SELECT set_config('app.current_workspace_id', $1, true)",
        [actor.workspaceId],
      );
      const result = await operation(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await rollback(client);
      if (databaseCode(error) === "23505") {
        throw new DomainError(
          "VALIDATION_ERROR",
          "AI provider name or active configuration already exists",
          { cause: error },
        );
      }
      throw error;
    } finally {
      client.release();
    }
  }
}
