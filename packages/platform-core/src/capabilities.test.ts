import { describe, expect, it } from "vitest";

import {
  evaluateCapability,
  unsupportedCapabilities,
  withCapabilities,
} from "./capabilities.js";

const source = {
  url: "https://example.test/official-docs",
  verifiedAt: "2026-08-15",
} as const;

describe("capability evaluation", () => {
  it("requires every declared OAuth scope", () => {
    const capabilities = withCapabilities(
      unsupportedCapabilities(source.url, source.verifiedAt),
      {
        COMMENTS_REPLY: {
          status: "SUPPORTED",
          requiredScopes: ["comments.read", "comments.write"],
          restrictions: [],
          source,
        },
      },
    );

    const effective = evaluateCapability(
      capabilities.COMMENTS_REPLY,
      new Set(["comments.read"]),
    );

    expect(effective.available).toBe(false);
    expect(effective.missingScopes).toEqual(["comments.write"]);
  });

  it("never exposes unsupported capability as available", () => {
    const capability = unsupportedCapabilities(
      source.url,
      source.verifiedAt,
    ).COMMENTS_DELETE;

    expect(evaluateCapability(capability, new Set()).available).toBe(false);
  });
});
