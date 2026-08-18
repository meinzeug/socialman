import { readFile } from "node:fs/promises";

import { describe, expect, it } from "vitest";

const providerUrl = new URL(
  "./postgres-platform-credential-provider.ts",
  import.meta.url,
);

describe("PostgresPlatformCredentialProvider security boundary", () => {
  it("binds credential lookup to both account and workspace", async () => {
    const source = await readFile(providerUrl, "utf8");

    expect(source).toContain('account."id" = $1::uuid');
    expect(source).toContain('account."workspaceId" = $2::uuid');
    expect(source).toContain('credential."revokedAt" IS NULL');
  });

  it("decrypts only at the final provider-call boundary", async () => {
    const source = await readFile(providerUrl, "utf8");

    expect(source).toContain("this.vault.decryptTokens");
    expect(source).toContain("providerAccountId: row.providerAccountId");
    expect(source).not.toContain("console.");
    expect(source).not.toContain("logger.");
  });
});
