import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";

import type {
  AuthService,
  Permission,
  SessionPrincipal,
  WorkspaceMembership,
} from "@social-man/auth";
import { DomainError, type UserId, type WorkspaceId } from "@social-man/shared";

const workspaceParamsSchema = z.object({ workspaceId: z.uuid() }).strict();
const notificationParamsSchema = workspaceParamsSchema
  .extend({ notificationId: z.uuid() })
  .strict();
const limitQuerySchema = z
  .object({ limit: z.coerce.number().int().min(1).max(200).default(50) })
  .strict();
const dateRangeQuerySchema = z
  .object({
    from: z.iso.datetime({ offset: true }),
    to: z.iso.datetime({ offset: true }),
  })
  .strict()
  .superRefine((value, context) => {
    const from = Date.parse(value.from);
    const to = Date.parse(value.to);
    if (to <= from || to - from > 366 * 86_400_000) {
      context.addIssue({
        code: "custom",
        message: "Date range must be positive and at most 366 days",
        path: ["to"],
      });
    }
  });
const notificationQuerySchema = limitQuerySchema
  .extend({ status: z.enum(["UNREAD", "READ", "DISMISSED"]).optional() })
  .strict();
const searchQuerySchema = z
  .object({
    q: z.string().trim().min(2).max(200),
    limit: z.coerce.number().int().min(1).max(50).default(20),
  })
  .strict();

export interface OperationsActor {
  readonly userId: UserId;
  readonly workspaceId: WorkspaceId;
}

export interface CalendarEntryView {
  readonly id: string;
  readonly contentItemId: string;
  readonly contentTitle: string | null;
  readonly brandName: string;
  readonly status: string;
  readonly scheduledAt: string;
  readonly requestedZone: string | null;
  readonly targets: readonly {
    readonly id: string;
    readonly platform: string;
    readonly accountDisplayName: string;
    readonly status: string;
  }[];
}

export interface AnalyticsMetricView {
  readonly platform: string;
  readonly providerMetric: string;
  readonly normalizedName: string | null;
  readonly unit: string;
  readonly definition: string;
  readonly aggregationSafe: boolean;
  readonly total: string | null;
  readonly points: readonly {
    readonly subjectKey: string;
    readonly value: string;
    readonly observedAt: string;
  }[];
}

export interface AIUsageView {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly costMicros: string;
  readonly currency: string | null;
  readonly analysesCompleted: number;
  readonly groups: readonly {
    readonly provider: string;
    readonly model: string;
    readonly taskType: string;
    readonly inputTokens: number;
    readonly outputTokens: number;
    readonly costMicros: string;
  }[];
}

export interface NotificationView {
  readonly id: string;
  readonly severity: string;
  readonly status: string;
  readonly type: string;
  readonly title: string;
  readonly message: string;
  readonly actionUrl: string | null;
  readonly createdAt: string;
  readonly readAt: string | null;
}

export interface AuditEntryView {
  readonly id: string;
  readonly actorType: string;
  readonly actorName: string | null;
  readonly action: string;
  readonly resourceType: string;
  readonly resourceId: string | null;
  readonly reason: string | null;
  readonly correlationId: string;
  readonly occurredAt: string;
}

export interface SearchResultView {
  readonly id: string;
  readonly type: "ACCOUNT" | "COMMENT" | "CONTENT" | "POST" | "USER";
  readonly title: string;
  readonly subtitle: string | null;
  readonly href: string;
  readonly occurredAt: string | null;
}

export interface SystemStatusView {
  readonly outbox: Readonly<Record<string, number>>;
  readonly publishingQueued: number;
  readonly publishingFailed: number;
  readonly mediaProcessing: number;
  readonly mediaFailed: number;
  readonly expiringRateLimits: number;
  readonly lastEventAt: string | null;
}

export interface OperationsRepository {
  listCalendar(
    actor: OperationsActor,
    from: string,
    to: string,
  ): Promise<readonly CalendarEntryView[]>;
  getAnalytics(
    actor: OperationsActor,
    from: string,
    to: string,
  ): Promise<readonly AnalyticsMetricView[]>;
  getAIUsage(
    actor: OperationsActor,
    from: string,
    to: string,
  ): Promise<AIUsageView>;
  listNotifications(
    actor: OperationsActor,
    status: string | undefined,
    limit: number,
  ): Promise<readonly NotificationView[]>;
  markNotificationRead(
    actor: OperationsActor,
    notificationId: string,
    correlationId: string,
  ): Promise<NotificationView>;
  listAudit(
    actor: OperationsActor,
    limit: number,
  ): Promise<readonly AuditEntryView[]>;
  search(
    actor: OperationsActor,
    query: string,
    limit: number,
  ): Promise<readonly SearchResultView[]>;
  getSystemStatus(actor: OperationsActor): Promise<SystemStatusView>;
}

export interface OperationsRoutesOptions {
  readonly service: Pick<AuthService, "authenticate" | "authorizeWorkspace">;
  readonly repository: OperationsRepository;
  readonly allowedOrigin: string;
  readonly cookieName: string;
}

function singleHeader(
  value: string | readonly string[] | undefined,
): string | undefined {
  return typeof value === "string" ? value : value?.[0];
}

function requireTrustedOrigin(
  request: FastifyRequest,
  allowedOrigin: string,
): void {
  if (singleHeader(request.headers.origin) !== allowedOrigin) {
    throw new DomainError("PERMISSION_ERROR", "Request origin is not allowed");
  }
}

function parseOrThrow<Output>(
  schema: z.ZodType<Output>,
  value: unknown,
): Output {
  const result = schema.safeParse(value);
  if (!result.success) {
    throw new DomainError("VALIDATION_ERROR", "Invalid request");
  }
  return result.data;
}

async function authorize(
  request: FastifyRequest,
  options: OperationsRoutesOptions,
  workspaceId: string,
  permission: Permission,
): Promise<OperationsActor> {
  const principal: SessionPrincipal = await options.service.authenticate(
    request.cookies[options.cookieName],
  );
  const membership: WorkspaceMembership =
    await options.service.authorizeWorkspace(
      principal,
      workspaceId,
      permission,
    );
  return {
    userId: principal.userId,
    workspaceId: membership.workspaceId,
  };
}

export function registerOperationsRoutes(
  api: FastifyInstance,
  options: OperationsRoutesOptions,
): void {
  const base = "/api/v1/workspaces/:workspaceId";

  api.get(`${base}/calendar`, async (request, reply) => {
    const params = parseOrThrow(workspaceParamsSchema, request.params);
    const query = parseOrThrow(dateRangeQuerySchema, request.query);
    const actor = await authorize(
      request,
      options,
      params.workspaceId,
      "CONTENT_READ",
    );
    void reply.header("cache-control", "no-store");
    return {
      data: await options.repository.listCalendar(actor, query.from, query.to),
    };
  });

  api.get(`${base}/analytics`, async (request, reply) => {
    const params = parseOrThrow(workspaceParamsSchema, request.params);
    const query = parseOrThrow(dateRangeQuerySchema, request.query);
    const actor = await authorize(
      request,
      options,
      params.workspaceId,
      "ANALYTICS_READ",
    );
    void reply.header("cache-control", "no-store");
    return {
      data: await options.repository.getAnalytics(actor, query.from, query.to),
    };
  });

  api.get(`${base}/ai/usage`, async (request, reply) => {
    const params = parseOrThrow(workspaceParamsSchema, request.params);
    const query = parseOrThrow(dateRangeQuerySchema, request.query);
    const actor = await authorize(
      request,
      options,
      params.workspaceId,
      "WORKSPACE_READ",
    );
    void reply.header("cache-control", "no-store");
    return {
      data: await options.repository.getAIUsage(actor, query.from, query.to),
    };
  });

  api.get(`${base}/notifications`, async (request, reply) => {
    const params = parseOrThrow(workspaceParamsSchema, request.params);
    const query = parseOrThrow(notificationQuerySchema, request.query);
    const actor = await authorize(
      request,
      options,
      params.workspaceId,
      "WORKSPACE_READ",
    );
    void reply.header("cache-control", "no-store");
    return {
      data: await options.repository.listNotifications(
        actor,
        query.status,
        query.limit,
      ),
    };
  });

  api.patch(`${base}/notifications/:notificationId/read`, async (request) => {
    requireTrustedOrigin(request, options.allowedOrigin);
    const params = parseOrThrow(notificationParamsSchema, request.params);
    const actor = await authorize(
      request,
      options,
      params.workspaceId,
      "WORKSPACE_READ",
    );
    return {
      data: await options.repository.markNotificationRead(
        actor,
        params.notificationId,
        request.correlationId,
      ),
    };
  });

  api.get(`${base}/audit`, async (request, reply) => {
    const params = parseOrThrow(workspaceParamsSchema, request.params);
    const query = parseOrThrow(limitQuerySchema, request.query);
    const actor = await authorize(
      request,
      options,
      params.workspaceId,
      "WORKSPACE_READ",
    );
    void reply.header("cache-control", "no-store");
    return { data: await options.repository.listAudit(actor, query.limit) };
  });

  api.get(`${base}/search`, async (request, reply) => {
    const params = parseOrThrow(workspaceParamsSchema, request.params);
    const query = parseOrThrow(searchQuerySchema, request.query);
    const actor = await authorize(
      request,
      options,
      params.workspaceId,
      "WORKSPACE_READ",
    );
    void reply.header("cache-control", "no-store");
    return {
      data: await options.repository.search(actor, query.q, query.limit),
    };
  });

  api.get(`${base}/system`, async (request, reply) => {
    const params = parseOrThrow(workspaceParamsSchema, request.params);
    const actor = await authorize(
      request,
      options,
      params.workspaceId,
      "WORKSPACE_READ",
    );
    void reply.header("cache-control", "no-store");
    return { data: await options.repository.getSystemStatus(actor) };
  });
}
