import { describe, expect, it } from "vitest";

import { SessionTokenCodec } from "./session-token.js";

describe("SessionTokenCodec", () => {
  it("issues high-entropy opaque tokens and stores only deterministic HMACs", () => {
    const codec = new SessionTokenCodec("a".repeat(64));
    const first = codec.issue();
    const second = codec.issue();

    expect(first.token).toMatch(/^[A-Za-z0-9_-]{43}$/u);
    expect(first.tokenHash).toMatch(/^[a-f0-9]{64}$/u);
    expect(first.tokenHash).toBe(codec.hashToken(first.token));
    expect(codec.fingerprint(first.token)).not.toBe(first.tokenHash);
    expect(first.token).not.toBe(second.token);
    expect(first.tokenHash).not.toBe(second.tokenHash);
  });

  it("rejects malformed cookie values before repository lookup", () => {
    const codec = new SessionTokenCodec("b".repeat(64));

    expect(codec.hashToken("short")).toBeUndefined();
    expect(codec.hashToken("x".repeat(10_000))).toBeUndefined();
  });
});
