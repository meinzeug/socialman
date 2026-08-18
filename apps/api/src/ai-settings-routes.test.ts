import { afterEach, describe, expect, it, vi } from "vitest";

import { SessionTokenCodec } from "@social-man/auth";
import { ids } from "@social-man/shared";

import { createApi } from "./app.js";

const apps: Awaited<ReturnType<typeof createApi>>[] = [];
const workspaceId = ids.workspace("60e33247-6d86-443f-b8c5-06358af9700f");
const userId = ids.user("6c68022a-076f-4b8e-89a7-12fa96fb3b9a");
const providerId = "650bb7c1-c25b-40d3-9583-3a09b4c66ba6";
const principal = {
  sessionId: "a2656e5a-3d8e-4286-a3f3-68e79062641b",
  userId,
  normalizedEmail: "admin@example.test",
  displayName: "AI Admin",
  expiresAt: new Date("2026-08-19T00:00:00.000Z"),
} as const;
const membership = {
  workspaceId,
  workspaceSlug: "demo",
  workspaceName: "Demo Workspace",
  role: "ADMIN",
} as const;
const provider = {
  id: providerId,
  name: "OpenAI Production",
  providerType: "OPENAI" as const,
  endpoint: "https://api.openai.com/v1",
  model: "gpt-5-mini",
  temperature: 0.2,
  maxOutputTokens: 1_000,
  timeoutMs: 30_000,
  hasCredential: true,
  enabled: true,
  monthlyBudgetMicros: "25000000",
  budgetCurrency: "EUR",
  inputPriceMicrosPerMillion: "150000",
  outputPriceMicrosPerMillion: "600000",
  pricingCurrency: "EUR",
  pricingVersion: "manual-2026-08-18",
  createdAt: "2026-08-18T00:00:00.000Z",
  updatedAt: "2026-08-18T00:00:00.000Z",
};
const input = {
  name: provider.name,
  providerType: provider.providerType,
  endpoint: null,
  model: provider.model,
  temperature: provider.temperature,
  maxOutputTokens: provider.maxOutputTokens,
  timeoutMs: provider.timeoutMs,
  apiKey: "sk-test-secret",
  enabled: provider.enabled,
  monthlyBudgetMicros: 25_000_000,
  budgetCurrency: "EUR",
  inputPriceMicrosPerMillion: 150_000,
  outputPriceMicrosPerMillion: 600_000,
  pricingCurrency: "EUR",
  pricingVersion: "manual-2026-08-18",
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
    list: vi.fn().mockResolvedValue([provider]),
    create: vi.fn().mockResolvedValue(provider),
    update: vi.fn().mockResolvedValue(provider),
    remove: vi.fn().mockResolvedValue(undefined),
  };
  return { auth, repository };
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
    aiSettings: {
      service: values.auth,
      repository: values.repository,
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

describe("AI settings routes", () => {
  it("lists provider metadata without returning credentials", async () => {
    const values = fakes();
    const api = await testApi(values);
    const response = await api.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}/ai/providers`,
      headers: { cookie: `__Host-socialman_session=${"t".repeat(43)}` },
    });

    expect(response.statusCode).toBe(200);
    expect(values.auth.authorizeWorkspace).toHaveBeenCalledWith(
      principal,
      workspaceId,
      "WORKSPACE_READ",
    );
    expect(response.json()).toEqual({ data: [provider] });
    expect(response.body).not.toContain("sk-test-secret");
  });

  it("creates an encrypted-provider configuration through AI_MANAGE", async () => {
    const values = fakes();
    const api = await testApi(values);
    const response = await api.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/ai/providers`,
      headers: {
        cookie: `__Host-socialman_session=${"t".repeat(43)}`,
        origin: "https://app.example.test",
      },
      payload: input,
    });

    expect(response.statusCode).toBe(201);
    expect(values.auth.authorizeWorkspace).toHaveBeenCalledWith(
      principal,
      workspaceId,
      "AI_MANAGE",
    );
    expect(values.repository.create).toHaveBeenCalledWith(
      { userId, workspaceId },
      input,
      expect.any(String),
    );
    expect(response.body).not.toContain("sk-test-secret");
  });

  it("permits credential-preserving updates and rejects cross-site writes", async () => {
    const values = fakes();
    const api = await testApi(values);
    const updateInput = { ...input, apiKey: undefined };
    const accepted = await api.inject({
      method: "PUT",
      url: `/api/v1/workspaces/${workspaceId}/ai/providers/${providerId}`,
      headers: {
        cookie: `__Host-socialman_session=${"t".repeat(43)}`,
        origin: "https://app.example.test",
      },
      payload: updateInput,
    });
    const rejected = await api.inject({
      method: "DELETE",
      url: `/api/v1/workspaces/${workspaceId}/ai/providers/${providerId}`,
      headers: { cookie: `__Host-socialman_session=${"t".repeat(43)}` },
    });

    expect(accepted.statusCode).toBe(200);
    expect(values.repository.update).toHaveBeenCalledWith(
      { userId, workspaceId },
      providerId,
      updateInput,
      expect.any(String),
    );
    expect(rejected.statusCode).toBe(403);
    expect(values.repository.remove).not.toHaveBeenCalled();
  });

  it("requires a key when an official provider is created", async () => {
    const values = fakes();
    const api = await testApi(values);
    const response = await api.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/ai/providers`,
      headers: {
        cookie: `__Host-socialman_session=${"t".repeat(43)}`,
        origin: "https://app.example.test",
      },
      payload: { ...input, apiKey: undefined },
    });

    expect(response.statusCode).toBe(400);
    expect(values.repository.create).not.toHaveBeenCalled();
  });
});
