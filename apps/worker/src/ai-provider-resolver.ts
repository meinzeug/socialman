import {
  OpenAICompatibleChatProvider,
  OpenAIResponsesProvider,
  resolveAIProviderEndpoint,
  type AIProvider,
} from "@social-man/ai-core";
import type { CredentialVault } from "@social-man/oauth-core";
import { DomainError } from "@social-man/shared";

import type { AIAnalysisLease } from "./ai-analysis-processor.js";

export class AIProviderResolver {
  public constructor(
    private readonly staticProviders: ReadonlyMap<string, AIProvider>,
    private readonly credentialVault: CredentialVault,
    private readonly allowedCustomEndpoints: readonly string[],
  ) {}

  public async resolve(
    lease: AIAnalysisLease,
  ): Promise<AIProvider | undefined> {
    const existing = this.staticProviders.get(lease.providerType);
    if (existing !== undefined) return existing;
    const endpoint = resolveAIProviderEndpoint({
      providerType: lease.providerType,
      configuredEndpoint: lease.providerEndpoint,
      allowedCustomEndpoints: this.allowedCustomEndpoints,
    });
    if (endpoint === null) return undefined;
    const apiKey =
      lease.credentialEnvelope === null
        ? null
        : (
            await this.credentialVault.decryptTokens(
              `${lease.workspaceId}:ai-provider:${lease.providerConfigId}`,
              lease.credentialEnvelope,
            )
          ).accessToken;
    if (
      (lease.providerType === "OPENAI" ||
        lease.providerType === "OPENROUTER") &&
      apiKey === null
    ) {
      throw new DomainError(
        "AUTH_ERROR",
        "AI provider credential is unavailable",
      );
    }
    if (lease.providerType === "OPENAI") {
      return new OpenAIResponsesProvider({ baseUrl: endpoint, apiKey });
    }
    if (lease.providerType === "OPENROUTER") {
      return new OpenAICompatibleChatProvider({
        baseUrl: endpoint,
        apiKey,
        providerId: "OPENROUTER",
        displayName: "OpenRouter",
      });
    }
    if (lease.providerType === "OPENAI_COMPATIBLE") {
      return new OpenAICompatibleChatProvider({
        baseUrl: endpoint,
        apiKey,
        providerId: "OPENAI_COMPATIBLE",
        displayName: "OpenAI-compatible endpoint",
      });
    }
    return undefined;
  }
}
