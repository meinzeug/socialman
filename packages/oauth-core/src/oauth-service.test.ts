import { describe, expect, it, vi } from "vitest";

import {
  CredentialVault,
  LocalKeyEncryptionKeyProvider,
  TransientSecretVault,
} from "./vault.js";
import {
  OAuthService,
  type OAuthRepository,
  type OAuthStateRecord,
} from "./oauth-service.js";

const keyProvider = new LocalKeyEncryptionKeyProvider(
  Buffer.alloc(32, 9).toString("base64"),
);

describe("OAuthService", () => {
  it("uses hashed one-time state, PKCE and encrypted token persistence", async () => {
    let stateRecord:
      (OAuthStateRecord & { readonly stateHash: string }) | undefined;
    const repository = {
      createAuthorizationState: vi.fn(
        (input: OAuthStateRecord & { readonly stateHash: string }) => {
          stateRecord = input;
          return Promise.resolve();
        },
      ),
      claimAuthorizationState: vi.fn(() => Promise.resolve(stateRecord)),
      completeAuthorization: vi.fn().mockResolvedValue(["account-id"]),
      failAuthorization: vi.fn().mockResolvedValue(undefined),
      getCredential: vi.fn().mockResolvedValue(undefined),
      getCredentialByProvider: vi.fn().mockResolvedValue(undefined),
      disconnectAccount: vi.fn().mockResolvedValue(true),
    };
    const provider = {
      slug: "test",
      displayName: "Test Provider",
      scopes: ["publish"],
      authorizationUrl: vi.fn(
        (input: {
          readonly state: string;
          readonly codeChallenge: string;
          readonly redirectUri: string;
        }) => {
          const url = new URL("https://provider.example/authorize");
          url.searchParams.set("state", input.state);
          url.searchParams.set("code_challenge", input.codeChallenge);
          return url;
        },
      ),
      exchangeCode: vi.fn().mockResolvedValue({
        accessToken: "access-secret",
        refreshToken: "refresh-secret",
        tokenType: "Bearer",
        grantedScopes: ["publish"],
        accessExpiresAt: new Date("2026-08-18T19:00:00.000Z"),
        refreshExpiresAt: null,
      }),
      discoverAccounts: vi.fn().mockResolvedValue([
        {
          providerAccountId: "provider-account",
          displayName: "Channel",
          username: "channel",
          accountType: "CREATOR",
          metadata: {},
        },
      ]),
    };
    const service = new OAuthService({
      repository,
      verifierVault: new TransientSecretVault(keyProvider),
      credentialVault: new CredentialVault(keyProvider),
      providers: new Map([[provider.slug, provider]]),
      now: () => new Date("2026-08-18T18:00:00.000Z"),
    });
    const workspaceId = "80e33247-6d86-443f-b8c5-06358af9700f";
    const userId = "8c68022a-076f-4b8e-89a7-12fa96fb3b9a";
    const brandId = "304f8692-f1cd-422d-8237-edfb566340cd";
    const begun = await service.begin({
      workspaceId,
      userId,
      brandId,
      platformSlug: "test",
      redirectUri: "https://api.example/oauth/test/callback",
    });
    const rawState = new URL(begun.authorizationUrl).searchParams.get("state");

    expect(rawState).not.toBeNull();
    expect(stateRecord?.stateHash).not.toBe(rawState);
    expect(stateRecord?.stateHash).toHaveLength(64);
    const result = await service.complete({
      userId,
      state: rawState ?? "",
      expectedPlatformSlug: "test",
      code: "authorization-code",
      correlationId: "request-1",
    });
    expect(result.accountIds).toEqual(["account-id"]);
    expect(provider.exchangeCode).toHaveBeenCalledWith(
      expect.objectContaining({ code: "authorization-code" }),
    );
    const completionCalls = repository.completeAuthorization.mock
      .calls as unknown as readonly [
      Parameters<OAuthRepository["completeAuthorization"]>[0],
    ][];
    const completion = completionCalls[0]?.[0];
    expect(
      Buffer.from(
        completion?.envelopes[0]?.envelope.accessToken.ciphertext ?? [],
      ).toString("utf8"),
    ).not.toContain("access-secret");
  });

  it("revokes a provider token before marking an account disconnected", async () => {
    const credentialVault = new CredentialVault(keyProvider);
    const workspaceId = "80e33247-6d86-443f-b8c5-06358af9700f";
    const accountId = "9b7039c2-93c2-4980-bae5-0c65f803498e";
    const providerAccountId = "UC123";
    const binding = `${workspaceId}:youtube:${providerAccountId}`;
    const envelope = await credentialVault.encryptTokens(
      binding,
      "access-secret",
      "refresh-secret",
    );
    const disconnectAccount = vi.fn().mockResolvedValue(true);
    const revokeToken = vi.fn().mockResolvedValue(undefined);
    const service = new OAuthService({
      repository: {
        createAuthorizationState: vi.fn(),
        claimAuthorizationState: vi.fn(),
        completeAuthorization: vi.fn(),
        failAuthorization: vi.fn(),
        getCredential: vi.fn().mockResolvedValue({
          accountId,
          workspaceId,
          platformSlug: "youtube",
          providerAccountId,
          envelope,
        }),
        getCredentialByProvider: vi.fn().mockResolvedValue(undefined),
        disconnectAccount,
      },
      verifierVault: new TransientSecretVault(keyProvider),
      credentialVault,
      providers: new Map([
        [
          "youtube",
          {
            slug: "youtube",
            displayName: "YouTube",
            scopes: [],
            authorizationUrl: vi.fn(),
            exchangeCode: vi.fn(),
            discoverAccounts: vi.fn(),
            revokeToken,
          },
        ],
      ]),
    });

    await service.disconnect({
      workspaceId,
      accountId,
      userId: "8c68022a-076f-4b8e-89a7-12fa96fb3b9a",
      correlationId: "request-2",
    });

    expect(revokeToken).toHaveBeenCalledWith(
      expect.objectContaining({ accessToken: "access-secret" }),
    );
    expect(disconnectAccount).toHaveBeenCalledWith(
      expect.objectContaining({ accountId, providerRevoked: true }),
    );
    expect(revokeToken.mock.invocationCallOrder[0]).toBeLessThan(
      disconnectAccount.mock.invocationCallOrder[0] ?? Number.MAX_SAFE_INTEGER,
    );
  });
});
