import { describe, expect, it, vi } from "vitest";

import { OAuthProviderError } from "@social-man/oauth-core";

import { YouTubeOAuthProvider } from "./youtube-oauth-provider.js";

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

describe("YouTubeOAuthProvider", () => {
  it("builds a PKCE authorization URL without exposing the client secret", () => {
    const provider = new YouTubeOAuthProvider({
      clientId: "client-id",
      clientSecret: "client-secret",
    });
    const url = provider.authorizationUrl({
      state: "state",
      codeChallenge: "challenge",
      redirectUri: "https://api.example.test/callback",
    });

    expect(url.origin).toBe("https://accounts.google.com");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("access_type")).toBe("offline");
    expect(url.toString()).not.toContain("client-secret");
  });

  it("exchanges a code and discovers every returned channel", async () => {
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        json({
          access_token: "access-secret",
          refresh_token: "refresh-secret",
          expires_in: 3600,
          scope: "scope-a scope-b",
          token_type: "Bearer",
        }),
      )
      .mockResolvedValueOnce(
        json({
          items: [
            {
              id: "UC123",
              snippet: { title: "Channel", customUrl: "@channel" },
            },
          ],
        }),
      );
    const provider = new YouTubeOAuthProvider({
      clientId: "client-id",
      clientSecret: "client-secret",
      fetch: request,
      now: () => new Date("2026-08-18T18:00:00.000Z"),
    });
    const tokens = await provider.exchangeCode({
      code: "code",
      codeVerifier: "verifier",
      redirectUri: "https://api.example.test/callback",
      signal: new AbortController().signal,
    });
    const accounts = await provider.discoverAccounts({
      tokens,
      signal: new AbortController().signal,
    });

    expect(tokens.accessExpiresAt?.toISOString()).toBe(
      "2026-08-18T19:00:00.000Z",
    );
    expect(accounts).toEqual([
      expect.objectContaining({
        providerAccountId: "UC123",
        displayName: "Channel",
        username: "@channel",
      }),
    ]);
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("does not include provider response bodies in errors", async () => {
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        json({ error: "invalid_grant", secret: "do-not-log" }, 400),
      );
    const provider = new YouTubeOAuthProvider({
      clientId: "client-id",
      clientSecret: "client-secret",
      fetch: request,
    });

    try {
      await provider.exchangeCode({
        code: "code",
        codeVerifier: "verifier",
        redirectUri: "https://api.example.test/callback",
        signal: new AbortController().signal,
      });
      throw new Error("Expected token exchange to fail");
    } catch (error) {
      expect(error).toBeInstanceOf(OAuthProviderError);
      expect(String(error)).not.toContain("do-not-log");
      expect((error as OAuthProviderError).providerCode).toBe("invalid_grant");
      expect((error as OAuthProviderError).reauthorizationRequired).toBe(true);
    }
  });
});
