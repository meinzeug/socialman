import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { probeMediaFile } from "./ffprobe.js";

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(
    directories
      .splice(0)
      .map(async (directory) =>
        rm(directory, { recursive: true, force: true }),
      ),
  );
});

describe("FFprobe boundary", () => {
  it("inspects an uploaded image without invoking a shell", async () => {
    const directory = await mkdtemp(join(tmpdir(), "socialman-probe-test-"));
    directories.push(directory);
    const path = join(directory, "pixel.png");
    await writeFile(
      path,
      Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
        "base64",
      ),
      { mode: 0o600 },
    );

    const result = await probeMediaFile(path);

    expect(result).toMatchObject({
      width: 1,
      height: 1,
      videoCodec: "png",
      audioCodec: null,
    });
  });

  it("refuses relative user-controlled paths", async () => {
    await expect(probeMediaFile("-malicious-input")).rejects.toMatchObject({
      category: "MEDIA_ERROR",
    });
  });
});
