import { describe, expect, it } from "vitest";

import {
  CredentialVault,
  LocalKeyEncryptionKeyProvider,
  TransientSecretVault,
} from "./vault.js";

const encodedKey = Buffer.alloc(32, 7).toString("base64");

describe("CredentialVault", () => {
  it("round-trips access and refresh tokens through a wrapped random data key", async () => {
    const vault = new CredentialVault(
      new LocalKeyEncryptionKeyProvider(encodedKey),
    );
    const envelope = await vault.encryptTokens(
      "workspace:youtube:account",
      "access-secret",
      "refresh-secret",
    );

    expect(
      Buffer.from(envelope.accessToken.ciphertext).toString("utf8"),
    ).not.toContain("access-secret");
    await expect(
      vault.decryptTokens("workspace:youtube:account", envelope),
    ).resolves.toEqual({
      accessToken: "access-secret",
      refreshToken: "refresh-secret",
    });
  });

  it("rejects ciphertext moved to another account binding", async () => {
    const vault = new CredentialVault(
      new LocalKeyEncryptionKeyProvider(encodedKey),
    );
    const envelope = await vault.encryptTokens("account-a", "secret", null);

    await expect(vault.decryptTokens("account-b", envelope)).rejects.toThrow();
  });

  it("encrypts short-lived PKCE verifiers with authenticated context", async () => {
    const vault = new TransientSecretVault(
      new LocalKeyEncryptionKeyProvider(encodedKey),
    );
    const encrypted = await vault.encrypt("verifier", "state-1");

    await expect(vault.decrypt(encrypted, "state-1")).resolves.toBe("verifier");
    await expect(vault.decrypt(encrypted, "state-2")).rejects.toThrow();
  });
});
