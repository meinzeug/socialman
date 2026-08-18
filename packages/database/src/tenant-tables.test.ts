import { readdir, readFile } from "node:fs/promises";

import { describe, expect, it } from "vitest";

import { WORKSPACE_SCOPED_TABLES } from "./tenant-tables.js";

const rlsMigrationUrl = new URL(
  "../prisma/migrations/20260817001000_workspace_rls/migration.sql",
  import.meta.url,
);
const migrationsUrl = new URL("../prisma/migrations/", import.meta.url);

describe("workspace RLS migration", () => {
  it("covers every declared workspace-scoped table", async () => {
    const entries = await readdir(migrationsUrl, { withFileTypes: true });
    const migrations = await Promise.all(
      entries
        .filter((entry) => entry.isDirectory())
        .map((entry) =>
          readFile(
            new URL(`${entry.name}/migration.sql`, migrationsUrl),
            "utf8",
          ),
        ),
    );
    const migration = migrations.join("\n");

    for (const table of WORKSPACE_SCOPED_TABLES) {
      expect(migration, `missing RLS declaration for ${table}`).toContain(
        table,
      );
    }
  });

  it("forces RLS and fails closed when workspace context is missing", async () => {
    const migration = await readFile(rlsMigrationUrl, "utf8");

    expect(migration).toContain("FORCE ROW LEVEL SECURITY");
    expect(migration).toContain("current_workspace_id");
    expect(migration).toContain("NULLIF(current_setting");
    expect(migration).not.toContain(
      "current_workspace_id', true), '') IS NULL",
    );
  });
});
