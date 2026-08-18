import { spawn } from "node:child_process";

import { z } from "zod";

import { DomainError } from "@social-man/shared";

const streamSchema = z
  .object({
    codec_type: z.string().optional(),
    codec_name: z.string().optional(),
    width: z.number().int().positive().optional(),
    height: z.number().int().positive().optional(),
    avg_frame_rate: z.string().optional(),
    r_frame_rate: z.string().optional(),
    duration: z.string().optional(),
  })
  .loose();

const probeSchema = z
  .object({
    streams: z.array(streamSchema).default([]),
    format: z
      .object({
        format_name: z.string().optional(),
        duration: z.string().optional(),
        bit_rate: z.string().optional(),
        size: z.string().optional(),
      })
      .loose()
      .optional(),
  })
  .loose();

export interface MediaProbe {
  readonly container: string | null;
  readonly width: number | null;
  readonly height: number | null;
  readonly fps: number | null;
  readonly durationMs: number | null;
  readonly bitrate: number | null;
  readonly videoCodec: string | null;
  readonly audioCodec: string | null;
  readonly raw: Readonly<Record<string, unknown>>;
}

function positiveNumber(value: string | undefined): number | null {
  if (value === undefined) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

function frameRate(value: string | undefined): number | null {
  if (value === undefined) return null;
  const [numeratorText, denominatorText] = value.split("/");
  const numerator = Number(numeratorText);
  const denominator = Number(denominatorText ?? "1");
  if (
    !Number.isFinite(numerator) ||
    !Number.isFinite(denominator) ||
    denominator <= 0
  ) {
    return null;
  }
  const result = numerator / denominator;
  return result > 0 ? result : null;
}

export async function probeMediaFile(
  path: string,
  options: {
    readonly executable?: string;
    readonly timeoutMs?: number;
    readonly maxOutputBytes?: number;
    readonly signal?: AbortSignal;
  } = {},
): Promise<MediaProbe> {
  if (!path.startsWith("/")) {
    throw new DomainError(
      "MEDIA_ERROR",
      "Media probe requires an absolute path",
    );
  }
  const executable = options.executable ?? "ffprobe";
  const timeoutMs = options.timeoutMs ?? 30_000;
  const maxOutputBytes = options.maxOutputBytes ?? 2 * 1024 * 1024;
  const controller = new AbortController();
  const abortParent = (): void => controller.abort();
  options.signal?.addEventListener("abort", abortParent, { once: true });
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const rawOutput = await new Promise<string>((resolve, reject) => {
      const child = spawn(
        executable,
        [
          "-v",
          "error",
          "-protocol_whitelist",
          "file,pipe",
          "-print_format",
          "json",
          "-show_format",
          "-show_streams",
          path,
        ],
        {
          shell: false,
          stdio: ["ignore", "pipe", "pipe"],
          signal: controller.signal,
        },
      );
      const stdout: Buffer[] = [];
      let stdoutBytes = 0;
      let stderr = "";
      child.stdout.on("data", (chunk: Buffer) => {
        stdoutBytes += chunk.length;
        if (stdoutBytes > maxOutputBytes) {
          controller.abort();
          return;
        }
        stdout.push(chunk);
      });
      child.stderr.on("data", (chunk: Buffer) => {
        if (stderr.length < 4_096) stderr += chunk.toString("utf8");
      });
      child.once("error", reject);
      child.once("close", (code) => {
        if (code !== 0) {
          reject(
            new DomainError(
              "MEDIA_ERROR",
              "FFprobe rejected the uploaded media",
              {
                details: { exitCode: code, diagnostic: stderr.slice(0, 500) },
              },
            ),
          );
          return;
        }
        resolve(Buffer.concat(stdout).toString("utf8"));
      });
    });
    const parsed = probeSchema.parse(JSON.parse(rawOutput) as unknown);
    const video = parsed.streams.find(
      (stream) => stream.codec_type === "video",
    );
    const audio = parsed.streams.find(
      (stream) => stream.codec_type === "audio",
    );
    const duration =
      positiveNumber(parsed.format?.duration) ??
      positiveNumber(video?.duration);
    return {
      container: parsed.format?.format_name ?? null,
      width: video?.width ?? null,
      height: video?.height ?? null,
      fps: frameRate(video?.avg_frame_rate ?? video?.r_frame_rate),
      durationMs: duration === null ? null : Math.round(duration * 1_000),
      bitrate: positiveNumber(parsed.format?.bit_rate),
      videoCodec: video?.codec_name ?? null,
      audioCodec: audio?.codec_name ?? null,
      raw: parsed,
    };
  } catch (error) {
    if (error instanceof DomainError) throw error;
    throw new DomainError("MEDIA_ERROR", "Media inspection failed", {
      cause: error,
    });
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", abortParent);
  }
}
