import { describe, expect, it, vi } from "vitest";

import type { PlatformCallContext } from "@social-man/platform-core";
import { ids } from "@social-man/shared";

import { YouTubePlatformAdapter } from "./youtube-platform-adapter.js";

const context: PlatformCallContext = {
  workspaceId: ids.workspace("80e33247-6d86-443f-b8c5-06358af9700f"),
  accountId: ids.account("9b7039c2-93c2-4980-bae5-0c65f803498e"),
  requestId: "comments-1",
  correlationId: "comments-1",
  deadline: new Date("2026-08-18T20:00:00.000Z"),
  signal: new AbortController().signal,
  idempotencyKey: "comment-operation-1",
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function url(input: string | URL | Request): URL {
  if (input instanceof URL) return input;
  return new URL(input instanceof Request ? input.url : input);
}

function comment(
  id: string,
  options: {
    readonly parentId?: string;
    readonly moderationStatus?: "published" | "heldForReview" | "likelySpam";
  } = {},
) {
  return {
    id,
    snippet: {
      ...(options.parentId === undefined ? {} : { parentId: options.parentId }),
      authorDisplayName: `Author ${id}`,
      authorChannelId: { value: `author-${id}` },
      textOriginal: `Text ${id}`,
      likeCount: 2,
      publishedAt: "2026-08-18T18:00:00Z",
      updatedAt: "2026-08-18T18:01:00Z",
      moderationStatus: options.moderationStatus ?? "published",
    },
  };
}

function adapter(request: typeof fetch): YouTubePlatformAdapter {
  return new YouTubePlatformAdapter({
    quotaProjectKey: "test-project",
    credentials: {
      getCredential: vi.fn().mockResolvedValue({
        accessToken: "access-token",
        providerAccountId: "channel-1",
      }),
    },
    fetch: request,
  });
}

describe("YouTubePlatformAdapter comments", () => {
  it("walks every reply page before continuing thread and moderation pages", async () => {
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        json({
          nextPageToken: "threads-2",
          items: [
            {
              id: "thread-1",
              snippet: {
                videoId: "video-1",
                totalReplyCount: 2,
                topLevelComment: comment("comment-1"),
              },
            },
          ],
        }),
      )
      .mockResolvedValueOnce(
        json({
          nextPageToken: "replies-2",
          items: [comment("reply-1", { parentId: "comment-1" })],
        }),
      )
      .mockResolvedValueOnce(
        json({ items: [comment("reply-2", { parentId: "comment-1" })] }),
      )
      .mockResolvedValueOnce(
        json({
          items: [
            {
              id: "thread-2",
              snippet: {
                videoId: "video-2",
                totalReplyCount: 0,
                topLevelComment: comment("comment-2"),
              },
            },
          ],
        }),
      )
      .mockResolvedValueOnce(json({ items: [] }))
      .mockResolvedValueOnce(json({ items: [] }));
    const youtube = adapter(request);
    const items = [];
    let cursor: string | undefined;
    do {
      const page = await youtube.comments.list(context, {
        limit: 20,
        ...(cursor === undefined ? {} : { cursor }),
      });
      items.push(...page.items);
      cursor = page.nextCursor ?? undefined;
    } while (cursor !== undefined);

    expect(items.map((item) => item.platformCommentId)).toEqual([
      "comment-1",
      "reply-1",
      "reply-2",
      "comment-2",
    ]);
    expect(items[1]).toMatchObject({
      platformPostId: "video-1",
      platformThreadId: "thread-1",
      parentPlatformCommentId: "comment-1",
      interactionType: "REPLY",
    });
    const urls = request.mock.calls.map(([input]) => url(input));
    expect(urls[0]?.searchParams.get("allThreadsRelatedToChannelId")).toBe(
      "channel-1",
    );
    expect(urls[1]?.searchParams.get("parentId")).toBe("comment-1");
    expect(urls[2]?.searchParams.get("pageToken")).toBe("replies-2");
    expect(urls[3]?.searchParams.get("pageToken")).toBe("threads-2");
    expect(urls[4]?.searchParams.get("moderationStatus")).toBe("heldForReview");
    expect(urls[5]?.searchParams.get("moderationStatus")).toBe("likelySpam");
  });

  it("creates a reply with plain validated text and returns its provider ID", async () => {
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(json(comment("reply-created")));
    const youtube = adapter(request);

    const result = await youtube.comments.reply(context, {
      platformCommentId: "comment-1",
      text: "  Thanks for asking.  ",
    });

    expect(result).toMatchObject({
      platformCommentId: "reply-created",
      providerState: "PUBLISHED",
      reversible: false,
    });
    const call = request.mock.calls[0];
    expect(call?.[1]?.method).toBe("POST");
    expect(call?.[1]?.body).toContain('"textOriginal":"Thanks for asking."');
  });

  it("stops an incremental thread scan at the prior high-water mark", async () => {
    const older = comment("comment-old");
    older.snippet.publishedAt = "2026-08-18T17:00:00Z";
    older.snippet.updatedAt = "2026-08-18T17:00:00Z";
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        json({
          nextPageToken: "must-not-be-followed",
          items: [
            {
              id: "thread-new",
              snippet: {
                videoId: "video-1",
                totalReplyCount: 0,
                topLevelComment: comment("comment-new"),
              },
            },
            {
              id: "thread-old",
              snippet: {
                videoId: "video-1",
                totalReplyCount: 0,
                topLevelComment: older,
              },
            },
          ],
        }),
      )
      .mockResolvedValueOnce(json({ items: [] }))
      .mockResolvedValueOnce(json({ items: [] }));
    const youtube = adapter(request);
    const found = [];
    let cursor: string | undefined;
    do {
      const page = await youtube.comments.list(context, {
        limit: 20,
        since: "2026-08-18T17:30:00.000Z",
        ...(cursor === undefined ? {} : { cursor }),
      });
      found.push(...page.items);
      cursor = page.nextCursor ?? undefined;
    } while (cursor !== undefined);

    expect(found.map((item) => item.platformCommentId)).toEqual([
      "comment-new",
    ]);
    expect(request).toHaveBeenCalledTimes(3);
    expect(
      request.mock.calls.some(([input]) =>
        url(input).toString().includes("must-not-be-followed"),
      ),
    ).toBe(false);
  });

  it("maps hide/unhide to explicit moderation states and delete to irreversible", async () => {
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response(null, { status: 204 }));
    const youtube = adapter(request);

    const hidden = await youtube.comments.moderate(
      context,
      "comment-1",
      "HIDE",
    );
    const restored = await youtube.comments.moderate(
      context,
      "comment-1",
      "UNHIDE",
    );
    const deleted = await youtube.comments.moderate(
      context,
      "comment-1",
      "DELETE",
    );

    expect(hidden).toMatchObject({
      providerState: "REJECTED",
      reversible: true,
    });
    expect(restored).toMatchObject({
      providerState: "PUBLISHED",
      reversible: true,
    });
    expect(deleted).toMatchObject({
      providerState: "DELETED",
      reversible: false,
    });
    const urls = request.mock.calls.map(([input]) => url(input));
    expect(urls[0]?.searchParams.get("moderationStatus")).toBe("rejected");
    expect(urls[1]?.searchParams.get("moderationStatus")).toBe("published");
    expect(request.mock.calls[2]?.[1]?.method).toBe("DELETE");
  });

  it("fails an ambiguous reply without automatically retrying it", async () => {
    const request = vi.fn<typeof fetch>().mockRejectedValue(new Error("reset"));
    const youtube = adapter(request);

    await expect(
      youtube.comments.reply(context, {
        platformCommentId: "comment-1",
        text: "Reply",
      }),
    ).rejects.toMatchObject({ category: "OUTCOME_UNKNOWN", retryable: false });
  });

  it("does not retry an ambiguous server response for a comment write", async () => {
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValue(json({ error: {} }, 503));
    const youtube = adapter(request);

    await expect(
      youtube.comments.reply(context, {
        platformCommentId: "comment-1",
        text: "Reply",
      }),
    ).rejects.toMatchObject({ category: "OUTCOME_UNKNOWN", retryable: false });
  });

  it("classifies insufficient provider scope as a permission error", async () => {
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        json(
          { error: { errors: [{ reason: "insufficientPermissions" }] } },
          403,
        ),
      );
    const youtube = adapter(request);

    await expect(
      youtube.comments.list(context, { limit: 20 }),
    ).rejects.toMatchObject({
      category: "PERMISSION_ERROR",
      retryable: false,
    });
  });

  it("rejects oversized provider response bodies", async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(
      new Response("{}", {
        status: 200,
        headers: {
          "content-type": "application/json",
          "content-length": String(3 * 1024 * 1024),
        },
      }),
    );
    const youtube = adapter(request);

    await expect(
      youtube.comments.list(context, { limit: 20 }),
    ).rejects.toMatchObject({ category: "PLATFORM_ERROR", retryable: false });
  });
});
