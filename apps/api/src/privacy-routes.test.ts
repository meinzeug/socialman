import { afterEach, describe, expect, it, vi } from "vitest";

import { SessionTokenCodec } from "@social-man/auth";
import { ids } from "@social-man/shared";

import { createApi } from "./app.js";

const apps: Awaited<ReturnType<typeof createApi>>[] = [];
const workspaceId = ids.workspace("80e33247-6d86-443f-b8c5-06358af9700f");
const userId = ids.user("8c68022a-076f-4b8e-89a7-12fa96fb3b9a");
const exportId = "d550836b-8631-45fa-b8a0-2c74348b39ea";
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
const policy = {
  rawPayloadDays: 30,
  commentRetentionDays: 730,
  analyticsRetentionDays: 730,
  aiPayloadDays: 90,
  notificationDays: 180,
  auditDays: 2_555,
  outboxDays: 30,
  exportAvailabilityDays: 7,
  backupMaximumDays: 35,
  lastAppliedAt: null,
  updatedAt: "2026-08-18T00:00:00.000Z",
} as const;

function fakes() {
  const auth = {
    login: vi.fn().mockResolvedValue({ token: "t".repeat(43), principal }),
    logout: vi.fn().mockResolvedValue(undefined),
    authenticate: vi.fn().mockResolvedValue(principal),
    listWorkspaces: vi.fn().mockResolvedValue([membership]),
    authorizeWorkspace: vi.fn().mockResolvedValue(membership),
  };
  const repository = {
    getOverview: vi.fn().mockResolvedValue({
      workspaceSlug: "demo",
      policy,
      exports: [],
      deletion: null,
    }),
    updateRetention: vi.fn().mockResolvedValue(policy),
    requestExport: vi.fn().mockResolvedValue({
      id: exportId,
      status: "QUEUED",
      sha256: null,
      sizeBytes: null,
      downloadAvailable: false,
      expiresAt: null,
      completedAt: null,
      errorMessage: null,
      createdAt: "2026-08-18T00:00:00.000Z",
    }),
    getExportDownload: vi.fn().mockResolvedValue({
      objectKey: `workspaces/${workspaceId}/privacy/exports/${exportId}.tar.gz`,
      expiresAt: new Date(Date.now() + 10 * 60_000),
    }),
    requestDeletion: vi.fn().mockResolvedValue({
      id: "b9c40162-f1dd-480b-a84d-e11f4d5cc791",
      status: "PENDING",
      scheduledFor: "2026-08-25T00:00:00.000Z",
      createdAt: "2026-08-18T00:00:00.000Z",
      lastError: null,
    }),
    cancelDeletion: vi.fn().mockResolvedValue(undefined),
  };
  const storage = {
    createDownloadUrl: vi.fn().mockResolvedValue({
      url: "https://storage.example.test/export",
      expiresAt: new Date("2026-08-18T00:05:00.000Z"),
    }),
  };
  return { auth, repository, storage };
}

async function testApi(values: ReturnType<typeof fakes>) {
  const api = await createApi({
    config: {
      appBaseUrl: "https://app.example.test",
      logLevel: "fatal",
      readinessTimeoutMs: 100,
      trustProxy: false,
    },
    auth: {
      service: values.auth,
      tokenCodec: new SessionTokenCodec("s".repeat(64)),
      cookieName: "__Host-socialman_session",
      cookieSecure: true,
      sessionTtlSeconds: 3_600,
    },
    privacy: {
      service: values.auth,
      repository: values.repository,
      storage: values.storage,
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

describe("privacy routes", () => {
  it("returns tenant privacy settings with read permission", async () => {
    const values = fakes();
    const api = await testApi(values);
    const response = await api.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}/privacy`,
      headers: { cookie: `__Host-socialman_session=${"t".repeat(43)}` },
    });

    expect(response.statusCode).toBe(200);
    expect(values.auth.authorizeWorkspace).toHaveBeenCalledWith(
      principal,
      workspaceId,
      "WORKSPACE_READ",
    );
    expect(response.json()).toMatchObject({
      data: { workspaceSlug: "demo", policy: { rawPayloadDays: 30 } },
    });
  });

  it("rejects cross-site retention writes before repository access", async () => {
    const values = fakes();
    const api = await testApi(values);
    const response = await api.inject({
      method: "PATCH",
      url: `/api/v1/workspaces/${workspaceId}/privacy/retention`,
      headers: { cookie: `__Host-socialman_session=${"t".repeat(43)}` },
      payload: policy,
    });

    expect(response.statusCode).toBe(403);
    expect(values.repository.updateRetention).not.toHaveBeenCalled();
  });

  it("uses owner-only workspace deletion authorization and exact confirmation", async () => {
    const values = fakes();
    const api = await testApi(values);
    const response = await api.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/privacy/deletion`,
      headers: {
        cookie: `__Host-socialman_session=${"t".repeat(43)}`,
        origin: "https://app.example.test",
      },
      payload: { confirmation: "demo" },
    });

    expect(response.statusCode).toBe(202);
    expect(values.auth.authorizeWorkspace).toHaveBeenCalledWith(
      principal,
      workspaceId,
      "WORKSPACE_DELETE",
    );
    expect(values.repository.requestDeletion).toHaveBeenCalledWith(
      { userId, workspaceId },
      "demo",
      expect.any(String),
    );
  });

  it("returns only a short-lived signed export URL", async () => {
    const values = fakes();
    const api = await testApi(values);
    const response = await api.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}/privacy/exports/${exportId}/download`,
      headers: { cookie: `__Host-socialman_session=${"t".repeat(43)}` },
    });

    expect(response.statusCode).toBe(200);
    expect(values.storage.createDownloadUrl).toHaveBeenCalledWith(
      expect.stringContaining(exportId),
      300,
    );
    expect(response.json()).toMatchObject({
      data: { url: "https://storage.example.test/export" },
    });
  });
});
