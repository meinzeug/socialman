import { afterEach, describe, expect, it, vi } from "vitest";

import { SessionTokenCodec } from "@social-man/auth";
import type { OAuthService } from "@social-man/oauth-core";
import { ids } from "@social-man/shared";

import { createApi } from "./app.js";

const apps: Awaited<ReturnType<typeof createApi>>[] = [];
const userId = ids.user("8c68022a-076f-4b8e-89a7-12fa96fb3b9a");
const workspaceId = ids.workspace("80e33247-6d86-443f-b8c5-06358af9700f");
const brandId = "304f8692-f1cd-422d-8237-edfb566340cd";
const principal = {
  sessionId: "a2656e5a-3d8e-4286-a3f3-68e79062641b",
  userId,
  normalizedEmail: "owner@example.test",
  displayName: "Workspace Owner",
  expiresAt: new Date("2026-08-19T00:00:00.000Z"),
} as const;
const membership = {
  workspaceId,
  workspaceSlug: "demo",
  workspaceName: "Demo Workspace",
  role: "OWNER",
} as const;

function fakes() {
  const auth = {
    login: vi.fn(),
    logout: vi.fn(),
    listWorkspaces: vi.fn(),
    authenticate: vi.fn().mockResolvedValue(principal),
    authorizeWorkspace: vi.fn().mockResolvedValue(membership),
  };
  const oauth = {
    listProviders: vi
      .fn()
      .mockReturnValue([
        { slug: "youtube", displayName: "YouTube", scopes: ["youtube.upload"] },
      ]),
    begin: vi.fn().mockResolvedValue({
      authorizationUrl: "https://accounts.example.test/authorize",
      expiresAt: "2026-08-18T12:10:00.000Z",
    }),
    complete: vi.fn().mockResolvedValue({
      accountIds: ["9b7039c2-93c2-4980-bae5-0c65f803498e"],
      workspaceId,
    }),
    disconnect: vi.fn().mockResolvedValue(undefined),
    reject: vi.fn().mockResolvedValue(undefined),
  };
  return { auth, oauth };
}

async function testApi(setup: ReturnType<typeof fakes>) {
  const api = await createApi({
    config: {
      appBaseUrl: "https://app.example.test",
      logLevel: "fatal",
      readinessTimeoutMs: 100,
      trustProxy: false,
    },
    auth: {
      service: setup.auth,
      tokenCodec: new SessionTokenCodec("s".repeat(64)),
      cookieName: "__Host-socialman_session",
      cookieSecure: true,
      sessionTtlSeconds: 3_600,
    },
    oauth: {
      service: setup.oauth as unknown as OAuthService,
      authService: setup.auth,
      appBaseUrl: "https://app.example.test",
      apiBaseUrl: "https://api.example.test",
      cookieName: "__Host-socialman_session",
    },
    logger: false,
    readinessProbes: [],
  });
  apps.push(api);
  return api;
}

afterEach(async () => {
  await Promise.all(apps.splice(0).map(async (api) => api.close()));
});

describe("OAuth routes", () => {
  it("starts a same-origin, permission-checked provider flow", async () => {
    const setup = fakes();
    const api = await testApi(setup);
    const response = await api.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/accounts/connect`,
      headers: {
        cookie: `__Host-socialman_session=${"t".repeat(43)}`,
        origin: "https://app.example.test",
      },
      payload: { brandId, platform: "youtube" },
    });

    expect(response.statusCode).toBe(201);
    expect(setup.auth.authorizeWorkspace).toHaveBeenCalledWith(
      principal,
      workspaceId,
      "ACCOUNTS_MANAGE",
    );
    expect(setup.oauth.begin).toHaveBeenCalledWith({
      workspaceId,
      userId,
      brandId,
      platformSlug: "youtube",
      redirectUri: "https://api.example.test/api/v1/oauth/youtube/callback",
    });
  });

  it("rejects an unavailable provider before creating OAuth state", async () => {
    const setup = fakes();
    const api = await testApi(setup);
    const response = await api.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/accounts/connect`,
      headers: {
        cookie: `__Host-socialman_session=${"t".repeat(43)}`,
        origin: "https://app.example.test",
      },
      payload: { brandId, platform: "tiktok" },
    });

    expect(response.statusCode).toBe(400);
    expect(setup.oauth.begin).not.toHaveBeenCalled();
  });

  it("binds the callback to the session workspace and platform", async () => {
    const setup = fakes();
    const api = await testApi(setup);
    const state = `${workspaceId}.d9014b3c-e01e-4f7c-9c12-74ca61419c55.${"x".repeat(43)}`;
    const response = await api.inject({
      method: "GET",
      url: `/api/v1/oauth/youtube/callback?state=${encodeURIComponent(state)}&code=secret-code`,
      headers: {
        cookie: `__Host-socialman_session=${"t".repeat(43)}`,
      },
    });

    expect(response.statusCode).toBe(303);
    expect(response.headers.location).toBe(
      "https://app.example.test/accounts?oauth=connected",
    );
    expect(setup.auth.authorizeWorkspace).toHaveBeenCalledWith(
      principal,
      workspaceId,
      "ACCOUNTS_MANAGE",
    );
    expect(setup.oauth.complete).toHaveBeenCalledWith(
      expect.objectContaining({
        expectedPlatformSlug: "youtube",
        state,
        userId,
      }),
    );
  });

  it("disconnects an account only after origin and permission checks", async () => {
    const setup = fakes();
    const api = await testApi(setup);
    const accountId = "9b7039c2-93c2-4980-bae5-0c65f803498e";
    const response = await api.inject({
      method: "DELETE",
      url: `/api/v1/workspaces/${workspaceId}/accounts/${accountId}`,
      headers: {
        cookie: `__Host-socialman_session=${"t".repeat(43)}`,
        origin: "https://app.example.test",
      },
    });

    expect(response.statusCode).toBe(204);
    expect(setup.oauth.disconnect).toHaveBeenCalledWith(
      expect.objectContaining({ accountId, userId, workspaceId }),
    );
  });

  it("consumes a provider denial and returns only a generic UI outcome", async () => {
    const setup = fakes();
    const api = await testApi(setup);
    const state = `${workspaceId}.d9014b3c-e01e-4f7c-9c12-74ca61419c55.${"x".repeat(43)}`;
    const response = await api.inject({
      method: "GET",
      url: `/api/v1/oauth/youtube/callback?state=${encodeURIComponent(state)}&error=access_denied&error_description=${encodeURIComponent("private provider detail")}`,
      headers: {
        cookie: `__Host-socialman_session=${"t".repeat(43)}`,
      },
    });

    expect(response.statusCode).toBe(303);
    expect(response.headers.location).toBe(
      "https://app.example.test/accounts?oauth=error",
    );
    expect(response.body).not.toContain("private provider detail");
    expect(setup.oauth.reject).toHaveBeenCalledWith(
      expect.objectContaining({ providerError: "access_denied", state }),
    );
  });
});
