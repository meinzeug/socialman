import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";

import { proxy } from "./proxy.js";

describe("web CSP proxy", () => {
  it("adds a fresh strict nonce policy without unsafe production scripts", () => {
    const first = proxy(new NextRequest("https://social.example/login"));
    const second = proxy(new NextRequest("https://social.example/login"));
    const firstPolicy = first.headers.get("content-security-policy");
    const secondPolicy = second.headers.get("content-security-policy");

    expect(firstPolicy).toContain("default-src 'self'");
    expect(firstPolicy).toMatch(/script-src 'self' 'nonce-[^']+'/u);
    expect(firstPolicy).toContain("'strict-dynamic'");
    expect(firstPolicy).toContain("object-src 'none'");
    expect(firstPolicy).toContain("frame-ancestors 'none'");
    expect(firstPolicy).not.toContain("'unsafe-inline'");
    expect(firstPolicy).not.toBe(secondPolicy);
  });
});
