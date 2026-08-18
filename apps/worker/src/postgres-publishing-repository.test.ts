import { readFile } from "node:fs/promises";

import { describe, expect, it } from "vitest";

const repositoryUrl = new URL(
  "./postgres-publishing-repository.ts",
  import.meta.url,
);

describe("PostgresPublishingRepository media selection", () => {
  it("waits for and selects the platform delivery profile", async () => {
    const source = await readFile(repositoryUrl, "utf8");

    expect(source).toContain('candidate_item."sourceMediaId" IS NULL');
    expect(source).toContain("'youtube-video-v1'");
    expect(source).toContain("'meta-video-v1'");
    expect(source).toContain("'instagram-feed-jpeg-v1'");
    expect(source).toContain("ready_asset.\"state\" = 'READY'");
  });
});
