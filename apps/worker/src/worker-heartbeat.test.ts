import { readFile } from "node:fs/promises";

import { describe, expect, it } from "vitest";

const heartbeatUrl = new URL("./worker-heartbeat.ts", import.meta.url);

describe("WorkerHeartbeat invariants", () => {
  it("uses one instance key, refreshes liveness and removes itself on stop", async () => {
    const source = await readFile(heartbeatUrl, "utf8");

    expect(source).toContain('ON CONFLICT ("instanceId") DO UPDATE');
    expect(source).toContain('"lastSeenAt" = NOW()');
    expect(source).toContain('WHERE "instanceId" = $1');
    expect(source).not.toContain("password");
  });
});
