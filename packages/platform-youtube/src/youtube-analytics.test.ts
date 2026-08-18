import { describe, expect, it, vi } from "vitest";

import type { PlatformCallContext } from "@social-man/platform-core";
import { ids } from "@social-man/shared";

import { YouTubePlatformAdapter } from "./youtube-platform-adapter.js";

const context: PlatformCallContext = {
  workspaceId: ids.workspace("80e33247-6d86-443f-b8c5-06358af9700f"),
  accountId: ids.account("9b7039c2-93c2-4980-bae5-0c65f803498e"),
  requestId: "analytics-1",
  correlationId: "analytics-1",
  deadline: new Date("2026-08-18T20:00:00.000Z"),
  signal: new AbortController().signal,
};

function adapter(request: typeof fetch): YouTubePlatformAdapter {
  return new YouTubePlatformAdapter({
    quotaProjectKey: "test-project",
    credentials: {
      getCredential: vi.fn().mockResolvedValue({
        accessToken: "access-token",
        providerAccountId: "UC1234567890123456789012",
      }),
    },
    fetch: request,
    now: () => new Date("2026-08-18T12:00:00.000Z"),
  });
}

function requestUrl(input: string | URL | Request): URL {
  if (input instanceof URL) return input;
  return new URL(input instanceof Request ? input.url : input);
}

describe("YouTubePlatformAdapter analytics", () => {
  it("maps daily report columns without conflating provider definitions", async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          columnHeaders: [
            { name: "day", columnType: "DIMENSION", dataType: "STRING" },
            { name: "views", columnType: "METRIC", dataType: "INTEGER" },
            {
              name: "averageViewDuration",
              columnType: "METRIC",
              dataType: "FLOAT",
            },
          ],
          rows: [
            ["2026-08-16", 120, 37.5],
            ["2026-08-17", 180, 41],
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );
    const youtube = adapter(request);

    const metrics = await youtube.analytics.query(context, {
      subjectType: "ACCOUNT",
      startAt: "2026-08-16T00:00:00.000Z",
      endAt: "2026-08-17T00:00:00.000Z",
      metrics: ["views", "averageViewDuration"],
    });

    expect(metrics).toHaveLength(4);
    expect(metrics[0]).toMatchObject({
      providerMetric: "views",
      normalizedName: "VIEWS",
      value: 120,
      unit: "COUNT",
      aggregationSafe: true,
      windowStart: "2026-08-16T00:00:00.000Z",
      windowEnd: "2026-08-17T00:00:00.000Z",
    });
    expect(metrics[1]).toMatchObject({
      providerMetric: "averageViewDuration",
      unit: "SECONDS",
      aggregationSafe: false,
    });
    const url = requestUrl(request.mock.calls[0]?.[0] ?? "https://invalid");
    expect(url.origin).toBe("https://youtubeanalytics.googleapis.com");
    expect(url.searchParams.get("ids")).toBe(
      "channel==UC1234567890123456789012",
    );
    expect(url.searchParams.get("dimensions")).toBe("day");
  });

  it("uses an explicit video filter for post reports", async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          columnHeaders: [{ name: "day" }, { name: "views" }],
          rows: [],
        }),
        { status: 200 },
      ),
    );
    const youtube = adapter(request);

    await youtube.analytics.query(context, {
      subjectType: "POST",
      platformPostId: "video_1-abc",
      startAt: "2026-08-16T00:00:00.000Z",
      endAt: "2026-08-17T00:00:00.000Z",
      metrics: ["views"],
    });

    const url = requestUrl(request.mock.calls[0]?.[0] ?? "https://invalid");
    expect(url.searchParams.get("filters")).toBe("video==video_1-abc");
  });

  it("rejects unsupported metrics before provider I/O", async () => {
    const request = vi.fn<typeof fetch>();
    const youtube = adapter(request);

    await expect(
      youtube.analytics.query(context, {
        subjectType: "ACCOUNT",
        startAt: "2026-08-16T00:00:00.000Z",
        endAt: "2026-08-17T00:00:00.000Z",
        metrics: ["estimatedRevenue"],
      }),
    ).rejects.toMatchObject({ category: "VALIDATION_ERROR" });
    expect(request).not.toHaveBeenCalled();
  });

  it("declares a configurable internal analytics request ceiling", () => {
    const youtube = adapter(vi.fn<typeof fetch>());
    expect(
      youtube.analytics.getQuotaRequirements(context, {
        subjectType: "ACCOUNT",
        startAt: "2026-08-16T00:00:00.000Z",
        endAt: "2026-08-17T00:00:00.000Z",
        metrics: ["views"],
      }),
    ).toEqual([
      expect.objectContaining({
        quotaType: "social-man.youtube-analytics.requests.daily",
        units: 1,
        limit: 1_000,
        windowStartedAt: "2026-08-18T00:00:00.000Z",
        resetAt: "2026-08-19T00:00:00.000Z",
      }),
    ]);
  });
});
