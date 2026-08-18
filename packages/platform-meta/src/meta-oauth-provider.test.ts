import { describe, expect, it, vi } from "vitest";

import { MetaOAuthProvider } from "./meta-oauth-provider.js";

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

const options = {
  appId: "123456789012345",
  appSecret: "meta-secret-at-least-sixteen",
  loginConfigurationId: "987654321098765",
  graphVersion: "v26.0",
  now: () => new Date("2026-08-18T12:00:00.000Z"),
} as const;

describe("MetaOAuthProvider", () => {
  it("builds a state-bound, version-pinned Login for Business URL", () => {
    const provider = new MetaOAuthProvider({
      ...options,
      platform: "facebook",
    });
    const url = provider.authorizationUrl({
      state: "state-value",
      codeChallenge: "unused-by-meta-login",
      redirectUri: "https://api.example.test/api/v1/oauth/facebook/callback",
    });

    expect(url.origin).toBe("https://www.facebook.com");
    expect(url.pathname).toBe("/v26.0/dialog/oauth");
    expect(url.searchParams.get("state")).toBe("state-value");
    expect(url.searchParams.get("config_id")).toBe("987654321098765");
    expect(url.searchParams.get("response_type")).toBe("code");
    expect(url.searchParams.get("scope")).toContain("pages_manage_posts");
    expect(url.searchParams.has("client_secret")).toBe(false);
  });

  it("exchanges server-side, reads effective grants and discovers every Page", async () => {
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        json({
          access_token: "short-user-token",
          token_type: "bearer",
          expires_in: 3_600,
        }),
      )
      .mockResolvedValueOnce(
        json({
          access_token: "long-user-token",
          token_type: "bearer",
          expires_in: 5_184_000,
        }),
      )
      .mockResolvedValueOnce(
        json({
          data: [
            { permission: "pages_show_list", status: "granted" },
            { permission: "pages_manage_posts", status: "granted" },
            { permission: "pages_read_engagement", status: "declined" },
          ],
        }),
      )
      .mockResolvedValueOnce(
        json({
          data: [
            {
              id: "page-1",
              name: "Page One",
              access_token: "page-token-1",
              tasks: ["PROFILE_PLUS_CREATE_CONTENT"],
              instagram_business_account: {
                id: "ig-1",
                username: "one",
                name: "IG One",
              },
            },
            {
              id: "page-2",
              name: "Page Two",
              access_token: "page-token-2",
              tasks: ["PROFILE_PLUS_MODERATE"],
            },
          ],
        }),
      );
    const provider = new MetaOAuthProvider({
      ...options,
      platform: "facebook",
      fetch: request,
    });

    const tokens = await provider.exchangeCode({
      code: "authorization-code",
      codeVerifier: "not-sent-to-meta",
      redirectUri: "https://api.example.test/api/v1/oauth/facebook/callback",
      signal: new AbortController().signal,
    });
    const accounts = await provider.discoverAccounts({
      tokens,
      signal: new AbortController().signal,
    });

    expect(tokens).toMatchObject({
      accessToken: "long-user-token",
      refreshToken: null,
      grantedScopes: ["pages_show_list", "pages_manage_posts"],
      accessExpiresAt: new Date("2026-10-17T12:00:00.000Z"),
    });
    expect(accounts).toHaveLength(2);
    expect(accounts[0]).toMatchObject({
      providerAccountId: "page-1",
      displayName: "Page One",
      accountType: "PAGE",
      tokens: { accessToken: "page-token-1" },
    });
    expect(
      accounts[0]?.capabilities?.find(
        (capability) => capability.key === "PUBLISH_TEXT",
      ),
    ).toMatchObject({ available: true });
    expect(
      accounts[1]?.capabilities?.find(
        (capability) => capability.key === "PUBLISH_TEXT",
      ),
    ).toMatchObject({ available: false });
    for (const call of request.mock.calls) {
      expect(call[0] instanceof URL ? call[0].search : "").not.toContain(
        "secret",
      );
    }
    const tokenBody = request.mock.calls[0]?.[1]?.body;
    expect(tokenBody).toBeInstanceOf(URLSearchParams);
    expect(
      tokenBody instanceof URLSearchParams
        ? tokenBody.get("client_secret")
        : null,
    ).toBe("meta-secret-at-least-sixteen");
  });

  it("discovers only linked Instagram professional identities", async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValueOnce(
      json({
        data: [
          {
            id: "page-1",
            name: "Page One",
            access_token: "page-token-1",
            tasks: ["PROFILE_PLUS_MANAGE"],
            instagram_business_account: {
              id: "ig-1",
              username: "brand_one",
              name: "Brand One",
            },
          },
          {
            id: "page-without-instagram",
            name: "Facebook only",
            access_token: "page-token-2",
            tasks: [],
          },
        ],
      }),
    );
    const provider = new MetaOAuthProvider({
      ...options,
      platform: "instagram",
      fetch: request,
    });
    const accounts = await provider.discoverAccounts({
      tokens: {
        accessToken: "long-user-token",
        refreshToken: null,
        tokenType: "Bearer",
        grantedScopes: ["instagram_basic", "instagram_content_publish"],
        accessExpiresAt: new Date("2026-10-17T12:00:00.000Z"),
        refreshExpiresAt: null,
      },
      signal: new AbortController().signal,
    });

    expect(accounts).toHaveLength(1);
    expect(accounts[0]).toMatchObject({
      providerAccountId: "ig-1",
      displayName: "Brand One",
      username: "brand_one",
      accountType: "PROFESSIONAL",
      metadata: { pageId: "page-1" },
      tokens: { accessToken: "page-token-1" },
    });
  });

  it("classifies authorization failures without exposing provider messages", async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValueOnce(
      json(
        {
          error: {
            message: "contains a provider secret and must stay private",
            type: "OAuthException",
            code: 190,
            error_subcode: 463,
          },
        },
        401,
      ),
    );
    const provider = new MetaOAuthProvider({
      ...options,
      platform: "facebook",
      fetch: request,
    });

    await expect(
      provider.exchangeCode({
        code: "expired-code",
        codeVerifier: "unused",
        redirectUri: "https://api.example.test/callback",
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({
      providerCode: "META_190_463",
      reauthorizationRequired: true,
      retryable: false,
    });
  });
});
