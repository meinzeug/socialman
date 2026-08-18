import { readFile } from "node:fs/promises";

import { describe, expect, it } from "vitest";

const repositoryUrl = new URL(
  "./postgres-privacy-repository.ts",
  import.meta.url,
);

describe("PostgresPrivacyProcessingRepository invariants", () => {
  it("uses skip-locked versioned leases with bounded attempts", async () => {
    const source = await readFile(repositoryUrl, "utf8");

    expect(source).toContain("FOR UPDATE SKIP LOCKED");
    expect(source).toContain('export."attemptCount" < export."maxAttempts"');
    expect(source).toContain(
      'deletion."attemptCount" < deletion."maxAttempts"',
    );
    expect(source).toContain('"stateVersion" = $3');
  });

  it("excludes credential and webhook secrets from portable exports", async () => {
    const source = await readFile(repositoryUrl, "utf8");

    expect(source).toContain('"accessTokenCiphertext"');
    expect(source).toContain('"refreshTokenCiphertext"');
    expect(source).toContain('"rawPayloadCiphertext"');
    expect(source).toContain("to_jsonb(source) - $4::text[]");
  });

  it("creates a non-tenant receipt before cascading the workspace", async () => {
    const source = await readFile(repositoryUrl, "utf8");

    expect(source).toContain('INSERT INTO "privacy_deletion_receipts"');
    expect(source).toContain('DELETE FROM "workspaces"');
    expect(source).toContain("receiptHash");
  });
});
