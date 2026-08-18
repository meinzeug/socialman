import { z } from "zod";

import {
  PlatformError,
  CAPABILITY_KEYS,
  type CapabilityDescriptor,
  type PlatformAdapter,
  type PlatformCallContext,
  type PublishMedia,
  type PublishRequest,
  type PublishResult,
  type ProviderQuotaRequirement,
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

export const YOUTUBE_OFFICIAL_CAPABILITIES = withCapabilities(
  unsupportedCapabilities(API_SOURCE, VERIFIED_AT),
  {
    ACCOUNT_READ: supported([READ_SCOPE]),
    TOKEN_REFRESH: supported([]),
    PUBLISH_VIDEO: supported([UPLOAD_SCOPE], API_SOURCE, [
      "Uploads from unaudited API projects are restricted to private visibility.",
    ]),
    PUBLISH_SHORT: supported([UPLOAD_SCOPE], SHORTS_SOURCE, [
      "Shorts use the normal video upload API and are classified by YouTube.",
    ]),
    COMMENTS_READ: supported([READ_SCOPE]),
    COMMENTS_REPLY: supported([FORCE_SSL_SCOPE]),
    COMMENTS_DELETE: supported([FORCE_SSL_SCOPE], API_SOURCE, [
      "YouTube delete and moderation-state operations have distinct semantics.",
    ]),
    COMMENTS_HIDE: supported([FORCE_SSL_SCOPE], API_SOURCE, [
      "Mapped to supported held-for-review/rejected moderation states, not a generic hide flag.",
    ]),
    COMMENT_LIKES_READ: supported([READ_SCOPE], API_SOURCE, [
      "Read counts are distinct from changing viewer ratings.",
    ]),
    ANALYTICS_READ: supported([READ_SCOPE, ANALYTICS_SCOPE]),
  },
);

function notYetDeployed(
  descriptor: CapabilityDescriptor,
): CapabilityDescriptor {
  return {
    ...descriptor,
    status: "UNSUPPORTED",
    restrictions: [
      "The official API supports this operation, but this adapter operation is not deployed.",
      ...descriptor.restrictions,
    ],
  };
}

/** Capabilities that this concrete adapter can execute in the current release. */
export const YOUTUBE_CAPABILITIES = withCapabilities(
  YOUTUBE_OFFICIAL_CAPABILITIES,
  {
    COMMENTS_READ: notYetDeployed(YOUTUBE_OFFICIAL_CAPABILITIES.COMMENTS_READ),
    COMMENTS_REPLY: notYetDeployed(
      YOUTUBE_OFFICIAL_CAPABILITIES.COMMENTS_REPLY,
    ),
    COMMENTS_DELETE: notYetDeployed(
      YOUTUBE_OFFICIAL_CAPABILITIES.COMMENTS_DELETE,
    ),
    COMMENTS_HIDE: notYetDeployed(YOUTUBE_OFFICIAL_CAPABILITIES.COMMENTS_HIDE),
    COMMENT_LIKES_READ: notYetDeployed(
      YOUTUBE_OFFICIAL_CAPABILITIES.COMMENT_LIKES_READ,
    ),
    ANALYTICS_READ: notYetDeployed(
      YOUTUBE_OFFICIAL_CAPABILITIES.ANALYTICS_READ,
    ),
  },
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

export interface YouTubeAccessTokenProvider {
  getAccessToken(context: PlatformCallContext): Promise<string>;
}

export interface YouTubePlatformAdapterOptions {
  readonly credentials: YouTubeAccessTokenProvider;
  readonly quotaProjectKey: string;
  readonly fetch?: typeof fetch;
  readonly allowPublicUploads?: boolean;
  readonly dailyUploadLimit?: number;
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

async function platformHttpError(
  response: Response,
  operation: string,
  outcomeMayBeUnknown: boolean,
): Promise<PlatformError> {
  let reason: string | undefined;
  try {
    const parsed = providerErrorSchema.safeParse(await response.json());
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
    reason === "dailyLimitExceeded"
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
  if (outcomeMayBeUnknown && response.status >= 500) {
    return new PlatformError(
      "OUTCOME_UNKNOWN",
      `${operation} outcome requires reconciliation`,
      { providerCode, retryable: true },
    );
  }
  return new PlatformError(
    response.status >= 500 ? "NETWORK_ERROR" : "PLATFORM_ERROR",
    `${operation} failed with HTTP ${String(response.status)}`,
    { providerCode, retryable: response.status >= 500 },
  );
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
    this.request = options.fetch ?? fetch;
    this.now = options.now ?? (() => new Date());
    this.dailyUploadLimit = options.dailyUploadLimit ?? 100;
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
      if (existingState.success) return [];
      requireVideo(request);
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
      ];
    },
    publish: async (
      context: PlatformCallContext,
      request: PublishRequest,
    ): Promise<PublishResult> => {
      const media = requireVideo(request);
      const fields = platformFieldsSchema.safeParse(request.platformFields);
      if (!fields.success) {
        throw new PlatformError(
          "VALIDATION_ERROR",
          "YouTube platform fields are invalid",
        );
      }
      const accessToken =
        await this.options.credentials.getAccessToken(context);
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
      return await this.resumeUpload(
        accessToken,
        media,
        state.data,
        context.signal,
      );
    },
    getPublishStatus: async (
      context: PlatformCallContext,
      platformPostId: string,
    ): Promise<PublishResult> => {
      const accessToken =
        await this.options.credentials.getAccessToken(context);
      const url = new URL("https://www.googleapis.com/youtube/v3/videos");
      url.search = new URLSearchParams({
        id: platformPostId,
        part: "id,snippet",
      }).toString();
      const response = await this.request(url, {
        headers: { authorization: `Bearer ${accessToken}` },
        redirect: "error",
        signal: context.signal,
      });
      if (!response.ok)
        throw await platformHttpError(response, "YouTube status", false);
      const payload = z
        .looseObject({ items: z.array(videoResponseSchema).max(1) })
        .safeParse(await response.json());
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
    const response = await this.request(url, {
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
    });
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
    const status = await this.request(uploadUrl, {
      method: "PUT",
      headers: {
        authorization: `Bearer ${accessToken}`,
        "content-length": "0",
        "content-range": `bytes */${String(media.sizeBytes)}`,
      },
      redirect: "error",
      signal,
    });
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
    const parsed = videoResponseSchema.safeParse(await response.json());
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
