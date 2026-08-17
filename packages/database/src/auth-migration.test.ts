import { readFile } from "node:fs/promises";

import { describe, expect, it } from "vitest";

const migrationUrl = new URL(
  "../prisma/migrations/20260817003000_auth_sessions/migration.sql",
  import.meta.url,
);

describe("authentication migration", () => {
  it("stores only unique token hashes and append-only authentication evidence", async () => {
    const migration = await readFile(migrationUrl, "utf8");

    expect(migration).toContain('CREATE TABLE "user_sessions"');
    expect(migration).toContain('"tokenHash" CHAR(64) NOT NULL');
    expect(migration).toContain(
      'CREATE UNIQUE INDEX "user_sessions_tokenHash_key"',
    );
    expect(migration).toContain('CREATE TABLE "auth_events"');
    expect(migration).not.toContain('"token" TEXT');
  });
});
