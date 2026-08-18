import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";

import type {
  AuthService,
  Permission,
  SessionPrincipal,
  WorkspaceMembership,
} from "@social-man/auth";
import {
  parseModerationCondition,
  type ModerationCondition,
} from "@social-man/automation-core";
import { DomainError, type UserId, type WorkspaceId } from "@social-man/shared";

const workspaceParamsSchema = z.object({ workspaceId: z.uuid() }).strict();
const notificationParamsSchema = workspaceParamsSchema
  .extend({ notificationId: z.uuid() })
  .strict();
const automationRuleParamsSchema = workspaceParamsSchema
  .extend({ ruleId: z.uuid() })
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
const createAutomationRuleSchema = z
  .object({
    name: z.string().trim().min(1).max(200),
    brandId: z.uuid().nullable().optional(),
    socialAccountId: z.uuid().nullable().optional(),
    priority: z.int().min(1).max(10_000).default(100),
    conditionTree: z.unknown(),
    action: z.enum(["IGNORE", "FLAG", "HIDE", "DELETE"]),
    minimumConfidence: z.number().min(0).max(1).nullable().optional(),
    automaticAllowed: z.boolean().default(false),
  })
  .strict();
const updateAutomationRuleSchema = z
  .object({
    enabled: z.boolean(),
    expectedUpdatedAt: z.iso.datetime({ offset: true }),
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
    readonly windowStart: string | null;
    readonly windowEnd: string | null;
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

export interface RateLimitBucketView {
  readonly id: string;
  readonly platform: string;
  readonly accountDisplayName: string | null;
  readonly quotaType: string;
  readonly limit: string | null;
  readonly remaining: string | null;
  readonly resetAt: string | null;
  readonly observedAt: string;
  readonly source: string;
}

export interface AutomationRuleView {
  readonly id: string;
  readonly name: string;
  readonly version: number;
  readonly brandId: string | null;
  readonly brandName: string | null;
  readonly socialAccountId: string | null;
  readonly accountDisplayName: string | null;
  readonly enabled: boolean;
  readonly priority: number;
  readonly conditionTree: ModerationCondition;
  readonly action: "IGNORE" | "FLAG" | "HIDE" | "DELETE";
  readonly minimumConfidence: number | null;
  readonly automaticAllowed: boolean;
  readonly matchedCount: number;
  readonly createdAt: string;
  readonly updatedAt: string;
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
  listRateLimits(
    actor: OperationsActor,
  ): Promise<readonly RateLimitBucketView[]>;
  listAutomationRules(
    actor: OperationsActor,
  ): Promise<readonly AutomationRuleView[]>;
  createAutomationRule(
    actor: OperationsActor,
    input: {
      readonly name: string;
      readonly brandId?: string | null;
      readonly socialAccountId?: string | null;
      readonly priority: number;
      readonly conditionTree: ModerationCondition;
      readonly action: "IGNORE" | "FLAG" | "HIDE" | "DELETE";
      readonly minimumConfidence?: number | null;
      readonly automaticAllowed: boolean;
      readonly correlationId: string;
    },
  ): Promise<AutomationRuleView>;
  setAutomationRuleEnabled(
    actor: OperationsActor,
    input: {
      readonly ruleId: string;
      readonly enabled: boolean;
      readonly expectedUpdatedAt: string;
      readonly correlationId: string;
    },
  ): Promise<AutomationRuleView>;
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

  api.get(`${base}/system/rate-limits`, async (request, reply) => {
    const params = parseOrThrow(workspaceParamsSchema, request.params);
    const actor = await authorize(
      request,
      options,
      params.workspaceId,
      "WORKSPACE_READ",
    );
    void reply.header("cache-control", "no-store");
    return { data: await options.repository.listRateLimits(actor) };
  });

  api.get(`${base}/automation/rules`, async (request, reply) => {
    const params = parseOrThrow(workspaceParamsSchema, request.params);
    const actor = await authorize(
      request,
      options,
      params.workspaceId,
      "WORKSPACE_READ",
    );
    void reply.header("cache-control", "no-store");
    return { data: await options.repository.listAutomationRules(actor) };
  });

  api.post(`${base}/automation/rules`, async (request, reply) => {
    requireTrustedOrigin(request, options.allowedOrigin);
    const params = parseOrThrow(workspaceParamsSchema, request.params);
    const body = parseOrThrow(createAutomationRuleSchema, request.body);
    let conditionTree: ModerationCondition;
    try {
      conditionTree = parseModerationCondition(body.conditionTree);
    } catch {
      throw new DomainError(
        "VALIDATION_ERROR",
        "Invalid or excessively complex automation condition",
      );
    }
    const actor = await authorize(
      request,
      options,
      params.workspaceId,
      "AUTOMATIONS_MANAGE",
    );
    const rule = await options.repository.createAutomationRule(actor, {
      name: body.name,
      priority: body.priority,
      conditionTree,
      action: body.action,
      automaticAllowed: body.automaticAllowed,
      ...(body.brandId === undefined ? {} : { brandId: body.brandId }),
      ...(body.socialAccountId === undefined
        ? {}
        : { socialAccountId: body.socialAccountId }),
      ...(body.minimumConfidence === undefined
        ? {}
        : { minimumConfidence: body.minimumConfidence }),
      correlationId: request.correlationId,
    });
    void reply.code(201);
    return { data: rule };
  });

  api.patch(`${base}/automation/rules/:ruleId`, async (request) => {
    requireTrustedOrigin(request, options.allowedOrigin);
    const params = parseOrThrow(automationRuleParamsSchema, request.params);
    const body = parseOrThrow(updateAutomationRuleSchema, request.body);
    const actor = await authorize(
      request,
      options,
      params.workspaceId,
      "AUTOMATIONS_MANAGE",
    );
    return {
      data: await options.repository.setAutomationRuleEnabled(actor, {
        ruleId: params.ruleId,
        enabled: body.enabled,
        expectedUpdatedAt: body.expectedUpdatedAt,
        correlationId: request.correlationId,
      }),
    };
  });
}
