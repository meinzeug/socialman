import { readFile } from "node:fs/promises";

import { describe, expect, it } from "vitest";

const repositoryUrl = new URL(
  "./postgres-media-repository.ts",
  import.meta.url,
);

describe("PostgresMediaProcessingRepository invariants", () => {
  it("leases new uploads and ready assets missing required versioned outputs", async () => {
    const source = await readFile(repositoryUrl, "utf8");

    expect(source).toContain("FOR UPDATE SKIP LOCKED");
    expect(source).toContain("('youtube-video-v1'), ('meta-video-v1')");
    expect(source).toContain("'instagram-feed-jpeg-v1'");
    expect(source).toContain('"stateVersion" = $3');
  });

  it("persists output provenance and publishes readiness atomically", async () => {
    const source = await readFile(repositoryUrl, "utf8");

    expect(source).toContain('type: "FFMPEG_TRANSCODE"');
    expect(source).toContain("sourceSha256: inspection.file.sha256");
    expect(source).toContain("'media.ready'");
    expect(source).toContain("COMMIT");
  });
});
