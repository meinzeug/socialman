import { readFile } from "node:fs/promises";

import { describe, expect, it } from "vitest";

const roleBootstrapUrl = new URL(
  "../../../docker/postgres/init/001-runtime-roles.sh",
  import.meta.url,
);

describe("local PostgreSQL runtime roles", () => {
  it("keeps the API role subject to RLS and confines bypass to the worker role", async () => {
    const source = await readFile(roleBootstrapUrl, "utf8");
    const appRole = /CREATE ROLE socialman_app[\s\S]*?;/u.exec(source)?.[0];
    const workerRole = /CREATE ROLE socialman_worker[\s\S]*?;/u.exec(
      source,
    )?.[0];

    expect(appRole).toContain("NOBYPASSRLS");
    expect(appRole).not.toMatch(/\sBYPASSRLS;/u);
    expect(workerRole).toMatch(/\sBYPASSRLS;/u);
    expect(source).not.toContain("GRANT socialman_owner");
  });
});
