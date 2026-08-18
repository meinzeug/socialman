import { readFile } from "node:fs/promises";

import { describe, expect, it } from "vitest";

const probesUrl = new URL("./infrastructure-probes.ts", import.meta.url);

describe("infrastructure readiness probes", () => {
  it("reports worker freshness without coupling API availability to a worker", async () => {
    const source = await readFile(probesUrl, "utf8");

    expect(source).toContain('name: "workers"');
    expect(source).toContain("critical: false");
    expect(source).toContain('FROM "worker_heartbeats"');
    expect(source).toContain('"lastSeenAt" >= NOW()');
  });
});
