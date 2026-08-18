import { describe, expect, it } from "vitest";

import { resolveAIProviderEndpoint } from "./endpoints.js";

describe("resolveAIProviderEndpoint", () => {
  it("pins official providers and rejects endpoint substitution", () => {
    expect(
      resolveAIProviderEndpoint({
        providerType: "OPENAI",
        configuredEndpoint: null,
        allowedCustomEndpoints: [],
      }),
    ).toBe("https://api.openai.com/v1");
    expect(() =>
      resolveAIProviderEndpoint({
        providerType: "OPENROUTER",
        configuredEndpoint: "https://attacker.invalid/v1",
        allowedCustomEndpoints: [],
      }),
    ).toThrow("fixed official endpoint");
  });

  it("requires an exact administrator allowlist entry for custom providers", () => {
    expect(
      resolveAIProviderEndpoint({
        providerType: "OPENAI_COMPATIBLE",
        configuredEndpoint: "https://models.example.test/v1/",
        allowedCustomEndpoints: ["https://models.example.test/v1"],
      }),
    ).toBe("https://models.example.test/v1");
    expect(() =>
      resolveAIProviderEndpoint({
        providerType: "OPENAI_COMPATIBLE",
        configuredEndpoint: "https://models.example.test/admin",
        allowedCustomEndpoints: ["https://models.example.test/v1"],
      }),
    ).toThrow("allowlist");
  });

  it("rejects insecure or credential-bearing custom URLs", () => {
    for (const endpoint of [
      "http://models.example.test/v1",
      "https://user:secret@models.example.test/v1",
      "https://models.example.test/v1?key=secret",
    ]) {
      expect(() =>
        resolveAIProviderEndpoint({
          providerType: "OPENAI_COMPATIBLE",
          configuredEndpoint: endpoint,
          allowedCustomEndpoints: [endpoint],
        }),
      ).toThrow();
    }
  });
});
