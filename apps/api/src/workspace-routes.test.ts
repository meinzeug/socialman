import { afterEach, describe, expect, it, vi } from "vitest";

import { SessionTokenCodec } from "@social-man/auth";
import { DomainError, ids } from "@social-man/shared";

import { createApi } from "./app.js";

const apps: Awaited<ReturnType<typeof createApi>>[] = [];
const userId = ids.user("8c68022a-076f-4b8e-89a7-12fa96fb3b9a");
const workspaceId = ids.workspace("80e33247-6d86-443f-b8c5-06358af9700f");
const contentId = "7ef82126-0ca6-4dee-aa9c-189c2661bc91";
const brandId = "304f8692-f1cd-422d-8237-edfb566340cd";
const brand = {
  id: brandId,
  name: "Demo Brand",
  description: "A distinct brand voice",
  language: "de",
  tone: "freundlich",
  doSay: ["klar"],
  dontSay: ["beleidigend"],
  systemPrompt: "Antworte knapp.",
  responseExamples: ["Danke für deine Frage."],
} as const;
const accountId = "d10bd4f1-8a3f-4ac4-a90d-f63b0fc7bbf7";
const thumbnailMediaId = "46a5ed07-b3b9-46ea-98f9-beb464854caa";
const publishingJobId = "4f1261e8-b84f-4aad-a5b8-167542bc4fa5";
const publishingTargetId = "5595dc19-d37e-4584-a146-b1fc7b736d4b";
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

const content = {
  id: contentId,
  brandId,
  brandName: "Demo Brand",
  sourceMediaId: null,
  status: "DRAFT",
  title: "Demo",
  text: "Master text",
  version: 1,
  createdAt: "2026-08-18T00:00:00.000Z",
  updatedAt: "2026-08-18T00:00:00.000Z",
  variants: [
    {
      id: "4849980f-351d-4574-83db-1eea1d5f17a1",
      socialAccountId: accountId,
      thumbnailMediaId,
      accountDisplayName: "Mock Channel",
      platform: "mock",
      kind: "VIDEO",
      title: "Demo variant",
      text: "Variant text",
      platformFields: {},
      version: 1,
    },
  ],
} as const;

const publishingJob = {
  id: publishingJobId,
  contentItemId: contentId,
  status: "QUEUED",
  scheduledAt: null,
  requestedZone: null,
  createdAt: "2026-08-18T00:00:00.000Z",
  updatedAt: "2026-08-18T00:00:00.000Z",
  targets: [
    {
      id: publishingTargetId,
      socialAccountId: accountId,
      accountDisplayName: "Mock Channel",
      platform: "mock",
      status: "FAILED",
      attemptCount: 5,
      maxAttempts: 5,
      lastErrorCategory: "NETWORK_ERROR",
      lastErrorMessage: "Provider unavailable",
      publishedAt: null,
    },
  ],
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
    getDashboard: vi.fn().mockResolvedValue({
      connectedAccounts: 1,
      postsToday: 2,
      scheduledPosts: 0,
      failedPublishingTargets: 0,
      newComments: 3,
      unansweredComments: 4,
      moderationQueue: 1,
      accountProblems: 0,
      unreadNotifications: 2,
      recentJobs: [],
    }),
    listBrands: vi.fn().mockResolvedValue([]),
    createBrand: vi.fn().mockResolvedValue(brand),
    updateBrand: vi.fn().mockResolvedValue(brand),
    removeBrand: vi.fn().mockResolvedValue(undefined),
    listAccounts: vi.fn().mockResolvedValue([]),
    listContent: vi.fn().mockResolvedValue([content]),
    createContent: vi.fn().mockResolvedValue(content),
    updateContent: vi.fn().mockResolvedValue({ ...content, version: 2 }),
    requestPublish: vi.fn().mockResolvedValue(publishingJob),
    listPublishingJobs: vi.fn().mockResolvedValue([publishingJob]),
    getPublishingJob: vi.fn().mockResolvedValue(publishingJob),
    retryPublishingTarget: vi.fn().mockResolvedValue({
      ...publishingJob,
      status: "RETRYING",
    }),
    cancelPublishingTarget: vi.fn().mockResolvedValue({
      ...publishingJob,
      status: "CANCELLED",
    }),
    listComments: vi.fn().mockResolvedValue([]),
    requestModeration: vi.fn().mockResolvedValue({
      id: "13b7a52f-9178-461d-a1e7-701158c35e2f",
      commentId: "c1b49b87-94a8-4e64-85bd-46ad48769890",
      action: "HIDE",
      status: "APPROVED",
      reason: "Spam",
      createdAt: "2026-08-18T00:00:00.000Z",
    }),
    createBulkModerationPreview: vi.fn().mockResolvedValue({
      token: "p".repeat(43),
      expiresAt: "2026-08-19T00:05:00.000Z",
      action: "HIDE",
      items: [],
    }),
    claimBulkModerationPreview: vi.fn(),
    completeBulkModerationPreview: vi.fn(),
    requestCommentAnalysis: vi.fn().mockResolvedValue({
      id: "54a4efb5-46e8-4eca-950a-faa395f1be4c",
      commentId: "c1b49b87-94a8-4e64-85bd-46ad48769890",
      status: "QUEUED",
      provider: "DETERMINISTIC_MOCK",
      model: "demo-v1",
      createdAt: "2026-08-18T00:00:00.000Z",
    }),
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
    workspace: {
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

describe("workspace routes", () => {
  it("authorizes dashboard reads in the requested workspace", async () => {
    const fakes = createFakes();
    const api = await testApi(fakes);
    const response = await api.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}/dashboard`,
      headers: { cookie: `__Host-socialman_session=${"t".repeat(43)}` },
    });

    expect(response.statusCode).toBe(200);
    expect(fakes.auth.authorizeWorkspace).toHaveBeenCalledWith(
      principal,
      workspaceId,
      "WORKSPACE_READ",
    );
    expect(fakes.repository.getDashboard).toHaveBeenCalledWith({
      userId,
      workspaceId,
    });
    expect(response.json()).toMatchObject({
      data: { connectedAccounts: 1, newComments: 3 },
    });
  });

  it("rejects cross-site content mutations before repository access", async () => {
    const fakes = createFakes();
    const api = await testApi(fakes);
    const response = await api.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/content`,
      headers: { cookie: `__Host-socialman_session=${"t".repeat(43)}` },
      payload: {
        brandId,
        text: "Master text",
        variants: [
          {
            socialAccountId: accountId,
            thumbnailMediaId,
            kind: "VIDEO",
            text: "Variant text",
          },
        ],
      },
    });

    expect(response.statusCode).toBe(403);
    expect(fakes.repository.createContent).not.toHaveBeenCalled();
  });

  it("creates a bounded brand voice with AI_MANAGE permission", async () => {
    const fakes = createFakes();
    const api = await testApi(fakes);
    const response = await api.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/brands`,
      headers: {
        cookie: `__Host-socialman_session=${"t".repeat(43)}`,
        origin: "https://app.example.test",
      },
      payload: {
        name: brand.name,
        description: brand.description,
        language: brand.language,
        tone: brand.tone,
        doSay: brand.doSay,
        dontSay: brand.dontSay,
        systemPrompt: brand.systemPrompt,
        responseExamples: brand.responseExamples,
      },
    });

    expect(response.statusCode).toBe(201);
    expect(fakes.auth.authorizeWorkspace).toHaveBeenCalledWith(
      principal,
      workspaceId,
      "AI_MANAGE",
    );
    expect(fakes.repository.createBrand).toHaveBeenCalledWith(
      { userId, workspaceId },
      expect.objectContaining({
        name: "Demo Brand",
        doSay: ["klar"],
      }),
    );
  });

  it("creates validated account-specific content variants", async () => {
    const fakes = createFakes();
    const api = await testApi(fakes);
    const response = await api.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/content`,
      headers: {
        cookie: `__Host-socialman_session=${"t".repeat(43)}`,
        origin: "https://app.example.test",
        "x-correlation-id": "create-flow-1",
      },
      payload: {
        brandId,
        title: "Demo",
        text: "Master text",
        variants: [
          {
            socialAccountId: accountId,
            thumbnailMediaId,
            kind: "VIDEO",
            title: "Demo variant",
            text: "Variant text",
          },
        ],
      },
    });

    expect(response.statusCode).toBe(201);
    expect(fakes.auth.authorizeWorkspace).toHaveBeenCalledWith(
      principal,
      workspaceId,
      "CONTENT_WRITE",
    );
    expect(fakes.repository.createContent).toHaveBeenCalledWith(
      { userId, workspaceId },
      expect.objectContaining({
        brandId,
        correlationId: "create-flow-1",
        variants: [
          expect.objectContaining({
            socialAccountId: accountId,
            thumbnailMediaId,
            kind: "VIDEO",
          }),
        ],
      }),
    );
  });

  it("queues publishing only with publish permission", async () => {
    const fakes = createFakes();
    const api = await testApi(fakes);
    const response = await api.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/content/${contentId}/publish`,
      headers: {
        cookie: `__Host-socialman_session=${"t".repeat(43)}`,
        origin: "https://app.example.test",
        "idempotency-key": "publish-request-test-0001",
      },
      payload: {},
    });

    expect(response.statusCode).toBe(202);
    expect(fakes.auth.authorizeWorkspace).toHaveBeenCalledWith(
      principal,
      workspaceId,
      "CONTENT_PUBLISH",
    );
    expect(response.json()).toMatchObject({ data: { id: publishingJobId } });
  });

  it("lists publishing jobs and queues an idempotent manual target retry", async () => {
    const fakes = createFakes();
    const api = await testApi(fakes);
    const list = await api.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}/publishing?limit=20`,
      headers: { cookie: `__Host-socialman_session=${"t".repeat(43)}` },
    });
    const retry = await api.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/publishing/${publishingJobId}/targets/${publishingTargetId}/retry`,
      headers: {
        cookie: `__Host-socialman_session=${"t".repeat(43)}`,
        origin: "https://app.example.test",
        "idempotency-key": "publishing-target-retry-0001",
        "x-correlation-id": "manual-retry-1",
      },
    });

    expect(list.statusCode).toBe(200);
    expect(fakes.repository.listPublishingJobs).toHaveBeenCalledWith(
      { userId, workspaceId },
      20,
    );
    expect(retry.statusCode).toBe(202);
    expect(fakes.auth.authorizeWorkspace).toHaveBeenLastCalledWith(
      principal,
      workspaceId,
      "CONTENT_PUBLISH",
    );
    expect(fakes.repository.retryPublishingTarget).toHaveBeenCalledWith(
      { userId, workspaceId },
      {
        publishingJobId,
        publishingTargetId,
        idempotencyKey: "publishing-target-retry-0001",
        correlationId: "manual-retry-1",
      },
    );
  });

  it("requires trusted origin and an idempotency key for target cancellation", async () => {
    const fakes = createFakes();
    const api = await testApi(fakes);
    const path = `/api/v1/workspaces/${workspaceId}/publishing/${publishingJobId}/targets/${publishingTargetId}/cancel`;
    const crossSite = await api.inject({
      method: "POST",
      url: path,
      headers: { cookie: `__Host-socialman_session=${"t".repeat(43)}` },
    });
    const missingKey = await api.inject({
      method: "POST",
      url: path,
      headers: {
        cookie: `__Host-socialman_session=${"t".repeat(43)}`,
        origin: "https://app.example.test",
      },
    });

    expect(crossSite.statusCode).toBe(403);
    expect(missingKey.statusCode).toBe(400);
    expect(fakes.repository.cancelPublishingTarget).not.toHaveBeenCalled();
  });

  it("updates master and versioned variants in one request", async () => {
    const fakes = createFakes();
    const api = await testApi(fakes);
    const response = await api.inject({
      method: "PATCH",
      url: `/api/v1/workspaces/${workspaceId}/content/${contentId}`,
      headers: {
        cookie: `__Host-socialman_session=${"t".repeat(43)}`,
        origin: "https://app.example.test",
      },
      payload: {
        expectedVersion: 1,
        title: "Master neu",
        text: "Mastertext neu",
        variants: [
          {
            id: content.variants[0].id,
            expectedVersion: 1,
            title: "Variante neu",
            text: "Kurze Caption",
            platformFields: { visibility: "PUBLIC" },
          },
        ],
      },
    });

    expect(response.statusCode).toBe(200);
    expect(fakes.repository.updateContent).toHaveBeenCalledWith(
      { userId, workspaceId },
      expect.objectContaining({
        contentId,
        expectedVersion: 1,
        variants: [
          expect.objectContaining({
            id: content.variants[0].id,
            expectedVersion: 1,
            platformFields: { visibility: "PUBLIC" },
          }),
        ],
      }),
    );
  });

  it("rejects a scheduled timestamp without a valid IANA timezone", async () => {
    const fakes = createFakes();
    const api = await testApi(fakes);
    const response = await api.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/content/${contentId}/publish`,
      headers: {
        cookie: `__Host-socialman_session=${"t".repeat(43)}`,
        origin: "https://app.example.test",
      },
      payload: {
        scheduledAt: "2026-08-20T18:00:00.000Z",
        requestedZone: "Not/A_Zone",
      },
    });

    expect(response.statusCode).toBe(400);
    expect(fakes.repository.requestPublish).not.toHaveBeenCalled();
  });

  it("does not access business data when workspace authorization fails", async () => {
    const fakes = createFakes();
    fakes.auth.authorizeWorkspace.mockRejectedValueOnce(
      new DomainError("PERMISSION_ERROR", "Permission denied"),
    );
    const api = await testApi(fakes);
    const response = await api.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}/content`,
      headers: { cookie: `__Host-socialman_session=${"t".repeat(43)}` },
    });

    expect(response.statusCode).toBe(403);
    expect(fakes.repository.listContent).not.toHaveBeenCalled();
  });

  it("authorizes and queues capability-aware human moderation", async () => {
    const fakes = createFakes();
    const api = await testApi(fakes);
    const commentId = "c1b49b87-94a8-4e64-85bd-46ad48769890";
    const response = await api.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/comments/${commentId}/moderation`,
      headers: {
        cookie: `__Host-socialman_session=${"t".repeat(43)}`,
        origin: "https://app.example.test",
        "idempotency-key": "moderation-request-test-0001",
      },
      payload: { action: "HIDE", reason: "Spam" },
    });

    expect(response.statusCode).toBe(202);
    expect(fakes.auth.authorizeWorkspace).toHaveBeenCalledWith(
      principal,
      workspaceId,
      "COMMENTS_MODERATE",
    );
    expect(fakes.repository.requestModeration).toHaveBeenCalledWith(
      { userId, workspaceId },
      expect.objectContaining({ commentId, action: "HIDE", reason: "Spam" }),
    );
  });

  it("requires explicit text when a human approves a reply", async () => {
    const fakes = createFakes();
    const api = await testApi(fakes);
    const commentId = "c1b49b87-94a8-4e64-85bd-46ad48769890";

    const invalid = await api.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/comments/${commentId}/moderation`,
      headers: {
        cookie: `__Host-socialman_session=${"t".repeat(43)}`,
        origin: "https://app.example.test",
      },
      payload: { action: "REPLY", reason: "Answer the question" },
    });
    expect(invalid.statusCode).toBe(400);

    const response = await api.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/comments/${commentId}/moderation`,
      headers: {
        cookie: `__Host-socialman_session=${"t".repeat(43)}`,
        origin: "https://app.example.test",
        "idempotency-key": "moderation-request-test-0002",
      },
      payload: {
        action: "REPLY",
        reason: "Answer the question",
        text: "Danke für deine Frage!",
      },
    });

    expect(response.statusCode).toBe(202);
    expect(fakes.repository.requestModeration).toHaveBeenCalledWith(
      { userId, workspaceId },
      expect.objectContaining({
        action: "REPLY",
        text: "Danke für deine Frage!",
      }),
    );
  });

  it("previews and executes bulk moderation with per-item capability outcomes", async () => {
    const fakes = createFakes();
    const api = await testApi(fakes);
    const firstCommentId = "c1b49b87-94a8-4e64-85bd-46ad48769890";
    const secondCommentId = "c1b49b87-94a8-4e64-85bd-46ad48769891";
    fakes.repository.createBulkModerationPreview.mockResolvedValue({
      token: "p".repeat(43),
      expiresAt: "2026-08-19T00:05:00.000Z",
      action: "HIDE",
      items: [
        { commentId: firstCommentId, allowed: true, reason: null },
        {
          commentId: secondCommentId,
          allowed: false,
          reason: "Action HIDE is unavailable for this account",
        },
      ],
    });
    const preview = await api.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/comments/bulk/preview`,
      headers: {
        cookie: `__Host-socialman_session=${"t".repeat(43)}`,
        origin: "https://app.example.test",
      },
      payload: {
        commentIds: [firstCommentId, secondCommentId],
        action: "HIDE",
        reason: "Bulk spam cleanup",
      },
    });
    expect(preview.statusCode).toBe(200);
    expect(preview.json()).toMatchObject({
      data: { items: [{ allowed: true }, { allowed: false }] },
    });

    const results = [
      {
        commentId: firstCommentId,
        status: "QUEUED" as const,
        resourceId: "5af5e55d-c842-4dbc-b2a4-19a66f85a6be",
        error: null,
      },
      {
        commentId: secondCommentId,
        status: "SKIPPED" as const,
        resourceId: null,
        error: "Action HIDE is unavailable for this account",
      },
    ];
    fakes.repository.claimBulkModerationPreview.mockResolvedValue({
      id: "b4a66ca8-9c07-4f12-a09d-c01aed0cc7c9",
      action: "HIDE",
      reason: "Bulk spam cleanup",
      items: [
        { commentId: firstCommentId, allowed: true, reason: null },
        {
          commentId: secondCommentId,
          allowed: false,
          reason: "Action HIDE is unavailable for this account",
        },
      ],
      existingResult: null,
    });
    fakes.repository.completeBulkModerationPreview.mockResolvedValue(results);
    const execute = await api.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/comments/bulk/execute`,
      headers: {
        cookie: `__Host-socialman_session=${"t".repeat(43)}`,
        origin: "https://app.example.test",
        "idempotency-key": "bulk-moderation-test-0001",
      },
      payload: { previewToken: "p".repeat(43) },
    });

    expect(execute.statusCode).toBe(207);
    expect(execute.json()).toMatchObject({
      data: [{ status: "QUEUED" }, { status: "SKIPPED" }],
    });
    expect(fakes.repository.requestModeration).toHaveBeenCalledTimes(1);
  });

  it("queues schema-validated comment analysis with moderation permission", async () => {
    const fakes = createFakes();
    const api = await testApi(fakes);
    const commentId = "c1b49b87-94a8-4e64-85bd-46ad48769890";
    const response = await api.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/comments/${commentId}/analyze`,
      headers: {
        cookie: `__Host-socialman_session=${"t".repeat(43)}`,
        origin: "https://app.example.test",
      },
    });

    expect(response.statusCode).toBe(202);
    expect(fakes.auth.authorizeWorkspace).toHaveBeenCalledWith(
      principal,
      workspaceId,
      "COMMENTS_MODERATE",
    );
    expect(fakes.repository.requestCommentAnalysis).toHaveBeenCalledWith(
      { userId, workspaceId },
      expect.objectContaining({ commentId }),
    );
  });
});
