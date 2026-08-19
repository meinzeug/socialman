import { describe, expect, it } from "vitest";

import {
  DeterministicAIProvider,
  OpenAICompatibleChatProvider,
  OpenAIResponsesProvider,
} from "@social-man/ai-core";
import {
  CredentialVault,
  LocalKeyEncryptionKeyProvider,
} from "@social-man/oauth-core";

import type { AIAnalysisLease } from "./ai-analysis-processor.js";
import { AIProviderResolver } from "./ai-provider-resolver.js";

const vault = new CredentialVault(
  new LocalKeyEncryptionKeyProvider(Buffer.alloc(32, 9).toString("base64")),
);

async function lease(
  providerType: AIAnalysisLease["providerType"],
  endpoint: string | null,
): Promise<AIAnalysisLease> {
  const workspaceId = "00000000-0000-4000-8000-000000000001";
  const providerConfigId = "00000000-0000-4000-8000-000000000002";
  return {
    id: "00000000-0000-4000-8000-000000000003",
    workspaceId,
    commentId: "00000000-0000-4000-8000-000000000004",
    providerConfigId,
    providerType,
    providerEndpoint: endpoint,
    credentialEnvelope: await vault.encryptTokens(
      `${workspaceId}:ai-provider:${providerConfigId}`,
      "provider-key",
      null,
    ),
    stateVersion: 1,
    attemptNumber: 1,
    maxAttempts: 3,
    model: "model",
    promptVersion: "v1",
    temperature: 0,
    maxOutputTokens: 100,
    timeoutMs: 5_000,
    monthlyBudgetMicros: null,
    inputPriceMicrosPerMillion: null,
    outputPriceMicrosPerMillion: null,
    pricingCurrency: null,
    pricingVersion: null,
    platform: "mock",
    authorName: "User",
    commentText: "Text",
    brandLanguage: "de",
    brandTone: "neutral",
    brandRules: [],
    brandSystemPrompt: null,
    brandResponseExamples: [],
  };
}

describe("AIProviderResolver", () => {
  it("keeps the credential-free deterministic provider registered statically", async () => {
    const deterministic = new DeterministicAIProvider();
    const resolver = new AIProviderResolver(
      new Map([["DETERMINISTIC_MOCK", deterministic]]),
      vault,
      [],
    );

    await expect(
      resolver.resolve(await lease("DETERMINISTIC_MOCK", null)),
    ).resolves.toBe(deterministic);
  });

  it("decrypts a config-bound key for the fixed OpenAI endpoint", async () => {
    const resolver = new AIProviderResolver(new Map(), vault, []);

    await expect(
      resolver.resolve(await lease("OPENAI", null)),
    ).resolves.toBeInstanceOf(OpenAIResponsesProvider);
  });

  it("builds only allowlisted compatible endpoints", async () => {
    const resolver = new AIProviderResolver(new Map(), vault, [
      "https://models.example.test/v1",
    ]);

    await expect(
      resolver.resolve(
        await lease("OPENAI_COMPATIBLE", "https://models.example.test/v1"),
      ),
    ).resolves.toBeInstanceOf(OpenAICompatibleChatProvider);
    await expect(
      resolver.resolve(
        await lease("OPENAI_COMPATIBLE", "https://attacker.example.test/v1"),
      ),
    ).rejects.toMatchObject({ category: "PERMISSION_ERROR" });
  });
});
