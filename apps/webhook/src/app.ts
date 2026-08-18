import { createHash, timingSafeEqual } from "node:crypto";

import Fastify, { LogController, type FastifyInstance } from "fastify";
import { z } from "zod";

import {
  PlatformError,
  type VerifiedWebhookEvent,
  type WebhookOperations,
} from "@social-man/platform-core";

const PLATFORM_SCHEMA = z.enum(["facebook", "instagram"]);
const VERIFICATION_QUERY_SCHEMA = z.looseObject({
  "hub.mode": z.literal("subscribe"),
  "hub.verify_token": z.string().min(1).max(1_024),
  "hub.challenge": z.string().min(1).max(1_024),
});

export interface WebhookIngressResult {
  readonly matchedAccounts: number;
  readonly storedEvents: number;
  readonly duplicateEvents: number;
}

export interface WebhookIngressRepository {
  ingest(
    platform: "facebook" | "instagram",
    events: readonly VerifiedWebhookEvent[],
    rawBody: Uint8Array,
    receivedAt: Date,
  ): Promise<WebhookIngressResult>;
  ready(): Promise<void>;
}

export interface WebhookAppOptions {
  readonly operations: ReadonlyMap<"facebook" | "instagram", WebhookOperations>;
  readonly repository: WebhookIngressRepository;
  readonly verifyToken: string;
  readonly trustProxy?: boolean;
  readonly logger?: boolean | Readonly<Record<string, unknown>>;
}

function secretsEqual(left: string, right: string): boolean {
  const leftHash = createHash("sha256").update(left, "utf8").digest();
  const rightHash = createHash("sha256").update(right, "utf8").digest();
  return timingSafeEqual(leftHash, rightHash);
}

function stringHeaders(
  headers: Readonly<Record<string, string | readonly string[] | undefined>>,
): Readonly<Record<string, string | undefined>> {
  return Object.fromEntries(
    Object.entries(headers).map(([name, value]) => [
      name,
      typeof value === "string" ? value : undefined,
    ]),
  );
}

export async function createWebhookApp(
  options: WebhookAppOptions,
): Promise<FastifyInstance> {
  const app = Fastify({
    bodyLimit: 1024 * 1024,
    logController: new LogController({ disableRequestLogging: true }),
    logger: options.logger ?? false,
    trustProxy: options.trustProxy ?? false,
  });

  app.addContentTypeParser(
    "application/json",
    { parseAs: "buffer" },
    (_request, body, done) => {
      done(null, body);
    },
  );
  app.addHook("onSend", async (_request, reply) => {
    void reply.header("cache-control", "no-store");
    void reply.header("x-content-type-options", "nosniff");
  });

  app.get("/", () => ({ service: "social-man-webhook", status: "UP" }));
  app.get("/health", () => ({ status: "UP" }));
  app.get("/ready", async (_request, reply) => {
    try {
      await options.repository.ready();
      return { status: "UP" };
    } catch {
      void reply.code(503);
      return { status: "DOWN" };
    }
  });

  app.get("/webhooks/meta/:platform", async (request, reply) => {
    const platform = PLATFORM_SCHEMA.safeParse(
      (request.params as { readonly platform?: unknown }).platform,
    );
    const query = VERIFICATION_QUERY_SCHEMA.safeParse(request.query);
    if (
      !platform.success ||
      !query.success ||
      !secretsEqual(query.data["hub.verify_token"], options.verifyToken)
    ) {
      void reply.code(403);
      return { accepted: false };
    }
    void reply.type("text/plain; charset=utf-8");
    return query.data["hub.challenge"];
  });

  app.post("/webhooks/meta/:platform", async (request, reply) => {
    const platform = PLATFORM_SCHEMA.safeParse(
      (request.params as { readonly platform?: unknown }).platform,
    );
    if (!platform.success) {
      void reply.code(404);
      return { accepted: false };
    }
    const operation = options.operations.get(platform.data);
    if (operation === undefined || !Buffer.isBuffer(request.body)) {
      void reply.code(operation === undefined ? 404 : 415);
      return { accepted: false };
    }
    const receivedAt = new Date();
    try {
      const events = await operation.verifyAndParse({
        headers: stringHeaders(request.headers),
        rawBody: request.body,
        receivedAt: receivedAt.toISOString(),
      });
      const result = await options.repository.ingest(
        platform.data,
        events,
        request.body,
        receivedAt,
      );
      app.log.info(
        {
          platform: platform.data,
          requestId: request.id,
          eventCount: events.length,
          ...result,
        },
        "Verified webhook batch accepted",
      );
      return { accepted: true };
    } catch (error) {
      if (error instanceof PlatformError) {
        app.log.warn(
          {
            platform: platform.data,
            requestId: request.id,
            errorCategory: error.category,
          },
          "Webhook verification rejected",
        );
        void reply.code(error.category === "PERMISSION_ERROR" ? 403 : 400);
        return { accepted: false };
      }
      app.log.error(
        { platform: platform.data, requestId: request.id },
        "Webhook persistence failed",
      );
      void reply.code(503);
      return { accepted: false };
    }
  });

  await app.ready();
  return app;
}
