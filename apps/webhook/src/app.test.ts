import { describe, expect, it, vi } from "vitest";

import {
  PlatformError,
  type WebhookOperations,
} from "@social-man/platform-core";

import { createWebhookApp, type WebhookIngressRepository } from "./app.js";

const verifyToken = "meta-webhook-token-at-least-32-characters";
const event = {
  verified: true,
  providerAccountId: "page-1",
  providerEventId: "comment-1",
  providerOccurredAt: "2026-08-18T12:00:00.000Z",
  eventType: "page.feed",
  deduplicationMaterial: "a".repeat(64),
  payload: { object: "page", field: "feed" },
  rejectionReason: null,
} as const;

function dependencies(overrides?: {
  readonly verificationError?: Error;
  readonly readinessError?: Error;
}) {
  const verifyAndParse = vi.fn<WebhookOperations["verifyAndParse"]>();
  if (overrides?.verificationError === undefined) {
    verifyAndParse.mockResolvedValue([event]);
  } else {
    verifyAndParse.mockRejectedValue(overrides.verificationError);
  }
  const ingest = vi.fn<WebhookIngressRepository["ingest"]>().mockResolvedValue({
    matchedAccounts: 1,
    storedEvents: 1,
    duplicateEvents: 0,
  });
  const ready = vi.fn<WebhookIngressRepository["ready"]>();
  if (overrides?.readinessError === undefined) {
    ready.mockResolvedValue(undefined);
  } else {
    ready.mockRejectedValue(overrides.readinessError);
  }
  return {
    operations: new Map<"facebook" | "instagram", WebhookOperations>([
      ["facebook", { verifyAndParse }],
      ["instagram", { verifyAndParse }],
    ]),
    repository: { ingest, ready },
    verifyAndParse,
    ingest,
  };
}

describe("webhook ingress", () => {
  it("answers a valid Meta verification challenge as plain text", async () => {
    const deps = dependencies();
    const app = await createWebhookApp({ ...deps, verifyToken });

    const response = await app.inject({
      method: "GET",
      url: `/webhooks/meta/facebook?hub.mode=subscribe&hub.verify_token=${verifyToken}&hub.challenge=challenge-123`,
    });

    expect(response.statusCode).toBe(200);
    expect(response.body).toBe("challenge-123");
    expect(response.headers["content-type"]).toContain("text/plain");
    await app.close();
  });

  it("does not reveal whether a malformed or incorrect verify token was used", async () => {
    const deps = dependencies();
    const app = await createWebhookApp({ ...deps, verifyToken });

    const response = await app.inject({
      method: "GET",
      url: "/webhooks/meta/facebook?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=x",
    });

    expect(response.statusCode).toBe(403);
    expect(response.json()).toEqual({ accepted: false });
    await app.close();
  });

  it("passes the exact request bytes to verification before persistence", async () => {
    const deps = dependencies();
    const app = await createWebhookApp({ ...deps, verifyToken });
    const payload = '{"object":"page","entry":[]}';

    const response = await app.inject({
      method: "POST",
      url: "/webhooks/meta/facebook",
      headers: {
        "content-type": "application/json",
        "x-hub-signature-256": `sha256=${"a".repeat(64)}`,
      },
      payload,
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ accepted: true });
    const verificationRequest = deps.verifyAndParse.mock.calls[0]?.[0];
    expect(
      Buffer.from(verificationRequest?.rawBody ?? []).toString("utf8"),
    ).toBe(payload);
    expect(deps.ingest).toHaveBeenCalledWith(
      "facebook",
      [event],
      expect.any(Buffer),
      expect.any(Date),
    );
    await app.close();
  });

  it("maps signature rejection to 403 without invoking persistence", async () => {
    const deps = dependencies({
      verificationError: new PlatformError(
        "PERMISSION_ERROR",
        "Invalid signature",
      ),
    });
    const app = await createWebhookApp({ ...deps, verifyToken });

    const response = await app.inject({
      method: "POST",
      url: "/webhooks/meta/instagram",
      headers: { "content-type": "application/json" },
      payload: "{}",
    });

    expect(response.statusCode).toBe(403);
    expect(deps.ingest).not.toHaveBeenCalled();
    await app.close();
  });

  it("reports database readiness failures without failing liveness", async () => {
    const deps = dependencies({ readinessError: new Error("unavailable") });
    const app = await createWebhookApp({ ...deps, verifyToken });

    expect((await app.inject({ url: "/health" })).statusCode).toBe(200);
    expect((await app.inject({ url: "/ready" })).statusCode).toBe(503);
    await app.close();
  });
});
