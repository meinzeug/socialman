import { spawn } from "node:child_process";

import { DomainError } from "@social-man/shared";

import type { InspectedFile } from "./file-inspection.js";
import type { MediaProbe } from "./ffprobe.js";

export interface MediaTranscodePlan {
  readonly variantKey:
    "youtube-video-v1" | "meta-video-v1" | "instagram-feed-jpeg-v1";
  readonly version: 1;
  readonly outputMimeType: "video/mp4" | "image/jpeg";
  readonly outputExtension: "mp4" | "jpg";
  readonly purpose: "YOUTUBE_VIDEO" | "META_VIDEO" | "INSTAGRAM_FEED_IMAGE";
  readonly videoCodec: "libx264" | null;
  readonly audioCodec: "aac" | null;
  readonly maxWidth: number;
  readonly maxHeight: number;
  readonly maxOutputBytes: number;
}

const FIVE_GIB = 5 * 1024 * 1024 * 1024;

export const YOUTUBE_VIDEO_PLAN: MediaTranscodePlan = {
  variantKey: "youtube-video-v1",
  version: 1,
  outputMimeType: "video/mp4",
  outputExtension: "mp4",
  purpose: "YOUTUBE_VIDEO",
  videoCodec: "libx264",
  audioCodec: "aac",
  maxWidth: 3_840,
  maxHeight: 3_840,
  maxOutputBytes: FIVE_GIB,
};

export const META_VIDEO_PLAN: MediaTranscodePlan = {
  ...YOUTUBE_VIDEO_PLAN,
  variantKey: "meta-video-v1",
  purpose: "META_VIDEO",
  maxWidth: 1_920,
  maxHeight: 1_920,
};

export const INSTAGRAM_FEED_IMAGE_PLAN: MediaTranscodePlan = {
  variantKey: "instagram-feed-jpeg-v1",
  version: 1,
  outputMimeType: "image/jpeg",
  outputExtension: "jpg",
  purpose: "INSTAGRAM_FEED_IMAGE",
  videoCodec: null,
  audioCodec: null,
  maxWidth: 1_440,
  maxHeight: 1_440,
  maxOutputBytes: 8 * 1024 * 1024,
};

export function planMediaTranscodes(
  file: InspectedFile,
  probe: MediaProbe,
): readonly MediaTranscodePlan[] {
  if (file.kind === "VIDEO") {
    if (probe.width === null || probe.height === null) {
      throw new DomainError(
        "MEDIA_ERROR",
        "Video dimensions are required for delivery processing",
      );
    }
    return [YOUTUBE_VIDEO_PLAN, META_VIDEO_PLAN];
  }
  return [INSTAGRAM_FEED_IMAGE_PLAN];
}

function ffmpegArguments(
  sourcePath: string,
  destinationPath: string,
  plan: MediaTranscodePlan,
): readonly string[] {
  const common = [
    "-hide_banner",
    "-loglevel",
    "error",
    "-nostdin",
    "-y",
    "-protocol_whitelist",
    "file,pipe",
    "-max_alloc",
    "268435456",
    "-threads",
    "2",
    "-filter_threads",
    "2",
    "-i",
    sourcePath,
    "-map_metadata",
    "-1",
  ] as const;
  if (plan.purpose === "YOUTUBE_VIDEO" || plan.purpose === "META_VIDEO") {
    return [
      ...common,
      "-map",
      "0:v:0",
      "-map",
      "0:a:0?",
      "-vf",
      `scale=w='min(${String(plan.maxWidth)},iw)':h='min(${String(plan.maxHeight)},ih)':force_original_aspect_ratio=decrease:force_divisible_by=2`,
      "-c:v",
      "libx264",
      "-preset",
      "medium",
      "-crf",
      "20",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
      "-b:a",
      "192k",
      "-ar",
      "48000",
      "-movflags",
      "+faststart",
      "-max_muxing_queue_size",
      "1024",
      "-fs",
      String(plan.maxOutputBytes),
      destinationPath,
    ];
  }
  return [
    ...common,
    "-map",
    "0:v:0",
    "-frames:v",
    "1",
    "-vf",
    `scale=w='min(${String(plan.maxWidth)},iw)':h='min(${String(plan.maxHeight)},ih)':force_original_aspect_ratio=decrease,format=yuvj420p`,
    "-q:v",
    "2",
    "-fs",
    String(plan.maxOutputBytes),
    destinationPath,
  ];
}

export async function transcodeMediaFile(
  sourcePath: string,
  destinationPath: string,
  plan: MediaTranscodePlan,
  options: {
    readonly executable?: string;
    readonly timeoutMs?: number;
    readonly signal?: AbortSignal;
  } = {},
): Promise<void> {
  if (
    !sourcePath.startsWith("/") ||
    !destinationPath.startsWith("/") ||
    sourcePath === destinationPath
  ) {
    throw new DomainError(
      "MEDIA_ERROR",
      "Media transcoding requires distinct absolute paths",
    );
  }
  const controller = new AbortController();
  const abortParent = (): void => controller.abort();
  options.signal?.addEventListener("abort", abortParent, { once: true });
  const timeoutState = { expired: false };
  const timer = setTimeout(
    () => {
      timeoutState.expired = true;
      controller.abort();
    },
    options.timeoutMs ?? 15 * 60_000,
  );
  try {
    await new Promise<void>((resolve, reject) => {
      const child = spawn(
        options.executable ?? "ffmpeg",
        ffmpegArguments(sourcePath, destinationPath, plan),
        {
          shell: false,
          stdio: ["ignore", "ignore", "pipe"],
          signal: controller.signal,
        },
      );
      let settled = false;
      let stderr = "";
      const fail = (error: Error): void => {
        if (settled) return;
        settled = true;
        reject(error);
      };
      child.stderr.on("data", (chunk: Buffer) => {
        if (stderr.length < 4_096) stderr += chunk.toString("utf8");
      });
      child.once("error", (error) => fail(error));
      child.once("close", (code, signal) => {
        if (settled) return;
        if (code !== 0) {
          fail(
            new DomainError("MEDIA_ERROR", "FFmpeg processing failed", {
              details: {
                exitCode: code,
                signal,
                diagnostic: stderr.slice(0, 500),
              },
            }),
          );
          return;
        }
        settled = true;
        resolve();
      });
    });
  } catch (error) {
    if (options.signal?.aborted === true) {
      throw new DomainError("NETWORK_ERROR", "Media processing interrupted", {
        cause: error,
        retryable: true,
      });
    }
    if (timeoutState.expired) {
      throw new DomainError("MEDIA_ERROR", "Media processing timed out", {
        cause: error,
        retryable: true,
      });
    }
    if (error instanceof DomainError) throw error;
    throw new DomainError("MEDIA_ERROR", "FFmpeg processing failed", {
      cause: error,
    });
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", abortParent);
  }
}
