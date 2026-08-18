import { afterEach, describe, expect, it, vi } from "vitest";

import { SessionTokenCodec } from "@social-man/auth";
import type { UploadUrlRequest } from "@social-man/media";
import { ids, type UserId, type WorkspaceId } from "@social-man/shared";

import { createApi } from "./app.js";

const apps: Awaited<ReturnType<typeof createApi>>[] = [];
const userId: UserId = ids.user("8c68022a-076f-4b8e-89a7-12fa96fb3b9a");
const workspaceId: WorkspaceId = ids.workspace(
  "80e33247-6d86-443f-b8c5-06358af9700f",
);
const assetId = "28153ec4-e592-4d73-98c4-2f33d95245a2";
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
const asset = {
  id: assetId,
  kind: "VIDEO",
  state: "UPLOADING",
  originalName: "clip.mp4",
  declaredMimeType: "video/mp4",
  detectedMimeType: null,
  sizeBytes: null,
  sha256: null,
  probeData: null,
  rejectionReason: null,
  createdAt: "2026-08-18T00:00:00.000Z",
  updatedAt: "2026-08-18T00:00:00.000Z",
} as const;
const uploadRecord = {
  asset,
  storageKey: `workspaces/${workspaceId}/media/${assetId}/original`,
  uploadExpiresAt: new Date("2026-08-18T12:15:00.000Z"),
  declaredSizeBytes: 1_024,
  declaredMimeType: "video/mp4",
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
    createUpload: vi.fn().mockResolvedValue(uploadRecord),
    getUpload: vi.fn().mockResolvedValue(uploadRecord),
    completeUpload: vi
      .fn()
      .mockResolvedValue({ ...asset, state: "QUARANTINED" }),
    listMedia: vi.fn().mockResolvedValue([asset]),
    getMedia: vi.fn().mockResolvedValue(asset),
  };
  const storage = {
    createUploadUrl: vi.fn().mockResolvedValue({
      url: "https://storage.example.test/signed",
      method: "PUT",
      headers: {
        "content-type": "video/mp4",
        "x-amz-meta-asset-id": assetId,
      },
      expiresAt: new Date("2026-08-18T12:15:00.000Z"),
    }),
    createDownloadUrl: vi.fn(),
    headObject: vi.fn().mockResolvedValue({
      sizeBytes: 1_024,
      contentType: "video/mp4",
      etag: "etag",
      metadata: { "asset-id": assetId, "workspace-id": workspaceId },
    }),
    downloadToFile: vi.fn(),
    uploadFile: vi.fn(),
    deleteObject: vi.fn(),
  };
  return { auth, repository, storage };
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
    media: {
      service: setup.auth,
      repository: setup.repository,
      storage: setup.storage,
      cookieName: "__Host-socialman_session",
      uploadTtlSeconds: 900,
      now: () => new Date("2026-08-18T12:00:00.000Z"),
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

describe("media routes", () => {
  it("creates a bounded direct-to-storage upload session", async () => {
    const setup = fakes();
    const api = await testApi(setup);
    const response = await api.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/media/uploads`,
      headers: {
        cookie: `__Host-socialman_session=${"t".repeat(43)}`,
        origin: "https://app.example.test",
      },
      payload: {
        originalName: "clip.mp4",
        contentType: "video/mp4",
        sizeBytes: 1_024,
      },
    });

    expect(response.statusCode).toBe(201);
    expect(setup.auth.authorizeWorkspace).toHaveBeenCalledWith(
      principal,
      workspaceId,
      "MEDIA_WRITE",
    );
    const calls = setup.storage.createUploadUrl.mock.calls as unknown as [
      UploadUrlRequest,
    ][];
    expect(calls[0]?.[0]).toMatchObject({
      key: uploadRecord.storageKey,
      sizeBytes: 1_024,
    });
    expect(calls[0]?.[0].metadata["asset-id"]).toBe(assetId);
  });

  it("refuses completion when immutable signed object metadata differs", async () => {
    const setup = fakes();
    setup.storage.headObject.mockResolvedValueOnce({
      sizeBytes: 2_048,
      contentType: "video/mp4",
      etag: "etag",
      metadata: { "asset-id": assetId },
    });
    const api = await testApi(setup);
    const response = await api.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/media/${assetId}/complete`,
      headers: {
        cookie: `__Host-socialman_session=${"t".repeat(43)}`,
        origin: "https://app.example.test",
      },
      payload: {},
    });

    expect(response.statusCode).toBe(422);
    expect(setup.repository.completeUpload).not.toHaveBeenCalled();
  });
});
