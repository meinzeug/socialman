import { afterEach, describe, expect, it, vi } from "vitest";

import { ids } from "@social-man/shared";
import { SessionTokenCodec } from "@social-man/auth";

import { createApi } from "./app.js";

const apps: Awaited<ReturnType<typeof createApi>>[] = [];
const userId = ids.user("d355c2df-450f-4557-881d-e1f4ce34cbe6");
const workspaceId = ids.workspace("56083c6a-84e6-4e19-b313-8d77a12c87f9");
const principal = {
  sessionId: "686973e4-3313-4ffb-af06-b38a2306580c",
  userId,
  normalizedEmail: "user@example.test",
  displayName: "Test User",
  expiresAt: new Date("2026-08-18T00:00:00.000Z"),
} as const;

function createAuthFake() {
  return {
    login: vi.fn().mockResolvedValue({ token: "t".repeat(43), principal }),
    logout: vi.fn().mockResolvedValue(undefined),
    authenticate: vi.fn().mockResolvedValue(principal),
    listWorkspaces: vi.fn().mockResolvedValue([
      {
        workspaceId,
        workspaceSlug: "demo",
        workspaceName: "Demo Workspace",
        role: "OWNER",
      },
    ]),
  };
}

async function testApi(authService: ReturnType<typeof createAuthFake>) {
  const api = await createApi({
    config: {
      appBaseUrl: "https://app.example.test",
      logLevel: "fatal",
      readinessTimeoutMs: 100,
      trustProxy: false,
    },
    auth: {
      service: authService,
      tokenCodec: new SessionTokenCodec("s".repeat(64)),
      cookieName: "__Host-socialman_session",
      cookieSecure: true,
      sessionTtlSeconds: 3_600,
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

describe("authentication routes", () => {
  it("rejects login CSRF before checking credentials", async () => {
    const authService = createAuthFake();
    const api = await testApi(authService);
    const response = await api.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      payload: { email: "user@example.test", password: "secret-password" },
    });

    expect(response.statusCode).toBe(403);
    expect(authService.login).not.toHaveBeenCalled();
  });

  it("sets a secure opaque cookie without returning the token", async () => {
    const authService = createAuthFake();
    const api = await testApi(authService);
    const response = await api.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      headers: { origin: "https://app.example.test" },
      payload: { email: "user@example.test", password: "secret-password" },
    });

    expect(response.statusCode).toBe(200);
    expect(response.body).not.toContain("t".repeat(43));
    expect(response.headers["set-cookie"]).toContain(
      "__Host-socialman_session=",
    );
    expect(response.headers["set-cookie"]).toContain("HttpOnly");
    expect(response.headers["set-cookie"]).toContain("Secure");
    expect(response.headers["set-cookie"]).toContain("SameSite=Lax");
    expect(response.headers["cache-control"]).toBe("no-store");
  });

  it("resolves the session and workspace roles from server-side state", async () => {
    const authService = createAuthFake();
    const api = await testApi(authService);
    const response = await api.inject({
      method: "GET",
      url: "/api/v1/auth/session",
      headers: {
        cookie: `__Host-socialman_session=${"t".repeat(43)}`,
      },
    });

    expect(response.statusCode).toBe(200);
    expect(authService.authenticate).toHaveBeenCalledWith("t".repeat(43));
    expect(response.json()).toMatchObject({
      data: {
        user: { id: userId },
        workspaces: [{ id: workspaceId, role: "OWNER" }],
      },
    });
  });

  it("revokes and clears the session on same-origin logout", async () => {
    const authService = createAuthFake();
    const api = await testApi(authService);
    const response = await api.inject({
      method: "POST",
      url: "/api/v1/auth/logout",
      headers: {
        cookie: `__Host-socialman_session=${"t".repeat(43)}`,
        origin: "https://app.example.test",
      },
    });

    expect(response.statusCode).toBe(204);
    expect(authService.logout).toHaveBeenCalledOnce();
    expect(response.headers["set-cookie"]).toContain(
      "__Host-socialman_session=;",
    );
  });
});
