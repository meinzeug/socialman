import { createHmac } from "node:crypto";

import { describe, expect, it, vi } from "vitest";

import {
  ids,
  type AccountId,
  type PublishingTargetId,
  type WorkspaceId,
} from "@social-man/shared";
import {
  inspectAdapterContract,
  type PlatformCallContext,
  type PublishRequest,
} from "@social-man/platform-core";

import { MetaPlatformAdapter } from "./meta-platform-adapter.js";

const workspaceId: WorkspaceId = ids.workspace(
  "80e33247-6d86-443f-b8c5-06358af9700f",
);
const accountId: AccountId = ids.account(
  "9b7039c2-93c2-4980-bae5-0c65f803498e",
);
const targetId: PublishingTargetId = ids.publishingTarget(
  "f7229de1-e2b7-44e9-b80c-970c12bd2544",
);
const appSecret = "meta-app-secret-for-adapter-tests";

function context(
  providerOperationState?: Readonly<Record<string, unknown>>,
  checkpointProviderOperation = vi.fn().mockResolvedValue(undefined),
): PlatformCallContext {
  return {
    workspaceId,
    accountId,
    requestId: "request-1",
    correlationId: "correlation-1",
    deadline: new Date("2026-08-18T13:00:00.000Z"),
    signal: new AbortController().signal,
    idempotencyKey: "target-1",
    ...(providerOperationState === undefined ? {} : { providerOperationState }),
    checkpointProviderOperation,
  };
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function requestedUrl(input: Parameters<typeof fetch>[0] | undefined): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.toString();
  if (input instanceof Request) return input.url;
  throw new Error("fetch call is missing its URL");
}

function credentials(providerAccountId: string) {
  return {
    getCredential: vi.fn().mockResolvedValue({
      accessToken: "page-access-token",
      providerAccountId,
    }),
  };
}

const textRequest: PublishRequest = {
  targetId,
  kind: "TEXT",
  title: null,
  text: "A Facebook Page post",
  media: [],
  thumbnail: null,
  platformFields: {},
};
const reelRequest: PublishRequest = {
  targetId,
  kind: "SHORT",
  title: "A Reel",
  text: "A Reel caption",
  media: [
    {
      mediaAssetId: "video-asset",
      downloadUrl: "https://storage.example.test/signed-reel",
      mimeType: "video/mp4",
      sha256: "a".repeat(64),
      sizeBytes: 1_024,
      width: 1080,
      height: 1920,
      durationSeconds: 30,
    },
  ],
  thumbnail: null,
  platformFields: {},
};
const videoRequest: PublishRequest = {
  ...reelRequest,
  kind: "VIDEO",
  title: "A Page video",
  text: "A Page video description",
};

describe("MetaPlatformAdapter publishing", () => {
  it("reports only the operations exposed by each deployed adapter", () => {
    for (const platform of ["facebook", "instagram"] as const) {
      const adapter = new MetaPlatformAdapter({
        platform,
        appSecret,
        credentials: credentials(`${platform}-account`),
      });
      expect(inspectAdapterContract(adapter)).toEqual([]);
      expect(adapter.publishing.mediaUrlTtlSeconds).toBe(3_600);
      expect(adapter.metadata.apiVersion).toBe("v26.0");
    }
  });

  it("checkpoints Facebook before a non-idempotent Page mutation", async () => {
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(json({ id: "page-1_123" }));
    const checkpoint = vi.fn().mockResolvedValue(undefined);
    const adapter = new MetaPlatformAdapter({
      platform: "facebook",
      appSecret,
      credentials: credentials("page-1"),
      fetch: request,
      now: () => new Date("2026-08-18T12:00:00.000Z"),
    });

    const result = await adapter.publishing.publish(
      context(undefined, checkpoint),
      textRequest,
    );

    expect(result).toMatchObject({
      status: "PUBLISHED",
      platformPostId: "page-1_123",
    });
    expect(checkpoint).toHaveBeenCalledWith({
      kind: "meta-facebook-publish-v1",
      phase: "PUBLISHING",
      startedAt: "2026-08-18T12:00:00.000Z",
    });
    expect(checkpoint.mock.invocationCallOrder[0]).toBeLessThan(
      request.mock.invocationCallOrder[0] ?? Number.MAX_SAFE_INTEGER,
    );
    const body = request.mock.calls[0]?.[1]?.body;
    expect(body).toBeInstanceOf(URLSearchParams);
    expect(body instanceof URLSearchParams ? body.get("message") : null).toBe(
      "A Facebook Page post",
    );
  });

  it("never repeats an ambiguous Facebook mutation", async () => {
    const request = vi.fn<typeof fetch>();
    const adapter = new MetaPlatformAdapter({
      platform: "facebook",
      appSecret,
      credentials: credentials("page-1"),
      fetch: request,
    });

    await expect(
      adapter.publishing.publish(
        context({
          kind: "meta-facebook-publish-v1",
          phase: "PUBLISHING",
          startedAt: "2026-08-18T12:00:00Z",
        }),
        textRequest,
      ),
    ).rejects.toMatchObject({
      category: "OUTCOME_UNKNOWN",
      retryable: false,
    });
    expect(request).not.toHaveBeenCalled();
  });

  it("publishes a Facebook Page video through the videos edge", async () => {
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(json({ id: "page-video-1" }));
    const checkpoint = vi.fn().mockResolvedValue(undefined);
    const adapter = new MetaPlatformAdapter({
      platform: "facebook",
      appSecret,
      credentials: credentials("page-1"),
      fetch: request,
      now: () => new Date("2026-08-18T12:00:00.000Z"),
    });

    const result = await adapter.publishing.publish(
      context(undefined, checkpoint),
      videoRequest,
    );

    expect(result).toMatchObject({
      status: "PUBLISHED",
      platformPostId: "page-video-1",
      raw: { edge: "videos" },
    });
    expect(requestedUrl(request.mock.calls[0]?.[0])).toContain(
      "/page-1/videos",
    );
    const body = request.mock.calls[0]?.[1]?.body;
    expect(body).toBeInstanceOf(URLSearchParams);
    if (!(body instanceof URLSearchParams)) throw new Error("missing form");
    expect(Object.fromEntries(body.entries())).toMatchObject({
      file_url: "https://storage.example.test/signed-reel",
      title: "A Page video",
      description: "A Page video description",
      published: "true",
    });
    expect(checkpoint.mock.invocationCallOrder[0]).toBeLessThan(
      request.mock.invocationCallOrder[0] ?? Number.MAX_SAFE_INTEGER,
    );
  });

  it("publishes a Facebook Reel through start, transfer, and finish", async () => {
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        json({
          video_id: "reel-video-1",
          upload_url:
            "https://rupload.facebook.com/video-upload/v26.0/reel-video-1",
        }),
      )
      .mockResolvedValueOnce(json({ success: true }))
      .mockResolvedValueOnce(
        json({ success: true, post_id: "page-1_reel-video-1" }),
      );
    const checkpoint = vi.fn().mockResolvedValue(undefined);
    const adapter = new MetaPlatformAdapter({
      platform: "facebook",
      appSecret,
      credentials: credentials("page-1"),
      fetch: request,
      now: () => new Date("2026-08-18T12:00:00.000Z"),
    });

    const result = await adapter.publishing.publish(
      context(undefined, checkpoint),
      reelRequest,
    );

    expect(result).toMatchObject({
      status: "PUBLISHED",
      platformPostId: "page-1_reel-video-1",
      raw: { videoId: "reel-video-1" },
    });
    expect(request).toHaveBeenCalledTimes(3);
    expect(requestedUrl(request.mock.calls[0]?.[0])).toContain(
      "/page-1/video_reels",
    );
    expect(requestedUrl(request.mock.calls[1]?.[0])).toBe(
      "https://rupload.facebook.com/video-upload/v26.0/reel-video-1",
    );
    expect(request.mock.calls[1]?.[1]?.headers).toMatchObject({
      authorization: "OAuth page-access-token",
      file_url: "https://storage.example.test/signed-reel",
    });
    const finishBody = request.mock.calls[2]?.[1]?.body;
    expect(finishBody).toBeInstanceOf(URLSearchParams);
    if (!(finishBody instanceof URLSearchParams)) {
      throw new Error("missing finish form");
    }
    expect(Object.fromEntries(finishBody.entries())).toMatchObject({
      upload_phase: "finish",
      video_id: "reel-video-1",
      video_state: "PUBLISHED",
      title: "A Reel",
      description: "A Reel caption",
    });
    expect(checkpoint).toHaveBeenNthCalledWith(1, {
      kind: "meta-facebook-reel-v1",
      phase: "STARTING",
      startedAt: "2026-08-18T12:00:00.000Z",
    });
    expect(checkpoint).toHaveBeenNthCalledWith(2, {
      kind: "meta-facebook-reel-v1",
      phase: "TRANSFER",
      videoId: "reel-video-1",
      uploadUrl: "https://rupload.facebook.com/video-upload/v26.0/reel-video-1",
      createdAt: "2026-08-18T12:00:00.000Z",
    });
    expect(checkpoint).toHaveBeenNthCalledWith(3, {
      kind: "meta-facebook-reel-v1",
      phase: "UPLOADED",
      videoId: "reel-video-1",
      uploadedAt: "2026-08-18T12:00:00.000Z",
    });
    expect(checkpoint).toHaveBeenNthCalledWith(4, {
      kind: "meta-facebook-reel-v1",
      phase: "FINISHING",
      videoId: "reel-video-1",
      startedAt: "2026-08-18T12:00:00.000Z",
    });
    for (let index = 0; index < 3; index += 1) {
      expect(checkpoint.mock.invocationCallOrder[index]).toBeLessThan(
        request.mock.invocationCallOrder[index] ?? Number.MAX_SAFE_INTEGER,
      );
    }
  });

  it("resumes a Facebook Reel transfer without creating another video", async () => {
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(json({ success: true }))
      .mockResolvedValueOnce(json({ success: true }));
    const checkpoint = vi.fn().mockResolvedValue(undefined);
    const adapter = new MetaPlatformAdapter({
      platform: "facebook",
      appSecret,
      credentials: credentials("page-1"),
      fetch: request,
      now: () => new Date("2026-08-18T12:00:30.000Z"),
    });

    const result = await adapter.publishing.publish(
      context(
        {
          kind: "meta-facebook-reel-v1",
          phase: "TRANSFER",
          videoId: "reel-video-1",
          uploadUrl:
            "https://rupload.facebook.com/video-upload/v26.0/reel-video-1",
          createdAt: "2026-08-18T12:00:00Z",
        },
        checkpoint,
      ),
      reelRequest,
    );

    expect(result).toMatchObject({
      status: "PUBLISHED",
      platformPostId: "reel-video-1",
    });
    expect(request).toHaveBeenCalledTimes(2);
    expect(requestedUrl(request.mock.calls[0]?.[0])).toContain(
      "rupload.facebook.com",
    );
    expect(requestedUrl(request.mock.calls[1]?.[0])).toContain(
      "/page-1/video_reels",
    );
  });

  it.each(["STARTING", "FINISHING"] as const)(
    "never repeats an ambiguous Facebook Reel %s operation",
    async (phase) => {
      const request = vi.fn<typeof fetch>();
      const adapter = new MetaPlatformAdapter({
        platform: "facebook",
        appSecret,
        credentials: credentials("page-1"),
        fetch: request,
      });
      const providerOperationState =
        phase === "STARTING"
          ? {
              kind: "meta-facebook-reel-v1" as const,
              phase,
              startedAt: "2026-08-18T12:00:00Z",
            }
          : {
              kind: "meta-facebook-reel-v1" as const,
              phase,
              videoId: "reel-video-1",
              startedAt: "2026-08-18T12:00:00Z",
            };

      await expect(
        adapter.publishing.publish(
          context(providerOperationState),
          reelRequest,
        ),
      ).rejects.toMatchObject({
        category: "OUTCOME_UNKNOWN",
        retryable: false,
      });
      expect(request).not.toHaveBeenCalled();
    },
  );

  it("rejects an untrusted Facebook Reel upload URL before sending credentials", async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValueOnce(
      json({
        video_id: "reel-video-1",
        upload_url: "https://attacker.example/video-upload/steal",
      }),
    );
    const adapter = new MetaPlatformAdapter({
      platform: "facebook",
      appSecret,
      credentials: credentials("page-1"),
      fetch: request,
    });

    await expect(
      adapter.publishing.publish(context(), reelRequest),
    ).rejects.toMatchObject({ category: "PLATFORM_ERROR" });
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("creates and polls an Instagram container before publication", async () => {
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(json({ id: "container-1" }))
      .mockResolvedValueOnce(
        json({ id: "container-1", status_code: "IN_PROGRESS" }),
      );
    const checkpoint = vi.fn().mockResolvedValue(undefined);
    const adapter = new MetaPlatformAdapter({
      platform: "instagram",
      appSecret,
      credentials: credentials("ig-1"),
      fetch: request,
      now: () => new Date("2026-08-18T12:00:00.000Z"),
    });

    const result = await adapter.publishing.publish(
      context(undefined, checkpoint),
      reelRequest,
    );

    expect(result).toMatchObject({
      status: "PROCESSING",
      raw: { containerId: "container-1", status: "IN_PROGRESS" },
    });
    expect(checkpoint).toHaveBeenCalledWith({
      kind: "meta-instagram-publish-v1",
      phase: "CONTAINER",
      containerId: "container-1",
      createdAt: "2026-08-18T12:00:00.000Z",
    });
    const body = request.mock.calls[0]?.[1]?.body;
    expect(body).toBeInstanceOf(URLSearchParams);
    expect(
      body instanceof URLSearchParams ? body.get("media_type") : null,
    ).toBe("REELS");
  });

  it("publishes a finished Instagram container after a second checkpoint", async () => {
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        json({ id: "container-1", status_code: "FINISHED" }),
      )
      .mockResolvedValueOnce(json({ id: "ig-media-1" }));
    const checkpoint = vi.fn().mockResolvedValue(undefined);
    const adapter = new MetaPlatformAdapter({
      platform: "instagram",
      appSecret,
      credentials: credentials("ig-1"),
      fetch: request,
      now: () => new Date("2026-08-18T12:00:30.000Z"),
    });

    const result = await adapter.publishing.publish(
      context(
        {
          kind: "meta-instagram-publish-v1",
          phase: "CONTAINER",
          containerId: "container-1",
          createdAt: "2026-08-18T12:00:00Z",
        },
        checkpoint,
      ),
      reelRequest,
    );

    expect(result).toMatchObject({
      status: "PUBLISHED",
      platformPostId: "ig-media-1",
      raw: { containerId: "container-1" },
    });
    expect(checkpoint).toHaveBeenCalledWith({
      kind: "meta-instagram-publish-v1",
      phase: "PUBLISHING",
      containerId: "container-1",
      startedAt: "2026-08-18T12:00:30.000Z",
    });
    expect(checkpoint.mock.invocationCallOrder[0]).toBeLessThan(
      request.mock.invocationCallOrder[1] ?? Number.MAX_SAFE_INTEGER,
    );
  });

  it("never repeats an ambiguous Instagram media_publish mutation", async () => {
    const request = vi.fn<typeof fetch>();
    const adapter = new MetaPlatformAdapter({
      platform: "instagram",
      appSecret,
      credentials: credentials("ig-1"),
      fetch: request,
    });

    await expect(
      adapter.publishing.publish(
        context({
          kind: "meta-instagram-publish-v1",
          phase: "PUBLISHING",
          containerId: "container-1",
          startedAt: "2026-08-18T12:00:00Z",
        }),
        reelRequest,
      ),
    ).rejects.toMatchObject({
      category: "OUTCOME_UNKNOWN",
      retryable: false,
    });
    expect(request).not.toHaveBeenCalled();
  });
});

describe("MetaPlatformAdapter webhooks", () => {
  function signedRequest(body: Uint8Array) {
    return {
      headers: {
        "x-hub-signature-256": `sha256=${createHmac("sha256", appSecret).update(body).digest("hex")}`,
      },
      rawBody: body,
      receivedAt: "2026-08-18T12:00:00.000Z",
    } as const;
  }

  it("verifies the raw body and emits one deterministic event per change", async () => {
    const body = Buffer.from(
      JSON.stringify({
        object: "page",
        entry: [
          {
            id: "page-1",
            time: 1_776_513_600,
            changes: [
              { field: "feed", value: { id: "comment-1" } },
              { field: "mention", value: { item: "post" } },
            ],
          },
        ],
      }),
    );
    const adapter = new MetaPlatformAdapter({
      platform: "facebook",
      appSecret,
      credentials: credentials("page-1"),
    });

    const first = await adapter.webhooks.verifyAndParse(signedRequest(body));
    const second = await adapter.webhooks.verifyAndParse(signedRequest(body));

    expect(first).toHaveLength(2);
    expect(first[0]).toMatchObject({
      verified: true,
      providerAccountId: "page-1",
      providerEventId: "comment-1",
      eventType: "page.feed",
    });
    expect(first[0]?.deduplicationMaterial).toBe(
      second[0]?.deduplicationMaterial,
    );
    expect(first[0]?.deduplicationMaterial).not.toBe(
      first[1]?.deduplicationMaterial,
    );
  });

  it("rejects tampered signatures before accepting a payload", async () => {
    const adapter = new MetaPlatformAdapter({
      platform: "instagram",
      appSecret,
      credentials: credentials("ig-1"),
    });
    const signedBody = Buffer.from(
      JSON.stringify({ object: "instagram", entry: [] }),
    );
    const tamperedBody = Buffer.from(
      JSON.stringify({
        object: "instagram",
        entry: [{ id: "ig-1", changes: [] }],
      }),
    );
    const request = signedRequest(signedBody);

    await expect(
      adapter.webhooks.verifyAndParse({ ...request, rawBody: tamperedBody }),
    ).rejects.toMatchObject({ category: "PERMISSION_ERROR" });
  });

  it("rejects payloads sent to the wrong platform endpoint", async () => {
    const body = Buffer.from(
      JSON.stringify({ object: "instagram", entry: [] }),
    );
    const adapter = new MetaPlatformAdapter({
      platform: "facebook",
      appSecret,
      credentials: credentials("page-1"),
    });

    await expect(
      adapter.webhooks.verifyAndParse(signedRequest(body)),
    ).rejects.toMatchObject({ category: "VALIDATION_ERROR" });
  });
});

describe("MetaPlatformAdapter analytics", () => {
  it("normalizes current Facebook Page daily insights without using deprecated impressions", async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValueOnce(
      json({
        data: [
          {
            id: "page-1/insights/page_media_view/day",
            name: "page_media_view",
            period: "day",
            values: [{ value: 57, end_time: "2026-08-17T00:00:00+0000" }],
          },
          {
            id: "page-1/insights/page_post_engagements/day",
            name: "page_post_engagements",
            period: "day",
            values: [{ value: 13, end_time: "2026-08-17T00:00:00+0000" }],
          },
        ],
      }),
    );
    const adapter = new MetaPlatformAdapter({
      platform: "facebook",
      appSecret,
      credentials: credentials("page-1"),
      fetch: request,
    });

    const report = await adapter.analytics.query(context(), {
      subjectType: "ACCOUNT",
      startAt: "2026-08-01T00:00:00.000Z",
      endAt: "2026-08-16T00:00:00.000Z",
      metrics: ["page_media_view", "page_post_engagements"],
    });

    expect(report).toEqual([
      expect.objectContaining({
        providerMetric: "page_media_view",
        normalizedName: "VIEWS",
        value: 57,
        aggregationSafe: true,
        windowStart: "2026-08-16T00:00:00.000Z",
        windowEnd: "2026-08-17T00:00:00.000Z",
      }),
      expect.objectContaining({
        providerMetric: "page_post_engagements",
        normalizedName: "ENGAGEMENTS",
        value: 13,
      }),
    ]);
    expect(report[0]?.definition).toContain("not interchangeable");
    expect(report[0]?.raw).toMatchObject({
      source: "facebook-graph-api",
      period: "day",
    });
    const url = request.mock.calls[0]?.[0];
    expect(url).toBeInstanceOf(URL);
    expect(url instanceof URL ? url.pathname : "").toBe(
      "/v26.0/page-1/insights",
    );
    expect(url instanceof URL ? url.searchParams.get("metric") : null).toBe(
      "page_media_view,page_post_engagements",
    );
    expect(url instanceof URL ? url.searchParams.get("period") : null).toBe(
      "day",
    );
  });

  it("preserves unavailable Facebook Page insight data as an empty report", async () => {
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(json({ data: [] }));
    const adapter = new MetaPlatformAdapter({
      platform: "facebook",
      appSecret,
      credentials: credentials("page-1"),
      fetch: request,
    });

    await expect(
      adapter.analytics.query(context(), {
        subjectType: "ACCOUNT",
        startAt: "2026-08-01T00:00:00.000Z",
        endAt: "2026-08-16T00:00:00.000Z",
        metrics: ["page_media_view"],
      }),
    ).resolves.toEqual([]);
  });

  it("normalizes bounded Instagram daily account insights without equating reach and views", async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValueOnce(
      json({
        data: [
          {
            id: "ig-1/insights/views/day",
            name: "views",
            period: "day",
            values: [{ value: 42, end_time: "2026-08-17T00:00:00+0000" }],
          },
          {
            id: "ig-1/insights/reach/day",
            name: "reach",
            period: "day",
            values: [{ value: 31, end_time: "2026-08-17T00:00:00+0000" }],
          },
        ],
      }),
    );
    const adapter = new MetaPlatformAdapter({
      platform: "instagram",
      appSecret,
      credentials: credentials("ig-1"),
      fetch: request,
    });

    const report = await adapter.analytics.query(context(), {
      subjectType: "ACCOUNT",
      startAt: "2026-08-01T00:00:00.000Z",
      endAt: "2026-08-16T00:00:00.000Z",
      metrics: ["views", "reach"],
    });

    expect(report).toEqual([
      expect.objectContaining({
        providerMetric: "views",
        normalizedName: "VIEWS",
        value: 42,
        aggregationSafe: true,
        windowStart: "2026-08-16T00:00:00.000Z",
        windowEnd: "2026-08-17T00:00:00.000Z",
      }),
      expect.objectContaining({
        providerMetric: "reach",
        normalizedName: "REACH",
        value: 31,
        aggregationSafe: false,
      }),
    ]);
    const url = request.mock.calls[0]?.[0];
    expect(url).toBeInstanceOf(URL);
    expect(url instanceof URL ? url.pathname : "").toBe("/v26.0/ig-1/insights");
    expect(url instanceof URL ? url.searchParams.get("metric") : null).toBe(
      "views,reach",
    );
    expect(url instanceof URL ? url.searchParams.get("period") : null).toBe(
      "day",
    );
  });

  it("preserves unavailable Instagram insight data as an empty report", async () => {
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(json({ data: [] }));
    const adapter = new MetaPlatformAdapter({
      platform: "instagram",
      appSecret,
      credentials: credentials("ig-1"),
      fetch: request,
    });

    await expect(
      adapter.analytics.query(context(), {
        subjectType: "ACCOUNT",
        startAt: "2026-08-01T00:00:00.000Z",
        endAt: "2026-08-16T00:00:00.000Z",
        metrics: ["profile_views"],
      }),
    ).resolves.toEqual([]);
  });

  it("normalizes lifetime Instagram Reel media insights separately from account metrics", async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValueOnce(
      json({
        data: [
          {
            id: "media-1/insights/shares/lifetime",
            name: "shares",
            period: "lifetime",
            values: [{ value: 12 }],
          },
          {
            id: "media-1/insights/comments/lifetime",
            name: "comments",
            period: "lifetime",
            values: [{ value: 7 }],
          },
        ],
      }),
    );
    const adapter = new MetaPlatformAdapter({
      platform: "instagram",
      appSecret,
      credentials: credentials("ig-1"),
      fetch: request,
    });

    const report = await adapter.analytics.query(context(), {
      subjectType: "POST",
      platformPostId: "media-1",
      startAt: "2026-08-01T12:00:00.000Z",
      endAt: "2026-08-18T12:00:00.000Z",
      metrics: ["shares", "comments"],
    });

    expect(report).toEqual([
      expect.objectContaining({
        providerMetric: "media.shares",
        normalizedName: "SHARES",
        value: 12,
        aggregationSafe: true,
        windowStart: "2026-08-01T12:00:00.000Z",
        windowEnd: "2026-08-18T12:00:00.000Z",
      }),
      expect.objectContaining({
        providerMetric: "media.comments",
        normalizedName: "COMMENTS",
        value: 7,
      }),
    ]);
    expect(report[0]?.raw).toMatchObject({
      providerMetric: "shares",
      period: "lifetime",
      platformPostId: "media-1",
    });
    const url = request.mock.calls[0]?.[0];
    expect(url).toBeInstanceOf(URL);
    expect(url instanceof URL ? url.pathname : "").toBe(
      "/v26.0/media-1/insights",
    );
    expect(url instanceof URL ? url.searchParams.get("metric") : null).toBe(
      "shares,comments",
    );
    expect(url instanceof URL ? url.searchParams.has("period") : true).toBe(
      false,
    );
  });

  it("rejects unverified metrics and unsupported Facebook report shapes before I/O", async () => {
    const request = vi.fn<typeof fetch>();
    const instagram = new MetaPlatformAdapter({
      platform: "instagram",
      appSecret,
      credentials: credentials("ig-1"),
      fetch: request,
    });
    const facebook = new MetaPlatformAdapter({
      platform: "facebook",
      appSecret,
      credentials: credentials("page-1"),
      fetch: request,
    });
    const query = {
      subjectType: "ACCOUNT" as const,
      startAt: "2026-08-01T00:00:00.000Z",
      endAt: "2026-08-16T00:00:00.000Z",
      metrics: ["impressions"],
    };

    await expect(
      instagram.analytics.query(context(), query),
    ).rejects.toMatchObject({ category: "VALIDATION_ERROR" });
    await expect(
      facebook.analytics.query(context(), {
        ...query,
        metrics: ["page_impressions"],
      }),
    ).rejects.toMatchObject({ category: "VALIDATION_ERROR" });
    await expect(
      facebook.analytics.query(context(), {
        ...query,
        subjectType: "POST",
        platformPostId: "facebook-post-1",
        metrics: ["page_media_view"],
      }),
    ).rejects.toMatchObject({ category: "VALIDATION_ERROR" });
    await expect(
      instagram.analytics.query(context(), {
        ...query,
        subjectType: "POST",
        platformPostId: "../unsafe",
        metrics: ["shares"],
      }),
    ).rejects.toMatchObject({ category: "VALIDATION_ERROR" });
    expect(request).not.toHaveBeenCalled();
  });
});

describe("MetaPlatformAdapter rate-limit telemetry", () => {
  it("projects app and Page usage percentages without storing access tokens", async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(JSON.stringify({ data: [] }), {
        headers: {
          "content-type": "application/json",
          "x-app-usage": JSON.stringify({
            call_count: 28,
            total_cputime: 25,
            total_time: 24.2,
          }),
          "x-page-usage": JSON.stringify({ call_count: 92 }),
          "x-business-use-case-usage": JSON.stringify({
            "business-id-must-not-be-stored": [
              { type: "pages", call_count: 67 },
            ],
          }),
        },
      }),
    );
    const adapter = new MetaPlatformAdapter({
      platform: "facebook",
      appSecret,
      credentials: credentials("page-1"),
      fetch: request,
      now: () => new Date("2026-08-18T12:00:00.000Z"),
    });

    await adapter.comments.list(context(), {
      limit: 25,
      platformPostId: "post-1",
    });
    const statuses = await adapter.rateLimits.getStatus(context());

    expect(statuses).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          bucketKey: "meta:app:call_count",
          limit: 100,
          remaining: 72,
          source: "HEADER",
        }),
        expect.objectContaining({
          bucketKey: "meta:page:call_count",
          limit: 100,
          remaining: 8,
          resetAt: null,
        }),
        expect.objectContaining({
          bucketKey: "meta:business:pages:call_count",
          remaining: 33,
        }),
      ]),
    );
    expect(JSON.stringify(statuses)).not.toContain("page-access-token");
    expect(JSON.stringify(statuses)).not.toContain(
      "business-id-must-not-be-stored",
    );
  });

  it("ignores malformed optional usage headers without failing provider work", async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(JSON.stringify({ data: [] }), {
        headers: {
          "content-type": "application/json",
          "x-app-usage": "not-json",
        },
      }),
    );
    const adapter = new MetaPlatformAdapter({
      platform: "instagram",
      appSecret,
      credentials: credentials("ig-1"),
      fetch: request,
    });

    await expect(
      adapter.comments.list(context(), {
        limit: 25,
        platformPostId: "post-1",
      }),
    ).resolves.toMatchObject({ items: [] });
    await expect(adapter.rateLimits.getStatus(context())).resolves.toEqual([]);
  });
});

describe("MetaPlatformAdapter comments", () => {
  it("walks Facebook posts, comments and replies with an opaque cursor", async () => {
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(json({ data: [{ id: "post-1" }] }))
      .mockResolvedValueOnce(
        json({
          data: [
            {
              id: "comment-1",
              message: "Top level",
              from: { id: "user-1", name: "Ada" },
              created_time: "2026-08-18T12:00:00Z",
              like_count: 4,
              is_hidden: false,
            },
          ],
        }),
      )
      .mockResolvedValueOnce(
        json({
          data: [
            {
              id: "reply-1",
              message: "A reply",
              from: { id: "user-2", name: "Grace" },
              created_time: "2026-08-18T12:01:00Z",
              like_count: 1,
            },
          ],
        }),
      );
    const adapter = new MetaPlatformAdapter({
      platform: "facebook",
      appSecret,
      credentials: credentials("page-1"),
      fetch: request,
    });

    const first = await adapter.comments.list(context(), { limit: 50 });
    expect(first.items).toEqual([
      expect.objectContaining({
        platformCommentId: "comment-1",
        platformPostId: "post-1",
        parentPlatformCommentId: null,
        authorPlatformId: "user-1",
        likeCount: 4,
      }),
    ]);
    expect(first.nextCursor).not.toBeNull();
    if (first.nextCursor === null) throw new Error("Expected reply cursor");
    const second = await adapter.comments.list(context(), {
      limit: 50,
      cursor: first.nextCursor,
    });
    expect(second).toEqual({
      items: [
        expect.objectContaining({
          platformCommentId: "reply-1",
          platformThreadId: "comment-1",
          parentPlatformCommentId: "comment-1",
          interactionType: "REPLY",
        }),
      ],
      nextCursor: null,
    });
    const replyUrl = request.mock.calls[2]?.[0];
    expect(replyUrl).toBeInstanceOf(URL);
    expect(replyUrl instanceof URL ? replyUrl.pathname : "").toBe(
      "/v26.0/comment-1/comments",
    );
  });

  it("normalizes Instagram comments and advances provider cursors", async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValueOnce(
      json({
        data: [
          {
            id: "ig-comment-1",
            text: "Question?",
            username: "viewer",
            timestamp: "2026-08-18T12:00:00Z",
            hidden: true,
          },
        ],
        paging: {
          cursors: { after: "next-comments" },
          next: "https://graph.facebook.com/v26.0/post-1/comments?after=next-comments",
        },
      }),
    );
    const adapter = new MetaPlatformAdapter({
      platform: "instagram",
      appSecret,
      credentials: credentials("ig-1"),
      fetch: request,
    });

    const page = await adapter.comments.list(context(), {
      limit: 25,
      platformPostId: "ig-post-1",
    });

    expect(page.items[0]).toMatchObject({
      platformCommentId: "ig-comment-1",
      authorName: "viewer",
      text: "Question?",
      providerState: "HIDDEN",
    });
    expect(page.nextCursor).not.toBeNull();
  });

  it("executes explicit reply/hide/delete mutations without blind retries", async () => {
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(json({ id: "reply-created" }))
      .mockResolvedValueOnce(json({ success: true }))
      .mockResolvedValueOnce(json({ success: true }));
    const adapter = new MetaPlatformAdapter({
      platform: "instagram",
      appSecret,
      credentials: credentials("ig-1"),
      fetch: request,
    });

    await expect(
      adapter.comments.reply(context(), {
        platformCommentId: "comment-1",
        text: "Thanks!",
      }),
    ).resolves.toMatchObject({
      platformCommentId: "reply-created",
      providerState: "PUBLISHED",
    });
    await expect(
      adapter.comments.moderate(context(), "comment-1", "HIDE"),
    ).resolves.toMatchObject({ providerState: "HIDDEN", reversible: true });
    await expect(
      adapter.comments.moderate(context(), "comment-1", "DELETE"),
    ).resolves.toMatchObject({ providerState: "DELETED", reversible: false });
    const hideBody = request.mock.calls[1]?.[1]?.body;
    expect(hideBody).toBeInstanceOf(URLSearchParams);
    expect(
      hideBody instanceof URLSearchParams ? hideBody.get("hide") : null,
    ).toBe("true");
    expect(request.mock.calls[2]?.[1]?.method).toBe("DELETE");
  });
});
