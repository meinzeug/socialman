import { describe, expect, it, vi } from "vitest";

import {
  CredentialVault,
  LocalKeyEncryptionKeyProvider,
  OAuthProviderError,
} from "@social-man/oauth-core";

import {
  OAuthRefreshProcessor,
  type OAuthRefreshLease,
  type OAuthRefreshRepository,
} from "./oauth-refresh-processor.js";

const keys = new LocalKeyEncryptionKeyProvider(
  Buffer.alloc(32, 6).toString("base64"),
);

async function lease(): Promise<OAuthRefreshLease> {
  const workspaceId = "80e33247-6d86-443f-b8c5-06358af9700f";
  const providerAccountId = "UC123";
  return {
    credentialId: "f7229de1-e2b7-44e9-b80c-970c12bd2544",
    workspaceId,
    accountId: "9b7039c2-93c2-4980-bae5-0c65f803498e",
    providerAccountId,
    platformSlug: "youtube",
    attemptNumber: 1,
    envelope: await new CredentialVault(keys).encryptTokens(
      `${workspaceId}:youtube:${providerAccountId}`,
      "old-access",
      "old-refresh",
    ),
    tokenType: "Bearer",
    grantedScopes: ["scope-a"],
    accessExpiresAt: new Date("2026-08-18T18:05:00.000Z"),
    refreshExpiresAt: null,
  };
}

describe("OAuthRefreshProcessor", () => {
  it("preserves a non-rotated refresh token and atomically completes", async () => {
    const item = await lease();
    const repository = {
      createExpiryWarnings: vi.fn().mockResolvedValue(1),
      claimDue: vi.fn().mockResolvedValue([item]),
      completeSuccess: vi.fn().mockResolvedValue(true),
      completeFailure: vi.fn(),
    };
    const refreshTokens = vi.fn().mockResolvedValue({
      accessToken: "new-access",
      refreshToken: null,
      tokenType: "Bearer",
      grantedScopes: [],
      accessExpiresAt: new Date("2026-08-18T19:00:00.000Z"),
      refreshExpiresAt: null,
    });
    const processor = new OAuthRefreshProcessor({
      repository,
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
            refreshTokens,
          },
        ],
      ]),
      credentialVault: new CredentialVault(keys),
      workerId: "worker-1",
      batchSize: 10,
      staleAfterMs: 60_000,
      refreshBeforeMs: 600_000,
      callTimeoutMs: 5_000,
    });

    const result = await processor.processDue(new AbortController().signal);

    expect(result.refreshed).toBe(1);
    expect(result.warningsCreated).toBe(1);
    const completionCalls = repository.completeSuccess.mock
      .calls as unknown as readonly [
      Parameters<OAuthRefreshRepository["completeSuccess"]>[0],
    ][];
    const completed = completionCalls[0]?.[0];
    expect(completed?.tokens.refreshToken).toBe("old-refresh");
    expect(completed?.tokens.grantedScopes).toEqual(["scope-a"]);
    expect(repository.completeFailure).not.toHaveBeenCalled();
  });

  it("marks invalid_grant for reauthorization without retrying", async () => {
    const item = await lease();
    const repository = {
      createExpiryWarnings: vi.fn().mockResolvedValue(0),
      claimDue: vi.fn().mockResolvedValue([item]),
      completeSuccess: vi.fn(),
      completeFailure: vi.fn().mockResolvedValue(true),
    };
    const processor = new OAuthRefreshProcessor({
      repository,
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
            refreshTokens: vi.fn().mockRejectedValue(
              new OAuthProviderError("refresh failed", {
                providerCode: "invalid_grant",
                reauthorizationRequired: true,
              }),
            ),
          },
        ],
      ]),
      credentialVault: new CredentialVault(keys),
      workerId: "worker-1",
      batchSize: 10,
      staleAfterMs: 60_000,
      refreshBeforeMs: 600_000,
      callTimeoutMs: 5_000,
    });

    const result = await processor.processDue(new AbortController().signal);

    expect(result.reauthorizationRequired).toBe(1);
    expect(repository.completeFailure).toHaveBeenCalledWith(
      expect.objectContaining({
        reauthorizationRequired: true,
        nextAttemptAt: null,
      }),
    );
  });

  it("rate-limits the proactive expiry scan independently from refresh claims", async () => {
    const createExpiryWarnings = vi.fn().mockResolvedValue(2);
    const repository = {
      createExpiryWarnings,
      claimDue: vi.fn().mockResolvedValue([]),
      completeSuccess: vi.fn(),
      completeFailure: vi.fn(),
    };
    const processor = new OAuthRefreshProcessor({
      repository,
      providers: new Map(),
      credentialVault: new CredentialVault(keys),
      workerId: "worker-1",
      batchSize: 10,
      staleAfterMs: 60_000,
      refreshBeforeMs: 600_000,
      callTimeoutMs: 5_000,
      warningScanIntervalMs: 60_000,
      now: () => new Date("2026-08-19T00:00:00.000Z"),
    });

    const first = await processor.processDue(new AbortController().signal);
    const second = await processor.processDue(new AbortController().signal);

    expect(first.warningsCreated).toBe(2);
    expect(second.warningsCreated).toBe(0);
    expect(createExpiryWarnings).toHaveBeenCalledTimes(1);
  });
});
