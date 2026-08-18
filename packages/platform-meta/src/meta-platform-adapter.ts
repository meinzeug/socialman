import { z } from "zod";

import {
  PlatformError,
  type PlatformAdapter,
  type PlatformCallContext,
  type PublishMedia,
  type PublishRequest,
  type PublishResult,
} from "@social-man/platform-core";

import {
  FACEBOOK_CAPABILITIES,
  INSTAGRAM_CAPABILITIES,
} from "./meta-capabilities.js";

const VERIFIED_AT = "2026-08-18";
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const PULL_URL_TTL_SECONDS = 60 * 60;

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

export interface MetaCredentialProvider {
  getCredential(context: PlatformCallContext): Promise<{
    readonly accessToken: string;
    readonly providerAccountId: string;
  }>;
}

export interface MetaPlatformAdapterOptions {
  readonly platform: "facebook" | "instagram";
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

export class MetaPlatformAdapter implements PlatformAdapter {
  public readonly metadata;
  public readonly capabilities;
  private readonly request: typeof fetch;
  private readonly graphVersion: string;
  private readonly now: () => Date;

  public constructor(private readonly options: MetaPlatformAdapterOptions) {
    if (
      options.graphVersion !== undefined &&
      !/^v\d{1,2}\.0$/u.test(options.graphVersion)
    ) {
      throw new Error("Meta Graph API version is invalid");
    }
    this.graphVersion = options.graphVersion ?? "v26.0";
    this.request = options.fetch ?? fetch;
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
    } else {
      throw new PlatformError(
        "VALIDATION_ERROR",
        "This Facebook adapter currently supports text and image posts",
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

  private graphUrl(path: string): URL {
    return new URL(
      `https://graph.facebook.com/${this.graphVersion}/${path.replace(/^\/+/, "")}`,
    );
  }
}
