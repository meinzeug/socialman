import { randomUUID, timingSafeEqual } from "node:crypto";

import cors from "@fastify/cors";
import cookie from "@fastify/cookie";
import helmet from "@fastify/helmet";
import rateLimit from "@fastify/rate-limit";
import Fastify, {
  type FastifyInstance,
  type FastifyRequest,
  type FastifyServerOptions,
  LogController,
} from "fastify";

import { DomainError } from "@social-man/shared";
import { PrometheusMetrics } from "@social-man/observability";

import {
  registerAISettingsRoutes,
  type AISettingsRoutesOptions,
} from "./ai-settings-routes.js";
import {
  registerOperationsRoutes,
  type OperationsRoutesOptions,
} from "./operations-routes.js";
import { registerAuthRoutes, type AuthRoutesOptions } from "./auth-routes.js";
import {
  registerMediaRoutes,
  type MediaRoutesOptions,
} from "./media-routes.js";
import {
  registerOAuthRoutes,
  type OAuthRoutesOptions,
} from "./oauth-routes.js";
import {
  registerPrivacyRoutes,
  type PrivacyRoutesOptions,
} from "./privacy-routes.js";
import { checkReadiness, type ReadinessProbe } from "./readiness.js";
import {
  registerWorkspaceRoutes,
  type WorkspaceRoutesOptions,
} from "./workspace-routes.js";
import {
  registerWorkspaceEventRoutes,
  type WorkspaceEventRoutesOptions,
} from "./workspace-event-routes.js";

declare module "fastify" {
  interface FastifyRequest {
    correlationId: string;
  }
}

const SAFE_REQUEST_ID = /^[A-Za-z0-9._:-]{1,128}$/u;
const API_LANDING_PAGE = `<!doctype html>
<html lang="de">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>Social MAN API</title>
  </head>
  <body>
    <main>
      <h1>Social MAN API</h1>
      <p>Der API-Server läuft. Die Social-MAN-Weboberfläche wird separat über den Web-Service bereitgestellt.</p>
      <ul>
        <li><a href="/health">Liveness prüfen</a></li>
        <li><a href="/ready">Abhängigkeiten prüfen</a></li>
      </ul>
    </main>
  </body>
</html>`;

export interface ApiConfig {
  readonly appBaseUrl: string;
  readonly logLevel: "fatal" | "error" | "warn" | "info" | "debug" | "trace";
  readonly readinessTimeoutMs: number;
  readonly trustProxy: boolean;
  readonly metricsEnabled?: boolean;
  readonly metricsBearerToken?: string;
}

export interface CreateApiOptions {
  readonly config: ApiConfig;
  readonly readinessProbes: readonly ReadinessProbe[];
  readonly auth?: Omit<AuthRoutesOptions, "allowedOrigin">;
  readonly aiSettings?: Omit<AISettingsRoutesOptions, "allowedOrigin">;
  readonly media?: Omit<MediaRoutesOptions, "allowedOrigin">;
  readonly oauth?: Omit<OAuthRoutesOptions, "allowedOrigin">;
  readonly privacy?: Omit<PrivacyRoutesOptions, "allowedOrigin">;
  readonly operations?: Omit<OperationsRoutesOptions, "allowedOrigin">;
  readonly workspaceEvents?: Omit<WorkspaceEventRoutesOptions, "allowedOrigin">;
  readonly workspace?: Omit<WorkspaceRoutesOptions, "allowedOrigin">;
  readonly logger?: FastifyServerOptions["logger"];
}

function safeHeaderValue(
  value: string | readonly string[] | undefined,
): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  const candidate = typeof value === "string" ? value : value[0];
  return candidate !== undefined && SAFE_REQUEST_ID.test(candidate)
    ? candidate
    : undefined;
}

function publicStatus(error: DomainError): number {
  switch (error.category) {
    case "AUTH_ERROR":
    case "TOKEN_EXPIRED":
      return 401;
    case "PERMISSION_ERROR":
      return 403;
    case "VALIDATION_ERROR":
      return 400;
    case "MEDIA_ERROR":
      return 422;
    case "RATE_LIMIT":
      return 429;
    case "NETWORK_ERROR":
    case "OUTCOME_UNKNOWN":
    case "PLATFORM_ERROR":
      return 502;
    case "UNKNOWN_ERROR":
      return 500;
  }
}

function requestIdFrom(request: FastifyRequest): string {
  return request.id;
}

export async function createApi(
  options: CreateApiOptions,
): Promise<FastifyInstance> {
  const allowedOrigin = new URL(options.config.appBaseUrl).origin;
  const logger = options.logger ?? {
    level: options.config.logLevel,
    redact: {
      censor: "[REDACTED]",
      paths: [
        "req.headers.authorization",
        "req.headers.cookie",
        "req.headers.x-api-key",
        "request.headers.authorization",
        "request.headers.cookie",
        "*.accessToken",
        "*.refreshToken",
        "*.secret",
        "*.password",
      ],
    },
  };
  const api = Fastify({
    bodyLimit: 1_048_576,
    genReqId: (request) =>
      safeHeaderValue(request.headers["x-request-id"]) ?? randomUUID(),
    logController: new LogController({ disableRequestLogging: true }),
    logger,
    trustProxy: options.config.trustProxy,
  });
  const metrics = new PrometheusMetrics();
  const requestStartedAt = new WeakMap<FastifyRequest, bigint>();

  await api.register(helmet, {
    contentSecurityPolicy: false,
  });
  await api.register(cors, {
    credentials: true,
    methods: ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    origin: (origin, callback) => {
      callback(null, origin === undefined || origin === allowedOrigin);
    },
  });
  await api.register(rateLimit, {
    max: 300,
    timeWindow: "1 minute",
  });
  if (options.auth !== undefined) {
    await api.register(cookie);
    registerAuthRoutes(api, {
      ...options.auth,
      allowedOrigin,
    });
  }
  if (options.workspace !== undefined) {
    if (options.auth === undefined) {
      throw new Error("Workspace routes require authentication routes");
    }
    registerWorkspaceRoutes(api, {
      ...options.workspace,
      allowedOrigin,
    });
  }
  if (options.aiSettings !== undefined) {
    if (options.auth === undefined) {
      throw new Error("AI settings routes require authentication routes");
    }
    registerAISettingsRoutes(api, {
      ...options.aiSettings,
      allowedOrigin,
    });
  }
  if (options.media !== undefined) {
    if (options.auth === undefined) {
      throw new Error("Media routes require authentication routes");
    }
    registerMediaRoutes(api, {
      ...options.media,
      allowedOrigin,
    });
  }
  if (options.operations !== undefined) {
    if (options.auth === undefined) {
      throw new Error("Operations routes require authentication routes");
    }
    registerOperationsRoutes(api, {
      ...options.operations,
      allowedOrigin,
    });
  }
  if (options.oauth !== undefined) {
    if (options.auth === undefined) {
      throw new Error("OAuth routes require authentication routes");
    }
    registerOAuthRoutes(api, {
      ...options.oauth,
      allowedOrigin,
    });
  }
  if (options.privacy !== undefined) {
    if (options.auth === undefined) {
      throw new Error("Privacy routes require authentication routes");
    }
    registerPrivacyRoutes(api, {
      ...options.privacy,
      allowedOrigin,
    });
  }
  if (options.workspaceEvents !== undefined) {
    if (options.auth === undefined) {
      throw new Error("Workspace event routes require authentication routes");
    }
    registerWorkspaceEventRoutes(api, {
      ...options.workspaceEvents,
      allowedOrigin,
    });
  }

  api.addHook("onRequest", async (request, reply) => {
    requestStartedAt.set(request, metrics.requestStarted());
    request.correlationId =
      safeHeaderValue(request.headers["x-correlation-id"]) ??
      requestIdFrom(request);
    void reply.header("x-request-id", requestIdFrom(request));
    void reply.header("x-correlation-id", request.correlationId);
  });

  api.addHook("onResponse", async (request, reply) => {
    const startedAt = requestStartedAt.get(request);
    if (startedAt !== undefined) {
      metrics.requestCompleted(
        startedAt,
        request.method,
        request.routeOptions.url ?? "unmatched",
        reply.statusCode,
      );
    }
    request.log.info({
      correlationId: request.correlationId,
      method: request.method,
      requestId: requestIdFrom(request),
      route: request.routeOptions.url,
      statusCode: reply.statusCode,
    });
  });

  api.get("/", async (_request, reply) => {
    void reply.header("cache-control", "no-store");
    return reply.type("text/html; charset=utf-8").send(API_LANDING_PAGE);
  });

  api.get("/health", () => ({
    service: "social-man-api",
    status: "ok",
    timestamp: new Date().toISOString(),
  }));

  api.get("/ready", async (_request, reply) => {
    const readiness = await checkReadiness(
      options.readinessProbes,
      options.config.readinessTimeoutMs,
    );
    void reply.code(readiness.ready ? 200 : 503);
    return {
      checks: readiness.checks,
      status: readiness.ready ? "ready" : "not_ready",
      timestamp: new Date().toISOString(),
    };
  });

  if (options.config.metricsEnabled === true) {
    const expectedToken = options.config.metricsBearerToken;
    if (expectedToken === undefined) {
      throw new Error("Enabled metrics require a bearer token");
    }
    api.get("/metrics", async (request, reply) => {
      const authorization = request.headers.authorization;
      const suppliedToken = authorization?.startsWith("Bearer ")
        ? authorization.slice("Bearer ".length)
        : "";
      const supplied = Buffer.from(suppliedToken);
      const expected = Buffer.from(expectedToken);
      if (
        supplied.length !== expected.length ||
        !timingSafeEqual(supplied, expected)
      ) {
        void reply.header("www-authenticate", 'Bearer realm="metrics"');
        void reply.code(401);
        return {
          error: {
            code: "AUTH_ERROR",
            message: "Metrics authentication failed",
            requestId: requestIdFrom(request),
            retryable: false,
          },
        };
      }
      void reply.header("cache-control", "no-store");
      return reply
        .type("text/plain; version=0.0.4; charset=utf-8")
        .send(metrics.render());
    });
  }

  api.setNotFoundHandler(async (request, reply) => {
    void reply.code(404);
    return {
      error: {
        code: "NOT_FOUND",
        message: "Resource not found",
        requestId: requestIdFrom(request),
        retryable: false,
      },
    };
  });

  api.setErrorHandler(async (error, request, reply) => {
    if (error instanceof DomainError) {
      request.log.warn({
        category: error.category,
        correlationId: request.correlationId,
        requestId: requestIdFrom(request),
        retryable: error.retryable,
      });
      void reply.code(publicStatus(error));
      return reply.send({
        error: {
          code: error.category,
          message: error.message,
          requestId: requestIdFrom(request),
          retryable: error.retryable,
        },
      });
    }

    const validationError =
      typeof error === "object" &&
      error !== null &&
      "validation" in error &&
      error.validation !== undefined;
    const errorCode =
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      typeof error.code === "string"
        ? error.code
        : undefined;
    request.log.error({
      correlationId: request.correlationId,
      errorCode,
      errorName: error instanceof Error ? error.name : "UnknownError",
      requestId: requestIdFrom(request),
    });
    void reply.code(validationError ? 400 : 500);
    return reply.send({
      error: {
        code: validationError ? "VALIDATION_ERROR" : "UNKNOWN_ERROR",
        message: validationError
          ? "Request validation failed"
          : "Internal server error",
        requestId: requestIdFrom(request),
        retryable: false,
      },
    });
  });

  return api;
}
