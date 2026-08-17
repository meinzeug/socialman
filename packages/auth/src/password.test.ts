import { describe, expect, it } from "vitest";

import { Argon2idPasswordHasher } from "./password.js";

describe("Argon2idPasswordHasher", () => {
  it("round-trips a password and rejects wrong or malformed hashes", async () => {
    const hasher = new Argon2idPasswordHasher();
    const passwordHash = await hasher.hash("correct horse battery staple");

    expect(passwordHash).toContain("$argon2id$");
    await expect(
      hasher.verify(passwordHash, "correct horse battery staple"),
    ).resolves.toBe(true);
    await expect(hasher.verify(passwordHash, "wrong password")).resolves.toBe(
      false,
    );
    await expect(hasher.verify("not-an-argon-hash", "anything")).resolves.toBe(
      false,
    );
  });
});
