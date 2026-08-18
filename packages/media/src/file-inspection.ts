import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { open, stat } from "node:fs/promises";

export const SUPPORTED_MEDIA_TYPES = [
  "video/mp4",
  "video/quicktime",
  "video/webm",
  "image/jpeg",
  "image/png",
  "image/webp",
] as const;

export type SupportedMediaType = (typeof SUPPORTED_MEDIA_TYPES)[number];
export type MediaKind = "VIDEO" | "IMAGE";

export interface InspectedFile {
  readonly sha256: string;
  readonly sizeBytes: number;
  readonly detectedMimeType: SupportedMediaType;
  readonly kind: MediaKind;
}

function startsWith(bytes: Uint8Array, signature: readonly number[]): boolean {
  return signature.every((value, index) => bytes[index] === value);
}

function ascii(bytes: Uint8Array, offset: number, length: number): string {
  return Buffer.from(bytes.subarray(offset, offset + length)).toString("ascii");
}

export function detectSupportedMediaType(
  bytes: Uint8Array,
): SupportedMediaType | null {
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return "image/jpeg";
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
    return "image/png";
  if (ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 4) === "WEBP")
    return "image/webp";
  if (startsWith(bytes, [0x1a, 0x45, 0xdf, 0xa3])) return "video/webm";
  if (ascii(bytes, 4, 4) === "ftyp") {
    const brand = ascii(bytes, 8, 4).toLocaleLowerCase("en-US");
    return brand === "qt  " ? "video/quicktime" : "video/mp4";
  }
  return null;
}

export function mediaKind(mimeType: SupportedMediaType): MediaKind {
  return mimeType.startsWith("video/") ? "VIDEO" : "IMAGE";
}

export async function inspectFile(path: string): Promise<InspectedFile> {
  const file = await open(path, "r");
  const header = Buffer.alloc(32);
  try {
    await file.read(header, 0, header.length, 0);
  } finally {
    await file.close();
  }
  const detectedMimeType = detectSupportedMediaType(header);
  if (detectedMimeType === null) {
    throw new Error("Unsupported or unrecognized media signature");
  }
  const sourceStat = await stat(path);
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(
    path,
  ) as unknown as AsyncIterable<Uint8Array>) {
    hash.update(chunk);
  }
  return {
    sha256: hash.digest("hex"),
    sizeBytes: sourceStat.size,
    detectedMimeType,
    kind: mediaKind(detectedMimeType),
  };
}
