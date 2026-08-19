import { createHash, createHmac, timingSafeEqual } from "node:crypto";

import { z } from "zod";

import {
  PlatformError,
  type AnalyticsMetric,
  type AnalyticsQuery,
  type CommentModerationAction,
  type CommentMutationResult,
  type CursorPage,
  type ListCommentsRequest,
  type PlatformAdapter,
  type PlatformCallContext,
  type PublishMedia,
  type PublishRequest,
  type PublishResult,
  type RateLimitStatus,
  type ReplyToCommentRequest,
  type UnifiedPlatformComment,
  type VerifiedWebhookEvent,
  type WebhookVerificationRequest,
} from "@social-man/platform-core";

import {
  FACEBOOK_CAPABILITIES,
  INSTAGRAM_CAPABILITIES,
} from "./meta-capabilities.js";

const VERIFIED_AT = "2026-08-19";
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const PULL_URL_TTL_SECONDS = 60 * 60;
const CURSOR_MAX_BYTES = 32_768;
const WEBHOOK_MAX_BYTES = 1024 * 1024;
const INSTAGRAM_INSIGHTS_SOURCE =
  "https://www.postman.com/meta/instagram/documentation/6yqw8pt/instagram-api";
const FACEBOOK_INSIGHTS_SOURCE =
  "https://developers.facebook.com/docs/graph-api/reference/page/insights/";
const FACEBOOK_ACCOUNT_ANALYTICS_DEFINITION_VERSION =
  "meta-facebook-page-v26.0-2026-08-19";
const INSTAGRAM_ACCOUNT_ANALYTICS_DEFINITION_VERSION =
  "meta-instagram-v26.0-2026-08-18";
const INSTAGRAM_MEDIA_ANALYTICS_DEFINITION_VERSION =
  "meta-instagram-media-v26.0-2026-08-19";

const instagramFieldsSchema = z
  .object({
    shareToFeed: z.boolean().default(true),
  })
  .strict();
const facebookFieldsSchema = z.object({}).strict();
const identifierSchema = z.looseObject({
  id: z.string().min(1).max(500).optional(),
  post_id: z.string().min(1).max(500).optional(),
});
const facebookReelStartSchema = z.looseObject({
  video_id: z.string().min(1).max(500),
  upload_url: z.url().max(4_096),
});
const facebookReelTransferSchema = z.looseObject({
  success: z.literal(true),
});
const facebookReelFinishSchema = z.looseObject({
  success: z.literal(true),
  post_id: z.string().min(1).max(500).optional(),
});
const containerStatusSchema = z.looseObject({
  id: z.string().min(1).max(500).optional(),
  status_code: z
    .enum(["EXPIRED", "ERROR", "FINISHED", "IN_PROGRESS", "PUBLISHED"])
    .optional(),
  status: z.string().max(1_000).optional(),
});
const postStatusSchema = z.looseObject({
  id: z.string().min(1).max(500),
  permalink: z.url().max(4_096).optional(),
  permalink_url: z.url().max(4_096).optional(),
  timestamp: z.iso.datetime({ offset: true }).optional(),
  created_time: z.iso.datetime({ offset: true }).optional(),
});
const providerErrorSchema = z.looseObject({
  error: z
    .looseObject({
      code: z.number().int().optional(),
      error_subcode: z.number().int().optional(),
      type: z.string().max(100).optional(),
    })
    .optional(),
});
const pagingSchema = z
  .looseObject({
    cursors: z
      .looseObject({ after: z.string().min(1).max(2_000).optional() })
      .optional(),
    next: z.url().max(8_192).optional(),
  })
  .optional();
const postListSchema = z.looseObject({
  data: z.array(z.looseObject({ id: z.string().min(1).max(500) })).max(100),
  paging: pagingSchema,
});
const commentAuthorSchema = z.looseObject({
  id: z.string().min(1).max(500).optional(),
  name: z.string().max(500).optional(),
  username: z.string().max(500).optional(),
});
const commentItemSchema = z.looseObject({
  id: z.string().min(1).max(500),
  message: z.string().max(100_000).optional(),
  text: z.string().max(100_000).optional(),
  username: z.string().max(500).optional(),
  from: commentAuthorSchema.optional(),
  created_time: z.iso.datetime({ offset: true }).optional(),
  timestamp: z.iso.datetime({ offset: true }).optional(),
  like_count: z
    .number()
    .int()
    .nonnegative()
    .max(Number.MAX_SAFE_INTEGER)
    .optional(),
  is_hidden: z.boolean().optional(),
  hidden: z.boolean().optional(),
  parent: z.looseObject({ id: z.string().min(1).max(500) }).optional(),
});
const commentListSchema = z.looseObject({
  data: z.array(commentItemSchema).max(100),
  paging: pagingSchema,
});
const mutationSchema = z.looseObject({
  id: z.string().min(1).max(500).optional(),
  success: z.boolean().optional(),
});
const webhookValueSchema = z.record(z.string(), z.unknown());
const webhookPayloadSchema = z
  .object({
    object: z.enum(["page", "instagram"]),
    entry: z
      .array(
        z.looseObject({
          id: z.string().min(1).max(500),
          time: z.number().int().nonnegative().max(253_402_300_799).optional(),
          changes: z
            .array(
              z.looseObject({
                field: z.string().min(1).max(200),
                value: webhookValueSchema.optional(),
              }),
            )
            .max(100),
        }),
      )
      .max(100),
  })
  .strict();
const instagramInsightNameSchema = z.enum(["views", "reach", "profile_views"]);
const facebookInsightNameSchema = z.enum([
  "page_media_view",
  "page_post_engagements",
]);
const facebookInsightsSchema = z.looseObject({
  data: z
    .array(
      z.looseObject({
        id: z.string().max(1_000).optional(),
        name: facebookInsightNameSchema,
        period: z.literal("day"),
        values: z
          .array(
            z.looseObject({
              value: z.number().nonnegative(),
              end_time: z.string().min(1).max(100),
            }),
          )
          .max(100),
      }),
    )
    .max(2),
});
const instagramInsightsSchema = z.looseObject({
  data: z
    .array(
      z.looseObject({
        id: z.string().max(1_000).optional(),
        name: instagramInsightNameSchema,
        period: z.literal("day"),
        values: z
          .array(
            z.looseObject({
              value: z.number().nonnegative(),
              end_time: z.string().min(1).max(100),
            }),
          )
          .max(100),
      }),
    )
    .max(3),
});
const instagramMediaInsightNameSchema = z.enum(["shares", "comments"]);
const instagramMediaInsightsSchema = z.looseObject({
  data: z
    .array(
      z.looseObject({
        id: z.string().max(1_000).optional(),
        name: instagramMediaInsightNameSchema,
        period: z.literal("lifetime"),
        values: z
          .array(z.looseObject({ value: z.number().nonnegative() }))
          .min(1)
          .max(1),
      }),
    )
    .max(2),
});
const INSTAGRAM_ANALYTICS_METRICS = {
  views: {
    normalizedName: "VIEWS",
    definition:
      "Provider-defined Instagram professional-account views reported for the daily window.",
    aggregationSafe: true,
  },
  reach: {
    normalizedName: "REACH",
    definition:
      "Instagram accounts that uniquely viewed the professional account's media in the daily window.",
    aggregationSafe: false,
  },
  profile_views: {
    normalizedName: "PROFILE_VIEWS",
    definition:
      "Instagram professional-account profile views reported for the daily window.",
    aggregationSafe: true,
  },
} as const satisfies Readonly<
  Record<
    z.output<typeof instagramInsightNameSchema>,
    {
      readonly normalizedName: string;
      readonly definition: string;
      readonly aggregationSafe: boolean;
    }
  >
>;
const FACEBOOK_ANALYTICS_METRICS = {
  page_media_view: {
    normalizedName: "VIEWS",
    definition:
      "Facebook Page media views: the provider-defined number of times Page content was played or displayed in the daily window. It is not interchangeable with legacy impressions.",
    aggregationSafe: true,
  },
  page_post_engagements: {
    normalizedName: "ENGAGEMENTS",
    definition:
      "Facebook Page post engagements reported by Page Insights for the daily window.",
    aggregationSafe: true,
  },
} as const satisfies Readonly<
  Record<
    z.output<typeof facebookInsightNameSchema>,
    {
      readonly normalizedName: string;
      readonly definition: string;
      readonly aggregationSafe: boolean;
    }
  >
>;
const INSTAGRAM_MEDIA_ANALYTICS_METRICS = {
  shares: {
    normalizedName: "SHARES",
    definition:
      "Instagram's lifetime share count for one owned media object. This is not an account-level share total.",
  },
  comments: {
    normalizedName: "COMMENTS",
    definition:
      "Instagram's lifetime comment count for one owned media object. This is distinct from Social MAN's synchronized inbox count.",
  },
} as const satisfies Readonly<
  Record<
    z.output<typeof instagramMediaInsightNameSchema>,
    {
      readonly normalizedName: string;
      readonly definition: string;
    }
  >
>;
const metaUsageSchema = z.object({
  call_count: z.number().nonnegative().max(10_000).optional(),
  total_cputime: z.number().nonnegative().max(10_000).optional(),
  total_time: z.number().nonnegative().max(10_000).optional(),
});
const metaBusinessUsageSchema = z.record(
  z.string().min(1).max(200),
  z
    .array(
      metaUsageSchema.extend({
        type: z
          .string()
          .regex(/^[a-zA-Z0-9._:-]{1,60}$/u)
          .optional(),
        estimated_time_to_regain_access: z
          .number()
          .nonnegative()
          .max(525_600)
          .optional(),
      }),
    )
    .max(50),
);
const commentCursorSchema = z.discriminatedUnion("mode", [
  z
    .object({
      version: z.literal(1),
      mode: z.literal("POSTS"),
      after: z.string().min(1).max(2_000).nullable(),
    })
    .strict(),
  z
    .object({
      version: z.literal(1),
      mode: z.literal("COMMENTS"),
      postId: z.string().min(1).max(500),
      after: z.string().min(1).max(2_000).nullable(),
      remainingPosts: z.array(z.string().min(1).max(500)).max(100),
      postsAfter: z.string().min(1).max(2_000).nullable(),
    })
    .strict(),
  z
    .object({
      version: z.literal(1),
      mode: z.literal("REPLIES"),
      postId: z.string().min(1).max(500),
      parentId: z.string().min(1).max(500),
      remainingParentIds: z.array(z.string().min(1).max(500)).max(100),
      after: z.string().min(1).max(2_000).nullable(),
      commentsAfter: z.string().min(1).max(2_000).nullable(),
      remainingPosts: z.array(z.string().min(1).max(500)).max(100),
      postsAfter: z.string().min(1).max(2_000).nullable(),
    })
    .strict(),
]);

type MetaCommentCursor = z.output<typeof commentCursorSchema>;
type MetaComment = z.output<typeof commentItemSchema>;
const instagramStateSchema = z.discriminatedUnion("phase", [
  z
    .object({
      kind: z.literal("meta-instagram-publish-v1"),
      phase: z.literal("CONTAINER"),
      containerId: z.string().min(1).max(500),
      createdAt: z.iso.datetime({ offset: true }),
    })
    .strict(),
  z
    .object({
      kind: z.literal("meta-instagram-publish-v1"),
      phase: z.literal("PUBLISHING"),
      containerId: z.string().min(1).max(500),
      startedAt: z.iso.datetime({ offset: true }),
    })
    .strict(),
]);
const facebookStateSchema = z
  .object({
    kind: z.literal("meta-facebook-publish-v1"),
    phase: z.literal("PUBLISHING"),
    startedAt: z.iso.datetime({ offset: true }),
  })
  .strict();
const facebookReelStateSchema = z.discriminatedUnion("phase", [
  z
    .object({
      kind: z.literal("meta-facebook-reel-v1"),
      phase: z.literal("STARTING"),
      startedAt: z.iso.datetime({ offset: true }),
    })
    .strict(),
  z
    .object({
      kind: z.literal("meta-facebook-reel-v1"),
      phase: z.literal("TRANSFER"),
      videoId: z.string().min(1).max(500),
      uploadUrl: z.url().max(4_096),
      createdAt: z.iso.datetime({ offset: true }),
    })
    .strict(),
  z
    .object({
      kind: z.literal("meta-facebook-reel-v1"),
      phase: z.literal("UPLOADED"),
      videoId: z.string().min(1).max(500),
      uploadedAt: z.iso.datetime({ offset: true }),
    })
    .strict(),
  z
    .object({
      kind: z.literal("meta-facebook-reel-v1"),
      phase: z.literal("FINISHING"),
      videoId: z.string().min(1).max(500),
      startedAt: z.iso.datetime({ offset: true }),
    })
    .strict(),
]);

type FacebookReelState = z.output<typeof facebookReelStateSchema>;

export interface MetaCredentialProvider {
  getCredential(context: PlatformCallContext): Promise<{
    readonly accessToken: string;
    readonly providerAccountId: string;
  }>;
}

export interface MetaPlatformAdapterOptions {
  readonly platform: "facebook" | "instagram";
  readonly appSecret: string;
  readonly credentials: MetaCredentialProvider;
  readonly graphVersion?: string;
  readonly fetch?: typeof fetch;
  readonly now?: () => Date;
}

async function boundedJson(response: Response): Promise<unknown> {
  const advertised = Number(response.headers.get("content-length"));
  if (Number.isFinite(advertised) && advertised > MAX_RESPONSE_BYTES) {
    throw new Error("Meta response exceeds the size limit");
  }
  if (response.body === null) throw new Error("Meta response body is missing");
  const reader: ReadableStreamDefaultReader<Uint8Array> = (
    response.body as ReadableStream<Uint8Array>
  ).getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const result = await reader.read();
    if (result.done) break;
    total += result.value.byteLength;
    if (total > MAX_RESPONSE_BYTES) {
      await reader.cancel();
      throw new Error("Meta response exceeds the size limit");
    }
    chunks.push(result.value);
  }
  const body = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return JSON.parse(new TextDecoder().decode(body)) as unknown;
}

function retryAfter(response: Response): Date | undefined {
  const value = Number(response.headers.get("retry-after"));
  return Number.isFinite(value) && value >= 0
    ? new Date(Date.now() + value * 1_000)
    : undefined;
}

async function metaError(
  response: Response,
  operation: string,
  outcomeMayBeUnknown: boolean,
): Promise<PlatformError> {
  let code: number | undefined;
  let subcode: number | undefined;
  try {
    const parsed = providerErrorSchema.safeParse(await boundedJson(response));
    if (parsed.success) {
      code = parsed.data.error?.code;
      subcode = parsed.data.error?.error_subcode;
    }
  } catch {
    // Provider bodies are optional and never copied into public errors.
  }
  const providerCode =
    code === undefined
      ? `HTTP_${String(response.status)}`
      : `META_${String(code)}${subcode === undefined ? "" : `_${String(subcode)}`}`;
  if (response.status === 401 || code === 190) {
    return new PlatformError(
      "TOKEN_EXPIRED",
      `${operation} authorization expired`,
      {
        providerCode,
        retryable: false,
      },
    );
  }
  if (response.status === 429 || code === 4 || code === 17 || code === 32) {
    const reset = retryAfter(response);
    return new PlatformError("RATE_LIMIT", `${operation} rate limit reached`, {
      providerCode,
      retryable: true,
      ...(reset === undefined ? {} : { retryAfter: reset }),
    });
  }
  if (response.status === 403 || code === 10 || code === 200) {
    return new PlatformError(
      "PERMISSION_ERROR",
      `${operation} is not permitted`,
      {
        providerCode,
        retryable: false,
      },
    );
  }
  if (outcomeMayBeUnknown && response.status >= 500) {
    return new PlatformError(
      "OUTCOME_UNKNOWN",
      `${operation} outcome requires manual reconciliation`,
      { providerCode, retryable: false },
    );
  }
  return new PlatformError(
    response.status >= 500 ? "NETWORK_ERROR" : "PLATFORM_ERROR",
    `${operation} failed with HTTP ${String(response.status)}`,
    { providerCode, retryable: response.status >= 500 },
  );
}

async function requestJson<Output>(
  request: typeof fetch,
  url: URL,
  init: RequestInit,
  schema: z.ZodType<Output>,
  operation: string,
  outcomeMayBeUnknown = false,
): Promise<Output> {
  let response: Response;
  try {
    response = await request(url, { ...init, redirect: "error" });
  } catch (error) {
    throw new PlatformError(
      outcomeMayBeUnknown ? "OUTCOME_UNKNOWN" : "NETWORK_ERROR",
      outcomeMayBeUnknown
        ? `${operation} outcome requires manual reconciliation`
        : `${operation} request failed`,
      { cause: error, retryable: !outcomeMayBeUnknown },
    );
  }
  if (!response.ok) {
    throw await metaError(response, operation, outcomeMayBeUnknown);
  }
  const contentType = response.headers.get("content-type") ?? "";
  if (!contentType.toLowerCase().includes("application/json")) {
    throw new PlatformError(
      outcomeMayBeUnknown ? "OUTCOME_UNKNOWN" : "PLATFORM_ERROR",
      `${operation} returned an invalid content type`,
      { retryable: false },
    );
  }
  let raw: unknown;
  try {
    raw = await boundedJson(response);
  } catch (error) {
    throw new PlatformError(
      outcomeMayBeUnknown ? "OUTCOME_UNKNOWN" : "PLATFORM_ERROR",
      `${operation} returned an invalid response`,
      { cause: error, retryable: false },
    );
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    throw new PlatformError(
      outcomeMayBeUnknown ? "OUTCOME_UNKNOWN" : "PLATFORM_ERROR",
      `${operation} returned an invalid response`,
      { retryable: false },
    );
  }
  return parsed.data;
}

function onlyMedia(request: PublishRequest): PublishMedia {
  const media = request.media[0];
  if (media === undefined || request.media.length !== 1) {
    throw new PlatformError(
      "VALIDATION_ERROR",
      "Meta publishing requires exactly one media asset",
    );
  }
  return media;
}

function requireCheckpoint(
  context: PlatformCallContext,
): NonNullable<PlatformCallContext["checkpointProviderOperation"]> {
  if (context.checkpointProviderOperation === undefined) {
    throw new PlatformError(
      "PLATFORM_ERROR",
      "Meta publishing checkpoint storage is unavailable",
    );
  }
  return async (state) => {
    await context.checkpointProviderOperation?.(state);
  };
}

function validatedFacebookReelUploadUrl(value: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new PlatformError(
      "PLATFORM_ERROR",
      "Facebook returned an invalid Reel upload URL",
    );
  }
  if (
    url.protocol !== "https:" ||
    url.hostname !== "rupload.facebook.com" ||
    (url.port !== "" && url.port !== "443") ||
    url.username !== "" ||
    url.password !== "" ||
    !url.pathname.startsWith("/video-upload/")
  ) {
    throw new PlatformError(
      "PLATFORM_ERROR",
      "Facebook returned an untrusted Reel upload URL",
    );
  }
  return url;
}

function decodeCommentCursor(value: string | undefined): MetaCommentCursor {
  if (value === undefined) {
    return { version: 1, mode: "POSTS", after: null };
  }
  if (Buffer.byteLength(value, "utf8") > CURSOR_MAX_BYTES) {
    throw new PlatformError(
      "VALIDATION_ERROR",
      "Meta comment cursor is too large",
    );
  }
  try {
    const decoded = Buffer.from(value, "base64url").toString("utf8");
    if (Buffer.byteLength(decoded, "utf8") > CURSOR_MAX_BYTES) {
      throw new Error("decoded cursor is too large");
    }
    const parsed = commentCursorSchema.safeParse(JSON.parse(decoded));
    if (parsed.success) return parsed.data;
  } catch {
    // Every malformed cursor receives the same public validation error.
  }
  throw new PlatformError("VALIDATION_ERROR", "Meta comment cursor is invalid");
}

function encodeCommentCursor(value: MetaCommentCursor | null): string | null {
  if (value === null) return null;
  const encoded = Buffer.from(JSON.stringify(value), "utf8").toString(
    "base64url",
  );
  if (Buffer.byteLength(encoded, "utf8") > CURSOR_MAX_BYTES) {
    throw new PlatformError(
      "PLATFORM_ERROR",
      "Meta comment cursor exceeded its size limit",
    );
  }
  return encoded;
}

function nextAfter(paging: z.output<typeof pagingSchema>): string | null {
  return paging?.next === undefined ? null : (paging.cursors?.after ?? null);
}

function nextPostState(
  remainingPosts: readonly string[],
  postsAfter: string | null,
): MetaCommentCursor | null {
  const [postId, ...rest] = remainingPosts;
  if (postId !== undefined) {
    return {
      version: 1,
      mode: "COMMENTS",
      postId,
      after: null,
      remainingPosts: rest,
      postsAfter,
    };
  }
  return postsAfter === null
    ? null
    : { version: 1, mode: "POSTS", after: postsAfter };
}

function unifiedComment(
  comment: MetaComment,
  platform: "facebook" | "instagram",
  postId: string,
  parentId: string | null,
): UnifiedPlatformComment {
  const publishedAt = comment.created_time ?? comment.timestamp;
  if (publishedAt === undefined) {
    throw new PlatformError(
      "PLATFORM_ERROR",
      "Meta comment omitted its publication timestamp",
    );
  }
  const authorName =
    comment.from?.name ??
    comment.from?.username ??
    comment.username ??
    `${platform} user`;
  const actualParentId = comment.parent?.id ?? parentId;
  const hidden = comment.is_hidden ?? comment.hidden ?? false;
  return {
    platformCommentId: comment.id,
    platformPostId: postId,
    platformThreadId: actualParentId ?? comment.id,
    interactionType: actualParentId === null ? "COMMENT" : "REPLY",
    authorPlatformId: comment.from?.id ?? `${platform}:unknown:${comment.id}`,
    authorName,
    text: comment.message ?? comment.text ?? "",
    publishedAt,
    updatedAt: null,
    parentPlatformCommentId: actualParentId,
    likeCount: comment.like_count ?? null,
    providerState: hidden ? "HIDDEN" : "PUBLISHED",
    raw: {
      source: "meta-graph-api",
      hidden,
    },
  };
}

export class MetaPlatformAdapter implements PlatformAdapter {
  public readonly metadata;
  public readonly capabilities;
  public readonly webhooks;
  public readonly rateLimits;
  private readonly request: typeof fetch;
  private readonly graphVersion: string;
  private readonly now: () => Date;
  private readonly usageByCredential = new Map<
    string,
    readonly RateLimitStatus[]
  >();

  public constructor(private readonly options: MetaPlatformAdapterOptions) {
    if (options.appSecret.length < 16) {
      throw new Error("Meta app secret must contain at least 16 characters");
    }
    if (
      options.graphVersion !== undefined &&
      !/^v\d{1,2}\.0$/u.test(options.graphVersion)
    ) {
      throw new Error("Meta Graph API version is invalid");
    }
    this.graphVersion = options.graphVersion ?? "v26.0";
    const providerRequest = options.fetch ?? fetch;
    this.request = async (input, init) => {
      const response = await providerRequest(input, init);
      this.captureUsageHeaders(init?.headers, response.headers);
      return response;
    };
    this.now = options.now ?? (() => new Date());
    this.capabilities =
      options.platform === "facebook"
        ? FACEBOOK_CAPABILITIES
        : INSTAGRAM_CAPABILITIES;
    this.metadata = {
      slug: options.platform,
      displayName:
        options.platform === "facebook" ? "Facebook Pages" : "Instagram",
      adapterVersion: "0.1.0",
      apiVersion: this.graphVersion,
      capabilityVerifiedAt: VERIFIED_AT,
      mock: false,
    } as const;
    this.webhooks = {
      verifyAndParse: async (
        request: WebhookVerificationRequest,
      ): Promise<readonly VerifiedWebhookEvent[]> =>
        await this.verifyAndParseWebhook(request),
    };
    this.rateLimits = {
      getStatus: async (
        context: PlatformCallContext,
      ): Promise<readonly RateLimitStatus[]> => {
        const credential =
          await this.options.credentials.getCredential(context);
        return (
          this.usageByCredential.get(
            this.credentialDigest(credential.accessToken),
          ) ?? []
        );
      },
    };
  }

  private captureUsageHeaders(
    requestHeaders: RequestInit["headers"],
    responseHeaders: Headers,
  ): void {
    const authorization = new Headers(requestHeaders).get("authorization");
    if (authorization?.startsWith("Bearer ") !== true) return;
    const accessToken = authorization.slice("Bearer ".length);
    if (accessToken.length === 0) return;
    const observedAt = this.now().toISOString();
    const statuses = [
      ...this.parseUsageHeader(
        "app",
        responseHeaders.get("x-app-usage"),
        observedAt,
      ),
      ...this.parseUsageHeader(
        "page",
        responseHeaders.get("x-page-usage"),
        observedAt,
      ),
      ...this.parseBusinessUsageHeader(
        responseHeaders.get("x-business-use-case-usage"),
        observedAt,
      ),
    ];
    if (statuses.length === 0) return;
    const key = this.credentialDigest(accessToken);
    this.usageByCredential.delete(key);
    this.usageByCredential.set(key, statuses);
    if (this.usageByCredential.size > 10_000) {
      const oldest = this.usageByCredential.keys().next().value;
      if (typeof oldest === "string") this.usageByCredential.delete(oldest);
    }
  }

  private parseUsageHeader(
    scope: "app" | "page",
    header: string | null,
    observedAt: string,
  ): readonly RateLimitStatus[] {
    if (header === null || Buffer.byteLength(header, "utf8") > 4_096) return [];
    let raw: unknown;
    try {
      raw = JSON.parse(header) as unknown;
    } catch {
      return [];
    }
    const parsed = metaUsageSchema.safeParse(raw);
    if (!parsed.success) return [];
    return Object.entries(parsed.data).flatMap(([dimension, value]) => {
      if (typeof value !== "number") return [];
      return [
        {
          bucketKey: `meta:${scope}:${dimension}`,
          limit: 100,
          remaining: Math.max(0, 100 - Math.ceil(value)),
          resetAt: null,
          observedAt,
          source: "HEADER" as const,
        },
      ];
    });
  }

  private parseBusinessUsageHeader(
    header: string | null,
    observedAt: string,
  ): readonly RateLimitStatus[] {
    if (header === null || Buffer.byteLength(header, "utf8") > 32_768)
      return [];
    let raw: unknown;
    try {
      raw = JSON.parse(header) as unknown;
    } catch {
      return [];
    }
    const parsed = metaBusinessUsageSchema.safeParse(raw);
    if (!parsed.success) return [];
    const pressure = new Map<string, number>();
    for (const entries of Object.values(parsed.data)) {
      for (const entry of entries) {
        const type = entry.type ?? "general";
        for (const dimension of [
          "call_count",
          "total_cputime",
          "total_time",
        ] as const) {
          const value = entry[dimension];
          if (value === undefined) continue;
          const key = `meta:business:${type}:${dimension}`;
          pressure.set(key, Math.max(pressure.get(key) ?? 0, value));
        }
      }
    }
    return [...pressure.entries()].map(([bucketKey, value]) => ({
      bucketKey,
      limit: 100,
      remaining: Math.max(0, 100 - Math.ceil(value)),
      resetAt: null,
      observedAt,
      source: "HEADER" as const,
    }));
  }

  private credentialDigest(accessToken: string): string {
    return createHash("sha256").update(accessToken).digest("hex");
  }

  private verifyAndParseWebhook(
    request: WebhookVerificationRequest,
  ): Promise<readonly VerifiedWebhookEvent[]> {
    if (request.rawBody.byteLength > WEBHOOK_MAX_BYTES) {
      throw new PlatformError(
        "VALIDATION_ERROR",
        "Meta webhook payload exceeds the size limit",
      );
    }
    const signature = Object.entries(request.headers).find(
      ([name]) => name.toLowerCase() === "x-hub-signature-256",
    )?.[1];
    if (signature === undefined || !/^sha256=[a-f\d]{64}$/iu.test(signature)) {
      throw new PlatformError(
        "PERMISSION_ERROR",
        "Meta webhook signature is missing or invalid",
      );
    }
    const expected = createHmac("sha256", this.options.appSecret)
      .update(request.rawBody)
      .digest();
    const supplied = Buffer.from(signature.slice("sha256=".length), "hex");
    if (
      supplied.byteLength !== expected.byteLength ||
      !timingSafeEqual(supplied, expected)
    ) {
      throw new PlatformError(
        "PERMISSION_ERROR",
        "Meta webhook signature is invalid",
      );
    }

    let json: unknown;
    try {
      json = JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(request.rawBody),
      ) as unknown;
    } catch (error) {
      throw new PlatformError(
        "VALIDATION_ERROR",
        "Meta webhook payload is not valid JSON",
        { cause: error, retryable: false },
      );
    }
    const parsed = webhookPayloadSchema.safeParse(json);
    if (!parsed.success) {
      throw new PlatformError(
        "VALIDATION_ERROR",
        "Meta webhook payload has an invalid shape",
      );
    }
    const expectedObject =
      this.options.platform === "facebook" ? "page" : "instagram";
    if (parsed.data.object !== expectedObject) {
      throw new PlatformError(
        "VALIDATION_ERROR",
        "Meta webhook object does not match the callback endpoint",
      );
    }

    const bodySha256 = createHash("sha256")
      .update(request.rawBody)
      .digest("hex");
    const events: VerifiedWebhookEvent[] = [];
    parsed.data.entry.forEach((entry, entryIndex) => {
      entry.changes.forEach((change, changeIndex) => {
        const candidateId =
          change.value?.["id"] ?? change.value?.["comment_id"];
        events.push({
          verified: true,
          providerAccountId: entry.id,
          providerEventId:
            typeof candidateId === "string" && candidateId.length > 0
              ? candidateId.slice(0, 500)
              : null,
          providerOccurredAt:
            entry.time === undefined
              ? null
              : new Date(entry.time * 1_000).toISOString(),
          eventType: `${parsed.data.object}.${change.field}`,
          deduplicationMaterial: createHash("sha256")
            .update(
              `${bodySha256}:${String(entryIndex)}:${String(changeIndex)}`,
            )
            .digest("hex"),
          payload: {
            object: parsed.data.object,
            entryId: entry.id,
            field: change.field,
            value: change.value ?? {},
          },
          rejectionReason: null,
        });
      });
    });
    return Promise.resolve(events);
  }

  public getCapabilities(): Promise<typeof this.capabilities> {
    return Promise.resolve(this.capabilities);
  }

  public readonly publishing = {
    mediaUrlTtlSeconds: PULL_URL_TTL_SECONDS,
    publish: async (
      context: PlatformCallContext,
      request: PublishRequest,
    ): Promise<PublishResult> =>
      this.options.platform === "facebook"
        ? await this.publishFacebook(context, request)
        : await this.publishInstagram(context, request),
    getPublishStatus: async (
      context: PlatformCallContext,
      platformPostId: string,
    ): Promise<PublishResult> => {
      const credential = await this.options.credentials.getCredential(context);
      const url = this.graphUrl(platformPostId);
      url.searchParams.set(
        "fields",
        this.options.platform === "facebook"
          ? "id,permalink_url,created_time"
          : "id,permalink,timestamp",
      );
      const post = await requestJson(
        this.request,
        url,
        {
          headers: { authorization: `Bearer ${credential.accessToken}` },
          signal: context.signal,
        },
        postStatusSchema,
        "Meta publication status",
      );
      return {
        status: "PUBLISHED",
        platformPostId: post.id,
        platformUrl: post.permalink_url ?? post.permalink ?? null,
        providerRequestId: null,
        raw: {
          publishedAt:
            post.created_time ?? post.timestamp ?? this.now().toISOString(),
        },
      };
    },
  } as const;

  public readonly comments = {
    list: async (
      context: PlatformCallContext,
      request: ListCommentsRequest,
    ): Promise<CursorPage<UnifiedPlatformComment>> =>
      await this.listComments(context, request),
    reply: async (
      context: PlatformCallContext,
      request: ReplyToCommentRequest,
    ): Promise<CommentMutationResult> =>
      await this.replyToComment(context, request),
    moderate: async (
      context: PlatformCallContext,
      platformCommentId: string,
      action: CommentModerationAction,
    ): Promise<CommentMutationResult> =>
      await this.moderateComment(context, platformCommentId, action),
  } as const;

  public readonly analytics = {
    query: async (
      context: PlatformCallContext,
      query: AnalyticsQuery,
    ): Promise<readonly AnalyticsMetric[]> =>
      await this.queryMetaAnalytics(context, query),
  } as const;

  private async publishFacebook(
    context: PlatformCallContext,
    request: PublishRequest,
  ): Promise<PublishResult> {
    const fields = facebookFieldsSchema.safeParse(request.platformFields);
    if (!fields.success) {
      throw new PlatformError(
        "VALIDATION_ERROR",
        "Facebook platform fields are invalid",
      );
    }
    if (request.kind === "SHORT") {
      return await this.publishFacebookReel(context, request);
    }
    if (facebookStateSchema.safeParse(context.providerOperationState).success) {
      throw new PlatformError(
        "OUTCOME_UNKNOWN",
        "Facebook publish outcome requires manual reconciliation",
        { retryable: false },
      );
    }
    if (context.providerOperationState !== undefined) {
      throw new PlatformError(
        "PLATFORM_ERROR",
        "Facebook publishing checkpoint is invalid",
      );
    }
    let edge: string;
    const body = new URLSearchParams();
    if (request.kind === "TEXT") {
      if (request.media.length !== 0 || request.text.trim().length === 0) {
        throw new PlatformError(
          "VALIDATION_ERROR",
          "Facebook text posts require text and no media",
        );
      }
      edge = "feed";
      body.set("message", request.text);
    } else if (request.kind === "IMAGE") {
      const media = onlyMedia(request);
      if (!new Set(["image/jpeg", "image/png"]).has(media.mimeType)) {
        throw new PlatformError(
          "MEDIA_ERROR",
          "Facebook image publishing requires JPEG or PNG",
        );
      }
      edge = "photos";
      body.set("url", media.downloadUrl);
      body.set("caption", request.text);
      body.set("published", "true");
    } else if (request.kind === "VIDEO") {
      const media = onlyMedia(request);
      if (media.mimeType !== "video/mp4") {
        throw new PlatformError(
          "MEDIA_ERROR",
          "Facebook video publishing requires MP4",
        );
      }
      edge = "videos";
      body.set("file_url", media.downloadUrl);
      body.set("description", request.text);
      body.set("published", "true");
      if (request.title !== null && request.title.trim().length > 0) {
        body.set("title", request.title);
      }
    } else {
      throw new PlatformError(
        "VALIDATION_ERROR",
        "This Facebook adapter does not support the requested content kind",
      );
    }
    const credential = await this.options.credentials.getCredential(context);
    await requireCheckpoint(context)({
      kind: "meta-facebook-publish-v1",
      phase: "PUBLISHING",
      startedAt: this.now().toISOString(),
    });
    const result = await requestJson(
      this.request,
      this.graphUrl(`${credential.providerAccountId}/${edge}`),
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${credential.accessToken}`,
          "content-type": "application/x-www-form-urlencoded",
        },
        body,
        signal: context.signal,
      },
      identifierSchema,
      "Facebook publish",
      true,
    );
    const id = result.post_id ?? result.id;
    if (id === undefined) {
      throw new PlatformError(
        "OUTCOME_UNKNOWN",
        "Facebook publish returned no post identifier",
        { retryable: false },
      );
    }
    return {
      status: "PUBLISHED",
      platformPostId: id,
      platformUrl: `https://www.facebook.com/${encodeURIComponent(id)}`,
      providerRequestId: null,
      raw: { publishedAt: this.now().toISOString(), edge },
    };
  }

  private async publishFacebookReel(
    context: PlatformCallContext,
    request: PublishRequest,
  ): Promise<PublishResult> {
    const media = onlyMedia(request);
    if (media.mimeType !== "video/mp4") {
      throw new PlatformError(
        "MEDIA_ERROR",
        "Facebook Reel publishing requires MP4",
      );
    }
    const credential = await this.options.credentials.getCredential(context);
    let state = facebookReelStateSchema.safeParse(
      context.providerOperationState,
    );
    if (context.providerOperationState !== undefined && !state.success) {
      throw new PlatformError(
        "PLATFORM_ERROR",
        "Facebook Reel publishing checkpoint is invalid",
      );
    }
    if (!state.success) {
      await requireCheckpoint(context)({
        kind: "meta-facebook-reel-v1",
        phase: "STARTING",
        startedAt: this.now().toISOString(),
      });
      const body = new URLSearchParams({ upload_phase: "start" });
      const started = await requestJson(
        this.request,
        this.graphUrl(`${credential.providerAccountId}/video_reels`),
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${credential.accessToken}`,
            "content-type": "application/x-www-form-urlencoded",
          },
          body,
          signal: context.signal,
        },
        facebookReelStartSchema,
        "Facebook Reel upload start",
        true,
      );
      validatedFacebookReelUploadUrl(started.upload_url);
      const checkpoint = {
        kind: "meta-facebook-reel-v1",
        phase: "TRANSFER",
        videoId: started.video_id,
        uploadUrl: started.upload_url,
        createdAt: this.now().toISOString(),
      } as const;
      await requireCheckpoint(context)(checkpoint);
      state = facebookReelStateSchema.safeParse(checkpoint);
    }
    if (!state.success) {
      throw new PlatformError("PLATFORM_ERROR", "Facebook Reel state failed");
    }
    if (state.data.phase === "STARTING") {
      throw new PlatformError(
        "OUTCOME_UNKNOWN",
        "Facebook Reel upload-start outcome requires manual reconciliation",
        { retryable: false },
      );
    }
    if (state.data.phase === "FINISHING") {
      throw new PlatformError(
        "OUTCOME_UNKNOWN",
        "Facebook Reel publish outcome requires manual reconciliation",
        { retryable: false },
      );
    }
    let uploadedState: FacebookReelState = state.data;
    if (state.data.phase === "TRANSFER") {
      const uploadUrl = validatedFacebookReelUploadUrl(state.data.uploadUrl);
      await requestJson(
        this.request,
        uploadUrl,
        {
          method: "POST",
          headers: {
            authorization: `OAuth ${credential.accessToken}`,
            file_url: media.downloadUrl,
          },
          signal: context.signal,
        },
        facebookReelTransferSchema,
        "Facebook Reel media transfer",
      );
      uploadedState = {
        kind: "meta-facebook-reel-v1",
        phase: "UPLOADED",
        videoId: state.data.videoId,
        uploadedAt: this.now().toISOString(),
      };
      await requireCheckpoint(context)(uploadedState);
    }
    if (uploadedState.phase !== "UPLOADED") {
      throw new PlatformError("PLATFORM_ERROR", "Facebook Reel state failed");
    }
    await requireCheckpoint(context)({
      kind: "meta-facebook-reel-v1",
      phase: "FINISHING",
      videoId: uploadedState.videoId,
      startedAt: this.now().toISOString(),
    });
    const body = new URLSearchParams({
      upload_phase: "finish",
      video_id: uploadedState.videoId,
      video_state: "PUBLISHED",
      description: request.text,
    });
    if (request.title !== null && request.title.trim().length > 0) {
      body.set("title", request.title);
    }
    const finished = await requestJson(
      this.request,
      this.graphUrl(`${credential.providerAccountId}/video_reels`),
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${credential.accessToken}`,
          "content-type": "application/x-www-form-urlencoded",
        },
        body,
        signal: context.signal,
      },
      facebookReelFinishSchema,
      "Facebook Reel publish",
      true,
    );
    const platformPostId = finished.post_id ?? uploadedState.videoId;
    return {
      status: "PUBLISHED",
      platformPostId,
      platformUrl: `https://www.facebook.com/${encodeURIComponent(platformPostId)}`,
      providerRequestId: null,
      raw: {
        publishedAt: this.now().toISOString(),
        videoId: uploadedState.videoId,
      },
    };
  }

  private async publishInstagram(
    context: PlatformCallContext,
    request: PublishRequest,
  ): Promise<PublishResult> {
    const fields = instagramFieldsSchema.safeParse(request.platformFields);
    if (!fields.success) {
      throw new PlatformError(
        "VALIDATION_ERROR",
        "Instagram platform fields are invalid",
      );
    }
    const media = onlyMedia(request);
    this.validateInstagramMedia(request, media);
    const credential = await this.options.credentials.getCredential(context);
    let state = instagramStateSchema.safeParse(context.providerOperationState);
    if (context.providerOperationState !== undefined && !state.success) {
      throw new PlatformError(
        "PLATFORM_ERROR",
        "Instagram publishing checkpoint is invalid",
      );
    }
    if (!state.success) {
      const body = new URLSearchParams();
      body.set("caption", request.text.slice(0, 2_200));
      if (request.kind === "IMAGE") {
        body.set("image_url", media.downloadUrl);
      } else {
        body.set("video_url", media.downloadUrl);
        body.set("media_type", request.kind === "STORY" ? "STORIES" : "REELS");
        if (request.kind !== "STORY") {
          body.set("share_to_feed", String(fields.data.shareToFeed));
        }
      }
      if (request.thumbnail !== null && request.kind !== "STORY") {
        if (request.thumbnail.mimeType !== "image/jpeg") {
          throw new PlatformError(
            "MEDIA_ERROR",
            "Instagram Reel covers must be JPEG images",
          );
        }
        body.set("cover_url", request.thumbnail.downloadUrl);
      }
      const created = await requestJson(
        this.request,
        this.graphUrl(`${credential.providerAccountId}/media`),
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${credential.accessToken}`,
            "content-type": "application/x-www-form-urlencoded",
          },
          body,
          signal: context.signal,
        },
        identifierSchema,
        "Instagram media-container creation",
        true,
      );
      if (created.id === undefined) {
        throw new PlatformError(
          "OUTCOME_UNKNOWN",
          "Instagram returned no media-container identifier",
          { retryable: false },
        );
      }
      const checkpoint = {
        kind: "meta-instagram-publish-v1",
        phase: "CONTAINER",
        containerId: created.id,
        createdAt: this.now().toISOString(),
      } as const;
      await requireCheckpoint(context)(checkpoint);
      state = instagramStateSchema.safeParse(checkpoint);
    }
    if (!state.success) {
      throw new PlatformError("PLATFORM_ERROR", "Instagram state failed");
    }
    if (state.data.phase === "PUBLISHING") {
      throw new PlatformError(
        "OUTCOME_UNKNOWN",
        "Instagram media-publish outcome requires manual reconciliation",
        { retryable: false },
      );
    }
    const statusUrl = this.graphUrl(state.data.containerId);
    statusUrl.searchParams.set("fields", "id,status_code,status");
    const status = await requestJson(
      this.request,
      statusUrl,
      {
        headers: { authorization: `Bearer ${credential.accessToken}` },
        signal: context.signal,
      },
      containerStatusSchema,
      "Instagram media-container status",
    );
    if (status.status_code === "ERROR" || status.status_code === "EXPIRED") {
      throw new PlatformError(
        "PLATFORM_ERROR",
        "Instagram rejected or expired the media container",
        { retryable: false },
      );
    }
    if (status.status_code !== "FINISHED") {
      return {
        status: "PROCESSING",
        platformPostId: null,
        platformUrl: null,
        providerRequestId: null,
        raw: {
          containerId: state.data.containerId,
          status: status.status_code ?? null,
        },
      };
    }
    await requireCheckpoint(context)({
      kind: "meta-instagram-publish-v1",
      phase: "PUBLISHING",
      containerId: state.data.containerId,
      startedAt: this.now().toISOString(),
    });
    const body = new URLSearchParams({ creation_id: state.data.containerId });
    const published = await requestJson(
      this.request,
      this.graphUrl(`${credential.providerAccountId}/media_publish`),
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${credential.accessToken}`,
          "content-type": "application/x-www-form-urlencoded",
        },
        body,
        signal: context.signal,
      },
      identifierSchema,
      "Instagram media publish",
      true,
    );
    if (published.id === undefined) {
      throw new PlatformError(
        "OUTCOME_UNKNOWN",
        "Instagram publish returned no media identifier",
        { retryable: false },
      );
    }
    return {
      status: "PUBLISHED",
      platformPostId: published.id,
      platformUrl: null,
      providerRequestId: null,
      raw: {
        publishedAt: this.now().toISOString(),
        containerId: state.data.containerId,
      },
    };
  }

  private validateInstagramMedia(
    request: PublishRequest,
    media: PublishMedia,
  ): void {
    if (request.kind === "IMAGE") {
      if (media.mimeType !== "image/jpeg") {
        throw new PlatformError(
          "MEDIA_ERROR",
          "Instagram image publishing requires JPEG",
        );
      }
      return;
    }
    if (
      (request.kind !== "VIDEO" &&
        request.kind !== "SHORT" &&
        request.kind !== "STORY") ||
      media.mimeType !== "video/mp4"
    ) {
      throw new PlatformError(
        "MEDIA_ERROR",
        "Instagram video publishing requires an MP4 video",
      );
    }
  }

  private async queryMetaAnalytics(
    context: PlatformCallContext,
    query: AnalyticsQuery,
  ): Promise<readonly AnalyticsMetric[]> {
    if (this.options.platform === "facebook") {
      return await this.queryFacebookAnalytics(context, query);
    }
    return await this.queryInstagramAnalytics(context, query);
  }

  private async queryFacebookAnalytics(
    context: PlatformCallContext,
    query: AnalyticsQuery,
  ): Promise<readonly AnalyticsMetric[]> {
    if (query.subjectType !== "ACCOUNT" || query.platformPostId !== undefined) {
      throw new PlatformError(
        "VALIDATION_ERROR",
        "Facebook Page analytics only supports account-level reports",
      );
    }
    const requested = [...new Set(query.metrics)];
    const metrics = requested.flatMap((metric) => {
      const parsed = facebookInsightNameSchema.safeParse(metric);
      return parsed.success ? [parsed.data] : [];
    });
    if (metrics.length === 0 || metrics.length !== requested.length) {
      throw new PlatformError(
        "VALIDATION_ERROR",
        "Facebook Page analytics contains an unsupported metric",
      );
    }
    const startAt = new Date(query.startAt);
    const endAt = new Date(query.endAt);
    if (
      !Number.isFinite(startAt.getTime()) ||
      !Number.isFinite(endAt.getTime()) ||
      startAt > endAt ||
      endAt.getTime() - startAt.getTime() > 89 * 86_400_000
    ) {
      throw new PlatformError(
        "VALIDATION_ERROR",
        "Facebook Page analytics window must contain at most 90 days",
      );
    }
    const until = new Date(endAt.getTime() + 86_400_000);
    if (!Number.isFinite(until.getTime())) {
      throw new PlatformError(
        "VALIDATION_ERROR",
        "Facebook Page analytics window end is invalid",
      );
    }
    const credential = await this.options.credentials.getCredential(context);
    const url = this.graphUrl(`${credential.providerAccountId}/insights`);
    url.searchParams.set("metric", metrics.join(","));
    url.searchParams.set("period", "day");
    url.searchParams.set(
      "since",
      String(Math.floor(startAt.getTime() / 1_000)),
    );
    url.searchParams.set("until", String(Math.floor(until.getTime() / 1_000)));
    const report = await requestJson(
      this.request,
      url,
      {
        headers: { authorization: `Bearer ${credential.accessToken}` },
        signal: context.signal,
      },
      facebookInsightsSchema,
      "Facebook Page insights",
    );
    if (report.data.some((series) => !metrics.includes(series.name))) {
      throw new PlatformError(
        "PLATFORM_ERROR",
        "Facebook Page analytics returned an unrequested metric",
      );
    }
    const seen = new Set<string>();
    return report.data.flatMap((series) =>
      series.values.map((point) => {
        const windowEnd = this.metaInsightTime(
          point.end_time,
          "Facebook Page analytics",
        );
        if (windowEnd <= startAt || windowEnd > until) {
          throw new PlatformError(
            "PLATFORM_ERROR",
            "Facebook Page analytics returned an observation outside the requested window",
          );
        }
        const key = `${series.name}:${windowEnd.toISOString()}`;
        if (seen.has(key)) {
          throw new PlatformError(
            "PLATFORM_ERROR",
            "Facebook Page analytics report contains duplicate observations",
          );
        }
        seen.add(key);
        const definition = FACEBOOK_ANALYTICS_METRICS[series.name];
        return {
          providerMetric: series.name,
          normalizedName: definition.normalizedName,
          value: point.value,
          unit: "COUNT" as const,
          definition: definition.definition,
          definitionVersion: FACEBOOK_ACCOUNT_ANALYTICS_DEFINITION_VERSION,
          aggregationSafe: definition.aggregationSafe,
          windowStart: new Date(windowEnd.getTime() - 86_400_000).toISOString(),
          windowEnd: windowEnd.toISOString(),
          raw: {
            source: "facebook-graph-api",
            sourceUrl: FACEBOOK_INSIGHTS_SOURCE,
            period: series.period,
            providerSeriesId: series.id ?? null,
          },
        };
      }),
    );
  }

  private async queryInstagramAnalytics(
    context: PlatformCallContext,
    query: AnalyticsQuery,
  ): Promise<readonly AnalyticsMetric[]> {
    if (query.subjectType === "POST") {
      return await this.queryInstagramMediaAnalytics(context, query);
    }
    if (query.platformPostId !== undefined) {
      throw new PlatformError(
        "VALIDATION_ERROR",
        "Instagram account analytics cannot target a media identifier",
      );
    }
    const requested = [...new Set(query.metrics)];
    const metrics = requested.flatMap((metric) => {
      const parsed = instagramInsightNameSchema.safeParse(metric);
      return parsed.success ? [parsed.data] : [];
    });
    if (metrics.length === 0 || metrics.length !== requested.length) {
      throw new PlatformError(
        "VALIDATION_ERROR",
        "Instagram analytics contains an unsupported metric",
      );
    }
    const startAt = new Date(query.startAt);
    const endAt = new Date(query.endAt);
    if (
      !Number.isFinite(startAt.getTime()) ||
      !Number.isFinite(endAt.getTime()) ||
      startAt > endAt ||
      endAt.getTime() - startAt.getTime() > 89 * 86_400_000
    ) {
      throw new PlatformError(
        "VALIDATION_ERROR",
        "Instagram analytics window must contain at most 90 days",
      );
    }
    const until = new Date(endAt.getTime() + 86_400_000);
    if (!Number.isFinite(until.getTime())) {
      throw new PlatformError(
        "VALIDATION_ERROR",
        "Instagram analytics window end is invalid",
      );
    }
    const credential = await this.options.credentials.getCredential(context);
    const url = this.graphUrl(`${credential.providerAccountId}/insights`);
    url.searchParams.set("metric", metrics.join(","));
    url.searchParams.set("period", "day");
    url.searchParams.set(
      "since",
      String(Math.floor(startAt.getTime() / 1_000)),
    );
    url.searchParams.set("until", String(Math.floor(until.getTime() / 1_000)));
    const report = await requestJson(
      this.request,
      url,
      {
        headers: { authorization: `Bearer ${credential.accessToken}` },
        signal: context.signal,
      },
      instagramInsightsSchema,
      "Instagram account insights",
    );
    if (report.data.some((series) => !metrics.includes(series.name))) {
      throw new PlatformError(
        "PLATFORM_ERROR",
        "Instagram analytics returned an unrequested metric",
      );
    }
    const seen = new Set<string>();
    return report.data.flatMap((series) =>
      series.values.map((point) => {
        const windowEnd = this.metaInsightTime(
          point.end_time,
          "Instagram analytics",
        );
        if (windowEnd <= startAt || windowEnd > until) {
          throw new PlatformError(
            "PLATFORM_ERROR",
            "Instagram analytics returned an observation outside the requested window",
          );
        }
        const key = `${series.name}:${windowEnd.toISOString()}`;
        if (seen.has(key)) {
          throw new PlatformError(
            "PLATFORM_ERROR",
            "Instagram analytics report contains duplicate observations",
          );
        }
        seen.add(key);
        const definition = INSTAGRAM_ANALYTICS_METRICS[series.name];
        return {
          providerMetric: series.name,
          normalizedName: definition.normalizedName,
          value: point.value,
          unit: "COUNT" as const,
          definition: definition.definition,
          definitionVersion: INSTAGRAM_ACCOUNT_ANALYTICS_DEFINITION_VERSION,
          aggregationSafe: definition.aggregationSafe,
          windowStart: new Date(windowEnd.getTime() - 86_400_000).toISOString(),
          windowEnd: windowEnd.toISOString(),
          raw: {
            source: "instagram-graph-api",
            sourceUrl: INSTAGRAM_INSIGHTS_SOURCE,
            period: series.period,
            providerSeriesId: series.id ?? null,
          },
        };
      }),
    );
  }

  private async queryInstagramMediaAnalytics(
    context: PlatformCallContext,
    query: AnalyticsQuery,
  ): Promise<readonly AnalyticsMetric[]> {
    const platformPostId = query.platformPostId;
    if (
      platformPostId === undefined ||
      !/^[a-zA-Z0-9._:-]{1,500}$/u.test(platformPostId)
    ) {
      throw new PlatformError(
        "VALIDATION_ERROR",
        "Instagram media analytics requires a valid media identifier",
      );
    }
    const requested = [...new Set(query.metrics)];
    const metrics = requested.flatMap((metric) => {
      const parsed = instagramMediaInsightNameSchema.safeParse(metric);
      return parsed.success ? [parsed.data] : [];
    });
    if (metrics.length === 0 || metrics.length !== requested.length) {
      throw new PlatformError(
        "VALIDATION_ERROR",
        "Instagram media analytics contains an unsupported metric",
      );
    }
    const windowStart = new Date(query.startAt);
    const windowEnd = new Date(query.endAt);
    if (
      !Number.isFinite(windowStart.getTime()) ||
      !Number.isFinite(windowEnd.getTime()) ||
      windowStart > windowEnd
    ) {
      throw new PlatformError(
        "VALIDATION_ERROR",
        "Instagram media analytics window is invalid",
      );
    }
    const credential = await this.options.credentials.getCredential(context);
    const url = this.graphUrl(`${platformPostId}/insights`);
    url.searchParams.set("metric", metrics.join(","));
    const report = await requestJson(
      this.request,
      url,
      {
        headers: { authorization: `Bearer ${credential.accessToken}` },
        signal: context.signal,
      },
      instagramMediaInsightsSchema,
      "Instagram media insights",
    );
    if (report.data.some((series) => !metrics.includes(series.name))) {
      throw new PlatformError(
        "PLATFORM_ERROR",
        "Instagram media analytics returned an unrequested metric",
      );
    }
    const seen = new Set<string>();
    return report.data.map((series) => {
      if (seen.has(series.name)) {
        throw new PlatformError(
          "PLATFORM_ERROR",
          "Instagram media analytics report contains duplicate metrics",
        );
      }
      seen.add(series.name);
      const definition = INSTAGRAM_MEDIA_ANALYTICS_METRICS[series.name];
      const point = series.values[0];
      if (point === undefined) {
        throw new PlatformError(
          "PLATFORM_ERROR",
          "Instagram media analytics returned no lifetime value",
        );
      }
      return {
        providerMetric: `media.${series.name}`,
        normalizedName: definition.normalizedName,
        value: point.value,
        unit: "COUNT" as const,
        definition: definition.definition,
        definitionVersion: INSTAGRAM_MEDIA_ANALYTICS_DEFINITION_VERSION,
        aggregationSafe: true,
        windowStart: windowStart.toISOString(),
        windowEnd: windowEnd.toISOString(),
        raw: {
          source: "instagram-graph-api",
          sourceUrl: INSTAGRAM_INSIGHTS_SOURCE,
          providerMetric: series.name,
          period: series.period,
          providerSeriesId: series.id ?? null,
          platformPostId,
        },
      };
    });
  }

  private metaInsightTime(value: string, reportName: string): Date {
    const normalized = value.replace(/([+-]\d{2})(\d{2})$/u, "$1:$2");
    const parsed = new Date(normalized);
    if (!Number.isFinite(parsed.getTime())) {
      throw new PlatformError(
        "PLATFORM_ERROR",
        `${reportName} returned an invalid timestamp`,
      );
    }
    return parsed;
  }

  private async listComments(
    context: PlatformCallContext,
    request: ListCommentsRequest,
  ): Promise<CursorPage<UnifiedPlatformComment>> {
    if (
      !Number.isInteger(request.limit) ||
      request.limit < 1 ||
      request.limit > 100
    ) {
      throw new PlatformError(
        "VALIDATION_ERROR",
        "Meta comment page limit is invalid",
      );
    }
    const credential = await this.options.credentials.getCredential(context);
    const cursor: MetaCommentCursor =
      request.cursor === undefined && request.platformPostId !== undefined
        ? {
            version: 1,
            mode: "COMMENTS",
            postId: request.platformPostId,
            after: null,
            remainingPosts: [],
            postsAfter: null,
          }
        : decodeCommentCursor(request.cursor);
    if (cursor.mode === "POSTS") {
      const url = this.graphUrl(
        `${credential.providerAccountId}/${this.options.platform === "facebook" ? "feed" : "media"}`,
      );
      url.searchParams.set("fields", "id");
      url.searchParams.set("limit", String(Math.min(request.limit, 100)));
      if (cursor.after !== null) url.searchParams.set("after", cursor.after);
      if (request.since !== undefined) {
        const since = new Date(request.since);
        if (!Number.isFinite(since.getTime())) {
          throw new PlatformError(
            "VALIDATION_ERROR",
            "Meta comment high-water mark is invalid",
          );
        }
        url.searchParams.set(
          "since",
          String(Math.floor(since.getTime() / 1_000)),
        );
      }
      const posts = await requestJson(
        this.request,
        url,
        {
          headers: { authorization: `Bearer ${credential.accessToken}` },
          signal: context.signal,
        },
        postListSchema,
        "Meta post discovery for comment sync",
      );
      const [post, ...remainingPosts] = posts.data.map((item) => item.id);
      const postsAfter = nextAfter(posts.paging);
      if (post === undefined) {
        return {
          items: [],
          nextCursor: encodeCommentCursor(
            postsAfter === null
              ? null
              : { version: 1, mode: "POSTS", after: postsAfter },
          ),
        };
      }
      return await this.listCommentPage(
        context,
        credential.accessToken,
        {
          version: 1,
          mode: "COMMENTS",
          postId: post,
          after: null,
          remainingPosts,
          postsAfter,
        },
        request.limit,
      );
    }
    if (cursor.mode === "COMMENTS") {
      return await this.listCommentPage(
        context,
        credential.accessToken,
        cursor,
        request.limit,
      );
    }
    return await this.listReplyPage(
      context,
      credential.accessToken,
      cursor,
      request.limit,
    );
  }

  private async listCommentPage(
    context: PlatformCallContext,
    accessToken: string,
    cursor: Extract<MetaCommentCursor, { readonly mode: "COMMENTS" }>,
    limit: number,
  ): Promise<CursorPage<UnifiedPlatformComment>> {
    const url = this.graphUrl(`${cursor.postId}/comments`);
    url.searchParams.set("fields", this.commentFields());
    url.searchParams.set("limit", String(limit));
    if (cursor.after !== null) url.searchParams.set("after", cursor.after);
    if (this.options.platform === "facebook") {
      url.searchParams.set("filter", "stream");
    }
    const comments = await requestJson(
      this.request,
      url,
      {
        headers: { authorization: `Bearer ${accessToken}` },
        signal: context.signal,
      },
      commentListSchema,
      "Meta comment synchronization",
    );
    const commentsAfter = nextAfter(comments.paging);
    const parentIds = comments.data
      .filter((comment) => comment.parent === undefined)
      .map((comment) => comment.id);
    const [parentId, ...remainingParentIds] = parentIds;
    const nextState: MetaCommentCursor | null =
      parentId === undefined
        ? commentsAfter === null
          ? nextPostState(cursor.remainingPosts, cursor.postsAfter)
          : { ...cursor, after: commentsAfter }
        : {
            version: 1,
            mode: "REPLIES",
            postId: cursor.postId,
            parentId,
            remainingParentIds,
            after: null,
            commentsAfter,
            remainingPosts: cursor.remainingPosts,
            postsAfter: cursor.postsAfter,
          };
    return {
      items: comments.data.map((comment) =>
        unifiedComment(comment, this.options.platform, cursor.postId, null),
      ),
      nextCursor: encodeCommentCursor(nextState),
    };
  }

  private async listReplyPage(
    context: PlatformCallContext,
    accessToken: string,
    cursor: Extract<MetaCommentCursor, { readonly mode: "REPLIES" }>,
    limit: number,
  ): Promise<CursorPage<UnifiedPlatformComment>> {
    const edge = this.options.platform === "facebook" ? "comments" : "replies";
    const url = this.graphUrl(`${cursor.parentId}/${edge}`);
    url.searchParams.set("fields", this.commentFields());
    url.searchParams.set("limit", String(limit));
    if (cursor.after !== null) url.searchParams.set("after", cursor.after);
    const replies = await requestJson(
      this.request,
      url,
      {
        headers: { authorization: `Bearer ${accessToken}` },
        signal: context.signal,
      },
      commentListSchema,
      "Meta comment-reply synchronization",
    );
    const repliesAfter = nextAfter(replies.paging);
    let nextState: MetaCommentCursor | null;
    if (repliesAfter !== null) {
      nextState = { ...cursor, after: repliesAfter };
    } else {
      const [parentId, ...remainingParentIds] = cursor.remainingParentIds;
      if (parentId !== undefined) {
        nextState = {
          ...cursor,
          parentId,
          remainingParentIds,
          after: null,
        };
      } else if (cursor.commentsAfter !== null) {
        nextState = {
          version: 1,
          mode: "COMMENTS",
          postId: cursor.postId,
          after: cursor.commentsAfter,
          remainingPosts: cursor.remainingPosts,
          postsAfter: cursor.postsAfter,
        };
      } else {
        nextState = nextPostState(cursor.remainingPosts, cursor.postsAfter);
      }
    }
    return {
      items: replies.data.map((comment) =>
        unifiedComment(
          comment,
          this.options.platform,
          cursor.postId,
          cursor.parentId,
        ),
      ),
      nextCursor: encodeCommentCursor(nextState),
    };
  }

  private async replyToComment(
    context: PlatformCallContext,
    request: ReplyToCommentRequest,
  ): Promise<CommentMutationResult> {
    this.commentId(request.platformCommentId);
    const text = request.text.trim();
    if (text.length === 0 || text.length > 2_000) {
      throw new PlatformError(
        "VALIDATION_ERROR",
        "Meta comment replies must contain 1 to 2000 characters",
      );
    }
    const credential = await this.options.credentials.getCredential(context);
    const response = await requestJson(
      this.request,
      this.graphUrl(`${request.platformCommentId}/comments`),
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${credential.accessToken}`,
          "content-type": "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams({ message: text }),
        signal: context.signal,
      },
      mutationSchema,
      "Meta comment reply",
      true,
    );
    if (response.id === undefined) {
      throw new PlatformError(
        "OUTCOME_UNKNOWN",
        "Meta comment reply returned no identifier",
        { retryable: false },
      );
    }
    return {
      platformCommentId: response.id,
      providerRequestId: null,
      providerState: "PUBLISHED",
      reversible: false,
      raw: { source: "meta-graph-api", parentId: request.platformCommentId },
    };
  }

  private async moderateComment(
    context: PlatformCallContext,
    platformCommentId: string,
    action: CommentModerationAction,
  ): Promise<CommentMutationResult> {
    this.commentId(platformCommentId);
    const credential = await this.options.credentials.getCredential(context);
    const deleting = action === "DELETE";
    const parameter =
      this.options.platform === "facebook" ? "is_hidden" : "hide";
    const response = await requestJson(
      this.request,
      this.graphUrl(platformCommentId),
      {
        method: deleting ? "DELETE" : "POST",
        headers: {
          authorization: `Bearer ${credential.accessToken}`,
          ...(!deleting
            ? { "content-type": "application/x-www-form-urlencoded" }
            : {}),
        },
        ...(!deleting
          ? {
              body: new URLSearchParams({
                [parameter]: String(action === "HIDE"),
              }),
            }
          : {}),
        signal: context.signal,
      },
      mutationSchema,
      `Meta comment ${action.toLowerCase()}`,
      true,
    );
    if (response.success !== true) {
      throw new PlatformError(
        "OUTCOME_UNKNOWN",
        "Meta comment moderation returned no confirmation",
        { retryable: false },
      );
    }
    return {
      platformCommentId,
      providerRequestId: null,
      providerState:
        action === "DELETE"
          ? "DELETED"
          : action === "HIDE"
            ? "HIDDEN"
            : "PUBLISHED",
      reversible: action !== "DELETE",
      raw: { source: "meta-graph-api", action },
    };
  }

  private commentFields(): string {
    return this.options.platform === "facebook"
      ? "id,message,from{id,name},created_time,like_count,is_hidden,parent{id}"
      : "id,text,username,from{id,username},timestamp,like_count,hidden,parent{id}";
  }

  private commentId(value: string): void {
    if (value.length === 0 || value.length > 500) {
      throw new PlatformError(
        "VALIDATION_ERROR",
        "Meta comment identifier is invalid",
      );
    }
  }

  private graphUrl(path: string): URL {
    return new URL(
      `https://graph.facebook.com/${this.graphVersion}/${path.replace(/^\/+/, "")}`,
    );
  }
}
