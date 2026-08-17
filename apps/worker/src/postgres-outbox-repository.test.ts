import { readFile } from "node:fs/promises";

import { describe, expect, it } from "vitest";

const repositoryUrl = new URL(
  "./postgres-outbox-repository.ts",
  import.meta.url,
);

describe("PostgresOutboxRepository query invariants", () => {
  it("claims with SKIP LOCKED and compares lease ownership on result writes", async () => {
    const source = await readFile(repositoryUrl, "utf8");

    expect(source).toContain("FOR UPDATE SKIP LOCKED");
    expect(source).toContain('"claimedBy" = $2');
    expect(source).toContain('"attemptCount" = event."attemptCount" + 1');
    expect(source).not.toContain("WORKER_DATABASE_URL");
  });
});
