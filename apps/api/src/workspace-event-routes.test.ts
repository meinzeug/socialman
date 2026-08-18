import { afterEach, describe, expect, it, vi } from "vitest";

import { SessionTokenCodec } from "@social-man/auth";
import { ids } from "@social-man/shared";

import { createApi } from "./app.js";
import { formatSseEvent } from "./workspace-event-routes.js";

const apps: Awaited<ReturnType<typeof createApi>>[] = [];
const userId = ids.user("8c68022a-076f-4b8e-89a7-12fa96fb3b9a");
const workspaceId = ids.workspace("80e33247-6d86-443f-b8c5-06358af9700f");
const eventId = "37d75078-e802-47d7-9d95-d71d52e3d4b9";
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
const event = {
  id: eventId,
  name: "publish.completed",
  aggregateType: "publishing_target",
  aggregateId: "af521b85-846d-44a6-acf7-b8a4179d86d5",
  occurredAt: "2026-08-18T12:00:00.000Z",
} as const;

afterEach(async () => {
  await Promise.all(apps.splice(0).map(async (api) => api.close()));
});

async function testApi() {
  const auth = {
    login: vi.fn().mockResolvedValue({ token: "t".repeat(43), principal }),
    logout: vi.fn().mockResolvedValue(undefined),
    authenticate: vi.fn().mockResolvedValue(principal),
    listWorkspaces: vi.fn().mockResolvedValue([membership]),
    authorizeWorkspace: vi.fn().mockResolvedValue(membership),
  };
  const repository = {
    listEvents: vi.fn().mockResolvedValue({
      events: [event],
      cursor: eventId,
      resetRequired: false,
    }),
  };
  const api = await createApi({
    config: {
      appBaseUrl: "https://app.example.test",
      logLevel: "fatal",
      readinessTimeoutMs: 100,
      trustProxy: false,
    },
    auth: {
      service: auth,
      tokenCodec: new SessionTokenCodec("s".repeat(64)),
      cookieName: "__Host-socialman_session",
      cookieSecure: true,
      sessionTtlSeconds: 3_600,
    },
    workspaceEvents: {
      service: auth,
      repository,
      cookieName: "__Host-socialman_session",
    },
    logger: false,
    readinessProbes: [],
  });
  apps.push(api);
  return { api, auth, repository };
}

describe("workspace events", () => {
  it("returns a resumable tenant-authorized polling batch", async () => {
    const { api, auth, repository } = await testApi();
    const response = await api.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}/events?after=${eventId}&limit=20`,
      headers: { cookie: `__Host-socialman_session=${"t".repeat(43)}` },
    });

    expect(response.statusCode).toBe(200);
    expect(auth.authorizeWorkspace).toHaveBeenCalledWith(
      principal,
      workspaceId,
      "WORKSPACE_READ",
    );
    expect(repository.listEvents).toHaveBeenCalledWith(
      { userId, workspaceId },
      eventId,
      20,
    );
    expect(response.json()).toEqual({
      data: { events: [event], cursor: eventId, resetRequired: false },
    });
  });

  it("rejects malformed cursors without querying storage", async () => {
    const { api, repository } = await testApi();
    const response = await api.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}/events?after=not-a-uuid`,
      headers: { cookie: `__Host-socialman_session=${"t".repeat(43)}` },
    });

    expect(response.statusCode).toBe(400);
    expect(repository.listEvents).not.toHaveBeenCalled();
  });

  it("serializes SSE data on one safe JSON line", () => {
    const serialized = formatSseEvent({
      ...event,
      name: "comment.updated\nforged: line",
    });

    expect(serialized).toContain(`id: ${eventId}\n`);
    expect(serialized).toContain("event: workspace-event\n");
    expect(serialized).toContain("comment.updated\\nforged: line");
    expect(
      serialized.split("\n").filter((line) => line.startsWith("data:")),
    ).toHaveLength(1);
  });
});
