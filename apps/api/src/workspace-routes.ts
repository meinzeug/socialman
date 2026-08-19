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

const brandParamsSchema = workspaceParamsSchema
  .extend({ brandId: z.uuid() })
  .strict();

const contentParamsSchema = workspaceParamsSchema
  .extend({ contentId: z.uuid() })
  .strict();

const publishingParamsSchema = workspaceParamsSchema
  .extend({ publishingJobId: z.uuid() })
  .strict();

const publishingTargetParamsSchema = publishingParamsSchema
  .extend({ publishingTargetId: z.uuid() })
  .strict();

const commentParamsSchema = workspaceParamsSchema
  .extend({ commentId: z.uuid() })
  .strict();

const contentKindSchema = z.enum(["TEXT", "IMAGE", "VIDEO", "SHORT", "STORY"]);
const idempotencyKeySchema = z.string().trim().min(16).max(200);

const brandProfileBodySchema = z
  .object({
    name: z.string().trim().min(1).max(160),
    description: z.string().trim().max(5_000).nullable(),
    language: z.string().trim().min(2).max(35),
    tone: z.string().trim().min(1).max(80),
    doSay: z.array(z.string().trim().min(1).max(500)).max(50),
    dontSay: z.array(z.string().trim().min(1).max(500)).max(50),
    systemPrompt: z.string().trim().max(10_000).nullable(),
    responseExamples: z.array(z.string().trim().min(1).max(2_000)).max(50),
  })
  .strict();

const createContentBodySchema = z
  .object({
    brandId: z.uuid(),
    sourceMediaId: z.uuid().nullable().optional(),
    title: z.string().trim().min(1).max(500).nullable().optional(),
    text: z.string().max(100_000).default(""),
    variants: z
      .array(
        z
          .object({
            socialAccountId: z.uuid(),
            thumbnailMediaId: z.uuid().nullable().optional(),
            kind: contentKindSchema,
            title: z.string().trim().min(1).max(500).nullable().optional(),
            text: z.string().max(100_000).default(""),
            platformFields: z
              .record(z.string().max(100), z.unknown())
              .default({}),
          })
          .strict(),
      )
      .min(1)
      .max(50),
  })
  .strict();

const updateContentBodySchema = z
  .object({
    expectedVersion: z.int().positive(),
    title: z.string().trim().min(1).max(500).nullable().optional(),
    text: z.string().max(100_000),
    variants: z
      .array(
        z
          .object({
            id: z.uuid(),
            expectedVersion: z.int().positive(),
            title: z.string().trim().min(1).max(500).nullable(),
            text: z.string().max(100_000),
            platformFields: z.record(z.string().max(100), z.unknown()),
          })
          .strict(),
      )
      .max(50)
      .default([]),
  })
  .strict();

function validTimezone(value: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value }).format();
    return true;
  } catch {
    return false;
  }
}

const requestPublishBodySchema = z
  .object({
    scheduledAt: z.iso.datetime({ offset: true }).optional(),
    requestedZone: z
      .string()
      .min(1)
      .max(100)
      .refine(validTimezone, "Invalid IANA timezone")
      .optional(),
  })
  .strict()
  .superRefine((body, context) => {
    if (
      (body.scheduledAt === undefined) !==
      (body.requestedZone === undefined)
    ) {
      context.addIssue({
        code: "custom",
        message: "Scheduled publishing requires timestamp and IANA timezone",
      });
    }
  });

const listQuerySchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(100).default(30),
  })
  .strict();

const commentQuerySchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(100).default(50),
    needsReview: z.enum(["true", "false"]).optional(),
    unanswered: z.enum(["true", "false"]).optional(),
    platform: z.string().min(1).max(40).optional(),
    q: z.string().trim().min(1).max(200).optional(),
  })
  .strict();

const moderationBodySchema = z
  .object({
    action: z.enum(["IGNORE", "REPLY", "FLAG", "HIDE", "DELETE"]),
    reason: z.string().trim().min(1).max(1_000).default("Manual moderation"),
    text: z.string().trim().min(1).max(2_000).optional(),
  })
  .strict()
  .superRefine((body, context) => {
    if (body.action === "REPLY" && body.text === undefined) {
      context.addIssue({
        code: "custom",
        message: "Reply text is required",
        path: ["text"],
      });
    }
    if (body.action !== "REPLY" && body.text !== undefined) {
      context.addIssue({
        code: "custom",
        message: "Reply text is only accepted for reply actions",
        path: ["text"],
      });
    }
  });

const bulkModerationActionSchema = z.enum([
  "IGNORE",
  "FLAG",
  "HIDE",
  "DELETE",
  "ANALYZE",
]);

const bulkModerationPreviewBodySchema = z
  .object({
    commentIds: z.array(z.uuid()).min(1).max(100),
    action: bulkModerationActionSchema,
    reason: z.string().trim().min(1).max(1_000).default("Bulk moderation"),
  })
  .strict()
  .superRefine((body, context) => {
    if (new Set(body.commentIds).size !== body.commentIds.length) {
      context.addIssue({
        code: "custom",
        message: "Each comment can only appear once",
        path: ["commentIds"],
      });
    }
  });

const bulkModerationExecuteBodySchema = z
  .object({ previewToken: z.string().min(40).max(100) })
  .strict();

export type ContentKind = z.output<typeof contentKindSchema>;

export interface WorkspaceActor {
  readonly userId: UserId;
  readonly workspaceId: WorkspaceId;
}

export interface BrandSummary {
  readonly id: string;
  readonly name: string;
  readonly description: string | null;
  readonly language: string;
  readonly tone: string;
  readonly doSay: readonly string[];
  readonly dontSay: readonly string[];
  readonly systemPrompt: string | null;
  readonly responseExamples: readonly string[];
}

export interface BrandProfileInput {
  readonly name: string;
  readonly description: string | null;
  readonly language: string;
  readonly tone: string;
  readonly doSay: readonly string[];
  readonly dontSay: readonly string[];
  readonly systemPrompt: string | null;
  readonly responseExamples: readonly string[];
  readonly correlationId: string;
}

export interface CapabilitySummary {
  readonly key: string;
  readonly status: "SUPPORTED" | "RESTRICTED" | "UNSUPPORTED" | "UNKNOWN";
  readonly available: boolean;
  readonly reason: string | null;
}

export interface AccountSummary {
  readonly id: string;
  readonly brandId: string;
  readonly platform: string;
  readonly platformDisplayName: string;
  readonly displayName: string;
  readonly username: string | null;
  readonly accountType: string;
  readonly status:
    | "CONNECTING"
    | "ACTIVE"
    | "DEGRADED"
    | "REAUTHORIZATION_REQUIRED"
    | "REVOKED"
    | "DISCONNECTED";
  readonly grantedScopes: readonly string[];
  readonly tokenStatus:
    "VALID" | "EXPIRING" | "EXPIRED" | "REVOKED" | "MISSING" | "NOT_APPLICABLE";
  readonly tokenStatusReason: string | null;
  readonly accessExpiresAt: string | null;
  readonly lastSyncedAt: string | null;
  readonly commentLastSyncedAt: string | null;
  readonly commentLastFullSyncedAt: string | null;
  readonly commentNextSyncAt: string | null;
  readonly commentSyncFailureCount: number;
  readonly commentSyncError: string | null;
  readonly analyticsLastSyncedAt: string | null;
  readonly analyticsNextSyncAt: string | null;
  readonly analyticsSyncFailureCount: number;
  readonly analyticsSyncError: string | null;
  readonly capabilities: readonly CapabilitySummary[];
}

export interface ContentVariantView {
  readonly id: string;
  readonly socialAccountId: string;
  readonly thumbnailMediaId: string | null;
  readonly accountDisplayName: string;
  readonly platform: string;
  readonly kind: ContentKind;
  readonly title: string | null;
  readonly text: string;
  readonly platformFields: Readonly<Record<string, unknown>>;
  readonly version: number;
}

export interface ContentView {
  readonly id: string;
  readonly brandId: string;
  readonly brandName: string;
  readonly sourceMediaId: string | null;
  readonly status: "DRAFT" | "READY" | "SCHEDULED" | "ARCHIVED";
  readonly title: string | null;
  readonly text: string;
  readonly version: number;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly variants: readonly ContentVariantView[];
}

export interface PublishingTargetView {
  readonly id: string;
  readonly socialAccountId: string;
  readonly accountDisplayName: string;
  readonly platform: string;
  readonly status: string;
  readonly attemptCount: number;
  readonly maxAttempts: number;
  readonly lastErrorCategory: string | null;
  readonly lastErrorMessage: string | null;
  readonly publishedAt: string | null;
}

export interface PublishingJobView {
  readonly id: string;
  readonly contentItemId: string;
  readonly status: string;
  readonly scheduledAt: string | null;
  readonly requestedZone: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly targets: readonly PublishingTargetView[];
}

export interface DashboardView {
  readonly connectedAccounts: number;
  readonly postsToday: number;
  readonly scheduledPosts: number;
  readonly failedPublishingTargets: number;
  readonly newComments: number;
  readonly unansweredComments: number;
  readonly moderationQueue: number;
  readonly accountProblems: number;
  readonly unreadNotifications: number;
  readonly recentJobs: readonly PublishingJobView[];
}

export interface CommentAnalysisView {
  readonly classifications: readonly string[];
  readonly sentiment: string | null;
  readonly confidence: number | null;
  readonly toxicity: number | null;
  readonly spamProbability: number | null;
  readonly recommendedAction: string | null;
  readonly suggestedReply: string | null;
  readonly model: string;
  readonly completedAt: string | null;
}

export interface CommentView {
  readonly id: string;
  readonly platformCommentId: string;
  readonly socialAccountId: string;
  readonly accountDisplayName: string;
  readonly platform: string;
  readonly platformPostId: string | null;
  readonly authorName: string;
  readonly authorPlatformId: string;
  readonly text: string;
  readonly publishedAt: string;
  readonly likeCount: number | null;
  readonly status: string;
  readonly answered: boolean;
  readonly manuallyFlagged: boolean;
  readonly needsReview: boolean;
  readonly capabilities: {
    readonly reply: boolean;
    readonly hide: boolean;
    readonly delete: boolean;
  };
  readonly analysis: CommentAnalysisView | null;
}

export interface CommentFilters {
  readonly limit: number;
  readonly needsReview?: boolean;
  readonly unanswered?: boolean;
  readonly platform?: string;
  readonly query?: string;
}

export interface ModerationActionView {
  readonly id: string;
  readonly commentId: string;
  readonly action: "IGNORE" | "REPLY" | "FLAG" | "HIDE" | "DELETE";
  readonly status: string;
  readonly reason: string;
  readonly createdAt: string;
}

export type BulkModerationAction = z.output<typeof bulkModerationActionSchema>;

export interface BulkModerationPreviewItem {
  readonly commentId: string;
  readonly allowed: boolean;
  readonly reason: string | null;
}

export interface BulkModerationResultItem {
  readonly commentId: string;
  readonly status: "QUEUED" | "COMPLETED" | "SKIPPED" | "FAILED";
  readonly resourceId: string | null;
  readonly error: string | null;
}

export interface BulkModerationPreviewView {
  readonly token: string;
  readonly expiresAt: string;
  readonly action: BulkModerationAction;
  readonly items: readonly BulkModerationPreviewItem[];
}

export interface ClaimedBulkModerationPreview {
  readonly id: string;
  readonly action: BulkModerationAction;
  readonly reason: string;
  readonly items: readonly BulkModerationPreviewItem[];
  readonly existingResult: readonly BulkModerationResultItem[] | null;
}

export interface AIAnalysisRequestView {
  readonly id: string;
  readonly commentId: string;
  readonly status: string;
  readonly provider: string;
  readonly model: string;
  readonly createdAt: string;
}

export interface CreateContentInput {
  readonly brandId: string;
  readonly sourceMediaId?: string | null;
  readonly title?: string | null;
  readonly text: string;
  readonly variants: readonly {
    readonly socialAccountId: string;
    readonly thumbnailMediaId?: string | null;
    readonly kind: ContentKind;
    readonly title?: string | null;
    readonly text: string;
    readonly platformFields: Readonly<Record<string, unknown>>;
  }[];
  readonly correlationId: string;
}

export interface UpdateContentInput {
  readonly contentId: string;
  readonly expectedVersion: number;
  readonly title?: string | null;
  readonly text: string;
  readonly correlationId: string;
  readonly variants: readonly {
    readonly id: string;
    readonly expectedVersion: number;
    readonly title: string | null;
    readonly text: string;
    readonly platformFields: Readonly<Record<string, unknown>>;
  }[];
}

export interface RequestPublishInput {
  readonly contentId: string;
  readonly idempotencyKey: string;
  readonly scheduledAt?: string;
  readonly requestedZone?: string;
  readonly correlationId: string;
}

export interface PublishingTargetCommandInput {
  readonly publishingJobId: string;
  readonly publishingTargetId: string;
  readonly idempotencyKey: string;
  readonly correlationId: string;
}

export interface WorkspaceRepository {
  getDashboard(actor: WorkspaceActor): Promise<DashboardView>;
  listBrands(actor: WorkspaceActor): Promise<readonly BrandSummary[]>;
  createBrand(
    actor: WorkspaceActor,
    input: BrandProfileInput,
  ): Promise<BrandSummary>;
  updateBrand(
    actor: WorkspaceActor,
    brandId: string,
    input: BrandProfileInput,
  ): Promise<BrandSummary>;
  removeBrand(
    actor: WorkspaceActor,
    brandId: string,
    correlationId: string,
  ): Promise<void>;
  listAccounts(actor: WorkspaceActor): Promise<readonly AccountSummary[]>;
  listContent(
    actor: WorkspaceActor,
    limit: number,
  ): Promise<readonly ContentView[]>;
  createContent(
    actor: WorkspaceActor,
    input: CreateContentInput,
  ): Promise<ContentView>;
  updateContent(
    actor: WorkspaceActor,
    input: UpdateContentInput,
  ): Promise<ContentView>;
  requestPublish(
    actor: WorkspaceActor,
    input: RequestPublishInput,
  ): Promise<PublishingJobView>;
  listPublishingJobs(
    actor: WorkspaceActor,
    limit: number,
  ): Promise<readonly PublishingJobView[]>;
  getPublishingJob(
    actor: WorkspaceActor,
    publishingJobId: string,
  ): Promise<PublishingJobView>;
  retryPublishingTarget(
    actor: WorkspaceActor,
    input: PublishingTargetCommandInput,
  ): Promise<PublishingJobView>;
  cancelPublishingTarget(
    actor: WorkspaceActor,
    input: PublishingTargetCommandInput,
  ): Promise<PublishingJobView>;
  listComments(
    actor: WorkspaceActor,
    filters: CommentFilters,
  ): Promise<readonly CommentView[]>;
  requestModeration(
    actor: WorkspaceActor,
    input: {
      readonly commentId: string;
      readonly action: "IGNORE" | "REPLY" | "FLAG" | "HIDE" | "DELETE";
      readonly reason: string;
      readonly text?: string;
      readonly idempotencyKey: string;
      readonly correlationId: string;
    },
  ): Promise<ModerationActionView>;
  requestCommentAnalysis(
    actor: WorkspaceActor,
    input: {
      readonly commentId: string;
      readonly correlationId: string;
    },
  ): Promise<AIAnalysisRequestView>;
  createBulkModerationPreview(
    actor: WorkspaceActor,
    input: {
      readonly commentIds: readonly string[];
      readonly action: BulkModerationAction;
      readonly reason: string;
    },
  ): Promise<BulkModerationPreviewView>;
  claimBulkModerationPreview(
    actor: WorkspaceActor,
    token: string,
    idempotencyKey: string,
  ): Promise<ClaimedBulkModerationPreview>;
  completeBulkModerationPreview(
    actor: WorkspaceActor,
    previewId: string,
    idempotencyKey: string,
    result: readonly BulkModerationResultItem[],
    correlationId: string,
  ): Promise<readonly BulkModerationResultItem[]>;
}

export interface WorkspaceRoutesOptions {
  readonly service: Pick<AuthService, "authenticate" | "authorizeWorkspace">;
  readonly repository: WorkspaceRepository;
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

async function authorize(
  request: FastifyRequest,
  options: WorkspaceRoutesOptions,
  workspaceId: string,
  permission: Permission,
): Promise<{
  readonly actor: WorkspaceActor;
  readonly membership: WorkspaceMembership;
}> {
  const principal: SessionPrincipal = await options.service.authenticate(
    request.cookies[options.cookieName],
  );
  const membership = await options.service.authorizeWorkspace(
    principal,
    workspaceId,
    permission,
  );
  return {
    actor: { userId: principal.userId, workspaceId: membership.workspaceId },
    membership,
  };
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

export function registerWorkspaceRoutes(
  api: FastifyInstance,
  options: WorkspaceRoutesOptions,
): void {
  const base = "/api/v1/workspaces/:workspaceId";

  api.get(`${base}/dashboard`, async (request, reply) => {
    const params = parseOrThrow(workspaceParamsSchema, request.params);
    const { actor } = await authorize(
      request,
      options,
      params.workspaceId,
      "WORKSPACE_READ",
    );
    void reply.header("cache-control", "no-store");
    return { data: await options.repository.getDashboard(actor) };
  });

  api.get(`${base}/brands`, async (request, reply) => {
    const params = parseOrThrow(workspaceParamsSchema, request.params);
    const { actor } = await authorize(
      request,
      options,
      params.workspaceId,
      "WORKSPACE_READ",
    );
    void reply.header("cache-control", "no-store");
    return { data: await options.repository.listBrands(actor) };
  });

  api.post(`${base}/brands`, async (request, reply) => {
    requireTrustedOrigin(request, options.allowedOrigin);
    const params = parseOrThrow(workspaceParamsSchema, request.params);
    const body = parseOrThrow(brandProfileBodySchema, request.body);
    const { actor } = await authorize(
      request,
      options,
      params.workspaceId,
      "AI_MANAGE",
    );
    void reply.code(201).header("cache-control", "no-store");
    return {
      data: await options.repository.createBrand(actor, {
        ...body,
        correlationId: request.correlationId,
      }),
    };
  });

  api.put(`${base}/brands/:brandId`, async (request, reply) => {
    requireTrustedOrigin(request, options.allowedOrigin);
    const params = parseOrThrow(brandParamsSchema, request.params);
    const body = parseOrThrow(brandProfileBodySchema, request.body);
    const { actor } = await authorize(
      request,
      options,
      params.workspaceId,
      "AI_MANAGE",
    );
    void reply.header("cache-control", "no-store");
    return {
      data: await options.repository.updateBrand(actor, params.brandId, {
        ...body,
        correlationId: request.correlationId,
      }),
    };
  });

  api.delete(`${base}/brands/:brandId`, async (request, reply) => {
    requireTrustedOrigin(request, options.allowedOrigin);
    const params = parseOrThrow(brandParamsSchema, request.params);
    const { actor } = await authorize(
      request,
      options,
      params.workspaceId,
      "AI_MANAGE",
    );
    await options.repository.removeBrand(
      actor,
      params.brandId,
      request.correlationId,
    );
    return reply.code(204).send();
  });

  api.get(`${base}/accounts`, async (request, reply) => {
    const params = parseOrThrow(workspaceParamsSchema, request.params);
    const { actor } = await authorize(
      request,
      options,
      params.workspaceId,
      "WORKSPACE_READ",
    );
    void reply.header("cache-control", "no-store");
    return { data: await options.repository.listAccounts(actor) };
  });

  api.get(`${base}/content`, async (request, reply) => {
    const params = parseOrThrow(workspaceParamsSchema, request.params);
    const query = parseOrThrow(listQuerySchema, request.query);
    const { actor } = await authorize(
      request,
      options,
      params.workspaceId,
      "CONTENT_READ",
    );
    void reply.header("cache-control", "no-store");
    return { data: await options.repository.listContent(actor, query.limit) };
  });

  api.post(`${base}/content`, async (request, reply) => {
    requireTrustedOrigin(request, options.allowedOrigin);
    const params = parseOrThrow(workspaceParamsSchema, request.params);
    const body = parseOrThrow(createContentBodySchema, request.body);
    const { actor } = await authorize(
      request,
      options,
      params.workspaceId,
      "CONTENT_WRITE",
    );
    const content = await options.repository.createContent(actor, {
      brandId: body.brandId,
      ...(body.sourceMediaId === undefined
        ? {}
        : { sourceMediaId: body.sourceMediaId }),
      text: body.text,
      variants: body.variants.map((variant) => ({
        socialAccountId: variant.socialAccountId,
        ...(variant.thumbnailMediaId === undefined
          ? {}
          : { thumbnailMediaId: variant.thumbnailMediaId }),
        kind: variant.kind,
        text: variant.text,
        platformFields: variant.platformFields,
        ...(variant.title === undefined ? {} : { title: variant.title }),
      })),
      ...(body.title === undefined ? {} : { title: body.title }),
      correlationId: request.correlationId,
    });
    void reply.code(201);
    return { data: content };
  });

  api.patch(`${base}/content/:contentId`, async (request) => {
    requireTrustedOrigin(request, options.allowedOrigin);
    const params = parseOrThrow(contentParamsSchema, request.params);
    const body = parseOrThrow(updateContentBodySchema, request.body);
    const { actor } = await authorize(
      request,
      options,
      params.workspaceId,
      "CONTENT_WRITE",
    );
    return {
      data: await options.repository.updateContent(actor, {
        contentId: params.contentId,
        expectedVersion: body.expectedVersion,
        text: body.text,
        variants: body.variants,
        ...(body.title === undefined ? {} : { title: body.title }),
        correlationId: request.correlationId,
      }),
    };
  });

  api.post(`${base}/content/:contentId/publish`, async (request, reply) => {
    requireTrustedOrigin(request, options.allowedOrigin);
    const params = parseOrThrow(contentParamsSchema, request.params);
    const body = parseOrThrow(requestPublishBodySchema, request.body ?? {});
    const idempotencyKey = parseOrThrow(
      idempotencyKeySchema,
      request.headers["idempotency-key"],
    );
    const { actor } = await authorize(
      request,
      options,
      params.workspaceId,
      "CONTENT_PUBLISH",
    );
    const publishingJob = await options.repository.requestPublish(actor, {
      contentId: params.contentId,
      idempotencyKey,
      ...(body.scheduledAt === undefined
        ? {}
        : { scheduledAt: body.scheduledAt }),
      ...(body.requestedZone === undefined
        ? {}
        : { requestedZone: body.requestedZone }),
      correlationId: request.correlationId,
    });
    void reply.code(202);
    return { data: publishingJob };
  });

  api.get(`${base}/publishing`, async (request, reply) => {
    const params = parseOrThrow(workspaceParamsSchema, request.params);
    const query = parseOrThrow(listQuerySchema, request.query);
    const { actor } = await authorize(
      request,
      options,
      params.workspaceId,
      "CONTENT_READ",
    );
    void reply.header("cache-control", "no-store");
    return {
      data: await options.repository.listPublishingJobs(actor, query.limit),
    };
  });

  api.get(`${base}/publishing/:publishingJobId`, async (request, reply) => {
    const params = parseOrThrow(publishingParamsSchema, request.params);
    const { actor } = await authorize(
      request,
      options,
      params.workspaceId,
      "CONTENT_READ",
    );
    void reply.header("cache-control", "no-store");
    return {
      data: await options.repository.getPublishingJob(
        actor,
        params.publishingJobId,
      ),
    };
  });

  api.post(
    `${base}/publishing/:publishingJobId/targets/:publishingTargetId/retry`,
    async (request, reply) => {
      requireTrustedOrigin(request, options.allowedOrigin);
      const params = parseOrThrow(publishingTargetParamsSchema, request.params);
      const idempotencyKey = parseOrThrow(
        idempotencyKeySchema,
        request.headers["idempotency-key"],
      );
      const { actor } = await authorize(
        request,
        options,
        params.workspaceId,
        "CONTENT_PUBLISH",
      );
      const job = await options.repository.retryPublishingTarget(actor, {
        publishingJobId: params.publishingJobId,
        publishingTargetId: params.publishingTargetId,
        idempotencyKey,
        correlationId: request.correlationId,
      });
      void reply.code(202);
      return { data: job };
    },
  );

  api.post(
    `${base}/publishing/:publishingJobId/targets/:publishingTargetId/cancel`,
    async (request) => {
      requireTrustedOrigin(request, options.allowedOrigin);
      const params = parseOrThrow(publishingTargetParamsSchema, request.params);
      const idempotencyKey = parseOrThrow(
        idempotencyKeySchema,
        request.headers["idempotency-key"],
      );
      const { actor } = await authorize(
        request,
        options,
        params.workspaceId,
        "CONTENT_PUBLISH",
      );
      return {
        data: await options.repository.cancelPublishingTarget(actor, {
          publishingJobId: params.publishingJobId,
          publishingTargetId: params.publishingTargetId,
          idempotencyKey,
          correlationId: request.correlationId,
        }),
      };
    },
  );

  api.get(`${base}/comments`, async (request, reply) => {
    const params = parseOrThrow(workspaceParamsSchema, request.params);
    const query = parseOrThrow(commentQuerySchema, request.query);
    const { actor } = await authorize(
      request,
      options,
      params.workspaceId,
      "COMMENTS_READ",
    );
    void reply.header("cache-control", "no-store");
    return {
      data: await options.repository.listComments(actor, {
        limit: query.limit,
        ...(query.needsReview === undefined
          ? {}
          : { needsReview: query.needsReview === "true" }),
        ...(query.unanswered === undefined
          ? {}
          : { unanswered: query.unanswered === "true" }),
        ...(query.platform === undefined ? {} : { platform: query.platform }),
        ...(query.q === undefined ? {} : { query: query.q }),
      }),
    };
  });

  api.post(`${base}/comments/bulk/preview`, async (request, reply) => {
    requireTrustedOrigin(request, options.allowedOrigin);
    const params = parseOrThrow(workspaceParamsSchema, request.params);
    const body = parseOrThrow(bulkModerationPreviewBodySchema, request.body);
    const { actor } = await authorize(
      request,
      options,
      params.workspaceId,
      "COMMENTS_MODERATE",
    );
    void reply.header("cache-control", "no-store");
    return {
      data: await options.repository.createBulkModerationPreview(actor, body),
    };
  });

  api.post(`${base}/comments/bulk/execute`, async (request, reply) => {
    requireTrustedOrigin(request, options.allowedOrigin);
    const params = parseOrThrow(workspaceParamsSchema, request.params);
    const body = parseOrThrow(bulkModerationExecuteBodySchema, request.body);
    const idempotencyKey = parseOrThrow(
      idempotencyKeySchema,
      request.headers["idempotency-key"],
    );
    const { actor } = await authorize(
      request,
      options,
      params.workspaceId,
      "COMMENTS_MODERATE",
    );
    const preview = await options.repository.claimBulkModerationPreview(
      actor,
      body.previewToken,
      idempotencyKey,
    );
    let result = preview.existingResult;
    if (result === null) {
      const processed: BulkModerationResultItem[] = [];
      for (const [index, item] of preview.items.entries()) {
        if (!item.allowed) {
          processed.push({
            commentId: item.commentId,
            status: "SKIPPED",
            resourceId: null,
            error: item.reason,
          });
          continue;
        }
        try {
          if (preview.action === "ANALYZE") {
            const analysis = await options.repository.requestCommentAnalysis(
              actor,
              {
                commentId: item.commentId,
                correlationId: `${request.correlationId}:${String(index)}`,
              },
            );
            processed.push({
              commentId: item.commentId,
              status: analysis.status === "COMPLETED" ? "COMPLETED" : "QUEUED",
              resourceId: analysis.id,
              error: null,
            });
          } else {
            const action = await options.repository.requestModeration(actor, {
              commentId: item.commentId,
              action: preview.action,
              reason: preview.reason,
              idempotencyKey: `bulk:${preview.id}:${item.commentId}:${preview.action}`,
              correlationId: `${request.correlationId}:${String(index)}`,
            });
            processed.push({
              commentId: item.commentId,
              status: action.status === "COMPLETED" ? "COMPLETED" : "QUEUED",
              resourceId: action.id,
              error: null,
            });
          }
        } catch (error) {
          processed.push({
            commentId: item.commentId,
            status: "FAILED",
            resourceId: null,
            error:
              error instanceof DomainError
                ? error.message
                : "Item processing failed",
          });
        }
      }
      result = await options.repository.completeBulkModerationPreview(
        actor,
        preview.id,
        idempotencyKey,
        processed,
        request.correlationId,
      );
    }
    const hasPartial = result.some(
      (item) => item.status === "SKIPPED" || item.status === "FAILED",
    );
    void reply.code(hasPartial ? 207 : 202).header("cache-control", "no-store");
    return { data: result };
  });

  api.post(`${base}/comments/:commentId/moderation`, async (request, reply) => {
    requireTrustedOrigin(request, options.allowedOrigin);
    const params = parseOrThrow(commentParamsSchema, request.params);
    const body = parseOrThrow(moderationBodySchema, request.body);
    const idempotencyKey = parseOrThrow(
      idempotencyKeySchema,
      request.headers["idempotency-key"],
    );
    const { actor } = await authorize(
      request,
      options,
      params.workspaceId,
      "COMMENTS_MODERATE",
    );
    const action = await options.repository.requestModeration(actor, {
      commentId: params.commentId,
      action: body.action,
      reason: body.reason,
      idempotencyKey,
      ...(body.text === undefined ? {} : { text: body.text }),
      correlationId: request.correlationId,
    });
    void reply.code(action.status === "COMPLETED" ? 200 : 202);
    return { data: action };
  });

  api.post(`${base}/comments/:commentId/analyze`, async (request, reply) => {
    requireTrustedOrigin(request, options.allowedOrigin);
    const params = parseOrThrow(commentParamsSchema, request.params);
    const { actor } = await authorize(
      request,
      options,
      params.workspaceId,
      "COMMENTS_MODERATE",
    );
    const analysis = await options.repository.requestCommentAnalysis(actor, {
      commentId: params.commentId,
      correlationId: request.correlationId,
    });
    void reply.code(analysis.status === "COMPLETED" ? 200 : 202);
    return { data: analysis };
  });
}
