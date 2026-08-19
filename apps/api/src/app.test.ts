import { DomainError } from "@social-man/shared";
import { afterEach, describe, expect, it } from "vitest";

import { createApi } from "./app.js";
import type { ReadinessProbe } from "./readiness.js";

const apps: Awaited<ReturnType<typeof createApi>>[] = [];

async function testApi(
  probes: readonly ReadinessProbe[] = [],
  metrics?: { readonly enabled: boolean; readonly token: string },
) {
  const api = await createApi({
    config: {
      appBaseUrl: "http://localhost:3000",
      logLevel: "fatal",
      readinessTimeoutMs: 100,
      trustProxy: false,
      ...(metrics === undefined
        ? {}
        : {
            metricsEnabled: metrics.enabled,
            metricsBearerToken: metrics.token,
          }),
    },
    logger: false,
    readinessProbes: probes,
  });
  apps.push(api);
  return api;
}

afterEach(async () => {
  await Promise.all(apps.splice(0).map(async (api) => api.close()));
});

describe("Social MAN API shell", () => {
  it("serves a clear browser landing page at the API root", async () => {
    const api = await testApi();
    const response = await api.inject({ method: "GET", url: "/" });

    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toContain("text/html");
    expect(response.body).toContain("Social MAN API");
    expect(response.body).toContain("/health");
    expect(response.body).toContain("Web-Service");
  });

  it("returns liveness with security and correlation headers", async () => {
    const api = await testApi();
    const response = await api.inject({
      method: "GET",
      url: "/health",
      headers: {
        "x-correlation-id": "test-correlation",
        "x-request-id": "test-request",
      },
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers["x-content-type-options"]).toBe("nosniff");
    expect(response.headers["x-request-id"]).toBe("test-request");
    expect(response.headers["x-correlation-id"]).toBe("test-correlation");
    expect(response.json()).toMatchObject({
      service: "social-man-api",
      status: "ok",
    });
  });

  it("returns 503 and redacted checks when a required dependency is down", async () => {
    const api = await testApi([
      {
        name: "database",
        critical: true,
        check: () =>
          Promise.reject(
            new Error("postgresql://user:secret@localhost/socialman"),
          ),
      },
    ]);
    const response = await api.inject({ method: "GET", url: "/ready" });

    expect(response.statusCode).toBe(503);
    expect(response.json()).toMatchObject({
      status: "not_ready",
      checks: [{ name: "database", status: "DOWN" }],
    });
    expect(response.body).not.toContain("secret");
  });

  it("does not grant CORS to an unlisted origin", async () => {
    const api = await testApi();
    const response = await api.inject({
      method: "GET",
      url: "/health",
      headers: { origin: "https://attacker.invalid" },
    });

    expect(response.headers["access-control-allow-origin"]).toBeUndefined();
  });

  it("maps safe domain errors without exposing causes", async () => {
    const api = await testApi();
    api.get("/test/domain-error", () => {
      throw new DomainError("RATE_LIMIT", "Retry later", {
        cause: new Error("provider-token-secret"),
        retryable: true,
      });
    });

    const response = await api.inject({
      method: "GET",
      url: "/test/domain-error",
    });

    expect(response.statusCode).toBe(429);
    expect(response.json()).toMatchObject({
      error: {
        code: "RATE_LIMIT",
        message: "Retry later",
        retryable: true,
      },
    });
    expect(response.body).not.toContain("provider-token-secret");
  });

  it("replaces an unsafe caller-controlled request ID", async () => {
    const api = await testApi();
    const response = await api.inject({
      method: "GET",
      url: "/health",
      headers: { "x-request-id": "x".repeat(500) },
    });

    expect(response.headers["x-request-id"]).not.toBe("x".repeat(500));
    expect(response.headers["x-request-id"]).toMatch(
      /^[0-9a-f]{8}-[0-9a-f-]{27}$/u,
    );
  });

  it("keeps metrics disabled by default and authenticates enabled scrapes", async () => {
    const disabled = await testApi();
    expect(
      (await disabled.inject({ method: "GET", url: "/metrics" })).statusCode,
    ).toBe(404);

    const token = "metrics-test-token-that-is-long-enough";
    const enabled = await testApi([], { enabled: true, token });
    await enabled.inject({ method: "GET", url: "/health" });
    await enabled.inject({
      method: "GET",
      url: "/caller-controlled-resource-12345",
    });
    const denied = await enabled.inject({ method: "GET", url: "/metrics" });
    expect(denied.statusCode).toBe(401);
    expect(denied.body).not.toContain(token);

    const response = await enabled.inject({
      method: "GET",
      url: "/metrics",
      headers: { authorization: `Bearer ${token}` },
    });
    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toContain("text/plain");
    expect(response.body).toContain(
      'social_man_http_requests_total{method="GET",route="/health",status_code="200"} 1',
    );
    expect(response.body).not.toContain(token);
    expect(response.body).not.toContain("caller-controlled-resource-12345");
    expect(response.body).toContain('route="unmatched",status_code="404"');
  });
});
