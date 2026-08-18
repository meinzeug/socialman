import { describe, expect, it } from "vitest";

import type { ObjectStorage } from "@social-man/media";

import {
  MediaProcessor,
  type MediaFailure,
  type MediaLease,
  type MediaRepository,
} from "./media-processor.js";

const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);

function lease(overrides: Partial<MediaLease> = {}): MediaLease {
  return {
    id: "00000000-0000-4000-8000-000000000001",
    workspaceId: "00000000-0000-4000-8000-000000000002",
    storageKey: "workspaces/w/media/a/original",
    declaredMimeType: "image/png",
    declaredSizeBytes: png.length,
    declaredKind: "IMAGE",
    stateVersion: 2,
    attemptNumber: 1,
    maxAttempts: 5,
    ...overrides,
  };
}

class FakeRepository implements MediaRepository {
  public completed = 0;
  public failure: MediaFailure | undefined;
  public constructor(private readonly leases: readonly MediaLease[]) {}
  public claimDueMedia(): Promise<readonly MediaLease[]> {
    return Promise.resolve(this.leases);
  }
  public completeMedia(): Promise<boolean> {
    this.completed += 1;
    return Promise.resolve(true);
  }
  public failMedia(
    _lease: MediaLease,
    failure: MediaFailure,
  ): Promise<boolean> {
    this.failure = failure;
    return Promise.resolve(true);
  }
}

function storage(bytes: Buffer): ObjectStorage {
  return {
    createUploadUrl: () => Promise.reject(new Error("not used")),
    createDownloadUrl: () => Promise.reject(new Error("not used")),
    headObject: () => Promise.resolve(null),
    downloadToFile: async (_key, destination) => {
      const { writeFile } = await import("node:fs/promises");
      await writeFile(destination, bytes, { mode: 0o600 });
    },
    uploadFile: () => Promise.reject(new Error("not used")),
  };
}

describe("MediaProcessor", () => {
  it("hashes, signature-checks and probes quarantined media", async () => {
    const repository = new FakeRepository([lease()]);
    const processor = new MediaProcessor({
      repository,
      storage: storage(png),
      workerId: "test-worker",
      batchSize: 10,
      staleAfterMs: 60_000,
      processingTimeoutMs: 30_000,
      maxFileSizeBytes: 5 * 1024 * 1024,
    });

    const result = await processor.processDue(new AbortController().signal);

    expect(result.completed).toBe(1);
    expect(repository.completed).toBe(1);
  });

  it("rejects content whose signature differs from its declaration", async () => {
    const repository = new FakeRepository([
      lease({ declaredMimeType: "video/mp4", declaredKind: "VIDEO" }),
    ]);
    const processor = new MediaProcessor({
      repository,
      storage: storage(png),
      workerId: "test-worker",
      batchSize: 10,
      staleAfterMs: 60_000,
      processingTimeoutMs: 30_000,
      maxFileSizeBytes: 5 * 1024 * 1024,
    });

    const result = await processor.processDue(new AbortController().signal);

    expect(result.rejected).toBe(1);
    expect(repository.failure?.category).toBe("MEDIA_ERROR");
  });
});
