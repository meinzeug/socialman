import { describe, expect, it } from "vitest";

import {
  INSTAGRAM_FEED_IMAGE_PLAN,
  META_VIDEO_PLAN,
  YOUTUBE_VIDEO_PLAN,
  planMediaTranscodes,
  transcodeMediaFile,
} from "./ffmpeg.js";

const file = {
  sha256: "a".repeat(64),
  sizeBytes: 1_024,
  detectedMimeType: "video/mp4" as const,
  kind: "VIDEO" as const,
};
const probe = {
  container: "mov,mp4",
  width: 1_920,
  height: 1_080,
  fps: 30,
  durationMs: 10_000,
  bitrate: 1_000_000,
  videoCodec: "h264",
  audioCodec: "aac",
  raw: {},
};

describe("FFmpeg delivery plans", () => {
  it("selects immutable, kind-specific output plans", () => {
    expect(planMediaTranscodes(file, probe)).toEqual([
      YOUTUBE_VIDEO_PLAN,
      META_VIDEO_PLAN,
    ]);
    expect(
      planMediaTranscodes(
        {
          ...file,
          detectedMimeType: "image/png",
          kind: "IMAGE",
        },
        { ...probe, videoCodec: "png", audioCodec: null },
      ),
    ).toEqual([INSTAGRAM_FEED_IMAGE_PLAN]);
  });

  it("rejects a video without dimensions before spawning FFmpeg", () => {
    expect(() => planMediaTranscodes(file, { ...probe, width: null })).toThrow(
      "Video dimensions are required",
    );
  });

  it("requires server-generated distinct absolute paths", async () => {
    await expect(
      transcodeMediaFile(
        "relative-input.mp4",
        "/tmp/output.mp4",
        YOUTUBE_VIDEO_PLAN,
      ),
    ).rejects.toMatchObject({ category: "MEDIA_ERROR" });
    await expect(
      transcodeMediaFile("/tmp/same.mp4", "/tmp/same.mp4", YOUTUBE_VIDEO_PLAN),
    ).rejects.toMatchObject({ category: "MEDIA_ERROR" });
  });

  it("maps a failed subprocess to a safe media error", async () => {
    await expect(
      transcodeMediaFile(
        "/tmp/input.mp4",
        "/tmp/output.mp4",
        YOUTUBE_VIDEO_PLAN,
        { executable: "/bin/false" },
      ),
    ).rejects.toMatchObject({
      category: "MEDIA_ERROR",
      message: "FFmpeg processing failed",
    });
  });

  it("maps worker cancellation to a bounded retryable interruption", async () => {
    const controller = new AbortController();
    controller.abort();

    await expect(
      transcodeMediaFile(
        "/tmp/input.mp4",
        "/tmp/output.mp4",
        YOUTUBE_VIDEO_PLAN,
        { signal: controller.signal },
      ),
    ).rejects.toMatchObject({
      category: "NETWORK_ERROR",
      retryable: true,
      message: "Media processing interrupted",
    });
  });
});
