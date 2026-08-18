import { readFile } from "node:fs/promises";

import { describe, expect, it } from "vitest";

const repositoryUrl = new URL(
  "./postgres-oauth-refresh-repository.ts",
  import.meta.url,
);

describe("PostgresOAuthRefreshRepository concurrency invariants", () => {
  it("uses skip-locked leases and claim-owner compare-and-swap completion", async () => {
    const source = await readFile(repositoryUrl, "utf8");

    expect(source).toContain("FOR UPDATE OF credential SKIP LOCKED");
    expect(source).toContain('"refreshClaimedBy" = $2');
    expect(source).toContain('"refreshAttemptCount" + 1');
    expect(source).toContain('"refreshClaimedAt" = NULL');
  });

  it("persists only encrypted token envelope fields", async () => {
    const source = await readFile(repositoryUrl, "utf8");

    expect(source).toContain('"accessTokenCiphertext"');
    expect(source).toContain('"wrappedDataKey"');
    expect(source).not.toContain("tokens.accessToken");
    expect(source).not.toContain("tokens.refreshToken");
  });
});
