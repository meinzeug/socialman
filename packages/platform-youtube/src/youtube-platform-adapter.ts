import { z } from "zod";

import {
  PlatformError,
  type AnalyticsMetric,
  type AnalyticsQuery,
  CAPABILITY_KEYS,
  type CommentModerationAction,
  type CommentMutationResult,
  type CapabilityDescriptor,
  type CursorPage,
  type ListCommentsRequest,
  type PlatformAdapter,
  type PlatformCallContext,
  type PublishMedia,
  type PublishRequest,
  type PublishResult,
  type ProviderQuotaRequirement,
  type ReplyToCommentRequest,
  type UnifiedPlatformComment,
  evaluateCapability,
  unsupportedCapabilities,
  withCapabilities,
} from "@social-man/platform-core";

import { pacificDailyQuotaWindow } from "./quota-window.js";

const VERIFIED_AT = "2026-08-18";
const API_SOURCE =
  "https://developers.google.com/youtube/v3/docs/videos/insert";
const SHORTS_SOURCE = "https://support.google.com/youtube/answer/15424877";
const QUOTA_SOURCE =
  "https://developers.google.com/youtube/v3/determine_quota_cost";
const COMMENTS_SOURCE =
  "https://developers.google.com/youtube/v3/docs/commentThreads/list";
const COMMENT_REPLY_SOURCE =
  "https://developers.google.com/youtube/v3/docs/comments/insert";
const COMMENT_DELETE_SOURCE =
  "https://developers.google.com/youtube/v3/docs/comments/delete";
const COMMENT_MODERATION_SOURCE =
  "https://developers.google.com/youtube/v3/docs/comments/setModerationStatus";
const ANALYTICS_SOURCE =
  "https://developers.google.com/youtube/analytics/reference/reports/query";
const THUMBNAIL_SOURCE =
  "https://developers.google.com/youtube/v3/docs/thumbnails/set";
const COMMENT_CURSOR_MAX_BYTES = 32_768;
const PROVIDER_RESPONSE_MAX_BYTES = 2 * 1024 * 1024;
const UPLOAD_HOSTS = new Set(["www.googleapis.com", "youtube.googleapis.com"]);

const operationStateSchema = z
  .object({
    kind: z.literal("youtube-resumable-v1"),
    uploadUrl: z.url().max(4_096),
    sizeBytes: z
      .number()
      .int()
      .positive()
      .max(256 * 1024 ** 3),
    mimeType: z.string().min(1).max(200),
    createdAt: z.iso.datetime({ offset: true }),
  })
  .strict();

const thumbnailStateSchema = z
  .object({
    kind: z.literal("youtube-thumbnail-v1"),
    videoId: z.string().min(1).max(500),
    platformUrl: z.url().max(4_096),
    providerRequestId: z.string().max(1_000).nullable(),
    publishedAt: z.iso.datetime({ offset: true }),
  })
  .strict();

const platformFieldsSchema = z
  .object({
    privacyStatus: z.enum(["private", "unlisted", "public"]).default("private"),
    categoryId: z
      .string()
      .regex(/^\d{1,10}$/u)
      .default("22"),
    madeForKids: z.boolean().optional(),
    notifySubscribers: z.boolean().default(false),
    tags: z.array(z.string().trim().min(1).max(100)).max(30).default([]),
  })
  .strict();

const videoResponseSchema = z.looseObject({
  id: z.string().min(1),
  snippet: z
    .looseObject({ publishedAt: z.iso.datetime({ offset: true }).optional() })
    .optional(),
});

const providerErrorSchema = z.looseObject({
  error: z
    .looseObject({
      errors: z
        .array(z.looseObject({ reason: z.string().max(100).optional() }))
        .optional(),
    })
    .optional(),
});

const commentSnippetSchema = z.looseObject({
  authorDisplayName: z.string().max(500).optional(),
  authorChannelId: z.looseObject({ value: z.string().max(500) }).optional(),
  textOriginal: z.string().max(100_000).optional(),
  likeCount: z
    .number()
    .int()
    .nonnegative()
    .max(Number.MAX_SAFE_INTEGER)
    .optional(),
  publishedAt: z.iso.datetime({ offset: true }),
  updatedAt: z.iso.datetime({ offset: true }).optional(),
  moderationStatus: z
    .enum(["published", "heldForReview", "likelySpam", "rejected"])
    .optional(),
});

const commentResourceSchema = z.looseObject({
  id: z.string().min(1).max(500),
  snippet: commentSnippetSchema.extend({
    parentId: z.string().min(1).max(500).optional(),
  }),
});

const commentThreadSchema = z.looseObject({
  id: z.string().min(1).max(500),
  snippet: z.looseObject({
    videoId: z.string().min(1).max(500).optional(),
    totalReplyCount: z.number().int().nonnegative().max(100_000).default(0),
    topLevelComment: commentResourceSchema,
  }),
});

const commentThreadListSchema = z.looseObject({
  nextPageToken: z.string().max(2_000).optional(),
  items: z.array(commentThreadSchema).max(100),
});

const commentListSchema = z.looseObject({
  nextPageToken: z.string().max(2_000).optional(),
  items: z.array(commentResourceSchema).max(100),
});

const analyticsResponseSchema = z.looseObject({
  columnHeaders: z
    .array(
      z.looseObject({
        name: z.string().min(1).max(160),
        columnType: z.string().max(80).optional(),
        dataType: z.string().max(80).optional(),
      }),
    )
    .min(1)
    .max(20),
  rows: z
    .array(z.array(z.union([z.string().max(500), z.number()])).max(20))
    .max(500)
    .default([]),
});

const pendingReplySchema = z
  .object({
    parentId: z.string().min(1).max(500),
    threadId: z.string().min(1).max(500),
    videoId: z.string().min(1).max(500).nullable(),
  })
  .strict();

const commentCursorSchema = z.discriminatedUnion("mode", [
  z
    .object({
      version: z.literal(1),
      mode: z.literal("THREADS"),
      moderationIndex: z.number().int().min(0).max(2),
      pageToken: z.string().min(1).max(2_000).nullable(),
    })
    .strict(),
  z
    .object({
      version: z.literal(1),
      mode: z.literal("REPLIES"),
      moderationIndex: z.number().int().min(0).max(2),
      current: pendingReplySchema,
      remaining: z.array(pendingReplySchema).max(100),
      replyPageToken: z.string().min(1).max(2_000).nullable(),
      nextThreadPageToken: z.string().min(1).max(2_000).nullable(),
    })
    .strict(),
]);

type CommentCursor = z.output<typeof commentCursorSchema>;
type CommentResource = z.output<typeof commentResourceSchema>;
const MODERATION_STATES = ["published", "heldForReview", "likelySpam"] as const;

const supported = (
  requiredScopes: readonly string[],
  sourceUrl = API_SOURCE,
  restrictions: readonly string[] = [],
): CapabilityDescriptor => ({
  status: restrictions.length === 0 ? "SUPPORTED" : "RESTRICTED",
  requiredScopes: [...requiredScopes],
  restrictions: [...restrictions],
  source: { url: sourceUrl, verifiedAt: VERIFIED_AT },
});

const READ_SCOPE = "https://www.googleapis.com/auth/youtube.readonly";
const UPLOAD_SCOPE = "https://www.googleapis.com/auth/youtube.upload";
const FORCE_SSL_SCOPE = "https://www.googleapis.com/auth/youtube.force-ssl";
const ANALYTICS_SCOPE = "https://www.googleapis.com/auth/yt-analytics.readonly";

const ANALYTICS_METRICS = {
  views: {
    normalizedName: "VIEWS",
    unit: "COUNT",
    definition:
      "YouTube Analytics views for the report window; Shorts view methodology follows YouTube's current definition.",
    aggregationSafe: true,
  },
  engagedViews: {
    normalizedName: "ENGAGED_VIEWS",
    unit: "COUNT",
    definition:
      "YouTube Analytics views that continued beyond the initial seconds.",
    aggregationSafe: true,
  },
  likes: {
    normalizedName: "LIKES",
    unit: "COUNT",
    definition: "YouTube likes recorded in the report window.",
    aggregationSafe: true,
  },
  comments: {
    normalizedName: "COMMENTS",
    unit: "COUNT",
    definition: "YouTube comments recorded in the report window.",
    aggregationSafe: true,
  },
  shares: {
    normalizedName: "SHARES",
    unit: "COUNT",
    definition: "YouTube shares recorded in the report window.",
    aggregationSafe: true,
  },
  estimatedMinutesWatched: {
    normalizedName: "WATCH_TIME",
    unit: "MINUTES",
    definition: "Estimated minutes watched in YouTube Analytics.",
    aggregationSafe: true,
  },
  averageViewDuration: {
    normalizedName: "AVERAGE_VIEW_DURATION",
    unit: "SECONDS",
    definition: "Average view duration in seconds for the YouTube report row.",
    aggregationSafe: false,
  },
  averageViewPercentage: {
    normalizedName: "AVERAGE_VIEW_PERCENTAGE",
    unit: "PERCENT",
    definition:
      "Average percentage of a video watched for the YouTube report row.",
    aggregationSafe: false,
  },
  subscribersGained: {
    normalizedName: "SUBSCRIBERS_GAINED",
    unit: "COUNT",
    definition: "Subscribers gained in the YouTube Analytics report window.",
    aggregationSafe: true,
  },
  subscribersLost: {
    normalizedName: "SUBSCRIBERS_LOST",
    unit: "COUNT",
    definition: "Subscribers lost in the YouTube Analytics report window.",
    aggregationSafe: true,
  },
} as const satisfies Readonly<
  Record<
    string,
    {
      readonly normalizedName: string;
      readonly unit: AnalyticsMetric["unit"];
      readonly definition: string;
      readonly aggregationSafe: boolean;
    }
  >
>;

type YouTubeAnalyticsMetric = keyof typeof ANALYTICS_METRICS;
const ANALYTICS_DEFINITION_VERSION = "youtube-analytics-2026-08-18";

export const YOUTUBE_OFFICIAL_CAPABILITIES = withCapabilities(
  unsupportedCapabilities(API_SOURCE, VERIFIED_AT),
  {
    ACCOUNT_READ: supported([READ_SCOPE]),
    TOKEN_REFRESH: supported([]),
    PUBLISH_VIDEO: supported([UPLOAD_SCOPE], API_SOURCE, [
      "Uploads from unaudited API projects are restricted to private visibility.",
      "Custom thumbnails require an eligible channel and JPEG/PNG media no larger than 2 MB.",
    ]),
    PUBLISH_SHORT: supported([UPLOAD_SCOPE], SHORTS_SOURCE, [
      "Shorts use the normal video upload API and are classified by YouTube.",
    ]),
    COMMENTS_READ: supported([READ_SCOPE], COMMENTS_SOURCE),
    COMMENTS_REPLY: supported([FORCE_SSL_SCOPE], COMMENT_REPLY_SOURCE),
    COMMENTS_DELETE: supported([FORCE_SSL_SCOPE], COMMENT_DELETE_SOURCE, [
      "YouTube delete and moderation-state operations have distinct semantics.",
    ]),
    COMMENTS_HIDE: supported([FORCE_SSL_SCOPE], COMMENT_MODERATION_SOURCE, [
      "Hide maps to rejected and unhide maps to published; YouTube does not expose a generic hide flag.",
    ]),
    COMMENT_LIKES_READ: supported([READ_SCOPE], COMMENTS_SOURCE, [
      "Read counts are distinct from changing viewer ratings.",
    ]),
    ANALYTICS_READ: supported([READ_SCOPE, ANALYTICS_SCOPE], ANALYTICS_SOURCE),
  },
);

/** Capabilities that this concrete adapter can execute in the current release. */
export const YOUTUBE_CAPABILITIES = withCapabilities(
  YOUTUBE_OFFICIAL_CAPABILITIES,
  {},
);

export function youtubeCapabilitiesForScopes(grantedScopes: readonly string[]) {
  const granted = new Set(grantedScopes);
  return CAPABILITY_KEYS.map((key) => {
    const effective = evaluateCapability(YOUTUBE_CAPABILITIES[key], granted);
    return {
      key,
      status: effective.status,
      available: effective.available,
      requiredScopes: effective.requiredScopes,
      missingScopes: effective.missingScopes,
      restrictions: effective.restrictions,
      reason: effective.reason,
      sourceUrl: effective.source.url,
      sourceVerifiedAt: effective.source.verifiedAt,
    };
  });
}

export interface YouTubeCredentialProvider {
  getCredential(context: PlatformCallContext): Promise<{
    readonly accessToken: string;
    readonly providerAccountId: string;
  }>;
}

export interface YouTubePlatformAdapterOptions {
  readonly credentials: YouTubeCredentialProvider;
  readonly quotaProjectKey: string;
  readonly fetch?: typeof fetch;
  readonly allowPublicUploads?: boolean;
  readonly dailyUploadLimit?: number;
  readonly dailyGeneralQuotaLimit?: number;
  readonly dailyAnalyticsSafetyLimit?: number;
  readonly now?: () => Date;
}

function checkedUploadUrl(value: string): URL {
  const url = new URL(value);
  if (
    url.protocol !== "https:" ||
    (!UPLOAD_HOSTS.has(url.hostname) &&
      !url.hostname.endsWith(".googleapis.com"))
  ) {
    throw new PlatformError(
      "PLATFORM_ERROR",
      "YouTube returned an untrusted upload endpoint",
    );
  }
  return url;
}

function uploadedBytes(response: Response): number {
  const range = response.headers.get("range");
  if (range === null) return 0;
  const match = /^bytes=0-(\d+)$/u.exec(range);
  if (match?.[1] === undefined) {
    throw new PlatformError(
      "PLATFORM_ERROR",
      "YouTube returned an invalid upload offset",
    );
  }
  return Number(match[1]) + 1;
}

function validateMediaSource(
  response: Response,
  offset: number,
  sizeBytes: number,
): ReadableStream<Uint8Array> {
  if (!response.ok || response.body === null) {
    throw new PlatformError("NETWORK_ERROR", "Media download failed", {
      retryable: true,
    });
  }
  if (offset === 0 && response.status !== 200) {
    throw new PlatformError(
      "MEDIA_ERROR",
      "Media storage returned an unexpected full-download response",
    );
  }
  if (offset > 0) {
    const contentRange = response.headers.get("content-range");
    const match = /^bytes (\d+)-(\d+)\/(\d+)$/u.exec(contentRange ?? "");
    if (
      response.status !== 206 ||
      match?.[1] === undefined ||
      match[2] === undefined ||
      match[3] === undefined ||
      Number(match[1]) !== offset ||
      Number(match[2]) !== sizeBytes - 1 ||
      Number(match[3]) !== sizeBytes
    ) {
      throw new PlatformError(
        "MEDIA_ERROR",
        "Media storage did not honor the requested byte range",
      );
    }
  }
  const contentLength = response.headers.get("content-length");
  if (contentLength !== null && Number(contentLength) !== sizeBytes - offset) {
    throw new PlatformError(
      "MEDIA_ERROR",
      "Media storage returned an unexpected content length",
    );
  }
  return response.body;
}

function retryAfter(response: Response): Date | undefined {
  const seconds = Number(response.headers.get("retry-after"));
  return Number.isFinite(seconds) && seconds >= 0
    ? new Date(Date.now() + seconds * 1_000)
    : undefined;
}

async function boundedJson(response: Response): Promise<unknown> {
  const advertisedLength = Number(response.headers.get("content-length"));
  if (
    Number.isFinite(advertisedLength) &&
    advertisedLength > PROVIDER_RESPONSE_MAX_BYTES
  ) {
    throw new Error("provider response exceeded its advertised size limit");
  }
  if (response.body === null) {
    throw new Error("provider response body is missing");
  }
  const reader: ReadableStreamDefaultReader<Uint8Array> = (
    response.body as ReadableStream<Uint8Array>
  ).getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const part = await reader.read();
    if (part.done) break;
    total += part.value.byteLength;
    if (total > PROVIDER_RESPONSE_MAX_BYTES) {
      await reader.cancel();
      throw new Error("provider response exceeded its size limit");
    }
    chunks.push(part.value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return JSON.parse(new TextDecoder().decode(bytes)) as unknown;
}

async function providerJson(
  response: Response,
  operation: string,
  outcomeMayBeUnknown: boolean,
): Promise<unknown> {
  try {
    return await boundedJson(response);
  } catch (error) {
    throw new PlatformError(
      outcomeMayBeUnknown ? "OUTCOME_UNKNOWN" : "PLATFORM_ERROR",
      `${operation} returned an invalid response`,
      { cause: error, retryable: false },
    );
  }
}

async function platformHttpError(
  response: Response,
  operation: string,
  outcomeMayBeUnknown: boolean,
): Promise<PlatformError> {
  let reason: string | undefined;
  try {
    const parsed = providerErrorSchema.safeParse(await boundedJson(response));
    reason = parsed.success
      ? parsed.data.error?.errors?.[0]?.reason
      : undefined;
  } catch {
    // Provider bodies are optional and are never copied into the message.
  }
  const providerCode = reason ?? `HTTP_${String(response.status)}`;
  if (response.status === 401) {
    return new PlatformError(
      "TOKEN_EXPIRED",
      `${operation} authorization expired`,
      {
        providerCode,
        retryable: true,
      },
    );
  }
  if (
    response.status === 429 ||
    reason === "quotaExceeded" ||
    reason === "dailyLimitExceeded" ||
    reason === "rateLimitExceeded" ||
    reason === "userRateLimitExceeded"
  ) {
    const retryAt = retryAfter(response);
    return new PlatformError(
      "RATE_LIMIT",
      `${operation} quota is unavailable`,
      {
        providerCode,
        retryable: true,
        ...(retryAt === undefined ? {} : { retryAfter: retryAt }),
      },
    );
  }
  if (
    response.status === 403 &&
    (reason === "forbidden" ||
      reason === "insufficientPermissions" ||
      reason === "accessNotConfigured")
  ) {
    return new PlatformError(
      "PERMISSION_ERROR",
      `${operation} is not permitted`,
      { providerCode, retryable: false },
    );
  }
  if (outcomeMayBeUnknown && response.status >= 500) {
    return new PlatformError(
      "OUTCOME_UNKNOWN",
      `${operation} outcome requires reconciliation`,
      { providerCode, retryable: false },
    );
  }
  return new PlatformError(
    response.status >= 500 ? "NETWORK_ERROR" : "PLATFORM_ERROR",
    `${operation} failed with HTTP ${String(response.status)}`,
    { providerCode, retryable: response.status >= 500 },
  );
}

function decodeCommentCursor(value: string | undefined): CommentCursor {
  if (value === undefined) {
    return {
      version: 1,
      mode: "THREADS",
      moderationIndex: 0,
      pageToken: null,
    };
  }
  if (Buffer.byteLength(value, "utf8") > COMMENT_CURSOR_MAX_BYTES) {
    throw new PlatformError(
      "VALIDATION_ERROR",
      "YouTube comment cursor is too large",
    );
  }
  try {
    const decoded = Buffer.from(value, "base64url").toString("utf8");
    if (Buffer.byteLength(decoded, "utf8") > COMMENT_CURSOR_MAX_BYTES) {
      throw new Error("decoded cursor is too large");
    }
    const parsed = commentCursorSchema.safeParse(JSON.parse(decoded));
    if (parsed.success) return parsed.data;
  } catch {
    // Return the same public validation error for every malformed cursor.
  }
  throw new PlatformError(
    "VALIDATION_ERROR",
    "YouTube comment cursor is invalid",
  );
}

function encodeCommentCursor(value: CommentCursor | null): string | null {
  if (value === null) return null;
  const encoded = Buffer.from(JSON.stringify(value), "utf8").toString(
    "base64url",
  );
  if (Buffer.byteLength(encoded, "utf8") > COMMENT_CURSOR_MAX_BYTES) {
    throw new PlatformError(
      "PLATFORM_ERROR",
      "YouTube comment cursor exceeded its limit",
    );
  }
  return encoded;
}

function nextThreadCursor(
  moderationIndex: number,
  pageToken: string | null,
): CommentCursor | null {
  if (pageToken !== null) {
    return { version: 1, mode: "THREADS", moderationIndex, pageToken };
  }
  return moderationIndex < MODERATION_STATES.length - 1
    ? {
        version: 1,
        mode: "THREADS",
        moderationIndex: moderationIndex + 1,
        pageToken: null,
      }
    : null;
}

function providerCommentState(value: string | undefined): string | null {
  switch (value) {
    case "published":
      return "PUBLISHED";
    case "heldForReview":
      return "HELD_FOR_REVIEW";
    case "likelySpam":
      return "LIKELY_SPAM";
    case "rejected":
      return "REJECTED";
    default:
      return null;
  }
}

function commentSince(value: string | undefined): number | null {
  if (value === undefined) return null;
  const parsed = new Date(value).getTime();
  if (!Number.isFinite(parsed)) {
    throw new PlatformError(
      "VALIDATION_ERROR",
      "YouTube comment high-water mark is invalid",
    );
  }
  return parsed;
}

function changedAfter(
  resource: CommentResource,
  since: number | null,
): boolean {
  if (since === null) return true;
  const updatedAt = resource.snippet.updatedAt ?? resource.snippet.publishedAt;
  return new Date(updatedAt).getTime() > since;
}

function unifiedComment(
  resource: CommentResource,
  context: {
    readonly videoId: string | null;
    readonly threadId: string;
    readonly parentId: string | null;
  },
): UnifiedPlatformComment {
  const snippet = resource.snippet;
  return {
    platformCommentId: resource.id,
    platformPostId: context.videoId,
    platformThreadId: context.threadId,
    interactionType: context.parentId === null ? "COMMENT" : "REPLY",
    authorPlatformId:
      snippet.authorChannelId?.value ?? `youtube:unknown:${resource.id}`,
    authorName: snippet.authorDisplayName ?? "YouTube user",
    text: snippet.textOriginal ?? "",
    publishedAt: snippet.publishedAt,
    updatedAt: snippet.updatedAt ?? null,
    parentPlatformCommentId: context.parentId,
    likeCount: snippet.likeCount ?? null,
    providerState: providerCommentState(snippet.moderationStatus),
    raw: {
      moderationStatus: snippet.moderationStatus ?? null,
      source: "youtube-data-api-v3",
    },
  };
}

async function fetchYouTube(
  request: typeof fetch,
  input: URL,
  init: RequestInit,
  operation: string,
  outcomeMayBeUnknown: boolean,
): Promise<Response> {
  try {
    return await request(input, init);
  } catch (error) {
    throw new PlatformError(
      outcomeMayBeUnknown ? "OUTCOME_UNKNOWN" : "NETWORK_ERROR",
      outcomeMayBeUnknown
        ? `${operation} outcome requires manual reconciliation`
        : `${operation} request failed`,
      { cause: error, retryable: !outcomeMayBeUnknown },
    );
  }
}

function title(request: PublishRequest): string {
  const preferred = request.title?.trim();
  const candidate =
    preferred !== undefined && preferred.length > 0
      ? preferred
      : request.text.trim().split("\n")[0];
  if (candidate === undefined || candidate.length === 0) {
    throw new PlatformError(
      "VALIDATION_ERROR",
      "YouTube videos require a title",
    );
  }
  return candidate.slice(0, 100);
}

function requireVideo(request: PublishRequest): PublishMedia {
  if (
    (request.kind !== "VIDEO" && request.kind !== "SHORT") ||
    request.media.length !== 1 ||
    !request.media[0]?.mimeType.startsWith("video/")
  ) {
    throw new PlatformError(
      "VALIDATION_ERROR",
      "YouTube publishing requires exactly one video asset",
    );
  }
  const media = request.media[0];
  if (media.sizeBytes > 256 * 1024 ** 3) {
    throw new PlatformError("MEDIA_ERROR", "YouTube video exceeds 256 GB");
  }
  return media;
}

function validateThumbnail(thumbnail: PublishMedia | null): void {
  if (thumbnail === null) return;
  if (!new Set(["image/jpeg", "image/png"]).has(thumbnail.mimeType)) {
    throw new PlatformError(
      "MEDIA_ERROR",
      "YouTube thumbnails must be JPEG or PNG images",
    );
  }
  if (thumbnail.sizeBytes <= 0 || thumbnail.sizeBytes > 2 * 1024 * 1024) {
    throw new PlatformError(
      "MEDIA_ERROR",
      "YouTube thumbnails must not exceed 2 MB",
    );
  }
}

export class YouTubePlatformAdapter implements PlatformAdapter {
  public readonly metadata = {
    slug: "youtube",
    displayName: "YouTube",
    adapterVersion: "0.1.0",
    apiVersion: "v3",
    capabilityVerifiedAt: VERIFIED_AT,
    mock: false,
  } as const;
  public readonly capabilities = YOUTUBE_CAPABILITIES;
  private readonly request: typeof fetch;
  private readonly now: () => Date;
  private readonly dailyUploadLimit: number;
  private readonly dailyGeneralQuotaLimit: number;
  private readonly dailyAnalyticsSafetyLimit: number;

  public constructor(private readonly options: YouTubePlatformAdapterOptions) {
    if (!/^[a-zA-Z0-9._:-]{1,120}$/u.test(options.quotaProjectKey)) {
      throw new Error("YouTube quota project key is invalid");
    }
    if (
      options.dailyUploadLimit !== undefined &&
      (!Number.isSafeInteger(options.dailyUploadLimit) ||
        options.dailyUploadLimit <= 0)
    ) {
      throw new Error("YouTube daily upload limit is invalid");
    }
    if (
      options.dailyGeneralQuotaLimit !== undefined &&
      (!Number.isSafeInteger(options.dailyGeneralQuotaLimit) ||
        options.dailyGeneralQuotaLimit <= 0)
    ) {
      throw new Error("YouTube daily general quota limit is invalid");
    }
    if (
      options.dailyAnalyticsSafetyLimit !== undefined &&
      (!Number.isSafeInteger(options.dailyAnalyticsSafetyLimit) ||
        options.dailyAnalyticsSafetyLimit <= 0)
    ) {
      throw new Error("YouTube analytics safety limit is invalid");
    }
    this.request = options.fetch ?? fetch;
    this.now = options.now ?? (() => new Date());
    this.dailyUploadLimit = options.dailyUploadLimit ?? 100;
    this.dailyGeneralQuotaLimit = options.dailyGeneralQuotaLimit ?? 10_000;
    this.dailyAnalyticsSafetyLimit = options.dailyAnalyticsSafetyLimit ?? 1_000;
  }

  public getCapabilities(
    _context: PlatformCallContext,
  ): Promise<typeof YOUTUBE_CAPABILITIES> {
    return Promise.resolve(YOUTUBE_CAPABILITIES);
  }

  public readonly publishing = {
    getQuotaRequirements: (
      context: PlatformCallContext,
      request: PublishRequest,
    ): readonly ProviderQuotaRequirement[] => {
      const existingState = operationStateSchema.safeParse(
        context.providerOperationState,
      );
      const thumbnailState = thumbnailStateSchema.safeParse(
        context.providerOperationState,
      );
      if (existingState.success || thumbnailState.success) return [];
      requireVideo(request);
      validateThumbnail(request.thumbnail);
      const fields = platformFieldsSchema.safeParse(request.platformFields);
      if (!fields.success) {
        throw new PlatformError(
          "VALIDATION_ERROR",
          "YouTube platform fields are invalid",
        );
      }
      title(request);
      const quotaWindow = pacificDailyQuotaWindow(this.now());
      return [
        {
          bucketKey: `youtube:${this.options.quotaProjectKey}:videos.insert`,
          quotaType: "videos.insert.daily",
          scope: "DEPLOYMENT",
          units: 1,
          limit: this.dailyUploadLimit,
          windowStartedAt: quotaWindow.windowStartedAt.toISOString(),
          resetAt: quotaWindow.resetAt.toISOString(),
          sourceUrl: QUOTA_SOURCE,
        },
        ...(request.thumbnail === null ? [] : this.generalQuota(50)),
      ];
    },
    publish: async (
      context: PlatformCallContext,
      request: PublishRequest,
    ): Promise<PublishResult> => {
      const media = requireVideo(request);
      validateThumbnail(request.thumbnail);
      const fields = platformFieldsSchema.safeParse(request.platformFields);
      if (!fields.success) {
        throw new PlatformError(
          "VALIDATION_ERROR",
          "YouTube platform fields are invalid",
        );
      }
      const { accessToken } =
        await this.options.credentials.getCredential(context);
      const thumbnailState = thumbnailStateSchema.safeParse(
        context.providerOperationState,
      );
      if (thumbnailState.success) {
        return await this.finishThumbnail(
          accessToken,
          request.thumbnail,
          thumbnailState.data,
          context.signal,
        );
      }
      let state = operationStateSchema.safeParse(
        context.providerOperationState,
      );
      if (context.providerOperationState !== undefined && !state.success) {
        throw new PlatformError(
          "PLATFORM_ERROR",
          "YouTube upload checkpoint is invalid",
        );
      }
      if (!state.success) {
        if (context.checkpointProviderOperation === undefined) {
          throw new PlatformError(
            "PLATFORM_ERROR",
            "YouTube upload checkpoint storage is unavailable",
          );
        }
        const created = await this.beginUpload(
          accessToken,
          request,
          media,
          fields.data,
          context.signal,
        );
        await context.checkpointProviderOperation(created);
        state = operationStateSchema.safeParse(created);
      }
      if (!state.success) {
        throw new PlatformError(
          "PLATFORM_ERROR",
          "YouTube upload state failed",
        );
      }
      const published = await this.resumeUpload(
        accessToken,
        media,
        state.data,
        context.signal,
      );
      if (published.status !== "PUBLISHED" || request.thumbnail === null) {
        return published;
      }
      if (
        published.platformPostId === null ||
        published.platformUrl === null ||
        context.checkpointProviderOperation === undefined
      ) {
        throw new PlatformError(
          "OUTCOME_UNKNOWN",
          "YouTube thumbnail finalization cannot be checkpointed",
          { retryable: true },
        );
      }
      const finalization = {
        kind: "youtube-thumbnail-v1",
        videoId: published.platformPostId,
        platformUrl: published.platformUrl,
        providerRequestId: published.providerRequestId,
        publishedAt:
          typeof published.raw["publishedAt"] === "string"
            ? published.raw["publishedAt"]
            : this.now().toISOString(),
      } as const;
      await context.checkpointProviderOperation(finalization);
      return await this.finishThumbnail(
        accessToken,
        request.thumbnail,
        finalization,
        context.signal,
      );
    },
    getPublishStatus: async (
      context: PlatformCallContext,
      platformPostId: string,
    ): Promise<PublishResult> => {
      const { accessToken } =
        await this.options.credentials.getCredential(context);
      const url = new URL("https://www.googleapis.com/youtube/v3/videos");
      url.search = new URLSearchParams({
        id: platformPostId,
        part: "id,snippet",
      }).toString();
      const response = await fetchYouTube(
        this.request,
        url,
        {
          headers: { authorization: `Bearer ${accessToken}` },
          redirect: "error",
          signal: context.signal,
        },
        "YouTube status",
        false,
      );
      if (!response.ok)
        throw await platformHttpError(response, "YouTube status", false);
      const payload = z
        .looseObject({ items: z.array(videoResponseSchema).max(1) })
        .safeParse(await providerJson(response, "YouTube status", false));
      const video = payload.success ? payload.data.items[0] : undefined;
      return video === undefined
        ? {
            status: "OUTCOME_UNKNOWN",
            platformPostId,
            platformUrl: null,
            providerRequestId: response.headers.get("x-guploader-uploadid"),
            raw: { reconciled: false },
          }
        : this.published(video, response);
    },
  };

  public readonly comments = {
    getListQuotaRequirements: (
      _context: PlatformCallContext,
      request: ListCommentsRequest,
    ): readonly ProviderQuotaRequirement[] => {
      this.commentPageLimit(request.limit);
      decodeCommentCursor(request.cursor);
      commentSince(request.since);
      return this.generalQuota(1);
    },
    list: async (
      context: PlatformCallContext,
      request: ListCommentsRequest,
    ): Promise<CursorPage<UnifiedPlatformComment>> => {
      this.commentPageLimit(request.limit);
      commentSince(request.since);
      const credentials = await this.options.credentials.getCredential(context);
      const cursor = decodeCommentCursor(request.cursor);
      return cursor.mode === "THREADS"
        ? await this.listCommentThreads(
            credentials.accessToken,
            credentials.providerAccountId,
            context.signal,
            request,
            cursor,
          )
        : await this.listCommentReplies(
            credentials.accessToken,
            context.signal,
            request,
            cursor,
          );
    },
    getReplyQuotaRequirements: (
      _context: PlatformCallContext,
      request: ReplyToCommentRequest,
    ): readonly ProviderQuotaRequirement[] => {
      this.commentId(request.platformCommentId);
      const text = request.text.trim();
      if (text.length === 0 || text.length > 10_000) {
        throw new PlatformError(
          "VALIDATION_ERROR",
          "YouTube reply text is invalid",
        );
      }
      return this.generalQuota(50);
    },
    reply: async (
      context: PlatformCallContext,
      request: ReplyToCommentRequest,
    ): Promise<CommentMutationResult> => {
      const parentId = this.commentId(request.platformCommentId);
      const text = request.text.trim();
      if (text.length === 0 || text.length > 10_000) {
        throw new PlatformError(
          "VALIDATION_ERROR",
          "YouTube reply text is invalid",
        );
      }
      const { accessToken } =
        await this.options.credentials.getCredential(context);
      const url = new URL("https://www.googleapis.com/youtube/v3/comments");
      url.searchParams.set("part", "snippet");
      const response = await fetchYouTube(
        this.request,
        url,
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${accessToken}`,
            "content-type": "application/json; charset=UTF-8",
          },
          body: JSON.stringify({ snippet: { parentId, textOriginal: text } }),
          redirect: "error",
          signal: context.signal,
        },
        "YouTube comment reply",
        true,
      );
      if (!response.ok) {
        throw await platformHttpError(response, "YouTube comment reply", true);
      }
      const parsed = commentResourceSchema.safeParse(
        await providerJson(response, "YouTube comment reply", true),
      );
      if (!parsed.success) {
        throw new PlatformError(
          "OUTCOME_UNKNOWN",
          "YouTube comment reply returned an invalid result",
        );
      }
      return {
        platformCommentId: parsed.data.id,
        providerRequestId: response.headers.get("x-goog-request-id"),
        providerState:
          providerCommentState(parsed.data.snippet.moderationStatus) ??
          "PUBLISHED",
        reversible: false,
        raw: { parentId, source: "youtube-data-api-v3" },
      };
    },
    getModerationQuotaRequirements: (
      _context: PlatformCallContext,
      platformCommentId: string,
      _action: CommentModerationAction,
    ): readonly ProviderQuotaRequirement[] => {
      this.commentId(platformCommentId);
      return this.generalQuota(50);
    },
    moderate: async (
      context: PlatformCallContext,
      platformCommentId: string,
      action: CommentModerationAction,
    ): Promise<CommentMutationResult> => {
      const commentId = this.commentId(platformCommentId);
      const { accessToken } =
        await this.options.credentials.getCredential(context);
      const deleting = action === "DELETE";
      const url = new URL(
        deleting
          ? "https://www.googleapis.com/youtube/v3/comments"
          : "https://www.googleapis.com/youtube/v3/comments/setModerationStatus",
      );
      url.searchParams.set("id", commentId);
      if (!deleting) {
        url.searchParams.set(
          "moderationStatus",
          action === "HIDE" ? "rejected" : "published",
        );
      }
      const response = await fetchYouTube(
        this.request,
        url,
        {
          method: deleting ? "DELETE" : "POST",
          headers: { authorization: `Bearer ${accessToken}` },
          redirect: "error",
          signal: context.signal,
        },
        "YouTube comment moderation",
        true,
      );
      if (!response.ok) {
        throw await platformHttpError(
          response,
          "YouTube comment moderation",
          true,
        );
      }
      return {
        platformCommentId: commentId,
        providerRequestId: response.headers.get("x-goog-request-id"),
        providerState: deleting
          ? "DELETED"
          : action === "HIDE"
            ? "REJECTED"
            : "PUBLISHED",
        reversible: !deleting,
        raw: {
          youtubeModerationStatus: deleting
            ? null
            : action === "HIDE"
              ? "rejected"
              : "published",
        },
      };
    },
  };

  public readonly analytics = {
    getQuotaRequirements: (
      _context: PlatformCallContext,
      query: AnalyticsQuery,
    ): readonly ProviderQuotaRequirement[] => {
      this.analyticsQuery(query);
      const now = this.now();
      const windowStartedAt = new Date(
        Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
      );
      const resetAt = new Date(windowStartedAt.getTime() + 86_400_000);
      return [
        {
          bucketKey: `youtube:${this.options.quotaProjectKey}:analytics-safety`,
          quotaType: "social-man.youtube-analytics.requests.daily",
          scope: "DEPLOYMENT",
          units: 1,
          limit: this.dailyAnalyticsSafetyLimit,
          windowStartedAt: windowStartedAt.toISOString(),
          resetAt: resetAt.toISOString(),
          sourceUrl: ANALYTICS_SOURCE,
        },
      ];
    },
    query: async (
      context: PlatformCallContext,
      query: AnalyticsQuery,
    ): Promise<readonly AnalyticsMetric[]> => {
      const request = this.analyticsQuery(query);
      const { accessToken, providerAccountId } =
        await this.options.credentials.getCredential(context);
      if (!/^UC[A-Za-z0-9_-]{20,100}$/u.test(providerAccountId)) {
        throw new PlatformError(
          "PLATFORM_ERROR",
          "Stored YouTube channel ID is invalid",
        );
      }
      const url = new URL("https://youtubeanalytics.googleapis.com/v2/reports");
      url.searchParams.set("ids", `channel==${providerAccountId}`);
      url.searchParams.set("startDate", request.startDate);
      url.searchParams.set("endDate", request.endDate);
      url.searchParams.set("metrics", request.metrics.join(","));
      url.searchParams.set("dimensions", "day");
      url.searchParams.set("sort", "day");
      url.searchParams.set("maxResults", "366");
      if (request.platformPostId !== null) {
        url.searchParams.set("filters", `video==${request.platformPostId}`);
      }
      const response = await fetchYouTube(
        this.request,
        url,
        {
          headers: { authorization: `Bearer ${accessToken}` },
          redirect: "error",
          signal: context.signal,
        },
        "YouTube analytics",
        false,
      );
      if (!response.ok) {
        throw await platformHttpError(response, "YouTube analytics", false);
      }
      const parsed = analyticsResponseSchema.safeParse(
        await providerJson(response, "YouTube analytics", false),
      );
      if (!parsed.success) {
        throw new PlatformError(
          "PLATFORM_ERROR",
          "YouTube analytics report is invalid",
        );
      }
      const expectedHeaders = ["day", ...request.metrics];
      if (
        parsed.data.columnHeaders.length !== expectedHeaders.length ||
        parsed.data.columnHeaders.some(
          (header, index) => header.name !== expectedHeaders[index],
        )
      ) {
        throw new PlatformError(
          "PLATFORM_ERROR",
          "YouTube analytics report columns are unexpected",
        );
      }
      return parsed.data.rows.flatMap((row) =>
        this.analyticsRow(row, request.metrics),
      );
    },
  };

  private async listCommentThreads(
    accessToken: string,
    providerAccountId: string,
    signal: AbortSignal,
    request: ListCommentsRequest,
    cursor: Extract<CommentCursor, { readonly mode: "THREADS" }>,
  ): Promise<CursorPage<UnifiedPlatformComment>> {
    const moderationStatus = MODERATION_STATES[cursor.moderationIndex];
    if (moderationStatus === undefined) {
      throw new PlatformError(
        "VALIDATION_ERROR",
        "YouTube moderation cursor is invalid",
      );
    }
    const url = new URL("https://www.googleapis.com/youtube/v3/commentThreads");
    url.searchParams.set("part", "snippet");
    url.searchParams.set("maxResults", String(request.limit));
    url.searchParams.set("moderationStatus", moderationStatus);
    url.searchParams.set("order", "time");
    url.searchParams.set("textFormat", "plainText");
    if (request.platformPostId === undefined) {
      url.searchParams.set("allThreadsRelatedToChannelId", providerAccountId);
    } else {
      url.searchParams.set("videoId", request.platformPostId);
    }
    if (cursor.pageToken !== null) {
      url.searchParams.set("pageToken", cursor.pageToken);
    }
    const response = await fetchYouTube(
      this.request,
      url,
      {
        headers: { authorization: `Bearer ${accessToken}` },
        redirect: "error",
        signal,
      },
      "YouTube comment sync",
      false,
    );
    if (!response.ok) {
      throw await platformHttpError(response, "YouTube comment sync", false);
    }
    const parsed = commentThreadListSchema.safeParse(
      await providerJson(response, "YouTube comment sync", false),
    );
    if (!parsed.success) {
      throw new PlatformError(
        "PLATFORM_ERROR",
        "YouTube comment page is invalid",
      );
    }
    const since = commentSince(request.since);
    const changedThreads = parsed.data.items.filter((thread) =>
      changedAfter(thread.snippet.topLevelComment, since),
    );
    const reachedHighWater =
      since !== null && changedThreads.length < parsed.data.items.length;
    const items = changedThreads.map((thread) =>
      unifiedComment(thread.snippet.topLevelComment, {
        videoId: thread.snippet.videoId ?? request.platformPostId ?? null,
        threadId: thread.id,
        parentId: null,
      }),
    );
    const pending = changedThreads
      .filter((thread) => thread.snippet.totalReplyCount > 0)
      .map((thread) => ({
        parentId: thread.snippet.topLevelComment.id,
        threadId: thread.id,
        videoId: thread.snippet.videoId ?? request.platformPostId ?? null,
      }));
    const nextThreadPageToken = reachedHighWater
      ? null
      : (parsed.data.nextPageToken ?? null);
    const firstPending = pending[0];
    const nextCursor =
      firstPending === undefined
        ? nextThreadCursor(cursor.moderationIndex, nextThreadPageToken)
        : {
            version: 1 as const,
            mode: "REPLIES" as const,
            moderationIndex: cursor.moderationIndex,
            current: firstPending,
            remaining: pending.slice(1),
            replyPageToken: null,
            nextThreadPageToken,
          };
    return { items, nextCursor: encodeCommentCursor(nextCursor) };
  }

  private async listCommentReplies(
    accessToken: string,
    signal: AbortSignal,
    request: ListCommentsRequest,
    cursor: Extract<CommentCursor, { readonly mode: "REPLIES" }>,
  ): Promise<CursorPage<UnifiedPlatformComment>> {
    const url = new URL("https://www.googleapis.com/youtube/v3/comments");
    url.searchParams.set("part", "snippet");
    url.searchParams.set("parentId", cursor.current.parentId);
    url.searchParams.set("maxResults", String(request.limit));
    url.searchParams.set("textFormat", "plainText");
    if (cursor.replyPageToken !== null) {
      url.searchParams.set("pageToken", cursor.replyPageToken);
    }
    const response = await fetchYouTube(
      this.request,
      url,
      {
        headers: { authorization: `Bearer ${accessToken}` },
        redirect: "error",
        signal,
      },
      "YouTube comment reply sync",
      false,
    );
    if (!response.ok) {
      throw await platformHttpError(
        response,
        "YouTube comment reply sync",
        false,
      );
    }
    const parsed = commentListSchema.safeParse(
      await providerJson(response, "YouTube comment reply sync", false),
    );
    if (!parsed.success) {
      throw new PlatformError(
        "PLATFORM_ERROR",
        "YouTube comment reply page is invalid",
      );
    }
    const items = parsed.data.items.map((comment) =>
      unifiedComment(comment, {
        videoId: cursor.current.videoId,
        threadId: cursor.current.threadId,
        parentId: cursor.current.parentId,
      }),
    );
    let nextCursor: CommentCursor | null;
    if (parsed.data.nextPageToken !== undefined) {
      nextCursor = {
        ...cursor,
        replyPageToken: parsed.data.nextPageToken,
      };
    } else {
      const nextParent = cursor.remaining[0];
      nextCursor =
        nextParent === undefined
          ? nextThreadCursor(cursor.moderationIndex, cursor.nextThreadPageToken)
          : {
              ...cursor,
              current: nextParent,
              remaining: cursor.remaining.slice(1),
              replyPageToken: null,
            };
    }
    return { items, nextCursor: encodeCommentCursor(nextCursor) };
  }

  private commentId(value: string): string {
    if (value.length === 0 || value.length > 500) {
      throw new PlatformError(
        "VALIDATION_ERROR",
        "YouTube comment ID is invalid",
      );
    }
    return value;
  }

  private analyticsQuery(query: AnalyticsQuery): {
    readonly startDate: string;
    readonly endDate: string;
    readonly metrics: readonly YouTubeAnalyticsMetric[];
    readonly platformPostId: string | null;
  } {
    const start = new Date(query.startAt);
    const end = new Date(query.endAt);
    if (
      !Number.isFinite(start.getTime()) ||
      !Number.isFinite(end.getTime()) ||
      end < start ||
      end.getTime() - start.getTime() > 366 * 86_400_000
    ) {
      throw new PlatformError(
        "VALIDATION_ERROR",
        "YouTube analytics date range is invalid",
      );
    }
    if (
      query.metrics.length < 1 ||
      query.metrics.length > 10 ||
      new Set(query.metrics).size !== query.metrics.length
    ) {
      throw new PlatformError(
        "VALIDATION_ERROR",
        "YouTube analytics metrics are invalid",
      );
    }
    const metrics: YouTubeAnalyticsMetric[] = [];
    for (const metric of query.metrics) {
      if (!Object.hasOwn(ANALYTICS_METRICS, metric)) {
        throw new PlatformError(
          "VALIDATION_ERROR",
          "YouTube analytics metric is unsupported",
        );
      }
      metrics.push(metric as YouTubeAnalyticsMetric);
    }
    const platformPostId = query.platformPostId ?? null;
    if (
      (query.subjectType === "POST" && platformPostId === null) ||
      (query.subjectType === "ACCOUNT" && platformPostId !== null) ||
      (platformPostId !== null &&
        !/^[A-Za-z0-9_-]{1,100}$/u.test(platformPostId))
    ) {
      throw new PlatformError(
        "VALIDATION_ERROR",
        "YouTube analytics subject is invalid",
      );
    }
    return {
      startDate: start.toISOString().slice(0, 10),
      endDate: end.toISOString().slice(0, 10),
      metrics,
      platformPostId,
    };
  }

  private analyticsRow(
    row: readonly (string | number)[],
    metrics: readonly YouTubeAnalyticsMetric[],
  ): readonly AnalyticsMetric[] {
    const day = row[0];
    if (
      row.length !== metrics.length + 1 ||
      typeof day !== "string" ||
      !/^\d{4}-\d{2}-\d{2}$/u.test(day)
    ) {
      throw new PlatformError(
        "PLATFORM_ERROR",
        "YouTube analytics report row is invalid",
      );
    }
    const windowStart = new Date(`${day}T00:00:00.000Z`);
    if (
      !Number.isFinite(windowStart.getTime()) ||
      windowStart.toISOString().slice(0, 10) !== day
    ) {
      throw new PlatformError(
        "PLATFORM_ERROR",
        "YouTube analytics report day is invalid",
      );
    }
    const windowEnd = new Date(windowStart.getTime() + 86_400_000);
    return metrics.map((providerMetric, index) => {
      const value = row[index + 1];
      if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
        throw new PlatformError(
          "PLATFORM_ERROR",
          "YouTube analytics metric value is invalid",
        );
      }
      const definition = ANALYTICS_METRICS[providerMetric];
      return {
        providerMetric,
        normalizedName: definition.normalizedName,
        value,
        unit: definition.unit,
        definition: definition.definition,
        definitionVersion: ANALYTICS_DEFINITION_VERSION,
        aggregationSafe: definition.aggregationSafe,
        windowStart: windowStart.toISOString(),
        windowEnd: windowEnd.toISOString(),
        raw: { day, source: "youtube-analytics-api-v2" },
      };
    });
  }

  private commentPageLimit(value: number): void {
    if (!Number.isInteger(value) || value < 1 || value > 100) {
      throw new PlatformError(
        "VALIDATION_ERROR",
        "YouTube comment page limit is invalid",
      );
    }
  }

  private generalQuota(units: number): readonly ProviderQuotaRequirement[] {
    const quotaWindow = pacificDailyQuotaWindow(this.now());
    return [
      {
        bucketKey: `youtube:${this.options.quotaProjectKey}:general`,
        quotaType: "youtube-data-api.general.daily",
        scope: "DEPLOYMENT",
        units,
        limit: this.dailyGeneralQuotaLimit,
        windowStartedAt: quotaWindow.windowStartedAt.toISOString(),
        resetAt: quotaWindow.resetAt.toISOString(),
        sourceUrl: QUOTA_SOURCE,
      },
    ];
  }

  private async beginUpload(
    accessToken: string,
    request: PublishRequest,
    media: PublishMedia,
    fields: z.output<typeof platformFieldsSchema>,
    signal: AbortSignal,
  ): Promise<z.output<typeof operationStateSchema>> {
    const url = new URL("https://www.googleapis.com/upload/youtube/v3/videos");
    url.search = new URLSearchParams({
      uploadType: "resumable",
      part: "snippet,status",
      notifySubscribers: String(fields.notifySubscribers),
    }).toString();
    const privacyStatus = this.options.allowPublicUploads
      ? fields.privacyStatus
      : "private";
    const response = await fetchYouTube(
      this.request,
      url,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${accessToken}`,
          "content-type": "application/json; charset=UTF-8",
          "x-upload-content-length": String(media.sizeBytes),
          "x-upload-content-type": media.mimeType,
        },
        body: JSON.stringify({
          snippet: {
            title: title(request),
            description: request.text.slice(0, 5_000),
            categoryId: fields.categoryId,
            tags: fields.tags,
          },
          status: {
            privacyStatus,
            ...(fields.madeForKids === undefined
              ? {}
              : { selfDeclaredMadeForKids: fields.madeForKids }),
          },
        }),
        redirect: "error",
        signal,
      },
      "YouTube upload initialization",
      false,
    );
    if (!response.ok) {
      throw await platformHttpError(
        response,
        "YouTube upload initialization",
        false,
      );
    }
    const location = response.headers.get("location");
    if (location === null) {
      throw new PlatformError(
        "PLATFORM_ERROR",
        "YouTube upload initialization omitted its session",
      );
    }
    return {
      kind: "youtube-resumable-v1",
      uploadUrl: checkedUploadUrl(location).toString(),
      sizeBytes: media.sizeBytes,
      mimeType: media.mimeType,
      createdAt: this.now().toISOString(),
    };
  }

  private async finishThumbnail(
    accessToken: string,
    thumbnail: PublishMedia | null,
    state: z.output<typeof thumbnailStateSchema>,
    signal: AbortSignal,
  ): Promise<PublishResult> {
    if (thumbnail === null) {
      throw new PlatformError(
        "MEDIA_ERROR",
        "YouTube thumbnail checkpoint no longer matches the content variant",
      );
    }
    const source = await this.request(thumbnail.downloadUrl, {
      redirect: "error",
      signal,
    });
    const body = validateMediaSource(source, 0, thumbnail.sizeBytes);
    const url = new URL(
      "https://www.googleapis.com/upload/youtube/v3/thumbnails/set",
    );
    url.search = new URLSearchParams({
      uploadType: "media",
      videoId: state.videoId,
    }).toString();
    const response = await fetchYouTube(
      this.request,
      url,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${accessToken}`,
          "content-length": String(thumbnail.sizeBytes),
          "content-type": thumbnail.mimeType,
        },
        body,
        redirect: "error",
        signal,
        duplex: "half",
      },
      "YouTube thumbnail upload",
      false,
    );
    if (!response.ok) {
      throw await platformHttpError(
        response,
        "YouTube thumbnail upload",
        false,
      );
    }
    await providerJson(response, "YouTube thumbnail upload", false);
    return {
      status: "PUBLISHED",
      platformPostId: state.videoId,
      platformUrl: state.platformUrl,
      providerRequestId: state.providerRequestId,
      raw: {
        publishedAt: state.publishedAt,
        thumbnail: {
          applied: true,
          mediaAssetId: thumbnail.mediaAssetId,
          source: THUMBNAIL_SOURCE,
        },
      },
    };
  }

  private async resumeUpload(
    accessToken: string,
    media: PublishMedia,
    state: z.output<typeof operationStateSchema>,
    signal: AbortSignal,
  ): Promise<PublishResult> {
    if (
      state.sizeBytes !== media.sizeBytes ||
      state.mimeType !== media.mimeType
    ) {
      throw new PlatformError(
        "MEDIA_ERROR",
        "YouTube upload checkpoint does not match the media asset",
      );
    }
    const uploadUrl = checkedUploadUrl(state.uploadUrl);
    const status = await fetchYouTube(
      this.request,
      uploadUrl,
      {
        method: "PUT",
        headers: {
          authorization: `Bearer ${accessToken}`,
          "content-length": "0",
          "content-range": `bytes */${String(media.sizeBytes)}`,
        },
        redirect: "error",
        signal,
      },
      "YouTube upload reconciliation",
      false,
    );
    if (status.ok) return await this.readPublished(status);
    if (status.status !== 308) {
      throw await platformHttpError(
        status,
        "YouTube upload reconciliation",
        true,
      );
    }
    const offset = uploadedBytes(status);
    if (offset >= media.sizeBytes) {
      return {
        status: "PROCESSING",
        platformPostId: null,
        platformUrl: null,
        providerRequestId: status.headers.get("x-guploader-uploadid"),
        raw: { uploadedBytes: offset },
      };
    }
    const source = await this.request(media.downloadUrl, {
      headers: offset === 0 ? {} : { range: `bytes=${String(offset)}-` },
      redirect: "error",
      signal,
    });
    const sourceBody = validateMediaSource(source, offset, media.sizeBytes);
    let upload: Response;
    try {
      upload = await this.request(uploadUrl, {
        method: "PUT",
        headers: {
          authorization: `Bearer ${accessToken}`,
          "content-length": String(media.sizeBytes - offset),
          "content-range": `bytes ${String(offset)}-${String(media.sizeBytes - 1)}/${String(media.sizeBytes)}`,
          "content-type": media.mimeType,
        },
        body: sourceBody,
        redirect: "error",
        signal,
        duplex: "half",
      });
    } catch (error) {
      throw new PlatformError(
        "OUTCOME_UNKNOWN",
        "YouTube upload outcome requires reconciliation",
        { cause: error, retryable: true },
      );
    }
    if (upload.ok) return await this.readPublished(upload);
    if (upload.status === 308) {
      return {
        status: "PROCESSING",
        platformPostId: null,
        platformUrl: null,
        providerRequestId: upload.headers.get("x-guploader-uploadid"),
        raw: { uploadedBytes: uploadedBytes(upload) },
      };
    }
    throw await platformHttpError(upload, "YouTube video upload", true);
  }

  private async readPublished(response: Response): Promise<PublishResult> {
    const parsed = videoResponseSchema.safeParse(
      await providerJson(response, "YouTube video upload", true),
    );
    if (!parsed.success) {
      throw new PlatformError(
        "OUTCOME_UNKNOWN",
        "YouTube completed the upload with an invalid response",
        { retryable: true },
      );
    }
    return this.published(parsed.data, response);
  }

  private published(
    video: z.output<typeof videoResponseSchema>,
    response: Response,
  ): PublishResult {
    return {
      status: "PUBLISHED",
      platformPostId: video.id,
      platformUrl: `https://www.youtube.com/watch?v=${encodeURIComponent(video.id)}`,
      providerRequestId: response.headers.get("x-guploader-uploadid"),
      raw: {
        publishedAt: video.snippet?.publishedAt ?? this.now().toISOString(),
      },
    };
  }
}
