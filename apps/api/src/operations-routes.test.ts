import { afterEach, describe, expect, it, vi } from "vitest";

import { SessionTokenCodec } from "@social-man/auth";
import { ids } from "@social-man/shared";

import { createApi } from "./app.js";

const apps: Awaited<ReturnType<typeof createApi>>[] = [];
const userId = ids.user("8c68022a-076f-4b8e-89a7-12fa96fb3b9a");
const workspaceId = ids.workspace("80e33247-6d86-443f-b8c5-06358af9700f");
const notificationId = "b8ac76f6-855d-4269-86de-24a124a36a03";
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

function createFakes() {
  const auth = {
    login: vi.fn().mockResolvedValue({ token: "t".repeat(43), principal }),
    logout: vi.fn().mockResolvedValue(undefined),
    authenticate: vi.fn().mockResolvedValue(principal),
    listWorkspaces: vi.fn().mockResolvedValue([membership]),
    authorizeWorkspace: vi.fn().mockResolvedValue(membership),
  };
  const repository = {
    listCalendar: vi.fn().mockResolvedValue([]),
    getAnalytics: vi.fn().mockResolvedValue([]),
    getAIUsage: vi.fn().mockResolvedValue({
      inputTokens: 0,
      outputTokens: 0,
      costMicros: "0",
      currency: null,
      analysesCompleted: 0,
      groups: [],
    }),
    listNotifications: vi.fn().mockResolvedValue([]),
    markNotificationRead: vi.fn().mockResolvedValue({
      id: notificationId,
      severity: "INFO",
      status: "READ",
      type: "DEMO",
      title: "Demo",
      message: "Demo notification",
      actionUrl: null,
      createdAt: "2026-08-18T00:00:00.000Z",
      readAt: "2026-08-18T01:00:00.000Z",
    }),
    listAudit: vi.fn().mockResolvedValue([]),
    search: vi.fn().mockResolvedValue([]),
    getSystemStatus: vi.fn().mockResolvedValue({
      outbox: {},
      publishingQueued: 0,
      publishingFailed: 0,
      mediaProcessing: 0,
      mediaFailed: 0,
      expiringRateLimits: 0,
      lastEventAt: null,
    }),
    listRateLimits: vi.fn().mockResolvedValue([]),
    listAutomationRules: vi.fn().mockResolvedValue([]),
    createAutomationRule: vi.fn().mockResolvedValue({
      id: "e51c2161-9715-4fad-b020-9764b8fc62d4",
      name: "High spam",
      version: 1,
      brandId: null,
      brandName: null,
      socialAccountId: null,
      accountDisplayName: null,
      enabled: true,
      priority: 100,
      conditionTree: {
        type: "PREDICATE",
        field: "SPAM_PROBABILITY",
        operator: "GREATER_THAN",
        value: 0.98,
      },
      action: "HIDE",
      minimumConfidence: 0.95,
      automaticAllowed: false,
      matchedCount: 0,
      createdAt: "2026-08-18T00:00:00.000Z",
      updatedAt: "2026-08-18T00:00:00.000Z",
    }),
    setAutomationRuleEnabled: vi.fn(),
  };
  return { auth, repository };
}

async function testApi(fakes: ReturnType<typeof createFakes>) {
  const api = await createApi({
    config: {
      appBaseUrl: "https://app.example.test",
      logLevel: "fatal",
      readinessTimeoutMs: 100,
      trustProxy: false,
    },
    auth: {
      service: fakes.auth,
      tokenCodec: new SessionTokenCodec("s".repeat(64)),
      cookieName: "__Host-socialman_session",
      cookieSecure: true,
      sessionTtlSeconds: 3_600,
    },
    operations: {
      service: fakes.auth,
      repository: fakes.repository,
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

describe("operations routes", () => {
  it("authorizes bounded calendar ranges as content reads", async () => {
    const fakes = createFakes();
    const api = await testApi(fakes);
    const from = "2026-08-01T00:00:00.000Z";
    const to = "2026-09-01T00:00:00.000Z";
    const response = await api.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}/calendar?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`,
      headers: { cookie: `__Host-socialman_session=${"t".repeat(43)}` },
    });

    expect(response.statusCode).toBe(200);
    expect(fakes.auth.authorizeWorkspace).toHaveBeenCalledWith(
      principal,
      workspaceId,
      "CONTENT_READ",
    );
    expect(fakes.repository.listCalendar).toHaveBeenCalledWith(
      { userId, workspaceId },
      from,
      to,
    );
  });

  it("rejects excessive analytics ranges before repository access", async () => {
    const fakes = createFakes();
    const api = await testApi(fakes);
    const response = await api.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}/analytics?from=2024-01-01T00%3A00%3A00.000Z&to=2026-01-02T00%3A00%3A00.000Z`,
      headers: { cookie: `__Host-socialman_session=${"t".repeat(43)}` },
    });

    expect(response.statusCode).toBe(400);
    expect(fakes.repository.getAnalytics).not.toHaveBeenCalled();
  });

  it("requires the exact application origin before notification writes", async () => {
    const fakes = createFakes();
    const api = await testApi(fakes);
    const response = await api.inject({
      method: "PATCH",
      url: `/api/v1/workspaces/${workspaceId}/notifications/${notificationId}/read`,
      headers: { cookie: `__Host-socialman_session=${"t".repeat(43)}` },
    });

    expect(response.statusCode).toBe(403);
    expect(fakes.repository.markNotificationRead).not.toHaveBeenCalled();
  });

  it("normalizes and bounds global search", async () => {
    const fakes = createFakes();
    const api = await testApi(fakes);
    const response = await api.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}/search?q=${encodeURIComponent("  statistik  ")}&limit=12`,
      headers: { cookie: `__Host-socialman_session=${"t".repeat(43)}` },
    });

    expect(response.statusCode).toBe(200);
    expect(fakes.repository.search).toHaveBeenCalledWith(
      { userId, workspaceId },
      "statistik",
      12,
    );
  });

  it("exposes only the authorized workspace quota snapshots", async () => {
    const fakes = createFakes();
    const api = await testApi(fakes);
    const response = await api.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}/system/rate-limits`,
      headers: { cookie: `__Host-socialman_session=${"t".repeat(43)}` },
    });

    expect(response.statusCode).toBe(200);
    expect(fakes.auth.authorizeWorkspace).toHaveBeenCalledWith(
      principal,
      workspaceId,
      "WORKSPACE_READ",
    );
    expect(fakes.repository.listRateLimits).toHaveBeenCalledWith({
      userId,
      workspaceId,
    });
  });

  it("validates condition trees before creating versioned rules", async () => {
    const fakes = createFakes();
    const api = await testApi(fakes);
    const response = await api.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/automation/rules`,
      headers: {
        cookie: `__Host-socialman_session=${"t".repeat(43)}`,
        origin: "https://app.example.test",
      },
      payload: {
        name: "High spam",
        conditionTree: {
          type: "PREDICATE",
          field: "SPAM_PROBABILITY",
          operator: "GREATER_THAN",
          value: 0.98,
        },
        action: "HIDE",
        minimumConfidence: 0.95,
        automaticAllowed: false,
      },
    });

    expect(response.statusCode).toBe(201);
    expect(fakes.auth.authorizeWorkspace).toHaveBeenCalledWith(
      principal,
      workspaceId,
      "AUTOMATIONS_MANAGE",
    );
    expect(fakes.repository.createAutomationRule).toHaveBeenCalledWith(
      { userId, workspaceId },
      expect.objectContaining({
        name: "High spam",
        action: "HIDE",
        automaticAllowed: false,
      }),
    );
  });
});
