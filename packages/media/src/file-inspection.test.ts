import { describe, expect, it } from "vitest";

import { detectSupportedMediaType, mediaKind } from "./file-inspection.js";

describe("media signature inspection", () => {
  it("recognizes only supported signatures without trusting extensions", () => {
    expect(
      detectSupportedMediaType(
        Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      ),
    ).toBe("image/png");
    expect(
      detectSupportedMediaType(Buffer.from("000000186674797069736f6d", "hex")),
    ).toBe("video/mp4");
    expect(detectSupportedMediaType(Buffer.from("not media"))).toBeNull();
  });

  it("maps declared supported types to the canonical media kind", () => {
    expect(mediaKind("video/webm")).toBe("VIDEO");
    expect(mediaKind("image/webp")).toBe("IMAGE");
  });
});
