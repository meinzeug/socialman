import { DomainError } from "@social-man/shared";

export const AI_PROVIDER_TYPES = [
  "DETERMINISTIC_MOCK",
  "OPENAI",
  "OPENROUTER",
  "OPENAI_COMPATIBLE",
] as const;

export type AIProviderType = (typeof AI_PROVIDER_TYPES)[number];

const FIXED_ENDPOINTS: Partial<Record<AIProviderType, string>> = {
  OPENAI: "https://api.openai.com/v1",
  OPENROUTER: "https://openrouter.ai/api/v1",
};

function normalizedBaseUrl(value: string): string {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new DomainError("VALIDATION_ERROR", "AI endpoint is invalid");
  }
  if (
    parsed.protocol !== "https:" ||
    parsed.username.length > 0 ||
    parsed.password.length > 0 ||
    parsed.search.length > 0 ||
    parsed.hash.length > 0
  ) {
    throw new DomainError(
      "VALIDATION_ERROR",
      "AI endpoint must be an HTTPS URL without credentials, query or fragment",
    );
  }
  parsed.pathname = parsed.pathname.replace(/\/+$/u, "") || "/";
  return parsed.toString().replace(/\/$/u, "");
}

export function resolveAIProviderEndpoint(input: {
  readonly providerType: AIProviderType;
  readonly configuredEndpoint: string | null;
  readonly allowedCustomEndpoints: readonly string[];
}): string | null {
  if (input.providerType === "DETERMINISTIC_MOCK") return null;
  const fixed = FIXED_ENDPOINTS[input.providerType];
  if (fixed !== undefined) {
    if (
      input.configuredEndpoint !== null &&
      normalizedBaseUrl(input.configuredEndpoint) !== fixed
    ) {
      throw new DomainError(
        "VALIDATION_ERROR",
        "This AI provider uses a fixed official endpoint",
      );
    }
    return fixed;
  }
  if (input.configuredEndpoint === null) {
    throw new DomainError(
      "VALIDATION_ERROR",
      "OpenAI-compatible providers require an endpoint",
    );
  }
  const configured = normalizedBaseUrl(input.configuredEndpoint);
  const allowed = input.allowedCustomEndpoints.map(normalizedBaseUrl);
  if (!allowed.includes(configured)) {
    throw new DomainError(
      "PERMISSION_ERROR",
      "AI endpoint is not in the server allowlist",
    );
  }
  return configured;
}
