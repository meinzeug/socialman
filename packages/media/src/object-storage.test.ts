import { describe, expect, it } from "vitest";

import { S3ObjectStorage } from "./object-storage.js";

describe("S3ObjectStorage presigning", () => {
  it("uses a public endpoint for signed URLs and keeps private I/O separate", async () => {
    const storage = new S3ObjectStorage({
      endpoint: "http://minio.internal:9000",
      publicEndpoint: "https://media.example.test",
      region: "us-east-1",
      bucket: "social-man-test",
      accessKeyId: "test-access-key",
      secretAccessKey: "test-secret-key",
      forcePathStyle: true,
      now: () => new Date("2026-08-19T00:00:00.000Z"),
    });

    const upload = await storage.createUploadUrl({
      key: "workspaces/test/source.mp4",
      contentType: "video/mp4",
      sizeBytes: 128,
      metadata: { workspace: "test" },
      expiresInSeconds: 300,
    });
    const download = await storage.createDownloadUrl(
      "workspaces/test/source.mp4",
      120,
    );

    expect(new URL(upload.url).origin).toBe("https://media.example.test");
    expect(new URL(download.url).origin).toBe("https://media.example.test");
    expect(upload.url).not.toContain("minio.internal");
    expect(upload.expiresAt.toISOString()).toBe("2026-08-19T00:05:00.000Z");
  });
});
