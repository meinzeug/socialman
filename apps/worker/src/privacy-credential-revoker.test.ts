import { readFile } from "node:fs/promises";

import { describe, expect, it } from "vitest";

const revokerUrl = new URL("./privacy-credential-revoker.ts", import.meta.url);

describe("PrivacyCredentialRevoker invariants", () => {
  it("uses an official provider revoke hook before local disconnection", async () => {
    const source = await readFile(revokerUrl, "utf8");
    const remote = source.indexOf("provider.revokeToken");
    const local = source.indexOf('DELETE FROM "oauth_credentials"');

    expect(remote).toBeGreaterThan(-1);
    expect(local).toBeGreaterThan(remote);
    expect(source).toContain("providerRevoked");
    expect(source).not.toContain("JSON.stringify(tokens)");
  });
});
