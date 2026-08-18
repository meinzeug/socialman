import { describe, expect, it, vi } from "vitest";

import {
  ids,
  type AccountId,
  type PublishingTargetId,
  type WorkspaceId,
} from "@social-man/shared";
import type {
  PlatformCallContext,
  PublishRequest,
} from "@social-man/platform-core";
import { inspectAdapterContract } from "@social-man/platform-core";

import {
  YouTubePlatformAdapter,
  youtubeCapabilitiesForScopes,
} from "./youtube-platform-adapter.js";

const workspaceId: WorkspaceId = ids.workspace(
  "80e33247-6d86-443f-b8c5-06358af9700f",
);
const accountId: AccountId = ids.account(
  "9b7039c2-93c2-4980-bae5-0c65f803498e",
);
const targetId: PublishingTargetId = ids.publishingTarget(
  "f7229de1-e2b7-44e9-b80c-970c12bd2544",
);
const context: PlatformCallContext = {
  workspaceId,
  accountId,
  requestId: "request-1",
  correlationId: "correlation-1",
  deadline: new Date("2026-08-18T19:00:00.000Z"),
  signal: new AbortController().signal,
  idempotencyKey: "publish-target-1",
};
const publishRequest: PublishRequest = {
  targetId,
  kind: "SHORT",
  title: "A vertical video",
  text: "Description",
  media: [
    {
      mediaAssetId: "asset-1",
      downloadUrl: "https://storage.example.test/signed-video",
      mimeType: "video/mp4",
      sha256: "a".repeat(64),
      sizeBytes: 5,
      width: 1080,
      height: 1920,
      durationSeconds: 30,
    },
  ],
  thumbnail: null,
  platformFields: { privacyStatus: "public" },
};

function response(
  body: unknown,
  options: ResponseInit & { readonly location?: string } = {},
): Response {
  const headers = new Headers(options.headers);
  if (body !== null) headers.set("content-type", "application/json");
  if (options.location !== undefined) headers.set("location", options.location);
  return new Response(body === null ? null : JSON.stringify(body), {
    ...options,
    headers,
  });
}

describe("YouTubePlatformAdapter publishing", () => {
  it("reports only operations implemented by the deployed adapter", () => {
    const adapter = new YouTubePlatformAdapter({
      quotaProjectKey: "test-project",
      credentials: {
        getCredential: vi.fn().mockResolvedValue({
          accessToken: "access-token",
          providerAccountId: "channel-1",
        }),
      },
    });

    expect(inspectAdapterContract(adapter)).toEqual([]);
    const effective = youtubeCapabilitiesForScopes([
      "https://www.googleapis.com/auth/youtube.readonly",
      "https://www.googleapis.com/auth/youtube.upload",
      "https://www.googleapis.com/auth/youtube.force-ssl",
      "https://www.googleapis.com/auth/yt-analytics.readonly",
    ]);
    expect(
      effective.find((capability) => capability.key === "PUBLISH_VIDEO")
        ?.available,
    ).toBe(true);
    expect(
      effective.find((capability) => capability.key === "COMMENTS_READ")
        ?.available,
    ).toBe(true);
  });

  it("reserves one deployment upload call only before session creation", () => {
    const adapter = new YouTubePlatformAdapter({
      quotaProjectKey: "project-fingerprint",
      dailyUploadLimit: 17,
      credentials: {
        getCredential: vi.fn().mockResolvedValue({
          accessToken: "access-token",
          providerAccountId: "channel-1",
        }),
      },
      now: () => new Date("2026-08-18T18:00:00.000Z"),
    });

    expect(
      adapter.publishing.getQuotaRequirements(context, publishRequest),
    ).toEqual([
      {
        bucketKey: "youtube:project-fingerprint:videos.insert",
        quotaType: "videos.insert.daily",
        scope: "DEPLOYMENT",
        units: 1,
        limit: 17,
        windowStartedAt: "2026-08-18T07:00:00.000Z",
        resetAt: "2026-08-19T07:00:00.000Z",
        sourceUrl:
          "https://developers.google.com/youtube/v3/determine_quota_cost",
      },
    ]);
    expect(
      adapter.publishing.getQuotaRequirements(
        {
          ...context,
          providerOperationState: {
            kind: "youtube-resumable-v1",
            uploadUrl:
              "https://www.googleapis.com/upload/youtube/v3/videos?upload_id=existing",
            sizeBytes: 5,
            mimeType: "video/mp4",
            createdAt: "2026-08-18T18:00:00Z",
          },
        },
        publishRequest,
      ),
    ).toEqual([]);
  });

  it("checkpoints a resumable session before streaming and defaults to private", async () => {
    const uploadUrl =
      "https://www.googleapis.com/upload/youtube/v3/videos?upload_id=session-1";
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        response(null, { status: 200, location: uploadUrl }),
      )
      .mockResolvedValueOnce(response(null, { status: 308 }))
      .mockResolvedValueOnce(new Response("video", { status: 200 }))
      .mockResolvedValueOnce(
        response(
          { id: "video-1", snippet: { publishedAt: "2026-08-18T18:00:00Z" } },
          {
            status: 200,
            headers: { "x-guploader-uploadid": "request-google-1" },
          },
        ),
      );
    const checkpoint = vi.fn().mockResolvedValue(undefined);
    const adapter = new YouTubePlatformAdapter({
      quotaProjectKey: "test-project",
      credentials: {
        getCredential: vi.fn().mockResolvedValue({
          accessToken: "access-token",
          providerAccountId: "channel-1",
        }),
      },
      fetch: request,
      now: () => new Date("2026-08-18T18:00:00.000Z"),
    });

    const result = await adapter.publishing.publish(
      { ...context, checkpointProviderOperation: checkpoint },
      publishRequest,
    );

    expect(result).toMatchObject({
      status: "PUBLISHED",
      platformPostId: "video-1",
      platformUrl: "https://www.youtube.com/watch?v=video-1",
    });
    expect(checkpoint).toHaveBeenCalledWith(
      expect.objectContaining({ uploadUrl, sizeBytes: 5 }),
    );
    const initialization = request.mock.calls[0]?.[1];
    expect(typeof initialization?.body).toBe("string");
    expect(initialization?.body).toContain('"privacyStatus":"private"');
    expect(request.mock.invocationCallOrder[0]).toBeLessThan(
      checkpoint.mock.invocationCallOrder[0] ?? Number.MAX_SAFE_INTEGER,
    );
    expect(checkpoint.mock.invocationCallOrder[0]).toBeLessThan(
      request.mock.invocationCallOrder[1] ?? Number.MAX_SAFE_INTEGER,
    );
  });

  it("resumes from the provider-confirmed byte offset without initializing twice", async () => {
    const uploadUrl =
      "https://www.googleapis.com/upload/youtube/v3/videos?upload_id=session-2";
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        response(null, { status: 308, headers: { range: "bytes=0-1" } }),
      )
      .mockResolvedValueOnce(
        new Response("deo", {
          status: 206,
          headers: { "content-range": "bytes 2-4/5" },
        }),
      )
      .mockResolvedValueOnce(response({ id: "video-2" }, { status: 200 }));
    const adapter = new YouTubePlatformAdapter({
      quotaProjectKey: "test-project",
      credentials: {
        getCredential: vi.fn().mockResolvedValue({
          accessToken: "access-token",
          providerAccountId: "channel-1",
        }),
      },
      fetch: request,
      allowPublicUploads: true,
    });

    const result = await adapter.publishing.publish(
      {
        ...context,
        providerOperationState: {
          kind: "youtube-resumable-v1",
          uploadUrl,
          sizeBytes: 5,
          mimeType: "video/mp4",
          createdAt: "2026-08-18T18:00:00Z",
        },
      },
      publishRequest,
    );

    expect(result.platformPostId).toBe("video-2");
    expect(request).toHaveBeenCalledTimes(3);
    expect(new Headers(request.mock.calls[1]?.[1]?.headers).get("range")).toBe(
      "bytes=2-",
    );
    expect(
      new Headers(request.mock.calls[2]?.[1]?.headers).get("content-range"),
    ).toBe("bytes 2-4/5");
  });

  it("checkpoints the published video before applying a custom thumbnail", async () => {
    const uploadUrl =
      "https://www.googleapis.com/upload/youtube/v3/videos?upload_id=session-thumbnail";
    const thumbnail = {
      mediaAssetId: "thumbnail-1",
      downloadUrl: "https://storage.example.test/signed-thumbnail",
      mimeType: "image/png",
      sha256: "b".repeat(64),
      sizeBytes: 4,
      width: 1280,
      height: 720,
      durationSeconds: null,
    } as const;
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        response(null, { status: 200, location: uploadUrl }),
      )
      .mockResolvedValueOnce(response(null, { status: 308 }))
      .mockResolvedValueOnce(new Response("video", { status: 200 }))
      .mockResolvedValueOnce(
        response(
          { id: "video-thumbnail" },
          {
            status: 200,
            headers: { "x-guploader-uploadid": "video-request" },
          },
        ),
      )
      .mockResolvedValueOnce(new Response("image", { status: 200 }))
      .mockResolvedValueOnce(response({ items: [] }, { status: 200 }));
    const checkpoint = vi.fn().mockResolvedValue(undefined);
    const adapter = new YouTubePlatformAdapter({
      quotaProjectKey: "test-project",
      dailyGeneralQuotaLimit: 123,
      credentials: {
        getCredential: vi.fn().mockResolvedValue({
          accessToken: "access-token",
          providerAccountId: "channel-1",
        }),
      },
      fetch: request,
      now: () => new Date("2026-08-18T18:00:00.000Z"),
    });
    const withThumbnail = { ...publishRequest, thumbnail };

    expect(
      adapter.publishing.getQuotaRequirements(context, withThumbnail),
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ quotaType: "videos.insert.daily", units: 1 }),
        expect.objectContaining({
          quotaType: "youtube-data-api.general.daily",
          units: 50,
          limit: 123,
        }),
      ]),
    );
    const result = await adapter.publishing.publish(
      { ...context, checkpointProviderOperation: checkpoint },
      withThumbnail,
    );

    expect(result).toMatchObject({
      status: "PUBLISHED",
      platformPostId: "video-thumbnail",
      raw: { thumbnail: { applied: true, mediaAssetId: "thumbnail-1" } },
    });
    expect(checkpoint).toHaveBeenCalledTimes(2);
    expect(checkpoint).toHaveBeenLastCalledWith(
      expect.objectContaining({
        kind: "youtube-thumbnail-v1",
        videoId: "video-thumbnail",
      }),
    );
    const thumbnailCall = request.mock.calls[5];
    const thumbnailUrl = thumbnailCall?.[0];
    expect(thumbnailUrl).toBeInstanceOf(URL);
    expect(
      thumbnailUrl instanceof URL ? thumbnailUrl.toString() : "",
    ).toContain(
      "/youtube/v3/thumbnails/set?uploadType=media&videoId=video-thumbnail",
    );
    expect(new Headers(thumbnailCall?.[1]?.headers).get("content-type")).toBe(
      "image/png",
    );
  });

  it("retries thumbnail finalization without uploading the video again", async () => {
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response("image", { status: 200 }))
      .mockResolvedValueOnce(response({ items: [] }, { status: 200 }));
    const adapter = new YouTubePlatformAdapter({
      quotaProjectKey: "test-project",
      credentials: {
        getCredential: vi.fn().mockResolvedValue({
          accessToken: "access-token",
          providerAccountId: "channel-1",
        }),
      },
      fetch: request,
    });

    const result = await adapter.publishing.publish(
      {
        ...context,
        providerOperationState: {
          kind: "youtube-thumbnail-v1",
          videoId: "existing-video",
          platformUrl: "https://www.youtube.com/watch?v=existing-video",
          providerRequestId: "video-request",
          publishedAt: "2026-08-18T18:00:00Z",
        },
      },
      {
        ...publishRequest,
        thumbnail: {
          mediaAssetId: "thumbnail-1",
          downloadUrl: "https://storage.example.test/signed-thumbnail",
          mimeType: "image/jpeg",
          sha256: "b".repeat(64),
          sizeBytes: 5,
          width: 1280,
          height: 720,
          durationSeconds: null,
        },
      },
    );

    expect(result.platformPostId).toBe("existing-video");
    expect(request).toHaveBeenCalledTimes(2);
    const thumbnailUrl = request.mock.calls[1]?.[0];
    expect(thumbnailUrl).toBeInstanceOf(URL);
    expect(
      thumbnailUrl instanceof URL ? thumbnailUrl.toString() : "",
    ).toContain("thumbnails/set");
  });

  it("rejects an untrusted provider upload redirect before media transfer", async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValueOnce(
      response(null, {
        status: 200,
        location: "https://attacker.example/upload",
      }),
    );
    const adapter = new YouTubePlatformAdapter({
      quotaProjectKey: "test-project",
      credentials: {
        getCredential: vi.fn().mockResolvedValue({
          accessToken: "access-token",
          providerAccountId: "channel-1",
        }),
      },
      fetch: request,
    });

    await expect(
      adapter.publishing.publish(
        { ...context, checkpointProviderOperation: vi.fn() },
        publishRequest,
      ),
    ).rejects.toThrow("untrusted upload endpoint");
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("rejects storage that ignores a resume range before sending media", async () => {
    const uploadUrl =
      "https://www.googleapis.com/upload/youtube/v3/videos?upload_id=session-3";
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        response(null, { status: 308, headers: { range: "bytes=0-1" } }),
      )
      .mockResolvedValueOnce(new Response("video", { status: 200 }));
    const adapter = new YouTubePlatformAdapter({
      quotaProjectKey: "test-project",
      credentials: {
        getCredential: vi.fn().mockResolvedValue({
          accessToken: "access-token",
          providerAccountId: "channel-1",
        }),
      },
      fetch: request,
    });

    await expect(
      adapter.publishing.publish(
        {
          ...context,
          providerOperationState: {
            kind: "youtube-resumable-v1",
            uploadUrl,
            sizeBytes: 5,
            mimeType: "video/mp4",
            createdAt: "2026-08-18T18:00:00Z",
          },
        },
        publishRequest,
      ),
    ).rejects.toThrow("did not honor the requested byte range");
    expect(request).toHaveBeenCalledTimes(2);
  });
});
